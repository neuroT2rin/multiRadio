/**
 * tests/stations-search-stability.test.js — №15: стабильная вертикаль при
 * вводе в поиск станций («Карточки»), без браузера.
 * Запуск: node tests/stations-search-stability.test.js
 *
 * Проверяется двумя слоями:
 *  1. CSS-контракт (css/player.css):
 *     • область списка станций держит минимальную высоту — короткая выдача
 *       не схлопывает панель;
 *     • пустой список не занимает места (display: none), высоту панели
 *       держит заглушка пустого состояния той же минимальной высоты —
 *       «нашлось ↔ не нашлось» не меняет высоту панели;
 *     • строки списка исключены из scroll anchoring (overflow-anchor: none)
 *       — перерисовка от поиска не дёргает окно вслед за исчезающими строками.
 *  2. Поведение ui/stations.js на FakeNode-DOM (паттерн focus-preserve):
 *     • ввод в #stations-search запоминает положение тулбара
 *       (captureSearchAnchor) ДО setFilters;
 *     • после rAF-перерисовки окно прокручивается на разницу
 *       (restoreSearchAnchor) — тулбар с полем поиска возвращается на
 *       прежнее место экрана;
 *     • без геометрии DOM (getBoundingClientRect нет) и без scrollTo
 *       ничего не падает и прокрутка не трогается.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const playerCss = fs.readFileSync(path.join(root, "css", "player.css"), "utf8");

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

console.log("\n№15: стабильная вертикаль при вводе в поиск станций");

/* ------------------- Слой 1: CSS-контракт ------------------- */

test("CSS: у области списка станций есть min-height", () => {
  const block = extractBaseBlock(playerCss, ".stations-list");
  assert.notStrictEqual(block, null, "нет базового правила .stations-list");
  const lines = declarations(block.body);
  const min = findLine(lines, "min-height:");
  assert.ok(min, "нет min-height у .stations-list — пустая/короткая выдача схлопывает панель");
  assert.ok(numValue(min, "min-height") >= 120,
    "min-height слишком мал, чтобы держать панель: " + min);
});

test("CSS: пустой список не занимает места (высоту держит заглушка)", () => {
  const block = extractBaseBlock(playerCss, ".stations-list:empty");
  assert.notStrictEqual(block, null, "нет правила .stations-list:empty");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "display: none"),
    "пустой ul не должен держать место (min-height + padding-bottom) — высоту панели держит заглушка");
});

test("CSS: заглушка пустого состояния — стабильная высота как у списка", () => {
  /* Правило сгруппировано: "#stations-empty,\n#favorites-empty {...}". */
  const start = playerCss.indexOf("\n#stations-empty,");
  assert.ok(start !== -1, "нет правила #stations-empty, #favorites-empty");
  const block = extractBlockAt(playerCss, start + 1);
  const lines = declarations(block.body);
  const min = findLine(lines, "min-height:");
  assert.ok(min, "нет min-height у заглушки пустого состояния");
  const listBlock = extractBaseBlock(playerCss, ".stations-list");
  const listMin = findLine(declarations(listBlock.body), "min-height:");
  assert.strictEqual(numValue(min, "min-height"), numValue(listMin, "min-height"),
    "min-height заглушки должен совпадать с min-height списка: " + min + " ≠ " + listMin);
  assert.ok(playerCss.includes("#favorites-empty"),
    "нет #favorites-empty в правиле заглушки");
});

test("CSS: строки списка исключены из scroll anchoring", () => {
  const block = extractBaseBlock(playerCss, ".stations-list");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "overflow-anchor: none"),
    "нет overflow-anchor: none — перерисовка строк дёргает прокрутку окна");
});

/* ------------------- Слой 2: поведение stations.js ------------------- */

/* FakeNode — как в tests/focus-preserve.test.js (компактная копия). */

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

/* rAF вручную; таймеры — управляемые часы (debounce поиска 150 мс). */
let pendingFrames = [];
global.requestAnimationFrame = function (callback) {
  pendingFrames.push(callback);
  return pendingFrames.length;
};

function runFrame() {
  const frames = pendingFrames;
  pendingFrames = [];
  frames.forEach((callback) => callback());
}

let timerQueue = [];
let now = 0;
global.setTimeout = function (callback, delay) {
  timerQueue.push({ at: now + Math.max(0, delay || 0), callback });
  return timerQueue.length;
};
global.clearTimeout = function (id) { /* id не используется в этом прогоне */ };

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

