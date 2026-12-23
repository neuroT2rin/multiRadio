/**
 * tests/nav-model.test.js — единая модель навигации в сторе (T04, §11.4).
 * Запуск: node tests/nav-model.test.js
 *
 * Проверяется контракт §11.4:
 *  • state.nav = {scope, groupId, query, workingOnly} и state.ui.nav;
 *  • getNav/setNav/getNavMemory/setNavMemory, setFilters как алиас, clearFilters;
 *  • проекции deriveFilters/deriveView (чистые функции);
 *  • инварианты scope (favorites/group/recent/equalizer/recordings), приоритет
 *    старого setFilters (recent > favorites > group > all), query ≤ 60,
 *    несуществующий groupId → null;
 *  • память навигации представлений (console/cards независимо);
 *  • гидратация старого снимка без ui.nav и сериализация;
 *  • поведение UI: station-form не сбрасывает категорию, console.deactivate()
 *    проецирует категорию во вкладку «Карточек», «/» из служебных разделов,
 *    отсутствие localState в контроллере «Пульта».
 */
"use strict";

const path = require("path");
const fs = require("fs");
const assert = require("assert");
const harness = require("./_harness.js");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
const failures = [];

function out(line) {
  process.stdout.write(line + "\n");
}

function brief(error) {
  const message = (error && (error.message || String(error))) || "ошибка";
  return String(message).split(/\r?\n/)[0];
}

function test(name, fn) {
  try {
    fn();
    passed += 1;
    out("  ✓ " + name);
  } catch (error) {
    failures.push({ name: name, error: error });
    out("  ✗ " + name + " — " + brief(error));
  }
}

/* --------------------------------------------------------------------------
   Стор в минимальном браузерном окружении (как tests/store.test.js)
   -------------------------------------------------------------------------- */

function installCore() {
  const env = harness.installGlobals();
  harness.loadModules([
    "js/core/utils.js",
    "js/config/app.js",
    "js/config/stations.js",
    "js/config/equalizer.js",
    "js/config/backgrounds.js",
    "js/core/storage.js",
    "js/core/state.js",
  ], { fresh: true });
  const MR = global.MR;
  MR.store.init();
  return { env: env, MR: MR, store: MR.store };
}

const core = installCore();
const store = core.store;

/** Чистый старт: сброс к дефолтам (resetAll пишет бэкап — он же чистит навигацию). */
function reset() {
  store.resetAll();
  return store;
}

function group(name) {
  const created = store.addGroup({ name: name || "Навигация", stationIds: [] });
  assert.strictEqual(created.ok, true, "предусловие: группа не создана");
  return created.group.id;
}

out("\nМодель навигации (T04, §11.4)");

/* --------------------------------------------------------------------------
   1. Дефолты
   -------------------------------------------------------------------------- */

test("1. дефолты: nav — «все станции», ui.nav помнит обе компоновки", function () {
  reset();
  assert.deepStrictEqual(store.getNav(), {
    scope: "all", groupId: null, query: "", workingOnly: false,
  });
  assert.deepStrictEqual(store.state.ui.nav.console, {
    scope: "all", groupId: null, query: "", workingOnly: false,
  });
  assert.deepStrictEqual(store.state.ui.nav.cards, {
    scope: "all", groupId: null, query: "", workingOnly: false,
  });
  // Проекции дефолта совпадают с прежним состоянием filters/view.
  assert.deepStrictEqual(store.state.filters, {
    favoritesOnly: false, workingOnly: false, recentOnly: false, groupId: null, query: "",
  });
  assert.strictEqual(store.state.view, "stations");
});

test("2. getNav() отдаёт копию: мутация снаружи не меняет состояние", function () {
  reset();
  const nav = store.getNav();
  nav.scope = "favorites";
  nav.query = "взлом";
  assert.strictEqual(store.getNav().scope, "all");
  assert.strictEqual(store.getNav().query, "");
});

test("3. setNav возвращает нормализованный NavState (копию)", function () {
  reset();
  const result = store.setNav({ scope: "favorites" });
  assert.deepStrictEqual(result, {
    scope: "favorites", groupId: null, query: "", workingOnly: false,
  });
  result.scope = "recent";
  assert.strictEqual(store.getNav().scope, "favorites", "возврат setNav не должен быть ссылкой на состояние");
});

/* --------------------------------------------------------------------------
   2. Все переходы scope
   -------------------------------------------------------------------------- */

