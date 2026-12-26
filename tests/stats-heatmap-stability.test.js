/**
 * tests/stats-heatmap-stability.test.js — 3.19.x: выбор дня не двигает
 * тепловую карту («Карточки», модалка статистики).
 * Запуск: node tests/stats-heatmap-stability.test.js
 *
 * Причина бага (найдена в реальном Chrome, BUG: первый клик/Enter после
 * открытия «сдвигал» шкалу):
 *  1. модалка статистики открывается с анимацией scale; measure() читал
 *     getBoundingClientRect (масштабированный размер) и запоминал карту
 *     уже, чем она станет после анимации. Следующий render (выбор дня)
 *     пересчитывал полную ширину — карта «прыгала»;
 *  2. появление деталей дня включало вертикальную полосу прокрутки у
 *     .modal__body, ширина контента уменьшалась — клетки пересчитывались.
 *
 * Контракт:
 *  - measure() берёт лейаутную ширину (clientWidth), а не rect под
 *    transform;
 *  - у скролл-контейнеров статистики зарезервирован жёлоб прокрутки
 *    (scrollbar-gutter: stable), поэтому появление/исчезновение полосы
 *    не меняет ширину и геометрию карты;
 *  - выбор дня/Enter не пишет scrollLeft/не зовёт scrollIntoView/focus
 *    и не меняет ширину canvas — только перерисовывает выделение и
 *    детали.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const componentsCss = fs.readFileSync(path.join(root, "css", "components.css"), "utf8");
const consoleCss = fs.readFileSync(path.join(root, "css", "layouts", "console.css"), "utf8");
const statsJs = fs.readFileSync(path.join(root, "js", "ui", "stats.js"), "utf8");
const heatJs = fs.readFileSync(path.join(root, "js", "ui", "stats-heatmap.js"), "utf8");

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

console.log("\n3.19.x: выбор дня не двигает тепловую карту");

test("«Карточки»: у .modal__body статистики зарезервирован жёлоб прокрутки", () => {
  const probe = "#modal-stats .modal__body";
  const start = componentsCss.indexOf(probe);
  assert.ok(start !== -1, "нет правила #modal-stats .modal__body в components.css");
  const open = componentsCss.indexOf("{", start);
  const body = componentsCss.slice(open + 1, componentsCss.indexOf("}", open));
  assert.ok(/scrollbar-gutter:\s*stable/.test(body),
    "scrollbar-gutter: stable не задан — появление деталей меняет ширину: " + body.trim());
});

test("«Пульт»: скролл-контейнер со статистикой тоже резервирует жёлоб", () => {
  const rule = consoleCss.match(
    /html\[data-layout="console"\] \.pult-layer__body:has\(\.stats-panel\)\s*\{[^}]*\}/);
  assert.ok(rule, "нет правила :has(.stats-panel) со scrollbar-gutter в console.css");
  assert.ok(/scrollbar-gutter:\s*stable/.test(rule[0]),
    "у слоя «Пульта» со статистикой нет scrollbar-gutter: stable: " + rule[0]);
});

test("measure() читает clientWidth (лейаут), а не rect под transform", () => {
  const start = heatJs.indexOf("function measure()");
  assert.ok(start !== -1, "нет measure() в stats-heatmap.js");
  const end = heatJs.indexOf("function hitTest", start);
  const body = heatJs.slice(start, end);
  assert.ok(/container\.clientWidth/.test(body),
    "measure() не использует clientWidth контейнера");
  const clientAt = body.indexOf("container.clientWidth");
  const rectAt = body.indexOf("container.getBoundingClientRect");
  assert.ok(clientAt !== -1, "нет clientWidth");
  assert.ok(rectAt === -1 || rectAt > clientAt,
    "getBoundingClientRect не должен быть основным источником ширины");
  assert.ok(/layoutWidth > 0/.test(body),
    "нужен fallback на rect только при отсутствии clientWidth (тестовый DOM)");
});

test("canvas.width меняется только в measure(), а не при выборе дня", () => {
  const styleWrites = heatJs.match(/canvas\.style\.width\s*=/g) || [];
  assert.strictEqual(styleWrites.length, 1,
    "ширину canvas должен писать только measure(), найдено: " + styleWrites.length);
  const measureAt = heatJs.indexOf("function measure()");
  const writeAt = heatJs.indexOf("canvas.style.width");
  assert.ok(writeAt > measureAt && writeAt < heatJs.indexOf("function hitTest", measureAt),
    "запись canvas.style.width должна жить в measure()");
});

test("выбор дня не фокусирует canvas и не прокручивает панель", () => {
  const selectAt = statsJs.indexOf("function selectHeatmapDay");
  const after = statsJs.slice(selectAt, statsJs.indexOf("function clearHeatSelection", selectAt));
  ["focus(", "scrollIntoView", "scrollLeft", "scrollTop"].forEach((needle) => {
    assert.ok(after.indexOf(needle) === -1,
      "selectHeatmapDay не должен звать " + needle);
  });
  assert.ok(after.includes("applyHeatSelection(dateKey)"),
    "выделение должно идти через render карты");
});

test("карта не читает DOM деталей (геометрия от содержимого не зависит)", () => {
  assert.ok(heatJs.indexOf("stats-heatmap-detail") === -1,
    "stats-heatmap.js не должен знать про узел деталей");
  assert.ok(heatJs.indexOf("heatDetail") === -1,
    "stats-heatmap.js не должен читать heatDetail");
});

test("обёртка карты не создаёт горизонтальную прокрутку", () => {
  const start = componentsCss.indexOf(".stats-heat__wrap {");
  const body = componentsCss.slice(start, componentsCss.indexOf("}", start));
  assert.ok(/overflow:\s*hidden/.test(body),
    "у .stats-heat__wrap должен быть overflow: hidden: " + body.trim());
  assert.ok(!/overflow-x:\s*(auto|scroll)/.test(body),
    "горизонтальная прокрутка обёртки недопустима");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
