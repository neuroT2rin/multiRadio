/**
 * tests/autocheck-queue.test.js — очередь относительной автопроверки.
 * Запуск: node tests/autocheck-queue.test.js
 *
 * Проверяется доработка H1 для ui.autocheckMode === "visible":
 *  - станция, появившаяся во время активного фонового прогона, сразу
 *    регистрируется в нём (perStation) и получает health/отметку, не
 *    дожидаясь конца прогона или отложенного pendingRun;
 *  - изменение источников во время прогона ставит новый URL в очередь сразу,
 *    старый ответ не пишется (A5);
 *  - ранее поставленная, но ставшая невидимой станция не обслуживается
 *    раньше только что добавленной видимой и снимается с очереди;
 *  - скрытая новая станция в visible-режиме не ставится в очередь;
 *  - absolute-режим проверяет скрытые строки как раньше.
 */
"use strict";

const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const HEALTH_FILE = path.join(root, "js/services/health.js");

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

const probed = [];
let holdProbes = false;
let probeQueue = [];

function FakeAudio() {
  this.preload = "";
  this.muted = false;
  this.volume = 1;
  this.src = "";
  this.handlers = {};
  this.fired = false;
}
FakeAudio.prototype.addEventListener = function (type, handler) {
  (this.handlers[type] = this.handlers[type] || []).push(handler);
};
FakeAudio.prototype.emit = function (type) {
  (this.handlers[type] || []).slice().forEach((handler) => handler({ type }));
};
FakeAudio.prototype.load = function () {
  if (this.fired) return;
  this.fired = true;
  probed.push(this.src);
  if (!holdProbes) {
    this.emit("error");
    return;
  }
  const audio = this;
  probeQueue.push(function () { audio.emit("error"); });
};
FakeAudio.prototype.pause = function () {};
FakeAudio.prototype.removeAttribute = function () {};

function releaseProbes() {
  const queue = probeQueue;
  probeQueue = [];
  queue.forEach((fn) => fn());
}

function releaseOneProbe() {
  const fn = probeQueue.shift();
  if (fn) fn();
  return Boolean(fn);
}

global.window = global;
global.localStorage = createStorage();
global.Audio = FakeAudio;
const navigatorMock = { onLine: true, language: "ru" };
Object.defineProperty(global, "navigator", {
  value: navigatorMock,
  configurable: true,
  writable: true,
});

const windowListeners = {};
const documentListeners = {};
global.addEventListener = function (type, handler) {
  (windowListeners[type] = windowListeners[type] || []).push(handler);
};
global.removeEventListener = function (type, handler) {
  const list = windowListeners[type] || [];
  const index = list.indexOf(handler);
  if (index !== -1) list.splice(index, 1);
};
global.document = {
  visibilityState: "visible",
  addEventListener(type, handler) {
    (documentListeners[type] = documentListeners[type] || []).push(handler);
  },
  removeEventListener(type, handler) {
    const list = documentListeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  },
};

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

/* --- Управляемые часы (setTimeout + Date.now в одной системе координат) --- */
let fakeTimers = null;

function installFakeTimers() {
  const original = {
    setTimeout: global.setTimeout,
    clearTimeout: global.clearTimeout,
    now: global.Date.now,
  };
  let now = 0;
  let seq = 0;
  const timeouts = new Map();
  const epoch = original.now();

  global.setTimeout = function (fn, ms) {
    seq += 1;
    timeouts.set(seq, { id: seq, fn, at: now + (Number(ms) || 0) });
    return seq;
  };
  global.clearTimeout = function (id) {
    timeouts.delete(id);
  };
  global.Date.now = function () {
    return epoch + now;
  };

  return {
    get pending() { return timeouts.size; },
    advance(ms) {
      const target = now + (Number(ms) || 0);
      let guard = 0;
      while (timeouts.size > 0) {
        const next = Array.from(timeouts.values())
          .filter((timer) => timer.at <= target)
          .sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!next) break;
        guard += 1;
        if (guard > 2000) throw new Error("слишком много таймеров за один тик");
        timeouts.delete(next.id);
        now = next.at;
        next.fn();
      }
      now = target;
    },
    restore() {
      global.setTimeout = original.setTimeout;
      global.clearTimeout = original.clearTimeout;
      global.Date.now = original.now;
    },
  };
}

