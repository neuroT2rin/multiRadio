/**
 * tests/console.test.js — «Пульт» (U3) без браузера.
 * Запуск: node tests/console.test.js
 *
 * Проверяется:
 *  1. store: ui.layout по умолчанию «cards», setLayout('console') меняет
 *     состояние, событие и снимок; неверное значение игнорируется; старые
 *     снимки без поля открывают «Карточки»; тема и perfMode не меняют
 *     компоновку;
 *  2. статический контракт разметки: переключатель только в настройках,
 *     библиотека, таблица, пояс строки, строка состояния и меню строки;
 *  3. порядок подключения console.css (до performance.css) и console.js;
 *  4. css/console.css: каркас, прямые углы, скрытие меню «Вид» и фоновой
 *     визуализации, адаптив 900/720/600 и служебные классы скрыты в
 *     «Карточках»;
 *  5. модули, которые меняют поведение по компоновке: views/groups/
 *     visualizer/stations/settings/main/console.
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
   Окружение для стора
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
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
const config = MR.config;
store.init();

/* --------------------------------------------------------------------------
   1. Стор
   -------------------------------------------------------------------------- */

test("ui.layout по умолчанию — «Карточки», config знает обе компоновки", () => {
  assert.deepStrictEqual(config.layouts, ["cards", "console"]);
  assert.strictEqual(config.layoutLabels.cards, "Карточки");
  assert.strictEqual(config.layoutLabels.console, "Пульт");
  assert.strictEqual(store.state.ui.layout, "cards");
});

test("setLayout('console') меняет состояние, событие и снимок", () => {
  let events = 0;
  const off = store.on("ui", () => { events += 1; });

  assert.strictEqual(store.setLayout("bogus"), "cards");
  assert.strictEqual(events, 0, "неизвестное значение не должно менять состояние");

  assert.strictEqual(store.setLayout("console"), "console");
  assert.strictEqual(store.state.ui.layout, "console");
  assert.strictEqual(events, 1, "смена компоновки должна опубликовать ui");

  const snapshot = store.serialize();
  assert.strictEqual(snapshot.ui.layout, "console");

  store.saveNow();
  const saved = JSON.parse(global.localStorage.getItem(config.storageKey));
  assert.strictEqual(saved.ui.layout, "console", "компоновка пишется в localStorage");

  off();
});

test("тема и производительный режим не меняют компоновку", () => {
  store.setLayout("console");
  store.setTheme("light");
  store.setPerfMode(true);
  assert.strictEqual(store.state.ui.layout, "console");
  store.setPerfMode(false);
  store.setTheme("dark");
  assert.strictEqual(store.state.ui.layout, "console");
});

test("hydrate: старый снимок без layout → «Карточки», console → «Пульт», мусор → «Карточки»", () => {
  const snapshot = store.serialize();
  const stations = snapshot.stations;

  store.hydrate({ version: 2, stations: stations });
  assert.strictEqual(store.state.ui.layout, "cards", "старый снимок открывает «Карточки»");

  store.hydrate({ version: 2, stations: stations, ui: { layout: "console" } });
  assert.strictEqual(store.state.ui.layout, "console");

  store.hydrate({ version: 2, stations: stations, ui: { layout: "unknown" } });
  assert.strictEqual(store.state.ui.layout, "cards");

  store.hydrate(snapshot);
  assert.strictEqual(store.state.ui.layout, "console", "снимок «Пульта» переживает reload");
});

/* --------------------------------------------------------------------------
   2. Статический контракт разметки
   -------------------------------------------------------------------------- */

const index = read("index.html");

test("index: ссылка на console.css идёт до performance.css, console.js подключён", () => {
  const consoleCss = index.indexOf("css/console.css");
  const performanceCss = index.indexOf("css/performance.css");
  assert.ok(consoleCss !== -1, "нет css/console.css");
  assert.ok(performanceCss !== -1, "нет css/performance.css");
  assert.ok(consoleCss < performanceCss, "console.css должен идти до performance.css");
  assert.ok(index.includes('src="js/ui/console.js"'), "нет js/ui/console.js");
});

