/**
 * tests/stats-heatmap-tooltip.test.js — hover-подсказка календарной
 * тепловой карты (js/ui/stats-heatmap.js, MR.statsHeat).
 * Запуск: node tests/stats-heatmap-tooltip.test.js
 *
 * Контракт:
 *  - подсказка — отдельный DOM-элемент #stats-heat-tooltip
 *    (.stats-heat__tooltip) в body (fixed-портал), а не внутри
 *    overflow: hidden контейнера карты;
 *  - появляется сразу на mousemove/pointermove (без таймера/rAF);
 *  - текст — ТОЛЬКО длительность дня либо «Нет прослушивания»;
 *  - центр подсказки — над центром клетки; у краёв viewport — клампится
 *    (сверху не хватает места — раскрывается под клеткой);
 *  - скрывается на mouseleave, scroll (capture), resize, blur,
 *    pointerdown/keydown, render, явный hideTooltip и dispose;
 *  - touch не открывает подсказку и не ломает tap/click;
 *  - подсказка не создаёт innerHTML / setTimeout / requestAnimationFrame
 *    (bounded rAF соседнего Hover Proximity-эффекта — отдельная фича).
 */
"use strict";

const path = require("path");
const assert = require("assert");
const fs = require("fs");

const root = path.join(__dirname, "..");

/* --- Минимальный window/document с рабочими слушателями --- */
const storageMap = new Map();
global.window = global;
global.localStorage = {
  getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
  setItem: (key, value) => { storageMap.set(key, String(value)); },
  removeItem: (key) => { storageMap.delete(key); },
  clear: () => storageMap.clear(),
};
global.Audio = function () {};
global.devicePixelRatio = 1;
global.innerWidth = 800;
global.innerHeight = 600;
global.PointerEvent = undefined; // hover-путь проверяем через mousemove/mouseleave

const winListeners = {};
global.addEventListener = function (type, handler) {
  (winListeners[type] = winListeners[type] || []).push(handler);
};
global.removeEventListener = function (type, handler) {
  const list = winListeners[type] || [];
  const index = list.indexOf(handler);
  if (index !== -1) list.splice(index, 1);
};

function fireWindow(type) {
  (winListeners[type] || []).slice().forEach(function (handler) {
    handler({ type: type, target: global });
  });
}

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag || "").toUpperCase();
    this.id = "";
    this.className = "";
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.style = {};
    this.listeners = {};
    this.hidden = false;
    this.textContent = "";
    this.clientWidth = 600;
    this.clientHeight = 100;
    this.offsetWidth = 0;
    this.offsetHeight = 0;
    this.getBoundingClientRect = () => ({
      width: this.clientWidth,
      height: this.clientHeight,
      left: 0,
      top: 0,
      right: this.clientWidth,
      bottom: this.clientHeight,
    });
  }
  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this.listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  }
  dispatch(type, extra) {
    const event = Object.assign({
      type: type,
      target: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
    }, extra || {});
    (this.listeners[type] || []).slice().forEach((handler) => handler(event));
    return event;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "id") this.id = String(value);
    if (name === "class") this.className = String(value);
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null;
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  focus() {}
  appendChild(child) {
    if (!child) return child;
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index !== -1) this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }
  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }
}

global.Node = FakeNode;

function makeCtx() {
  return {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    setTransform() {},
    setLineDash() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    closePath() {},
    clearRect() {},
    fill() {},
    stroke() {},
    fillText() {},
    measureText(text) { return { width: String(text).length * 5.6 }; },
  };
}

const canvasNode = new FakeNode("canvas");
canvasNode.width = 590;
canvasNode.height = 180;
canvasNode._rect = { left: 40, top: 80, width: 600, height: 100 };
canvasNode.getBoundingClientRect = function () {
  const rect = this._rect;
  return {
    left: rect.left, top: rect.top, width: rect.width, height: rect.height,
    right: rect.left + rect.width, bottom: rect.top + rect.height,
  };
};
const ctx = makeCtx();
canvasNode.getContext = function () { return ctx; };

const wrapNode = new FakeNode("div");
wrapNode.appendChild(canvasNode);