test("4. scope favorites → favoritesOnly, группа снята, вкладка «Карточек» не тронута", function () {
  reset();
  const groupId = group("Избранные-группа");
  store.setNav({ scope: "group", groupId: groupId });
  store.setView("stations");

  store.setNav({ scope: "favorites" });
  assert.strictEqual(store.state.filters.favoritesOnly, true);
  assert.strictEqual(store.state.filters.groupId, null);
  assert.strictEqual(store.state.filters.recentOnly, false);
  // T04: в «Пультах» категория не переключает скрытую вкладку — view меняют
  // только equalizer/recordings (проекция на переходах представлений).
  assert.strictEqual(store.state.view, "stations",
    "scope favorites не должен менять view (иначе T02-кейс 5 ломается)");
});

test("5. scope recent → recentOnly, группа допустима и сохраняется", function () {
  reset();
  const groupId = group("Недавние-группа");
  store.setNav({ scope: "recent", groupId: groupId });
  assert.strictEqual(store.state.filters.recentOnly, true);
  assert.strictEqual(store.state.filters.favoritesOnly, false);
  assert.strictEqual(store.state.filters.groupId, groupId);
});

test("6. scope group → groupId, favoritesOnly снят", function () {
  reset();
  const groupId = group("Группа-переход");
  store.setNav({ scope: "favorites" });
  store.setNav({ scope: "group", groupId: groupId });
  assert.strictEqual(store.state.filters.favoritesOnly, false);
  assert.strictEqual(store.state.filters.groupId, groupId);
  assert.strictEqual(store.state.filters.recentOnly, false);
  assert.strictEqual(store.state.view, "stations");
});

test("7. scope equalizer → view equalizer, фильтры сброшены", function () {
  reset();
  const groupId = group("Эквалайзер-группа");
  store.setNav({ scope: "group", groupId: groupId, query: "рок", workingOnly: true });
  store.setNav({ scope: "equalizer" });
  assert.strictEqual(store.state.view, "equalizer");
  assert.strictEqual(store.getNav().query, "");
  assert.strictEqual(store.getNav().workingOnly, false);
  assert.strictEqual(store.getNav().groupId, null);
  assert.strictEqual(store.state.filters.favoritesOnly, false);
  assert.strictEqual(store.state.filters.groupId, null);
});

test("8. scope recordings → view recordings", function () {
  reset();
  store.setNav({ scope: "recordings" });
  assert.strictEqual(store.state.view, "recordings");
  assert.strictEqual(store.getNav().query, "");
  store.setNav({ scope: "all" });
  // Возврат к станциям: view меняет только следующий переход представления.
  assert.strictEqual(store.getNav().scope, "all");
});

test("9. scope all сбрасывает группу и категории", function () {
  reset();
  const groupId = group("Сброс-группа");
  store.setNav({ scope: "favorites", query: "jazz" });
  store.setNav({ scope: "all", groupId: groupId });
  assert.strictEqual(store.state.filters.favoritesOnly, false);
  assert.strictEqual(store.state.filters.recentOnly, false);
  assert.strictEqual(store.state.filters.groupId, null, "scope all не держит группу");
  assert.strictEqual(store.state.filters.query, "jazz", "query не относится к scope");
});

/* --------------------------------------------------------------------------
   3. Инварианты и нормализация
   -------------------------------------------------------------------------- */

test("10. query обрезается до 60 символов", function () {
  reset();
  const long = "я".repeat(80);
  store.setNav({ query: long });
  assert.strictEqual(store.getNav().query.length, 60);
  assert.strictEqual(store.state.filters.query.length, 60);
});

test("11. query обрезается и при переполнении через setFilters", function () {
  reset();
  store.setFilters({ query: "x".repeat(120) });
  assert.strictEqual(store.state.filters.query.length, 60);
  assert.strictEqual(store.getNav().query.length, 60);
});

test("12. несуществующий groupId → null, scope group вырождается в all", function () {
  reset();
  store.setNav({ scope: "group", groupId: "нет-такой-группы" });
  assert.strictEqual(store.getNav().groupId, null);
  assert.strictEqual(store.getNav().scope, "all");
  assert.strictEqual(store.state.filters.groupId, null);
});

test("13. неизвестный scope откатывается к all", function () {
  reset();
  store.setNav({ scope: "bogus-scope" });
  assert.strictEqual(store.getNav().scope, "all");
  store.setNav({ scope: "console" });
  assert.strictEqual(store.getNav().scope, "all", "«console» — компоновка, а не область навигации");
});

