/**
 * tests/perf-drag.test.js — перетаскивание избранного в производительном
 * режиме, без браузера. Запуск: node tests/perf-drag.test.js
 *
 * Проверяет контракт ui/stations.js::attachReorder (заглушка MR.reorder):
 *  • в perfMode allowDrop разрешён без фильтра группы (вкладки скрыты,
 *    список #stations-list — это избранное);
 *  • onDrop в perfMode переставляет избранное через store.moveFavorite,
 *    порядок видимого списка равен порядку избранного и переживает выход
 *    из режима и reload (serialize/hydrate);
 *  • вне perfMode без groupId drop отклоняется (порядок задаёт группа),
 *    с groupId — зовёт store.moveGroupStation;
 *  • allowGroupDrop в perfMode запрещён (карточек групп нет);
 *  • onReject в perfMode молчит (тост про «Все станции» был бы ложным);
 *  • обычный drag в списке избранного работает как раньше.
 *
 * DOM — заглушки (подход tests/focus-preserve.test.js), rAF исполняется
 * синхронно.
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
   Минимальный DOM (как в tests/focus-preserve.test.js).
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

  getClientRects() {
    return this.hidden ? [] : [{}];
  }
}

class FakeFragment extends FakeNode {
  constructor() {
    super("#document-fragment");
    this.__isFragment = true;
  }
}

/* rAF исполняется синхронно — перерисовка происходит внутри действия стора. */
global.requestAnimationFrame = function (callback) { callback(); };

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

/* Пустые заголовки для updateEmptyState. */
[stationsEmpty, favoritesEmpty].forEach((node) => {
  const title = new FakeNode("h3");
  title.className = "empty-state__title";
  const text = new FakeNode("p");
  text.className = "empty-state__text";
  node.appendChild(title);
  node.appendChild(text);
});

/* --------------------------------------------------------------------------
   Загрузка модулей: core + ui/stations.js.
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
store.init();

/* Стабы окружения UI. */
let toastInfo = [];
MR.toast = {
  info(message) { toastInfo.push(String(message)); },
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
  open() {},
  close() {},
  closeAll() {},
  confirm: () => Promise.resolve(false),
  isOpen: () => false,
  hasOpen: false,
};

/* Перехват MR.reorder.attach: сохраняем полученные options. */
const attachCalls = [];
MR.reorder = {
  attach(container, options) {
    attachCalls.push({ container: container, options: options });
    return function () {};
  },
  isDragging: () => false,
  isBusy: () => false,
  cancel: () => {},
};

require(path.join(root, "js/ui/stations.js"));
MR.stationsUI.init();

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

function favoriteIds() {
  return Array.from(store.state.favorites);
}

function visibleIds() {
  return store.getVisibleStations().map((station) => station.id);
}

function rowIds(container) {
  return container.querySelectorAll(".station-row").map(
    (row) => row.getAttribute("data-station-id")
  );
}

console.log("\nPerf-drag: перетаскивание избранного в производительном режиме");

test("reorder.attach вызван для списка станций и списка избранного", () => {
  assert.strictEqual(attachCalls.length, 2);
  assert.strictEqual(attachCalls[0].container, stationsList);
  assert.strictEqual(attachCalls[1].container, favoritesList);
});

/* Базовое состояние: два избранного, производительный режим. */
store.toggleFavorite("fip");
store.toggleFavorite("dfm");
store.setPerfMode(true);

const listOpts = attachCalls[0].options;
const favOpts = attachCalls[1].options;

test("в perf видны только избранные в порядке избранного (как #favorites-list)", () => {
  assert.deepStrictEqual(favoriteIds(), ["fip", "dfm"]);
  assert.deepStrictEqual(visibleIds(), ["fip", "dfm"]);
  assert.deepStrictEqual(rowIds(stationsList), ["fip", "dfm"]);
});

test("perf: allowDrop разрешён без фильтра группы и при включённом recentOnly", () => {
  assert.strictEqual(store.state.filters.groupId, null);
  assert.strictEqual(listOpts.allowDrop(), true);

  // Скрытые в perf фильтры не действуют: recentOnly не должен запрещать drop.
  store.setFilters({ recentOnly: true });
  assert.strictEqual(listOpts.allowDrop(), true);
});

