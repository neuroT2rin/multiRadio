/**
 * tests/lifecycle.test.js — T01: контракт MR.lifecycle.
 * Запуск: node tests/lifecycle.test.js
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера и управляемые таймеры --- */
global.window = global;

let nextTimerId = 1;
let timerTasks = [];
let nextRafId = 1;
let rafTasks = [];

function fakeSetTimeout(fn, ms) {
  const id = nextTimerId++;
  timerTasks.push({ id: id, type: "timeout", fn: fn, ms: ms, canceled: false });
  return id;
}

function fakeSetInterval(fn, ms) {
  const id = nextTimerId++;
  timerTasks.push({ id: id, type: "interval", fn: fn, ms: ms, canceled: false });
  return id;
}

function fakeClearTimer(id) {
  const task = timerTasks.find(function (item) { return item.id === id; });
  if (task) task.canceled = true;
}

function fakeRequestAnimationFrame(fn) {
  const id = nextRafId++;
  rafTasks.push({ id: id, fn: fn, canceled: false });
  return id;
}

function fakeCancelAnimationFrame(id) {
  const task = rafTasks.find(function (item) { return item.id === id; });
  if (task) task.canceled = true;
}

function runTimeouts() {
  timerTasks
    .filter(function (task) { return task.type === "timeout" && !task.canceled; })
    .forEach(function (task) {
      task.canceled = true;
      task.fn();
    });
}

function runIntervals() {
  timerTasks
    .filter(function (task) { return task.type === "interval" && !task.canceled; })
    .forEach(function (task) { task.fn(); });
}

function runFrames() {
  rafTasks
    .filter(function (task) { return !task.canceled; })
    .forEach(function (task) {
      task.canceled = true;
      task.fn();
    });
}

function resetSchedulers() {
  nextTimerId = 1;
  timerTasks = [];
  nextRafId = 1;
  rafTasks = [];
}

global.setTimeout = fakeSetTimeout;
global.clearTimeout = fakeClearTimer;
global.setInterval = fakeSetInterval;
global.clearInterval = fakeClearTimer;
global.requestAnimationFrame = fakeRequestAnimationFrame;
global.cancelAnimationFrame = fakeCancelAnimationFrame;

require(path.join(__dirname, "..", "js", "core", "lifecycle.js"));

const MR = global.MR;
const lifecycle = MR.lifecycle;

function createTarget() {
  return {
    listeners: [],
    addCalls: 0,
    removeCalls: 0,
    addEventListener: function (type, handler, options) {
      this.addCalls += 1;
      this.listeners.push({ type: type, handler: handler, options: options });
    },
    removeEventListener: function (type, handler) {
      this.removeCalls += 1;
      this.listeners = this.listeners.filter(function (listener) {
        return !(listener.type === type && listener.handler === handler);
      });
    },
  };
}

function createStore() {
  const listeners = new Map();
  return {
    on: function (event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(handler);
      return function off() {
        const set = listeners.get(event);
        if (set) set.delete(handler);
      };
    },
    count: function (event) {
      const set = listeners.get(event);
      return set ? set.size : 0;
    },
  };
}

let passed = 0;
const failures = [];

