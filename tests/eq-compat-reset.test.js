/**
 * tests/eq-compat-reset.test.js — кнопка сброса режима совместимости в EQ (без браузера).
 * Запуск: node tests/eq-compat-reset.test.js
 *
 * Проверяется (B21): кнопка #eq-compat-reset скрыта при compatMode:false,
 * видна при true; клик по команде eq:compat-reset вызывает store.setCompatMode(false)
 * ровно один раз и показывает info-тост; вне compat-режима команда ничего не делает.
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

/* Минимальный DOM-узел: слушатели, hidden, dataset, appendChild. */
class FakeNode {
  constructor(tag) {
    this.tagName = String(tag || "").toUpperCase();
    this.id = "";
    this.className = "";
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.style = { setProperty() {} };
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this._text = "";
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
}

/* dom.el через FakeNode: props обрабатываются как в utils.el. */
function fakeEl(tag, props) {
  const node = new FakeNode(tag);
  const options = props || {};
  Object.keys(options).forEach(function (key) {
    const value = options[key];
    if (value === undefined || value === null || value === false) return;
    if (key === "class" || key === "className") {
      node.className = value;
    } else if (key === "text") {
      node.textContent = value;
    } else if (key === "dataset") {
      Object.assign(node.dataset, value);
    } else if (key === "attrs") {
      Object.keys(value).forEach(function (attr) {
        node.setAttribute(attr, String(value[attr]));
      });
    } else if (key.slice(0, 2) === "on" && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key in node) {
      node[key] = value;
    } else {
      node.setAttribute(key, String(value));
    }
  });
  for (let i = 2; i < arguments.length; i += 1) {
    const child = arguments[i];
    if (child === undefined || child === null || child === false) continue;
    if (child instanceof FakeNode) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
  return node;
}

const document = {
  createElement: (tag) => new FakeNode(tag),
  createTextNode: (text) => {
    const node = new FakeNode("#text");
    node.textContent = String(text);
    return node;
  },
};
global.document = document;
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
store.resetAll();

/* Элементы EQ, которых касается модуль. */
const nodes = {
  "#eq-presets": new FakeNode("div"),
  "#eq-controls": new FakeNode("div"),
  "#eq-hint": new FakeNode("p"),
  "#eq-save-row": new FakeNode("div"),
  "#eq-preset-name": new FakeNode("input"),
  "#eq-preset-error": new FakeNode("p"),
  "#eq-save-preset": new FakeNode("button"),
  "#eq-preamp": new FakeNode("input"),
  "#eq-preamp-value": new FakeNode("output"),
  "#eq-compat-reset": new FakeNode("button"),
  "#pult-eq-compat-reset": new FakeNode("button"),
};

MR.dom = {
  $: (selector) => nodes[selector] || null,
  $$: () => [],
  el: fakeEl,
  setText() {},
  setHidden() {},
  toggleClass() {},
};

/* Стор-шпион поверх настоящего стора: считает вызовы setCompatMode. */
let compatCalls = [];
const realSetCompatMode = store.setCompatMode;
store.setCompatMode = function (enabled) {
  compatCalls.push(Boolean(enabled));
  return realSetCompatMode.call(store, enabled);
};

let toasts = [];
MR.toast = {
  info: (message) => { toasts.push({ type: "info", message: message }); },
  success: () => {},
  error: () => {},
  warning: () => {},
};

MR.commands = {
  handlers: {},
  register(name, handler) { this.handlers[name] = handler; },
  registerMany(map) {
    Object.keys(map).forEach((name) => { this.handlers[name] = map[name]; });
  },
  run(name, payload) {
    if (typeof this.handlers[name] !== "function") return false;
    this.handlers[name](payload || {});
    return true;
  },
};

require(path.join(root, "js/ui/equalizer.js"));
MR.eqUI.init();

const compatButton = nodes["#eq-compat-reset"];
const pultCompatButton = nodes["#pult-eq-compat-reset"];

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

console.log("\nEQ compat reset");

test("кнопки скрыты при compatMode:false и видны при true", () => {
  store.setCompatMode(false);
  MR.eqUI.update();
  assert.strictEqual(compatButton.hidden, true, "скрыта вне compat-режима");
  assert.strictEqual(pultCompatButton.hidden, true, "пультовая скрыта вне compat-режима");

  store.setCompatMode(true);
  MR.eqUI.update();
  assert.strictEqual(compatButton.hidden, false, "видна в compat-режиме");
  assert.strictEqual(pultCompatButton.hidden, false, "пультовая видна в compat-режиме");
});

test("клик зовёт store.setCompatMode(false) один раз и показывает info-тост", () => {
  toasts = [];
  store.setCompatMode(true);
  compatCalls = [];

  assert.strictEqual(MR.commands.run("eq:compat-reset"), true);
  assert.deepStrictEqual(compatCalls, [false]);
  assert.strictEqual(store.state.ui.compatMode, false);
  assert.strictEqual(toasts.length, 1);
  assert.strictEqual(toasts[0].type, "info");
  assert.ok(/сброшен/i.test(toasts[0].message), "текст про сброс: " + toasts[0].message);
  assert.ok(/пересобран/i.test(toasts[0].message), "текст про пересборку графа");

  // Кнопки скрываются после сброса (update() по событию ui).
  MR.eqUI.update();
  assert.strictEqual(compatButton.hidden, true);
  assert.strictEqual(pultCompatButton.hidden, true);
});

test("вне compat-режима команда ничего не делает (без тоста и вызова)", () => {
  toasts = [];
  store.setCompatMode(false);
  compatCalls = [];

  assert.strictEqual(MR.commands.run("eq:compat-reset"), true);
  assert.deepStrictEqual(compatCalls, []);
  assert.deepStrictEqual(toasts, []);
  assert.strictEqual(store.state.ui.compatMode, false);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
