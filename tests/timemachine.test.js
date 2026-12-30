/**
 * tests/timemachine.test.js — экспорт буфера эфира в WAV без браузера.
 * Запуск: node tests/timemachine.test.js
 *
 * Проверяется: RIFF/WAVE PCM16 моно 16000, размер data, клампинг
 * secondsBack/durationSeconds к записанному буферу, пустой буфер,
 * bufferEnabled=false, perfMode=true, порядок сэмплов после кольцевого
 * вытеснения и отсутствие второго AudioContext. А также поведение
 * ensureTap: один таймер повтора создания PCMTap, снятие при выключении
 * буфера и dispose, ровно один тап после повторного init.
 *
 * T5 (§17): перенос дробной фазы децимации между PCM-блоками — 3000 × 4096
 * отсчётов при 48 кГц дают ровно 4 096 000 сэмплов при 16 кГц (а не
 * 4 095 000), 44,1 кГц с разными размерами блоков без потери на стыках,
 * сброс фазы при смене станции. Логика handleSamples проверяется подачей
 * данных в PCM-tap — независимо от будущего внедрения AudioWorklet (T3).
 */
"use strict";

const path = require("path");
const assert = require("assert");

global.window = global;

const root = path.join(__dirname, "..");
require(path.join(root, "js/core/utils.js"));
require(path.join(root, "js/config/app.js"));

const MR = global.MR;
const SAMPLE_RATE = 16000;

/* --- Управляемые таймеры: setTimeout/clearTimeout под контролем теста --- */
let pendingTimers = [];
let timerSeq = 0;
let nowMs = 1000000;

global.setTimeout = function (fn, delay) {
  timerSeq += 1;
  const id = timerSeq;
  pendingTimers.push({ id: id, fn: fn, at: nowMs + (delay || 0) });
  return id;
};
global.clearTimeout = function (id) {
  pendingTimers = pendingTimers.filter(function (timer) { return timer.id !== id; });
};

/** Продвигает виртуальное время и запускает созревшие таймеры по порядку. */
function advanceTimers(ms) {
  nowMs += ms;
  const due = pendingTimers
    .filter(function (timer) { return timer.at <= nowMs; })
    .sort(function (a, b) { return a.at - b.at; });
  due.forEach(function (timer) {
    pendingTimers = pendingTimers.filter(function (item) { return item.id !== timer.id; });
    timer.fn();
  });
}

function pendingTimerCount() {
  return pendingTimers.length;
}

/* --- Заглушки окружения: store, audio, AudioContext --- */

let tapCallback = null;
let createPCMTapCalls = 0;
let tapFailMode = false;
let getBufferBusCalls = 0;
let audioContexts = 0;

global.AudioContext = function FakeAudioContext() {
  audioContexts += 1;
};

const storeListeners = {};

MR.store = {
  state: {
    ui: {
      perfMode: false,
      bufferEnabled: true,
      bufferMinutes: 3,
      compatMode: false,
    },
    playback: {
      isPlaying: true,
      stationId: "test-station",
      status: "playing",
    },
    volume: 1,
    muted: false,
  },
  on: function (event, fn) {
    (storeListeners[event] = storeListeners[event] || []).push(fn);
    return function off() {
      const list = storeListeners[event] || [];
      const index = list.indexOf(fn);
      if (index !== -1) list.splice(index, 1);
    };
  },
  emit: function () {},
  isPerfModeActive: function () { return Boolean(MR.store.state.ui.perfMode); },
  isPerfModeAvailable: function () { return true; },
};

/** Ручная доставка события стора подписчикам (как store.emit). */
function dispatch(event, payload) {
  (storeListeners[event] || []).slice().forEach(function (fn) { fn(payload); });
}

MR.audio = {
  createPCMTap: function (onSamples) {
    createPCMTapCalls += 1;
    if (tapFailMode) return null;
    tapCallback = onSamples;
    return {
      disconnect: function () {
        if (tapCallback === onSamples) tapCallback = null;
      },
    };
  },
  getBufferBus: function () {
    getBufferBusCalls += 1;
    return null;
  },
  setBufferSilent: function () {},
  getFadeFactor: function () { return 1; },
};

