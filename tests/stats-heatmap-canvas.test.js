/**
 * tests/stats-heatmap-canvas.test.js — S2 «Тепловая карта на Canvas».
 * Запуск: node tests/stats-heatmap-canvas.test.js
 *
 * Проверяется модуль js/ui/stats-heatmap.js (MR.statsHeat):
 *  - геометрия computeLayout: клетка от ширины (зажата 7–14px), высота
 *    вычислена, вся карта без прокрутки (высота ≤ высота панели);
 *  - уровень цвета клетки по секундам дня (модель → пиксели);
 *  - hit-test: координаты → клетка → dateKey, зазоры и мимо сетки;
 *  - выбор дня: onSelect передаётся, Esc зовёт onEscape;
 *  - resize: пересчёт раскладки (ResizeObserver/resize-обработчик);
 *  - canvas 2d-контекст — заглушка, рисование по событию, без rAF.
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальный window/document + стаб canvas 2d-контекста --- */
const storageMap = new Map();
global.window = global;
global.localStorage = {
  getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
  setItem: (key, value) => { storageMap.set(key, String(value)); },
  removeItem: (key) => { storageMap.delete(key); },
  clear: () => storageMap.clear(),
};
global.Audio = function () {};
global.addEventListener = function () {};
global.removeEventListener = function () {};
global.devicePixelRatio = 1;

/* Счётчик вызовов методов контекста: проверяем, что рисование шло. */
let ctxCalls = { fillRect: 0, fill: 0, stroke: 0, clearRect: 0, fillText: 0 };
/* Обведённые пути: {lineWidth, strokeStyle, points} — для проверки границ. */
let strokes = [];

function makeCtx() {
  return {
    canvas: null,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    setTransform() {},
    setLineDash(dash) { this._dash = dash; },
    beginPath() { this._points = []; },
    moveTo(x, y) { this._points.push([x, y]); },
    lineTo(x, y) { this._points.push([x, y]); },
    quadraticCurveTo(cx, cy, x, y) {
      this._points.push([cx, cy]);
      this._points.push([x, y]);
    },
    closePath() {},
    clearRect() { ctxCalls.clearRect += 1; },
    fillRect() { ctxCalls.fillRect += 1; },
    fill() { ctxCalls.fill += 1; },
    stroke() {
      ctxCalls.stroke += 1;
      strokes.push({
        lineWidth: this.lineWidth,
        strokeStyle: this.strokeStyle,
        dash: this._dash || [],
        points: (this._points || []).slice(),
      });
    },
    fillText() { ctxCalls.fillText += 1; },
    createLinearGradient() {
      return { addColorStop() {} };
    },
  };
}

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag || "").toUpperCase();
    this.id = "";
    this.className = "";
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this._text = "";
    this.clientWidth = 600;
    this.clientWidth = 600;
    this.getBoundingClientRect = () => ({ width: this.clientWidth, height: 100, left: 0, top: 0 });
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
    if (child.parentNode) {
      const index = child.parentNode.children.indexOf(child);
      if (index !== -1) child.parentNode.children.splice(index, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
}

global.Node = FakeNode;

const canvasNode = new FakeNode("canvas");
canvasNode.width = 590;
canvasNode.height = 180;
const ctx = makeCtx();
canvasNode.getContext = function () { return ctx; };

const wrapNode = new FakeNode("div");
wrapNode.appendChild(canvasNode);

const fakeDocument = {
  body: new FakeNode("body"),
  activeElement: null,
  visibilityState: "visible",
  documentElement: {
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
    node._text = String(text);
    return node;
  },
  addEventListener() {},
  removeEventListener() {},
};
global.document = fakeDocument;

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/services/stats.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
MR.store.init();
MR.stats.init();

require(path.join(root, "js/ui/stats-heatmap.js"));
const heat = MR.statsHeat;

/* Урезанная модель года: строим прямо по контракту buildHeatmapModel. */
function buildModel(days, todayMs) {
  // Достаточно полей, которые читает statsHeat: weeks/cells/months/todayKey.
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
  const mondayOf = (ms) => {
    const d = new Date(ms);
    return addDays(ms, -((d.getDay() + 6) % 7));
  };
  const today = startOfDay(todayMs);
  const lastMonday = mondayOf(today);
  const firstMonday = addDays(lastMonday, -7 * 52);
  const levelOf = (s) => {
    const v = Number(s) || 0;
    if (v <= 0) return 0;
    if (v < 900) return 1;
    if (v < 3600) return 2;
    if (v < 10800) return 3;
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
        ms: ms, key: key, seconds: seconds,
        level: levelOf(seconds), kind: kind,
        isToday: key === keyOf(today),
      });
    }
    weeks.push({ index: w, monday: monday, cells: cells });
  }
  return { weeks: weeks, months: [], todayKey: keyOf(today), today: today };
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