function test(name, fn) {
  resetSchedulers();
  try {
    fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name: name, error: error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

console.log("\nMR.lifecycle.createScope");

test("(а) on вешает и снимает слушатель", function () {
  const scope = lifecycle.createScope("on");
  const target = createTarget();
  const handler = function () {};

  const off = scope.on(target, "click", handler, { passive: true });

  assert.strictEqual(typeof off, "function");
  assert.strictEqual(target.addCalls, 1);
  assert.strictEqual(target.listeners.length, 1);
  assert.strictEqual(target.listeners[0].type, "click");
  assert.strictEqual(target.listeners[0].handler, handler);
  assert.deepStrictEqual(target.listeners[0].options, { passive: true });

  off();
  assert.strictEqual(target.removeCalls, 1);
  assert.strictEqual(target.listeners.length, 0);

  scope.dispose();
});

test("(б) store подписка/отписка, MR.store читается в момент вызова", function () {
  const scope = lifecycle.createScope("store");
  const warnings = [];
  const originalWarn = console.warn;
  delete global.MR.store;
  console.warn = function (message) { warnings.push(String(message)); };

  try {
    // Стора ещё нет: scope создан раньше, store() не должен падать.
    const missing = scope.store("stations", function () {});
    assert.strictEqual(typeof missing, "function");
    assert.strictEqual(scope.size, 0);
    assert.strictEqual(warnings.length, 1);

    // Стор появился позже — store() обязан увидеть его в момент вызова.
    const store = createStore();
    global.MR.store = store;
    const handler = function () {};

    const off = scope.store("stations", handler);
    assert.strictEqual(typeof off, "function");
    assert.strictEqual(store.count("stations"), 1);

    off();
    assert.strictEqual(store.count("stations"), 0);

    scope.store("favorites", handler);
    assert.strictEqual(store.count("favorites"), 1);
    scope.dispose();
    assert.strictEqual(store.count("favorites"), 0);
  } finally {
    console.warn = originalWarn;
    delete global.MR.store;
  }
});

test("(в) timeout не срабатывает после dispose", function () {
  const scope = lifecycle.createScope("timeout");
  let calls = 0;

  const id = scope.timeout(function () { calls += 1; }, 25);
  assert.strictEqual(typeof id, "number");
  assert.strictEqual(timerTasks.length, 1);
  assert.strictEqual(timerTasks[0].type, "timeout");

  scope.dispose();
  assert.strictEqual(timerTasks[0].canceled, true);
  runTimeouts();
  assert.strictEqual(calls, 0);
});

test("(г) interval очищается", function () {
  const scope = lifecycle.createScope("interval");
  let calls = 0;

  const id = scope.interval(function () { calls += 1; }, 50);
  assert.strictEqual(typeof id, "number");
  assert.strictEqual(timerTasks.length, 1);
  assert.strictEqual(timerTasks[0].type, "interval");

  scope.dispose();
  assert.strictEqual(timerTasks[0].canceled, true);
  runIntervals();
  assert.strictEqual(calls, 0);
});

test("(д) raf отменяется и не перепланируется", function () {
  const scope = lifecycle.createScope("raf");
  let calls = 0;

  const id = scope.raf(function () { calls += 1; });
  assert.strictEqual(typeof id, "number");
  assert.strictEqual(rafTasks.length, 1);

  scope.dispose();
  assert.strictEqual(rafTasks[0].canceled, true);
  assert.strictEqual(rafTasks.length, 1);
  runFrames();
  assert.strictEqual(calls, 0);
});

test("(е) повторный dispose не бросает", function () {
  const scope = lifecycle.createScope("repeat");
  let calls = 0;
  const originalError = console.error;
  const errors = [];
  console.error = function (message) { errors.push(String(message)); };

  try {
    // Исключение одного освободителя не должно прерывать остальные и выходить наружу.
    scope.add(function () { calls += 1; });
    scope.add(function () { throw new Error("boom"); });

    assert.doesNotThrow(function () { scope.dispose(); });
    assert.strictEqual(calls, 1);
    assert.strictEqual(errors.length, 1);
    assert.strictEqual(scope.disposed, true);

    assert.doesNotThrow(function () { scope.dispose(); });
    assert.strictEqual(calls, 1);
  } finally {
    console.error = originalError;
  }
});

test("(ж) size === 0 после dispose", function () {
  const scope = lifecycle.createScope("size");
  const target = createTarget();

  scope.add(function () {});
  scope.on(target, "click", function () {});
  scope.timeout(function () {}, 1);
  scope.interval(function () {}, 1);
  scope.raf(function () {});

  assert.strictEqual(scope.size, 5);
  scope.dispose();
  assert.strictEqual(scope.size, 0);
});

test("(з) add(fn) вызывается ровно один раз", function () {
  const scope = lifecycle.createScope("add");
  let calls = 0;

  scope.add(function () { calls += 1; });
  scope.dispose();
  scope.dispose();

  assert.strictEqual(calls, 1);
});

test("(и) порядок освобождения обратный порядку добавления", function () {
  const scope = lifecycle.createScope("order");
  const order = [];

  scope.add(function () { order.push("a"); });
  scope.add(function () { order.push("b"); });
  scope.add(function () { order.push("c"); });

  scope.dispose();
  assert.deepStrictEqual(order, ["c", "b", "a"]);
});

test("(к) on после dispose возвращает no-op и не вешает слушатель", function () {
  const scope = lifecycle.createScope("after");
  scope.dispose();

  const target = createTarget();
  const off = scope.on(target, "click", function () {});

  assert.strictEqual(typeof off, "function");
  assert.strictEqual(target.addCalls, 0);
  assert.strictEqual(target.listeners.length, 0);
  assert.strictEqual(scope.size, 0);
  assert.doesNotThrow(function () { off(); });
});

console.log("\nИтог: " + passed + "/10 проверок.");
if (failures.length) {
  failures.forEach(function (failure) {
    console.error("  ✗ " + failure.name);
    console.error(failure.error.stack);
  });
  process.exitCode = 1;
} else {
  process.exitCode = 0;
}
