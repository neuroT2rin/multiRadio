/**
 * tests/cards-panel-visibility.test.js — видимость панелей «Карточек»:
 * пункт-меню «Вид → Интерфейс» с подменю, синхронизация aria-checked/disabled
 * в nav.js, eye-off-зона и CSS-контракт.
 *
 * Запуск: node tests/cards-panel-visibility.test.js
 * Без браузера (FakeNode-DOM из tests/_harness.js):
 *  1. пункт-меню «Интерфейс»: первый элемент меню «Вид», button role=menuitem с
 *     aria-expanded/aria-controls, старой надписи-заголовка нет, пять чекбоксов;
 *  2. вложенная панель: role=group, aria-labelledby, hidden по умолчанию,
 *     порядок/подписи, «Минималистичный режим» (.cards-only) и PiP;
 *  3. раскрытие/закрытие кликом, Enter/Space, фокус остаётся на пункте;
 *  4. закрытие: клик вне, переход к другому пункту, Esc из подменю и меню;
 *  5. клавиатура: пункты свёрнутого подменю не получают фокус, стрелки/Home/End;
 *  6. nav.js синхронизирует галочки и disabled последней видимой панели;
 *  7. геометрия eye-off-зоны (hideZoneRect/isPointInHideZone) совпадает
 *     с CSS и не зависит от размера viewport; 3.20.18: hit-test считается
 *     по лейаутному clientWidth (hideZoneViewport, без скроллбара);
 *  8. CSS-контракт: строка-пункт, шеврон, боковой flyout на десктопе,
 *     inline-подменю в drawer, светлая тема, 420px, prefers-reduced-motion
 *     и eye-off-зона (формулы ширины/центрирования синхронны с JS);
 *  9. v3.20.12: пункты-переключатели (menuitemcheckbox/aria-pressed) не
 *     закрывают меню и подменю, команда выполняется, aria-checked меняется;
 * 10. Enter/Space на переключателе (нативный click) меню не закрывают;
 * 11. обычный пункт и радиопункт по-прежнему закрывают меню;
 * 12. мобильный drawer остаётся открытым на переключателе;
 * 13. v3.20.18: минималистичный режим гасит quick/groups только в
 *     «Карточках» (html[data-layout="cards"] + классы, состояние не меняется).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const harness = require("./_harness");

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
    failures.push({ name: name, error: error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

const HTML = read("index.html");
const BODY_START = HTML.indexOf(">", HTML.indexOf("<body")) + 1;
const BODY_END = HTML.lastIndexOf("</body>");
const BODY = HTML.slice(BODY_START, BODY_END);

const MODULES = [
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/backgrounds.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/core/lifecycle.js",
  "js/ui/commands.js",
  "js/ui/nav.js",
  "js/ui/shared/ghost-tilt.js",
  "js/ui/cards-panels.js",
];

function boot() {
  harness.installGlobals({ html: BODY });
  delete global.MR;
  harness.loadModules(MODULES, { fresh: true });
  const MR = global.MR;
  MR.store.init();
  MR.cardsPanels.init();
  MR.navUI.init();
  // Шина команд нужна, чтобы клик по пункту реально выполнял команду:
  // без неё nav.js закрывает меню, но состояние не меняется.
  MR.commands.register("ui:toggle-bg", function () {
    MR.store.toggleBg();
  });
  MR.commands.register("ui:mode", function (payload) {
    const mode = payload && payload.dataset ? payload.dataset.mode : "";
    if (mode) MR.store.setVisualizerMode(mode);
  });
  MR.commands.register("ui:perf-mode", function () {
    MR.store.setPerfMode(!MR.store.state.ui.perfMode);
  });
  MR.commands.register("ui:pip", function (payload) {
    const source = payload && payload.source;
    if (!source) return;
    source.setAttribute("aria-checked",
      source.getAttribute("aria-checked") === "true" ? "false" : "true");
  });
  // Обычное действие меню: проверяем, что клик по нему меню закрывает.
  MR.commands.register("station:add", function () {});
  MR.commands.init();
  return { MR: MR, document: global.document };
}

function toggles(app) {
  return Array.from(app.document.querySelectorAll('[data-command="cards:panel-toggle"]'));
}

function makeEvent(type, props) {
  const event = Object.assign({
    type: type,
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
  }, props || {});
  event.preventDefault = function () {
    event.defaultPrevented = true;
  };
  return event;
}

function fire(node, type, props) {
  return node.dispatchEvent(makeEvent(type, props));
}

function viewParts(app) {
  const group = app.document.querySelector(".nav-group--view");
  return {
    group: group,
    button: group.querySelector(".nav-btn"),
    toggle: app.document.querySelector(".view-submenu__toggle"),
    panel: app.document.getElementById("view-submenu-interface-panel"),
  };
}

function openViewMenu(app) {
  const parts = viewParts(app);
  fire(parts.button, "click");
  return parts;
}

/** Открыть меню «Вид» и подменю «Интерфейс». */
function openInterface(app) {
  const parts = openViewMenu(app);
  fire(parts.toggle, "click");
  return parts;
}

