/**
 * tests/ui-drawer-inert.test.js — мобильный drawer ui/nav.js без браузера.
 * Запуск: node tests/ui-drawer-inert.test.js
 *
 * Проверяется на DOM-заглушках (FakeNode, ручная доставка событий):
 *  1. открытие drawer ставит inert на #main, закрытие снимает;
 *  2. focus-trap: Tab/Shift+Tab не выводят за пределы открытого drawer;
 *  3. Esc закрывает drawer и снимает inert, фокус возвращается на переключатель;
 *  4. fallback без inert: aria-hidden на контенте + перехват focusin возвращает
 *     фокус в drawer;
 *  5. десктопное меню (drawer закрыт) не блокирует контент;
 *  6. прежние контракты: клик по пункту закрывает drawer, клик вне закрывает,
 *     галочки aria-checked синхронизируются со store.
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера (как в shortcuts.test.js) --- */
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

/* --- FakeNode: минимальное DOM-дерево --- */

class ClassList {
  constructor() { this.set = new Set(); }
  add(name) { this.set.add(String(name)); }
  remove(name) { this.set.delete(String(name)); }
  toggle(name, force) {
    name = String(name);
    const has = this.set.has(name);
    const next = force === undefined ? !has : Boolean(force);
    if (next) this.set.add(name); else this.set.delete(name);
    return next;
  }
  contains(name) { return this.set.has(String(name)); }
}

function parseSelector(selector) {
  return String(selector).split(",").map(function (part) {
    const tokens = [];
    let match;
    const classRe = /\.([A-Za-z0-9_-]+)/g;
    const attrRe = /\[([A-Za-z-]+)(?:(~?=)"([^"]*)")?\]/g;
    while ((match = classRe.exec(part))) tokens.push({ type: "class", name: match[1] });
    while ((match = attrRe.exec(part))) {
      tokens.push({ type: "attr", name: match[1], op: match[2], value: match[3] });
    }
    return tokens;
  });
}

function matchesTokens(node, tokens) {
  return tokens.every(function (token) {
    if (token.type === "class") return node.classList.contains(token.name);
    const value = node.getAttribute(token.name);
    if (value === null) return false;
    if (!token.op) return true;
    if (token.op === "=") return value === token.value;
    if (token.op === "^=") return value.indexOf(token.value) === 0;
    return false;
  });
}

class FakeNode {
  constructor(tagName) {
    this.tagName = String(tagName || "div").toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.classList = new ClassList();
    this.attrs = {};
    this.dataset = {};
    this.disabled = false;
    this.inert = false;
    this.textContent = "";
    this._listeners = {};
  }

  appendChild(node) {
    node.parentNode = this;
    this.children.push(node);
    return node;
  }

  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }

  matches(selector) {
    return parseSelector(selector).some((tokens) => matchesTokens(this, tokens));
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) {
    const found = [];
    (function walk(node) {
      node.children.forEach((child) => {
        if (child.matches(selector)) found.push(child);
        walk(child);
      });
    })(this);
    return found;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  removeAttribute(name) { delete this.attrs[name]; }

  addEventListener(type, handler) {
    (this._listeners[type] = this._listeners[type] || []).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this._listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  }

  focus() { setActive(this); }
}

/* Глобальный фокус + доставка focusin на document (как в браузере). */
let activeNode = null;
let currentDocument = null;

function setActive(node) {
  if (node && node.disabled) return;
  activeNode = node || null;
  const handlers = currentDocument ? currentDocument._docListeners.focusin || [] : [];
  handlers.slice().forEach((handler) => handler({ type: "focusin", target: activeNode }));
}

