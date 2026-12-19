/**
 * tests/storage.test.js — обёртка localStorage без браузера.
 * Запуск: node tests/storage.test.js
 *
 * Проверяется: запись поверх квоты уходит в память и сразу читается оттуда;
 * set() честно различает «принято» (ok) и «записано на диск» (persisted);
 * удаление чистит оба слоя; статус хранилища показывает вынужденную память.
 */
"use strict";

const path = require("path");
const assert = require("assert");

const store = new Map();
let failWrites = false;
let failRemoves = false;

global.window = global;
global.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => {
    if (failWrites) {
      const error = new Error("QuotaExceededError");
      error.name = "QuotaExceededError";
      throw error;
    }
    store.set(key, String(value));
  },
  removeItem: (key) => {
    if (failRemoves) throw new Error("remove failed");
    store.delete(key);
  },
};

require(path.join(__dirname, "..", "js/core/storage.js"));
const storage = global.MR.storage;
const realWarn = console.warn;
console.warn = () => {};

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

console.log("\nStorage");

test("обычная запись, чтение, размер и удаление", () => {
  const written = storage.set("a", { x: 1 });
  assert.strictEqual(written.ok, true);
  assert.strictEqual(written.persisted, true);
  assert.deepStrictEqual(storage.get("a"), { x: 1 });
  assert.ok(storage.size("a") > 0);
  storage.remove("a");
  assert.strictEqual(storage.get("a", "fallback"), "fallback");
  assert.strictEqual(storage.status().persistent, true);
  assert.strictEqual(storage.status().memoryKeys, 0);
});

test("peek читает без удаления и без fallback (T2: сверка ревизий вкладок)", () => {
  // Битая запись не исчезает от «просмотра»: get() удалил бы её, peek — нет.
  global.localStorage.setItem("broken", "{oops");
  assert.strictEqual(storage.peek("broken"), null, "битая запись — null");
  assert.strictEqual(global.localStorage.getItem("broken"), "{oops", "запись не удалена peek");

  storage.set("good", { rev: 7 });
  assert.deepStrictEqual(storage.peek("good"), { rev: 7 });

  // Отсутствующий ключ и память-fallback тоже честно читаются peek.
  assert.strictEqual(storage.peek("missing"), null);
  failWrites = true;
  storage.set("mem", { v: 2 });
  assert.deepStrictEqual(storage.peek("mem"), { v: 2 }, "значение из памяти читается");
  failWrites = false;
  global.localStorage.removeItem("broken");
  storage.remove("mem");
});

test("переполнение квоты: новое значение читается из памяти, а не старое", () => {
  storage.set("k", "old");
  failWrites = true;
  const fallen = storage.set("k", "new");
  assert.strictEqual(fallen.ok, true, "значение принято, пусть и в память");
  assert.strictEqual(fallen.persisted, false, "но localStorage не тронуто");
  assert.ok(fallen.error, "есть описание ошибки записи");
  assert.strictEqual(storage.get("k"), "new");
  const status = storage.status();
  assert.strictEqual(status.supported, true);
  assert.strictEqual(status.persistent, false);
  assert.ok(status.memoryKeys >= 1);
  assert.ok(/Quota/.test(status.lastError || ""), "ошибка квоты в статусе");
});

test("после успешной записи память синхронизируется с localStorage", () => {
  failWrites = false;
  const saved = storage.set("k", "final");
  assert.strictEqual(saved.ok, true);
  assert.strictEqual(saved.persisted, true);
  assert.strictEqual(storage.get("k"), "final");
  assert.strictEqual(storage.status().memoryKeys, 0);
  assert.strictEqual(storage.status().persistent, true);
});

test("сбой удаления не оставляет старое значение видимым", () => {
  storage.set("drop", 1);
  failRemoves = true;
  storage.remove("drop");
  assert.strictEqual(storage.get("drop", "нет"), "нет");
  failRemoves = false;
  storage.remove("drop");
  assert.strictEqual(storage.get("drop", "нет"), "нет");
});

test("takeMemoryNotice: один раз сообщает о данных, оставшихся в памяти", () => {
  assert.strictEqual(storage.takeMemoryNotice(), null);
  storage.set("notice", "x");
  failWrites = true;
  assert.strictEqual(storage.set("notice", "y").persisted, false);
  const notice = storage.takeMemoryNotice();
  assert.ok(notice && /памят/.test(notice), "текст уведомления о памяти");
  assert.strictEqual(storage.takeMemoryNotice(), null, "повторно не показывается");
  failWrites = false;
  assert.strictEqual(storage.set("notice", "z").persisted, true);
  assert.strictEqual(storage.takeMemoryNotice(), null);
});

console.warn = realWarn;
console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
