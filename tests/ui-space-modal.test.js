/**
 * tests/ui-space-modal.test.js — T7 (Space плеера) и T8 (фокус модалок) без браузера.
 * Запуск: node tests/ui-space-modal.test.js
 *
 * T7 (ui/player.js): Space согласован с ui/shortcuts.js — модификаторы
 * (Ctrl/Alt/Meta), IME (isComposing / keyCode 229), уже обработанное событие
 * (defaultPrevented) и удержание не вызывают audio.toggle() и не блокируют
 * системное действие; обычный Space на кнопке (и role="button") активирует
 * только кнопку, на обычном элементе — один раз переключает эфир.
 *
 * T8 (ui/modal.js): отложенный initial.focus() исполняется, только если это
 * всё ещё то же открытие верхнего окна: «открыли A и B — фокус в B», «открыли
 * A и B, B закрыли до кадра — фокус в A», «A закрыли и открыли заново с другим
 * начальным полем — фокус в новом поле»; Tab/Shift+Tab и возврат фокуса после
 * Esc не ломаются.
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
   Минимальный DOM: узел-заглушка со слушателями, focus, closest, focusable.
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
    this.classList = {
      add() {},
      remove() {},
      toggle() {},
    };
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this._text = "";
    this.focusCalls = 0;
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

  appendChild(child) {
    if (!child) return child;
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

  focus() {
    this.focusCalls += 1;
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

  closest() {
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

  /* Окно «видимо», пока не hidden — так работает getFocusable в modal.js. */
  getClientRects() {
    return this.hidden ? [] : [{}];
  }

  /* Фокусируемые элементы окна: кнопки и поля без disabled. */
  querySelectorAll(selector) {
    if (selector.indexOf("button:not([disabled])") !== -1) {
      return this.children.filter((child) => (
        (child.tagName === "BUTTON" || child.tagName === "INPUT") && !child.disabled
      ));
    }
    return [];
  }
}

/* Заглушка requestAnimationFrame: кадры исполняются вручную, по одному тесту. */
let pendingFrames = [];
let frameSeq = 0;
global.requestAnimationFrame = function (callback) {
  frameSeq += 1;
  pendingFrames.push(callback);
  return frameSeq;
};

function runFrame() {
  const frames = pendingFrames;
  pendingFrames = [];
  frames.forEach((callback) => callback());
  return frames.length;
}

const body = new FakeNode("body");

const fakeDocument = {
  body: body,
  activeElement: null,
  listeners: {},
  createElement: (tag) => new FakeNode(tag),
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
  querySelector(selector) {
    return this.bySelector(selector);
  },
  bySelector(selector) {
    if (selector === "#modal-settings") return modalSettings;
    if (selector === "#modal-confirm") return modalConfirm;
    if (selector === "#confirm-ok") return confirmNodes.okButton;
    if (selector === "#confirm-cancel") return confirmNodes.cancelButton;
    if (selector === "#settings-field-a") return settingsFieldA;
    if (selector === "#settings-field-b") return settingsFieldB;
    return null;
  },
};
global.document = fakeDocument;

/* Элементы разметки, которых касаются модули. */
const modalSettings = new FakeNode("div");
modalSettings.setAttribute("id", "modal-settings");
modalSettings.hidden = true;
const modalConfirm = new FakeNode("div");
modalConfirm.setAttribute("id", "modal-confirm");
modalConfirm.hidden = true;
const playerCard = new FakeNode("div");
playerCard.className = "player-card";
body.appendChild(modalSettings);
body.appendChild(modalConfirm);
body.appendChild(playerCard);

const confirmNodes = {
  okButton: new FakeNode("button"),
  cancelButton: new FakeNode("button"),
};
confirmNodes.okButton.setAttribute("id", "confirm-ok");
confirmNodes.cancelButton.setAttribute("id", "confirm-cancel");
[confirmNodes.okButton, confirmNodes.cancelButton].forEach((node) => {
  modalConfirm.appendChild(node);
});

const settingsFieldA = new FakeNode("button");
settingsFieldA.setAttribute("id", "settings-field-a");
modalSettings.appendChild(settingsFieldA);
const settingsFieldB = new FakeNode("button");
settingsFieldB.setAttribute("id", "settings-field-b");
modalSettings.appendChild(settingsFieldB);

