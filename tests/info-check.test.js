/**
 * tests/info-check.test.js — кнопка «Проверить сейчас» панели
 * «Источники и сеть» проверяет все источники ТЕКУЩЕЙ станции.
 *
 * Запуск: node tests/info-check.test.js
 *
 *  - health:check-station → health.checkStationNow(id) (панельная проверка);
 *  - пункт меню health:check по-прежнему зовёт run без stationIds (все станции);
 *  - без текущей станции — info-тост и run не вызывается;
 *  - aria-busy/disabled/«Проверка…» — только своя панельная проверка,
 *    глобальный healthProgress.running кнопку не занимает;
 *  - статический контракт index.html: #recheck-btn = health:check-station,
 *    пункт меню = health:check.
 */
"use strict";

const path = require("path");
const fs = require("fs");
const assert = require("assert");
const harness = require("./_harness.js");

const HTML = [
  '<button id="recheck-btn" type="button" data-command="health:check-station">',
  '<span id="recheck-label">Проверить сейчас</span></button>',
  '<div id="info-sources"></div>',
  '<div id="info-connection"></div>',
  '<div id="info-connection-state"></div>',
  '<div id="info-source"></div>',
  '<div id="info-bitrate"></div>',
  '<div id="info-playback"></div>',
  '<div id="info-health"></div>',
  '<div id="info-quality"></div>',
].join("");

const CORE_MODULES = [
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/backgrounds.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/core/lifecycle.js",
];

let out = function (text) { console.log(text); };
let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    out("  ✓ " + name);
  } catch (error) {
    failures.push({ name: name, error: error });
    out("  ✗ " + name + " — " + (error && error.message ? error.message : error));
  }
}

function boot() {
  harness.installGlobals({ html: HTML });
  delete global.MR;
  harness.loadModules(CORE_MODULES, { fresh: true });

  const MR = global.MR;
  const store = MR.store;
  store.init();
  global.document.visibilityState = "visible";

  const state = {
    commands: new Map(),
    runs: [],
    checks: [],
    toasts: [],
    stationCheckId: null,
  };
  MR.commands = {
    register: function (name, fn) { state.commands.set(name, fn); },
    run: function (name, arg) {
      const fn = state.commands.get(name);
      return fn ? fn(arg || {}) : null;
    },
    has: function (name) { return state.commands.has(name); },
  };
  MR.toast = {
    info: function (message) { state.toasts.push({ level: "info", message: message }); },
    success: function () {},
    warning: function () {},
    error: function () {},
  };
  MR.health = {
    run: function (options) {
      state.runs.push(options);
      return Promise.resolve({ ok: true });
    },
    checkStationNow: function (stationId) {
      state.checks.push(stationId);
      state.stationCheckId = stationId;
      return Promise.resolve({ ok: true });
    },
    isStationCheckRunning: function (stationId) {
      return state.stationCheckId === stationId;
    },
  };

  harness.loadModules(["js/ui/info.js"], { fresh: true });
  MR.infoUI.init();

  return { MR: MR, store: store, state: state, doc: global.document };
}

out("\n«Проверить сейчас»: источники текущей станции");

test("кнопка панели вызывает checkStationNow ровно с id текущей станции", function () {
  const app = boot();
  const station = app.store.state.stations[1];
  app.store.setPlayback({ stationId: station.id });

  app.MR.commands.run("health:check-station");

  assert.deepStrictEqual(app.state.checks, [station.id],
    "checkStationNow вызван с id текущей станции");
  assert.strictEqual(app.state.runs.length, 0, "глобальный run не вызывается");
  app.MR.infoUI.dispose();
});

test("пункт меню health:check по-прежнему проверяет все станции", function () {
  const app = boot();
  app.store.setPlayback({ stationId: app.store.state.stations[0].id });

  app.MR.commands.run("health:check");

  assert.strictEqual(app.state.runs.length, 1);
  assert.strictEqual(app.state.runs[0].manual, true);
  assert.strictEqual(app.state.runs[0].stationIds, undefined,
    "без stationIds — вся коллекция");
  app.MR.infoUI.dispose();
});

test("без текущей станции — info-тост и run не вызывается", function () {
  const app = boot();
  app.store.setPlayback({ stationId: null });

  app.MR.commands.run("health:check-station");

  assert.strictEqual(app.state.runs.length, 0, "run не вызван");
  assert.strictEqual(app.state.toasts.length, 1, "один info-тост");
  assert.strictEqual(app.state.toasts[0].level, "info");
  assert.strictEqual(app.state.toasts[0].message, "Нет станции для проверки.");
  app.MR.infoUI.dispose();
});

test("кнопка занята только своей панельной проверкой, не глобальным прогрессом", function () {
  const app = boot();
  const station = app.store.state.stations[1];
  app.store.setPlayback({ stationId: station.id });
  const button = app.doc.querySelector("#recheck-btn");
  const label = app.doc.querySelector("#recheck-label");

  // Чужой/глобальный прогон: progress.running=true, но панельная станция не та.
  app.store.setHealthProgress({ running: true });
  assert.strictEqual(button.getAttribute("aria-busy"), "false",
    "глобальный прогресс не занимает кнопку");
  assert.strictEqual(label.textContent, "Проверить сейчас");
  assert.strictEqual(Boolean(button.disabled), false);

  // Своя панельная проверка: busy + disabled + подпись.
  app.state.stationCheckId = station.id;
  app.store.emit("health:station-check", { stationId: station.id, running: true });
  assert.strictEqual(button.getAttribute("aria-busy"), "true");
  assert.strictEqual(Boolean(button.disabled), true);
  assert.strictEqual(label.textContent, "Проверка…");

  // Завершение своей проверки возвращает обычное состояние.
  app.state.stationCheckId = null;
  app.store.emit("health:station-check", { stationId: station.id, running: false });
  assert.strictEqual(button.getAttribute("aria-busy"), "false");
  assert.strictEqual(Boolean(button.disabled), false);
  assert.strictEqual(label.textContent, "Проверить сейчас");
  app.MR.infoUI.dispose();
});

test("индикация не переносится на другую станцию; без станции кнопка disabled", function () {
  const app = boot();
  const first = app.store.state.stations[1];
  const second = app.store.state.stations[2];
  app.store.setPlayback({ stationId: first.id });
  const button = app.doc.querySelector("#recheck-btn");

  app.state.stationCheckId = first.id;
  app.store.emit("health:station-check", { stationId: first.id, running: true });
  assert.strictEqual(button.getAttribute("aria-busy"), "true");

  app.store.setPlayback({ stationId: second.id });
  assert.strictEqual(button.getAttribute("aria-busy"), "false",
    "индикация старой станции не переносится на новую");

  app.store.setPlayback({ stationId: null });
  assert.strictEqual(Boolean(button.disabled), true,
    "без текущей станции кнопка недоступна");
  app.MR.infoUI.dispose();
});

test("index.html: панель — health:check-station, меню — health:check", function () {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const button = html.match(/<button[^>]*id="recheck-btn"[^>]*>/);
  assert.ok(button, "кнопка #recheck-btn есть в разметке");
  assert.ok(/data-command="health:check-station"/.test(button[0]),
    "кнопка панели использует health:check-station");
  const menu = html.match(/<button[^>]*data-command="health:check"[^>]*>/);
  assert.ok(menu, "пункт меню health:check остался");
});

if (failures.length > 0) {
  failures.forEach((failure) => {
    console.error("\n" + failure.name);
    console.error(failure.error.stack);
  });
}
console.log("\n" + passed + " passed, " + failures.length + " failed\n");
process.exitCode = failures.length > 0 ? 1 : 0;