const docListeners = {};
const fakeDocument = {
  body: new FakeNode("body"),
  activeElement: null,
  visibilityState: "visible",
  documentElement: {
    clientWidth: 800,
    clientHeight: 600,
    getAttribute: () => null,
    style: {},
  },
  defaultView: {
    getComputedStyle: () => ({
      getPropertyValue: (name) => {
        if (name === "--accent-3") return "#22d3ee";
        if (name === "--accent") return "#38bdf8";
        if (name === "--text-dim") return "#6b7f9e";
        return "";
      },
    }),
  },
  querySelector: (selector) => {
    if (selector === "#stats-heat-canvas-wrap") return wrapNode;
    if (selector === "#stats-heat-canvas") return canvasNode;
    return null;
  },
  createElement: (tag) => new FakeNode(tag),
  createTextNode: (text) => {
    const node = new FakeNode("#text");
    node.textContent = String(text);
    return node;
  },
  addEventListener(type, handler, capture) {
    (docListeners[type] = docListeners[type] || []).push({
      handler: handler,
      capture: Boolean(capture),
    });
  },
  removeEventListener(type, handler, capture) {
    const list = docListeners[type] || [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].handler === handler && list[i].capture === Boolean(capture)) {
        list.splice(i, 1);
        break;
      }
    }
  },
};
global.document = fakeDocument;

function fireDocument(type) {
  (docListeners[type] || []).slice().forEach(function (entry) {
    entry.handler({ type: type, target: fakeDocument, preventDefault() {} });
  });
}

/* --- Загружаем только то, что нужно stats-heatmap.js --- */
["js/core/utils.js", "js/ui/stats-heatmap.js"].forEach(function (file) {
  require(path.join(root, file));
});

const MR = global.MR;
const heat = MR.statsHeat;

/* Урезанная годовая модель — те же поля, что у buildHeatmapModel. */
function buildModel(days, todayMs) {
  const pad = (v) => String(v).padStart(2, "0");
  const keyOf = (ms) => {
    const d = new Date(ms);
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  };
  const startOfDay = (ms) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const addDays = (ms, n) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
  };
  const mondayOf = (ms) => addDays(ms, -((new Date(ms).getDay() + 6) % 7));
  const today = startOfDay(todayMs);
  const firstMonday = addDays(mondayOf(today), -7 * 52);
  const levelOf = (s) => {
    const v = Number(s) || 0;
    if (v <= 0) return 0;
    if (v < 900) return 1;
    if (v < 3600) return 2;
    if (v < 10800) return 3;
    return 4;
  };
  const keys = Object.keys(days).sort();
  const firstDay = keys.length ? startOfDay(Date.parse(keys[0] + "T00:00:00")) : null;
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
        ms: ms, key: key, seconds: seconds, level: levelOf(seconds),
        kind: kind, isToday: key === keyOf(today),
      });
    }
    weeks.push({ index: w, monday: monday, cells: cells });
  }
  return {
    empty: false, hasDays: keys.length > 0, weeks: weeks, months: [],
    firstDay: firstDay, today: today, todayKey: keyOf(today),
  };
}

const TODAY = new Date(2026, 2, 19).getTime(); // чт, 19 марта 2026
const MODEL = buildModel({
  "2026-03-07": 5400, // 1 ч 30 мин
  "2026-03-08": 0,    // tracked-ноль
  "2026-03-10": 3600, // 1 ч
}, TODAY);

let selected = [];
let currentModel = null;

function renderModel(model) {
  currentModel = model || MODEL;
  selected = [];
  heat.render(currentModel, {
    selected: null,
    onSelect: (key) => selected.push(key),
    onEscape: () => {},
  });
}

function findCell(key) {
  let found = null;
  currentModel.weeks.forEach(function (week) {
    week.cells.forEach(function (cell, rowIndex) {
      if (cell.key === key) found = { cell: cell, weekIndex: week.index, rowIndex: rowIndex };
    });
  });
  return found;
}

function tooltipNode() {
  return fakeDocument.body.children.find((node) => node.id === "stats-heat-tooltip") || null;
}

