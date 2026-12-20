/**
 * tests/hotkey-assign-toast.test.js — Баг 15 (F15): тосты назначения цифры.
 * Запуск: node tests/hotkey-assign-toast.test.js
 *
 * store.setStationHotkey возвращает прежнего владельца слота:
 *  - null  — слот был свободен (успех, тост успеха);
 *  - id    — перезапись слота (успех, тост называет прежнее имя);
 *  - отказ — станция не найдена / прежний владелец исчез.
 *
 * Проверяется, что ui/stations.js::assignHotkey различает эти случаи
 * и не показывает ложный error-тост «Не удалось назначить цифру» при
 * успешном назначении на свободный слот.
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера (как в focus-preserve.test.js) --- */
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
const stationsSearch = registerNode(new FakeNode("input"), "stations-search");
const filterWorking = registerNode(new FakeNode("button"), "filter-working");
const filterRecent = registerNode(new FakeNode("button"), "filter-recent");
const filterRecentClear = registerNode(new FakeNode("button"), "filter-recent-clear");
const groupFilterChip = registerNode(new FakeNode("button"), "group-filter-chip");
const groupFilterName = registerNode(new FakeNode("span"), "group-filter-name");
const viewSwitchA = registerNode(new FakeNode("button"), "view-switch-list");
const viewSwitchB = registerNode(new FakeNode("button"), "view-switch-grid");

[stationsEmpty, favoritesEmpty].forEach((node) => {
  const title = new FakeNode("h3");
  title.className = "empty-state__title";
  const text = new FakeNode("p");
  text.className = "empty-state__text";
  node.appendChild(title);
  node.appendChild(text);
});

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

/* Тосты и команды — заглушки с записью вызовов. */
const toasts = [];
MR.toast = {
  info: (message) => toasts.push({ level: "info", message }),
  success: (message) => toasts.push({ level: "success", message }),
  error: (message) => toasts.push({ level: "error", message }),
  warning: (message) => toasts.push({ level: "warning", message }),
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

function initStore(data) {
  store.init();
  store.hydrate({ stations: data, groups: [], favorites: [] });
}

function stationData() {
  return [
    { id: "fip", name: "FIP", genre: "Jazz", emoji: "1", sources: [{ url: "https://a.example/fip", bitrate: 128 }] },
    { id: "groove-salad", name: "Groove Salad", genre: "Ambient", emoji: "2", sources: [{ url: "https://a.example/gs", bitrate: 128 }] },
    { id: "radio-paradise", name: "Radio Paradise", genre: "Eclectic", emoji: "3", sources: [{ url: "https://a.example/rp", bitrate: 128 }] },
  ];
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

/** Открывает меню назначения и нажимает цифру; возвращает тосты без меню-подсказки. */
function assignViaMenu(stationId, digit) {
  toasts.length = 0;
  MR.commands.handlers["station:assign-hotkey"]({ dataset: { stationId: stationId } });
  const handled = stationsUI.handleHotkeyDigit(digit);
  // Первый тост — подсказка меню («Назначьте цифру…»), результат — последний.
  return { handled: handled, toasts: toasts.slice(1) };
}

console.log("\nБаг 15: тосты назначения радиокнопки (assignHotkey)");

initStore(stationData());
stationsUI.init();
runFrames();

test("успех на свободный слот: success-тост, без error-тоста", () => {
  const result = assignViaMenu("fip", "4");

  assert.strictEqual(result.handled, true, "цифра обработана меню");
  assert.strictEqual(result.toasts.length, 1, "ровно один тост-результат");
  assert.strictEqual(result.toasts[0].level, "success", "успех — success-тост");
  assert.ok(/Цифра 4 закреплена за «FIP»/.test(result.toasts[0].message), "текст: " + result.toasts[0].message);
  assert.ok(!/Не удалось/.test(result.toasts[0].message), "нет ложного сообщения об ошибке");
  assert.ok(!result.toasts.some((item) => item.level === "error"), "error-тоста нет");
  assert.strictEqual(store.getStationHotkeys()["4"], "fip", "назначение записано");
});

test("замена: тост называет прежнее имя владельца слота", () => {
  const result = assignViaMenu("groove-salad", "4");

  assert.strictEqual(result.handled, true, "цифра обработана меню");
  assert.strictEqual(result.toasts.length, 1, "ровно один тост-результат");
  assert.strictEqual(result.toasts[0].level, "success", "замена — тоже успех");
  assert.ok(/«FIP»/.test(result.toasts[0].message), "тост называет прежнее имя: " + result.toasts[0].message);
  assert.ok(/было: «FIP»/.test(result.toasts[0].message), "формат «было: …»");
  assert.strictEqual(store.getStationHotkeys()["4"], "groove-salad", "слот перезаписан");
});

test("повторное назначение той же цифры той же станции — info, без error", () => {
  const result = assignViaMenu("groove-salad", "4");

  assert.strictEqual(result.handled, true, "цифра обработана меню");
  assert.strictEqual(result.toasts.length, 1, "ровно один тост-результат");
  assert.strictEqual(result.toasts[0].level, "info", "без изменений — info");
  assert.ok(/уже закреплена за «Groove Salad»/.test(result.toasts[0].message), "текст: " + result.toasts[0].message);
  assert.strictEqual(store.getStationHotkeys()["4"], "groove-salad");
});

test("Esc снимает закреплённую цифру (handleHotkeyEscape)", () => {
  assert.ok(store.getStationHotkeys()["4"], "цифра назначена");

  toasts.length = 0;
  MR.commands.handlers["station:assign-hotkey"]({ dataset: { stationId: "groove-salad" } });
  assert.strictEqual(stationsUI.handleHotkeyEscape(), true, "Esc перехвачен меню");

  assert.strictEqual(store.getStationHotkeys()["4"], undefined, "слот освобождён");
  assert.ok(!stationsUI.isHotkeyMenuOpen(), "меню закрыто");
});

test("отказ (станция не найдена) — error-тост", () => {
  // Меню открыто для живой станции, но станция удаляется до нажатия цифры.
  toasts.length = 0;
  MR.commands.handlers["station:assign-hotkey"]({ dataset: { stationId: "radio-paradise" } });
  store.removeStation("radio-paradise");
  const handled = stationsUI.handleHotkeyDigit("7");
  const resultToasts = toasts.slice(1);

  assert.strictEqual(handled, true, "цифра обработана меню");
  assert.strictEqual(resultToasts.length, 1, "ровно один тост-результат");
  assert.strictEqual(resultToasts[0].level, "error", "реальный отказ — error");
  assert.ok(/Не удалось назначить цифру 7/.test(resultToasts[0].message), "текст: " + resultToasts[0].message);
  assert.strictEqual(store.getStationHotkeys()["7"], undefined, "слот не занят");
});

test("после отказа меню закрыто, следующие цифры идут в штатный запуск", () => {
  assert.ok(!stationsUI.isHotkeyMenuOpen(), "меню назначения закрыто");
  assert.strictEqual(stationsUI.handleHotkeyDigit("5"), false, "без меню цифра не перехватывается");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error.stack || item.error));
  process.exitCode = 1;
}
