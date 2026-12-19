/**
 * tests/shortcuts.test.js — горячие клавиши без браузера.
 * Запуск: node tests/shortcuts.test.js
 *
 * Проверяется: раскладко-независимая карта клавиш, действия, игнорирование
 * полей ввода/модалок/повторов и корректная регистрация/снятие обработчика.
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

const documentListeners = {};
global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};
global.document = {
  addEventListener(type, handler) {
    (documentListeners[type] = documentListeners[type] || []).push(handler);
  },
  removeEventListener(type, handler) {
    const list = documentListeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  },
  querySelector() { return null; },
};

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/ui/shortcuts.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();

/* Заглушки окружения, с которым общается модуль. */
const calls = [];
let modalOpen = false;

MR.audio = {
  next: () => calls.push("next"),
  prev: () => calls.push("prev"),
  stop: () => calls.push("stop"),
};
MR.commands = {
  handlers: {},
  register(name, handler) { this.handlers[name] = handler; },
  run(name) { calls.push("cmd:" + name); return true; },
};
MR.toast = {
  info: (message) => calls.push("info:" + message),
  success: (message) => calls.push("success:" + message),
};
MR.modal = {
  get hasOpen() { return modalOpen; },
  open(target, options) { calls.push("modal:" + target); this.lastOptions = options; },
};
const searchInput = {
  focused: false,
  selected: false,
  focus() { this.focused = true; },
  select() { this.selected = true; },
};
MR.dom = {
  $: (selector) => {
    if (selector === "#modal-shortcuts") return {};
    if (selector === "#stations-search") return searchInput;
    return null;
  },
};

const shortcuts = MR.shortcuts;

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

function resetCalls() {
  calls.length = 0;
  modalOpen = false;
}

function keyEvent(code, extra) {
  return Object.assign({
    code: code,
    key: "",
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    target: { tagName: "BODY" },
    preventDefault() { this.defaultPrevented = true; },
  }, extra || {});
}

console.log("\nShortcuts");

