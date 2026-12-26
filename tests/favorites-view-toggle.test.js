/**
 * tests/favorites-view-toggle.test.js — BUG[6]: переключатель вида в «Избранных».
 * Запуск: node tests/favorites-view-toggle.test.js
 *
 * Режим отображения (state.ui.stationView) общий для «Все станции» и
 * «Избранные», поэтому сегментированный переключатель ☰/▦ должен жить в
 * тулбарах обеих панелей и синхронизироваться одновременно:
 *  • команда stations:view переключает класс .stations-list--grid у обоих
 *    списков (#stations-list и #favorites-list) и aria-pressed у всех четырёх
 *    кнопок (по две в каждой панели);
 *  • кнопки поиска станций (data-search-view) не трогаются — их
 *    синхронизирует ui/station-search.js, а не applyViewMode;
 *  • счётчик #favorites-count в тулбаре «Избранных» обновляется;
 *  • разметка: в #panel-favorites есть view-switch с кнопками stations:view
 *    (list/grid), CSS вида общий (.stations-list--grid без привязки к id).
 *
 * DOM — заглушки (подход tests/hotkey-assign-toast.test.js), rAF — вручную.
 */
"use strict";

const fs = require("fs");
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

  focus() {}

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
    return this.collectAll(selector, []);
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
}

class FakeFragment extends FakeNode {
  constructor() {
    super("#document-fragment");
    this.__isFragment = true;
  }
}

/* rAF исполняется вручную. */
let pendingFrames = [];
global.requestAnimationFrame = function (callback) {
  pendingFrames.push(callback);
  return pendingFrames.length;
};

function runFrames() {
  const frames = pendingFrames;
  pendingFrames = [];
  frames.forEach((callback) => callback());
}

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
  querySelector(selector) {
    const id = selector[0] === "#" ? selector.slice(1) : selector;
    return byId.get(id) || null;
  },
  querySelectorAll(selector) {
    const all = [];
    return body.collectAll(selector, all);
  },
};
global.document = fakeDocument;

const byId = new Map();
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
const favoritesCount = registerNode(new FakeNode("span"), "favorites-count");
const stationsSearch = registerNode(new FakeNode("input"), "stations-search");
const filterWorking = registerNode(new FakeNode("button"), "filter-working");
const filterRecent = registerNode(new FakeNode("button"), "filter-recent");
const filterRecentClear = registerNode(new FakeNode("button"), "filter-recent-clear");
const groupFilterChip = registerNode(new FakeNode("button"), "group-filter-chip");
const groupFilterName = registerNode(new FakeNode("span"), "group-filter-name");

[stationsEmpty, favoritesEmpty].forEach((node) => {
  const title = new FakeNode("h3");
  title.className = "empty-state__title";
  const text = new FakeNode("p");
  text.className = "empty-state__text";
  node.appendChild(title);
  node.appendChild(text);
});

/** Кнопка переключателя вида, как в index.html (тулбар панели). */
function viewButton(stationView) {
  const button = new FakeNode("button");
  button.setAttribute("type", "button");
  button.setAttribute("data-command", "stations:view");
  button.dataset.stationView = stationView;
  button.setAttribute("aria-pressed", String(stationView === "list"));
  return button;
}

/* Тулбар «Все станции»: пара list/grid. */
const stationsViewList = registerNode(viewButton("list"), "stations-view-list");
const stationsViewGrid = registerNode(viewButton("grid"), "stations-view-grid");

/* BUG[6]: тулбар «Избранные» — та же пара list/grid. */
const favoritesViewList = registerNode(viewButton("list"), "favorites-view-list");
const favoritesViewGrid = registerNode(viewButton("grid"), "favorites-view-grid");

/* Кнопки поиска станций (data-search-view) — applyViewMode их не трогает. */
function searchButton(searchView) {
  const button = new FakeNode("button");
  button.className = "view-switch__btn";
  button.dataset.searchView = searchView;
  button.setAttribute("aria-pressed", String(searchView === "list"));
  return button;
}
const searchViewList = searchButton("list");
const searchViewGrid = searchButton("grid");
body.appendChild(searchViewList);
body.appendChild(searchViewGrid);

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

MR.toast = {
  info() {},
  success() {},
  error() {},
  warning() {},
};
MR.commands = {
  handlers: {},
  register(name, handler) { this.handlers[name] = handler; },
  registerMany(map) {
    Object.keys(map).forEach((name) => { this.handlers[name] = map[name]; });
  },
};
MR.modal = {
  open() {}, close() {}, closeAll() {},
  confirm: () => Promise.resolve(false),
  isOpen: () => false,
  hasOpen: false,
};

require(path.join(root, "js/ui/stations.js"));
const stationsUI = MR.stationsUI;

