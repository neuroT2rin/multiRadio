/**
 * tests/network.test.js — контроль сети без браузера.
 * Запуск: node tests/network.test.js
 *
 * Проверяется: событие online во время идущей проверки не теряется
 * (прогон повторяется и статус становится верным); в производительном режиме
 * статус не залипает в «Проверка…», выход из режима возобновляет контроль;
 * dispose снимает слушатели и не даёт устаревшему прогону менять статус.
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

const windowListeners = {};
const documentListeners = {};

global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};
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
  addEventListener: function (type, handler) {
    (documentListeners[type] = documentListeners[type] || []).push(handler);
  },
  removeEventListener: function (type, handler) {
    const list = documentListeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  },
};

const connectionListeners = [];
Object.defineProperty(global, "navigator", {
  value: {
    onLine: true,
    connection: {
      effectiveType: "4g",
      downlink: 10,
      addEventListener: function (type, handler) {
        if (type === "change") connectionListeners.push(handler);
      },
      removeEventListener: function (type, handler) {
        const index = connectionListeners.indexOf(handler);
        if (index !== -1) connectionListeners.splice(index, 1);
      },
    },
  },
  configurable: true,
  writable: true,
});

/* Управляемый fetch: каждый вызов возвращает промис, который решаем вручную. */
const pendingFetches = [];
let fetchResult = true;
global.fetch = function (url, options) {
  return new Promise(function (resolve, reject) {
    pendingFetches.push({ url, resolve, reject, options });
  });
};

function resolveAll(ok) {
  const batch = pendingFetches.splice(0, pendingFetches.length);
  batch.forEach(function (item) {
    if (ok) item.resolve({ ok: true });
    else item.reject(new Error("network"));
  });
}

function dispatch(type, event) {
  (windowListeners[type] || []).slice().forEach(function (handler) { handler(event || { type: type }); });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
require(path.join(root, "js/services/network.js"));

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
  console.log("\nNetwork");

  await test("событие online во время проверки перезапускает прогон и даёт верный статус", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    MR.network.init();

    assert.ok(pendingFetches.length >= 2, "первая проверка пошла в сеть");
    // Пока запросы висят, сеть «вернулась»: событие online.
    dispatch("online");
    assert.strictEqual(store.state.network.status, "checking");

    // Первые запросы завершились неудачей.
    resolveAll(false);
    await sleep(10);
    // Должен был стартовать повторный прогон (новые fetch-запросы).
    assert.ok(pendingFetches.length >= 2, "повторный прогон запросил сеть заново");

    resolveAll(true);
    await sleep(10);
    assert.strictEqual(store.state.network.status, "online", "статус после повтора");
    MR.network.dispose();
    assert.strictEqual((windowListeners.online || []).length, 0, "слушатель online снят");
    assert.strictEqual((windowListeners.offline || []).length, 0, "слушатель offline снят");
    assert.strictEqual(connectionListeners.length, 0, "слушатель connection снят");
  });

  await test("в производительном режиме статус не залипает в «Проверка…»", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    store.setPerfMode(true);
    MR.network.init();
    assert.notStrictEqual(store.state.network.status, "checking", "без проверки в perf-режиме");
    assert.strictEqual(pendingFetches.length, 0, "трафик не тратится");

    store.setPerfMode(false);
    assert.ok(pendingFetches.length >= 2, "выход из режима запустил проверку");
    resolveAll(true);
    await sleep(10);
    assert.strictEqual(store.state.network.status, "online");
    MR.network.dispose();
  });

  await test("dispose отменяет устаревший прогон и не воскрешает checking", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    MR.network.init();
    assert.ok(pendingFetches.length >= 2);

    MR.network.dispose();
    resolveAll(false);
    await sleep(10);
    const status = store.state.network.status;
    assert.notStrictEqual(status, "restricted", "устаревший прогон не меняет статус");
    assert.notStrictEqual(status, "checking", "статус не залипает после dispose");
  });

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