require(path.join(root, "js/services/timemachine.js"));

const timemachine = MR.timemachine;

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name: name, error: error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

/* --- Детерминированные сэмплы и их разбор --- */

/** Значения из [-0.5, 0.5], точно представимые во Float32. */
function sampleAt(index) {
  return ((index % 257) - 128) / 256;
}

function toPcm16(value) {
  return value < 0 ? Math.round(value * 0x8000) : Math.round(value * 0x7fff);
}

function readAscii(view, offset, length) {
  let text = "";
  for (let i = 0; i < length; i += 1) {
    text += String.fromCharCode(view.getUint8(offset + i));
  }
  return text;
}

let fedSamples = 0;

/** Пишет сэмплы в буфер через тот же PCM-tap, что и живой эфир. */
function feed(count) {
  let left = count;
  while (left > 0) {
    const size = Math.min(4096, left);
    const samples = new Float32Array(size);
    for (let i = 0; i < size; i += 1) {
      samples[i] = sampleAt(fedSamples + i);
    }
    fedSamples += size;
    tapCallback(samples, samples, SAMPLE_RATE);
    left -= size;
  }
}

function assertWavHeader(buffer, sampleCount) {
  const view = new DataView(buffer);
  assert.strictEqual(readAscii(view, 0, 4), "RIFF");
  assert.strictEqual(view.getUint32(4, true), 36 + sampleCount * 2);
  assert.strictEqual(readAscii(view, 8, 4), "WAVE");
  assert.strictEqual(readAscii(view, 12, 4), "fmt ");
  assert.strictEqual(view.getUint32(16, true), 16);
  assert.strictEqual(view.getUint16(20, true), 1, "PCM");
  assert.strictEqual(view.getUint16(22, true), 1, "моно");
  assert.strictEqual(view.getUint32(24, true), SAMPLE_RATE);
  assert.strictEqual(view.getUint32(28, true), SAMPLE_RATE * 2);
  assert.strictEqual(view.getUint16(32, true), 2);
  assert.strictEqual(view.getUint16(34, true), 16);
  assert.strictEqual(readAscii(view, 36, 4), "data");
  assert.strictEqual(view.getUint32(40, true), sampleCount * 2);
}

function assertClipSamples(result, startIndex, count) {
  const view = new DataView(result.buffer);
  for (let i = 0; i < count; i += 1) {
    const actual = view.getInt16(44 + i * 2, true);
    const expected = toPcm16(sampleAt(startIndex + i));
    if (actual !== expected) {
      assert.strictEqual(
        actual,
        expected,
        "сэмпл " + i + " (ожидался индекс " + (startIndex + i) + ")"
      );
    }
  }
}

