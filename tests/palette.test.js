/**
 * tests/palette.test.js — командная палитра без браузера.
 * Запуск: node tests/palette.test.js
 *
 * Проверяется: состав команд и станций, фильтрация, минималистичный режим,
 * открытие через MR.modal, стрелки/Home/End/Enter, клик и пустой результат.
 */
"use strict";

const path = require("path");
const fs = require("fs");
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

console.log("\nCommand palette");

test("init регистрирует команду ui:command-palette", () => {
  assert.strictEqual(typeof handlers["ui:command-palette"], "function");
  assert.strictEqual(MR.commands.has("ui:command-palette"), true);
});

test("B01: пункт меню «Данные → Командная палитра» — иконка ⌘ без «(Ё)»", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const match = html.match(
    /<button[^>]*data-command="ui:command-palette"[^>]*>([\s\S]*?)<\/button>/
  );
  assert.ok(match, "пункт меню с data-command=\"ui:command-palette\" найден");

  const markup = match[0];
  assert.ok(markup.includes('type="button"'), "кнопка остаётся type=\"button\"");
  assert.ok(
    markup.includes('<span class="nav-item__ico" aria-hidden="true">⌘</span>'),
    "иконка — символ ⌘ (U+2318) с aria-hidden"
  );
  assert.ok(/\u2318<\/span>\s*Командная палитра\s*<\/button>/.test(markup),
    "подпись — «Командная палитра» без суффикса «(Ё)»");
  assert.ok(!markup.includes("(Ё)"), "старого суффикса «(Ё)» нет");
  assert.ok(!markup.includes(">`</span>"), "бэктик больше не используется как иконка");
});

test("buildItems: команды и все станции из стора", () => {
  store.resetAll();
  const items = palette.buildItems();
  const stationItems = items.filter((item) => item.kind === "Станция");
  const commandItems = items.filter((item) => item.kind !== "Станция");

  assert.ok(commandItems.length >= 20);
  assert.strictEqual(stationItems.length, store.state.stations.length);
  assert.ok(items.some((item) => item.id === "view:stations"));

  const fip = store.findStation("fip");
  assert.ok(items.some((item) => item.id === "station:" + fip.id && item.title === fip.name));
});

test("filterItems: регистр, несколько слов, жанр, станции и лимит", () => {
  const items = palette.buildItems();

  assert.ok(palette.filterItems(items, "эквалайзер").some((item) => item.id === "view:equalizer"));
  assert.deepStrictEqual(
    palette.filterItems(items, "  FIP ").map((item) => item.id),
    ["station:fip"]
  );
  assert.ok(palette.filterItems(items, "jazz").some((item) => item.kind === "Станция"));
  assert.deepStrictEqual(
    palette.filterItems(items, "станция fip").map((item) => item.id),
    ["station:fip"]
  );
  assert.deepStrictEqual(palette.filterItems(items, "нет-такого-запроса"), []);
  assert.strictEqual(palette.filterItems(items, "", 5).length, 5);
});

test("запрос «рок  елка» находит «Ёлка FM» с жанром «Рок» (F13)", () => {
  store.resetAll();
  const elka = store.addStation({
    name: "Ёлка FM",
    genre: "Рок",
    sources: [{ url: "https://example.com/palette-elka.mp3", bitrate: 128 }],
  }).station;
  assert.ok(elka, "станция добавлена");

  const items = palette.buildItems();
  const found = palette.filterItems(items, "рок  елка").filter((item) => item.kind === "Станция");
  assert.deepStrictEqual(
    found.map((item) => item.id),
    ["station:" + elka.id],
    "палитра находит «Ёлка FM» так же, как список станций"
  );

  // ё↔е работает в обе стороны.
  assert.ok(
    palette.filterItems(items, "Елка").some((item) => item.id === "station:" + elka.id),
    "запрос с «Е» находит «Ёлка»"
  );
  assert.ok(
    palette.filterItems(items, "Ёлка").some((item) => item.id === "station:" + elka.id),
    "запрос с «Ё» находит «Ёлка»"
  );

  // Обе части запроса обязательны.
  assert.deepStrictEqual(palette.filterItems(items, "рок  поп").filter((item) => item.kind === "Станция"), []);

  // Название станции не изменено.
  assert.strictEqual(store.findStation(elka.id).name, "Ёлка FM");
  store.resetAll();
});

test("минималистичный режим оставляет в палитре только избранные станции", () => {
  store.resetAll();
  store.toggleFavorite("fip");
  store.setPerfMode(true);

  const stations = palette.buildItems().filter((item) => item.kind === "Станция");
  assert.deepStrictEqual(stations.map((item) => item.id), ["station:fip"]);

  store.setPerfMode(false);
  store.resetAll();
});