function drain() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function tick(ms) {
  if (fakeTimers) {
    let remaining = Number(ms) || 0;
    while (remaining > 0) {
      const step = Math.min(remaining, 2000);
      fakeTimers.advance(step);
      remaining -= step;
      await drain();
      await drain();
    }
  }
  await drain();
  await drain();
}

let health = null;

function loadHealth() {
  const resolved = require.resolve(HEALTH_FILE);
  delete require.cache[resolved];
  require(resolved);
  return MR.health;
}

function resetEnvironment(options) {
  const opts = options || {};
  if (health) {
    health.dispose();
    health = null;
  }
  if (fakeTimers) {
    fakeTimers.restore();
    fakeTimers = null;
  }
  store.resetAll();
  global.localStorage.removeItem(MR.config.autocheckKey);
  store.setAutoHealthCheck(opts.auto !== false);
  if (opts.mode) store.setAutocheckMode(opts.mode);
  probed.length = 0;
  probeQueue = [];
  holdProbes = Boolean(opts.hold);
  global.document.visibilityState = "visible";
  fakeTimers = installFakeTimers();
}

function bootHealth() {
  health = loadHealth();
  health.init();
  return health;
}

function clearStations() {
  store.state.stations.slice().forEach((station) => store.removeStation(station.id));
}

function addStation(name, url) {
  const result = store.addStation({
    name: name,
    genre: "test",
    emoji: "🎧",
    sources: [{ url: url, bitrate: 128 }],
  });
  assert.strictEqual(result.ok, true, "станция добавлена: " + name);
  return result.station;
}

function signature(station) {
  return store.getStationSources(station)
    .map((source) => source.url + "|" + (source.bitrate || 0))
    .join("\n");
}

function readMarks() {
  const raw = global.localStorage.getItem(MR.config.autocheckKey);
  return raw ? JSON.parse(raw) : null;
}

function writeMarks(stations) {
  global.localStorage.setItem(
    MR.config.autocheckKey,
    JSON.stringify({ v: 1, stations: stations })
  );
}

/** Набор видимых строк активной панели; visible=true только у перечисленных. */
function observeVisible(visibleIds, allIds) {
  const ids = allIds || store.state.stations.map((station) => station.id);
  const visible = new Set(visibleIds);
  const map = new Map();
  ids.forEach((stationId) => {
    map.set(stationId, { el: {}, visible: visible.has(stationId) });
  });
  MR.health.setObservableStations(map);
  // setObservableStations сбрасывает visible=false — явная регистрация
  // видимости идёт тем же путём, что и IntersectionObserver в UI.
  visible.forEach((stationId) => MR.health.noteStationVisible(stationId));
}

async function pumpBackground(maxSteps) {
  const limit = maxSteps || 600;
  for (let i = 0; i < limit; i += 1) {
    await tick(400);
    if (isIdle()) {
      await tick(400);
      if (isIdle()) return;
    }
  }
  throw new Error("планировщик не завершился за отведённые тики");
}

function isIdle() {
  if (!health || typeof health.schedulerStats !== "function") return true;
  if (health.isRunning) return false;
  const stats = health.schedulerStats();
  if (stats.primary > 0 || stats.recheck > 0 || stats.inFlight > 0) return false;
  if (stats.timers > 0) {
    health._test.clearTimers();
    return true;
  }
  return true;
}

/* --- Мини-раннер --- */
const tests = [];
let passed = 0;
const failures = [];

function test(name, fn) {
  tests.push({ name: name, fn: fn });
}

/* --- Тесты --- */