/* --------------------------------------------------------------------------
   Загрузка модулей: core, затем ui/player.js, ui/shortcuts.js и ui/modal.js.
   -------------------------------------------------------------------------- */

global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};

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

/* --- T7: плеер. dom.$ отдаёт только элементы плеера; audio — шпион. --- */

const playerDomTargets = {
  ".player-card": playerCard,
  "#play-pause-icon": new FakeNode("span"),
};
MR.dom = {
  $: (selector, scope) => {
    if (scope) return null;
    return playerDomTargets[selector] || null;
  },
  $$: () => [],
  el: MR.utils.el,
  setText() {},
  setHidden() {},
  toggleClass() {},
};

let toggleCalls = 0;
MR.audio = {
  toggle() { toggleCalls += 1; },
  next() {},
  prev() {},
  stop() {},
};
MR.toast = { info() {}, success() {} };
MR.commands = {
  handlers: {},
  register(name, handler) { this.handlers[name] = handler; },
  registerMany(map) {
    Object.keys(map).forEach((name) => { this.handlers[name] = map[name]; });
  },
};

require(path.join(root, "js/ui/player.js"));
MR.playerUI.init();

/* Слушатель keydown документа: плеер регистрируется первым, модалки вторым. */
function dispatchKeydown(event) {
  fakeDocument.dispatch("keydown", event);
  return event;
}

function spaceEvent(extra) {
  return Object.assign({
    type: "keydown",
    code: "Space",
    key: " ",
    keyCode: 32,
    target: { tagName: "BODY" },
    repeat: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  }, extra || {});
}

/* --- T8: модалки. Отдельная заглушка dom: глобальные id и скоуп окна. --- */

MR.dom = {
  $: (selector) => fakeDocument.bySelector(selector),
  $$: (selector, scope) => (scope ? scope.querySelectorAll(selector) : []),
  el: MR.utils.el,
  on(target, type, handler) {
    if (!target) return function () {};
    target.addEventListener(type, handler);
    return function off() { target.removeEventListener(type, handler); };
  },
  setText() {},
};

MR.commands.register("shortcuts:open", function () {});
require(path.join(root, "js/ui/modal.js"));
require(path.join(root, "js/ui/shortcuts.js"));

/* -------------------------------------------------------------------------- */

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

function closeAllModals() {
  MR.modal.closeAll();
  runFrame();
  fakeDocument.activeElement = null;
}

console.log("\nUI: Space плеера (T7) и фокус модалок (T8)");

/* ------------------------------- T7 -------------------------------------- */

test("T7: обычный Space на BODY переключает эфир один раз и не прокручивает страницу", () => {
  toggleCalls = 0;
  const event = dispatchKeydown(spaceEvent());
  assert.strictEqual(event.defaultPrevented, true, "страница не прокручивается");
  assert.strictEqual(toggleCalls, 1);
  dispatchKeydown(spaceEvent({ repeat: true }));
  assert.strictEqual(toggleCalls, 1, "удержание не повторяет toggle");
});

test("T7: Ctrl/Alt/Meta+Space не переключают эфир и не блокируют системное действие", () => {
  toggleCalls = 0;
  [
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { ctrlKey: true, shiftKey: true },
    { altKey: true, shiftKey: true },
    { metaKey: true, altKey: true },
  ].forEach((extra) => {
    const event = dispatchKeydown(spaceEvent(extra));
    assert.strictEqual(event.defaultPrevented, false,
      "системное действие не блокируется: " + JSON.stringify(extra));
    assert.strictEqual(toggleCalls, 0);
  });
});

test("T7: IME-ввод (isComposing / keyCode 229) не переключает эфир", () => {
  toggleCalls = 0;
  const composing = dispatchKeydown(spaceEvent({ isComposing: true }));
  assert.strictEqual(composing.defaultPrevented, false);
  const keyCode229 = dispatchKeydown(spaceEvent({ keyCode: 229 }));
  assert.strictEqual(keyCode229.defaultPrevented, false);
  assert.strictEqual(toggleCalls, 0);
});