async function main() {
  console.log("Машина времени: экспорт WAV");

  /* init создаёт tap; store.on в заглушке не вызывает обработчиков. */
  timemachine.init();
  assert.ok(tapCallback, "PCM-tap должен быть создан");

  await test("buildWav: RIFF/WAVE, fmt PCM16 mono 16000 и размер data", function () {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1, NaN]);
    const wav = timemachine.buildWav(samples);
    assert.strictEqual(wav.byteLength, 44 + samples.length * 2);
    assertWavHeader(wav, samples.length);

    const view = new DataView(wav);
    assert.strictEqual(view.getInt16(44 + 0 * 2, true), 0);
    assert.strictEqual(view.getInt16(44 + 1 * 2, true), 16384);
    assert.strictEqual(view.getInt16(44 + 2 * 2, true), -16384);
    assert.strictEqual(view.getInt16(44 + 3 * 2, true), 32767);
    assert.strictEqual(view.getInt16(44 + 4 * 2, true), -32768);
    assert.strictEqual(view.getInt16(44 + 5 * 2, true), 0);
  });

  await test("пустой буфер → ok:false, error:'empty'", function () {
    const result = timemachine.exportClip();
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, "empty");
    assert.strictEqual(timemachine.availableSeconds(), 0);
  });

  await test("bufferEnabled=false → ok:false, error:'disabled'", function () {
    MR.store.state.ui.bufferEnabled = false;
    const result = timemachine.exportClip();
    MR.store.state.ui.bufferEnabled = true;
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, "disabled");
  });

  await test("perfMode=true → ok:false, error:'perf-mode'", function () {
    MR.store.state.ui.perfMode = true;
    const result = timemachine.exportClip();
    MR.store.state.ui.perfMode = false;
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, "perf-mode");
  });

  await test("compatMode → ok:false, error:'unavailable'", function () {
    MR.store.state.ui.compatMode = true;
    const result = timemachine.exportClip();
    MR.store.state.ui.compatMode = false;
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, "unavailable");
  });

  /* 2 секунды записанного эфира (32000 сэмплов). */
  feed(2 * SAMPLE_RATE);

  await test("exportClip(): весь буфер, имя multiradio-clip-*.wav, 16000/1", function () {
    const result = timemachine.exportClip();
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.sampleRate, 16000);
    assert.strictEqual(result.channels, 1);
    assert.strictEqual(result.seconds, 2);
    assert.ok(/^multiradio-clip-\d{8}-\d{6}\.wav$/.test(result.filename));
    assert.ok(result.buffer instanceof ArrayBuffer);
    assertWavHeader(result.buffer, 2 * SAMPLE_RATE);
    assertClipSamples(result, 0, 2 * SAMPLE_RATE);
  });

  await test("secondsBack/durationSeconds: отступ от живого края и длина", function () {
    const result = timemachine.exportClip(0.5, 0.25);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.seconds, 0.25);
    assertWavHeader(result.buffer, 0.25 * SAMPLE_RATE);
    // live edge 32000, отступ 0.5 с → конец 24000, длина 0.25 с → начало 20000.
    assertClipSamples(result, 24000 - 0.25 * SAMPLE_RATE, 0.25 * SAMPLE_RATE);
  });

  await test("durationSeconds не задана → до начала буфера от точки", function () {
    const result = timemachine.exportClip(0.25);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.seconds, 1.75);
    assertWavHeader(result.buffer, 1.75 * SAMPLE_RATE);
    // конец 32000 − 4000 = 28000, начало — первый записанный сэмпл 0.
    assertClipSamples(result, 0, 28000);
  });

  await test("durationSeconds больше буфера → клампится к началу", function () {
    const result = timemachine.exportClip(1.5, 100);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.seconds, 0.5);
    assertWavHeader(result.buffer, 0.5 * SAMPLE_RATE);
    assertClipSamples(result, 0, 0.5 * SAMPLE_RATE);
  });

  await test("secondsBack меньше нуля → живой край; слишком большой → пусто", function () {
    const live = timemachine.exportClip(-5, 0.5);
    assert.strictEqual(live.ok, true);
    assert.strictEqual(live.seconds, 0.5);
    assertClipSamples(live, 32000 - 0.5 * SAMPLE_RATE, 0.5 * SAMPLE_RATE);

    const beyond = timemachine.exportClip(10, 0.5);
    assert.strictEqual(beyond.ok, false);
    assert.strictEqual(beyond.error, "empty");

    const zero = timemachine.exportClip(0, 0);
    assert.strictEqual(zero.ok, false);
    assert.strictEqual(zero.error, "empty");

    const negative = timemachine.exportClip(0, -1);
    assert.strictEqual(negative.ok, false);
    assert.strictEqual(negative.error, "empty");
  });

  await test("экспорт не создаёт AudioContext и не трогает шину", function () {
    assert.strictEqual(audioContexts, 0);
    assert.strictEqual(getBufferBusCalls, 0);
  });

  await test("кольцевой буфер: старые чанки вытеснены, порядок сэмплов верный", function () {
    // Минимальное окно — 1 минута (960000 сэмплов): переполняем его.
    MR.store.state.ui.bufferMinutes = 1;
    const limit = 60 * SAMPLE_RATE;
    feed(limit + 10000);

    const available = timemachine.availableSeconds();
    assert.ok(available > 0 && available <= 60, "буфер ограничен минутой");
    assert.ok(fedSamples > limit, "часть старых сэмплов должна вытесниться");

    const whole = timemachine.exportClip();
    assert.strictEqual(whole.ok, true);
    const wholeCount = Math.round(whole.seconds * SAMPLE_RATE);
    assert.ok(wholeCount < fedSamples, "экспорт не должен включать вытесненное");
    assertWavHeader(whole.buffer, wholeCount);

    const firstIndex = fedSamples - wholeCount;
    assertClipSamples(whole, firstIndex, Math.min(64, wholeCount));
    // Проверяем и хвост: порядок не перевёрнут и не начинается с нуля.
    const tailStart = wholeCount - 64;
    const view = new DataView(whole.buffer);
    for (let i = 0; i < 64; i += 1) {
      assert.strictEqual(
        view.getInt16(44 + (tailStart + i) * 2, true),
        toPcm16(sampleAt(firstIndex + tailStart + i))
      );
    }

    const clip = timemachine.exportClip(0, 0.5);
    assert.strictEqual(clip.ok, true);
    assert.strictEqual(clip.seconds, 0.5);
    assertClipSamples(clip, fedSamples - 0.5 * SAMPLE_RATE, 0.5 * SAMPLE_RATE);
  });

  /* --- ensureTap: повтор создания PCMTap --- */

  await test("ensureTap при null: один таймер повтора, триггеры не плодят попытки", function () {
    // Останавливаем текущий захват (пауза), чтобы ensureTap пошёл заново.
    dispatch("playback", { status: "paused", isPlaying: false, stationId: "test-station" });
    assert.strictEqual(pendingTimerCount(), 0, "нет таймеров после остановки захвата");

    tapFailMode = true;
    const before = createPCMTapCalls;
    dispatch("playback", { status: "playing", isPlaying: true, stationId: "test-station" });
    assert.strictEqual(createPCMTapCalls - before, 1, "первая попытка создания тапа");
    assert.strictEqual(pendingTimerCount(), 1, "запланирован ровно один таймер повтора");

    // Несколько событий playback подряд не добавляют ни таймеров, ни попыток.
    dispatch("playback", { status: "buffering", isPlaying: true, stationId: "test-station" });
    dispatch("playback", { status: "playing", isPlaying: true, stationId: "test-station" });
    dispatch("playback", { status: "buffering", isPlaying: true, stationId: "test-station" });
    assert.strictEqual(createPCMTapCalls - before, 1, "повторные триггеры не дёргают createPCMTap");
    assert.strictEqual(pendingTimerCount(), 1, "второй таймер не добавлен");

    // Сработал единственный таймер — снова одна попытка и снова один таймер.
    advanceTimers(800);
    assert.strictEqual(createPCMTapCalls - before, 2, "повтор после таймера");
    assert.strictEqual(pendingTimerCount(), 1, "повтор перевзведён одним таймером");
  });

  await test("выключение буфера снимает таймер повтора: за 5 с ни одной попытки", function () {
    assert.strictEqual(pendingTimerCount(), 1, "перед выключением таймер повтора жив");
    const before = createPCMTapCalls;

    MR.store.state.ui.bufferEnabled = false;
    dispatch("ui");
    assert.strictEqual(pendingTimerCount(), 0, "таймер повтора снят");

    advanceTimers(5000);
    assert.strictEqual(createPCMTapCalls, before, "за 5 с ни одной новой попытки");

    // События playback при выключенном буфере тоже не создают попыток.
    dispatch("playback", { status: "playing", isPlaying: true, stationId: "test-station" });
    assert.strictEqual(pendingTimerCount(), 0, "таймер не перевзведён");
    assert.strictEqual(createPCMTapCalls, before, "попыток нет");

    MR.store.state.ui.bufferEnabled = true;
  });

  await test("dispose снимает таймер и подписки; re-init даёт ровно один тап", function () {
    // Готовим отложенный повтор.
    tapFailMode = true;
    dispatch("playback", { status: "playing", isPlaying: true, stationId: "test-station" });
    assert.strictEqual(pendingTimerCount(), 1, "таймер повтора запланирован");

    timemachine.dispose();
    assert.strictEqual(pendingTimerCount(), 0, "dispose снял таймер повтора");
    assert.strictEqual((storeListeners.playback || []).length, 0, "подписка playback снята");
    assert.strictEqual((storeListeners.ui || []).length, 0, "подписка ui снята");
    assert.strictEqual((storeListeners.volume || []).length, 0, "подписка volume снята");

    advanceTimers(5000);
    assert.strictEqual(pendingTimerCount(), 0, "после dispose таймеров нет");

    // Повторный init: ровно одна подписка на событие и ровно один тап.
    const beforeCalls = createPCMTapCalls;
    tapFailMode = false;
    timemachine.init();
    assert.strictEqual((storeListeners.playback || []).length, 1, "ровно одна подписка playback");
    assert.strictEqual((storeListeners.ui || []).length, 1, "ровно одна подписка ui");
    assert.strictEqual((storeListeners.volume || []).length, 1, "ровно одна подписка volume");
    assert.strictEqual(createPCMTapCalls - beforeCalls, 1, "ровно одно ответвление захвата");
    assert.ok(tapCallback, "tap жив после повторного init");
  });

  /* --- T5 (§17): перенос дробной фазы децимации между PCM-блоками --- */

  /**
   * Пишет count отсчётов через PCM-tap блоками по blockSize при частоте rate
   * (последний блок обрезается до остатка). Логика handleSamples проверяется
   * подачей данных — независимо от будущего внедрения AudioWorklet (T3).
   */
  function feedBlocks(count, rate, blockSize) {
    let fed = 0;
    while (fed < count) {
      const size = Math.min(blockSize, count - fed);
      const samples = new Float32Array(size);
      for (let i = 0; i < size; i += 1) {
        samples[i] = sampleAt(fedSamples + i);
      }
      fedSamples += size;
      tapCallback(samples, samples, rate);
      fed += size;
    }
  }

  await test("T5: 3000 × 4096 отсчётов при 48 кГц → ровно 4 096 000 при 16 кГц", function () {
    // Новая станция: чистый буфер и чистая фаза децимации.
    dispatch("playback", { status: "playing", isPlaying: true, stationId: "t5-48k" });
    // Окно 5 минут: 4 096 000 сэмплов (256 с) помещаются до вытеснения из кольца.
    MR.store.state.ui.bufferMinutes = 5;

    const base = fedSamples;
    feedBlocks(3000 * 4096, 48000, 4096);

    // Ровно 256 с записи: округление длины каждого блока вниз дало бы 4 095 000
    // сэмплов (255 с) — потерю по 1 сэмплу на 3 из 4 стыков.
    assert.strictEqual(timemachine.availableSeconds(), 256);

    const result = timemachine.exportClip();
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.seconds, 256);
    assertWavHeader(result.buffer, 4096000);

    // Выходной сэмпл k лежит на общей сетке k·3 по оси источника: шаг 3 при
    // 48 кГц точен, интерполяция вырождается в точное значение — проверяем
    // все 4 096 000 сэмплов, включая каждый стык блоков.
    const view = new DataView(result.buffer);
    for (let k = 0; k < 4096000; k += 1) {
      const expected = toPcm16(sampleAt(base + 3 * k));
      const actual = view.getInt16(44 + k * 2, true);
      if (actual !== expected) {
        assert.strictEqual(actual, expected, "сэмпл " + k + " (источник " + (base + 3 * k) + ")");
      }
    }

    MR.store.state.ui.bufferMinutes = 3;
  });

  await test("T5: 44,1 кГц с разными размерами блоков — без потерь на стыках", function () {
    dispatch("playback", { status: "playing", isPlaying: true, stationId: "t5-441" });

    // Константный сигнал 0.25: любая интерполяция даёт то же значение,
    // поэтому проверяется сама непрерывность ленты на каждом стыке.
    const sizes = [512, 4096, 1000, 97];
    const total = 132301; // не кратен периоду сетки 441/160 — граница далеко от края
    let fed = 0;
    let index = 0;
    while (fed < total) {
      const size = Math.min(sizes[index % sizes.length], total - fed);
      index += 1;
      const samples = new Float32Array(size);
      samples.fill(0.25);
      fedSamples += size;
      tapCallback(samples, samples, 44100);
      fed += size;
    }

    // Выходов: k·(441/160) < 132301 → k = 0..48000 → ровно 48001 (без округления
    // каждого блока вниз, которое теряло бы сэмплы на каждом стыке).
    assert.strictEqual(timemachine.availableSeconds(), 48001 / 16000);

    const result = timemachine.exportClip();
    assert.strictEqual(result.ok, true);
    assertWavHeader(result.buffer, 48001);

    const view = new DataView(result.buffer);
    for (let k = 0; k < 48001; k += 1) {
      assert.strictEqual(view.getInt16(44 + k * 2, true), 8192, "сэмпл " + k);
    }
  });

  await test("T5: смена частоты источника сбрасывает фазу децимации", function () {
    // После потока 44,1 кГц фаза не пуста (последний стык оставил хвост ~1.76);
    // блок на 48 кГц обязан начать новую сетку с нуля, а не продолжать старую.
    const base = fedSamples;

    const block = new Float32Array(2);
    block[0] = sampleAt(base);
    block[1] = sampleAt(base + 1);
    fedSamples += 2;
    tapCallback(block, block, 48000);

    // Ровно один выход: буфер вырос на 1 сэмпл (48001 → 48002).
    const result = timemachine.exportClip();
    assert.strictEqual(result.ok, true);
    assertWavHeader(result.buffer, 48002);

    const view = new DataView(result.buffer);
    // Первый отсчёт новой сетки — точное значение источника без интерполяции
    // (продолжение старой фазы дало бы смешанный сэмпл).
    assert.strictEqual(view.getInt16(44 + 48001 * 2, true), toPcm16(sampleAt(base)));
    // Предпоследний сэмпл — ещё константная часть прежнего потока.
    assert.strictEqual(view.getInt16(44 + 48000 * 2, true), 8192);
  });

  await test("T5: сброс фазы при смене станции", function () {
    dispatch("playback", { status: "playing", isPlaying: true, stationId: "t5-phase" });

    // 7 отсчётов при 48 кГц: сетка k·3 читает 0, 3, 6 → 3 выхода, хвост фазы 2.
    feedBlocks(7, 48000, 4096);
    assert.strictEqual(timemachine.availableSeconds(), 3 / 16000);

    // Блок из 1 отсчёта не даёт выхода: хвост фазы ждёт следующего блока.
    feedBlocks(1, 48000, 4096);
    assert.strictEqual(timemachine.availableSeconds(), 3 / 16000);

    // Смена станции: буфер и фаза обнуляются — новая сетка начинается с нуля.
    dispatch("playback", { status: "playing", isPlaying: true, stationId: "t5-phase-b" });
    const baseB = fedSamples;
    feedBlocks(4096, 48000, 4096);

    const result = timemachine.exportClip();
    assert.strictEqual(result.ok, true);
    assertWavHeader(result.buffer, 1366); // k·3 < 4096 → k = 0..1365

    // Первые сэмплы новой станции лежат на сетке от нуля: при не сброшенной
    // фазе первый выход читался бы с позиции 2 и значение не совпало бы.
    const view = new DataView(result.buffer);
    for (let k = 0; k < 3; k += 1) {
      assert.strictEqual(
        view.getInt16(44 + k * 2, true),
        toPcm16(sampleAt(baseB + 3 * k)),
        "сэмпл " + k
      );
    }
  });

  timemachine.dispose();

  console.log("");
  if (failures.length) {
    console.log("Провалено: " + failures.length + " из " + (passed + failures.length));
    failures.forEach(function (item) {
      console.error("\n" + item.name + "\n" + (item.error.stack || item.error));
    });
    process.exit(1);
  }

  console.log("Все проверки пройдены: " + passed + "/" + passed);
}

main().catch(function (error) {
  console.error(error.stack || error);
  process.exit(1);
});