test("open использует MR.modal, фильтрует и выполняет станцию по Enter", () => {
  store.resetAll();
  resetCalls();
  input.value = "старое";

  assert.strictEqual(palette.open(), true);
  assert.strictEqual(modalOpen, true);
  assert.strictEqual(modalLastTarget, modal);
  assert.strictEqual(modalLastOptions.initialFocus, input);
  assert.strictEqual(typeof modalLastOptions.onClose, "function");
  assert.strictEqual(input.value, "");
  assert.ok(list.children.length > 0);
  assert.strictEqual(list.hidden, false);
  assert.strictEqual(empty.hidden, true);
  assert.strictEqual(input.attrs["aria-activedescendant"], "palette-option-0");

  input.value = "fip";
  input.dispatch("input", { target: input });
  assert.strictEqual(list.children.length, 1);
  assert.strictEqual(list.children[0].children[0].dataset.paletteId, "station:fip");

  const enter = key("Enter");
  input.dispatch("keydown", enter);
  assert.strictEqual(enter.defaultPrevented, true);
  assert.strictEqual(modalOpen, false);
  assert.strictEqual(modalCloseCalls, 1);
  assert.deepStrictEqual(commandCalls, [{
    name: "station:play",
    payload: { dataset: { stationId: "fip" } },
  }]);
});

test("стрелки, Home/End и клик выбирают строку, Enter выполняет команду", () => {
  store.resetAll();
  resetCalls();

  palette.open();
  input.dispatch("input", { target: input });

  const count = list.children.length;
  assert.ok(count > 1);
  assert.strictEqual(list.children[0].children[0].dataset.paletteId, "view:stations");

  input.dispatch("keydown", key("ArrowDown"));
  assert.strictEqual(input.attrs["aria-activedescendant"], "palette-option-1");

  input.dispatch("keydown", key("End"));
  assert.strictEqual(input.attrs["aria-activedescendant"], "palette-option-" + (count - 1));

  input.dispatch("keydown", key("Home"));
  assert.strictEqual(input.attrs["aria-activedescendant"], "palette-option-0");

  input.dispatch("keydown", key("ArrowUp"));
  assert.strictEqual(input.attrs["aria-activedescendant"], "palette-option-" + (count - 1));

  input.value = "эквалайзер";
  input.dispatch("input", { target: input });
  const index = list.children.findIndex(
    (node) => node.children[0].dataset.paletteId === "view:equalizer"
  );
  assert.ok(index >= 0);

  list.dispatch("click", {
    target: { closest: () => list.children[index].children[0] },
  });
  assert.strictEqual(modalOpen, false);
  assert.deepStrictEqual(commandCalls.map((call) => call.name), ["view:equalizer"]);
});

test("пустой результат показывает подсказку и не выполняет команду", () => {
  store.resetAll();
  resetCalls();

  palette.open();
  input.value = "совсем-нет-такого";
  input.dispatch("input", { target: input });

  assert.strictEqual(list.hidden, true);
  assert.strictEqual(empty.hidden, false);
  assert.ok(/Ничего не найдено/.test(empty.textContent));
  assert.strictEqual(input.attrs["aria-activedescendant"], undefined);

  input.dispatch("keydown", key("Enter"));
  assert.strictEqual(commandCalls.length, 0);
  assert.strictEqual(modalOpen, true);

  palette.close();
  assert.strictEqual(modalOpen, false);
  assert.strictEqual(modalCloseCalls, 1);
});

test("№28: хоткей Ё/` (Backquote) без модификаторов ведёт в палитру", () => {
  require(path.join(root, "js/ui/shortcuts.js"));
  const shortcuts = MR.shortcuts;

  // Чистая физическая клавиша Backquote (Ё/`) открывает палитру,
  // варианты с модификаторами и Shift (заглавная Ё / ~) — нет.
  assert.strictEqual(shortcuts.match({
    code: "Backquote", key: "ё",
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
  }), "palette");
  assert.strictEqual(shortcuts.match({
    code: "Backquote", key: "`",
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
  }), "palette");
  assert.strictEqual(shortcuts.match({
    code: "Backquote", key: "Ё",
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: true,
  }), null);
  assert.strictEqual(shortcuts.match({
    code: "Backquote", key: "`",
    ctrlKey: true, metaKey: false, altKey: false, shiftKey: false,
  }), null);
  // Ctrl/⌘+K больше не перехватывается.
  assert.strictEqual(shortcuts.match({
    code: "KeyK", key: "k",
    ctrlKey: true, metaKey: false, altKey: false, shiftKey: false,
  }), null);

  // Действие "palette" выполняет команду палитры — ту же, что пункт меню.
  resetCalls();
  assert.strictEqual(shortcuts.run("palette"), true);
  assert.deepStrictEqual(commandCalls.map((call) => call.name), ["ui:command-palette"]);
  assert.strictEqual(typeof handlers["ui:command-palette"], "function");

  // Палитра из меню «Данные» (ui:command-palette) остаётся.
  resetCalls();
  handlers["ui:command-palette"]();
  assert.strictEqual(modalOpen, true);
  palette.close();
});

palette.dispose();

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
