/**
 * tests/audio-continuity.test.js — T15: переключение компоновок не трогает звук.
 *
 * Запуск: node tests/audio-continuity.test.js
 *
 * Стенд: tests/_harness.js + FakeAudio (как tests/audio.test.js). Играет
 * настоящая станция через настоящий MR.audio и настоящий стор; затем 10 раз
 * выполняется setLayout("cards")/setLayout("console"). Проверяется:
 *  1. элемент <audio> не пересоздан, src/currentSrc не менялись;
 *  2. playback.status остался "playing", станция та же;
 *  3. audio.pause() не вызывался (шпион);
 *  4. громкость (стор и элемент) не менялась;
 *  5. eqGains/eqPreset/eqPreamp не менялись.
 */
"use strict";

const assert = require("assert");
const harness = require("./_harness.js");

const SWITCHES = 10;

/* --------------------------------------------------------------------------
   FakeAudio: play() успешен, src запоминается, pause() считается
   -------------------------------------------------------------------------- */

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
    (this.handlers[type] || []).slice().forEach(function (handler) { handler({ type: type }); });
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

/* --------------------------------------------------------------------------
   Стенд
   -------------------------------------------------------------------------- */

const CORE_MODULES = [
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/backgrounds.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/services/analyser.js",
  "js/services/audio.js",
];

const LAYOUT_MODULES = [
  "js/ui/layouts/manager.js",
  "js/ui/layouts/cards.js",
  "js/ui/layouts/console.js",
];

let passed = 0;
const failures = [];

function brief(error) {
  const message = error && (error.message || String(error)) || "ошибка";
  return String(message).split(/\r?\n/)[0];
}

let prepared = null;
let prepareError = null;

function test(name, fn) {
  try {
    if (prepareError) throw prepareError;
    fn(prepared);
    passed += 1;
    process.stdout.write("  \u2713 " + name + "\n");
  } catch (error) {
    failures.push({ name: name, error: error });
    process.stdout.write("  \u2717 " + name + " \u2014 " + brief(error) + "\n");
  }
}

function prepare() {
  harness.installGlobals();
  FakeAudio.instances.length = 0;
  // installGlobals ставит заглушку Audio — заменяем на FakeAudio до загрузки
  // js/services/audio.js, чтобы элемент создавался управляемым.
  global.Audio = FakeAudio;
  delete global.MR;

  harness.loadModules(CORE_MODULES, { fresh: true });
  const MR = global.MR;
  MR.store.init();
  MR.audio.init();

  MR.commands = { run: function () { return false; }, register: function () {}, registerMany: function () {} };
  MR.toast = { info: function () {}, success: function () {}, error: function () {}, warning: function () {} };
  MR.modal = { hasOpen: false, isOpen: function () { return false; }, open: function () {}, close: function () {} };

  harness.loadModules(LAYOUT_MODULES, { fresh: true });
  MR.layouts.init();
  assert.strictEqual(MR.layouts.activeId(), "console", "стартовое представление не console");

  const added = MR.store.addStation({
    name: "T15 Audio",
    genre: "Test",
    emoji: "📻",
    sources: [{ url: "https://example.com/t15-continuity.mp3", bitrate: 128 }],
  });
  assert.strictEqual(added.ok, true, "станция не добавлена: " + JSON.stringify(added.errors));
  const station = added.station;

  // Громкость и EQ фиксируем до старта — переключения не должны их менять.
  MR.store.setVolume(0.42);
  MR.store.setEqGains([3, -2, 1, 0, 4, -1, 2, 0, -3, 1]);

  assert.strictEqual(MR.audio.playStation(station.id), true, "playStation() вернул false");
  const audio = FakeAudio.instances[FakeAudio.instances.length - 1];
  assert.ok(audio, "FakeAudio не создан");
  audio.emit("playing");
  assert.strictEqual(MR.store.state.playback.status, "playing", "статус не playing после playing");

  const pauseSpy = harness.spy(audio, "pause");
  const before = {
    instances: FakeAudio.instances.length,
    src: audio.src,
    currentSrc: audio.currentSrc,
    pauseCount: audio.pauseCount,
    audioVolume: audio.volume,
    volume: MR.store.state.volume,
    muted: MR.store.state.muted,
    eqGains: MR.store.state.eqGains.slice(),
    eqPreset: MR.store.state.eqPreset,
    eqPreamp: MR.store.state.eqPreamp,
    playback: JSON.parse(JSON.stringify(MR.store.state.playback)),
  };

  for (let i = 0; i < SWITCHES; i += 1) {
    MR.store.setLayout("cards");
    MR.store.setLayout("console");
  }
  harness.flushTimers(500);

  pauseSpy.restore();

  const result = {
    MR: MR,
    audio: audio,
    before: before,
    pauseCalls: pauseSpy.calls.length,
    after: {
      instances: FakeAudio.instances.length,
      src: audio.src,
      currentSrc: audio.currentSrc,
      pauseCount: audio.pauseCount,
      audioVolume: audio.volume,
      volume: MR.store.state.volume,
      muted: MR.store.state.muted,
      eqGains: MR.store.state.eqGains.slice(),
      eqPreset: MR.store.state.eqPreset,
      eqPreamp: MR.store.state.eqPreamp,
      playback: JSON.parse(JSON.stringify(MR.store.state.playback)),
    },
    layout: MR.store.state.ui.layout,
    activeId: MR.layouts.activeId(),
  };
  return result;
}