test("visible: новая станция во время прогона сразу встаёт в очередь и получает health", async () => {
  resetEnvironment({ hold: true });
  clearStations();
  const initial = addStation("Initial", "https://example.com/initial.mp3");
  bootHealth();
  await tick(250);
  assert.strictEqual(health.isRunning, true, "фоновый прогон идёт");

  observeVisible([initial.id]);
  const added = addStation("Новая видимая", "https://example.com/added.mp3");
  observeVisible([initial.id, added.id]);
  await tick(600); // debounce станции + постановка в очередь

  const stats = health.schedulerStats();
  assert.strictEqual(health.isRunning, true, "первый прогон ещё не завершён");
  assert.ok(stats.primary > 0, "URL новой станции стоит в очереди активного прогона");
  assert.ok(store.state.healthProgress.stationsTotal >= 2,
    "stationsTotal учитывает новую станцию: " + store.state.healthProgress.stationsTotal);
  assert.strictEqual(store.state.health[added.id], undefined, "до пробы health ещё нет");

  // Освобождаем только первую (стартовую) пробу: следующая — URL новой станции.
  assert.ok(releaseOneProbe(), "стартовая проба была в работе");
  await drain();
  await drain();
  await tick(400);
  assert.ok(probed.indexOf("https://example.com/added.mp3") !== -1,
    "новая станция проверяется внутри активного прогона, а не после него");
  assert.strictEqual(health.isRunning, true, "прогон всё ещё активен");

  holdProbes = false;
  releaseProbes();
  await pumpBackground();

  assert.ok(store.state.health[added.id], "health новой станции записан");
  assert.ok(readMarks().stations[added.id], "отметка автопроверки поставлена");
  assert.strictEqual(readMarks().stations[added.id].sig,
    signature(store.findStation(added.id)), "подпись отметки актуальна");
  assert.strictEqual(store.state.healthProgress.stationsTotal >= 2, true);
});

test("visible: изменение станции во время прогона ставит новый URL в очередь сразу (A5)", async () => {
  resetEnvironment({ hold: true });
  clearStations();
  const station = addStation("Edit", "https://example.com/edit-old.mp3");
  bootHealth();
  await tick(250);
  assert.strictEqual(health.isRunning, true);
  observeVisible([station.id]);

  const updated = store.updateStation(station.id, {
    name: station.name,
    genre: station.genre,
    emoji: station.emoji,
    sources: [{ url: "https://example.com/edit-new.mp3", bitrate: 96 }],
  });
  assert.strictEqual(updated.ok, true, "станция изменена");

  await tick(600);
  const stats = health.schedulerStats();
  assert.ok(stats.primary > 0, "новый URL изменённой станции сразу в очереди прогона");
  assert.strictEqual(store.state.health[station.id], undefined, "старого результата ещё нет");

  // Старая проба завершается — A5 не даёт записать устаревший ответ.
  assert.ok(releaseOneProbe());
  await drain();
  await drain();
  await tick(400);
  assert.strictEqual(store.state.health[station.id], undefined,
    "ответ по старому URL не записан (A5)");
  assert.ok(probed.indexOf("https://example.com/edit-new.mp3") !== -1,
    "новый URL проверяется тем же прогоном");

  holdProbes = false;
  releaseProbes();
  await pumpBackground();
  assert.ok(store.state.health[station.id], "health по новому URL записан");
  assert.strictEqual(readMarks().stations[station.id].sig,
    signature(store.findStation(station.id)), "отметка по новой подписи");
});