test("карта клавиш не зависит от раскладки; Ctrl+K — палитра, остальные модификаторы не трогаем", () => {
  assert.strictEqual(shortcuts.match(keyEvent("KeyN")), "next");
  assert.strictEqual(shortcuts.match(keyEvent("KeyP")), "prev");
  assert.strictEqual(shortcuts.match(keyEvent("KeyM")), "mute");
  assert.strictEqual(shortcuts.match(keyEvent("KeyS")), "stop");
  assert.strictEqual(shortcuts.match(keyEvent("KeyF")), "favorite");
  assert.strictEqual(shortcuts.match(keyEvent("KeyR")), "record");
  assert.strictEqual(shortcuts.match(keyEvent("Equal")), "volume-up");
  assert.strictEqual(shortcuts.match(keyEvent("NumpadAdd")), "volume-up");
  assert.strictEqual(shortcuts.match(keyEvent("Minus")), "volume-down");
  assert.strictEqual(shortcuts.match(keyEvent("NumpadSubtract")), "volume-down");
  assert.strictEqual(shortcuts.match(keyEvent("F1")), "help");
  assert.strictEqual(shortcuts.match(keyEvent("Slash", { shiftKey: true })), "help");
  assert.strictEqual(shortcuts.match(keyEvent("KeyQ", { key: "?" })), "help");
  assert.strictEqual(shortcuts.match(keyEvent("Slash")), "search");
  assert.strictEqual(shortcuts.match(keyEvent("KeyK", { ctrlKey: true })), "palette");
  assert.strictEqual(shortcuts.match(keyEvent("KeyK", { metaKey: true })), "palette");
  assert.strictEqual(shortcuts.match(keyEvent("KeyK", { ctrlKey: true, shiftKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("KeyK", { ctrlKey: true, altKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("KeyK")), null);
  assert.strictEqual(shortcuts.match(keyEvent("KeyN", { ctrlKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("KeyN", { altKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("KeyN", { metaKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("KeyV")), null); // режим визуализации — в visualizer
  assert.strictEqual(shortcuts.match(keyEvent("Space")), null); // Space — в ui/player.js
  assert.strictEqual(shortcuts.match(keyEvent("Space", { ctrlKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("Space", { altKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("Space", { metaKey: true })), null);
  assert.strictEqual(shortcuts.match(null), null);
});

test("распознавание полей ввода", () => {
  assert.strictEqual(shortcuts.isTypingTarget({ tagName: "INPUT" }), true);
  assert.strictEqual(shortcuts.isTypingTarget({ tagName: "TEXTAREA" }), true);
  assert.strictEqual(shortcuts.isTypingTarget({ tagName: "SELECT" }), true);
  assert.strictEqual(shortcuts.isTypingTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.strictEqual(shortcuts.isTypingTarget({ tagName: "BUTTON" }), false);
  assert.strictEqual(shortcuts.isTypingTarget(null), false);
});

test("действия вызывают движок, громкость и избранное", () => {
  store.resetAll();
  resetCalls();

  shortcuts.run("next");
  shortcuts.run("prev");
  shortcuts.run("stop");
  shortcuts.run("mute");
  shortcuts.run("record");
  assert.deepStrictEqual(calls, ["next", "prev", "stop", "cmd:record:toggle"]);

  assert.strictEqual(store.state.muted, true); // mute уже переключил звук

  store.resetAll();
  resetCalls();
  store.setVolume(0.5);
  shortcuts.run("volume-up");
  assert.strictEqual(store.state.volume, 0.55);
  shortcuts.run("volume-down");
  assert.strictEqual(store.state.volume, 0.5);
  store.setVolume(0.98);
  shortcuts.run("volume-up");
  assert.strictEqual(store.state.volume, 1);

  resetCalls();
  shortcuts.run("favorite"); // станция ещё не выбрана
  assert.strictEqual(calls.length, 1);
  assert.ok(/Сначала включите станцию/.test(calls[0]));

  resetCalls();
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  shortcuts.run("favorite");
  assert.strictEqual(store.state.favorites.has("fip"), true);
  assert.ok(/добавлена в избранное/.test(calls[0]));
  calls.length = 0;
  shortcuts.run("favorite");
  assert.strictEqual(store.state.favorites.has("fip"), false);
  assert.ok(/убрана из избранного/.test(calls[0]));
});

test("«/» открывает раздел станций и фокусирует поиск, кроме производительного режима", () => {
  store.resetAll();
  store.setView("equalizer");
  searchInput.focused = false;
  searchInput.selected = false;

  shortcuts.run("search");
  assert.strictEqual(store.state.view, "stations");
  assert.strictEqual(searchInput.focused, true);
  assert.strictEqual(searchInput.selected, true);

  store.setPerfMode(true);
  resetCalls();
  searchInput.focused = false;
  shortcuts.run("search");
  assert.strictEqual(searchInput.focused, false);
  assert.ok(calls.some((item) => /поиск отключён/.test(item)));
  store.setPerfMode(false);
});

test("справка открывает окно и регистрирует команду", () => {
  resetCalls();
  shortcuts.init();
  assert.strictEqual(typeof MR.commands.handlers["shortcuts:open"], "function");

  shortcuts.run("help");
  assert.deepStrictEqual(calls, ["modal:#modal-shortcuts"]);
  assert.strictEqual(MR.modal.lastOptions.initialFocus, "#shortcuts-close");

  shortcuts.dispose();
  assert.strictEqual((documentListeners.keydown || []).length, 0);
});

test("клавиатурный обработчик учитывает поля ввода, модалки и повторы", () => {
  store.resetAll();
  resetCalls();
  shortcuts.init();
  const handler = documentListeners.keydown[0];
  assert.strictEqual(typeof handler, "function");

  const next = keyEvent("KeyN");
  handler(next);
  assert.strictEqual(next.defaultPrevented, true);
  assert.deepStrictEqual(calls, ["next"]);

  handler(keyEvent("KeyN", { repeat: true })); // повтор переключателя игнорируется
  assert.deepStrictEqual(calls, ["next"]);

  handler(keyEvent("KeyN", { target: { tagName: "INPUT" } })); // печатаем в поле
  assert.deepStrictEqual(calls, ["next"]);

  modalOpen = true;
  handler(keyEvent("KeyN"));
  modalOpen = false;
  assert.deepStrictEqual(calls, ["next"]);

  const volumeKey = keyEvent("Equal", { repeat: true });
  store.setVolume(0.5);
  handler(volumeKey);
  assert.strictEqual(volumeKey.defaultPrevented, true);
  assert.strictEqual(store.state.volume, 0.55); // удержание громкости разрешено

  const help = keyEvent("Slash", { shiftKey: true });
  handler(help);
  assert.ok(calls.includes("modal:#modal-shortcuts"));

  resetCalls();
  const palette = keyEvent("KeyK", { ctrlKey: true });
  handler(palette);
  assert.strictEqual(palette.defaultPrevented, true);
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  handler(keyEvent("KeyK", { ctrlKey: true, repeat: true }));
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  handler(keyEvent("KeyK", { ctrlKey: true, target: { tagName: "INPUT" } }));
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  modalOpen = true;
  handler(keyEvent("KeyK", { ctrlKey: true }));
  modalOpen = false;
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  const nextCallsBeforeDispose = calls.filter((item) => item === "next").length;
  shortcuts.dispose();
  handler(keyEvent("KeyN"));
  assert.strictEqual(calls.filter((item) => item === "next").length, nextCallsBeforeDispose);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
