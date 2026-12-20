/**
 * tests/pult.test.js — «Пульт» (U3) без браузера.
 * Запуск: node tests/pult.test.js
 *
 * Проверяется:
 *  1. store: ui.layout и ui.pult (панели/колонки/сортировка/акцент),
 *     setPultPrefs, снимок, hydrate, старые снимки, независимость от темы;
 *  2. статический контракт отдельного представления: #pult-root, своя
 *     разметка/меню/таблица/плеер/настройки, переключатель в настройках;
 *  3. отсутствие эмодзи и старой Pult-разметки в «Пультах»;
 *  4. css/pult.css: показ/скрытие представлений, токены, панели, адаптив,
 *     акцент «Из фона»;
 *  5. модули js/ui/pult/*: таблица с сортировкой (без перетаскивания),
 *     собственные меню и настройки, общие данные через MR.pultUI;
 *  6. связки visualizer/shortcuts/main/visualizer и удаление прежней
 *     Pult-надстройки из «Карточек».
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
   1. Store
   -------------------------------------------------------------------------- */

test("ui.layout и ui.pult имеют значения по умолчанию, config знает их ключи", () => {
  assert.deepStrictEqual(config.layouts, ["console", "cards"]);
  assert.strictEqual(config.layoutLabels.console, "Пульт");
  assert.strictEqual(config.layoutLabels.cards, "Карточки");
  assert.deepStrictEqual(config.pult.panels, ["sidebar", "player", "wave", "status", "groups"]);
  assert.deepStrictEqual(config.pult.columns, ["genre", "bitrate", "favorite"]);
  assert.deepStrictEqual(config.pult.sorts, ["name", "genre", "bitrate", "favorite"]);
  assert.strictEqual(store.state.ui.layout, "console");
  assert.deepStrictEqual(store.state.ui.pult.panels, {
    sidebar: true, player: true, wave: true, status: true, groups: true,
  });
  assert.deepStrictEqual(store.state.ui.pult.columns, {
    genre: true, bitrate: true, favorite: true,
  });
  assert.deepStrictEqual(store.state.ui.pult.sort, { key: "name", dir: "asc" });
  assert.strictEqual(store.state.ui.pult.accent, "auto");
});

test("setPultPrefs: частичный патч, валидация, событие и снимок", () => {
  let events = 0;
  const off = store.on("ui", () => { events += 1; });

  const applied = store.setPultPrefs({
    panels: { player: false, bogus: false },
    columns: { genre: false },
    sort: { key: "genre", dir: "desc" },
    accent: "graphite",
  });
  assert.strictEqual(applied.panels.player, false);
  assert.strictEqual(applied.panels.sidebar, true);
  assert.strictEqual(applied.panels.bogus === undefined, true);
  assert.strictEqual(applied.columns.genre, false);
  assert.strictEqual(applied.columns.bitrate, true);
  assert.deepStrictEqual(applied.sort, { key: "genre", dir: "desc" });
  assert.strictEqual(applied.accent, "graphite");
  assert.strictEqual(events, 1);

  // Неизвестные значения не ломают и откатываются к безопасным.
  const invalid = store.setPultPrefs({ sort: { key: "no-such", dir: "sideways" }, accent: "purple" });
  assert.deepStrictEqual(invalid.sort, { key: "name", dir: "asc" });
  assert.strictEqual(invalid.accent, "auto");
  assert.strictEqual(events, 2);

  const snapshot = store.serialize();
  assert.strictEqual(snapshot.ui.pult.panels.player, false);
  assert.strictEqual(snapshot.ui.pult.columns.genre, false);
  assert.deepStrictEqual(snapshot.ui.pult.sort, { key: "name", dir: "asc" });
  assert.strictEqual(snapshot.ui.pult.accent, "auto");

  store.saveNow();
  const saved = JSON.parse(global.localStorage.getItem(config.storageKey));
  assert.strictEqual(saved.ui.pult.panels.player, false);
  assert.strictEqual(saved.ui.pult.sort.key, "name");

  off();
  store.setPultPrefs({
    panels: { player: true },
    columns: { genre: true },
    sort: { key: "name", dir: "asc" },
    accent: "auto",
  });
});