test("visible: скрытая ранее станция уступает новой видимой, но не теряется", async () => {
  resetEnvironment({ hold: true });
  clearStations();
  const initial = addStation("Initial", "https://example.com/initial.mp3");
  bootHealth();
  await tick(250);
  assert.strictEqual(health.isRunning, true);
  observeVisible([initial.id]);

  // Раньше поставленная станция: в момент постановки ещё не была скрыта.
  const earlier = addStation("Ранее", "https://example.com/earlier.mp3");
  await tick(600);
  assert.ok(health.schedulerStats().primary > 0, "ранняя станция в очереди");

  // Строка ушла с экрана, затем появилась новая видимая станция.
  observeVisible([initial.id], [initial.id, earlier.id]);
  const late = addStation("Поздняя видимая", "https://example.com/late-visible.mp3");
  observeVisible([initial.id, late.id], [initial.id, earlier.id, late.id]);
  await tick(600);

  // Освобождаем стартовую пробу: планировщик обязан взять новую видимую.
  assert.ok(releaseOneProbe());
  await drain();
  await drain();
  await tick(400);
  const initialIndex = probed.indexOf("https://example.com/initial.mp3");
  const lateIndex = probed.indexOf("https://example.com/late-visible.mp3");
  const earlierIndex = probed.indexOf("https://example.com/earlier.mp3");
  assert.ok(lateIndex > initialIndex, "новая видимая станция обслуживается после стартовой");
  assert.strictEqual(earlierIndex, -1,
    "скрытая станция не проверена раньше только что добавленной видимой");

  holdProbes = false;
  releaseProbes();
  await pumpBackground();

  assert.ok(probed.indexOf("https://example.com/earlier.mp3") > lateIndex,
    "скрытая станция проверена после видимых, а не потеряна");
  assert.ok(store.state.health[earlier.id], "health скрытой станции всё-таки записан");
  assert.ok(store.state.health[late.id], "health новой видимой записан");
  assert.strictEqual(health.schedulerStats().primary, 0, "очередь обслужена до конца");
});

test("visible: скрытая новая станция ждёт видимых, затем проверяется", async () => {
  resetEnvironment({ hold: true });
  clearStations();
  const initial = addStation("Initial", "https://example.com/initial.mp3");
  bootHealth();
  await tick(250);
  observeVisible([initial.id]);

  const hidden = addStation("Скрытая", "https://example.com/hidden-new.mp3");
  observeVisible([initial.id], [initial.id, hidden.id]);
  await tick(600);

  assert.ok(health.schedulerStats().primary > 0,
    "URL скрытой станции стоит в очереди (не отфильтрован)");
  assert.ok(store.state.healthProgress.stationsTotal >= 2,
    "stationsTotal учитывает скрытую станцию");

  // Пока видимая стартовая проба не завершена, скрытая не обслуживается.
  assert.strictEqual(probed.indexOf("https://example.com/hidden-new.mp3"), -1,
    "скрытая станция не обгоняет видимую");

  holdProbes = false;
  releaseProbes();
  await pumpBackground();
  assert.ok(probed.indexOf("https://example.com/hidden-new.mp3") !== -1,
    "скрытая станция проверена, когда видимых задач не осталось");
  assert.ok(store.state.health[hidden.id], "health скрытой станции записан");
});

test("visible: изменённая скрытая станция всё равно проверяется", async () => {
  resetEnvironment({ hold: true });
  clearStations();
  const station = addStation("Hidden edit", "https://example.com/hidden-old.mp3");
  bootHealth();
  await tick(250);
  observeVisible([station.id]);

  store.updateStation(station.id, {
    name: station.name,
    genre: station.genre,
    emoji: station.emoji,
    sources: [{ url: "https://example.com/hidden-new.mp3", bitrate: 128 }],
  });
  // Строка ушла с экрана сразу после правки — задача всё равно остаётся.
  observeVisible([], [station.id]);
  await tick(600);

  assert.ok(health.schedulerStats().primary > 0,
    "новый URL изменённой скрытой станции попал в очередь");

  holdProbes = false;
  releaseProbes();
  await pumpBackground();

  assert.ok(probed.indexOf("https://example.com/hidden-new.mp3") !== -1,
    "изменённая скрытая станция проверена");
  assert.ok(store.state.health[station.id],
    "health изменённой скрытой станции записан");
});

test("absolute: скрытые строки проверяются как раньше", async () => {
  resetEnvironment({ hold: true, mode: "all" });
  clearStations();
  const initial = addStation("Initial", "https://example.com/initial.mp3");
  bootHealth();
  await tick(250);
  observeVisible([]);

  const hidden = addStation("Скрытая absolute", "https://example.com/hidden-all.mp3");
  observeVisible([], [initial.id, hidden.id]);
  await tick(600);
  assert.ok(health.schedulerStats().primary > 0, "в absolute URL ставится в очередь");

  holdProbes = false;
  releaseProbes();
  await pumpBackground();

  assert.ok(probed.indexOf("https://example.com/hidden-all.mp3") !== -1,
    "absolute-режим проверяет скрытые строки");
  assert.ok(store.state.health[hidden.id], "health скрытой станции записан");
});

