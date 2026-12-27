/**
 * tests/newyear.test.js — сезонное новогоднее оформление (1 декабря – 15 января).
 *
 * Проверяется без браузера:
 *  1. сезонность локальной даты: 30 ноября/16 января — нет, 1 декабря/15 января — да;
 *  2. state.ui.newyear: значения по умолчанию, setNewyearPrefs, serialize, hydrate,
 *     сохранение в localStorage и валидация мусора;
 *  3. вне сезона модуль не создаёт DOM и таймеров; в сезон — снег, гирлянда и
 *     data-атрибуты для CSS, без rAF; init идемпотентен, dispose всё убирает;
 *  4. включение/выключение каждого из трёх пунктов по отдельности (store → DOM/атрибуты);
 *  5. секция настроек createSettings: только в сезон, три чекбокса, события → стор,
 *     стор → чекбоксы, снимается при окончании сезона;
 *  6. граница сезона: таймер активен только в сезон и выключает оформление 16 января;
 *  7. CSS/подключения: css/newyear.css, script после settings.js до main.js, init/dispose
 *     в main.js, интеграция в общую модалку (область «Компоновка») и отдельную
 *     сезонную вкладку «Новогоднее» «Пульта», подписка на смену сезона,
 *     prefers-reduced-motion, data-perf, приглушённые правила для console.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");

function read(relative) {
  return fs.readFileSync(path.join(root, relative), "utf8");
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

/* --------------------------------------------------------------------------
   Окружение: localStorage, подменяемые часы и FakeNode-DOM
   -------------------------------------------------------------------------- */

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

[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/backgrounds.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/core/lifecycle.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;

/* Управляемые таймеры: модуль не должен оставлять их вне сезона. */
const timers = [];
let timerSeq = 0;

global.setTimeout = function (fn, delay) {
  timerSeq += 1;
  const entry = { id: timerSeq, fn: fn, delay: delay || 0, cleared: false };
  timers.push(entry);
  return entry;
};
global.clearTimeout = function (handle) {
  if (handle && typeof handle === "object") handle.cleared = true;
};

function resetTimers() {
  timers.length = 0;
}

function liveTimers() {
  return timers.filter(function (entry) { return !entry.cleared; });
}

/* --------------------------------------------------------------------------
   FakeNode-DOM: минимальный набор для dom.el и newyear.js
   -------------------------------------------------------------------------- */

function camelToKebab(text) {
  return String(text).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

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
    const trimmed = part.trim();
    const tagMatch = /^([A-Za-z][A-Za-z0-9-]*)/.exec(trimmed);
    if (tagMatch) tokens.push({ type: "tag", value: tagMatch[1].toUpperCase() });
    let match;
    const idRe = /#([A-Za-z0-9_-]+)/g;
    const classRe = /\.([A-Za-z0-9_-]+)/g;
    while ((match = idRe.exec(part))) tokens.push({ type: "attr", name: "id", value: match[1] });
    while ((match = classRe.exec(part))) tokens.push({ type: "class", value: match[1] });
    return tokens;
  });
}

function matchesTokens(node, tokens) {
  return tokens.every(function (token) {
    if (!token) return false;
    if (token.type === "tag") return node.tagName === token.value;
    if (token.type === "class") return node.classList.contains(token.value);
    return node.getAttribute(token.name) === token.value;
  });
}

class FakeNode {
  constructor(tagName) {
    this.tagName = String(tagName || "div").toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.classList = new ClassList();
    this.attrs = {};
    this.style = { setProperty: function () {} };
    this.disabled = false;
    this.hidden = false;
    this.checked = false;
    this.value = "";
    this.title = "";
    this._text = "";
    this._listeners = {};

    Object.defineProperty(this, "textContent", {
      configurable: true,
      get: function () {
        if (this.children.length) {
          return this.children.map(function (child) { return child.textContent; }).join("");
        }
        return this._text;
      },
      set: function (value) {
        this._text = value == null ? "" : String(value);
        if (this._text === "") {
          this.children.forEach(function (child) { child.parentNode = null; });
          this.children = [];
        }
      },
    });

    const self = this;
    Object.defineProperty(this, "className", {
      configurable: true,
      get: function () { return Array.from(self.classList.set).join(" "); },
      set: function (value) {
        const names = String(value || "").trim().split(/\s+/).filter(Boolean);
        self.classList.set = new Set(names);
        self.attrs.class = names.join(" ");
      },
    });
    this.dataset = new Proxy({}, {
      get(target, prop) {
        if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop];
        return self.getAttribute("data-" + camelToKebab(String(prop)));
      },
      set(target, prop, value) {
        target[prop] = value;
        self.setAttribute("data-" + camelToKebab(String(prop)), String(value));
        return true;
      },
    });
  }
  appendChild(node) {
    if (!node) return node;
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.children.push(node);
    return node;
  }
  removeChild(node) {
    const index = this.children.indexOf(node);
    if (index !== -1) this.children.splice(index, 1);
    node.parentNode = null;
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
  querySelectorAll(selector) {
    const found = [];
    (function walk(node) {
      node.children.forEach(function (child) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      });
    })(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name === "class") {
      const names = String(value).trim().split(/\s+/).filter(Boolean);
      this.classList.set = new Set(names);
    }
  }
  removeAttribute(name) { delete this.attrs[name]; }
  addEventListener(type, handler) {
    (this._listeners[type] = this._listeners[type] || []).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this._listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  }
  dispatch(type, event) {
    const list = (this._listeners[type] || []).slice();
    event = event || {};
    event.type = type;
    event.target = event.target || this;
    event.preventDefault = event.preventDefault || function () { this.defaultPrevented = true; };
    list.forEach(function (handler) { handler(event); });
    return event;
  }
  focus() { /* noop */ }
}

const html = new FakeNode("html");
const body = new FakeNode("body");
html.appendChild(body);

global.document = {
  documentElement: html,
  body: body,
  querySelector: function (selector) { return html.querySelector(selector); },
  querySelectorAll: function (selector) { return html.querySelectorAll(selector); },
  createElement: function (tag) { return new FakeNode(tag); },
  createTextNode: function (text) {
    const node = new FakeNode("#text");
    node._text = text == null ? "" : String(text);
    return node;
  },
};
global.Node = FakeNode;

/* Модуль грузится после подмены документа и стора. */
require(path.join(root, "js/ui/newyear.js"));
const newyear = MR.newyear;

store.init();

/* --------------------------------------------------------------------------
   Вспомогательные функции
   -------------------------------------------------------------------------- */

const ROOT_ATTRS = ["data-newyear", "data-newyear-snow", "data-newyear-garland", "data-newyear-player"];

function resetEnvironment() {
  newyear.dispose();
  while (body.children.length) body.removeChild(body.children[0]);
  ROOT_ATTRS.forEach(function (name) { html.removeAttribute(name); });
  store.hydrate({});
  resetTimers();
  global.localStorage.clear();
}

