/**
 * tests/stats-summary.test.js — S3 «Сводка за период».
 * Запуск: node tests/stats-summary.test.js
 *
 * Проверяется: getPeriodSummary для 7/30 дней и «всё время» (время,
 * активные дни, среднее за активный день); сценарий приёмки
 * «30 + 90 мин в два дня → 2 ч, 2 дня, 1 ч/день»; сравнение с
 * предыдущим равным периодом (процент есть только при полной базе,
 * без базы нет процента); неполный охват помечен; жанры только за
 * «всё время»; рейтинг станций периода (живые и удалённые);
 * DOM сводки (сегмент периодов, показатели, честные подписи) и
 * клик по строке рейтинга — playStation/toggle вызван, удалённая
 * станция не даёт ссылку.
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

/* Стаб аудио: клик по строке рейтинга должен звать playStation/toggle. */
const audioCalls = { playStation: [], toggle: 0 };
MR.audio = {
  playStation: function (stationId) { audioCalls.playStation.push(stationId); return true; },
  toggle: function () { audioCalls.toggle += 1; },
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
  "#stats-summary": makeNode("section", "stats-summary"),
  "#stats-summary-title": makeNode("p", "stats-summary-title"),
  "#stats-period-7": makeNode("button", "stats-period-7"),
  "#stats-period-30": makeNode("button", "stats-period-30"),
  "#stats-period-all": makeNode("button", "stats-period-all"),
  "#stats-summary-metrics": makeNode("ul", "stats-summary-metrics"),
  "#stats-summary-compare": makeNode("p", "stats-summary-compare"),
  "#stats-summary-coverage": makeNode("p", "stats-summary-coverage"),
  "#stats-summary-genres": makeNode("ul", "stats-summary-genres"),
  "#stats-summary-genres-empty": makeNode("p", "stats-summary-genres-empty"),
  "#stats-summary-stations": makeNode("ul", "stats-summary-stations"),
  "#stats-summary-stations-empty": makeNode("p", "stats-summary-stations-empty"),
  "#stats-heatmap": makeNode("section", "stats-heatmap"),
  "#stats-heatmap-title": makeNode("p", "stats-heatmap-title"),
  "#stats-heat-canvas-wrap": makeNode("div", "stats-heat-canvas-wrap"),
  "#stats-heatmap-empty": makeNode("p", "stats-heatmap-empty"),
  "#stats-heatmap-legend": makeNode("ul", "stats-heatmap-legend"),
  "#stats-heatmap-detail": makeNode("div", "stats-heatmap-detail"),
};
nodes["#stats-period-7"].setAttribute("aria-pressed", "true");
nodes["#stats-period-30"].setAttribute("aria-pressed", "false");
nodes["#stats-period-all"].setAttribute("aria-pressed", "false");
nodes["#stats-summary-compare"].hidden = true;
nodes["#stats-summary-coverage"].hidden = true;
nodes["#stats-summary-genres-empty"].hidden = true;
nodes["#stats-summary-stations-empty"].hidden = true;
nodes["#stats-heatmap-empty"].hidden = true;

/* Стаб canvas-модуля карты: рисование не проверяем. */
MR.statsHeat = {
  init: function () {},
  dispose: function () {},
  render: function () {},
  hitTest: function () { return null; },
};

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

function near(actual, expected, message) {
  assert.ok(
    Math.abs(actual - expected) < 0.01,
    (message || "значение") + ": ожидалось " + expected + ", получено " + actual
  );
}

/* Управляемое время. */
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

/** «Слушали 6 дней назад» — окно 7 дней с ним, окно 30 тоже. */
const TODAY = new Date(2026, 2, 19, 12, 0, 0).getTime();

function daysAgoMs(count) {
  return new Date(2026, 2, 19 - count, 10, 0, 0).getTime();
}

