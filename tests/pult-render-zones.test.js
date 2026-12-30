/**
 * tests/pult-render-zones.test.js — T06: зоны рендера «Пульта» и коалесинг.
 *
 * Запуск: node tests/pult-render-zones.test.js
 *
 * Проверяется поведение (реальные модули js/ui/pult/* на фейковом DOM из
 * tests/_harness.js), а не текст исходников:
 *   а) health обновляет строки точечно — ссылки на узлы не меняются;
 *   б) playback не пересобирает thead (и строки) — только их состояние;
 *   в) изменение набора станций пересобирает таблицу;
 *   г) смена сортировки пересобирает thead/tbody;
 *   д) ввод в поиск дебаунсится: один setNav на серию, очистка — сразу;
 *   е) 20 событий health в кадре → ровно один updateRowStates();
 *   ж) render() без аргументов эквивалентен render(полный набор зон);
 *      точечная зона не задевает другие.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const harness = require("./_harness.js");

const ROOT = path.resolve(__dirname, "..");

/* --------------------------------------------------------------------------
   Разметка и модули — как в index.html (тот же <body>, что видит приложение)
   -------------------------------------------------------------------------- */

const INDEX_HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const BODY_HTML = INDEX_HTML.slice(
  INDEX_HTML.indexOf("<body"),
  INDEX_HTML.lastIndexOf("</body>") + "</body>".length
);
const BODY_OPEN = BODY_HTML.indexOf(">") + 1;
const BODY_MARKUP = BODY_HTML.slice(BODY_OPEN, BODY_HTML.lastIndexOf("</body>"));

const MODULES = [
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/search-providers.js",
  "js/config/backgrounds.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/core/lifecycle.js",
  "js/ui/toast.js",
  "js/ui/modal.js",
  "js/ui/commands.js",
  "js/ui/views.js",
  "js/ui/station-form.js",
  "js/ui/layouts/manager.js",
  "js/ui/layouts/cards.js",
  "js/ui/layouts/console.js",
  "js/ui/performance.js",
  "js/ui/pult/icons.js",
  "js/ui/pult/library.js",
  "js/ui/pult/table.js",
  "js/ui/pult/player.js",
  "js/ui/pult/settings.js",
  "js/ui/pult/menus.js",
  "js/ui/pult/group-edit.js",
  "js/ui/pult/panels.js",
  "js/ui/pult/sidebar.js",
  "js/ui/pult/index.js",
];

const ALL_ZONES = ["prefs", "heading", "toolbar", "library", "table", "player", "settings"];

/** Полный boot приложения в фейковом браузере (как tests/layout-baseline.js). */
function boot() {
  const env = harness.installGlobals({ html: BODY_MARKUP, localStorage: harness.createStorage() });
  delete global.MR; // «перезагрузка страницы»: новый граф модулей
  harness.loadModules(MODULES, { fresh: true });
  const MR = global.MR;
  MR.store.init();
  MR.toast.init();
  MR.modal.init();
  MR.commands.init();
  MR.views.init();
  MR.pult.init();
  MR.layouts.init();
  MR.performance.init();
  MR.stationForm.init();
  return { env: env, MR: MR, doc: env.document };
}

/* --------------------------------------------------------------------------
   Мини-раннер
   -------------------------------------------------------------------------- */

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
  } catch (error) {
    failures.push({ name: name, error: error });
    console.log("  ✗ " + name + " — " + error.message);
    return;
  }
  passed += 1;
  console.log("  ✓ " + name);
}

function rows(doc) {
  return doc.querySelectorAll("#pult-stations .pult-row");
}

console.log("\nT06: зоны рендера «Пульта»");

/* --------------------------------------------------------------------------
   а) health не пересоздаёт строки
   -------------------------------------------------------------------------- */

test("а) health обновляет строки точечно — ссылки на узлы те же", function () {
  const app = boot();
  const doc = app.doc;
  const store = app.MR.store;

  const before = rows(doc);
  assert.ok(before.length > 0, "предусловие: таблица «Пульта» отрисована");
  const dotsBefore = before.map(function (row) {
    return row.querySelector(".pult-row__health");
  });
  const headBefore = doc.querySelector("#pult-table-head tr");

  const sample = store.state.stations.slice(0, 5);
  const ids = sample.map(function (station) { return station.id; });
  sample.forEach(function (station, index) {
    // Длина sources = числу источников станции: порядок источников в health
    // не зависит от теста (getPlaybackOrder), состояние однозначно.
    const probes = station.sources.map(function () { return { ok: index % 2 === 0 }; });
    store.setHealth(station.id, { sources: probes });
  });
  harness.flushTimers(20); // один кадр rAF — коалесинг уже сработал

  const after = rows(doc);
  assert.strictEqual(after.length, before.length, "изменилось число строк");
  after.forEach(function (row, index) {
    assert.strictEqual(row, before[index], "health пересоздал строку [data-station-id]");
    assert.strictEqual(row.querySelector(".pult-row__health"), dotsBefore[index],
      "health пересоздал узел точки состояния");
  });
  assert.strictEqual(doc.querySelector("#pult-table-head tr"), headBefore,
    "health пересобрал thead");

  // Данные точек при этом обновились: чётные — online, нечётные — offline.
  // Строки в таблице отсортированы, поэтому ищем их по data-station-id.
  ids.forEach(function (stationId, index) {
    const row = after.filter(function (node) {
      return node.getAttribute("data-station-id") === stationId;
    })[0];
    assert.ok(row, "нет строки станции " + stationId);
    assert.strictEqual(row.querySelector(".pult-row__health").getAttribute("data-health"),
      index % 2 === 0 ? "online" : "offline",
      "точка health не обновилась точечно для " + stationId);
  });
});