function htmlAttr(name) {
  return html.getAttribute(name);
}

function initAt(date) {
  return newyear.init({ now: function () { return date; } });
}

function clockAt(initial) {
  let current = initial;
  newyear.init({ now: function () { return current; } });
  return {
    get: function () { return current; },
    set: function (next) { current = next; },
  };
}

function findById(scope, id) {
  return scope.querySelector("#" + id);
}

/* --------------------------------------------------------------------------
   1. Сезонность
   -------------------------------------------------------------------------- */

test("сезон: 30 ноября — нет, 1 декабря — да", () => {
  assert.strictEqual(newyear.isInSeason(new Date(2026, 10, 30, 23, 59, 59)), false,
    "30 ноября не должно быть сезона");
  assert.strictEqual(newyear.isInSeason(new Date(2026, 11, 1, 0, 0, 0)), true,
    "1 декабря сезон должен начинаться");
});

test("сезон: 31 декабря и 1 января активны, 15 января включительно, 16 января — нет", () => {
  assert.strictEqual(newyear.isInSeason(new Date(2026, 11, 31, 23, 59, 59)), true);
  assert.strictEqual(newyear.isInSeason(new Date(2027, 0, 1, 0, 0, 0)), true);
  assert.strictEqual(newyear.isInSeason(new Date(2027, 0, 15, 23, 59, 59)), true);
  assert.strictEqual(newyear.isInSeason(new Date(2027, 0, 16, 0, 0, 0)), false);
});

test("сезон: принимает timestamp и не падает на мусоре", () => {
  assert.strictEqual(newyear.isInSeason(new Date(2026, 11, 10, 12).getTime()), true);
  assert.strictEqual(newyear.isInSeason(null), false);
  assert.strictEqual(newyear.isInSeason("2026-12-10"), false);
  assert.strictEqual(newyear.isInSeason(new Date(NaN)), false);
});

test("сезон: isInSeason() без аргумента использует инъекцию now", () => {
  resetEnvironment();
  let clock = new Date(2026, 11, 1, 10);
  newyear.init({ now: function () { return clock; } });
  assert.strictEqual(newyear.isInSeason(), true, "декабрь по часам модуля");
  clock = new Date(2027, 0, 16, 0);
  assert.strictEqual(newyear.isInSeason(), false, "после 15 января по часам модуля");
  newyear.dispose();
});

/* --------------------------------------------------------------------------
   2. Состояние и persist
   -------------------------------------------------------------------------- */

const ALL_ON = { enabled: true, snow: true, garland: true, player: true };

test("state: ui.newyear по умолчанию — у каждой компоновки свой профиль, всё включено", () => {
  resetEnvironment();
  assert.deepStrictEqual(store.state.ui.newyear, {
    layouts: { console: Object.assign({}, ALL_ON), cards: Object.assign({}, ALL_ON) },
  });
});

test("setNewyearPrefs: патч своей компоновки, соседняя не меняется, событие ui", () => {
  resetEnvironment();
  let events = 0;
  const off = store.on("ui", function () { events += 1; });
  const applied = store.setNewyearPrefs({ snow: false }, "cards");
  off();
  assert.strictEqual(events, 1, "setNewyearPrefs должен эмитить ui");
  assert.deepStrictEqual(applied, { enabled: true, snow: false, garland: true, player: true });
  assert.deepStrictEqual(store.getNewyearPrefs("cards"), applied);
  assert.deepStrictEqual(store.getNewyearPrefs("console"), ALL_ON,
    "настройка «Карточек» не должна менять «Пульт»");
  assert.deepStrictEqual(store.state.ui.newyear.layouts.console, ALL_ON);
  // Чужие ключи и не-объектный патч ничего не ломают.
  store.setNewyearPrefs({ bogus: false, garland: false }, "cards");
  assert.deepStrictEqual(store.getNewyearPrefs("cards"),
    { enabled: true, snow: false, garland: false, player: true });
  store.setNewyearPrefs(null, "cards");
  assert.deepStrictEqual(store.getNewyearPrefs("cards"),
    { enabled: true, snow: false, garland: false, player: true });
  // Без layoutId патч получает активная (текущая) компоновка.
  store.setNewyearPrefs({ player: false });
  assert.deepStrictEqual(store.getNewyearPrefs("console"),
    { enabled: true, snow: true, garland: true, player: false });
  assert.deepStrictEqual(store.getNewyearPrefs("cards"),
    { enabled: true, snow: false, garland: false, player: true });
});

test("setNewyearLayoutPrefs: явный id и валидация чужого id", () => {
  resetEnvironment();
  const applied = store.setNewyearLayoutPrefs("console", { garland: false, player: false });
  assert.deepStrictEqual(applied, { enabled: true, snow: true, garland: false, player: false });
  assert.deepStrictEqual(store.getNewyearPrefs("cards"), ALL_ON);
  // Неизвестная компоновка — не сохраняется, применяется к активной.
  const fallback = store.setNewyearLayoutPrefs("unknown", { snow: false });
  assert.deepStrictEqual(fallback, { enabled: true, snow: false, garland: false, player: false });
  assert.deepStrictEqual(store.getNewyearPrefs("console"), fallback);
});

test("serialize/локальное хранилище/hydrate сохраняют профили компоновок", () => {
  resetEnvironment();
  store.setNewyearPrefs({ snow: false, player: false }, "console");
  store.setNewyearPrefs({ garland: false }, "cards");
  const snapshot = store.serialize();
  assert.deepStrictEqual(snapshot.ui.newyear, {
    layouts: {
      console: { enabled: true, snow: false, garland: true, player: false },
      cards: { enabled: true, snow: true, garland: false, player: true },
    },
  });
  store.saveNow();
  const saved = JSON.parse(global.localStorage.getItem("multiradio:state:v2"));
  assert.deepStrictEqual(saved.ui.newyear, snapshot.ui.newyear);

  store.hydrate(saved);
  assert.deepStrictEqual(store.state.ui.newyear, snapshot.ui.newyear,
    "профили должны пережить reload");
});

test("hydrate: мусор и отсутствие поля дают значения по умолчанию", () => {
  resetEnvironment();
  store.hydrate({ ui: { newyear: { layouts: {
    console: { enabled: false, snow: false, garland: "нет", player: 0 },
    cards: { enabled: "да", snow: false, garland: [], player: null },
  } } } });
  assert.deepStrictEqual(store.getNewyearPrefs("console"),
    { enabled: false, snow: false, garland: true, player: true });
  assert.deepStrictEqual(store.getNewyearPrefs("cards"),
    { enabled: true, snow: false, garland: true, player: true });
  store.hydrate({ ui: { newyear: "мусор" } });
  assert.deepStrictEqual(store.getNewyearPrefs("console"), ALL_ON);
  assert.deepStrictEqual(store.getNewyearPrefs("cards"), ALL_ON);
  store.hydrate({ ui: { newyear: [false, false, false] } });
  assert.deepStrictEqual(store.getNewyearPrefs("console"), ALL_ON);
  store.hydrate({ ui: { newyear: { layouts: { console: "мусор" } } } });
  assert.deepStrictEqual(store.getNewyearPrefs("console"), ALL_ON);
  assert.deepStrictEqual(store.getNewyearPrefs("cards"), ALL_ON);
  store.hydrate({});
  assert.deepStrictEqual(store.getNewyearPrefs("console"), ALL_ON);
  assert.deepStrictEqual(store.getNewyearPrefs("cards"), ALL_ON);
});

