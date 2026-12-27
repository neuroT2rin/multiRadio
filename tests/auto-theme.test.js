/**
 * tests/auto-theme.test.js — авто-тема по prefers-color-scheme (P0, §17).
 * Запуск: node tests/auto-theme.test.js
 *
 * Проверяется ui/theme.js с управляемой заглушкой matchMedia и store:
 *  - setTheme('auto') + системная тёмная → data-theme="dark";
 *  - смена системной схемы на светлую при auto → data-theme="light" (на лету);
 *  - setTheme('dark'/'light') игнорирует matchMedia;
 *  - кнопка циклит dark → light → auto → dark, подписи отражают режим;
 *  - hydrate с 'auto' сохраняет режим, неизвестное значение → 'dark';
 *  - снимок сохраняет 'auto' (переживает reload);
 *  - dispose снимает подписку стора и слушатель matchMedia.
 */
"use strict";

const path = require("path");
const assert = require("assert");
const fs = require("fs");

/* --------------------------------------------------------------------------
   Минимальное окружение браузера (по образцу store.test.js / ui-space-modal).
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

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag || "").toUpperCase();
    this.id = "";
    this.className = "";
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.style = { removeProperty() {}, setProperty() {} };
    const classes = new Set();
    this.classList = {
      add(name) { classes.add(String(name)); },
      remove(name) { classes.delete(String(name)); },
      contains(name) { return classes.has(String(name)); },
      toggle(name) {
        if (classes.has(String(name))) classes.delete(String(name));
        else classes.add(String(name));
        return classes.has(String(name));
      },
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

  /** Дергает слушателей события change — как реальный matchMedia. */
  dispatchChange() {
    const event = { type: "change", matches: this._matches };
    (this.listeners.change || []).slice().forEach((handler) => handler(event));
  }

  focus() {
    this.focusCalls += 1;
    fakeDocument.activeElement = this;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "id") this.id = String(value);
    if (name === "class") this.className = String(value);
    if (name === "title") this.title = String(value);
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null;
  }

  removeAttribute(name) {
    delete this.attributes[name];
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
}

/* Заглушка matchMedia: один запрос (prefers-color-scheme: dark),
   значение переключается тестом, слушатели снимаются removeEventListener. */
let schemeDark = false;
const schemeMedia = {
  get matches() { return schemeDark; },
  media: "(prefers-color-scheme: dark)",
  addEventListener(type, handler) {
    (this.listeners = this.listeners || {})[type] =
      (this.listeners[type] || []).concat(handler);
  },
  removeEventListener(type, handler) {
    const list = (this.listeners && this.listeners[type]) || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  },
  dispatchChange() {
    const handlers = ((this.listeners && this.listeners.change) || []).slice();
    const event = { type: "change", matches: schemeDark };
    handlers.forEach((handler) => handler(event));
  },
  listenerCount() {
    return ((this.listeners && this.listeners.change) || []).length;
  },
};

let matchMediaAvailable = true;
/* Ограничение движения для проверки волны темы (ui/theme.js). */
let reduceMotion = false;
global.matchMedia = function (query) {
  if (!matchMediaAvailable) return null;
  if (query === "(prefers-color-scheme: dark)") return schemeMedia;
  if (query === "(prefers-reduced-motion: reduce)") {
    return { matches: reduceMotion, addEventListener() {}, removeEventListener() {} };
  }
  return { matches: false, addEventListener() {}, removeEventListener() {} };
};

const html = new FakeNode("html");
html.setAttribute("data-theme", "dark");
// dataset.theme в реальном DOM зеркалит атрибут data-theme — синхронизируем.
Object.defineProperty(html.dataset, "theme", {
  get: () => html.getAttribute("data-theme"),
  set: (value) => { html.setAttribute("data-theme", String(value)); },
});
const meta = new FakeNode("meta");
meta.setAttribute("name", "theme-color");
const themeButton = new FakeNode("button");
themeButton.setAttribute("id", "theme-toggle");
const themeIcon = new FakeNode("span");
themeIcon.setAttribute("id", "theme-icon");
const pultThemeButton = new FakeNode("button");
pultThemeButton.setAttribute("id", "pult-theme");

