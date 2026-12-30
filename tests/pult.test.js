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
 *  4. css/layouts/console.css: показ/скрытие представлений, токены, панели, адаптив,
 *     акцент «Из фона»;
 *  5. модули js/ui/pult/*: таблица с сортировкой (без перетаскивания),
 *     собственные меню и настройки, общие данные через MR.pult;
 *  6. связки visualizer/shortcuts/main/visualizer и удаление прежней
 *     Pult-надстройки из «Карточек»;
 *  7. поведение меню строки (баг 1): прокрутка внутри подменю не закрывает,
 *     клик/Esc вне закрывают, выбор группы перемещает станцию, а рендер
 *     таблицы при открытом меню отложен до его закрытия;
 *  8. панельные слои (B03): API Pult.panels.open/close/isOpen,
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
const pending = [];

function test(name, fn) {
  let result;
  try {
    result = fn();
  } catch (error) {
    failures.push({ name, error });
    console.log("  ✗ " + name + " — " + error.message);
    return;
  }
  if (result && typeof result.then === "function") {
    // Поведенческие тесты (B02) асинхронны: итог ждёт их завершения.
    pending.push(result.then(
      function () { console.log("[DIAG_ASYNC] done:", name.slice(0, 50)); passed += 1; console.log("  ✓ " + name); },
      function (error) {
        console.log("[DIAG_ASYNC] fail:", name.slice(0, 50));
        failures.push({ name, error });
        console.log("  ✗ " + name + " — " + error.message);
      }
    ));
    return;
  }
  passed += 1;
  console.log("  ✓ " + name);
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
  "js/core/lifecycle.js",
  // T10: единый механизм переноса панелей (нужен поведенческим тестам B03/B05).
  "js/ui/shared/dom-host.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
const config = MR.config;
store.init();

/** T11: контроллер «Пульта» теперь требует Pult.panels/Pult.sidebar — грузим
 *  их свежими вместе с ним, как <script> index.html перед pult/index.js. */
function loadPultController() {
  ["panels.js", "sidebar.js", "index.js"].forEach(function (name) {
    const file = path.join(root, "js/ui/pult", name);
    delete require.cache[require.resolve(file)];
    require(file);
  });
}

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
const pultCss = read("css/layouts/console.css");

