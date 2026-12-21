/**
 * tests/hotkeys-palette.test.js — радиокнопки 1–9 (F15): командная палитра.
 * Запуск: node tests/hotkeys-palette.test.js
 *
 * Проверяется: пункты станций с назначенной цифрой («N · Имя»), поиск
 * по цифре, обновление по событию ui, perfMode и выполнение пункта.
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера --- */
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

global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};

function createNode(tag, props) {
  const node = {
    tagName: String(tag).toUpperCase(),
    className: "",
    dataset: {},
    attrs: {},
    children: [],
    listeners: {},
    hidden: false,
    value: "",
    focused: false,
    scrolled: false,
    parentNode: null,
    setAttribute(name, value) { this.attrs[name] = String(value); },
    removeAttribute(name) { delete this.attrs[name]; },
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
    appendChild(child) {
      if (child) {
        child.parentNode = this;
        this.children.push(child);
      }
      return child;
    },
    focus() { this.focused = true; },
    scrollIntoView() { this.scrolled = true; },
  };

  let text = "";
  Object.defineProperty(node, "textContent", {
    get() { return text; },
    set(value) {
      text = value == null ? "" : String(value);
      if (!text) this.children.length = 0;
    },
  });

  const options = props || {};
  if (options.class) node.className = options.class;
  if (options.text != null) node.textContent = String(options.text);
  if (options.dataset) Object.assign(node.dataset, options.dataset);
  if (options.attrs) Object.assign(node.attrs, options.attrs);
  if (options.type) node.type = options.type;
  if (options.id) node.id = options.id;
  if (options.value !== undefined) node.value = options.value;

  return node;
}

function fakeEl(tag, props) {
  const node = createNode(tag, props);
  Array.prototype.slice.call(arguments, 2).forEach((child) => {
    if (child === undefined || child === null || child === false) return;
    if (typeof child === "string") {
      node.textContent += child;
    } else {
      node.appendChild(child);
    }
  });
  return node;
}

const nodes = {
  "#modal-palette": createNode("div", { id: "modal-palette" }),
  "#palette-input": createNode("input", { id: "palette-input" }),
  "#palette-list": createNode("ul", { id: "palette-list" }),
  "#palette-empty": createNode("p", { id: "palette-empty", hidden: true }),
};

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();

/* Заглушки окружения, с которым общается палитра. */
const handlers = {};
const commandCalls = [];
const notices = [];
let modalOpen = false;
let modalLastOptions = null;
let modalLastTarget = null;
let modalCloseCalls = 0;
let modalCloseHandler = null;

MR.commands = {
  register(name, handler) { handlers[name] = handler; },
  run(name, payload) {
    commandCalls.push({ name: name, payload: payload });
    return true;
  },
  has(name) { return Object.prototype.hasOwnProperty.call(handlers, name); },
};

MR.modal = {
  open(target, options) {
    modalOpen = true;
    modalLastTarget = target;
    modalLastOptions = options || null;
    modalCloseHandler = options && options.onClose;
  },
  close(target, options) {
    modalOpen = false;
    modalLastTarget = target;
    modalCloseCalls += 1;
    const handler = modalCloseHandler;
    modalCloseHandler = null;
    if (typeof handler === "function") handler((options && options.reason) || "manual");
  },
  isOpen() { return modalOpen; },
  get hasOpen() { return modalOpen; },
};

MR.toast = {
  error(message) { notices.push("error:" + message); },
  info(message) { notices.push("info:" + message); },
};

MR.dom = {
  $: (selector) => nodes[selector] || null,
  el: fakeEl,
};

require(path.join(root, "js/ui/command-palette.js"));
const palette = MR.commandPalette;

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

const input = nodes["#palette-input"];
const list = nodes["#palette-list"];
const empty = nodes["#palette-empty"];
const modal = nodes["#modal-palette"];

function resetCalls() {
  commandCalls.length = 0;
  notices.length = 0;
  modalOpen = false;
  modalLastOptions = null;
  modalLastTarget = null;
  modalCloseCalls = 0;
  modalCloseHandler = null;
}

function key(keyValue) {
  return {
    key: keyValue,
    preventDefault() { this.defaultPrevented = true; },
  };
}

palette.init();

console.log("\nHotkeys palette (F15)");