/* --------------------------------------------------------------------------
   1. Пункт-меню «Вид → Интерфейс»
   -------------------------------------------------------------------------- */

test("1. «Интерфейс» — пункт-меню с aria-expanded/aria-controls, без заголовка", function () {
  const app = boot();
  const parts = viewParts(app);
  const toggle = parts.toggle;
  assert.ok(toggle, "нет пункта-меню .view-submenu__toggle в меню «Вид»");
  assert.strictEqual(toggle.tagName, "BUTTON", "пункт-меню должен быть button");
  assert.strictEqual(toggle.getAttribute("type"), "button",
    "у пункта-меню неверный type");
  assert.strictEqual(toggle.getAttribute("role"), "menuitem",
    "пункт-меню должен иметь role=menuitem");
  assert.strictEqual(toggle.getAttribute("aria-haspopup"), "true",
    "у пункта-меню нет aria-haspopup");
  assert.strictEqual(toggle.getAttribute("aria-expanded"), "false",
    "подменю должно быть свёрнуто по умолчанию");
  const controls = toggle.getAttribute("aria-controls");
  assert.ok(controls, "у пункта-меню нет aria-controls");
  assert.strictEqual(app.document.getElementById(controls), parts.panel,
    "aria-controls не указывает на панель подменю");
  assert.strictEqual(toggle.querySelector(".view-submenu__label").textContent.trim(),
    "Интерфейс", "подпись пункта-меню не «Интерфейс»");
  assert.ok(toggle.querySelector(".view-submenu__chev"),
    "у пункта-меню нет шеврона");

  const menu = app.document.querySelector(".nav-menu--view");
  const firstElement = Array.from(menu.children).filter(function (child) {
    return child.nodeType === 1;
  })[0];
  assert.strictEqual(firstElement, toggle.closest(".view-submenu"),
    "пункт-меню «Интерфейс» должен быть первым элементом меню «Вид»");

  const labels = Array.from(app.document.querySelectorAll(".nav-menu--view .nav-menu__label"))
    .map(function (label) { return label.textContent.trim(); });
  assert.strictEqual(labels.indexOf("Интерфейс"), -1,
    "старая надпись-заголовок «Интерфейс» осталась section-label");
  const section = app.document.querySelector(".view-section--interface");
  assert.ok(section, "пропала панель .view-section--interface");
  assert.ok(!Array.from(section.children).some(function (child) {
    return child.classList && child.classList.contains("nav-menu__label");
  }), "у панели подменю остался прямой section-label");

  const items = toggles(app);
  assert.strictEqual(items.length, 5, "в подменю не пять переключателей панелей");
  items.forEach(function (item) {
    assert.strictEqual(item.getAttribute("role"), "menuitemcheckbox",
      "переключатель панели без role=menuitemcheckbox");
    assert.strictEqual(item.getAttribute("aria-checked"), "true",
      "видимая панель должна быть отмечена");
    assert.ok(item.classList.contains("cards-only"),
      "переключатель панели должен быть .cards-only");
    assert.strictEqual(item.getAttribute("data-command"), "cards:panel-toggle",
      "переключатель панели без data-command=cards:panel-toggle");
    assert.ok(item.querySelector(".view-panel-toggle__check"),
      "у переключателя нет галочки");
  });
});

