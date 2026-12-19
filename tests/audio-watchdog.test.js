/**
 * tests/audio-watchdog.test.js — B6: умные остановки не должны врать при живом звуке.
 * Запуск: node tests/audio-watchdog.test.js
 *
 * Заглушка <audio> с управляемыми currentTime/событиями (по образцу
 * tests/audio.test.js). Сценарии:
 *  • spurious waiting/stalled при продвигающемся currentTime — поток НЕ
 *    глушится: статус остаётся playing, источник не меняется, буфер не
 *    тронут (на старом коде тест падал: waiting сразу давал buffering,
 *    а сторож зависания через stallTimeoutMs переключал резерв);
 *  • error при движущемся currentTime (сетевой сбой сегмента, браузер
 *    играет из буфера и восстанавливается) — переключения нет;
 *  • настоящая тишина: waiting при стоящем дольше окна гейта currentTime —
 *    перевод в buffering и штатный сторож зависания включают резерв;
 *  • настоящая ошибка: error при стоящем currentTime — tryNext/error
 *    штатно, автоповтор (reconnect-цепочка) не ломается;
 *  • звук вернулся без события playing (продвинувшийся currentTime при
 *    взведённом стороже) — сторож возвращает playing, а не резерв;
 *  • пауза/таймер сна не трогают гейт при играющем эфире.
 *
 * Архитектура гейта (B6, см. AI_PROMPT §8): перед переключением источника
 * или остановкой при живом статусе (playing/buffering) сигнал
 * waiting/stalled/error не обрабатывается немедленно — через
 * `config.audio.livenessGraceMs` (по умолчанию 3 с; здесь окно укорочено
 * до 40 мс) сравнивается currentTime с базой, снятой в момент сигнала.
 * Продвижение ≥ `livenessMinAdvanceSec` (0.1 с) = данные идут = звук есть.
 * Выбрана одна отложенная проверка (а не опрос 500 мс × 6): до решения
 * статус остаётся playing и частый опрос ничего не меняет пользователю.
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера --- */
function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    clear: () => map.clear(),
    get size() { return map.size; },
  };
}

const windowListeners = {};

global.window = global;
global.localStorage = createStorage();
global.addEventListener = function (type, handler) {
  (windowListeners[type] = windowListeners[type] || []).push(handler);
};
global.removeEventListener = function (type, handler) {
  const list = windowListeners[type] || [];
  const index = list.indexOf(handler);
  if (index !== -1) list.splice(index, 1);
};
Object.defineProperty(global, "navigator", {
  value: { onLine: true },
  configurable: true,
  writable: true,
});

/**
 * Заглушка <audio> с управляемым currentTime: advance(seconds) двигает
 * позицию (как реальный элемент при играющем звуке), emit(type) доставляет
 * событие. Тест сам решает, «идёт» звук (позиция растёт) или «тишина».
 */
class FakeAudio {
  constructor() {
    this.handlers = {};
    this._src = "";
    this.currentSrc = "";
    this.volume = 1;
    this.preload = "";
    this.error = null;
    this.playCount = 0;
    this.pauseCount = 0;
    this._currentTime = 0;
    FakeAudio.instances.push(this);
  }

  get currentTime() { return this._currentTime; }
  set currentTime(value) { this._currentTime = Number(value) || 0; }

  addEventListener(type, handler) {
    (this.handlers[type] = this.handlers[type] || []).push(handler);
  }

  emit(type) {
    (this.handlers[type] || []).slice().forEach((handler) => handler({ type: type }));
  }

  /** Сдвигает позицию воспроизведения (секунды) — «звук идёт». */
  advance(seconds) {
    this._currentTime += Number(seconds) || 0;
  }

  play() {
    this.playCount += 1;
    return Promise.resolve();
  }

  pause() {
    this.pauseCount += 1;
  }

  load() {}

  removeAttribute(name) {
    if (name === "src") {
      this._src = "";
      this.currentSrc = "";
    }
  }

  get src() { return this._src; }
  set src(value) {
    this._src = value;
    this.currentSrc = value;
  }
}
FakeAudio.instances = [];

global.Audio = FakeAudio;

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/services/analyser.js",
  "js/services/audio.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();
MR.audio.init();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function lastAudio() {
  return FakeAudio.instances[FakeAudio.instances.length - 1];
}

/* Быстрые тайминги гейта/сторожа (реальные значения — 3000/15000 мс). */
const GATE_WAIT = 120;   // > livenessGraceMs (40)
const STALL_WAIT = 350;  // > stallTimeoutMs (200)
const ERROR_WAIT = 160;  // > livenessGraceMs + retryDelayMs

const SAVED_AUDIO_CONFIG = {
  livenessGraceMs: MR.config.audio.livenessGraceMs,
  livenessMinAdvanceSec: MR.config.audio.livenessMinAdvanceSec,
  stallTimeoutMs: MR.config.audio.stallTimeoutMs,
  retryDelayMs: MR.config.audio.retryDelayMs,
  reconnectDelaysMs: MR.config.audio.reconnectDelaysMs,
};

