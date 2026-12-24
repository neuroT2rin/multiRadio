/**
 * tests/viz-light-theme.test.js — контраст фоновой визуализации (BUG[9]).
 * Запуск: node tests/viz-light-theme.test.js
 *
 * Светлая тема рисует линии плотнее: alpha умножается на
 * LIGHT_ALPHA_BOOST (потолок LIGHT_ALPHA_CAP), насыщенность растёт на
 * LIGHT_SATURATION_BOOST — CSS-фильтр invert(1) сохраняет alpha, и без
 * усиления инвертированные линии почти не видны на светлом фоне.
 *
 * Проверяется (чистая функция MR.bg.hslaLight — по образцу qualityProfile
 * из tests/canvas-quality.test.js, плюс контракты CSS и исходника):
 *  1. alpha усилен ×2.5, потолок 0.95 не пробивается;
 *  2. насыщенность +8, потолок 100; hue и lightness не тронуты;
 *  3. тёмная ветка hsla — прозрачный passthrough (регресс-защита);
 *  4. CSS: canvas в светлой теме — opacity 0.9, фильтр инверсии сохранён;
 *  5. исходник: смена темы читается вне кадра (MutationObserver на
 *     data-theme), кеш градиентов и голосовые градиенты сбрасываются.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера (по образцу canvas-quality.test.js) --- */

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
global.MutationObserver = function () {
  this.observe = function () {};
  this.disconnect = function () {};
};
global.document = {
  visibilityState: "visible",
  documentElement: { getAttribute: function () { return null; } },
  addEventListener: function () {},
  removeEventListener: function () {},
  getElementById: function () { return null; },
};

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/visualizer/background.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const SOURCE = fs.readFileSync(path.join(root, "js/visualizer/background.js"), "utf8");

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

/** Разбирает hsla()-строку в компоненты. */
function parseHsla(value) {
  const match = /^hsla\(([-\d.]+), (\d+)%?, (\d+)%?, ([\d.]+)\)$/.exec(String(value));
  assert.ok(match, "не hsla-строка: " + value);
  return {
    hue: Number(match[1]),
    saturation: Number(match[2]),
    lightness: Number(match[3]),
    alpha: Number(match[4]),
  };
}

console.log("\nViz light theme (BUG[9])");

test("hslaLight экспортирована (MR.bg.hslaLight)", function () {
  assert.strictEqual(typeof MR.bg.hslaLight, "function",
    "MR.bg.hslaLight не функция — экспорт потерян");
});

test("светлая тема: alpha × 2.5", function () {
  const result = parseHsla(MR.bg.hslaLight(196, 90, 64, 0.24));
  assert.ok(Math.abs(result.alpha - 0.24 * 2.5) < 1e-9,
    "alpha=" + result.alpha + ", ожидался " + (0.24 * 2.5));
});

test("светлая тема: потолок alpha 0.95 не пробивается", function () {
  const result = parseHsla(MR.bg.hslaLight(196, 90, 64, 1));
  assert.ok(result.alpha <= 0.95, "alpha=" + result.alpha + " выше потолка 0.95");
  const strong = parseHsla(MR.bg.hslaLight(196, 90, 64, 0.8));
  assert.ok(Math.abs(strong.alpha - 0.95) < 1e-9,
    "alpha=" + strong.alpha + " при 0.8×2.5=2 → должен быть потолок 0.95");
});

test("светлая тема: насыщенность +8, потолок 100", function () {
  const result = parseHsla(MR.bg.hslaLight(196, 90, 64, 0.24));
  assert.strictEqual(result.saturation, 98,
    "saturation=" + result.saturation + ", ожидался 98");
  const top = parseHsla(MR.bg.hslaLight(196, 96, 64, 0.24));
  assert.strictEqual(top.saturation, 100, "saturation превысил 100");
});

test("светлая тема: hue и lightness не тронуты", function () {
  const result = parseHsla(MR.bg.hslaLight(196, 90, 64, 0.24));
  assert.strictEqual(result.hue, 196, "hue изменился");
  assert.strictEqual(result.lightness, 64, "lightness изменился");
});

test("тёмная ветка hsla — прозрачный passthrough (исходник)", function () {
  assert.ok(/if \(!lightTheme\) \{\s*\n\s*return "hsla\(" \+ hue \+ ", " \+ saturation \+ "%, " \+ lightness \+ "%, " \+ alpha/g.test(SOURCE),
    "тёмная ветка hsla не passthrough — поведение тёмной темы изменилось");
});

/* CSS-контракт: opacity поднят, фильтр инверсии сохранён. */
test("CSS: canvas в светлой теме — opacity 0.9 и фильтр invert(1)", function () {
  const css = fs.readFileSync(path.join(root, "css/visualizer.css"), "utf8");
  const blockMatch = /html\[data-theme="light"\] \.bg-visualizer canvas \{([^}]*)\}/.exec(css);
  assert.ok(blockMatch, "нет светлого блока .bg-visualizer canvas");
  const block = blockMatch[1];
  assert.ok(/opacity:\s*0\.9/.test(block), "opacity не поднят: " + block.trim());
  assert.ok(/invert\(1\)/.test(block), "фильтр invert(1) исчез");
  assert.ok(/hue-rotate\(180deg\)/.test(block), "hue-rotate исчез");
});

/* Константы усиления зашиты в исходник: контракт чисел. */
test("исходник: LIGHT_ALPHA_BOOST=2.5, CAP=0.95, SATURATION_BOOST=8", function () {
  assert.ok(/LIGHT_ALPHA_BOOST = 2\.5/.test(SOURCE), "нет LIGHT_ALPHA_BOOST = 2.5");
  assert.ok(/LIGHT_ALPHA_CAP = 0\.95/.test(SOURCE), "нет LIGHT_ALPHA_CAP = 0.95");
  assert.ok(/LIGHT_SATURATION_BOOST = 8/.test(SOURCE), "нет LIGHT_SATURATION_BOOST = 8");
});

/* Смена темы: признак читается вне кадра, кеши сбрасываются. */
test("смена темы: MutationObserver на data-theme, сброс кешей (исходник)", function () {
  assert.ok(/attributeFilter:\s*\["data-theme"\]/.test(SOURCE),
    "observer не следит за data-theme");
  assert.ok(/colorGradientCache\.clear\(\)/.test(SOURCE),
    "смена темы не сбрасывает кеш градиентов");
  assert.ok(/voiceGlow = null/.test(SOURCE) && /voiceGradWidth = 0/.test(SOURCE),
    "голосовые градиенты не пересоздаются при смене темы");
});

/* Мини-визуализатор не тронут: у него свой механизм (rgba-константы),
   эффект бледности там не воспроизводился. */
test("мини-визуализатор не тронут (mini.js без light-ветки)", function () {
  const mini = fs.readFileSync(path.join(root, "js/visualizer/mini.js"), "utf8");
  assert.ok(!/lightTheme/.test(mini), "mini.js получил light-ветку — не по задаче");
});

console.log("\nИтог: " + passed + " ✓, " + failures.length + " ✗\n");
if (failures.length) {
  failures.forEach(function (item) {
    console.error("FAIL: " + item.name + " — " + item.error.message);
  });
  process.exitCode = 1;
}