test("2. вложенный список: group/labelledby/hidden, порядок и PiP", function () {
  const app = boot();
  const parts = viewParts(app);
  const panel = parts.panel;
  assert.strictEqual(panel.getAttribute("role"), "group",
    "панель подменю должна иметь role=group");
  assert.strictEqual(panel.getAttribute("aria-labelledby"),
    parts.toggle.getAttribute("id"),
    "панель подменю не связана с пунктом-меню через aria-labelledby");
  assert.strictEqual(panel.hidden, true, "подменю должно быть скрыто по умолчанию");
  assert.ok(panel.parentNode.classList.contains("view-submenu"),
    "панель подменю должна лежать внутри .view-submenu");

  const items = toggles(app);
  assert.deepStrictEqual(items.map(function (item) {
    return item.getAttribute("data-panel-id");
  }), ["player", "views", "quick", "info", "groups"],
  "порядок/идентификаторы переключателей не совпали");
  assert.deepStrictEqual(items.map(function (item) {
    return item.querySelector(".view-panel-toggle__text").textContent.trim();
  }), ["Плеер", "Станции и разделы", "Быстрые действия", "Источники и сеть", "Группы станций"],
  "подписи переключателей не совпали");
  assert.ok(items[0].closest(".view-submenu__panel") === panel,
    "переключатели панелей не попали в подменю");

  const perf = app.document.querySelector(".view-perf-toggle");
  const pip = app.document.getElementById("view-pip-toggle");
  assert.ok(perf, "нет «Минималистичного режима»");
  assert.ok(pip, "нет кнопки «Плавающий мини-плеер»");
  assert.strictEqual(perf.closest(".view-submenu__panel"), panel,
    "«Минималистичный режим» не в подменю «Интерфейс»");
  assert.ok(perf.classList.contains("cards-only"),
    "«Минималистичный режим» должен быть .cards-only");
  assert.strictEqual(perf.getAttribute("data-command"), "ui:perf-mode",
    "у perf-переключателя неверная команда");
  assert.strictEqual(pip.closest(".view-submenu__panel"), panel,
    "«Плавающий мини-плеер» не в подменю «Интерфейс»");
  assert.strictEqual(pip.getAttribute("data-command"), "ui:pip",
    "у PiP-переключателя неверная команда");
  assert.strictEqual(pip.className.indexOf("cards-only"), -1,
    "PiP не должен быть .cards-only — он работает и в «Пульте»");
  assert.ok(panel.querySelector(".view-section--row").contains(perf) &&
    panel.querySelector(".view-section--row").contains(pip),
  "perf/PiP должны оставаться в ряду .view-section--row");
});

/* --------------------------------------------------------------------------
   2. Раскрытие, закрытие и фокус
   -------------------------------------------------------------------------- */

test("3. клик/Enter/Space раскрывают и сворачивают подменю, фокус не теряется", function () {
  const app = boot();
  const parts = openViewMenu(app);
  const toggle = parts.toggle;
  const panel = parts.panel;

  toggle.focus();
  fire(toggle, "click");
  assert.strictEqual(toggle.getAttribute("aria-expanded"), "true",
    "клик не раскрыл подменю");
  assert.strictEqual(panel.hidden, false, "панель подменю осталась hidden");
  assert.ok(toggle.closest(".view-submenu").classList.contains("is-open"),
    "у .view-submenu нет класса is-open");
  assert.strictEqual(app.document.activeElement, toggle,
    "фокус ушёл с пункта-меню при раскрытии");

  fire(toggle, "click");
  assert.strictEqual(toggle.getAttribute("aria-expanded"), "false",
    "повторный клик не свернул подменю");
  assert.strictEqual(panel.hidden, true, "панель подменю не скрылась");

  fire(toggle, "keydown", { key: "Enter" });
  assert.strictEqual(toggle.getAttribute("aria-expanded"), "true",
    "Enter не раскрыл подменю");
  fire(toggle, "keydown", { key: " " });
  assert.strictEqual(toggle.getAttribute("aria-expanded"), "false",
    "Space не свернул подменю");
  fire(toggle, "keydown", { key: "Spacebar" });
  assert.strictEqual(toggle.getAttribute("aria-expanded"), "true",
    "Spacebar не раскрыл подменю");
});

test("4. клик вне, другой пункт и Esc закрывают подменю", function () {
  let app = boot();
  let parts = openViewMenu(app);
  fire(parts.toggle, "click");
  fire(app.document.body, "click");
  assert.strictEqual(parts.toggle.getAttribute("aria-expanded"), "false",
    "клик вне не свернул подменю");
  assert.strictEqual(parts.group.classList.contains("is-open"), false,
    "клик вне не закрыл меню «Вид»");

  app = boot();
  parts = openViewMenu(app);
  fire(parts.toggle, "click");
  // Радиопункт режима визуализации — обычный «другой пункт»: закрывает и
  // подменю, и меню. Чекбокс (3.20.12) меню больше не закрывает.
  const modeRadio = app.document.querySelector('[data-command="ui:mode"]');
  fire(modeRadio, "click");
  assert.strictEqual(parts.toggle.getAttribute("aria-expanded"), "false",
    "переход к другому пункту не свернул подменю");
  assert.strictEqual(parts.group.classList.contains("is-open"), false,
    "переход к другому пункту не закрыл меню «Вид»");

  app = boot();
  parts = openViewMenu(app);
  fire(parts.toggle, "click");
  const first = toggles(app)[0];
  first.focus();
  fire(first, "keydown", { key: "Escape" });
  assert.strictEqual(parts.toggle.getAttribute("aria-expanded"), "false",
    "Esc внутри подменю не свернул его");
  assert.strictEqual(parts.group.classList.contains("is-open"), true,
    "первый Esc должен оставить меню «Вид» открытым");
  assert.strictEqual(app.document.activeElement, parts.toggle,
    "после Esc фокус не вернулся на пункт-меню");

  fire(parts.toggle, "keydown", { key: "Escape" });
  assert.strictEqual(parts.group.classList.contains("is-open"), false,
    "повторный Esc не закрыл меню «Вид»");
  assert.strictEqual(app.document.activeElement, parts.button,
    "после второго Esc фокус не вернулся на кнопку «Вид»");
});