const fakeDocument = {
  documentElement: html,
  body: new FakeNode("body"),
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
  querySelector(selector) {
    if (selector === 'meta[name="theme-color"]') return meta;
    return null;
  },
};
global.document = fakeDocument;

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

/* dom-заглушка: theme.js нужны только кнопка, иконка и meta. */
MR.dom = {
  $: (selector) => {
    if (selector === "#theme-toggle") return themeButton;
    if (selector === "#theme-icon") return themeIcon;
    if (selector === "#pult-theme") return pultThemeButton;
    return null;
  },
  $$: () => [],
  el: MR.utils.el,
};

let paletteApplyCalls = 0;
MR.wallpaper = {
  apply() { paletteApplyCalls += 1; },
};

const commands = {};
MR.commands = {
  register(name, handler) { commands[name] = handler; },
  run(name, payload) { commands[name] && commands[name](payload); },
};

require(path.join(root, "js/ui/theme.js"));
MR.themeUI.init();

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

function dataTheme() {
  return html.getAttribute("data-theme");
}

/** Кнопка: title пишется и как свойство, и как атрибут — читаем оба. */
function buttonTitle() {
  return themeButton.title || themeButton.getAttribute("title") || "";
}

function buttonAriaLabel() {
  return themeButton.getAttribute("aria-label") || "";
}

function setScheme(dark) {
  schemeDark = Boolean(dark);
}

console.log("\nАвто-тема (prefers-color-scheme)");

test("по умолчанию режим dark и data-theme=dark при тёмной системе", () => {
  setScheme(true);
  store.setTheme("dark");
  MR.themeUI.apply();
  assert.strictEqual(store.state.ui.theme, "dark");
  assert.strictEqual(dataTheme(), "dark");
});

test("setTheme('auto') + системная тёмная → data-theme=dark", () => {
  setScheme(true);
  store.setTheme("auto");
  assert.strictEqual(store.state.ui.theme, "auto");
  assert.strictEqual(dataTheme(), "dark");
  assert.strictEqual(MR.themeUI.effectiveTheme(), "dark");
});

test("setTheme('auto') + системная светлая → data-theme=light", () => {
  setScheme(false);
  store.setTheme("auto");
  assert.strictEqual(dataTheme(), "light");
  assert.strictEqual(MR.themeUI.effectiveTheme(), "light");
});

test("смена системной схемы на светлую при auto меняет data-theme на лету", () => {
  setScheme(true);
  store.setTheme("auto");
  assert.strictEqual(dataTheme(), "dark");

  setScheme(false);
  schemeMedia.dispatchChange();
  assert.strictEqual(dataTheme(), "light", "слушатель matchMedia переключил тему");

  setScheme(true);
  schemeMedia.dispatchChange();
  assert.strictEqual(dataTheme(), "dark", "и обратно в тёмную");
});

test("смена системной схемы при light не трогает data-theme", () => {
  setScheme(true);
  store.setTheme("light");
  assert.strictEqual(dataTheme(), "light");

  setScheme(false);
  schemeMedia.dispatchChange();
  assert.strictEqual(dataTheme(), "light", "ручной режим не слушает систему");
});

test("setTheme('dark') игнорирует matchMedia (светлая система)", () => {
  setScheme(false);
  store.setTheme("dark");
  assert.strictEqual(dataTheme(), "dark");
  assert.strictEqual(store.state.ui.theme, "dark");
});

