/**
 * tests/timemachine.test.js — экспорт буфера эфира в WAV без браузера.
 * Запуск: node tests/timemachine.test.js
 *
 * Проверяется: RIFF/WAVE PCM16 моно 16000, размер data, клампинг
 * secondsBack/durationSeconds к записанному буферу, пустой буфер,
 * bufferEnabled=false, perfMode=true, порядок сэмплов после кольцевого
 * вытеснения и отсутствие второго AudioContext.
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

/* --- Заглушки окружения: store, audio, AudioContext --- */

let tapCallback = null;
let getBufferBusCalls = 0;
let audioContexts = 0;

global.AudioContext = function FakeAudioContext() {
  audioContexts += 1;
};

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
  on: function () { return function off() {}; },
  emit: function () {},
};

MR.audio = {
  createPCMTap: function (onSamples) {
    tapCallback = onSamples;
    return {
      disconnect: function () { tapCallback = null; },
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
