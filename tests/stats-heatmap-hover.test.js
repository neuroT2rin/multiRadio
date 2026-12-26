/**
 * tests/stats-heatmap-hover.test.js — Hover Proximity Effect тепловой карты
 * (3.18.15).
 * Запуск: node tests/stats-heatmap-hover.test.js
 *
 * Проверяется:
 *  1. по умолчанию эффект выключен (общий модуль не знает компоновок);
 *  2. при включении клетка под указателем плавно увеличивается, исходная
 *     сетка/hit-test при этом не меняются;
 *  3. tween заканчивается и не оставляет постоянного rAF-цикла;
 *  4. off-клетка (до учёта/будущее) тоже увеличивается;
 *  5. prefers-reduced-motion — без анимации, сразу конечный размер;
 *  6. hover не ломает клик/клавиатуру и переживает resize;
 *  7. адаптеры компоновок включают эффект только в «Карточках»;
 *  8. в js/ui/stats-heatmap.js нет литералов названий компоновок.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const harness = require("./_harness");

const root = path.join(__dirname, "..");
const env = harness.installGlobals();
const timers = harness.fakeTimers();
const doc = env.document;

global.devicePixelRatio = 1;

/* --- Документ: контейнер + canvas, который реально рисует --- */

const PROBE_WIDTH = 600;
const wrap = doc.createElement("div");
wrap.id = "stats-heat-canvas-wrap";
const canvas = doc.createElement("canvas");
canvas.id = "stats-heat-canvas";
wrap.appendChild(canvas);
doc.body.appendChild(wrap);

function rect(width) {
  return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: 220, width: width, height: 220 };
}
wrap.getBoundingClientRect = () => rect(PROBE_WIDTH);
canvas.getBoundingClientRect = () => rect(PROBE_WIDTH);

/* Записывающий 2d-контекст: пути заливок/обводок нужны для проверки масштаба. */
let fills = [];
let strokes = [];
const ctx = {
  fillStyle: "",
  strokeStyle: "",
  lineWidth: 1,
  font: "",
  textAlign: "left",
  textBaseline: "alphabetic",
  _points: [],
  _dash: [],
  setTransform() {},
  clearRect() {},
  setLineDash(dash) { this._dash = dash || []; },
  beginPath() { this._points = []; },
  moveTo(x, y) { this._points.push([x, y]); },
  lineTo(x, y) { this._points.push([x, y]); },
  quadraticCurveTo(cx, cy, x, y) {
    this._points.push([cx, cy]);
    this._points.push([x, y]);
  },
  closePath() {},
  fill() {
    fills.push({ style: this.fillStyle, points: this._points.slice() });
  },
  stroke() {
    strokes.push({
      style: this.strokeStyle,
      lineWidth: this.lineWidth,
      dash: (this._dash || []).slice(),
      points: this._points.slice(),
    });
  },
  fillText() {},
  measureText(text) { return { width: String(text || "").length * 5.5 }; },
};
canvas._ctx = ctx;

harness.loadModules(["js/core/utils.js", "js/ui/stats-heatmap.js"], { fresh: true });
const MR = global.MR;
const heat = MR.statsHeat;

/* --- Модель года: контракт buildHeatmapModel (weeks/cells/months/todayKey) --- */

function buildModel(days, todayMs) {
  const pad = (value) => String(value).padStart(2, "0");
  const keyOf = (ms) => {
    const date = new Date(ms);
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
  };
  const startOfDay = (ms) => {
    const date = new Date(ms);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  };
  const addDays = (ms, daysCount) => {
    const date = new Date(ms);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + daysCount).getTime();
  };
  const mondayOf = (ms) => {
    const date = new Date(ms);
    return addDays(ms, -((date.getDay() + 6) % 7));
  };
  const today = startOfDay(todayMs);
  const lastMonday = mondayOf(today);
  const firstMonday = addDays(lastMonday, -7 * 52);
  const levelOf = (seconds) => {
    const value = Number(seconds) || 0;
    if (value <= 0) return 0;
    if (value < 900) return 1;
    if (value < 3600) return 2;
    if (value < 10800) return 3;
    return 4;
  };
  const keys = Object.keys(days).sort();
  const firstDay = keys.length ? startOfDay(new Date(keys[0] + "T00:00:00").getTime()) : null;
  const weeks = [];
  for (let w = 0; w < 53; w += 1) {
    const monday = addDays(firstMonday, w * 7);
    const cells = [];
    for (let d = 0; d < 7; d += 1) {
      const ms = addDays(monday, d);
      const key = keyOf(ms);
      const kind = ms > today ? "future" : (firstDay === null || ms < firstDay ? "before" : "tracked");
      const seconds = kind === "tracked" ? (Number(days[key]) || 0) : 0;
      cells.push({
        ms: ms,
        key: key,
        seconds: seconds,
        level: levelOf(seconds),
        kind: kind,
        isToday: key === keyOf(today),
      });
    }
    weeks.push({ index: w, monday: monday, cells: cells });
  }
  return { weeks: weeks, months: [], todayKey: keyOf(today), today: today };
}