test("кнопка переключает только тёмную и светлую (auto — из настроек)", () => {
  store.setTheme("dark");
  MR.commands.run("ui:theme");
  assert.strictEqual(store.state.ui.theme, "light");
  MR.commands.run("ui:theme");
  assert.strictEqual(store.state.ui.theme, "dark");
  MR.commands.run("ui:theme");
  assert.strictEqual(store.state.ui.theme, "light",
    "цикл остаётся двухшаговым: auto через кнопку не выбирается");
  // Из auto кнопка уходит в ручной режим (dark), а не «прыгает» по системе.
  store.setTheme("auto");
  MR.commands.run("ui:theme");
  assert.strictEqual(store.state.ui.theme, "dark");
});

test("подписи кнопки и иконка отражают текущий режим (включая auto)", () => {
  setScheme(true);

  store.setTheme("dark");
  assert.strictEqual(themeIcon.textContent, "☾", "иконка тёмного режима");
  assert.ok(buttonTitle().indexOf("Тёмная тема") !== -1,
    "заголовок называет текущий режим");
  assert.ok(buttonAriaLabel().indexOf("Тёмная") !== -1);

  store.setTheme("light");
  assert.strictEqual(themeIcon.textContent, "☀", "иконка светлого режима");
  assert.ok(buttonTitle().indexOf("Светлая тема") !== -1);
  assert.strictEqual(themeButton.getAttribute("aria-pressed"), "true");

  store.setTheme("auto");
  assert.strictEqual(themeIcon.textContent, "◐", "иконка системного режима");
  assert.ok(buttonTitle().indexOf("Как в системе") !== -1,
    "заголовок называет режим auto");
  assert.strictEqual(themeButton.getAttribute("aria-pressed"), "false",
    "auto — не «нажатое» состояние переключателя");
});

test("meta theme-color следует за фактической темой при auto", () => {
  setScheme(false);
  store.setTheme("auto");
  assert.strictEqual(dataTheme(), "light");
  assert.strictEqual(meta.getAttribute("content"), "#eef3f9");

  setScheme(true);
  schemeMedia.dispatchChange();
  assert.strictEqual(dataTheme(), "dark");
  assert.strictEqual(meta.getAttribute("content"), "#060a14");
});

test("colorScheme на <html> равен фактической теме", () => {
  setScheme(false);
  store.setTheme("auto");
  assert.strictEqual(html.style.colorScheme, "light");
  store.setTheme("dark");
  assert.strictEqual(html.style.colorScheme, "dark");
});

test("смена системной схемы при auto пересчитывает акценты фона", () => {
  paletteApplyCalls = 0;
  setScheme(true);
  store.setTheme("auto");
  paletteApplyCalls = 0;
  setScheme(false);
  schemeMedia.dispatchChange();
  assert.strictEqual(paletteApplyCalls, 1,
    "wallpaper.apply вызван один раз при смене схемы");
});

test("hydrate с 'auto' сохраняет режим", () => {
  const stations = store.serialize().stations;
  store.hydrate({ version: 2, stations: stations, ui: { theme: "auto" } });
  assert.strictEqual(store.state.ui.theme, "auto");
  setScheme(false);
  MR.themeUI.apply();
  assert.strictEqual(dataTheme(), "light", "режим auto применён по системе");
});

test("hydrate с неизвестной темой откатывается к dark", () => {
  const stations = store.serialize().stations;
  store.hydrate({ version: 2, stations: stations, ui: { theme: "ultraviolet" } });
  assert.strictEqual(store.state.ui.theme, "dark");
});

test("снимок сохраняет 'auto' — режим переживает reload", () => {
  store.setTheme("auto");
  const snapshot = store.serialize();
  assert.strictEqual(snapshot.ui.theme, "auto");

  store.hydrate(snapshot);
  assert.strictEqual(store.state.ui.theme, "auto");
});

test("setTheme отклоняет неизвестное значение, не меняя режим", () => {
  store.setTheme("auto");
  const previous = store.setTheme("neon");
  assert.strictEqual(previous, "auto", "вернуто текущее значение");
  assert.strictEqual(store.state.ui.theme, "auto");
});

