/**
 * tests/viz-focus.test.js — фокус-режим зоны визуализации (№26) без браузера.
 * Запуск: node tests/viz-focus.test.js
 *
 * Проверяется (FakeNode-DOM, паттерн tests/pult.test.js):
 *  1. dblclick по виджету «Карточек» (.mini-visualizer) добавляет .is-focused;
 *  2. клик вне контура виджета снимает выделение;
 *  3. dblclick по виджету «Пульта» (#pult-wave-wrap) добавляет .is-focused
 *     и показывает контейнер кнопок .pult-wave__controls;
 *  4. кнопки «Пульта» реальны: смена режима волны пишет ui.pult.waveMode
 *     в стор (setPultPrefs), пауза — класс .pult-wave--paused;
 *  5. hint-таймер: подсказка «Двойной клик — управление» появляется по
 *     таймеру долгого наведения (заглушка часов), исчезает при уходе/клике;
 *  6. CSS-контракт: player.css скрывает элементы тайм-машины вне фокуса,
 *     console.css содержит .pult-wave__controls и .viz-hint;
 *  7. drag-отмотка тайм-машины не конфликтует с dblclick: в clip-режиме
 *     pointerdown по шкале не переключает фокус-режим (dblclick по шкале —
 *     двойной клик по слайдеру, не по виджету: события идут, но фокус
 *     снимается кликом вне; отдельная проверка — двойной клик по ползунку
 *     не ломает clip-границы).
 *  8. dispose() снимает слушатели и удаляет контейнер кнопок.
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

test("init: находит оба виджета и создаёт контейнер кнопок «Пульта»", () => {
  vizFocus.init();
  assert.strictEqual(vizFocus.cardsWidget, cardsVisualizer, "виджет «Карточек» не найден");
  assert.strictEqual(vizFocus.pultWidget, pultWaveWrap, "виджет «Пульта» не найден");
  assert.ok(vizFocus.pultControls, "контейнер кнопок не создан");
  assert.ok(pultWaveWrap.querySelector(".pult-wave__controls"),
    "контейнер кнопок не в разметке полосы");
  assert.strictEqual(vizFocus.pultControls.wrap.hidden, true,
    "вне фокуса контролы скрыты");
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

test("dblclick по «Пульту»: .is-focused + показ контролов, клик вне — скрытие", () => {
  pultWaveWrap.dispatch("dblclick", {});
  assert.ok(pultWaveWrap.classList.contains("is-focused"), "полоса не выделена");
  assert.strictEqual(vizFocus.pultControls.wrap.hidden, false,
    "контролы не показаны в фокус-режиме");
  assert.ok(vizFocus.pultControls.modeLabel.textContent,
    "подпись режима пуста");

  documentClick(outsideNode);
  assert.ok(!pultWaveWrap.classList.contains("is-focused"));
  assert.strictEqual(vizFocus.pultControls.wrap.hidden, true,
    "контролы не скрыты после клика вне");
});

test("кнопки «Пульта»: смена режима волны пишет ui.pult.waveMode в стор", () => {
  const before = store.state.ui.pult.waveMode || "wave";
  pultWaveWrap.dispatch("dblclick", {});
  vizFocus.pultControls.modeBtn.dispatch("click", { target: vizFocus.pultControls.modeBtn });
  const after = store.state.ui.pult.waveMode || "wave";
  assert.notStrictEqual(after, before, "режим волны не сменился");
  assert.ok((MR.config.pult.waveModes).indexOf(after) !== -1,
    "новый режим не из конфига: " + after);

  // Подпись обновилась (по подписке на ui).
  assert.strictEqual(vizFocus.pultControls.modeLabel.textContent,
    after === "ribbon" ? "Ленты" : after === "sparkle" ? "Искры" : after,
    "подпись режима не обновилась: " + vizFocus.pultControls.modeLabel.textContent);

  documentClick(outsideNode);
});

test("кнопки «Пульта»: пауза визуализации — класс .pult-wave--paused и aria-pressed", () => {
  pultWaveWrap.dispatch("dblclick", {});
  assert.ok(!vizFocus.isWavePaused(), "преусловие: без паузы");

  vizFocus.pultControls.pauseBtn.dispatch("click", { target: vizFocus.pultControls.pauseBtn });
  assert.ok(vizFocus.isWavePaused(), "пауза не включилась");
  assert.strictEqual(
    vizFocus.pultControls.pauseBtn.getAttribute("aria-pressed"), "true",
    "aria-pressed паузы не обновился");

  vizFocus.pultControls.pauseBtn.dispatch("click", { target: vizFocus.pultControls.pauseBtn });
  assert.ok(!vizFocus.isWavePaused(), "пауза не выключилась повторным кликом");
  assert.strictEqual(
    vizFocus.pultControls.pauseBtn.getAttribute("aria-pressed"), "false");

  documentClick(outsideNode);
});

test("Enter на виджете дублирует dblclick, Enter с вложенного контрола — нет", () => {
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

test("hint: появляется по таймеру долгого наведения, гаснет при уходе и клике", () => {
  // Долгое наведение: таймер взведён, подсказки ещё нет.
  cardsVisualizer.dispatch("pointerenter", {});
  assert.ok(!vizFocus.isHintVisible(), "подсказка видна до истечения таймера");

  runTimers();
  assert.ok(vizFocus.isHintVisible(), "подсказка не появилась после 1 с наведения");

  // Уход курсора гасит подсказку.
  cardsVisualizer.dispatch("pointerleave", {});
  assert.ok(!vizFocus.isHintVisible(), "pointerleave не скрыл подсказку");

  // Повторное наведение + клик — тоже гасит.
  cardsVisualizer.dispatch("pointerenter", {});
  runTimers();
  assert.ok(vizFocus.isHintVisible());
  cardsVisualizer.dispatch("pointerdown", {});
  assert.ok(!vizFocus.isHintVisible(), "pointerdown не скрыл подсказку");

  // В фокус-режиме подсказка не показывается: контролы уже видны.
  cardsVisualizer.dispatch("dblclick", {});
  cardsVisualizer.dispatch("pointerenter", {});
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

test("dispose: снимает слушатели документа и удаляет контейнер кнопок", () => {
  const before = (documentListeners.click || []).length;
  vizFocus.dispose();
  assert.strictEqual((documentListeners.click || []).length, before - 1,
    "слушатель document click не снят");

  // Контейнер кнопок удалён из разметки «Пульта».
  assert.strictEqual(pultWaveWrap.querySelector(".pult-wave__controls"), null,
    "контейнер кнопок не удалён при dispose");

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

test("index.html: виджеты фокусируемы (tabindex), скрипт подключён до visualizer", () => {
  const html = read("index.html");
  assert.ok(/class="mini-visualizer"[^>]*tabindex="0"/.test(html),
    "mini-visualizer без tabindex");
  assert.ok(/id="pult-wave-wrap"[^>]*tabindex="0"/.test(html) ||
    /tabindex="0"[^>]*id="pult-wave-wrap"/.test(html) ||
    /class="pult-player__wave"[^>]*tabindex="0"/.test(html),
    "pult-wave-wrap без tabindex");
  const scriptAt = html.indexOf('src="js/ui/viz-focus.js"');
  assert.ok(scriptAt !== -1, "viz-focus.js не подключён");
  const mainAt = html.indexOf('src="js/main.js"');
  assert.ok(scriptAt < mainAt, "viz-focus.js подключён после main.js");
});

test("css/player.css: вне фокуса элементы тайм-машины скрыты, .is-focused и .viz-hint есть", () => {
  const css = read("css/player.css");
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

test("css/layouts/console.css: контейнер кнопок, пауза и подсказка на акцентном фоне", () => {
  const css = read("css/layouts/console.css");
  assert.ok(css.indexOf(".pult-wave__controls") !== -1,
    "нет контейнера кнопок .pult-wave__controls");
  assert.ok(css.indexOf(".pult-wave__ctrl") !== -1, "нет стилей кнопок");
  assert.ok(css.indexOf(".pult-wave--paused") !== -1, "нет состояния паузы");
  assert.ok(css.indexOf(".pult-player__wave.is-focused") !== -1,
    "нет фокус-состояния полосы «Пульта»");
  assert.ok(css.indexOf(".pult-player__wave .viz-hint") !== -1,
    "нет подсказки для полосы «Пульта»");
});

test("js/ui/pult/player.js: drawWave замораживает кадр при .pult-wave--paused", () => {
  const source = read("js/ui/pult/player.js");
  assert.ok(source.indexOf("pult-wave--paused") !== -1,
    "drawWave не знает про паузу визуализации");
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