test("14. workingOnly — boolean в nav и в проекции", function () {
  reset();
  store.setNav({ workingOnly: 1 });
  assert.strictEqual(store.getNav().workingOnly, true);
  assert.strictEqual(store.state.filters.workingOnly, true);
  store.setNav({ workingOnly: 0 });
  assert.strictEqual(store.getNav().workingOnly, false);
  assert.strictEqual(store.state.filters.workingOnly, false);
});

/* --------------------------------------------------------------------------
   4. Проекции deriveFilters / deriveView
   -------------------------------------------------------------------------- */

test("15. deriveFilters: инварианты §11.4", function () {
  const MR = core.MR;
  assert.deepStrictEqual(MR.store.deriveFilters({ scope: "favorites", query: "a" }), {
    favoritesOnly: true, workingOnly: false, recentOnly: false, groupId: null, query: "a",
  });
  assert.deepStrictEqual(MR.store.deriveFilters({ scope: "recent", groupId: "g" }), {
    favoritesOnly: false, workingOnly: false, recentOnly: true, groupId: "g", query: "",
  });
  assert.deepStrictEqual(MR.store.deriveFilters({ scope: "group", groupId: "g", workingOnly: true }), {
    favoritesOnly: false, workingOnly: true, recentOnly: false, groupId: "g", query: "",
  });
  assert.deepStrictEqual(MR.store.deriveFilters({}), {
    favoritesOnly: false, workingOnly: false, recentOnly: false, groupId: null, query: "",
  });
});

test("16. deriveView: favorites/equalizer/recordings, остальные — stations", function () {
  const MR = core.MR;
  assert.strictEqual(MR.store.deriveView({ scope: "favorites" }), "favorites");
  assert.strictEqual(MR.store.deriveView({ scope: "equalizer" }), "equalizer");
  assert.strictEqual(MR.store.deriveView({ scope: "recordings" }), "recordings");
  assert.strictEqual(MR.store.deriveView({ scope: "recent" }), "stations");
  assert.strictEqual(MR.store.deriveView({ scope: "group", groupId: "g" }), "stations");
  assert.strictEqual(MR.store.deriveView({ scope: "all" }), "stations");
  assert.strictEqual(MR.store.deriveView({}), "stations");
});

test("17. deriveView никогда не возвращает «console»", function () {
  const MR = core.MR;
  const scopes = ["all", "favorites", "recent", "group", "equalizer", "recordings", "bogus"];
  scopes.forEach(function (scope) {
    const view = MR.store.deriveView({ scope: scope, groupId: "g" });
    assert.notStrictEqual(view, "console", "deriveView(" + scope + ") вернул console");
    assert.ok(["stations", "favorites", "equalizer", "recordings"].indexOf(view) !== -1,
      "deriveView(" + scope + ") вернул неизвестный view: " + view);
  });
});

/* --------------------------------------------------------------------------
   5. setFilters как алиас: приоритеты и обратная совместимость
   -------------------------------------------------------------------------- */

test("18. setFilters({favoritesOnly}) → nav.scope favorites", function () {
  reset();
  store.setFilters({ favoritesOnly: true });
  assert.strictEqual(store.getNav().scope, "favorites");
  assert.strictEqual(store.state.filters.favoritesOnly, true);
});

test("19. приоритет: recentOnly важнее favoritesOnly", function () {
  reset();
  store.setFilters({ favoritesOnly: true, recentOnly: true });
  assert.strictEqual(store.getNav().scope, "recent",
    "при recentOnly+favoritesOnly выигрывает recent");
  assert.strictEqual(store.state.filters.recentOnly, true);
  assert.strictEqual(store.state.filters.favoritesOnly, false);
});

test("20. приоритет: favoritesOnly важнее groupId", function () {
  reset();
  const groupId = group("Приоритет-группа");
  store.setFilters({ favoritesOnly: true, groupId: groupId });
  assert.strictEqual(store.getNav().scope, "favorites");
  assert.strictEqual(store.getNav().groupId, null);
});

test("21. приоритет: groupId при пустых флагах → scope group", function () {
  reset();
  const groupId = group("Приоритет-группа-2");
  store.setFilters({ groupId: groupId });
  assert.strictEqual(store.getNav().scope, "group");
  assert.strictEqual(store.getNav().groupId, groupId);
});