test("светлая тема применяется вручную и из снимка", () => {
  setScheme(true); // система тёмная — режим light не должен за ней тянуться
  store.setTheme("light");
  assert.strictEqual(dataTheme(), "light");
  assert.strictEqual(store.serialize().ui.theme, "light");

  const snapshot = store.serialize();
  store.setTheme("dark");
  store.hydrate(snapshot);
  assert.strictEqual(store.state.ui.theme, "light");
  MR.themeUI.apply();
  assert.strictEqual(dataTheme(), "light");
});

test("слушатель matchMedia снимается в dispose", () => {
  assert.ok(schemeMedia.listenerCount() >= 1, "слушатель зарегистрирован");
  const before = schemeMedia.listenerCount();

  MR.themeUI.dispose();

  assert.strictEqual(schemeMedia.listenerCount(), before - 1,
    "dispose снял слушатель change");

  // После dispose смена системы больше не меняет data-theme.
  setScheme(true);
  store.setTheme("auto");
  MR.themeUI.apply();
  assert.strictEqual(dataTheme(), "dark");
  setScheme(false);
  schemeMedia.dispatchChange();
  assert.strictEqual(dataTheme(), "dark", "слушателя нет — тема не переключается");

  // Повторный init восстанавливает слушатель и не удваивает его.
  MR.themeUI.init();
  assert.strictEqual(schemeMedia.listenerCount(), 1, "init после dispose — один слушатель");
  setScheme(false);
  schemeMedia.dispatchChange();
  assert.strictEqual(dataTheme(), "light", "тема снова переключается на лету");
});

test("отсутствие matchMedia — auto даёт светлую тему и не падает", () => {
  MR.themeUI.dispose();
  matchMediaAvailable = false;
  store.setTheme("auto");
  MR.themeUI.init();
  assert.strictEqual(MR.themeUI.systemTheme(), "light");
  assert.strictEqual(MR.themeUI.effectiveTheme(), "light");
  assert.strictEqual(dataTheme(), "light");
  matchMediaAvailable = true;
  MR.themeUI.dispose();
  MR.themeUI.init();
});

test("config.themes содержит все три режима", () => {
  assert.deepStrictEqual(MR.config.themes, ["dark", "light", "auto"]);
});

/* --------------------------------------------------------------------------
   Статические проверки CSS круговой волны: анимация начинается с circle(0px),
   а базовый clip-path нового снимка — уже полный круг. Иначе по завершении
   анимации (до удаления view-transition-псевдоэлементов) клип возвращается
   к circle(0) и на кадр видна прежняя тема — «мигание» экрана.
   -------------------------------------------------------------------------- */

/** Возвращает тело CSS-блока после первого вхождения selector (с учётом вложенности). */
function cssBlock(css, selector) {
  const start = css.indexOf(selector);
  assert.notStrictEqual(start, -1, "в css/base.css нет " + selector);
  const open = css.indexOf("{", start);
  assert.notStrictEqual(open, -1, "у " + selector + " нет открывающей скобки");
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === "{") {
      depth += 1;
    } else if (css[index] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, index);
    }
  }
  throw new Error("блок " + selector + " не закрыт");
}

const baseCss = fs.readFileSync(path.join(root, "css", "base.css"), "utf8");

