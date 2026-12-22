/**
 * tests/mock-layout.test.js — T15: третье представление подключается без
 * правок ядра.
 *
 * Запуск: node tests/mock-layout.test.js
 *
 * Адаптер "mock" объявлен ЦЕЛИКОМ В ЭТОМ ТЕСТЕ (не в js/): тест вызывает
 * публичный MR.layouts.register(), добавляет id в конфигурацию
 * MR.config.layouts (конфигурация, не код; восстанавливается в finally) и
 * проверяет полный цикл: setLayout("mock") → activate(), data-layout="mock",
 * capabilities() моковые, route("openView") → mock.openView, возврат в
 * console → deactivate(). Отдельная проверка: в js/ui/layouts/* нет
 * специальной поддержки "mock" — ядро о третьем виде не знает.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const harness = require("./_harness.js");

const ROOT = path.resolve(__dirname, "..");

const CORE_MODULES = [
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/backgrounds.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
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

/* --------------------------------------------------------------------------
   Адаптер третьего представления — только в тесте
   -------------------------------------------------------------------------- */

function createMockAdapter() {
  const calls = { init: 0, activate: 0, deactivate: 0, openView: [] };
  const capabilities = {
    backgroundVisualizer: true,
    fullscreenVisualizer: false,
    streamWave: false,
    rowReorder: true,
    timeMachine: true,
    voiceSearch: true,
    panelHost: true,
    inlineHealthProgress: true,
    settingsSurface: "mock",
    iconSet: "mock-emoji",
  };

  return {
    calls: calls,
    capabilities: capabilities,
    adapter: {
      id: "mock",
      label: "Мок-представление",
      capabilities: capabilities,
      init: function () { calls.init += 1; },
      activate: function () { calls.activate += 1; },
      deactivate: function () { calls.deactivate += 1; },
      openView: function (view) {
        calls.openView.push(view);
        return true;
      },
    },
  };
}

/* --------------------------------------------------------------------------
   Стенд и сценарий переключения
   -------------------------------------------------------------------------- */

function boot() {
  const env = harness.installGlobals();
  delete global.MR;

  harness.loadModules(CORE_MODULES, { fresh: true });
  const MR = global.MR;
  MR.store.init();
  MR.commands = { run: function () { return false; }, register: function () {}, registerMany: function () {} };
  MR.toast = { info: function () {}, success: function () {}, error: function () {}, warning: function () {} };
  MR.modal = { hasOpen: false, isOpen: function () { return false; }, open: function () {}, close: function () {} };

  harness.loadModules(LAYOUT_MODULES, { fresh: true });
  MR.layouts.init();
  return { MR: MR, store: MR.store, doc: env.document, html: env.document.documentElement };
}

/**
 * Регистрация mock, включение в config.layouts, переключение туда/обратно.
 * config.layouts восстанавливается в finally при любом исходе.
 */
function runScenario(app) {
  const MR = app.MR;
  const store = app.store;
  const mock = createMockAdapter();
  const savedLayouts = MR.config.layouts.slice();
  const beforeList = MR.layouts.list();
  const result = { mock: mock, beforeList: beforeList };

  MR.config.layouts.push("mock");
  try {
    result.registered = MR.layouts.register(mock.adapter);
    result.afterList = MR.layouts.list();
    result.registeredAdapter = MR.layouts.get("mock");

    store.setLayout("mock");
    result.layoutDuring = store.state.ui.layout;
    result.activeDuring = MR.layouts.activeId();
    result.attrDuring = app.html.dataset.layout;
    result.isActiveDuring = MR.layouts.isActive("mock");
    result.capabilitiesDuring = MR.layouts.capabilities();
    result.routeOpenView = MR.layouts.route("openView", "stats");
    result.routeMissing = MR.layouts.route("drawStream");

    store.setLayout("console");
    result.layoutAfter = store.state.ui.layout;
    result.activeAfter = MR.layouts.activeId();
    result.attrAfter = app.html.dataset.layout;
    result.capabilitiesAfter = MR.layouts.capabilities();
  } finally {
    MR.config.layouts.length = 0;
    savedLayouts.forEach(function (id) { MR.config.layouts.push(id); });
  }

  result.configAfter = MR.config.layouts.slice();
  return result;
}

try {
  prepared = runScenario(boot());
} catch (error) {
  prepareError = error;
}

process.stdout.write("\nMockLayout: третье представление без правок ядра (T15)\n");

/* --------------------------------------------------------------------------
   1–5. Контракт подключения
   -------------------------------------------------------------------------- */