test("hydrate: старый плоский снимок {snow,garland,player} → одинаковые профили обеих компоновок", () => {
  resetEnvironment();
  store.hydrate({ ui: { newyear: { snow: false, garland: true, player: false } } });
  const migrated = { enabled: true, snow: false, garland: true, player: false };
  assert.deepStrictEqual(store.getNewyearPrefs("console"), migrated);
  assert.deepStrictEqual(store.getNewyearPrefs("cards"), Object.assign({}, migrated));
  assert.deepStrictEqual(store.state.ui.newyear.layouts.console, migrated);
  assert.deepStrictEqual(store.state.ui.newyear.layouts.cards, migrated);
  assert.deepStrictEqual(Object.keys(store.state.ui.newyear.layouts).sort(), ["cards", "console"]);
});

test("мастер enabled: выключение сохраняет три эффекта и не затирает их", () => {
  resetEnvironment();
  store.setNewyearPrefs({ snow: false, player: false }, "cards");
  store.setNewyearPrefs({ enabled: false }, "cards");
  assert.deepStrictEqual(store.getNewyearPrefs("cards"),
    { enabled: false, snow: false, garland: true, player: false });
  assert.deepStrictEqual(store.getNewyearPrefs("console"), ALL_ON,
    "мастер «Карточек» не влияет на «Пульт»");
  store.setNewyearPrefs({ enabled: true }, "cards");
  assert.deepStrictEqual(store.getNewyearPrefs("cards"),
    { enabled: true, snow: false, garland: true, player: false });
});

/* --------------------------------------------------------------------------
   3. Сезонное включение и отсутствие вне сезона
   -------------------------------------------------------------------------- */

test("вне сезона: нет DOM, data-атрибутов и таймеров", () => {
  resetEnvironment();
  resetTimers();
  const active = initAt(new Date(2026, 10, 30, 12));
  assert.strictEqual(active, false);
  assert.strictEqual(newyear.isActive(), false);
  assert.strictEqual(body.querySelector("#newyear-snow"), null, "снег вне сезона");
  assert.strictEqual(body.querySelector(".newyear-garland"), null, "гирлянда вне сезона");
  assert.strictEqual(htmlAttr("data-newyear"), null, "data-newyear вне сезона");
  assert.strictEqual(liveTimers().length, 0, "вне сезона не должно быть таймеров");
  assert.strictEqual(newyear.createSettings({ idPrefix: "setting-newyear" }), null,
    "настройки вне сезона не создаются");
});

test("в сезон: создаются снег/гирлянда и data-атрибуты, таймер границы один", () => {
  resetEnvironment();
  const active = initAt(new Date(2026, 11, 1, 0, 0, 0));
  assert.strictEqual(active, true);
  assert.strictEqual(htmlAttr("data-newyear"), "on");
  assert.strictEqual(htmlAttr("data-newyear-snow"), "on");
  assert.strictEqual(htmlAttr("data-newyear-garland"), "on");
  assert.strictEqual(htmlAttr("data-newyear-player"), "on");

  const snow = body.querySelector("#newyear-snow");
  const garland = body.querySelector(".newyear-garland");
  assert.ok(snow, "нет слоя снега");
  assert.ok(garland, "нет слоя гирлянды");
  assert.strictEqual(snow.getAttribute("aria-hidden"), "true");
  assert.strictEqual(garland.getAttribute("aria-hidden"), "true");
  assert.strictEqual(snow.hidden, false);
  assert.strictEqual(garland.hidden, false);
  assert.strictEqual(snow.querySelectorAll(".newyear-snow__flake").length, newyear.SNOW_COUNT);
  assert.strictEqual(newyear.SNOW_COUNT, 24, "небольшое фиксированное количество снежинок");
  assert.strictEqual(snow.querySelectorAll(".newyear-snow__flake--crystal").length, 6,
    "каждая четвёртая снежинка — резной кристалл");
  assert.strictEqual(garland.querySelectorAll(".newyear-garland__swag").length, newyear.GARLAND_SWAGS);
  assert.strictEqual(garland.querySelectorAll(".newyear-garland__bulb").length,
    newyear.GARLAND_SWAGS * 3, "в каждой дуге три лампочки");
  assert.strictEqual(liveTimers().length, 1, "один таймер границы сезона");
  assert.ok(liveTimers()[0].delay > 0 && liveTimers()[0].delay <= 6 * 60 * 60 * 1000,
    "таймер границы не должен превышать безопасный интервал");
});

test("повторный init не плодит слои; dispose убирает всё и снимает подписку", () => {
  resetEnvironment();
  const date = new Date(2026, 11, 20, 12);
  initAt(date);
  initAt(date);
  assert.strictEqual(body.querySelectorAll("#newyear-snow").length, 1);
  assert.strictEqual(body.querySelectorAll(".newyear-garland").length, 1);

  newyear.dispose();
  assert.strictEqual(newyear.isActive(), false);
  assert.strictEqual(body.querySelector("#newyear-snow"), null);
  assert.strictEqual(body.querySelector(".newyear-garland"), null);
  assert.strictEqual(htmlAttr("data-newyear"), null);
  assert.strictEqual(htmlAttr("data-newyear-snow"), null);
  assert.strictEqual(liveTimers().length, 0, "dispose снимает таймер границы");
  // После dispose подписка снята: изменение настроек не возвращает атрибуты.
  store.setNewyearPrefs({ snow: true });
  assert.strictEqual(htmlAttr("data-newyear"), null);
});

test("гирлянда монтируется внутрь слотов .newyear-garland-host (по копии в каждый)", () => {
  resetEnvironment();
  const hostA = new FakeNode("header");
  const hostB = new FakeNode("header");
  hostA.classList.add("newyear-garland-host");
  hostB.classList.add("newyear-garland-host");
  body.appendChild(hostA);
  body.appendChild(hostB);

  initAt(new Date(2026, 11, 15, 12));
  const inA = hostA.querySelector(".newyear-garland");
  const inB = hostB.querySelector(".newyear-garland");
  assert.ok(inA, "слот A не получил гирлянду");
  assert.ok(inB, "слот B не получил гирлянду");
  assert.strictEqual(body.querySelectorAll(".newyear-garland").length, 2,
    "должно быть по одной гирлянде на слот, без дублей");
  assert.strictEqual(body.querySelectorAll("#newyear-snow").length, 1, "снег остаётся один");
  assert.strictEqual(body.querySelector("#newyear-snow").parentNode, body);
  assert.strictEqual(inA.getAttribute("aria-hidden"), "true");

  // Выключатель применяется ко всем копиям сразу.
  store.setNewyearPrefs({ garland: false });
  assert.strictEqual(inA.hidden, true);
  assert.strictEqual(inB.hidden, true);
  assert.strictEqual(htmlAttr("data-newyear-garland"), "off");

  newyear.dispose();
  assert.strictEqual(hostA.querySelector(".newyear-garland"), null, "dispose не снял гирлянду из слота A");
  assert.strictEqual(hostB.querySelector(".newyear-garland"), null, "dispose не снял гирлянду из слота B");
  assert.strictEqual(body.querySelectorAll(".newyear-garland").length, 0);
});