test("T7: уже обработанное событие (defaultPrevented) не дублирует toggle", () => {
  toggleCalls = 0;
  const event = dispatchKeydown(spaceEvent({ defaultPrevented: true }));
  assert.strictEqual(toggleCalls, 0, "второй обработчик не дублирует действие");
  assert.strictEqual(event.defaultPrevented, true);
});

test("T7: Space на кнопке активирует только кнопку (не toggle плеера)", () => {
  toggleCalls = 0;
  const button = new FakeNode("button");
  let clicks = 0;
  button.addEventListener("click", function () { clicks += 1; });

  const event = dispatchKeydown(spaceEvent({ target: button }));
  assert.strictEqual(event.defaultPrevented, false, "плеер не блокирует нажатие кнопки");
  assert.strictEqual(toggleCalls, 0, "плеер не перехватывает Space на кнопке");

  // Браузер сам активирует кнопку по Space — в тесте это событие click.
  button.dispatch("click");
  assert.strictEqual(clicks, 1, "кнопка получила своё нажатие");
  assert.strictEqual(toggleCalls, 0);
});

test("T7: Space на role=\"button\" тоже не перехватывается плеером", () => {
  toggleCalls = 0;
  const custom = new FakeNode("span");
  custom.setAttribute("role", "button");
  const event = dispatchKeydown(spaceEvent({ target: custom }));
  assert.strictEqual(event.defaultPrevented, false);
  assert.strictEqual(toggleCalls, 0);
});

test("T7: Space в полях ввода не трогается плеером", () => {
  toggleCalls = 0;
  [{ tagName: "INPUT" }, { tagName: "TEXTAREA" }, { tagName: "SELECT" }]
    .forEach((target) => {
      const event = dispatchKeydown(spaceEvent({ target: target }));
      assert.strictEqual(event.defaultPrevented, false);
    });
  assert.strictEqual(toggleCalls, 0);
});

test("T7: согласованность с ui/shortcuts.js — Space там не занят, модификаторы не перехватываются", () => {
  const shortcuts = MR.shortcuts;
  assert.strictEqual(shortcuts.match(spaceEvent()), null, "shortcuts не знает Space");
  assert.strictEqual(shortcuts.match(spaceEvent({ ctrlKey: true })), null);
  assert.strictEqual(shortcuts.match(spaceEvent({ altKey: true })), null);
  assert.strictEqual(shortcuts.match(spaceEvent({ metaKey: true })), null);
});

/* ------------------------------- T8 -------------------------------------- */

test("T8: открытие модалки ставит фокус в отложенный кадр", () => {
  closeAllModals();
  settingsFieldA.focusCalls = 0;
  MR.modal.open("#modal-settings", { initialFocus: "#settings-field-a" });
  assert.strictEqual(settingsFieldA.focusCalls, 0, "фокус ещё не поставлен до кадра");
  runFrame();
  assert.strictEqual(settingsFieldA.focusCalls, 1);
  MR.modal.close("#modal-settings");
  runFrame();
});

test("T8: открыли A и B до кадра — фокус получает только верхняя B", () => {
  closeAllModals();
  settingsFieldA.focusCalls = 0;
  confirmNodes.cancelButton.focusCalls = 0;
  MR.modal.open("#modal-settings", { initialFocus: "#settings-field-a" });
  MR.modal.confirm({ title: "Б", message: "верхнее окно" });
  runFrame();
  assert.strictEqual(settingsFieldA.focusCalls, 0, "A не забирает фокус у верхнего B");
  assert.strictEqual(confirmNodes.cancelButton.focusCalls, 1, "фокус в верхнем окне B");
  MR.modal.close("#modal-confirm");
  runFrame();
  assert.strictEqual(settingsFieldA.focusCalls, 0, "и после закрытия B план A уже не исполняется");
  MR.modal.close("#modal-settings");
  runFrame();
});

test("T8: открыли A и B, B закрыли до кадра — фокус остаётся в A", () => {
  closeAllModals();
  settingsFieldA.focusCalls = 0;
  MR.modal.open("#modal-settings", { initialFocus: "#settings-field-a" });
  MR.modal.confirm({ title: "Б", message: "закрываем до кадра" });
  MR.modal.close("#modal-confirm");
  runFrame();
  assert.strictEqual(settingsFieldA.focusCalls, 1, "устаревшего плана B нет — фокус в A");
  MR.modal.close("#modal-settings");
  runFrame();
});