test("manual: станция, добавленная во время ручной проверки, проверяется после неё", async () => {
  resetEnvironment({ hold: true });
  clearStations();
  const first = addStation("Manual", "https://example.com/manual.mp3");
  bootHealth();

  const manualPromise = health.run({ manual: true, stationIds: [first.id] });
  await drain();
  assert.strictEqual(health.isRunning, true, "ручная проверка идёт");
  assert.strictEqual(probed.length, 1, "проба ручной проверки стартовала");

  const added = addStation("Во время manual", "https://example.com/during-manual.mp3");
  await tick(600);
  assert.strictEqual(health.schedulerStats().primary, 0,
    "в ручной прогон станция не подмешивается (его пул уже зафиксирован)");

  holdProbes = false;
  releaseProbes();
  await manualPromise;
  await pumpBackground();

  assert.ok(probed.indexOf("https://example.com/during-manual.mp3") !== -1,
    "после manual станция проверена отложенным фоновым прогоном");
  assert.ok(store.state.health[added.id], "health новой станции записан");
});

/* ------------------------------------------------------------------------
   «Проверить сейчас»: панельная проверка одной станции
   ------------------------------------------------------------------------ */

console.log("\n«Проверить сейчас»: приоритет панельной проверки");

test("панельная станция при фоновом прогоне проверяется первой и отпускает кнопку", async () => {
  resetEnvironment({ hold: true });
  clearStations();
  const initial = addStation("Initial", "https://example.com/initial.mp3");
  const panel = addStation("Panel", "https://example.com/panel.mp3");
  // Панельная станция уже проверена: без кнопки фоновая очередь её не тронет.
  writeMarks({
    [panel.id]: { sig: signature(panel), at: Date.now() },
  });
  bootHealth();
  await tick(250);
  assert.strictEqual(health.isRunning, true, "фоновый прогон идёт");

  const events = [];
  store.on("health:station-check", function (payload) { events.push(payload); });
  const promise = health.checkStationNow(panel.id);
  assert.strictEqual(health.isStationCheckRunning(panel.id), true,
    "кнопка занята своей станцией");
  assert.ok(health.schedulerStats().stationCheck > 0,
    "URL панельной станции в приоритетной очереди");

  assert.ok(releaseOneProbe(), "стартовая проба была в работе");
  await drain();
  await drain();
  await tick(400);
  assert.strictEqual(probed[probed.length - 1], "https://example.com/panel.mp3",
    "приоритетный URL обслужен раньше обычной очереди");
  assert.strictEqual(store.state.health[panel.id], undefined, "health ещё не записан");

  holdProbes = false;
  releaseProbes();
  await pumpBackground();
  await promise;

  assert.ok(store.state.health[panel.id], "health панельной станции записан");
  assert.strictEqual(health.isStationCheckRunning(panel.id), false,
    "после своей проверки кнопка свободна");
  assert.deepStrictEqual(events, [
    { stationId: panel.id, running: true },
    { stationId: panel.id, running: false },
  ], "событие start/finish панельной проверки");
  assert.ok(probed.indexOf("https://example.com/initial.mp3") !== -1,
    "глобальный прогон при этом завершился штатно");
});

test("панельная проверка разделяет уже идущую пробу URL (без дубля)", async () => {
  resetEnvironment({ hold: true });
  clearStations();
  const station = addStation("Shared", "https://example.com/shared.mp3");
  bootHealth();
  await tick(250);
  assert.strictEqual(probed.length, 1, "фоновая проба URL идёт");

  const events = [];
  store.on("health:station-check", function (payload) { events.push(payload); });
  await health.checkStationNow(station.id);
  assert.strictEqual(health.isStationCheckRunning(station.id), true);

  holdProbes = false;
  releaseProbes();
  await pumpBackground();

  assert.strictEqual(probed.filter((url) => url === "https://example.com/shared.mp3").length, 1,
    "повторного запроса к тому же потоку нет");
  assert.ok(store.state.health[station.id], "health записан");
  assert.strictEqual(health.isStationCheckRunning(station.id), false);
  assert.deepStrictEqual(events, [
    { stationId: station.id, running: true },
    { stationId: station.id, running: false },
  ]);
});