function fastAudioConfig() {
  const audio = MR.config.audio;
  audio.livenessGraceMs = 40;
  audio.livenessMinAdvanceSec = 0.1;
  audio.stallTimeoutMs = 200;
  audio.retryDelayMs = 20;
  audio.reconnectDelaysMs = [150];
}

function addStation(sources, name) {
  const result = store.addStation({
    name: name || "Тестовая",
    genre: "Test",
    emoji: "📻",
    sources: sources,
  });
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  return result.station;
}

function twoSourceStation() {
  return addStation([
    { url: "https://example.com/live-high.mp3", bitrate: 256 },
    { url: "https://example.com/live-low.mp3", bitrate: 128 },
  ], "Два потока");
}

/** Запускает эфир и доводит до подтверждённого playing. */
function startPlaying(station) {
  MR.audio.playStation(station.id);
  const audio = lastAudio();
  audio.emit("playing");
  assert.strictEqual(store.state.playback.status, "playing");
  return audio;
}

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name, error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

(async () => {
  console.log("\nAudio watchdog (B6)");

  await test("B6: spurious waiting при живом звуке не глушит поток", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    fastAudioConfig();
    const station = twoSourceStation();

    const audio = startPlaying(station);
    assert.strictEqual(audio.src, station.sources[0].url);
    // playStation() сам ставит элемент на паузу перед сменой src — база
    // пауз считается только от подтверждённого playing.
    const pausesAfterStart = audio.pauseCount;

    // Звук идёт без сбоев: позиция продвигается, timeupdate тикает.
    audio.advance(1.2);
    audio.emit("timeupdate");

    // Ложный waiting (сеть моргнула на сегменте, буфер полон): звук не прерывался.
    audio.emit("waiting");
    assert.strictEqual(store.state.playback.status, "playing",
      "waiting при живом звуке не переводит в buffering немедленно");

    // Звук продолжает идти мимо «зависания».
    audio.advance(0.8);
    audio.emit("timeupdate");

    await sleep(GATE_WAIT);   // гейт живости решил: currentTime движется — жив
    await sleep(STALL_WAIT);  // сторож не должен взводиться на подавленный сигнал

    assert.strictEqual(store.state.playback.status, "playing", "статус playing");
    assert.strictEqual(store.state.playback.isPlaying, true);
    assert.strictEqual(store.state.playback.urlIndex, 0, "источник не переключён");
    assert.strictEqual(audio.src, station.sources[0].url, "буфер не тронут: src прежний");
    assert.strictEqual(audio.playCount, 1, "повторных запусков нет");
    assert.strictEqual(audio.pauseCount, pausesAfterStart, "поток не останавливался");
    MR.audio.stop();
  });

  await test("B6: spurious stalled обрабатывается тем же гейтом", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    fastAudioConfig();
    const station = twoSourceStation();

    const audio = startPlaying(station);
    audio.advance(2);
    audio.emit("timeupdate");

    audio.emit("stalled"); // то же поведение, что waiting
    assert.strictEqual(store.state.playback.status, "playing",
      "stalled при живом звуке не переводит в buffering");

    audio.advance(0.5);
    audio.emit("timeupdate");
    await sleep(GATE_WAIT);
    assert.strictEqual(store.state.playback.status, "playing");
    await sleep(STALL_WAIT);
    assert.strictEqual(store.state.playback.urlIndex, 0, "резерв не включён");
    MR.audio.stop();
  });

  await test("B6: error при движущемся currentTime не переключает источник", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    fastAudioConfig();
    const station = twoSourceStation();

    const audio = startPlaying(station);
    audio.advance(2);
    audio.emit("timeupdate");

    // Сбой одного сегмента: браузер бросил error, но звук продолжает играть
    // из буфера (currentTime идёт).
    audio.error = { code: 2 };
    audio.emit("error");
    assert.strictEqual(store.state.playback.status, "playing",
      "error при живом звуке не глушит немедленно");

    audio.advance(1);
    audio.emit("timeupdate");
    await sleep(GATE_WAIT);
    await sleep(STALL_WAIT);

    assert.strictEqual(store.state.playback.status, "playing", "звук жив — поток не трогаем");
    assert.strictEqual(store.state.playback.urlIndex, 0, "источник не переключён");
    assert.strictEqual(audio.playCount, 1, "переподключения нет");
    assert.strictEqual(store.state.playback.error, null, "ошибка не записана в state");
    MR.audio.stop();
  });

  await test("настоящая тишина: waiting при стоящем currentTime включает сторож и резерв", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    fastAudioConfig();
    const station = twoSourceStation();

    const audio = startPlaying(station);
    audio.advance(1);
    audio.emit("timeupdate");

    audio.emit("waiting");
    // currentTime стоит, timeupdate не приходит — звука нет.
    await sleep(GATE_WAIT);
    assert.strictEqual(store.state.playback.status, "buffering",
      "гейт пропустил настоящий waiting");
    assert.strictEqual(store.state.playback.isPlaying, true);

    await sleep(STALL_WAIT);
    assert.strictEqual(store.state.playback.urlIndex, 1, "резерв включён сторожем");
    assert.strictEqual(store.state.playback.status, "connecting");
    MR.audio.stop();
  });

  await test("настоящая ошибка: error при стоящем currentTime — tryNext штатно", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    fastAudioConfig();
    const station = twoSourceStation();

    const audio = startPlaying(station);
    audio.advance(0.5);
    audio.emit("timeupdate");

    audio.error = { code: 2 };
    audio.emit("error");
    assert.strictEqual(store.state.playback.status, "playing",
      "гейт отложил решение по ошибке");

    await sleep(ERROR_WAIT);
    assert.strictEqual(store.state.playback.urlIndex, 1, "резерв включён после окна гейта");
    assert.strictEqual(store.state.playback.status, "connecting");
    MR.audio.stop();
  });

  await test("настоящая ошибка всех источников: status=error и автоповтор работают", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    fastAudioConfig();
    const station = addStation([
      { url: "https://example.com/only-one.mp3", bitrate: 128 },
    ], "Один поток");

    const audio = startPlaying(station);
    audio.error = { code: 2 };
    audio.emit("error");

    // error-статус наступает по окну гейта, но ДО автоповтора
    // (reconnectDelaysMs[0] = 150 мс > GATE_WAIT).
    await sleep(GATE_WAIT);
    assert.strictEqual(store.state.playback.status, "error",
      "гейт не мешает настоящей ошибке");
    assert.strictEqual(store.state.playback.stationId, station.id);

    await sleep(200); // > reconnectDelaysMs [150]
    assert.strictEqual(store.state.playback.status, "connecting", "автоповтор сработал");
    assert.ok(lastAudio().playCount >= 2, "play() вызван повторно");
    MR.audio.stop();
  });

  await test("B6: звук вернулся без события playing — сторож не глушит поток", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    fastAudioConfig();
    const station = twoSourceStation();

    const audio = startPlaying(station);
    audio.advance(1);
    audio.emit("timeupdate");

    // Настоящая тишина на окно гейта → buffering + взведённый сторож.
    audio.emit("waiting");
    await sleep(GATE_WAIT);
    assert.strictEqual(store.state.playback.status, "buffering");

    // Звук вернулся (currentTime пошёл), но событие playing браузер потерял.
    audio.advance(3);
    audio.emit("timeupdate");
    await sleep(STALL_WAIT);

    assert.strictEqual(store.state.playback.status, "playing",
      "продвинувшийся currentTime вернул playing");
    assert.strictEqual(store.state.playback.urlIndex, 0, "резерв не включён");
    assert.strictEqual(audio.playCount, 1, "переподключения нет");
    MR.audio.stop();
  });

  await test("пауза снимает гейт и не даёт позднему решению тронуть поток", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    fastAudioConfig();
    const station = twoSourceStation();

    const audio = startPlaying(station);
    audio.emit("waiting"); // гейт взведён, статус playing

    MR.audio.pause();
    assert.strictEqual(store.state.playback.status, "paused");

    await sleep(GATE_WAIT + STALL_WAIT);
    assert.strictEqual(store.state.playback.status, "paused", "пауза не тронута гейтом");
    assert.strictEqual(store.state.playback.urlIndex, 0, "резерв не включён");
    MR.audio.stop();
  });

  await test("таймер сна (cancelPendingStart) не трогает гейт при играющем эфире", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    fastAudioConfig();
    const station = twoSourceStation();

    const audio = startPlaying(station);
    audio.advance(1);
    audio.emit("timeupdate");
    audio.emit("waiting"); // гейт взведён при живом статусе

    assert.strictEqual(MR.audio.cancelPendingStart(), false, "играющий эфир не отменяется");
    audio.advance(1);
    audio.emit("timeupdate");

    await sleep(GATE_WAIT);
    assert.strictEqual(store.state.playback.status, "playing",
      "гейт решил «жив» и оставил эфир играть");
    await sleep(STALL_WAIT);
    assert.strictEqual(store.state.playback.urlIndex, 0);
    MR.audio.stop();
  });

  await test("waiting при connecting работает как прежде (buffering + сторож)", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    fastAudioConfig();
    const station = twoSourceStation();

    MR.audio.playStation(station.id);
    assert.strictEqual(store.state.playback.status, "connecting");
    const audio = lastAudio();
    audio.emit("waiting");
    // Connect-фаза не гейтится: звука ещё не было, таймаут подключения
    // (connectTimer) и сторож работают по-старому.
    assert.strictEqual(store.state.playback.status, "buffering");
    MR.audio.stop();
  });

  store.saveNow();
  Object.assign(MR.config.audio, SAVED_AUDIO_CONFIG);
  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
