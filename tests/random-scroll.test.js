/**
 * tests/random-scroll.test.js — B28: «случайная станция» прокручивает список.
 *
 * Запуск: node tests/random-scroll.test.js
 *
 * Проверяется поведение (реальные модули на FakeNode-DOM из tests/_harness.js):
 *   а) «Пульт», случай А: таблица открыта, строка в ней есть — один
 *      scrollIntoView({block:"nearest"}) по строке выбранной станции;
 *   б) «Пульт», случай Б (строка за фильтром): навигация сбрасывается к
 *      «Все станции» (scope/groupId/query/workingOnly), таблица перерисована,
 *      прокрутка — к строке выбранной станции;
 *   в) «Пульт», случай Б (страница настроек): слой закрывается, nav.scope
 *      становится "all", прокрутка — к строке станции;
 *   г) «Карточки», случай А: вкладка станций открыта, строка видима —
 *      прокрутка строки .station-row активной панели;
 *   д) «Карточки», случай Б (вкладка «Избранные», станция не избранная):
 *      открывается вкладка станций со сброшенными фильтрами, прокрутка к
 *      строке в #stations-list;
 *   е) «Карточки», случай Б (вкладка «Эквалайзер»): список не открыт —
 *      сброс к «Все станции» и прокрутка;
 *   ж) MR.audio.random() не поменял станцию (пустой пул) — прокрутки нет.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const harness = require("./_harness.js");

const ROOT = path.resolve(__dirname, "..");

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
  "js/ui/stations.js",
  "js/ui/player.js",
  "js/ui/layouts/manager.js",
  "js/ui/layouts/cards.js",
  "js/ui/layouts/console.js",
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

/* --------------------------------------------------------------------------
   Перехват scrollIntoView: пишем узел и параметры каждого вызова.
   -------------------------------------------------------------------------- */

const proto = harness.FakeNode.prototype;
const originalScrollIntoView = proto.scrollIntoView;
let scrolled = [];

function startScrollSpy() {
  scrolled = [];
  proto.scrollIntoView = function (options) {
    scrolled.push({ node: this, options: options || null });
  };
}

function stopScrollSpy() {
  proto.scrollIntoView = originalScrollIntoView;
}

/** id станции, к которой прокрутили (или null). */
function scrolledStationId() {
  const entry = scrolled[0];
  if (!entry || !entry.node.getAttribute) return null;
  return entry.node.getAttribute("data-station-id");
}

/* --------------------------------------------------------------------------
   Boot приложения: Пульт активен по умолчанию (config.layouts[0]).
   -------------------------------------------------------------------------- */

function boot() {
  const env = harness.installGlobals({ html: BODY_MARKUP, localStorage: harness.createStorage() });
  delete global.MR;
  harness.loadModules(MODULES, { fresh: true });
  const MR = global.MR;
  MR.store.init();
  MR.toast.init();
  MR.modal.init();
  MR.commands.init();
  MR.views.init();
  MR.stationsUI.init();
  MR.playerUI.init();
  MR.pult.init();
  MR.layouts.init();

  // Аудио-сервис в этом стенде не поднимается: «случайная станция»
  // подменяется стабом, который переключает playback как MR.audio.random().
  MR.audio = {
    random: function () {
      MR.audio.pick();
    },
    pick: function () {},
  };
  return { env: env, MR: MR, doc: env.document };
}