test("22. recentOnly вместе с группой: «недавние» показывают только её", function () {
  reset();
  const groupId = group("Недавние-и-группа");
  store.setFilters({ recentOnly: true, groupId: groupId });
  assert.strictEqual(store.getNav().scope, "recent");
  assert.strictEqual(store.getNav().groupId, groupId);
  assert.strictEqual(store.state.filters.recentOnly, true);
  assert.strictEqual(store.state.filters.groupId, groupId);
});

test("23. снятие флагов возвращает scope all", function () {
  reset();
  const groupId = group("Снятие-группа");
  store.setFilters({ recentOnly: true, groupId: groupId });
  store.setFilters({ recentOnly: false, groupId: null });
  assert.strictEqual(store.getNav().scope, "all");
  assert.strictEqual(store.state.filters.recentOnly, false);
  assert.strictEqual(store.state.filters.groupId, null);
});

test("24. setFilters сохраняет query/workingOnly и возвращает filters", function () {
  reset();
  store.setFilters({ query: "fip", workingOnly: true });
  assert.strictEqual(store.getNav().query, "fip");
  assert.strictEqual(store.getNav().workingOnly, true);
  const returned = store.setFilters({ favoritesOnly: true });
  assert.strictEqual(returned.favoritesOnly, true);
  assert.strictEqual(returned.query, "fip", "setFilters не сбрасывает query");
  assert.strictEqual(returned.workingOnly, true);
});

test("25. clearFilters сбрасывает всё и возвращает NavState", function () {
  reset();
  const groupId = group("Сброс-всё");
  store.setFilters({ favoritesOnly: true, query: "рок", workingOnly: true });
  store.setNav({ scope: "group", groupId: groupId });
  const cleared = store.clearFilters();
  assert.deepStrictEqual(cleared, {
    scope: "all", groupId: null, query: "", workingOnly: false,
  });
  assert.deepStrictEqual(store.state.filters, {
    favoritesOnly: false, workingOnly: false, recentOnly: false, groupId: null, query: "",
  });
});

test("26. setNav эмитит filters всегда, view — только при смене", function () {
  reset();
  let filtersEvents = 0;
  let viewEvents = 0;
  const offFilters = store.on("filters", function () { filtersEvents += 1; });
  const offView = store.on("view", function () { viewEvents += 1; });

  store.setNav({ scope: "favorites" });
  assert.strictEqual(filtersEvents, 1, "setNav не эмитит filters");
  assert.strictEqual(viewEvents, 0, "категория «Избранные» не должна переключать view в сторе");

  store.setNav({ scope: "equalizer" });
  assert.strictEqual(filtersEvents, 2);
  assert.strictEqual(viewEvents, 1, "переход в equalizer обязан эмитить view");

  store.setNav({ scope: "equalizer" });
  assert.strictEqual(filtersEvents, 3);
  assert.strictEqual(viewEvents, 1, "повторный тот же scope не эмитит view");

  offFilters();
  offView();
});

/* --------------------------------------------------------------------------
   6. Память навигации ui.nav и снимок
   -------------------------------------------------------------------------- */

test("27. память console и cards независима", function () {
  reset();
  const groupId = group("Память-группа");
  store.setNavMemory("console", { scope: "group", groupId: groupId, query: "рок", workingOnly: true });
  store.setNavMemory("cards", { scope: "favorites", query: "" });

  assert.deepStrictEqual(store.getNavMemory("console"), {
    scope: "group", groupId: groupId, query: "рок", workingOnly: true,
  });
  assert.deepStrictEqual(store.getNavMemory("cards"), {
    scope: "favorites", groupId: null, query: "", workingOnly: false,
  });

  // Запись в одну компоновку не трогает соседнюю.
  store.setNavMemory("console", { scope: "recent" });
  assert.strictEqual(store.getNavMemory("cards").scope, "favorites");
  assert.strictEqual(store.getNavMemory("console").scope, "recent");
});

test("28. setNavMemory валидирует id компоновки и groupId", function () {
  reset();
  store.setNavMemory("nope", { scope: "favorites" });
  assert.strictEqual(store.getNavMemory("nope"), null, "неизвестная компоновка не создаёт запись");

  store.setNavMemory("console", { scope: "group", groupId: "нет-такой" });
  assert.strictEqual(store.getNavMemory("console").groupId, null);
  assert.strictEqual(store.getNavMemory("console").scope, "all");
});

test("29. getNavMemory по умолчанию — дефолтная навигация", function () {
  reset();
  assert.deepStrictEqual(store.getNavMemory("console"), {
    scope: "all", groupId: null, query: "", workingOnly: false,
  });
  assert.strictEqual(store.getNavMemory(""), null);
});