function createDocument(nodes) {
  const listeners = {};
  return {
    _docListeners: listeners,
    body: nodes.body,
    addEventListener(type, handler) {
      (listeners[type] = listeners[type] || []).push(handler);
    },
    removeEventListener(type, handler) {
      const list = listeners[type] || [];
      const index = list.indexOf(handler);
      if (index !== -1) list.splice(index, 1);
    },
    getElementById(id) { return id === "main" ? nodes.main : null; },
    querySelector(selector) {
      if (selector === ".content-grid") return null;
      if (typeof selector === "string" && selector.charAt(0) === "#") {
        return nodes.byId[selector.slice(1)] || null;
      }
      return null;
    },
    get activeElement() { return activeNode; },
  };
}

function makeEvent(type, target, extra) {
  const event = Object.assign(
    {
      type,
      target,
      key: "",
      shiftKey: false,
      defaultPrevented: false,
    },
    extra || {}
  );
  event.preventDefault = function () { event.defaultPrevented = true; };
  return event;
}

/** Доставка события с всплытием: узел → предки → document. */
function fire(node, type, event) {
  let current = node;
  while (current) {
    (current._listeners[type] || []).slice().forEach((handler) => handler(event));
    current = current.parentNode;
  }
  (currentDocument._docListeners[type] || []).slice().forEach((handler) => handler(event));
}

/* --- Загрузка приложения (как в index.html, только нужные файлы) --- */
const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/ui/nav.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();

/* --- Сборка окружения: свежие узлы на каждый тест --- */

function makeNavGroup(commands) {
  const group = new FakeNode("div");
  group.classList.add("nav-group");
  const btn = new FakeNode("button");
  btn.classList.add("nav-btn");
  btn.textContent = "Меню";
  const menu = new FakeNode("div");
  menu.classList.add("nav-menu");
  const items = commands.map(function (command) {
    const item = new FakeNode("button");
    item.classList.add("nav-item");
    item.dataset.command = command;
    item.setAttribute("data-command", command);
    menu.appendChild(item);
    return item;
  });
  group.appendChild(btn);
  group.appendChild(menu);
  return { group, btn, items };
}

function buildEnv(options) {
  const useInert = !(options && options.inert === false);

  MR.store.resetAll();

  const body = new FakeNode("body");
  const header = new FakeNode("header");
  header.classList.add("app-header");
  const nav = new FakeNode("nav");
  nav.classList.add("main-nav");
  const toggle = new FakeNode("button");
  toggle.classList.add("nav-toggle");
  const main = new FakeNode("main");
  main.classList.add("app-container");

  const groupA = makeNavGroup(["view:stations", "view:favorites", "station:add"]);
  const groupB = makeNavGroup(["ui:toggle-bg", "ui:mode", "ui:perf-mode"]);
  header.appendChild(nav);
  header.appendChild(toggle);
  nav.appendChild(groupA.group);
  nav.appendChild(groupB.group);
  body.appendChild(header);
  body.appendChild(main);

  const mainBtn = new FakeNode("button");
  mainBtn.classList.add("btn");
  main.appendChild(mainBtn);

  // «Старый браузер без inert»: у заглушки нет свойства.
  if (!useInert) delete main.inert;

  const nodes = {
    body, header, nav, toggle, main, mainBtn, groupA, groupB,
    byId: {
      "app-header": header,
      "main-nav": nav,
      "nav-toggle": toggle,
      "main": main,
    },
  };

  activeNode = null;
  currentDocument = createDocument(nodes);
  global.document = currentDocument;
  global.matchMedia = function () {
    return { addEventListener() {}, addListener() {} };
  };

  MR.navUI.init();
  return nodes;
}

function openDrawer(nodes) {
  fire(nodes.toggle, "click", makeEvent("click", nodes.toggle));
}

/* --- Тесты --- */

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

console.log("\nUI drawer: inert и focus-trap");

