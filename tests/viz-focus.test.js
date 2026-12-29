/**
 * tests/viz-focus.test.js — фокус-режим зоны визуализации (№26, B12) без браузера.
 * Запуск: node tests/viz-focus.test.js
 *
 * Проверяется (FakeNode-DOM, паттерн tests/pult.test.js):
 *  1. dblclick по виджету «Карточек» (.mini-visualizer) добавляет .is-focused;
 *  2. клик вне контура виджета снимает выделение;
 *  3. dblclick по виджету «Пульта» (#pult-wave-wrap) добавляет .is-focused
 *     и не создаёт DOM: инструменты тайм-машины «Пульта» лежат в разметке
 *     (id pult-timemachine-*, классы .pult-wave__tm*), прежних кнопок
 *     .pult-wave__controls/.pult-wave__ctrl нет (B12);
 *  4. публичный API выделения (setFocused/isFocused/clearFocus) работает;
 *  5. hint-таймер: подсказка появляется по таймеру долгого наведения
 *     (заглушка часов), исчезает при уходе/клике; в обеих компоновках
 *     текст «Двойной клик — управление» (фокус открывает тайм-машину);
 *  6. CSS-контракт: layouts/cards.css скрывает элементы тайм-машины вне фокуса,
 *     console.css содержит акцентную рамку, .viz-hint и полосу
 *     .pult-wave__tm (скрыта вне фокуса, светлая пара), но не содержит
 *     стилей прежних кнопок режима волны/паузы;
 *  7. BUG[8]: LIVE-исключение — .is-buffer-live (звучит буфер) показывает
 *     кнопку LIVE и вне фокуса, остальные элементы остаются скрытыми;
 *  8. drag-отмотка тайм-машины не конфликтует с dblclick;
 *  9. dispose() снимает слушатели, подсказку и не оставляет контролов;
 * 10. статические проверки: в index.html нет контейнера кнопок, player.js
 *     не содержит гейта паузы, main.js подключает init/dispose.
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
   Окружение: стор + утилиты + dom (как в tests/pult.test.js)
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
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();

/* --------------------------------------------------------------------------
   FakeNode-DOM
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
    let match;
    const idRe = /#([A-Za-z0-9_-]+)/g;
    const classRe = /\.([A-Za-z0-9_-]+)/g;
    while ((match = idRe.exec(part))) tokens.push({ type: "attr", name: "id", op: "=", value: match[1] });
    while ((match = classRe.exec(part))) tokens.push({ type: "class", name: match[1] });
    return tokens;
  });
}

function matchesTokens(node, tokens) {
  return tokens.every(function (token) {
    if (!token) return false;
    if (token.type === "class") return node.classList.contains(token.name);
    const value = node.getAttribute(token.name);
    if (value === null) return false;
    if (!token.op) return true;
    if (token.op === "=") return value === token.value;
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
    this.style = { setProperty: function () {} };
    this.disabled = false;
    this.hidden = false;
    this.inert = false;
    this.value = "80";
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

    Object.defineProperty(this, "firstElementChild", {
      configurable: true,
      get: function () { return this.children[0] || null; },
    });

    const self = this;
    Object.defineProperty(this, "className", {
      configurable: true,
      get: function () { return Array.from(self.classList.set).join(" "); },
      set: function (value) {
        const names = String(value || "").trim().split(/\s+/).filter(Boolean);
        self.classList.set = new Set(names);
      },
    });
    this.dataset = new Proxy({}, {
      get(target, prop) {
        if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop];
        return self.getAttribute(camelToKebab(String(prop)));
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
    // Класс-атрибут и classList идут вместе: селекторы вида .mini-visualizer
    // матчатся по classList (как в реальном DOM).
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
  /** Диспетчер для тестов: вызывает слушателей как браузер (bubbles). */
  dispatch(type, event) {
    const list = (this._listeners[type] || []).slice();
    event = event || {};
    event.type = type;
    event.target = event.target || this;
    event.defaultPrevented = event.defaultPrevented || false;
    if (event.preventDefault === undefined) {
      event.preventDefault = function () { this.defaultPrevented = true; };
    }
    list.forEach(function (handler) { handler(event); });
    return event;
  }
  focus() { /* noop */ }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 };
  }
  getClientRects() { return [this.getBoundingClientRect()]; }
}