/* Прокрутка окна — заглушка с записью вызовов. */
let scrollCalls = [];
global.scrollY = 500;
global.scrollX = 0;
global.scrollTo = function (x, y) {
  scrollCalls.push({ x: x, y: y });
  global.scrollY = y;
};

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
  removeEventListener() {},
  querySelector(selector) { return domById(selector); },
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
registerNode(new FakeNode("ul"), "favorites-list");
registerNode(new FakeNode("div"), "stations-empty");
registerNode(new FakeNode("div"), "favorites-empty");
registerNode(new FakeNode("span"), "stations-count");
const stationsSearch = registerNode(new FakeNode("input"), "stations-search");
registerNode(new FakeNode("button"), "filter-working");
registerNode(new FakeNode("button"), "filter-recent");
registerNode(new FakeNode("button"), "filter-recent-clear");
registerNode(new FakeNode("button"), "group-filter-chip");
registerNode(new FakeNode("span"), "group-filter-name");

global.window = global;

function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    clear: () => map.clear(),
  };
}
global.localStorage = createStorage();
global.Audio = function () {};
global.Node = FakeNode;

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
MR.modal = { open() {}, close() {}, closeAll() {}, confirm: () => Promise.resolve(false), hasOpen: false };

store.init();
store.hydrate({
  stations: [
    { id: "s-one", name: "First", genre: "Rock", emoji: "1", sources: [{ url: "https://a.example/one", bitrate: 128 }] },
    { id: "s-two", name: "Second", genre: "Jazz", emoji: "2", sources: [{ url: "https://a.example/two", bitrate: 128 }] },
  ],
  groups: [],
  favorites: [],
});

require(path.join(root, "js/ui/stations.js"));
MR.stationsUI.init();
runFrame();

assert.strictEqual(stationsList.querySelectorAll(".station-row").length, 2, "исходный список отрисован");

/* Геометрия тулбара: mutable top, как layout браузера после перерисовки. */
let toolbarTop = 120;
stationsSearch.getBoundingClientRect = function () {
  return { top: toolbarTop, left: 16, right: 320, bottom: 156, width: 304, height: 36 };
};

test("ввод в поиск: тулбар возвращается на прежнее место экрана", () => {
  scrollCalls = [];
  global.scrollY = 500;
  toolbarTop = 120; // до перерисовки: тулбар на 120px от верха окна

  // Печатаем запрос без совпадений (debounce 150 мс).
  stationsSearch.value = "несуществующий";
  stationsSearch.dispatch("input", { target: stationsSearch });
  runTimers(160); // debounce → captureSearchAnchor → setFilters → scheduleRender

  // Layout после перерисовки: панель короче, тулбар «уехал» вниз на 260px.
  toolbarTop = 380;
  runFrame(); // render() → restoreSearchAnchor()

  assert.strictEqual(scrollCalls.length, 1, "прокрутка скорректирована один раз");
  const call = scrollCalls[0];
  assert.strictEqual(call.x, 0, "горизонталь не трогаем");
  assert.strictEqual(call.y, 760, "scrollY + delta (500 + 260), тулбар возвращается на 120px");
  assert.ok(toolbarTop >= 0, "геометрия не сломана");
  const rows = stationsList.querySelectorAll(".station-row");
  assert.strictEqual(rows.length, 0, "выдача пуста");
});

test("ввод с совпадениями: без сдвига геометрии прокрутка не трогается", () => {
  scrollCalls = [];
  global.scrollY = 500;
  toolbarTop = 120;

  stationsSearch.value = "first";
  stationsSearch.dispatch("input", { target: stationsSearch });
  runTimers(160);

  toolbarTop = 120; // высота панели не изменилась — тулбар на месте
  runFrame();

  assert.strictEqual(scrollCalls.length, 0, "дельта < 1px — прокрутка не трогается");
  const rows = stationsList.querySelectorAll(".station-row");
  assert.strictEqual(rows.length, 1, "нашлась одна станция");
});

test("крестик очистки (search) тоже стабилизирует вертикаль", () => {
  scrollCalls = [];
  global.scrollY = 300;
  toolbarTop = 90;

  stationsSearch.value = "";
  stationsSearch.dispatch("search");
  // setFilters идёт сразу (без debounce) — рендер в rAF.

  toolbarTop = 330;
  runFrame();

  assert.strictEqual(scrollCalls.length, 1, "прокрутка скорректирована");
  assert.strictEqual(scrollCalls[0].y, 540, "scrollY + delta (300 + 240)");
  assert.strictEqual(stationsList.querySelectorAll(".station-row").length, 2, "список восстановлен");
});

test("нет геометрии DOM — рендер не падает и прокрутку не трогает", () => {
  scrollCalls = [];
  delete stationsSearch.getBoundingClientRect;
  global.scrollY = 500;

  stationsSearch.value = "second";
  stationsSearch.dispatch("input", { target: stationsSearch });
  runTimers(160);
  runFrame();

  assert.strictEqual(scrollCalls.length, 0, "без getBoundingClientRect прокрутка не трогается");
  assert.strictEqual(stationsList.querySelectorAll(".station-row").length, 1, "список отрисован");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