test("5. клавиатура: скрытые пункты подменю не фокусируются, Home/End", function () {
  const app = boot();
  const parts = openViewMenu(app);
  const toggle = parts.toggle;
  const first = toggles(app)[0];
  const bgToggle = app.document.querySelector(".view-bg-toggle");
  const pip = app.document.getElementById("view-pip-toggle");
  const allItems = Array.from(app.document.querySelectorAll(".nav-menu--view .nav-item"))
    .filter(function (node) { return !node.disabled; });
  const last = allItems[allItems.length - 1];

  parts.button.focus();
  fire(parts.button, "keydown", { key: "ArrowDown" });
  assert.strictEqual(app.document.activeElement, toggle,
    "первый ArrowDown в меню «Вид» не попал на «Интерфейс»");

  toggle.focus();
  fire(toggle, "keydown", { key: "ArrowDown" });
  assert.strictEqual(app.document.activeElement, bgToggle,
    "в свёрнутом меню ArrowDown с «Интерфейса» не перешёл к «Фоновой визуализации»");

  toggle.focus();
  fire(toggle, "keydown", { key: "Enter" });
  fire(toggle, "keydown", { key: "ArrowDown" });
  assert.strictEqual(app.document.activeElement, first,
    "ArrowDown не вошёл в раскрытое подменю");
  fire(first, "keydown", { key: "Home" });
  assert.strictEqual(app.document.activeElement, toggle,
    "Home не ушёл к первому пункту меню — «Интерфейсу»");
  fire(toggle, "keydown", { key: "End" });
  assert.strictEqual(app.document.activeElement, last,
    "End не ушёл к последнему видимому пункту меню");
  pip.focus();
  fire(pip, "keydown", { key: "ArrowUp" });
  assert.strictEqual(app.document.activeElement, app.document.querySelector(".view-perf-toggle"),
    "ArrowUp не перешёл к предыдущему пункту подменю");
});

/* --------------------------------------------------------------------------
   3. v3.20.12: переключатели не закрывают меню
   -------------------------------------------------------------------------- */

/** Общие проверки «меню и подменю остались открыты». */
function assertMenuStaysOpen(app, parts, message) {
  assert.strictEqual(parts.group.classList.contains("is-open"), true,
    message + ": меню «Вид» закрылось");
  assert.strictEqual(parts.toggle.getAttribute("aria-expanded"), "true",
    message + ": подменю «Интерфейс» свернулось");
  assert.strictEqual(parts.panel.hidden, false,
    message + ": панель подменю стала hidden");
}

test("9. переключатели панели/фона/perf/PiP и aria-pressed не закрывают меню", function () {
  const app = boot();
  const parts = openInterface(app);

  // Пять чекбоксов панелей: клик скрывает панель, но меню/подменю на месте.
  const panel = toggles(app)[0];
  panel.focus();
  fire(panel, "click");
  assertMenuStaysOpen(app, parts, "чекбокс панели");
  assert.strictEqual(panel.getAttribute("aria-checked"), "false",
    "чекбокс панели не снял aria-checked");
  assert.strictEqual(app.document.activeElement, panel,
    "фокус ушёл с чекбокса панели");

  // «Фоновая визуализация» вне подменю: подменю тоже остаётся раскрытым.
  const bgToggle = app.document.querySelector(".view-bg-toggle");
  bgToggle.focus();
  fire(bgToggle, "click");
  assertMenuStaysOpen(app, parts, "«Фоновая визуализация»");
  assert.strictEqual(bgToggle.getAttribute("aria-checked"), "false",
    "«Фоновая визуализация» не обновила aria-checked");
  assert.strictEqual(app.document.activeElement, bgToggle,
    "фокус ушёл с «Фоновой визуализации»");

  // «Минималистичный режим».
  const perf = app.document.querySelector(".view-perf-toggle");
  perf.focus();
  fire(perf, "click");
  assertMenuStaysOpen(app, parts, "«Минималистичный режим»");
  assert.strictEqual(perf.getAttribute("aria-checked"), "true",
    "«Минималистичный режим» не обновил aria-checked");
  assert.strictEqual(app.document.activeElement, perf,
    "фокус ушёл с «Минималистичного режима»");

  // «Плавающий мини-плеер».
  const pip = app.document.getElementById("view-pip-toggle");
  pip.focus();
  fire(pip, "click");
  assertMenuStaysOpen(app, parts, "«Плавающий мини-плеер»");
  assert.strictEqual(pip.getAttribute("aria-checked"), "true",
    "PiP-переключатель не обновил aria-checked");
  assert.strictEqual(app.document.activeElement, pip,
    "фокус ушёл с PiP-переключателя");

  // Запасная ветка правила: кнопка с aria-pressed (роли menuitemcheckbox нет).
  const pressed = app.document.createElement("button");
  pressed.className = "nav-item";
  pressed.setAttribute("type", "button");
  pressed.setAttribute("data-command", "test:keep-open");
  pressed.setAttribute("aria-pressed", "false");
  app.document.querySelector(".nav-menu--view").appendChild(pressed);
  app.MR.commands.register("test:keep-open", function (payload) {
    const source = payload && payload.source;
    if (source) source.setAttribute("aria-pressed", "true");
  });
  pressed.focus();
  fire(pressed, "click");
  assertMenuStaysOpen(app, parts, "кнопка с aria-pressed");
  assert.strictEqual(pressed.getAttribute("aria-pressed"), "true",
    "команда кнопки с aria-pressed не выполнилась");
  assert.strictEqual(app.document.activeElement, pressed,
    "фокус ушёл с кнопки с aria-pressed");
});