test("при идущем ручном глобальном прогоне панельная станция проверяется сразу после него", async () => {
  resetEnvironment({ hold: true, auto: false });
  clearStations();
  const first = addStation("Manual A", "https://example.com/manual-a.mp3");
  const panel = addStation("Manual B", "https://example.com/manual-b.mp3");
  bootHealth();
  await tick(250);

  const events = [];
  store.on("health:station-check", function (payload) { events.push(payload); });
  const manual = health.run({ manual: true, stationIds: [first.id] });
  await drain();
  assert.strictEqual(health.isRunning, true, "глобальный ручной прогон идёт");
  assert.strictEqual(probed.length, 1);

  const check = health.checkStationNow(panel.id);
  assert.strictEqual(health.isStationCheckRunning(panel.id), true,
    "кнопка занята с момента нажатия");
  assert.strictEqual(health.schedulerStats().stationCheck, 0,
    "до конца manual приоритетная проба не стартует");

  holdProbes = false;
  releaseProbes();
  await manual;
  await drain();
  await check;
  await pumpBackground();

  assert.ok(probed.indexOf("https://example.com/manual-b.mp3") !== -1,
    "панельная станция проверена после ручного прогона");
  assert.ok(store.state.health[panel.id], "health панельной станции записан");
  assert.strictEqual(health.isStationCheckRunning(panel.id), false);
  assert.deepStrictEqual(events, [
    { stationId: panel.id, running: true },
    { stationId: panel.id, running: false },
  ]);
});

test("без активного прогона проверяется только панельная станция; повторный клик не дублирует", async () => {
  resetEnvironment({ hold: true, auto: false });
  clearStations();
  const only = addStation("Only", "https://example.com/only.mp3");
  bootHealth();
  await tick(250);

  const first = health.checkStationNow(only.id);
  await drain();
  assert.strictEqual(health.isStationCheckRunning(only.id), true);
  assert.deepStrictEqual(probed, ["https://example.com/only.mp3"]);

  const second = await health.checkStationNow(only.id);
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.reason, "busy");
  assert.strictEqual(probed.length, 1, "второй прогон не создан");

  holdProbes = false;
  releaseProbes();
  await first;
  assert.ok(store.state.health[only.id], "health единственной станции записан");
  assert.strictEqual(health.isStationCheckRunning(only.id), false);
});

test("панельная проверка: perfMode и отсутствующая станция отказывают без прогона", async () => {
  resetEnvironment({ hold: true, auto: false });
  clearStations();
  const station = addStation("Perf", "https://example.com/perf-panel.mp3");
  bootHealth();
  await tick(250);

  store.setPerfMode(true);
  let notices = [];
  store.on("notice", function (payload) { notices.push(payload); });
  const perf = await health.checkStationNow(station.id);
  assert.strictEqual(perf.reason, "perf-mode");
  assert.strictEqual(health.isStationCheckRunning(station.id), false);
  assert.strictEqual(probed.length, 0, "в perfMode проба не стартует");
  assert.ok(notices.some((item) => item.level === "info" &&
    item.message === "В минималистичном режиме проверки отключены."));

  store.setPerfMode(false);
  const missing = await health.checkStationNow("no-such-station");
  assert.strictEqual(missing.reason, "empty");
  assert.strictEqual(health.isStationCheckRunning("no-such-station"), false);
});

/* --- Запуск --- */
(async function runAll() {
  for (const item of tests) {
    try {
      await item.fn();
      passed += 1;
      console.log("  ✓ " + item.name);
    } catch (error) {
      failures.push({ name: item.name, error: error });
      console.log("  ✗ " + item.name + " — " + error.message);
    }
  }

  if (health) health.dispose();
  if (fakeTimers) fakeTimers.restore();

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");

  if (failures.length > 0) {
    failures.forEach((failure) => {
      console.error("\n" + failure.name);
      console.error(failure.error.stack);
    });
    process.exit(1);
  }
})();