test("hydrate: старый снимок получает дефолты ui.pult, новый сохраняет настройки", () => {
  const snapshot = store.serialize();
  const stations = snapshot.stations;

  store.hydrate({ version: 2, stations: stations });
  assert.deepStrictEqual(store.state.ui.pult.panels, {
    sidebar: true, player: true, wave: true, status: true, groups: true,
  });
  assert.strictEqual(store.state.ui.pult.sort.key, "name");
  assert.strictEqual(store.state.ui.layout, "console");

  const custom = store.serialize();
  custom.ui.layout = "console";
  custom.ui.pult = {
    panels: { sidebar: false, player: true, wave: false, status: true, groups: true },
    columns: { genre: true, bitrate: false, favorite: true },
    sort: { key: "bitrate", dir: "desc" },
    accent: "green",
  };
  store.hydrate(custom);
  assert.strictEqual(store.state.ui.layout, "console");
  assert.strictEqual(store.state.ui.pult.panels.sidebar, false);
  assert.strictEqual(store.state.ui.pult.columns.bitrate, false);
  assert.deepStrictEqual(store.state.ui.pult.sort, { key: "bitrate", dir: "desc" });
  assert.strictEqual(store.state.ui.pult.accent, "green");

  store.hydrate({ version: 2, stations: stations, ui: { layout: "bogus", pult: "bogus" } });
  assert.strictEqual(store.state.ui.layout, "console");
  assert.strictEqual(store.state.ui.pult.accent, "auto");
});

test("компоновка «Пульта» и его настройки не зависят от темы и perfMode", () => {
  store.setLayout("console");
  store.setTheme("light");
  store.setPerfMode(true);
  store.setPultPrefs({ accent: "warm" });
  assert.strictEqual(store.state.ui.layout, "console");
  assert.strictEqual(store.state.ui.pult.accent, "warm");
  store.setPerfMode(false);
  store.setTheme("dark");
  store.setLayout("cards");
  assert.strictEqual(store.state.ui.pult.accent, "warm");
});

/* --------------------------------------------------------------------------
   2. Статический контракт
   -------------------------------------------------------------------------- */

const index = read("index.html");
const pultCss = read("css/pult.css");

test("index: pult.css перед performance.css и отдельные скрипты представления", () => {
  const pultLink = index.indexOf('href="css/pult.css"');
  const perfLink = index.indexOf('href="css/performance.css"');
  assert.ok(pultLink !== -1, "нет ссылки на pult.css");
  assert.ok(perfLink !== -1);
  assert.ok(pultLink < perfLink, "pult.css должен идти до performance.css");

  [
    "js/ui/pult/icons.js",
    "js/ui/pult/library.js",
    "js/ui/pult/table.js",
    "js/ui/pult/player.js",
    "js/ui/pult/settings.js",
    "js/ui/pult/menus.js",
    "js/ui/pult/index.js",
  ].forEach((file) => assert.ok(index.includes(file), "не подключён " + file));
});

test("index: #pult-root — отдельный DOM с меню, библиотекой, таблицей, плеером и настройками", () => {
  [
    'id="pult-root"',
    'id="pult-menubar"',
    'id="pult-sidebar"',
    'id="pult-table"',
    'id="pult-stations"',
    'id="pult-play"',
    'id="pult-wave"',
    'id="pult-status"',
    'id="pult-menu"',
    'id="pult-settings-modal"',
    'id="pult-panel-modal"',
    'id="setting-layout"',
    'data-pult-menu="view"',
    'data-pult-category="favorites"',
    'data-pult-open="equalizer"',
    'id="pult-settings-body"',
    'id="pult-sidebar-toggle"',
    'id="pult-menu-mobile"',
  ].forEach((needle) => assert.ok(index.includes(needle), "нет " + needle));
});