test("CSS волны: @keyframes theme-reveal идёт от circle(0px) к радиусу", () => {
  const keyframes = cssBlock(baseCss, "@keyframes theme-reveal");
  assert.ok(/from\s*\{[^{}]*clip-path:\s*circle\(0px/.test(keyframes),
    "from должен начинаться с circle(0px) — иначе нет раскрытия");
  assert.ok(/to\s*\{[^{}]*--theme-reveal-r/.test(keyframes),
    "to должен использовать радиус --theme-reveal-r");
});

test("CSS волны: у ::view-transition-new(root) базовый клип — полный круг + fill-mode both", () => {
  const fresh = cssBlock(baseCss, "::view-transition-new(root)");
  const clip = /clip-path:\s*([^;]+);/.exec(fresh);
  assert.ok(clip, "у нового снимка нет clip-path");
  assert.ok(clip[1].indexOf("--theme-reveal-r") !== -1,
    "базовый клип должен использовать --theme-reveal-r (полный круг), а не 0");
  assert.strictEqual(clip[1].indexOf("circle(0px"), -1,
    "базовый клип не должен быть circle(0px) — это и даёт мигание");
  assert.ok(/animation-fill-mode:\s*both/.test(fresh) || /animation:[^;]*\bboth\b/.test(fresh),
    "нужен animation-fill-mode: both — иначе клип сбрасывается до конца перехода");
});

test("CSS волны: старый снимок без собственной анимации", () => {
  const old = cssBlock(baseCss, "::view-transition-old(root)");
  assert.ok(/animation:\s*none/.test(old), "у ::view-transition-old(root) должна быть animation: none");
});

/* --------------------------------------------------------------------------
   Переключение темы волной (View Transitions): источник — нажатый контрол,
   радиус считается до дальнего угла окна, переменные снимаются после волны.
   -------------------------------------------------------------------------- */

test("смена темы запускает View Transition из точки нажатия и снимает переменные", () => {
  const props = {};
  const realStyle = html.style;
  html.style = {
    setProperty(name, value) { props[name] = String(value); },
    removeProperty(name) { delete props[name]; },
  };
  themeButton.getBoundingClientRect = () => ({ left: 100, top: 40, width: 20, height: 20 });
  let transitions = 0;
  let finish = null;
  fakeDocument.startViewTransition = (callback) => {
    transitions += 1;
    callback();
    return {
      finished: {
        then(resolve) { finish = resolve; },
      },
    };
  };

  store.setTheme("dark");
  MR.themeUI.apply();
  MR.themeUI.setMode("light", themeButton);

  assert.strictEqual(transitions, 1, "View Transition не запущен");
  assert.strictEqual(dataTheme(), "light", "тема не сменилась внутри перехода");
  assert.strictEqual(props["--theme-reveal-x"], "110px", "X волны не в центре кнопки");
  assert.strictEqual(props["--theme-reveal-y"], "50px", "Y волны не в центре кнопки");
  assert.ok(Number.parseFloat(props["--theme-reveal-r"]) > 0, "радиус волны не задан");
  assert.strictEqual(typeof finish, "function", "нет ожидания завершения волны");

  finish();
  assert.strictEqual(props["--theme-reveal-x"], undefined, "X не снят после волны");
  assert.strictEqual(props["--theme-reveal-r"], undefined, "радиус не снят после волны");

  delete fakeDocument.startViewTransition;
  html.style = realStyle;
  delete themeButton.getBoundingClientRect;
});

test("без View Transitions API тема меняется мгновенно", () => {
  delete fakeDocument.startViewTransition;
  reduceMotion = false;
  store.setTheme("light");
  MR.themeUI.apply();
  assert.doesNotThrow(() => MR.themeUI.setMode("dark", themeButton));
  assert.strictEqual(dataTheme(), "dark", "тема не сменилась без API");
});

test("prefers-reduced-motion отключает волну", () => {
  reduceMotion = true;
  let transitions = 0;
  fakeDocument.startViewTransition = () => {
    transitions += 1;
    return { finished: { then() {} } };
  };
  store.setTheme("dark");
  MR.themeUI.apply();
  MR.themeUI.setMode("light", themeButton);
  assert.strictEqual(transitions, 0, "волна запущена при reduced-motion");
  assert.strictEqual(dataTheme(), "light", "тема не сменилась");
  reduceMotion = false;
  delete fakeDocument.startViewTransition;
  store.setTheme("dark");
});

/* --------------------------------------------------------------------------
   Повторные нажатия во время волны не теряются и не блокируются: запрос
   ставится в очередь (pendingMode) и применяется после завершения текущей
   волны. Кнопки остаются активными — без aria-disabled и pointer-events;
   класс is-theme-revealing нужен только для паузы новогодних анимаций.
   Поздний finished/таймер прошлой волны игнорируется по номеру волны.
   -------------------------------------------------------------------------- */

test("во время волны повторный setMode/toggle ставится в очередь и применяется после неё", () => {
  let transitions = 0;
  const finishers = [];
  fakeDocument.startViewTransition = (callback) => {
    transitions += 1;
    callback();
    return {
      finished: {
        then(resolve) { finishers.push(resolve); },
      },
    };
  };
  store.setTheme("dark");
  MR.themeUI.apply();

  assert.strictEqual(MR.themeUI.setMode("light", themeButton), true,
    "первый setMode должен примениться");
  assert.strictEqual(transitions, 1, "первый View Transition не запущен");
  assert.strictEqual(dataTheme(), "light");
  assert.strictEqual(MR.themeUI.isRevealing(), true, "isRevealing() должен быть true");
  assert.strictEqual(html.classList.contains("is-theme-revealing"), true,
    "на <html> нет класса is-theme-revealing");
  assert.strictEqual(themeButton.getAttribute("aria-disabled"), null,
    "кнопка шапки не должна блокироваться во время волны");
  assert.strictEqual(pultThemeButton.getAttribute("aria-disabled"), null,
    "кнопка «Пульта» не должна блокироваться во время волны");

  assert.strictEqual(MR.themeUI.setMode("light", themeButton), false,
    "повторный выбор уже выбранного режима должен вернуть false");
  assert.strictEqual(transitions, 1);

  // Быстрый toggle во время волны: возврат к тёмной теме ставится в очередь,
  // но параллельный переход не запускается и тема внутри волны не меняется.
  assert.strictEqual(MR.themeUI.toggle({ source: themeButton }), true,
    "toggle во время волны должен приниматься в очередь");
  assert.strictEqual(dataTheme(), "light", "тема не должна меняться посреди волны");
  assert.strictEqual(transitions, 1, "второй переход не должен стартовать поверх первой волны");
  assert.strictEqual(finishers.length, 1);

  // Конец первой волны → отложенный выбор применяется своей волной.
  finishers[0]();
  assert.strictEqual(transitions, 2, "отложенный выбор не запустил свою волну");
  assert.strictEqual(dataTheme(), "dark", "отложенный toggle не применён");
  assert.strictEqual(MR.themeUI.isRevealing(), true, "вторая волна должна идти");
  assert.strictEqual(html.classList.contains("is-theme-revealing"), true);
  assert.strictEqual(finishers.length, 2);

  // Поздний повторный вызов finished первой волны не должен оборвать вторую.
  finishers[0]();
  assert.strictEqual(MR.themeUI.isRevealing(), true, "поздний finished прошлой волны оборвал текущую");

  finishers[1]();
  assert.strictEqual(MR.themeUI.isRevealing(), false, "cleanup не снял флаг");
  assert.strictEqual(html.classList.contains("is-theme-revealing"), false,
    "cleanup не снял класс с <html>");
  assert.strictEqual(themeButton.getAttribute("aria-disabled"), null);
  assert.strictEqual(pultThemeButton.getAttribute("aria-disabled"), null);

  assert.strictEqual(MR.themeUI.setMode("light", themeButton), true,
    "после cleanup setMode должен снова работать");
  assert.strictEqual(transitions, 3, "после cleanup переход не запустился");
  assert.strictEqual(dataTheme(), "light");
  finishers[2]();
  assert.strictEqual(MR.themeUI.isRevealing(), false);

  delete fakeDocument.startViewTransition;
});

test("два быстрых toggle подряд возвращают исходную тему", () => {
  let transitions = 0;
  const finishers = [];
  fakeDocument.startViewTransition = (callback) => {
    transitions += 1;
    callback();
    return { finished: { then(resolve) { finishers.push(resolve); } } };
  };
  store.setTheme("dark");
  MR.themeUI.apply();

  assert.strictEqual(MR.themeUI.toggle({ source: themeButton }), true);
  assert.strictEqual(dataTheme(), "light", "первый toggle — светлая тема");
  assert.strictEqual(MR.themeUI.toggle({ source: themeButton }), true,
    "второй toggle во время волны должен приниматься");
  assert.strictEqual(dataTheme(), "light", "внутри первой волны тема ещё светлая");
  assert.strictEqual(transitions, 1, "вторая волна не стартует параллельно");

  finishers[0]();
  assert.strictEqual(transitions, 2, "второй toggle потерян");
  assert.strictEqual(dataTheme(), "dark", "два быстрых toggle должны вернуть исходную тему");
  assert.strictEqual(MR.themeUI.isRevealing(), true);
  finishers[1]();
  assert.strictEqual(MR.themeUI.isRevealing(), false);
  assert.strictEqual(dataTheme(), "dark");
  delete fakeDocument.startViewTransition;
});

test("без View Transitions API блокировки нет — тема меняется сразу", () => {
  delete fakeDocument.startViewTransition;
  reduceMotion = false;
  store.setTheme("dark");
  MR.themeUI.apply();

  assert.strictEqual(MR.themeUI.setMode("light", themeButton), true,
    "без API setMode должен применяться сразу");
  assert.strictEqual(dataTheme(), "light");
  assert.strictEqual(MR.themeUI.isRevealing(), false, "без API блокировки быть не должно");
  assert.strictEqual(html.classList.contains("is-theme-revealing"), false,
    "без API не должно быть класса is-theme-revealing");
  assert.strictEqual(themeButton.getAttribute("aria-disabled"), null);
  assert.strictEqual(pultThemeButton.getAttribute("aria-disabled"), null);
});

test("исключение startViewTransition не оставляет блокировку", () => {
  fakeDocument.startViewTransition = () => {
    throw new Error("view transitions недоступны");
  };
  store.setTheme("dark");
  MR.themeUI.apply();

  assert.doesNotThrow(() => MR.themeUI.setMode("light", themeButton));
  assert.strictEqual(dataTheme(), "light", "тема не сменилась при ошибке API");
  assert.strictEqual(MR.themeUI.isRevealing(), false, "блокировка осталась после исключения");
  assert.strictEqual(html.classList.contains("is-theme-revealing"), false,
    "класс остался после исключения");
  assert.strictEqual(themeButton.getAttribute("aria-disabled"), null);

  delete fakeDocument.startViewTransition;
});

test("страховочный таймер снимает блокировку, если finished не приходит", () => {
  const realSetTimeout = global.setTimeout;
  let delay = 0;
  let fire = null;
  global.setTimeout = (callback, ms) => {
    delay = ms;
    fire = callback;
    return 1;
  };
  try {
    fakeDocument.startViewTransition = (callback) => {
      callback();
      return { finished: { then() {} } };
    };
    store.setTheme("dark");
    MR.themeUI.apply();
    MR.themeUI.setMode("light", themeButton);

    assert.strictEqual(delay, MR.themeUI.REVEAL_MS + 400,
      "страховочный таймер не на REVEAL_MS + 400");
    assert.strictEqual(typeof fire, "function", "страховочный таймер не запланирован");
    assert.strictEqual(MR.themeUI.isRevealing(), true);

    fire();
    assert.strictEqual(MR.themeUI.isRevealing(), false, "таймер не снял флаг");
    assert.strictEqual(html.classList.contains("is-theme-revealing"), false,
      "таймер не снял класс с <html>");
    assert.strictEqual(themeButton.getAttribute("aria-disabled"), null,
      "таймер не снял aria-disabled");
  } finally {
    global.setTimeout = realSetTimeout;
    delete fakeDocument.startViewTransition;
  }
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");

if (failures.length > 0) {
  failures.forEach((failure) => {
    console.error("\n" + failure.name);
    console.error(failure.error.stack);
  });
  process.exit(1);
}