test("30. hydrate старого снимка без ui.nav даёт дефолты", function () {
  reset();
  store.setNav({ scope: "favorites", query: "jazz" });
  store.hydrate({ version: 2, stations: store.serialize().stations });
  assert.deepStrictEqual(store.state.ui.nav.console, {
    scope: "all", groupId: null, query: "", workingOnly: false,
  });
  assert.deepStrictEqual(store.state.ui.nav.cards, {
    scope: "all", groupId: null, query: "", workingOnly: false,
  });
  assert.deepStrictEqual(store.getNav(), {
    scope: "all", groupId: null, query: "", workingOnly: false,
  }, "nav не персистится отдельно: после hydrate — дефолт");
});

test("31. hydrate читает ui.nav и отбрасывает чужой groupId", function () {
  reset();
  const snapshot = store.serialize();
  snapshot.groups = [{ id: "nav-group", name: "Навигация", stationIds: [] }];
  snapshot.ui.nav = {
    console: { scope: "group", groupId: "nav-group", query: "рок", workingOnly: true },
    cards: { scope: "favorites", query: "", workingOnly: false },
  };
  store.hydrate(snapshot);
  assert.deepStrictEqual(store.getNavMemory("console"), {
    scope: "group", groupId: "nav-group", query: "рок", workingOnly: true,
  });
  assert.strictEqual(store.getNavMemory("cards").scope, "favorites");

  const broken = store.serialize();
  broken.groups = [];
  broken.ui.nav = { console: { scope: "group", groupId: "удалённая", query: "" } };
  store.hydrate(broken);
  assert.strictEqual(store.getNavMemory("console").groupId, null, "несуществующий groupId отброшен");
  assert.strictEqual(store.getNavMemory("console").scope, "all");
});

test("32. hydrate понимает старую память «Карточек» ({view})", function () {
  reset();
  const snapshot = store.serialize();
  snapshot.ui.nav = { cards: { view: "favorites" } };
  store.hydrate(snapshot);
  assert.strictEqual(store.getNavMemory("cards").scope, "favorites");
});

test("33. serialize пишет ui.nav и не выносит nav отдельным полем", function () {
  reset();
  const groupId = group("Снимок-группа");
  store.setNavMemory("console", { scope: "group", groupId: groupId, query: "fip" });
  store.setNavMemory("cards", { scope: "recent" });
  const saved = store.serialize();
  assert.strictEqual(saved.version, 2, "формат снимка multiradio:state:v2 не меняется");
  assert.deepStrictEqual(saved.ui.nav.console, {
    scope: "group", groupId: groupId, query: "fip", workingOnly: false,
  });
  assert.strictEqual(saved.ui.nav.cards.scope, "recent");
  assert.strictEqual(Object.prototype.hasOwnProperty.call(saved, "nav"), false,
    "nav персистится только внутри ui.nav");
});

test("34. снимок с ui.nav переживает hydrate (полный круг)", function () {
  reset();
  const groupId = group("Круг-группа");
  store.setNavMemory("cards", { scope: "group", groupId: groupId, workingOnly: true });
  const saved = store.serialize();
  store.hydrate(saved);
  assert.deepStrictEqual(store.getNavMemory("cards"), {
    scope: "group", groupId: groupId, query: "", workingOnly: true,
  });
});

/* --------------------------------------------------------------------------
   B21: «Настройки пульта» и «Статистика» — состояния навигации «Пульта»
   -------------------------------------------------------------------------- */

test("B21-1. settings/stats — допустимые scope, проекции и снятие группы", function () {
  reset();
  const groupId = group("B21-группа");
  store.setNav({ scope: "group", groupId: groupId, query: "рок", workingOnly: true });

  store.setNav({ scope: "settings" });
  assert.deepStrictEqual(store.getNav(), {
    scope: "settings", groupId: null, query: "рок", workingOnly: true,
  }, "settings не стал состоянием навигации или потерял query/workingOnly");
  assert.strictEqual(store.state.filters.favoritesOnly, false);
  assert.strictEqual(store.state.filters.recentOnly, false);
  assert.strictEqual(store.state.filters.groupId, null);
  assert.strictEqual(store.state.view, "stations",
    "settings не должен менять вкладку «Карточек» (view)");

  store.setNav({ scope: "stats" });
  assert.strictEqual(store.getNav().scope, "stats", "stats не стал состоянием навигации");
  assert.deepStrictEqual(store.getNav(), {
    scope: "stats", groupId: null, query: "рок", workingOnly: true,
  }, "stats не сохранил категорийные фильтры");

  assert.deepStrictEqual(MR.store.deriveFilters({ scope: "settings", query: "a" }), {
    favoritesOnly: false, workingOnly: false, recentOnly: false, groupId: null, query: "a",
  }, "deriveFilters(settings) сломал проекцию");
  assert.strictEqual(MR.store.deriveView({ scope: "settings" }), "stations");
  assert.strictEqual(MR.store.deriveView({ scope: "stats" }), "stations");
});

