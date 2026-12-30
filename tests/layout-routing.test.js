/**
 * tests/layout-routing.test.js — T13: маршрутизация и capabilities.
 *
 * Запуск: node tests/layout-routing.test.js
 *
 * Проверяется:
 *  1. статически: в общих js/ui/*.js (кроме layouts/ и pult/) нет прямых
 *     проверок представлений — MR.pult., "console", "cards",
 *     dataset.layout. Исключение — stations.js: владелец набора строк health
 *     закреплён контрактом T05 ("cards") и проверяется отдельным
 *     health-observability.test.js; файл вне allow-list T13. У stations.js
 *     проверяются только MR.pult./dataset.layout (T17: переходный фасад
 *     удалён, проверять его больше нечего);
 *  2. views.js переводит view:* через MR.layouts.route("openView", view);
 *  3. shortcuts.js переводит поиск через MR.layouts.route("focusSearch");
 *  4. visualizer рисует полосу через MR.layouts.route("drawStream", analysis);
 *  5. route() несуществующего метода → false (а не исключение);
 *  6. capabilities() возвращает замороженный объект и не бросает;
 *  7. смена capabilities меняет поведение визуализатора (шпион): активный
 *     адаптер с streamWave/без backgroundVisualizer получает drawStream,
 *     «Карточки» — прежний фон/мини-спектр.
 */
"use strict";

const path = require("path");
const fs = require("fs");
const assert = require("assert");
const harness = require("./_harness.js");

const ROOT = path.resolve(__dirname, "..");
const UI_DIR = path.join(ROOT, "js", "ui");

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), "utf8");
}

let passed = 0;
const failures = [];

function brief(error) {
  const message = error && (error.message || String(error)) || "ошибка";
  return String(message).split(/\r?\n/)[0];
}

function test(name, fn) {
  try {
    fn();
    passed += 1;
    process.stdout.write("  \u2713 " + name + "\n");
  } catch (error) {
    failures.push({ name: name, error: error });
    process.stdout.write("  \u2717 " + name + " \u2014 " + brief(error) + "\n");
  }
}

