/**
 * tests/stats-heatmap.test.js — S2 «Календарная тепловая карта».
 * Запуск: node tests/stats-heatmap.test.js
 *
 * Проверяется: построение недель/дней от days (столбец — неделя с
 * понедельника, строка — день), включая 29 февраля и границу года;
 * пороги легенды (0 / до 15 мин / 15–59 мин / 1–3 ч / от 3 ч); пустой
 * календарь; отличие будущего и «до начала учёта» от нулевых дней;
 * DOM: сетка строится с текстовыми подписями, клик/Enter показывает
 * детали дня (итог days, станции по lastAt), стрелки передвигают фокус,
 * кнопка «к текущей неделе» прокручивает к свежим неделям; пары
 * светлой темы и разметка на месте (файловые проверки).
 */
"use strict";

const path = require("path");
const fs = require("fs");
const assert = require("assert");

/* --- Изолированное localStorage и минимальный document/window --- */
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

/* --------------------------------------------------------------------------
   DOM-стаб: узел с рабочими classList/атрибутами/фокусом/слушателями.
   -------------------------------------------------------------------------- */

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
    this.focusCalls = 0;
    this.scrollLeft = 0;
    this.scrollWidth = 0;
    this.clientWidth = 0;
    const node = this;
    this.classList = {
      contains(name) { return node.className.split(/\s+/).indexOf(name) !== -1; },
      add(name) {
        if (!this.contains(name)) node.className = (node.className + " " + name).trim();
      },
      remove(name) {
        node.className = node.className
          .split(/\s+/).filter((item) => item && item !== name).join(" ");
      },
      toggle(name, force) {
        const shouldAdd = force === undefined ? !this.contains(name) : Boolean(force);
        if (shouldAdd) this.add(name);
        else this.remove(name);
        return shouldAdd;
      },
    };
  }

  get textContent() {
    if (this._text) return this._text;
    return this.children.map((child) => child.textContent).join("");
  }

  set textContent(value) {
    this.children.forEach((child) => { child.parentNode = null; });
    this.children = [];
    this._text = value === undefined || value === null ? "" : String(value);
  }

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

  focus() {
    this.focusCalls += 1;
    fakeDocument.activeElement = this;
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

const body = new FakeNode("body");

const fakeDocument = {
  body: body,
  activeElement: null,
  visibilityState: "visible",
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

/* Загрузка ядра и сервиса статистики (DOM-независимые). */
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
const store = MR.store;
store.init();
MR.stats.init();

/* Стабы UI-зависимостей ui/stats.js. */
let modalStatsOpen = false;
MR.modal = {
  open: function (selector) { if (selector === "#modal-stats") modalStatsOpen = true; },
  close: function () { modalStatsOpen = false; },
  isOpen: function (selector) { return selector === "#modal-stats" && modalStatsOpen; },
  confirm: function () { return Promise.resolve(true); },
};
MR.toast = { success() {}, error() {}, info() {}, warning() {} };
MR.commands = {
  handlers: {},
  register(name, handler) { this.handlers[name] = handler; },
  registerMany(map) {
    Object.keys(map).forEach((name) => { this.handlers[name] = map[name]; });
  },
};

/* Разметка панели статистики (стабы узлов из index.html). */
function makeNode(tag, id) {
  const node = new FakeNode(tag);
  if (id) node.setAttribute("id", id);
  return node;
}

const nodes = {
  "#stats-total": makeNode("p", "stats-total"),
  "#stats-stations": makeNode("ul", "stats-stations"),
  "#stats-genres": makeNode("ul", "stats-genres"),
  "#stats-empty": makeNode("p", "stats-empty"),
  "#stats-heatmap": makeNode("section", "stats-heatmap"),
  "#stats-heatmap-title": makeNode("p", "stats-heatmap-title"),
  "#stats-heatmap-today": makeNode("button", "stats-heatmap-today"),
  "#stats-heatmap-scroll": makeNode("div", "stats-heatmap-scroll"),
  "#stats-heatmap-months": makeNode("div", "stats-heatmap-months"),
  "#stats-heatmap-weeks": makeNode("div", "stats-heatmap-weeks"),
  "#stats-heatmap-weekdays": makeNode("div", "stats-heatmap-weekdays"),
  "#stats-heatmap-empty": makeNode("p", "stats-heatmap-empty"),
  "#stats-heatmap-legend": makeNode("ul", "stats-heatmap-legend"),
  "#stats-heatmap-detail": makeNode("div", "stats-heatmap-detail"),
};
// Роль-атрибуты контейнера карты, как в index.html.
nodes["#stats-heatmap-scroll"].setAttribute("tabindex", "0");
nodes["#stats-heatmap-scroll"].setAttribute("role", "group");
nodes["#stats-heatmap-scroll"].setAttribute("aria-label", "Календарь прослушивания по неделям");
nodes["#stats-heatmap-detail"].setAttribute("aria-live", "polite");
nodes["#stats-heatmap-empty"].hidden = true;
nodes["#stats-heatmap-today"].hidden = true;

MR.dom = {
  $: (selector) => (Object.prototype.hasOwnProperty.call(nodes, selector) ? nodes[selector] : null),
  $$: () => [],
  el: MR.utils.el,
  on: (target, type, handler) => {
    if (target) target.addEventListener(type, handler);
    return function () {};
  },
  setText() {},
  setHidden() {},
  toggleClass() {},
};

require(path.join(root, "js/ui/stats.js"));
MR.statsUI.init();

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

function findCell(model, dateKey) {
  let found = null;
  model.weeks.forEach((week) => {
    week.cells.forEach((cell) => {
      if (cell.key === dateKey) found = cell;
    });
  });
  return found;
}

/* Управляемое время: карта и сервис живут по Date.now(). */
let fakeNow = new Date(2026, 2, 19, 12, 0, 0).getTime();
const realNow = Date.now;
Date.now = function () { return fakeNow; };

/* Прослушивание в заданную локальную дату: days пишет commit(). */
function listen(stationId, seconds, atMs) {
  fakeNow = atMs;
  store.setPlayback({ status: "playing", stationId: stationId, isPlaying: true });
  fakeNow += seconds * 1000;
  store.setPlayback({ status: "paused", isPlaying: false });
}

try {
  console.log("\nS2 heatmap: модель");

  test("модель: неделя-столбец с понедельника, 7 дней в колонке", () => {
    const days = { "2026-03-07": 3600, "2026-03-08": 600 };
    const model = MR.statsUI.buildHeatmapModel(days, new Date(2026, 2, 19).getTime());
    assert.strictEqual(model.empty, false, "календарь не пустой");
    assert.strictEqual(model.weeks[0].cells[0].key, "2026-03-02", "первая колонка — пн 02.03");
    const last = model.weeks[model.weeks.length - 1];
    assert.strictEqual(last.cells[0].key, "2026-03-16", "последняя колонка — текущая неделя");
    assert.strictEqual(model.weeks.length, 3, "3 недели (02.03, 09.03, 16.03)");
    // 2026-03-07 — суббота: строка 6 (Пн = 0).
    assert.strictEqual(model.weeks[0].cells[5].key, "2026-03-07");
    assert.strictEqual(model.weeks[0].cells[5].level, 3, "3600 с — уровень 3");
    assert.strictEqual(model.weeks[0].cells[6].seconds, 600, "воскресенье несёт 600 с");
    // Дни в колонке идут подряд.
    model.weeks.forEach((week) => {
      week.cells.forEach((cell, index) => {
        const date = new Date(cell.ms);
        assert.strictEqual(date.getDay(), (index + 1) % 7, "строка — день недели");
      });
    });
  });

  test("модель: 29 февраля (високосный год) попадает в сетку", () => {
    const days = { "2024-02-29": 900 };
    const model = MR.statsUI.buildHeatmapModel(days, new Date(2024, 2, 5).getTime());
    assert.strictEqual(model.weeks[0].cells[0].key, "2024-02-26", "пн недели с 29.02");
    // 2024-02-29 — четверг: строка 4.
    assert.strictEqual(model.weeks[0].cells[3].key, "2024-02-29", "29 февраля в сетке");
    assert.strictEqual(model.weeks[0].cells[3].seconds, 900);
    assert.strictEqual(model.weeks[0].cells[3].level, 2, "ровно 15 мин — уровень 2");
    // 01.03 — пятница той же недели: метка «мар» на первой колонке;
    // текущая неделя (март, без 1-го числа) метки не добавляет.
    assert.strictEqual(model.months.length, 1, "одна метка месяца");
    assert.strictEqual(model.months[0].month, 2, "метка марта");
    assert.strictEqual(model.months[0].weekIndex, 0, "метка на колонке с 01.03");
    assert.ok(model.months[0].label.indexOf("мар") !== -1, "подпись месяца");
  });

  test("модель: граница года — метка января на колонке с 01.01", () => {
    const days = { "2024-12-30": 100, "2025-01-02": 200 };
    const model = MR.statsUI.buildHeatmapModel(days, new Date(2025, 0, 8).getTime());
    assert.strictEqual(model.weeks[0].cells[0].key, "2024-12-30", "неделя через границу года");
    assert.strictEqual(model.weeks[0].cells[2].key, "2025-01-01", "01.01 в первой колонке");
    assert.strictEqual(model.weeks[0].cells[2].kind, "tracked", "01.01 после начала учёта");
    assert.strictEqual(model.months.length, 1, "только метка января");
    const jan = model.months[0];
    assert.strictEqual(jan.month, 0, "январь");
    assert.strictEqual(jan.year, 2025);
    assert.strictEqual(jan.weekIndex, 0, "метка на колонке с 01.01");
    assert.strictEqual(jan.label, "янв 2025", "подпись с годом");
    assert.strictEqual(jan.span, model.weeks.length, "метка до конца сетки");
  });

  test("модель: пороги уровней легенды", () => {
    const today = new Date(2026, 2, 11).getTime();
    const days = {
      "2026-03-06": 899,
      "2026-03-07": 900,
      "2026-03-08": 3599,
      "2026-03-09": 3600,
      "2026-03-10": 10799,
      "2026-03-11": 10800,
    };
    const model = MR.statsUI.buildHeatmapModel(days, today);
    assert.strictEqual(findCell(model, "2026-03-05").level, 0, "без данных — 0");
    assert.strictEqual(findCell(model, "2026-03-06").level, 1, "899 с — до 15 мин");
    assert.strictEqual(findCell(model, "2026-03-07").level, 2, "900 с — 15–59 мин");
    assert.strictEqual(findCell(model, "2026-03-08").level, 2, "3599 с — 15–59 мин");
    assert.strictEqual(findCell(model, "2026-03-09").level, 3, "3600 с — 1–3 ч");
    assert.strictEqual(findCell(model, "2026-03-10").level, 3, "10799 с — 1–3 ч");
    assert.strictEqual(findCell(model, "2026-03-11").level, 4, "10800 с — от 3 ч");
    assert.strictEqual(MR.statsUI.heatLevelOf(0), 0);
    assert.strictEqual(MR.statsUI.heatLevelOf(-5), 0);
  });

  test("модель: будущее и «до начала учёта» отличаются от нулевых", () => {
    const days = { "2026-03-10": 60 };
    const model = MR.statsUI.buildHeatmapModel(days, new Date(2026, 2, 19).getTime());
    // Сетка от понедельника недели первого дня учёта (2026-03-09).
    const zero = findCell(model, "2026-03-12");
    assert.strictEqual(zero.kind, "tracked", "день между первым и сегодня — учтён");
    assert.strictEqual(zero.level, 0, "без прослушивания — честный ноль");
    const before = findCell(model, "2026-03-09");
    assert.strictEqual(before.kind, "before", "день до первого итога");
    assert.strictEqual(before.seconds, 0, "старые счётчики не распределяются");
    const future = findCell(model, "2026-03-21");
    assert.strictEqual(future.kind, "future", "завтра — будущее");
    assert.strictEqual(future.seconds, 0);
    const today = findCell(model, "2026-03-19");
    assert.strictEqual(today.isToday, true, "сегодня помечен");
    assert.strictEqual(today.kind, "tracked");
  });

  test("модель: пустой календарь не ломает модель", () => {
    assert.deepStrictEqual(
      MR.statsUI.buildHeatmapModel({}, Date.now()),
      { empty: true, weeks: [], months: [], firstDay: null, today: null, todayKey: null },
      "пустые days"
    );
    assert.strictEqual(MR.statsUI.buildHeatmapModel(null, Date.now()).empty, true, "null");
    // Мусорные ключи даты отбрасываются — календарь честно пуст.
    assert.strictEqual(
      MR.statsUI.buildHeatmapModel({ "01.02.2026": 500 }, Date.now()).empty,
      true,
      "кривые ключи"
    );
  });

  test("модель: длинная история обрезается потолком недель", () => {
    const days = { "2000-01-03": 60 };
    const model = MR.statsUI.buildHeatmapModel(days, new Date(2026, 2, 19).getTime());
    assert.ok(model.weeks.length <= 312, "потолок колонок");
    const first = model.weeks[0].cells[0];
    assert.ok(first.key >= "2020", "первая колонка не старше ~6 лет");
  });

  console.log("\nS2 heatmap: DOM");

  test("DOM: сетка строится, ячейки подписаны текстом, легенда на месте", () => {
    MR.stats.reset();
    listen("fip", 3600, new Date(2026, 2, 7, 10, 0, 0).getTime());
    listen("dfm", 600, new Date(2026, 2, 8, 9, 0, 0).getTime());
    fakeNow = new Date(2026, 2, 19, 12, 0, 0).getTime();

    MR.statsUI.renderHeatmap(true);
    const weeks = nodes["#stats-heatmap-weeks"];
    assert.strictEqual(weeks.children.length, 3, "три колонки-недели");
    const cell = weeks.children[0].children[5];
    assert.strictEqual(cell.getAttribute("data-date"), "2026-03-07", "кнопка субботы");
    const label = cell.getAttribute("aria-label");
    assert.ok(label.indexOf("7 марта") !== -1, "подпись с датой: " + label);
    assert.ok(label.indexOf("1 ч") !== -1, "подпись с длительностью");
    assert.strictEqual(cell.getAttribute("tabindex"), "-1", "ячейки вне Tab-порядка");
    assert.strictEqual(
      nodes["#stats-heatmap-scroll"].getAttribute("tabindex"),
      "0",
      "контейнер — единственная точка Tab"
    );
    assert.strictEqual(nodes["#stats-heatmap-empty"].hidden, true, "заглушка скрыта");
    assert.strictEqual(nodes["#stats-heatmap-weekdays"].hidden, false, "подписи дней видны");

    const legend = nodes["#stats-heatmap-legend"];
    assert.strictEqual(legend.children.length, 6, "5 уровней + пустые дни");
    const legendText = legend.textContent;
    ["0", "до 15 мин", "15–59 мин", "1–3 ч", "от 3 ч"].forEach((labelText) => {
      assert.ok(legendText.indexOf(labelText) !== -1, "легенда: " + labelText);
    });
    assert.ok(legendText.indexOf("будущее") !== -1, "легенда поясняет пустые дни");

    const months = nodes["#stats-heatmap-months"];
    assert.strictEqual(months.textContent, "", "нет 1-х чисел месяца — меток нет");
  });

  test("DOM: метки месяцев встают на колонки с 1-м числом", () => {
    MR.stats.reset();
    listen("fip", 900, new Date(2026, 3, 1, 10, 0, 0).getTime());
    listen("fip", 900, new Date(2026, 3, 2, 10, 0, 0).getTime());
    fakeNow = new Date(2026, 3, 8, 12, 0, 0).getTime();
    MR.statsUI.renderHeatmap(true);

    const months = nodes["#stats-heatmap-months"];
    const text = months.textContent;
    assert.ok(text.indexOf("апр 2026") !== -1, "метка апреля с годом: " + text);
    // 01.04.2026 — среда: метка на колонке недели 30.03.
    const weeks = nodes["#stats-heatmap-weeks"];
    assert.strictEqual(weeks.children[0].children[2].getAttribute("data-date"), "2026-04-01");
    assert.strictEqual(months.children.length, 1, "сдвиг до метки + сама метка");
  });

  test("DOM: клик по дню показывает дату, длительность и станции дня", () => {
    MR.stats.reset();
    listen("fip", 3600, new Date(2026, 2, 7, 10, 0, 0).getTime());
    listen("dfm", 600, new Date(2026, 2, 8, 9, 0, 0).getTime());
    fakeNow = new Date(2026, 2, 19, 12, 0, 0).getTime();
    MR.statsUI.renderHeatmap(true);

    const cell = nodes["#stats-heatmap-weeks"].children[0].children[5];
    assert.strictEqual(cell.getAttribute("data-date"), "2026-03-07", "кнопка субботы");
    cell.dispatch("click");
    const detail = nodes["#stats-heatmap-detail"];
    assert.strictEqual(detail.hidden, false, "детали показаны");
    const text = detail.textContent;
    assert.ok(text.indexOf("7 марта") !== -1, "дата: " + text);
    assert.ok(text.indexOf("1 ч") !== -1, "длительность дня");
    assert.ok(text.indexOf("FIP") !== -1, "станция по lastAt");
    assert.strictEqual(cell.getAttribute("aria-current"), "date", "ячейка помечена");
  });

  test("DOM: Enter с контейнера выбирает день, стрелки двигают фокус", () => {
    MR.statsUI.renderHeatmap(true);
    const scroller = nodes["#stats-heatmap-scroll"];
    const weeks = nodes["#stats-heatmap-weeks"];

    // Выбран предыдущим тестом 2026-03-07 — Enter с контейнера берёт его.
    nodes["#stats-heatmap-detail"].textContent = "";
    const enter = scroller.dispatch("keydown", { key: "Enter", target: scroller });
    assert.strictEqual(enter.defaultPrevented, true, "Enter обработан");
    assert.ok(
      nodes["#stats-heatmap-detail"].textContent.indexOf("7 марта") !== -1,
      "Enter показывает детали"
    );

    // ↓ с ячейки 03-07 → 03-08 (та же колонка, день позже).
    const saturday = weeks.children[0].children[5];
    scroller.dispatch("keydown", { key: "ArrowDown", target: saturday });
    const sunday = weeks.children[0].children[6];
    assert.strictEqual(sunday.focusCalls, 1, "↓ передал фокус на 03-08");

    // → с 03-08 → 03-15 (неделя позже, тот же день недели).
    scroller.dispatch("keydown", { key: "ArrowRight", target: sunday });
    const nextSunday = weeks.children[1].children[6];
    assert.strictEqual(nextSunday.focusCalls, 1, "→ передал фокус на 03-15");

    // ← за левый край — фокус не уходит.
    const first = weeks.children[0].children[0];
    const before = first.focusCalls;
    scroller.dispatch("keydown", { key: "ArrowLeft", target: first });
    assert.strictEqual(first.focusCalls, before, "за краем сетки стоим");

    // ↑ с контейнера (фокус не на ячейке) — старт от выбранного дня.
    scroller.dispatch("keydown", { key: "ArrowUp", target: scroller });
    const friday = weeks.children[0].children[4];
    assert.strictEqual(friday.focusCalls, 1, "↑ от выбранного 03-07 → 03-06");
  });

  test("DOM: день без совпадений lastAt честно сообщает «неизвестны»", () => {
    // Импорт дней без записей станций: станции дня неизвестны.
    MR.stats.importFromData({
      totalSeconds: 100,
      stations: {},
      genres: {},
      days: { "2026-03-05": 100 },
    });
    fakeNow = new Date(2026, 2, 19, 12, 0, 0).getTime();
    MR.statsUI.renderHeatmap(true);
    const cell = findDomCell("2026-03-05");
    cell.dispatch("click");
    const text = nodes["#stats-heatmap-detail"].textContent;
    assert.ok(text.indexOf("Станции дня неизвестны") !== -1, "честная подпись: " + text);
    assert.ok(text.indexOf("2 мин") !== -1, "итог дня из days (100 с)");
  });

  test("DOM: день в будущем и до начала учёта дают внятные детали", () => {
    MR.stats.importFromData({
      totalSeconds: 100,
      stations: {},
      genres: {},
      days: { "2026-03-17": 100 },
    });
    fakeNow = new Date(2026, 2, 19, 12, 0, 0).getTime();
    MR.statsUI.renderHeatmap(true);
    findDomCell("2026-03-21").dispatch("click");
    assert.ok(
      nodes["#stats-heatmap-detail"].textContent.indexOf("ещё не наступил") !== -1,
      "будущее"
    );
    findDomCell("2026-03-16").dispatch("click");
    assert.ok(
      nodes["#stats-heatmap-detail"].textContent.indexOf("до начала учёта") !== -1,
      "день до первого итога"
    );
  });

  test("DOM: пустой календарь не ломает панель", () => {
    MR.stats.reset();
    MR.statsUI.renderHeatmap(true);
    assert.strictEqual(nodes["#stats-heatmap-weeks"].children.length, 0, "сетка пуста");
    assert.strictEqual(nodes["#stats-heatmap-empty"].hidden, false, "заглушка видна");
    assert.ok(nodes["#stats-heatmap-empty"].textContent.length > 10, "текст заглушки");
    assert.strictEqual(nodes["#stats-heatmap-detail"].hidden, true, "деталей нет");
    assert.strictEqual(nodes["#stats-heatmap-weekdays"].hidden, true, "дни недели скрыты");

    MR.statsUI.render();
    assert.ok(nodes["#stats-total"].textContent.length > 0, "панель жива");
    assert.ok(nodes["#stats-stations"].children.length === 0, "список станций пуст");
  });

  test("DOM: подпись дней не менялась — сетка не пересобирается", () => {
    MR.stats.reset();
    listen("fip", 900, new Date(2026, 2, 7, 10, 0, 0).getTime());
    fakeNow = new Date(2026, 2, 19, 12, 0, 0).getTime();
    MR.statsUI.renderHeatmap(true);
    const weeks = nodes["#stats-heatmap-weeks"];
    const built = weeks.children;
    assert.ok(built.length > 0, "сетка построена");

    // Повторный вызов без force и с закрытой модалкой — DOM не трогаем.
    const columns = weeks.children;
    const first = columns[0];
    MR.statsUI.renderHeatmap();
    assert.strictEqual(weeks.children[0], first, "колонки не пересозданы");
  });

  test("DOM: кнопка «к текущей неделе» прокручивает к концу", () => {
    MR.statsUI.renderHeatmap(true);
    const scroller = nodes["#stats-heatmap-scroll"];
    scroller.scrollWidth = 600;
    scroller.clientWidth = 200;
    nodes["#stats-heatmap-today"].dispatch("click");
    assert.strictEqual(scroller.scrollLeft, 600, "прокрутка к свежим неделям");
  });

  test("DOM: пересборка сохраняет фокус ячейки и выбор дня", () => {
    MR.stats.reset();
    listen("fip", 900, new Date(2026, 2, 7, 10, 0, 0).getTime());
    fakeNow = new Date(2026, 2, 19, 12, 0, 0).getTime();
    MR.statsUI.renderHeatmap(true);
    const weeks = nodes["#stats-heatmap-weeks"];
    const cell = weeks.children[0].children[5];
    cell.dispatch("click");
    cell.focus();

    // Новый день в данных — сетка пересобирается, фокус и выбор остаются.
    listen("fip", 600, new Date(2026, 2, 19, 11, 0, 0).getTime());
    MR.statsUI.renderHeatmap(true);
    const rebuilt = weeks.children[0].children[5];
    assert.notStrictEqual(rebuilt, cell, "сетка пересобрана");
    assert.strictEqual(rebuilt.getAttribute("data-date"), "2026-03-07");
    assert.ok(rebuilt.focusCalls >= 1, "фокус возвращён на ячейку");
    assert.strictEqual(rebuilt.getAttribute("aria-current"), "date", "выбор сохранён");
    assert.ok(
      nodes["#stats-heatmap-detail"].textContent.indexOf("7 марта") !== -1,
      "детали выбранного дня обновлены"
    );
  });

  console.log("\nS2 heatmap: разметка и стили");

  test("файлы: контейнер карты и id в разметке, светлая пара в css", () => {
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    [
      "#stats-heatmap",
      "#stats-heatmap-scroll",
      "#stats-heatmap-months",
      "#stats-heatmap-weeks",
      "#stats-heatmap-weekdays",
      "#stats-heatmap-empty",
      "#stats-heatmap-legend",
      "#stats-heatmap-detail",
      "#stats-heatmap-today",
    ].forEach((id) => {
      assert.ok(html.indexOf('id="' + id.slice(1) + '"') !== -1, "id в index.html: " + id);
    });
    assert.ok(
      html.indexOf('id="stats-heatmap-scroll" tabindex="0"') !== -1,
      "одна точка Tab на контейнер"
    );

    const css = fs.readFileSync(path.join(root, "css/components.css"), "utf8");
    [0, 1, 2, 3, 4].forEach((level) => {
      assert.ok(
        css.indexOf(".stats-heat__cell--l" + level) !== -1,
        "стиль уровня " + level
      );
    });
    assert.ok(css.indexOf(".stats-heat__cell--off") !== -1, "стиль пустых дней");
    assert.ok(css.indexOf(".stats-heat__scroller") !== -1, "стиль прокрутки");
    assert.ok(
      css.indexOf("html[data-theme=\"light\"] .stats-heat__cell--l0") !== -1,
      "светлая пара нулевых клеток"
    );
    assert.ok(
      css.indexOf("html[data-theme=\"light\"] .stats-heat__cell--off") !== -1,
      "светлая пара пустых клеток"
    );
    assert.ok(
      css.indexOf("html[data-theme=\"light\"] .stats-heat__detail") !== -1,
      "светлая пара деталей"
    );
    assert.ok(css.indexOf("--heat-cell: 16px") !== -1, "мобильный размер клеток");
  });
} finally {
  Date.now = realNow;
  MR.stats.dispose();
  store.setPerfMode(false);
}

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}

/* Вспомогательный поиск кнопки дня в текущей DOM-сборке. */
function findDomCell(dateKey) {
  const weeks = nodes["#stats-heatmap-weeks"];
  let found = null;
  weeks.children.forEach((column) => {
    column.children.forEach((cell) => {
      if (cell.getAttribute("data-date") === dateKey) found = cell;
    });
  });
  if (!found) throw new Error("ячейка не найдена: " + dateKey);
  return found;
}
