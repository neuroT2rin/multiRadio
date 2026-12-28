/**
 * tests/cards-panel-visibility.test.js — видимость панелей «Карточек»:
 * меню «Вид → Интерфейс», синхронизация aria-checked/disabled в nav.js,
 * eye-off-зона и CSS-контракт.
 *
 * Запуск: node tests/cards-panel-visibility.test.js
 * Без браузера (FakeNode-DOM из tests/_harness.js):
 *  1. новый раздел «Интерфейс»: пять чекбоксов панелей, порядок/подписи,
 *     role=menuitemcheckbox, data-command/data-panel-id, .cards-only;
 *  2. «Минималистичный режим» переехал туда же и помечен .cards-only,
 *     «Плавающий мини-плеер» остаётся в обеих компоновках (id/ui:pip);
 *  3. nav.js синхронизирует галочки и disabled последней видимой панели;
 *  4. геометрия eye-off-зоны (hideZoneRect/isPointInHideZone) совпадает
 *     с CSS и не зависит от размера viewport;
 *  5. CSS-контракт зоны: pointer-events: none, --danger, переходы,
 *     prefers-reduced-motion, 132×78/24px.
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

/* --------------------------------------------------------------------------
   1. Меню «Вид → Интерфейс»
   -------------------------------------------------------------------------- */

test("1. раздел «Интерфейс»: пять чекбоксов панелей с data-panel-id", function () {
  const app = boot();
  const section = app.document.querySelector(".view-section--interface");
  assert.ok(section, "нет секции .view-section--interface в меню «Вид»");
  assert.strictEqual(section.getAttribute("role"), "group", "секция без role=group");
  assert.strictEqual(section.getAttribute("aria-label"), "Интерфейс",
    "у секции неверная aria-label");
  const label = section.querySelector(".nav-menu__label");
  assert.ok(label && label.textContent.trim() === "Интерфейс",
    "нет заголовка «Интерфейс»");

  const items = toggles(app);
  assert.strictEqual(items.length, 5, "в разделе не пять переключателей панелей");
  assert.deepStrictEqual(items.map(function (item) {
    return item.getAttribute("data-panel-id");
  }), ["player", "views", "quick", "info", "groups"],
  "порядок/идентификаторы переключателей не совпали");
  assert.deepStrictEqual(items.map(function (item) {
    return item.querySelector(".view-panel-toggle__text").textContent.trim();
  }), ["Плеер", "Станции и разделы", "Быстрые действия", "Источники и сеть", "Группы станций"],
  "подписи переключателей не совпали");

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

test("2. perf переехал в «Интерфейс» как cards-only, PiP доступен обеим компоновкам", function () {
  const app = boot();
  const perf = app.document.querySelector(".view-perf-toggle");
  const pip = app.document.getElementById("view-pip-toggle");
  assert.ok(perf, "нет «Минималистичного режима»");
  assert.ok(pip, "нет кнопки «Плавающий мини-плеер»");

  assert.ok(perf.closest(".view-section--interface"),
    "«Минималистичный режим» не перенесён в раздел «Интерфейс»");
  assert.ok(perf.classList.contains("cards-only"),
    "«Минималистичный режим» должен быть .cards-only");
  assert.strictEqual(perf.getAttribute("data-command"), "ui:perf-mode",
    "у perf-переключателя неверная команда");

  assert.ok(pip.closest(".view-section--interface"),
    "«Плавающий мини-плеер» не в разделе «Интерфейс»");
  assert.strictEqual(pip.getAttribute("data-command"), "ui:pip",
    "у PiP-переключателя неверная команда");
  assert.strictEqual(pip.className.indexOf("cards-only"), -1,
    "PiP не должен быть .cards-only — он работает и в «Пульте»");
});

/* --------------------------------------------------------------------------
   2. nav.js: aria-checked/disabled
   -------------------------------------------------------------------------- */

test("3. nav.js синхронизирует галочки и disabled последней видимой панели", function () {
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
   3. Геометрия и CSS eye-off-зоны
   -------------------------------------------------------------------------- */

test("4. hideZoneRect: низ по центру, hit-test и узкий viewport", function () {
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

test("5. CSS-контракт: зона eye-off и переключатели панелей в меню", function () {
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
