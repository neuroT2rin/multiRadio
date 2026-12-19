/**
 * tests/ui-fixes.test.js — CSS-контракт UX-фиксов B1–B3.
 * Запуск: node tests/ui-fixes.test.js
 *
 * Проверяется текст CSS без браузера:
 *  B1. `.health-progress` (css/layout.css) закреплён fixed внизу экрана
 *      (position/bottom/left/right), z-index выше контента и ниже модалок,
 *      pointer-events: none, скрытие через visibility/transform (не height),
 *      а не через сдвиг layout; безопасный отступ снизу (safe-area).
 *  B2. Счётчик станций `#stations-count` (`.toolbar__count`, css/player.css)
 *      занимает стабильную ячейку: min-width + высота строки, текст не меняет
 *      геометрию тулбара (кнопки и чипы не двигаются).
 *  B3. Активная кнопка периода статистики
 *      `.stats-summary__period[aria-pressed="true"]` (css/components.css)
 *      имеет фон var(--accent) и цвет var(--accent-ink) — читаемо в обеих
 *      темах (раньше фон не был задан и текст выглядел чёрным/белым).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const layoutPath = path.join(__dirname, "..", "css", "layout.css");
const playerPath = path.join(__dirname, "..", "css", "player.css");
const componentsPath = path.join(__dirname, "..", "css", "components.css");
const htmlPath = path.join(__dirname, "..", "index.html");

const layoutCss = fs.readFileSync(layoutPath, "utf8");
const playerCss = fs.readFileSync(playerPath, "utf8");
const componentsCss = fs.readFileSync(componentsPath, "utf8");
const html = fs.readFileSync(htmlPath, "utf8");

/* --- Разбор CSS-текста (как в ui-drawer-css.test.js) --- */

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

function extractBlock(text, selector, from) {
  const start = text.indexOf(selector + " {", from || 0);
  if (start === -1) return null;
  return extractBlockAt(text, start);
}

/* Базовое правило вида "\n.selector {" — с новой строки, без префиксов
   (media/тема/состояние). Так ".health-progress" не путается с
   "body.is-viz-mode .app-header .health-progress". */
function extractBaseBlock(text, selector) {
  const probe = "\n" + selector + " {";
  const start = text.indexOf(probe);
  if (start === -1) return null;
  return extractBlockAt(text, start + 1);
}

function declarations(body) {
  return body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function findLine(lines, probe) {
  return lines.find((line) => line.includes(probe));
}

function numValue(line, prop) {
  return Number(line.replace(prop + ":", "").replace("px", "").replace(";", "").trim());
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

console.log("\nUI fixes (B1–B3)");

/* --- B1: fixed-полоса прогресса проверки --- */

test("B1: .health-progress закреплена fixed внизу экрана", () => {
  const block = extractBaseBlock(layoutCss, ".health-progress");
  assert.notStrictEqual(block, null, "нет базового правила .health-progress");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "position: fixed"), "нет position: fixed");
  assert.ok(findLine(lines, "bottom: 0"), "нет bottom: 0");
  assert.ok(findLine(lines, "left: 0"), "нет left: 0");
  assert.ok(findLine(lines, "right: 0"), "нет right: 0");
});

test("B1: z-index полосы выше контента, но ниже модалок и тостов", () => {
  const block = extractBaseBlock(layoutCss, ".health-progress");
  const lines = declarations(block.body);
  const z = findLine(lines, "z-index:");
  assert.ok(z, "нет z-index у полосы");
  const value = numValue(z, "z-index");
  assert.ok(value > 100, "z-index должен быть выше шапки (100)");
  assert.ok(value < 500, "z-index должен быть ниже модалок (500)");
});

test("B1: полоса не перехватывает клики (pointer-events: none)", () => {
  const block = extractBaseBlock(layoutCss, ".health-progress");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "pointer-events: none"), "нет pointer-events: none");
  /* Ни у полосы, ни у её частей не должно быть pointer-events: auto. */
  const active = extractBaseBlock(layoutCss, ".health-progress.is-active");
  const activeLines = declarations(active.body);
  assert.ok(!findLine(activeLines, "pointer-events: auto"),
    "активная полоса не должна включать перехват кликов");
});

test("B1: появление/скрытие не анимирует height (нет сдвига layout)", () => {
  const base = extractBaseBlock(layoutCss, ".health-progress");
  const active = extractBaseBlock(layoutCss, ".health-progress.is-active");
  const baseLines = declarations(base.body);
  const activeLines = declarations(active.body);
  assert.ok(!findLine(baseLines, "height: 0"), "высота больше не зануляется");
  /* Скрытие — через visibility/transform, а не через высоту. */
  assert.ok(findLine(baseLines, "visibility: hidden"), "нет visibility: hidden");
  assert.ok(findLine(baseLines, "transform: translateY(100%)"),
    "нет ухода полосы вниз (transform)");
  assert.ok(findLine(activeLines, "visibility: visible"), "нет visibility: visible");
  assert.ok(findLine(activeLines, "transform: translateY(0)"), "нет возврата transform");
  /* Прежняя анимация высоты удалена из transition базового правила. */
  const transition = findLine(baseLines, "transition:");
  assert.ok(transition && !transition.includes("height"),
    "transition не должен анимировать height: " + transition);
});