/* --------------------------------------------------------------------------
   4. Независимые выключатели
   -------------------------------------------------------------------------- */

test("каждый пункт отключается отдельно: снег, гирлянда, плеер", () => {
  resetEnvironment();
  initAt(new Date(2026, 11, 15, 12));
  const snow = body.querySelector("#newyear-snow");
  const garland = body.querySelector(".newyear-garland");

  store.setNewyearPrefs({ snow: false });
  assert.strictEqual(htmlAttr("data-newyear-snow"), "off");
  assert.strictEqual(snow.hidden, true, "снег должен скрыться");
  assert.strictEqual(garland.hidden, false, "гирлянда не должна выключиться вместе со снегом");
  assert.strictEqual(htmlAttr("data-newyear-player"), "on");
  assert.strictEqual(newyear.isEffectEnabled("snow"), false);
  assert.strictEqual(newyear.isEffectEnabled("garland"), true);

  store.setNewyearPrefs({ snow: true, garland: false });
  assert.strictEqual(snow.hidden, false);
  assert.strictEqual(garland.hidden, true);
  assert.strictEqual(htmlAttr("data-newyear-garland"), "off");

  store.setNewyearPrefs({ player: false });
  assert.strictEqual(htmlAttr("data-newyear-player"), "off");
  assert.strictEqual(garland.hidden, true, "гирлянда остаётся выключенной");
  assert.strictEqual(snow.hidden, false);

  store.setNewyearPrefs({ player: true });
  assert.strictEqual(htmlAttr("data-newyear-player"), "on");
});

test("getSettings и isEffectEnabled отражают стор; вне сезона выключены", () => {
  resetEnvironment();
  assert.deepStrictEqual(newyear.getSettings(), ALL_ON);
  assert.strictEqual(newyear.isEffectEnabled("snow"), false, "вне сезона эффекты не активны");
  initAt(new Date(2026, 11, 15, 12));
  store.setNewyearPrefs({ garland: false });
  assert.deepStrictEqual(newyear.getSettings(),
    { enabled: true, snow: true, garland: false, player: true });
  assert.strictEqual(newyear.isEffectEnabled("garland"), false);
  assert.strictEqual(newyear.isEffectEnabled("unknown"), false);
  newyear.dispose();
  assert.strictEqual(newyear.isActive(), false);
});

test("смена компоновки переключает профиль оформления (store.setLayout → ui)", () => {
  resetEnvironment();
  initAt(new Date(2026, 11, 15, 12));
  store.setNewyearPrefs({ snow: false, player: false }, "console");
  store.setNewyearPrefs({ garland: false }, "cards");

  // Активная по умолчанию — console.
  assert.strictEqual(htmlAttr("data-newyear"), "on");
  assert.strictEqual(htmlAttr("data-newyear-snow"), "off");
  assert.strictEqual(htmlAttr("data-newyear-garland"), "on");
  assert.strictEqual(htmlAttr("data-newyear-player"), "off");

  store.setLayout("cards");
  assert.strictEqual(htmlAttr("data-newyear-snow"), "on", "в «Карточках» снег включён");
  assert.strictEqual(htmlAttr("data-newyear-garland"), "off", "в «Карточках» гирлянда выключена");
  assert.strictEqual(htmlAttr("data-newyear-player"), "on");
  assert.strictEqual(newyear.getSettings().snow, true);

  store.setLayout("console");
  assert.strictEqual(htmlAttr("data-newyear-snow"), "off");
  assert.strictEqual(htmlAttr("data-newyear-garland"), "on");
  assert.strictEqual(htmlAttr("data-newyear-player"), "off");
});

test("newyear.js: активный профиль — по MR.layouts.activeId() и onChange, без литералов", () => {
  resetEnvironment();
  const saved = MR.layouts;
  let active = "cards";
  let handlers = [];
  MR.layouts = {
    activeId: function () { return active; },
    onChange: function (handler) {
      handlers.push(handler);
      return function () {
        handlers = handlers.filter(function (item) { return item !== handler; });
      };
    },
  };
  try {
    initAt(new Date(2026, 11, 15, 12));
    store.setNewyearPrefs({ snow: false }, "cards");
    store.setNewyearPrefs({ player: false }, "console");
    assert.strictEqual(htmlAttr("data-newyear-snow"), "off", "активны настройки cards");
    assert.strictEqual(htmlAttr("data-newyear-player"), "on");

    active = "console";
    assert.strictEqual(handlers.length, 1, "нет подписки на смену компоновки");
    handlers.slice().forEach(function (handler) { handler(active); });
    assert.strictEqual(htmlAttr("data-newyear-snow"), "on", "при activeId=console — его профиль");
    assert.strictEqual(htmlAttr("data-newyear-player"), "off");

    newyear.dispose();
    assert.strictEqual(handlers.length, 0, "dispose должен снимать подписку на компоновку");
  } finally {
    newyear.dispose();
    if (saved) MR.layouts = saved;
    else delete MR.layouts;
  }
});

/* --------------------------------------------------------------------------
   5. Настройки: секция, чекбоксы, синхронизация
   -------------------------------------------------------------------------- */