/* Управляемые часы: таймеры hint-а наблюдаются тестом. */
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

function runTimers() {
  const pending = timers.splice(0, timers.length);
  pending.forEach(function (entry) {
    if (!entry.cleared) entry.fn();
  });
}

/* --------------------------------------------------------------------------
   Разметка: мини-визуализатор «Карточек» и полоса «Пульта»
   -------------------------------------------------------------------------- */

const cardsVisualizer = new FakeNode("div");
cardsVisualizer.setAttribute("class", "mini-visualizer");
cardsVisualizer.setAttribute("tabindex", "0");

const cardsCanvas = new FakeNode("canvas");
cardsCanvas.setAttribute("id", "mini-canvas");
cardsVisualizer.appendChild(cardsCanvas);

const slider = new FakeNode("input");
slider.setAttribute("type", "range");
slider.setAttribute("class", "timemachine");
slider.setAttribute("id", "timemachine");
cardsVisualizer.appendChild(slider);

const liveWrap = new FakeNode("div");
liveWrap.setAttribute("class", "timemachine-live-wrap");
cardsVisualizer.appendChild(liveWrap);

const pultWaveWrap = new FakeNode("div");
pultWaveWrap.setAttribute("class", "pult-player__wave");
pultWaveWrap.setAttribute("id", "pult-wave-wrap");
pultWaveWrap.setAttribute("tabindex", "0");

const pultCanvas = new FakeNode("canvas");
pultCanvas.setAttribute("id", "pult-wave");
pultWaveWrap.appendChild(pultCanvas);

const body = new FakeNode("body");
body.appendChild(cardsVisualizer);
body.appendChild(pultWaveWrap);

const documentElement = new FakeNode("html");
documentElement.appendChild(body);

const outsideNode = new FakeNode("div");
outsideNode.setAttribute("id", "outside");
body.appendChild(outsideNode);

const documentListeners = {};
global.document = {
  documentElement: documentElement,
  body: body,
  querySelector: function (selector) {
    return documentElement.querySelector(selector);
  },
  querySelectorAll: function (selector) {
    return documentElement.querySelectorAll(selector);
  },
  createElement: function (tag) { return new FakeNode(tag); },
  addEventListener: function (type, handler) {
    (documentListeners[type] = documentListeners[type] || []).push(handler);
  },
  removeEventListener: function (type, handler) {
    const list = documentListeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  },
  dispatch: function (type, event) {
    const list = (documentListeners[type] || []).slice();
    event = event || {};
    event.type = type;
    event.target = event.target || documentElement;
    list.forEach(function (handler) { handler(event); });
  },
};
global.Node = FakeNode;

/* Загрузка модуля после подмены окружения. */
const vizFocusPath = path.join(root, "js/ui/viz-focus.js");
delete require.cache[require.resolve(vizFocusPath)];
require(vizFocusPath);
const vizFocus = MR.vizFocus;

function documentClick(target) {
  document.dispatch("click", { target: target });
}

/* --------------------------------------------------------------------------
   Тесты
   -------------------------------------------------------------------------- */

test("init: находит виджеты и не создаёт кнопок «Пульта» (B12)", () => {
  vizFocus.init();
  assert.strictEqual(vizFocus.cardsWidget, cardsVisualizer, "виджет «Карточек» не найден");
  assert.strictEqual(vizFocus.pultWidget, pultWaveWrap, "виджет «Пульта» не найден");
  assert.strictEqual(pultWaveWrap.querySelector(".pult-wave__controls"), null,
    "контейнер кнопок .pult-wave__controls создан");
  assert.strictEqual(pultWaveWrap.querySelector(".pult-wave__ctrl"), null,
    "кнопки .pult-wave__ctrl созданы");
  assert.strictEqual(vizFocus.pultControls, undefined,
    "публичное поле pultControls больше не должно существовать");
  assert.strictEqual(pultWaveWrap.children.length, 1,
    "init добавил лишние DOM-элементы в полосу «Пульта»");
});

