/**
 * tests/focus-preserve.test.js — T1: фокус в обновляемых списках, без браузера.
 * Запуск: node tests/focus-preserve.test.js
 *
 * Проверяет контракт ui/stations.js и ui/groups.js:
 *  • перерисовка списка (health, ★, события стора) сохраняет фокус по
 *    id станции/группы и data-command кнопки;
 *  • исчезновение строки (фильтр «Только рабочие» скрыл) переводит фокус
 *    на соседнюю строку (не на body);
 *  • фокус в поле ввода или открытой модалке не перехватывается.
 *  • B02: пока кнопка мыши/палец нажаты в списке, строки не пересоздаются —
 *    иначе браузер не присылает click и ✎ (station:edit) «не открывает»
 *    редактор станции во время проверки источников.
 *
 * DOM — заглушки (подход tests/ui-space-modal.test.js): rAF исполняется
 * вручную через runFrame(), часы — через runTimers().
 */
"use strict";

const path = require("path");
const assert = require("assert");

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

/* --------------------------------------------------------------------------
   Минимальный DOM: узел-заглушка сclosest/querySelector, focus и детьми.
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
    this.style = { removeProperty() {} };
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this._text = "";
    this.focusCalls = 0;
    const self = this;
    this.classList = {
      add(...tokens) {
        const current = String(self.className).split(/\s+/).filter(Boolean);
        tokens.forEach((token) => {
          if (current.indexOf(token) === -1) current.push(token);
        });
        self.className = current.join(" ");
      },
      remove(...tokens) {
        const current = String(self.className).split(/\s+/).filter(Boolean);
        self.className = current.filter((token) => tokens.indexOf(token) === -1).join(" ");
      },
      contains(token) {
        return String(self.className).split(/\s+/).indexOf(token) !== -1;
      },
      toggle(token, force) {
        const has = this.contains(token);
        const should = force === undefined ? !has : Boolean(force);
        if (should && !has) this.add(token);
        if (!should && has) this.remove(token);
        return should;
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

  /** innerHTML = "" очищает детей, как в реальном DOM (render() так чистит списки). */
  set innerHTML(value) {
    if (String(value) === "") {
      this.children.forEach((child) => { child.parentNode = null; });
      this.children = [];
    } else {
      throw new Error("FakeNode.innerHTML поддерживает только пустое значение");
    }
  }

  get innerHTML() {
    return this.children.map((child) => child.textContent).join("");
  }

  appendChild(child) {
    if (!child) return child;
    if (child.__isFragment) {
      child.children.slice().forEach((fragmentChild) => this.appendChild(fragmentChild));
      child.children = [];
      return child;
    }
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

  focus(options) {
    this.focusCalls += 1;
    this.lastFocusOptions = options || null;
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

  /** Поиск по поддереву: «tag», «.class», «[data-command=...]». */
  matches(selector) {
    if (selector === "button") return this.tagName === "BUTTON";
    const attr = selector.match(/^\[data-command="([^"]*)"\]$/);
    if (attr) return this.getAttribute("data-command") === attr[1];
    if (selector[0] === ".") {
      const cls = selector.slice(1);
      return String(this.className).split(/\s+/).indexOf(cls) !== -1;
    }
    return this.tagName === selector.toUpperCase();
  }

  collectAll(selector, result) {
    this.children.forEach((child) => {
      if (child.matches && child.matches(selector)) result.push(child);
      if (child.collectAll) child.collectAll(selector, result);
    });
    return result;
  }

  querySelectorAll(selector) {
    const result = [];
    return this.collectAll(selector, result);
  }

  querySelector(selector) {
    const found = this.querySelectorAll(selector);
    return found.length ? found[0] : null;
  }

  /** Ближайший предок (или сам), подходящий под простой селектор. */
  closest(selector) {
    let current = this;
    while (current) {
      if (current.matches && current.matches(selector)) return current;
      current = current.parentNode;
    }
    return null;
  }

  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }

  getClientRects() {
    return this.hidden ? [] : [{}];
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
}

class FakeFragment extends FakeNode {
  constructor() {
    super("#document-fragment");
    this.__isFragment = true;
  }
}

/* rAF исполняется вручную; таймеры — управляемые часы для debounce/throttle. */
let pendingFrames = [];
let frameSeq = 0;
global.requestAnimationFrame = function (callback) {
  frameSeq += 1;
  pendingFrames.push(callback);
  return frameSeq;
};

function runFrame() {
  const frames = pendingFrames;
  pendingFrames = [];
  frames.forEach((callback) => callback());
  return frames.length;
}

let timerQueue = [];
let timerSeq = 0;
let now = 0;
global.setTimeout = function (callback, delay) {
  timerSeq += 1;
  timerQueue.push({ id: timerSeq, at: now + Math.max(0, delay || 0), callback });
  return timerSeq;
};
global.clearTimeout = function (id) {
  timerQueue = timerQueue.filter((item) => item.id !== id);
};
global.setInterval = function () { return 0; };
global.clearInterval = function () {};

function runTimers(step) {
  const stride = step || 10;
  let ran = 0;
  for (let i = 0; i < 200 && timerQueue.length; i += 1) {
    now += stride;
    const due = timerQueue.filter((item) => item.at <= now);
    timerQueue = timerQueue.filter((item) => item.at > now);
    due.forEach((item) => { ran += 1; item.callback(); });
  }
  return ran;
}

/* --------------------------------------------------------------------------
   Глобальный DOM и элементы разметки списков.
   -------------------------------------------------------------------------- */

const body = new FakeNode("body");
const fakeDocument = {
  body: body,
  activeElement: null,
  listeners: {},
  createElement: (tag) => new FakeNode(tag),
  createDocumentFragment: () => new FakeFragment(),
  createTextNode: (text) => {
    const node = new FakeNode("#text");
    node._text = String(text);
    return node;
  },
  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  },
  removeEventListener(type, handler) {
    const list = this.listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  },
  dispatch(type, event) {
    (this.listeners[type] || []).slice().forEach((handler) => handler(event));
  },
  querySelector(selector) {
    return domById(selector);
  },
  querySelectorAll(selector) {
    const all = [];
    return body.collectAll(selector, all);
  },
};
global.document = fakeDocument;