test("10. Enter/Space на переключателе (нативный click) не закрывают меню", function () {
  const app = boot();
  const parts = openInterface(app);
  const bgToggle = app.document.querySelector(".view-bg-toggle");
  const panel = toggles(app)[0];

  // Enter нативно порождает click; проверяем и keydown, и click.
  bgToggle.focus();
  fire(bgToggle, "keydown", { key: "Enter" });
  assertMenuStaysOpen(app, parts, "Enter на «Фоновой визуализации»");
  fire(bgToggle, "click");
  assertMenuStaysOpen(app, parts, "нативный click после Enter");
  assert.strictEqual(bgToggle.getAttribute("aria-checked"), "false",
    "Enter на «Фоновой визуализации» не выполнил команду");

  panel.focus();
  fire(panel, "keydown", { key: " " });
  assertMenuStaysOpen(app, parts, "Space на чекбоксе панели");
  fire(panel, "click");
  assertMenuStaysOpen(app, parts, "нативный click после Space");
  assert.strictEqual(panel.getAttribute("aria-checked"), "false",
    "Space на чекбоксе панели не выполнил команду");
  assert.strictEqual(app.document.activeElement, panel,
    "после Space фокус ушёл с чекбокса панели");
});

test("11. обычный пункт и радиопункт по-прежнему закрывают меню", function () {
  const app = boot();
  const executed = [];
  app.MR.commands.register("station:add", function () {
    executed.push("station:add");
  });

  // Обычное действие «Радио → Добавить станцию».
  const radioGroup = app.document.querySelectorAll(".nav-group")[0];
  fire(radioGroup.querySelector(".nav-btn"), "click");
  assert.strictEqual(radioGroup.classList.contains("is-open"), true,
    "меню «Радио» не открылось");
  fire(app.document.querySelector('[data-command="station:add"]'), "click");
  assert.strictEqual(radioGroup.classList.contains("is-open"), false,
    "обычный пункт не закрыл меню");
  assert.deepStrictEqual(executed, ["station:add"],
    "команда обычного пункта не выполнилась");

  // Радиопункт режима визуализации: меню закрывается, aria-checked меняется.
  const parts = openViewMenu(app);
  const aurora = app.document.querySelector('[data-command="ui:mode"][data-mode="aurora"]');
  fire(aurora, "click");
  assert.strictEqual(parts.group.classList.contains("is-open"), false,
    "радиопункт не закрыл меню «Вид»");
  assert.strictEqual(aurora.getAttribute("aria-checked"), "true",
    "радиопункт не обновил aria-checked");
});

test("12. мобильный drawer: переключатель оставляет drawer и подменю открытыми", function () {
  const app = boot();
  const header = app.document.getElementById("app-header");
  fire(app.document.getElementById("nav-toggle"), "click");
  assert.strictEqual(header.classList.contains("is-nav-open"), true,
    "drawer не открылся");

  const viewGroup = app.document.querySelector(".nav-group--view");
  fire(viewGroup.querySelector(".nav-btn"), "click");
  const parts = viewParts(app);
  fire(parts.toggle, "click");
  assert.strictEqual(parts.toggle.getAttribute("aria-expanded"), "true",
    "подменю «Интерфейс» не раскрылось в drawer");

  const bgToggle = app.document.querySelector(".view-bg-toggle");
  bgToggle.focus();
  fire(bgToggle, "click");
  assert.strictEqual(header.classList.contains("is-nav-open"), true,
    "переключатель закрыл мобильный drawer");
  assertMenuStaysOpen(app, parts, "переключатель в drawer");
  assert.strictEqual(bgToggle.getAttribute("aria-checked"), "false",
    "переключатель в drawer не обновил aria-checked");
  assert.strictEqual(app.document.activeElement, bgToggle,
    "в drawer фокус ушёл с переключателя");

  // Обычный пункт закрывает drawer, как до 3.20.12.
  fire(viewGroup.querySelector(".nav-btn"), "click");
  fire(app.document.querySelector('[data-command="station:add"]'), "click");
  assert.strictEqual(header.classList.contains("is-nav-open"), false,
    "обычный пункт не закрыл drawer");
});