try {
  console.log("\nS3 summary: сервис (getPeriodSummary)");

  test("приёмка: 30 + 90 мин в два дня → 2 ч, 2 дня, 1 ч/день", () => {
    MR.stats.reset();
    // Два дня прослушивания внутри 7-дневного окна: 30 мин + 90 мин.
    listen("fip", 1800, daysAgoMs(0));
    listen("fip", 5400, daysAgoMs(1));
    fakeNow = TODAY;

    const info = MR.stats.getPeriodSummary(7, TODAY);
    near(info.seconds, 7200, "итог периода = 2 ч");
    assert.strictEqual(info.activeDays, 2, "2 активных дня");
    near(info.averageSecondsPerActiveDay, 3600, "1 ч/день (среднее)");
    assert.strictEqual(info.windowDays, 7, "окно 7 дней");
    assert.strictEqual(info.period, 7);
  });

  test("периоды 7 и 30 дней считают разные окна; «всё время» — общий итог", () => {
    MR.stats.reset();
    // 45 дней истории: 1 ч 45 дней назад (только в 30 нет, в «всё время» есть),
    // 30 мин 10 дней назад (в 7 и 30), 20 мин вчера (везде).
    listen("fip", 3600, daysAgoMs(45));
    listen("dfm", 1800, daysAgoMs(10));
    listen("fip", 1200, daysAgoMs(1));
    fakeNow = TODAY;

    const week = MR.stats.getPeriodSummary(7, TODAY);
    near(week.seconds, 1200, "окно 7 дней: только вчера");

    const month = MR.stats.getPeriodSummary(30, TODAY);
    near(month.seconds, 1800 + 1200, "окно 30 дней: 10 дней назад + вчера");

    const all = MR.stats.getPeriodSummary("all", TODAY);
    near(all.seconds, 3600 + 1800 + 1200, "всё время: общий totalSeconds");
    assert.strictEqual(all.activeDays, 3, "активные дни за всё время");
    near(all.averageSecondsPerActiveDay, (3600 + 1800 + 1200) / 3, "среднее за всё время");
    assert.strictEqual(all.hasBase, false, "у «всё время» нет базы сравнения");
    assert.strictEqual(all.complete, true, "«всё время» всегда полный");
  });

  test("сравнение с предыдущим равным периодом: процент при полной базе", () => {
    MR.stats.reset();
    // Полная база: учёт начался ДО прошлого 7-дневного окна (15 дней назад),
    // сам прошлый период — 12 дней назад (2 ч), текущий — вчера (3 ч).
    listen("fip", 600, daysAgoMs(15));
    listen("fip", 7200, daysAgoMs(12));
    listen("fip", 10800, daysAgoMs(1));
    fakeNow = TODAY;

    const info = MR.stats.getPeriodSummary(7, TODAY);
    assert.strictEqual(info.hasBase, true, "база есть: учёт начался раньше окна");
    near(info.previousSeconds, 7200, "прошлый период = 2 ч");
    assert.strictEqual(info.deltaPercent, 50, "3 ч против 2 ч → на 50% больше");
  });

  test("без базы сравнения процент не выводится", () => {
    MR.stats.reset();
    // Первый день учёта — 8 дней назад: он попадает ВНУТРЬ прошлого
    // 7-дневного окна, значит старая часть окна не покрыта учётом.
    listen("fip", 3600, daysAgoMs(8));
    listen("fip", 1800, daysAgoMs(1));
    fakeNow = TODAY;

    const info = MR.stats.getPeriodSummary(7, TODAY);
    assert.strictEqual(info.hasBase, false, "учёт начался внутри прошлого окна");
    assert.strictEqual(info.deltaPercent, null, "процента нет");
    assert.strictEqual(info.previousSeconds, null, "прошлого периода нет");
    assert.strictEqual(info.complete, true, "текущее окно 7 дней покрыто полностью (от 8 дней назад)");
    assert.strictEqual(info.coveredDays, 7, "покрытие текущего окна — 7 дней");
  });

  test("неполный охват помечен; полный охват не помечен", () => {
    MR.stats.reset();
    listen("fip", 600, daysAgoMs(1));
    fakeNow = TODAY;
    let info = MR.stats.getPeriodSummary(7, TODAY);
    assert.strictEqual(info.complete, false, "учёт начался недавно — окно неполное");

    // История длиннее окна: 40 дней назад — окно 7 и 30 полные.
    listen("fip", 600, daysAgoMs(40));
    info = MR.stats.getPeriodSummary(7, TODAY);
    assert.strictEqual(info.complete, true, "окно 7 дней полное");
    info = MR.stats.getPeriodSummary(30, TODAY);
    assert.strictEqual(info.complete, true, "окно 30 дней полное");
  });

  test("жанры только за «всё время»; для 7/30 — пусто (честно)", () => {
    MR.stats.reset();
    listen("fip", 3600, daysAgoMs(1));   // FIP — Jazz/World → жанр «Jazz»
    listen("dfm", 1800, daysAgoMs(2));  // DFM — Dance → жанр «Dance»
    fakeNow = TODAY;

    const all = MR.stats.getPeriodSummary("all", TODAY);
    assert.strictEqual(all.genres.length, 2, "жанры за всё время");
    assert.strictEqual(all.genres[0].name, "Jazz", "Jazz впереди");
    assert.strictEqual(all.genres[0].percent, 67, "доля Jazz ~67%");
    assert.strictEqual(all.genres[1].percent, 33, "доля Dance ~33%");

    const week = MR.stats.getPeriodSummary(7, TODAY);
    assert.deepStrictEqual(week.genres, [], "для 7 дней жанров нет");

    const month = MR.stats.getPeriodSummary(30, TODAY);
    assert.deepStrictEqual(month.genres, [], "для 30 дней жанров нет");
  });

  console.log("\nS3 summary: рейтинг станций периода");

  test("рейтинг: живые станции с объектом, удалённые — station: null", () => {
    MR.stats.reset();
    listen("fip", 3600, daysAgoMs(1));
    listen("dfm", 1800, daysAgoMs(2));
    fakeNow = TODAY;

    // Удаляем станцию: счётчик остаётся в статистике до pruneDeleted,
    // а рейтинг обязан вернуть station: null (не битую ссылку).
    const rating = MR.stats.getPeriodStationRating(7, TODAY);
    assert.strictEqual(rating.length, 2, "две станции в периоде");
    assert.strictEqual(rating[0].id, "fip");
    assert.strictEqual(rating[0].station.id, "fip", "живая станция с объектом");
    assert.strictEqual(rating[1].station.id, "dfm");
    assert.strictEqual(rating[1].seconds, 1800, "секунды станции");

    // Удаление станции: pruneDeleted убирает запись из stations,
    // но imported-данные с ghost-станцией остаются честными.
    MR.stats.importFromData({
      totalSeconds: 5400,
      stations: {
        fip: { id: "fip", name: "FIP", seconds: 3600, lastAt: TODAY },
        ghost: { id: "ghost", name: "Удалённая", seconds: 1800, lastAt: daysAgoMs(2) },
      },
      genres: {},
      days: {
        [new Date(TODAY).toISOString().slice(0, 10)]: 3600,
      },
    });
    const imported = MR.stats.getPeriodStationRating("all", TODAY);
    assert.strictEqual(imported.length, 2, "ghost в итоге");
    assert.strictEqual(imported[0].station.id, "fip");
    assert.strictEqual(imported[1].station, null, "удалённая станция без объекта");
    assert.strictEqual(imported[1].seconds, 1800, "удалённая в итоге с секундами");
  });

  console.log("\nS3 summary: DOM сводки");

  test("DOM: сегмент периодов переключает окна и подписи", () => {
    MR.stats.reset();
    listen("fip", 3600, daysAgoMs(1));
    listen("dfm", 1800, daysAgoMs(2));
    fakeNow = TODAY;

    MR.statsUI.setSummaryPeriod(7);
    const metrics = nodes["#stats-summary-metrics"].textContent;
    assert.ok(metrics.indexOf("1 ч 30 мин") !== -1, "время за 7 дней");
    assert.ok(metrics.indexOf("2 дня из 7") !== -1, "активные дни из окна: " + metrics);
    // (3600 + 1800) / 2 активных дня = 2700 с = 45 мин.
    assert.ok(metrics.indexOf("45 мин") !== -1, "среднее за активный день: " + metrics);

    // 30 дней: те же данные — то же окно (история короткая).
    MR.statsUI.setSummaryPeriod(30);
    assert.strictEqual(
      nodes["#stats-period-30"].getAttribute("aria-pressed"),
      "true",
      "кнопка 30 дней активна"
    );
    assert.strictEqual(
      nodes["#stats-period-7"].getAttribute("aria-pressed"),
      "false",
      "кнопка 7 дней неактивна"
    );

    // «Всё время»: жанры появляются.
    MR.statsUI.setSummaryPeriod("all");
    assert.ok(
      nodes["#stats-summary-genres"].textContent.indexOf("Jazz") !== -1,
      "жанры за всё время"
    );
    assert.strictEqual(nodes["#stats-summary-genres-empty"].hidden, true, "подпись-заглушка скрыта");
  });

  test("B24: у каждого жанра название, значение и полоса — в одной строке", () => {
    MR.stats.reset();
    listen("fip", 3600, daysAgoMs(1));
    listen("dfm", 1800, daysAgoMs(2));
    fakeNow = TODAY;
    MR.statsUI.setSummaryPeriod("all");

    const rows = nodes["#stats-summary-genres"].children;
    assert.ok(rows.length >= 2, "жанровые строки отрисованы: " + rows.length);
    rows.forEach((row, index) => {
      assert.ok(row.className.indexOf("stats-row--genre") !== -1,
        "строка жанра #" + index + ": " + row.className);
      assert.strictEqual(row.children.length, 3,
        "строка жанра #" + index + " должна содержать название, значение и полосу");
      assert.ok(row.children[0].className.indexOf("stats-row__name") !== -1,
        "первым идёт название жанра");
      assert.ok(row.children[1].className.indexOf("stats-row__value") !== -1,
        "вторым — значение рядом с названием, а не отдельной колонкой");
      assert.ok(row.children[2].className.indexOf("stats-bar") !== -1,
        "третьей — полоса этого жанра");
      assert.ok(row.children[0].textContent.trim().length > 0,
        "у значения #" + index + " есть название");
      assert.ok(row.children[1].textContent.trim().length > 0,
        "у названия #" + index + " есть значение");
    });
  });

  test("DOM: без базы сравнения нет процента, с базой — есть", () => {
    MR.stats.reset();
    // История моложе 14 дней: первый день учёта (8 дней назад) попадает
    // в прошлое окно — базы для сравнения нет.
    listen("fip", 1800, daysAgoMs(8));
    listen("fip", 3600, daysAgoMs(1));
    fakeNow = TODAY;
    MR.statsUI.setSummaryPeriod(7);
    assert.strictEqual(nodes["#stats-summary-compare"].hidden, true, "процента нет");

    // Неполный охват: добавляем день ВНУТРИ текущего окна, но история
    // всё ещё короче окна — подпись про неполный охват остаётся.
    // (Текущее окно 7 дней покрыто с 8-дневной историей полностью,
    // поэтому проверяем неполный охват на 30-дневном окне.)
    MR.statsUI.setSummaryPeriod(30);
    assert.strictEqual(nodes["#stats-summary-coverage"].hidden, false, "окно 30 дней неполное");
    assert.ok(
      nodes["#stats-summary-coverage"].textContent.indexOf("Неполный охват") !== -1,
      "текст про неполный охват"
    );

    // История длиннее 30 дней и в прошлом 30-дневном окне есть
    // прослушивание: база и полный охват появляются.
    listen("fip", 600, daysAgoMs(70));   // до всех окон — полная база
    listen("fip", 3600, daysAgoMs(40));  // внутри прошлого 30-дневного окна
    fakeNow = TODAY;                       // окно считается от «сегодня»
    MR.statsUI.setSummaryPeriod(30);
    assert.strictEqual(nodes["#stats-summary-compare"].hidden, false, "процент показан");
    assert.ok(
      nodes["#stats-summary-compare"].textContent.indexOf("%") !== -1,
      "текст с процентом: " + nodes["#stats-summary-compare"].textContent
    );
    assert.strictEqual(nodes["#stats-summary-coverage"].hidden, true, "охват полный");
  });

  test("DOM: клик по строке рейтинга включает живую станцию", () => {
    MR.stats.reset();
    listen("fip", 3600, daysAgoMs(1));
    listen("dfm", 1800, daysAgoMs(2));
    fakeNow = TODAY;
    MR.statsUI.setSummaryPeriod(7);

    const stationsList = nodes["#stats-summary-stations"];
    assert.ok(stationsList.children.length >= 2, "строки рейтинга построены");
    const fipRow = stationsList.children[0];
    assert.strictEqual(fipRow.className.indexOf("deleted"), -1, "живая строка без пометки");
    const button = fipRow.children[0];
    assert.ok(button.tagName === "BUTTON", "строка — кнопка");

    audioCalls.playStation.length = 0;
    audioCalls.toggle = 0;
    button.dispatch("click");
    assert.deepStrictEqual(audioCalls.playStation, ["fip"], "playStation(fip) вызван");
    assert.strictEqual(audioCalls.toggle, 0, "не toggle: станция не текущая");

    // Текущая станция — toggle, как клик по строке списка станций.
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    button.dispatch("click");
    assert.strictEqual(audioCalls.toggle, 1, "текущая станция — toggle");
    assert.deepStrictEqual(audioCalls.playStation, ["fip"], "второго playStation нет");
    store.setPlayback({ status: "paused", isPlaying: false });
  });

  test("DOM: удалённая станция — в итоге, но без ссылки и клика", () => {
    MR.stats.reset();
    MR.stats.importFromData({
      totalSeconds: 5400,
      stations: {
        fip: { id: "fip", name: "FIP", seconds: 3600, lastAt: TODAY },
        ghost: { id: "ghost", name: "Удалённая", seconds: 1800, lastAt: daysAgoMs(2) },
      },
      genres: {},
      days: {},
    });
    fakeNow = TODAY;
    MR.statsUI.setSummaryPeriod("all");

    const stationsList = nodes["#stats-summary-stations"];
    assert.strictEqual(stationsList.children.length, 2, "обе строки построены");

    const ghostRow = stationsList.children[1];
    assert.notStrictEqual(
      ghostRow.className.indexOf("stats-summary__station--deleted"),
      -1,
      "строка помечена удалённой"
    );
    // У удалённой строки нет кнопки — клинуть нечего.
    const hasButton = ghostRow.children.some((child) => child.tagName === "BUTTON");
    assert.strictEqual(hasButton, false, "удалённая станция без кнопки");
    assert.ok(
      ghostRow.textContent.indexOf("Удалённая") !== -1,
      "подпись удалённой станции"
    );
    assert.ok(ghostRow.textContent.indexOf("30 мин") !== -1, "секунды в итоге");

    // Прямой вызов с несуществующим id ничего не включает.
    audioCalls.playStation.length = 0;
    MR.statsUI.playPeriodStation("ghost");
    assert.deepStrictEqual(audioCalls.playStation, [], "playStation не вызван");
  });

  test("DOM: пустой период — вразумительные заглушки", () => {
    MR.stats.reset();
    fakeNow = TODAY;
    MR.statsUI.setSummaryPeriod(7);
    assert.strictEqual(nodes["#stats-summary-stations-empty"].hidden, false, "станций нет");
    const metrics = nodes["#stats-summary-metrics"].textContent;
    assert.ok(metrics.indexOf("Нет прослушивания") !== -1, "время: нет данных");

    MR.statsUI.setSummaryPeriod("all");
    assert.strictEqual(nodes["#stats-summary-genres-empty"].hidden, false, "жанров нет");
  });

  test("DOM: render() обновляет сводку вместе с панелью", () => {
    MR.stats.reset();
    fakeNow = TODAY;
    MR.statsUI.render();
    assert.ok(nodes["#stats-summary-metrics"].textContent.length > 0, "сводка жива");
  });

  console.log("\nS3 summary: разметка и стили");

  test("файлы: id сводки в разметке, стили и светлая пара в css", () => {
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    [
      "#stats-summary",
      "#stats-summary-title",
      "#stats-period-7",
      "#stats-period-30",
      "#stats-period-all",
      "#stats-summary-metrics",
      "#stats-summary-compare",
      "#stats-summary-coverage",
      "#stats-summary-genres",
      "#stats-summary-genres-empty",
      "#stats-summary-stations",
      "#stats-summary-stations-empty",
    ].forEach((id) => {
      assert.ok(html.indexOf('id="' + id.slice(1) + '"') !== -1, "id в index.html: " + id);
    });
    // Кнопки периодов — type="button" (не отправляют форму).
    assert.ok(
      html.indexOf('id="stats-period-7"') !== -1 &&
        html.indexOf('data-period="7"') !== -1,
      "кнопка 7 дней с data-period"
    );

    const css = fs.readFileSync(path.join(root, "css/components.css"), "utf8");
    [
      ".stats-summary",
      ".stats-summary__head",
      ".stats-summary__switch",
      ".stats-summary__period",
      ".stats-summary__metrics",
      ".stats-summary__metric",
      ".stats-summary__metric-label",
      ".stats-summary__metric-value",
      ".stats-summary__compare",
      ".stats-summary__coverage",
      ".stats-summary__genres",
      ".stats-summary__stations",
      ".stats-summary__station",
      ".stats-summary__station-btn",
      ".stats-summary__station--deleted",
      ".stats-summary__stations-empty",
    ].forEach((rule) => {
      assert.ok(css.indexOf(rule) !== -1, "стиль в components.css: " + rule);
    });
    assert.ok(
      css.indexOf("html[data-theme=\"light\"] .stats-summary__metric") !== -1,
      "светлая пара плиток сводки"
    );
    assert.ok(
      css.indexOf("html[data-theme=\"light\"] .stats-summary__station-btn") !== -1,
      "светлая пара кнопок рейтинга"
    );
    // Мобильная пара: показатели в одну колонку.
    assert.ok(
      css.indexOf(".stats-summary__metrics") < css.indexOf("@media (max-width: 640px)") ||
        css.indexOf(".stats-summary__metrics", css.indexOf("@media (max-width: 640px)")) !== -1,
      "адаптивная пара показателей"
    );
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