test("createSettings: мастер + три эффекта, подписи и change → профиль своей компоновки", () => {
  resetEnvironment();
  initAt(new Date(2026, 11, 15, 12));
  const host = new FakeNode("div");
  body.appendChild(host);
  const section = newyear.createSettings({
    idPrefix: "setting-newyear",
    layoutId: "cards",
    hint: "Тестовая подсказка",
  });
  assert.ok(section, "секция настроек не создана в сезон");
  host.appendChild(section);
  assert.strictEqual(section.getAttribute("id"), "setting-newyear-settings");
  assert.ok(section.classList.contains("newyear-settings"));
  assert.ok(/Новогоднее оформление/.test(section.textContent));
  assert.ok(/Тестовая подсказка/.test(section.textContent));
  assert.strictEqual(section.querySelectorAll("input").length, 4);
  assert.strictEqual(section.getAttribute("data-newyear-layout"), "cards");

  const enabledInput = findById(section, "setting-newyear-enabled");
  const snowInput = findById(section, "setting-newyear-snow");
  const garlandInput = findById(section, "setting-newyear-garland");
  const playerInput = findById(section, "setting-newyear-player");
  assert.ok(enabledInput, "нет мастера #setting-newyear-enabled");
  assert.ok(snowInput && garlandInput && playerInput, "нет трёх чекбоксов с id");
  assert.strictEqual(enabledInput.checked, true);
  assert.strictEqual(snowInput.getAttribute("type"), "checkbox");
  assert.strictEqual(snowInput.checked, true);
  assert.strictEqual(snowInput.getAttribute("id"), "setting-newyear-snow");

  // Пользователь снял галочку → стор обновился, остальные пункты целы.
  garlandInput.checked = false;
  garlandInput.dispatch("change", {});
  assert.deepStrictEqual(store.getNewyearPrefs("cards"),
    { enabled: true, snow: true, garland: false, player: true });
  assert.deepStrictEqual(store.getNewyearPrefs("console"), ALL_ON,
    "секция «Карточек» не должна менять профиль «Пульта»");
  // Активна console: её профиль не изменился, значит и оформление на экране цело.
  assert.strictEqual(htmlAttr("data-newyear-garland"), "on");
  assert.strictEqual(body.querySelector(".newyear-garland").hidden, false);
  assert.strictEqual(snowInput.checked, true);

  // Обратное направление: стор → чекбоксы (модуль слушает ui).
  store.setNewyearPrefs({ snow: false, player: false }, "cards");
  assert.strictEqual(snowInput.checked, false);
  assert.strictEqual(playerInput.checked, false);
  assert.strictEqual(garlandInput.checked, false);
  // Переключились на «Карточки» — там уже действует их профиль.
  store.setLayout("cards");
  assert.strictEqual(htmlAttr("data-newyear-snow"), "off");
  assert.strictEqual(htmlAttr("data-newyear-player"), "off");
  assert.strictEqual(htmlAttr("data-newyear-garland"), "off");
});

test("мастер off → три эффекта disabled и неактивны; on → прежние значения", () => {
  resetEnvironment();
  initAt(new Date(2026, 11, 15, 12));
  const host = new FakeNode("div");
  body.appendChild(host);
  const section = newyear.createSettings({ idPrefix: "setting-newyear", layoutId: "cards" });
  host.appendChild(section);
  store.setNewyearPrefs({ snow: false, player: false }, "cards");
  store.setLayout("cards");
  const enabledInput = findById(section, "setting-newyear-enabled");
  const effectInputs = ["snow", "garland", "player"].map(function (key) {
    return findById(section, "setting-newyear-" + key);
  });
  assert.strictEqual(enabledInput.checked, true);
  assert.ok(effectInputs.every(function (input) { return input.disabled === false; }));

  // Выключаем мастера через UI.
  enabledInput.checked = false;
  enabledInput.dispatch("change", {});
  assert.strictEqual(store.getNewyearPrefs("cards").enabled, false);
  assert.deepStrictEqual(store.getNewyearPrefs("cards"),
    { enabled: false, snow: false, garland: true, player: false },
    "мастер не должен затирать значения эффектов");
  effectInputs.forEach(function (input, index) {
    assert.strictEqual(input.disabled, true, "эффект должен стать disabled");
    assert.strictEqual(input.checked, [false, true, false][index],
      "сохранённая галочка эффекта не должна теряться");
  });
  assert.strictEqual(section.querySelectorAll(".newyear-settings__row.is-disabled").length, 3,
    "три строки эффектов должны получить .is-disabled");

  // Фактического оформления нет: data-newyear off, слои hidden.
  assert.strictEqual(htmlAttr("data-newyear"), "off");
  ["snow", "garland", "player"].forEach(function (key) {
    assert.strictEqual(htmlAttr("data-newyear-" + key), "off", key + " при мастере off");
  });
  assert.strictEqual(body.querySelector("#newyear-snow").hidden, true);
  assert.ok(body.querySelectorAll(".newyear-garland").every(function (node) {
    return node.hidden === true;
  }));
  assert.strictEqual(newyear.isEnabled(), false);
  assert.strictEqual(newyear.isEffectEnabled("garland"), false,
    "эффект выключен мастером, хотя его галочка сохранена");

  // API-патч эффекта при выключенном мастере сохраняется, но не рисуется.
  store.setNewyearPrefs({ garland: false }, "cards");
  assert.strictEqual(store.getNewyearPrefs("cards").garland, false);
  assert.strictEqual(htmlAttr("data-newyear-garland"), "off");

  // Включаем мастера → прежние (уже изменённые) значения возвращаются.
  enabledInput.checked = true;
  enabledInput.dispatch("change", {});
  assert.strictEqual(store.getNewyearPrefs("cards").enabled, true);
  assert.deepStrictEqual(store.getNewyearPrefs("cards"),
    { enabled: true, snow: false, garland: false, player: false });
  effectInputs.forEach(function (input) {
    assert.strictEqual(input.disabled, false);
    assert.strictEqual(input.checked, false);
  });
  assert.strictEqual(htmlAttr("data-newyear"), "on");
  assert.strictEqual(htmlAttr("data-newyear-garland"), "off");
  assert.strictEqual(htmlAttr("data-newyear-player"), "off");
  assert.strictEqual(body.querySelector("#newyear-snow").hidden, true, "снег оставался выключенным");
});

test("createSettings: control checkbox → чекбоксы pult-checkbox «Пульта», без .switch", () => {
  resetEnvironment();
  initAt(new Date(2026, 11, 15, 12));
  const host = new FakeNode("div");
  body.appendChild(host);
  const section = newyear.createSettings({
    idPrefix: "pult-newyear",
    layoutId: "console",
    control: "checkbox",
    controlClass: "pult-checkbox",
  });
  assert.ok(section, "секция «Новогоднее» не создана");
  host.appendChild(section);
  assert.strictEqual(section.querySelectorAll("input").length, 4);
  assert.strictEqual(section.querySelectorAll(".switch").length, 0,
    "в настройках «Пульта» не должно оставаться тумблеров .switch");
  assert.strictEqual(section.querySelectorAll(".pult-checkbox").length, 4,
    "мастер и три эффекта должны быть pult-checkbox");
  assert.strictEqual(section.querySelectorAll(".pult-checkbox__box").length, 4,
    "у каждого чекбокса — своя квадратная рамка pult-checkbox__box");
  assert.strictEqual(section.querySelectorAll(".pult-checkbox__title").length, 4);
  assert.strictEqual(section.querySelectorAll(".pult-checkbox__hint").length, 4);
  assert.strictEqual(section.querySelectorAll(".settings-row").length, 0,
    "карточные .settings-row в секции «Пульта» не нужны");

  // disabled-состояние мастера распространяется на эффекты и их pult-строки.
  const enabledInput = findById(section, "pult-newyear-enabled");
  assert.ok(enabledInput && findById(section, "pult-newyear-snow"));
  enabledInput.checked = false;
  enabledInput.dispatch("change", {});
  assert.strictEqual(store.getNewyearPrefs("console").enabled, false);
  ["snow", "garland", "player"].forEach(function (key) {
    const input = findById(section, "pult-newyear-" + key);
    assert.strictEqual(input.disabled, true, key + " должен быть disabled");
  });
  assert.strictEqual(section.querySelectorAll(".newyear-settings__row.is-disabled").length, 3);
});

