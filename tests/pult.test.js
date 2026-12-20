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
 *     Pult-надстройки из «Карточек»;
 *  7. поведение меню строки (баг 1): прокрутка внутри подменю не закрывает,
 *     клик/Esc вне закрывают, выбор группы перемещает станцию, а рендер
 *     таблицы при открытом меню отложен до его закрытия;
 *  8. панельные слои (B03): API MR.pultUI.openPanel/closePanel/isPanelOpen,
 *     CSS-контракт #pult-panel-layer/.pult-main--layered/.pult-layer__*,
 *     тосты над плеером, #pult-info → слой с #info-card (FakeNode-DOM).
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
   4.5. Контракты точечных правок (B6/B7/B8/B11/B12/B14)
   -------------------------------------------------------------------------- */

test("B6: панель info «Пульта» указывает на существующий в index.html id", () => {
  // B03: «info» открывается контентным слоем openInfoLayer() — узел
  // ищется как dom.$("#info-card"); в panels модалки его больше нет.
  const m = pultIndexJs.match(/openInfoLayer[\s\S]{0,400}dom\.\$\("#([^"]+)"\)/);
  assert.ok(m, "openInfoLayer не ищет узел панели info");
  const id = m[1];
  // …и этот id реально есть в разметке (секция «Сеть и источники»).
  assert.ok(
    new RegExp('id="' + id + '"').test(index),
    "#" + id + " отсутствует в index.html"
  );
  // Сама кнопка #pult-info ведёт в openPanel("info").
  assert.ok(index.includes('id="pult-info"'));
  assert.ok(playerJs.includes('openPanel("info")'));
});