test("B21-2. память ui.nav.console хранит settings/stats и переживает reload", function () {
  reset();
  store.setNavMemory("console", { scope: "settings", query: "джаз" });
  assert.deepStrictEqual(store.getNavMemory("console"), {
    scope: "settings", groupId: null, query: "джаз", workingOnly: false,
  }, "settings не сохраняется в памяти навигации");

  store.setNavMemory("console", { scope: "stats" });
  const saved = store.serialize();
  assert.strictEqual(saved.ui.nav.console.scope, "stats",
    "serialize не пишет stats в ui.nav.console");

  // «Reload»: новый стор из того же снимка.
  store.hydrate(saved);
  assert.strictEqual(store.getNavMemory("console").scope, "stats",
    "hydrate потерял stats в ui.nav.console");

  store.setNavMemory("console", { scope: "group", groupId: "нет-такой" });
  assert.deepStrictEqual(store.getNavMemory("console"), {
    scope: "all", groupId: null, query: "", workingOnly: false,
  }, "несуществующая группа не выродилась в all");
});

/* --------------------------------------------------------------------------
   7. Взаимодействие с остальным сторожем
   -------------------------------------------------------------------------- */

test("35. удаление группы снимает её из навигации", function () {
  reset();
  const groupId = group("Удаляемая");
  store.setNav({ scope: "group", groupId: groupId });
  store.deleteGroup(groupId);
  assert.strictEqual(store.getNav().groupId, null);
  assert.strictEqual(store.getNav().scope, "all");
  assert.strictEqual(store.state.filters.groupId, null);
});

test("36. getVisibleStations не изменил семантику: группа + поиск", function () {
  reset();
  const first = store.state.stations[0].id;
  const second = store.state.stations[1].id;
  const groupId = group("Видимость");
  store.assignStationToGroup(first, groupId);
  store.assignStationToGroup(second, groupId);

  store.setNav({ scope: "group", groupId: groupId });
  const inGroup = store.getVisibleStations().map(function (station) { return station.id; });
  assert.ok(inGroup.length === 2 && inGroup.indexOf(first) !== -1 && inGroup.indexOf(second) !== -1,
    "фильтр группы показывает ровно её станции");

  store.setNav({ query: store.findStation(first).name });
  assert.deepStrictEqual(store.getVisibleStations().map(function (station) { return station.id; }), [first]);

  store.setNav({ workingOnly: true });
  assert.deepStrictEqual(store.getVisibleStations(), [], "workingOnly без health не пропускает станции");
});

test("37. «избранные» + query: фильтры работают вместе как раньше", function () {
  reset();
  const first = store.state.stations[0];
  store.toggleFavorite(first.id);
  store.setNav({ scope: "favorites", query: first.name });
  const visible = store.getVisibleStations();
  assert.strictEqual(visible.length, 1);
  assert.strictEqual(visible[0].id, first.id);
  store.setNav({ scope: "favorites", query: "нет-такой-станции-xxxx" });
  assert.deepStrictEqual(store.getVisibleStations(), []);
});

/* --------------------------------------------------------------------------
   8. Поведение UI: station-form, deactivate, «/», отсутствие localState
   -------------------------------------------------------------------------- */

const INDEX_HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const BODY_HTML = INDEX_HTML.slice(
  INDEX_HTML.indexOf("<body"),
  INDEX_HTML.lastIndexOf("</body>") + "</body>".length
);
const BODY_MARKUP = BODY_HTML.slice(BODY_HTML.indexOf(">") + 1, BODY_HTML.lastIndexOf("</body>"));

/** Модули приложения в порядке index.html (как в tests/layout-baseline.test.js). */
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
  "js/ui/shortcuts.js",
];