test("index: до отрисовки читается сохранённая компоновка", () => {
  assert.ok(index.includes('document.documentElement.dataset.layout = "cards"'));
  assert.ok(index.includes('saved.ui.layout === "console"'));
  assert.ok(index.includes('document.documentElement.dataset.layout = "console"'));
});

test("index: переключатель компоновки находится в настройках", () => {
  assert.ok(index.includes('id="setting-layout"'));
  assert.ok(index.includes('value="cards"'));
  assert.ok(index.includes('value="console"'));
  assert.ok(index.includes("Компоновка"));
  assert.ok(index.includes('aria-labelledby="settings-appearance"'));
});

test("index: есть библиотека, таблица, полоса потока, строка состояния и меню строки", () => {
  [
    'id="content-side"',
    'id="console-lib-toggle"',
    'id="console-lib-close"',
    'data-console-nav="all"',
    'data-console-nav="favorites"',
    'data-console-nav="recent"',
    'data-command="console:show-recent"',
    "class=\"console-table-head\"",
    'id="console-status"',
    'id="console-status-slot"',
    'id="console-status-bitrate"',
    'id="console-status-count"',
    'id="console-info-toggle"',
    'id="row-menu"',
    'class="console-strip-modes"',
    'data-mini-mode="wave"',
    'data-mini-mode="ribbon"',
    'data-mini-mode="sparkle"',
    'id="console-lib-scrim"',
    'id="info-card"',
  ].forEach((needle) => assert.ok(index.includes(needle), "нет " + needle));
});

test("settings.js: select компоновки связан со стором и синхронизируется", () => {
  const source = read("js/ui/settings.js");
  assert.ok(source.includes('dom.$("#setting-layout")'));
  assert.ok(source.includes("store.setLayout(layoutSelect.value)"));
  assert.ok(source.includes("layoutSelect.value = store.state.ui.layout"));
  assert.ok(source.includes("config.layoutLabels"));
});

/* --------------------------------------------------------------------------
   3. CSS/JS контракт «Пульта»
   -------------------------------------------------------------------------- */

const css = read("css/console.css");
const consoleJs = read("js/ui/console.js");

test("css: служебные элементы «Пульта» скрыты вне console", () => {
  const start = css.indexOf("Служебные элементы «Пульта» скрыты");
  assert.ok(start !== -1);
  const head = css.slice(start, css.indexOf("/* Меню строки", start));
  [
    ".console-lib-head",
    ".console-nav",
    ".console-lib-actions",
    ".console-lib-toggle",
    ".console-lib-scrim",
    ".console-table-head",
    ".console-strip-modes",
    ".console-status",
    ".row-menu",
    ".row-menu-btn",
  ].forEach((selector) => assert.ok(head.includes(selector), "не скрыт " + selector));
});

test("css: каркас «меню → плеер → библиотека/таблица → строка состояния»", () => {
  assert.ok(css.includes("html[data-layout=\"console\"] body"));
  assert.ok(css.includes("height: 100dvh"));
  assert.ok(css.includes("grid-template-columns: 232px minmax(0, 1fr)"));
  assert.ok(css.includes("--c-actions-width: 112px"));
  assert.ok(css.includes("min-height: var(--c-status-height)"));
  assert.ok(css.includes("html[data-layout=\"console\"] .console-status"));
  assert.ok(css.includes("html[data-layout=\"console\"] .console-table-head"));
  assert.ok(css.includes("html[data-layout=\"console\"] .station-row"));
});