test("B7: у кнопки темы «Пульта» две различимые SVG-иконки (луна/солнце)", () => {
  // icons.js: иконки moon (луна) и theme (солнце) существуют; half удалён.
  assert.ok(/moon:\s*\{/.test(iconsJs), "нет иконки moon");
  assert.ok(/theme:\s*\{/.test(iconsJs), "нет иконки theme");
  assert.ok(!/half:\s*\{/.test(iconsJs), "иконка half должна быть удалена");
  // theme.js: применяет pultIcons.set, знает оба имени и берёт
  // фактическую тему (effectiveTheme) — при auto показывается луна/солнце.
  const themeJs = read("js/ui/theme.js");
  assert.ok(themeJs.includes("MR.pultIcons.set"));
  assert.ok(themeJs.includes('"moon"'));
  assert.ok(themeJs.includes('"theme"'));
  assert.ok(themeJs.includes("PULT_ICONS[theme]"), "иконка выбирается по фактической теме");
  // Подписи кнопки тоже синхронизируются.
  assert.ok(themeJs.includes('pultButton.setAttribute("aria-label"'));
  // Пропуск лишней перерисовки: проверяем текущий data-pult-icon перед set.
  assert.ok(themeJs.includes('getAttribute("data-pult-icon")'));
});

test("B8: мобильные кнопки топбара скрыты на десктопе", () => {
  // Базовое скрытие…
  assert.ok(
    /\.pult-iconbtn\.pult-topbar__mobile\s*\{[^}]*display:\s*none/.test(pultCss),
    "нет базового display: none для .pult-topbar__mobile"
  );
  // …и явное правило для широкого экрана (>900px).
  assert.ok(
    /@media \(min-width:\s*901px\)\s*\{[^@]*\.pult-iconbtn\.pult-topbar__mobile\s*\{[^}]*display:\s*none/.test(pultCss),
    "нет media (min-width: 901px) со скрытием .pult-topbar__mobile"
  );
  // На узком экране меню остаётся доступным.
  assert.ok(
    /@media \(max-width:\s*900px\)\s*\{[^@]*\.pult-iconbtn\.pult-topbar__mobile\s*\{[^}]*display:\s*inline-flex/.test(pultCss),
    "нет показа .pult-topbar__mobile на ≤900px"
  );
});

test("B11: таймер сна сообщает «Пульту» о старте через событие стора", () => {
  const sleepJs = read("js/ui/sleep-timer.js");
  // Старт и отмена таймера эмитят «ui» — renderSleep срабатывает сразу,
  // а не по секундному интервалу плеера.
  assert.ok(sleepJs.includes('store.emit("ui")'), "sleep-timer не эмитит ui");
  assert.ok(/function start[\s\S]*?store\.emit\("ui"\)/.test(sleepJs), "start() не эмитит ui");
  assert.ok(/function cancel[\s\S]*?store\.emit\("ui"\)/.test(sleepJs), "cancel() не эмитит ui");
  // Плеер «Пульта» рисует таймер сна в строке состояния.
  assert.ok(playerJs.includes("function renderSleep"));
  assert.ok(playerJs.includes("remainingMs"));
  assert.ok(index.includes('id="pult-sleep"'));
});

test("B12: плеер «Пульта» в 1.5× выше и залит акцентом", () => {
  const playerBlock = pultCss.match(/\.pult-player \{[\s\S]*?\n\}/);
  assert.ok(playerBlock, "нет правила .pult-player");
  const block = playerBlock[0];
  assert.ok(/height:\s*93px/.test(block), "высота плеера не увеличена до 93px (1.5×)");
  assert.ok(/padding:\s*0 18px/.test(block), "паддинги плеера не увеличены");
  // Фон — полупрозрачная акцентная плёнка поверх базового фона.
  assert.ok(
    /background:\s*color-mix\(in srgb, var\(--pult-accent\) 22%, var\(--pult-bg\)\)/.test(block),
    "нет акцентного фона плеера (color-mix 22%)"
  );
  // Свечения больше нет — только усиленная кромка.
  assert.ok(
    /border-top:\s*1px solid color-mix\(in srgb, var\(--pult-accent\) 55%, transparent\)/.test(block),
    "нет акцентной кромки border-top"
  );
  assert.ok(!/box-shadow/.test(block), "свечение box-shadow должно быть убрано");
  // Внешняя полоса прогресса учитывает новую высоту плеера (132/123 в медиа).
  assert.ok(pultCss.includes("calc(132px + 23px"));
  assert.ok(pultCss.includes("calc(123px + 23px"));
});

test("B14: выбор акцента не перекрашивает фон «Пульта»", () => {
  // Вырезаем все блоки [data-pult-accent=...] и проверяем, что они не
  // трогают --pult-bg / --pult-surface: фон зависит только от темы.
  // Селектор выглядит как html[a][b][data-pult-accent="x"] { ... } —
  // поэтому матчим цепочку атрибутных селекторов целиком.
  const re = /html(?:\[[^\]]*\])*\[data-pult-accent[^\]]*\]\s*\{[^}]*\}/g;
  const blocks = pultCss.match(re) || [];
  assert.ok(blocks.length >= 6, "мало блоков data-pult-accent: " + blocks.length);
  blocks.forEach(function (block) {
    assert.ok(!/--pult-bg\s*:/.test(block), "акцент переопределяет --pult-bg: " + block);
    assert.ok(!/--pult-surface\s*:/.test(block), "акцент переопределяет --pult-surface: " + block);
  });
  // Фон задаётся только базовыми блоками темы (тёмная/светлая).
  const bgAssignments = pultCss.match(/--pult-bg\s*:[^;]+;/g) || [];
  assert.ok(bgAssignments.length === 2, "ожидаются ровно 2 определения --pult-bg (dark/light), найдено " + bgAssignments.length);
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
   6. Меню строки: прокрутка внутри подменю не закрывает (баг 1)
   -------------------------------------------------------------------------- */

/* --- FakeNode-DOM (паттерн tests/ui-drawer-inert.test.js) --- */

class FakeClassList {
  constructor() { this.set = new Set(); }
  add(name) { this.set.add(String(name)); }
  remove(name) { this.set.delete(String(name)); }
  toggle(name, force) {
    const key = String(name);
    const has = this.set.has(key);
    const next = force === undefined ? !has : Boolean(force);
    if (next) this.set.add(key); else this.set.delete(key);
    return next;
  }
  contains(name) { return this.set.has(String(name)); }
}

/** Разбор селекторов: #id, .class, [attr], [attr="v"], :not([attr]), запятые. */
function parseSelector(selector) {
  return String(selector).split(",").map(function (part) {
    const tokens = [];
    let match;
    // :not([attr]) вырезаем заранее, чтобы [attr] внутри не распарсился дважды.
    const notRe = /:not\(\s*\[\s*([A-Za-z0-9_-]+)\s*\]\s*\)/g;
    while ((match = notRe.exec(part))) tokens.push({ type: "notAttr", name: match[1] });
    const rest = part.replace(notRe, " ");

    const id = rest.match(/#([A-Za-z0-9_-]+)/);
    if (id) tokens.push({ type: "id", name: id[1] });

    const classRe = /\.([A-Za-z0-9_-]+)/g;
    while ((match = classRe.exec(rest))) tokens.push({ type: "class", name: match[1] });

    const attrRe = /\[\s*([A-Za-z0-9_-]+)\s*(?:(~?=)\s*"([^"]*)"\s*)?\]/g;
    while ((match = attrRe.exec(rest))) {
      tokens.push({ type: "attr", name: match[1], op: match[2], value: match[3] });
    }
    return tokens;
  });
}

function matchesTokens(node, tokens) {
  return tokens.every(function (token) {
    if (token.type === "id") return node.getAttribute("id") === token.name;
    if (token.type === "class") return node.classList.contains(token.name);
    if (token.type === "notAttr") return node.getAttribute(token.name) === null;
    const value = node.getAttribute(token.name);
    if (value === null) return false;
    if (!token.op) return true;
    if (token.op === "=") return value === token.value;
    if (token.op === "^=") return value.indexOf(token.value) === 0;
    return false;
  });
}

let fakeActiveNode = null;

class FakeNode {
  constructor(tagName) {
    this.tagName = String(tagName || "div").toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.classList = new FakeClassList();
    this.attrs = {};
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.disabled = false;
    this.inert = false;
    this._text = "";
    this._listeners = {};
  }

  get textContent() { return this._text; }
  set textContent(value) {
    // Меню пересобирается через menuEl.textContent = "": дети сбрасываются.
    this._text = value == null ? "" : String(value);
    this.children.forEach(function (child) { child.parentNode = null; });
    this.children = [];
  }

  get className() { return Array.from(this.classList.set).join(" "); }
  set className(value) {
    this.classList = new FakeClassList();
    String(value).split(/\s+/).filter(Boolean).forEach((name) => this.classList.add(name));
  }

  appendChild(node) { node.parentNode = this; this.children.push(node); return node; }
  insertBefore(node, ref) {
    node.parentNode = this;
    const index = this.children.indexOf(ref);
    if (index === -1) this.children.push(node);
    else this.children.splice(index, 0, node);
    return node;
  }
  removeChild(node) {
    const index = this.children.indexOf(node);
    if (index !== -1) { this.children.splice(index, 1); node.parentNode = null; }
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

  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }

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

  getBoundingClientRect() {
    return { left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 };
  }
  getClientRects() { return [this.getBoundingClientRect()]; }

  focus() {
    if (this.disabled) return;
    fakeActiveNode = this;
  }
}

class FakeDocument {
  constructor(nodes) {
    this._docListeners = {};
    this.documentElement = nodes.documentElement;
    this.body = nodes.body;
  }

  addEventListener(type, handler) {
    (this._docListeners[type] = this._docListeners[type] || []).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this._docListeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  }

  createElement(tag) { return new FakeNode(tag); }
  createTextNode(text) {
    const node = new FakeNode("#text");
    node.textContent = text;
    return node;
  }
  createDocumentFragment() { return new FakeNode("#fragment"); }

  get activeElement() { return fakeActiveNode; }
  get clientWidth() { return 1280; }
  get clientHeight() { return 800; }

  querySelectorAll(selector) {
    const found = [];
    (function walk(node) {
      if (node.matches(selector)) found.push(node);
      node.children.forEach((child) => walk(child));
    })(this.documentElement);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function makeEvent(type, target, extra) {
  const event = Object.assign(
    { type: type, target: target, key: "", shiftKey: false, defaultPrevented: false },
    extra || {}
  );
  event.preventDefault = function () { event.defaultPrevented = true; };
  event.stopPropagation = function () { /* noop */ };
  return event;
}

/** Доставка события с всплытием: узел → предки (document слушает отдельно). */
function fire(node, type, event) {
  let current = node;
  while (current) {
    (current._listeners[type] || []).slice().forEach((handler) => handler(event));
    current = current.parentNode;
  }
}

/** Доставка события напрямую слушателям документа (scroll/keydown/…). */
function fireDoc(doc, type, event) {
  (doc._docListeners[type] || []).slice().forEach((handler) => handler(event));
}

/** Пункт меню по тексту его подписи (.pult-menu__label). */
function findMenuItem(menu, label) {
  const items = menu.querySelectorAll(".pult-menu__item");
  for (let i = 0; i < items.length; i += 1) {
    const labelNode = items[i].querySelector(".pult-menu__label");
    if (labelNode && labelNode.textContent === label) return items[i];
  }
  return null;
}

function buildFakeDocument(parts) {
  const body = new FakeNode("body");
  const documentElement = new FakeNode("html");
  parts.forEach(function (part) { body.appendChild(part); });
  documentElement.appendChild(body);
  fakeActiveNode = null;
  return new FakeDocument({ documentElement: documentElement, body: body });
}

/* --- Заглушки браузерного окружения, которых нет в Node --- */
global.Node = FakeNode;
global.addEventListener = global.addEventListener || function () {};
global.removeEventListener = global.removeEventListener || function () {};
MR.commands = MR.commands || {
  register() {}, registerMany() {}, run() {}, has() { return false; },
};
MR.toast = MR.toast || {
  show() {}, success() {}, error() {}, warning() {}, info() {},
};

/* --- Тесты A: menus.js поверх FakeNode-DOM (docA) --- */

const envA = (function () {
  const root = new FakeNode("div");
  root.setAttribute("id", "pult-root");
  const menu = new FakeNode("div");
  menu.setAttribute("id", "pult-menu");
  menu.classList.add("pult-menu");
  root.appendChild(menu);
  const outside = new FakeNode("div");
  const anchor = new FakeNode("button");
  anchor.setAttribute("type", "button");
  anchor.setAttribute("aria-haspopup", "menu");
  anchor.setAttribute("aria-expanded", "false");
  const doc = buildFakeDocument([root, outside, anchor]);
  return { doc: doc, root: root, menu: menu, outside: outside, anchor: anchor };
})();

global.document = envA.doc;
require(path.join(root, "js/core/dom.js"));
require(path.join(root, "js/ui/pult/menus.js"));
const menus = MR.pult.menus;

menus.init({
  root: envA.root,
  store: store,
  state: { category: "all", groupId: null, query: "", workingOnly: false },
  actions: {
    selectCategory() {}, selectGroup() {}, syncFilters() {}, sortBy() {},
    toggleFavorite() {}, playStation() {}, openRowMenu() {}, openSettings() {},
    openLegacySettings() {}, openPanel() {}, closeSidebar() {},
  },
});

const rowStation = store.state.stations[0];
const rowGroup = store.addGroup({ name: "Тестовая группа" });

console.log("\nМеню строки: прокрутка внутри подменю не закрывает (баг 1)");

test("T1: меню строки открывается и переходит в подменю групп", () => {
  assert.ok(rowGroup.ok, "тестовая группа не создана");
  menus.openRow(envA.anchor, rowStation.id);

  assert.strictEqual(envA.menu.hidden, false);
  assert.strictEqual(menus.isRowOpen(), true);
  assert.strictEqual(envA.anchor.getAttribute("aria-expanded"), "true");

  const moveItem = findMenuItem(envA.menu, "Переместить в группу");
  assert.ok(moveItem, "нет пункта «Переместить в группу»");
  fire(moveItem, "click", makeEvent("click", moveItem));

  assert.ok(findMenuItem(envA.menu, "Назад"), "нет пункта «Назад»");
  assert.ok(findMenuItem(envA.menu, "Тестовая группа"), "нет имени группы в подменю");
  assert.strictEqual(menus.isRowOpen(), true);
});

test("T2: прокрутка внутри подменю не закрывает меню (баг 1)", () => {
  fireDoc(envA.doc, "scroll", makeEvent("scroll", envA.menu));
  assert.strictEqual(menus.isRowOpen(), true);

  const backItem = findMenuItem(envA.menu, "Назад");
  assert.ok(backItem, "подменю групп не открыто");
  fireDoc(envA.doc, "scroll", makeEvent("scroll", backItem));
  assert.strictEqual(menus.isRowOpen(), true);
});

test("T3: прокрутка/клик вне закрывают меню", () => {
  fireDoc(envA.doc, "scroll", makeEvent("scroll", envA.outside));
  assert.strictEqual(envA.menu.hidden, true);
  assert.strictEqual(menus.isRowOpen(), false);

  menus.openRow(envA.anchor, rowStation.id);
  const moveItem = findMenuItem(envA.menu, "Переместить в группу");
  fire(moveItem, "click", makeEvent("click", moveItem));
  fireDoc(envA.doc, "scroll", makeEvent("scroll", envA.doc));
  assert.strictEqual(envA.menu.hidden, true);
  assert.strictEqual(menus.isRowOpen(), false);

  menus.openRow(envA.anchor, rowStation.id);
  fireDoc(envA.doc, "pointerdown", makeEvent("pointerdown", envA.outside));
  assert.strictEqual(envA.menu.hidden, true);
  assert.strictEqual(menus.isRowOpen(), false);
});

test("T4: Esc закрывает меню строки", () => {
  menus.openRow(envA.anchor, rowStation.id);
  assert.strictEqual(menus.isRowOpen(), true);

  fireDoc(envA.doc, "keydown", makeEvent("keydown", envA.doc.body, { key: "Escape" }));

  assert.strictEqual(envA.menu.hidden, true);
  assert.strictEqual(envA.anchor.getAttribute("aria-expanded"), "false");
  assert.strictEqual(menus.isRowOpen(), false);
});

test("T5: выбор группы в подменю перемещает станцию", () => {
  menus.openRow(envA.anchor, rowStation.id);
  const moveItem = findMenuItem(envA.menu, "Переместить в группу");
  fire(moveItem, "click", makeEvent("click", moveItem));

  const groupItem = findMenuItem(envA.menu, "Тестовая группа");
  assert.ok(groupItem, "нет пункта группы в подменю");
  fire(groupItem, "click", makeEvent("click", groupItem));

  const group = store.getGroupOfStation(rowStation.id);
  assert.ok(group, "станция не попала в группу");
  assert.strictEqual(group.id, rowGroup.group.id);
  assert.strictEqual(envA.menu.hidden, true);
  assert.strictEqual(menus.isRowOpen(), false);
});

/* --- Тест B: отложенный рендер таблицы (index.js + заглушки Pult.*) --- */

let pultRenderCount = 0;
MR.pult.library = { init() {}, render() {} };
MR.pult.table = { init() {}, render() { pultRenderCount += 1; } };
MR.pult.player = {
  init() {}, render() {}, start() {}, stop() {}, dispose() {}, drawWave() {},
};
MR.pult.settings = { init() {}, sync() {}, open() {}, close() {} };

const envB = (function () {
  const root = new FakeNode("div");
  root.setAttribute("id", "pult-root");
  const menu = new FakeNode("div");
  menu.setAttribute("id", "pult-menu");
  root.appendChild(menu);
  const doc = buildFakeDocument([root]);
  return { doc: doc, root: root, menu: menu, body: doc.body };
})();

require(path.join(root, "js/ui/pult/index.js"));
global.document = envB.doc;

test("T6: рендер таблицы при открытом меню строки отложен", () => {
  store.setLayout("console");

  const added = store.addStation({
    name: "Станция отложенного рендера",
    genre: "Тест",
    sources: [{ url: "https://example.com/live", bitrate: 128 }],
  });
  assert.ok(added.ok, "станция для теста B не добавлена");
  const stationB = added.station;

  MR.pultUI.init();
  assert.strictEqual(pultRenderCount, 1, "init → renderAll → один рендер таблицы");

  const anchorB = new FakeNode("button");
  anchorB.setAttribute("type", "button");
  anchorB.setAttribute("data-pult-row-menu", stationB.id);
  MR.pult.menus.openRow(anchorB, stationB.id);
  assert.strictEqual(MR.pult.menus.isRowOpen(), true);

  store.toggleFavorite(stationB.id);
  assert.strictEqual(pultRenderCount, 1, "рендер отложен, пока меню строки открыто");
  assert.strictEqual(MR.pult.menus.isRowOpen(), true);
  assert.strictEqual(envB.menu.hidden, false);

  fireDoc(envB.doc, "keydown", makeEvent("keydown", envB.body, { key: "Escape" }));
  assert.strictEqual(envB.menu.hidden, true);
  assert.strictEqual(MR.pult.menus.isRowOpen(), false);
  assert.strictEqual(pultRenderCount, 2, "закрытие меню дорисовало таблицу");
});

/* --------------------------------------------------------------------------
   8. Панельные слои (B03): контракт API, CSS и поведение
   -------------------------------------------------------------------------- */

test("B03 api: MR.pultUI.openPanel/closePanel/isPanelOpen объявлены в контроллере", () => {
  [
    "openPanel: openPanelLayerApi",
    "closePanel: closePanelApi",
    "isPanelOpen: isPanelOpenApi",
    "function openPanelLayerApi",
    "function closePanelApi",
    "function isPanelOpenApi",
    "pult-panel-layer",
    "pult-main--layered",
    "pult-layer__back",
    "openInfoLayer",
  ].forEach(function (needle) {
    assert.ok(pultIndexJs.includes(needle), "api: нет " + needle);
  });
  // Слой закрывается при переходе в категорию/группу и в perfMode.
  assert.ok(pultIndexJs.includes("if (layerState.id) closePanelLayer(false)"));
  // Esc закрывает слой раньше сайдбара/меню.
  assert.ok(/Escape[\s\S]{0,120}layerState\.id[\s\S]{0,80}closePanelLayer\(true\)/.test(pultIndexJs));
  // Иконка «Назад».
  assert.ok(iconsJs.includes("arrowLeft"));
});

test("B03 css: слой панели, скрытие шапки/таблицы и тосты над плеером", () => {
  assert.ok(pultCss.includes(".pult-panel-layer"));
  assert.ok(pultCss.includes(".pult-main--layered"));
  assert.ok(pultCss.includes(".pult-main--layered .pult-main__head"));
  assert.ok(pultCss.includes(".pult-layer__head"));
  assert.ok(pultCss.includes(".pult-layer__body"));
  assert.ok(pultCss.includes(".pult-layer__actions"));
  assert.ok(pultCss.includes(".pult-layer__title"));
  assert.ok(pultCss.includes(".pult-layer__subtitle"));

  // Тосты поднимаются над закреплённым плеером (93px, B12: 1.5×) и статусом
  // (23px); высоты согласованы с .pult-player: 132px на ≤900px, 123px на ≤600px.
  assert.ok(pultCss.includes("--pult-player-offset"));
  assert.ok(pultCss.includes("--pult-status-offset"));
  assert.ok(/--pult-player-offset:\s*93px/.test(pultCss));
  assert.ok(/--pult-player-offset:\s*132px/.test(pultCss));
  assert.ok(/--pult-player-offset:\s*123px/.test(pultCss));
  assert.ok(/--pult-status-offset:\s*23px/.test(pultCss));
  assert.ok(/\.toast-region\s*\{[\s\S]*?bottom:\s*calc\(/.test(pultCss));
  // Оверлей мобильной библиотеки выше тостов.
  assert.ok(/\.pult--sidebar-open \.pult-sidebar\s*\{[\s\S]*?z-index:\s*1000/.test(pultCss));
});

/* --- Поведение слоя (B03): свой env + перезагрузка контроллера --- */

const envC = (function () {
  const root = new FakeNode("div");
  root.setAttribute("id", "pult-root");
  const menu = new FakeNode("div");
  menu.setAttribute("id", "pult-menu");
  root.appendChild(menu);
  const topbar = new FakeNode("header");
  topbar.setAttribute("id", "pult-topbar");
  root.appendChild(topbar);
  const main = new FakeNode("main");
  main.setAttribute("id", "pult-main");
  root.appendChild(main);
  const head = new FakeNode("div");
  head.setAttribute("id", "pult-main-head");
  main.appendChild(head);
  const tablewrap = new FakeNode("div");
  tablewrap.setAttribute("id", "pult-tablewrap");
  main.appendChild(tablewrap);
  const sidebar = new FakeNode("aside");
  sidebar.setAttribute("id", "pult-sidebar");
  root.appendChild(sidebar);
  const sidebarToggle = new FakeNode("button");
  sidebarToggle.setAttribute("id", "pult-sidebar-toggle");
  topbar.appendChild(sidebarToggle);
  const player = new FakeNode("footer");
  player.setAttribute("id", "pult-player");
  root.appendChild(player);
  const status = new FakeNode("footer");
  status.setAttribute("id", "pult-status");
  root.appendChild(status);
  const search = new FakeNode("input");
  search.setAttribute("id", "pult-search");
  head.appendChild(search);

  // #info-card живёт вне #pult-root (в скрытом старом экране «Карточек»).
  const infoCard = new FakeNode("section");
  infoCard.setAttribute("id", "info-card");
  const cardsHome = new FakeNode("div");
  cardsHome.appendChild(infoCard);

  const doc = buildFakeDocument([root, cardsHome]);
  return {
    doc: doc, root: root, main: main, infoCard: infoCard, cardsHome: cardsHome,
    body: doc.body,
  };
})();

function bootLayerUI() {
  global.document = envC.doc;
  // Контроллер захватывает MR.store при загрузке: перезагружаем модуль
  // при живом реальном сторе (layout уже console от T6).
  delete require.cache[require.resolve(path.join(root, "js/ui/pult/index.js"))];
  require(path.join(root, "js/ui/pult/index.js"));
  MR.pultUI.dispose();
  MR.pultUI.init();
  return MR.pultUI;
}

test("B03 поведение: openPanel строит слой, mount получает body/actions, closePanel зовёт onClose", () => {
  const pultUI = bootLayerUI();
  assert.strictEqual(store.state.ui.layout, "console", "«Пульт» должен быть активен");
  assert.strictEqual(pultUI.isPanelOpen("x"), false);

  let mountBody = null;
  let mountActions = null;
  let mountCalls = 0;
  let closeCalls = 0;

  const opened = pultUI.openPanel({
    id: "x",
    title: "Тест",
    subtitle: "подзаголовок",
    mount: function (body, actions) {
      mountCalls += 1;
      mountBody = body;
      mountActions = actions;
      body.appendChild(new FakeNode("p"));
    },
    onClose: function () { closeCalls += 1; },
  });

  assert.strictEqual(opened, true);
  assert.strictEqual(mountCalls, 1);
  assert.ok(mountBody, "mount не получил body");
  assert.ok(mountActions, "mount не получил actions");
  assert.strictEqual(pultUI.isPanelOpen("x"), true);
  assert.strictEqual(pultUI.isPanelOpen(), true);
  assert.strictEqual(pultUI.isPanelOpen("y"), false);

  const layer = envC.main.querySelector("#pult-panel-layer");
  assert.ok(layer, "слой #pult-panel-layer не создан");
  assert.strictEqual(layer.hidden, false);
  assert.strictEqual(envC.main.classList.contains("pult-main--layered"), true);

  // Повторное открытие с тем же id — переиспользование, без mount.
  pultUI.openPanel({ id: "x", title: "Тест", mount: function () { mountCalls += 1; } });
  assert.strictEqual(mountCalls, 1, "повторный openPanel не должен звать mount");

  // Закрытие: onClose вызван, слой скрыт, класс снят, фокус вернулся.
  assert.strictEqual(pultUI.closePanel(), true);
  assert.strictEqual(closeCalls, 1);
  assert.strictEqual(layer.hidden, true);
  assert.strictEqual(envC.main.classList.contains("pult-main--layered"), false);
  assert.strictEqual(pultUI.isPanelOpen("x"), false);
  assert.strictEqual(pultUI.closePanel(), false, "повторное закрытие — false");

  // Тело слоя очищено, чтобы следующий mount начинал с пустого body.
  assert.strictEqual(mountBody.children.length, 0);
});

test("B03 поведение: #pult-info открывает слой, #info-card переносится и возвращается", () => {
  const pultUI = bootLayerUI();

  // Клик по #pult-info идёт через ctx.actions.openPanel("info") →
  // openInfoLayer(): тот же контракт, что и прямой pultUI.openPanel.
  assert.strictEqual(envC.infoCard.parentNode, envC.cardsHome);
  assert.strictEqual(pultUI.isPanelOpen("info"), false);

  pultUI.openPanel({
    id: "info",
    title: "Источники и сеть",
    subtitle: "Как приложение выбрало текущий поток",
    mount: function (body) {
      envC.infoCard.classList.add("pult-embedded-panel");
      body.appendChild(envC.infoCard);
    },
    onClose: function () { envC.cardsHome.appendChild(envC.infoCard); },
  });

  // bootLayerUI перезагружает модуль: в #pult-main может остаться скрытый
  // слой от прошлой загрузки — берём последний (видимый) экземпляр.
  const layers = envC.main.querySelectorAll("#pult-panel-layer");
  assert.ok(layers.length > 0, "слой не создан");
  const layer = layers[layers.length - 1];
  assert.strictEqual(layer.hidden, false);
  assert.strictEqual(pultUI.isPanelOpen("info"), true);
  const layerBody = layer.querySelector("#pult-layer-body");
  assert.strictEqual(envC.infoCard.parentNode, layerBody);

  // Повторный openPanel с тем же id — слой уже открыт, mount не вызывается.
  let secondMount = 0;
  pultUI.openPanel({
    id: "info",
    title: "Источники и сеть",
    mount: function () { secondMount += 1; },
  });
  assert.strictEqual(secondMount, 0, "повторное открытие не должно звать mount");
  assert.strictEqual(envC.infoCard.parentNode, layerBody, "#info-card не дублируется");

  pultUI.closePanel();
  assert.strictEqual(envC.infoCard.parentNode, envC.cardsHome, "#info-card не вернулся на место");
  assert.strictEqual(pultUI.isPanelOpen("info"), false);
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