function boot(storage) {
  const env = harness.installGlobals({ html: BODY_MARKUP, localStorage: storage });
  delete global.MR;
  harness.loadModules(MODULES, { fresh: true });
  const MR = global.MR;
  MR.store.init();
  MR.toast.init();
  MR.modal.init();
  MR.commands.init();
  MR.views.init();
  MR.pult.init();
  MR.layouts.init();
  MR.stationForm.init();
  MR.shortcuts.init();
  return { env: env, MR: MR, doc: env.document, store: MR.store, storage: env.storage };
}

out("\nПоведение UI (T04)");

test("38. station-form не сбрасывает категорию: группа и заголовок сохранены", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;
  const firstStationId = MR.store.state.stations[0].id;
  const created = MR.store.addGroup({ name: "Форма-группа", stationIds: [firstStationId] });
  assert.strictEqual(created.ok, true, "предусловие: группа не создана");
  const groupId = created.group.id;

  MR.store.setNav({ scope: "group", groupId: groupId });
  assert.strictEqual(app.doc.querySelector("#pult-heading").textContent, "Форма-группа",
    "предусловие: заголовок не отражает группу");

  MR.commands.run("station:add");
  app.doc.querySelector("#st-name").value = "Новая FM";
  app.doc.querySelector("#st-genre").value = "Test";
  app.doc.querySelector('#st-sources [data-field="url"]').value = "https://example.com/new.mp3";
  const form = app.doc.querySelector("#station-form");
  form.dispatchEvent({ type: "submit", target: form, preventDefault: function () {} });
  harness.flushTimers(100);

  assert.strictEqual(MR.store.getNav().groupId, groupId, "форма сбросила категорию группы");
  assert.strictEqual(MR.store.getNav().scope, "group");
  assert.strictEqual(MR.store.state.filters.groupId, groupId);
  assert.strictEqual(app.doc.querySelector("#pult-heading").textContent, "Форма-группа",
    "заголовок «Пульта» потерял категорию");
});

test("39. station-form из «Избранных» выходит ко всем станциям (новая станция видна)", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;
  MR.store.setNav({ scope: "favorites", query: "старый-поиск" });

  MR.commands.run("station:add");
  app.doc.querySelector("#st-name").value = "Из Избранного FM";
  app.doc.querySelector("#st-genre").value = "Test";
  app.doc.querySelector('#st-sources [data-field="url"]').value = "https://example.com/fav.mp3";
  const form = app.doc.querySelector("#station-form");
  form.dispatchEvent({ type: "submit", target: form, preventDefault: function () {} });
  harness.flushTimers(100);

  assert.strictEqual(MR.store.getNav().scope, "all",
    "из «Избранных» форма осознанно выходит ко всем станциям");
  assert.strictEqual(MR.store.getNav().query, "", "поиск сброшен");
  const added = MR.store.state.stations[MR.store.state.stations.length - 1];
  MR.store.setNav({ query: added.name });
  assert.ok(MR.store.getVisibleStations().some(function (station) { return station.id === added.id; }),
    "добавленная станция видна");
});

test("40. console.deactivate проецирует «Избранные» в view «Карточек»", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;
  assert.strictEqual(MR.layouts.isActive("console"), true, "предусловие: «Пульт» активен");
  MR.store.setNav({ scope: "favorites" });
  assert.strictEqual(MR.store.state.view, "stations", "предусловие: view ещё не переключён");

  MR.store.setLayout("cards");
  assert.strictEqual(MR.store.state.view, "favorites", "deactivate не спроецировал категорию во view");
  assert.strictEqual(MR.store.getNavMemory("console").scope, "favorites",
    "точка навигации «Пульта» не сохранена в ui.nav.console");
  assert.strictEqual(app.doc.querySelector("#tab-favorites").getAttribute("aria-selected"), "true",
    "вкладка «Избранные» не выбрана после ухода в «Карточки»");
});

test("41. «/» из служебного раздела возвращает к станциям через nav", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;
  MR.store.setLayout("cards");
  MR.store.setNav({ scope: "equalizer" });
  assert.strictEqual(MR.store.state.view, "equalizer", "предусловие: view эквалайзера");

  MR.shortcuts.run("search");
  harness.flushTimers(50);
  assert.strictEqual(MR.store.getNav().scope, "all", "«/» не вышел из служебного раздела");
  assert.strictEqual(MR.store.state.view, "stations");
});

