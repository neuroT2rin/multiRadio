/**
 * tests/stations-search-stability.test.js — №15: стабильная высота панели
 * поиска станций по каталогам (#modal-search), без браузера.
 * Запуск: node tests/stations-search-stability.test.js
 *
 * Симптом: модалка поиска центрируется во вьюпорте (`.modal
 * place-items: center`), а высота панели зависела от выдачи —
 * `.search-results` имел только max-height. При вводе: станций нет —
 * панель небольшая, нашлись — во весь размер; центр панели (и поле
 * #search-query в её шапке) прыгает относительно глобального экрана.
 *
 * Проверяется:
 *  1. CSS-контракт (css/components.css):
 *     • область результатов имеет ПОСТОЯННУЮ высоту (height, не только
 *       max-height) — панель не растёт от выдачи;
 *     • пустая выдача не меняет высоту: пустой список сворачивается
 *       (:empty → display:none), высоту держит заглушка #search-empty
 *       той же высоты, что область результатов;
 *  2. Поведение js/ui/station-search.js (статика + FakeNode-DOM):
 *     • render() переключает только hidden у заглушки/статуса —
 *       сам список и заглушка не пересоздаются по высоте;
 *     • скелетоны загрузки живут в том же списке (высота области
 *       неизменна и во время загрузки).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const componentsCss = fs.readFileSync(path.join(root, "css", "components.css"), "utf8");
const stationSearchSrc = fs.readFileSync(
  path.join(root, "js", "ui", "station-search.js"), "utf8");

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

console.log("\n№15: стабильная высота панели поиска станций (#modal-search)");

/* ------------------- Слой 1: CSS-контракт ------------------- */

test("CSS: область результатов имеет постоянную высоту (height, не только max-height)", () => {
  const block = extractBaseBlock(componentsCss, ".search-results");
  assert.notStrictEqual(block, null, "нет базового правила .search-results");
  const lines = declarations(block.body);
  const height = findLine(lines, "height:");
  assert.ok(height && !height.includes("max-height") && !height.includes("min-height"),
    "нет height у .search-results — высота панели зависит от выдачи: " + (height || "нет строки"));
  assert.ok(/height:\s*[\d.]+vh/.test(height),
    "высота должна быть во вьюпортах (стабильна при любом окне): " + height);
  /* max-height больше не нужен: height уже фиксирует область. */
  assert.ok(!findLine(lines, "max-height:"),
    "правило .search-results не должно одновременно держать max-height и height");
  const overflow = findLine(lines, "overflow-y: auto");
  assert.ok(overflow, "нет прокрутки у области результатов");
});

test("CSS: пустой список сворачивается — высоту держит заглушка", () => {
  const block = extractBaseBlock(componentsCss, "#search-results:empty");
  assert.notStrictEqual(block, null, "нет правила #search-results:empty");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "display: none"),
    "пустой список не должен держать высоту — иначе панель выше, чем с заглушкой");
});

test("CSS: заглушка пустого состояния той же высоты, что область результатов", () => {
  const block = extractBaseBlock(componentsCss, "#search-empty");
  assert.notStrictEqual(block, null, "нет правила #search-empty");
  const lines = declarations(block.body);
  const height = findLine(lines, "height:");
  assert.ok(height, "нет height у #search-empty");
  const results = extractBaseBlock(componentsCss, ".search-results");
  const resultsHeight = findLine(declarations(results.body), "height:");
  assert.strictEqual(height.trim(), resultsHeight.trim(),
    "высота заглушки должна совпадать с высотой области результатов: " +
    height + " ≠ " + resultsHeight);
  assert.ok(findLine(lines, "justify-content: center"),
    "текст заглушки центрируется по вертикали (не прижат к верху области)");
});

test("CSS: модалка поиска по-прежнему центрируется (фикс не сломал раскладку)", () => {
  const modal = extractBaseBlock(componentsCss, ".modal");
  assert.notStrictEqual(modal, null, "нет базового правила .modal");
  assert.ok(findLine(declarations(modal.body), "place-items: center"),
    "модалка должна центрироваться во вьюпорте");
  const panel = extractBaseBlock(componentsCss, ".modal__panel--search");
  assert.notStrictEqual(panel, null, "нет правила .modal__panel--search");
  assert.ok(findLine(declarations(panel.body), "max-height:"),
    "у панели поиска должен остаться потолок высоты");
});

test("CSS: встроенная панель «Пульта» сбрасывает фиксированную высоту", () => {
  const pultCss = fs.readFileSync(path.join(root, "css", "layouts", "console.css"), "utf8");
  const start = pultCss.indexOf(".pult-layer__body .pult-search-panel .search-results");
  assert.ok(start !== -1, "нет правила search-results для слоя «Пульта»");
  const block = extractBlockAt(pultCss, start);
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "height: auto"),
    "слой «Пульта» должен сбрасывать height: 48vh (прокрутку держит тело слоя)");
  const emptyStart = pultCss.indexOf(".pult-layer__body .pult-search-panel .search-empty");
  assert.ok(emptyStart !== -1, "нет правила search-empty для слоя «Пульта»");
  const emptyBlock = extractBlockAt(pultCss, emptyStart);
  assert.ok(findLine(declarations(emptyBlock.body), "height: auto"),
    "заглушка в слое «Пульта» должна сбрасывать фиксированную высоту");
});

/* ------------------- Слой 2: поведение station-search.js ------------------- */

test("JS: render переключает только hidden у заглушки — высоту держит CSS", () => {
  /* Механика: emptyNode.hidden = count > 0 || (state.loading && count === 0)
     — единственный переключатель видимости заглушки; сам список и
     заглушка не пересоздаются, их размеры задаёт CSS-контракт выше. */
  assert.ok(stationSearchSrc.includes("emptyNode.hidden = count > 0"),
    "render() должен скрывать заглушку только по счётчику результатов");
  assert.ok(stationSearchSrc.includes("emptyNode = dom.$(\"#search-empty\""),
    "заглушка ищется один раз в init, а не пересоздаётся");
});

test("JS: скелетоны загрузки живут в общем списке (высота области неизменна)", () => {
  assert.ok(stationSearchSrc.includes("appendSkeletons"),
    "нет функции скелетонов");
  /* Скелетоны добавляются в resultsList — в ту же область фиксированной
     высоты, что и результаты: загрузка не меняет высоту панели. */
  const idx = stationSearchSrc.indexOf("function appendSkeletons");
  assert.ok(idx !== -1, "нет определения appendSkeletons");
  const body = stationSearchSrc.slice(idx, idx + 900);
  assert.ok(body.includes("resultsList.appendChild"),
    "скелетоны должны добавляться в общий список результатов");
});

test("JS: списки результатов не пересоздают панель (innerHTML только списка)", () => {
  /* Перерисовка чистит только ul#search-results, не .modal__panel и не
     .modal__body — шапка с полем #search-query не пересоздаётся и
     остаётся на месте. */
  assert.ok(stationSearchSrc.includes("resultsList.innerHTML = \"\""),
    "render() чистит только список результатов");
  const panelCleanup = /modal__panel[^;]*innerHTML|modal__body[^;]*innerHTML/;
  assert.ok(!panelCleanup.test(stationSearchSrc),
    "панель модалки не должна пересоздаваться через innerHTML");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