test("dblclick по «Карточкам» добавляет .is-focused, повторный — снимает", () => {
  assert.ok(!cardsVisualizer.classList.contains("is-focused"), "преусловие: без фокуса");
  cardsVisualizer.dispatch("dblclick", {});
  assert.ok(cardsVisualizer.classList.contains("is-focused"),
    "dblclick не выделил визуализатор");

  cardsVisualizer.dispatch("dblclick", {});
  assert.ok(!cardsVisualizer.classList.contains("is-focused"),
    "повторный dblclick не снял выделение");
});

test("клик вне контура виджета снимает выделение", () => {
  cardsVisualizer.dispatch("dblclick", {});
  assert.ok(cardsVisualizer.classList.contains("is-focused"));

  // Клик по постороннему узлу — выделение снято.
  documentClick(outsideNode);
  assert.ok(!cardsVisualizer.classList.contains("is-focused"),
    "клик вне не снял выделение");

  // Клик по элементу внутри виджета выделение сохраняет.
  cardsVisualizer.dispatch("dblclick", {});
  documentClick(slider);
  assert.ok(cardsVisualizer.classList.contains("is-focused"),
    "клик по ползунку внутри виджета снял выделение");
  documentClick(outsideNode);
});

test("dblclick по «Пульту»: .is-focused без кнопок, клик вне — снятие", () => {
  const before = pultWaveWrap.children.length;
  pultWaveWrap.dispatch("dblclick", {});
  assert.ok(pultWaveWrap.classList.contains("is-focused"), "полоса не выделена");
  assert.strictEqual(pultWaveWrap.children.length, before,
    "фокус-режим добавил DOM-элементы в полосу");
  assert.strictEqual(pultWaveWrap.querySelector(".pult-wave__controls"), null,
    "в фокус-режиме появился контейнер кнопок");
  assert.strictEqual(pultWaveWrap.querySelector(".pult-wave__ctrl"), null,
    "в фокус-режиме появились кнопки");

  documentClick(outsideNode);
  assert.ok(!pultWaveWrap.classList.contains("is-focused"),
    "клик вне не снял выделение с полосы");
});

test("публичный API выделения: setFocused/isFocused/clearFocus", () => {
  vizFocus.setFocused(pultWaveWrap, true);
  assert.strictEqual(vizFocus.isFocused(pultWaveWrap), true, "setFocused не включил фокус");
  assert.ok(pultWaveWrap.classList.contains("is-focused"));

  vizFocus.clearFocus();
  assert.strictEqual(vizFocus.isFocused(pultWaveWrap), false, "clearFocus не снял фокус");
  assert.ok(!pultWaveWrap.classList.contains("is-focused"));

  // Фокус один на приложение: включение «Карточек» снимает «Пульт».
  vizFocus.setFocused(pultWaveWrap, true);
  vizFocus.setFocused(cardsVisualizer, true);
  assert.strictEqual(vizFocus.isFocused(pultWaveWrap), false,
    "фокус остался на «Пульте» одновременно с «Карточками»");
  assert.strictEqual(vizFocus.isFocused(cardsVisualizer), true);
  vizFocus.clearFocus();
});

test("Enter на виджете дублирует dblclick, Enter с вложенного элемента — нет", () => {
  pultWaveWrap.dispatch("keydown", { key: "Enter", target: pultWaveWrap });
  assert.ok(pultWaveWrap.classList.contains("is-focused"),
    "Enter не включил фокус-режим");

  // Enter с ползунка (target ≠ виджет) фокус-режим не переключает.
  cardsVisualizer.dispatch("dblclick", {}); // включим и «Карточки» для чистоты
  assert.ok(!pultWaveWrap.classList.contains("is-focused"),
    "фокус «Пульта» не снялся при включении «Карточек» (фокус должен быть один)");
  cardsVisualizer.dispatch("keydown", { key: "Enter", target: slider });
  assert.ok(cardsVisualizer.classList.contains("is-focused"),
    "Enter с ползунка снял фокус-режим");

  // Повторный Enter на виджете выключает фокус-режим.
  cardsVisualizer.dispatch("keydown", { key: "Enter", target: cardsVisualizer });
  assert.ok(!cardsVisualizer.classList.contains("is-focused"),
    "повторный Enter не выключил фокус-режим");
  documentClick(outsideNode);
});