test("42. «/» в «Cards» сохраняет выбранную категорию", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;
  MR.store.setLayout("cards");
  const groupId = MR.store.addGroup({ name: "Слэш-группа", stationIds: [] }).group.id;
  MR.store.setNav({ scope: "group", groupId: groupId });

  MR.shortcuts.run("search");
  harness.flushTimers(50);
  assert.strictEqual(MR.store.getNav().scope, "group", "«/» не должен терять категорию");
  assert.strictEqual(MR.store.getNav().groupId, groupId);
});

test("43. в контроллере «Пульта» нет localState (DoD §T04)", function () {
  const source = fs.readFileSync(path.join(ROOT, "js/ui/pult/index.js"), "utf8");
  assert.ok(source.indexOf("localState") === -1, "в js/ui/pult/index.js остался localState");
  assert.ok(source.indexOf("store.getNav()") !== -1, "контроллер не читает навигацию из стора");
  assert.ok(source.indexOf("store.setNav(") !== -1, "контроллер не пишет навигацию через стор");
});

test("44. в js/ нет обращений к localState", function () {
  const offenders = [];
  (function walk(dir) {
    fs.readdirSync(dir, { withFileTypes: true }).forEach(function (entry) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".js") &&
        fs.readFileSync(full, "utf8").indexOf("localState") !== -1) {
        offenders.push(path.relative(ROOT, full).replace(/\\/g, "/"));
      }
    });
  })(path.join(ROOT, "js"));
  assert.deepStrictEqual(offenders, [], "localState остался в: " + offenders.join(", "));
});

test("45. внешний setFilters обновляет заголовок «Пульта» (подписка на filters)", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;
  assert.strictEqual(app.doc.querySelector("#pult-heading").textContent, "Все станции",
    "предусловие: заголовок не «Все станции»");

  MR.store.setFilters({ favoritesOnly: true });
  assert.strictEqual(app.doc.querySelector("#pult-heading").textContent, "Избранные",
    "внешний setFilters не обновил заголовок");

  MR.store.setFilters({ recentOnly: true });
  assert.strictEqual(app.doc.querySelector("#pult-heading").textContent, "Недавние",
    "приоритет recent не отразился в заголовке");

  MR.store.clearFilters();
  assert.strictEqual(app.doc.querySelector("#pult-heading").textContent, "Все станции");
});

test("46. внешний setNav обновляет поле поиска и «Только рабочие» в «Пультах»", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;
  MR.store.setNav({ query: "jazz", workingOnly: true });
  assert.strictEqual(app.doc.querySelector("#pult-search").value, "jazz",
    "поле поиска не отразило внешний nav.query");
  assert.strictEqual(app.doc.querySelector("#pult-working").getAttribute("aria-pressed"), "true",
    "кнопка «Только рабочие» не отразила внешний nav.workingOnly");
  assert.strictEqual(app.doc.querySelector("#pult-search-clear").hidden, false,
    "кнопка очистки поиска не показана");
  MR.store.setNav({ query: "", workingOnly: false });
});

test("47. круг console→cards→console сохраняет категорию группы", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;
  const stationId = MR.store.state.stations[0].id;
  const groupId = MR.store.addGroup({ name: "Круг-навигации", stationIds: [stationId] }).group.id;
  MR.store.setNav({ scope: "group", groupId: groupId });
  assert.strictEqual(app.doc.querySelector("#pult-heading").textContent, "Круг-навигации");
  const rowsInGroup = app.doc.querySelectorAll("#pult-stations .pult-row").length;

  MR.store.setLayout("cards");
  MR.store.setLayout("console");
  harness.flushTimers(50);

  assert.strictEqual(MR.store.getNav().scope, "group", "категория потеряна при возврате в «Пульт»");
  assert.strictEqual(MR.store.getNav().groupId, groupId);
  assert.strictEqual(app.doc.querySelector("#pult-heading").textContent, "Круг-навигации",
    "заголовок «Пульта» не восстановлен");
  assert.strictEqual(app.doc.querySelectorAll("#pult-stations .pult-row").length, rowsInGroup,
    "таблица «Пульта» показывает не те строки после возврата");
  assert.strictEqual(app.doc.querySelectorAll("#pult-groups .pult-group.is-active").length, 1,
    "в библиотеке не подсвечена выбранная группа");
});

/* -------------------------------------------------------------------------- */

out("\nИтог: " + passed + "/" + (passed + failures.length) + " проверок ok.");
if (failures.length) {
  out("\nПадения:");
  failures.forEach(function (item) {
    out("  ✗ " + item.name + " — " + item.error.message);
  });
}
process.exitCode = failures.length ? 1 : 0;