function stationData() {
  return [
    { id: "fip", name: "FIP", genre: "Jazz", emoji: "1", sources: [{ url: "https://a.example/fip", bitrate: 128 }] },
    { id: "groove-salad", name: "Groove Salad", genre: "Ambient", emoji: "2", sources: [{ url: "https://a.example/gs", bitrate: 128 }] },
    { id: "radio-paradise", name: "Radio Paradise", genre: "Eclectic", emoji: "3", sources: [{ url: "https://a.example/rp", bitrate: 128 }] },
  ];
}

store.init();
store.hydrate({ stations: stationData(), groups: [], favorites: [] });
store.toggleFavorite("fip");
store.toggleFavorite("groove-salad");
stationsUI.init();
runFrames();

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

/** Клик по кнопке вида: команда с dataset кнопки, как из ui/commands.js. */
function clickView(button) {
  MR.commands.handlers["stations:view"]({ dataset: button.dataset });
  runFrames();
}

function stationViewButtons() {
  return [stationsViewList, stationsViewGrid, favoritesViewList, favoritesViewGrid];
}

console.log("\nBUG[6]: переключатель вида в «Избранных» и «Все станции»");

test("инициализация: оба списка в виде «списком», кнопки list нажаты в обеих панелях", () => {
  assert.ok(!stationsList.classList.contains("stations-list--grid"), "stations-list без grid");
  assert.ok(!favoritesList.classList.contains("stations-list--grid"), "favorites-list без grid");
  stationViewButtons().forEach((button) => {
    assert.strictEqual(
      button.getAttribute("aria-pressed"),
      String(button.dataset.stationView === "list"),
      "aria-pressed кнопки " + button.dataset.stationView
    );
  });
});

test("клик «плиткой» в тулбаре «Все станции»: класс grid у обоих списков", () => {
  clickView(stationsViewGrid);

  assert.ok(stationsList.classList.contains("stations-list--grid"), "stations-list в grid");
  assert.ok(favoritesList.classList.contains("stations-list--grid"), "favorites-list в grid");
});

test("после «плиткой» все четыре кнопки обеих панелей синхронизированы", () => {
  stationViewButtons().forEach((button) => {
    assert.strictEqual(
      button.getAttribute("aria-pressed"),
      String(button.dataset.stationView === "grid"),
      "aria-pressed кнопки " + button.dataset.stationView + " (панель «" +
        (button === stationsViewList || button === stationsViewGrid ? "Все станции»" : "Избранные»") + ")"
    );
  });
});

test("клик «списком» из тулбара «Избранных» возвращает оба списка в список", () => {
  clickView(favoritesViewList);

  assert.ok(!stationsList.classList.contains("stations-list--grid"), "stations-list без grid");
  assert.ok(!favoritesList.classList.contains("stations-list--grid"), "favorites-list без grid");
  stationViewButtons().forEach((button) => {
    assert.strictEqual(
      button.getAttribute("aria-pressed"),
      String(button.dataset.stationView === "list"),
      "aria-pressed кнопки " + button.dataset.stationView
    );
  });
});

test("кнопки поиска станций (data-search-view) applyViewMode не трогает", () => {
  assert.strictEqual(searchViewList.getAttribute("aria-pressed"), "true", "поиск: список нажат");
  assert.strictEqual(searchViewGrid.getAttribute("aria-pressed"), "false", "поиск: плитка не нажата");
});

test("счётчик #favorites-count показывает число избранных станций", () => {
  assert.strictEqual(favoritesCount.textContent, "2 станции");
});

test("разметка: #panel-favorites содержит view-switch с командой stations:view", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const start = html.indexOf('<div class="view-panel" id="panel-favorites"');
  const end = html.indexOf('<div class="view-panel" id="panel-equalizer"');
  assert.ok(start !== -1, "в index.html есть #panel-favorites");
  assert.ok(end !== -1 && end > start, "после #panel-favorites идёт #panel-equalizer");
  const panel = html.slice(start, end);

  const listMatch = panel.match(/data-command="stations:view"[^>]*data-station-view="list"/);
  const gridMatch = panel.match(/data-command="stations:view"[^>]*data-station-view="grid"/);
  assert.ok(listMatch, "в «Избранных» есть кнопка «Списком» (stations:view list)");
  assert.ok(gridMatch, "в «Избранных» есть кнопка «Плиткой» (stations:view grid)");
  assert.ok(/class="view-switch"/.test(panel), "кнопки обёрнуты в .view-switch");
  assert.ok(/id="favorites-list"/.test(panel), "список избранного на месте");
});

test("CSS: вид «плиткой» — общий класс .stations-list--grid, не привязан к #stations-list", () => {
  const css = fs.readFileSync(path.join(root, "css/layouts/cards.css"), "utf8");
  assert.ok(/\.stations-list--grid\s*\{/.test(css), "правило .stations-list--grid существует");
  assert.ok(!/#stations-list\s+\.stations-list--grid/.test(css), "нет привязки grid-вида к #stations-list");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error.stack || item.error));
  process.exitCode = 1;
}