/** Полный запрет прямых знаний о представлениях. */
const FORBIDDEN = /MR\.pult\.|["']console["']|["']cards["']|dataset\.layout/;
/** stations.js: литералы "console"/"cards" закреплены контрактом T05. */
const STATIONS_FORBIDDEN = /MR\.pult\.|dataset\.layout/;
/* --------------------------------------------------------------------------
   1–4. Статические контракты T13
   -------------------------------------------------------------------------- */

test("1. общие модули js/ui/*.js и visualizer не знают названий представлений", function () {
  const files = fs.readdirSync(UI_DIR)
    .filter(function (name) { return name.endsWith(".js"); })
    .sort();
  assert.ok(files.length > 0, "js/ui: нет .js файлов");

  files.forEach(function (name) {
    const source = read("js/ui/" + name);
    const pattern = name === "stations.js" ? STATIONS_FORBIDDEN : FORBIDDEN;
    const match = pattern.exec(source);
    assert.strictEqual(match, null,
      "js/ui/" + name + ": прямой признак представления «" + (match && match[0]) + "»");
  });

  const visualizer = read("js/visualizer/index.js");
  const match = FORBIDDEN.exec(visualizer);
  assert.strictEqual(match, null,
    "js/visualizer/index.js: прямой признак представления «" + (match && match[0]) + "»");
});

test("2. views.js: view:* маршрутизируется через route(\"openView\")", function () {
  const source = read("js/ui/views.js");
  assert.ok(/MR\.layouts\.route\("openView",\s*view\)/.test(source),
    "нет вызова MR.layouts.route(\"openView\", view)");
});

test("3. shortcuts.js: поиск маршрутизируется через route(\"focusSearch\")", function () {
  const source = read("js/ui/shortcuts.js");
  assert.ok(/MR\.layouts\.route\("focusSearch"\)/.test(source),
    "нет вызова MR.layouts.route(\"focusSearch\")");
});

test("4. visualizer рисует полосу через route(\"drawStream\", analysis)", function () {
  const source = read("js/visualizer/index.js");
  assert.ok(/route\("drawStream",\s*analysis\)/.test(source),
    "нет вызова MR.layouts.route(\"drawStream\", analysis)");
});

/* --------------------------------------------------------------------------
   Мини-стенд MR.layouts: настоящий manager.js против фейкового стора
   -------------------------------------------------------------------------- */

function bootLayouts(initial) {
  harness.installGlobals();
  delete global.MR;

  const MR = (global.MR = {});
  const store = {
    state: { ui: { layout: initial || "console" } },
    on: function () { return function () {}; },
    setLayout: function (id) {
      store.state.ui.layout = id;
      return id;
    },
  };
  MR.store = store;
  MR.config = {
    layouts: ["console", "cards"],
    views: ["stations", "favorites", "equalizer", "recordings"],
  };

  harness.loadModules("js/ui/layouts/manager.js", { fresh: true });
  return { MR: MR, store: store };
}

function adapter(id, capabilities, extra) {
  return Object.assign({
    id: id,
    label: id,
    capabilities: capabilities || {},
    init: function () {},
    activate: function () {},
    deactivate: function () {},
  }, extra || {});
}

/* --------------------------------------------------------------------------
   5–6. Контракт route()/capabilities()
   -------------------------------------------------------------------------- */

test("5. route() несуществующего метода возвращает false", function () {
  const boot = bootLayouts("console");
  boot.MR.layouts.register(adapter("console", {}, {
    openView: function (view) { return view === "favorites"; },
  }));
  boot.MR.layouts.init();

  assert.strictEqual(boot.MR.layouts.activeId(), "console", "активен не console");
  assert.strictEqual(boot.MR.layouts.route("drawStream"), false,
    "route() без метода должно быть false");
  assert.strictEqual(boot.MR.layouts.route("openView", "favorites"), true,
    "route() существующего метода должно быть true");
});

test("6. capabilities() заморожен и не бросает", function () {
  const boot = bootLayouts("console");
  boot.MR.layouts.register(adapter("console", { panelHost: true }, {}));
  boot.MR.layouts.init();

  const caps = boot.MR.layouts.capabilities();
  assert.ok(caps && typeof caps === "object", "capabilities() вернул не объект");
  assert.strictEqual(Object.isFrozen(caps), true, "capabilities() не заморожен");
  assert.strictEqual(caps.panelHost, true, "capabilities() потерял поле адаптера");
  assert.throws(function () { caps.panelHost = false; }, TypeError,
    "запись в capabilities() не бросила");

  let next = null;
  assert.doesNotThrow(function () { next = boot.MR.layouts.capabilities(); },
    "повторный capabilities() бросил");
  assert.ok(next && typeof next === "object", "повторный capabilities() вернул не объект");
});

/* --------------------------------------------------------------------------
   7. Смена capabilities меняет поведение визуализатора (шпион)
   -------------------------------------------------------------------------- */

function bootVisualizer(initial) {
  harness.installGlobals();
  delete global.MR;

  const MR = (global.MR = {});
  const spy = { stream: [], bg: 0, idle: 0 };
  const store = {
    state: {
      ui: {
        layout: initial,
        bgEnabled: true,
        perfMode: false,
        mode: "spectrum",
        miniMode: "bars",
      },
      playback: { isPlaying: false },
    },
    on: function () { return function () {}; },
    setLayout: function (id) { store.state.ui.layout = id; return id; },
    isPerfModeActive: function () { return Boolean(store.state.ui.perfMode); },
    isPerfModeAvailable: function () { return true; },
  };

  MR.store = store;
  MR.config = { layouts: ["console", "cards"] };
  MR.utils = { prefersReducedMotion: function () { return true; }, clamp: function (v) { return v; } };
  MR.dom = { $: function () { return null; }, setText: function () {} };
  MR.mini = {
    init: function () {}, setMode: function () {},
    draw: function () {}, drawIdle: function () { spy.idle += 1; },
    dispose: function () {},
  };
  MR.bg = {
    init: function () {}, setMode: function () {},
    draw: function () { spy.bg += 1; }, dispose: function () {},
  };
  MR.commands = { registerMany: function () {} };
  MR.analyser = { read: function () { return null; } };

  harness.loadModules("js/ui/layouts/manager.js", { fresh: true });
  MR.layouts.register(adapter("console", {
    backgroundVisualizer: false,
    fullscreenVisualizer: false,
    streamWave: true,
  }, {
    drawStream: function (analysis) { spy.stream.push(analysis); return true; },
  }));
  MR.layouts.register(adapter("cards", {
    backgroundVisualizer: true,
    fullscreenVisualizer: true,
    streamWave: true,
  }, {}));
  MR.layouts.init();

  harness.loadModules("js/visualizer/index.js", { fresh: true });
  MR.visualizer.init();
  return { MR: MR, store: store, spy: spy };
}

test("7. capabilities меняют поведение визуализатора (streamWave vs фон)", function () {
  const boot = bootVisualizer("console");
  assert.strictEqual(boot.spy.stream.length, 1,
    "«Пульт»: визуализатор не вызвал route(\"drawStream\")");
  assert.strictEqual(boot.spy.stream[0], null,
    "«Пульт»: drawStream получил не null");
  assert.strictEqual(boot.spy.bg, 0,
    "«Пульт»: фоновая визуализация не должна рисоваться");

  boot.store.state.ui.layout = "cards";
  boot.MR.layouts.apply();
  assert.strictEqual(boot.MR.layouts.activeId(), "cards", "не переключились на cards");
  boot.MR.visualizer.setPerfMode();

  assert.strictEqual(boot.spy.stream.length, 1,
    "«Карточки»: route(\"drawStream\") не должен вызываться");
  assert.strictEqual(boot.spy.bg, 1,
    "«Карточки»: фоновая визуализация не нарисована после смены capabilities");
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

const failed = failures.length;
process.stdout.write("\nlayout-routing: " + passed + " passed, " + failed + " failed\n");
if (failed) process.exitCode = 1;