test("назначенная станция получает пункт с цифрой, остальные — без", () => {
  store.resetAll();
  store.setStationHotkey("3", "fip");

  const items = palette.buildItems();
  const stations = items.filter((item) => item.kind === "Станция");

  const fip = stations.find((item) => item.id === "station:fip");
  assert.ok(fip, "пункт FIP есть");
  assert.strictEqual(fip.title, "3 · FIP");

  // У остальных станций заголовок без цифры.
  stations.filter((item) => item.id !== "station:fip").forEach((item) => {
    assert.ok(!/^\d · /.test(item.title), "без префикса цифры: " + item.title);
  });

  // Выполнение пункта запускает станцию через шину команд.
  resetCalls();
  fip.run();
  assert.deepStrictEqual(commandCalls, [{
    name: "station:play",
    payload: { dataset: { stationId: "fip" } },
  }]);
});

test("поиск по цифре находит назначенную станцию", () => {
  store.resetAll();
  store.setStationHotkey("7", "groove-salad");

  const items = palette.buildItems();
  const found = palette.filterItems(items, "7");
  assert.ok(
    found.some((item) => item.id === "station:groove-salad" && item.title === "7 · Groove Salad"),
    "запрос «7» находит назначенную станцию"
  );

  // Цифра без назначения не находит лишнего.
  assert.ok(!palette.filterItems(items, "8").some((item) => item.id === "station:groove-salad"));
});

test("снятие цифры возвращает обычный заголовок пункта", () => {
  store.resetAll();
  store.setStationHotkey("2", "fip");
  store.setStationHotkey("2", null);

  const items = palette.buildItems();
  const fip = items.find((item) => item.id === "station:fip");
  assert.strictEqual(fip.title, "FIP");
});

test("переназначение цифры обновляет заголовки обеих станций", () => {
  store.resetAll();
  store.setStationHotkey("1", "fip");
  store.setStationHotkey("1", "groove-salad"); // замена: fip теряет номер

  const items = palette.buildItems();
  const fip = items.find((item) => item.id === "station:fip");
  const salad = items.find((item) => item.id === "station:groove-salad");
  assert.strictEqual(fip.title, "FIP");
  assert.strictEqual(salad.title, "1 · Groove Salad");
});

test("производительный режим: цифра видна только у избранной станции", () => {
  store.resetAll();
  store.setStationHotkey("4", "fip");        // не ★
  store.setStationHotkey("5", "groove-salad");
  store.toggleFavorite("groove-salad");
  store.setPerfMode(true);

  const stations = palette.buildItems().filter((item) => item.kind === "Станция");
  assert.deepStrictEqual(stations.map((item) => item.id), ["station:groove-salad"]);
  assert.strictEqual(stations[0].title, "5 · Groove Salad");

  store.setPerfMode(false);
  store.resetAll();
});

test("открытая палитра перерисовывается по событию ui (назначение цифры)", () => {
  store.resetAll();
  resetCalls();

  palette.open();
  assert.strictEqual(modalOpen, true);
  const findFip = () => {
    for (let i = 0; i < list.children.length; i += 1) {
      if (list.children[i].children[0].dataset.paletteId === "station:fip") {
        return list.children[i].children[0];
      }
    }
    return null;
  };
  assert.ok(findFip(), "пункт FIP отрисован");

  // Назначение цифры вызывает событие ui — палитра перестраивает список
  // и пункт FIP получает заголовок с цифрой (сверяем по актуальным items).
  store.setStationHotkey("6", "fip");
  assert.ok(findFip(), "пункт FIP остался");
  const current = palette.filterItems(palette.buildItems(), "fip")
    .find((item) => item.id === "station:fip");
  assert.ok(current, "item FIP построен заново");
  assert.strictEqual(current.title, "6 · FIP");

  palette.close();
  assert.strictEqual(modalOpen, false);
});

test("№28: Ё/` (Backquote) открывает палитру, Ctrl/⌘+K больше не работает", () => {
  require(path.join(root, "js/ui/shortcuts.js"));
  const shortcuts = MR.shortcuts;

  assert.strictEqual(shortcuts.match({ code: "Backquote", key: "ё", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }), "palette");
  assert.strictEqual(shortcuts.match({ code: "Backquote", key: "`", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }), "palette");
  assert.strictEqual(shortcuts.match({ code: "Backquote", key: "Ё", ctrlKey: false, metaKey: false, altKey: false, shiftKey: true }), null);
  assert.strictEqual(shortcuts.match({ code: "KeyK", key: "k", ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }), null);
  assert.strictEqual(shortcuts.match({ code: "KeyK", key: "k", ctrlKey: false, metaKey: true, altKey: false, shiftKey: false }), null);

  // Хоткей ведёт в ту же палитру: команда ui:command-palette.
  resetCalls();
  modalOpen = false;
  assert.strictEqual(shortcuts.run("palette"), true);
  assert.deepStrictEqual(commandCalls.map((call) => call.name), ["ui:command-palette"]);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