test("B1: безопасный отступ снизу (safe-area-inset-bottom)", () => {
  const block = extractBaseBlock(layoutCss, ".health-progress");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "env(safe-area-inset-bottom"),
    "нет env(safe-area-inset-bottom) у полосы");
});

test("B1: разметка — полоса вне шапки, с ролью status", () => {
  /* Полоса перенесена из <header> в конец body: шапка не растёт от неё. */
  const headerStart = html.indexOf("<header");
  const headerEnd = html.indexOf("</header>");
  const bar = html.indexOf('id="health-progress"');
  assert.ok(headerStart !== -1 && headerEnd !== -1 && bar !== -1, "нет разметки полосы");
  assert.ok(bar < headerStart || bar > headerEnd,
    "полоса всё ещё внутри <header> — перенесите её из шапки");
  const barTag = html.slice(bar - 200, bar + 200);
  assert.ok(barTag.includes('role="status"'), "нет role=status");
  assert.ok(barTag.includes("aria-live"), "нет aria-live");
});

test("B1: режим визуализации и perf-режим по-прежнему скрывают полосу", () => {
  assert.ok(layoutCss.includes("body.is-viz-mode .health-progress"),
    "нет скрытия полосы в режиме визуализации");
  const perf = fs.readFileSync(
    path.join(__dirname, "..", "css", "performance.css"), "utf8");
  assert.ok(perf.includes("body.is-perf-mode .health-progress"),
    "нет скрытия полосы в производительном режиме");
});

/* --- B2: стабильная геометрия тулбара --- */

test("B2: счётчик станций — стабильная ячейка (min-width + высота)", () => {
  const block = extractBaseBlock(playerCss, ".toolbar__count");
  assert.notStrictEqual(block, null, "нет правила .toolbar__count");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "min-width:"), "нет min-width у счётчика");
  const min = findLine(lines, "min-width:");
  const value = numValue(min, "min-width");
  assert.ok(value >= 90, "min-width слишком мал для «N из M станций»: " + min);
  assert.ok(findLine(lines, "height:"), "нет фиксации высоты счётчика");
  assert.ok(findLine(lines, "line-height:"), "нет фиксации line-height");
  /* Текст выравнивается вправо: рост числа не двигает левые кнопки. */
  assert.ok(findLine(lines, "text-align: right"), "нет text-align: right");
});

test("B2: у списка станций есть запас под fixed-полосу прогресса", () => {
  const list = extractBaseBlock(playerCss, ".stations-list");
  const grid = extractBaseBlock(playerCss, ".stations-list--grid");
  [list, grid].forEach((block, i) => {
    assert.notStrictEqual(block, null, "не найден блок списка №" + i);
    const lines = declarations(block.body);
    assert.ok(findLine(lines, "padding-bottom:"), "нет padding-bottom у списка");
  });
});

test("B2: счётчики архива не наследуют чужой min-width", () => {
  const rec = extractBlock(playerCss, ".recordings-toolbar .toolbar__count");
  assert.notStrictEqual(rec, null, "нет правила счётчика архива");
  const lines = declarations(rec.body);
  assert.ok(findLine(lines, "min-width: 0"),
    "счётчик архива должен быть без фиксированной ячейки (свой формат текста)");
});

/* --- B3: активная кнопка периода статистики --- */

test("B3: активная кнопка периода имеет фон и контрастный текст", () => {
  const selector = '.stats-summary__switch .stats-summary__period[aria-pressed="true"]';
  const start = componentsCss.indexOf(selector);
  assert.ok(start !== -1, "нет правила активной кнопки периода");
  const block = extractBlockAt(componentsCss, start);
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "background: var(--accent)"),
    "нет background: var(--accent) — кнопка выглядит чёрной/белой без фона");
  assert.ok(findLine(lines, "color: var(--accent-ink"),
    "нет color: var(--accent-ink) — текст должен быть контрастным фону");
  assert.ok(findLine(lines, "border-color: var(--accent)"), "нет border-color: var(--accent)");
});

test("B3: hover активной кнопки не сбрасывает фон", () => {
  const selector = '.stats-summary__switch .stats-summary__period[aria-pressed="true"]:hover';
  const start = componentsCss.indexOf(selector);
  assert.ok(start !== -1, "нет hover-правила активной кнопки периода");
  const block = extractBlockAt(componentsCss, start);
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "background: var(--accent)"),
    "hover сбрасывает фон активной кнопки");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