/* --------------------------------------------------------------------------
   б) playback не пересобирает thead
   -------------------------------------------------------------------------- */

test("б) playback не пересобирает thead и строки — меняет состояние", function () {
  const app = boot();
  const doc = app.doc;
  const store = app.MR.store;

  const headBefore = doc.querySelector("#pult-table-head tr");
  const before = rows(doc);
  const station = store.state.stations[0];

  store.setPlayback({ stationId: station.id, status: "playing", isPlaying: true });
  harness.flushTimers(20);

  assert.strictEqual(doc.querySelector("#pult-table-head tr"), headBefore,
    "playback пересобрал thead");
  const after = rows(doc);
  after.forEach(function (row, index) {
    assert.strictEqual(row, before[index], "playback пересоздал строку");
  });

  const current = after.filter(function (row) {
    return row.getAttribute("data-station-id") === station.id;
  })[0];
  assert.ok(current, "нет строки текущей станции");
  assert.ok(current.classList.contains("is-current"), "нет класса is-current");
  assert.ok(current.classList.contains("is-playing"), "нет класса is-playing");
});

/* --------------------------------------------------------------------------
   в) изменение набора станций пересобирает таблицу
   -------------------------------------------------------------------------- */

test("в) изменение набора станций пересобирает таблицу", function () {
  const app = boot();
  const doc = app.doc;
  const store = app.MR.store;

  const before = rows(doc);
  const headBefore = doc.querySelector("#pult-table-head tr");

  const added = store.addStation({
    name: "T06 Новая станция",
    genre: "Test",
    sources: [{ url: "https://example.com/t06.mp3", bitrate: 128 }],
  });
  assert.ok(added.ok, "станция не добавлена: " + JSON.stringify(added.errors || {}));

  const after = rows(doc);
  assert.strictEqual(after.length, before.length + 1, "таблица не пересобрана после добавления");
  assert.notStrictEqual(after[0], before[0], "tbody не пересобран (узлы прежние)");
  assert.notStrictEqual(doc.querySelector("#pult-table-head tr"), headBefore,
    "thead не пересобран вместе с набором строк");
});

/* --------------------------------------------------------------------------
   г) смена сортировки пересобирает таблицу
   -------------------------------------------------------------------------- */

test("г) смена сортировки пересобирает thead/tbody", function () {
  const app = boot();
  const doc = app.doc;
  const store = app.MR.store;

  // Нужно минимум две станции с разными жанрами, чтобы порядок изменился.
  store.addStation({
    name: "T06 Сортировка Б",
    genre: "Яяя",
    sources: [{ url: "https://example.com/t06-sort-b.mp3", bitrate: 96 }],
  });
  store.addStation({
    name: "T06 Сортировка А",
    genre: "Ааа",
    sources: [{ url: "https://example.com/t06-sort-a.mp3", bitrate: 64 }],
  });

  const headBefore = doc.querySelector("#pult-table-head tr");
  const before = rows(doc);

  store.setPultPrefs({ sort: { key: "genre", dir: "desc" } });
  assert.strictEqual(store.state.ui.pult.sort.key, "genre", "предусловие: сортировка не применена");

  assert.notStrictEqual(doc.querySelector("#pult-table-head tr"), headBefore,
    "thead не пересобран при смене сортировки");
  const genreHeader = doc.querySelector(".pult-th.pult-col--genre");
  assert.ok(genreHeader, "нет заголовка колонки «Жанр»");
  assert.strictEqual(genreHeader.getAttribute("aria-sort"), "descending",
    "aria-sort не отразил направление сортировки");
  assert.notStrictEqual(rows(doc)[0], before[0], "tbody не пересобран при смене сортировки");
});

/* --------------------------------------------------------------------------
   д) поиск: debounce 150 мс, очистка — сразу
   -------------------------------------------------------------------------- */

