/**
 * tests/audio.test.js — автоповтор потока при возвращении сети без браузера.
 * Запуск: node tests/audio.test.js
 *
 * Проверяется: ошибка всех источников переводит плеер в `error`, событие
 * `online` при `navigator.onLine === true` повторяет ту же станцию, офлайн и
 * ручная остановка повтор не запускают, `dispose()` снимает слушатель.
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

/* Заглушка <audio>: play() успешен, currentSrc повторяет src. */
class FakeAudio {
  constructor() {
    this.handlers = {};
    this._src = "";
    this.currentSrc = "";
    this.volume = 1;
    this.preload = "";
    this.error = null;
    this.playCount = 0;
    FakeAudio.instances.push(this);
  }

  addEventListener(type, handler) {
    (this.handlers[type] = this.handlers[type] || []).push(handler);
  }

  emit(type) {
    (this.handlers[type] || []).slice().forEach((handler) => handler({ type: type }));
  }

  play() {
    this.playCount += 1;
    return Promise.resolve();
  }

  pause() {}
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

function dispatchOnline() {
  (windowListeners.online || []).slice().forEach((handler) => handler({ type: "online" }));
}

function lastAudio() {
  return FakeAudio.instances[FakeAudio.instances.length - 1];
}

function addTestStation() {
  const result = store.addStation({
    name: "Тестовая",
    genre: "Test",
    emoji: "📻",
    sources: [{ url: "https://example.com/test-retry.mp3", bitrate: 128 }],
  });
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  return result.station;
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
  console.log("\nAudio retry");

  await test("ошибка всех источников и повтор при возвращении сети", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const station = addTestStation();

    MR.audio.playStation(station.id);
    const audio = lastAudio();
    assert.strictEqual(store.state.playback.status, "connecting");
    assert.strictEqual(audio.src, station.sources[0].url);

    audio.emit("error");
    assert.strictEqual(store.state.playback.status, "error");
    assert.strictEqual(store.state.playback.stationId, station.id);

    // Событие online, пока браузер считает сеть офлайн, повтор не запускает.
    global.navigator.onLine = false;
    dispatchOnline();
    await sleep(500);
    assert.strictEqual(store.state.playback.status, "error");

    // Сеть вернулась — тот же поток пробуется снова.
    const notices = [];
    const off = store.on("notice", (notice) => notices.push(notice));
    global.navigator.onLine = true;
    dispatchOnline();
    await sleep(500);
    off();

    assert.strictEqual(store.state.playback.status, "connecting");
    assert.strictEqual(store.state.playback.stationId, station.id);
    assert.ok(notices.some((notice) => /Сеть вернулась/.test(notice.message)));
    assert.ok(lastAudio().playCount >= 2, "play() вызван повторно");

    // После ручной остановки событие online ничего не перезапускает.
    MR.audio.stop();
    assert.strictEqual(store.state.playback.status, "idle");
    dispatchOnline();
    await sleep(500);
    assert.strictEqual(store.state.playback.status, "idle");
  });

  await test("dispose снимает слушатель online и отменяет отложенный повтор", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const station = addTestStation();

    MR.audio.playStation(station.id);
    lastAudio().emit("error");
    assert.strictEqual(store.state.playback.status, "error");

    dispatchOnline();
    MR.audio.dispose();
    assert.strictEqual((windowListeners.online || []).length, 0);

    await sleep(500);
    assert.strictEqual(store.state.playback.status, "error");
    assert.strictEqual(store.state.playback.stationId, station.id);
  });

  store.saveNow();
  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