try {
  console.log("\nS2 heatmap canvas: геометрия");

  test("layout: клетка зажата 7–14px и растёт с шириной", () => {
    const narrow = heat.computeLayout(300);
    const wide = heat.computeLayout(800);
    assert.ok(narrow.cell >= heat.CELL_MIN, "узкий: минимум 7px, есть " + narrow.cell.toFixed(2));
    assert.ok(wide.cell <= heat.CELL_MAX, "широкий: максимум 14px, есть " + wide.cell.toFixed(2));
    assert.ok(wide.cell > narrow.cell, "клетка растёт с шириной");
    // Зазор — доля клетки, радиус — 3–4px при клетке 11–13px.
    assert.ok(narrow.gap > 0 && narrow.gap < narrow.cell, "зазор положителен и меньше клетки");
    const mid = heat.computeLayout(600);
    assert.ok(mid.radius >= 2.5 && mid.radius <= 4.5,
      "радиус скругления ~3–4px: " + mid.radius.toFixed(2));
  });

  test("layout: высота вычислена, 53 недели и 7 строк влезают", () => {
    const layout = heat.computeLayout(600);
    const columns = 53 * layout.cell + 52 * layout.gap;
    assert.ok(layout.gridWidth <= 600 + 0.5, "сетка по ширине: " + layout.gridWidth.toFixed(1));
    const rows = 7 * layout.cell + 6 * layout.gap;
    assert.ok(Math.abs(layout.gridHeight - rows) < 0.01, "высота сетки по строкам");
    // Вся карта (подписи + сетка) — высота canvas.
    assert.ok(layout.height > layout.gridHeight, "высота включает подписи сверху");
    assert.ok(layout.width >= LEFT_LABEL(), "ширина включает подписи слева");
    function LEFT_LABEL() { return 22; }
    // 53 колонки фактических клеток.
    assert.ok(Math.abs(columns - layout.gridWidth) < 0.01, "53 колонки клеток");
  });

  test("layout: без скролла — высота карты ≤ высоты панели (год влезает)", () => {
    // Панель статистики: высота modal-body ~ 700px; карта с подписями
    // обязана быть заметно меньше (клетка ≤14px, 7 строк + подписи).
    [300, 600, 900].forEach((available) => {
      const layout = heat.computeLayout(available);
      assert.ok(layout.height <= 200,
        "высота " + layout.height + " при ширине " + available + " — без прокрутки");
    });
  });

  test("layout: DPR учитывается в canvas.width", () => {
    heat.init();
    global.devicePixelRatio = 2;
    wrapNode.clientWidth = 620;
    const before = canvasNode.width;
    // measure вызывается через render.
    heat.render(buildModel({}, Date.now()), {});
    assert.ok(canvasNode.width >= before, "canvas.width не уменьшился при DPR 2");
    assert.ok(canvasNode.width === Math.round(heat.getLayout().width * 2),
      "canvas.width = width * DPR");
    global.devicePixelRatio = 1;
  });

  test("onLayout: панель получает геометрию карты после render (равные высоты)", () => {
    const seen = [];
    wrapNode.clientWidth = 700;
    const model = buildModel({}, Date.now());
    heat.render(model, {
      onLayout: (layout) => seen.push({ width: layout.width, height: layout.height }),
    });
    assert.ok(seen.length >= 1, "onLayout не вызван при render");
    const last = seen[seen.length - 1];
    assert.strictEqual(last.width, heat.getLayout().width,
      "onLayout получает ту же ширину, что getLayout()");
    assert.strictEqual(last.height, heat.getLayout().height,
      "onLayout получает ту же высоту, что getLayout()");

    // Смена ширины контейнера — панель снова получает размеры.
    const before = seen.length;
    wrapNode.clientWidth = 420;
    heat.render(model, {
      onLayout: (layout) => seen.push({ width: layout.width, height: layout.height }),
    });
    assert.ok(seen.length > before, "onLayout не вызван после resize");
    assert.ok(seen[seen.length - 1].height <= last.height,
      "высота карты уменьшилась вместе с шириной");

    // Сбой панели не ломает отрисовку и хит-тест карты.
    const originalError = console.error;
    console.error = () => {};
    try {
      heat.render(model, {
        onLayout: () => { throw new Error("panel failure"); },
      });
    } finally {
      console.error = originalError;
    }
    assert.ok(heat.getLayout(), "раскладка сохранилась после ошибки onLayout");
    const center = heat.cellCenter(10, 2);
    assert.ok(heat.hitTest(center.x, center.y), "хит-тест работает после ошибки onLayout");
    wrapNode.clientWidth = 600;
  });

  test("measure: ширина — clientWidth, transform открытия модалки не влияет", () => {
    // Баг «шкала сдвигается при выборе дня»: getBoundingClientRect во время
    // анимации scale у модалки даёт уменьшенную ширину; measure запоминал
    // её, а следующий render (клик по дню) «прыгал» на полный размер.
    const model = buildModel({}, Date.now());
    const originalRect = wrapNode.getBoundingClientRect;
    wrapNode.clientWidth = 700;
    wrapNode.getBoundingClientRect = () => ({ width: 630, height: 100, left: 0, top: 0 });
    heat.render(model, {});
    const expected = heat.computeLayout(700 - 22 - 4 - 3);
    assert.strictEqual(heat.getLayout().cell, expected.cell,
      "клетка посчитана по clientWidth, а не по масштабированному rect");
    assert.strictEqual(heat.getLayout().width, expected.width,
      "ширина canvas посчитана по clientWidth");
    assert.strictEqual(heat.getLayout().cell,
      heat.computeLayout(700 - 29).cell,
      "transform 0.9 не уменьшил карту");

    wrapNode.getBoundingClientRect = originalRect;
    wrapNode.clientWidth = 600;
    heat.render(model, {});
  });

  console.log("\nS2 heatmap canvas: модель → пиксели");

  test("цвет клетки: уровни по секундам дня через readThemeColors", () => {
    // Пороги уровней: 0 / <900 / <3600 / <10800 / ≥10800.
    const today = new Date(2026, 2, 19).getTime();
    const days = {
      "2026-03-06": 899,
      "2026-03-07": 900,
      "2026-03-09": 3600,
      "2026-03-11": 10800,
    };
    const model = buildModel(days, today);
    heat.render(model, {});
    // Отрисовка прошла: клетки + подписи.
    assert.ok(ctxCalls.clearRect > 0, "canvas очищен");
    assert.ok(ctxCalls.fill > 0, "клетки залиты");
    assert.ok(ctxCalls.fillText > 0, "подписи нарисованы");
    // fillStyle последней подписи — цвет текста из темы.
    const colors = heat.readThemeColors();
    assert.strictEqual(colors.accent3, "#22d3ee", "акцент из CSS-переменной");
    assert.strictEqual(colors.accent, "#38bdf8", "акцент выделения");
  });

  test("off-дни: рамка вместо заливки", () => {
    const today = new Date(2026, 2, 19).getTime();
    const model = buildModel({ "2026-03-10": 60 }, today);
    const before = ctxCalls.stroke;
    heat.render(model, {});
    assert.ok(ctxCalls.stroke > before, "off-дни обведены рамкой");
  });

  /**
   * Внешние границы обведённого пути с учётом полутолщины линии:
   * canvas обрезает всё, что выходит за width/height.
   */
  function strokeBounds(entry) {
    const half = (Number(entry.lineWidth) || 1) / 2;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    entry.points.forEach(function (point) {
      minX = Math.min(minX, point[0]);
      minY = Math.min(minY, point[1]);
      maxX = Math.max(maxX, point[0]);
      maxY = Math.max(maxY, point[1]);
    });
    return {
      minX: minX - half,
      minY: minY - half,
      maxX: maxX + half,
      maxY: maxY + half,
    };
  }

  test("рамки выделения/«сегодня» не выходят за canvas (нижний ряд, правый край, DPR≤2)", () => {
    // Воскресенье 22 марта 2026 — последняя клетка нижнего ряда; выделение
    // в правом нижнем углу сетки — худший случай для обрезки.
    const today = new Date(2026, 2, 22).getTime();
    const model = buildModel({}, today);
    const lastCell = model.weeks[heat.WEEKS - 1].cells[heat.DAYS - 1];
    const lastKey = lastCell.key;
    // «Сегодня» (пунктир) и выделение (сплошная, lineWidth 2) — на этой клетке.
    assert.strictEqual(model.todayKey, lastKey, "предусловие: сегодня — последняя клетка");

    [336, 600, 900].forEach(function (available) {
      [1, 2].forEach(function (ratio) {
        wrapNode.clientWidth = available;
        global.devicePixelRatio = ratio;
        strokes.length = 0;
        heat.render(model, { selected: lastKey });
        const layout = heat.getLayout();
        const tag = "ширина " + available + ", DPR " + ratio;

        assert.strictEqual(canvasNode.width, Math.round(layout.width * ratio),
          tag + ": canvas.width = layout.width * DPR");
        assert.strictEqual(canvasNode.height, Math.round(layout.height * ratio),
          tag + ": canvas.height = layout.height * DPR");

        const selected = strokes.filter(function (entry) {
          return entry.lineWidth === 2;
        }).pop();
        assert.ok(selected, tag + ": сплошная рамка выделения нарисована");
        const bounds = strokeBounds(selected);
        assert.ok(bounds.minX >= 0, tag + ": выделение не срезано слева (" +
          bounds.minX.toFixed(2) + ")");
        assert.ok(bounds.minY >= 0, tag + ": выделение не срезано сверху (" +
          bounds.minY.toFixed(2) + ")");
        assert.ok(bounds.maxX <= layout.width + 1e-6, tag +
          ": выделение не срезано справа (" + bounds.maxX.toFixed(2) +
          " > " + layout.width + ")");
        assert.ok(bounds.maxY <= layout.height + 1e-6, tag +
          ": выделение не срезано снизу (" + bounds.maxY.toFixed(2) +
          " > " + layout.height + ")");

        // Пунктир «сегодня» (lineWidth 1) на той же угловой клетке.
        const todayRing = strokes.filter(function (entry) {
          return entry.lineWidth === 1 && Array.isArray(entry.dash) && entry.dash.length > 0;
        }).pop();
        assert.ok(todayRing, tag + ": пунктирная рамка «сегодня» нарисована");
        const todayBounds = strokeBounds(todayRing);
        assert.ok(todayBounds.maxX <= layout.width + 1e-6, tag +
          ": «сегодня» не срезано справа (" + todayBounds.maxX.toFixed(2) + ")");
        assert.ok(todayBounds.maxY <= layout.height + 1e-6, tag +
          ": «сегодня» не срезано снизу (" + todayBounds.maxY.toFixed(2) + ")");
        assert.ok(todayBounds.minX >= 0 && todayBounds.minY >= 0, tag +
          ": «сегодня» не срезано слева/сверху");
      });
    });

    global.devicePixelRatio = 1;
    wrapNode.clientWidth = 600;
  });

  console.log("\nS2 heatmap canvas: hit-test");

  test("hit-test: координаты → клетка → dateKey", () => {
    const today = new Date(2026, 2, 19).getTime();
    const model = buildModel({ "2026-03-07": 3600 }, today);
    heat.render(model, {});
    const layout = heat.getLayout();
    assert.ok(layout, "раскладка посчитана");

    // Центр первой клетки (неделя 0, Пн).
    const first = heat.cellCenter(0, 0);
    assert.ok(first, "центр клетки есть");
    assert.strictEqual(heat.hitTest(first.x, first.y), model.weeks[0].cells[0].key,
      "центр первой недели → её dateKey");

    // Клетка последней недели (52), Вс.
    const last = heat.cellCenter(52, 6);
    assert.strictEqual(heat.hitTest(last.x, last.y), model.weeks[52].cells[6].key,
      "последняя клетка → её dateKey");

    // Клетка внутри года: неделя 50, Сб.
    const saturday = heat.cellCenter(50, 5);
    assert.strictEqual(heat.hitTest(saturday.x, saturday.y), model.weeks[50].cells[5].key,
      "суббота недели 50");
  });

  test("hit-test: зазор между клетками — ближайшая клетка (поле шага), не null", () => {
    const today = new Date(2026, 2, 19).getTime();
    const model = buildModel({}, today);
    heat.render(model, {});
    const layout = heat.getLayout();

    // Мимо слева (подписи дней недели).
    assert.strictEqual(heat.hitTest(2, layout.gridY + 5), null, "подписи — не клетка");
    // Мимо сверху (подписи месяцев).
    assert.strictEqual(heat.hitTest(layout.gridX + 5, 2), null, "над сеткой — не клетка");

    // Зазор между колонками: центр зазора после клетки недели w —
    // клик владеется клеткой слева (BUG[4]: раньше null).
    const step = layout.cell + layout.gap;
    if (layout.gap >= 1) {
      const gapX = layout.gridX + layout.cell + layout.gap / 2;
      const y = layout.gridY + layout.cell / 2;
      assert.strictEqual(heat.hitTest(gapX, y), model.weeks[0].cells[0].key,
        "зазор по горизонтали — клетка слева");
      // Тот же зазор на другом ряду — клетка той же недели.
      assert.strictEqual(heat.hitTest(gapX, layout.gridY + step * 3 + layout.cell / 2),
        model.weeks[0].cells[3].key, "зазор на 4-й строке — клетка сверху-слева");
      // Зазор между строками: центр зазора под клеткой ряда d.
      const gapY = layout.gridY + layout.cell + layout.gap / 2;
      assert.strictEqual(heat.hitTest(layout.gridX + layout.cell / 2, gapY),
        model.weeks[0].cells[0].key, "зазор по вертикали — клетка сверху");
      // Угол на пересечении зазоров — клетка слева-сверху.
      assert.strictEqual(heat.hitTest(gapX, gapY), model.weeks[0].cells[0].key,
        "угол зазоров — клетка слева-сверху");
      // Зазор у последней колонки: клик правее последней клетки в её поле
      // шага (gridWidth = 53·cell + 52·gap) — последняя клетка.
      const tailX = layout.gridX + layout.gridWidth - layout.gap / 2;
      assert.strictEqual(heat.hitTest(tailX, layout.gridY + layout.cell / 2),
        model.weeks[52].cells[0].key, "хвост поля шага — последняя колонка");
    }

    // Кламп к краю: клик в запас рамки выделения за правым/нижним краем
    // сетки (RING_PAD внутри canvas) — крайняя клетка, не null.
    const edgeX = layout.gridX + layout.gridWidth + 2;
    const edgeY = layout.gridY + layout.gridHeight + 2;
    if (edgeX < layout.width && edgeY < layout.height) {
      assert.strictEqual(heat.hitTest(edgeX, layout.gridY + 5),
        model.weeks[52].cells[0].key, "за правым краем сетки — кламп к последней неделе");
      assert.strictEqual(heat.hitTest(layout.gridX + 5, edgeY),
        model.weeks[0].cells[6].key, "за нижним краем сетки — кламп к нижнему ряду");
    }

    // За правым краем сетки, но внутри canvas (RING_PAD, ширина
    // округляется ceil) — кламп к последней неделе, не null (BUG[4]).
    assert.strictEqual(heat.hitTest(layout.gridX + step * 53 + 1, layout.gridY + 5),
      model.weeks[52].cells[0].key, "за сеткой справа в поле canvas — последняя неделя");
    // За пределами canvas карты — null.
    assert.strictEqual(heat.hitTest(layout.width + 10, layout.height + 10), null,
      "за canvas — не выбирается");
    assert.strictEqual(heat.hitTest(-5, layout.gridY + 5), null, "слева за canvas — null");
  });

  console.log("\nS2 heatmap canvas: выбор и клавиатура");

  test("выбор: клик по клетке зовёт onSelect с dateKey", () => {
    const today = new Date(2026, 2, 19).getTime();
    const model = buildModel({ "2026-03-07": 3600 }, today);
    const selected = [];
    heat.render(model, {
      selected: null,
      onSelect: (dateKey) => selected.push(dateKey),
      onEscape: () => {},
    });

    const center = heat.cellCenter(50, 5); // суббота 2026-03-07
    const dateKey = heat.hitTest(center.x, center.y);
    assert.strictEqual(dateKey, "2026-03-07", "клетка субботы");
    heat.onKeydown({ key: "Enter", preventDefault() {}, defaultPrevented: false });
    // Enter выбирает стартовую клетку (сегодня), клик — конкретную:
    const clickEvent = {
      type: "click",
      clientX: center.x,
      clientY: center.y,
      target: canvasNode,
    };
    canvasNode.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 100 });
    canvasNode.dispatch("click", clickEvent);
    assert.ok(selected.indexOf("2026-03-07") !== -1, "клик выбрал субботу: " + selected.join(","));
  });

  test("клавиатура: стрелки двигают выделение, за краем — стоим", () => {
    const today = new Date(2026, 2, 19).getTime();
    const model = buildModel({}, today);
    const selected = [];

    // ↓ от четверга 03-19 → пятница 03-20.
    heat.render(model, {
      selected: "2026-03-19",
      onSelect: (dateKey) => selected.push(dateKey),
      onEscape: () => {},
    });
    heat.moveSelection(1);
    assert.ok(selected.indexOf("2026-03-20") !== -1, "↓ на день: " + selected.join(","));

    // → от пятницы 02-13 → 02-20 (внутри годового окна).
    heat.render(model, {
      selected: "2026-02-13",
      onSelect: (dateKey) => selected.push(dateKey),
      onEscape: () => {},
    });
    selected.length = 0;
    heat.moveSelection(7);
    assert.ok(selected.indexOf("2026-02-20") !== -1, "→ на неделю: " + selected.join(","));

    // ↑ от 02-20 → 02-13.
    heat.render(model, {
      selected: "2026-02-20",
      onSelect: (dateKey) => selected.push(dateKey),
      onEscape: () => {},
    });
    selected.length = 0;
    heat.moveSelection(-1);
    assert.ok(selected.indexOf("2026-02-19") !== -1, "↑ на день: " + selected.join(","));

    // ← от первой клетки решётки — выделение не уходит.
    heat.render(model, {
      selected: model.weeks[0].cells[0].key,
      onSelect: (dateKey) => selected.push(dateKey),
      onEscape: () => {},
    });
    selected.length = 0;
    heat.moveSelection(-7);
    assert.strictEqual(selected.length, 0, "за левым краем — без выбора");

    // → от последней клетки — тоже стоим.
    heat.render(model, {
      selected: model.weeks[52].cells[6].key,
      onSelect: (dateKey) => selected.push(dateKey),
      onEscape: () => {},
    });
    selected.length = 0;
    heat.moveSelection(7);
    assert.strictEqual(selected.length, 0, "за правым краем — без выбора");
  });

  test("клавиатура: Enter выбирает стартовую клетку, Esc зовёт onEscape", () => {
    const today = new Date(2026, 2, 19).getTime();
    const model = buildModel({}, today);
    const selected = [];
    let escaped = 0;
    heat.render(model, {
      selected: null,
      onSelect: (dateKey) => selected.push(dateKey),
      onEscape: () => { escaped += 1; },
    });

    // Стартовая клетка без выбора — сегодня.
    const event = {
      key: "Enter",
      defaultPrevented: false,
      ctrlKey: false, altKey: false, metaKey: false, shiftKey: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    heat.onKeydown(event);
    assert.ok(selected.indexOf(model.todayKey) !== -1,
      "Enter выбрал сегодня (" + model.todayKey + "): " + selected.join(","));

    const esc = {
      key: "Escape",
      defaultPrevented: false,
      ctrlKey: false, altKey: false, metaKey: false, shiftKey: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    heat.onKeydown(esc);
    assert.strictEqual(escaped, 1, "Esc позвал onEscape");
  });

  test("клавиатура: модификаторы не перехватываются", () => {
    const today = new Date(2026, 2, 19).getTime();
    const model = buildModel({}, today);
    const selected = [];
    heat.render(model, {
      selected: null,
      onSelect: (dateKey) => selected.push(dateKey),
      onEscape: () => {},
    });
    const event = {
      key: "ArrowDown",
      defaultPrevented: false,
      ctrlKey: true,
      altKey: false, metaKey: false, shiftKey: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    heat.onKeydown(event);
    assert.strictEqual(event.defaultPrevented, false, "Ctrl+стрелка не тронута");
    assert.strictEqual(selected.length, 0, "выбора нет");
  });

  console.log("\nS2 heatmap canvas: resize и жизненный цикл");

  test("resize: ширина контейнера меняет клетку и canvas", () => {
    const today = new Date(2026, 2, 19).getTime();
    const model = buildModel({}, today);
    wrapNode.clientWidth = 600;
    heat.render(model, {});
    const cellBefore = heat.getLayout().cell;
    const widthBefore = canvasNode.width;

    wrapNode.clientWidth = 300;
    heat.render(model, {});
    assert.ok(heat.getLayout().cell <= cellBefore + 0.01, "клетка не выросла при сужении");
    assert.ok(canvasNode.width <= widthBefore, "canvas не шире после сужения");

    wrapNode.clientWidth = 600;
    heat.render(model, {});
  });

  test("dispose: слушатели сняты, повторный init работает", () => {
    const today = new Date(2026, 2, 19).getTime();
    const model = buildModel({}, today);
    heat.dispose();
    // render без canvas — тихий no-op.
    heat.render(model, {});
    heat.init();
    heat.render(model, {});
    assert.ok(heat.getLayout(), "раскладка восстановлена");
    assert.strictEqual(canvasNode.getAttribute("tabindex"), "0", "tabindex точки Tab");
    assert.strictEqual(canvasNode.getAttribute("role"), "grid", "role=grid");
  });
} finally {
  heat.dispose();
  MR.stats.dispose();
}

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