const byId = new Map();
function domById(selector) {
  const id = selector[0] === "#" ? selector.slice(1) : selector;
  return byId.get(id) || null;
}

function registerNode(node, id) {
  node.setAttribute("id", id);
  byId.set(id, node);
  body.appendChild(node);
  return node;
}

const stationsList = registerNode(new FakeNode("ul"), "stations-list");
const favoritesList = registerNode(new FakeNode("ul"), "favorites-list");
const stationsEmpty = registerNode(new FakeNode("div"), "stations-empty");
const favoritesEmpty = registerNode(new FakeNode("div"), "favorites-empty");
const stationsCount = registerNode(new FakeNode("span"), "stations-count");
const stationsSearch = registerNode(new FakeNode("input"), "stations-search");
const filterWorking = registerNode(new FakeNode("button"), "filter-working");
const filterRecent = registerNode(new FakeNode("button"), "filter-recent");
const filterRecentClear = registerNode(new FakeNode("button"), "filter-recent-clear");
const groupFilterChip = registerNode(new FakeNode("button"), "group-filter-chip");
const groupFilterName = registerNode(new FakeNode("span"), "group-filter-name");
const groupsList = registerNode(new FakeNode("div"), "groups-list");
const groupsEmpty = registerNode(new FakeNode("div"), "groups-empty");
const groupsSearch = registerNode(new FakeNode("input"), "groups-search");

/* Редактор группы: элементы, которые ищет init() в ui/groups.js. */
const modalGroup = registerNode(new FakeNode("div"), "modal-group");
const groupForm = registerNode(new FakeNode("form"), "group-form");
const grName = registerNode(new FakeNode("input"), "gr-name");
const groupStationOptions = registerNode(new FakeNode("div"), "group-station-options");
const groupSubmit = registerNode(new FakeNode("button"), "group-submit");
const groupDelete = registerNode(new FakeNode("button"), "group-delete");
const groupShare = registerNode(new FakeNode("button"), "group-share");
const groupModalTitle = registerNode(new FakeNode("h2"), "group-modal-title");
const groupModalSubtitle = registerNode(new FakeNode("p"), "group-modal-subtitle");
const groupFormError = registerNode(new FakeNode("div"), "group-form-error");

/* Пустые заголовки для updateEmptyState / setEmptyText. */
[stationsEmpty, favoritesEmpty, groupsEmpty].forEach((node) => {
  const title = new FakeNode("h3");
  title.className = "empty-state__title";
  const text = new FakeNode("p");
  text.className = "empty-state__text";
  node.appendChild(title);
  node.appendChild(text);
});

/* --------------------------------------------------------------------------
   Загрузка модулей: core + ui/stations.js + ui/groups.js.
   -------------------------------------------------------------------------- */