test("hint: таймер, тексты обеих компоновок, гашение и скрытие в фокусе", () => {
  // Долгое наведение на «Карточки»: таймер взведён, подсказки ещё нет.
  cardsVisualizer.dispatch("pointerenter", {});
  assert.ok(!vizFocus.isHintVisible(), "подсказка видна до истечения таймера");

  runTimers();
  assert.ok(vizFocus.isHintVisible(), "подсказка не появилась после 1 с наведения");
  assert.strictEqual(cardsVisualizer.querySelector(".viz-hint").textContent,
    "Двойной клик — управление",
    "у «Карточек» фокус открывает тайм-машину — подсказка про управление");

  // Уход курсора гасит подсказку.
  cardsVisualizer.dispatch("pointerleave", {});
  assert.ok(!vizFocus.isHintVisible(), "pointerleave не скрыл подсказку");

  // «Пульт»: фокус открывает тайм-машину — та же подсказка про управление.
  pultWaveWrap.dispatch("pointerenter", {});
  runTimers();
  assert.ok(vizFocus.isHintVisible(), "подсказка «Пульта» не появилась");
  assert.strictEqual(pultWaveWrap.querySelector(".viz-hint").textContent,
    "Двойной клик — управление",
    "у «Пульта» фокус открывает инструменты — подсказка про управление");
  pultWaveWrap.dispatch("pointerleave", {});

  // Повторное наведение + клик — тоже гасит.
  pultWaveWrap.dispatch("pointerenter", {});
  runTimers();
  assert.ok(vizFocus.isHintVisible());
  pultWaveWrap.dispatch("pointerdown", {});
  assert.ok(!vizFocus.isHintVisible(), "pointerdown не скрыл подсказку");

  // В фокус-режиме подсказка не показывается: выделение уже включено.
  pultWaveWrap.dispatch("dblclick", {});
  pultWaveWrap.dispatch("pointerenter", {});
  runTimers();
  assert.ok(!vizFocus.isHintVisible(),
    "подсказка показалась в фокус-режиме");
  documentClick(outsideNode);
});

test("drag-отмотка не конфликтует с dblclick: clip-режим живёт поверх фокуса", () => {
  // Двойной клик по шкале (в clip-режиме так задают границы) не должен
  // ломать фокус-режим и наоборот: dblclick по виджету не трогает
  // clip-состояние (оно в замыкании timemachine.js, не в DOM-классах).
  cardsVisualizer.dispatch("dblclick", {});
  assert.ok(cardsVisualizer.classList.contains("is-focused"));

  // pointerdown по шкале (drag-отмотка) не снимает фокус: слушатель
  // document click не вызывается pointerdown'ом.
  cardsVisualizer.dispatch("pointerdown", { target: slider });
  assert.ok(cardsVisualizer.classList.contains("is-focused"),
    "drag по ползунку снял фокус-режим");

  // Слайдер остаётся в DOM и доступен (CSS прячет только вне фокуса).
  assert.ok(pultWaveWrap.querySelector("#pult-wave") || cardsVisualizer.querySelector("#timemachine"));
  documentClick(outsideNode);
});

test("dispose: снимает слушатели и подсказку, контролов не остаётся", () => {
  const before = (documentListeners.click || []).length;
  vizFocus.dispose();
  assert.strictEqual((documentListeners.click || []).length, before - 1,
    "слушатель document click не снят");

  // Контейнера кнопок не было и нет (B12), подсказка удалена.
  assert.strictEqual(pultWaveWrap.querySelector(".pult-wave__controls"), null,
    "после dispose в полосе есть контейнер кнопок");
  assert.strictEqual(pultWaveWrap.querySelector(".pult-wave__ctrl"), null,
    "после dispose в полосе есть кнопки");
  assert.strictEqual(pultWaveWrap.querySelector(".viz-hint"), null,
    "после dispose подсказка осталась в разметке");

  // Клик вне больше ничего не делает (фокус уже снят, слушателя нет).
  cardsVisualizer.dispatch("dblclick", {});
  documentClick(outsideNode);
  assert.ok(cardsVisualizer.classList.contains("is-focused"),
    "после dispose клик вне снял выделение (слушатель остался)");
  cardsVisualizer.classList.remove("is-focused");
});

