/**
 * tests/shortcuts.test.js — горячие клавиши без браузера.
 * Запуск: node tests/shortcuts.test.js
 *
 * Проверяется: раскладко-независимая карта клавиш, действия, игнорирование
 * полей ввода/модалок/повторов и корректная регистрация/снятие обработчика.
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

const documentListeners = {};
const documentListenerCapture = {};
global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};
global.document = {
  addEventListener(type, handler, options) {
    (documentListeners[type] = documentListeners[type] || []).push(handler);
    (documentListenerCapture[type] = documentListenerCapture[type] || []).push(options === true);
  },
  removeEventListener(type, handler, options) {
    const list = documentListeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) {
      list.splice(index, 1);
      const capture = documentListenerCapture[type] || [];
      if (index < capture.length) capture.splice(index, 1);
    }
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
let fakeHeader = null;
let fakeNavGroup = null;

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
    if (selector === "#app-header") return fakeHeader;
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

function resetOverlays() {
  fakeHeader = null;
  fakeNavGroup = null;
  document.querySelector = () => null;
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
    stopPropagation() { this.propagationStopped = true; },
    stopImmediatePropagation() { this.immediatePropagationStopped = true; },
  }, extra || {});
}

console.log("\nShortcuts");

test("карта клавиш не зависит от раскладки; Ё/` (Backquote) — палитра, остальные модификаторы не трогаем", () => {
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
  // Палитра: чистая Backquote (Ё в русской раскладке, ` — в английской).
  assert.strictEqual(shortcuts.match(keyEvent("Backquote")), "palette");
  assert.strictEqual(shortcuts.match(keyEvent("Backquote", { key: "ё" })), "palette");
  assert.strictEqual(shortcuts.match(keyEvent("Backquote", { key: "`" })), "palette");
  // С модификаторами и Shift (заглавная Ё / ~) палитра не открывается.
  assert.strictEqual(shortcuts.match(keyEvent("Backquote", { shiftKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("Backquote", { ctrlKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("Backquote", { metaKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("Backquote", { altKey: true })), null);
  // Ctrl/⌘+K больше не перехватывается — сочетание осталось браузеру.
  assert.strictEqual(shortcuts.match(keyEvent("KeyK", { ctrlKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("KeyK", { metaKey: true })), null);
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

test("«/» открывает раздел станций и фокусирует поиск, кроме минималистичного режима", () => {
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
  const palette = keyEvent("Backquote", { key: "ё" });
  handler(palette);
  assert.strictEqual(palette.defaultPrevented, true);
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  handler(keyEvent("Backquote", { repeat: true })); // повтор не переоткрывает палитру
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  handler(keyEvent("Backquote", { target: { tagName: "INPUT" } })); // печатаем «ё» в поле
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  modalOpen = true;
  handler(keyEvent("Backquote"));
  modalOpen = false;
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  const nextCallsBeforeDispose = calls.filter((item) => item === "next").length;
  shortcuts.dispose();
  handler(keyEvent("KeyN"));
  assert.strictEqual(calls.filter((item) => item === "next").length, nextCallsBeforeDispose);
});

test("№28: Ё/` (Backquote) открывает палитру; в поле ввода и при открытой модалке — нет", () => {
  store.resetAll();
  resetCalls();
  shortcuts.init();
  const handler = documentListeners.keydown[0];

  // Обычное нажатие (русская и английская раскладка) открывает палитру.
  const ru = keyEvent("Backquote", { key: "ё" });
  handler(ru);
  assert.strictEqual(ru.defaultPrevented, true);
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  resetCalls();
  const en = keyEvent("Backquote", { key: "`" });
  handler(en);
  assert.strictEqual(en.defaultPrevented, true);
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  // В поле ввода «ё» печатается, палитра не открывается.
  resetCalls();
  const typing = keyEvent("Backquote", { key: "ё", target: { tagName: "INPUT" } });
  handler(typing);
  assert.strictEqual(typing.defaultPrevented, false);
  assert.deepStrictEqual(calls, []);

  // При открытой модалке палитра не открывается.
  resetCalls();
  modalOpen = true;
  const blocked = keyEvent("Backquote", { key: "ё" });
  handler(blocked);
  modalOpen = false;
  assert.strictEqual(blocked.defaultPrevented, false);
  assert.deepStrictEqual(calls, []);

  shortcuts.dispose();
});

test("B16: в справке «Горячие клавиши» у палитры нет фразы «Shift не нужен»", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.strictEqual(
    /Shift\s+не\s+нужен/i.test(html),
    false,
    "в разметке не должно оставаться «Shift не нужен»"
  );

  const row = html.split("\n").find((line) => /командную палитру/i.test(line));
  assert.ok(row, "строка про командную палитру в окне подсказки не найдена");
  assert.strictEqual(/Shift/i.test(row), false, "в строке палитры не должно быть Shift");
  assert.ok(
    /по физической клавише Ё\/`/.test(row),
    "строка палитры должна объяснять физическую клавишу Ё/`"
  );
  // Разметка строки не должна зависеть от компоновки: подсказка одна на обе.
  assert.strictEqual(/cards-only|pult-only/.test(row), false);
});

test("B17: в «Пульте» Backquote работает с фокусом на строке/кнопке и не боится скрытой шапки", () => {
  store.resetAll();
  resetCalls();
  resetOverlays();
  shortcuts.init();
  const handler = documentListeners.keydown[0];

  // Фокус на строке таблицы и на кнопке — не поле ввода, палитра открывается.
  const row = keyEvent("Backquote", { key: "ё", target: { tagName: "TR" } });
  handler(row);
  assert.strictEqual(row.defaultPrevented, true);
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  resetCalls();
  const button = keyEvent("Backquote", { key: "`", target: { tagName: "BUTTON" } });
  handler(button);
  assert.strictEqual(button.defaultPrevented, true);
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  // B17: скрытая (оставшаяся от «Карточек») шапка с is-nav-open не блокирует.
  fakeHeader = {
    hidden: false,
    classList: { contains: (name) => name === "is-nav-open" },
    getClientRects: () => [],
  };
  resetCalls();
  const hiddenHeader = keyEvent("Backquote", { key: "ё" });
  handler(hiddenHeader);
  assert.strictEqual(hiddenHeader.defaultPrevented, true);
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  // Реально открытая шапка (мобильная шторка) по-прежнему блокирует.
  fakeHeader.getClientRects = () => [{}];
  resetCalls();
  const visibleHeader = keyEvent("Backquote", { key: "ё" });
  handler(visibleHeader);
  assert.strictEqual(visibleHeader.defaultPrevented, false);
  assert.deepStrictEqual(calls, []);

  // То же для меню-группы: скрытая — не оверлей, видимая — оверлей.
  fakeHeader = null;
  fakeNavGroup = { hidden: false, getClientRects: () => [] };
  document.querySelector = (selector) => (selector === ".nav-group.is-open" ? fakeNavGroup : null);
  resetCalls();
  const hiddenGroup = keyEvent("Backquote", { key: "ё" });
  handler(hiddenGroup);
  assert.strictEqual(hiddenGroup.defaultPrevented, true);
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  fakeNavGroup.getClientRects = () => [{}];
  resetCalls();
  const visibleGroup = keyEvent("Backquote", { key: "ё" });
  handler(visibleGroup);
  assert.strictEqual(visibleGroup.defaultPrevented, false);
  assert.deepStrictEqual(calls, []);

  resetOverlays();
  shortcuts.dispose();
});

test("B17: видимый слой/меню «Пульта» блокирует палитру, скрытый флаг — нет", () => {
  store.resetAll();
  resetCalls();
  resetOverlays();
  shortcuts.init();
  const handler = documentListeners.keydown[0];
  const previousLayouts = MR.layouts;
  let overlayVisible = true;
  MR.layouts = {
    route: (method) => (method === "isOverlayOpen" ? overlayVisible : false),
  };

  const blocked = keyEvent("Backquote", { key: "ё" });
  handler(blocked);
  assert.strictEqual(blocked.defaultPrevented, false);
  assert.deepStrictEqual(calls, []);

  overlayVisible = false;
  resetCalls();
  const allowed = keyEvent("Backquote", { key: "ё" });
  handler(allowed);
  assert.strictEqual(allowed.defaultPrevented, true);
  assert.deepStrictEqual(calls, ["cmd:ui:command-palette"]);

  MR.layouts = previousLayouts;
  shortcuts.dispose();
});

test("B17: палитра узнаёт клавишу по event.key, если event.code пуст", () => {
  store.resetAll();
  resetCalls();
  shortcuts.init();
  const handler = documentListeners.keydown[0];

  ["`", "ё", "Ё"].forEach((key) => {
    resetCalls();
    const event = keyEvent("", { key: key });
    handler(event);
    assert.strictEqual(event.defaultPrevented, true, "key=" + key);
    assert.deepStrictEqual(calls, ["cmd:ui:command-palette"], "key=" + key);
  });

  // Shift/Ctrl и в этой ветке не открывают палитру.
  assert.strictEqual(shortcuts.match(keyEvent("", { key: "Ё", shiftKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("", { key: "ё", ctrlKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("", { key: "ё", altKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("", { key: "ё", metaKey: true })), null);

  shortcuts.dispose();
});

test("3.23.2: isExitLayoutKey — Ctrl/⌘+Shift+L по физической KeyL, раскладка не важна", () => {
  assert.strictEqual(
    shortcuts.isExitLayoutKey(keyEvent("KeyL", { ctrlKey: true, shiftKey: true })), true);
  assert.strictEqual(
    shortcuts.isExitLayoutKey(keyEvent("KeyL", { metaKey: true, shiftKey: true })), true);
  assert.strictEqual(
    shortcuts.isExitLayoutKey(keyEvent("KeyL", { ctrlKey: true, shiftKey: true, key: "Д" })),
    true,
    "раскладка не должна влиять: код физической клавиши KeyL"
  );

  assert.strictEqual(shortcuts.isExitLayoutKey(keyEvent("KeyL", { ctrlKey: true })), false);
  assert.strictEqual(shortcuts.isExitLayoutKey(keyEvent("KeyL", { metaKey: true })), false);
  assert.strictEqual(shortcuts.isExitLayoutKey(keyEvent("KeyL", { shiftKey: true })), false);
  assert.strictEqual(shortcuts.isExitLayoutKey(keyEvent("KeyL")), false);
  assert.strictEqual(
    shortcuts.isExitLayoutKey(keyEvent("KeyK", { ctrlKey: true, shiftKey: true })), false);
  assert.strictEqual(
    shortcuts.isExitLayoutKey(keyEvent("KeyL", { ctrlKey: true, shiftKey: true, altKey: true })),
    false
  );
  assert.strictEqual(shortcuts.isExitLayoutKey(null), false);

  // В общую карту клавиш сочетание не входит: обычный L и модификаторы — null.
  assert.strictEqual(shortcuts.match(keyEvent("KeyL")), null);
  assert.strictEqual(shortcuts.match(keyEvent("KeyL", { ctrlKey: true, shiftKey: true })), null);
  assert.strictEqual(shortcuts.match(keyEvent("KeyL", { metaKey: true, shiftKey: true })), null);

  // Строка подсказки — в группе «Вид и навигация».
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const groupStart = html.indexOf('id="shortcuts-view"');
  const viewGroup = html.slice(groupStart, html.indexOf("</section>", groupStart));
  assert.ok(viewGroup.indexOf("Выйти из своей компоновки в «Пульт» (когда она активна)") !== -1,
    "в группе «Вид и навигация» нет строки выхода из своей компоновки");
  assert.ok(viewGroup.indexOf(">Ctrl</kbd>") !== -1 && viewGroup.indexOf(">⌘</kbd>") !== -1 &&
    viewGroup.indexOf(">Shift</kbd>") !== -1 && viewGroup.indexOf(">L</kbd>") !== -1,
    "в строке выхода нет подписи Ctrl/⌘+Shift+L");
});

test("3.23.2: выход по Ctrl/⌘+Shift+L — capture-слушатель, только при активной своей компоновке", () => {
  store.resetAll();
  resetCalls();
  const previousLoader = MR.layoutLoader;
  let active = false;
  let exits = 0;
  MR.layoutLoader = {
    isCustomActive: () => active,
    exitToDefault: () => {
      exits += 1;
      active = false;
      return true;
    },
  };
  shortcuts.init();
  const capture = documentListeners.keydown[1];
  assert.strictEqual(typeof capture, "function", "нет отдельного capture-слушателя выхода");
  assert.strictEqual(documentListeners.keydown.length, 2);
  assert.strictEqual(documentListenerCapture.keydown[0], false, "bubble-обработчик должен остаться bubble");
  assert.strictEqual(documentListenerCapture.keydown[1], true, "выход должен слушаться в capture-фазе");

  // Не своя компоновка: ничего не перехватываем и не выходим.
  const inactive = keyEvent("KeyL", { ctrlKey: true, shiftKey: true });
  capture(inactive);
  assert.strictEqual(inactive.defaultPrevented, false);
  assert.strictEqual(inactive.propagationStopped, undefined);
  assert.strictEqual(exits, 0);
  assert.strictEqual(shortcuts.match(inactive), null, "Ctrl+Shift+L не должен быть в общей карте");

  // Своя компоновка: выход срабатывает даже в поле ввода и при открытой модалке.
  active = true;
  modalOpen = true;
  const inInput = keyEvent("KeyL", {
    ctrlKey: true,
    shiftKey: true,
    key: "Д",
    target: { tagName: "INPUT" },
  });
  capture(inInput);
  modalOpen = false;
  assert.strictEqual(exits, 1, "выход не сработал в поле ввода/при оверлее");
  assert.strictEqual(inInput.defaultPrevented, true);
  assert.strictEqual(inInput.propagationStopped, true);

  // Повтор игнорируется.
  active = true;
  capture(keyEvent("KeyL", { ctrlKey: true, shiftKey: true, repeat: true }));
  assert.strictEqual(exits, 1);

  // Meta-вариант (macOS) работает так же.
  active = true;
  const metaEvent = keyEvent("KeyL", { metaKey: true, shiftKey: true });
  capture(metaEvent);
  assert.strictEqual(exits, 2);
  assert.strictEqual(metaEvent.defaultPrevented, true);

  // Без Shift/модификаторов выход не перехватывается.
  active = true;
  const plain = keyEvent("KeyL");
  capture(plain);
  const shiftOnly = keyEvent("KeyL", { shiftKey: true });
  capture(shiftOnly);
  assert.strictEqual(exits, 2);
  assert.strictEqual(plain.defaultPrevented, false);
  assert.strictEqual(shiftOnly.defaultPrevented, false);

  shortcuts.dispose();
  assert.strictEqual((documentListeners.keydown || []).length, 0,
    "dispose должен снять оба keydown-слушателя");
  MR.layoutLoader = previousLoader;
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