global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};
global.Node = FakeNode;

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;

MR.toast = { info() {}, success() {}, error() {}, warning() {} };
MR.commands = {
  handlers: {},
  register(name, handler) { this.handlers[name] = handler; },
  registerMany(map) {
    Object.keys(map).forEach((name) => { this.handlers[name] = map[name]; });
  },
};
/** Модалка закрыта по умолчанию; тест открывает её флагом. */
MR.modal = {
  open() {},
  close() {},
  closeAll() {},
  confirm: () => Promise.resolve(false),
  isOpen: () => false,
  hasOpen: false,
};

/* Данные: три станции, чтобы были строки 0/1/2 и соседние. */
function stationData() {
  return [
    { id: "s-one", name: "First", genre: "Rock", emoji: "1", sources: [{ url: "https://a.example/one", bitrate: 128 }] },
    { id: "s-two", name: "Second", genre: "Jazz", emoji: "2", sources: [{ url: "https://a.example/two", bitrate: 128 }] },
    { id: "s-three", name: "Third", genre: "Pop", emoji: "3", sources: [{ url: "https://a.example/three", bitrate: 128 }] },
  ];
}

function initStore(data) {
  store.init();
  store.hydrate({ stations: data, groups: [], favorites: [] });
}

function findRow(container, stationId) {
  return container.querySelectorAll(".station-row").find(
    (row) => row.getAttribute("data-station-id") === stationId
  );
}