test("index: в разметке «Пульта» нет эмодзи и старой Pult-надстройки", () => {
  const start = index.indexOf('id="pult-root"');
  const end = index.indexOf("<!-- Ядро -->", start);
  assert.ok(start !== -1 && end > start, "не найден блок #pult-root");
  const markup = index.slice(start, end);
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(markup),
    "в разметке «Пульта» остались эмодзи");
  [
    "console-status",
    "console-lib-head",
    "console-table-head",
    "console-strip-modes",
    "row-menu-btn",
    "console-nav",
  ].forEach((old) => assert.ok(!index.includes(old), "осталась старая разметка: " + old));
});

test("index: переключатель компоновки есть и в «Настройках», и в старом окне настроек", () => {
  assert.ok(index.includes('id="setting-layout"'));
  assert.ok(index.includes("Компоновка"));
  assert.ok(index.includes("settings-appearance"));
  assert.ok(index.includes("pult-settings-title"));
  assert.ok(index.includes("pult-settings-extra"));
});

/* --------------------------------------------------------------------------
   3. CSS
   -------------------------------------------------------------------------- */

test("css: старый экран скрыт в «Пультах», #pult-root показан", () => {
  assert.ok(pultCss.includes("#pult-root {"));
  assert.ok(pultCss.includes("display: none;"));
  assert.ok(/html\[data-layout="console"\]\s+#pult-root\s*\{[^}]*display:\s*flex/.test(pultCss));
  assert.ok(/html\[data-layout="console"\]\s+\.app-header[\s\S]*?display:\s*none !important/.test(pultCss));
  assert.ok(pultCss.includes("html[data-layout=\"console\"] .bg-visualizer"));
});

test("css: нейтральные токены, тёплый акцент и «Из фона» через has-wallpaper", () => {
  assert.ok(pultCss.includes("--pult-bg"));
  assert.ok(pultCss.includes("--pult-accent: #d2a05e"));
  assert.ok(pultCss.includes("--pult-accent: #d2a05e") && pultCss.includes("--pult-text: #e7eaee"));
  assert.ok(pultCss.includes("html[data-layout=\"console\"][data-pult-accent=\"auto\"].has-wallpaper"));
  assert.ok(pultCss.includes("--pult-accent: var(--accent)"));
  assert.ok(pultCss.includes("html[data-theme=\"light\"][data-layout=\"console\"]"));
});

test("css: таблица/панели/плеер/строка состояния и показ-скрытие панелей", () => {
  assert.ok(pultCss.includes(".pult-table"));
  assert.ok(pultCss.includes(".pult-table thead th"));
  assert.ok(pultCss.includes(".pult-player__wave canvas"));
  assert.ok(pultCss.includes(".pult-status"));
  assert.ok(pultCss.includes(".pult--no-sidebar .pult-sidebar"));
  assert.ok(pultCss.includes(".pult--no-player .pult-player"));
  assert.ok(pultCss.includes(".pult--no-wave .pult-player__wave"));
  assert.ok(pultCss.includes(".pult--no-status .pult-status"));
});

test("css: адаптив и круглые транспорт/индикаторы (без квадратных кнопок)", () => {
  assert.ok(pultCss.includes("@media (max-width: 900px)"));
  assert.ok(pultCss.includes("@media (max-width: 760px)"));
  assert.ok(pultCss.includes("@media (max-width: 600px)"));
  assert.ok(pultCss.includes("border-radius: 50%"));
  assert.ok(pultCss.includes("background: var(--pult-accent)"));
  assert.ok(pultCss.includes(".pult-sidebar-scrim"));
  assert.ok(pultCss.includes("html[data-layout=\"console\"] .health-progress"));
  assert.ok(pultCss.includes("html[data-layout=\"console\"] .health-progress__fill"));
  assert.ok(pultCss.includes("html[data-layout=\"console\"] .field--emoji"));
  assert.ok(pultCss.includes("html[data-layout=\"console\"] .search-card__add"));
  assert.ok(pultCss.includes(".pult--perf .pult-sidebar"));
});

/* --------------------------------------------------------------------------
   4. Модули «Пульта»
   -------------------------------------------------------------------------- */

const tableJs = read("js/ui/pult/table.js");
const playerJs = read("js/ui/pult/player.js");
const settingsJs = read("js/ui/pult/settings.js");
const menusJs = read("js/ui/pult/menus.js");
const pultIndexJs = read("js/ui/pult/index.js");
const iconsJs = read("js/ui/pult/icons.js");
const libraryJs = read("js/ui/pult/library.js");

test("таблица: сортировка, строковое меню, без перетаскивания", () => {
  assert.ok(tableJs.includes("function sortStations"));
  assert.ok(tableJs.includes("Intl.Collator"));
  assert.ok(tableJs.includes("data-pult-sort"));
  assert.ok(tableJs.includes("data-pult-row-menu"));
  assert.ok(tableJs.includes("data-pult-favorite"));
  assert.ok(tableJs.includes("function healthInfo"));
  assert.ok(tableJs.includes("captureFocus"));
  assert.ok(tableJs.includes("restoreFocus"));
  assert.ok(tableJs.includes("pult:show-all"));
  assert.ok(tableJs.includes("pult:clear-search"));
  assert.ok(!tableJs.includes("MR.reorder"));
  assert.ok(!tableJs.includes("reorder"));
  assert.ok(!tableJs.includes("innerHTML"));
});

test("плеер: собственная полоса потока на canvas и общие команды", () => {
  assert.ok(playerJs.includes("drawWave"));
  assert.ok(playerJs.includes("ResizeObserver"));
  assert.ok(playerJs.includes("MR.recorder.isRecording"));
  assert.ok(playerJs.includes("MR.sleepTimer"));
  assert.ok(playerJs.includes("setVolume"));
  assert.ok(playerJs.includes("pult-wave"));
  assert.ok(!playerJs.includes("requestAnimationFrame"));
});

test("настройки: 5 вкладок, панели, колонки, фон, акцент, компоновка", () => {
  ["Интерфейс", "Панели", "Таблица", "Фон", "Акцент"].forEach(function (label) {
    assert.ok(settingsJs.includes(label), "нет вкладки " + label);
  });
  assert.ok(settingsJs.includes("setPultPrefs"));
  assert.ok(settingsJs.includes("setLayout"));
  assert.ok(settingsJs.includes("setTheme"));
  assert.ok(settingsJs.includes("data-pult-settings-tab"));
  assert.ok(settingsJs.includes("openLegacySettings"));
  assert.ok(settingsJs.includes("pult-checkbox"));
  assert.ok(settingsJs.includes("mountBackground"));
  assert.ok(settingsJs.includes("releaseBackground"));
  assert.ok(settingsJs.includes("backgroundSection"));
  assert.ok(pultCss.includes(".pult-background"));
});

test("меню: свои верхние меню, панели и меню строки", () => {
  ["app", "view", "playback", "library", "help", "mobile", "buildRowMenu"].forEach(function (part) {
    assert.ok(menusJs.includes(part), "нет части меню " + part);
  });
  assert.ok(menusJs.includes("Переместить в группу"));
  assert.ok(menusJs.includes("Панели"));
  assert.ok(menusJs.includes("openRow"));
  assert.ok(menusJs.includes("aria-checked"));
  assert.ok(menusJs.includes("ui:pip"));
});

test("контроллер: активность, связка фильтров, inert/focus trap, общие панели", () => {
  [
    "MR.pultUI =",
    "isActive",
    "isOverlayOpen",
    "drawWave",
    "syncFilters",
    "body.console-lib-open",
    "pult--sidebar-open",
    "setBackgroundInert",
    "openPanelModal",
    "restorePanel",
    "openLegacySettings",
    "pult-sidebar-scrim",
    "applyLayout",
    "openView",
    "focusSearch",
    "pult:show-all",
    "pult:clear-search",
    "settings:open-legacy",
    "setVizMode(false)",
    "pult--perf",
  ].forEach(function (needle) {
    if (needle === "body.console-lib-open") {
      assert.ok(!pultIndexJs.includes(needle), "старый drawer-класс не должен остаться");
      return;
    }
    assert.ok(pultIndexJs.includes(needle), "controller: нет " + needle);
  });
  assert.ok(iconsJs.includes("MR.pultIcons"));
  assert.ok(iconsJs.includes("createElementNS"));
  assert.ok(iconsJs.includes("forCommand"));
  assert.ok(libraryJs.includes("getVisibleStations"));
});

test("интеграция: палитра, разделы, поиск и настройки ведут в «Пульт»", () => {
  const palette = read("js/ui/command-palette.js");
  assert.ok(palette.includes("MR.pultIcons.forCommand"));
  assert.ok(palette.includes("isPultActive"));
  assert.ok(palette.includes("data-pult-icon"));

  const views = read("js/ui/views.js");
  assert.ok(views.includes("MR.pultUI.openView"));
  assert.ok(views.includes('openView("stations")'));

  const settings = read("js/ui/settings.js");
  assert.ok(settings.includes("MR.pultUI.openSettings"));
  assert.ok(settings.includes("settings:open-legacy"));

  const shortcuts = read("js/ui/shortcuts.js");
  assert.ok(shortcuts.includes("MR.pultUI.focusSearch"));

  assert.ok(index.includes('id="pult-empty-action"'));
  assert.ok(index.includes("shortcut-row--cards-only"));
  assert.ok(index.includes("pult-only"));
  assert.ok(pultCss.includes("html[data-layout=\"console\"] .pult-only"));
  assert.ok(pultCss.includes("html[data-layout=\"console\"] .shortcut-row--cards-only"));
});

/* --------------------------------------------------------------------------
   5. Общие модули и чистота «Карточек»
   -------------------------------------------------------------------------- */

test("visualizer и shortcuts: учитывают «Пульт»", () => {
  const visualizer = read("js/visualizer/index.js");
  assert.ok(visualizer.includes("MR.pultUI.isActive"));
  assert.ok(visualizer.includes("MR.pultUI.drawWave"));
  assert.ok(visualizer.includes("isOverlayOpen"));
  assert.ok(visualizer.includes("MR.pultUI.isOverlayOpen"));
  assert.ok(visualizer.includes("В «Пультах» остаётся только полоса потока в плеере."));

  const shortcuts = read("js/ui/shortcuts.js");
  assert.ok(shortcuts.includes("MR.pultUI.isOverlayOpen"));
});

test("main: инициализация/освобождение «Пульта»", () => {
  const main = read("js/main.js");
  assert.ok(main.includes("MR.pultUI.init()"));
  assert.ok(main.includes("MR.pultUI.dispose()"));
});

test("старая Pult-надстройка убрана из «Карточек» и их модулей", () => {
  const stations = read("js/ui/stations.js");
  const groups = read("js/ui/groups.js");
  const views = read("js/ui/views.js");
  assert.ok(!stations.includes("row-menu-btn"));
  assert.ok(!groups.includes('store.state.ui.layout === "console"'));
  assert.ok(!views.includes('store.state.ui.layout === "console"'));
  assert.ok(!index.includes("console-nav"));
  assert.ok(!index.includes("console-status"));
  assert.ok(!index.includes("row-menu-btn"));
});

test("старые Pult-файлы удалены, остался только новый модуль", () => {
  assert.strictEqual(fs.existsSync(path.join(root, "js/ui/console.js")), false);
  assert.strictEqual(fs.existsSync(path.join(root, "css/console.css")), false);
  assert.strictEqual(fs.existsSync(path.join(root, "tests/console.test.js")), false);
  assert.ok(fs.existsSync(path.join(root, "css/pult.css")));
  assert.ok(fs.existsSync(path.join(root, "js/ui/pult/index.js")));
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