test("perf: onDrop переставляет избранное (moveFavorite)", () => {
  const ok = listOpts.onDrop("dfm", "fip", "before");
  assert.strictEqual(ok, true);
  assert.deepStrictEqual(favoriteIds(), ["dfm", "fip"]);
  assert.deepStrictEqual(visibleIds(), ["dfm", "fip"], "видимый список следует новому порядку");
});

test("perf: строки списка перерисовались в новом порядке", () => {
  assert.deepStrictEqual(rowIds(stationsList), ["dfm", "fip"]);
});

test("perf: onDrop с целью вне избранного отклоняется без изменений", () => {
  // reorder передаёт targetId только из видимых строк (все — избранное),
  // но защита стора не даёт подставить чужую станцию.
  const ok = listOpts.onDrop("fip", "groove-salad", "before");
  assert.strictEqual(ok, false);
  assert.deepStrictEqual(favoriteIds(), ["dfm", "fip"]);
});

test("порядок избранного переживает выход из perf-режима и reload", () => {
  store.setPerfMode(false);
  assert.deepStrictEqual(favoriteIds(), ["dfm", "fip"]);

  const saved = store.serialize();
  assert.deepStrictEqual(saved.favorites, ["dfm", "fip"], "порядок в снимке");

  store.hydrate(saved);
  assert.deepStrictEqual(favoriteIds(), ["dfm", "fip"], "порядок после hydrate");
  store.setPerfMode(true);
});

test("perf: allowGroupDrop запрещён (карточек групп нет)", () => {
  const group = store.addGroup({ name: "Группа без карточек", stationIds: ["groove-salad"] }).group;
  assert.strictEqual(listOpts.allowGroupDrop("fip", group.id), false);
});

test("perf: onReject молчит — тост про «Все станции» был бы ложным", () => {
  toastInfo = [];
  listOpts.onReject();
  assert.strictEqual(toastInfo.length, 0);
});

store.setPerfMode(false);
store.setFilters({ recentOnly: false });

test("вне perf без groupId: drop отклонён, порядок избранного не тронут", () => {
  assert.strictEqual(store.state.filters.groupId, null);
  assert.strictEqual(listOpts.allowDrop(), false);
  assert.strictEqual(listOpts.onDrop("fip", "dfm", "after"), false);
  assert.deepStrictEqual(favoriteIds(), ["dfm", "fip"]);
});

test("вне perf с groupId: onDrop переставляет станцию внутри группы", () => {
  const group = store.addGroup({
    name: "Порядок группы",
    stationIds: ["fip", "dfm", "groove-salad"],
  }).group;
  store.setFilters({ groupId: group.id });

  assert.strictEqual(listOpts.allowDrop(), true);
  assert.strictEqual(listOpts.onDrop("groove-salad", "fip", "before"), true);
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["groove-salad", "fip", "dfm"]);
  assert.deepStrictEqual(favoriteIds(), ["dfm", "fip"], "избранное не изменилось");

  store.clearFilters();
});

test("вне perf: onReject показывает подсказку про группы", () => {
  toastInfo = [];
  listOpts.onReject();
  assert.strictEqual(toastInfo.length, 1);
  assert.ok(toastInfo[0].indexOf("Все станции") !== -1);
});

test("recentOnly вне perf: drop запрещён и порядок не меняется", () => {
  store.setFilters({ recentOnly: true });
  assert.strictEqual(listOpts.allowDrop(), false);
  assert.strictEqual(listOpts.onDrop("dfm", "fip", "after"), false);
  assert.deepStrictEqual(favoriteIds(), ["dfm", "fip"]);
  store.setFilters({ recentOnly: false });
});

test("список избранного: onDrop по-прежнему переставляет избранное", () => {
  assert.strictEqual(favOpts.onDrop("fip", "dfm", "before"), true);
  assert.deepStrictEqual(favoriteIds(), ["fip", "dfm"]);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