function findRowButton(row, command) {
  return row.querySelector('[data-command="' + command + '"]');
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

function resetDom() {
  fakeDocument.activeElement = null;
  [stationsList, favoritesList].forEach((node) => { node.textContent = ""; });
}

console.log("\nT1: фокус в обновляемых списках (stations.js / groups.js)");

/* ------------------- Список станций: базовое поведение ------------------- */

initStore(stationData());

MR.dom = MR.dom; // dom уже загружен core/dom.js и использует fakeDocument
MR.stationsUI = null;
require(path.join(root, "js/ui/stations.js"));
MR.stationsUI.init();
runFrame();

test("инициализация: список отрисован, фокус никем не захвачен", () => {
  assert.strictEqual(stationsList.querySelectorAll(".station-row").length, 3);
  assert.strictEqual(fakeDocument.activeElement, null);
});

test("перерисовка сохраняет фокус по id станции и команде кнопки (station:play)", () => {
  const row = findRow(stationsList, "s-two");
  const play = findRowButton(row, "station:play");
  play.focus();

  // Событие health → троттлинг 220 мс → rAF-перерисовка.
  store.setHealth("s-one", { sources: [{ ok: true, reason: null }] });
  runTimers(230); // троттлинг-таймер scheduleHealthRender
  runFrame();     // rAF render()

  const rowAfter = findRow(stationsList, "s-two");
  assert.ok(rowAfter, "строка s-two на месте");
  assert.strictEqual(fakeDocument.activeElement.getAttribute("data-station-id"), "s-two");
  assert.strictEqual(fakeDocument.activeElement.getAttribute("data-command"), "station:play");
});

test("перерисовка сохраняет фокус на кнопке ★ (station:favorite)", () => {
  const row = findRow(stationsList, "s-two");
  const fav = findRowButton(row, "station:favorite");
  fav.focus();

  MR.stationsUI.render();

  assert.strictEqual(fakeDocument.activeElement.getAttribute("data-command"), "station:favorite");
  assert.strictEqual(fakeDocument.activeElement.getAttribute("data-station-id"), "s-two");
});

test("переключение ★ сохраняет фокус на той же кнопке (toggleFavorite → события)", () => {
  const row = findRow(stationsList, "s-two");
  const fav = findRowButton(row, "station:favorite");
  fav.focus();

  store.toggleFavorite("s-two");
  runFrame();

  assert.strictEqual(fakeDocument.activeElement.getAttribute("data-command"), "station:favorite");
  assert.strictEqual(fakeDocument.activeElement.getAttribute("data-station-id"), "s-two");
  assert.strictEqual(
    fakeDocument.activeElement.getAttribute("aria-pressed"),
    "true",
    "кнопка ★ обновилась"
  );
});

test("исчезновение строки переводит фокус на соседнюю (не на body)", () => {
  // s-two в фокусе; фильтр «Только рабочие» скрывает её, оставляя соседей.
  const row = findRow(stationsList, "s-two");
  const fav = findRowButton(row, "station:favorite");
  fav.focus();

  // s-one и s-three работают, s-two — нет.
  store.setHealth("s-one", { sources: [{ ok: true, reason: null }] });
  store.setHealth("s-three", { sources: [{ ok: true, reason: null }] });
  runTimers(230);
  runFrame();

  store.setFilters({ workingOnly: true });
  runFrame();

  const rows = stationsList.querySelectorAll(".station-row");
  assert.strictEqual(rows.length, 2, "остались s-one и s-three");
  const focused = fakeDocument.activeElement;
  assert.ok(focused, "фокус не ушёл в body");
  assert.strictEqual(focused.getAttribute("data-command"), "station:favorite");
  assert.ok(
    focused.getAttribute("data-station-id") === "s-one" || focused.getAttribute("data-station-id") === "s-three",
    "фокус на соседней строке"
  );
});

test("фокус в поле поиска не перехватывается при перерисовке", () => {
  stationsSearch.focus();

  store.setFilters({ workingOnly: false });
  runFrame();
  MR.stationsUI.render();

  assert.strictEqual(fakeDocument.activeElement, stationsSearch);
});

test("фокус в модалке не перехватывается при перерисовке", () => {
  MR.modal.hasOpen = true;
  const row = findRow(stationsList, "s-one");
  findRowButton(row, "station:play").focus();
  // Фокус стоит в списке, но открыта модалка — restore запрещён.
  const active = fakeDocument.activeElement;

  store.setFilters({ workingOnly: false });
  runFrame();
  MR.stationsUI.render();

  assert.strictEqual(fakeDocument.activeElement, active, "фокус в модалке не тронут");
  MR.modal.hasOpen = false;
});

test("фокус не перехватывается при отсутствии активного элемента", () => {
  fakeDocument.activeElement = null;
  MR.stationsUI.render();
  assert.strictEqual(fakeDocument.activeElement, null, "render не ставит фокус сам");
});

/* ------------------- Группы: фокус при перерисовке ------------------- */

MR.groupsUI = null;
require(path.join(root, "js/ui/groups.js"));
MR.groupsUI.init();
runFrame();

test("инициализация групп: карточек нет, фокус не тронут", () => {
  assert.strictEqual(groupsList.querySelectorAll(".group-card").length, 0);
  assert.strictEqual(fakeDocument.activeElement, null);
});

const groupsData = [
  { id: "g-one", name: "One", stationIds: ["s-one"] },
  { id: "g-two", name: "Two", stationIds: ["s-two"] },
  { id: "g-three", name: "Three", stationIds: [] },
];

store.hydrate({
  stations: stationData(),
  groups: groupsData,
  favorites: [],
});
MR.groupsUI.render(); // hydrate не публикует события — рисуем вручную

test("группы: перерисовка сохраняет фокус по id группы и команде (group:toggle)", () => {
  const cards = groupsList.querySelectorAll(".group-card");
  assert.strictEqual(cards.length, 3);

  const two = cards.find((card) => card.getAttribute("data-group-id") === "g-two");
  const toggle = two.querySelector('[data-command="group:toggle"]');
  toggle.focus();

  MR.groupsUI.render();

  const focused = fakeDocument.activeElement;
  assert.strictEqual(focused.getAttribute("data-command"), "group:toggle");
  assert.strictEqual(focused.getAttribute("data-group-id"), "g-two");
});

test("группы: исчезновение карточки переводит фокус на соседнюю", () => {
  // g-two удаляют; фокус был на её кнопке фильтра.
  const cards = groupsList.querySelectorAll(".group-card");
  const two = cards.find((card) => card.getAttribute("data-group-id") === "g-two");
  two.querySelector('[data-command="group:filter"]').focus();

  store.deleteGroup("g-two");
  runFrame();

  const cardsAfter = groupsList.querySelectorAll(".group-card");
  assert.strictEqual(cardsAfter.length, 2, "остались g-one и g-three");
  const focused = fakeDocument.activeElement;
  assert.ok(focused, "фокус не ушёл в body");
  assert.strictEqual(focused.getAttribute("data-command"), "group:filter");
  assert.ok(
    focused.getAttribute("data-group-id") === "g-one" || focused.getAttribute("data-group-id") === "g-three",
    "фокус на соседней карточке"
  );
});

test("группы: фокус в поле поиска групп не перехватывается", () => {
  groupsSearch.focus();
  MR.groupsUI.render();
  assert.strictEqual(fakeDocument.activeElement, groupsSearch);
});

test("группы: фокус в модалке не перехватывается", () => {
  MR.modal.hasOpen = true;
  const cards = groupsList.querySelectorAll(".group-card");
  const one = cards.find((card) => card.getAttribute("data-group-id") === "g-one");
  one.querySelector('[data-command="group:edit"]').focus();
  const active = fakeDocument.activeElement;

  MR.groupsUI.render();

  assert.strictEqual(fakeDocument.activeElement, active);
  MR.modal.hasOpen = false;
});

test("группы: аккордеон (group:toggle) сохраняет фокус на кнопке переключателя", () => {
  const cards = groupsList.querySelectorAll(".group-card");
  const one = cards.find((card) => card.getAttribute("data-group-id") === "g-one");
  one.querySelector('[data-command="group:toggle"]').focus();

  // Разворачиваем аккордеон: render() перерисовывает карточку целиком.
  MR.commands.handlers["group:toggle"]({
    dataset: { groupId: "g-one" },
  });
  runFrame();

  const focused = fakeDocument.activeElement;
  assert.strictEqual(focused.getAttribute("data-command"), "group:toggle");
  assert.strictEqual(focused.getAttribute("data-group-id"), "g-one");
  assert.strictEqual(
    focused.getAttribute("aria-expanded"),
    "true",
    "аккордеон раскрылся"
  );
});

/* ------------------- B02: клик по кнопке строки и перерисовка ------------------- */

const stationFormCalls = [];
MR.stationForm = {
  open(options) { stationFormCalls.push(options); },
};
const playCalls = [];
MR.audio = {
  playStation(stationId) { playCalls.push(stationId); },
  toggle() {},
};

test("B02: нажатие в избранном откладывает перерисовку — ✎ остаётся живым", () => {
  store.hydrate({ stations: stationData(), groups: [], favorites: ["s-one"] });
  MR.stationsUI.render();

  const row = findRow(favoritesList, "s-one");
  assert.ok(row, "строка избранного нарисована");
  const pencil = findRowButton(row, "station:edit");
  assert.ok(pencil, "кнопка ✎ есть в карточке");

  favoritesList.dispatch("pointerdown", { button: 0, isPrimary: true });
  store.toggleFavorite("s-three"); // событие favorites → scheduleRender
  runFrame();

  assert.strictEqual(
    findRow(favoritesList, "s-one"),
    row,
    "под нажатой кнопкой строка не пересоздана"
  );
  assert.strictEqual(findRowButton(row, "station:edit"), pencil, "кнопка ✎ та же");

  // Тот же handler, который вызывает шина команд по click.
  stationFormCalls.length = 0;
  MR.commands.handlers["station:edit"]({
    dataset: { stationId: pencil.getAttribute("data-station-id") },
    source: pencil,
  });
  assert.deepStrictEqual(
    stationFormCalls,
    [{ mode: "edit", stationId: "s-one" }],
    "✎ открывает редактор нужной станции"
  );

  fakeDocument.dispatch("pointerup", {});
  runFrame();
  assert.notStrictEqual(
    findRow(favoritesList, "s-one"),
    row,
    "после отпускания отложенная перерисовка прошла"
  );
});

test("B02: кадр, запланированный до нажатия, не разрушает строку", () => {
  store.hydrate({ stations: stationData(), groups: [], favorites: ["s-one"] });
  MR.stationsUI.render();

  const row = findRow(stationsList, "s-one");
  store.toggleFavorite("s-two"); // ☆ → rAF-перерисовка уже запланирована

  stationsList.dispatch("pointerdown", { button: 0, isPrimary: true });
  runFrame(); // кадр обязан отложиться, а не заменить строку

  assert.strictEqual(
    findRow(stationsList, "s-one"),
    row,
    "строка под нажатием не пересоздана"
  );

  fakeDocument.dispatch("pointerup", {});
  runFrame();
  assert.notStrictEqual(
    findRow(stationsList, "s-one"),
    row,
    "после отпускания кадр дорисован"
  );
});

test("B02: клик по карточке запускает станцию, а не открывает редактор", () => {
  const row = findRow(stationsList, "s-one");
  const main = findRowButton(row, "station:play");
  assert.ok(main, "кнопка station:play есть");

  stationFormCalls.length = 0;
  playCalls.length = 0;
  MR.commands.handlers["station:play"]({
    dataset: { stationId: main.getAttribute("data-station-id") },
    source: main,
  });

  assert.deepStrictEqual(playCalls, ["s-one"], "прослушивание запущено");
  assert.deepStrictEqual(stationFormCalls, [], "редактор станции не открывался");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