test("д) ввод в поиск — один setNav на серию, очистка немедленная", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const store = MR.store;

  const input = doc.querySelector("#pult-search");
  const clearButton = doc.querySelector("#pult-search-clear");
  assert.ok(input, "нет поля поиска #pult-search");
  assert.ok(clearButton, "нет кнопки #pult-search-clear");

  let navCalls = 0;
  const originalSetNav = store.setNav;
  store.setNav = function (patch) {
    navCalls += 1;
    return originalSetNav.apply(store, arguments);
  };
  let tableRenders = 0;
  const originalTableRender = MR.pult.table.render;
  MR.pult.table.render = function () {
    tableRenders += 1;
    return originalTableRender.apply(this, arguments);
  };

  // 10 символов в одной серии — debounce должен свернуть их в один setNav.
  const typed = "abcdefghij";
  typed.split("").forEach(function (_, index) {
    input.value = typed.slice(0, index + 1);
    input.dispatchEvent({ type: "input", target: input });
  });
  assert.strictEqual(navCalls, 0, "setNav сработал до истечения debounce");
  harness.flushTimers(200);
  assert.strictEqual(navCalls, 1, "серия из 10 символов дала " + navCalls + " setNav вместо одного");
  assert.strictEqual(store.getNav().query, typed, "запрос не дошёл до навигации");
  assert.ok(tableRenders <= 2, "серия ввода дала больше 2 рендеров таблицы: " + tableRenders);

  // Повторный ввод того же значения не пишет в стор.
  input.dispatchEvent({ type: "input", target: input });
  harness.flushTimers(200);
  assert.strictEqual(navCalls, 1, "setNav вызван без изменения значения");

  // Очистка кнопкой — немедленно (без ожидания debounce).
  clearButton.dispatchEvent({ type: "click", target: clearButton });
  assert.strictEqual(store.getNav().query, "", "кнопка очистки не сбросила запрос сразу");
  assert.strictEqual(navCalls, 2, "очистка должна дать ровно один setNav");

  // Отложенный ввод после очистки не должен вернуть старый запрос.
  harness.flushTimers(200);
  assert.strictEqual(store.getNav().query, "", "debounce вернул запрос после очистки");
  assert.strictEqual(navCalls, 2, "после очистки был лишний setNav");
});

/* --------------------------------------------------------------------------
   е) 20 событий health в кадре → один updateRowStates
   -------------------------------------------------------------------------- */

test("е) 20 событий health — ровно один updateRowStates в кадре", function () {
  const app = boot();
  const MR = app.MR;
  const store = MR.store;

  const originalUpdate = MR.pult.table.updateRowStates;
  let calls = 0;
  MR.pult.table.updateRowStates = function () {
    calls += 1;
    return originalUpdate.apply(this, arguments);
  };

  for (let index = 0; index < 20; index += 1) store.emit("health");
  assert.strictEqual(calls, 0, "updateRowStates вызван до кадра");

  harness.flushTimers(20);
  assert.strictEqual(calls, 1, "20 событий в кадре дали " + calls + " updateRowStates вместо одного");

  harness.flushTimers(200);
  assert.strictEqual(calls, 1, "лишний updateRowStates без новых событий health");
});

/* --------------------------------------------------------------------------
   ж) render() без аргументов ≡ render(полный набор зон)
   -------------------------------------------------------------------------- */

function spyZone(app, counters) {
  const MR = app.MR;
  const original = {
    library: MR.pult.library.render,
    table: MR.pult.table.render,
    player: MR.pult.player.render,
    settings: MR.pult.settings.sync,
  };
  MR.pult.library.render = function () {
    counters.library += 1;
    return original.library.apply(this, arguments);
  };
  MR.pult.table.render = function () {
    counters.table += 1;
    return original.table.apply(this, arguments);
  };
  MR.pult.player.render = function () {
    counters.player += 1;
    return original.player.apply(this, arguments);
  };
  MR.pult.settings.sync = function () {
    counters.settings += 1;
    return original.settings.apply(this, arguments);
  };
}