test("css: прямые углы, без свечения; меню «Вид» и фоновая визуализация отключены", () => {
  assert.ok(css.includes("--radius-xl: 0px"));
  assert.ok(css.includes("--panel-radius: 0px"));
  assert.ok(css.includes("--glow-accent: none"));
  assert.ok(/html\[data-layout="console"\]\s+\.nav-group--view\s*\{[^}]*display:\s*none/.test(css));
  assert.ok(/html\[data-layout="console"\]\s+\.bg-visualizer\s*\{[^}]*display:\s*none/.test(css));
  assert.ok(/html\[data-layout="console"\]\s+#viz-toggle\s*\{[^}]*display:\s*none/.test(css));
});

test("css: тема и фон задают токены, компоновка не двоится", () => {
  assert.ok(css.includes("html[data-theme=\"light\"][data-layout=\"console\"]"));
  assert.ok(css.includes("var(--accent)"));
  assert.ok(css.includes("--c-base"));
  assert.ok(css.includes("scrollbar-gutter: auto"));
  assert.ok(css.includes("html[data-layout=\"console\"] #network-badge"));
});

test("css: адаптив — библиотека раскрывается, таблица упрощается", () => {
  assert.ok(css.includes("@media (max-width: 900px)"));
  assert.ok(css.includes("@media (max-width: 720px)"));
  assert.ok(css.includes("@media (max-width: 600px)"));
  assert.ok(css.includes("body.console-lib-open .content-side"));
  assert.ok(css.includes("--c-actions-width: 76px"));
  assert.ok(css.includes(".console-status__item--bitrate"));
});

test("console.js: команды, состояние и защита от повторного init/dispose", () => {
  [
    '"console:toggle-library"',
    '"console:toggle-info"',
    '"console:show-recent"',
    '"console:row-menu"',
    '"console:row-move"',
    "MR.consoleUI =",
    "isOverlayOpen",
    "openRowMenu",
    "closeRowMenu",
    "isRowMenuOpen",
    "applyLayout",
    "bridgeFavorites",
    "getRowMenuItems",
    "positionRowMenu",
    "console-lib-open",
    "console-info-open",
  ].forEach((needle) => assert.ok(consoleJs.includes(needle), "console.js: нет " + needle));

  // Меню строки наполняется через dom.el/textContent — без innerHTML.
  assert.ok(!/innerHTML/.test(consoleJs), "console.js не должен использовать innerHTML");
  assert.ok(consoleJs.includes("dom.el(\"button\""));
  assert.ok(consoleJs.includes("dom.el(\"span\""));
});

test("console.js: меню строки имеет правку, ссылку, радиокнопку и перенос", () => {
  [
    "Редактировать…",
    "Ссылка…",
    "Радиокнопка",
    "Переместить в группу…",
    '"station:edit"',
    '"station:share"',
    '"station:assign-hotkey"',
    "console:row-move",
    "Назад",
    "Без группы",
  ].forEach((needle) => assert.ok(consoleJs.includes(needle), "меню строки: нет " + needle));
});

test("взаимодействие модулей: views, groups, stations, visualizer, main", () => {
  const views = read("js/ui/views.js");
  assert.ok(views.includes('store.state.ui.layout === "console"'));
  assert.ok(views.includes("favoritesOnly: true"));
  assert.ok(views.includes("recentOnly: false"));

  const groups = read("js/ui/groups.js");
  assert.ok(groups.includes('store.state.ui.layout === "console"'));
  assert.ok(groups.includes("recentOnly: false, groupId: groupId"));

  const stations = read("js/ui/stations.js");
  assert.ok(stations.includes('dataset: { command: "console:row-menu", stationId: station.id }'));
  assert.ok(stations.includes("row-menu-btn"));

  const visualizer = read("js/visualizer/index.js");
  assert.ok(visualizer.includes("function isConsoleLayout()"));
  assert.ok(visualizer.includes("!isConsoleLayout()"));
  assert.ok(visualizer.includes("В «Пульте» остаётся только полоса потока"));

  const main = read("js/main.js");
  assert.ok(main.includes("MR.consoleUI.init()"));
  assert.ok(main.includes("MR.consoleUI.dispose()"));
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