/* --------------------------------------------------------------------------
   Статические проверки (разметка/CSS/подключение)
   -------------------------------------------------------------------------- */

test("index.html: виджеты фокусируемы, инструменты «Пульта» статичны, скрипт до main.js", () => {
  const html = read("index.html");
  assert.ok(/class="mini-visualizer"[^>]*tabindex="0"/.test(html),
    "mini-visualizer без tabindex");
  assert.ok(/id="pult-wave-wrap"[^>]*tabindex="0"/.test(html) ||
    /tabindex="0"[^>]*id="pult-wave-wrap"/.test(html) ||
    /class="pult-player__wave"[^>]*tabindex="0"/.test(html),
    "pult-wave-wrap без tabindex");
  assert.ok(html.indexOf("pult-wave__controls") === -1,
    "в разметке остался контейнер кнопок .pult-wave__controls");
  assert.ok(html.indexOf("pult-wave__ctrl") === -1,
    "в разметке остались кнопки .pult-wave__ctrl");
  // №26: инструменты тайм-машины «Пульта» — статичные узлы внутри полосы,
  // их показывает CSS по .is-focused (модуль фокуса DOM не создаёт).
  const waveStart = html.indexOf('id="pult-wave-wrap"');
  const waveEnd = html.indexOf("</footer>", waveStart);
  const wave = html.slice(waveStart, waveEnd);
  [
    'id="pult-timemachine"',
    'id="pult-timemachine-live"',
    'id="pult-timemachine-lag"',
    'id="pult-timemachine-export"',
    'id="pult-timemachine-clip"',
    'id="pult-timemachine-clip-layer"',
    'id="pult-timemachine-clip-start"',
    'id="pult-timemachine-clip-end"',
    'class="pult-wave__tm"',
  ].forEach((needle) => assert.ok(wave.indexOf(needle) !== -1,
    "в полосе «Пульта» нет " + needle));
  // 3.20.23: LIVE — прямой потомок #pult-wave-wrap, а не участник flex-полосы
  // .pult-wave__tm: идёт до полосы и без обёртки-div между полосой и кнопкой.
  const liveAt = wave.indexOf('id="pult-timemachine-live"');
  const tmAt = wave.indexOf('class="pult-wave__tm"');
  const waveTagEnd = wave.indexOf(">") + 1;
  assert.ok(liveAt !== -1 && tmAt !== -1 && liveAt < tmAt,
    "LIVE должен идти до .pult-wave__tm (прямой потомок #pult-wave-wrap)");
  assert.ok(!/<div\b/.test(wave.slice(waveTagEnd, liveAt)),
    "между #pult-wave-wrap и LIVE не должно быть обёртки");
  assert.strictEqual(html.split('id="pult-timemachine-live"').length - 1, 1,
    "id=\"pult-timemachine-live\" должен встречаться один раз");
  assert.ok(/data-pult-icon="export"/.test(wave), "у WAV нет SVG-иконки «Пульта»");
  assert.ok(/data-pult-icon="scissors"/.test(wave), "у «Фрагмента» нет SVG-иконки с ножницами");
  const scriptAt = html.indexOf('src="js/ui/viz-focus.js"');
  assert.ok(scriptAt !== -1, "viz-focus.js не подключён");
  const mainAt = html.indexOf('src="js/main.js"');
  assert.ok(scriptAt < mainAt, "viz-focus.js подключён после main.js");
});

test("js/ui/viz-focus.js: механизм выделения есть, кнопок/паузы нет", () => {
  const source = read("js/ui/viz-focus.js");
  assert.ok(source.indexOf("is-focused") !== -1, "нет класса .is-focused");
  assert.ok(source.indexOf('addEventListener("click", onDocumentClick)') !== -1,
    "нет снятия выделения кликом вне");
  assert.ok(source.indexOf("dblclick") !== -1, "нет обработчика двойного клика");
  assert.ok(source.indexOf("keydown") !== -1, "нет Enter-дублирования");
  // В комментариях имя контейнера допустимо (объясняет, чего больше нет),
  // поэтому проверяем именно создание DOM, а не любое упоминание строки.
  assert.ok(source.indexOf('class: "pult-wave__controls"') === -1,
    "модуль всё ещё создаёт контейнер кнопок");
  assert.ok(source.indexOf('class: "pult-wave__ctrl') === -1,
    "модуль всё ещё создаёт кнопки полосы");
  assert.ok(source.indexOf("pult-wave--paused") === -1,
    "модуль всё ещё управляет паузой визуализации");
  assert.ok(source.indexOf("setPultPrefs") === -1,
    "модуль всё ещё меняет режим волны");
});