try {
  prepared = prepare();
} catch (error) {
  prepareError = error;
}

process.stdout.write("\nНепрерывность звука при 10 переключениях (T15)\n");

/* --------------------------------------------------------------------------
   1–5. Инварианты звука
   -------------------------------------------------------------------------- */

test("1. элемент <audio> не пересоздан, src/currentSrc не менялись", function (state) {
  assert.strictEqual(state.after.instances, state.before.instances,
    "элемент <audio> пересоздан: было " + state.before.instances +
    ", стало " + state.after.instances);
  assert.ok(state.before.instances >= 1, "предусловие: FakeAudio не создан");
  // Компат-фолбэк без Web Audio один раз пересоздаёт элемент при старте
  // станции — важно, что во время переключений новых элементов не появилось.
  assert.strictEqual(FakeAudio.instances[FakeAudio.instances.length - 1], state.audio,
    "активный элемент <audio> подменён");
  assert.strictEqual(state.after.src, state.before.src, "audioEl.src изменился");
  assert.strictEqual(state.after.currentSrc, state.before.currentSrc, "audioEl.currentSrc изменился");
  assert.ok(state.after.src.indexOf("t15-continuity.mp3") !== -1, "src потерял поток станции");
});

test("2. playback.status остался playing, станция не сменилась", function (state) {
  assert.strictEqual(state.after.playback.status, "playing", "статус сменился на " + state.after.playback.status);
  assert.strictEqual(state.after.playback.isPlaying, true, "playback.isPlaying сброшен");
  assert.strictEqual(state.after.playback.stationId, state.before.playback.stationId,
    "playback.stationId изменился");
  assert.strictEqual(state.after.playback.url, state.before.playback.url, "playback.url изменился");
  assert.strictEqual(state.layout, "console", "финальная компоновка не console");
  assert.strictEqual(state.activeId, "console", "финальный activeId не console");
});

test("3. audio.pause() не вызывался за 10 переключений", function (state) {
  assert.strictEqual(state.pauseCalls, 0,
    "audio.pause() вызван " + state.pauseCalls + " раз при смене компоновки");
  assert.strictEqual(state.after.pauseCount, state.before.pauseCount,
    "счётчик pause элемента изменился: было " + state.before.pauseCount +
    ", стало " + state.after.pauseCount);
});

test("4. громкость не менялась (стор и элемент)", function (state) {
  assert.strictEqual(state.after.volume, state.before.volume, "store.state.volume изменился");
  assert.strictEqual(state.after.audioVolume, state.before.audioVolume, "audioEl.volume изменился");
  assert.strictEqual(state.after.muted, state.before.muted, "store.state.muted изменился");
  assert.strictEqual(state.after.volume, 0.42, "предусловие: громкость не 0.42");
});