test("createSettings: повторно тот же id не создаётся; вне сезона — null", () => {
  resetEnvironment();
  initAt(new Date(2026, 11, 15, 12));
  const host = new FakeNode("div");
  body.appendChild(host);
  const first = newyear.createSettings({ idPrefix: "setting-newyear", layoutId: "cards" });
  assert.ok(first);
  host.appendChild(first);
  assert.strictEqual(newyear.createSettings({ idPrefix: "setting-newyear", layoutId: "cards" }), null,
    "дубль секции настроек в DOM");
  newyear.dispose();
  assert.strictEqual(host.children.length, 0, "dispose не снял секцию настроек");
  assert.strictEqual(newyear.createSettings({ idPrefix: "setting-newyear", layoutId: "cards" }), null);
});

test("окончание сезона убирает секцию настроек, снег, гирлянду и атрибуты", () => {
  resetEnvironment();
  const clock = clockAt(new Date(2026, 11, 31, 23, 50));
  const host = new FakeNode("div");
  body.appendChild(host);
  host.appendChild(newyear.createSettings({ idPrefix: "pult-newyear" }));
  assert.strictEqual(host.children.length, 1);
  assert.strictEqual(liveTimers().length, 1);

  clock.set(new Date(2027, 0, 16, 0, 0, 0));
  const boundary = liveTimers()[0];
  boundary.cleared = true;
  boundary.fn();
  assert.strictEqual(newyear.isActive(), false);
  assert.strictEqual(body.querySelector("#newyear-snow"), null);
  assert.strictEqual(body.querySelector(".newyear-garland"), null);
  assert.strictEqual(host.children.length, 0, "секция настроек должна исчезнуть");
  ROOT_ATTRS.forEach(function (name) {
    assert.strictEqual(htmlAttr(name), null, name + " остался после окончания сезона");
  });
  assert.strictEqual(liveTimers().length, 0, "после сезона таймеров быть не должно");
  // Настройки при этом сохранены в сторе для следующего сезона.
  assert.deepStrictEqual(store.state.ui.newyear, {
    layouts: { console: Object.assign({}, ALL_ON), cards: Object.assign({}, ALL_ON) },
  });
});

test("15 января активен после refresh, а 16-е — уже нет (без таймера)", () => {
  resetEnvironment();
  let clock = new Date(2027, 0, 15, 23, 59, 59);
  newyear.init({ now: function () { return clock; } });
  assert.strictEqual(newyear.isActive(), true);
  clock = new Date(2027, 0, 16, 0, 0, 0);
  assert.strictEqual(newyear.refresh(), false);
  assert.strictEqual(newyear.isActive(), false);
  assert.strictEqual(htmlAttr("data-newyear"), null);
  assert.strictEqual(liveTimers().length, 0);
});

test("onSeasonChange: сообщает о начале/окончании сезона, отписка работает", () => {
  resetEnvironment();
  const events = [];
  const off = newyear.onSeasonChange(function (activeNow) { events.push(activeNow); });
  let clock = new Date(2026, 11, 1, 12);
  newyear.init({ now: function () { return clock; } });
  assert.deepStrictEqual(events, [true], "начало сезона не объявлено");
  clock = new Date(2027, 0, 16, 0, 0, 0);
  newyear.refresh();
  assert.deepStrictEqual(events, [true, false], "окончание сезона не объявлено");
  off();
  clock = new Date(2027, 11, 1, 12);
  newyear.refresh();
  assert.deepStrictEqual(events, [true, false], "после отписки событий быть не должно");
  newyear.dispose();

  // Подписчик с ошибкой не ломает сезон и не мешает остальным.
  resetEnvironment();
  const seen = [];
  const offThrow = newyear.onSeasonChange(function () { throw new Error("boom"); });
  const offSeen = newyear.onSeasonChange(function (activeNow) { seen.push(activeNow); });
  assert.strictEqual(initAt(new Date(2026, 11, 5, 12)), true);
  assert.deepStrictEqual(seen, [true]);
  offThrow();
  offSeen();
  newyear.dispose();
});

/* --------------------------------------------------------------------------
   6. CSS и подключения
   -------------------------------------------------------------------------- */

test("index.html подключает css/newyear.css после console/performance и js/ui/newyear.js до main.js", () => {
  const index = read("index.html");
  const consoleCss = index.indexOf('href="css/layouts/console.css"');
  const perfCss = index.indexOf('href="css/performance.css"');
  const newyearCss = index.indexOf('href="css/newyear.css"');
  assert.ok(consoleCss !== -1 && perfCss !== -1, "нет базовых css-подключений");
  assert.ok(newyearCss > consoleCss, "newyear.css должен идти после console.css");
  assert.ok(/newyear\.css/.test(index));

  const settingsJs = index.indexOf('src="js/ui/settings.js"');
  const newyearJs = index.indexOf('src="js/ui/newyear.js"');
  const mainJs = index.indexOf('src="js/main.js"');
  assert.ok(settingsJs !== -1 && newyearJs !== -1 && mainJs !== -1,
    "нет подключения settings/newyear/main");
  assert.ok(newyearJs > settingsJs, "newyear.js должен идти после settings.js");
  assert.ok(newyearJs < mainJs, "newyear.js должен идти до main.js");

  // Слоты гирлянды — общий класс-контракт на шапке «Карточек» и топбаре «Пульта»:
  // модуль не знает названий компоновок, а разметка даёт ему места для монтажа.
  assert.ok(/<header class="app-header newyear-garland-host" id="app-header">/.test(index),
    "шапка «Карточек» должна быть слотом гирлянды");
  assert.ok(/<header class="pult-topbar newyear-garland-host" id="pult-topbar">/.test(index),
    "топбар «Пульта» должен быть слотом гирлянды");
});

test("main.js: init до настроек и dispose в cleanup", () => {
  const main = read("js/main.js");
  const initIdx = main.indexOf("MR.newyear.init()");
  const settingsIdx = main.indexOf("MR.settingsUI.init()");
  assert.ok(initIdx !== -1 && settingsIdx !== -1, "нет init-вызовов");
  assert.ok(initIdx < settingsIdx, "newyear.init должен идти до settingsUI.init");
  assert.ok(/MR\.newyear\.dispose\(\)/.test(main), "нет dispose в cleanup");
});