test("css/layouts/cards.css: вне фокуса элементы тайм-машины скрыты, .is-focused и .viz-hint есть", () => {
  const css = read("css/layouts/cards.css");
  assert.ok(css.indexOf(".mini-visualizer:not(.is-focused) .timemachine") !== -1,
    "нет скрытия ползунка вне фокуса");
  assert.ok(css.indexOf(".mini-visualizer:not(.is-focused) .timemachine-live-wrap") !== -1,
    "нет скрытия LIVE вне фокуса");
  assert.ok(css.indexOf(".mini-visualizer:not(.is-focused) .timemachine-export") !== -1,
    "нет скрытия «⤓ WAV» вне фокуса");
  assert.ok(css.indexOf(".mini-visualizer:not(.is-focused) .timemachine-clip") !== -1,
    "нет скрытия «✂ Фрагмент» вне фокуса");
  assert.ok(css.indexOf(".mini-visualizer.is-focused") !== -1,
    "нет акцентного состояния .is-focused");
  assert.ok(css.indexOf(".viz-hint") !== -1, "нет стилей подсказки .viz-hint");
  assert.ok(css.indexOf('html[data-theme="light"] .viz-hint') !== -1,
    "нет светлой пары подсказки");
});

test("css/layouts/cards.css: BUG[8] — LIVE видна при звучании буфера и вне фокуса", () => {
  const css = read("css/layouts/cards.css");
  // Исключение №26 для LIVE: класс-модификатор от ui/timemachine.js.
  assert.ok(css.indexOf(".mini-visualizer.is-buffer-live .timemachine-live") !== -1,
    "нет правила .is-buffer-live для LIVE");
  assert.ok(
    /\.mini-visualizer\.is-buffer-live\s+\.timemachine-live\s*\{\s*visibility:\s*visible;?\s*\}/.test(css),
    "правило LIVE не делает кнопку видимой (visibility: visible)");
  // Исключение только для LIVE: бейдж и кнопки не должны попасть в него.
  assert.ok(css.indexOf(".mini-visualizer.is-buffer-live .timemachine-lag") === -1,
    "бейдж отставания не должен попадать в LIVE-исключение");
  assert.ok(css.indexOf(".mini-visualizer.is-buffer-live .timemachine-export") === -1,
    "«⤓ WAV» не должен попадать в LIVE-исключение");
  assert.ok(css.indexOf(".mini-visualizer.is-buffer-live .timemachine-clip") === -1,
    "«✂ Фрагмент» не должен попадать в LIVE-исключение");
  // Скрытие вне фокуса для остальных элементов остаётся.
  assert.ok(css.indexOf(".mini-visualizer:not(.is-focused) .timemachine-lag") !== -1,
    "бейдж отставания должен оставаться скрытым вне фокуса");
  // Источник класса: ui/timemachine.js ставит/снимает его по isBufferPlaying().
  const source = read("js/ui/timemachine.js");
  assert.ok(source.indexOf("is-buffer-live") !== -1,
    "ui/timemachine.js не управляет классом .is-buffer-live");
  assert.ok(source.indexOf("isBufferPlaying") !== -1,
    "ui/timemachine.js не читает isBufferPlaying()");
});