const TODAY = new Date(2026, 2, 19).getTime();
const model = buildModel({
  "2026-03-07": 3600,
  "2026-03-10": 60,
  "2026-03-12": 12000,
}, TODAY);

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

function pathWidth(points) {
  let min = Infinity;
  let max = -Infinity;
  (points || []).forEach((point) => {
    min = Math.min(min, point[0]);
    max = Math.max(max, point[0]);
  });
  return max - min;
}

function maxFillWidth() {
  return fills.reduce((best, entry) => Math.max(best, pathWidth(entry.points)), 0);
}

function maxStrokeWidth() {
  return strokes.reduce((best, entry) => Math.max(best, pathWidth(entry.points)), 0);
}

function move(x, y, pointerType) {
  canvas.dispatchEvent({
    type: "pointermove",
    clientX: x,
    clientY: y,
    pointerType: pointerType || "mouse",
  });
}

function drawOnce() {
  fills = [];
  strokes = [];
  heat.render(model, {});
}

console.log("\nHover Proximity: тепловая карта (3.18.15)");

heat.init();
heat.render(model, {});

test("1. по умолчанию выключен: наведение не запускает rAF и не рисует", () => {
  const state = heat.hoverState();
  assert.strictEqual(state.enabled, false, "эффект включён без адаптера компоновки");
  const center = heat.cellCenter(50, 5);
  const callsBefore = fills.length;
  move(center.x, center.y);
  assert.strictEqual(heat.hoverState().key, null, "клетка подсветилась при выключенном эффекте");
  assert.strictEqual(timers.pending(), 0, "появился запланированный кадр");
  assert.strictEqual(fills.length, callsBefore, "карта перерисовалась без причины");
});

test("2. наведение плавно увеличивает клетку (rAF-кадры, затем остановка)", () => {
  heat.setHoverProximity(true);
  drawOnce();
  const center = heat.cellCenter(50, 5);
  move(center.x, center.y);
  assert.strictEqual(heat.hoverState().key, "2026-03-07", "клетка под указателем не найдена");
  assert.strictEqual(heat.hoverState().target, 1, "цель анимации не 1");
  assert.ok(timers.pending() > 0, "tween не запланирован");

  fills = [];
  timers.flush(400);
  assert.strictEqual(heat.hoverState().progress, 1, "анимация не дошла до 1");
  assert.strictEqual(timers.pending(), 0, "остался постоянный rAF-цикл");

  const layout = heat.getLayout();
  assert.ok(maxFillWidth() >= layout.cell * (1 + heat.HOVER_SCALE) - 0.01,
    "клетка не увеличена: " + maxFillWidth().toFixed(2) + " при клетке " + layout.cell.toFixed(2));
  assert.ok(heat.HOVER_SCALE > 0.05 && heat.HOVER_SCALE < 0.3,
    "масштаб должен быть заметным, но аккуратным: " + heat.HOVER_SCALE);
});

test("3. hit-test и клик не зависят от увеличения", () => {
  const center = heat.cellCenter(50, 5);
  const before = heat.hitTest(center.x, center.y);
  move(center.x, center.y);
  const after = heat.hitTest(center.x, center.y);
  assert.strictEqual(after, before, "hit-test изменился из-за hover");

  const selected = [];
  heat.render(model, { selected: null, onSelect: (key) => selected.push(key) });
  canvas.dispatchEvent({ type: "click", clientX: center.x, clientY: center.y });
  assert.deepStrictEqual(selected, ["2026-03-07"], "клик по клетке не выбрал день");
});

test("4. уход указателя уменьшает клетку и очищает состояние", () => {
  canvas.dispatchEvent({ type: "pointerleave" });
  assert.strictEqual(heat.hoverState().target, 0, "цель уменьшения не 0");
  timers.flush(400);
  assert.strictEqual(heat.hoverState().key, null, "клетка не отпущена");
  assert.strictEqual(heat.hoverState().progress, 0, "масштаб не вернулся к 1");
  assert.strictEqual(timers.pending(), 0, "rAF не остановлен после ухода");
  drawOnce();
  assert.ok(Math.abs(maxFillWidth() - heat.getLayout().cell) < 0.01,
    "клетка осталась увеличенной после ухода");
});