/** Стаб random(): включает станцию с id, как это делает MR.audio.random(). */
function stubRandomPicks(app, stationId) {
  const MR = app.MR;
  MR.audio.pick = function () {
    MR.store.setPlayback({ stationId: stationId, status: "playing", isPlaying: true });
  };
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

console.log("\nB28: случайная станция прокручивает список");

/* --------------------------------------------------------------------------
   а) «Пульт», случай А — таблица открыта, строка видима
   -------------------------------------------------------------------------- */

test("а) Пульт: открытый список прокручивается к выбранной строке", function () {
  const app = boot();
  const MR = app.MR;
  const station = MR.store.state.stations[2] || MR.store.state.stations[0];
  assert.ok(station, "предусловие: в store есть станции");
  stubRandomPicks(app, station.id);

  startScrollSpy();
  try {
    MR.commands.run("playback:random");
    harness.flushTimers(30); // кадр rAF — отложенная прокрутка
  } finally {
    stopScrollSpy();
  }

  assert.strictEqual(scrolled.length, 1,
    "ожидался один scrollIntoView, было " + scrolled.length);
  assert.strictEqual(scrolledStationId(), station.id,
    "прокрутка не к той строке");
  assert.ok(scrolled[0].options && scrolled[0].options.block === "nearest",
    "scrollIntoView без block:'nearest'");
  assert.strictEqual(MR.store.getNav().scope, "all",
    "открытый список не должен сбрасывать навигацию");
});

/* --------------------------------------------------------------------------
   б) «Пульт», случай Б — строка скрыта фильтром
   -------------------------------------------------------------------------- */

test("б) Пульт: строка за фильтром — сброс к «Все станции» и прокрутка", function () {
  const app = boot();
  const MR = app.MR;
  const doc = app.doc;
  const station = MR.store.state.stations[1] || MR.store.state.stations[0];

  // Фильтр, за которым нет ни одной станции (health пуст — «рабочих» нет).
  MR.store.setNav({ workingOnly: true });
  assert.strictEqual(doc.querySelectorAll("#pult-stations .pult-row").length, 0,
    "предусловие: таблица пуста под фильтром");
  stubRandomPicks(app, station.id);

  startScrollSpy();
  try {
    MR.commands.run("playback:random");
    harness.flushTimers(30);
  } finally {
    stopScrollSpy();
  }

  const nav = MR.store.getNav();
  assert.strictEqual(nav.scope, "all", "навигация не сброшена к «Все станции»");
  assert.strictEqual(nav.query, "", "поиск не сброшен");
  assert.strictEqual(nav.workingOnly, false, "фильтр «Только рабочие» не сброшен");
  assert.ok(doc.querySelectorAll("#pult-stations .pult-row").length > 0,
    "таблица не перерисована после сброса фильтров");
  assert.strictEqual(scrolled.length, 1, "ожидался один scrollIntoView");
  assert.strictEqual(scrolledStationId(), station.id, "прокрутка не к той строке");
});

/* --------------------------------------------------------------------------
   в) «Пульт», случай Б — открыта «страница» настроек
   -------------------------------------------------------------------------- */

test("в) Пульт: страница настроек — выход в «Все станции» и прокрутка", function () {
  const app = boot();
  const MR = app.MR;
  MR.pult.openView("settings");
  assert.strictEqual(MR.store.getNav().scope, "settings",
    "предусловие: открыта страница настроек");
  assert.strictEqual(MR.pult.isPageLayerOpen(), true,
    "предусловие: слой страницы открыт");

  const station = MR.store.state.stations[0];
  stubRandomPicks(app, station.id);

  startScrollSpy();
  try {
    MR.commands.run("playback:random");
    harness.flushTimers(30);
  } finally {
    stopScrollSpy();
  }

  assert.strictEqual(MR.store.getNav().scope, "all",
    "со страницы не вернулись в «Все станции»");
  assert.strictEqual(MR.pult.isPageLayerOpen(), false, "слой страницы не закрыт");
  assert.strictEqual(scrolled.length, 1, "ожидался один scrollIntoView");
  assert.strictEqual(scrolledStationId(), station.id, "прокрутка не к той строке");
});

/* --------------------------------------------------------------------------
   г) «Карточки», случай А — вкладка станций
   -------------------------------------------------------------------------- */

test("г) Карточки: вкладка станций прокручивается к строке", function () {
  const app = boot();
  const MR = app.MR;
  const doc = app.doc;

  MR.store.setLayout("cards");
  harness.flushTimers(30); // активация карточек + render
  assert.strictEqual(MR.layouts.activeId(), "cards", "предусловие: активны «Карточки»");
  assert.strictEqual(MR.store.state.view, "stations", "предусловие: вкладка станций");

  const station = MR.store.state.stations[2] || MR.store.state.stations[0];
  stubRandomPicks(app, station.id);

  startScrollSpy();
  try {
    MR.commands.run("playback:random");
    harness.flushTimers(30);
  } finally {
    stopScrollSpy();
  }

  assert.strictEqual(scrolled.length, 1, "ожидался один scrollIntoView");
  assert.strictEqual(scrolledStationId(), station.id, "прокрутка не к той строке");
  const row = scrolled[0].node;
  assert.ok(row.classList.contains("station-row"),
    "прокрутка не к строке .station-row: " + row.tagName);
  const panel = row.closest(".view-panel");
  assert.ok(panel && !panel.hidden, "строка в скрытой панели списка");
});

/* --------------------------------------------------------------------------
   д) «Карточки», случай Б — вкладка «Избранные», станция не избранная
   -------------------------------------------------------------------------- */

test("д) Карточки: избранное без станции — переход в «Все станции» и прокрутка", function () {
  const app = boot();
  const MR = app.MR;
  const doc = app.doc;

  MR.store.setLayout("cards");
  harness.flushTimers(30);
  MR.store.setView("favorites");
  harness.flushTimers(30);
  assert.strictEqual(MR.store.state.view, "favorites", "предусловие: вкладка избранного");

  const stations = MR.store.state.stations;
  const notFavorite = stations.filter(function (station) {
    return !MR.store.state.favorites.has(station.id);
  })[0] || stations[0];
  assert.ok(notFavorite, "предусловие: есть станция вне избранного");
  stubRandomPicks(app, notFavorite.id);

  startScrollSpy();
  try {
    MR.commands.run("playback:random");
    harness.flushTimers(30);
  } finally {
    stopScrollSpy();
  }

  assert.strictEqual(MR.store.state.view, "stations",
    "вкладка «Все станции» не открыта");
  const nav = MR.store.getNav();
  assert.strictEqual(nav.scope, "all", "навигация не сброшена к «Все станции»");
  assert.strictEqual(scrolled.length, 1, "ожидался один scrollIntoView");
  assert.strictEqual(scrolledStationId(), notFavorite.id, "прокрутка не к той строке");
  const list = doc.querySelector("#stations-list");
  assert.ok(list.contains(scrolled[0].node), "прокрутка не к строке #stations-list");
});

/* --------------------------------------------------------------------------
   е) «Карточки», случай Б — вкладка «Эквалайзер»
   -------------------------------------------------------------------------- */

test("е) Карточки: эквалайзер — открытие списка станций и прокрутка", function () {
  const app = boot();
  const MR = app.MR;
  const doc = app.doc;

  MR.store.setLayout("cards");
  harness.flushTimers(30);
  MR.store.setView("equalizer");
  harness.flushTimers(30);
  assert.strictEqual(MR.store.state.view, "equalizer", "предусловие: вкладка эквалайзера");

  const station = MR.store.state.stations[0];
  stubRandomPicks(app, station.id);

  startScrollSpy();
  try {
    MR.commands.run("playback:random");
    harness.flushTimers(30);
  } finally {
    stopScrollSpy();
  }

  assert.strictEqual(MR.store.state.view, "stations",
    "вкладка «Все станции» не открыта");
  const panelStations = doc.querySelector("#panel-stations");
  assert.ok(panelStations && !panelStations.hidden, "панель списка станций скрыта");
  assert.strictEqual(scrolled.length, 1, "ожидался один scrollIntoView");
  assert.strictEqual(scrolledStationId(), station.id, "прокрутка не к той строке");
});

/* --------------------------------------------------------------------------
   ж) случай «random не выбрал станцию» — прокрутки нет
   -------------------------------------------------------------------------- */

test("ж) пустой пул случайной станции — прокрутки нет", function () {
  const app = boot();
  const MR = app.MR;
  const station = MR.store.state.stations[0];

  // Станция уже включена; random ничего не меняет (пустой пул → тост).
  MR.store.setPlayback({ stationId: station.id, status: "playing", isPlaying: true });
  MR.audio.pick = function () {};

  startScrollSpy();
  try {
    MR.commands.run("playback:random");
    harness.flushTimers(30);
  } finally {
    stopScrollSpy();
  }

  assert.strictEqual(scrolled.length, 0,
    "без смены станции прокрутки быть не должно, было " + scrolled.length);
  assert.strictEqual(MR.store.getNav().scope, "all",
    "навигация не должна сбрасываться без смены станции");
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
