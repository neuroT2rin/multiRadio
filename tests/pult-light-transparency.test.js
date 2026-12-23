/**
 * tests/pult-light-transparency.test.js — CSS-контракт №23: лёгкая
 * прозрачность поверхностей «Пульта» в светлой теме.
 * Запуск: node tests/pult-light-transparency.test.js
 *
 * Проверяется текст CSS без браузера:
 *  1. В светлом блоке html[data-theme="light"][data-layout="console"]
 *     (css/layouts/console.css) ключевые поверхности заданы rgba() с alpha < 1 —
 *     обои едва проступают сквозь заливки, как в тёмной теме (там
 *     0.80–0.94). Поверхности: --pult-topbar, --pult-sidebar,
 *     --pult-main, --pult-player, --pult-status.
 *  2. Прозрачность «совсем чуть-чуть»: альфа не проваливается ниже
 *     0.80 (граница плотности тёмной темы) — текст обязан сохранять
 *     контраст (тёмный текст на светлой полупрозрачной поверхности).
 *  3. Тёмная тема не тронута: её базовые значения (0.80–0.94)
 *     остаются прежними.
 *  4. --pult-popover остаётся плотным hex (#ffffff): инпуты и прочие
 *     контрастные элементы не зависят от обоев. Плавающие панели после
 *     фикса «один цвет» залиты --pult-bg, этот токен их больше не красит.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const pultCssPath = path.join(__dirname, "..", "css", "layouts", "console.css");
const pultCss = fs.readFileSync(pultCssPath, "utf8");

/* --- Разбор CSS-текста (как в ui-fixes.test.js) --- */

function extractBlockAt(text, from) {
  const open = text.indexOf("{", from);
  if (open === -1) return null;
  let depth = 1;
  let i = open + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    i += 1;
  }
  return { open, end: i, body: text.slice(open + 1, i - 1) };
}

function extractSelectorBlock(text, selector) {
  const start = text.indexOf(selector);
  if (start === -1) return null;
  return extractBlockAt(text, start);
}

/** Значение объявления `--token: …;` из тела блока (последнее = приоритет). */
function tokenValue(body, token) {
  const re = new RegExp("--" + token + "\\s*:\\s*([^;]+);", "g");
  const found = [];
  let match;
  while ((match = re.exec(body)) !== null) found.push(match[1].trim());
  return found.length ? found[found.length - 1] : null;
}

/** Alpha из rgba(r, g, b, a) — null для непрозрачного hex/ключевого слова. */
function rgbaAlpha(value) {
  const match = value.match(/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*(\d+(?:\.\d+)?)\s*\)$/);
  return match ? Number(match[1]) : null;
}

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

console.log("\n№23: лёгкая прозрачность поверхностей светлого «Пульта»");

const LIGHT = 'html[data-theme="light"][data-layout="console"] {';
const DARK = 'html[data-layout="console"] {';

const lightBlock = extractSelectorBlock(pultCss, LIGHT);
const darkBlock = extractSelectorBlock(pultCss, DARK);

/* Ключевые поверхности светлой темы, которым положена лёгкая
   прозрачность (№23): панели каркаса «Пульта». */
const SURFACES = ["pult-topbar", "pult-sidebar", "pult-main", "pult-player", "pult-status"];

test("№23: светлый блок темы существует", () => {
  assert.notStrictEqual(lightBlock, null, "нет блока " + LIGHT);
  assert.notStrictEqual(darkBlock, null, "нет базового блока " + DARK);
});

test("№23: у ключевых поверхностей alpha < 1 (обои едва проступают)", () => {
  assert.notStrictEqual(lightBlock, null, "нет светлого блока");
  SURFACES.forEach((token) => {
    const value = tokenValue(lightBlock.body, token);
    assert.notStrictEqual(value, null, "нет --" + token + " в светлом блоке");
    const alpha = rgbaAlpha(value);
    assert.notStrictEqual(alpha, null,
      "--" + token + " должен быть rgba() с прозрачностью, получено: " + value);
    assert.ok(alpha < 1, "--" + token + " должен иметь alpha < 1: " + value);
  });
});

test("№23: прозрачность «совсем чуть-чуть» — alpha не ниже 0.80", () => {
  assert.notStrictEqual(lightBlock, null, "нет светлого блока");
  SURFACES.forEach((token) => {
    const value = tokenValue(lightBlock.body, token);
    const alpha = rgbaAlpha(value);
    assert.notStrictEqual(alpha, null, "--" + token + " не rgba(): " + value);
    /* Нижняя граница = плотность тёмной темы (0.80). Текст обязан
       сохранять контраст — «перебор недопустим». */
    assert.ok(alpha >= 0.80,
      "--" + token + " слишком прозрачен (alpha " + alpha + " < 0.80): " + value);
  });
});

test("№23: тёмная тема не тронута (базовые 0.80–0.94)", () => {
  assert.notStrictEqual(darkBlock, null, "нет тёмного блока");
  const expected = {
    "pult-topbar": "rgba(20, 22, 26, 0.90)",
    "pult-sidebar": "rgba(16, 18, 22, 0.84)",
    "pult-main": "rgba(15, 17, 21, 0.80)",
    "pult-player": "rgba(20, 22, 26, 0.90)",
    "pult-status": "rgba(14, 16, 19, 0.94)",
  };
  Object.keys(expected).forEach((token) => {
    const value = tokenValue(darkBlock.body, token);
    assert.strictEqual(value, expected[token],
      "тёмная тема изменена: --" + token + " = " + value);
  });
});

test("№23: --pult-popover остаётся плотным hex в светлой теме", () => {
  assert.notStrictEqual(lightBlock, null, "нет светлого блока");
  const value = tokenValue(lightBlock.body, "pult-popover");
  assert.notStrictEqual(value, null, "нет --pult-popover в светлом блоке");
  /* Плотный hex: токен больше не красит плавающие панели (они на --pult-bg),
     но инпуты должны оставаться плотными независимо от обоев. */
  assert.ok(/^#[0-9a-fA-F]{6}$/.test(value),
    "--pult-popover должен оставаться плотным hex, получено: " + value);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