test("открытие drawer ставит inert на #main, закрытие снимает", () => {
  const nodes = buildEnv();
  assert.strictEqual(nodes.main.inert, false);

  openDrawer(nodes);
  assert.strictEqual(nodes.header.classList.contains("is-nav-open"), true);
  assert.strictEqual(nodes.toggle.getAttribute("aria-expanded"), "true");
  assert.strictEqual(nodes.main.inert, true);
  assert.strictEqual(MR.navUI.isContentInert(), true);
  assert.strictEqual(nodes.main.getAttribute("aria-hidden"), null);
  assert.strictEqual(activeNode, nodes.groupA.btn); // фокус ушёл в drawer
  assert.ok((currentDocument._docListeners.focusin || []).length > 0);

  openDrawer(nodes); // повторный клик закрывает
  assert.strictEqual(nodes.header.classList.contains("is-nav-open"), false);
  assert.strictEqual(nodes.toggle.getAttribute("aria-expanded"), "false");
  assert.strictEqual(nodes.toggle.getAttribute("aria-label"), "Открыть меню");
  assert.strictEqual(nodes.main.inert, false);
  assert.strictEqual(MR.navUI.isContentInert(), false);
  assert.strictEqual(nodes.main.getAttribute("aria-hidden"), null);
  assert.strictEqual((currentDocument._docListeners.focusin || []).length, 0);
  assert.strictEqual(MR.navUI.isFallbackActive(), false);
});

test("focus-trap: Tab и Shift+Tab не выводят за пределы открытого drawer", () => {
  const nodes = buildEnv();
  openDrawer(nodes);

  // Открываем первую группу и уходим стрелкой в её пункты.
  fire(nodes.groupA.btn, "click", makeEvent("click", nodes.groupA.btn));
  fire(nodes.groupA.btn, "keydown", makeEvent("keydown", nodes.groupA.btn, { key: "ArrowDown" }));
  assert.strictEqual(activeNode, nodes.groupA.items[0]);

  // Tab по последнему пункту открытой группы → кнопка следующей группы.
  fire(nodes.groupA.items[2], "keydown", makeEvent("keydown", nodes.groupA.items[2], { key: "Tab" }));
  assert.strictEqual(activeNode, nodes.groupB.btn);

  // Tab на последнем элементе drawer → первый (цикл).
  fire(nodes.groupB.btn, "keydown", makeEvent("keydown", nodes.groupB.btn, { key: "Tab" }));
  assert.strictEqual(activeNode, nodes.groupA.btn);

  // Shift+Tab на первом элементе → последний.
  fire(nodes.groupA.btn, "keydown", makeEvent("keydown", nodes.groupA.btn, { key: "Tab", shiftKey: true }));
  assert.strictEqual(activeNode, nodes.groupB.btn);

  // Фокус, ушедший в контент (клик мимо), возвращён в drawer; клавиша Tab
  // из контента в trap не попадает, но это недостижимо в браузере: inert
  // не даёт контенту фокус, а fallback сразу возвращает его focusin-перехватом.

  // При закрытом drawer Tab в меню не перехватывается.
  MR.navUI.closeAll();
  const desktopTab = makeEvent("keydown", nodes.groupA.btn, { key: "Tab" });
  fire(nodes.groupA.btn, "keydown", desktopTab);
  assert.strictEqual(desktopTab.defaultPrevented, false);
});

test("Esc закрывает drawer, снимает inert и возвращает фокус на переключатель", () => {
  const nodes = buildEnv();
  openDrawer(nodes);
  assert.strictEqual(nodes.main.inert, true);

  fire(nodes.body, "keydown", makeEvent("keydown", nodes.body, { key: "Escape" }));
  assert.strictEqual(nodes.header.classList.contains("is-nav-open"), false);
  assert.strictEqual(nodes.main.inert, false);
  assert.strictEqual(MR.navUI.isContentInert(), false);
  assert.strictEqual((currentDocument._docListeners.focusin || []).length, 0);
  assert.strictEqual(activeNode, nodes.toggle);
});