/* --------------------------------------------------------------------------
   5. nav.js: aria-checked/disabled
   -------------------------------------------------------------------------- */

test("6. nav.js синхронизирует галочки и disabled последней видимой панели", function () {
  const app = boot();
  const store = app.MR.store;
  const quick = app.document.querySelector('[data-panel-id="quick"]');
  const player = app.document.querySelector('[data-panel-id="player"]');

  store.setCardsPanelHidden("quick", true);
  assert.strictEqual(quick.getAttribute("aria-checked"), "false",
    "nav.js не снял галочку после скрытия панели");
  assert.strictEqual(quick.disabled, false,
    "скрытую панель можно показать — чекбокс не должен быть disabled");

  store.setCardsPanelHidden("quick", false);
  ["player", "views", "info", "groups"].forEach(function (id) {
    store.setCardsPanelHidden(id, true);
  });
  assert.strictEqual(quick.getAttribute("aria-checked"), "true",
    "единственная видимая панель не отмечена галочкой");
  assert.strictEqual(player.getAttribute("aria-checked"), "false",
    "скрытая панель осталась отмеченной");
  assert.strictEqual(quick.disabled, true,
    "чекбокс последней видимой панели не заблокирован");
  assert.strictEqual(quick.getAttribute("aria-disabled"), "true",
    "нет aria-disabled у последней видимой панели");

  store.setCardsPanelHidden("player", false);
  assert.strictEqual(player.getAttribute("aria-checked"), "true",
    "галочка не вернулась после показа панели");
  assert.strictEqual(quick.disabled, false,
    "disabled не снялся, когда видимых панелей снова две");
});

/* --------------------------------------------------------------------------
   6. Геометрия и CSS eye-off-зоны
   -------------------------------------------------------------------------- */

test("7. hideZoneRect: низ по центру, hit-test, узкий viewport и clientWidth", function () {
  const app = boot();
  const cards = app.MR.cardsPanels;
  const rect = cards.hideZoneRect(1440, 900);

  assert.strictEqual(rect.width, 132, "ширина зоны не 132px");
  assert.strictEqual(rect.height, 78, "высота зоны не 78px");
  assert.strictEqual(Math.round((rect.left + rect.right) / 2), 720,
    "зона не по центру viewport");
  assert.strictEqual(rect.bottom, 876, "зона не на 24px выше низа");
  assert.strictEqual(cards.isPointInHideZone(rect, 720, 840), true,
    "центр зоны не попал в hit-test");
  assert.strictEqual(cards.isPointInHideZone(rect, 720, 20), false,
    "верх экрана ошибочно считается зоной");
  assert.strictEqual(cards.isPointInHideZone(rect, 100, 840), false,
    "точка слева ошибочно считается зоной");

  const narrow = cards.hideZoneRect(390, 844);
  assert.ok(narrow.left >= 0 && narrow.right <= 390,
    "на 390px зона вылезает за viewport");
  assert.strictEqual(cards.isPointInHideZone(narrow, 195, 790), true,
    "на 390px центр зоны не проходит hit-test");

  // 3.20.18: hit-test считается по лейаутному clientWidth — проценты
  // position:fixed в CSS разрешаются от initial containing block без
  // классического скроллбара, а innerWidth его включает (~17px на Windows):
  // центр зоны и коробка расходились на ~8–9px у правого края.
  assert.deepStrictEqual(cards.hideZoneViewport(), { width: 1280, height: 800 },
    "без clientWidth (FakeNode) нет fallback на innerWidth/innerHeight");
  const docEl = app.document.documentElement;
  docEl.clientWidth = 1263;   // 1280 − 17px классического скроллбара
  docEl.clientHeight = 790;
  assert.deepStrictEqual(cards.hideZoneViewport(), { width: 1263, height: 790 },
    "clientWidth/clientHeight не выигрывают у innerWidth/innerHeight");
  const withBar = cards.hideZoneRect(1263, 790);
  assert.strictEqual(Math.round((withBar.left + withBar.right) / 2), 632,
    "центр зоны считается по clientWidth, а не innerWidth");
  assert.strictEqual(cards.isPointInHideZone(withBar, 632, 750), true,
    "центр по clientWidth не проходит hit-test");
  assert.strictEqual(cards.isPointInHideZone(withBar, 700, 750), false,
    "край по innerWidth-геометрии (700) ошибочно считается зоной: коробка по clientWidth уже");
});