/** Задаёт подсказке размеры (в браузере их дают offsetWidth/offsetHeight). */
function prepareTooltip() {
  const node = tooltipNode();
  assert.ok(node, "подсказка создана в body");
  node.offsetWidth = 92;
  node.offsetHeight = 24;
  node.getBoundingClientRect = () => ({ width: 92, height: 24, left: 0, top: 0, right: 92, bottom: 24 });
  return node;
}

function centerOfKey(key) {
  const found = findCell(key);
  assert.ok(found, "клетка " + key + " есть в модели");
  return { found: found, center: heat.cellCenter(found.weekIndex, found.rowIndex) };
}

function hoverKey(key, extra) {
  const located = centerOfKey(key);
  const rect = canvasNode._rect;
  canvasNode.dispatch("mousemove", Object.assign({
    clientX: rect.left + located.center.x,
    clientY: rect.top + located.center.y,
  }, extra || {}));
  return located;
}

function hoverAt(x, y, extra) {
  canvasNode.dispatch("mousemove", Object.assign({
    clientX: canvasNode._rect.left + x,
    clientY: canvasNode._rect.top + y,
  }, extra || {}));
}

heat.init();
prepareTooltip();
renderModel(MODEL);

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name: name, error: error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

try {
  console.log("\nS2 heatmap tooltip: DOM и монтирование");

  test("подсказка — отдельный узел #stats-heat-tooltip в body (портал)", () => {
    const node = tooltipNode();
    assert.ok(node, "body содержит #stats-heat-tooltip");
    assert.strictEqual(node.parentNode, fakeDocument.body, "прямой ребёнок body");
    assert.strictEqual(node.className, "stats-heat__tooltip", "класс .stats-heat__tooltip");
    assert.strictEqual(node.getAttribute("role"), "tooltip", "role=tooltip");
    assert.strictEqual(node.hidden, true, "изначально скрыта");
    assert.strictEqual(node.getAttribute("aria-hidden"), "true", "aria-hidden=true");
    assert.strictEqual(node.id, "stats-heat-tooltip", "id из контракта");
    assert.ok(!wrapNode.contains(node), "не внутри overflow-hidden контейнера карты");
    assert.ok(!wrapNode.contains(tooltipNode()), "карта не содержит подсказку");
  });

  test("повторный init не плодит подсказку и hover-слушатели", () => {
    const before = fakeDocument.body.children.filter((node) => node.id === "stats-heat-tooltip").length;
    const moveBefore = (canvasNode.listeners.mousemove || []).length;
    const leaveBefore = (canvasNode.listeners.mouseleave || []).length;
    heat.init();
    const after = fakeDocument.body.children.filter((node) => node.id === "stats-heat-tooltip").length;
    assert.strictEqual(before, 1, "одна подсказка до повторного init");
    assert.strictEqual(after, 1, "одна подсказка после повторного init");
    assert.strictEqual((canvasNode.listeners.mousemove || []).length, moveBefore, "mousemove не удвоен");
    assert.strictEqual((canvasNode.listeners.mouseleave || []).length, leaveBefore, "mouseleave не удвоен");
    assert.strictEqual(moveBefore, 1, "mousemove слушатель один");
    assert.strictEqual(leaveBefore, 1, "mouseleave слушатель один");
  });

  test("подсказка не блокирует hit-test: pointer-events: none в CSS", () => {
    const css = fs.readFileSync(path.join(root, "css", "components.css"), "utf8");
    const block = /\.stats-heat__tooltip\s*\{([\s\S]*?)\}/.exec(css);
    assert.ok(block, "правило .stats-heat__tooltip есть в components.css");
    assert.ok(/pointer-events\s*:\s*none/.test(block[1]), "pointer-events: none");
    assert.ok(/position\s*:\s*fixed/.test(block[1]), "position: fixed");
    assert.ok(/z-index\s*:\s*1200/.test(block[1]), "z-index выше модалок/слоёв/тостов");
    assert.ok(/\[hidden\][\s\S]*?display\s*:\s*none/.test(css), "hidden-атрибут реально скрывает");
  });

  console.log("\nS2 heatmap tooltip: текст и появление");

  test("hover показывает длительность клетки сразу, без таймера", () => {
    heat.hideTooltip();
    renderModel(MODEL);
    hoverKey("2026-03-07");
    const node = tooltipNode();
    assert.strictEqual(heat.isTooltipVisible(), true, "подсказка видима сразу в том же вызове");
    assert.strictEqual(node.hidden, false, "hidden снят");
    assert.strictEqual(node.textContent, "1 ч 30 мин", "5400 секунд = 1 ч 30 мин");
    assert.strictEqual(node.getAttribute("aria-hidden"), "false", "aria-hidden=false");
  });

  test("текст — только длительность: без даты, станций и жанров", () => {
    hoverKey("2026-03-07");
    const text = tooltipNode().textContent;
    assert.ok(/^(\d+ ч( \d+ мин)?|\d+ мин|< 1 мин|Нет прослушивания)$/.test(text),
      "формат только длительность/отсутствие: " + text);
    assert.ok(!/март|апрел|сегодня|станц|жанр/i.test(text), "никаких дат/станций/жанров");
    assert.ok(text.indexOf("·") === -1, "нет разделителей-деталей");
  });

  test("tracked-ноль → «Нет прослушивания»", () => {
    hoverKey("2026-03-08");
    assert.strictEqual(tooltipNode().textContent, "Нет прослушивания");
    assert.strictEqual(heat.isTooltipVisible(), true, "подсказка всё равно показана");
  });

  test("будущее и «до начала учёта» → «Нет прослушивания»", () => {
    hoverKey("2026-03-20");
    assert.strictEqual(tooltipNode().textContent, "Нет прослушивания", "будущий день");
    hoverKey("2026-03-06");
    assert.strictEqual(tooltipNode().textContent, "Нет прослушивания", "день до начала учёта");
  });

  test("formatTipDuration: минуты/часы и округление", () => {
    assert.strictEqual(heat.formatTipDuration(20), "< 1 мин", "меньше минуты");
    assert.strictEqual(heat.formatTipDuration(30), "1 мин", "Math.round как в formatMinutes");
    assert.strictEqual(heat.formatTipDuration(60), "1 мин", "ровно минута");
    assert.strictEqual(heat.formatTipDuration(900), "15 мин", "15 минут");
    assert.strictEqual(heat.formatTipDuration(3540), "59 мин", "59 минут");
    assert.strictEqual(heat.formatTipDuration(3600), "1 ч", "ровно час");
    assert.strictEqual(heat.formatTipDuration(5400), "1 ч 30 мин", "полтора часа");
    assert.strictEqual(heat.formatTipDuration(86400), "24 ч", "сутки");
  });

  test("tipTextForCell: только tracked с секундами даёт длительность", () => {
    assert.strictEqual(heat.tipTextForCell({ kind: "tracked", seconds: 3600 }), "1 ч");
    assert.strictEqual(heat.tipTextForCell({ kind: "tracked", seconds: 0 }), "Нет прослушивания");
    assert.strictEqual(heat.tipTextForCell({ kind: "future", seconds: 9999 }), "Нет прослушивания");
    assert.strictEqual(heat.tipTextForCell({ kind: "before", seconds: 9999 }), "Нет прослушивания");
    assert.strictEqual(heat.tipTextForCell(null), "Нет прослушивания");
  });

  test("переход на другую клетку обновляет текст", () => {
    hoverKey("2026-03-07");
    assert.strictEqual(tooltipNode().textContent, "1 ч 30 мин");
    hoverKey("2026-03-10");
    assert.strictEqual(tooltipNode().textContent, "1 ч");
    hoverKey("2026-03-08");
    assert.strictEqual(tooltipNode().textContent, "Нет прослушивания");
  });

  test("наведение на подписи/мимо клетки скрывает подсказку", () => {
    hoverKey("2026-03-07");
    const layout = heat.getLayout();
    hoverAt(2, layout.gridY + 5); // подпись дня недели слева
    assert.strictEqual(heat.isTooltipVisible(), false, "подпись — не клетка");
  });

  test("mouseleave скрывает подсказку", () => {
    hoverKey("2026-03-07");
    assert.strictEqual(heat.isTooltipVisible(), true);
    canvasNode.dispatch("mouseleave");
    assert.strictEqual(heat.isTooltipVisible(), false, "mouseleave скрыл");
  });

  console.log("\nS2 heatmap tooltip: позиция и края viewport");

  test("центр подсказки — над центром клетки, верх — над клеткой", () => {
    global.innerWidth = 800;
    canvasNode._rect = { left: 40, top: 80, width: 600, height: 100 };
    renderModel(MODEL);
    hoverKey("2026-03-07");
    const node = tooltipNode();
    const located = centerOfKey("2026-03-07");
    const layout = heat.getLayout();
    const step = layout.cell + layout.gap;
    const cellLeft = canvasNode._rect.left + layout.gridX + located.found.weekIndex * step;
    const cellTop = canvasNode._rect.top + layout.gridY + located.found.rowIndex * step;
    const cellCenterX = cellLeft + layout.cell / 2;
    const left = parseFloat(node.style.left);
    const top = parseFloat(node.style.top);
    assert.ok(Math.abs((left + 46) - cellCenterX) <= 0.51,
      "центр подсказки над центром клетки: " + left + "+46 vs " + cellCenterX);
    assert.ok(top + 24 <= cellTop, "подсказка целиком выше клетки");
    assert.strictEqual(top, Math.round(cellTop - 24 - 6), "зазор 6px над клеткой");
  });

  test("правый край viewport: подсказка клампится, не обрезается", () => {
    global.innerWidth = 650;
    renderModel(MODEL);
    hoverKey("2026-03-07");
    const layout = heat.getLayout();
    const lastWeek = 52;
    const center = heat.cellCenter(lastWeek, 6);
    hoverAt(center.x, center.y); // последняя клетка года
    const left = parseFloat(tooltipNode().style.left);
    assert.ok(left >= 8, "слева не меньше 8px");
    assert.ok(left + 92 <= 650 - 8, "справа не выходит за viewport-8: " + (left + 92));
    global.innerWidth = 800;
  });

  test("левый край viewport: центр не уезжает в минус", () => {
    canvasNode._rect = { left: -20, top: 80, width: 600, height: 100 };
    renderModel(MODEL);
    hoverAt(heat.cellCenter(0, 0).x, heat.cellCenter(0, 0).y);
    const left = parseFloat(tooltipNode().style.left);
    assert.ok(left >= 8, "левый край — не меньше 8px: " + left);
    canvasNode._rect = { left: 40, top: 80, width: 600, height: 100 };
  });

  test("недостаток места сверху: подсказка раскрывается под клеткой", () => {
    canvasNode._rect = { left: 40, top: 10, width: 600, height: 100 };
    renderModel(MODEL);
    const located = hoverKey("2026-03-09"); // понедельник, верхний ряд (gridY)
    const layout = heat.getLayout();
    const step = layout.cell + layout.gap;
    const cellTop = canvasNode._rect.top + layout.gridY + located.found.rowIndex * step;
    const cellBottom = cellTop + layout.cell;
    const top = parseFloat(tooltipNode().style.top);
    assert.ok(top >= cellBottom, "подсказка не наезжает на клетку: " + top + " vs " + cellBottom);
    assert.strictEqual(top, Math.round(cellBottom + 6), "под клеткой с тем же зазором 6px");
    canvasNode._rect = { left: 40, top: 80, width: 600, height: 100 };
  });

  console.log("\nS2 heatmap tooltip: скрытие и жизненный цикл");

  test("scroll (capture) скрывает и слушатель стоит на document", () => {
    assert.ok((docListeners.scroll || []).some((entry) => entry.capture === true),
      "scroll-слушатель на document с capture");
    hoverKey("2026-03-07");
    assert.strictEqual(heat.isTooltipVisible(), true);
    fireDocument("scroll");
    assert.strictEqual(heat.isTooltipVisible(), false, "scroll скрыл подсказку");
  });

  test("resize окна скрывает подсказку", () => {
    hoverKey("2026-03-07");
    assert.strictEqual(heat.isTooltipVisible(), true);
    fireWindow("resize");
    assert.strictEqual(heat.isTooltipVisible(), false, "resize скрыл подсказку");
  });

  test("blur окна скрывает подсказку", () => {
    hoverKey("2026-03-07");
    fireWindow("blur");
    assert.strictEqual(heat.isTooltipVisible(), false, "blur скрыл подсказку");
  });

  test("render скрывает устаревшую подсказку", () => {
    hoverKey("2026-03-07");
    assert.strictEqual(heat.isTooltipVisible(), true);
    renderModel(MODEL);
    assert.strictEqual(heat.isTooltipVisible(), false, "render скрыл");
  });

  test("pointerdown/keydown в документе скрывают (закрытие панели/модалки)", () => {
    hoverKey("2026-03-07");
    fireDocument("keydown");
    assert.strictEqual(heat.isTooltipVisible(), false, "Esc/клавиша скрывает");
    hoverKey("2026-03-07");
    fireDocument("pointerdown");
    assert.strictEqual(heat.isTooltipVisible(), false, "клик по кнопке закрытия скрывает");
    assert.ok((docListeners.pointerdown || []).some((entry) => entry.capture === true),
      "pointerdown-слушатель на document с capture");
  });

  test("публичный hideTooltip() скрывает подсказку", () => {
    hoverKey("2026-03-07");
    assert.strictEqual(heat.isTooltipVisible(), true);
    heat.hideTooltip();
    assert.strictEqual(heat.isTooltipVisible(), false);
    assert.strictEqual(tooltipNode().hidden, true, "hidden=true");
    assert.strictEqual(tooltipNode().getAttribute("aria-hidden"), "true", "aria-hidden=true");
  });

  test("click/selection не сломаны, пока подсказка видима", () => {
    renderModel(MODEL);
    const located = hoverKey("2026-03-07");
    assert.strictEqual(heat.isTooltipVisible(), true);
    const rect = canvasNode._rect;
    canvasNode.dispatch("click", {
      clientX: rect.left + located.center.x,
      clientY: rect.top + located.center.y,
    });
    assert.deepStrictEqual(selected, ["2026-03-07"], "клик выбрал день при видимой подсказке");
  });

  test("клавиатура canvas работает, пока подсказка видима", () => {
    renderModel(MODEL);
    hoverKey("2026-03-07");
    assert.strictEqual(heat.isTooltipVisible(), true);
    canvasNode.dispatch("keydown", {
      key: "ArrowDown",
      ctrlKey: false, altKey: false, metaKey: false, shiftKey: false,
    });
    assert.deepStrictEqual(selected, ["2026-03-20"],
      "ArrowDown от сегодняшнего дня выбирает следующий день (2026-03-20)");
  });

  test("dispose убирает узел и слушатели; повторный init создаёт всё заново", () => {
    hoverKey("2026-03-07");
    assert.strictEqual(heat.isTooltipVisible(), true);
    heat.dispose();
    assert.strictEqual(tooltipNode(), null, "узел подсказки удалён из body");
    assert.strictEqual((docListeners.scroll || []).length, 0, "document scroll снят");
    assert.strictEqual((winListeners.resize || []).length, 0, "window resize снят");
    assert.strictEqual((canvasNode.listeners.mousemove || []).length, 0, "mousemove снят");
    assert.strictEqual((canvasNode.listeners.mouseleave || []).length, 0, "mouseleave снят");

    heat.init();
    prepareTooltip();
    renderModel(MODEL);
    hoverKey("2026-03-07");
    assert.ok(tooltipNode(), "повторный init создал подсказку");
    assert.strictEqual(heat.isTooltipVisible(), true, "повторный init снова показывает");
    assert.strictEqual(tooltipNode().textContent, "1 ч 30 мин");
  });

  console.log("\nS2 heatmap tooltip: тач-устройства");

  test("touch-события не открывают подсказку (pointerType и touchstart)", () => {
    renderModel(MODEL);
    hoverKey("2026-03-07", { pointerType: "touch" });
    assert.strictEqual(heat.isTooltipVisible(), false, "pointerType=touch — подсказки нет");

    hoverKey("2026-03-07");
    assert.strictEqual(heat.isTooltipVisible(), true, "мышь всё ещё показывает");
    canvasNode.dispatch("touchstart");
    assert.strictEqual(heat.isTooltipVisible(), false, "touchstart скрыл подсказку");
    hoverKey("2026-03-07");
    assert.strictEqual(heat.isTooltipVisible(), false,
      "сразу после touch mousemove-эмуляция подсказку не открывает");

    // После паузы (эмуляция времени) обычный mousemove снова работает.
    const realNow = Date.now;
    Date.now = () => realNow() + 2000;
    hoverKey("2026-03-07");
    Date.now = realNow;
    assert.strictEqual(heat.isTooltipVisible(), true, "после паузы hover снова работает");
  });

  test("тап по клетке не ломается из-за подсказки (click по-прежнему выбирает)", () => {
    renderModel(MODEL);
    canvasNode.dispatch("touchstart");
    const located = hoverKey("2026-03-07", { pointerType: "touch" });
    const rect = canvasNode._rect;
    canvasNode.dispatch("click", {
      clientX: rect.left + located.center.x,
      clientY: rect.top + located.center.y,
    });
    assert.deepStrictEqual(selected, ["2026-03-07"], "тап выбирает день, подсказка не мешает");
    assert.strictEqual(heat.isTooltipVisible(), false, "подсказка после тапа не висит");
  });

  console.log("\nS2 heatmap tooltip: CSS и контракт разметки");

  test("CSS: fixed-портал, z-index, светлая тема", () => {
    const css = fs.readFileSync(path.join(root, "css", "components.css"), "utf8");
    assert.ok(/html\[data-theme="light"\]\s+\.stats-heat__tooltip\s*\{/.test(css),
      "есть правило светлой темы для подсказки");
    const block = /\.stats-heat__tooltip\s*\{([\s\S]*?)\}/.exec(css);
    assert.ok(block && /background\s*:\s*var\(--surface-2\)/.test(block[1]),
      "фон из токена темы");
    assert.ok(block && /color\s*:\s*var\(--text\)/.test(block[1]), "цвет текста из токена");
    assert.ok(block && /border-radius\s*:\s*var\(--radius-sm\)/.test(block[1]), "радиус из токена");
  });

  test("stats.js: закрытие модалки и возврат слоя «Пульта» скрывают подсказку", () => {
    const statsJs = fs.readFileSync(path.join(root, "js", "ui", "stats.js"), "utf8");
    assert.ok(/function\s+unmountPanel\s*\(\)\s*\{[\s\S]{0,120}?hideHeatTooltip\(\)/.test(statsJs),
      "unmountPanel() сначала скрывает подсказку");
    assert.ok(/MR\.modal\.open\("#modal-stats",\s*\{\s*onClose:\s*hideHeatTooltip\s*\}\)/.test(statsJs),
      "модалка статистики закрывает подсказку через onClose");
    assert.ok(/function\s+hideHeatTooltip\s*\(\)/.test(statsJs),
      "есть helper hideHeatTooltip");
  });

  test("stats-heatmap.js: только textContent, без innerHTML/таймеров/rAF", () => {
    const source = fs.readFileSync(path.join(root, "js", "ui", "stats-heatmap.js"), "utf8");
    assert.ok(!/\.innerHTML\s*=/.test(source), "innerHTML в модуле не присваивается");
    assert.ok(/node\.textContent\s*=\s*tipTextForCell\(cell\)/.test(source),
      "текст подсказки ставится через textContent");
    assert.ok(!/\bsetTimeout\s*\(/.test(source), "нет setTimeout — подсказка без задержки");
    // Сам модуль теперь содержит bounded rAF Hover Proximity (отдельная
    // фича), но секция подсказки не должна создавать собственный кадр.
    // Последнее вхождение — секция функций подсказки (первое вхождение
    // стоит в блоке констант и захватило бы Hover Proximity-код).
    const tipStart = source.lastIndexOf("/* --- Подсказка при наведении --- */");
    const tipEnd = source.indexOf("/* --- Отрисовка --- */", tipStart);
    assert.ok(tipStart !== -1 && tipEnd > tipStart, "секция подсказки найдена");
    const tipSource = source.slice(tipStart, tipEnd);
    assert.ok(!/\brequestAnimationFrame\s*\(/.test(tipSource),
      "подсказка не создаёт свой rAF");
    assert.ok(source.indexOf("stats-heat-tooltip") !== -1, "id подсказки в коде");
    assert.ok(source.indexOf("stats-heat__tooltip") !== -1, "класс подсказки в коде");
  });
} finally {
  heat.dispose();
}

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
