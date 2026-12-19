/**
 * tests/canvas-quality.test.js — адаптивное качество canvas без браузера.
 * Запуск: node tests/canvas-quality.test.js
 *
 * Проверяется: чистая функция профиля качества `qualityProfile` в обоих
 * визуализаторах (MR.bg и MR.mini) — лимит DPR и масштаб числа сущностей
 * на широком экране, узком (< 720 px) и при navigator.connection.saveData;
 * согласованность значений между модулями и устойчивость к мусорным входам.
 *
 * Градиентные кеши и кольцевой буфер следа орбит — геометрия Canvas,
 * без браузера не проверить; их контракт зафиксирован в §9 AI_PROMPT.md.
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера (по образцу network.test.js) --- */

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
global.addEventListener = function () {};
global.removeEventListener = function () {};
global.document = {
  visibilityState: "visible",
  addEventListener: function () {},
  removeEventListener: function () {},
};

/* navigator.connection с переключаемым saveData — как в тесте сети. */
const connection = { saveData: false };
Object.defineProperty(global, "navigator", {
  value: { onLine: true, connection: connection },
  configurable: true,
  writable: true,
});

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/visualizer/mini.js",
  "js/visualizer/background.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;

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

console.log("\nCanvas quality");

/* --- MR.bg.qualityProfile: значения для набора входов --- */

test("обычный широкий экран → dprCap 2, qualityScale 1", function () {
  assert.deepStrictEqual(MR.bg.qualityProfile({ width: 1440 }), { dprCap: 2, qualityScale: 1 });
  assert.deepStrictEqual(MR.bg.qualityProfile({ width: 720 }), { dprCap: 2, qualityScale: 1 });
});

test("узкий экран (< 720) → dprCap 1.5, qualityScale 0.6", function () {
  assert.deepStrictEqual(MR.bg.qualityProfile({ width: 719 }), { dprCap: 1.5, qualityScale: 0.6 });
  assert.deepStrictEqual(MR.bg.qualityProfile({ width: 390 }), { dprCap: 1.5, qualityScale: 0.6 });
  assert.deepStrictEqual(MR.bg.qualityProfile({ width: 0, narrow: true }), { dprCap: 1.5, qualityScale: 0.6 });
});

test("saveData → dprCap 1.25, qualityScale 0.5 (даже на широком экране)", function () {
  assert.deepStrictEqual(
    MR.bg.qualityProfile({ width: 1440, saveData: true }),
    { dprCap: 1.25, qualityScale: 0.5 }
  );
  assert.deepStrictEqual(
    MR.bg.qualityProfile({ width: 390, saveData: true }),
    { dprCap: 1.25, qualityScale: 0.5 }
  );
});

test("явный narrow сильнее ширины: 1440 + narrow → 1.5/0.6", function () {
  assert.deepStrictEqual(
    MR.bg.qualityProfile({ width: 1440, narrow: true }),
    { dprCap: 1.5, qualityScale: 0.6 }
  );
});

test("без входных данных — полный профиль (экономить нечего)", function () {
  assert.deepStrictEqual(MR.bg.qualityProfile(), { dprCap: 2, qualityScale: 1 });
  assert.deepStrictEqual(MR.bg.qualityProfile({}), { dprCap: 2, qualityScale: 1 });
});

test("мусорная ширина трактуется как «не узкая» (false, не NaN)", function () {
  assert.deepStrictEqual(MR.bg.qualityProfile({ width: "abc" }), { dprCap: 2, qualityScale: 1 });
  assert.deepStrictEqual(MR.bg.qualityProfile({ width: -10 }), { dprCap: 2, qualityScale: 1 });
  assert.deepStrictEqual(MR.bg.qualityProfile({ width: null }), { dprCap: 2, qualityScale: 1 });
});

test("saveData=false — то же, что отсутствующий флаг", function () {
  assert.deepStrictEqual(
    MR.bg.qualityProfile({ width: 390, saveData: false }),
    { dprCap: 1.5, qualityScale: 0.6 }
  );
});

/* --- MR.mini.qualityProfile: копия той же логики, значения совпадают --- */

test("MR.mini.qualityProfile согласована с MR.bg по всем веткам", function () {
  const cases = [
    { width: 1440 },
    { width: 720 },
    { width: 719 },
    { width: 390 },
    { width: 1440, saveData: true },
    { width: 390, saveData: true },
    { width: 0, narrow: true },
    {},
  ];
  cases.forEach(function (input) {
    assert.deepStrictEqual(
      MR.mini.qualityProfile(input),
      MR.bg.qualityProfile(input),
      "несовпадение на входе " + JSON.stringify(input)
    );
  });
});

/* --- Окружение: viewport и saveData читаются из window/navigator --- */

test("профиль согласован на живом примере: 390 px + saveData", function () {
  // Модули уже загружены с innerWidth undefined → как «не узкий».
  assert.deepStrictEqual(MR.bg.qualityProfile({ width: 390, saveData: true }), { dprCap: 1.25, qualityScale: 0.5 });
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