test("настройки интегрированы: общая модалка («Компоновка») и вкладка «Новогоднее» «Пульта»", () => {
  const settings = read("js/ui/settings.js");
  assert.ok(/MR\.newyear\.createSettings/.test(settings), "settings.js не создаёт новогоднюю секцию");
  assert.ok(/idPrefix:\s*"setting-newyear"/.test(settings), "нет idPrefix для «Карточек»");
  assert.ok(/settings-panel-layout/.test(settings), "секция не привязана к области «Компоновка»");
  assert.ok(/function ensureNewyearSettings/.test(settings));
  assert.ok(/ensureNewyearSettings\(\)/.test(settings));

  const pultSettings = read("js/ui/pult/settings.js");
  assert.ok(/MR\.newyear\.createSettings/.test(pultSettings),
    "настройки «Пульта» не создают новогоднюю секцию");
  assert.ok(/idPrefix:\s*"pult-newyear"/.test(pultSettings), "нет idPrefix для «Пульта»");
  assert.ok(/function buildNewyear/.test(pultSettings),
    "нет отдельной секции вкладки «Новогоднее»");
  assert.ok(/id: "newyear", label: "Новогоднее", seasonal: true/.test(pultSettings),
    "нет сезонной вкладки «Новогоднее»");
  assert.ok(/function isNewyearSeason\(\)[\s\S]{0,200}MR\.newyear\.isActive\(\)/.test(pultSettings),
    "вкладка не гейтится MR.newyear.isActive()");
  assert.ok(/function visibleTabs\(\)/.test(pultSettings), "нет фильтра видимых вкладок");
  assert.ok(/visibleTabs\(\)\.some\(function \(tab\) \{ return tab\.id === id; \}\) \? id : "panels"/.test(pultSettings),
    "fallback activeTab не на «panels»");
  assert.ok(/id: "pult-settings-newyear"/.test(pultSettings),
    "нет tabpanel #pult-settings-newyear");
  // Секции новогоднего больше нет в «Панелях».
  const createAt = pultSettings.lastIndexOf("MR.newyear.createSettings");
  assert.ok(createAt > pultSettings.indexOf("function buildNewyear"),
    "новогодняя секция осталась во вкладке «Панели»");
  assert.ok(/MR\.newyear\.onSeasonChange/.test(pultSettings),
    "вкладка не реагирует на окончание сезона без перезагрузки");
  assert.ok(!/TABS\s*=\s*\[[^\]]*general/.test(pultSettings), "нельзя добавлять вкладку «Общие»");
});