test("fallback без inert: aria-hidden на контенте и возврат фокуса в drawer", () => {
  const nodes = buildEnv({ inert: false });
  assert.strictEqual(MR.navUI.isFallbackActive(), false); // до открытия ещё не проверяли

  openDrawer(nodes);
  assert.strictEqual(MR.navUI.isFallbackActive(), true);
  assert.strictEqual(nodes.main.getAttribute("aria-hidden"), "true");
  assert.strictEqual(MR.navUI.isContentInert(), true);

  // Клик по контенту (фокус ушёл наружу) — перехват focusin возвращает в drawer.
  setActive(nodes.mainBtn);
  assert.notStrictEqual(activeNode, nodes.mainBtn);
  assert.ok(nodes.nav.contains(activeNode));

  // Tab и в fallback держит фокус внутри.
  const tab = makeEvent("keydown", nodes.groupA.btn, { key: "Tab" });
  fire(nodes.groupA.btn, "keydown", tab);
  assert.strictEqual(tab.defaultPrevented, true);
  assert.strictEqual(activeNode, nodes.groupB.btn);

  // Закрытие снимает aria-hidden.
  MR.navUI.closeAll();
  assert.strictEqual(nodes.main.getAttribute("aria-hidden"), null);
  assert.strictEqual(MR.navUI.isContentInert(), false);
  assert.strictEqual((currentDocument._docListeners.focusin || []).length, 0);
});

test("десктопное меню (drawer закрыт) не блокирует основной контент", () => {
  const nodes = buildEnv();

  fire(nodes.groupA.btn, "click", makeEvent("click", nodes.groupA.btn));
  assert.strictEqual(nodes.groupA.group.classList.contains("is-open"), true);
  assert.strictEqual(nodes.main.inert, false);
  assert.strictEqual(nodes.main.getAttribute("aria-hidden"), null);
  assert.strictEqual(MR.navUI.isContentInert(), false);
  assert.strictEqual((currentDocument._docListeners.focusin || []).length, 0);

  // Tab в обычном меню закрывает группы, но фокус не зацикливает.
  fire(nodes.groupA.items[0], "keydown", makeEvent("keydown", nodes.groupA.items[0], { key: "Tab" }));
  assert.strictEqual(nodes.groupA.group.classList.contains("is-open"), false);
});

test("прежние контракты: клик по пункту и клик вне закрывают drawer, галочки работают", () => {
  const nodes = buildEnv();
  openDrawer(nodes);

  // Клик по пункту меню выполняет closeAll → drawer закрыт, inert снят.
  fire(nodes.groupA.items[1], "click", makeEvent("click", nodes.groupA.items[1]));
  assert.strictEqual(nodes.header.classList.contains("is-nav-open"), false);
  assert.strictEqual(nodes.main.inert, false);
  assert.strictEqual(activeNode, nodes.toggle);

  // Клик вне drawer закрывает его.
  openDrawer(nodes);
  assert.strictEqual(nodes.main.inert, true);
  fire(nodes.mainBtn, "click", makeEvent("click", nodes.mainBtn));
  assert.strictEqual(nodes.header.classList.contains("is-nav-open"), false);
  assert.strictEqual(nodes.main.inert, false);

  // Клик по переключателю из document-обработчика не закрывает drawer.
  openDrawer(nodes);
  fire(nodes.toggle, "click", makeEvent("click", nodes.toggle));
  assert.strictEqual(nodes.header.classList.contains("is-nav-open"), false);
  openDrawer(nodes);

  // Галочки пунктов синхронизируются со store (view/ui).
  store.setView("favorites");
  assert.strictEqual(nodes.groupA.items[0].getAttribute("aria-checked"), "false");
  assert.strictEqual(nodes.groupA.items[1].getAttribute("aria-checked"), "true");

  store.setBgEnabled(false);
  assert.strictEqual(nodes.groupB.items[0].getAttribute("aria-checked"), "false");
  store.setBgEnabled(true);
  assert.strictEqual(nodes.groupB.items[0].getAttribute("aria-checked"), "true");

  // Drawer всё ещё открыт и контент по-прежнему заморожен.
  assert.strictEqual(nodes.header.classList.contains("is-nav-open"), true);
  assert.strictEqual(nodes.main.inert, true);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
