/**
 * tests/hotkeys-shortcuts.test.js — радиокнопки 1–9 (F15): горячие клавиши.
 * Запуск: node tests/hotkeys-shortcuts.test.js
 *
 * Проверяется: распознавание Digit1..Digit9 и Numpad1..9, гейты (поля
 * ввода, модалки, меню, повторы, модификаторы, Shift+цифра), запуск
 * назначенной станции и запрет не-★ станций в минималистичном режиме.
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
let hotkeyMenu = null; // заглушка MR.stationsUI

MR.audio = {
  next: () => calls.push("next"),
  prev: () => calls.push("prev"),
  stop: () => calls.push("stop"),
  playStation: (id) => calls.push("play:" + id),
};
MR.commands = {
  handlers: {},
  register(name, handler) { this.handlers[name] = handler; },
  run(name) { calls.push("cmd:" + name); return true; },
};
MR.toast = {
  info: (message) => calls.push("info:" + message),
  success: (message) => calls.push("success:" + message),
  error: (message) => calls.push("error:" + message),
};
MR.modal = {
  get hasOpen() { return modalOpen; },
  open(target, options) { calls.push("modal:" + target); this.lastOptions = options; },
};
MR.stationsUI = {
  handleHotkeyDigit(digit) {
    if (hotkeyMenu) {
      calls.push("assign:" + hotkeyMenu + ":" + digit);
      hotkeyMenu = null;
      return true;
    }
    return false;
  },
  handleHotkeyEscape() {
    if (!hotkeyMenu) return false;
    calls.push("escape:" + hotkeyMenu);
    hotkeyMenu = null;
    return true;
  },
  isHotkeyMenuOpen() {
    return Boolean(hotkeyMenu);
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
  hotkeyMenu = null;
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

console.log("\nHotkeys shortcuts (F15)");

test("цифры распознаются по event.code (Digit и Numpad), с Shift — нет", () => {
  for (let digit = 1; digit <= 9; digit += 1) {
    assert.strictEqual(shortcuts.match(keyEvent("Digit" + digit)), "station-" + digit);
    assert.strictEqual(shortcuts.match(keyEvent("Numpad" + digit)), "station-" + digit);
  }
  assert.strictEqual(shortcuts.match(keyEvent("Digit1", { shiftKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("Digit0")), null);
  assert.strictEqual(shortcuts.match(keyEvent("Digit1", { ctrlKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("Digit1", { altKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("Digit1", { metaKey: true })), null);
});

test("run: цифра запускает назначенную станцию", () => {
  store.resetAll();
  resetCalls();
  store.setStationHotkey("3", "fip");

  assert.strictEqual(shortcuts.run("station-3"), true);
  assert.deepStrictEqual(calls, ["play:fip"]);

  // Свободная цифра — подсказка, ничего не запускается.
  resetCalls();
  assert.strictEqual(shortcuts.run("station-4"), true);
  assert.strictEqual(calls.length, 1);
  assert.ok(/не закреплена/.test(calls[0]));
});

test("run: цифра с несуществующей станцией не падает и не включает звук", () => {
  store.resetAll();
  resetCalls();
  // Симулируем «висячую» привязку напрямую в состоянии (миновав действие),
  // как если бы карта пришла из повреждённого снимка.
  store.state.ui.stationHotkeys = { "2": "ghost" };

  assert.strictEqual(shortcuts.run("station-2"), true);
  assert.strictEqual(calls.length, 1);
  assert.ok(/больше не привязана/.test(calls[0]));
  assert.ok(!calls.some((item) => item.indexOf("play:") === 0));
});

test("run: минималистичный режим — только избранное", () => {
  store.resetAll();
  resetCalls();
  store.setStationHotkey("1", "fip");      // ★ не ставили — в пул не входит
  store.setStationHotkey("2", "groove-salad");
  store.toggleFavorite("groove-salad");    // единственное избранное
  store.setPerfMode(true);

  // Не-★ станция: звук не включается, тост-предупреждение.
  assert.strictEqual(shortcuts.run("station-1"), true);
  assert.strictEqual(calls.length, 1);
  assert.ok(/Минималистичный режим/.test(calls[0]));
  assert.ok(!calls.some((item) => item.indexOf("play:") === 0));

  // ★ станция запускается.
  resetCalls();
  assert.strictEqual(shortcuts.run("station-2"), true);
  assert.deepStrictEqual(calls, ["play:groove-salad"]);

  store.setPerfMode(false);
});

test("клавиатурный обработчик: цифры вне полей ввода и при закрытых окнах", () => {
  store.resetAll();
  resetCalls();
  shortcuts.init();
  const handler = documentListeners.keydown[0];
  assert.strictEqual(typeof handler, "function");

  store.setStationHotkey("5", "fip");

  const event = keyEvent("Digit5");
  handler(event);
  assert.strictEqual(event.defaultPrevented, true);
  assert.deepStrictEqual(calls, ["play:fip"]);

  // Повтор клавиши не переключает станцию повторно.
  handler(keyEvent("Digit5", { repeat: true }));
  assert.deepStrictEqual(calls, ["play:fip"]);

  // В поле ввода цифра печатается, станция не запускается.
  handler(keyEvent("Digit5", { target: { tagName: "INPUT" } }));
  assert.deepStrictEqual(calls, ["play:fip"]);

  // При открытой модалке — тоже.
  modalOpen = true;
  const modalEvent = keyEvent("Digit5");
  handler(modalEvent);
  assert.strictEqual(modalEvent.defaultPrevented, false);
  modalOpen = false;
  assert.deepStrictEqual(calls, ["play:fip"]);

  // Открытое меню назначения: цифра назначает станцию, не включая её.
  resetCalls();
  hotkeyMenu = "groove-salad";
  handler(keyEvent("Digit7"));
  assert.deepStrictEqual(calls, ["assign:groove-salad:7"]);

  // Меню назначения открывается из редактора станции (модалка): цифра
  // обязана закрепиться за станцией и поверх открытого окна.
  resetCalls();
  modalOpen = true;
  hotkeyMenu = "groove-salad";
  const formDigitEvent = keyEvent("Digit7");
  handler(formDigitEvent);
  assert.strictEqual(formDigitEvent.defaultPrevented, true, "цифра обработана, а не ушла модалке");
  assert.deepStrictEqual(calls, ["assign:groove-salad:7"]);
  modalOpen = false;

  // Но без меню та же цифра при открытой модалке по-прежнему гейтится
  // (станция не включается из-под окна редактора).
  resetCalls();
  store.setStationHotkey("5", "fip");
  modalOpen = true;
  const gatedEvent = keyEvent("Digit5");
  handler(gatedEvent);
  assert.strictEqual(gatedEvent.defaultPrevented, false, "без меню цифра не перехватывается");
  assert.deepStrictEqual(calls, []);
  modalOpen = false;

  // Esc при открытом меню назначения перехватывается.
  resetCalls();
  hotkeyMenu = "groove-salad";
  const escape = keyEvent("Escape", { key: "Escape" });
  handler(escape);
  assert.strictEqual(escape.defaultPrevented, true);
  assert.deepStrictEqual(calls, ["escape:groove-salad"]);

  // Esc без меню не перехватывается этим модулем.
  resetCalls();
  const escapeIdle = keyEvent("Escape", { key: "Escape" });
  handler(escapeIdle);
  assert.strictEqual(escapeIdle.defaultPrevented, false);
  assert.deepStrictEqual(calls, []);

  shortcuts.dispose();
  assert.strictEqual((documentListeners.keydown || []).length, 0);
});

test("действие из карты клавиш вызывает тот же путь (не дублируем Space/V)", () => {
  store.resetAll();
  resetCalls();
  store.setStationHotkey("9", "fip");

  // match выдаёт action, run его выполняет — единая точка входа.
  const action = shortcuts.match(keyEvent("Digit9"));
  assert.strictEqual(action, "station-9");
  assert.strictEqual(shortcuts.run(action), true);
  assert.deepStrictEqual(calls, ["play:fip"]);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