test("8. CSS-контракт: пункт-меню, подменю, темы, 390px и eye-off-зона", function () {
  const panelsCss = read("css/layouts/cards-panels.css");
  const navCss = read("css/nav-view.css");

  assert.ok(panelsCss.includes(".cards-panel-hidezone {"),
    "нет стилей .cards-panel-hidezone");
  assert.ok(/\.cards-panel-hidezone[\s\S]*?pointer-events:\s*none/.test(panelsCss),
    "зона скрытия должна иметь pointer-events: none");
  // 3.20.18: ширина и центрирование — формулы, синхронные с
  // hideZoneRect() (min(132, width−24) и центр по остатку): у position:fixed
  // проценты разрешаются от initial containing block (как clientWidth в JS),
  // жёсткие 132px / 50%−66px расходились с hit-test на ширину скроллбара.
  const zoneRule = /\.cards-panel-hidezone\s*\{([\s\S]*?)\}/.exec(panelsCss);
  assert.ok(zoneRule, "не найдено правило .cards-panel-hidezone");
  const zoneBody = zoneRule[1];
  assert.ok(zoneBody.includes("width: min(132px, calc(100% - 24px))"),
    "ширина зоны в CSS не совпадает с формулой JS (min(132px, 100% − 24px))");
  assert.ok(zoneBody.includes("left: calc((100% - min(132px, calc(100% - 24px))) / 2)"),
    "центрирование зоны в CSS не совпадает с формулой JS ((100% − ширина) / 2)");
  assert.ok(!/left:\s*calc\(50% - 66px\)/.test(zoneBody),
    "осталось центрирование 50%−66px от innerWidth-геометрии");
  assert.ok(zoneBody.includes("height: 78px"),
    "высота зоны в CSS не совпадает с JS (78px)");
  assert.ok(zoneBody.includes("bottom: 24px"),
    "отступ снизу в CSS не совпадает с JS (24px)");
  assert.ok(panelsCss.includes("--danger"),
    "подсветка зоны должна использовать --danger");
  assert.ok(/\.cards-panel-hidezone\.is-hot/.test(panelsCss),
    "нет состояния .is-hot (подсветка под указателем)");
  assert.ok(/prefers-reduced-motion[\s\S]*?\.cards-panel-hidezone/.test(panelsCss),
    "prefers-reduced-motion не отключает анимацию зоны");

  assert.ok(navCss.includes(".view-panel-toggle"),
    "нет стилей переключателей панелей в nav-view.css");
  assert.ok(navCss.includes(".view-panel-toggle[disabled]"),
    "нет стиля disabled для переключателя панели");
  assert.ok(navCss.includes('.nav-menu--view .nav-item.view-panel-toggle[aria-checked="true"]'),
    "нет акцентного стиля выбранного переключателя");
  assert.ok(navCss.includes("html[data-layout=\"console\"] .nav-menu--view .view-section--interface"),
    "в «Пульте» ряд интерфейса не разворачивается в одну колонку (только PiP)");

  assert.ok(navCss.includes(".nav-menu--view .nav-item.view-submenu__toggle"),
    "нет стилей компактной строки-пункта «Интерфейс»");
  assert.ok(navCss.includes(".nav-menu--view .view-submenu__chev"),
    "нет стилей шеврона пункта-меню");
  assert.ok(/\.nav-menu--view \.view-submenu\s*\{[\s\S]*?margin-top:\s*0;[\s\S]*?margin-bottom:\s*var\(--view-gap\)/.test(navCss),
    "у первого пункта «Интерфейс» не убран верхний отступ и потерян зазор до «Фоновой визуализации»");
  assert.ok(HTML.includes('<span class="view-submenu__chev" aria-hidden="true">▸</span>'),
    "шеврон пункта-меню должен быть ▸ (указывает в сторону раскрытия)");
  assert.ok(navCss.includes(".view-submenu__toggle[aria-expanded=\"true\"] .view-submenu__chev"),
    "шеврон не поворачивается по aria-expanded");
  assert.ok(/\.view-submenu__toggle\[aria-expanded="true"\] \.view-submenu__chev\s*\{[\s\S]*?transform:\s*rotate\(90deg\)/.test(navCss),
    "раскрытый шеврон должен поворачиваться на 90° (вниз)");
  assert.ok(/@media \(min-width: 1081px\)[\s\S]*?\.nav-menu--view \.view-submenu__panel\s*\{[\s\S]*?position:\s*absolute[\s\S]*?top:\s*-10px[\s\S]*?left:\s*calc\(100% \+ 12px\)[\s\S]*?width:\s*344px/.test(navCss),
    "на десктопе подменю должно открываться в сторону (absolute справа)");
  assert.ok(/@media \(min-width: 1081px\)[\s\S]*?\.nav-menu--view \.view-submenu__panel\s*\{[\s\S]*?z-index:\s*201/.test(navCss),
    "боковое подменю должно быть выше содержимого меню (z-index)");
  assert.ok(/@media \(min-width: 1081px\)[\s\S]*?html\[data-theme="light"\] \.nav-menu--view \.view-submenu__panel/.test(navCss),
    "боковое подменю не оформлено для светлой темы");
  assert.ok(/html\[data-panels\] \.nav-menu--view \.view-submenu__panel/.test(navCss),
    "боковое подменю не получает плотность/кромку html[data-panels]");
  assert.ok(/@media \(max-width: 1080px\)[\s\S]*?\.nav-menu--view \.view-submenu__panel\s*\{[\s\S]*?padding:[\s\S]*?border-left:\s*1px solid var\(--view-submenu-line\)/.test(navCss),
    "в drawer подменю должно оставаться в потоке с отступом и линией");
  assert.ok(navCss.includes("--view-submenu-line"),
    "нет токена линии подменю");
  assert.ok(navCss.includes("--view-submenu-line: rgba(11, 120, 168, 0.28)"),
    "светлая тема не задаёт линию подменю");
  assert.ok(/@media \(max-width: 420px\)[\s\S]*?\.view-submenu__toggle/.test(navCss),
    "на 390px пункт-меню не подстраивается");
  assert.ok(/prefers-reduced-motion[\s\S]*?\.view-submenu__chev/.test(navCss),
    "prefers-reduced-motion не отключает анимацию шеврона");
});

/* --------------------------------------------------------------------------
   7. v3.20.18: минималистичный режим × панели «Карточек» (CSS-гейт)
   -------------------------------------------------------------------------- */

test("13. минималистичный режим гасит quick/groups только в «Карточках»", function () {
  const perfCss = read("css/performance.css");

  // До 3.20.0 quick/groups лежали в .content-side и гасились правилом
  // body.is-perf-mode .content-side; сетка панелей вынимает их в #main,
  // поэтому гейт обязан идти по классам под префиксом компоновки.
  const side = /<aside class="content-side">([\s\S]*?)<\/aside>/.exec(HTML);
  assert.ok(side, "в index.html нет .content-side");
  assert.ok(side[1].includes('class="card quick-card"'),
    "quick-card не в .content-side (проверьте исходную посылку фикса)");
  assert.ok(side[1].includes('class="card groups-card"'),
    "groups-card не в .content-side (проверьте исходную посылку фикса)");

  // Каждый селектор perf-режима с quick/groups обязан быть скоуплен
  // компоновкой «Карточки»: нескоупленный body.is-perf-mode .quick-card
  // бил бы и по «Пульту», где этих узлов нет, но правило осталось бы
  // миной на будущие компоновки.
  const selectorLines = perfCss.split(/\r?\n/).filter(function (line) {
    return /is-perf-mode/.test(line) && /\.(quick-card|groups-card)\b/.test(line);
  });
  assert.ok(selectorLines.length >= 2,
    "в performance.css нет селекторов quick-card/groups-card для perf-режима");
  selectorLines.forEach(function (line) {
    assert.ok(
      /^\s*html\[data-layout="cards"\]\s+body\.is-perf-mode\s+\.(quick-card|groups-card)\s*,?\s*\{?\s*$/.test(line),
      "селектор perf-режима без префикса html[data-layout=\"cards\"]: " + line.trim());
  });

  // Право скрывать: правило реально гасит обе панели.
  assert.ok(perfCss.includes('html[data-layout="cards"] body.is-perf-mode .quick-card,'),
    "нет селектора html[data-layout=\"cards\"] body.is-perf-mode .quick-card");
  const groupsRule =
    /html\[data-layout="cards"\] body\.is-perf-mode \.groups-card\s*\{([\s\S]*?)\}/.exec(perfCss);
  assert.ok(groupsRule, "нет правила для .groups-card в perf-режиме «Карточек»");
  assert.ok(groupsRule[1].includes("display: none !important"),
    "правило .groups-card в perf-режиме не гасит панель");

  // Панель «Станции и разделы» (.views-card) не гасится: вкладки внутри
  // уже скрыты .view-tabs, а в ней живёт список избранного (§10.1 п.6).
  assert.ok(!/is-perf-mode[^{}]*\.views-card/.test(perfCss),
    "панель .views-card не должна гаситься в perf-режиме — в ней список избранного");
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

console.log("\ncards-panel-visibility: " + passed + " passed, " + failures.length + " failed");
if (failures.length) {
  failures.forEach(function (failure) {
    console.error("\n✗ " + failure.name);
    console.error(failure.error.stack || failure.error.message);
  });
  process.exit(1);
}