test("ж) render() без аргументов эквивалентен render(полный набор зон)", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const counters = { library: 0, table: 0, player: 0, settings: 0 };
  spyZone(app, counters);

  function reset() {
    counters.library = 0;
    counters.table = 0;
    counters.player = 0;
    counters.settings = 0;
  }

  function probe() {
    return {
      counters: {
        library: counters.library,
        table: counters.table,
        player: counters.player,
        settings: counters.settings,
      },
      heading: doc.querySelector("#pult-heading").textContent,
      search: doc.querySelector("#pult-search").value,
      working: doc.querySelector("#pult-working").getAttribute("aria-pressed"),
      accent: doc.documentElement.dataset.pultAccent,
      rows: rows(doc).length,
      sort: doc.querySelector(".pult-th.pult-col--name").getAttribute("aria-sort"),
    };
  }

  // Состояние, которое видно во всех зонах: категория + поиск + акцент + сорт.
  MR.store.setNav({ scope: "favorites", query: "fm" });
  MR.store.setPultPrefs({ accent: "green", sort: { key: "name", dir: "desc" } });
  harness.flushTimers(5);

  reset();
  const explicitZones = MR.pult.render(ALL_ZONES.slice());
  const explicit = probe();

  reset();
  const implicitZones = MR.pult.render();
  const implicit = probe();

  assert.deepStrictEqual(explicitZones, ALL_ZONES, "render(zones) вернул не тот набор зон");
  assert.deepStrictEqual(implicitZones, ALL_ZONES, "render() без аргументов — не полный набор");
  assert.deepStrictEqual(explicit.counters,
    { library: 1, table: 1, player: 1, settings: 1 },
    "полный набор зон должен один раз тронуть каждую подсистему");
  assert.deepStrictEqual(implicit, explicit,
    "render() без аргументов не эквивалентен render(полный набор зон)");

  // Точечная зона не задевает остальные подсистемы.
  reset();
  const headingZones = MR.pult.render(["heading"]);
  assert.deepStrictEqual(headingZones, ["heading"], "запрошена только зона heading");
  assert.deepStrictEqual(counters, { library: 0, table: 0, player: 0, settings: 0 },
    "зона heading задела другие подсистемы");

  // Неизвестная зона игнорируется (контракт §17), известные — рисуются.
  reset();
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = function (message) { warnings.push(String(message)); };
  try {
    const mixed = MR.pult.render(["heading", "no-such-zone"]);
    assert.deepStrictEqual(mixed, ["heading"], "неизвестная зона должна игнорироваться");
  } finally {
    console.warn = originalWarn;
  }
  assert.ok(warnings.some(function (message) {
    return message.indexOf("no-such-zone") !== -1;
  }), "нет предупреждения о неизвестной зоне");
});

/* --------------------------------------------------------------------------
   з) минималистичный режим из «Карточек» не протекает в «Пульт»
   -------------------------------------------------------------------------- */

test("з) перф-режим «Карточек» не оставляет «Пульт» в минималистичном состоянии", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const store = MR.store;

  const allStations = store.state.stations.length;
  assert.ok(allStations > store.state.favorites.size,
    "предусловие: станций должно быть больше, чем избранных");

  // Владелец включает режим в «Карточках» и переходит в «Пульт».
  store.setLayout("cards");
  store.setPerfMode(true);
  assert.strictEqual(store.isPerfModeActive(), true, "режим не включился в «Карточках»");
  assert.ok(doc.body.classList.contains("is-perf-mode"), "нет body.is-perf-mode в «Карточках»");

  store.setLayout("console");

  // Предпочтение сохранено, но в «Пульте» режим не активен и ничего не пишется.
  assert.strictEqual(store.state.ui.perfMode, true, "переключение компоновки сбросило настройку");
  assert.strictEqual(store.isPerfModeActive(), false, "в «Пульте» режим активен");
  assert.strictEqual(doc.body.classList.contains("is-perf-mode"), false,
    "в «Пульте» остался body.is-perf-mode");
  assert.strictEqual(doc.documentElement.dataset.perf, "off",
    "в «Пульте» остался html[data-perf=\"on\"]");
  assert.strictEqual(doc.querySelector("#pult-root").classList.contains("pult--perf"), false,
    "на «Пульта» остался класс pult--perf");

  // «Пульт» полностью рабочий: таблица со всеми станциями, а не только избранным.
  assert.strictEqual(rows(doc).length, allStations,
    "таблица «Пульта» осталась в минималистичном списке");
  assert.strictEqual(doc.querySelector("#pult-heading").textContent, "Все станции",
    "заголовок «Пульта» остался «Избранные»");
  assert.ok(doc.querySelector("#pult-sidebar"), "библиотека «Пульта» недоступна");
  assert.ok(doc.querySelector("#pult-search"), "поиск «Пульта» недоступен");

  // Возврат в «Карточки» возвращает сохранённый режим.
  store.setLayout("cards");
  assert.strictEqual(store.isPerfModeActive(), true, "режим не вернулся в «Карточки»");
  assert.strictEqual(store.state.ui.perfMode, true, "настройка режима потерялась");
});

/* -------------------------------------------------------------------------- */

console.log("\nИтог: " + passed + "/" + (passed + failures.length) + " проверок ok.");
if (failures.length) {
  console.log("\nПадения:");
  failures.forEach(function (item) {
    console.log("  ✗ " + item.name + " — " + (item.error && item.error.stack || item.error));
  });
}
process.exitCode = failures.length ? 1 : 0;