test("5. off-клетка (будущее) тоже увеличивается", () => {
  const cell = model.weeks[52].cells[6];
  assert.notStrictEqual(cell.kind, "tracked", "предусловие: клетка должна быть off");
  const center = heat.cellCenter(52, 6);
  strokes = [];
  move(center.x, center.y);
  timers.flush(400);
  const layout = heat.getLayout();
  assert.strictEqual(heat.hoverState().key, cell.key, "off-клетка не найдена");
  assert.ok(maxStrokeWidth() >= layout.cell * (1 + heat.HOVER_SCALE) - 0.01,
    "рамка off-клетки не увеличена: " + maxStrokeWidth().toFixed(2));
});

test("6. prefers-reduced-motion: без анимации, сразу конечный размер", () => {
  const original = MR.utils.prefersReducedMotion;
  MR.utils.prefersReducedMotion = () => true;
  try {
    const center = heat.cellCenter(49, 4);
    move(center.x, center.y);
    assert.strictEqual(heat.hoverState().progress, 1, "reduced-motion не отключил tween");
    assert.strictEqual(timers.pending(), 0, "reduced-motion всё равно запланировал кадр");
    canvas.dispatchEvent({ type: "pointerleave" });
    assert.strictEqual(heat.hoverState().key, null, "reduced-motion не сбросил клетку сразу");
  } finally {
    MR.utils.prefersReducedMotion = original;
  }
});

test("7. тач-наведение не оставляет подсветку", () => {
  const center = heat.cellCenter(50, 5);
  move(center.x, center.y);
  timers.flush(400);
  assert.strictEqual(heat.hoverState().key, "2026-03-07", "предусловие: hover включён");
  move(center.x, center.y, "touch");
  assert.strictEqual(heat.hoverState().key, null, "touch оставил hover-подсветку");
  timers.flush(400);
});

test("8. resize пересчитывает сетку, не сбрасывая hover", () => {
  const center = heat.cellCenter(50, 5);
  move(center.x, center.y);
  timers.flush(400);
  const keyBefore = heat.hoverState().key;
  const widthBefore = canvas.width;

  wrap.getBoundingClientRect = () => rect(480);
  canvas.getBoundingClientRect = () => rect(480);
  global.dispatchEvent({ type: "resize" });
  assert.notStrictEqual(canvas.width, widthBefore, "canvas не перемерен после resize");
  assert.strictEqual(heat.hoverState().key, keyBefore, "hover потерялся при resize");
  assert.strictEqual(timers.pending(), 0, "resize запустил постоянный rAF");

  wrap.getBoundingClientRect = () => rect(PROBE_WIDTH);
  canvas.getBoundingClientRect = () => rect(PROBE_WIDTH);
  global.dispatchEvent({ type: "resize" });
});

test("9. адаптеры: эффект включают «Карточки», «Пульт» выключает", () => {
  heat.dispose();
  harness.installGlobals();
  delete global.MR;

  const registered = {};
  const hoverCalls = [];
  global.MR = {
    layouts: {
      register(adapter) {
        registered[adapter.id] = adapter;
        return true;
      },
    },
    store: { state: { ui: { layout: "cards" } } },
    statsHeat: {
      setHoverProximity(value) { hoverCalls.push(value); },
    },
    modal: { hasOpen: false },
    pult: {
      activate() {},
      deactivate() {},
    },
  };

  harness.loadModules(["js/ui/layouts/cards.js", "js/ui/layouts/console.js"], { fresh: true });

  registered.cards.activate();
  assert.deepStrictEqual(hoverCalls, [true], "«Карточки» не включили hover");
  registered.cards.deactivate();
  assert.deepStrictEqual(hoverCalls, [true, false], "«Карточки» не выключили hover");
  registered.console.activate();
  assert.deepStrictEqual(hoverCalls, [true, false, false], "«Пульт» не выключил hover");
  registered.console.deactivate();
  assert.deepStrictEqual(hoverCalls, [true, false, false, false],
    "«Пульт» не выключил hover при деактивации");
});

test("10. общий модуль карты не содержит литералов названий компоновок", () => {
  const source = fs.readFileSync(path.join(root, "js", "ui", "stats-heatmap.js"), "utf8");
  assert.ok(!/["'](cards|console)["']/.test(source),
    "stats-heatmap.js знает название компоновки");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
