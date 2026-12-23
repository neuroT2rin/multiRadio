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
/* Фазы разделены, как вживую: modal вешает capture, shortcuts — bubble. */
const documentCaptureListeners = {};
global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};
global.requestAnimationFrame = (callback) => { callback(); return 1; };
global.document = {
  addEventListener(type, handler, capture) {
    const bucket = capture ? documentCaptureListeners : documentListeners;
    (bucket[type] = bucket[type] || []).push(handler);
  },
  removeEventListener(type, handler, capture) {
    const bucket = capture ? documentCaptureListeners : documentListeners;
    const list = bucket[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  },
  querySelector() { return null; },
  body: {
    classList: {
      _tokens: new Set(),
      add(token) { this._tokens.add(token); },
      remove(token) { this._tokens.delete(token); },
      contains(token) { return this._tokens.has(token); },
    },
  },
};

/** Диспетчерит keydown как браузер: capture-фаза document → bubble. */
function dispatchKeydown(event) {
  (documentCaptureListeners.keydown || []).slice().forEach((handler) => handler(event));
  if (event._propagationStopped) return event;
  (documentListeners.keydown || []).slice().forEach((handler) => handler(event));
  return event;
}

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

MR.stationsUI = {
  handleHotkeyDigit(digit) {
    if (hotkeyMenu) {
      calls.push("assign:" + hotkeyMenu + ":" + digit);
      // Контракт F15: цифра закрепляется за станцией меню (снимая прежний
      // номер этой станции, как store.setStationHotkey).
      store.setStationHotkey(String(digit), hotkeyMenu);
      hotkeyMenu = null;
      return true;
    }
    return false;
  },
  handleHotkeyEscape() {
    if (!hotkeyMenu) return false;
    calls.push("escape:" + hotkeyMenu);
    // Контракт F15: Esc снимает закреплённую цифру станции меню.
    const hotkeys = store.getStationHotkeys();
    Object.keys(hotkeys).forEach((digit) => {
      if (hotkeys[digit] === hotkeyMenu) store.setStationHotkey(digit, null);
    });
    hotkeyMenu = null;
    return true;
  },
  isHotkeyMenuOpen() {
    return Boolean(hotkeyMenu);
  },
};

/* --- Настоящий ui/modal.js: проверяем конфликт Esc (3.17.36) --- */

class FakeClassList {
  constructor() { this._tokens = new Set(); }
  add() { Array.prototype.forEach.call(arguments, (token) => this._tokens.add(token)); }
  remove() { Array.prototype.forEach.call(arguments, (token) => this._tokens.delete(token)); }
  contains(token) { return this._tokens.has(token); }
}

class FakeModalNode {
  constructor(id) {
    this.tagName = "DIV";
    this.id = id;
    this.hidden = true;
    this.className = "modal";
    this.classList = new FakeClassList();
    this.style = {
      _props: new Map(),
      set zIndex(value) { this._props.set("z-index", String(value)); },
      get zIndex() { return this._props.get("z-index") || ""; },
      removeProperty(name) { this._props.delete(name); },
    };
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
  }
  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }
  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this.listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  }
}

const fakeStationModal = new FakeModalNode("modal-station");
const modalNodes = { "#modal-station": fakeStationModal };

MR.dom = {
  $: (selector, scope) => (scope ? null : (modalNodes[selector] || null)),
  $$: () => [],
  on: (node, type, handler) => {
    if (node && node.addEventListener) node.addEventListener(type, handler);
    return () => { if (node && node.removeEventListener) node.removeEventListener(type, handler); };
  },
  setText: () => {},
};

require(path.join(root, "js/ui/modal.js"));
const modal = MR.modal;
let modalClosed = 0;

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
  hotkeyMenu = null;
  // Модалку resetCalls не трогает: её состоянием управляет сам тест
  // (в интеграционном сценарии Esc она обязана остаться открытой между
  // первым и повторным нажатием).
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
    _propagationStopped: false,
    target: { tagName: "BODY" },
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this._propagationStopped = true; },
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
  modal.open("#modal-station");
  const modalEvent = keyEvent("Digit5");
  handler(modalEvent);
  assert.strictEqual(modalEvent.defaultPrevented, false);
  modal.close("#modal-station");
  assert.deepStrictEqual(calls, ["play:fip"]);

  // Открытое меню назначения: цифра назначает станцию, не включая её.
  resetCalls();
  hotkeyMenu = "groove-salad";
  handler(keyEvent("Digit7"));
  assert.deepStrictEqual(calls, ["assign:groove-salad:7"]);

  // Меню назначения открывается из редактора станции (модалка): цифра
  // обязана закрепиться за станцией и поверх открытого окна.
  resetCalls();
  modal.open("#modal-station");
  hotkeyMenu = "groove-salad";
  const formDigitEvent = keyEvent("Digit7");
  handler(formDigitEvent);
  assert.strictEqual(formDigitEvent.defaultPrevented, true, "цифра обработана, а не ушла модалке");
  assert.deepStrictEqual(calls, ["assign:groove-salad:7"]);
  modal.close("#modal-station");

  // Но без меню та же цифра при открытой модалке по-прежнему гейтится
  // (станция не включается из-под окна редактора).
  resetCalls();
  store.setStationHotkey("5", "fip");
  modal.open("#modal-station");
  const gatedEvent = keyEvent("Digit5");
  handler(gatedEvent);
  assert.strictEqual(gatedEvent.defaultPrevented, false, "без меню цифра не перехватывается");
  assert.deepStrictEqual(calls, []);
  modal.close("#modal-station");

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

/* --- 3.17.36: Esc в меню назначения радиокнопки при открытой модалке --- */

test("Esc в меню радиокнопки редактора: слот снят, меню закрыто, модалка НЕ закрыта", () => {
  // Порядок как вживую: modal слушает keydown на document в capture-фазе,
  // shortcuts — в bubble. Меню назначения открыто из редактора станции,
  // модалка открыта поверх страницы.
  store.resetAll();
  resetCalls();
  shortcuts.init();

  store.setStationHotkey("6", "fip");
  assert.strictEqual(store.getStationHotkeys()["6"], "fip", "предусловие: слот 6 занят");

  modal.open("#modal-station");
  assert.strictEqual(modal.isOpen("#modal-station"), true, "предусловие: модалка открыта");

  hotkeyMenu = "fip";
  const escape = dispatchKeydown(keyEvent("Escape", { key: "Escape" }));

  // Первый Esc ушёл меню назначения: слот снят, меню закрыто, событие
  // обработано shortcuts (модалка его уступила и не закрылась).
  assert.strictEqual(store.getStationHotkeys()["6"], undefined, "слот 6 снят Esc");
  assert.strictEqual(hotkeyMenu, null, "меню назначения закрыто");
  assert.deepStrictEqual(calls, ["escape:fip"]);
  assert.strictEqual(modal.isOpen("#modal-station"), true, "модалка редактора НЕ закрыта");
  assert.strictEqual(escape.defaultPrevented, true, "Esc обработан (не ушёл странице)");

  // Повторный Esc (меню уже закрыто) закрывает модалку как обычно.
  resetCalls();
  const secondEscape = dispatchKeydown(keyEvent("Escape", { key: "Escape" }));
  assert.strictEqual(modal.isOpen("#modal-station"), false, "повторный Esc закрыл модалку");
  assert.strictEqual(secondEscape.defaultPrevented, true, "повторный Esc обработан модалкой");
  assert.deepStrictEqual(calls, [], "новых вызовов меню нет");

  shortcuts.dispose();
  assert.strictEqual((documentListeners.keydown || []).length, 0);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