test("1. register(mock) → true, адаптер попал в list() после console/cards", function (state) {
  assert.strictEqual(state.registered, true, "MR.layouts.register(mock) вернул false");
  assert.deepStrictEqual(state.beforeList, ["console", "cards"], "до регистрации в реестре не 2 адаптера");
  assert.deepStrictEqual(state.afterList, ["console", "cards", "mock"],
    "mock не встал в конец list() по порядку config.layouts");
  assert.strictEqual(state.registeredAdapter, state.mock.adapter,
    "get(\"mock\") вернул не зарегистрированный адаптер");
  assert.strictEqual(state.mock.calls.init, 1, "mock.init(ctx) вызван не один раз");
});

test("2. setLayout(\"mock\") активирует адаптер и пишет data-layout=\"mock\"", function (state) {
  assert.strictEqual(state.layoutDuring, "mock", "store.state.ui.layout не mock");
  assert.strictEqual(state.activeDuring, "mock", "MR.layouts.activeId() не mock");
  assert.strictEqual(state.attrDuring, "mock", "data-layout не mock");
  assert.strictEqual(state.isActiveDuring, true, "isActive(\"mock\") ложно");
  assert.strictEqual(state.mock.calls.activate, 1, "mock.activate() вызван не один раз");
});

test("3. capabilities() отдаёт моковые возможности, объект заморожен", function (state) {
  const caps = state.capabilitiesDuring;
  assert.ok(caps && typeof caps === "object", "capabilities() вернул не объект");
  assert.strictEqual(Object.isFrozen(caps), true, "capabilities() mock не заморожен");
  assert.strictEqual(caps.settingsSurface, "mock", "settingsSurface не из mock");
  assert.strictEqual(caps.iconSet, "mock-emoji", "iconSet не из mock");
  assert.strictEqual(caps.panelHost, true, "panelHost не из mock");
  assert.strictEqual(caps.fullscreenVisualizer, false, "fullscreenVisualizer не из mock");
  assert.strictEqual(caps.voiceSearch, true, "voiceSearch не из mock");
  assert.throws(function () { caps.iconSet = "console"; }, TypeError,
    "запись в capabilities() mock не бросила");
});

test("4. view:* маршрутизируется в mock.openView, отсутствующий метод → false", function (state) {
  assert.strictEqual(state.routeOpenView, true, "route(\"openView\") не дошёл до mock");
  assert.deepStrictEqual(state.mock.calls.openView, ["stats"],
    "mock.openView получил не тот view: " + JSON.stringify(state.mock.calls.openView));
  assert.strictEqual(state.routeMissing, false,
    "route() отсутствующего у mock метода должен быть false");
});

test("5. возврат в console деактивирует mock и восстанавливает атрибут/конфиг", function (state) {
  assert.strictEqual(state.mock.calls.deactivate, 1, "mock.deactivate() вызван не один раз");
  assert.strictEqual(state.layoutAfter, "console", "ui.layout не вернулся в console");
  assert.strictEqual(state.activeAfter, "console", "activeId() не вернулся в console");
  assert.strictEqual(state.attrAfter, "console", "data-layout не вернулся в console");
  assert.strictEqual(state.capabilitiesAfter.settingsSurface, "console",
    "capabilities() после возврата не от console");
  assert.deepStrictEqual(state.configAfter, ["console", "cards"],
    "MR.config.layouts не восстановлен в finally");
  assert.ok(state.configAfter.indexOf("mock") === -1, "config.layouts всё ещё содержит mock");
});

/* --------------------------------------------------------------------------
   6. Ядро не знает о mock
   -------------------------------------------------------------------------- */

test("6. в js/ui/layouts/* нет специальной поддержки mock", function () {
  const files = ["manager.js", "cards.js", "console.js"];
  files.forEach(function (name) {
    const source = fs.readFileSync(path.join(ROOT, "js", "ui", "layouts", name), "utf8");
    const match = /mock/i.exec(source);
    assert.strictEqual(match, null,
      "js/ui/layouts/" + name + ": найдено «" + (match && match[0]) + "» — ядро правилось под mock");
  });
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

const failed = failures.length;
process.stdout.write("\nmock-layout: " + passed + " passed, " + failed + " failed\n");
if (failed) {
  failures.forEach(function (failure) {
    process.stderr.write("  \u2717 " + failure.name + "\n");
    process.stderr.write(failure.error.stack + "\n");
  });
  process.exitCode = 1;
}