test("css/layouts/console.css: рамка, подсказка, полоса тайм-машины, без старых кнопок/паузы", () => {
  const css = read("css/layouts/console.css");
  assert.ok(css.indexOf(".pult-player__wave.is-focused") !== -1,
    "нет фокус-состояния полосы «Пульта»");
  assert.ok(css.indexOf(".pult-player__wave .viz-hint") !== -1,
    "нет подсказки для полосы «Пульта»");
  // №26: полоса инструментов скрыта вне фокуса и открывается классом.
  assert.ok(css.indexOf(".pult-wave__tm ") !== -1, "нет полосы .pult-wave__tm");
  assert.ok(css.indexOf(".pult-player__wave.is-focused .pult-wave__tm") !== -1,
    "полоса инструментов не открывается фокус-режимом");
  assert.ok(/\.pult-player__wave\.is-focused \.pult-wave__tm \{\s*visibility:\s*visible/.test(css),
    "полоса инструментов не делается видимой в фокусе");
  // BUG[8]: LIVE доступна вне фокуса, пока звучит буфер (как у «Карточек»).
  assert.ok(css.indexOf(".pult-player__wave.is-buffer-live .pult-wave__tm-btn--live") !== -1,
    "нет LIVE-исключения для полосы «Пульта»");
  // 3.20.23: LIVE вынесен из полосы в левый верхний угол #pult-wave-wrap:
  // absolute top 2px/left 8px, в покое скрыт; показывают фокус и .is-buffer-live.
  const liveRule = (css.match(/#pult-root \.pult-wave__tm-btn--live \{([^}]*)\}/) || [])[1] || "";
  assert.ok(/position:\s*absolute/.test(liveRule), "LIVE не спозиционирован абсолютно");
  assert.ok(/top:\s*2px/.test(liveRule), "LIVE не в верхнем углу (top: 2px)");
  assert.ok(/left:\s*8px/.test(liveRule), "LIVE не у левого края (left: 8px)");
  assert.ok(/visibility:\s*hidden/.test(liveRule), "LIVE должен быть скрыт вне фокуса/буфера");
  assert.ok(css.indexOf("#pult-root .pult-player__wave.is-focused .pult-wave__tm-btn--live { visibility: visible; }") !== -1,
    "в фокус-режиме LIVE не показывается");
  assert.ok(css.includes(":has(.pult-wave__tm-btn--live:not([hidden])) .pult-wave__tm { left: 44px; }"),
    "полоса .pult-wave__tm не уступает место LIVE — ползунок перекрыт");
  // Светлая пара обязательна для новых элементов.
  assert.ok(/html\[data-theme="light"\]\[data-layout="console"\] \.pult-wave__tm-btn/.test(css),
    "нет светлой пары для кнопок полосы «Пульта»");
  assert.ok(css.indexOf(".pult-wave__controls") === -1,
    "в CSS остался контейнер кнопок .pult-wave__controls");
  assert.ok(css.indexOf(".pult-wave__ctrl") === -1, "в CSS остались стили кнопок");
  assert.ok(css.indexOf(".pult-wave--paused") === -1, "в CSS осталось состояние паузы");
});

test("js/ui/pult/player.js: drawWave без гейта паузы (кнопка удалена)", () => {
  const source = read("js/ui/pult/player.js");
  assert.ok(source.indexOf("function drawWave(analysis)") !== -1,
    "drawWave не найден");
  assert.ok(source.indexOf("pult-wave--paused") === -1,
    "drawWave всё ещё знает про удалённую паузу визуализации");
});

test("viz-focus не создаёт контролов и не заводит второго rAF (№26)", () => {
  const source = read("js/ui/viz-focus.js");
  // Узлы тайм-машины статичны в index.html: модуль фокуса только класс.
  assert.ok(source.indexOf("pult-timemachine") === -1,
    "viz-focus создаёт/ищет контролы «Пульта» вместо CSS-показа");
  assert.ok(source.indexOf("requestAnimationFrame") === -1,
    "viz-focus завёл собственный rAF");
  assert.ok(source.indexOf("MR.timemachine") === -1,
    "viz-focus дублирует логику тайм-машины");
});

test("main.js: init/dispose viz-focus подключены", () => {
  const source = read("js/main.js");
  assert.ok(source.indexOf("MR.vizFocus.init()") !== -1, "нет init в boot");
  assert.ok(source.indexOf("MR.vizFocus.dispose()") !== -1, "нет dispose в cleanup");
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

if (failures.length) {
  console.error("\n" + passed + " passed, " + failures.length + " failed");
  failures.forEach((failure) => console.error(failure.error.stack || failure.error));
  process.exit(1);
}

console.log("\n" + passed + " passed, 0 failed");
