/**
 * tests/sleep-timer.test.js — таймер сна с плавным затуханием без браузера.
 * Запуск: node tests/sleep-timer.test.js
 *
 * Время и интервал подменены: тик запускается вручную, поэтому проверка
 * детерминирована. Проверяются: затухание перед остановкой, отмена во время
 * затухания, остановка на паузе, запуск нового таймера поверх затухания и
 * отмена незавершённого подключения/автоповтора (connecting/error) без
 * ложного уведомления.
 */
"use strict";

const path = require("path");
const assert = require("assert");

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

global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();

/* --- Заглушки звука и DOM (init() таймера не вызывается) --- */
const calls = [];
const notices = [];
let fadeMs = 0;
let fadeDone = null;

MR.dom = { $: () => null };
MR.commands = { register() {}, registerMany() {}, run() { return true; } };
MR.audio = {
  stop() {
    calls.push("stop");
    store.setPlayback({ status: "idle", isPlaying: false });
  },
  fadeOut(ms, callback) {
    calls.push("fadeOut");
    fadeMs = ms;
    fadeDone = callback;
  },
  cancelFade() {
    calls.push("cancelFade");
    const callback = fadeDone;
    fadeDone = null;
    if (callback) callback(false);
  },
  cancelPendingStart() {
    calls.push("cancelPendingStart");
    if (store.state.playback.status !== "idle") {
      store.setPlayback({ status: "idle", isPlaying: false, error: null });
    }
  },
};
store.on("notice", (notice) => notices.push(notice));

require(path.join(root, "js/ui/sleep-timer.js"));
const sleepTimer = MR.sleepTimer;

/* --- Время и setInterval под контролем теста --- */
let clock = 1000000;
let tick = null;
let timerSeq = 0;
const realNow = Date.now;
const realSetInterval = global.setInterval;
const realClearInterval = global.clearInterval;

Date.now = function () { return clock; };
global.setInterval = function (fn) {
  timerSeq += 1;
  tick = fn;
  return timerSeq;
};
global.clearInterval = function (id) {
  if (id === timerSeq) tick = null;
};

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name, error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

function reset(playback) {
  sleepTimer.dispose();
  store.resetAll();
  calls.length = 0;
  notices.length = 0;
  fadeMs = 0;
  fadeDone = null;
  tick = null;
  clock = 1000000;
  store.setPlayback(playback || {
    status: "idle", stationId: null, urlIndex: 0, url: "",
    bitrate: null, sourceLabel: "", isPlaying: false, error: null,
  });
}

function hasNotice(pattern) {
  return notices.some((notice) => pattern.test(notice.message));
}

console.log("\nSleep timer");

test("по истечении таймера радио плавно затихает и останавливается", () => {
  reset({ status: "playing", stationId: "fip", isPlaying: true });
  sleepTimer.start(15);
  assert.strictEqual(typeof tick, "function");
  assert.strictEqual(sleepTimer.remainingMs, 15 * 60000);

  clock += 15 * 60000;
  tick();

  assert.ok(calls.includes("fadeOut"), "запущено затухание");
  assert.strictEqual(fadeMs, sleepTimer.FADE_MS);
  assert.strictEqual(sleepTimer.isFading, true);
  assert.ok(hasNotice(/плавно затихает/));
  assert.strictEqual(calls.includes("stop"), false, "до конца затухания не остановлено");

  fadeDone(true);
  assert.strictEqual(calls.includes("stop"), true);
  assert.strictEqual(sleepTimer.isFading, false);
  assert.ok(hasNotice(/воспроизведение остановлено/));
});

test("отмена во время затухания возвращает громкость и не останавливает радио", () => {
  reset({ status: "playing", stationId: "fip", isPlaying: true });
  sleepTimer.start(5);
  clock += 5 * 60000;
  tick();
  assert.strictEqual(sleepTimer.isFading, true);

  sleepTimer.cancel();
  assert.ok(calls.includes("cancelFade"), "затухание отменено");
  assert.strictEqual(sleepTimer.isFading, false);
  assert.strictEqual(calls.includes("stop"), false, "радио не остановлено");
  assert.ok(hasNotice(/Таймер сна отменён/));
});

test("новый таймер поверх затухания отменяет старое затухание", () => {
  reset({ status: "playing", stationId: "fip", isPlaying: true });
  sleepTimer.start(1);
  clock += 60000;
  tick();
  assert.strictEqual(sleepTimer.isFading, true);

  sleepTimer.start(10);
  assert.ok(calls.includes("cancelFade"));
  assert.strictEqual(sleepTimer.isFading, false);
  assert.strictEqual(sleepTimer.remainingMs, 10 * 60000);
  assert.strictEqual(calls.includes("stop"), false);
  assert.strictEqual(typeof tick, "function");
});

test("на паузе таймер останавливает радио сразу, без затухания", () => {
  reset({ status: "paused", stationId: "fip", isPlaying: false });
  sleepTimer.start(1);
  clock += 60000;
  tick();

  assert.strictEqual(calls.includes("fadeOut"), false);
  assert.strictEqual(calls.includes("stop"), true);
  assert.strictEqual(sleepTimer.isFading, false);
  assert.ok(hasNotice(/воспроизведение остановлено/));
});

test("ручная остановка плеера снимает таймер без ложного уведомления", () => {
  reset({ status: "playing", stationId: "fip", isPlaying: true });
  sleepTimer.start(5);
  assert.ok(sleepTimer.remainingMs > 0);

  store.setPlayback({ status: "idle", isPlaying: false });
  assert.strictEqual(sleepTimer.remainingMs, 0, "отсчёт снят");
  assert.strictEqual(tick, null, "интервал остановлен");
  assert.strictEqual(hasNotice(/остановлено/), false, "без ложного тоста");
  assert.strictEqual(calls.includes("stop"), false);
});

test("если радио уже не играет, истечение таймера не шлёт уведомление", () => {
  reset({ status: "idle", stationId: "fip", isPlaying: false });
  sleepTimer.start(1);
  clock += 60000;
  tick();

  assert.strictEqual(calls.includes("stop"), false);
  assert.strictEqual(hasNotice(/остановлено/), false);
  assert.strictEqual(sleepTimer.remainingMs, 0);
});

test("истечение в connecting отменяет незавершённое подключение без тоста", () => {
  reset({ status: "connecting", stationId: "fip", isPlaying: false });
  sleepTimer.start(1);
  clock += 60000;
  tick();

  assert.ok(calls.includes("cancelPendingStart"), "запуск отменён");
  assert.strictEqual(calls.includes("stop"), false, "штатный stop не нужен");
  assert.strictEqual(calls.includes("fadeOut"), false, "затухание не запускается");
  assert.strictEqual(store.state.playback.status, "idle");
  assert.strictEqual(hasNotice(/остановлено/), false, "без ложного уведомления");
  assert.strictEqual(hasNotice(/затихает/), false);
});

test("истечение в error отменяет ожидающий автоповтор без тоста", () => {
  reset({ status: "error", stationId: "fip", isPlaying: false, error: "все источники недоступны" });
  sleepTimer.start(1);
  clock += 60000;
  tick();

  assert.ok(calls.includes("cancelPendingStart"), "автоповтор отменён");
  assert.strictEqual(calls.includes("stop"), false);
  assert.strictEqual(store.state.playback.status, "idle");
  assert.strictEqual(hasNotice(/остановлено/), false, "без ложного уведомления");
});

/* Возвращаем среду и снимаем таймеры. */
sleepTimer.dispose();
store.saveNow();
Date.now = realNow;
global.setInterval = realSetInterval;
global.clearInterval = realClearInterval;

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
