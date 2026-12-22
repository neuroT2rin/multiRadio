/**
 * tests/layout-freeze.test.js — T12: заморозка неактивного представления.
 *
 * Запуск: node tests/layout-freeze.test.js
 *
 * Проверяется поведение настоящих модулей «Карточек» (js/ui/stations.js,
 * js/ui/info.js) под управлением адаптера js/ui/layouts/cards.js:
 *  1. после setActive(false) изменение станций не перерисовывает список;
 *  2. после setActive(true) — ровно один render, затем события снова доходят;
 *  3. 60-секундный таймер info не тикает в фоне и перезапускается при активации;
 *  4. rowObserver.disconnect() вызван при заморозке;
 *  5. reorder.detach() вызван для каждой ручки attach();
 *  6. двойной setActive(false) не бросает;
 *  7. 10 циклов freeze/unfreeze не накапливают подписки store.
 *
 * «Render» измеряется фактической записью в DOM списка (#stations-list):
 * внутреннюю функцию render() нельзя подменить шпионом снаружи, а запись
 * innerHTML — и есть наблюдаемый результат полной перерисовки.
 */
"use strict";

const path = require("path");
const assert = require("assert");
const harness = require("./_harness.js");

const HTML = [
  '<div id="stations-list"></div>',
  '<div id="favorites-list"></div>',
  '<div id="stations-empty"></div>',
  '<div id="favorites-empty"></div>',
  '<div id="info-sources"></div>',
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
let failures = [];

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

/**
 * Поднимает минимальное приложение: стор, «Карточки», станции и info.
 * Адаптер cards.init() получает стартовую компоновку console, поэтому сразу
 * замораживает модули — как это происходит в приложении при загрузке.
 */
function boot() {
  harness.installGlobals({ html: HTML });
  delete global.MR;

  // Stub IntersectionObserver: нужен реальный disconnect() для проверки.
  let lastObserver = null;
  global.IntersectionObserver = function FakeIntersectionObserver(callback) {
    this.callback = callback;
    this.observeCalls = 0;
    this.disconnectCalls = 0;
    this.observe = function () { this.observeCalls += 1; };
    this.unobserve = function () {};
    this.disconnect = function () { this.disconnectCalls += 1; };
    lastObserver = this;
  };

  harness.loadModules(CORE_MODULES, { fresh: true });
  const MR = global.MR;
  MR.store.init();
  global.document.visibilityState = "visible";

  const state = {
    attachCalls: 0,
    detachCalls: 0,
  };

  MR.commands = {
    register: function () {},
    registerMany: function () {},
    run: function () {},
  };
  MR.toast = {
    info: function () {},
    success: function () {},
    error: function () {},
    warning: function () {},
  };
  MR.modal = { hasOpen: false };
  MR.health = {
    run: function () {},
    noteStationVisible: function () {},
    noteStationHidden: function () {},
    setObservableStations: function () {},
  };
  MR.reorder = {
    isBusy: function () { return false; },
    isDragging: function () { return false; },
    attach: function () {
      state.attachCalls += 1;
      return function detach() { state.detachCalls += 1; };
    },
  };

  let adapter = null;
  MR.layouts = {
    register: function (registered) { adapter = registered; },
  };

  harness.loadModules(["js/ui/stations.js", "js/ui/info.js"], { fresh: true });
  MR.stationsUI.init();
  MR.infoUI.init();

  harness.loadModules(["js/ui/layouts/cards.js"], { fresh: true });
  assert.ok(adapter && typeof adapter.init === "function", "адаптер cards не зарегистрирован");
  adapter.init({ store: MR.store, config: MR.config, layouts: MR.layouts });

  return {
    MR: MR,
    store: MR.store,
    doc: global.document,
    adapter: adapter,
    state: state,
    observer: function () { return lastObserver; },
  };
}

/** Счётчик записей innerHTML — наблюдаемый признак полного render(). */
function spyListWrites(node) {
  const proto = Object.getPrototypeOf(node);
  const descriptor = Object.getOwnPropertyDescriptor(proto, "innerHTML");
  assert.ok(descriptor && descriptor.set, "у FakeNode нет innerHTML.set");
  let writes = 0;

  Object.defineProperty(node, "innerHTML", {
    configurable: true,
    enumerable: true,
    get: function () { return descriptor.get.call(this); },
    set: function (value) {
      writes += 1;
      descriptor.set.call(this, value);
    },
  });

  return {
    count: function () { return writes; },
    reset: function () { writes = 0; },
  };
}

out("\nЗаморозка неактивного представления (T12)");

test("1. setActive(false): изменение stations не перерисовывает список", function () {
  const app = boot();
  app.adapter.activate();

  const list = app.doc.querySelector("#stations-list");
  const writes = spyListWrites(list);
  app.adapter.setActive(false);
  writes.reset();

  app.store.emit("stations");
  harness.flushTimers(100);

  assert.strictEqual(writes.count(), 0, "скрытый список перерисовался");
});

test("2. setActive(true): ровно один render, затем подписка снова работает", function () {
  const app = boot();
  const list = app.doc.querySelector("#stations-list");
  const writes = spyListWrites(list);

  app.adapter.setActive(false);
  writes.reset();
  app.adapter.activate();
  assert.strictEqual(writes.count(), 1, "активация должна дать ровно один render");

  app.store.emit("stations");
  harness.flushTimers(100);
  assert.strictEqual(writes.count(), 2, "после активации события stations должны доходить");
});

test("3. таймер info не тикает в фоне и перезапускается при активации", function () {
  const app = boot();
  const store = app.store;
  const original = store.getHealthSummary.bind(store);
  let calls = 0;
  store.getHealthSummary = function () {
    calls += 1;
    return original();
  };

  const before = calls;
  harness.flushTimers(60000);
  assert.strictEqual(calls, before, "60-секундный таймер info тикал в фоне");

  app.adapter.activate();
  const afterActivate = calls;
  harness.flushTimers(60000);
  assert.ok(calls > afterActivate, "после активации таймер info не перезапустился");
});

test("4. при заморозке вызван rowObserver.disconnect()", function () {
  const app = boot();
  app.adapter.activate();

  const observer = app.observer();
  assert.ok(observer, "IntersectionObserver не создан");
  observer.disconnectCalls = 0;

  app.adapter.setActive(false);
  assert.ok(observer.disconnectCalls >= 1, "rowObserver.disconnect() не вызван");
});

test("5. при заморозке вызван reorder.detach()", function () {
  const app = boot();
  app.adapter.activate();

  assert.ok(app.state.attachCalls >= 2, "предусловие: attach() не вызывался");
  assert.strictEqual(
    app.state.attachCalls - app.state.detachCalls,
    2,
    "предусловие: активны две ручки перетаскивания"
  );

  app.adapter.setActive(false);
  assert.strictEqual(
    app.state.attachCalls - app.state.detachCalls,
    0,
    "не все ручки reorder.detach() сняты"
  );
});

test("6. двойной setActive(false) не бросает", function () {
  const app = boot();
  app.adapter.setActive(false);
  assert.doesNotThrow(function () {
    app.adapter.setActive(false);
    app.adapter.setActive(false);
  });
});

test("7. 10 циклов freeze/unfreeze не накапливают подписки store", function () {
  const app = boot();
  const store = app.store;
  let live = 0;
  const originalOn = store.on.bind(store);

  store.on = function (event, handler) {
    const off = originalOn(event, handler);
    live += 1;
    let done = false;
    return function () {
      if (done) return;
      done = true;
      live -= 1;
      off();
    };
  };

  assert.strictEqual(live, 0, "предусловие: старт без подписок «Карточек»");

  for (let i = 0; i < 10; i += 1) {
    app.adapter.activate();
    app.adapter.deactivate();
    assert.strictEqual(live, 0, "цикл " + (i + 1) + ": подписки накопились");
  }
});

out("\nИтог: " + passed + "/7 проверок.");
if (failures.length) {
  failures.forEach(function (failure) {
    console.error("  ✗ " + failure.name);
    console.error(failure.error.stack);
  });
  process.exitCode = 1;
} else {
  process.exitCode = 0;
}