test("T8: A закрыли и открыли заново с другим начальным полем — фокус в новом поле", () => {
  closeAllModals();
  settingsFieldA.focusCalls = 0;
  settingsFieldB.focusCalls = 0;
  MR.modal.open("#modal-settings", { initialFocus: "#settings-field-a" });
  MR.modal.close("#modal-settings"); // до кадра — то же окно, но новое поколение
  MR.modal.open("#modal-settings", { initialFocus: "#settings-field-b" });
  runFrame();
  assert.strictEqual(settingsFieldA.focusCalls, 0, "старый план не переигрывается");
  assert.strictEqual(settingsFieldB.focusCalls, 1, "фокус в новом начальном поле");
  MR.modal.close("#modal-settings");
  runFrame();
});

test("T8: Esc закрывает верхнюю модалку и возвращает фокус на элемент под окном", () => {
  closeAllModals();
  const trigger = new FakeNode("button");
  fakeDocument.activeElement = trigger;

  MR.modal.open("#modal-settings", { initialFocus: "#settings-field-a" });
  runFrame();
  assert.strictEqual(settingsFieldA.focusCalls, 1);

  dispatchKeydown({
    type: "keydown",
    key: "Escape",
    target: { tagName: "BODY" },
    preventDefault() { this.defaultPrevented = true; },
  });
  runFrame();

  assert.strictEqual(modalSettings.hidden, true, "окно закрылось по Esc");
  assert.strictEqual(trigger.focusCalls, 1, "фокус вернулся на вызвавший элемент");
});

test("T8: Tab и Shift+Tab ходят по кругу внутри окна", () => {
  closeAllModals();
  MR.modal.open("#modal-settings", { initialFocus: "#settings-field-a" });
  runFrame(); // фокус в settingsFieldA (первый фокусируемый)

  function tabEvent(shiftKey) {
    return {
      type: "keydown",
      key: "Tab",
      shiftKey: Boolean(shiftKey),
      target: { tagName: "BODY" },
      preventDefault() { this.defaultPrevented = true; },
    };
  }

  // Shift+Tab с первого элемента → последний (settingsFieldB).
  settingsFieldB.focusCalls = 0;
  const back = dispatchKeydown(tabEvent(true));
  assert.strictEqual(back.defaultPrevented, true);
  assert.strictEqual(settingsFieldB.focusCalls, 1, "Shift+Tab ведёт в последний элемент");

  // Tab с последнего элемента → первый (settingsFieldA).
  settingsFieldA.focusCalls = 0;
  const forward = dispatchKeydown(tabEvent(false));
  assert.strictEqual(forward.defaultPrevented, true);
  assert.strictEqual(settingsFieldA.focusCalls, 1, "Tab с последнего ведёт в первый");

  MR.modal.close("#modal-settings");
  runFrame();
});

test("T8: Tab обрабатывает только верхняя модалка в стеке", () => {
  closeAllModals();
  settingsFieldA.focusCalls = 0;
  confirmNodes.cancelButton.focusCalls = 0;

  MR.modal.open("#modal-settings", { initialFocus: "#settings-field-a" });
  MR.modal.confirm({ title: "Б", message: "верхнее окно" });
  runFrame(); // фокус в cancelButton (верхнее окно)

  settingsFieldA.focusCalls = 0;
  confirmNodes.cancelButton.focusCalls = 0;
  dispatchKeydown(tabEventForStack());
  assert.strictEqual(settingsFieldA.focusCalls, 0, "нижняя модалка Tab не ловит");
  // В верхнем окне фокус стоит на последнем фокусируемом (cancelButton):
  // Tab ведёт в первый элемент — okButton.
  assert.strictEqual(confirmNodes.okButton.focusCalls, 1, "верхняя модалка обрабатывает Tab");

  MR.modal.close("#modal-confirm");
  MR.modal.close("#modal-settings");
  runFrame();
});

function tabEventForStack() {
  return {
    type: "keydown",
    key: "Tab",
    shiftKey: false,
    target: { tagName: "BODY" },
    preventDefault() { this.defaultPrevented = true; },
  };
}

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