test("5. эквалайзер не менялся (eqGains/eqPreset/eqPreamp)", function (state) {
  assert.deepStrictEqual(state.after.eqGains, state.before.eqGains, "eqGains изменились");
  assert.strictEqual(state.after.eqPreset, state.before.eqPreset, "eqPreset изменился");
  assert.strictEqual(state.after.eqPreamp, state.before.eqPreamp, "eqPreamp изменился");
  assert.deepStrictEqual(state.before.eqGains, [3, -2, 1, 0, 4, -1, 2, 0, -3, 1],
    "предусловие: eqGains не те");
});

/**
 * №6: «маленькая остановка» при открытии плавающего мини-плеера.
 *
 * Открытие Document PiP уводит фокус, а в части сборок Chrome — и видимость
 * основной вкладки. Никакой сервис не имеет права реагировать на это
 * паузой/пересборкой графа: звук живёт в <audio> и Web Audio, а не в
 * видимости документа. Гейт живости (B6) решает по currentTime, а не по
 * visibilityState/blur.
 */
test("6. visibilitychange/blur не останавливают эфир (сценарий PiP)", function (state) {
  const MR = state.MR;
  const doc = global.document;
  const audio = state.audio;
  const before = {
    currentTime: audio.currentTime,
    pauseCount: audio.pauseCount,
    instances: FakeAudio.instances.length,
    status: MR.store.state.playback.status,
    isPlaying: MR.store.state.playback.isPlaying,
    graphReady: MR.audio.isGraphReady,
  };
  assert.strictEqual(before.status, "playing", "предусловие: эфир не играет");

  // Скрытая вкладка + уход фокуса — так браузер сообщает об открытии PiP.
  const visibilityDescriptor = Object.getOwnPropertyDescriptor(doc, "visibilityState");
  const hiddenDescriptor = Object.getOwnPropertyDescriptor(doc, "hidden");
  Object.defineProperty(doc, "visibilityState", {
    configurable: true,
    get: function () { return "hidden"; },
  });
  Object.defineProperty(doc, "hidden", {
    configurable: true,
    get: function () { return true; },
  });

  try {
    doc.dispatchEvent({ type: "visibilitychange" });
    (doc._listeners.blur || []).slice().forEach(function (handler) {
      handler({ type: "blur" });
    });
    (global._listeners && global._listeners.blur || []).slice().forEach(function (handler) {
      handler({ type: "blur" });
    });
    harness.flushTimers(500);
  } finally {
    if (visibilityDescriptor) Object.defineProperty(doc, "visibilityState", visibilityDescriptor);
    else delete doc.visibilityState;
    if (hiddenDescriptor) Object.defineProperty(doc, "hidden", hiddenDescriptor);
    else delete doc.hidden;
  }

  assert.strictEqual(audio.pauseCount, before.pauseCount,
    "audio.pause() вызван из-за скрытия вкладки/blur");
  assert.strictEqual(audio.currentTime, before.currentTime,
    "позиция элемента сброшена из-за скрытия вкладки/blur");
  assert.strictEqual(FakeAudio.instances.length, before.instances,
    "<audio> пересоздан из-за скрытия вкладки/blur");
  assert.strictEqual(MR.store.state.playback.status, before.status,
    "статус playback сменился из-за скрытия вкладки/blur");
  assert.strictEqual(MR.store.state.playback.isPlaying, before.isPlaying,
    "playback.isPlaying сброшен из-за скрытия вкладки/blur");
  assert.strictEqual(MR.audio.isGraphReady, before.graphReady,
    "граф Web Audio пересобран из-за скрытия вкладки/blur");
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

const failed = failures.length;
process.stdout.write("\naudio-continuity: " + passed + " passed, " + failed + " failed\n");
if (failed) {
  failures.forEach(function (failure) {
    process.stderr.write("  \u2717 " + failure.name + "\n");
    process.stderr.write(failure.error.stack + "\n");
  });
  process.exitCode = 1;
}