test("index: console.css перед performance.css и отдельные скрипты представления", () => {
  const pultLink = index.indexOf('href="css/layouts/console.css"');
  const perfLink = index.indexOf('href="css/performance.css"');
  assert.ok(pultLink !== -1, "нет ссылки на console.css");
  assert.ok(perfLink !== -1);
  assert.ok(pultLink < perfLink, "console.css должен идти до performance.css");

  [
    "js/ui/pult/icons.js",
    "js/ui/pult/library.js",
    "js/ui/pult/table.js",
    "js/ui/pult/player.js",
    "js/ui/pult/settings.js",
    "js/ui/pult/menus.js",
    "js/ui/pult/panels.js",
    "js/ui/pult/sidebar.js",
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

test("index: переключатель компоновки есть в «Настройках»; кнопки дополнительных настроек нет", () => {
  assert.ok(index.includes('id="setting-layout"'));
  assert.ok(index.includes("Компоновка"));
  assert.ok(index.includes("settings-appearance"));
  assert.ok(index.includes("pult-settings-title"));
  assert.ok(!index.includes("pult-settings-extra"),
    "кнопка #pult-settings-extra должна быть удалена");
  assert.ok(!index.includes("Дополнительные настройки"),
    "в разметке осталась кнопка дополнительных настроек");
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
  // 3.20.23 (откат): собственного padding-left у первой колонки #pult-table
  // нет — у th и td только общий padding ячеек (0 10px, ≤760px — 8px).
  assert.ok(!/\.pult-table thead th\.pult-col--name[^{]*\{[^}]*padding-left/.test(pultCss),
    "у th первой колонки снова собственный padding-left — правка не откачена");
  assert.ok(!/\.pult-td\.pult-col--name[^{]*\{[^}]*padding-left/.test(pultCss),
    "у td первой колонки снова собственный padding-left — правка не откачена");
  // 3.20.23: горизонтальный отступ подписей — у .info-row панели
  // «Источники и сеть» в «Пульте» (6px по вертикали, 12px по горизонтали),
  // иначе первая колонка dl.info-grid прижата к кромке сетки.
  const infoRow = pultCss.match(
    /html\[data-layout="console"\]\s+\.pult-embedded-panel\s+\.info-row\s*\{([^}]*)\}/);
  assert.ok(infoRow, "нет правила .info-row консольной панели «Источники и сеть»");
  assert.ok(/padding:\s*6px\s+12px/.test(infoRow[1]),
    "у .info-row нет горизонтального отступа 12px — подписи прижаты к кромке");
  assert.ok(/\.pult-td \{[^}]*padding:\s*0 10px/.test(pultCss),
    "общий padding ячеек изменён — остальные колонки сдвинулись");
  assert.ok(/\.pult-table thead th \{[^}]*padding:\s*0 10px/.test(pultCss),
    "общий padding шапки изменён — остальные колонки сдвинулись");
  assert.ok(/\.pult-table \{[^}]*table-layout:\s*fixed/.test(pultCss),
    "table-layout: fixed потерян");
  assert.ok(/\.pult-table thead th \{[^}]*position:\s*sticky/.test(pultCss),
    "sticky-шапка потеряна");
  assert.ok(/\.pult-td \{[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis/.test(pultCss),
    "ellipsis ячеек потерян");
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
  // №1: fixed-полоса проверки в «Пульте» скрыта (прогресс — индикатор
  // в строке состояния), старые правила подъёма полосы удалены.
  assert.ok(pultCss.includes("html[data-layout=\"console\"] .health-progress"));
  assert.ok(/html\[data-layout="console"\] \.health-progress\s*\{[^}]*display:\s*none !important/.test(pultCss));
  assert.ok(!pultCss.includes("html[data-layout=\"console\"] .health-progress__fill"));
  assert.ok(pultCss.includes("html[data-layout=\"console\"] .field--emoji"));
  assert.ok(pultCss.includes("html[data-layout=\"console\"] .search-card__add"));
  // «Общие» настройки «Пульта» монтируют общие контролы «Карточек»: заливка
  // полей не должна быть shorthand `background`, иначе у select.input
  // пропадает background-image-стрелка (components.css).
  assert.ok(/html\[data-layout="console"\] \.input[\s\S]{0,120}background-color:\s*var\(--pult-input\)/.test(pultCss),
    "заливка .input в «Пульте» должна быть background-color, иначе селекты без стрелок");
  assert.ok(!/html\[data-layout="console"\] \.input[^{]*\{[^}]*background:\s*var\(--pult-input\)/.test(pultCss),
    "shorthand background у .input стирает стрелку select");
  assert.ok(!pultCss.includes(".pult--perf"),
    "минималистичный режим не должен иметь правил для «Пульта»");
});

test("B05: эквалайзер в модалке «Пульта» без горизонтального скролла", () => {
  const playerCss = read("css/player.css");
  const controlsBlock = playerCss.match(/\.eq-controls\s*\{[\s\S]*?\n\}/);
  assert.ok(controlsBlock, "нет правила .eq-controls");
  assert.ok(/flex-wrap:\s*wrap/.test(controlsBlock[0]),
    "B05: полосы должны переноситься, а не переполнять ряд");
  assert.ok(!/overflow-x:\s*hidden/.test(controlsBlock[0]),
    "B05: переполнение нельзя маскировать overflow-x: hidden");

  const bandBlock = playerCss.match(/\.eq-band\s*\{[\s\S]*?\n\}/);
  assert.ok(bandBlock, "нет правила .eq-band");
  assert.ok(/min-width:\s*42px/.test(bandBlock[0]),
    "B05: min-width полосы должен быть 42px (46px давал скролл в модалке 560px)");
  assert.ok(/flex:\s*1 1 42px/.test(bandBlock[0]),
    "B05: базовая ширина полосы — 42px");
  assert.ok(!/min-width:\s*46px/.test(bandBlock[0]),
    "B05: 46px не помещаются в модалку «Пульта»");

  // Геометрия модалки (замер в Chrome на 1440×900): панель 560px,
  // clientWidth .eq-controls = 492px (padding 10px + рамка 1px с каждой
  // стороны), значит на 10 полос и 9 зазоров есть 470px.
  const controlsInner = 492 - 2 * 10 - 2 * 1;
  assert.strictEqual(controlsInner, 470);
  assert.ok(10 * 42 + 9 * 4 <= controlsInner,
    "B05: 10 полос по 42px + зазоры должны влезать в 470px");

  // Узкие экраны — сетка 5×2 вместо горизонтальной прокрутки.
  const narrow = playerCss.match(/@media \(max-width: 600px\)\s*\{[\s\S]*?\n\}/);
  assert.ok(narrow, "B05: нет media-блока ≤600px для полос");
  assert.ok(/display:\s*grid/.test(narrow[0]));
  assert.ok(/grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/.test(narrow[0]));

  // Кнопки шапки EQ на узком экране уходят на свою строку — иначе
  // .modal__panel тоже получал горизонтальный скролл.
  assert.ok(/#pult-panel-modal \.modal__header\s*\{[^}]*flex-wrap:\s*wrap/.test(pultCss));
  assert.ok(/#pult-panel-actions\s*\{[^}]*flex:\s*1 1 100%/.test(pultCss));
});

/* --------------------------------------------------------------------------
   4. Модули «Пульта»
   -------------------------------------------------------------------------- */

const tableJs = read("js/ui/pult/table.js");
const playerJs = read("js/ui/pult/player.js");
const settingsJs = read("js/ui/pult/settings.js");
const menusJs = read("js/ui/pult/menus.js");
const pultIndexJs = read("js/ui/pult/index.js");
const pultPanelsJs = read("js/ui/pult/panels.js");
const pultSidebarJs = read("js/ui/pult/sidebar.js");
const iconsJs = read("js/ui/pult/icons.js");
const libraryJs = read("js/ui/pult/library.js");
const groupEditJs = read("js/ui/pult/group-edit.js");
const stateJs = read("js/core/state.js");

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

test("№1 статика: индикатор проверки станций в строке состояния «Пульта»", () => {
  // player.js: подписка на health:progress и рендер индикатора #pult-check.
  assert.ok(playerJs.includes('store.on("health:progress", renderCheck'),
    "player.js не подписан на health:progress");
  assert.ok(playerJs.includes("function renderCheck"));
  assert.ok(playerJs.includes('dom.$("#pult-check", ctx.root)'));
  assert.ok(playerJs.includes('dom.$("#pult-check-text", ctx.root)'));
  assert.ok(playerJs.includes('"Проверка "'));
  assert.ok(playerJs.includes('"Проверено "'));
  // Итог скрывается таймером и не воскрешается поздними render().
  assert.ok(playerJs.includes("checkHideTimer"));
  assert.ok(playerJs.includes("checkFinishShown"));
  // dispose снимает подписку (повторный init не дублирует обработчик).
  assert.ok(/dispose[\s\S]{0,300}checkOff\(\)/.test(playerJs), "dispose не снимает подписку");
  // Разметка: элемент в строке состояния, скрыт по умолчанию.
  assert.ok(index.includes('id="pult-check"'));
  assert.ok(index.includes('class="pult-status__item pult-status__check"'));
  assert.ok(index.includes('id="pult-check-text"'));
  // CSS: индикатор в стиле «Пульта» (точка + пульс, итог зелёный).
  assert.ok(pultCss.includes(".pult-status__check {"));
  assert.ok(pultCss.includes(".pult-status__check-dot"));
  assert.ok(pultCss.includes("pult-check-pulse"));
  assert.ok(pultCss.includes('.pult-status__check[data-state="done"]'));
});

test("№1 статика: header.js гейтит fixed-полосу проверки в «Пульте»", () => {
  const headerJs = read("js/ui/header.js");
  // T13: гейт по возможности inlineHealthProgress активного адаптера.
  assert.ok(headerJs.includes("inlineHealthProgress"), "нет проверки возможностей представления");
  assert.ok(headerJs.includes("capabilities().inlineHealthProgress"), "гейт не через capabilities()");
  assert.ok(/!inlineHealthProgress\(\)[\s\S]{0,300}container\.hidden = true/.test(headerJs),
    "полоса не скрывается в «Пульте»");
  assert.ok(/!inlineHealthProgress\(\)[\s\S]{0,400}setBodyChecking\(false\)/.test(headerJs),
    "класс is-checking не снимается в «Пульте»");
  // Смена компоновки посреди прогона обрабатывается сразу (событие ui).
  assert.ok(/store\.on\("ui"[\s\S]{0,200}renderProgress/.test(headerJs),
    "нет реакции на смену компоновки во время прогона");
  // Полоса в «Карточках» работает как раньше (B1-контракт).
  assert.ok(headerJs.includes('store.on("health:progress", renderProgress)'));
  assert.ok(headerJs.includes("classList.add(\"is-active\")"));
  assert.ok(headerJs.includes("requestAnimationFrame"));
});

test("настройки: 4 базовые вкладки + сезонная «Новогоднее», без «Общих»", () => {
  ["Панели", "Таблица", "Фон", "Акцент"].forEach(function (label) {
    assert.ok(settingsJs.includes(label), "нет вкладки " + label);
  });
  // Сезонная пятая вкладка: только по MR.newyear.isActive(), не «Общие».
  assert.ok(settingsJs.includes('{ id: "newyear", label: "Новогоднее", seasonal: true }'),
    "нет сезонной вкладки «Новогоднее»");
  assert.ok(/function isNewyearSeason\(\)[\s\S]{0,200}MR\.newyear\.isActive\(\)/.test(settingsJs),
    "видимость вкладки не завязана на MR.newyear.isActive()");
  assert.ok(/function visibleTabs\(\)[\s\S]{0,200}tab\.seasonal/.test(settingsJs),
    "нет фильтра сезонных вкладок");
  assert.ok(!settingsJs.includes('{ id: "general"'), "вкладка «Общие» не удалена");
  assert.ok(!settingsJs.includes('label: "Общие"'), "осталась подпись вкладки «Общие»");
  assert.ok(settingsJs.includes('let activeTab = "panels"'),
    "activeTab по умолчанию не panels");
  assert.ok(/visibleTabs\(\)\.some\(function \(tab\) \{ return tab\.id === id; \}\) \? id : "panels"/.test(settingsJs),
    "fallback setTab не на panels");
  assert.ok(!settingsJs.includes('id: "interface"'), "вкладка «Интерфейс» должна быть удалена");
  assert.ok(settingsJs.includes("setPultPrefs"));
  assert.ok(settingsJs.includes("data-pult-settings-tab"));
  assert.ok(!settingsJs.includes("openLegacySettings"),
    "в настройках «Пульта» не должно быть перехода в старое окно");
  assert.ok(settingsJs.includes("pult-checkbox"));
  // 3.18.6: вкладки/панели «Общие» и монтирования общей панели больше нет.
  assert.ok(!settingsJs.includes("buildGeneral"));
  assert.ok(!settingsJs.includes("mountGeneral"));
  assert.ok(!settingsJs.includes("releaseGeneral"));
  assert.ok(!settingsJs.includes("generalPanel"));
  assert.ok(!settingsJs.includes("generalSlot"));
  assert.ok(!settingsJs.includes("settings-general"));
  assert.ok(!settingsJs.includes("settings-panel-general"));
  assert.ok(!settingsJs.includes("pult-general-slot"));
  assert.ok(settingsJs.includes("mountBackground"));
  assert.ok(settingsJs.includes("releaseBackground"));
  assert.ok(settingsJs.includes("backgroundSection"));
  // 3.18.4: кнопки/пункта «Дополнительные настройки…» больше нет.
  assert.ok(!settingsJs.includes("buildExtraButton"));
  assert.ok(!settingsJs.includes("ensureExtraButton"));
  assert.ok(!settingsJs.includes("onExtraClick"));
  assert.ok(!settingsJs.includes("extraButton"));
  assert.ok(!settingsJs.includes("extraNode"));
  assert.ok(!menusJs.includes("Дополнительные настройки"));
  assert.ok(menusJs.includes("openGeneralSettings"));
  assert.ok(!menusJs.includes("openLegacySettings"));
  assert.ok(pultCss.includes(".pult-background"));
  // 3.18.6/3.18.8: «Общие настройки…» — только в верхнем меню «Пульт», сразу
  // под «Настройки пульта…»; открывает плавающую панель с общей панелью.
  const appMenu = menusJs.slice(menusJs.indexOf('if (name === "app")'), menusJs.indexOf('if (name === "view")'));
  const settingsItemAt = appMenu.indexOf('label: "Настройки пульта…"');
  const generalItemAt = appMenu.indexOf('label: "Общие настройки…"');
  assert.ok(settingsItemAt !== -1 && generalItemAt > settingsItemAt,
    "пункта «Общие настройки…» нет под «Настройки пульта…»");
  assert.ok(generalItemAt - settingsItemAt < 300,
    "«Общие настройки…» стоит не сразу под «Настройки пульта…»");
  assert.ok(/label: "Общие настройки…"[\s\S]{0,180}ctx\.actions\.openGeneralSettings\(\)/.test(appMenu),
    "«Общие настройки…» не открывает плавающую панель общих настроек");
  assert.strictEqual((menusJs.match(/Общие настройки…/g) || []).length, 1,
    "«Общие настройки…» должен быть только в верхнем меню «Пульт»");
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
  // 3.20.23: «Настройки пульта…» — только в верхнем меню «Пульт», в «Виде» нет.
  const viewMenu = menusJs.slice(menusJs.indexOf('if (name === "view")'),
    menusJs.indexOf('if (name === "playback")'));
  assert.ok(viewMenu.length > 0, "не найден блок меню «Вид»");
  assert.ok(!viewMenu.includes('label: "Настройки пульта…"'),
    "в меню «Вид» остался пункт «Настройки пульта…»");
  assert.ok(viewMenu.includes('label: "Фон…"'), "в меню «Вид» нет пункта «Фон…»");
  assert.ok(viewMenu.includes("ui:pip"), "в меню «Вид» нет пункта плавающего мини-плеера");
});

test("контроллер: активность, связка фильтров, inert/focus trap, общие панели", () => {
  [
    "Pult.openView =",
    "isActive",
    "isOverlayOpen",
    "Pult.render =",
    "syncFilters",
    "body.console-lib-open",
    "pult--sidebar-open",
    "setBackgroundInert",
    "openPanelModal",
    "restorePanel",
    "openLegacySettings",
    "openGeneralSettings",
    "pult-sidebar-scrim",
    "applyLayout",
    "openView",
    "focusSearch",
    "pult:show-all",
    "pult:clear-search",
    "settings:open-legacy",
    "setVizMode(false)",
  ].forEach(function (needle) {
    if (needle === "body.console-lib-open") {
      assert.ok(!pultIndexJs.includes(needle), "старый drawer-класс не должен остаться");
      return;
    }
    // T11: сайдбар вынесен в Pult.sidebar — его токены проверяем там же.
    if (["pult--sidebar-open", "setBackgroundInert", "pult-sidebar-scrim"].indexOf(needle) !== -1) {
      assert.ok(pultSidebarJs.includes(needle), "controller: нет " + needle);
      return;
    }
    assert.ok(pultIndexJs.includes(needle), "controller: нет " + needle);
  });
  // T17: полоса потока — Pult.player.drawWave, а не метод фасада.
  assert.ok(playerJs.includes("Pult.player") && playerJs.includes("drawWave"),
    "player: нет Pult.player.drawWave");
  assert.ok(iconsJs.includes("MR.pultIcons"));
  assert.ok(iconsJs.includes("createElementNS"));
  assert.ok(iconsJs.includes("forCommand"));
  assert.ok(libraryJs.includes("getVisibleStations"));
});

test("интеграция: палитра, разделы, поиск и настройки ведут в «Пульт»", () => {
  const palette = read("js/ui/command-palette.js");
  assert.ok(palette.includes("MR.pultIcons.forCommand"));
  assert.ok(palette.includes('capabilities().iconSet === "svg"'), "иконки не по capabilities().iconSet");
  assert.ok(palette.includes("data-pult-icon"));

  const views = read("js/ui/views.js");
  assert.ok(views.includes('route("openView", view)'));
  assert.ok(views.includes('openView("stations")'));

  const settings = read("js/ui/settings.js");
  assert.ok(settings.includes('route("openSettings")'));
  assert.ok(settings.includes("settings:open-legacy"));

  const shortcuts = read("js/ui/shortcuts.js");
  assert.ok(shortcuts.includes('route("focusSearch")'));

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
  // B14: «info» — запись общего реестра panels модалки (как equalizer/recordings);
  // узел берётся из spec.node, а не отдельным dom.$ в контентном слое.
  const m = pultIndexJs.match(/info:\s*\{\s*node:\s*"#([^"]+)"/);
  assert.ok(m, "в реестре panels нет узла панели info");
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
  // BUG[13]: свечение над плеером — псевдоэлемент ::before с градиентом
  // (см. контракт «свечение только сверху» ниже): у самого плеера
  // собственного box-shadow нет — кругового ореола быть не должно.
  assert.strictEqual(block.split("box-shadow:").length - 1, 0,
    "у .pult-player не должно быть box-shadow (свечение — только сверху, ::before)");
  // №1: полоса проверки в «Пульте» скрыта — подъём над плеером (132/123)
  // больше не нужен; оффсеты плеера/статуса живут только для тостов (B03).
  assert.ok(!pultCss.includes("calc(132px + 23px"));
  assert.ok(!pultCss.includes("calc(123px + 23px"));
});

test("fix «полоса между плеером и статусом»: на стыке пары нет кромки", () => {
  // Владелец: обе панели пары player+status залиты одним цветом (№2 «accent»
  // — производная --pult-player-accent, B04 «bg» — --pult-bg), поэтому
  // разделительная полоса между ними не нужна — панели сливаются.
  const statusBlock = pultCss.match(/\.pult-status \{[\s\S]*?\n\}/);
  assert.ok(statusBlock, "нет правила .pult-status");
  // Кромка на стыке убрана: у .pult-status нет border-top.
  assert.ok(!/border-top/.test(statusBlock[0]),
    "у .pult-status не должно быть border-top (полоса на стыке с плеером)");
  // У плеера нет border-bottom — низ не кромкится.
  const playerBlock = pultCss.match(/\.pult-player \{[\s\S]*?\n\}/);
  assert.ok(playerBlock && !/border-bottom/.test(playerBlock[0]),
    "у .pult-player не должно быть border-bottom");
  // Ни в одном media-запросе кромка стыка не возвращается: единственное
  // правило с border-top у статуса — внешний край при скрытом плеере.
  // Матчим строки целиком, чтобы префикс селектора не терялся.
  const ruleLines = pultCss.split("\n");
  const borderTopStatusLines = ruleLines.filter(function (line, i) {
    if (!/border-top/.test(line)) return false;
    // Смотрим назад: селектор — ближайшая строка с «{» до объявления.
    for (let j = i; j >= 0 && j > i - 6; j -= 1) {
      if (/\{/.test(ruleLines[j])) return /\.pult-status/.test(ruleLines[j]) && !/pult--no-player/.test(ruleLines[j]);
    }
    return false;
  });
  assert.strictEqual(borderTopStatusLines.length, 0,
    "border-top у .pult-status вне .pult--no-player: " + JSON.stringify(borderTopStatusLines));
  // Внешний край при скрытом плеере сохранён (статус упирается в таблицу).
  assert.ok(/\.pult--no-player \.pult-status \{[^}]*border-top:\s*1px solid var\(--pult-line\)/.test(pultCss),
    "нет внешней кромки .pult--no-player .pult-status");
  // Внешние края пары не тронуты: верх плеера (стык с таблицей) кромкится.
  assert.ok(/\.pult-player \{[\s\S]*?border-top:\s*1px solid/.test(pultCss),
    "верхняя кромка плеера к таблице потеряна");
});

test("BUG[13]: свечение над плеером — только сверху, настройка и гейты", () => {
  // Владелец: «большое свечение от цвета акцента до затухания, причём
  // должно быть только сверху»; круговой ореол (inset по периметру) убран.
  // Свечение — псевдоэлемент .pult-player::before над плеером с градиентом
  // из токена --pult-player-edge-glow; постоянное (не hover), видно в любой
  // вкладке, гаснет настройкой и при скрытом плеере.

  // 1. Токены: сам градиент + высота полосы свечения.
  const tokenMatch = pultCss.match(
    /--pult-player-edge-glow:\s*([\s\S]*?);\s*\n/
  );
  assert.ok(tokenMatch, "нет токена --pult-player-edge-glow в console.css");
  const tokenValue = tokenMatch[1];
  assert.ok(/linear-gradient/.test(tokenValue),
    "токен свечения должен быть градиентом (акцент → затухание): " + tokenValue.trim());
  assert.ok(/to top/.test(tokenValue),
    "градиент свечения должен идти вверх (затухание кверху): " + tokenValue.trim());
  assert.ok(/var\(--pult-accent\)/.test(tokenValue),
    "свечение должно строиться из акцента --pult-accent");
  assert.ok(/transparent\s+100%/.test(tokenValue),
    "градиент свечения должен затухать в прозрачность кверху");
  // Кругового ореола нет: в токене нет box-shadow-частей (inset/px blur).
  assert.ok(!/inset/.test(tokenValue),
    "в токене свечения не должно быть inset (круговой ореол убран)");
  assert.ok(/--pult-player-glow-height:\s*(\d+)px/.test(pultCss),
    "нет токена --pult-player-glow-height (высота полосы свечения)");
  const heightMatch = pultCss.match(/--pult-player-glow-height:\s*(\d+)px/);
  const glowHeight = parseInt(heightMatch[1], 10);
  assert.ok(glowHeight >= 40 && glowHeight <= 120,
    "высота свечения вне разумных границ: " + glowHeight + "px");

  // 2. Свечение — псевдоэлемент НАД плеером (bottom: 100%), на всю ширину,
  //    клики проходят сквозь.
  const glowRule = pultCss.match(/\.pult-player::before \{[\s\S]*?\n\}/);
  assert.ok(glowRule, "нет правила .pult-player::before (свечение над плеером)");
  assert.ok(/bottom:\s*100%/.test(glowRule[0]),
    "свечение должно быть НАД плеером (bottom: 100%)");
  assert.ok(/height:\s*var\(--pult-player-glow-height/.test(glowRule[0]),
    "высота свечения должна браться из токена --pult-player-glow-height");
  assert.ok(/background:\s*var\(--pult-player-edge-glow/.test(glowRule[0]),
    "фон свечения должен браться из токена --pult-player-edge-glow");
  assert.ok(/pointer-events:\s*none/.test(glowRule[0]),
    "свечение не должно перехватывать клики (pointer-events: none)");
  assert.ok(/left:\s*0/.test(glowRule[0]) && /right:\s*0/.test(glowRule[0]),
    "свечение должно быть на всю ширину плеера");

  // 3. У самого плеера нет box-shadow — никакого кругового ореола,
  //    только якорь для псевдоэлемента.
  const playerBlock = pultCss.match(/\.pult-player \{[\s\S]*?\n\}/);
  assert.ok(playerBlock, "нет правила .pult-player");
  assert.ok(!/box-shadow\s*:/.test(playerBlock[0]),
    "у .pult-player не должно быть box-shadow (круговой ореол убран)");
  assert.ok(/position:\s*relative/.test(playerBlock[0]),
    ".pult-player должен быть position: relative (якорь для ::before)");

  // 4. Настройка выключает свечение, а скрытый плеер гасит его: общий
  //    гейт для обоих селекторов (заливка №2/B04 не меняется).
  const gateMatch = pultCss.match(
    /html\[data-pult-player-edge-glow="off"\] \.pult-player::before,\s*\n\.pult--no-player \.pult-player::before \{\s*\n\s*display:\s*none/
  );
  assert.ok(gateMatch,
    "нет общего гейта data-pult-player-edge-glow=off / .pult--no-player для свечения");

  // 6. Свечение не hover-зависимо: среди селекторов, где встречается
  //    --pult-player-edge-glow, нет :hover.
  const ruleStarts = [];
  let searchPos = 0;
  while (true) {
    const idx = pultCss.indexOf("--pult-player-edge-glow", searchPos);
    if (idx === -1) break;
    const selStart = pultCss.lastIndexOf("}", idx);
    const selEnd = pultCss.indexOf("{", idx);
    if (selEnd !== -1) {
      const selector = pultCss.slice(selStart + 1, selEnd);
      if (selector.includes(".pult-player") || selector.includes("html[")) {
        ruleStarts.push(selector.trim());
      }
    }
    searchPos = idx + 1;
  }
  ruleStarts.forEach(function (selector) {
    assert.ok(!/:hover/.test(selector),
      "свечение не должно зависеть от :hover: " + selector);
  });
  // Само правило свечения — не hover: селектор .pult-player::before без
  // псевдокласса наведения.
  assert.ok(!/:hover/.test(glowRule[0].split("{")[0]),
    "правило свечения не должно быть hover-зависимым");

  // 7. Утечка из «Карточек» закрыта: у перенесённой панели поиска
  //    (модалки) в слое «Пульта» карточный backdrop-filter снят —
  //    именно он рисовал янтарное размытие над плеером при движении
  //    мыши по строкам (композит на hover).
  const searchPanelBlock = pultCss.match(
    /\.pult-layer__body--wide \.pult-embedded-panel\.pult-search-panel \{[\s\S]*?\n\}/
  );
  assert.ok(searchPanelBlock, "нет правила .pult-search-panel в широком слое");
  assert.ok(/backdrop-filter:\s*none/.test(searchPanelBlock[0]),
    "у панели поиска в слое остался карточный backdrop-filter (утечка BUG[13])");
  assert.ok(/-webkit-backdrop-filter:\s*none/.test(searchPanelBlock[0]),
    "нет -webkit-backdrop-filter: none у панели поиска в слое");
});

test("BUG[13]: настройка свечения границы плеера в настройках «Пульта»", () => {
  // Настройка ui.pult.playerEdgeGlow (булев, дефолт true) живёт в сторе,
  // ставится чекбоксом во вкладке «Акцент» и применяется атрибутом
  // data-pult-player-edge-glow на <html> (off/on).

  // 1. Стор: дефолт, нормализация и патч setPultPrefs.
  assert.ok(stateJs.includes("playerEdgeGlow: true"),
    "нет дефолта playerEdgeGlow: true в state.js");
  assert.ok(/playerEdgeGlow:\s*source\.playerEdgeGlow !== false/.test(stateJs),
    "normalizePultPrefs не валидирует playerEdgeGlow");
  assert.ok(/playerEdgeGlow:\s*source\.playerEdgeGlow !== undefined \? source\.playerEdgeGlow : current\.playerEdgeGlow/.test(stateJs),
    "setPultPrefs не мержит playerEdgeGlow");

  // 2. Настройки «Пульта»: чекбокс во вкладке «Акцент».
  assert.ok(settingsJs.includes("playerEdgeGlow"),
    "в настройках «Пульта» нет контрола playerEdgeGlow");
  assert.ok(settingsJs.includes("Свечение границы плеера"),
    "нет строки «Свечение границы плеера» в настройках");
  // 3.17.57: подпись не должна обещать «свечение по периметру» — свечение
  // только сверху (полоса ::before над плеером, 3.17.56).
  assert.ok(!/по периметру|по кругу/i.test(settingsJs),
    "в настройках осталось устаревшее описание свечения «по периметру»");
  assert.ok(/свечение над плеером/i.test(settingsJs),
    "подсказка настройки должна описывать свечение НАД плеером");
  assert.ok(/controls\.playerEdgeGlow\.checked = ui\.pult\.playerEdgeGlow !== false/.test(settingsJs),
    "sync() не обновляет чекбокс свечения");

  // 3. Применение: атрибут data-pult-player-edge-glow на <html>.
  assert.ok(/pultPlayerEdgeGlow/.test(pultIndexJs),
    "pult/index.js не применяет атрибут свечения границы");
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

/* ---------- Восстановлено по аудиту интеграции ---------- */

test("setPultPrefs({waveMode}): валидация, persist и сброс мусора", () => {
  // Валидный режим применяется и сохраняется в снимок и на диск.
  let events = 0;
  const off = store.on("ui", () => { events += 1; });

  const applied = store.setPultPrefs({ waveMode: "ribbon" });
  assert.strictEqual(applied.waveMode, "ribbon");
  assert.strictEqual(store.state.ui.pult.waveMode, "ribbon");
  assert.strictEqual(events, 1);

  const snapshot = store.serialize();
  assert.strictEqual(snapshot.ui.pult.waveMode, "ribbon");

  store.saveNow();
  const saved = JSON.parse(global.localStorage.getItem(config.storageKey));
  assert.strictEqual(saved.ui.pult.waveMode, "ribbon");

  // Невалидное значение откатывается к дефолту "wave" (нормализация)
  // и эмитит событие, потому что меняет текущее значение "ribbon".
  const invalid = store.setPultPrefs({ waveMode: "bars" });
  assert.strictEqual(invalid.waveMode, "wave");
  assert.strictEqual(store.state.ui.pult.waveMode, "wave");
  assert.strictEqual(events, 2);

  // Мусорный тип не ломает загрузку; повторное применение того же
  // значения "wave" — no-op без события и записи.
  const junk = store.setPultPrefs({ waveMode: null });
  assert.strictEqual(junk.waveMode, "wave");
  assert.strictEqual(store.state.ui.pult.waveMode, "wave");
  assert.strictEqual(events, 2);

  off();
  store.setPultPrefs({ waveMode: "sparkle" });
  assert.strictEqual(store.state.ui.pult.waveMode, "sparkle");
  store.setPultPrefs({ waveMode: "wave" });
  assert.strictEqual(store.state.ui.pult.waveMode, "wave");
});

test("B13: плеер рисует полосу потока в трёх режимах (wave/ribbon/sparkle)", () => {
  // Три базовые ветки рисования в drawWave — switch по ui.pult.waveMode.
  assert.ok(playerJs.includes('waveMode === "ribbon"'), "нет ветки ribbon");
  assert.ok(playerJs.includes('waveMode === "sparkle"'), "нет ветки sparkle");
  assert.ok(playerJs.includes("drawWaveMode"), "нет ветки wave");
  assert.ok(playerJs.includes("drawRibbonMode"), "нет отрисовки лент");
  assert.ok(playerJs.includes("drawSparkleMode"), "нет отрисовки искр");
  // Математика — адаптация mini.js: опорные точки, ATTACK/RELEASE, Catmull-Rom.
  assert.ok(playerJs.includes("WAVE_POINTS"));
  assert.ok(playerJs.includes("WAVE_ATTACK"));
  assert.ok(playerJs.includes("WAVE_RELEASE"));
  assert.ok(playerJs.includes("appendSmooth"));
  assert.ok(playerJs.includes("sampleSpectrum"));
  assert.ok(playerJs.includes("blendLevels"));
  // Свечение — акцентным цветом через lighter/globalAlpha, без цветных градиентов.
  assert.ok(playerJs.includes('globalCompositeOperation = "lighter"'));
  assert.ok(playerJs.includes("globalAlpha"));
  // Кеш градиентов режимов с заливкой по квантованным уровням (№6: sparkle
  // больше не рисует градиентов; после №7 кеш живёт у «Сияния» — туман).
  assert.ok(playerJs.includes("mistGradCache"), "нет кеша градиентов «Сияния»");
  assert.ok(playerJs.includes("MIST_ALPHA_STEPS"), "нет квантования альфы кеша");
  // Старые ленты-«сияния» удалены (№7): ни кеша основания, ни констант лент.
  assert.ok(!playerJs.includes("auroraFloorCache"), "остался auroraFloorCache");
  assert.ok(!playerJs.includes("AURORA_FLOOR_STEPS"), "остался AURORA_FLOOR_STEPS");
  // Смена режима сбрасывает буферы; режим читается из ui.pult.waveMode.
  assert.ok(playerJs.includes("resetWaveState"));
  assert.ok(playerJs.includes("syncWaveMode"));
  assert.ok(playerJs.includes("ui.pult.waveMode"));
  // Бюджет кадра: никаких аллокаций буферов внутри drawWave.
  assert.ok(!/function drawWave\([\s\S]*?new Float32Array/.test(playerJs), "аллокация в drawWave");
  assert.ok(!/function drawWave\([\s\S]*?createLinearGradient/.test(playerJs), "градиент в drawWave");
});

test("№6: sparkle «Пульта» без свечения + частицы под музыку", () => {
  // Ветка sparkle (весь раздел режима, включая частицы) должна быть
  // изолирована от эффектов, выдающих прямоугольные границы виджета.
  const sparkleStart = playerJs.indexOf("Режим «sparkle»");
  const sparkleEnd = playerJs.indexOf("/* =====", sparkleStart);
  assert.ok(sparkleStart > 0, "нет раздела sparkle");
  const sparkleBranch = playerJs.slice(sparkleStart, sparkleEnd > 0 ? sparkleEnd : undefined);
  // Нет свечения: ни shadowBlur, ни градиентов, ни additive lighter.
  assert.ok(!sparkleBranch.includes("shadowBlur"), "shadowBlur в ветке sparkle");
  assert.ok(!sparkleBranch.includes("createLinearGradient"), "градиент в ветке sparkle");
  assert.ok(!sparkleBranch.includes("createRadialGradient"), "радиальный градиент в ветке sparkle");
  assert.ok(!sparkleBranch.includes('globalCompositeOperation = "lighter"'),
    "additive lighter в ветке sparkle");

  // Пул частиц фиксированной длины: буфер создаётся вне кадра.
  assert.ok(playerJs.includes("PARTICLE_POOL"), "нет пула частиц");
  assert.ok(playerJs.includes("createParticlePool"), "нет фабрики пула");
  assert.ok(playerJs.includes("particleCount"), "нет счётчика живых частиц");
  // Переиспользование: смерть частицы — свап с хвостом, не splice/push.
  assert.ok(playerJs.includes("stepParticles"), "нет обновления частиц");
  assert.ok(!/stepParticles[\s\S]*?\.splice\(/.test(playerJs), "splice в stepParticles");
  assert.ok(!/stepParticles[\s\S]*?\.push\(/.test(playerJs), "push в stepParticles");
  // Спавн реагирует на музыку: бит и уровень.
  assert.ok(playerJs.includes("analysis.beat"), "частицы не слушают бит");
  assert.ok(playerJs.includes("spawnParticle"), "нет спавна частиц");
  // Тихий эфир — мерцание без спавна.
  assert.ok(playerJs.includes("drawIdleSparkleDots"), "нет idle-мерцания");
  // dispose чистит буфер частиц.
  assert.ok(/function dispose\([\s\S]*?particleCount = 0/.test(playerJs),
    "dispose не чистит пул частиц");
});

test("B13+: полоса потока «Пульта» поддерживает шесть режимов", () => {
  // «Большие» визуализации spectrum/aurora/tunnel адаптированы под полосу;
  // режимы orbit/spiral/voice удалены из полосы (№5).
  ["spectrum", "aurora", "tunnel"].forEach(function (mode) {
    assert.ok(playerJs.includes('waveMode === "' + mode + '"'),
      "нет ветки " + mode + " в drawWave");
    assert.ok(playerJs.includes("draw" + mode.charAt(0).toUpperCase() + mode.slice(1) + "Mode"),
      "нет отрисовщика " + mode);
  });
  ["orbit", "spiral", "voice"].forEach(function (mode) {
    assert.ok(!playerJs.includes('waveMode === "' + mode + '"'),
      "осталась ветка удалённого режима " + mode);
    assert.ok(!playerJs.includes("draw" + mode.charAt(0).toUpperCase() + mode.slice(1) + "Mode"),
      "остался отрисовщик удалённого режима " + mode);
  });
  // config.pult.waveModes знает ровно шесть режимов.
  assert.deepStrictEqual(config.pult.waveModes, [
    "wave", "ribbon", "sparkle", "spectrum", "aurora", "tunnel",
  ]);
  // store применяет и сохраняет каждый из оставшихся режимов.
  ["spectrum", "aurora", "tunnel"].forEach(function (mode) {
    store.setPultPrefs({ waveMode: mode });
    assert.strictEqual(store.state.ui.pult.waveMode, mode, "не применился " + mode);
  });
  const snapshot = store.serialize();
  assert.strictEqual(snapshot.ui.pult.waveMode, "tunnel");
  store.setPultPrefs({ waveMode: "wave" });
  // Буферы оставшихся режимов живут в resetWaveState (сброс при смене/resize).
  assert.ok(playerJs.includes("spectrumBarLevels"));
  assert.ok(playerJs.includes("tunnelCamera"));
});

test("№7: сияние — «дышащий туман», новый рендер в drawAuroraMode", () => {
  // Новый концепт: вуали пятен, а не синусоидальные ленты-волны.
  assert.ok(playerJs.includes("MIST_LAYERS"), "нет константы слоёв вуали");
  assert.ok(playerJs.includes("MIST_SPOTS"), "нет константы пятен вуали");
  assert.ok(playerJs.includes("mistDrift"), "нет буфера дрейфа вуали");
  assert.ok(playerJs.includes("mistSpotX"), "нет буфера базовых X пятен");
  assert.ok(playerJs.includes("mistLevels"), "нет буфера сглаженных уровней");
  assert.ok(playerJs.includes("mistPulse"), "нет импульса бита");
  assert.ok(playerJs.includes("mistGradCache"), "нет кеша радиальных градиентов");
  // Радиальные градиенты (не линейные ленты), кеш по квантованной альфе.
  assert.ok(playerJs.includes("createRadialGradient"), "нет радиальных пятен");
  assert.ok(playerJs.includes("MIST_ALPHA_STEPS"), "нет квантования альфы");
  assert.ok(playerJs.includes("mistGradient"), "нет функции кеша градиентов");
  // Пятна рисуются в единичных координатах (save/translate/scale/restore).
  assert.ok(/drawAuroraMode[\s\S]*?c2d\.translate\(/.test(playerJs),
    "нет translate для единичных координат");
  assert.ok(/drawAuroraMode[\s\S]*?c2d\.scale\(/.test(playerJs),
    "нет scale для единичных координат");
  // Тон — акцент Пульта (waveColor → rgb-компоненты).
  assert.ok(playerJs.includes("parseMistColor"), "нет разбора акцентного цвета");
  assert.ok(playerJs.includes("mistRed"), "нет rgb-компонент тона");
  // Отклик: бас/бит/уровень и вторичные mid/treble читаются.
  assert.ok(/drawAuroraMode[\s\S]*?data\.bass/.test(playerJs), "бас не читается");
  assert.ok(/drawAuroraMode[\s\S]*?data\.mid/.test(playerJs), "mid не читается");
  assert.ok(/drawAuroraMode[\s\S]*?data\.treble/.test(playerJs), "treble не читается");
  assert.ok(/drawAuroraMode[\s\S]*?data\.beat/.test(playerJs), "бит не читается");
  assert.ok(/drawAuroraMode[\s\S]*?data\.level/.test(playerJs), "уровень не читается");
  // Дыхание в тишине: idle-цель вне ветки active.
  assert.ok(playerJs.includes("breathing"), "нет «дыхания» в тишине");
  // Буферы сбрасываются в resetWaveState (смена режима/resize).
  assert.ok(/resetWaveState[\s\S]*?mistSpotX/.test(playerJs),
    "вуаль не сбрасывается в resetWaveState");
  // Свечение — аддитивный акцент, без shadowBlur.
  assert.ok(/drawAuroraMode[\s\S]*?globalCompositeOperation = "lighter"/.test(playerJs),
    "нет аддитивного свечения");
  assert.ok(!/shadowBlur/.test(playerJs), "shadowBlur запрещён в полосе Пульта");
  // Старые ленты-«сияния» удалены: нет синусоидальных лент AURORA_*.
  assert.ok(!playerJs.includes("AURORA_LAYERS"), "осталась константа лент");
  assert.ok(!playerJs.includes("AURORA_STEP"), "осталёлся шаг лент");
  assert.ok(!playerJs.includes("auroraFloorCache"), "остался старый кеш auroraFloorCache");
  assert.ok(!playerJs.includes("AURORA_FLOOR"), "остался кеш основания AURORA_FLOOR");
  // Раздел режима целиком (кеш + рендер) и тело самого кадра.
  const mistSection = (playerJs.split("Режим «aurora»")[1] || "")
    .split("Режим «tunnel»")[0];
  const auroraBody = (playerJs.split("function drawAuroraMode")[1] || "")
    .split("function drawTunnelMode")[0];
  assert.ok(mistSection, "раздел aurora не найден");
  assert.ok(auroraBody, "тело drawAuroraMode не найдено");
  // Вуали не рисуют базовую линию полосы: это туман, а не волна.
  assert.ok(!mistSection.includes("drawBaseline"), "drawBaseline остался в aurora-ветке");
  // Градиенты — только через кеш: createRadialGradient живёт в mistGradient.
  assert.ok(!/createRadialGradient/.test(auroraBody),
    "градиент создаётся в кадре drawAuroraMode (вне кеша)");
  assert.ok(/function mistGradient[\s\S]*?createRadialGradient/.test(mistSection),
    "кеш не создаёт радиальный градиент");
  assert.ok(/if \(mistGradCache\.size > MIST_CACHE_LIMIT\) mistGradCache\.clear\(\)/.test(mistSection),
    "кеш не ограничен лимитом записей");
  // Буферы «Сияния» и кеш чистятся в dispose (смена компоновки не течёт).
  assert.ok(/function dispose\([\s\S]*?mistGradCache\.clear\(\)/.test(playerJs),
    "dispose не чистит кеш «Сияния»");
  assert.ok(/function dispose\([\s\S]*?mistSpotX = MIST_EMPTY_BUFFER/.test(playerJs),
    "dispose не освобождает буферы пятен");
  // Бюджет кадра: никаких аллокаций внутри drawAuroraMode (§9).
  assert.ok(!/new (Float32Array|Array|Map)/.test(auroraBody),
    "аллокация в кадре drawAuroraMode");
  // Покадровый срез анализа переиспользуется, а не создаётся литералом.
  assert.ok(/const analysisFrame = \{/.test(playerJs), "нет переиспользуемого среза анализа");
  assert.ok(/analysisFrame\.level = /.test(playerJs), "срез анализа не заполняется");
});

test("№7: aurora — «дышащий туман»; старые ленты и drawBaseline удалены", () => {
  // Раздел режима целиком (кеш градиентов + рендер) — только он содержит
  // туман; старые ленты жили в AURORA_* и auroraFloorCache.
  const mistStart = playerJs.indexOf("Режим «aurora»");
  const mistEnd = playerJs.indexOf("Режим «tunnel»", mistStart);
  assert.ok(mistStart > 0, "нет раздела aurora");
  const mist = playerJs.slice(mistStart, mistEnd > 0 ? mistEnd : undefined);

  // Концепт: вуали пятен и их буферы.
  ["MIST_LAYERS", "MIST_SPOTS", "MIST_ALPHA_STEPS", "MIST_CACHE_LIMIT"].forEach((name) => {
    assert.ok(mist.includes(name), "нет константы " + name);
  });
  ["mistDrift", "mistSpotX", "mistLevels", "mistPulse", "mistGradCache", "mistColorKey"].forEach((name) => {
    assert.ok(playerJs.includes(name), "нет буфера " + name);
  });
  assert.ok(mist.includes("parseMistColor") || playerJs.includes("function parseMistColor"),
    "нет разбора акцентного цвета");

  // Градиент только из кеша, ключ «цвет·шаг», лимит 200, единичные 0..1.
  assert.ok(/function mistGradient\(alphaStep\)/.test(mist), "нет функции кеша mistGradient");
  assert.ok(/mistColorKey \* \(MIST_ALPHA_STEPS \+ 1\) \+ alphaStep/.test(mist),
    "ключ кеша не «цвет·шаг альфы»");
  assert.ok(/mistGradCache\.size > MIST_CACHE_LIMIT\) mistGradCache\.clear\(\)/.test(mist),
    "кеш не ограничен MIST_CACHE_LIMIT");
  assert.ok(/createRadialGradient\(0\.5, 0\.5, 0, 0\.5, 0\.5, 0\.5\)/.test(mist),
    "радиальный градиент не в единичных координатах");
  assert.ok(/function fillMistSpot\(/.test(mist), "нет отрисовки пятна");
  assert.ok(/c2d\.translate\(/.test(mist) && /c2d\.scale\(/.test(mist)
    && /c2d\.restore\(\)/.test(mist), "пятно не рисуется save/translate/scale/restore");
  // В кадре градиент не создаётся и буферы не аллоцируются (§9).
  const body = (playerJs.split("function drawAuroraMode")[1] || "").split("function drawTunnelMode")[0];
  assert.ok(!/createRadialGradient|createLinearGradient/.test(body), "градиент в кадре");
  assert.ok(!/new (Float32Array|Array|Map|Set)/.test(body), "аллокация в кадре");
  assert.ok(!/\.push\(|\.slice\(|\.splice\(/.test(body), "массивные операции в кадре");

  // Механика: бас/середина/высокие, коэффициенты 0.8/0.65, бит, уровень.
  assert.ok(/layer === 1 \? data\.mid \* 0\.8/.test(body), "mid не с коэффициентом 0.8");
  assert.ok(/: data\.treble \* 0\.65/.test(body), "treble не с коэффициентом 0.65");
  assert.ok(/mistPulse \*= Math\.exp\(-dt \* MIST_PULSE_DECAY\)/.test(body),
    "бит не затухает экспоненциально");
  assert.ok(/if \(data\.beat\) mistPulse = Math\.min\(1, mistPulse \+ /.test(body),
    "бит не даёт импульс плотности");
  assert.ok(/const breathing = 0\.1 \+ 0\.05 \* Math\.sin\(now \* 0\.0006\)/.test(body),
    "нет «дыхания» 0.1 + 0.05·sin(t) в тишине");
  assert.ok(/data\.level/.test(body), "скорость/плотность не реагирует на уровень");
  assert.ok(/globalCompositeOperation = "lighter"/.test(body), "свечение не аддитивное");
  // Скорости/направления вуалей различаются.
  assert.ok(/const speed = 0\.05 - layer \* 0\.012/.test(body), "нет разной скорости вуалей");
  assert.ok(/const direction = layer % 2 === 0 \? 1 : -1/.test(body),
    "нет разного направления вуалей");

  // Старый код удалён полностью; drawBaseline в aurora-ветке не зовётся.
  assert.ok(!playerJs.includes("auroraFloorCache"), "остался auroraFloorCache");
  assert.ok(!playerJs.includes("AURORA_FLOOR"), "остался AURORA_FLOOR*");
  assert.ok(!playerJs.includes("AURORA_LAYERS"), "остались ленты AURORA_LAYERS");
  assert.ok(!playerJs.includes("AURORA_STEP"), "остался шаг лент AURORA_STEP");
  assert.ok(!playerJs.includes("shadowBlur"), "shadowBlur запрещён в полосе Пульта");
  assert.ok(!mist.includes("drawBaseline"), "drawBaseline остался в aurora-ветке");
  // aurora-ветка drawWave рисуется только туманом и возвращается сразу.
  assert.ok(/waveMode === "aurora"\) \{\s*drawAuroraMode\(analysis\);\s*return;/.test(playerJs),
    "ветка aurora в drawWave не изолирована");

  // resetWaveState и dispose чистят mist-буферы и кеш.
  assert.ok(/function resetWaveState\(\)[\s\S]*?mistGradCache\.clear\(\)/.test(playerJs),
    "resetWaveState не чистит кеш «Сияния»");
  assert.ok(/function resetWaveState\(\)[\s\S]*?mistSpotX = new Float32Array\(MIST_LAYERS \* MIST_SPOTS\)/.test(playerJs),
    "resetWaveState не пересоздаёт X пятен");
  assert.ok(/function dispose\(\)[\s\S]*?mistGradCache\.clear\(\)/.test(playerJs),
    "dispose не чистит кеш «Сияния»");
  assert.ok(/function dispose\(\)[\s\S]*?mistSpotX = MIST_EMPTY_BUFFER/.test(playerJs),
    "dispose не освобождает буфер пятен");
  assert.ok(/function dispose\(\)[\s\S]*?mistPulse = 0/.test(playerJs),
    "dispose не сбрасывает импульс бита");
});

test("B20: «Сияние» плавно затухает у левого/правого края полосы", () => {
  // Fade-зона 10–20% ширины: меньше — обрыв всё ещё виден, больше — гаснет
  // заметная часть полосы.
  const fadeMatch = playerJs.match(/const MIST_EDGE_FADE = ([0-9.]+);/);
  assert.ok(fadeMatch, "нет константы MIST_EDGE_FADE");
  const fade = Number(fadeMatch[1]);
  assert.ok(fade >= 0.1 && fade <= 0.2, "fade-зона вне 10–20% ширины: " + fade);
  assert.ok(playerJs.includes("MIST_FADE_STEPS"), "нет шагов градиента-маски");
  assert.ok(playerJs.includes("let mistFadeGrad = null;"), "нет кеша маски затухания");

  const mist = (playerJs.split("Режим «aurora»")[1] || "").split("Режим «tunnel»")[0];
  assert.ok(mist, "раздел aurora не найден");
  // Чистый профиль затухания + сборка маски из него.
  assert.ok(/function mistEdgeMask\(t\)/.test(mist), "нет профиля краевого затухания");
  assert.ok(/function buildMistFadeMask\(\)[\s\S]*?createLinearGradient/.test(mist),
    "маска не собирается как линейный градиент");
  assert.ok(/function buildMistFadeMask\(\)[\s\S]*?MIST_EDGE_FADE/.test(mist),
    "маска не использует fade-зону MIST_EDGE_FADE");
  // Маска привязана к ширине и пересобирается в measureWave (resize), не в кадре.
  assert.ok(/function measureWave\(force\)[\s\S]*?buildMistFadeMask\(\)/.test(playerJs),
    "маска не пересобирается при resize");

  // В кадре — только чтение кеша: гашение аддитивного тумана по X.
  const body = (playerJs.split("function drawAuroraMode")[1] || "").split("function drawTunnelMode")[0];
  assert.ok(/globalCompositeOperation = "destination-out"/.test(body),
    "нет маски краевого затухания в кадре «Сияния»");
  assert.ok(/c2d\.fillRect\(0, 0, waveWidth, waveHeight\)/.test(body),
    "маска не покрывает полосу по всей ширине");
  assert.ok(body.indexOf('destination-out') > body.indexOf("lighter"),
    "маска нанесена до сложения тумана");
  assert.ok(!/createLinearGradient|createRadialGradient/.test(body),
    "градиент маски создаётся в кадре");
  assert.ok(/function dispose\(\)[\s\S]*?mistFadeGrad = null/.test(playerJs),
    "dispose не освобождает маску затухания");

  // Остальные пять режимов не знают про маску — их рендер не изменился.
  ["function drawWaveMode", "function drawRibbonMode", "function drawSparkleMode",
    "function drawSpectrumMode", "function drawTunnelMode"].forEach((signature) => {
    const part = (playerJs.split(signature)[1] || "").split("\n  function ")[0];
    assert.ok(part, "нет отрисовщика " + signature);
    assert.ok(!part.includes("mistFadeGrad"), "маска задела " + signature);
  });
});

test("№5: удалённые режимы orbit/spiral/voice мигрируют к дефолту wave", () => {
  // Снимок с удалённым режимом при hydrate откатывается к "wave".
  const snapshot = store.serialize();
  const stations = snapshot.stations;
  ["orbit", "spiral", "voice"].forEach(function (mode) {
    const saved = JSON.parse(JSON.stringify(snapshot));
    saved.ui.pult.waveMode = mode;
    store.hydrate(saved);
    assert.strictEqual(store.state.ui.pult.waveMode, "wave",
      "удалённый режим " + mode + " не откатился к wave");
  });
  // setPultPrefs с удалённым значением тоже нормализуется к "wave".
  store.setPultPrefs({ waveMode: "orbit" });
  assert.strictEqual(store.state.ui.pult.waveMode, "wave");
  store.hydrate({ version: 2, stations: stations });
  assert.strictEqual(store.state.ui.pult.waveMode, "wave");
});

/* --------------------------------------------------------------------------
   №2: цвет нижних панелей «Пульта» (ui.pult.playerColor) и алгоритм
   насыщения utils.deriveAccentSurface.
   -------------------------------------------------------------------------- */

test("№2: playerColor — дефолт accent, config знает оба значения", () => {
  assert.deepStrictEqual(config.pult.playerColors, ["accent", "bg"]);
  assert.strictEqual(store.state.ui.pult.playerColor, "accent");
});

test("№2: setPultPrefs({playerColor}) — валидация, событие, снимок, диск", () => {
  let events = 0;
  const off = store.on("ui", () => { events += 1; });

  // Валидное значение применяется и попадает в снимок.
  const applied = store.setPultPrefs({ playerColor: "bg" });
  assert.strictEqual(applied.playerColor, "bg");
  assert.strictEqual(store.state.ui.pult.playerColor, "bg");
  assert.strictEqual(events, 1);

  const snapshot = store.serialize();
  assert.strictEqual(snapshot.ui.pult.playerColor, "bg");

  store.saveNow();
  const saved = JSON.parse(global.localStorage.getItem(config.storageKey));
  assert.strictEqual(saved.ui.pult.playerColor, "bg");

  // Мусор откатывается к дефолту "accent" (нормализация) с событием:
  // текущее значение "bg" меняется на безопасное.
  const junk = store.setPultPrefs({ playerColor: "purple" });
  assert.strictEqual(junk.playerColor, "accent");
  assert.strictEqual(store.state.ui.pult.playerColor, "accent");
  assert.strictEqual(events, 2);

  // null — мусорный тип: откат к "accent", повторное применение того же
  // значения "accent" — no-op без события и записи.
  const nullish = store.setPultPrefs({ playerColor: null });
  assert.strictEqual(nullish.playerColor, "accent");
  assert.strictEqual(store.state.ui.pult.playerColor, "accent");
  assert.strictEqual(events, 2);

  off();
  store.setPultPrefs({ playerColor: "accent" });
  assert.strictEqual(store.state.ui.pult.playerColor, "accent");
});

test("№2: hydrate — снимок сохраняет playerColor, старые снимки → accent", () => {
  const snapshot = store.serialize();
  const stations = snapshot.stations;

  // Старый снимок без поля получает дефолт "accent".
  const legacy = JSON.parse(JSON.stringify(snapshot));
  delete legacy.ui.pult.playerColor;
  store.hydrate(legacy);
  assert.strictEqual(store.state.ui.pult.playerColor, "accent");

  // Новый снимок с "bg" сохраняет настройку.
  const custom = JSON.parse(JSON.stringify(snapshot));
  custom.ui.pult.playerColor = "bg";
  store.hydrate(custom);
  assert.strictEqual(store.state.ui.pult.playerColor, "bg");

  // Мусор в снимке отбрасывается.
  const junk = JSON.parse(JSON.stringify(snapshot));
  junk.ui.pult.playerColor = "bright";
  store.hydrate(junk);
  assert.strictEqual(store.state.ui.pult.playerColor, "accent");

  // pult: "bogus" целиком — нормализация даёт дефолты.
  store.hydrate({ version: 2, stations: stations, ui: { pult: "bogus" } });
  assert.strictEqual(store.state.ui.pult.playerColor, "accent");
});

test("№2: алгоритм насыщения deriveAccentSurface — мутный акцент оживляется", () => {
  const spec = MR.utils.ACCENT_SURFACE_SPEC;
  assert.strictEqual(spec.satMin, 0.35);
  assert.strictEqual(spec.satMax, 0.7);
  // Допуск на квантование rgb (8 бит/канал): обратный перевод hex→HSL
  // смещает S/L на ~0.005.
  const EPS = 0.008;

  // Мутный бежевый (S≈0.14, L≈0.78): насыщенность поднимается
  // множителем до диапазона, светлота тёмной темы — 0.16..0.24.
  const muted = MR.utils.deriveAccentSurface("#b7a58c", { light: false });
  assert.notStrictEqual(muted, null);
  assert.ok(/^#[0-9a-f]{6}$/i.test(muted.hex), "hex поверхности: " + muted.hex);
  const mutedHsl = MR.utils.rgbToHsl(MR.utils.hexToRgb(muted.hex));
  assert.ok(mutedHsl.s >= 0.35 - EPS && mutedHsl.s <= 0.7 + EPS,
    "S мутного " + mutedHsl.s + " вне 0.35..0.7");
  assert.ok(mutedHsl.l >= 0.16 - EPS && mutedHsl.l <= 0.24 + EPS,
    "L тёмной " + mutedHsl.l + " вне 0.16..0.24");
  // Тёмная поверхность — светлые чернила.
  assert.strictEqual(muted.ink, spec.inkLight);

  // Светлая тема: L 0.88..0.93, чернила тёмные.
  const mutedLight = MR.utils.deriveAccentSurface("#b7a58c", { light: true });
  const lightHsl = MR.utils.rgbToHsl(MR.utils.hexToRgb(mutedLight.hex));
  assert.ok(lightHsl.l >= 0.88 - EPS && lightHsl.l <= 0.93 + EPS,
    "L светлой " + lightHsl.l + " вне 0.88..0.93");
  assert.strictEqual(mutedLight.ink, spec.inkDark);

  // Тон сохраняется (в пределах округления rgb).
  assert.ok(Math.abs(mutedHsl.h - MR.utils.rgbToHsl(MR.utils.hexToRgb("#b7a58c")).h) < 2,
    "тон исказился: " + mutedHsl.h);
});

test("№2: яркий акцент клампится в те же диапазоны", () => {
  const EPS = 0.008;
  // Электрический насыщенный (S≈1, L≈0.5): S клампится сверху до 0.7.
  const vivid = MR.utils.deriveAccentSurface("#ff3cac", { light: false });
  assert.notStrictEqual(vivid, null);
  const hsl = MR.utils.rgbToHsl(MR.utils.hexToRgb(vivid.hex));
  assert.ok(hsl.s <= 0.7 + EPS, "S яркого " + hsl.s + " > 0.7 (не клампится)");
  assert.ok(hsl.s >= 0.35 - EPS, "S яркого " + hsl.s + " < 0.35");
  assert.ok(hsl.l >= 0.16 - EPS && hsl.l <= 0.24 + EPS, "L яркого вне 0.16..0.24");

  // Серо-белый акцент (S≈0): насыщенность поднимается минимумом 0.35 —
  // «приятно насыщенный», но тон задаёт сам акцент.
  const gray = MR.utils.deriveAccentSurface("#c9c9c9", { light: false });
  const grayHsl = MR.utils.rgbToHsl(MR.utils.hexToRgb(gray.hex));
  assert.ok(grayHsl.s >= 0.35 - EPS, "S серого " + grayHsl.s + " < 0.35");

  // Мусорный вход — null, интерфейс не ломается.
  assert.strictEqual(MR.utils.deriveAccentSurface("not-a-color", {}), null);
  assert.strictEqual(MR.utils.deriveAccentSurface(null, {}), null);
  // Короткая #rgb форма разбирается.
  const short = MR.utils.deriveAccentSurface("#d2a", { light: false });
  assert.notStrictEqual(short, null);
});

test("№2: контроллер красит нижние панели через data-pult-player-color", () => {
  // applyPrefs пишет атрибут и переменные; deriveAccentSurface — из utils.
  assert.ok(pultIndexJs.includes("applyPlayerColor"), "нет applyPlayerColor");
  assert.ok(pultIndexJs.includes("pultPlayerColor"), "нет data-pult-player-color");
  assert.ok(pultIndexJs.includes("--pult-player-accent"), "нет переменной --pult-player-accent");
  assert.ok(pultIndexJs.includes("--pult-player-accent-ink"), "нет --pult-player-accent-ink");
  assert.ok(pultIndexJs.includes("deriveAccentSurface"), "цвет не через deriveAccentSurface");
  assert.ok(pultIndexJs.includes("--wallpaper-accent"), "«Из фона» не читает --wallpaper-accent");
  assert.ok(/removeProperty\("--pult-player-accent"\)/.test(pultIndexJs),
    "режим «bg» не снимает переменные");
});

test("№2: настройки — сегмент «Плеер» во вкладке «Акцент»", () => {
  assert.ok(settingsJs.includes("PLAYER_COLOR_LABELS"), "нет карты подписей playerColor");
  assert.ok(settingsJs.includes("Цвет акцента"), "нет подписи «Цвет акцента»");
  assert.ok(settingsJs.includes("Цвет основного фона"), "нет подписи «Цвет основного фона»");
  assert.ok(settingsJs.includes("setPultPrefs({ playerColor:"), "persist не через setPultPrefs");
  assert.ok(/controls\.playerColor[\s\S]*?ui\.pult\.playerColor/.test(settingsJs),
    "сегмент не синхронизируется в sync()");
  assert.ok(settingsJs.includes("config.pult.playerColors"), "сегмент не из конфига");
});

test("№2: CSS гейтит акцентные нижние панели по data-pult-player-color", () => {
  // Режим «accent»: плеер и статус берут производный цвет.
  assert.ok(/html\[data-pult-player-color="accent"\] \.pult-player\s*\{/.test(pultCss),
    "нет правила акцентного плеера");
  assert.ok(/html\[data-pult-player-color="accent"\] \.pult-status\s*\{/.test(pultCss),
    "нет правила акцентного статуса");
  assert.ok(/var\(--pult-player-accent,/.test(pultCss), "нет фолбэка --pult-player-accent");
  assert.ok(/var\(--pult-player-accent-ink,/.test(pultCss), "нет фолбэка --pult-player-accent-ink");
  // fix «полоса между плеером и статусом»: оба режима красят пару одним
  // цветом, у статуса в акцентном блоке нет кромки border-top.
  const accentStatus = pultCss.match(/html\[data-pult-player-color="accent"\] \.pult-status \{[\s\S]*?\n\}/);
  assert.ok(accentStatus && !/border/.test(accentStatus[0]),
    "акцентный статус не должен кромкиться (полоса на стыке с плеером)");
  // Нейтральный блок .pult-player остаётся прежним (B12-контракт ниже).
  const playerBlock = pultCss.match(/\.pult-player \{[\s\S]*?\n\}/);
  assert.ok(playerBlock, "нет базового правила .pult-player");
});

test("B04: режим «bg» — нижние панели берут цвет основного фона", () => {
  // Владелец: при «Цвет основного фона» плеер/статус должны быть цветом
  // основного фона приложения, а не акцентной (серой) плёнкой. Источник
  // цвета — тот же --pult-bg, которым красится body компоновки.
  const bodyRule = pultCss.match(/html\[data-layout="console"\] body \{[\s\S]*?\n\}/);
  assert.ok(bodyRule && /background:\s*var\(--pult-bg\)/.test(bodyRule[0]),
    "body «Пульта» больше не красится в --pult-bg");

  const bgPanels = pultCss.match(/html\[data-pult-player-color="bg"\] \.pult-player,\s*\nhtml\[data-pult-player-color="bg"\] \.pult-status \{[\s\S]*?\n\}/);
  assert.ok(bgPanels, "нет bg-правила нижних панелей");
  assert.ok(/background:\s*var\(--pult-bg\)/.test(bgPanels[0]),
    "bg-панели не берут --pult-bg");
  // fix «полоса между плеером и статусом»: кромка «bg» живёт отдельным
  // правилом и красит только внешний край плеера, не статус.
  const bgPlayerEdge = pultCss.match(/html\[data-pult-player-color="bg"\] \.pult-player \{[\s\S]*?\n\}/);
  assert.ok(bgPlayerEdge && /border-top-color:\s*var\(--pult-line\)/.test(bgPlayerEdge[0]),
    "bg-плеер потерял кромку к таблице");
  assert.ok(bgPanels && !/border-top-color/.test(bgPanels[0]),
    "кромка «bg» не должна красить статус (полоса на стыке)");
  assert.ok(!/--pult-accent/.test(bgPanels[0]),
    "bg-панели всё ещё ссылаются на акцент");

  // Трек/волна на основном фоне — приглушённый текст, а не чернила акцента.
  assert.ok(/html\[data-pult-player-color="bg"\] \.pult-player \.pult-player__track,\s*\nhtml\[data-pult-player-color="bg"\] \.pult-player \.pult-player__wave \{[\s\S]*?color:\s*var\(--pult-text-muted\)/.test(pultCss),
    "bg-трек/волна не перекрашены в читаемый --pult-text-muted");

  // Акцентный режим (дефолт) не изменился.
  assert.ok(/html\[data-pult-player-color="accent"\] \.pult-player \{[\s\S]*?background:\s*var\(--pult-player-accent,/.test(pultCss),
    "акцентный плеер потерял производный фон");

  // Persist/hydrate: «bg» переживает сохранение и загрузку снимка.
  store.setPultPrefs({ playerColor: "bg" });
  store.saveNow();
  const saved = JSON.parse(global.localStorage.getItem(config.storageKey));
  assert.strictEqual(saved.ui.pult.playerColor, "bg");
  store.hydrate(saved);
  assert.strictEqual(store.state.ui.pult.playerColor, "bg");
  store.setPultPrefs({ playerColor: "accent" });
});

test("B13+: общие настройки знают мини-визуализацию потока (ui.miniMode)", () => {
  // В разметке общих настроек появился селектор «Визуализация потока».
  assert.ok(index.includes('id="setting-mini-mode"'), "нет #setting-mini-mode в index.html");
  [
    'option value="wave"',
    'option value="ribbon"',
    'option value="sparkle"',
  ].forEach(function (needle) {
    assert.ok(index.includes(needle), "нет варианта " + needle);
  });
  // Модуль настроек синхронизирует и применяет ui.miniMode.
  const settingsJs = read("js/ui/settings.js");
  assert.ok(settingsJs.includes("setting-mini-mode"));
  assert.ok(settingsJs.includes("setMiniMode"));
  assert.ok(settingsJs.includes("miniMode"));
  // Селектор настраивает именно мини-визуализатор «Карточек», не волну «Пульта».
  assert.ok(!settingsJs.includes("setPultPrefs"));
});

test("B13: настройки «Пульта» — сегмент «Полоса потока» с режимами", () => {
  // Сегментированный контрол во вкладке «Панели»: Волна/Ленты/Искры + 3 «больших».
  assert.ok(settingsJs.includes("WAVE_MODE_LABELS"), "нет карты подписей режимов");
  ["Волна", "Ленты", "Искры", "Спектр", "Сияние", "Туннель"]
    .forEach(function (label) {
      assert.ok(settingsJs.includes(label), "нет подписи режима " + label);
    });
  // Удалённые режимы (№5) в подписях полосы больше не упоминаются.
  ["Орбита", "Спираль", "Голос"].forEach(function (label) {
    assert.ok(!settingsJs.includes(label + '"'), "осталась подпись удалённого режима " + label);
  });
  assert.ok(settingsJs.includes("Полоса потока"));
  // Сегмент строится из config.pult.waveModes — все режимы из конфига.
  assert.ok(settingsJs.includes("config.pult.waveModes"), "сегмент не из конфига");
  assert.ok(settingsJs.includes("waveModeSpec"), "нет списка вариантов сегмента");
  // Persist через setPultPrefs({waveMode}) — независимая от ui.miniMode настройка.
  assert.ok(settingsJs.includes("setPultPrefs({ waveMode:"));
  assert.ok(!settingsJs.includes("setMiniMode"), "не общий miniMode");
  // Сегмент синхронизируется в sync() по ui.pult.waveMode.
  assert.ok(/controls\.waveMode[\s\S]*?ui\.pult\.waveMode/.test(settingsJs));
});

test("таблица: автопроверка видимых строк — IntersectionObserver и health (Баг 16)", () => {
  // Статический контракт: тот же паттерн, что в ui/stations.js.
  assert.ok(tableJs.includes("IntersectionObserver"), "есть IntersectionObserver");
  assert.ok(tableJs.includes("noteStationVisible"), "сообщает noteStationVisible");
  assert.ok(tableJs.includes("noteStationHidden"), "сообщает noteStationHidden");
  assert.ok(tableJs.includes("setObservableStations"), "сообщает setObservableStations");
  assert.ok(tableJs.includes("pult-tablewrap"), "root — скролл-контейнер #pult-tablewrap");
  assert.ok(tableJs.includes("observer.disconnect"), "disconnect устаревших наблюдений");
  assert.ok(tableJs.includes("dispose"), "есть dispose для полного disconnect");
  assert.ok(tableJs.includes("requestAnimationFrame"), "коалесинг событий через rAF");

  // dispose подключён к контроллеру представления.
  assert.ok(pultIndexJs.includes("Pult.table.dispose"), "pult/index.js освобождает таблицу");
});

/* --------------------------------------------------------------------------
   4.6. Редактирование группы в основной панели (B02)
   -------------------------------------------------------------------------- */

test("B02: модуль group-edit.js существует и подключён после menus.js до index.js", () => {
  assert.ok(fs.existsSync(path.join(root, "js/ui/pult/group-edit.js")), "нет js/ui/pult/group-edit.js");
  const menusPos = index.indexOf("js/ui/pult/menus.js");
  const groupEditPos = index.indexOf("js/ui/pult/group-edit.js");
  const pultIndexPos = index.indexOf("js/ui/pult/index.js");
  assert.ok(menusPos !== -1, "не подключён menus.js");
  assert.ok(groupEditPos !== -1, "group-edit.js не подключён в index.html");
  assert.ok(pultIndexPos !== -1, "не подключён pult/index.js");
  assert.ok(menusPos < groupEditPos, "group-edit.js должен идти после menus.js");
  assert.ok(groupEditPos < pultIndexPos, "group-edit.js должен идти до pult/index.js");
});

test("B02: контракт модуля MR.pult.groupEdit (IIFE, open/close/isOpen/buildDom)", () => {
  assert.ok(groupEditJs.includes("Pult.groupEdit = {"), "нет экспорта MR.pult.groupEdit");
  [
    "function open(groupId)",
    "function openInLayer(",
    "function close(focusBack)",
    "function isOpen(",
    "function buildDom(",
    "function dispose()",
    "function requestClose(",
    "function init(context)",
    "function buildContent()",
  ].forEach(function (needle) {
    assert.ok(groupEditJs.includes(needle), "group-edit.js: нет " + needle);
  });
  // 3.18.13: единственная поверхность — контентный слой. Второго
  // (модального) пути нет: из «Статистики»/«Настроек» редактор тоже
  // открывается встроенным слоем с «Назад».
  assert.ok(!groupEditJs.includes("function openInModal("),
    "3.18.13: модальный дубль редактора (openInModal) вернулся");
  assert.ok(!groupEditJs.includes("pult-group-edit-modal"),
    "3.18.13: класс широкой модалки редактора вернулся");
  assert.ok(groupEditJs.includes("Pult.panels.open"), "редактор не открывается контентным слоем");
  assert.ok(groupEditJs.includes('id: "group-edit"'), "нет id слоя group-edit");
  assert.ok(groupEditJs.includes("restorePageLayer") && groupEditJs.includes("Pult.syncPageLayer"),
    "редактор не возвращает контент открытой «страницы» после закрытия");
  assert.ok(groupEditJs.includes("Pult.closePanelModal"), "панель не переключается");
  assert.ok(groupEditJs.includes("MR.domHost.mount"), "контент не переносится через domHost");
  assert.ok(/function buildDom\([\s\S]*?return \{[\s\S]*?root: node/.test(groupEditJs),
    "buildDom не возвращает { root }");
  assert.ok(groupEditJs.includes('id: "group-edit"'), "нет id панели group-edit");
  // Никакого innerHTML и прямого доступа к state.layout.
  assert.ok(!groupEditJs.includes("innerHTML"), "innerHTML в group-edit.js");
  assert.ok(!groupEditJs.includes("ui.layout"), "group-edit.js не должен читать ui.layout напрямую");
});

test("B02: сохранение через updateGroup полным списком, чек-боксы, кнопки футера", () => {
  assert.ok(groupEditJs.includes("store.updateGroup(editingGroupId, input)"),
    "сохранение не через store.updateGroup(id, { name, stationIds })");
  assert.ok(groupEditJs.includes("ctx.store.updateGroup"));
  assert.ok(groupEditJs.includes('data-pult-ge-check'), "нет чек-боксов выбора станций");
  assert.ok(groupEditJs.includes("check.checked = Boolean(checked)"));
  assert.ok(groupEditJs.includes('"Сохранить"') || groupEditJs.includes("text: \"Сохранить\""));
  assert.ok(groupEditJs.includes('"Отмена"') || groupEditJs.includes("text: \"Отмена\""));
  assert.ok(groupEditJs.includes("text: \"Удалить группу\""), "нет кнопки «Удалить группу»");
  // Кнопка сохранения в режиме создания становится «Создать».
  assert.ok(/saveButton\.textContent = group \? "Сохранить" : "Создать"/.test(groupEditJs),
    "нет кнопки «Создать» для новой группы");
  assert.ok(groupEditJs.includes("MR.modal.confirm"), "удаление без подтверждения MR.modal.confirm");
  assert.ok(groupEditJs.includes("Удалить группу?"), "нет текста подтверждения удаления");
  // Валидация имени — через стор (пустое/дубль → ошибка в строке).
  assert.ok(groupEditJs.includes("showError(result.errors"));
  assert.ok(groupEditJs.includes("aria-invalid"));
});

test("B02/B27: список всех станций, клик по строке = чек-бокс, без ★/⋯", () => {
  // Все станции, не фильтрованные.
  assert.ok(groupEditJs.includes("store.state.stations.slice()"), "список не из всех state.stations");
  assert.ok(!groupEditJs.includes("getVisibleStations"), "не должен звать getVisibleStations");
  // Сортировка — общий порядок таблицы (ui.pult.sort).
  assert.ok(groupEditJs.includes("ctx.pultTable.sortStations"), "сортировка не через общий ui.pult.sort");
  assert.ok(groupEditJs.includes("data-pult-ge-sort"), "нет кликабельных заголовков сортировки");
  assert.ok(groupEditJs.includes("ctx.actions.sortBy"), "сортировка не идёт через общий sortBy");
  assert.ok(groupEditJs.includes("aria-sort"), "нет индикатора направления сортировки");
  // Клик по строке — toggle чек-бокса, не play.
  assert.ok(groupEditJs.includes("function toggleStation"));
  assert.ok(groupEditJs.includes("closest(\"button, a, input, select, textarea\")"),
    "клики по кнопкам строки должны пропускаться");
  assert.ok(!/playStation/.test(groupEditJs), "клик по строке не должен запускать станцию");
  // №21: элементы строки, запускающие звук, отключены в режиме редактора.
  assert.ok(!groupEditJs.includes("playPauseButton"),
    "в редакторе группы не должно быть play-индикатора таблицы (клик = запуск)");
  assert.ok(!/ondblclick|dblclick/.test(groupEditJs),
    "двойной клик по строке не должен запускать станцию");
  assert.ok(!groupEditJs.includes("MR.audio"),
    "редактор группы не должен обращаться к плееру напрямую");
  // Чек-бокс — первый столбец слева; разметка своя (div-grid, не .pult-table).
  assert.ok(/dom\.el\("div"[\s\S]{0,500}dom\.el\("span",\s*\{\s*class:\s*"pult-group-edit__cell pult-group-edit__cell--check"\s*\},\s*check\)/.test(groupEditJs),
    "чек-бокс должен идти первым столбцом строки");
  assert.ok(!groupEditJs.includes('class: "pult-table'),
    "редактор не должен использовать .pult-table");
  assert.ok(!groupEditJs.includes('class: "pult-row'),
    "редактор не должен использовать .pult-row");
  // B27: в выборе состава ★ и ⋯ не нужны — колонок и обработчиков нет.
  assert.ok(!groupEditJs.includes("data-pult-favorite"), "звезда осталась в строках редактора");
  assert.ok(!groupEditJs.includes("data-pult-row-menu"), "меню строки осталось в редакторе");
  assert.ok(!groupEditJs.includes("ctx.actions.toggleFavorite"));
  assert.ok(!groupEditJs.includes("ctx.actions.openRowMenu"));
  assert.ok(!groupEditJs.includes("pult-group-edit__star"), "CSS-класс звезды остался");
  assert.ok(!groupEditJs.includes("pult-group-edit__more"), "CSS-класс меню строки остался");
  // Esc и «Отмена» — requestClose с подтверждением при изменениях (3.18.13:
  // модальной поверхности у редактора нет, только контентный слой).
  assert.ok(groupEditJs.includes("MR.modal.confirm"), "нет подтверждения выхода");
  assert.ok(groupEditJs.includes("Закрыть редактор группы?"));
  // Замечание владельца: основной путь — контентный СЛОЙ в #pult-main
  // (как «Все станции»); слой ставит .pult-main--layered на #pult-main,
  // НЕ сам редактор. Другого (модального) пути нет (3.18.13).
  assert.ok(groupEditJs.includes('id: "group-edit"'), "нет id слоя group-edit");
  assert.ok(groupEditJs.includes("wide: true"), "слой редактора должен быть широким (B08)");
});

test("B27: поиск по станциям, счётчик по полному составу, «Отмена» только в правке", () => {
  // Поиск — тем же разбором ё→е, что и «Все станции».
  assert.ok(groupEditJs.includes("parseSearchQuery"), "поиск не использует общий разбор запроса");
  assert.ok(groupEditJs.includes("matchSearchQuery"), "поиск не использует общий матчер");
  assert.ok(groupEditJs.includes('id: "pult-ge-search"'), "нет поля поиска");
  assert.ok(groupEditJs.includes('id: "pult-ge-search-clear"'), "нет очистки поиска");
  assert.ok(groupEditJs.includes("selectedIds"), "отмеченный состав не хранится отдельно от фильтра");
  assert.ok(groupEditJs.includes("Отмечено "), "нет счётчика «Отмечено N из M»");
  // «Отмена»: у создания скрыта, у редактирования видна.
  assert.ok(/cancelButton\.hidden = !group/.test(groupEditJs),
    "«Отмена» должна скрываться у новой группы");
  // Пустой результат поиска отличается от пустой коллекции.
  assert.ok(groupEditJs.includes("Ничего не найдено"), "нет сообщения пустого результата поиска");
});

test("B02: контроллер и библиотека связывают редактор с представлением", () => {
  assert.ok(pultIndexJs.includes("Pult.groupEdit.init(ctx)"), "контроллер не инициализирует groupEdit");
  assert.ok(pultIndexJs.includes("Pult.groupEdit.requestClose"), "переход в категорию не закрывает редактор");
  assert.ok(pultIndexJs.includes("applyCategory"), "нет применения категории после закрытия");
  assert.ok(pultIndexJs.includes("onGroupEditorClose"), "нет перерисовки после закрытия редактора");
  assert.ok(pultIndexJs.includes("Pult.groupEdit.dispose()"), "dispose не чистит редактор");
  assert.ok(libraryJs.includes("is-editing"), "библиотека не подсвечивает редактируемую группу");
  assert.ok(libraryJs.includes("MR.pult.groupEdit.isOpen(group.id)"));

  // Групповые команды в «Пульте» ведут в основную панель, «Карточки» не сломаны.
  const groupsJs = read("js/ui/groups.js");
  const layoutsConsoleJs = read("js/ui/layouts/console.js");
  assert.ok(layoutsConsoleJs.includes("pult.groupEdit.open(groupId)"), "group:edit не маршрутизируется в «Пульт»");
  assert.ok(groupsJs.includes('route("openGroupEditor", groupId)'), "маршрутизация не через MR.layouts.route");
  assert.ok(groupsJs.includes("openGroupEditor(null)"), "group:create не маршрутизируется");
  assert.ok(groupsJs.includes("function openEditor(groupId)"), "модалка «Карточек» должна остаться");

  // Меню строки: вход в редактор новой группы из «Переместить в группу».
  assert.ok(menusJs.includes("Создать группу…"), "в подменю переноса нет пункта создания группы");
  assert.ok(menusJs.includes('MR.commands.run("group:create")'));

  // Поиск станций: создание группы идёт через шину команд.
  const stationSearchJs = read("js/ui/station-search.js");
  assert.ok(stationSearchJs.includes('MR.commands.run("group:create")'),
    "station-search не маршрутизирует создание группы через шину");
  assert.ok(!stationSearchJs.includes("MR.groupsUI.openEditor(null)"),
    "прямой вызов модалки «Карточек» должен быть убран");
});

test("B02: CSS-контракт режима (.pult-group-edit*, адаптив, обе темы)", () => {
  [
    ".pult-group-edit {",
    ".pult-group-edit__header",
    ".pult-group-edit__field",
    ".pult-group-edit__input",
    ".pult-group-edit__search",
    ".pult-group-edit__searchinput",
    ".pult-group-edit__searchclear",
    ".pult-group-edit__sortbtn",
    ".pult-group-edit__sortarrow",
    // Замечание владельца: кнопки/счётчик — в шапке редактора, над поиском
    // и списком, а не в нижнем футере.
    ".pult-group-edit__meta",
    ".pult-group-edit__actions",
    ".pult-group-edit__check",
    ".pult-group-edit__row",
    ".pult-group-edit__row.is-checked",
    ".pult-group-edit__container",
    ".pult-group-edit__container--layer",
    // 3.18.13: вторая (модальная) поверхность удалена; у редактора та же
    // плотность фона, что у таблицы «Все станции».
    ".pult-layer__body .pult-group-edit",
    ".pult-btn--danger",
    ".pult-group.is-editing .pult-group__main",
    ".pult-group-edit__cell--check",
  ].forEach(function (needle) {
    assert.ok(pultCss.includes(needle), "css/layouts/console.css: нет " + needle);
  });
  // Адаптив по тем же порогам, что и таблица.
  assert.ok(/@media \(max-width:\s*760px\)\s*\{[\s\S]*?\.pult-group-edit__header/.test(pultCss),
    "нет адаптива 760px для шапки редактора");
  assert.ok(/@media \(max-width:\s*600px\)\s*\{[\s\S]*?\.pult-group-edit__actions/.test(pultCss),
    "нет адаптива 600px для панели действий редактора");
  assert.ok(/@media \(max-width:\s*600px\)\s*\{[\s\S]*?\.pult-group-edit__meta/.test(pultCss),
    "нет адаптива 600px для счётчика редактора");
  // Подсветка выбранной строки — через акцент (работает в обеих темах).
  assert.ok(pultCss.includes(".pult-group-edit__row.is-checked {\n  background: var(--pult-accent-soft);"));
  assert.ok(pultCss.includes("accent-color: var(--pult-accent)"));
  // 3.18.12: фон редактора совпадает с фоном «Все станции» — вторая заливка
  // --pult-main поверх #pult-main, как у .pult-tablewrap за таблицей.
  assert.ok(/\.pult-layer__body \.pult-group-edit\s*\{[^}]*background:\s*var\(--pult-main\)/.test(pultCss),
    "фон редактора группы не повторяет плотность таблицы «Все станции»");
  // B27: в сетке редактора больше нет колонок ★/⋯ и их обработчиков.
  assert.ok(!pultCss.includes(".pult-group-edit__cell--favorite"),
    "CSS колонки ★ остался");
  assert.ok(!pultCss.includes(".pult-group-edit__cell--actions"),
    "CSS колонки ⋯ остался");
  assert.ok(/\.pult-group-edit__columnhead,\s*\n\s*\.pult-group-edit__row \{ display: grid; grid-template-columns: 38px minmax\(0, 1fr\) minmax\(90px, 210px\) 96px;/.test(pultCss),
    "сетка редактора должна быть чек-бокс + название + жанр + битрейт");
  assert.ok(/\.pult-group-edit__columnhead,\s*\n\s*\.pult-group-edit__row \{\s*\n\s*grid-template-columns: 34px minmax\(0, 1fr\);/.test(pultCss),
    "на ≤760px в сетке редактора остаются только чек-бокс и название");
});

test("замечание владельца: акцентные .pult-btn--primary сохраняют контраст на hover", () => {
  const css = pultCss.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = ruleRe.exec(css))) {
    rules.push({ selector: match[1].trim(), body: match[2] });
  }
  const primaryRules = rules.filter(function (rule) {
    return rule.selector.indexOf(".pult-btn--primary") !== -1;
  });
  assert.ok(primaryRules.length >= 2,
    "нужны базовое и hover-правила .pult-btn--primary");

  const hover = primaryRules.filter(function (rule) {
    return rule.selector.indexOf(":hover") !== -1;
  });
  assert.strictEqual(hover.length, 1,
    "у .pult-btn--primary должно быть ровно одно hover-правило");
  const hoverBody = hover[0].body;
  // Комбинация «тёмный фон --pult-active + тёмный --pult-accent-ink» и была
  // багом: текст акцентной кнопки пропадал при наведении.
  assert.ok(!/var\(--pult-active\)/.test(hoverBody),
    "hover акцентной кнопки не должен брать фон --pult-active");
  assert.ok(/color:\s*var\(--pult-accent-ink\)/.test(hoverBody),
    "hover обязан сохранять читаемый цвет --pult-accent-ink");
  assert.ok(/background:\s*color-mix\([^;]*var\(--pult-accent\)[^;]*var\(--pult-accent-ink\)/.test(hoverBody),
    "hover-фон primary должен выводиться из --pult-accent и --pult-accent-ink");
  assert.ok(/border-color:\s*color-mix\([^;]*var\(--pult-accent\)/.test(hoverBody),
    "hover-рамка primary должна оставаться акцентной");

  // Ни одно правило primary не перекрашивает фон в --pult-active.
  primaryRules.forEach(function (rule) {
    assert.ok(!/background:\s*var\(--pult-active\)/.test(rule.body),
      "primary получает --pult-active: " + rule.selector);
  });

  // Общий hover и остальные варианты кнопок не сломаны.
  assert.ok(/\.pult-btn:hover\s*\{[^}]*background:\s*var\(--pult-active\)/.test(css),
    "общий hover .pult-btn потерял --pult-active");
  assert.ok(/\.pult-btn--danger:hover\s*\{[^}]*color:\s*var\(--pult-accent-ink\)[^}]*background:\s*var\(--pult-danger\)/.test(css),
    "hover danger-кнопки должен остаться контрастным");
  assert.ok(/\.pult-btn--ghost\s*\{[^}]*background:\s*transparent/.test(css),
    "ghost-кнопка потеряла прозрачный фон");
  assert.ok(/\.pult-btn--outline\s*\{[^}]*background:\s*transparent/.test(css),
    "outline-кнопка потеряла прозрачный фон");
});

test("3.23.5: кнопка «Удалить» в «Пульте» подсвечивается на hover (каскад)", () => {
  const css = pultCss.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  let order = 0;
  while ((match = ruleRe.exec(css))) {
    order += 1;
    match[1].split(",").forEach(function (selector) {
      rules.push({ selector: selector.trim(), body: match[2], order: order });
    });
  }
  // Специфичность [id, классы/атрибуты/псевдоклассы, теги] — как в
  // tests/bg-lighten.test.js: каскад проверяем числами, а не глазами.
  function weight(selector) {
    const ids = (selector.match(/#[\w-]+/g) || []).length;
    const classes = (selector.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) || []).length;
    const tags = (selector.match(/(^|[\s>+])[a-zA-Z][\w-]*/g) || []).length;
    return [ids, classes, tags];
  }
  function beats(left, right) {
    for (let i = 0; i < 3; i += 1) {
      if (left[i] !== right[i]) return left[i] > right[i];
    }
    return false;
  }
  const BASE = 'html[data-layout="console"] .btn-danger.btn-ghost';
  const HOVER = BASE + ":hover";
  const plain = rules.filter(function (rule) {
    return rule.selector === BASE && /background:\s*transparent/.test(rule.body);
  });
  const hover = rules.filter(function (rule) {
    return rule.selector === HOVER;
  });
  assert.strictEqual(plain.length, 1,
    "в console.css нет ровно одного прозрачного правила «Удалить»");
  assert.strictEqual(hover.length, 1,
    "в console.css нет правила " + HOVER + " — кнопка «Удалить» в «Пульте» не подсветится");
  const hoverBody = hover[0].body;
  // Компоненты «Карточек» задают ту же подсветку; «Пульт» обязан её повторить.
  assert.ok(/background:\s*var\(--danger-soft\)/.test(hoverBody),
    "hover-фон «Удалить» должен быть var(--danger-soft), как в components.css");
  assert.ok(/border-color:\s*var\(--pult-danger\)/.test(hoverBody),
    "hover-кромка «Удалить» должна быть var(--pult-danger)");
  assert.ok(/--pult-danger:\s*#/.test(css), "в console.css нет токена --pult-danger");
  assert.ok(!/!important/.test(hoverBody), "hover-правило «Удалить» не должно быть !important");
  // Обычное состояние остаётся прозрачным: кнопка не превращается в залитую.
  assert.ok(!/background:\s*var\(--pult-danger\)/.test(plain[0].body),
    "базовое правило «Удалить» получило красную заливку");
  // Именно каскад был багом: прозрачное правило (0,3,1) перебивало hover
  // components.css (0,3,0). Новое hover-правило обязано быть выше и ниже по
  // источнику — тогда оно выигрывает при наведении.
  assert.ok(beats(weight(HOVER), weight(BASE)),
    "специфичность hover (" + weight(HOVER).join(",") + ") не выше прозрачного (" +
    weight(BASE).join(",") + ")");
  assert.ok(hover[0].order > plain[0].order,
    "hover-правило «Удалить» должно идти после прозрачного");
});

/* --------------------------------------------------------------------------
   5. Общие модули и чистота «Карточек»
   -------------------------------------------------------------------------- */

test("visualizer и shortcuts: учитывают «Пульт»", () => {
  const visualizer = read("js/visualizer/index.js");
  assert.ok(visualizer.includes("streamWaveEnabled"));
  assert.ok(visualizer.includes('route("drawStream"'));
  assert.ok(visualizer.includes("isOverlayOpen"));
  assert.ok(visualizer.includes('route("isOverlayOpen"'));
  assert.ok(visualizer.includes("В «Пультах» остаётся только полоса потока в плеере."));

  const shortcuts = read("js/ui/shortcuts.js");
  assert.ok(shortcuts.includes('route("isOverlayOpen"'));
});

test("main: инициализация/освобождение «Пульта»", () => {
  const main = read("js/main.js");
  assert.ok(main.includes("MR.pult.init()"));
  assert.ok(main.includes("MR.pult.dispose()"));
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
  assert.ok(fs.existsSync(path.join(root, "css/layouts/console.css")));
  assert.ok(fs.existsSync(path.join(root, "js/ui/pult/index.js")));
});

/* --------------------------------------------------------------------------
   6. Меню строки: прокрутка внутри подменю не закрывает (баг 1)
   -------------------------------------------------------------------------- */

/* --- FakeNode-DOM (паттерн tests/ui-drawer-inert.test.js) --- */

class FakeClassList {
  constructor(owner) { this.set = new Set(); this.owner = owner || null; }
  sync() {
    if (!this.owner) return;
    // В реальном DOM атрибут class и classList — одно представление:
    // domHost читает/пишет class через getAttribute/setAttribute.
    if (!this.owner.attrs) return;
    this.owner.attrs.class = Array.from(this.set).join(" ");
  }
  add(name) { this.set.add(String(name)); this.sync(); }
  remove(name) { this.set.delete(String(name)); this.sync(); }
  toggle(name, force) {
    const key = String(name);
    const has = this.set.has(key);
    const next = force === undefined ? !has : Boolean(force);
    if (next) this.set.add(key); else this.set.delete(key);
    this.sync();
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
    this.attrs = {};
    this.classList = new FakeClassList(this);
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
    this.classList = new FakeClassList(this);
    String(value).split(/\s+/).filter(Boolean).forEach((name) => this.classList.add(name));
  }

  /** T10: тестам нужен реальный сосед для проверки возврата на место. */
  get nextSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.children;
    const index = siblings.indexOf(this);
    if (index === -1 || index + 1 >= siblings.length) return null;
    return siblings[index + 1];
  }

  appendChild(node) {
    // Как в DOM: узел может жить только у одного родителя.
    if (node.parentNode && node.parentNode !== this) node.parentNode.removeChild(node);
    const existing = this.children.indexOf(node);
    if (existing !== -1) this.children.splice(existing, 1);
    node.parentNode = this;
    this.children.push(node);
    return node;
  }
  insertBefore(node, ref) {
    if (node.parentNode && node.parentNode !== this) node.parentNode.removeChild(node);
    const existing = this.children.indexOf(node);
    if (existing !== -1) this.children.splice(existing, 1);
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
  setAttribute(name, value) {
    const key = String(name);
    this.attrs[key] = String(value);
    if (key === "class") {
      this.classList.set.clear();
      String(value).split(/\s+/).filter(Boolean).forEach((token) => this.classList.set.add(token));
    }
  }
  removeAttribute(name) {
    const key = String(name);
    delete this.attrs[key];
    if (key === "class") this.classList.set.clear();
  }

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
  /** T10: domHost ставит на место узла якорь-комментарий. */
  createComment(data) {
    const node = new FakeNode("#comment");
    node.nodeType = 8;
    node.data = String(data == null ? "" : data);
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
    openLegacySettings() {}, openGeneralSettings() {}, openPanel() {}, closeSidebar() {},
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

console.log("\nМеню «Вид»: переключатели не закрывают меню (3.20.12)");

test("T7: галочки панелей «Вид» оставляют меню открытым и меняют состояние", () => {
  menus.openTop("view", envA.anchor);
  assert.strictEqual(menus.isOpen(), true, "меню «Вид» не открылось");

  const before = findMenuItem(envA.menu, "Библиотека");
  assert.ok(before, "в меню «Вид» нет галочки «Библиотека»");
  assert.strictEqual(before.getAttribute("role"), "menuitemcheckbox",
    "галочка панели без role=menuitemcheckbox");
  assert.strictEqual(before.getAttribute("aria-checked"), "true",
    "панель «Библиотека» должна быть отмечена");

  fire(before, "click", makeEvent("click", before));
  assert.strictEqual(envA.menu.hidden, false, "галочка закрыла меню «Вид»");
  assert.strictEqual(menus.isOpen(), true, "меню «Вид» перестало быть открытым");
  assert.strictEqual(store.state.ui.pult.panels.sidebar, false,
    "галочка не изменила состояние панели");

  const after = findMenuItem(envA.menu, "Библиотека");
  assert.ok(after, "после клика в меню пропала галочка «Библиотека»");
  assert.notStrictEqual(after, before, "меню не пересобрано после переключателя");
  assert.strictEqual(after.getAttribute("aria-checked"), "false",
    "aria-checked галочки не обновился");
  assert.strictEqual(fakeActiveNode, after,
    "фокус не остался на галочке панели после пересборки меню");

  // Повторный клик возвращает панель и тоже не закрывает меню.
  fire(after, "click", makeEvent("click", after));
  assert.strictEqual(menus.isOpen(), true, "повторная галочка закрыла меню");
  assert.strictEqual(store.state.ui.pult.panels.sidebar, true,
    "повторная галочка не вернула панель");
  const again = findMenuItem(envA.menu, "Библиотека");
  assert.strictEqual(again.getAttribute("aria-checked"), "true",
    "aria-checked не вернулся после повторного клика");

  // 3.20.23: в меню «Вид» больше нет «Настройки пульта…» — настройки
  // остаются в верхнем меню «Пульт» и в левой библиотеке.
  assert.strictEqual(findMenuItem(envA.menu, "Настройки пульта…"), null,
    "в меню «Вид» остался пункт «Настройки пульта…»");

  // Разделители не стоят в начале/конце и не дублируются.
  const viewNodes = envA.menu.children;
  assert.ok(viewNodes.length > 0, "меню «Вид» пустое");
  assert.ok(!viewNodes[0].classList.contains("pult-menu__sep"),
    "меню «Вид» начинается с разделителя");
  assert.ok(!viewNodes[viewNodes.length - 1].classList.contains("pult-menu__sep"),
    "меню «Вид» заканчивается разделителем");
  for (let i = 1; i < viewNodes.length; i += 1) {
    assert.ok(!(viewNodes[i].classList.contains("pult-menu__sep") &&
      viewNodes[i - 1].classList.contains("pult-menu__sep")),
      "в меню «Вид» два разделителя подряд");
  }

  // Обычный пункт-действие по-прежнему закрывает меню.
  const bgItem = findMenuItem(envA.menu, "Фон…");
  assert.ok(bgItem, "в меню «Вид» нет пункта «Фон…»");
  fire(bgItem, "click", makeEvent("click", bgItem));
  assert.strictEqual(envA.menu.hidden, true, "обычный пункт не закрыл меню");
  assert.strictEqual(menus.isOpen(), false, "меню осталось открытым после действия");

  // PiP-пункт не потерян, клавиатура (Home/End/стрелки) и Esc работают.
  const savedPip = MR.pip;
  MR.pip = { supported: true };
  try {
    menus.openTop("view", envA.anchor);
    assert.ok(findMenuItem(envA.menu, "Плавающий мини-плеер"),
      "в меню «Вид» нет пункта «Плавающий мини-плеер» при поддержке PiP");
    const viewItems = envA.menu.querySelectorAll(".pult-menu__item:not([disabled])");
    assert.ok(viewItems.length >= 7, "в меню «Вид» пропали пункты");

    envA.menu.onkeydown(makeEvent("keydown", envA.menu, { key: "End" }));
    assert.strictEqual(fakeActiveNode, viewItems[viewItems.length - 1],
      "End не встал на последний пункт меню «Вид»");
    envA.menu.onkeydown(makeEvent("keydown", envA.menu, { key: "Home" }));
    assert.strictEqual(fakeActiveNode, viewItems[0],
      "Home не встал на первый пункт меню «Вид»");
    envA.menu.onkeydown(makeEvent("keydown", envA.menu, { key: "ArrowDown" }));
    assert.strictEqual(fakeActiveNode, viewItems[1],
      "ArrowDown не перешёл на следующий пункт меню «Вид»");
    envA.menu.onkeydown(makeEvent("keydown", envA.menu, { key: "ArrowUp" }));
    assert.strictEqual(fakeActiveNode, viewItems[0],
      "ArrowUp не вернулся на предыдущий пункт меню «Вид»");

    fireDoc(envA.doc, "keydown", makeEvent("keydown", envA.doc.body, { key: "Escape" }));
    assert.strictEqual(envA.menu.hidden, true, "Esc не закрыл меню «Вид»");
    assert.strictEqual(fakeActiveNode, envA.anchor, "Esc не вернул фокус на кнопку меню");

    // Верхнее меню «Пульт»: настройки на месте, «Общие настройки…» сразу под ним.
    menus.openTop("app", envA.anchor);
    const appSettings = findMenuItem(envA.menu, "Настройки пульта…");
    const appGeneral = findMenuItem(envA.menu, "Общие настройки…");
    assert.ok(appSettings, "в меню «Пульт» пропал пункт «Настройки пульта…»");
    assert.ok(appGeneral, "в меню «Пульт» пропал пункт «Общие настройки…»");
    assert.ok(envA.menu.children.indexOf(appGeneral) ===
      envA.menu.children.indexOf(appSettings) + 1,
      "«Общие настройки…» стоит не сразу под «Настройки пульта…»");
    menus.closeAll();

    // Мобильное меню собирается теми же пунктами: «Настройки пульта…» — только
    // в секции «Пульт», в секции «Вид» его нет.
    menus.openMobile(envA.anchor);
    const mobileNodes = envA.menu.children;
    let section = "";
    let settingsInView = 0;
    let settingsTotal = 0;
    let hasBg = false;
    let hasPip = false;
    mobileNodes.forEach(function (node) {
      if (node.classList.contains("pult-menu__heading")) {
        section = node.textContent;
        return;
      }
      const labelNode = node.querySelector(".pult-menu__label");
      if (!labelNode) return;
      const label = labelNode.textContent;
      if (label === "Настройки пульта…") {
        settingsTotal += 1;
        if (section === "Вид") settingsInView += 1;
      }
      if (label === "Фон…") hasBg = true;
      if (label === "Плавающий мини-плеер") hasPip = true;
    });
    assert.strictEqual(settingsInView, 0,
      "в мобильном меню «Вид» остался пункт «Настройки пульта…»");
    assert.strictEqual(settingsTotal, 1,
      "«Настройки пульта…» должен остаться только в секции «Пульт»");
    assert.ok(hasBg, "в мобильном меню пропал пункт «Фон…»");
    assert.ok(hasPip, "в мобильном меню пропал пункт «Плавающий мини-плеер»");
    menus.closeAll();
  } finally {
    if (savedPip === undefined) delete MR.pip;
    else MR.pip = savedPip;
    menus.closeAll();
  }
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

loadPultController();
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

  MR.pult.init();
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

test("B03 api: Pult.panels.open/close/isOpen — единственная точка входа слоя", () => {
  [
    "open: openPanelLayerApi",
    "close: closePanelApi",
    "isOpen: isPanelOpenApi",
  ].forEach(function (needle) {
    assert.ok(pultPanelsJs.includes(needle), "panels api: нет " + needle);
  });
  assert.ok(/info:\s*\{\s*node:\s*"#info-card"/.test(pultIndexJs),
    "api: info не в общем реестре панелей модалки");
  // Контроллер и адаптер «Пульта» ходят в слой только через Pult.panels.
  assert.ok(pultIndexJs.includes("Pult.panels.open("), "контроллер не открывает слой через Pult.panels");
  assert.ok(read("js/ui/layouts/console.js").includes("pult.panels.open("),
    "адаптер console не открывает слой через Pult.panels");
  // T11: реализация слоя перенесена в Pult.panels (js/ui/pult/panels.js).
  [
    "function openPanelLayerApi",
    "function closePanelApi",
    "function isPanelOpenApi",
    "pult-panel-layer",
    "pult-main--layered",
    "pult-layer__back",
  ].forEach(function (needle) {
    assert.ok(pultPanelsJs.includes(needle), "panels: нет " + needle);
  });
  // Слой закрывается при переходе в категорию/группу и в perfMode.
  assert.ok(pultIndexJs.includes("if (Pult.panels.isOpen()) Pult.panels.close(false)"));
  // Esc закрывает слой раньше сайдбара/меню. B21: «страницы» (настройки/
  // статистика) закрываются возвратом в категорию, обычные слои — close(true).
  assert.ok(/Escape[\s\S]{0,420}Pult\.panels\.isOpen\(\)/.test(pultIndexJs));
  assert.ok(/isPageScope\(nav\(\)\.scope\)[\s\S]{0,80}returnFromPage\(\)/.test(pultIndexJs),
    "Esc не различает «страницу» и обычный контентный слой");
  assert.ok(/else Pult\.panels\.close\(true\)/.test(pultIndexJs),
    "Esc не закрывает обычный контентный слой");
  // Иконка «Назад».
  assert.ok(iconsJs.includes("arrowLeft"));
  // №4: в шапке контентного слоя нет крестика — «Назад» и Esc закрывают;
  // крестики остаются только в модалках-фолбэках (index.html, .modal__close).
  assert.ok(!pultIndexJs.includes("pult-layer__close"),
    "№4: в контроллере не должно быть кнопки-крестика .pult-layer__close");
  assert.ok(!pultCss.includes(".pult-layer__close"),
    "№4: в console.css не должно быть правила .pult-layer__close");
  assert.ok(index.includes("pult-panel-modal") && index.includes("pult-settings-modal"),
    "модалки-фолбэки с крестиками должны остаться в разметке");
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
  // 3.18.7: слой прозрачный — сквозь него видны фон/обои; 3.18.9: таблица
  // добавляет вторую заливку --pult-main (.pult-tablewrap поверх #pult-main),
  // и настройки/статистика повторяют её, чтобы плотность совпадала с таблицей.
  const layerBlock = pultCss.match(/\.pult-panel-layer\s*\{[^}]*\}/);
  assert.ok(layerBlock, "нет правила .pult-panel-layer");
  assert.ok(/background:\s*transparent\s*;/.test(layerBlock[0]),
    "фон .pult-panel-layer должен быть transparent");
  assert.ok(!/background:\s*var\(--pult-bg\)/.test(layerBlock[0]),
    "непрозрачный background: var(--pult-bg) у .pult-panel-layer вернулся");
  const tablewrapBlock = pultCss.match(/\.pult-tablewrap\s*\{[^}]*\}/);
  assert.ok(tablewrapBlock && /background:\s*var\(--pult-main\)/.test(tablewrapBlock[0]),
    "у .pult-tablewrap нет заливки --pult-main — плотность таблицы изменилась");
  const layerSettingsBlock = pultCss.match(/\.pult-layer__body \.pult-settings\s*\{[^}]*\}/);
  assert.ok(layerSettingsBlock && /background:\s*var\(--pult-main\)/.test(layerSettingsBlock[0]),
    "настройки «Пульта» не повторяют вторую заливку таблицы");
  const layerStatsBlock = pultCss.match(/html\[data-layout="console"\] \.pult-layer__body \.stats-panel\s*\{[^}]*\}/);
  assert.ok(layerStatsBlock && /background:\s*var\(--pult-main\)\s*!important/.test(layerStatsBlock[0]),
    "панель статистики не повторяет вторую заливку таблицы");
  // 3.18.14: в слое у встроенных панелей нет потолка 70vh (T09), а панель
  // статистики тянется на всю высоту слоя — иначе под ней оставалась полоса
  // без второй заливки (визуально «другая прозрачность»).
  assert.ok(/html\[data-layout="console"\] \.pult-layer__body \.pult-embedded-panel\s*\{[^}]*max-height:\s*none/.test(pultCss),
    "3.18.14: в слое не снят max-height: 70vh у .pult-embedded-panel (префикс компоновки обязателен)");
  assert.ok(layerStatsBlock && /min-height:\s*100%/.test(layerStatsBlock[0]),
    "3.18.14: панель статистики в слое не занимает всю высоту");
  const layerHeadBlock = pultCss.match(/\.pult-layer__head\s*\{[^}]*\}/);
  const layerBodyBlock = pultCss.match(/\.pult-layer__body\s*\{[^}]*\}/);
  assert.ok(layerHeadBlock && !/background(?:-color)?\s*:\s*(?!transparent\b)/.test(layerHeadBlock[0]),
    ".pult-layer__head не должен получать собственную подложку");
  assert.ok(layerBodyBlock && !/background(?:-color)?\s*:\s*(?!transparent\b)/.test(layerBodyBlock[0]),
    ".pult-layer__body не должен получать собственную подложку");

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
  assert.ok(/\.pult--sidebar-open \.pult-sidebar\s*\{[\s\S]*?z-index:\s*1100/.test(pultCss),
    "открытая библиотека должна быть выше тостов (z-index 1100)");
  assert.ok(/\.pult-sidebar-scrim\s*\{[\s\S]*?z-index:\s*1050/.test(pultCss),
    "скрим библиотеки должен быть выше тостов и ниже самой библиотеки (z-index 1050)");
});

test("B02 css: контейнер редактора группы в широком слое не выходит за тело слоя", () => {
  // У широкого тела слоя padding:0 (№24), поэтому отрицательный margin,
  // рассчитанный на padding 16px, выталкивал контейнер за границы тела и
  // обрезал заголовок/«Сохранить» (overflow:hidden). Для wide-режима
  // отступ обязан быть нулевым.
  const wideMargin = pultCss.split(".pult-layer__body--wide > .pult-group-edit__container--layer {")[1] || "";
  const marginValue = (wideMargin.split("}")[0] || "").trim();
  assert.ok(/^margin:\s*0;?$/.test(marginValue.replace(/\s+/g, " ").trim()),
    "wide-слой редактора: ожидался margin: 0, получено: " + marginValue);
  // Общий случай (тело с padding 16px) остаётся без «плавающих» отступов.
  assert.ok(/\.pult-layer__body > \.pult-group-edit__container--layer \{ margin: -16px; \}/.test(pultCss),
    "общее правило -16px для тела с padding 16px должно сохраниться");
  // Правило wide-тела слоя действительно снимает padding.
  assert.ok(/\.pult-main \.pult-layer__body\.pult-layer__body--wide \{[\s\S]*?padding:\s*0/.test(pultCss),
    "широкое тело слоя должно иметь padding: 0");
});

test("№13 css: ширина летающих панелей — 912px (760 × 1.2)", () => {
  // Ширина объявлена токеном на html[data-layout="console"] и равна
  // консольному модальному эталону 760px, увеличенному на 1/5.
  assert.ok(/--pult-layer-width:\s*912px/.test(pultCss),
    "нет токена --pult-layer-width: 912px (№13: 760 × 1.2)");
  // Тело и футер слоя ограничены этой шириной — панели читаются как
  // «плавающие», а не тянутся через всю рабочую область.
  assert.ok(
    /\.pult-layer__body,\s*\r?\n\s*\.pult-layer__actions\s*\{[\s\S]*?max-width:\s*var\(--pult-layer-width,\s*912px\)/.test(pultCss),
    "контент летающих панелей (.pult-layer__body/__actions) не ограничен --pult-layer-width (№13)");
  // Шапка слоя НЕ ограничена: кнопка закрытия остаётся у правого края
  // рабочей области (фон и шапка — на всю область #pult-main).
  const headBlock = pultCss.match(/\.pult-layer__head\s*\{[^}]*\}/);
  assert.ok(headBlock, "нет базового правила .pult-layer__head");
  assert.ok(!/max-width/.test(headBlock[0]),
    "шапка слоя не должна ограничиваться по ширине (№13)");
  // Адаптив не сломан: media-бреки «Пульта» на месте, ограничение ширины
  // не создаёт горизонтального скролла (max-width ≤ ширины области).
  [900, 760, 600, 420].forEach(function (width) {
    assert.ok(pultCss.includes("@media (max-width: " + width + "px)"),
      "нет media-блока " + width + "px");
  });
  // Модальные ширины консоли не тронуты (фолбэки остаются прежними).
  assert.ok(/\.modal__panel--wide\s*\{[\s\S]*?width:\s*min\(94vw,\s*760px\)/.test(pultCss),
    "модальная ширина .modal__panel--wide изменена — фолбэк сломан");
  // 3.18.10: плавающие панели «Пульта» стали на 30% шире (фактические
  // 560px → 728px), но эквалайзер сохраняет прежние 560px.
  assert.ok(
    /html\[data-layout="console"\] \.pult-modal__panel--wide \{\s*width:\s*min\(94vw,\s*728px\)/.test(pultCss),
    "3.18.10: ширина плавающих панелей «Пульта» не увеличена на 30% (560 → 728)"
  );
  assert.ok(
    /html\[data-layout="console"\]\s+#pult-panel-modal\[data-pult-panel="equalizer"\]\s+\.modal__panel\s*\{\s*width:\s*min\(92vw,\s*560px\)/.test(pultCss),
    "3.18.10: эквалайзер должен сохранить прежнюю ширину 560px"
  );
  // Панель помечается атрибутом (иначе CSS не знает, что открыт эквалайзер).
  assert.ok(pultIndexJs.includes('dataset.pultPanel = kind'),
    "pult/index.js не помечает открытую плавающую панель атрибутом data-pult-panel");
});

test("B11 css: «Записи эфира» в «Пульте» — плоские углы, «Карточки» не тронуты", () => {
  const playerCss = read("css/player.css");
  const componentsCss = read("css/components.css");

  // Модалка-фолбэк записей: радиус приходит токеном panels.css (T09 требует
  // не задавать border-radius у .modal__panel в console.css напрямую).
  assert.ok(
    /html\[data-layout="console"\]\s+#pult-panel-modal\s*\{[^}]*--sheet-radius:\s*2px/.test(pultCss),
    "B11: у #pult-panel-modal нет --sheet-radius: 2px — панель записей снова круглая"
  );
  assert.ok(
    !/html\[data-layout="console"\]\s+#pult-panel-modal\s+\.modal__panel\s*\{[^}]*border-radius/.test(pultCss),
    "B11: радиус панели задан напрямую — T09 требует токен --sheet-radius"
  );
  // Дочерние поверхности встроенной панели записей: карточка записи и пустое
  // состояние идут углами 2px, как остальные элементы «Пульта».
  assert.ok(
    /\.pult-embedded-panel \.record-card[^{}]*\{[^}]*border-radius:\s*2px/.test(pultCss),
    "B11: .record-card в «Пульте» не получил радиус 2px"
  );
  assert.ok(
    /\.pult-embedded-panel \.empty-state[^{}]*\{[^}]*border-radius:\s*2px/.test(pultCss),
    "B11: .empty-state в «Пульте» не получил радиус 2px"
  );
  // «Карточки»: базовые радиусы не меняются, новые правила ограничены console.
  assert.ok(/\.record-card\s*\{[^}]*border-radius:\s*12px/.test(playerCss),
    "B11: базовый .record-card в «Карточках» изменён");
  assert.ok(/\.empty-state\s*\{[^}]*border-radius:\s*14px/.test(componentsCss),
    "B11: базовый .empty-state в «Карточках» изменён");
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
  loadPultController();
  MR.pult.dispose();
  MR.pult.init();
  return MR.pult;
}

test("B03 поведение: openPanel строит слой, mount получает body/actions, closePanel зовёт onClose", () => {
  const pult = bootLayerUI();
  assert.strictEqual(store.state.ui.layout, "console", "«Пульт» должен быть активен");
  assert.strictEqual(pult.panels.isOpen("x"), false);

  let mountBody = null;
  let mountActions = null;
  let mountCalls = 0;
  let closeCalls = 0;

  const opened = pult.panels.open({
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
  assert.strictEqual(pult.panels.isOpen("x"), true);
  assert.strictEqual(pult.panels.isOpen(), true);
  assert.strictEqual(pult.panels.isOpen("y"), false);

  const layer = envC.main.querySelector("#pult-panel-layer");
  assert.ok(layer, "слой #pult-panel-layer не создан");
  assert.strictEqual(layer.hidden, false);
  assert.strictEqual(envC.main.classList.contains("pult-main--layered"), true);

  // Повторное открытие с тем же id — переиспользование, без mount.
  pult.panels.open({ id: "x", title: "Тест", mount: function () { mountCalls += 1; } });
  assert.strictEqual(mountCalls, 1, "повторный openPanel не должен звать mount");

  // Закрытие: onClose вызван, слой скрыт, класс снят, фокус вернулся.
  assert.strictEqual(pult.panels.close(), true);
  assert.strictEqual(closeCalls, 1);
  assert.strictEqual(layer.hidden, true);
  assert.strictEqual(envC.main.classList.contains("pult-main--layered"), false);
  assert.strictEqual(pult.panels.isOpen("x"), false);
  assert.strictEqual(pult.panels.close(), false, "повторное закрытие — false");

  // Тело слоя очищено, чтобы следующий mount начинал с пустого body.
  assert.strictEqual(mountBody.children.length, 0);
});

test("B14 контракт: #pult-info открывает плавающую модалку, как эквалайзер/записи", () => {
  // B14: info — такая же запись общего реестра panels, как equalizer/recordings,
  // а не отдельный контентный слой. Клик #pult-info → ctx.actions.openPanel("info")
  // → openPanelNow → openPanelModal("info") → #pult-panel-modal.
  assert.ok(pultIndexJs.includes('info: { node: "#info-card"'),
    "в реестре panels нет записи info → #info-card");
  assert.ok(pultIndexJs.includes('title: "Источники и сеть"'),
    "у info нет заголовка для шапки модалки");
  assert.ok(pultIndexJs.includes('subtitle: "Как приложение выбрало текущий поток"'),
    "у info нет подзаголовка для шапки модалки");
  // Окно поиска расширено: в openPanelNow добавлена ветка страницы «Записи»
  // (scope "recordings"), но общий путь info/эквалайзера — по-прежнему
  // openPanelModal(kind).
  assert.ok(/function openPanelNow[\s\S]{0,700}openPanelModal\(kind\)/.test(pultIndexJs),
    "openPanelNow не ведёт info в общий openPanelModal");
  assert.ok(!pultIndexJs.includes("openInfoLayer"),
    "остался отдельный контентный слой info (openInfoLayer)");

  // Общий путь модалки: domHost, класс pult-embedded-panel, MR.modal (Esc/фокус).
  assert.ok(pultIndexJs.includes('MR.domHost.mount({ id: "panel-" + kind'),
    "info не переносится общим domHost-путём модалки");
  assert.ok(pultIndexJs.includes("className: \"pult-embedded-panel\""),
    "нет класса pult-embedded-panel при переносе в модалку");
  assert.ok(pultIndexJs.includes("MR.modal.open(panelModal, { onClose: restorePanel })"),
    "модалка info не открывается через MR.modal (нет Esc/focus trap)");
  assert.ok(pultIndexJs.includes("MR.modal.isOpen(panelModal)"),
    "нет защиты от повторного открытия модалки");
  assert.ok(index.includes('id="pult-panel-modal"'),
    "в index.html нет общего контейнера #pult-panel-modal");
});

test("B14 контракт: #info-card один, переносится и возвращается через domHost", () => {
  // Один общий узел в разметке: перенос не клонирует и не теряет обработчики.
  const matches = index.match(/<section[^>]*id="info-card"[^>]*>/g) || [];
  assert.strictEqual(matches.length, 1, "узел #info-card должен быть один");
  assert.ok(matches[0].includes('class="card'),
    "класс .card у #info-card снят — он нужен «Карточкам»");

  // Один слот domHost на модалку: mount/unmount, возврат на место и фокус.
  const domHost = read("js/ui/shared/dom-host.js");
  ["domhost:", "insertHome", "restoreFocus", "createComment"].forEach(function (needle) {
    assert.ok(domHost.includes(needle), "domHost: нет " + needle);
  });
  assert.ok(pultIndexJs.includes("MR.domHost.unmount(handle.id)"),
    "закрытие модалки не возвращает узел через domHost");
});

test("B14 контракт: категория/группа закрывают модалку info, perf-режима в «Пульте» нет", () => {
  assert.ok(/function applyCategory\(category\) \{[\s\S]{0,160}closePanelModal\(\)/.test(pultIndexJs),
    "переход в категорию не закрывает модалку info");
  assert.ok(/function applyGroup\(groupId\) \{[\s\S]{0,160}closePanelModal\(\)/.test(pultIndexJs),
    "переход в группу не закрывает модалку info");
  assert.ok(!/perfMode|pult--perf/.test(pultIndexJs),
    "в «Пульте» остались ветки минималистичного режима");
  // dispose/deactivate идут через closePultModals → closePanelModal → restorePanel.
  assert.ok(/function closePanelModal\(\)[\s\S]{0,200}MR\.modal\.close\(panelModal/.test(pultIndexJs),
    "нет общего закрытия модалки панели");
});

/* --------------------------------------------------------------------------
   A1/A2: действие «о станции» на иконке станции и тайм-машина в полосе
   -------------------------------------------------------------------------- */

test("A1: #pult-info перенесён на иконку станции в плеере, в статусе его нет", () => {
  const playerStart = index.indexOf('id="pult-player"');
  const playerEnd = index.indexOf("</footer>", playerStart);
  assert.ok(playerStart !== -1 && playerEnd > playerStart, "не найден блок #pult-player");
  const player = index.slice(playerStart, playerEnd);

  assert.ok(player.includes('id="pult-info"'),
    "в плеере «Пульта» нет #pult-info");
  assert.ok(/<button[^>]*class="pult-player__cover"[^>]*id="pult-info"/.test(player) ||
    /<button[^>]*id="pult-info"[^>]*class="pult-player__cover"/.test(player),
    "#pult-info должен быть кнопкой .pult-player__cover");
  const tag = (player.match(/<button[^>]*id="pult-info"[^>]*>/) || [""])[0];
  assert.ok(tag, "не найден тег #pult-info");
  assert.ok(tag.includes('type="button"'), "у #pult-info нет type=\"button\"");
  assert.ok(tag.includes('aria-label="Источники и сеть"'), "у #pult-info нет aria-label");
  assert.ok(tag.includes('title="Источники и сеть"'), "у #pult-info нет title");
  assert.ok(!tag.includes("aria-hidden"), "фокусируемая кнопка не должна быть aria-hidden");

  const statusStart = index.indexOf('id="pult-status"');
  const statusEnd = index.indexOf("</footer>", statusStart);
  assert.ok(statusStart !== -1 && statusEnd > statusStart, "не найден блок #pult-status");
  assert.ok(index.slice(statusStart, statusEnd).indexOf('id="pult-info"') === -1,
    "#pult-info остался в строке состояния (действие должно быть перенесено)");
  assert.strictEqual(index.split('id="pult-info"').length - 1, 1,
    "id=\"pult-info\" встречается больше одного раза");

  // Обработчик остался один и ведёт в панель «Источники и сеть».
  assert.ok(playerJs.includes('dom.$("#pult-info", ctx.root)'),
    "плеер «Пульта» не ищет #pult-info");
  assert.ok(playerJs.includes('ctx.actions.openPanel("info")'),
    "клик по иконке станции не открывает панель info");

  // Кнопка-обложка: вид не изменился, но курсор и сброс кнопочных стилей есть.
  const cover = pultCss.match(/\.pult-player__cover \{[\s\S]*?\n\}/);
  assert.ok(cover, "нет правила .pult-player__cover");
  assert.ok(/cursor:\s*pointer/.test(cover[0]), "у иконки станции нет cursor: pointer");
  assert.ok(/padding:\s*0/.test(cover[0]), "кнопка-обложка не сбросила padding");
});

test("A2: инструменты тайм-машины «Пульта» — свои id, статичная разметка, без дублей", () => {
  const waveStart = index.indexOf('id="pult-wave-wrap"');
  const waveEnd = index.indexOf("</footer>", waveStart);
  assert.ok(waveStart !== -1 && waveEnd > waveStart, "не найдена полоса #pult-wave-wrap");
  const wave = index.slice(waveStart, waveEnd);

  const ids = [
    "pult-timemachine",
    "pult-timemachine-live",
    "pult-timemachine-lag",
    "pult-timemachine-export",
    "pult-timemachine-clip",
    "pult-timemachine-clip-layer",
    "pult-timemachine-clip-range",
    "pult-timemachine-clip-start",
    "pult-timemachine-clip-end",
    "pult-timemachine-clip-label",
  ];
  ids.forEach(function (id) {
    assert.ok(wave.includes('id="' + id + '"'), "в полосе «Пульта» нет #" + id);
    assert.strictEqual(index.split('id="' + id + '"').length - 1, 1,
      "id=\"" + id + "\" встречается больше одного раза");
  });

  // Один модуль логики: поверхности «Карточек» и «Пульта» в ui/timemachine.js.
  const tmUi = read("js/ui/timemachine.js");
  ids.forEach(function (id) {
    assert.ok(tmUi.includes('"#' + id + '"'),
      "ui/timemachine.js не знает поверхность #" + id);
  });
  assert.ok(tmUi.includes('"#timemachine"'), "ui/timemachine.js потерял поверхность «Карточек»");
  assert.ok(tmUi.includes("MR.timemachine.exportClip"), "экспорт WAV идёт не через сервис");
  assert.ok(tmUi.includes("store.on(\"timemachine\", render)"),
    "бейдж/состояние обновляются не по событию timemachine");
  assert.ok(tmUi.indexOf("requestAnimationFrame") === -1,
    "ui/timemachine.js завёл собственный rAF");
  assert.ok(tmUi.indexOf("AudioContext") === -1,
    "ui/timemachine.js создаёт второй AudioContext");
  assert.ok(read("js/ui/pult/player.js").indexOf("requestAnimationFrame") === -1,
    "плеер «Пульта» завёл второй rAF для полосы");
  assert.ok(/isEnabled\(\)/.test(tmUi) && tmUi.includes("compatMode"),
    "нет гейтов bufferEnabled/compat у поверхностей");

  // Кнопки «Пульта» используют общие команды (одна логика экспорта/фрагмента).
  const exportTag = (wave.match(/<button[^>]*id="pult-timemachine-export"[^>]*>/) || [""])[0];
  const clipTag = (wave.match(/<button[^>]*id="pult-timemachine-clip"[^>]*>/) || [""])[0];
  assert.ok(exportTag.includes('data-command="timemachine:export"'),
    "«WAV» «Пульта» не использует общую команду timemachine:export");
  assert.ok(clipTag.includes('data-command="timemachine:clip"'),
    "«Фрагмент» «Пульта» не использует общую команду timemachine:clip");
  assert.ok(exportTag.includes('type="button"') && clipTag.includes('type="button"'),
    "кнопки инструментов «Пульта» без type=\"button\"");
  assert.ok(wave.includes('data-pult-icon="export"') && wave.includes('data-pult-icon="scissors"'),
    "иконки инструментов идут не через MR.pultIcons");

  // CSS: полоса скрыта вне фокуса, светлая пара обязательна, лимит строк держит тест.
  assert.ok(pultCss.includes(".pult-wave__tm {"), "нет базового правила .pult-wave__tm");
  assert.ok(/\.pult-player__wave\.is-focused \.pult-wave__tm \{[^}]*visibility:\s*visible/.test(pultCss),
    "полоса инструментов не открывается фокус-режимом");
  assert.ok(pultCss.includes('html[data-theme="light"][data-layout="console"] .pult-wave__tm-btn'),
    "нет светлой пары для инструментов «Пульта»");
});

test("A2: capabilities обеих компоновок включают тайм-машину (11 ключей не тронуты)", () => {
  const consoleJs = read("js/ui/layouts/console.js");
  const cardsJs = read("js/ui/layouts/cards.js");
  assert.ok(/timeMachine:\s*true/.test(consoleJs),
    "console.capabilities().timeMachine должен стать true");
  assert.ok(/timeMachine:\s*true/.test(cardsJs),
    "cards.capabilities().timeMachine должен остаться true");
  const keys = ["backgroundVisualizer", "fullscreenVisualizer", "streamWave", "rowReorder",
    "timeMachine", "voiceSearch", "panelHost", "inlineHealthProgress", "perfMode"];
  keys.forEach(function (key) {
    assert.ok(consoleJs.includes(key + ":"), "console.capabilities потерял " + key);
  });
  assert.ok(consoleJs.includes('settingsSurface: "console"'));
  assert.ok(consoleJs.includes('iconSet: "svg"'));
});

test("№4 поведение: слой без кнопки-крестика, «Назад» и Esc закрывают", () => {
  const pult = bootLayerUI();

  let closeCalls = 0;
  pult.panels.open({
    id: "x",
    title: "Тест",
    mount: function () {},
    onClose: function () { closeCalls += 1; },
  });
  assert.strictEqual(pult.panels.isOpen("x"), true);

  const layers = envC.main.querySelectorAll("#pult-panel-layer");
  assert.ok(layers.length > 0, "слой не создан");
  const layer = layers[layers.length - 1];

  // №4: крестика в шапке контентного слоя нет — ни .pult-layer__close,
  // ни иконки close, ни aria-label «Закрыть панель».
  assert.strictEqual(layer.querySelectorAll(".pult-layer__close").length, 0,
    "в шапке слоя не должно быть крестика .pult-layer__close");
  const closeByLabel = layer.querySelectorAll("[aria-label=\"Закрыть панель\"]");
  assert.strictEqual(closeByLabel.length, 0, "не должно быть кнопки «Закрыть панель»");

  // «Назад» присутствует и закрывает слой.
  const back = layer.querySelector(".pult-layer__back");
  assert.ok(back, "нет кнопки «Назад» в шапке слоя");
  fire(back, "click", makeEvent("click", back));
  assert.strictEqual(closeCalls, 1, "клик «Назад» не вызвал onClose");
  assert.strictEqual(pult.panels.isOpen("x"), false, "«Назад» не закрыл слой");
  assert.strictEqual(layer.hidden, true, "слой должен быть скрыт после «Назад»");

  // Esc по-прежнему закрывает открытый слой (документ-обработчик).
  pult.panels.open({
    id: "y",
    title: "Тест 2",
    mount: function () {},
    onClose: function () { closeCalls += 1; },
  });
  assert.strictEqual(pult.panels.isOpen("y"), true);
  const doc = envC.doc;
  fireDoc(doc, "keydown", { key: "Escape", preventDefault() {} });
  assert.strictEqual(pult.panels.isOpen("y"), false, "Esc не закрыл слой");
  assert.strictEqual(closeCalls, 2, "Esc не вызвал onClose");

  // Повторное открытие строит слой без крестика снова.
  pult.panels.open({ id: "z", title: "Тест 3", mount: function () {} });
  const layer2 = envC.main.querySelectorAll("#pult-panel-layer");
  const last2 = layer2[layer2.length - 1];
  assert.strictEqual(last2.querySelectorAll(".pult-layer__close").length, 0,
    "повторное открытие: крестик вернулся");
  pult.panels.close();
});

/* --------------------------------------------------------------------------
   8.5. Статистика в контентном слое «Пульта» (B05)
   -------------------------------------------------------------------------- */

const statsJs = read("js/ui/stats.js");

test("B21/B05 контракт: статистика — состояние навигации, слой строит «Пульт»", () => {
  [
    "function openStatsPanel",
    'route("openView", "stats")',
    "function mountPanel",
    "function unmountPanel",
    "function refreshPanel",
    "pult-embedded-panel",
    'route("isPanelOpen", "stats")',
    "renderHeatmap(true)",
  ].forEach(function (needle) {
    assert.ok(statsJs.includes(needle), "stats.js: нет " + needle);
  });
  // Маршрутизация команды: «Пульт» → состояние навигации, «Карточки» → модалка.
  assert.ok(/function open\(\)[\s\S]{0,200}openStatsPanel\(\)/.test(statsJs),
    "open() не маршрутизирует в слой статистики");
  assert.ok(/MR\.modal\.open\("#modal-stats",\s*\{\s*onClose:\s*hideHeatTooltip\s*\}\)/.test(statsJs),
    "фолбэк-модалка потеряна (или не скрывает hover-подсказку карты при закрытии)");
  assert.ok(statsJs.includes("mountStatsPanel") || statsJs.includes("pultPanelApi"),
    "stats.js не проверяет доступность панельного хоста");
  // Гейт тепловой карты учитывает открытый слой (не только модалку).
  assert.ok(statsJs.includes('route("isPanelOpen", "stats")'), "renderHeatmap не знает о слое");
  // Подсветка активной вкладки библиотеки: универсальный механизм в Pult.panels
  // (T11: updateOpenPanelHighlight перенесён из контроллера в panels.js).
  assert.ok(pultPanelsJs.includes("function updateOpenPanelHighlight"), "нет подсветки data-pult-open");
  assert.ok(pultPanelsJs.includes('[data-pult-open]'), "подсветка не ищет кнопки библиотеки");
  assert.ok(/updateOpenPanelHighlight\((?:true|false)\)/.test(pultPanelsJs), "слой не обновляет подсветку");
  // B07/B21: статистика в «Пульте» — на всю ширину контентного слоя. Слой
  // строит контроллер «Пульта» (scope "stats") с флагом wide.
  assert.ok(pultIndexJs.includes("wide: true"),
    "pult/index.js не просит полноширинный слой статистики (B07)");
  assert.ok(pultPanelsJs.includes("pult-panel-layer--wide"),
    "panels.js не вешает модификатор полноширинного слоя (B07)");
  assert.ok(/\.pult-panel-layer--wide\s+\.pult-layer__body,[\s\S]{0,220}?max-width:\s*none/.test(pultCss),
    "CSS не снимает ограничение ширины у полноширинного слоя (B07)");
  // Кнопка статистики в библиотеке ведёт в слой (id совпадает со значением
  // data-pult-open — универсальный механизм B05).
  assert.ok(index.includes('data-pult-open="stats"'), "в библиотеке нет кнопки stats");
  assert.ok(/case "stats": return openStatsPage\(\)/.test(pultIndexJs),
    "openView(stats) не ведёт в состояние навигации");
  assert.ok(pultIndexJs.includes('MR.commands.run("stats:open")'),
    "фолбэк клика по статистике не идёт через шину");
});

test("B21 контракт: «Записи» — страница «Пульта» с «Назад», а не плавающая панель", () => {
  // Состояние навигации: recordings — такая же страница, как settings/stats,
  // но с кнопкой «Назад» (у stats/settings её нет).
  assert.ok(/const PAGE_SCOPES = \["settings", "stats", "recordings"\]/.test(pultIndexJs),
    "recordings не добавлен в PAGE_SCOPES");
  assert.ok(/function pageLayerOpen\(\)[\s\S]{0,200}PAGE_SCOPES\.some/.test(pultIndexJs),
    "pageLayerOpen не учитывает все страницы (recordings)");
  assert.ok(/function openRecordingsLayer\(\)/.test(pultIndexJs),
    "нет слоя страницы записей (openRecordingsLayer)");
  assert.ok(/function openRecordingsPage\(\)/.test(pultIndexJs),
    "нет точки входа страницы записей (openRecordingsPage)");
  assert.ok(/case "recordings":[\s\S]{0,220}openRecordingsPage\(\)/.test(pultIndexJs),
    "openView(recordings) не ведёт в состояние навигации");
  assert.ok(/id: "recordings",[\s\S]{0,600}closable: true/.test(pultIndexJs),
    "у страницы записей нет кнопки «Назад» (closable: true)");
  assert.ok(/id: "panel-recordings",[\s\S]{0,160}className: "pult-embedded-panel pult-recordings-panel"/.test(pultIndexJs),
    "контент #panel-recordings не монтируется в слой через domHost");
  assert.ok(/onClose: function \(\) \{[\s\S]{0,160}unmount\("panel-recordings"\)/.test(pultIndexJs),
    "при закрытии страницы узел не возвращается на место");
  assert.ok(/current\.scope === "recordings"\) label = "Записи"/.test(pultIndexJs),
    "заголовок #pult-heading не знает про «Записи»");
  assert.ok(pultIndexJs.includes('if (kind === "recordings")'),
    "openPanelNow не маршрутизирует записи в страницу");
  // Вкладка «Карточек» не меняется: команда по-прежнему идёт через маршрут
  // компоновок (общий модуль не знает названий компоновок).
  assert.ok(read("js/ui/views.js").includes('MR.layouts.route("openView", view)'),
    "views.js больше не маршрутизирует view:* через активную компоновку");
  assert.ok(index.includes('data-pult-open="recordings"'),
    "в библиотеке «Пульта» нет пункта «Записи»");

  // CSS страницы — в components.css (T08: console.css < 3950 строк и T09
  // считает только его префиксные правила), светлая пара — токеном.
  const components = read("css/components.css");
  const panelBlock = components.match(
    /html\[data-layout="console"\] \.pult-layer__body \.pult-recordings-panel\s*\{[^}]*\}/);
  assert.ok(panelBlock, "нет layout-правила страницы записей в components.css");
  assert.ok(/background:\s*var\(--pult-main\)\s*!important/.test(panelBlock[0]),
    "страница записей не получает вторую заливку --pult-main, как таблица/настройки");
  assert.ok(!pultCss.includes("pult-recordings-panel"),
    "правила страницы записей попали в console.css (бюджет T08)");

  // 3.20.23: панель записей — во всю высоту тела слоя. Тело слоя у страниц
  // БЛОЧНОЕ (.pult-panel-layer--wide без .pult-layer--wide не даёт
  // display:flex, в отличие от редактора группы), поэтому растяжение даёт
  // min-height: 100%, а не flex. Нулевой min-height широкого правила
  // обнулял его — под коротким списком оставалась полоса без заливки.
  const widePanelBlock = components.match(
    /html\[data-layout="console"\] \.pult-layer__body--wide \.pult-embedded-panel\.pult-recordings-panel\s*\{[^}]*\}/);
  assert.ok(widePanelBlock, "нет wide-правила страницы записей в components.css");
  assert.ok(/min-height:\s*100%/.test(widePanelBlock[0]),
    "панель записей не растягивается на всю высоту тела слоя (min-height: 100%)");
  assert.ok(!/min-height:\s*0/.test(widePanelBlock[0]),
    "wide-правило записей снова обнуляет min-height — под панелью будет полоса без заливки");
  assert.ok(/min-height:\s*100%/.test(panelBlock[0]),
    "базовое правило страницы записей потеряло растяжение по высоте");

  // Прокрутка одна — у тела слоя; у списка записей нет вложенного max-height.
  assert.ok(/\.pult-layer__body\s*\{[^}]*?overflow-y:\s*auto/.test(pultCss),
    "прокрутка ушла из тела контентного слоя");
  const listBlock = components.match(
    /html\[data-layout="console"\] \.pult-layer__body \.pult-recordings-panel \.recordings-list\s*\{[^}]*\}/);
  assert.ok(listBlock, "нет правила списка записей в слое");
  assert.ok(/max-height:\s*none/.test(listBlock[0]) && /overflow:\s*visible/.test(listBlock[0]),
    "у списка записей в слое остался вложенный скролл");

  // Все правила страницы записей заскоплены на «Пульт» и тело слоя, иначе
  // правка задела бы вкладку «Карточки».
  const strippedComponents = components.replace(/\/\*[\s\S]*?\*\//g, "");
  const recordingsSelectors = Array.from(
    strippedComponents.matchAll(/([^{}]*?pult-recordings-panel[^{}]*?)\{/g),
    (match) => match[1].trim());
  // 7 = четыре правила страницы (панель, wide-панель, скрытый заголовок,
  // список) + три правила выравнивания строки действий («Занято» слева,
  // счётчик и «Очистить всё» справа).
  assert.strictEqual(recordingsSelectors.length, 7,
    "ожидалось 7 правил страницы записей, найдено " + recordingsSelectors.length);
  recordingsSelectors.forEach((selector) => {
    assert.ok(selector.includes('html[data-layout="console"]') &&
      selector.includes(".pult-layer__body"),
      "правило страницы записей не заскоплено на «Пульт»/тело слоя: " + selector);
  });

  // Другие страницы слоя не тронуты: общий T09-запрет растяжения и
  // собственное растяжение статистики/редактора группы на месте.
  assert.ok(/html\[data-layout="console"\] \.pult-embedded-panel\.view-panel\s*\{[^}]*flex:\s*0 0 auto/.test(pultCss),
    "общее правило .pult-embedded-panel.view-panel изменено — чужие страницы слоя могут растянуться");
  assert.ok(/\.pult-layer__body--wide \.pult-group-edit__container--layer\s*\{[^}]*min-height:\s*0/.test(pultCss),
    "растяжение редактора группы в слое изменено");
  assert.ok(/html\[data-layout="console"\] \.pult-layer__body \.stats-panel\s*\{[^}]*min-height:\s*100%/.test(pultCss),
    "растяжение статистики в слое изменено");
});

/* --- Поведение (B05): свой env со статистикой + перезагрузка модулей --- */

const envD = (function () {
  const pultRoot = new FakeNode("div");
  pultRoot.setAttribute("id", "pult-root");
  const topbar = new FakeNode("header");
  topbar.setAttribute("id", "pult-topbar");
  pultRoot.appendChild(topbar);
  const sidebar = new FakeNode("aside");
  sidebar.setAttribute("id", "pult-sidebar");
  pultRoot.appendChild(sidebar);
  // Кнопки библиотеки: статистика и настройки (data-pult-open).
  ["stats", "settings", "equalizer", "recordings"].forEach(function (kind) {
    const button = new FakeNode("button");
    button.setAttribute("type", "button");
    button.setAttribute("data-pult-open", kind);
    sidebar.appendChild(button);
  });
  const main = new FakeNode("main");
  main.setAttribute("id", "pult-main");
  pultRoot.appendChild(main);
  const head = new FakeNode("div");
  head.setAttribute("id", "pult-main-head");
  main.appendChild(head);
  const tablewrap = new FakeNode("div");
  tablewrap.setAttribute("id", "pult-tablewrap");
  main.appendChild(tablewrap);
  const player = new FakeNode("footer");
  player.setAttribute("id", "pult-player");
  pultRoot.appendChild(player);
  const status = new FakeNode("footer");
  status.setAttribute("id", "pult-status");
  pultRoot.appendChild(status);
  const search = new FakeNode("input");
  search.setAttribute("id", "pult-search");
  head.appendChild(search);

  // Модалка статистики «Карточек» (жила вне #pult-root): тело .stats-panel.
  const modalStats = new FakeNode("div");
  modalStats.setAttribute("id", "modal-stats");
  const statsPanel = new FakeNode("div");
  statsPanel.classList.add("modal__body");
  statsPanel.classList.add("stats-panel");
  modalStats.appendChild(statsPanel);
  const cardsHome = new FakeNode("div");
  cardsHome.appendChild(modalStats);

  function node(tag, id, parent) {
    const el = new FakeNode(tag);
    if (id) el.setAttribute("id", id);
    if (parent) parent.appendChild(el);
    return el;
  }

  const statsTotal = node("p", "stats-total", statsPanel);
  const statsStations = node("ul", "stats-stations", statsPanel);
  const statsGenres = node("ul", "stats-genres", statsPanel);
  const statsEmpty = node("p", "stats-empty", statsPanel);
  node("section", "stats-heatmap", statsPanel);
  node("p", "stats-heatmap-title", statsPanel);
  node("div", "stats-heat-canvas-wrap", statsPanel);
  node("canvas", "stats-heat-canvas", statsPanel);
  node("p", "stats-heatmap-empty", statsPanel);
  node("ul", "stats-heatmap-legend", statsPanel);
  node("div", "stats-heatmap-detail", statsPanel);
  node("section", "stats-summary", statsPanel);
  node("ul", "stats-summary-metrics", statsPanel);
  node("p", "stats-summary-compare", statsPanel);
  node("p", "stats-summary-coverage", statsPanel);
  node("ul", "stats-summary-genres", statsPanel);
  node("p", "stats-summary-genres-empty", statsPanel);
  node("ul", "stats-summary-stations", statsPanel);
  node("p", "stats-summary-stations-empty", statsPanel);
  ["7", "30", "all"].forEach(function (period) {
    const button = node("button", "stats-period-" + period, statsPanel);
    button.setAttribute("type", "button");
    button.setAttribute("aria-pressed", period === "7" ? "true" : "false");
  });

  const doc = buildFakeDocument([pultRoot, cardsHome]);
  return {
    doc: doc,
    pultRoot: pultRoot,
    sidebar: sidebar,
    main: main,
    modalStats: modalStats,
    statsPanel: statsPanel,
    cardsHome: cardsHome,
    statsTotal: statsTotal,
    statsButton: sidebar.querySelector('[data-pult-open="stats"]'),
    settingsButton: sidebar.querySelector('[data-pult-open="settings"]'),
  };
})();

function bootStatsLayerUI() {
  global.document = envD.doc;

  // B21: «Настройки»/«Статистика» — состояния навигации, поэтому каждый
  // поведенческий прогон начинается с чистой категории (иначе _reset
  // сохранит scope предыдущего теста в ui.nav.console).
  if (store && typeof store.setNav === "function") store.setNav({ scope: "all", groupId: null });

  // Чистим следы прошлых прогонов: узел статистики возвращается в модалку,
  // подсветка вкладок снимается (перезагрузка модуля оставляет старый слой).
  if (envD.statsPanel.parentNode !== envD.modalStats) {
    if (envD.statsPanel.parentNode) {
      envD.statsPanel.parentNode.removeChild(envD.statsPanel);
    }
    envD.modalStats.appendChild(envD.statsPanel);
    envD.statsPanel.classList.remove("pult-embedded-panel");
  }
  const openButtons = envD.sidebar.querySelectorAll("[data-pult-open]");
  Array.prototype.forEach.call(openButtons, function (button) {
    button.classList.remove("is-active");
    button.removeAttribute("aria-current");
  });

  // Стабы общих зависимостей ui/stats.js (модалки поверх слоя — штатно).
  const statsModalState = { open: false };
  MR.modal = {
    open: function (target) {
      if (target === "#modal-stats" || (target && target.getAttribute &&
          target.getAttribute("id") === "modal-stats")) statsModalState.open = true;
    },
    close: function () { statsModalState.open = false; },
    isOpen: function (target) {
      if (target === "#modal-stats" || (target && target.getAttribute &&
          target.getAttribute("id") === "modal-stats")) return statsModalState.open;
      return false;
    },
    confirm: function () { return Promise.resolve(true); },
    hasOpen: function () { return false; },
  };
  MR.statsHeat = {
    init: function () {},
    dispose: function () {},
    render: function () {},
    hitTest: function () { return null; },
  };

  // Сервис статистики (данные без DOM) — один раз на файл.
  if (!MR.stats) require(path.join(root, "js/services/stats.js"));
  if (MR.stats && !MR.stats.__b05init) {
    MR.stats.init();
    MR.stats.__b05init = true;
  }

  // T13: stats.js выбирает слой через активный адаптер MR.layouts.
  // Сбрасываем прежний реестр (снимает подписку на store) и грузим заново.
  if (MR.layouts && typeof MR.layouts._reset === "function") MR.layouts._reset();
  ["js/ui/layouts/manager.js", "js/ui/layouts/cards.js", "js/ui/layouts/console.js"]
    .forEach(function (file) {
      delete require.cache[require.resolve(path.join(root, file))];
      require(path.join(root, file));
    });

  // Перезагружаем контроллер «Пульта» на новом env, затем ui/stats.js.
  delete require.cache[require.resolve(path.join(root, "js/ui/stats.js"))];
  loadPultController();
  require(path.join(root, "js/ui/stats.js"));
  MR.pult.dispose();
  MR.pult.init();
  MR.layouts.init();
  MR.statsUI.init();
  // T13-шов теста: последующие boot'ы перезагружают pult/index.js, и реестр
  // уже считает console активным, поэтому не зовёт adapter.activate().
  // Возвращаем активацию контроллера, чтобы поздние тесты видели «Пульт».
  const layouts = MR.layouts;
  const baseApply = layouts.apply;
  layouts.apply = function () {
    baseApply();
    if (store.state.ui.layout === "console") {
      const adapter = layouts.active();
      if (adapter && adapter.id === "console" && typeof adapter.activate === "function") {
        adapter.activate();
      }
    }
  };
  // Последующие boot'ы (№19/№20/B04) не знают о реестре и зовут только
  // MR.pult.init(): без init() он снова идёт прежней веткой applyLayout(),
  // которая через apply() выше активирует контроллер.
  layouts.init = null;
  return { pult: MR.pult, statsUI: MR.statsUI, modalState: statsModalState };
}

test("B05 поведение: stats:open открывает слой, статистика живёт в основной панели", () => {
  const boot = bootStatsLayerUI();
  const pult = boot.pult;
  const statsUI = boot.statsUI;

  assert.strictEqual(store.state.ui.layout, "console", "«Пульт» должен быть активен");
  assert.strictEqual(envD.statsPanel.parentNode, envD.modalStats, "прэусловие: тело в модалке");
  assert.strictEqual(pult.panels.isOpen("stats"), false);
  assert.strictEqual(boot.modalState.open, false, "модалка статистики не должна открыться");

  // Копим 30 секунд прослушивания до открытия: render при открытии слоя
  // обязан показать свежие данные, а не «Пока нет данных».
  MR.stats.reset();
  store.setPlayback({ status: "playing", stationId: store.state.stations[0].id, isPlaying: true });
  const later = Date.now() + 30000;
  const realNow = Date.now;
  Date.now = function () { return later; };
  try {
    store.setPlayback({ status: "paused", isPlaying: false });
  } finally {
    Date.now = realNow;
  }

  statsUI.open();

  // Контентная панель поверх #pult-main: слой открыт, модалка — нет.
  assert.strictEqual(pult.panels.isOpen("stats"), true, "слой статистики не открыт");
  assert.strictEqual(boot.modalState.open, false, "модалка #modal-stats не должна открываться в «Пульте»");
  const layers = envD.main.querySelectorAll("#pult-panel-layer");
  assert.ok(layers.length > 0, "слой не создан в #pult-main");
  const layer = layers[layers.length - 1];
  assert.strictEqual(layer.hidden, false);
  assert.strictEqual(envD.main.classList.contains("pult-main--layered"), true);
  assert.strictEqual(layer.classList.contains("pult-panel-layer--wide"), true,
    "B07: слой статистики не получил полноширинный модификатор");

  // Тело статистики физически перенесено в слой (canvas переносится вместе
  // с контейнером — ResizeObserver продолжает наблюдать его).
  const layerBody = layer.querySelector("#pult-layer-body");
  assert.strictEqual(envD.statsPanel.parentNode, layerBody, ".stats-panel не перенесён в слой");
  assert.ok(envD.statsPanel.classList.contains("pult-embedded-panel"), "нет класса pult-embedded-panel");

  // Заголовок слоя.
  const title = layer.querySelector("#pult-layer-title");
  assert.strictEqual(title.textContent, "Статистика");

  // Подписки живые: render обновил данные при открытии (30 сек скопированы).
  assert.ok(envD.statsTotal.textContent.indexOf("Всего в эфире") !== -1,
    "render не показал накопленное время: " + envD.statsTotal.textContent);

  // Закрытие: узел возвращается в модалку, слой скрыт.
  pult.panels.close();
  assert.strictEqual(envD.statsPanel.parentNode, envD.modalStats, ".stats-panel не вернулся в #modal-stats");
  assert.strictEqual(envD.statsPanel.classList.contains("pult-embedded-panel"), false);
  assert.strictEqual(pult.panels.isOpen("stats"), false);
  assert.strictEqual(envD.main.classList.contains("pult-main--layered"), false);
  assert.strictEqual(layer.classList.contains("pult-panel-layer--wide"), false,
    "B07: полноширинный модификатор не снят при закрытии");
});

test("B05 поведение: активная вкладка библиотеки data-pult-open=\"stats\" подсвечивается", () => {
  const boot = bootStatsLayerUI();
  const pult = boot.pult;
  const statsUI = boot.statsUI;
  const statsButton = envD.statsButton;
  const settingsButton = envD.settingsButton;

  // До открытия ничего не подсвечено.
  assert.strictEqual(statsButton.classList.contains("is-active"), false);
  assert.strictEqual(statsButton.getAttribute("aria-current"), null);

  statsUI.open();

  // Открытый слой подсвечивает свою вкладку (как категории библиотеки).
  assert.strictEqual(pult.panels.isOpen("stats"), true);
  assert.strictEqual(statsButton.classList.contains("is-active"), true,
    "кнопка «Статистика» не подсвечена");
  assert.strictEqual(statsButton.getAttribute("aria-current"), "page");
  // Соседние вкладки не подсвечены.
  assert.strictEqual(settingsButton.classList.contains("is-active"), false);

  // Закрытие слоя снимает подсветку.
  pult.panels.close();
  assert.strictEqual(statsButton.classList.contains("is-active"), false,
    "подсветка не снята при закрытии");
  assert.strictEqual(statsButton.getAttribute("aria-current"), null);
});

test("B05 поведение: обновление данных при открытом слое (подписки days/stations)", () => {
  const boot = bootStatsLayerUI();
  const pult = boot.pult;
  const statsUI = boot.statsUI;

  MR.stats.reset();
  statsUI.open();
  assert.ok(pult.panels.isOpen("stats"), "слой должен быть открыт");

  const before = envD.statsTotal.textContent;
  // Копим 10 секунд прослушивания — сервис эмитит "stats", подписка
  // ui/stats.js перерисовывает панель прямо в слое (гейт теплокарты
  // учитывает открытый слой, не модалку).
  store.setPlayback({ status: "playing", stationId: store.state.stations[0].id, isPlaying: true });
  const later = Date.now() + 10000;
  const realNow = Date.now;
  Date.now = function () { return later; };
  try {
    store.setPlayback({ status: "paused", isPlaying: false });
  } finally {
    Date.now = realNow;
  }

  assert.notStrictEqual(envD.statsTotal.textContent, before,
    "подписка на событие stats не обновила панель в слое");
  assert.ok(envD.statsTotal.textContent.indexOf("10") !== -1 ||
    envD.statsTotal.textContent.indexOf("сек") !== -1 ||
    envD.statsTotal.textContent !== before,
    "итоговое время не отразилось");

  pult.panels.close();
});

test("B05 поведение: fallback — без MR.layouts статистика в модалке", () => {
  const boot = bootStatsLayerUI();
  const statsUI = boot.statsUI;

  // Убираем реестр представлений — остаётся прежняя модалка #modal-stats.
  const savedLayouts = MR.layouts;
  MR.layouts = null;

  try {
    statsUI.open();
  } finally {
    MR.layouts = savedLayouts;
  }

  assert.strictEqual(boot.modalState.open, true, "фолбэк должен открыть модалку #modal-stats");
  assert.strictEqual(envD.statsPanel.parentNode, envD.modalStats,
    "тело статистики должно остаться в модалке при фолбэке");
  boot.modalState.open = false;
});

// Сервис статистики запускает секундный таймер: останавливаем его, чтобы
// процесс теста завершился (B05-тесты — единственные, кто будит MR.stats).
test("B05 очистка: сервис статистики остановлен", () => {
  if (MR.stats && typeof MR.stats.dispose === "function" && MR.stats.__b05init) {
    MR.stats.dispose();
    MR.stats.__b05init = false;
  }
});

test("T10: stats-panel.hidden восстанавливается после закрытия слоя", () => {
  const boot = bootStatsLayerUI();

  // Тело модалки может быть скрыто в момент открытия слоя — перенос
  // показывает его, а возврат обязан восстановить исходное hidden (T10).
  envD.statsPanel.hidden = true;
  boot.statsUI.open();

  assert.strictEqual(boot.pult.panels.isOpen("stats"), true, "слой статистики не открыт");
  assert.strictEqual(envD.statsPanel.hidden, false, "hidden не снят при переносе в слой");

  boot.pult.panels.close();
  assert.strictEqual(envD.statsPanel.parentNode, envD.modalStats,
    ".stats-panel не вернулся в #modal-stats");
  assert.strictEqual(envD.statsPanel.hidden, true,
    "hidden .stats-panel не восстановлен после закрытия слоя");
  assert.strictEqual(MR.domHost.isMounted("stats"), false, "слот stats не освобождён");

  envD.statsPanel.hidden = false;
});

test("T10: повторное открытие слоя не дублирует stats-panel", () => {
  const boot = bootStatsLayerUI();

  boot.statsUI.open();
  boot.statsUI.open();

  assert.strictEqual(boot.pult.panels.isOpen("stats"), true, "слой не открыт");
  assert.strictEqual(envD.doc.querySelectorAll(".stats-panel").length, 1,
    "повторное открытие продублировало .stats-panel");
  const layers = envD.main.querySelectorAll("#pult-panel-layer");
  const layer = layers[layers.length - 1];
  const layerBody = layer.querySelector("#pult-layer-body");
  assert.strictEqual(envD.statsPanel.parentNode, layerBody,
    ".stats-panel не в теле слоя после повторного открытия");

  boot.pult.panels.close();
  assert.strictEqual(envD.doc.querySelectorAll(".stats-panel").length, 1,
    "после закрытия .stats-panel продублирован");
  assert.strictEqual(envD.statsPanel.parentNode, envD.modalStats);
});

test("T10: dispose возвращает все узлы, перенесённые domHost", () => {
  const boot = bootStatsLayerUI();
  boot.statsUI.open();
  assert.strictEqual(boot.pult.panels.isOpen("stats"), true, "слой статистики не открыт");

  // Второй независимый слот: проверяет именно returnAll в dispose,
  // а не штатное закрытие слоя через onClose.
  const extra = new FakeNode("section");
  extra.setAttribute("id", "domhost-extra");
  envD.main.appendChild(extra);
  const extraHost = new FakeNode("div");
  envD.cardsHome.appendChild(extraHost);
  MR.domHost.mount({ id: "dispose-extra", nodeOrFactory: extra, host: extraHost });
  assert.strictEqual(extra.parentNode, extraHost, "второй узел не перенесён");
  assert.strictEqual(MR.domHost.isMounted("dispose-extra"), true);

  boot.pult.dispose();

  assert.strictEqual(envD.statsPanel.parentNode, envD.modalStats,
    "dispose не вернул .stats-panel в модалку");
  assert.strictEqual(extra.parentNode, envD.main,
    "dispose не вернул второй узел на место");
  assert.strictEqual(MR.domHost.isMounted("stats"), false, "слот stats не освобождён");
  assert.strictEqual(MR.domHost.isMounted("dispose-extra"), false,
    "слот dispose-extra не освобождён");

  envD.main.removeChild(extra);
  envD.cardsHome.removeChild(extraHost);
});

/* --------------------------------------------------------------------------
   5.6. №19: одна активная вкладка при открытом контентном слое.
   При открытии слоя (статистика/настройки/ред. группы) активна ТОЛЬКО
   кнопка панели: категория и выбранная группа библиотеки гаснут, при
   закрытии — подсветка возвращается. Реальные library.js + index.js
   на общем ctx (Proxy-dataset FakeNode, паттерн B02/B04).
   -------------------------------------------------------------------------- */

(function (test, MR, store, assert, path, root, global, require) {
  "use strict";

  const savedDocument = global.document;
  const savedNode = global.Node;
  const savedLibrary = MR.pult.library;

  function camelToKebab(text) {
    return String(text).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  }

  class ClassList {
    constructor(owner) { this.set = new Set(); this.owner = owner || null; }
    sync() {
      if (this.owner && this.owner.attrs) {
        this.owner.attrs.class = Array.from(this.set).join(" ");
      }
    }
    add(name) { this.set.add(String(name)); this.sync(); }
    remove(name) { this.set.delete(String(name)); this.sync(); }
    toggle(name, force) {
      name = String(name);
      const has = this.set.has(name);
      const next = force === undefined ? !has : Boolean(force);
      if (next) this.set.add(name); else this.set.delete(name);
      this.sync();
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
      const attrRe = /\[([A-Za-z-]+)(?:(~?=)"([^"]*)")?\]/g;
      while ((match = idRe.exec(part))) tokens.push({ type: "attr", name: "id", op: "=", value: match[1] });
      while ((match = classRe.exec(part))) tokens.push({ type: "class", name: match[1] });
      while ((match = attrRe.exec(part))) {
        tokens.push({ type: "attr", name: match[1], op: match[2], value: match[3] });
      }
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

  let activeNode = null;
  const docListeners = {};

  class FakeNode {
    constructor(tagName) {
      this.tagName = String(tagName || "div").toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = {};
      this.classList = new ClassList(this);
      this.style = {};
      this.disabled = false;
      this.hidden = false;
      this.inert = false;
      this.checked = false;
      this.value = "";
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

      // dataset ↔ data-атрибуты: createGroupRow пишет dataset,
      // селекторы читают атрибуты — как в настоящем DOM.
      const self = this;
      this.dataset = new Proxy({}, {
        get(target, prop) {
          if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop];
          return self.getAttribute(camelToKebab(prop));
        },
        set(target, prop, value) {
          target[prop] = value;
          self.setAttribute("data-" + camelToKebab(prop), String(value));
          return true;
        },
      });
    }
    get className() { return Array.from(this.classList.set).join(" "); }
    set className(value) {
      this.classList = new ClassList(this);
      String(value).split(/\s+/).filter(Boolean).forEach((name) => this.classList.add(name));
    }
    appendChild(node) {
      if (!node) return node;
      if (node.__isFragment) {
        node.children.slice().forEach((fragmentChild) => this.appendChild(fragmentChild));
        node.children = [];
        return node;
      }
      if (node.parentNode && node.parentNode !== this) node.parentNode.removeChild(node);
      const existing = this.children.indexOf(node);
      if (existing !== -1) this.children.splice(existing, 1);
      node.parentNode = this;
      this.children.push(node);
      return node;
    }
    insertBefore(node, ref) {
      if (node.parentNode && node.parentNode !== this) node.parentNode.removeChild(node);
      const existing = this.children.indexOf(node);
      if (existing !== -1) this.children.splice(existing, 1);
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
      const key = String(name);
      this.attrs[key] = String(value);
      if (key === "class") {
        this.classList.set.clear();
        String(value).split(/\s+/).filter(Boolean).forEach((token) => this.classList.set.add(token));
      }
    }
    removeAttribute(name) {
      const key = String(name);
      delete this.attrs[key];
      if (key === "class") this.classList.set.clear();
    }
    addEventListener(type, handler) {
      (this._listeners[type] = this._listeners[type] || []).push(handler);
    }
    removeEventListener(type, handler) {
      const list = this._listeners[type] || [];
      const index = list.indexOf(handler);
      if (index !== -1) list.splice(index, 1);
    }
    focus() { activeNode = this; }
    getClientRects() { return [{ width: 320, height: 240 }]; }
  }

  class FakeDocument {
    constructor(nodes) {
      this.documentElement = nodes.documentElement;
      this.body = nodes.body;
    }
    addEventListener(type, handler) {
      (docListeners[type] = docListeners[type] || []).push(handler);
    }
    removeEventListener(type, handler) {
      const list = docListeners[type] || [];
      const index = list.indexOf(handler);
      if (index !== -1) list.splice(index, 1);
    }
    createElement(tag) { return new FakeNode(tag); }
    createTextNode(text) {
      const node = new FakeNode("#text");
      node.textContent = String(text);
      return node;
    }
    createDocumentFragment() {
      const fragment = new FakeNode("#document-fragment");
      fragment.__isFragment = true;
      return fragment;
    }
    get activeElement() { return activeNode; }
    querySelectorAll(selector) {
      const found = [];
      (function walk(node) {
        if (node.matches(selector)) found.push(node);
        node.children.forEach(function (child) { walk(child); });
      })(this.documentElement);
      return found;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }

  const envL = (function () {
    const pultRoot = new FakeNode("div");
    pultRoot.setAttribute("id", "pult-root");

    const topbar = new FakeNode("header");
    topbar.setAttribute("id", "pult-topbar");
    pultRoot.appendChild(topbar);

    const sidebar = new FakeNode("aside");
    sidebar.setAttribute("id", "pult-sidebar");
    pultRoot.appendChild(sidebar);

    // Категории библиотеки: «Все станции / Избранные / Недавние».
    const tree = new FakeNode("nav");
    tree.setAttribute("class", "pult-tree");
    sidebar.appendChild(tree);
    const categoryButtons = {};
    ["all", "favorites", "recent"].forEach(function (kind) {
      const button = new FakeNode("button");
      button.setAttribute("type", "button");
      button.setAttribute("class", "pult-tree__item");
      button.setAttribute("data-pult-category", kind);
      tree.appendChild(button);
      categoryButtons[kind] = button;
    });

    // Группы и ссылки панелей (data-pult-open), как в index.html.
    const groups = new FakeNode("div");
    groups.setAttribute("id", "pult-groups");
    sidebar.appendChild(groups);
    ["stats", "settings", "equalizer", "recordings"].forEach(function (kind) {
      const button = new FakeNode("button");
      button.setAttribute("type", "button");
      button.setAttribute("class", "pult-tree__item");
      button.setAttribute("data-pult-open", kind);
      sidebar.appendChild(button);
    });

    const main = new FakeNode("main");
    main.setAttribute("id", "pult-main");
    pultRoot.appendChild(main);
    const head = new FakeNode("div");
    head.setAttribute("id", "pult-main-head");
    main.appendChild(head);
    const heading = new FakeNode("h2");
    heading.setAttribute("id", "pult-heading");
    head.appendChild(heading);
    const headingMeta = new FakeNode("p");
    headingMeta.setAttribute("id", "pult-heading-meta");
    head.appendChild(headingMeta);
    const search = new FakeNode("input");
    search.setAttribute("id", "pult-search");
    head.appendChild(search);
    const tablewrap = new FakeNode("div");
    tablewrap.setAttribute("id", "pult-tablewrap");
    main.appendChild(tablewrap);

    const player = new FakeNode("footer");
    player.setAttribute("id", "pult-player");
    pultRoot.appendChild(player);
    const status = new FakeNode("footer");
    status.setAttribute("id", "pult-status");
    pultRoot.appendChild(status);

    const body = new FakeNode("body");
    body.appendChild(pultRoot);
    const documentElement = new FakeNode("html");
    documentElement.appendChild(body);
    activeNode = null;
    const doc = new FakeDocument({ documentElement: documentElement, body: body });

    return {
      doc: doc,
      root: pultRoot,
      sidebar: sidebar,
      groups: groups,
      main: main,
      allButton: categoryButtons.all,
      favoritesButton: categoryButtons.favorites,
      statsButton: sidebar.querySelector('[data-pult-open="stats"]'),
      settingsButton: sidebar.querySelector('[data-pult-open="settings"]'),
    };
  })();

  function fire(node, type, extra) {
    const event = Object.assign(
      { type: type, target: node, key: "", shiftKey: false, defaultPrevented: false },
      extra || {}
    );
    event.preventDefault = function () { event.defaultPrevented = true; };
    let current = node;
    while (current) {
      (current._listeners[type] || []).slice().forEach(function (handler) { handler(event); });
      current = current.parentNode;
    }
    return event;
  }

  let tabsUI = null;
  function bootTabsUI() {
    if (tabsUI) return tabsUI;
    global.document = envL.doc;
    global.Node = FakeNode;
    // Реальная библиотека + свежий контроллер: refreshActive в library.js
    // и openPanel/closePanel в index.js работают на одном ctx, как в app.
    // Бут один (как в приложении): повторные экземпляры контроллера дали
    // бы второй живой клик-обработчик библиотеки со устаревшим state.
    delete require.cache[require.resolve(path.join(root, "js/ui/pult/library.js"))];
    require(path.join(root, "js/ui/pult/library.js"));
    loadPultController();
    MR.pult.dispose();
    MR.pult.init();
    tabsUI = MR.pult;
    return tabsUI;
  }

  test("№19 поведение: при открытой панели активна только кнопка панели", () => {
    const pult = bootTabsUI();
    pult.selectCategory("all");

    // До открытия: активна категория, кнопки панелей — нет.
    assert.strictEqual(envL.allButton.classList.contains("is-active"), true,
      "категория «Все станции» должна быть подсвечена до открытия слоя");
    assert.strictEqual(envL.allButton.getAttribute("aria-current"), "page");
    assert.strictEqual(envL.statsButton.classList.contains("is-active"), false);

    pult.panels.open({ id: "stats", title: "Статистика", mount: function () {} });

    // Открытый слой: активна ТОЛЬКО кнопка панели — категория погашена.
    assert.strictEqual(pult.panels.isOpen("stats"), true, "слой статистики не открыт");
    assert.strictEqual(envL.statsButton.classList.contains("is-active"), true,
      "кнопка «Статистика» не подсвечена");
    assert.strictEqual(envL.statsButton.getAttribute("aria-current"), "page");
    assert.strictEqual(envL.allButton.classList.contains("is-active"), false,
      "прежняя категория осталась активной вместе с кнопкой панели (№19)");
    assert.strictEqual(envL.allButton.getAttribute("aria-current"), null,
      "aria-current не снят с категории при открытом слое");
    assert.strictEqual(store.state.filters.favoritesOnly, false,
      "фильтры не должны меняться при открытии слоя");

    // Повторный рендер библиотеки (событие стора при открытом слое) не
    // возвращает подсветку категории — render() знает о слое.
    MR.pult.library.render();
    assert.strictEqual(envL.allButton.classList.contains("is-active"), false,
      "render() вернул подсветку категории при открытом слое");

    // Закрытие слоя: категория снова активна, кнопка панели снята.
    pult.panels.close();
    assert.strictEqual(envL.statsButton.classList.contains("is-active"), false,
      "подсветка кнопки панели не снята при закрытии");
    assert.strictEqual(envL.allButton.classList.contains("is-active"), true,
      "категория не вернулась после закрытия слоя (№19)");
    assert.strictEqual(envL.allButton.getAttribute("aria-current"), "page");
  });

  test("№19 поведение: выбранная группа гаснет при открытом слое и возвращается", () => {
    const pult = bootTabsUI();
    pult.selectCategory("all");

    const created = store.addGroup({ name: "№19-группа", stationIds: [] });
    assert.ok(created.ok, "группа не создана");

    // Клик по строке группы (живой слушатель library.js) выбирает категорию.
    const firstRow = envL.groups.querySelector('[data-pult-group="' + created.group.id + '"]');
    assert.ok(firstRow, "строка группы не построена");
    fire(firstRow, "click");
    assert.strictEqual(store.state.filters.groupId, created.group.id,
      "категория группы не выбрана кликом");

    // Список пересобран рендером — берём свежую строку группы.
    const groupMain = envL.groups.querySelector('[data-pult-group="' + created.group.id + '"]');
    const groupRow = groupMain.parentNode;
    assert.strictEqual(groupRow.classList.contains("is-active"), true,
      "строка выбранной группы не подсвечена");
    assert.strictEqual(groupMain.getAttribute("aria-current"), "page");
    assert.strictEqual(envL.allButton.classList.contains("is-active"), false,
      "категория «Все станции» должна быть снята при выбранной группе");

    // Контентный слой гасит выбранную группу...
    pult.panels.open({ id: "settings", title: "Настройки", mount: function () {} });
    assert.strictEqual(envL.settingsButton.classList.contains("is-active"), true,
      "кнопка «Настройки» не подсвечена при открытом слое");
    assert.strictEqual(groupRow.classList.contains("is-active"), false,
      "строка группы осталась активной при открытом слое (№19)");
    assert.strictEqual(groupMain.getAttribute("aria-current"), null,
      "aria-current не снят со строки группы");

    // ...и возвращает её при закрытии.
    pult.panels.close();
    assert.strictEqual(groupRow.classList.contains("is-active"), true,
      "строка группы не вернулась после закрытия слоя (№19)");
    assert.strictEqual(groupMain.getAttribute("aria-current"), "page");
    assert.strictEqual(envL.settingsButton.classList.contains("is-active"), false);
  });

  // Возврат окружения: библиотека снова заглушка (как до №19-блока),
  // документ/Node — прежние (их ждут B02/B04/№1).
  MR.pult.library = savedLibrary;
  global.document = savedDocument;
  global.Node = savedNode;
}(test, MR, store, assert, path, root, global, require));

/* --------------------------------------------------------------------------
   5.5. B02: поведенческий тест редактора группы (FakeNode)
   -------------------------------------------------------------------------- */

{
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
      const tagRe = /^[A-Za-z][A-Za-z0-9_-]*$/;
      const idRe = /#([A-Za-z0-9_-]+)/g;
      const classRe = /\.([A-Za-z0-9_-]+)/g;
      const attrRe = /\[([A-Za-z-]+)(?:(~?=)"([^"]*)")?\]/g;
      const trimmed = part.trim();
      if (tagRe.test(trimmed)) tokens.push({ type: "tag", name: trimmed.toUpperCase() });
      while ((match = idRe.exec(part))) tokens.push({ type: "attr", name: "id", op: "=", value: match[1] });
      while ((match = classRe.exec(part))) tokens.push({ type: "class", name: match[1] });
      while ((match = attrRe.exec(part))) {
        tokens.push({ type: "attr", name: match[1], op: match[2], value: match[3] });
      }
      return tokens;
    });
  }

  function matchesTokens(node, tokens) {
    return tokens.every(function (token) {
      if (!token) return false;
      if (token.type === "tag") return node.tagName === token.name;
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
      // B15: modal.js использует style.zIndex и style.removeProperty — как браузер.
      this.style = {
        zIndex: "",
        setProperty: function (name, value) { this[name] = String(value); },
        removeProperty: function (name) { delete this[name]; },
        getPropertyValue: function (name) { return this[name] || ""; },
      };
      this.disabled = false;
      this.hidden = false;
      this.inert = false;
      this.checked = false;
      this.value = "";
      this._text = "";
      this._listeners = {};

      // dataset ↔ data-атрибуты: utils.el пишет в dataset, селекторы читают
      // атрибуты — в реальном DOM они синхронны, повторяем это здесь.
      const self = this;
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
    // Как в браузере: textContent заменяет детей строкой (пересборка thead/
    // tbody в buildTable опирается на это).
    get textContent() {
      if (this.children.length) {
        return this.children.map(function (child) { return child.textContent; }).join("");
      }
      return this._text || "";
    }
    set textContent(value) {
      this.children.forEach(function (child) { child.parentNode = null; });
      this.children = [];
      this._text = value == null ? "" : String(value);
    }
    appendChild(node) {
      if (!node) return node;
      if (node.__isFragment) {
        node.children.slice().forEach((fragmentChild) => this.appendChild(fragmentChild));
        node.children = [];
        return node;
      }
      node.parentNode = this;
      this.children.push(node);
      return node;
    }
    insertBefore(node, ref) {
      node.parentNode = this;
      const index = this.children.indexOf(ref);
      if (index === -1) this.children.push(node);
      else this.children.splice(index, 0, node);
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
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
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
    focus() { activeNode = this; }
    select() {}
  }

  global.Node = FakeNode;

  function camelToKebab(text) {
    return text.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  }

  let activeNode = null;
  const docListeners = {};

  const fakeDocument = {
    body: null,
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; },
    addEventListener(type, handler) {
      (docListeners[type] = docListeners[type] || []).push(handler);
    },
    removeEventListener(type, handler) {
      const list = docListeners[type] || [];
      const index = list.indexOf(handler);
      if (index !== -1) list.splice(index, 1);
    },
    createElement(tag) { return new FakeNode(tag); },
    createTextNode(text) {
      const node = new FakeNode("#text");
      node._text = String(text == null ? "" : text);
      return node;
    },
    createDocumentFragment() {
      const fragment = new FakeNode("#document-fragment");
      fragment.__isFragment = true;
      return fragment;
    },
    get activeElement() { return activeNode; },
  };
  global.document = fakeDocument;

  /** Доставка события с всплытием: узел → предки (как в браузере). */
  function fire(node, type, extra) {
    const event = Object.assign({ type, target: node, key: "", defaultPrevented: false }, extra || {});
    event.preventDefault = function () { event.defaultPrevented = true; };
    let current = node;
    while (current) {
      (current._listeners[type] || []).slice().forEach((handler) => handler(event));
      current = current.parentNode;
    }
    return event;
  }

  // Заглушки общих модулей: тосты, модалки, шина команд.
  const toasts = [];
  let confirmResult = true;
  const confirmCalls = [];
  let modalOpenFlag = false;
  const modalNode = new FakeNode("div");
  MR.toast = {
    success: (m) => toasts.push({ type: "success", message: m }),
    error: (m) => toasts.push({ type: "error", message: m }),
    info: (m) => toasts.push({ type: "info", message: m }),
    warning: (m) => toasts.push({ type: "warning", message: m }),
    show: (m) => toasts.push({ type: "info", message: m }),
  };
  MR.modal = {
    open: function () { modalOpenFlag = true; },
    close: function () { modalOpenFlag = false; },
    isOpen: function () { return modalOpenFlag; },
    confirm: function (options) {
      confirmCalls.push(options);
      return Promise.resolve(confirmResult);
    },
    hasOpen: function () { return modalOpenFlag; },
  };
  MR.commands = { run: () => true, register: () => {}, registerMany: () => {}, has: () => true };

  // Контентные скрипты «Пульта»: только group-edit (без панельного слоя — фолбэк-путь
  // не задействуем, тестируем контракт buildDom, как это сделает b03).
  require(path.join(root, "js/core/dom.js"));
  require(path.join(root, "js/ui/pult/group-edit.js"));
  const groupEdit = MR.pult.groupEdit;

  // Заглушка общего порядка таблицы: те же ключи `ui.pult.sort`, что у
  // настоящего table.js, — редактор только зовёт pultTable.sortStations.
  const sortCollator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });
  function sortStationsStub(list) {
    const prefs = store.state.ui.pult.sort;
    const dir = prefs.dir === "desc" ? -1 : 1;
    return list.slice().sort(function (a, b) {
      let diff = 0;
      if (prefs.key === "bitrate") {
        const bitrateA = store.getStationBitrate(a) || 0;
        const bitrateB = store.getStationBitrate(b) || 0;
        if ((bitrateA === 0) !== (bitrateB === 0)) return bitrateA === 0 ? 1 : -1;
        diff = (bitrateA - bitrateB) * dir;
        if (diff !== 0) return diff;
      } else {
        const valueA = String(prefs.key === "genre" ? a.genre || "" : a.name || "");
        const valueB = String(prefs.key === "genre" ? b.genre || "" : b.name || "");
        diff = sortCollator.compare(valueA, valueB) * dir;
        if (diff !== 0) return diff;
      }
      return sortCollator.compare(String(a.name || ""), String(b.name || ""));
    });
  }

  function buildContext() {
    const rootEl = new FakeNode("div");
    const sidebar = new FakeNode("aside");
    const main = new FakeNode("main");
    const heading = new FakeNode("div");
    const headingMeta = new FakeNode("span");
    const toolbar = new FakeNode("div");
    const tablewrap = new FakeNode("div");
    const player = new FakeNode("footer");
    const status = new FakeNode("footer");

    rootEl.appendChild(sidebar);
    rootEl.appendChild(main);
    main.appendChild(heading);
    heading.appendChild(headingMeta);
    main.appendChild(toolbar);
    main.appendChild(tablewrap);
    rootEl.appendChild(player);
    rootEl.appendChild(status);

    const actions = {
      toggleFavorite: () => {},
      openRowMenu: () => {},
      // B27: кнопка сортировки идёт через общий `ui.pult.sort` контроллера.
      sortBy: function (key) {
        if (["name", "genre", "bitrate", "favorite"].indexOf(key) === -1) return;
        const current = store.state.ui.pult.sort;
        const dir = current.key === key ? (current.dir === "asc" ? "desc" : "asc") : "asc";
        store.setPultPrefs({ sort: { key: key, dir: dir } });
      },
      onGroupEditorClose: () => {},
      selectCategory: () => {},
      selectGroup: () => {},
    };

    return {
      node: rootEl,
      ctx: {
        root: rootEl,
        store: store,
        utils: MR.utils,
        icons: null,
        state: { category: "all", groupId: null },
        pultTable: { sortStations: sortStationsStub },
        actions: actions,
      },
      actions: actions,
    };
  }

  test("B02: buildDom строит список всех станций с чек-боксами", () => {
    store.resetAll();
    const stationA = store.state.stations[0];
    const stationB = store.state.stations[1];
    const stationC = store.state.stations[2];
    const created = store.addGroup({ name: "B02-группа", stationIds: [stationA.id, stationB.id] });
    assert.ok(created.ok, "группа не создана: " + JSON.stringify(created.errors || {}));

    const env = buildContext();
    groupEdit.init(env.ctx);
    const built = groupEdit.buildDom(created.group.id, {});
    assert.ok(built && built.root, "buildDom не вернул root");

    // Все станции коллекции — по строке с чек-боксом.
    const checks = built.root.querySelectorAll("[data-pult-ge-check]");
    assert.strictEqual(checks.length, store.state.stations.length, "не все станции в списке");
    assert.ok(built.root.querySelectorAll("[data-station-id]").length === store.state.stations.length);

    // Отмечены только участники группы.
    const byId = {};
    checks.forEach(function (input) { byId[input.getAttribute("data-pult-ge-check")] = input; });
    assert.strictEqual(byId[stationA.id].checked, true);
    assert.strictEqual(byId[stationB.id].checked, true);
    assert.strictEqual(byId[stationC.id].checked, false);

    // 3.18.11: у контента нет собственного заголовка/подсказки — режим
    // называет шапка панели (#pult-layer-title), иначе надписи дублировали
    // смысл («Редактирование группы» + «Отметьте станции…»).
    assert.strictEqual(built.root.querySelector("#pult-ge-title"), null,
      "в контенте вернулся дублирующий заголовок режима");
    assert.strictEqual(built.root.querySelector("#pult-ge-hint"), null,
      "в контенте вернулась дублирующая подсказка");
    const nameField = built.root.querySelector("#pult-ge-name");
    assert.ok(nameField, "нет поля имени");
    assert.strictEqual(nameField.value, "B02-группа");

    // Подпись в футере: отмечено N из всех станций.
    const meta = built.root.querySelector("#pult-ge-meta");
    assert.ok(meta, "нет подписи футера");
    assert.ok(meta.textContent.indexOf("2") !== -1, "подпись не считает отмеченные станции");

    // Кнопки футера.
    assert.strictEqual(built.root.querySelector("#pult-ge-save").textContent, "Сохранить");
    assert.strictEqual(built.root.querySelector("#pult-ge-cancel").textContent, "Отмена");
    assert.strictEqual(built.root.querySelector("#pult-ge-delete").textContent, "Удалить группу");

    groupEdit.close();
  });

  test("замечание владельца: действия и счётчик — выше поиска и списка станций", () => {
    store.resetAll();
    const stations = store.state.stations;
    const stationA = stations[0];
    const stationB = stations[1];
    const created = store.addGroup({ name: "top-actions", stationIds: [stationA.id] });
    assert.ok(created.ok);

    const env = buildContext();
    groupEdit.init(env.ctx);
    const built = groupEdit.buildDom(created.group.id, {});
    const root = built.root;

    const nodes = root.querySelectorAll(
      "#pult-ge-meta, #pult-ge-cancel, #pult-ge-delete, #pult-ge-save, #pult-ge-search, #pult-ge-list"
    );
    const indexOf = function (selector) {
      return nodes.indexOf(root.querySelector(selector));
    };
    // Порядок в DOM: счётчик → кнопки → поиск → таблица станций.
    assert.ok(indexOf("#pult-ge-meta") !== -1, "нет счётчика отмеченных станций");
    assert.ok(indexOf("#pult-ge-meta") < indexOf("#pult-ge-save"),
      "счётчик должен идти до кнопок");
    ["#pult-ge-cancel", "#pult-ge-delete", "#pult-ge-save"].forEach(function (selector) {
      assert.ok(indexOf(selector) !== -1, "нет " + selector);
      assert.ok(indexOf(selector) < indexOf("#pult-ge-search"),
        selector + " должен быть выше поиска станций");
      assert.ok(indexOf(selector) < indexOf("#pult-ge-list"),
        selector + " должен быть выше таблицы станций");
    });
    // Блок действий живёт в шапке редактора, а не в таблице и не в футере.
    // FakeNode этого блока не разбирает className в classList, поэтому
    // структуру проверяем по тегам, а не по классам.
    const header = root.children[0];
    assert.strictEqual(header.tagName, "HEADER", "первым блоком должна идти шапка");
    assert.ok(header.contains(root.querySelector("#pult-ge-meta")),
      "счётчик должен быть в шапке редактора");
    assert.strictEqual(root.querySelector("#pult-ge-save").parentNode.parentNode, header,
      "кнопки должны быть в шапке редактора");
    assert.strictEqual(
      root.querySelector("#pult-ge-list").contains(root.querySelector("#pult-ge-save")),
      false, "кнопки не должны попадать в таблицу станций");
    assert.strictEqual(root.querySelectorAll("footer").length, 0,
      "нижний футер редактора должен быть убран");

    // Счётчик на месте, обновляется и объявляется скрин-ридеру.
    const meta = root.querySelector("#pult-ge-meta");
    assert.strictEqual(meta.textContent, "Отмечено 1 станция из " + stations.length);
    assert.strictEqual(meta.getAttribute("aria-live"), "polite");
    fire(root.querySelector('[data-station-id="' + stationB.id + '"]'), "click");
    assert.strictEqual(meta.textContent, "Отмечено 2 станции из " + stations.length);

    // Правка: «Сохранить/Отмена/Удалить группу».
    assert.strictEqual(root.querySelector("#pult-ge-save").textContent, "Сохранить");
    assert.strictEqual(root.querySelector("#pult-ge-cancel").hidden, false);
    assert.strictEqual(root.querySelector("#pult-ge-delete").hidden, false);

    // Создание: «Создать» без «Отмены»/«Удалить группу», блок так же сверху.
    groupEdit.close();
    const createRoot = groupEdit.buildDom(null, {}).root;
    assert.strictEqual(createRoot.querySelector("#pult-ge-save").textContent, "Создать");
    assert.strictEqual(createRoot.querySelector("#pult-ge-cancel").hidden, true);
    assert.strictEqual(createRoot.querySelector("#pult-ge-delete").hidden, true);
    assert.deepStrictEqual(
      createRoot.querySelectorAll("#pult-ge-save, #pult-ge-search, #pult-ge-list")
        .map(function (node) { return node.getAttribute("id"); }),
      ["pult-ge-save", "pult-ge-search", "pult-ge-list"],
      "в создании действия должны идти до поиска и таблицы");
    // Кнопка в верхней панели действительно работает, а не только стоит выше.
    const groupsBefore = store.state.groups.length;
    createRoot.querySelector("#pult-ge-name").value = "top-create";
    fire(createRoot.querySelector("#pult-ge-save"), "click");
    assert.strictEqual(store.state.groups.length, groupsBefore + 1,
      "«Создать» из верхней панели не создаёт группу");
    groupEdit.close();
  });

  test("B02: клик по строке переключает чек-бокс", () => {
    store.resetAll();
    const stationA = store.state.stations[0];
    const stationC = store.state.stations[2];
    const created = store.addGroup({ name: "B02-группа", stationIds: [stationA.id] });
    assert.ok(created.ok);

    const env = buildContext();
    groupEdit.init(env.ctx);
    const built = groupEdit.buildDom(created.group.id, {});
    groupEdit.close = groupEdit.close; // без save: изменения не применяются

    const rowC = built.root.querySelector('[data-station-id="' + stationC.id + '"]');
    assert.ok(rowC, "нет строки третьей станции");
    assert.strictEqual(rowC.getAttribute("aria-selected"), "false");

    // Клик по строке = toggle чек-бокса (не play!).
    fire(rowC, "click");
    const checkC = built.root.querySelector('[data-pult-ge-check="' + stationC.id + '"]');
    assert.strictEqual(checkC.checked, true, "чек-бокс не включился");
    assert.strictEqual(rowC.getAttribute("aria-selected"), "true");
    assert.ok(rowC.classList.contains("is-checked"));

    // Повторный клик — снимает.
    fire(rowC, "click");
    assert.strictEqual(checkC.checked, false);
    assert.strictEqual(rowC.getAttribute("aria-selected"), "false");

    // Enter с клавиатуры — то же переключение.
    fire(rowC, "keydown", { key: "Enter" });
    assert.strictEqual(checkC.checked, true);
    fire(rowC, "keydown", { key: " " });
    assert.strictEqual(checkC.checked, false);

    groupEdit.close();
  });

  test("B08: библиотека выделяет редактируемую группу и снимает выделение", () => {
    store.resetAll();
    const stationA = store.state.stations[0];
    const created = store.addGroup({ name: "B08-группа", stationIds: [stationA.id] });
    assert.ok(created.ok, "группа не создана");

    const env = buildContext();
    groupEdit.init(env.ctx);
    const built = groupEdit.buildDom(created.group.id, {});
    assert.ok(built && built.root, "buildDom не вернул root");

    // Левая библиотека: строка группы должна получить .is-editing и
    // aria-current="true" сразу при открытии редактора (B08), не дожидаясь
    // следующего полного рендера.
    const libRoot = new FakeNode("div");
    const sidebar = new FakeNode("aside");
    sidebar.setAttribute("id", "pult-sidebar");
    const groupsHost = new FakeNode("div");
    groupsHost.setAttribute("id", "pult-groups");
    libRoot.appendChild(sidebar);
    sidebar.appendChild(groupsHost);

    delete require.cache[require.resolve(path.join(root, "js/ui/pult/library.js"))];
    require(path.join(root, "js/ui/pult/library.js"));
    const library = MR.pult.library;
    library.init({
      root: libRoot,
      store: store,
      utils: MR.utils,
      icons: null,
      state: { category: "all", groupId: null },
      actions: { selectCategory: function () {}, selectGroup: function () {} },
    });

    const main = groupsHost.querySelector('[data-pult-group="' + created.group.id + '"]');
    assert.ok(main, "строка группы не построена");
    const row = main.parentNode;
    // FakeNode не парсит className в classList: для точечного refreshActive
    // продублируем классы строки, как их видит браузер.
    row.classList.add("pult-group");
    main.classList.add("pult-group__main");
    // FakeNode не парсит className в classList — проверяем строку класса,
    // как её получает браузер; aria-current проверяем отдельно.
    assert.ok(row.className.split(" ").indexOf("is-editing") !== -1,
      "редактируемая группа не подсвечена в библиотеке");
    assert.strictEqual(main.getAttribute("aria-current"), "true",
      "у редактируемой группы нет aria-current");

    // После закрытия редактора выделение снимается.
    groupEdit.close();
    library.refreshActive();
    assert.strictEqual(row.classList.contains("is-editing"), false,
      "выделение не снято после закрытия редактора");
    assert.strictEqual(main.getAttribute("aria-current"), null,
      "aria-current не снят после закрытия редактора");
  });

  test("№21: клик по строке в редакторе группы не запускает прослушивание", () => {
    store.resetAll();
    const stationA = store.state.stations[0];
    const stationC = store.state.stations[2];
    const created = store.addGroup({ name: "№21-группа", stationIds: [stationA.id] });
    assert.ok(created.ok);

    // Стаб аудио: редактор группы не должен трогать плеер вообще.
    const audioCalls = [];
    const savedAudio = MR.audio;
    MR.audio = {
      playStation: function (id) { audioCalls.push({ fn: "playStation", id: id }); },
      toggle: function () { audioCalls.push({ fn: "toggle" }); },
    };

    const env = buildContext();
    // Контроллер таблицы в тесте не подменяем: действия редактора свои, но
    // для честности перехватываем и playStation контекста.
    const savedPlay = env.actions.playStation;
    env.actions.playStation = function (id) { audioCalls.push({ fn: "ctx.playStation", id: id }); };

    try {
      groupEdit.init(env.ctx);
      const built = groupEdit.buildDom(created.group.id, {});
      assert.ok(built && built.root, "buildDom не вернул root");

      const rowC = built.root.querySelector('[data-station-id="' + stationC.id + '"]');
      assert.ok(rowC, "нет строки третьей станции");
      const checkC = built.root.querySelector('[data-pult-ge-check="' + stationC.id + '"]');
      assert.ok(checkC, "нет чек-бокса третьей станции");
      assert.strictEqual(checkC.checked, false, "чек-бокс должен быть снят");

      // Чек-бокс — первый столбец слева: первая ячейка строки содержит его.
      const firstCell = rowC.children[0];
      assert.ok(firstCell, "нет первой ячейки строки");
      assert.strictEqual(
        firstCell.querySelector('[data-pult-ge-check="' + stationC.id + '"]') === checkC, true,
        "чек-бокс не в первом столбце строки"
      );

      // В строках редактора нет play-индикатора таблицы (клик по нему в
      // таблице запускает станцию): .pult-row__state не должно быть.
      assert.strictEqual(
        built.root.querySelectorAll("[data-pult-ge-check]").length,
        store.state.stations.length,
        "не у всех станций есть чек-бокс"
      );
      rowC.children.forEach(function (cell) {
        const stateIcons = cell.querySelectorAll("[data-pult-icon]");
        stateIcons.forEach(function (icon) {
          const name = icon.getAttribute("data-pult-icon");
          assert.ok(name !== "radio" && name !== "wave",
            "в строке редактора группы не должно быть play-индикатора «" + name + "»");
        });
      });

      // Клик по строке — toggle чек-бокса.
      fire(rowC, "click");
      assert.strictEqual(checkC.checked, true, "клик по строке должен включить чек-бокс");
      assert.strictEqual(rowC.getAttribute("aria-selected"), "true");

      // И НЕ вызывать playStation/toggle.
      assert.strictEqual(audioCalls.length, 0,
        "клик по строке в редакторе группы не должен запускать звук: " + JSON.stringify(audioCalls));

      // Enter/Space с клавиатуры — тоже только чек-бокс.
      fire(rowC, "keydown", { key: "Enter" });
      assert.strictEqual(checkC.checked, false, "Enter должен снять чек-бокс");
      fire(rowC, "keydown", { key: " " });
      assert.strictEqual(checkC.checked, true, "Space должен включить чек-бокс");
      assert.strictEqual(audioCalls.length, 0,
        "клавиатура в редакторе группы не должна запускать звук: " + JSON.stringify(audioCalls));

      // Клик по самому чек-боксу — без звука: обработчик списка его
      // пропускает (input), а сам чек-бокс в реальном браузере переключается
      // нативно — эмулируем это и событие change.
      fire(checkC, "click");
      assert.strictEqual(audioCalls.length, 0,
        "клик по чек-боксу не должен запускать звук: " + JSON.stringify(audioCalls));
      checkC.checked = !checkC.checked; // нативный toggle браузера
      fire(checkC, "change");
      assert.strictEqual(rowC.getAttribute("aria-selected"), String(checkC.checked),
        "событие change должно синхронизировать состояние строки");
      assert.strictEqual(audioCalls.length, 0,
        "change чек-бокса не должен запускать звук: " + JSON.stringify(audioCalls));

      groupEdit.close();
    } finally {
      env.actions.playStation = savedPlay;
      MR.audio = savedAudio;
    }
  });

  test("B02: «Сохранить» вызывает store.updateGroup с выбранными id", () => {
    store.resetAll();
    const stationA = store.state.stations[0];
    const stationB = store.state.stations[1];
    const stationC = store.state.stations[2];
    const created = store.addGroup({ name: "B02-сохран", stationIds: [stationA.id] });
    assert.ok(created.ok);
    const groupId = created.group.id;

    const env = buildContext();
    groupEdit.init(env.ctx);
    const built = groupEdit.buildDom(groupId, {});

    // Меняем состав: добавляем B и C, имя переименовываем.
    const nameField = built.root.querySelector("#pult-ge-name");
    nameField.value = "B02-сохран-2";
    fire(built.root.querySelector('[data-station-id="' + stationB.id + '"]'), "click");
    fire(built.root.querySelector('[data-station-id="' + stationC.id + '"]'), "click");

    const calls = [];
    const originalUpdate = store.updateGroup.bind(store);
    store.updateGroup = function (id, input) {
      calls.push({ id: id, input: input });
      return originalUpdate(id, input);
    };

    try {
      fire(built.root.querySelector("#pult-ge-save"), "click");
    } finally {
      store.updateGroup = originalUpdate;
    }

    assert.strictEqual(calls.length, 1, "updateGroup вызван не один раз");
    assert.strictEqual(calls[0].id, groupId);
    assert.strictEqual(calls[0].input.name, "B02-сохран-2");
    assert.strictEqual(calls[0].input.stationIds.length, 3);
    assert.ok(calls[0].input.stationIds.indexOf(stationA.id) !== -1);
    assert.ok(calls[0].input.stationIds.indexOf(stationB.id) !== -1);
    assert.ok(calls[0].input.stationIds.indexOf(stationC.id) !== -1);

    // Стор применил и сохранил порядок участников (D7): старый участник первым.
    const group = store.getGroup(groupId);
    assert.strictEqual(group.name, "B02-сохран-2");
    assert.strictEqual(group.stationIds[0], stationA.id, "прежний участник должен сохранить позицию");

    // Редактор закрылся после сохранения.
    assert.strictEqual(groupEdit.isOpen(), false);

    // Тост об успехе.
    assert.ok(toasts.some(function (t) {
      return t.type === "success" && t.message.indexOf("B02-сохран-2") !== -1;
    }), "нет тоста об обновлении группы");
  });

  test("B02: пустое имя — ошибка в строке, стор не меняется", () => {
    store.resetAll();
    const created = store.addGroup({ name: "B02-валид", stationIds: [] });
    assert.ok(created.ok);
    const groupId = created.group.id;

    const env = buildContext();
    groupEdit.init(env.ctx);
    const built = groupEdit.buildDom(groupId, {});

    const nameField = built.root.querySelector("#pult-ge-name");
    nameField.value = "   ";
    fire(built.root.querySelector("#pult-ge-save"), "click");

    const errorBox = built.root.querySelector("#pult-ge-error");
    assert.ok(errorBox.hidden === false, "ошибка не показана");
    assert.strictEqual(errorBox.textContent, "Введите название группы");
    assert.strictEqual(nameField.getAttribute("aria-invalid"), "true");
    assert.strictEqual(store.getGroup(groupId).name, "B02-валид", "группа не должна измениться");
    assert.strictEqual(groupEdit.isOpen(groupId), true, "редактор остаётся открытым");

    groupEdit.close();
  });

  /* ---- B27: сортировка, поиск и «Отмена» в редакторе группы ---- */

  test("B27: сортировка по заголовкам колонок и ui.pult.sort", () => {
    store.resetAll();
    store.setPultPrefs({ sort: { key: "name", dir: "asc" } });
    const stations = store.state.stations;
    const created = store.addGroup({ name: "B27-сорт", stationIds: [stations[0].id] });
    assert.ok(created.ok);

    const env = buildContext();
    groupEdit.init(env.ctx);
    const built = groupEdit.buildDom(created.group.id, {});
    const rowOrder = function (node) {
      return Array.prototype.map.call(node.querySelectorAll("[data-station-id]"), function (row) {
        return row.getAttribute("data-station-id");
      });
    };
    const expected = function () {
      return sortStationsStub(store.state.stations).map(function (station) { return station.id; });
    };

    assert.strictEqual(built.root.querySelectorAll("[data-pult-ge-sort]").length, 3,
      "должны быть сортируемые «Название», «Жанр», «Битрейт»");
    assert.deepStrictEqual(rowOrder(built.root), expected(), "исходный порядок — по названию");
    const colOf = function (key) {
      return built.root.querySelector('[data-pult-ge-sort="' + key + '"]').parentNode;
    };
    assert.strictEqual(colOf("name").getAttribute("aria-sort"),
      "ascending", "у активной колонки нет aria-sort");

    // Клик по «Жанру» — общий ключ и порядок строк меняются.
    fire(built.root.querySelector('[data-pult-ge-sort="genre"]'), "click");
    assert.deepStrictEqual(store.state.ui.pult.sort, { key: "genre", dir: "asc" },
      "клик по заголовку не переключил ui.pult.sort");
    assert.deepStrictEqual(rowOrder(built.root), expected(), "строки не отсортированы по жанру");
    assert.strictEqual(colOf("genre").getAttribute("aria-sort"), "ascending");
    assert.strictEqual(colOf("name").getAttribute("aria-sort"), null,
      "старая колонка должна потерять aria-sort");

    // Повторный клик — направление вниз.
    fire(built.root.querySelector('[data-pult-ge-sort="genre"]'), "click");
    assert.deepStrictEqual(store.state.ui.pult.sort, { key: "genre", dir: "desc" });
    assert.strictEqual(colOf("genre").getAttribute("aria-sort"), "descending");
    assert.deepStrictEqual(rowOrder(built.root), expected(), "нисходящий порядок не применился");
    const descOrder = rowOrder(built.root);

    // Переоткрытие редактора: сортировка живёт в сторе и применяется сразу.
    groupEdit.close();
    const reopened = groupEdit.buildDom(created.group.id, {});
    assert.deepStrictEqual(rowOrder(reopened.root), descOrder, "сортировка не пережила переоткрытие");
    assert.strictEqual(
      reopened.root.querySelector('[data-pult-ge-sort="genre"]').parentNode.getAttribute("aria-sort"),
      "descending");

    groupEdit.close();
    store.setPultPrefs({ sort: { key: "name", dir: "asc" } });
  });

  test("B27: поиск фильтрует список и не сбрасывает отмеченный состав", () => {
    store.resetAll();
    const stations = store.state.stations;
    const stationA = stations[0];
    const stationB = stations[1];
    const created = store.addGroup({ name: "B27-поиск", stationIds: [stationA.id] });
    assert.ok(created.ok);

    const env = buildContext();
    groupEdit.init(env.ctx);
    const built = groupEdit.buildDom(created.group.id, {});
    const root = built.root;
    const search = root.querySelector("#pult-ge-search");
    const clear = root.querySelector("#pult-ge-search-clear");
    const meta = root.querySelector("#pult-ge-meta");
    const visibleIds = function () {
      return Array.prototype.map.call(root.querySelectorAll("[data-station-id]"), function (row) {
        return row.getAttribute("data-station-id");
      });
    };

    assert.ok(search, "нет поля поиска");
    assert.strictEqual(clear.hidden, true, "очистка поиска видна на пустом запросе");

    // Отмечаем вторую станцию и фильтруем по жанру первой.
    fire(root.querySelector('[data-station-id="' + stationB.id + '"]'), "click");
    assert.strictEqual(meta.textContent, "Отмечено 2 станции из " + stations.length);

    search.value = String(stationA.genre || "").split("/")[0].trim();
    fire(search, "input");
    assert.strictEqual(clear.hidden, false, "очистка не появилась при запросе");
    const filtered = visibleIds();
    assert.ok(filtered.length > 0 && filtered.length < stations.length,
      "поиск не сузил список: " + filtered.length);
    assert.ok(filtered.indexOf(stationA.id) !== -1, "станция по жанру не найдена");
    assert.strictEqual(meta.textContent, "Отмечено 2 станции из " + stations.length,
      "счётчик должен считаться по полному составу, а не по выдаче");

    // Отмеченная станция вне выдачи остаётся в составе.
    search.value = "zzzz-нет-такой";
    fire(search, "input");
    assert.strictEqual(visibleIds().length, 0, "пустая выдача должна скрыть строки");
    const empty = root.querySelector("#pult-ge-empty");
    assert.strictEqual(empty.hidden, false, "нет сообщения пустой выдачи");
    assert.strictEqual(root.querySelector("#pult-ge-empty-title").textContent, "Ничего не найдено");
    assert.strictEqual(meta.textContent, "Отмечено 2 станции из " + stations.length);

    // Очистка возвращает полный список; галочки на месте.
    fire(clear, "click");
    assert.strictEqual(search.value, "", "очистка не сбросила запрос");
    assert.strictEqual(clear.hidden, true, "кнопка очистки не скрылась");
    assert.deepStrictEqual(visibleIds(), sortStationsStub(store.state.stations).map(function (s) {
      return s.id;
    }), "после очистки список не полный");
    assert.strictEqual(root.querySelector('[data-pult-ge-check="' + stationA.id + '"]').checked, true);
    assert.strictEqual(root.querySelector('[data-pult-ge-check="' + stationB.id + '"]').checked, true);

    // Состав сохраняется целиком, включая станции, скрытые поиском.
    fire(root.querySelector("#pult-ge-save"), "click");
    const saved = store.getGroup(created.group.id);
    assert.ok(saved.stationIds.indexOf(stationA.id) !== -1);
    assert.ok(saved.stationIds.indexOf(stationB.id) !== -1, "станция, скрытая поиском, потерялась");
  });

  test("B27: «Отмена» скрыта при создании и видна при редактировании", () => {
    store.resetAll();
    const stationA = store.state.stations[0];
    const created = store.addGroup({ name: "B27-отмена", stationIds: [stationA.id] });
    assert.ok(created.ok);

    const env = buildContext();
    groupEdit.init(env.ctx);

    const createForm = groupEdit.buildDom(null, {});
    assert.strictEqual(createForm.root.querySelector("#pult-ge-cancel").hidden, true,
      "у создания не должно быть «Отмены»");
    assert.strictEqual(createForm.root.querySelector("#pult-ge-save").textContent, "Создать");
    assert.strictEqual(createForm.root.querySelector("#pult-ge-delete").hidden, true);
    groupEdit.close();

    const editForm = groupEdit.buildDom(created.group.id, {});
    assert.strictEqual(editForm.root.querySelector("#pult-ge-cancel").hidden, false,
      "у редактирования «Отмена» должна остаться");
    groupEdit.close();
  });

  test("B02: «Отмена» и «Удалить группу» — подтверждения и выход из режима", async function () {
    // --- «Отмена» ---------------------------------------------------------
    store.resetAll();
    const stationA = store.state.stations[0];
    const stationB = store.state.stations[1];
    const created = store.addGroup({ name: "B02-отмена", stationIds: [stationA.id] });
    assert.ok(created.ok);
    const groupId = created.group.id;
    confirmCalls.length = 0;
    confirmResult = false;

    const env = buildContext();
    groupEdit.init(env.ctx);

    // Без изменений — подтверждение не спрашивается, редактор закрывается.
    const clean = groupEdit.buildDom(groupId, {});
    fire(clean.root.querySelector("#pult-ge-cancel"), "click");
    assert.strictEqual(groupEdit.isOpen(), false, "без изменений отмена должна закрывать сразу");
    assert.strictEqual(confirmCalls.length, 0, "не должно быть подтверждения без изменений");
    assert.strictEqual(store.getGroup(groupId).stationIds.length, 1);

    // С изменениями и отказом — редактор остаётся, состав не меняется.
    const dirty = groupEdit.buildDom(groupId, {});
    fire(dirty.root.querySelector('[data-station-id="' + stationB.id + '"]'), "click");
    fire(dirty.root.querySelector("#pult-ge-cancel"), "click");
    assert.strictEqual(confirmCalls.length, 1, "должно быть подтверждение при изменениях");
    await Promise.resolve();
    assert.strictEqual(groupEdit.isOpen(), true, "отказ должен оставить редактор открытым");
    assert.strictEqual(store.getGroup(groupId).stationIds.length, 1, "состав не должен меняться");

    // Согласие — редактор закрывается, несохранённые изменения теряются.
    confirmResult = true;
    fire(dirty.root.querySelector("#pult-ge-cancel"), "click");
    assert.strictEqual(confirmCalls.length, 2, "второй запрос подтверждения");
    await Promise.resolve();
    assert.strictEqual(groupEdit.isOpen(), false, "согласие должно закрыть редактор");
    assert.strictEqual(store.getGroup(groupId).stationIds.length, 1,
      "несохранённый состав отброшен");

    // --- «Удалить группу» -------------------------------------------------
    store.resetAll();
    const stationX = store.state.stations[0];
    const createdGroup = store.addGroup({ name: "B02-удал", stationIds: [stationX.id] });
    assert.ok(createdGroup.ok);
    const deleteId = createdGroup.group.id;
    confirmCalls.length = 0;
    confirmResult = true;
    toasts.length = 0;

    const built = groupEdit.buildDom(deleteId, {});

    // Клик по кнопке сразу спрашивает подтверждение (синхронно до await).
    fire(built.root.querySelector("#pult-ge-delete"), "click");
    assert.strictEqual(confirmCalls.length, 1, "подтверждение не запросовано");
    assert.strictEqual(confirmCalls[0].title, "Удалить группу?");
    assert.strictEqual(confirmCalls[0].confirmLabel, "Удалить группу");

    await Promise.resolve();
    assert.strictEqual(groupEdit.isOpen(), false, "редактор должен закрыться после удаления");
    assert.strictEqual(store.getGroup(deleteId), null, "группа должна быть удалена");
    // Станция осталась в коллекции; тост об удалении показан.
    assert.ok(store.findStation(stationX.id), "станция должна остаться");
    assert.ok(toasts.some(function (t) {
      return t.message.indexOf("B02-удал") !== -1;
    }), "нет тоста об удалении группы");

    groupEdit.close();
    groupEdit.dispose();
  });

  /* ------------------------------------------------------------------------
     №20 (замечание владельца): создание группы открывается КОНТЕНТНЫМ
     СЛОЕМ #pult-panel-layer в #pult-main, как редактирование и «Все
     станции». Проверяем реальный маршрут open(null) → слой: заголовок,
     тело, «Создать», «Отмена», успешное создание; модалка
     #pult-panel-modal не открывается, основной экран уходит в
     .pult-main--layered.
     Изолированный модуль (delete require.cache) не трогает синглтон B02:
     его асинхронные продолжения после await продолжают жить.
     ------------------------------------------------------------------------ */

  test("№20: создание группы открывается контентным слоем, как редактирование", function () {
    // Окружение контроллера: настоящая разметка модалки в FakeNode-DOM.
    const pultRoot = new FakeNode("div");
    pultRoot.setAttribute("id", "pult-root");
    const menu = new FakeNode("div");
    menu.setAttribute("id", "pult-menu");
    menu.hidden = true;
    pultRoot.appendChild(menu);
    const main = new FakeNode("main");
    main.setAttribute("id", "pult-main");
    pultRoot.appendChild(main);
    const player = new FakeNode("footer");
    player.setAttribute("id", "pult-player");
    pultRoot.appendChild(player);
    const status = new FakeNode("footer");
    status.setAttribute("id", "pult-status");
    pultRoot.appendChild(status);

    const panelModal = new FakeNode("div");
    panelModal.setAttribute("id", "pult-panel-modal");
    panelModal.setAttribute("class", "modal pult-modal");
    panelModal.hidden = true;
    const panelBody = new FakeNode("div");
    panelBody.setAttribute("id", "pult-panel-body");
    const panelTitle = new FakeNode("h2");
    panelTitle.setAttribute("id", "pult-panel-title");
    const panelSubtitle = new FakeNode("p");
    panelSubtitle.setAttribute("id", "pult-panel-subtitle");
    const panelActions = new FakeNode("div");
    panelActions.setAttribute("id", "pult-panel-actions");
    panelModal.appendChild(panelTitle);
    panelModal.appendChild(panelSubtitle);
    panelModal.appendChild(panelActions);
    panelModal.appendChild(panelBody);
    pultRoot.appendChild(panelModal);

    const docBody = new FakeNode("body");
    docBody.appendChild(pultRoot);
    const docElement = new FakeNode("html");
    docElement.appendChild(docBody);
    function docQueryAll(selector) {
      const found = [];
      (function walk(node) {
        node.children.forEach(function (child) {
          if (child.matches(selector)) found.push(child);
          walk(child);
        });
      })(docElement);
      return found;
    }

    const savedDocument = global.document;
    global.document = {
      body: docBody,
      documentElement: docElement,
      addEventListener: function () {},
      removeEventListener: function () {},
      createElement: function (tag) { return new FakeNode(tag); },
      createTextNode: function (text) {
        const node = new FakeNode("#text");
        node._text = String(text == null ? "" : text);
        return node;
      },
      createDocumentFragment: function () {
        const fragment = new FakeNode("#document-fragment");
        fragment.__isFragment = true;
        return fragment;
      },
      querySelectorAll: docQueryAll,
      querySelector: function (selector) {
        const found = docQueryAll(selector);
        return found.length ? found[0] : null;
      },
      get activeElement() { return null; },
    };

    const savedGroupEdit = MR.pult.groupEdit;
    delete require.cache[require.resolve(path.join(root, "js/ui/pult/group-edit.js"))];
    require(path.join(root, "js/ui/pult/group-edit.js"));
    loadPultController();
    const isolatedGroupEdit = MR.pult.groupEdit;
    const pult = MR.pult;

    try {
      pult.init();
      // Контроллер сам инициализирует groupEdit (init(ctx)) и активирует
      // представление — как в приложении.
      assert.strictEqual(MR.layouts.isActive("console"), true, "«Пульт» должен быть активен");
      // Без store.resetAll(): у общего стора могут быть подписки B02-теста
      // (его async-продолжение после await читает свои группы), сброс
      // закрыл бы его редактор через событие «группа удалена».
      const baselineGroups = store.state.groups.slice();
      store.state.groups.forEach(function () { return null; });
      const ownGroupsBefore = store.state.groups.length;

      // Создание (groupId = null) — тот же контентный слой, что у правки.
      assert.strictEqual(isolatedGroupEdit.open(null), true, "open(null) должен открываться");
      const layer = main.querySelector("#pult-panel-layer");
      assert.ok(layer, "контентный слой #pult-panel-layer не создан в #pult-main");
      assert.strictEqual(layer.hidden, false, "слой должен быть видим");
      const layerBody = layer.querySelector("#pult-layer-body");
      assert.ok(layerBody, "нет тела слоя #pult-layer-body");
      assert.strictEqual(main.classList.contains("pult-main--layered"), true,
        "основной экран должен уйти в контентный слой");
      assert.strictEqual(MR.modal.isOpen(panelModal), false,
        "модалка #pult-panel-modal не должна открываться в основном пути");
      assert.strictEqual(layer.querySelector("#pult-layer-title").textContent, "Новая группа",
        "заголовок слоя не про создание");
      // 3.18.11: заголовок режима — только в шапке слоя, в контенте его нет
      // (иначе «Новая группа»/«Редактирование группы» дублировались).
      assert.strictEqual(layerBody.querySelector("#pult-ge-title"), null,
        "в контенте вернулся дублирующий заголовок режима");
      assert.ok(layerBody.querySelector("#pult-ge-list"),
        "контент редактора не смонтирован в тело слоя");
      assert.strictEqual(layerBody.querySelector("#pult-ge-save").textContent, "Создать",
        "кнопка сохранения не «Создать»");
      assert.strictEqual(layerBody.querySelector("#pult-ge-delete").hidden, true,
        "у новой группы не должно быть «Удалить группу»");
      assert.strictEqual(MR.domHost.isMounted("group-edit"), true,
        "контейнер не перенесён через domHost");

      // Группа в сторе не появилась до «Создать».
      assert.strictEqual(store.state.groups.length, ownGroupsBefore,
        "группа не должна создаться до сохранения");

      // B27: у создания «Отмены» нет — панель закрывает Esc (без правок
      // подтверждение не спрашивается), тело очищается, состояние чистое.
      assert.strictEqual(layerBody.querySelector("#pult-ge-cancel").hidden, true,
        "у создания не должно быть «Отмены»");
      // B27: «Отмены» у создания нет — закрываем штатным путём (Esc/крестик
      // в модалке ведут сюда же). Без правок подтверждение не спрашивается.
      isolatedGroupEdit.close();
      assert.strictEqual(layer.hidden, true, "слой не закрыт после Esc");
      assert.strictEqual(isolatedGroupEdit.isOpen(), false, "редактор не закрылся после Esc");
      assert.strictEqual(layerBody.children.length, 0, "тело слоя не очищено");
      assert.strictEqual(store.state.groups.length, ownGroupsBefore,
        "группа не должна создаться при отмене");

      // Пустое имя — валидация стора, панель остаётся открытой (№22/№20).
      assert.strictEqual(isolatedGroupEdit.open(null), true, "повторное открытие для валидации");
      assert.strictEqual(layer.hidden, false, "слой не переоткрылся");
      fire(layerBody.querySelector("#pult-ge-save"), "click");
      const errorBox = layerBody.querySelector("#pult-ge-error");
      assert.strictEqual(errorBox.hidden, false, "пустое имя не показало ошибку");
      assert.strictEqual(store.state.groups.length, ownGroupsBefore,
        "«Сохранить» с пустым именем не должен создавать группу");
      assert.strictEqual(layer.hidden, false,
        "слой не должен закрываться при ошибке валидации");

      // Успешное создание из панели: группа в сторе, панель закрыта.
      const nameField = layerBody.querySelector("#pult-ge-name");
      nameField.value = "№20-группа";
      fire(layerBody.querySelector("#pult-ge-save"), "click");
      assert.strictEqual(store.state.groups.length, ownGroupsBefore + 1,
        "группа не создана из панели");
      const created20 = store.state.groups[store.state.groups.length - 1];
      assert.strictEqual(created20.name, "№20-группа");
      assert.strictEqual(layer.hidden, true,
        "слой не закрыт после успешного создания");
      assert.strictEqual(isolatedGroupEdit.isOpen(), false, "редактор не закрылся после создания");

      isolatedGroupEdit.close();
      // Прибираем за собой: свою группу убираем, стор возвращаем к исходному.
      if (store.getGroup(created20.id)) store.deleteGroup(created20.id);
      assert.strictEqual(store.state.groups.length, ownGroupsBefore,
        "созданная группа не убрана — сломает замеры других тестов");
      void baselineGroups;
    } finally {
      // Изолированный модуль и контроллер освобождаются полностью: синглтон
      // B02 (savedGroupEdit) не пострадал — его async-тест продолжается.
      if (typeof isolatedGroupEdit.dispose === "function") isolatedGroupEdit.dispose();
      if (typeof pult.dispose === "function") pult.dispose();
      MR.pult.groupEdit = savedGroupEdit;
      global.document = savedDocument;
    }
  });
}

/* ---- B04: настройки в панельном слое (изолировано IIFE) ---- */
(function (test, MR, store, config, assert, read, fs, path, root, pending, failures, passed, global, require) {
"use strict";
/* --------------------------------------------------------------------------
   8.7. Настройки «Пульта» в панельном слое (B04): статические контракты
   -------------------------------------------------------------------------- */

test("B21/B04 статика: настройки — состояние навигации, слой без «Назад»", () => {
  const settingsLayerSrc = pultIndexJs.slice(
    pultIndexJs.indexOf("function openSettingsLayer"),
    pultIndexJs.indexOf("function openStatsLayer")
  );
  assert.ok(settingsLayerSrc, "не найдена функция openSettingsLayer");
  // Контроллер: настройки идут в scope "settings" и контентный слой id "settings".
  assert.ok(/function openSettings[\s\S]{0,700}syncFilters\(\{ scope: "settings"/.test(pultIndexJs),
    "openSettings не переводит state.nav в scope settings");
  assert.ok(/function openSettings[\s\S]{0,900}syncPageLayer\(\)/.test(pultIndexJs),
    "openSettings не синхронизирует слой с состоянием навигации");
  assert.ok(/Pult\.panels\.open\(\{[\s\S]{0,200}id: "settings"/.test(settingsLayerSrc),
    "слой настроек не регистрируется с id \"settings\"");
  assert.ok(/closable:\s*false/.test(settingsLayerSrc),
    "у слоя настроек осталась кнопка «Назад» (B21)");
  assert.ok(pultIndexJs.includes('title: "Настройки пульта"'),
    "нет заголовка слоя «Настройки пульта»");
  assert.ok(/wide:\s*true/.test(settingsLayerSrc),
    "слой настроек не открывается полноширинным (wide: true)");
  // Контент строится в mount через существующую логику pult/settings.js.
  assert.ok(/mount: function[\s\S]{0,300}Pult\.settings\.buildDom\(tab\)/.test(pultIndexJs),
    "mount слоя не строит контент через Pult.settings.buildDom");
  assert.ok(/Pult\.settings\.mountInto\(body/.test(pultIndexJs),
    "mount слоя не переносит контент через mountInto");
  // Закрытие слоя снимает контент и возвращает #bg-gallery.
  assert.ok(/onClose: function[\s\S]{0,200}Pult\.settings\.close\(\)/.test(pultIndexJs),
    "onClose слоя не освобождает настройки");
  // Фолбэк при недоступном слое — модалка (паттерн group-edit.js).
  assert.ok(/Pult\.settings\.open\(tab \|\| settingsTab\)/.test(pultIndexJs),
    "нет фолбэка на модалку #pult-settings-modal");
  // Команда settings:open в «Пульте» ведёт в слой (маршрутизация ui/settings.js).
  const settingsUiJs = read("js/ui/settings.js");
  assert.ok(settingsUiJs.includes('route("openSettings")'));
  assert.ok(settingsUiJs.includes("settings:open-legacy"));
});

test("B04 статика: settings.js строит вкладки/контент как переносимый DOM", () => {
  // Контент — единый узел .pult-settings, переносимый в слой или модалку.
  assert.ok(settingsJs.includes("function buildContentRoot"), "нет buildContentRoot");
  assert.ok(settingsJs.includes('class: "pult-settings"'), "нет корневого узла .pult-settings");
  assert.ok(settingsJs.includes("function buildDom(tab)"), "нет buildDom(tab)");
  assert.ok(settingsJs.includes("function mountInto("), "нет mountInto");
  assert.ok(settingsJs.includes("function unmount()"), "нет unmount");
  assert.ok(settingsJs.includes("function selectTab("), "нет selectTab");
  assert.ok(/function mountInto\(host\)/.test(settingsJs),
    "mountInto должен принимать только host");
  assert.ok(!settingsJs.includes("buildExtraButton"),
    "кнопка дополнительных настроек не удалена");
  assert.ok(!settingsJs.includes("buildExtraButtonDom"),
    "публичный API buildExtraButtonDom не удалён");
  // Вкладки и контент создаются JS (id-контракт сохраняется).
  assert.ok(settingsJs.includes('id: "pult-settings-tabs"'), "вкладки не строятся JS");
  assert.ok(settingsJs.includes('id: "pult-settings-content"'), "контент не строится JS");
  // «Дополнительные настройки…» больше не часть настроек «Пульта».
  assert.ok(!settingsJs.includes("Дополнительные настройки"));
  assert.ok(!settingsJs.includes("openLegacySettings"));
  assert.ok(!menusJs.includes("Дополнительные настройки"));
  assert.ok(menusJs.includes("openGeneralSettings"));
  assert.ok(!menusJs.includes("openLegacySettings"));
  assert.ok(!pultIndexJs.includes("extraNode"), "index.js всё ещё строит extraNode");
  // Фон переносится как раньше.
  assert.ok(settingsJs.includes("mountBackground"));
  assert.ok(settingsJs.includes("releaseBackground"));
  // Модалка-фолбэк жива: open(tab) монтирует контент и открывает её.
  assert.ok(/function open\(tab\)[\s\S]{0,700}MR\.modal\.open\(modal/.test(settingsJs),
    "модалка-фолбэк #pult-settings-modal не открывается");
});

test("3.18.0/3.18.6 статика: области общей модалки и отсутствие вкладки «Общие» в «Пульте»", () => {
  // index.html: табы и две панели `data-settings-scope`, тема в общих.
  assert.ok(index.includes('data-settings-scope="general"'), "нет data-settings-scope=\"general\"");
  assert.ok(index.includes('data-settings-scope="layout"'), "нет data-settings-scope=\"layout\"");
  assert.ok(index.includes('id="settings-panel-general"'), "нет #settings-panel-general");
  assert.ok(index.includes('id="settings-panel-layout"'), "нет #settings-panel-layout");
  assert.ok(index.includes('id="settings-scope-general-tab"'), "нет таба «Общие»");
  assert.ok(index.includes('id="settings-scope-layout-tab"'), "нет таба «Компоновка»");
  assert.ok(index.includes('data-settings-scope-tab="general"'));
  assert.ok(index.includes('data-settings-scope-tab="layout"'));
  assert.ok(index.includes('id="setting-theme"'), "нет #setting-theme");

  // Общие контролы (компоновка, тема) — в general, карточные — в layout.
  const generalStart = index.indexOf('id="settings-panel-general"');
  const layoutStart = index.indexOf('id="settings-panel-layout"');
  const generalPanel = index.slice(generalStart, layoutStart);
  assert.ok(generalPanel.includes('id="setting-layout"'), "компоновка не в общей панели");
  assert.ok(generalPanel.includes('id="setting-theme"'), "тема не в общей панели");
  assert.ok(!generalPanel.includes('id="setting-bg"'), "настройка «Карточек» попала в общие");
  const layoutPanel = index.slice(layoutStart);
  assert.ok(layoutPanel.includes('id="setting-bg"'), "фоновая визуализация не в панели компоновки");
  assert.ok(layoutPanel.includes('id="setting-mini-mode"') && layoutPanel.includes('id="settings-wallpaper"'));

  // ui/settings.js: делегирование табов, клавиатура, тема через themeUI.setMode.
  const uiSettingsJs = read("js/ui/settings.js");
  assert.ok(uiSettingsJs.includes("data-settings-scope-tab"), "нет делегирования табов");
  assert.ok(uiSettingsJs.includes("function applyScope("), "нет applyScope");
  assert.ok(uiSettingsJs.includes('addEventListener("click", onScopeClick)'), "нет клика по табам");
  assert.ok(uiSettingsJs.includes('addEventListener("keydown", onScopeKeydown)'), "нет клавиатуры табов");
  ["ArrowLeft", "ArrowRight", "Home", "End"].forEach(function (key) {
    assert.ok(uiSettingsJs.includes('event.key === "' + key + '"'), "нет клавиши " + key);
  });
  assert.ok(uiSettingsJs.includes('dom.$("#setting-theme")'), "нет #setting-theme");
  assert.ok(/MR\.themeUI\.setMode\(themeSelect\.value, themeSelect\)/.test(uiSettingsJs),
    "тема не идёт через MR.themeUI.setMode");
  assert.ok(/if \(themeSelect\) themeSelect\.value = store\.state\.ui\.theme/.test(uiSettingsJs),
    "syncControls не синхронизирует #setting-theme");
  assert.ok(/applyScope\("general"\)/.test(uiSettingsJs), "окно не открывается на «Общих»");

  // 3.18.6: у настроек «Пульта» нет вкладки/панели «Общие» и монтирования
  // общей панели — она остаётся только в #modal-settings.
  assert.ok(!settingsJs.includes('{ id: "general"'), "вкладка general не удалена");
  assert.ok(!settingsJs.includes("label: \"Общие\""), "осталась подпись вкладки «Общие»");
  assert.ok(!settingsJs.includes('id: "interface"'), "вкладка interface не удалена");
  assert.ok(!settingsJs.includes("function buildGeneral("), "buildGeneral не удалена");
  assert.ok(!settingsJs.includes("function mountGeneral("), "mountGeneral не удалена");
  assert.ok(!settingsJs.includes("function releaseGeneral("), "releaseGeneral не удалена");
  assert.ok(!settingsJs.includes("generalPanel"), "осталась generalPanel");
  assert.ok(!settingsJs.includes("generalSlot"), "остался generalSlot");
  assert.ok(!settingsJs.includes("settings-general"), "осталось монтирование settings-general");
  assert.ok(!settingsJs.includes("settings-panel-general"), "остался поиск общей панели");
  assert.ok(!settingsJs.includes("pult-general-slot"), "остался слот .pult-general-slot");
  assert.ok(!settingsJs.includes("pult-settings-general"), "осталась панель pult-settings-general");
  assert.ok(/visibleTabs\(\)\.some\(function \(tab\) \{ return tab\.id === id; \}\) \? id : "panels"/.test(settingsJs),
    "fallback setTab не на panels");
  assert.ok(/let activeTab = "panels"/.test(settingsJs), "activeTab по умолчанию не panels");
  assert.ok(!/controls\.layout|controls\.theme/.test(settingsJs), "остались controls.layout/theme");

  // Стили: табы областей и адаптация общей панели в «Пульте».
  const componentsCss = read("css/components.css");
  assert.ok(componentsCss.includes(".settings-scope {"), "нет стилей .settings-scope");
  assert.ok(componentsCss.includes(".settings-scope__tab"), "нет стилей .settings-scope__tab");
  assert.ok(/\.settings-scope__tab\[aria-selected="true"\]/.test(componentsCss),
    "нет активного таба области");
  assert.ok(componentsCss.includes("var(--accent)"), "табы без токена акцента");
  assert.ok(componentsCss.includes('html[data-theme="light"] .settings-scope__tab'),
    "нет светлой пары табов");
  assert.ok(!pultCss.includes(".pult-general"), "остались стили .pult-general");
  assert.ok(!pultCss.includes("pult-general-slot"), "остались стили слота .pult-general-slot");
});

test("3.18.3 статика: минималистичный режим — производное свойство «Карточек»", () => {
  // index.html: строка режима — внутри #settings-panel-layout и вне #settings-panel-general,
  // сразу после «Визуализации потока» (#setting-mini-mode).
  const generalIdx = index.indexOf('id="settings-panel-general"');
  const layoutIdx = index.indexOf('id="settings-panel-layout"');
  const miniIdx = index.indexOf('id="setting-mini-mode"');
  const perfRowIdx = index.indexOf('for="setting-perf-mode"');
  const perfInputIdx = index.indexOf('id="setting-perf-mode"');
  const opacityIdx = index.indexOf('id="setting-panel-opacity"');
  assert.ok(generalIdx !== -1 && layoutIdx > generalIdx, "области настроек не найдены");
  assert.ok(perfRowIdx !== -1 && perfInputIdx !== -1, "нет строки/чекбокса #setting-perf-mode");
  assert.ok(perfRowIdx > layoutIdx,
    "строка for=\"setting-perf-mode\" осталась вне #settings-panel-layout");
  assert.ok(perfRowIdx > miniIdx && perfRowIdx < opacityIdx,
    "строка режима должна идти сразу после #setting-mini-mode в секции «Карточек»");
  const perfRowHtml = index.slice(perfRowIdx, perfInputIdx + 200);
  assert.ok(perfRowHtml.includes("Настройка компоновки «Карточки»"),
    "подсказка строки не называет её настройкой «Карточек»");

  // performance.js: доступность — из capabilities().perfMode (без литералов
  // компоновок), активность — производное состояние без записи в стор.
  const performanceJs = read("js/ui/performance.js");
  assert.ok(performanceJs.includes("function isAvailable()"), "нет isAvailable()");
  assert.ok(performanceJs.includes("store.isPerfModeAvailable()"),
    "isAvailable() не спрашивает доступность у стора");
  assert.ok(!/["']console["']|["']cards["']/.test(performanceJs),
    "performance.js знает название компоновки литералом");
  assert.ok(performanceJs.includes("store.isPerfModeActive()"),
    "apply() не использует производное состояние");
  assert.ok(!performanceJs.includes("store.setPerfMode(false)"),
    "смена компоновки пишет в стор");
  assert.ok(!performanceJs.includes("Минималистичный режим доступен только в компоновке «Карточки»."),
    "остался info-тост-заглушка для «Пульта»");
  assert.ok(!performanceJs.includes("checkbox.disabled"),
    "чекбокс блокируется вместо скрытия строки");
  assert.ok(performanceJs.includes("row.hidden = !isAvailable()"),
    "строка режима не скрывается в неподдерживающей компоновке");
  assert.ok(performanceJs.includes('MR.commands.register("ui:perf-mode", toggle)'),
    "ui:perf-mode не зарегистрирована");
  assert.ok(performanceJs.includes("MR.layouts.onChange(apply)"),
    "режим не переприменяется после смены компоновки");

  // В палитре нет пункта режима там, где компоновка его не поддерживает.
  const paletteJs = read("js/ui/command-palette.js");
  assert.ok(paletteJs.includes("store.isPerfModeAvailable()") &&
    paletteJs.includes('command.id !== "ui:perf-mode"'),
    "палитра не скрывает пункт минималистичного режима");

  // В стор — единая точка активности и сохранённое предпочтение.
  const stateJs = read("js/core/state.js");
  assert.ok(/function isPerfModeActive\(\)[\s\S]{0,200}isPerfModeAvailable/.test(stateJs),
    "нет store.isPerfModeActive = ui.perfMode && доступность");
  assert.ok(stateJs.includes("isPerfModeActive: isPerfModeActive"),
    "store.isPerfModeActive не экспортирован");

  // У «Пульта» нет отдельного минималистичного оформления.
  assert.ok(!pultCss.includes(".pult--perf"), ".pult--perf остался в console.css");

// Capability perfMode: «Карточки» true, «Пульт»/база false.
assert.ok(read("js/ui/layouts/cards.js").includes("perfMode: true"),
  "cards.capabilities.perfMode не true");
assert.ok(read("js/ui/layouts/console.js").includes("perfMode: false"),
  "console.capabilities.perfMode не false");
assert.ok(read("js/ui/layouts/manager.js").includes("perfMode: false"),
  "EMPTY_CAPS не содержит perfMode: false");
});

test("B04 статика: библиотека подсвечивает активную вкладку при открытом слое", () => {
  // Универсальный механизм подсветки — контракт B04/B05 (T11: panels.js).
  assert.ok(pultPanelsJs.includes("function updateOpenPanelHighlight"),
    "слой не управляет подсветкой data-pult-open кнопки");
  assert.ok(pultPanelsJs.includes('sidebar.querySelectorAll("[data-pult-open]")'),
    "подсветка ищет кнопки data-pult-open в #pult-sidebar");
  assert.ok(/classList\.toggle\("is-active"/.test(pultPanelsJs),
    "подсветка не ставит .is-active");
  assert.ok(/aria-current/.test(pultPanelsJs), "подсветка не ставит aria-current");
  // Кнопка настроек в библиотеке (разметка).
  assert.ok(index.includes('data-pult-open="settings"'));
  assert.ok(pultCss.includes(".pult-tree__item.is-active"));
  // Подсветка снимается при закрытии слоя (до сброса id).
  assert.ok(/closePanelLayer[\s\S]{0,300}updateOpenPanelHighlight\(false\)/.test(pultPanelsJs),
    "закрытие слоя не снимает подсветку");
  // №19: одна активная вкладка — при открытом слое категория/группа
  // библиотеки гаснет, при закрытии возвращается.
  assert.ok(pultPanelsJs.includes("function refreshLibraryTabs"),
    "контроллер не синхронизирует подсветку категории со слоем (№19)");
  assert.ok(/updateOpenPanelHighlight\(true\);[\s\S]{0,200}refreshLibraryTabs\(\)/.test(pultPanelsJs),
    "открытие слоя не гасит категорию библиотеки (№19)");
  assert.ok(/layerState\.id = null;[\s\S]{0,400}refreshLibraryTabs\(\)/.test(pultPanelsJs),
    "закрытие слоя не возвращает подсветку категории (№19)");
  assert.ok(libraryJs.includes("function refreshActive"),
    "библиотека не умеет точечно гасить подсветку категории (№19)");
  assert.ok(libraryJs.includes("contentLayerOpen"),
    "render библиотеки не учитывает открытый контентный слой (№19)");
  assert.ok(libraryJs.includes("Pult.panels.isOpen"),
    "библиотека не спрашивает слой у Pult.panels (№19)");
});

test("B26: подсветка строки группы — общая полоса с кнопкой ✎", () => {
  const block = (pattern) => {
    const match = pultCss.match(pattern);
    return match ? match[0] : "";
  };

  // Hover/focus-within подсвечивают КОНТЕЙНЕР строки, а не только .pult-group__main.
  const hover = block(/\.pult-group:hover,\s*\.pult-group:focus-within\s*\{[^}]*\}/);
  assert.ok(hover, "нет общего правила hover/focus-within для .pult-group");
  assert.ok(/background:\s*var\(--pult-hover\)/.test(hover),
    "hover/focus-within не красят фон строки группы");
  assert.ok(!/\.pult-group__main:hover\s*\{/.test(pultCss),
    "подсветка hover всё ещё висит на .pult-group__main");

  // Активная и редактируемая строки — тоже цельная полоса.
  const active = block(/\.pult-group\.is-active\s*\{[^}]*\}/);
  assert.ok(/background:\s*var\(--pult-active\)/.test(active),
    ".is-active не красит контейнер строки");
  const editing = block(/\.pult-group\.is-editing\s*\{[^}]*\}/);
  assert.ok(/background:\s*var\(--pult-accent-soft\)/.test(editing),
    ".is-editing не красит контейнер строки");
  assert.ok(/box-shadow:\s*inset 2px 0 0 var\(--pult-accent\)/.test(editing),
    ".is-editing потерял акцентную кромку на строке");
  const activeMain = block(/\.pult-group\.is-active \.pult-group__main\s*\{[^}]*\}/);
  assert.ok(!/background:/.test(activeMain),
    "фон .is-active остался на части строки (.pult-group__main)");
  const editingMain = block(/\.pult-group\.is-editing \.pult-group__main\s*\{[^}]*\}/);
  assert.ok(!/background:/.test(editingMain),
    "фон .is-editing остался на части строки (.pult-group__main)");

  // Левая часть прозрачна и наследует радиус строки — фон идёт от контейнера.
  const main = block(/^\.pult-group__main\s*\{[^}]*\}/m);
  assert.ok(/background:\s*transparent/.test(main),
    ".pult-group__main должен быть прозрачным (фон — у строки)");
  assert.ok(/border-radius:\s*inherit/.test(main),
    ".pult-group__main не наследует радиус строки");
  assert.ok(/^\.pult-group\s*\{[^}]*border-radius:/m.test(pultCss),
    "у контейнера .pult-group нет общего радиуса");

  // Кнопка ✎ видна при hover/focus и не рисует отдельный круг поверх полосы.
  const showEdit = block(/\.pult-group:hover \.pult-group__edit,\s*\.pult-group:focus-within \.pult-group__edit\s*\{[^}]*\}/);
  assert.ok(/opacity:\s*1/.test(showEdit),
    "кнопка ✎ не появляется при hover/focus-within");
  assert.ok(/\.pult-group \.pult-group__edit:hover[^{]*\{[^}]*background:\s*transparent/.test(pultCss),
    "кнопка ✎ рисует собственный фон поверх подсвеченной строки");
  assert.ok(libraryJs.includes("pult-group__edit"),
    "в библиотеке нет кнопки .pult-group__edit");
  assert.ok(libraryJs.includes('"aria-label": "Редактировать группу "'),
    "у кнопки ✎ потерян aria-label");
  assert.ok(/class:\s*"pult-group"\s*\+/.test(libraryJs) &&
    libraryJs.includes('" is-active"') && libraryJs.includes('" is-editing"'),
    "состояния is-active/is-editing не ставятся на контейнер строки");
});

test("B11: число группы прижато к правому краю, как числа библиотеки", () => {
  const block = (pattern) => {
    const match = pultCss.match(pattern);
    return match ? match[0] : "";
  };

  // Контейнер — якорь для абсолютной кнопки ✎.
  const group = block(/^\.pult-group\s*\{[^}]*\}/m);
  assert.ok(/position:\s*relative/.test(group),
    ".pult-group не позиционирован — абсолютному ✎ нет якоря");
  assert.ok(/--pult-group-count-yield:\s*21px/.test(group),
    "нет CSS-переменной запаса для уступающего числа");

  // Кнопка ✎ — абсолютный оверлей правого угла, НЕ flex-слот строки:
  // в покое число доходит до той же правой вертикали, что у .pult-tree__item.
  const edit = block(/^\.pult-group__edit\s*\{[^}]*\}/m);
  assert.ok(/position:\s*absolute/.test(edit),
    "кнопка ✎ осталась в потоке — резервирует слот у числа");
  assert.ok(/right:\s*0/.test(edit), "кнопка ✎ не у правого края строки");
  assert.ok(!/flex:\s*0 0 auto/.test(edit),
    "кнопка ✎ вернула flex-слот");

  // Паддинг строки группы: 4px (список) + 8px = 12px от края сайдбара,
  // та же вертикаль чисел, что у .pult-tree__item (padding: 0 12px).
  const main = block(/^\.pult-group__main\s*\{[^}]*\}/m);
  assert.ok(/padding:\s*0 8px/.test(main),
    "строка группы не делит 12px-вертикаль чисел с .pult-tree__item");

  // Число уступает место видимому ✎, но только когда он реально виден.
  const yieldCount = block(/\.pult-group:hover \.pult-group__count,\s*\.pult-group:focus-within \.pult-group__count,\s*\.pult-group\.is-editing \.pult-group__count\s*\{[^}]*\}/);
  assert.ok(/margin-right:\s*var\(--pult-group-count-yield\)/.test(yieldCount),
    "число не уступает место видимому ✎");

  // На касании ✎ виден всегда — число постоянно уступает.
  const touchBlock = pultCss.match(/@media \(hover:\s*none\)\s*\{[\s\S]*?\n\}/);
  assert.ok(touchBlock && /margin-right:\s*var\(--pult-group-count-yield\)/.test(touchBlock[0]),
    "на touch-устройствах число не уступает постоянному ✎");

  // На ≤600px кнопка 28px (.pult-iconbtn) — запас шире. Блоков с этим
  // брейкпоинтом несколько: проверяем тело каждого (баланс скобок).
  function mediaBody(text, probe) {
    const bodies = [];
    let at = text.indexOf(probe);
    while (at !== -1) {
      const open = text.indexOf("{", at);
      if (open === -1) break;
      let depth = 0;
      for (let i = open; i < text.length; i += 1) {
        if (text[i] === "{") depth += 1;
        else if (text[i] === "}") {
          depth -= 1;
          if (depth === 0) { bodies.push(text.slice(open + 1, i)); break; }
        }
      }
      at = text.indexOf(probe, at + probe.length);
    }
    return bodies;
  }
  const narrowBodies = mediaBody(pultCss, "@media (max-width: 600px)");
  assert.ok(narrowBodies.some((body) => /--pult-group-count-yield:\s*27px/.test(body)),
    "на узком экране запас числа не подстроен под 28px-кнопку");

  // Разметка числа не изменилась — это чисто CSS-механика.
  assert.ok(libraryJs.includes("pult-group__count"),
    "в библиотеке нет числа .pult-group__count");
});

test("B04 статика: isOverlayOpen учитывает слой с настройками, CSS — слой", () => {
  // isOverlayOpen учитывает Pult.panels.isOpen() (T11) — слой настроек тоже.
  assert.ok(/isOverlayOpen[\s\S]{0,200}Pult\.panels\.isOpen\(\)/.test(pultIndexJs),
    "isOverlayOpen не учитывает панельный слой");
  // Слой настроек: контент .pult-settings в .pult-layer__body без max-height.
  assert.ok(pultCss.includes(".pult-layer__body .pult-settings"));
  assert.ok(pultCss.includes(".pult-layer__body .pult-settings__content"));
  // B25: на десктопе вкладки — вертикальная колонка слева (см. отдельный тест).
  assert.ok(/\.pult-layer__body \.pult-settings__tabs\s*\{[^}]*flex-direction:\s*column/.test(pultCss),
    "вкладки в слое не вертикальны на десктопе (B25)");
  assert.ok(pultCss.includes("@media (max-width: 760px)"),
    "нет мобильного media-блока ≤760px (B25)");
  // Фолбэк-модалка осталась в разметке.
  assert.ok(index.includes('id="pult-settings-modal"'));
  assert.ok(index.includes('id="pult-settings-body"'));
});

test("B25: вкладки настроек — колонка слева на десктопе, полоса сверху на телефоне", () => {
  /* Достаёт тело правила/медиа-блока по первому селектору/маркеру. */
  function blockBody(text, probe) {
    const at = text.indexOf(probe);
    if (at === -1) return null;
    const open = text.indexOf("{", at);
    if (open === -1) return null;
    let depth = 0;
    for (let i = open; i < text.length; i += 1) {
      if (text[i] === "{") depth += 1;
      else if (text[i] === "}") {
        depth -= 1;
        if (depth === 0) return text.slice(open + 1, i);
      }
    }
    return null;
  }

  // Десктоп: колонка слева, залипает при прокрутке, ширина 180–220px.
  const desktopTabs = blockBody(pultCss, ".pult-layer__body .pult-settings__tabs {");
  assert.ok(desktopTabs, "нет правила вкладок слоя настроек");
  assert.ok(/flex-direction:\s*column/.test(desktopTabs),
    "B25: на десктопе вкладки должны быть колонкой");
  assert.ok(/position:\s*sticky/.test(desktopTabs),
    "B25: колонка вкладок должна быть sticky");
  const width = desktopTabs.match(/flex:\s*0 0 (\d+)px/);
  assert.ok(width, "B25: не задана ширина колонки вкладок");
  const px = Number(width[1]);
  assert.ok(px >= 180 && px <= 220, "B25: ширина колонки " + px + "px вне 180–220px");
  // Контент справа занимает остаток ширины, без своего max-height.
  assert.ok(/\.pult-layer__body \.pult-settings\s*\{[^}]*align-items:\s*stretch/.test(pultCss),
    "B25: контент не растянут на остаток ширины");

  // Телефон: тот же компонент — горизонтальная полоса сверху, без боковой полосы.
  const b25At = pultCss.indexOf("B25: ≤760px");
  assert.notStrictEqual(b25At, -1, "B25: нет комментария мобильного блока");
  const mobileAt = pultCss.indexOf("@media (max-width: 760px)", b25At);
  assert.notStrictEqual(mobileAt, -1, "B25: нет @media (max-width: 760px)");
  const mobileBlock = blockBody(pultCss.slice(mobileAt), "@media (max-width: 760px)");
  assert.ok(mobileBlock, "B25: пустой мобильный блок");
  assert.ok(/flex-direction:\s*row/.test(mobileBlock),
    "B25: на телефоне вкладки должны идти строкой");
  assert.ok(/position:\s*static/.test(mobileBlock),
    "B25: на телефоне колонка не должна залипать");
  assert.ok(/border-left:\s*0/.test(mobileBlock),
    "B25: на телефоне у вкладки не должно быть боковой полосы");
  assert.ok(/border-left-color:\s*transparent/.test(mobileBlock),
    "B25: активная вкладка не должна красить левую границу");
  assert.ok(/border-bottom-color:\s*var\(--pult-accent\)/.test(mobileBlock),
    "B25: активная вкладка на телефоне не отмечена снизу");
  // Старый индикатор-полоска слева на мобильном не возвращается.
  assert.ok(!/border-left-color:\s*var\(--pult-accent\)/.test(mobileBlock),
    "B25: на телефоне остался border-left-индикатор");

  // Клавиатура: вертикальная колонка листается вверх/вниз, фокус — источник.
  assert.ok(settingsJs.includes("ArrowUp") && settingsJs.includes("ArrowDown"),
    "B25: клавиатура не поддерживает Up/Down для вертикальных вкладок");
  assert.ok(/getAttribute\(\s*"data-pult-settings-tab"\s*\)/.test(settingsJs),
    "B25: стрелки считаются не от вкладки в фокусе");
});

/* --------------------------------------------------------------------------
   8.8. B04: настройки в панельном слое — поведение (FakeNode-DOM)
   Локальное окружение envS (Proxy-dataset как у B02/B05): pult/settings.js
   строит DOM через dom.el(dataset: …), селекторы по [data-section] и
   [data-pult-settings-tab] должны находить узлы.
   -------------------------------------------------------------------------- */

const envS = (function () {
  function camelToKebab(text) {
    return String(text).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  }

  class ClassList {
    constructor(owner) { this.set = new Set(); this.owner = owner || null; }
    sync() {
      if (this.owner && this.owner.attrs) {
        this.owner.attrs.class = Array.from(this.set).join(" ");
      }
    }
    add(name) { this.set.add(String(name)); this.sync(); }
    remove(name) { this.set.delete(String(name)); this.sync(); }
    toggle(name, force) {
      name = String(name);
      const has = this.set.has(name);
      const next = force === undefined ? !has : Boolean(force);
      if (next) this.set.add(name); else this.set.delete(name);
      this.sync();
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
      const attrRe = /\[([A-Za-z-]+)(?:(~?=)"([^"]*)")?\]/g;
      while ((match = idRe.exec(part))) tokens.push({ type: "attr", name: "id", op: "=", value: match[1] });
      while ((match = classRe.exec(part))) tokens.push({ type: "class", name: match[1] });
      while ((match = attrRe.exec(part))) {
        tokens.push({ type: "attr", name: match[1], op: match[2], value: match[3] });
      }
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

  let activeNode = null;
  const docListeners = {};

  class FakeNode {
    constructor(tagName) {
      this.tagName = String(tagName || "div").toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = {};
      this.classList = new ClassList(this);
      this.style = {};
      this.disabled = false;
      this.hidden = false;
      this.inert = false;
      this.checked = false;
      this.value = "";
      this._text = "";
      this._listeners = {};

      // textContent как accessor: setter с "" сбрасывает детей (контейнеры
      // очищаются присвоением ""), getter агрегирует детей как в DOM.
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
      this.dataset = new Proxy({}, {
        get(target, prop) {
          if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop];
          return self.getAttribute(camelToKebab(prop));
        },
        set(target, prop, value) {
          target[prop] = value;
          self.setAttribute("data-" + camelToKebab(prop), String(value));
          return true;
        },
      });
    }
    get className() { return Array.from(this.classList.set).join(" "); }
    set className(value) {
      this.classList = new ClassList(this);
      String(value).split(/\s+/).filter(Boolean).forEach((name) => this.classList.add(name));
    }
    appendChild(node) {
      if (!node) return node;
      if (node.__isFragment) {
        node.children.slice().forEach((fragmentChild) => this.appendChild(fragmentChild));
        node.children = [];
        return node;
      }
      if (node.parentNode && node.parentNode !== this) node.parentNode.removeChild(node);
      const existing = this.children.indexOf(node);
      if (existing !== -1) this.children.splice(existing, 1);
      node.parentNode = this;
      this.children.push(node);
      return node;
    }
    insertBefore(node, ref) {
      if (node.parentNode && node.parentNode !== this) node.parentNode.removeChild(node);
      const existing = this.children.indexOf(node);
      if (existing !== -1) this.children.splice(existing, 1);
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
      const key = String(name);
      this.attrs[key] = String(value);
      if (key === "class") {
        this.classList.set.clear();
        String(value).split(/\s+/).filter(Boolean).forEach((token) => this.classList.set.add(token));
      }
    }
    removeAttribute(name) {
      const key = String(name);
      delete this.attrs[key];
      if (key === "class") this.classList.set.clear();
    }
    addEventListener(type, handler) {
      (this._listeners[type] = this._listeners[type] || []).push(handler);
    }
    removeEventListener(type, handler) {
      const list = this._listeners[type] || [];
      const index = list.indexOf(handler);
      if (index !== -1) list.splice(index, 1);
    }
    focus() { activeNode = this; }
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 };
    }
    getClientRects() { return [this.getBoundingClientRect()]; }
  }

  class FakeDocument {
    constructor(nodes) {
      this.documentElement = nodes.documentElement;
      this.body = nodes.body;
    }
    addEventListener(type, handler) {
      (docListeners[type] = docListeners[type] || []).push(handler);
    }
    removeEventListener(type, handler) {
      const list = docListeners[type] || [];
      const index = list.indexOf(handler);
      if (index !== -1) list.splice(index, 1);
    }
    createElement(tag) { return new FakeNode(tag); }
    createTextNode(text) {
      const node = new FakeNode("#text");
      node.textContent = String(text);
      return node;
    }
    createDocumentFragment() {
      const fragment = new FakeNode("#document-fragment");
      fragment.__isFragment = true;
      return fragment;
    }
    get activeElement() { return activeNode; }
    querySelectorAll(selector) {
      const found = [];
      (function walk(node) {
        if (node.matches(selector)) found.push(node);
        node.children.forEach(function (child) { walk(child); });
      })(this.documentElement);
      return found;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }

  const root = new FakeNode("div");
  root.setAttribute("id", "pult-root");
  const menu = new FakeNode("div");
  menu.setAttribute("id", "pult-menu");
  menu.hidden = true;
  root.appendChild(menu);
  const topbar = new FakeNode("header");
  topbar.setAttribute("id", "pult-topbar");
  root.appendChild(topbar);
  const main = new FakeNode("main");
  main.setAttribute("id", "pult-main");
  root.appendChild(main);
  const sidebar = new FakeNode("aside");
  sidebar.setAttribute("id", "pult-sidebar");
  root.appendChild(sidebar);
  const actionsBox = new FakeNode("div");
  sidebar.appendChild(actionsBox);
  ["equalizer", "recordings", "stats", "settings"].forEach(function (kind) {
    const button = new FakeNode("button");
    button.setAttribute("type", "button");
    button.setAttribute("class", "pult-tree__item");
    button.setAttribute("data-pult-open", kind);
    actionsBox.appendChild(button);
  });
  const player = new FakeNode("footer");
  player.setAttribute("id", "pult-player");
  root.appendChild(player);
  const status = new FakeNode("footer");
  status.setAttribute("id", "pult-status");
  root.appendChild(status);

  // Модалка-фолбэк и её контейнер: как в index.html — внутри #pult-root,
  // поэтому settings.init находит их через ctx.root.
  const settingsModal = new FakeNode("div");
  settingsModal.setAttribute("id", "pult-settings-modal");
  settingsModal.hidden = true;
  const settingsBody = new FakeNode("div");
  settingsBody.setAttribute("id", "pult-settings-body");
  settingsModal.appendChild(settingsBody);
  root.appendChild(settingsModal);

  const body = new FakeNode("body");
  body.appendChild(root);
  const documentElement = new FakeNode("html");
  documentElement.appendChild(body);
  activeNode = null;
  const doc = new FakeDocument({ documentElement: documentElement, body: body });

  return {
    doc: doc, root: root, main: main, sidebar: sidebar, actionsBox: actionsBox,
    settingsModal: settingsModal, settingsBody: settingsBody, body: body,
    settingsButton: actionsBox.querySelector('[data-pult-open="settings"]'),
    FakeNode: FakeNode,
    fire: function (node, type, extra) {
      const event = Object.assign({ type: type, target: node, key: "", shiftKey: false, defaultPrevented: false }, extra || {});
      event.preventDefault = function () { event.defaultPrevented = true; };
      let current = node;
      while (current) {
        (current._listeners[type] || []).slice().forEach(function (handler) { handler(event); });
        current = current.parentNode;
      }
      return event;
    },
    fireDoc: function (type, extra) {
      const event = Object.assign({ type: type, target: body, key: "", shiftKey: false, defaultPrevented: false }, extra || {});
      event.preventDefault = function () { event.defaultPrevented = true; };
      (docListeners[type] || []).slice().forEach(function (handler) { handler(event); });
      return event;
    },
  };
})();

function bootSettingsUI() {
  global.document = envS.doc;
  global.Node = envS.FakeNode;
  // B21: см. bootStatsLayerUI — «страницы» живут в state.nav.
  if (store && typeof store.setNav === "function") store.setNav({ scope: "all", groupId: null });
  if (MR.pult && MR.pult.panels && typeof MR.pult.panels.close === "function" &&
      MR.pult.panels.isOpen()) {
    MR.pult.panels.close(false);
  }
  delete require.cache[require.resolve(path.join(root, "js/ui/pult/settings.js"))];
  require(path.join(root, "js/ui/pult/settings.js"));
  loadPultController();
  MR.pult.dispose();
  MR.pult.init();
  return MR.pult;
}


test("B04 поведение: вкладка «Фон» переносит секцию фона, закрытие возвращает", () => {
  // Секция фона должна существовать ДО boot (settings.init кэширует её).
  const bgSection = new envS.FakeNode("section");
  bgSection.className = "settings-section";
  const bgHeading = new envS.FakeNode("h3");
  bgHeading.setAttribute("id", "settings-wallpaper");
  bgSection.appendChild(bgHeading);
  const bgHome = new envS.FakeNode("div");
  bgHome.appendChild(bgSection);
  envS.doc.body.appendChild(bgHome);

  const pult = bootSettingsUI();
  pult.openSettings("background");
  assert.strictEqual(pult.panels.isOpen("settings"), true);

  const layers = envS.main.querySelectorAll("#pult-panel-layer");
  const layer = layers[layers.length - 1];
  const layerBody = layer.querySelector("#pult-layer-body");
  const bgTab = layerBody.querySelector('[data-pult-settings-tab="background"]');
  assert.ok(bgTab, "нет вкладки «Фон»");
  assert.strictEqual(bgTab.getAttribute("aria-selected"), "true", "вкладка «Фон» не выбрана");

  // Секция фона перенесена в слот вкладки.
  const slot = layerBody.querySelector(".pult-background-slot");
  assert.ok(slot, "нет слота фона в слое");
  assert.strictEqual(bgSection.parentNode, slot, "секция фона не перенесена в слой");
  assert.ok(bgSection.classList.contains("pult-background"),
    "нет класса pult-background (class=" + bgSection.getAttribute("class") +
    ", mounted=" + (MR.domHost && MR.domHost.isMounted("bg-section")) + ")");

  // Закрытие слоя возвращает секцию на место.
  pult.panels.close();
  assert.strictEqual(bgSection.parentNode, bgHome, "секция фона не вернулась на место");
  assert.strictEqual(pult.panels.isOpen("settings"), false);
  assert.strictEqual(bgSection.classList.contains("pult-background"), false,
    "класс pult-background должен сниматься");
});

/* --------------------------------------------------------------------------
   B04: сезонная вкладка «Новогоднее» (только в сезон 1 декабря – 15 января)
   -------------------------------------------------------------------------- */

/** Подменяет MR.newyear: pult/settings.js использует isActive/createSettings. */
function withNewyearStub(isActiveFn, run) {
  const saved = MR.newyear;
  const calls = [];
  MR.newyear = {
    isActive: function () { return Boolean(isActiveFn()); },
    createSettings: function (options) {
      calls.push(options || {});
      const layoutId = options && options.layoutId;
      const section = new envS.FakeNode("section");
      section.setAttribute("id", "pult-newyear-settings");
      section.className = "settings-section newyear-settings";
      section.setAttribute("data-newyear-layout", layoutId || "");
      ["snow", "garland", "player"].forEach(function (key) {
        const input = new envS.FakeNode("input");
        input.setAttribute("type", "checkbox");
        input.setAttribute("id", "pult-newyear-" + key);
        input.checked = store.getNewyearPrefs(layoutId)[key] !== false;
        input.addEventListener("change", function () {
          store.setNewyearPrefs({ [key]: Boolean(input.checked) }, layoutId);
        });
        section.appendChild(input);
      });
      return section;
    },
  };
  try {
    run(calls);
  } finally {
    if (saved) MR.newyear = saved;
    else delete MR.newyear;
    ["console", "cards"].forEach(function (layoutId) {
      store.setNewyearPrefs({ enabled: true, snow: true, garland: true, player: true }, layoutId);
    });
  }
}

function settingsLayerBody() {
  const layers = envS.main.querySelectorAll("#pult-panel-layer");
  const layer = layers[layers.length - 1];
  return layer ? layer.querySelector("#pult-layer-body") : null;
}

/** Между boot'ами FakeNode-DOM копит старые слои — чистим перед проверкой. */
function resetSettingsLayers() {
  envS.main.querySelectorAll("#pult-panel-layer").forEach(function (node) {
    if (node.parentNode) node.parentNode.removeChild(node);
  });
}

test("B04 newyear: вкладка «Новогоднее» в сезон — 5-я, три id, сохранение", () => {
  const season = { active: true };
  withNewyearStub(function () { return season.active; }, function (calls) {
    resetSettingsLayers();
    const pult = bootSettingsUI();
    pult.openSettings("newyear");
    assert.strictEqual(pult.panels.isOpen("settings"), true);

    const layerBody = settingsLayerBody();
    assert.ok(layerBody, "нет слоя настроек");
    assert.strictEqual(layerBody.querySelectorAll("[data-pult-settings-tab]").length, 5,
      "в сезон должно быть 4 базовые вкладки + «Новогоднее»");

    const tab = layerBody.querySelector('[data-pult-settings-tab="newyear"]');
    assert.ok(tab, "нет вкладки «Новогоднее»");
    assert.strictEqual(tab.textContent, "Новогоднее");
    assert.strictEqual(tab.getAttribute("aria-selected"), "true", "вкладка не выбрана");
    assert.strictEqual(tab.getAttribute("aria-controls"), "pult-settings-newyear");

    const section = layerBody.querySelector('[data-section="newyear"]');
    assert.ok(section, "нет секции новой вкладки");
    assert.strictEqual(section.hidden, false, "секция «Новогоднее» не показана");
    assert.strictEqual(section.getAttribute("role"), "tabpanel");
    assert.strictEqual(section.getAttribute("aria-labelledby"), "pult-settings-tab-newyear");

    // createSettings вызван с тем же idPrefix/подсказкой, что и раньше.
    assert.ok(calls.length >= 1, "MR.newyear.createSettings не вызван");
    assert.strictEqual(calls[0].idPrefix, "pult-newyear");
    assert.ok(/1 декабря/.test(calls[0].hint), "нет сезонной подсказки");
    assert.strictEqual(calls[0].control, "checkbox",
      "новогодние настройки «Пульта» должны быть чекбоксами");
    assert.strictEqual(calls[0].controlClass, "pult-checkbox",
      "чекбоксы «Пульта» должны использовать его стиль pult-checkbox");

    ["snow", "garland", "player"].forEach(function (key) {
      const input = layerBody.querySelector("#pult-newyear-" + key);
      assert.ok(input, "нет выключателя #pult-newyear-" + key);
      assert.strictEqual(input.getAttribute("type"), "checkbox");
      assert.strictEqual(input.checked, true);
    });

    // Клавиатура: End уводит на последнюю (сезонную) вкладку, стрелка — по кругу.
    const tabsHost = layerBody.querySelector("#pult-settings-tabs");
    const firstTab = layerBody.querySelector('[data-pult-settings-tab="panels"]');
    envS.fire(firstTab, "keydown", { key: "End" });
    assert.strictEqual(layerBody.querySelector('[data-pult-settings-tab="newyear"]')
      .getAttribute("aria-selected"), "true", "End не выбрал сезонную вкладку");
    envS.fire(layerBody.querySelector('[data-pult-settings-tab="newyear"]'), "keydown",
      { key: "ArrowRight" });
    assert.strictEqual(tabsHost.querySelector('[data-pult-settings-tab="panels"]')
      .getAttribute("aria-selected"), "true", "ArrowRight не замкнулся на «Панели»");
    // Возвращаемся на «Новогоднее» для проверки выключателей.
    envS.fire(tabsHost.querySelector('[data-pult-settings-tab="newyear"]'), "click");

    // Секция обязана редактировать профиль активной компоновки («Пульта»).
    const activeLayout = MR.layouts && typeof MR.layouts.activeId === "function"
      ? MR.layouts.activeId()
      : store.state.ui.layout;
    assert.strictEqual(calls[0].layoutId, activeLayout || store.state.ui.layout,
      "createSettings не получил layoutId активной компоновки");

    // Значение сохраняется через общий стор — только в профиль своей компоновки.
    const snow = layerBody.querySelector("#pult-newyear-snow");
    snow.checked = false;
    envS.fire(snow, "change");
    assert.strictEqual(store.getNewyearPrefs(calls[0].layoutId).snow, false,
      "значение не сохранено");
    assert.strictEqual(store.getNewyearPrefs(calls[0].layoutId).garland, true);
    assert.strictEqual(store.getNewyearPrefs(calls[0].layoutId).player, true);
    const otherLayout = calls[0].layoutId === "console" ? "cards" : "console";
    assert.strictEqual(store.getNewyearPrefs(otherLayout).snow, true,
      "настройка «Пульта» не должна менять соседнюю компоновку");

    pult.panels.close();
  });
});

test("B04 newyear: окончание сезона убирает вкладку/секцию, activeTab → panels", () => {
  const season = { active: true };
  withNewyearStub(function () { return season.active; }, function () {
    resetSettingsLayers();
    const pult = bootSettingsUI();
    pult.openSettings("newyear");
    let layerBody = settingsLayerBody();
    assert.ok(layerBody.querySelector('[data-pult-settings-tab="newyear"]'),
      "вкладка не появилась в сезон");

    // Сезон закончился (16 января): pult.settings.sync вызывается по ui/открытию.
    season.active = false;
    pult.settings.sync();
    layerBody = settingsLayerBody();
    assert.strictEqual(layerBody.querySelector('[data-pult-settings-tab="newyear"]'), null,
      "вкладка «Новогоднее» осталась вне сезона");
    assert.strictEqual(layerBody.querySelector('[data-section="newyear"]'), null,
      "секция «Новогоднее» осталась вне сезона");
    assert.strictEqual(layerBody.querySelectorAll("[data-pult-settings-tab]").length, 4);
    const panels = layerBody.querySelector('[data-pult-settings-tab="panels"]');
    assert.strictEqual(panels.getAttribute("aria-selected"), "true",
      "activeTab не откатился на «Панели»");
    assert.strictEqual(layerBody.querySelector('[data-section="panels"]').hidden, false);

    pult.panels.close();
  });
});

test("B04 newyear: вне сезона (reload) вкладки нет, открытие newyear даёт panels", () => {
  withNewyearStub(function () { return false; }, function (calls) {
    resetSettingsLayers();
    const pult = bootSettingsUI();
    // Как после перезагрузки 16 января: просят несуществующую вкладку.
    const built = pult.settings.buildDom("newyear");
    assert.ok(built && built.root, "buildDom не вернул контент");
    const host = new envS.FakeNode("div");
    assert.strictEqual(pult.settings.mountInto(host), true, "mountInto не смонтировал контент");
    const layerBody = host;
    assert.ok(layerBody, "нет слоя настроек");
    assert.strictEqual(layerBody.querySelectorAll("[data-pult-settings-tab]").length, 4,
      "вне сезона должно быть ровно 4 вкладки");
    assert.strictEqual(layerBody.querySelector('[data-pult-settings-tab="newyear"]'), null);
    assert.strictEqual(layerBody.querySelector('[data-section="newyear"]'), null);
    const tabStates = layerBody.querySelectorAll("[data-pult-settings-tab]").map(function (node) {
      return node.getAttribute("data-pult-settings-tab") + ":" + node.getAttribute("aria-selected");
    }).join(", ");
    assert.strictEqual(layerBody.querySelector('[data-pult-settings-tab="panels"]')
      .getAttribute("aria-selected"), "true", "fallback не на «Панели»: " + tabStates);
    assert.strictEqual(calls.length, 0, "вне сезона createSettings не вызывается");

    pult.settings.unmount();
  });
});


test("BUG[2] поведение: дефолтная плитка фона в «Пульте» подписана «Без фона»", () => {
  // Как bootSettingsUI: фейковый документ envS — глобальный на время теста.
  const savedDocument = global.document;
  const savedNode = global.Node;
  global.document = envS.doc;
  global.Node = envS.FakeNode;

  // Секция фона и галерея должны существовать ДО boot (settings.init кэширует их).
  const bgSection = new envS.FakeNode("section");
  bgSection.className = "settings-section";
  const bgHeading = new envS.FakeNode("h3");
  bgHeading.setAttribute("id", "settings-wallpaper");
  bgSection.appendChild(bgHeading);
  const bgHome = new envS.FakeNode("div");
  bgHome.appendChild(bgSection);
  envS.doc.body.appendChild(bgHome);
  const bgGallery = new envS.FakeNode("div");
  bgGallery.setAttribute("id", "bg-gallery");
  bgSection.appendChild(bgGallery);
  // Модалка общих настроек: без неё settings.init() уходит до initBackgrounds.
  const settingsModal = new envS.FakeNode("div");
  settingsModal.setAttribute("id", "modal-settings");
  envS.doc.body.appendChild(settingsModal);

  // Реальный реестр компоновок: capabilities().backgroundVisualizer === false.
  // MR.pult подменяем пустышкой — контроллер «Пульта» здесь не нужен (тест
  // переключает компоновки ради capabilities и подписи плитки).
  const savedPult = MR.pult;
  const savedLayouts = MR.layouts;
  MR.pult = { activate: function () {}, deactivate: function () {} };
  delete MR.layouts;
  try {
    ["js/ui/layouts/manager.js", "js/ui/layouts/cards.js", "js/ui/layouts/console.js"]
      .forEach(function (file) {
        delete require.cache[require.resolve(path.join(root, file))];
        require(path.join(root, file));
      });
    MR.layouts.init();
    assert.strictEqual(MR.layouts.activeId(), "console", "адаптер «Пульта» не активен");
    assert.strictEqual(MR.layouts.capabilities().backgroundVisualizer, false,
      "«Пульт» должен запрещать фоновую визуализацию");

    // Реальный ui/settings.js: галерея строится createDefaultTile().
    // MR.dom кэшируется модулем при загрузке — грузим dom.js против envS.doc.
    delete require.cache[require.resolve(path.join(root, "js/core/dom.js"))];
    require(path.join(root, "js/core/dom.js"));
    delete require.cache[require.resolve(path.join(root, "js/ui/settings.js"))];
    require(path.join(root, "js/ui/settings.js"));
    MR.settingsUI.init();

    // Подпись дефолтной плитки в «Пульте» — нейтральная, без «Визуализации».
    // (Fake-окружение не понимает комбинатор-потомок «.a .b» — ищем от плитки.)
    const tiles = bgGallery.querySelectorAll(".bg-tile--default");
    assert.ok(tiles.length === 1, "нет дефолтной плитки .bg-tile--default");
    const nameNode = tiles[0].querySelector(".bg-tile__name");
    assert.ok(nameNode, "нет подписи .bg-tile__name у дефолтной плитки");
    assert.strictEqual(nameNode.textContent, "Без фона",
      "подпись дефолтной плитки в «Пульте» не «Без фона»");
    const selectNode = tiles[0].querySelector(".bg-tile__select");
    assert.ok(selectNode, "нет кнопки .bg-tile__select у дефолтной плитки");
    assert.strictEqual(selectNode.getAttribute("aria-label"), "Без фона: однотонный основной фон",
      "aria-label дефолтной плитки в «Пульте» вводит в заблуждение");
    assert.strictEqual(selectNode.title, "Без фона", "title дефолтной плитки в «Пульте» не «Без фона»");

    // Переключение в «Карточки» возвращает честную подпись «Визуализация».
    store.setLayout("cards");
    assert.strictEqual(MR.layouts.capabilities().backgroundVisualizer, true,
      "«Карточки» должны разрешать фоновую визуализацию");
    const cardsTile = bgGallery.querySelectorAll(".bg-tile--default")[0];
    assert.ok(cardsTile, "после cards нет дефолтной плитки");
    const cardsName = cardsTile.querySelector(".bg-tile__name");
    assert.ok(cardsName, "после cards нет подписи плитки");
    assert.strictEqual(cardsName.textContent, "Визуализация",
      "подпись дефолтной плитки в «Карточках» не «Визуализация»");
    const cardsSelect = cardsTile.querySelector(".bg-tile__select");
    assert.strictEqual(cardsSelect.getAttribute("aria-label"), "Без фона: визуализация",
      "aria-label дефолтной плитки в «Карточках» изменился");

    store.setLayout("console");
    const consoleTile = bgGallery.querySelectorAll(".bg-tile--default")[0];
    assert.ok(consoleTile, "после возврата в console нет дефолтной плитки");
    const consoleName = consoleTile.querySelector(".bg-tile__name");
    assert.ok(consoleName, "после возврата нет подписи плитки");
    assert.strictEqual(consoleName.textContent, "Без фона",
      "возврат в «Пульт» не вернул подпись «Без фона»");
  } finally {
    // Возврат «Пульта» даже при падении проверок выше — иначе каскад
    // уронит последующие тесты, ждущие layout=console.
    if (store.state.ui.layout !== "console") store.setLayout("console", { silent: true });
    MR.pult = savedPult;
    MR.layouts = savedLayouts;
    global.document = savedDocument;
    global.Node = savedNode;
  }
});


test("B04 поведение: повторное открытие и переключение вкладок в слое", () => {
  const pult = bootSettingsUI();
  pult.openSettings("accent");

  const layers = envS.main.querySelectorAll("#pult-panel-layer");
  const layer = layers[layers.length - 1];
  const layerBody = layer.querySelector("#pult-layer-body");
  const accentTab = layerBody.querySelector('[data-pult-settings-tab="accent"]');
  assert.strictEqual(accentTab.getAttribute("aria-selected"), "true", "вкладка не применена при открытии");

  // Повторное открытие с другой вкладкой — mount не зовётся, вкладка меняется.
  pult.openSettings("table");
  const tableTab = layerBody.querySelector('[data-pult-settings-tab="table"]');
  assert.strictEqual(tableTab.getAttribute("aria-selected"), "true",
    "повторное открытие не применяет вкладку");
  const tableSection = layerBody.querySelector('[data-section="table"]');
  assert.strictEqual(tableSection.hidden, false, "секция «Таблица» не показана");

  // Клик по вкладке «Панели».
  const panelsTab = layerBody.querySelector('[data-pult-settings-tab="panels"]');
  envS.fire(panelsTab, "click");
  assert.strictEqual(panelsTab.getAttribute("aria-selected"), "true");
  const panelsSection = layerBody.querySelector('[data-section="panels"]');
  assert.strictEqual(panelsSection.hidden, false, "клик по вкладке не переключает секцию");

  // Слой не закрылся, подсветка жива.
  assert.strictEqual(pult.panels.isOpen("settings"), true);

  pult.panels.close();
});

test("B04 поведение: фолбэк в модалку при недоступном слое", () => {
  const pult = bootSettingsUI();
  // Слой недоступен: удаляем #pult-main — ensureLayerNodes вернёт null.
  envS.root.removeChild(envS.main);

  let modalOpens = 0;
  const modalStub = {
    open: function (modal, options) {
      modalOpens += 1;
      envS.settingsModal.__closeHandler = options && options.onClose;
      envS.settingsModal.hidden = false;
    },
    close: function (modal) {
      envS.settingsModal.hidden = true;
      const handler = envS.settingsModal.__closeHandler;
      envS.settingsModal.__closeHandler = null;
      if (handler) handler("manual");
    },
    isOpen: function (modal) { return !envS.settingsModal.hidden; },
    get hasOpen() { return !envS.settingsModal.hidden; },
  };
  const savedModal = MR.modal;
  MR.modal = modalStub;

  try {
    pult.openSettings();
    // Слой не открыт, модалка-фолбэк получила контент.
    assert.strictEqual(pult.panels.isOpen("settings"), false,
      "слой не должен открываться без #pult-main");
    assert.strictEqual(modalOpens, 1, "модалка-фолбэк не открылась");
    assert.strictEqual(envS.settingsModal.hidden, false);
    assert.ok(envS.settingsBody.querySelector("#pult-settings-tabs"),
      "контент настроек не смонтирован в модалку-фолбэк");
    assert.ok(envS.settingsBody.querySelector("#pult-settings-content"),
      "контент секций не смонтирован в модалку-фолбэк");

    // Кнопка «Настройки» в библиотеке НЕ подсвечена (слой не открыт).
    assert.ok(!envS.settingsButton.classList.contains("is-active"),
      "подсветка — только для панельного слоя, не для модалки");

    // Закрытие модалки снимает контент.
    MR.modal.close(envS.settingsModal);
    assert.strictEqual(envS.settingsBody.children.length, 0,
      "контент не снят с модалки при её закрытии");
  } finally {
    MR.modal = savedModal;
    // Возвращаем #pult-main для последующих тестов.
    envS.root.appendChild(envS.main);
    // Прибрать за собой: контент мог остаться смонтированным.
    if (MR.pult.settings && typeof MR.pult.settings.close === "function") {
      MR.pult.settings.close();
    }
  }

test("B04 поведение: openSettings открывает слой настроек с вкладками", () => {
  const pult = bootSettingsUI();
  assert.strictEqual(store.state.ui.layout, "console", "«Пульт» должен быть активен");

  pult.openSettings();
  assert.strictEqual(pult.panels.isOpen("settings"), true, "слой настроек не открыт");
  const layers = envS.main.querySelectorAll("#pult-panel-layer");
  assert.ok(layers.length > 0, "слой #pult-panel-layer не создан");
  const layer = layers[layers.length - 1];
  assert.strictEqual(layer.hidden, false);
  assert.strictEqual(envS.main.classList.contains("pult-main--layered"), true,
    "шапка/таблица не скрыты классом .pult-main--layered");
  assert.strictEqual(layer.classList.contains("pult-panel-layer--wide"), true,
    "слой настроек не получил полноширинный модификатор");

  const title = layer.querySelector("#pult-layer-title");
  assert.ok(title, "нет заголовка слоя");
  assert.strictEqual(title.textContent, "Настройки пульта");

  const layerBody = layer.querySelector("#pult-layer-body");
  assert.ok(layerBody, "нет тела слоя");
  assert.strictEqual(layerBody.classList.contains("pult-layer__body--wide"), true,
    "тело слоя настроек не получило wide-модификатор");
  const tabs = layerBody.querySelector("#pult-settings-tabs");
  assert.ok(tabs, "вкладки #pult-settings-tabs не построены в слое");

  assert.strictEqual(envS.settingsModal.hidden, true);
  assert.strictEqual(envS.settingsBody.children.length, 0, "модалка не должна получать контент");

  pult.panels.close();
  assert.strictEqual(pult.panels.isOpen("settings"), false, "слой не закрыт");
});

test("B04 поведение: подсветка data-pult-open при открытом слое и снятие", () => {
  const pult = bootSettingsUI();
  // Восстанавливаем #pult-main (фолбэк-тест удалял его из root).
  if (!envS.main.parentNode) envS.root.appendChild(envS.main);
  pult.openSettings();
  assert.strictEqual(pult.panels.isOpen("settings"), true, "слой не открыт");

  assert.ok(envS.settingsButton.classList.contains("is-active"),
    "кнопка data-pult-open=\"settings\" не подсвечена .is-active");
  assert.strictEqual(envS.settingsButton.getAttribute("aria-current"), "page");

  pult.panels.close();
  assert.strictEqual(pult.panels.isOpen("settings"), false, "слой не закрыт");
  assert.ok(!envS.settingsButton.classList.contains("is-active"),
    "подсветка не снята при закрытии");
});

});

test("Ё/Backquote открывает палитру в «Пульте» поверх «страницы» настроек; контентный слой гейтит", () => {
  const pult = bootSettingsUI();
  if (!envS.main.parentNode) envS.root.appendChild(envS.main);
  // Тестовая среда накапливает фантомные слои от прежних boot'ов (каждый
  // require panels.js получает свежий layerState, старый узел остаётся в
  // #pult-main). Реальное приложение слоя не дублирует — убираем фантомы,
  // чтобы dom.$("#pult-panel-layer") находил живой слой.
  envS.main.querySelectorAll("#pult-panel-layer").forEach(function (node) {
    if (node.parentNode) node.parentNode.removeChild(node);
  });

  // B02-блок ниже по файлу ждёт свой редактор группы в await-продолжении:
  // подменяем на закрытый стаб и восстанавливаем в finally.
  const savedGroupEdit = MR.pult.groupEdit;
  MR.pult.groupEdit = { isOpen: function () { return false; }, close: function () {} };

  // Реальный реестр компоновок + адаптер «Пульта» (route("isOverlayOpen")).
  if (!MR.layouts || typeof MR.layouts.route !== "function" ||
      typeof MR.layouts.activeId !== "function" || MR.layouts.activeId() !== "console") {
    ["js/ui/layouts/manager.js", "js/ui/layouts/console.js"].forEach(function (file) {
      delete require.cache[require.resolve(path.join(root, file))];
      require(path.join(root, file));
    });
    MR.layouts.init();
  }
  assert.strictEqual(MR.layouts.activeId(), "console", "адаптер «Пульта» не активен");

  // B21: слой «страницы» настроек — состояние state.nav, а не оверлей.
  pult.openSettings();
  assert.strictEqual(pult.panels.isOpen("settings"), true, "слой настроек не открыт");
  assert.strictEqual(pult.isOverlayOpen(), false,
    "«страница» настроек ошибочно считается оверлеем");

  // Реальный shortcuts.js: чистая Backquote без модификаторов.
  const paletteCalls = [];
  const savedModal = MR.modal;
  const savedCommands = MR.commands;
  MR.modal = {
    get hasOpen() { return false; },
    open() {}, close() {}, isOpen() { return false; },
  };
  MR.commands = {
    register() {}, registerMany() {},
    run(name) { paletteCalls.push(name); return true; },
  };
  delete require.cache[require.resolve(path.join(root, "js/ui/shortcuts.js"))];
  require(path.join(root, "js/ui/shortcuts.js"));
  MR.shortcuts.init();

  try {
    const page = envS.fireDoc("keydown", { code: "Backquote", key: "ё" });
    assert.strictEqual(page.defaultPrevented, true,
      "Backquote не перехвачен на «странице» настроек");
    assert.deepStrictEqual(paletteCalls, ["ui:command-palette"],
      "Ё/Backquote не открыл палитру на «странице» настроек «Пульта»");

    // Контентный слой (поиск каталогов) — оверлей: клавиша гейтится.
    pult.panels.close();
    assert.strictEqual(
      pult.panels.open({ id: "search", title: "Поиск станций", mount() {} }), true,
      "контентный слой не открылся");
    assert.strictEqual(pult.isOverlayOpen(), true, "контентный слой не считается оверлеем");
    paletteCalls.length = 0;
    const gated = envS.fireDoc("keydown", { code: "Backquote", key: "ё" });
    assert.strictEqual(gated.defaultPrevented, false,
      "Backquote должен гейтиться контентным слоем");
    assert.deepStrictEqual(paletteCalls, [], "палитра открылась поверх контентного слоя");

    pult.panels.close();
  } finally {
    MR.shortcuts.dispose();
    MR.modal = savedModal;
    MR.commands = savedCommands;
    MR.pult.groupEdit = savedGroupEdit;
    if (pult.panels.isOpen()) pult.panels.close();
  }
});

test("3.18.8: «Общие настройки…» — плавающая панель с общей панелью", function () {
  // --- статика: маршрут меню, публичный API и содержимое функции ---
  const generalSrc = pultIndexJs.slice(
    pultIndexJs.indexOf("function openGeneralSettings"),
    pultIndexJs.indexOf("function openRowMenu")
  );
  assert.ok(generalSrc, "нет function openGeneralSettings");
  assert.ok(pultIndexJs.includes("openGeneralSettings: openGeneralSettings"),
    "openGeneralSettings не в ctx.actions");
  assert.ok(pultIndexJs.includes("Pult.openGeneralSettings = openGeneralSettings"),
    "openGeneralSettings не в публичном API Pult");
  assert.ok(pultIndexJs.includes("Pult.openLegacySettings = openLegacySettings"),
    "openLegacySettings не оставлен в публичном API");
  assert.ok(/id:\s*"settings-general"/.test(generalSrc), "неверный id монтирования");
  assert.ok(/host:\s*body/.test(generalSrc), "панель не монтируется в #pult-panel-body");
  assert.ok(/className:\s*"pult-embedded-panel"/.test(generalSrc),
    "нет класса pult-embedded-panel");
  assert.ok(!/settings-panel-layout/.test(generalSrc),
    "общая плавающая панель не должна трогать #settings-panel-layout");
  assert.ok(pultIndexJs.includes('title.textContent = "Общие настройки"'),
    "нет заголовка «Общие настройки»");
  assert.ok(pultIndexJs.includes('"Параметры приложения, не зависящие от компоновки"'),
    "нет подзаголовка плавающей панели");
  const uiSettingsJs = read("js/ui/settings.js");
  assert.ok(/function open\(\)[\s\S]{0,300}isMounted\("settings-general"\)[\s\S]{0,200}unmount\("settings-general"\)/.test(uiSettingsJs),
    "settings.js::open не возвращает общую панель из плавающей панели «Пульта»");

  // --- поведение на FakeNode-DOM ---
  const panelModal = new envS.FakeNode("div");
  panelModal.setAttribute("id", "pult-panel-modal");
  panelModal.hidden = true;
  const panelTitle = new envS.FakeNode("h2");
  panelTitle.setAttribute("id", "pult-panel-title");
  const panelSubtitle = new envS.FakeNode("p");
  panelSubtitle.setAttribute("id", "pult-panel-subtitle");
  const panelActions = new envS.FakeNode("div");
  panelActions.setAttribute("id", "pult-panel-actions");
  panelActions.hidden = false;
  const panelBody = new envS.FakeNode("div");
  panelBody.setAttribute("id", "pult-panel-body");
  panelModal.appendChild(panelTitle);
  panelModal.appendChild(panelSubtitle);
  panelModal.appendChild(panelActions);
  panelModal.appendChild(panelBody);
  envS.root.appendChild(panelModal);

  const pult = bootSettingsUI();

  const settingsHome = new envS.FakeNode("div");
  settingsHome.setAttribute("id", "modal-settings");
  const general = new envS.FakeNode("div");
  general.setAttribute("id", "settings-panel-general");
  general.setAttribute("class", "settings-scope-panel");
  general.hidden = true;
  const layout = new envS.FakeNode("div");
  layout.setAttribute("id", "settings-panel-layout");
  settingsHome.appendChild(general);
  settingsHome.appendChild(layout);
  envS.doc.body.appendChild(settingsHome);

  const savedModal = MR.modal;
  const savedWarning = MR.toast && MR.toast.warning;
  const warnings = [];
  const modalState = { open: false, onClose: null };
  MR.modal = {
    open: function (target, options) {
      if (target !== panelModal) return;
      modalState.open = true;
      panelModal.hidden = false;
      modalState.onClose = options && options.onClose;
    },
    close: function (target) {
      if (target !== panelModal) return;
      modalState.open = false;
      panelModal.hidden = true;
      const handler = modalState.onClose;
      modalState.onClose = null;
      if (typeof handler === "function") handler();
    },
    isOpen: function (target) { return target === panelModal && modalState.open; },
    get hasOpen() { return modalState.open; },
  };
  MR.toast.warning = function (message) { warnings.push(String(message)); };

  try {
    assert.strictEqual(typeof pult.openGeneralSettings, "function",
      "Pult.openGeneralSettings не опубликован");

    // Прежний обычный контентный слой закрывается (как в openPanelModal).
    assert.strictEqual(pult.panels.open({
      id: "verify-content-layer",
      title: "Проверка",
      mount: function () {},
    }), true, "не удалось открыть прежний контентный слой");
    assert.strictEqual(pult.panels.isOpen(), true, "контентный слой не открыт");

    assert.strictEqual(pult.openGeneralSettings(), true,
      "openGeneralSettings не открыл плавающую панель");
    assert.strictEqual(pult.panels.isOpen(), false,
      "прежний контентный слой не закрыт");
    assert.strictEqual(modalState.open, true, "MR.modal не открыл #pult-panel-modal");
    assert.strictEqual(panelModal.hidden, false);
    assert.strictEqual(panelTitle.textContent, "Общие настройки");
    assert.strictEqual(panelSubtitle.textContent, "Параметры приложения, не зависящие от компоновки");
    assert.strictEqual(panelActions.hidden, true, "#pult-panel-actions не скрыты");
    assert.strictEqual(general.parentNode, panelBody,
      "#settings-panel-general не смонтирована в #pult-panel-body");
    assert.strictEqual(general.hidden, false, "общая панель осталась hidden");
    assert.ok(general.classList.contains("pult-embedded-panel"),
      "нет класса pult-embedded-panel");
    assert.strictEqual(MR.domHost.isMounted("settings-general"), true,
      "domHost не считает settings-general смонтированной");
    assert.strictEqual(panelBody.querySelector("#settings-panel-general"), general);
    assert.strictEqual(panelBody.querySelector("#settings-panel-layout"), null,
      "#settings-panel-layout попала в плавающую панель");
    assert.strictEqual(warnings.length, 0);

    // Повторный вызов при открытой панели — no-op.
    pult.openGeneralSettings();
    assert.strictEqual(panelBody.children.length, 1, "повторный вызов пересобрал панель");
    assert.strictEqual(general.parentNode, panelBody);
    assert.strictEqual(panelTitle.textContent, "Общие настройки");
    assert.strictEqual(modalState.open, true);

    // Закрытие: domHost возвращает узел в #modal-settings и прежний hidden.
    MR.modal.close(panelModal);
    assert.strictEqual(MR.domHost.isMounted("settings-general"), false,
      "settings-general осталась смонтированной после закрытия");
    assert.strictEqual(general.parentNode, settingsHome,
      "общая панель не вернулась в #modal-settings");
    assert.strictEqual(general.hidden, true, "прежний hidden общей панели не восстановлен");
    assert.strictEqual(general.classList.contains("pult-embedded-panel"), false,
      "класс pult-embedded-panel не снят");
    assert.strictEqual(panelBody.children.length, 0, "тело панели не очищено");
    assert.strictEqual(modalState.open, false);

    // Нет панели — warning-тост, без исключения.
    settingsHome.removeChild(general);
    warnings.length = 0;
    assert.strictEqual(pult.openGeneralSettings(), false,
      "без #settings-panel-general должен быть false");
    assert.ok(warnings.length > 0, "нет warning-тоста при отсутствии общей панели");
    assert.ok(warnings[0].indexOf("Общие настройки") !== -1,
      "warning-тост не про общие настройки: " + warnings[0]);
    assert.strictEqual(modalState.open, false, "модалка открылась без панели");
  } finally {
    if (modalState.open) {
      modalState.open = false;
      panelModal.hidden = true;
      const handler = modalState.onClose;
      modalState.onClose = null;
      if (typeof handler === "function") handler();
    }
    MR.modal = savedModal;
    if (MR.toast && savedWarning !== undefined) MR.toast.warning = savedWarning;
    if (MR.domHost.isMounted("settings-general")) MR.domHost.unmount("settings-general");
    if (pult.panels.isOpen()) pult.panels.close(false);
    if (panelModal.parentNode) panelModal.parentNode.removeChild(panelModal);
    if (settingsHome.parentNode) settingsHome.parentNode.removeChild(settingsHome);
  }
});

/* --- Прибрание после поведенческих тестов B04: контент настроек снимается,
       сервис статистики останавливается. MR.pult.dispose() здесь НЕ вызываем:
       он закрыл бы открытый редактор группы B02-теста (dispose зовёт
       Pult.groupEdit.dispose) — достаточно снять контент и остановить stats. --- */
try {
  if (MR.pult.panels && typeof MR.pult.panels.close === "function" && MR.pult.panels.isOpen()) {
    MR.pult.panels.close();
  }
  if (MR.pult.settings && typeof MR.pult.settings.close === "function") {
    MR.pult.settings.close();
  }
  if (MR.stats && typeof MR.stats.dispose === "function") {
    MR.stats.dispose();
  }
} catch (error) { /* noop */ }

}(test, MR, store, config, assert, read, fs, path, root, pending, failures, passed, global, require));

/* --------------------------------------------------------------------------
   9. №1: индикатор проверки станций в строке состояния «Пульта»
   (behavioral, FakeNode-DOM): MR.pult.player слушает health:progress,
   показывает «Проверка X/Y», после финиша — итог и скрытие.
   -------------------------------------------------------------------------- */

(function (test, MR, store, assert, path, root, global, require, pending, failures) {
"use strict";

// До и после блока: чужие тесты (в т.ч. асинхронный B02) читают global.document,
// а bootStatsLayerUI/bootSettingsUI зовут MR.pult.init() → Pult.player.init()
// со стаб-плеером. Подменяем окружение/модуль только на время наших проверок.
const savedDocument = global.document;
const savedGetComputedStyle = global.getComputedStyle;
const savedNode = global.Node;
const savedPlayerModule = MR.pult.player;

const playerPath = path.join(root, "js/ui/pult/player.js");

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
    // style.setProperty нужен renderVolume (CSS-переменная --range-progress).
    this.style = { setProperty: function () {} };
    this.disabled = false;
    this.hidden = false;
    this.inert = false;
    this.value = "80";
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
  // №10: dom.el задаёт класс через className — синхронизируем с classList
  // (в реальном DOM эти представления — одно и то же).
  get className() { return Array.from(this.classList.set).join(" "); }
  set className(value) {
    const self = this;
    self.classList.set.clear();
    String(value).split(/\s+/).filter(Boolean).forEach(function (name) {
      self.classList.add(name);
    });
  }
  appendChild(node) {
    if (!node) return node;
    node.parentNode = this;
    this.children.push(node);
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
  focus() { /* noop */ }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 };
  }
  getClientRects() { return [this.getBoundingClientRect()]; }
}

// Строка состояния «Пульта» с индикатором проверки (№1) и минимальный плеер.
const statusEnv = (function () {
  const pultRoot = new FakeNode("div");
  pultRoot.setAttribute("id", "pult-root");

  const player = new FakeNode("footer");
  player.setAttribute("id", "pult-player");
  pultRoot.appendChild(player);

  const status = new FakeNode("footer");
  status.setAttribute("id", "pult-status");
  pultRoot.appendChild(status);

  function node(tag, id, parent, cls) {
    const el = new FakeNode(tag);
    if (id) el.setAttribute("id", id);
    if (cls) {
      // №10: класс нужен и как атрибут, и в classList — селекторы
      // .pult-player__volume в dom.$ идут через classList.contains.
      el.setAttribute("class", cls);
      String(cls).split(/\s+/).filter(Boolean).forEach(function (name) {
        el.classList.add(name);
      });
    }
    if (parent) parent.appendChild(el);
    return el;
  }

  // Все els, которые ищет Pult.player.init (render() ходит по ним).
  node("span", "pult-station", player);
  node("span", "pult-meta", player);
  node("span", "pult-track", player);
  node("button", "pult-play", player);
  node("span", "pult-play-icon", player);
  // №10: блок громкости — контейнер .pult-player__volume (как в index.html),
  // колесо мыши вешается именно на него.
  const volumeBox = node("div", null, player, "pult-player__volume");
  node("button", "pult-mute", volumeBox);
  node("span", "pult-mute-icon", volumeBox);
  node("input", "pult-volume", volumeBox);
  node("span", "pult-volume-value", volumeBox);
  node("button", "pult-record", player);
  const rec = node("span", "pult-rec", status, "pult-status__item pult-status__rec");
  const recTime = node("span", "pult-rec-time", rec);
  recTime.textContent = "00:00";
  node("span", "pult-net-dot", status, "pult-status__dot");
  node("span", "pult-net", status, "pult-status__item");
  node("span", "pult-playback-status", status, "pult-status__item");
  node("span", "pult-bitrate", status, "pult-status__item");
  node("span", "pult-count", status, "pult-status__item");
  node("span", "pult-sleep", status, "pult-status__item pult-status__sleep");
  node("span", "pult-clock", status, "pult-status__clock");

  const check = node("span", "pult-check", status,
    "pult-status__item pult-status__check");
  check.setAttribute("data-state", "idle");
  check.hidden = true;
  const checkDot = node("span", null, check, "pult-status__check-dot");
  checkDot.setAttribute("aria-hidden", "true");
  const checkText = node("span", "pult-check-text", check);
  checkText.textContent = "";

  const body = new FakeNode("body");
  body.appendChild(pultRoot);
  const documentElement = new FakeNode("html");
  documentElement.appendChild(body);

  return {
    root: pultRoot, status: status, check: check, checkText: checkText,
    player: player, volumeBox: volumeBox, rec: rec, recTime: recTime,
    documentElement: documentElement,
  };
})();

function bootCheckPlayer() {
  global.document = {
    documentElement: statusEnv.documentElement,
    body: statusEnv.documentElement.children[0],
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; },
    createElement: function (tag) { return new FakeNode(tag); },
    addEventListener: function () {},
    removeEventListener: function () {},
  };
  global.getComputedStyle = function () {
    return { color: "rgb(0,0,0)", getPropertyValue: function () { return ""; } };
  };
  global.Node = FakeNode;

  delete require.cache[require.resolve(playerPath)];
  require(playerPath);
  const playerModule = MR.pult.player;
  playerModule.init({
    root: statusEnv.root,
    store: store,
    utils: MR.utils,
    icons: null,
    state: { category: "all", groupId: null, query: "", workingOnly: false },
    actions: { openPanel: function () {} },
  });
  return playerModule;
}

/** Доставка события узлу (слушатели хранятся в _listeners). */
function fire(node, type, event) {
  (node._listeners[type] || []).slice().forEach(function (handler) {
    handler(event);
  });
}

test("№1 поведение: индикатор появляется по health:progress и считает станции", () => {
  const player = bootCheckPlayer();
  assert.strictEqual(statusEnv.check.hidden, true, "прэусловие: индикатор скрыт");

  // Прогон начался: стор эмитит health:progress с running.
  store.setHealthProgress({
    running: true, done: 3, total: 18,
    stationsDone: 1, stationsTotal: 8,
  });
  assert.strictEqual(statusEnv.check.hidden, false, "индикатор не показался");
  assert.strictEqual(statusEnv.check.dataset.state, "running");
  assert.ok(!statusEnv.check.classList.contains("is-done"));
  assert.strictEqual(statusEnv.checkText.textContent, "Проверка 1/8",
    "текст индикатора: " + statusEnv.checkText.textContent);

  // Шаг прогона: текст обновляется.
  store.setHealthProgress({ stationsDone: 5, done: 11, total: 18 });
  assert.strictEqual(statusEnv.checkText.textContent, "Проверка 5/8");

  // render() (playback/…) не сбрасывает индикатор во время прогона.
  player.render();
  assert.strictEqual(statusEnv.check.hidden, false);
  assert.strictEqual(statusEnv.checkText.textContent, "Проверка 5/8");

  player.dispose();
});

test("№1 поведение: финиш показывает итог, новый прогон сбрасывает", () => {
  const player = bootCheckPlayer();
  store.setHealthProgress({
    running: true, done: 0, total: 12, stationsDone: 0, stationsTotal: 8,
  });

  const finishedAt = Date.now();
  store.setHealthProgress({
    running: false, finishedAt: finishedAt,
    stationsDone: 8, stationsTotal: 8, done: 12, total: 12,
  });

  // Итог: «Проверено N станций», состояние done, скрытие через таймер.
  assert.strictEqual(statusEnv.check.hidden, false);
  assert.strictEqual(statusEnv.check.dataset.state, "done");
  assert.ok(statusEnv.check.classList.contains("is-done"));
  assert.strictEqual(statusEnv.checkText.textContent, "Проверено 8 станций");

  // Поздний render() не воскрешает и не прячет итог раньше таймера.
  player.render();
  assert.strictEqual(statusEnv.check.hidden, false);
  assert.strictEqual(statusEnv.checkText.textContent, "Проверено 8 станций");

  // Новый прогон сбрасывает итог и снова считает.
  store.setHealthProgress({
    running: true, done: 2, total: 12, stationsDone: 1, stationsTotal: 8,
  });
  assert.strictEqual(statusEnv.check.dataset.state, "running");
  assert.ok(!statusEnv.check.classList.contains("is-done"));
  assert.strictEqual(statusEnv.checkText.textContent, "Проверка 1/8");

  player.dispose();
});

test("№1 поведение: без прогона индикатор скрыт, dispose прячет и снимает подписку", () => {
  const player = bootCheckPlayer();

  // Сбрасываем прогресс в «прогон не завершён» — индикатор скрыт.
  store.setHealthProgress({ running: false, finishedAt: null });
  assert.strictEqual(statusEnv.check.hidden, true, "индикатор без прогона не скрыт");
  assert.strictEqual(statusEnv.checkText.textContent, "");

  player.dispose();

  // После dispose события health:progress больше не рендерят индикатор.
  store.setHealthProgress({
    running: true, done: 1, total: 4, stationsDone: 1, stationsTotal: 2,
  });
  assert.strictEqual(statusEnv.check.hidden, true,
    "подписка health:progress не снята в dispose");
  assert.strictEqual(statusEnv.checkText.textContent, "",
    "dispose не остановил обновление текста индикатора");

  // Восстанавливаем состояние для последующих тестов.
  store.setHealthProgress({ running: false, finishedAt: null });
});

/* --- B10: идущее время записи в строке состояния «Пульта» --- */

test("B10 поведение: #pult-rec показывает и тикает время записи, гаснет после стопа", () => {
  const player = bootCheckPlayer();
  const savedRecorder = MR.recorder;
  const realSetInterval = global.setInterval;
  const realClearInterval = global.clearInterval;

  let recording = false;
  let elapsed = 0;
  MR.recorder = {
    isRecording: function () { return recording; },
    elapsedMs: function () { return elapsed; },
  };

  // Фейковые таймеры: проверяем, что у плеера ровно один 1-секундный
  // интервал (часы/сон/запись) и что stop()/dispose() его снимают.
  const timers = new Map();
  let nextTimerId = 1;
  global.setInterval = function (fn, ms) {
    const id = nextTimerId++;
    timers.set(id, { fn: fn, ms: ms });
    return id;
  };
  global.clearInterval = function (id) { timers.delete(id); };

  try {
    player.start();
    assert.strictEqual(timers.size, 1, "плеер должен держать один интервал");
    assert.strictEqual(statusEnv.rec.hidden, true, "до записи индикатор скрыт");
    assert.strictEqual(statusEnv.recTime.textContent, "00:00");

    // Запись началась: событие record в Pult.player.render() даёт 00:00 сразу.
    recording = true;
    elapsed = 0;
    player.render();
    assert.strictEqual(statusEnv.rec.hidden, false, "индикатор REC не показан");
    assert.strictEqual(statusEnv.recTime.textContent, "00:00",
      "время должно начинаться с 00:00");

    const tick = Array.from(timers.values())[0];
    assert.strictEqual(tick.ms, 1000, "интервал должен быть секундным");

    elapsed = 12000;
    tick.fn();
    assert.strictEqual(statusEnv.recTime.textContent, "00:12",
      "время записи не тикает: " + statusEnv.recTime.textContent);

    elapsed = 61000;
    tick.fn();
    assert.strictEqual(statusEnv.recTime.textContent, "01:01",
      "формат времени разошёлся с REC-чипом «Карточек»");

    // Стоп: индикатор скрыт, время сброшено; следующий тик его не воскрешает.
    recording = false;
    elapsed = 0;
    player.render();
    assert.strictEqual(statusEnv.rec.hidden, true, "после стопа индикатор не скрыт");
    assert.strictEqual(statusEnv.recTime.textContent, "00:00", "время не сброшено");
    tick.fn();
    assert.strictEqual(statusEnv.rec.hidden, true);
    assert.strictEqual(statusEnv.recTime.textContent, "00:00");

    // stop()/dispose() снимают единственный интервал — вечных таймеров нет.
    player.stop();
    assert.strictEqual(timers.size, 0, "stop() не снял интервал");
    player.start();
    assert.strictEqual(timers.size, 1);
    player.dispose();
    assert.strictEqual(timers.size, 0, "dispose() не снял интервал");
  } finally {
    player.stop();
    global.setInterval = realSetInterval;
    global.clearInterval = realClearInterval;
    MR.recorder = savedRecorder;
  }
});

/* --- №10: громкость колесом мыши в плеере «Пульта» (FakeNode-DOM) --- */

/** Событие колеса мыши для FakeNode (как browser WheelEvent в заглушках). */
function makeWheelEvent(deltaY, extra) {
  const event = Object.assign(
    { deltaY: deltaY, deltaMode: 0, ctrlKey: false, defaultPrevented: false },
    extra || {}
  );
  event.preventDefault = function () { event.defaultPrevented = true; };
  return event;
}

test("№10 поведение: колесо над блоком громкости зовёт store.setVolume (±5%)", () => {
  const player = bootCheckPlayer();
  store.setVolume(0.5);
  const box = statusEnv.volumeBox;
  assert.ok(box, "блок громкости .pult-player__volume не построен");
  assert.ok((box._listeners.wheel || []).length > 0,
    "wheel-слушатель не повешен на блок громкости");

  // Троттлинг шага идёт по Date.now — управляем часами, чтобы шаги шли подряд.
  const realNow = Date.now;
  let now = 1000000;
  Date.now = function () { return now; };
  try {
    // Вверх (deltaY < 0) — громче на 5%, прокрутка перехвачена.
    const up = makeWheelEvent(-120);
    fire(box, "wheel", up);
    assert.strictEqual(up.defaultPrevented, true, "preventDefault не вызван");
    assert.strictEqual(store.state.volume, 0.55);
    player.render(); // изолированный модуль не слушает volume — дорисовываем
    assert.strictEqual(
      box.querySelector("#pult-volume-value").textContent, "55%",
      "подпись громкости не обновилась"
    );

    // Подсказка создана в блоке и показывает громкость (класс pult-volume-hint).
    const hint = box.querySelector(".pult-volume-hint");
    assert.ok(hint, "подсказка .pult-volume-hint не создана");
    assert.strictEqual(hint.textContent, "55%");
    assert.ok(hint.classList.contains("is-visible"), "подсказка не показана");
    assert.ok(box.classList.contains("is-wheeling"), "нет is-wheeling у блока");

    // Троттлинг: мелкий тик сразу после шага громкость не меняет, дельта копится.
    fire(box, "wheel", makeWheelEvent(30));
    assert.strictEqual(store.state.volume, 0.55);

    now += 100;
    fire(box, "wheel", makeWheelEvent(90)); // 30 + 90 = 120 → один шаг вниз
    assert.strictEqual(store.state.volume, 0.5);

    // Вниз (deltaY > 0) — тише на 5%.
    now += 100;
    fire(box, "wheel", makeWheelEvent(120));
    assert.strictEqual(store.state.volume, 0.45);

    // Ctrl+колесо (зум браузера) не перехватывается.
    now += 100;
    const zoom = makeWheelEvent(120, { ctrlKey: true });
    fire(box, "wheel", zoom);
    assert.strictEqual(zoom.defaultPrevented, false, "Ctrl+колесо перехвачено");
    assert.strictEqual(store.state.volume, 0.45);

    // Горизонтальная прокрутка (deltaY === 0) игнорируется.
    now += 100;
    const flat = makeWheelEvent(0);
    fire(box, "wheel", flat);
    assert.strictEqual(flat.defaultPrevented, false, "deltaY=0 перехвачен");
    assert.strictEqual(store.state.volume, 0.45);

    // Mute: прокрутка вверх при выключенном звуке включает его (как в «Карточках»).
    store.toggleMute();
    assert.strictEqual(store.state.muted, true);
    store.setVolume(0.5);
    now += 100;
    fire(box, "wheel", makeWheelEvent(-120));
    assert.strictEqual(store.state.muted, false, "mute не снят колесом");
    assert.strictEqual(store.state.volume, 0.55);

    // Громкость не выходит за 0..1: у краёв шаг съедается клампом.
    store.setVolume(0.99);
    now += 100;
    fire(box, "wheel", makeWheelEvent(-120));
    assert.strictEqual(store.state.volume, 1);
    now += 100;
    fire(box, "wheel", makeWheelEvent(120));
    assert.strictEqual(store.state.volume, 0.95);
  } finally {
    Date.now = realNow;
  }

  player.dispose();
});

test("№10 поведение: dispose снимает колесо и подсказку", () => {
  const player = bootCheckPlayer();
  store.setVolume(0.5);

  const box = statusEnv.volumeBox;
  const realNow = Date.now;
  Date.now = function () { return 2000000; };
  try {
    fire(box, "wheel", makeWheelEvent(-120));
    assert.strictEqual(store.state.volume, 0.55);
    const handlers = (box._listeners.wheel || []).length;
    assert.ok(handlers > 0, "слушатель колеса пропал до dispose");
    assert.ok(box.querySelector(".pult-volume-hint"), "подсказка не создана");
  } finally {
    Date.now = realNow;
  }

  player.dispose();

  // Слушатель снят, класс погашен — блок громкости больше не реагирует.
  assert.strictEqual((box._listeners.wheel || []).length, 0,
    "dispose не снял wheel-слушатель");
  assert.strictEqual(box.classList.contains("is-wheeling"), false,
    "dispose не снял класс is-wheeling");
  const after = makeWheelEvent(-120);
  fire(box, "wheel", after);
  assert.strictEqual(store.state.volume, 0.55, "колесо сработало после dispose");

  store.setVolume(0.5);
});

test("B20 поведение: профиль краевого затухания «Сияния» гладкий и нулевой на кромках", () => {
  const player = bootCheckPlayer();
  assert.strictEqual(typeof player.mistEdgeMask, "function",
    "нет числового профиля краевого затухания");
  const mask = player.mistEdgeMask;

  // На самых кромках свет стёрт полностью, в центральной зоне не трогаем.
  assert.strictEqual(mask(0), 1, "левый край не погашен");
  assert.strictEqual(mask(1), 1, "правый край не погашен");
  assert.strictEqual(mask(0.5), 0, "центр полосы гасится");
  assert.strictEqual(mask(0.25), 0, "затухание тянется дальше fade-зоны");

  // Симметрия и монотонность к центру: никаких «ступенек» на краях.
  let previous = mask(0);
  for (let i = 1; i <= 50; i += 1) {
    const t = i / 100;
    assert.ok(Math.abs(mask(t) - mask(1 - t)) < 1e-12,
      "профиль несимметричен при t=" + t);
    assert.ok(mask(t) <= previous + 1e-12, "профиль не спадает к центру при t=" + t);
    assert.ok(previous - mask(t) < 0.34, "скачок профиля на шаге 1% при t=" + t);
    previous = mask(t);
  }
  assert.ok(mask(0.01) > 0.9, "затухание у самой кромки слишком резкое");
  assert.ok(mask(0.15) > 0, "на границе fade-зоны профиль не обнулился");

  player.dispose();
});

// Возврат чужого окружения: стаб-плеер B04/B05 и документ асинхронных тестов.
MR.pult.player = savedPlayerModule;
global.document = savedDocument;
global.getComputedStyle = savedGetComputedStyle;
global.Node = savedNode;

}(test, MR, store, assert, path, root, global, require, pending, failures));

/* --------------------------------------------------------------------------
   Итог (после завершения асинхронных поведенческих тестов)
   -------------------------------------------------------------------------- */

function printSummary() {
  if (failures.length) {
    console.error("\n" + passed + " passed, " + failures.length + " failed");
    failures.forEach((failure) => console.error(failure.error.stack || failure.error));
    process.exit(1);
  }

  console.log("\n" + passed + " passed, 0 failed");
}

Promise.all(pending).then(printSummary, printSummary);
