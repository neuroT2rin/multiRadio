/**
 * tests/cards-panel-visibility.test.js — видимость панелей «Карточек»:
 * пункт-меню «Вид → Интерфейс» с подменю, синхронизация aria-checked/disabled
 * в nav.js, eye-off-зона и CSS-контракт.
 *
 * Запуск: node tests/cards-panel-visibility.test.js
 * Без браузера (FakeNode-DOM из tests/_harness.js):
 *  1. пункт-меню «Интерфейс»: button role=menuitem с aria-expanded/aria-controls,
 *     старой надписи-заголовка нет, пять чекбоксов панелей;
 *  2. вложенная панель: role=group, aria-labelledby, hidden по умолчанию,
 *     порядок/подписи, «Минималистичный режим» (.cards-only) и PiP;
 *  3. раскрытие/закрытие кликом, Enter/Space, фокус остаётся на пункте;
 *  4. закрытие: клик вне, переход к другому пункту, Esc из подменю и меню;
 *  5. клавиатура: пункты свёрнутого подменю не получают фокус, стрелки/Home/End;
 *  6. nav.js синхронизирует галочки и disabled последней видимой панели;
 *  7. геометрия eye-off-зоны (hideZoneRect/isPointInHideZone) совпадает
 *     с CSS и не зависит от размера viewport;
 *  8. CSS-контракт: строка-пункт, шеврон, боковой flyout на десктопе,
 *     inline-подменю в drawer, светлая тема, 420px, prefers-reduced-motion
 *     и eye-off-зона.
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
  const bgToggle = app.document.querySelector(".view-bg-toggle");
  fire(bgToggle, "click");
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

  toggle.focus();
  fire(toggle, "keydown", { key: "ArrowDown" });
  assert.strictEqual(app.document.activeElement, bgToggle,
    "в свёрнутом меню ArrowDown с последнего пункта не перешёл к первому видимому");

  toggle.focus();
  fire(toggle, "keydown", { key: "Enter" });
  fire(toggle, "keydown", { key: "ArrowDown" });
  assert.strictEqual(app.document.activeElement, first,
    "ArrowDown не вошёл в раскрытое подменю");
  fire(first, "keydown", { key: "Home" });
  assert.strictEqual(app.document.activeElement, bgToggle,
    "Home не ушёл к первому видимому пункту меню");
  fire(bgToggle, "keydown", { key: "End" });
  assert.strictEqual(app.document.activeElement, pip,
    "End не ушёл к последнему видимому пункту (PiP)");
  fire(pip, "keydown", { key: "ArrowUp" });
  assert.strictEqual(app.document.activeElement, app.document.querySelector(".view-perf-toggle"),
    "ArrowUp не перешёл к предыдущему пункту подменю");
});

/* --------------------------------------------------------------------------
   3. nav.js: aria-checked/disabled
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
   4. Геометрия и CSS eye-off-зоны
   -------------------------------------------------------------------------- */

test("7. hideZoneRect: низ по центру, hit-test и узкий viewport", function () {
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
});

test("8. CSS-контракт: пункт-меню, подменю, темы, 390px и eye-off-зона", function () {
  const panelsCss = read("css/layouts/cards-panels.css");
  const navCss = read("css/nav-view.css");

  assert.ok(panelsCss.includes(".cards-panel-hidezone {"),
    "нет стилей .cards-panel-hidezone");
  assert.ok(/\.cards-panel-hidezone[\s\S]*?pointer-events:\s*none/.test(panelsCss),
    "зона скрытия должна иметь pointer-events: none");
  assert.ok(/\.cards-panel-hidezone[\s\S]*?width:\s*132px/.test(panelsCss),
    "ширина зоны в CSS не совпадает с JS (132px)");
  assert.ok(/\.cards-panel-hidezone[\s\S]*?height:\s*78px/.test(panelsCss),
    "высота зоны в CSS не совпадает с JS (78px)");
  assert.ok(/\.cards-panel-hidezone[\s\S]*?bottom:\s*24px/.test(panelsCss),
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