test("css: сезонный гейт, три выключателя, темы, perfMode и reduced-motion", () => {
  const css = read("css/newyear.css");
  assert.ok(/#newyear-snow/.test(css) && /\.newyear-garland/.test(css), "нет селекторов слоёв");
  assert.ok(/data-newyear="on"/.test(css), "нет сезонного гейта");
  ["data-newyear-snow", "data-newyear-garland", "data-newyear-player"].forEach(function (name) {
    assert.ok(css.includes("[" + name + '="on"]'), "нет выключателя " + name);
  });
  assert.ok(/@keyframes newyear-snow-fall/.test(css), "нет CSS-анимации падения снега");
  assert.ok(/@keyframes newyear-twinkle/.test(css), "нет мерцания гирлянды");
  assert.ok(/prefers-reduced-motion:\s*reduce/.test(css), "нет prefers-reduced-motion");
  assert.ok(/\[data-perf="on"\]/.test(css), "нет гейта минималистичного режима");
  assert.ok(/data-layout="cards"/.test(css), "нет выразительного варианта для «Карточек»");
  assert.ok(/data-layout="console"/.test(css), "нет приглушённого варианта для «Пульта»");
  assert.ok(/html\[data-theme="light"\]/.test(css), "нет светлой темы");
  assert.ok(/newyear-snow__flake:nth-child\(n \+ 13\)/.test(css), "в «Пульте» должно быть меньше снежинок");
  assert.ok(/newyear-garland__swag:nth-child\(even\)/.test(css), "в «Пульте» гирлянда должна быть реже");
  // В полноэкранной визуализации сезонные fixed-слои не висят поверх сцены:
  // оба скрываются по body.is-viz-mode (с !important, т.к. базовые правила
  // показа новогодних слоёв специфичнее).
  const vizRule = css.match(/body\.is-viz-mode\s+#newyear-snow\s*,\s*body\.is-viz-mode\s+\.newyear-garland\s*\{[^}]*\}/);
  assert.ok(vizRule, "нет гейта body.is-viz-mode для снега и гирлянды");
  assert.ok(/display:\s*none\s*!important/.test(vizRule[0]),
    "в viz-mode новогодние слои должны скрываться безусловно");

  // Гирлянда: дуга-полуэллипс во всю высоту (провод выходит из-под шапки на
  // стыках), лампочки висят на проводе через патрон ::before (не плавают).
  assert.ok(/border-radius:\s*0 0 50% 50%\s*\/\s*0 0 100% 100%/.test(css),
    "дуга должна быть полуэллипсом во всю высоту");
  assert.ok(/\.newyear-garland__bulb::before\s*\{/.test(css), "нет патрона лампочки");
  assert.ok(/top:\s*calc\(13\.4% \+ var\(--ny-hang, 6\.5px\)\)/.test(css),
    "боковые лампочки должны висеть на дуге в точках 25%/75%");
  assert.ok(/top:\s*calc\(100% \+ var\(--ny-hang, 6\.5px\)\)/.test(css),
    "центральная лампочка должна висеть под нижней точкой дуги");
  assert.ok(/html\[data-theme="light"\] \.newyear-garland__swag\s*\{[^}]*--ny-wire:/.test(css),
    "в светлой теме провод должен иметь свой контрастный цвет");
  assert.ok(/html\[data-theme="light"\] \.newyear-garland__bulb:nth-child\(1\)\s*\{[^}]*--ny-bulb-edge:/.test(css),
    "в светлой теме у лампочек должна быть своя насыщенная палитра");
  assert.ok(/@media \(max-width: 600px\)\s*\{\s*html\[data-layout="cards"\] \.newyear-garland__swag:nth-child\(even\)/.test(css),
    "на узком экране «Карточки» должны оставлять 4 дуги вместо 8");

  // Смена темы идёт круговой волной View Transitions: на её время снег и
  // мерцание ставятся на паузу, чтобы снимки «до/после» совпадали по фазе.
  assert.ok(/html\.is-theme-revealing \.newyear-snow__flake,\s*html\.is-theme-revealing \.newyear-garland__bulb,\s*html\.is-theme-revealing \.player-card::before\s*\{[^}]*animation-play-state:\s*paused/.test(css),
    "во время волны темы снег и мерцание гирлянды должны быть на паузе");

  // Гирлянда встроена в шапку: слой внутри слота-хоста, не fixed поверх страницы;
  // в «Пульте» — у нижней кромки топбара, с уменьшенными дугами/лампочками.
  assert.ok(/\.newyear-garland-host:not\(\.app-header\)\s*\{\s*position:\s*relative;/.test(css),
    "слот «Пульта» должен быть якорем для absolutely positioned гирлянды");
  assert.ok(/html\[data-newyear="on"\]\[data-newyear-garland="on"\]:not\(\[data-perf="on"\]\) \.newyear-garland\s*\{[^}]*position:\s*absolute;[^}]*top:\s*0;/.test(css),
    "гирлянда должна позиционироваться внутри хоста (absolute, top: 0)");
  assert.ok(/html\[data-layout="console"\] \.newyear-garland\s*\{[^}]*--ny-garland-h:\s*4px;/.test(css),
    "в «Пульте» дуги гирлянды должны быть 4px");
  assert.ok(/html\[data-layout="console"\]\[data-newyear="on"\]\[data-newyear-garland="on"\]:not\(\[data-perf="on"\]\) \.newyear-garland\s*\{[^}]*top:\s*auto;[^}]*bottom:\s*0;/.test(css),
    "в «Пульте» гирлянда должна сидеть у нижней кромки топбара (top: auto; bottom: 0)");
  assert.ok(/\.newyear-garland-host \.newyear-garland__bulb\s*\{[^}]*--ny-bulb-w:\s*5px;[^}]*--ny-bulb-h:\s*6px;/.test(css),
    "в шапке лампочки гирлянды должны быть компактнее (5×6)");
  assert.ok(/html\[data-layout="console"\] \.newyear-garland__bulb\s*\{[^}]*--ny-bulb-w:\s*4px;[^}]*--ny-bulb-h:\s*5px;/.test(css),
    "в «Пульте» лампочки должны быть ещё меньше (4×5)");
  assert.ok(/html\[data-layout="console"\] \.newyear-garland__bulb:nth-child\(1\),\s*html\[data-layout="console"\] \.newyear-garland__bulb:nth-child\(3\)/.test(css),
    "в «Пульте» на дугу должна оставаться одна лампочка");

  // Снег: резные кристаллы (SVG-маска) и мягкая подсветка слоя.
  assert.ok(/\.newyear-snow__flake--crystal\s*\{[^}]*mask:\s*url\("data:image\/svg\+xml;base64,/.test(css),
    "кристаллы снега должны рисоваться SVG-маской");
  assert.ok(/#newyear-snow::before\s*\{[^}]*radial-gradient/.test(css),
    "у снежного слоя должна быть мягкая зимняя подсветка");

  // Плеер: бегущий блик по верхней кромке и звёздочка у «Сейчас играет».
  assert.ok(/@keyframes newyear-sheen/.test(css), "нет блика по золотой кромке плеера");
  assert.ok(/\.player-card \.eyebrow::before\s*\{[^}]*content:\s*"✦"/.test(css),
    "у «Сейчас играет» должна быть звёздочка");
  assert.ok(/\.player-card::after\s*\{[^}]*radial-gradient/.test(css),
    "у плеера должен быть мягкий зимний иней (::after)");
});

test("css: «Пульт» — квадратные чекбоксы, «Карточки» не затронуты", () => {
  const css = read("css/newyear.css");
  const consoleCss = read("css/layouts/console.css");
  // Новогодние настройки «Пульта» — pult-checkbox, как остальные его настройки.
  assert.ok(/html\[data-layout="console"\] \.newyear-settings \.pult-checkbox\s*\{/.test(css),
    "нет pult-checkbox-правил для новогодних настроек");
  assert.ok(/html\[data-layout="console"\] \.newyear-settings__row--master \.pult-checkbox__title\s*\{/.test(css),
    "заголовок мастера в «Пульте» не выделен");
  assert.ok(/html\[data-layout="console"\] \.newyear-settings \.pult-checkbox\s*\{[^}]*padding-right:\s*4px/.test(css),
    "pult-checkbox в новогодней секции должен сохранить компактные отступы");

  // Общие .switch в «Пульте» перерисовываются в чекбокс; все правила
  // ограничены console, поэтому базовые тумблеры «Карточек» не меняются.
  const code = consoleCss.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.ok(/html\[data-layout="console"\] \.switch\s*\{[^}]*width:\s*16px;[^}]*height:\s*16px;/.test(code),
    "в «Пульте» .switch должен стать квадратом 16×16");
  assert.ok(/html\[data-layout="console"\] \.switch__track\s*\{[^}]*border-radius:\s*2px/.test(code),
    "трек .switch в «Пульте» должен стать квадратной рамкой");
  assert.ok(/html\[data-layout="console"\] \.switch__knob\s*\{[^}]*display:\s*none/.test(code),
    "бегунок тумблера в «Пульте» должен быть скрыт");
  assert.ok(/html\[data-layout="console"\] \.switch input:checked \+ \.switch__track::after\s*\{/.test(code),
    "у включённого чекбокса «Пульта» должна быть галочка");
  assert.ok(/html\[data-layout="console"\] \.switch input:focus-visible \+ \.switch__track\s*\{[^}]*outline:/.test(code),
    "focus-visible чекбокса «Пульта» должен быть видим");
  assert.ok(/html\[data-layout="console"\] \.switch input:disabled \+ \.switch__track\s*\{/.test(code),
    "disabled-состояние чекбокса «Пульта» должно быть оформлено");
  // Каждое упоминание switch__track в console.css — только под console-скоупом.
  code.split(/\r?\n/).filter(function (line) { return line.includes("switch__track"); })
    .forEach(function (line) {
      assert.ok(line.includes('html[data-layout="console"]'),
        "console.css трогает .switch__track вне скоупа «Пульта»: " + line.trim());
    });
  assert.ok(!/(^|\n)\.switch\s*\{/.test(code),
    "console.css не должен менять .switch без data-layout=console");
});

test("newyear.js: IIFE, без innerHTML/import/export/rAF/setInterval/console.log", () => {
  const js = read("js/ui/newyear.js");
  assert.ok(js.includes("(function (global) {") && js.includes("})(window);"), "модуль не IIFE");
  assert.ok(!/innerHTML/.test(js), "innerHTML запрещён");
  assert.ok(!/^\s*(import|export)\s/m.test(js), "ES-модули запрещены");
  assert.ok(!/requestAnimationFrame/.test(js), "своих rAF быть не должно");
  assert.ok(!/setInterval/.test(js), "интервалов быть не должно");
  assert.ok(!/console\.log/.test(js), "console.log запрещён");
  assert.ok(/store\.on\("ui"/.test(js), "модуль должен реагировать на ui");
  assert.ok(/setNewyearPrefs/.test(js), "чекбоксы должны писать через стор");
});

test("модуль не знает названий компоновок (кроме CSS) и не пишет data-layout", () => {
  const js = read("js/ui/newyear.js");
  assert.ok(!/MR\.pult\./.test(js));
  assert.ok(!/["']console["']|["']cards["']/.test(js));
  assert.ok(!/dataset\.layout/.test(js));
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

if (failures.length) {
  console.error("\n" + failures.length + " failed, " + passed + " passed");
  failures.forEach(function (entry) {
    console.error(" - " + entry.name);
  });
  process.exit(1);
}
console.log("\n" + passed + " passed, 0 failed");
