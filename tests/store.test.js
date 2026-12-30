/**
 * tests/store.test.js — проверки логики без браузера.
 * Запуск: node tests/store.test.js
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера --- */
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

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();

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

function reset() {
  store.resetAll();
  return store.state;
}

function stationInput(station) {
  return {
    name: station.name,
    genre: station.genre,
    emoji: station.emoji,
    sources: station.sources.map((source) => ({
      url: source.url,
      bitrate: source.bitrate,
    })),
    groupId: "",
  };
}

console.log("\nConfig");
test("8 станций с источниками, уникальные id и имена", () => {
  const stations = store.state.stations;
  assert.strictEqual(stations.length, 8);
  assert.strictEqual(new Set(stations.map((s) => s.id)).size, 8);
  assert.strictEqual(new Set(stations.map((s) => s.name.toLowerCase())).size, 8);

  stations.forEach((station) => {
    assert.ok(Array.isArray(station.sources) && station.sources.length > 0, station.name + ": sources");
    station.sources.forEach((source) => {
      assert.ok(MR.utils.isHttpUrl(source.url), station.name + ": url");
      assert.ok(Number.isInteger(source.bitrate) && source.bitrate >= 0, station.name + ": bitrate");
    });
  });

  const fip = stations.find((s) => s.id === "fip");
  assert.strictEqual(store.getStationBitrate(fip), 192);
});

test("10 полос эквалайзера и 7 пресетов", () => {
  assert.strictEqual(MR.defaults.eqBands.length, 10);
  assert.strictEqual(Object.keys(MR.defaults.eqPresets).length, 7);
  assert.strictEqual(MR.defaults.findPreset(new Array(10).fill(0)), "flat");
});

console.log("\nСтанции");
test("станция без валидного источника отклоняется", () => {
  const result = store.addStation({
    name: "Test",
    sources: [{ url: "ftp://bad", bitrate: 128 }],
  });
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors["sources.0.url"]);
});

test("дубликат имени без учёта регистра отклоняется", () => {
  const result = store.addStation({
    name: "groove salad",
    sources: [{ url: "https://example.com/a.mp3", bitrate: 128 }],
  });
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors.name);
});

test("кириллица превращается в читаемый id", () => {
  const result = store.addStation({
    name: "Наше Радио Тест",
    sources: [{ url: "https://example.com/nashe.mp3", bitrate: 128 }],
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.station.id, "nashe-radio-test");
});

test("id из 48 букв «a» + 1/2 остаётся валидным вместе с суффиксом (D11)", () => {
  reset();
  const nameA = "a".repeat(48) + "1";
  const nameB = "a".repeat(48) + "2";
  const first = store.addStation({
    name: nameA,
    sources: [{ url: "https://example.com/long-a1.mp3", bitrate: 128 }],
  }).station;
  const second = store.addStation({
    name: nameB,
    sources: [{ url: "https://example.com/long-a2.mp3", bitrate: 128 }],
  }).station;

  // Оба id проходят isValidId: суффикс не вылезает за лимит.
  assert.strictEqual(/^[a-z0-9][a-z0-9-]{0,47}$/.test(first.id), true, first.id);
  assert.strictEqual(/^[a-z0-9][a-z0-9-]{0,47}$/.test(second.id), true, second.id);
  assert.notStrictEqual(first.id, second.id);
  assert.ok(second.id.endsWith("-2"), "второй получил суффикс: " + second.id);

  // Полный жизненный цикл: группа, ★, недавние, удаление → отмена.
  const group = store.addGroup({ name: "Длинные имена", stationIds: [second.id] }).group;
  store.toggleFavorite(second.id);
  store.markStationPlayed(second.id);

  const snapshot = store.createStationSnapshot(second.id);
  assert.ok(snapshot, "снимок снят");
  assert.strictEqual(store.removeStation(second.id), true);
  assert.strictEqual(store.findStation(second.id), null);

  const restored = store.restoreStation(snapshot);
  assert.strictEqual(restored.ok, true, JSON.stringify(restored.errors));
  assert.strictEqual(restored.station.id, second.id, "тот же валидный id");
  assert.strictEqual(store.getGroupOfStation(second.id).id, group.id, "группа вернулась");
  assert.strictEqual(store.state.favorites.has(second.id), true, "★ вернулся");
  assert.ok(store.state.recent.some((entry) => entry.id === second.id), "недавние вернулись");

  // Переименование станции с длинным id (группа передаётся явно —
  // updateStation с пустым groupId выкидывает станцию из группы).
  const currentGroupId = store.getGroupOfStation(second.id)
    ? store.getGroupOfStation(second.id).id
    : "";
  const renamed = store.updateStation(second.id, {
    name: "Короткое имя",
    genre: "Test",
    sources: [{ url: "https://example.com/long-a2.mp3", bitrate: 128 }],
    groupId: currentGroupId,
  });
  assert.strictEqual(renamed.ok, true, JSON.stringify(renamed.errors));
  assert.strictEqual(store.getGroupOfStation(second.id).id, group.id, "группа при переименовании сохранена");

  // Reload: снимок с валидными id загружается, связи на месте.
  store.saveNow();
  const saved = MR.storage.get(MR.config.storageKey, null);
  store.hydrate(saved);
  assert.ok(store.findStation(renamed.station.id), "станция жива после reload");
  assert.strictEqual(store.getGroupOfStation(renamed.station.id).id, group.id);
  assert.strictEqual(store.state.favorites.has(renamed.station.id), true);
  assert.ok(store.state.recent.some((entry) => entry.id === renamed.station.id));
});

test("hydrate переносит связи со старых слишком длинных id (D11)", () => {
  reset();
  const legacyId = "a".repeat(50);
  const legacy = {
    version: 2,
    stations: [{
      id: legacyId,
      name: "Длинная станция",
      genre: "Test",
      emoji: "📻",
      sources: [{ url: "https://example.com/legacy-long.mp3", bitrate: 128 }],
    }],
    favorites: [legacyId],
    groups: [{ id: "legacy-group", name: "Старая группа", stationIds: [legacyId] }],
    recent: [{ id: legacyId, at: 12345 }],
  };

  const counts = store.hydrate(legacy);
  assert.strictEqual(counts.stations, 1);
  const station = store.state.stations[0];
  assert.notStrictEqual(station.id, legacyId, "id укорочен");
  assert.strictEqual(/^[a-z0-9][a-z0-9-]{0,47}$/.test(station.id), true, station.id);

  // Все связи переехали на новый id.
  assert.strictEqual(store.state.favorites.has(station.id), true, "★ перенесён");
  assert.deepStrictEqual(store.getGroup("legacy-group").stationIds, [station.id], "группа перенесена");
  assert.deepStrictEqual(store.state.recent.map((entry) => entry.id), [station.id], "недавние перенесены");
  assert.strictEqual(store.state.recent[0].at, 12345, "метка времени сохранена");

  // Неизвестный старый id не подставляется как связь.
  store.hydrate({
    version: 2,
    stations: [{ id: "ok-id", name: "Нормальная", sources: [{ url: "https://example.com/ok.mp3", bitrate: 128 }] }],
    favorites: ["a".repeat(50)],
    groups: [{ id: "g2", name: "Г2", stationIds: ["a".repeat(50)] }],
    recent: [{ id: "a".repeat(50), at: 1 }],
  });
  assert.strictEqual(store.state.favorites.size, 0);
  assert.deepStrictEqual(store.getGroup("g2").stationIds, []);
  assert.deepStrictEqual(store.state.recent, []);

  // Возвращаем стандартную коллекцию: последующие тесты ожидают её состав.
  store.resetAll();
  assert.strictEqual(store.state.stations.length, 8);
});

test("источники с битрейтами и группой", () => {
  const group = store.addGroup({ name: "Для теста", stationIds: [] }).group;
  const result = store.addStation({
    name: "Deep Focus",
    sources: [
      { url: "https://example.com/focus.mp3", bitrate: "192 kbps" },
      { url: "https://example.com/focus2.mp3", bitrate: 320 },
    ],
    groupId: group.id,
  });

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.station.sources.length, 2);
  assert.strictEqual(result.station.sources[0].bitrate, 192);
  assert.strictEqual(result.station.sources[1].bitrate, 320);
  assert.strictEqual(store.getGroupOfStation(result.station.id).id, group.id);
});

test("некорректный битрейт отклоняется", () => {
  const result = store.addStation({
    name: "Bad Bitrate",
    sources: [{ url: "https://example.com/bad.mp3", bitrate: "abc" }],
  });
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors["sources.0.bitrate"]);
});

test("дубликат URL внутри станции отклоняется", () => {
  const result = store.addStation({
    name: "Duplicate Inside",
    sources: [
      { url: "https://example.com/same.mp3", bitrate: 128 },
      { url: "https://example.com/same.mp3", bitrate: 320 },
    ],
  });
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors["sources.1.url"]);
});

test("поток другой станции нельзя добавить повторно", () => {
  const result = store.addStation({
    name: "Duplicate Across",
    sources: [{ url: "https://example.com/focus.mp3", bitrate: 128 }],
  });
  assert.strictEqual(result.ok, false);
  assert.ok(/уже добавлен/.test(result.errors["sources.0.url"]));
});

test("порядок воспроизведения — по убыванию битрейта", () => {
  const result = store.addStation({
    name: "Bitrate Order",
    sources: [
      { url: "https://example.com/order-a.mp3", bitrate: 128 },
      { url: "https://example.com/order-b.mp3", bitrate: 320 },
      { url: "https://example.com/order-c.mp3", bitrate: 0 },
      { url: "https://example.com/order-d.mp3", bitrate: 192 },
    ],
  });

  assert.strictEqual(result.ok, true);
  const ordered = store.getPlaybackSources(result.station);
  assert.deepStrictEqual(ordered.map((source) => source.bitrate), [320, 192, 128, 0]);
  assert.deepStrictEqual(ordered.map((source) => source.url), [
    "https://example.com/order-b.mp3",
    "https://example.com/order-d.mp3",
    "https://example.com/order-a.mp3",
    "https://example.com/order-c.mp3",
  ]);
  assert.strictEqual(store.getStationBitrate(result.station), 320);
  assert.deepStrictEqual(store.getStationUrls(result.station), [
    "https://example.com/order-a.mp3",
    "https://example.com/order-b.mp3",
    "https://example.com/order-c.mp3",
    "https://example.com/order-d.mp3",
  ]);
});

test("редактирование возвращает streamChanged", () => {
  const station = store.findStation("groove-salad");
  const input = stationInput(station);
  input.sources[0] = { url: "https://example.com/new-primary.mp3", bitrate: 320 };

  const result = store.updateStation(station.id, input);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.streamChanged, true);
  assert.strictEqual(store.findStation(station.id).sources[0].bitrate, 320);

  const again = store.updateStation(station.id, stationInput(store.findStation(station.id)));
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.streamChanged, false);
});

test("старый формат primary/fallbacks + bitrate нормализуется", () => {
  const result = store.addStation({
    name: "Legacy Input",
    bitrate: "128 kbps",
    primary: "https://example.com/legacy.mp3",
    fallbacks: ["https://example.com/legacy2.mp3"],
  });
  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(result.station.sources, [
    { url: "https://example.com/legacy.mp3", bitrate: 128 },
    { url: "https://example.com/legacy2.mp3", bitrate: 128 },
  ]);
});

test("удаление чистит избранное, группы и здоровье", () => {
  const station = store.addStation({
    name: "Temp",
    sources: [{ url: "https://example.com/temp.mp3", bitrate: 128 }],
  }).station;
  store.toggleFavorite(station.id);
  store.setHealth(station.id, { sources: [{ ok: true }], checkedAt: Date.now() });
  store.removeStation(station.id);
  assert.strictEqual(store.state.favorites.has(station.id), false);
  assert.strictEqual(store.getHealth(station.id), null);
  store.state.groups.forEach((group) => assert.ok(!group.stationIds.includes(station.id)));
});

console.log("\nГруппы");
test("создание группы", () => {
  reset();
  const result = store.addGroup({ name: "  Вечер  ", stationIds: ["groove-salad"] });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.group.name, "Вечер");
  assert.deepStrictEqual(result.group.stationIds, ["groove-salad"]);
});

test("дубликат группы отклоняется", () => {
  reset();
  store.addGroup({ name: "Вечер" });
  const result = store.addGroup({ name: "вечер" });
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors.name);
});

test("станция переезжает между группами без дублей", () => {
  reset();
  const a = store.addGroup({ name: "A", stationIds: ["groove-salad", "drone-zone"] }).group;
  const b = store.addGroup({ name: "B", stationIds: ["drone-zone"] }).group;
  assert.deepStrictEqual(store.getGroup(a.id).stationIds, ["groove-salad"]);
  assert.deepStrictEqual(store.getGroup(b.id).stationIds, ["drone-zone"]);
  store.assignStationToGroup("groove-salad", b.id);
  assert.deepStrictEqual(store.getGroup(a.id).stationIds, []);
  assert.deepStrictEqual(store.getGroup(b.id).stationIds, ["drone-zone", "groove-salad"]);
});

test("перенос станции в другую группу убирает её из прежней и шлёт события", () => {
  reset();
  const morning = store.addGroup({ name: "Утро", stationIds: ["fip", "dfm"] }).group;
  const evening = store.addGroup({ name: "Вечер", stationIds: [] }).group;

  let groupsEvents = 0;
  let stationsEvents = 0;
  const offGroups = store.on("groups", () => { groupsEvents += 1; });
  const offStations = store.on("stations", () => { stationsEvents += 1; });

  assert.strictEqual(store.assignStationToGroup("fip", evening.id), true);
  offGroups();
  offStations();

  assert.deepStrictEqual(store.getGroup(morning.id).stationIds, ["dfm"]);
  assert.deepStrictEqual(store.getGroup(evening.id).stationIds, ["fip"]);
  assert.strictEqual(store.getGroupOfStation("fip").id, evening.id);
  assert.ok(groupsEvents >= 1, "событие groups не пришло");
  assert.ok(stationsEvents >= 1, "событие stations не пришло");

  // В фильтре прежней группы станции больше нет — это ожидаемое поведение.
  store.setFilters({ groupId: morning.id });
  assert.deepStrictEqual(store.getVisibleStations().map((s) => s.id), ["dfm"]);
});

test("после серии переносов станция остаётся ровно в одной группе", () => {
  reset();
  const a = store.addGroup({ name: "A", stationIds: ["groove-salad"] }).group;
  const b = store.addGroup({ name: "B" }).group;
  const c = store.addGroup({ name: "C" }).group;

  assert.strictEqual(store.assignStationToGroup("groove-salad", b.id), true);
  assert.strictEqual(store.assignStationToGroup("groove-salad", c.id), true);

  const holders = store.state.groups.filter((group) => group.stationIds.includes("groove-salad"));
  assert.strictEqual(holders.length, 1);
  assert.strictEqual(holders[0].id, c.id);
  assert.deepStrictEqual(store.getGroup(a.id).stationIds, []);
  assert.deepStrictEqual(store.getGroup(b.id).stationIds, []);
  assert.deepStrictEqual(store.getGroup(c.id).stationIds, ["groove-salad"]);
});

test("перенос в группу ставит станцию в конец и сохраняется в снимке", () => {
  reset();
  const group = store.addGroup({ name: "Эфир", stationIds: ["fip", "dfm"] }).group;

  assert.strictEqual(store.assignStationToGroup("groove-salad", group.id), true);
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["fip", "dfm", "groove-salad"]);

  // Неизвестная группа — отказ без побочных эффектов (UI такой дроп не начнёт).
  assert.strictEqual(store.assignStationToGroup("dfm", "nope"), false);
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["fip", "dfm", "groove-salad"]);

  store.saveNow();
  const saved = MR.storage.get(MR.config.storageKey, null);
  const savedGroup = saved.groups.find((item) => item.id === group.id);
  assert.deepStrictEqual(savedGroup.stationIds, ["fip", "dfm", "groove-salad"]);
});

test("редактирование группы переименовывает и меняет состав", () => {
  reset();
  const group = store.addGroup({ name: "Утро", stationIds: ["groove-salad", "fip"] }).group;
  const result = store.updateGroup(group.id, { name: "Утро 2", stationIds: ["fip", "dfm"] });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(store.getGroup(group.id).name, "Утро 2");
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["fip", "dfm"]);
});

test("правка группы сохраняет ручной порядок: чекбоксы меняют только состав (D7)", () => {
  reset();
  // Общий список A,B,C,D; группа собрана в ручном порядке C,A,B.
  // A = fip, B = dfm, C = groove-salad, D = drone-zone.
  const group = store.addGroup({
    name: "Ручной порядок",
    stationIds: ["groove-salad", "fip", "dfm"],
  }).group;
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["groove-salad", "fip", "dfm"]);

  // Переименование: состав передаётся в порядке чекбоксов (общий список),
  // но прежний порядок C,A,B обязан сохраниться.
  let result = store.updateGroup(group.id, {
    name: "Переименована",
    stationIds: ["fip", "dfm", "groove-salad"],
  });
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  assert.strictEqual(store.getGroup(group.id).name, "Переименована");
  assert.deepStrictEqual(
    store.getGroup(group.id).stationIds,
    ["groove-salad", "fip", "dfm"],
    "порядок группы не заменяется порядком чекбоксов"
  );

  // Reload: порядок переживает сохранение и загрузку снимка.
  store.saveNow();
  store.hydrate(MR.storage.get(MR.config.storageKey, null));
  assert.deepStrictEqual(
    store.getGroup(group.id).stationIds,
    ["groove-salad", "fip", "dfm"],
    "порядок сохранён после reload"
  );

  // Снять A (fip), добавить D (drone-zone): снятая убирается, новая
  // дописывается в конец, прежние участники сохраняют позиции → C,B,D.
  result = store.updateGroup(group.id, {
    name: "Переименована",
    stationIds: ["dfm", "groove-salad", "drone-zone"],
  });
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  assert.deepStrictEqual(
    store.getGroup(group.id).stationIds,
    ["groove-salad", "dfm", "drone-zone"],
    "снята A, добавлена D в конец, порядок остальных сохранён"
  );

  // Фильтр группы показывает станции в том же ручном порядке.
  store.setFilters({ groupId: group.id });
  assert.deepStrictEqual(
    store.getVisibleStations().map((station) => station.id),
    ["groove-salad", "dfm", "drone-zone"]
  );
  store.clearFilters();

  // Явная перестановка работает как раньше.
  assert.strictEqual(store.moveGroupStation(group.id, "dfm", "groove-salad", "before"), true);
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["dfm", "groove-salad", "drone-zone"]);
});

test("удаление группы сбрасывает активный фильтр", () => {
  reset();
  const group = store.addGroup({ name: "Фильтр", stationIds: ["fip"] }).group;
  store.setFilters({ groupId: group.id });
  store.deleteGroup(group.id);
  assert.strictEqual(store.state.filters.groupId, null);
});

test("фильтр и поиск работают вместе", () => {
  reset();
  const group = store.addGroup({ name: "Soma", stationIds: ["groove-salad", "drone-zone"] }).group;
  store.setFilters({ groupId: group.id, query: "drone" });
  const visible = store.getVisibleStations();
  assert.strictEqual(visible.length, 1);
  assert.strictEqual(visible[0].id, "drone-zone");
});

test("избранное фильтруется", () => {
  reset();
  store.toggleFavorite("fip");
  store.toggleFavorite("dfm");
  store.setFilters({ favoritesOnly: true });
  assert.strictEqual(store.getVisibleStations().length, 2);
  store.toggleFavorite("fip");
  assert.strictEqual(store.getVisibleStations().length, 1);
});

console.log("\nЗдоровье источников");
test("сводка учитывает лучший битрейт", () => {
  reset();
  store.setHealth("fip", {
    sources: [{ ok: false, reason: "timeout" }, { ok: true }],
    checkedAt: Date.now(),
  });
  let summary = store.getHealthSummary();
  assert.strictEqual(summary.checked, 1);
  assert.strictEqual(summary.online, 0);
  assert.strictEqual(summary.fallbackOnly, 1);
  assert.strictEqual(summary.offline, 0);

  store.setHealth("fip", {
    sources: [{ ok: true }, { ok: false, reason: "media-error" }],
    checkedAt: Date.now(),
  });
  summary = store.getHealthSummary();
  assert.strictEqual(summary.online, 1);
  assert.strictEqual(summary.fallbackOnly, 0);

  store.setHealth("fip", {
    sources: [{ ok: false, reason: "timeout" }, { ok: false, reason: "media-error" }],
    checkedAt: Date.now(),
  });
  summary = store.getHealthSummary();
  assert.strictEqual(summary.offline, 1);
});

console.log("\nПорядок списков и фильтр «Только рабочие»");
test("isStationWorking: нужен health и хотя бы один ok-источник", () => {
  reset();
  assert.strictEqual(store.isStationWorking("fip"), false);

  store.setHealth("fip", {
    sources: [{ ok: false, reason: "timeout" }, { ok: true }],
    checkedAt: Date.now(),
  });
  store.setHealth("dfm", {
    sources: [{ ok: false, reason: "timeout" }],
    checkedAt: Date.now(),
  });

  assert.strictEqual(store.isStationWorking("fip"), true);
  assert.strictEqual(store.isStationWorking("dfm"), false);
  assert.strictEqual(store.isStationWorking("groove-salad"), false);
  assert.strictEqual(store.isStationWorking("nope"), false);
});

test("фильтр workingOnly показывает только рабочие станции", () => {
  reset();
  store.setHealth("fip", { sources: [{ ok: true }], checkedAt: Date.now() });
  store.setHealth("dfm", { sources: [{ ok: false, reason: "media-error" }], checkedAt: Date.now() });

  store.setFilters({ workingOnly: true });
  assert.strictEqual(store.state.filters.workingOnly, true);
  assert.deepStrictEqual(store.getVisibleStations().map((s) => s.id), ["fip"]);

  store.setFilters({ workingOnly: false });
  assert.strictEqual(store.getVisibleStations().length, 8);

  store.setFilters({ workingOnly: true });
  store.clearFilters();
  assert.strictEqual(store.state.filters.workingOnly, false);
  assert.strictEqual(store.getVisibleStations().length, 8);
});

test("workingOnly работает вместе с фильтром группы и поиском", () => {
  reset();
  const group = store.addGroup({ name: "Рабочие", stationIds: ["fip", "dfm"] }).group;
  store.setHealth("fip", { sources: [{ ok: true }], checkedAt: Date.now() });
  store.setHealth("dfm", { sources: [{ ok: false, reason: "offline" }], checkedAt: Date.now() });

  store.setFilters({ groupId: group.id, workingOnly: true });
  assert.deepStrictEqual(store.getVisibleStations().map((s) => s.id), ["fip"]);

  store.setFilters({ query: "dfm" });
  assert.deepStrictEqual(store.getVisibleStations().map((s) => s.id), []);
});

test("поиск «рок  елка» находит «Ёлка FM» с жанром «Рок» (F13)", () => {
  reset();
  const elka = store.addStation({
    name: "Ёлка FM",
    genre: "Рок",
    sources: [{ url: "https://example.com/elka-fm.mp3", bitrate: 128 }],
  }).station;
  assert.ok(elka, "станция «Ёлка FM» добавлена");

  // Двойной пробел в запросе — разделитель слов; ё в названии = е в запросе.
  store.setFilters({ query: "рок  елка" });
  const visible = store.getVisibleStations();
  assert.ok(visible.some((s) => s.id === elka.id), "найдена «Ёлка FM» по запросу «рок  елка»");

  // Обратная пара: ё в запросе находит названия с «е».
  store.setFilters({ query: "Ёлка" });
  assert.ok(store.getVisibleStations().some((s) => s.id === elka.id), "запрос с «Ё» находит «Ёлка FM»");
  store.setFilters({ query: "Елка" });
  assert.ok(store.getVisibleStations().some((s) => s.id === elka.id), "запрос с «Е» находит «Ёлка FM»");

  // Обе части запроса обязательны: одно слово не хватает — станции нет.
  store.setFilters({ query: "елка" });
  assert.ok(store.getVisibleStations().some((s) => s.id === elka.id));
  store.setFilters({ query: "елка поп" });
  assert.deepStrictEqual(store.getVisibleStations().filter((s) => s.id === elka.id), []);
  store.clearFilters();

  // Названия станций не меняются: в state остаётся «Ёлка FM».
  assert.strictEqual(store.findStation(elka.id).name, "Ёлка FM");
  assert.strictEqual(store.findStation(elka.id).genre, "Рок");
});

test("поиск сохраняет фильтр группы и ручной порядок списка (F13)", () => {
  reset();
  const group = store.addGroup({ name: "Рок-группа", stationIds: ["fip", "dfm"] }).group;
  const elka = store.addStation({
    name: "Ёлка FM",
    genre: "Рок",
    sources: [{ url: "https://example.com/elka-order.mp3", bitrate: 128 }],
  }).station;
  // Ёлка FM попадает в ту же группу и оказывается в её конце.
  store.assignStationToGroup(elka.id, group.id);
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["fip", "dfm", elka.id]);

  // Запрос из двух слов с двойным пробелом находит станцию группы,
  // соседние станции группы запрос не проходят.
  store.setFilters({ groupId: group.id, query: "рок  елка" });
  assert.deepStrictEqual(store.getVisibleStations().map((s) => s.id), [elka.id]);

  // Фильтр группы сохраняется, ручной порядок внутри группы не искажается.
  store.setFilters({ query: "" });
  assert.deepStrictEqual(
    store.getVisibleStations().map((s) => s.id),
    ["fip", "dfm", elka.id]
  );
  store.clearFilters();
});

test("moveFavorite меняет порядок избранного и не теряет элементы", () => {
  reset();
  ["fip", "dfm", "groove-salad"].forEach((id) => store.toggleFavorite(id));
  assert.deepStrictEqual(Array.from(store.state.favorites), ["fip", "dfm", "groove-salad"]);

  assert.strictEqual(store.moveFavorite("groove-salad", "fip", "before"), true);
  assert.deepStrictEqual(Array.from(store.state.favorites), ["groove-salad", "fip", "dfm"]);
  assert.strictEqual(store.state.favorites.size, 3);

  assert.strictEqual(store.moveFavorite("groove-salad", "dfm", "after"), true);
  assert.deepStrictEqual(Array.from(store.state.favorites), ["fip", "dfm", "groove-salad"]);

  assert.strictEqual(store.moveFavorite("fip", null, "after"), true);
  assert.deepStrictEqual(Array.from(store.state.favorites), ["dfm", "groove-salad", "fip"]);
  assert.strictEqual(store.state.favorites.size, 3);

  store.saveNow();
  const saved = MR.storage.get(MR.config.storageKey, null);
  assert.deepStrictEqual(saved.favorites, ["dfm", "groove-salad", "fip"]);
});

test("moveFavorite отклоняет неизвестные id и повтор источника", () => {
  reset();
  store.toggleFavorite("fip");
  store.toggleFavorite("dfm");

  assert.strictEqual(store.moveFavorite("fip", "fip", "before"), false);
  assert.strictEqual(store.moveFavorite("fip", "nope", "before"), false);
  assert.strictEqual(store.moveFavorite("nope", "fip", "before"), false);
  assert.strictEqual(store.moveFavorite("drone-zone", "fip", "before"), false);
  assert.deepStrictEqual(Array.from(store.state.favorites), ["fip", "dfm"]);
});

test("moveGroupStation переставляет станции внутри группы", () => {
  reset();
  const group = store.addGroup({ name: "Порядок", stationIds: ["fip", "dfm", "groove-salad"] }).group;

  assert.strictEqual(store.moveGroupStation(group.id, "groove-salad", "fip", "before"), true);
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["groove-salad", "fip", "dfm"]);

  assert.strictEqual(store.moveGroupStation(group.id, "groove-salad", null, "after"), true);
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["fip", "dfm", "groove-salad"]);

  assert.strictEqual(store.moveGroupStation(group.id, "fip", "dfm", "after"), true);
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["dfm", "fip", "groove-salad"]);
  assert.strictEqual(store.getGroup(group.id).stationIds.length, 3);

  store.setFilters({ groupId: group.id });
  assert.deepStrictEqual(store.getVisibleStations().map((s) => s.id), ["dfm", "fip", "groove-salad"]);
});

test("moveGroupStation валидирует группу, станцию и цель", () => {
  reset();
  const group = store.addGroup({ name: "Валидация", stationIds: ["fip", "dfm"] }).group;

  assert.strictEqual(store.moveGroupStation("nope", "fip", "dfm", "before"), false);
  assert.strictEqual(store.moveGroupStation(group.id, "groove-salad", "fip", "before"), false);
  assert.strictEqual(store.moveGroupStation(group.id, "fip", "groove-salad", "before"), false);
  assert.strictEqual(store.moveGroupStation(group.id, "fip", "fip", "before"), false);
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["fip", "dfm"]);
  assert.strictEqual(store.getGroupOfStation("groove-salad"), null);
});

test("moveGroup переставляет группы и сохраняет состав", () => {
  reset();
  const a = store.addGroup({ name: "A", stationIds: ["fip"] }).group;
  const b = store.addGroup({ name: "B", stationIds: ["dfm"] }).group;
  const c = store.addGroup({ name: "C", stationIds: [] }).group;
  assert.deepStrictEqual(store.state.groups.map((g) => g.id), [a.id, b.id, c.id]);

  assert.strictEqual(store.moveGroup(c.id, a.id, "before"), true);
  assert.deepStrictEqual(store.state.groups.map((g) => g.id), [c.id, a.id, b.id]);
  assert.deepStrictEqual(store.getGroup(a.id).stationIds, ["fip"]);

  assert.strictEqual(store.moveGroup(a.id, null, "after"), true);
  assert.deepStrictEqual(store.state.groups.map((g) => g.id), [c.id, b.id, a.id]);
  assert.strictEqual(store.state.groups.length, 3);

  assert.strictEqual(store.moveGroup(a.id, "nope", "before"), false);
  assert.strictEqual(store.moveGroup(a.id, a.id, "before"), false);
  assert.strictEqual(store.moveGroup("nope", a.id, "before"), false);

  const visible = store.getVisibleStations().map((s) => s.id);
  assert.strictEqual(visible[0], "dfm"); // группа B, затем A (fip), затем C (пусто)
  assert.strictEqual(visible[1], "fip");
});

test("getVisibleStations в «Все станции» идёт по группам, затем без группы", () => {
  reset();
  const first = store.addGroup({ name: "Первая", stationIds: ["dfm", "fip"] }).group;
  const second = store.addGroup({ name: "Вторая", stationIds: ["groove-salad"] }).group;

  const ungrouped = store.state.stations
    .filter((station) => first.stationIds.indexOf(station.id) === -1 &&
      second.stationIds.indexOf(station.id) === -1)
    .map((station) => station.id);

  assert.deepStrictEqual(
    store.getVisibleStations().map((s) => s.id),
    ["dfm", "fip", "groove-salad"].concat(ungrouped)
  );

  store.setFilters({ groupId: first.id });
  assert.deepStrictEqual(store.getVisibleStations().map((s) => s.id), ["dfm", "fip"]);
});

console.log("\nСохранение и импорт");
test("сохранение и восстановление снимка", () => {
  reset();
  store.addGroup({ name: "Снимок", stationIds: ["fip"] });
  store.toggleFavorite("dfm");
  store.setVolume(0.42);
  store.setEqGain(0, 7);
  store.setBgEnabled(false);
  store.setVisualizerMode("orbit");
  store.saveNow();

  const saved = MR.storage.get(MR.config.storageKey, null);
  assert.ok(saved && saved.version === 2);
  assert.ok(Array.isArray(saved.stations[0].sources));
  assert.strictEqual(saved.favorites.length, 1);

  const counts = store.hydrate(saved);
  assert.strictEqual(counts.groups, 1);
  assert.strictEqual(store.state.volume, 0.42);
  assert.strictEqual(store.state.eqGains[0], 7);
  assert.strictEqual(store.state.ui.bgEnabled, false);
  assert.strictEqual(store.state.ui.mode, "orbit");
  assert.deepStrictEqual(store.getGroup(store.state.groups[0].id).stationIds, ["fip"]);
  assert.ok(store.findStation("fip").sources.length >= 1);
});

test("миграция v1: stationGroups и старые источники", () => {
  MR.storage.remove(MR.config.storageKey);
  const legacy = {
    version: 1,
    volume: 0.65,
    equalizer: [{ gain: 3 }, { gain: -2 }],
    favorites: ["fip"],
    groups: [{ id: "group-1", name: "Старая", stationIds: [] }],
    stationGroups: { "groove-salad": "group-1" },
    stations: [
      { id: "fip", name: "FIP", genre: "Jazz", bitrate: "128", primary: "https://icecast.radiofrance.fr/fip-midfi.mp3", fallbacks: ["https://icecast.radiofrance.fr/fip-hifi.aac"], emoji: "🎷" },
      { id: "groove-salad", name: "Groove Salad", genre: "Chill", bitrate: "128", primary: "https://ice1.somafm.com/groovesalad-128-mp3", fallbacks: [], emoji: "🌊" },
    ],
  };

  const result = store.importData(legacy);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(store.state.stations.length, 2);
  assert.strictEqual(store.state.volume, 0.65);
  assert.strictEqual(store.state.eqGains[0], 3);
  assert.strictEqual(store.state.eqGains[1], -2);
  assert.deepStrictEqual(store.getGroup("group-1").stationIds, ["groove-salad"]);

  const fip = store.findStation("fip");
  assert.deepStrictEqual(fip.sources, [
    { url: "https://icecast.radiofrance.fr/fip-midfi.mp3", bitrate: 128 },
    { url: "https://icecast.radiofrance.fr/fip-hifi.aac", bitrate: 128 },
  ]);
});

test("импорт отвергает неизвестную версию", () => {
  const result = store.importData({ version: 99 });
  assert.strictEqual(result.ok, false);
  assert.ok(/версия/i.test(result.error));
});

test("сброс возвращает стандартный набор", () => {
  store.addStation({
    name: "Временная",
    sources: [{ url: "https://example.com/x.mp3", bitrate: 128 }],
  });
  store.resetAll();
  assert.strictEqual(store.state.stations.length, 8);
  assert.strictEqual(store.state.groups.length, 0);
  assert.strictEqual(store.state.favorites.size, 0);
  assert.strictEqual(store.state.volume, 0.8);
});

test("служебные функции не падают без данных", () => {
  assert.strictEqual(store.getHealthSummary().total, store.state.stations.length);
  assert.strictEqual(store.getStationUrls(null).length, 0);
  assert.strictEqual(store.getStationSources(null).length, 0);
  assert.strictEqual(store.getStationBitrate(null), 0);
  assert.strictEqual(store.findStation("nope"), null);
  assert.strictEqual(store.getGroupOfStation("nope"), null);
});

console.log("\nБуфер эфира");
test("по умолчанию буфер включён на 3 минуты", () => {
  reset();
  assert.strictEqual(store.state.ui.bufferEnabled, true);
  assert.strictEqual(store.state.ui.bufferMinutes, 3);
  assert.deepStrictEqual(MR.config.timemachine.options, [1, 2, 3, 5, 10]);
});

test("hydrate валидирует bufferEnabled и bufferMinutes", () => {
  store.hydrate({ version: 2, ui: { bufferEnabled: false, bufferMinutes: 7 } });
  assert.strictEqual(store.state.ui.bufferEnabled, false);
  assert.strictEqual(store.state.ui.bufferMinutes, 3);

  store.hydrate({ version: 2, ui: { bufferEnabled: true, bufferMinutes: 5 } });
  assert.strictEqual(store.state.ui.bufferEnabled, true);
  assert.strictEqual(store.state.ui.bufferMinutes, 5);
});

test("действия буфера возвращают фактическое значение и сохраняются", () => {
  reset();
  assert.strictEqual(store.setBufferMinutes(5), 5);
  assert.strictEqual(store.setBufferEnabled(false), false);
  assert.strictEqual(store.setBufferMinutes(7), 3);

  const saved = store.serialize();
  assert.strictEqual(saved.ui.bufferEnabled, false);
  assert.strictEqual(saved.ui.bufferMinutes, 3);

  store.setBufferEnabled(true);
  assert.strictEqual(store.state.ui.bufferEnabled, true);
});

console.log("\nПрозрачность панелей");
test("по умолчанию панели полупрозрачные", () => {
  reset();
  assert.strictEqual(store.state.ui.panelOpacity, "soft");
  assert.deepStrictEqual(MR.config.panelOpacities, ["solid", "soft", "glass"]);
  assert.strictEqual(MR.config.panelOpacityLabels.glass, "Стекло");
});

test("hydrate валидирует panelOpacity и сохраняет выбор", () => {
  store.hydrate({ version: 2, ui: { panelOpacity: "glass" } });
  assert.strictEqual(store.state.ui.panelOpacity, "glass");
  assert.strictEqual(store.serialize().ui.panelOpacity, "glass");

  store.hydrate({ version: 2, ui: { panelOpacity: "нечто" } });
  assert.strictEqual(store.state.ui.panelOpacity, "soft");

  store.hydrate({ version: 2, ui: {} });
  assert.strictEqual(store.state.ui.panelOpacity, "soft");
});

test("setPanelOpacity возвращает фактическое значение", () => {
  reset();
  assert.strictEqual(store.setPanelOpacity("solid"), "solid");
  assert.strictEqual(store.state.ui.panelOpacity, "solid");
  assert.strictEqual(store.setPanelOpacity("unknown"), "solid");

  store.setPanelOpacity("glass");
  const saved = store.serialize();
  assert.strictEqual(saved.ui.panelOpacity, "glass");

  store.hydrate(saved);
  assert.strictEqual(store.state.ui.panelOpacity, "glass");
});

console.log("\nМинималистичный режим");
test("по умолчанию выключен и сохраняется в снимке", () => {
  reset();
  assert.strictEqual(store.state.ui.perfMode, false);
  assert.strictEqual(store.setPerfMode(true), true);
  assert.strictEqual(store.serialize().ui.perfMode, true);

  const saved = store.serialize();
  store.hydrate(saved);
  assert.strictEqual(store.state.ui.perfMode, true);

  store.hydrate({ version: 2, ui: {} });
  assert.strictEqual(store.state.ui.perfMode, false);
});

test("в минималистичном режиме видно только избранное", () => {
  reset();
  assert.ok(store.state.stations.length > 2);
  const all = store.state.stations.length;

  store.toggleFavorite(store.state.stations[0].id);
  store.toggleFavorite(store.state.stations[2].id);
  assert.strictEqual(store.getVisibleStations().length, all);

  store.setPerfMode(true);
  const visible = store.getVisibleStations();
  assert.strictEqual(visible.length, 2);
  assert.ok(visible.every((station) => store.state.favorites.has(station.id)));

  store.setPerfMode(false);
  assert.strictEqual(store.getVisibleStations().length, all);
});

test("setPerfMode возвращает фактическое значение и шлёт событие ui", () => {
  reset();
  const events = [];
  const off = store.on("ui", () => events.push("ui"));
  assert.strictEqual(store.setPerfMode(true), true);
  assert.strictEqual(store.setPerfMode(true), true);
  assert.strictEqual(events.length, 1);
  assert.strictEqual(store.setPerfMode(false), false);
  assert.strictEqual(events.length, 2);
  off();
});

test("getPanelStations: избранные в разделе «Избранные», иначе видимые с фильтрами", () => {
  reset();
  const group = store.addGroup({ name: "Группа", stationIds: ["dfm", "fip"] }).group;
  store.toggleFavorite("fip");
  store.toggleFavorite("groove-salad");
  store.toggleFavorite("dfm");

  store.setFilters({ groupId: group.id, query: "fip" });
  assert.deepStrictEqual(store.getPanelStations().map((s) => s.id), ["fip"]);

  // В «Избранных» панель показывает все ★ в порядке вставки, без фильтров.
  store.setView("favorites");
  assert.deepStrictEqual(
    store.getPanelStations().map((s) => s.id),
    ["fip", "groove-salad", "dfm"]
  );

  // Минималистичный режим оставляет только избранные в обоих разделах.
  store.setPerfMode(true);
  assert.deepStrictEqual(
    store.getPanelStations().map((s) => s.id),
    ["fip", "groove-salad", "dfm"]
  );
  store.setView("stations");
  const perf = store.getPanelStations();
  assert.strictEqual(perf.length, 3);
  assert.ok(perf.every((station) => store.state.favorites.has(station.id)));

  // Вне списка станций и избранных селектор отдаёт видимые станции панели.
  store.setPerfMode(false);
  store.setView("equalizer");
  store.setFilters({ groupId: group.id, workingOnly: true, query: "" });
  store.setHealth("dfm", { sources: [{ ok: true }], checkedAt: Date.now() });
  assert.deepStrictEqual(store.getPanelStations().map((s) => s.id), ["dfm"]);
});

test("getRandomPool: пул случайной станции = показанный список активной компоновки", () => {
  reset();
  store.setLayout("console");
  store.toggleFavorite("fip");
  store.toggleFavorite("groove-salad");
  store.toggleFavorite("dfm");
  store.setView("favorites");
  store.setFilters({ favoritesOnly: true, query: "fip" });

  // «Пульт»: таблица в «Избранных» показывает getVisibleStations с поиском,
  // а не все ★ (getPanelStations).
  assert.deepStrictEqual(store.getVisibleStations().map((s) => s.id), ["fip"]);
  assert.deepStrictEqual(
    store.getPanelStations().map((s) => s.id),
    ["fip", "groove-salad", "dfm"]
  );
  assert.deepStrictEqual(store.getRandomPool().map((s) => s.id), ["fip"]);

  // «Карточки»: в «Избранных» показан список всех ★ — пул совпадает с ним.
  store.setLayout("cards");
  assert.deepStrictEqual(
    store.getRandomPool().map((s) => s.id),
    ["fip", "groove-salad", "dfm"]
  );

  // Пустой видимый список — пустой пул без подмены всеми станциями.
  store.setLayout("console");
  store.setFilters({ query: "нет-такой-станции-xyz" });
  assert.deepStrictEqual(store.getRandomPool(), []);

  store.setLayout("cards");
  store.setFilters({ query: "" });
  store.clearFavorites();
  assert.deepStrictEqual(store.getRandomPool(), []);
});

console.log("\nКачество (F2)");

test("качество по умолчанию — «Лучшее», station.sources не меняется", () => {
  reset();
  assert.deepStrictEqual(store.state.ui.quality, {
    mode: "auto",
    limitKbps: 0,
    manualUrl: null,
  });
  const station = store.findStation("fip");
  const before = station.sources.map((source) => ({ url: source.url, bitrate: source.bitrate }));

  const ordered = store.getPlaybackSources(station);
  const max = Math.max.apply(null, station.sources.map((source) => source.bitrate || 0));
  assert.strictEqual(ordered[0].bitrate, max);

  assert.deepStrictEqual(
    station.sources.map((source) => ({ url: source.url, bitrate: source.bitrate })),
    before,
    "порядок ввода station.sources сохранён"
  );
});

test("setQuality: лимит меняет порядок, «Авто» возвращает прежний", () => {
  reset();
  const station = store.findStation("fip");
  const auto = store.getPlaybackSources(station).map((source) => source.bitrate);

  const applied = store.setQuality({ mode: "limit", limitKbps: 128 });
  assert.deepStrictEqual(applied, { mode: "limit", limitKbps: 128, manualUrl: null });
  const limited = store.getPlaybackSources(station).map((source) => source.bitrate);

  // Источники в пределах лимита идут первыми (по убыванию битрейта),
  // выше-лимитные — только после них.
  const inLimit = limited.filter((bitrate) => bitrate <= 128);
  const overLimit = limited.filter((bitrate) => bitrate > 128);
  assert.deepStrictEqual(limited.slice(0, inLimit.length), inLimit, "в лимите — первыми");
  assert.deepStrictEqual(limited.slice(inLimit.length), overLimit, "выше лимита — в конце");
  assert.strictEqual(inLimit.length, 1);
  assert.deepStrictEqual(overLimit, [192]);
  assert.deepStrictEqual(limited, [128, 192]);

  store.setQuality({ mode: "auto" });
  assert.deepStrictEqual(
    store.getPlaybackSources(station).map((source) => source.bitrate),
    auto,
    "«Авто» возвращает прежний порядок"
  );
});

test("setQuality: ручной URL — первым, снимок переживает hydrate", () => {
  reset();
  const station = store.findStation("fip");
  const last = station.sources[station.sources.length - 1];

  const applied = store.setQuality({ mode: "manual", manualUrl: last.url });
  assert.strictEqual(applied.manualUrl, last.url);
  assert.strictEqual(store.getPlaybackSources(station)[0].url, last.url);

  const snapshot = store.serialize();
  assert.strictEqual(snapshot.ui.quality.mode, "manual");
  assert.strictEqual(snapshot.ui.quality.manualUrl, last.url);

  store.hydrate(snapshot);
  assert.strictEqual(store.state.ui.quality.manualUrl, last.url);
  assert.strictEqual(store.getPlaybackSources(station)[0].url, last.url);

  // Сброс в «Авто» очищает ручной URL.
  store.setQuality({ mode: "auto" });
  assert.strictEqual(store.state.ui.quality.manualUrl, null);
});

test("hydrate валидирует качество из снимка", () => {
  reset();
  const stations = store.serialize().stations;

  store.hydrate({
    app: "MultiRadio",
    version: 2,
    stations: stations,
    ui: { quality: { mode: "limit", limitKbps: 96, manualUrl: "https://example.com/x.mp3" } },
  });
  assert.deepStrictEqual(store.state.ui.quality, {
    mode: "limit",
    limitKbps: 96,
    manualUrl: null,
  });

  store.hydrate({
    app: "MultiRadio",
    version: 2,
    stations: stations,
    ui: { quality: { mode: "warp", limitKbps: -1, manualUrl: 42 } },
  });
  assert.deepStrictEqual(store.state.ui.quality, {
    mode: "auto",
    limitKbps: 0,
    manualUrl: null,
  });
});

console.log("\nСвои компоновки");

test("по умолчанию список пуст и сохраняется в снимке", () => {
  reset();
  assert.deepStrictEqual(store.state.ui.customLayouts, []);
  assert.deepStrictEqual(store.getCustomLayouts(), []);
  assert.deepStrictEqual(store.serialize().ui.customLayouts, []);
});

test("hydrate: мусор, зарезервированные id, дубликаты и лимит maxCount", () => {
  reset();
  const stations = store.serialize().stations;
  const list = [
    { id: "lay-a", label: "Первая", version: "1.2.0", size: 120, updatedAt: 111 },
    { id: "lay-a", label: "Дубль", version: "9.9.9", size: 999, updatedAt: 222 },
    { id: "console", label: "Чужой id", version: "1.0.0", size: 1, updatedAt: 1 },
    { id: "Bad", label: "Регистр", version: "1.0.0", size: 1, updatedAt: 1 },
    { id: "a", label: "Короткий", version: "1.0.0", size: 1, updatedAt: 1 },
    { id: "no-label", label: "   ", version: "1.0.0", size: 1, updatedAt: 1 },
    { id: "lay-b", label: "  Вторая  ", version: " 2.0.0 ", size: "42", updatedAt: "333" },
    { id: "lay-c", label: "Третья" },
    null,
    "строка",
  ];
  for (let i = 0; i < 10; i += 1) {
    list.push({ id: "extra-" + i, label: "Лишняя " + i, version: "1.0.0", size: i, updatedAt: 1 });
  }

  store.hydrate({ app: "MultiRadio", version: 2, stations: stations, ui: { customLayouts: list } });
  const applied = store.getCustomLayouts();
  assert.strictEqual(applied.length, configLimit());
  assert.strictEqual(applied[0].id, "lay-a");
  assert.strictEqual(applied[0].label, "Первая");
  assert.strictEqual(applied[1].label, "Вторая");
  assert.strictEqual(applied[1].size, 42);
  assert.strictEqual(applied[1].version, "2.0.0");
  assert.strictEqual(applied[1].updatedAt, 333);
  assert.strictEqual(applied[2].version, "1.0.0");
  assert.strictEqual(applied[2].size, 0);
  assert.strictEqual(applied[2].updatedAt, 0);
  assert.strictEqual(applied.some((item) => item.id === "console"), false);
  assert.strictEqual(applied.some((item) => item.label === "Дубль"), false);
});

test("upsert: валидация, копия, emit только при изменении, сохранение", () => {
  reset();
  const events = [];
  const off = store.on("ui", () => events.push("ui"));
  try {
    const applied = store.upsertCustomLayout({
      id: "  lay-one  ",
      label: "  Одна  ",
      version: " 1.2.0 ",
      size: 1234.6,
      updatedAt: 777,
    });
    assert.deepStrictEqual(applied, {
      id: "lay-one",
      label: "Одна",
      version: "1.2.0",
      size: 1235,
      updatedAt: 777,
    });
    assert.strictEqual(events.length, 1);

    // Копия: правка результата не меняет состояние.
    applied.label = "Испорчено";
    assert.strictEqual(store.getCustomLayouts()[0].label, "Одна");

    // Те же данные — без события.
    store.upsertCustomLayout({ id: "lay-one", label: "Одна", version: "1.2.0", size: 1235, updatedAt: 777 });
    assert.strictEqual(events.length, 1);

    // Патч без version/size/updatedAt сохраняет прежние значения.
    const patched = store.upsertCustomLayout({ id: "lay-one", label: "Обновлено" });
    assert.strictEqual(patched.label, "Обновлено");
    assert.strictEqual(patched.version, "1.2.0");
    assert.strictEqual(patched.size, 1235);
    assert.strictEqual(patched.updatedAt, 777);
    assert.strictEqual(events.length, 2);

    // Мусор не меняет состояние и не эмитит.
    assert.strictEqual(store.upsertCustomLayout({ id: "Bad", label: "Нет" }), null);
    assert.strictEqual(store.upsertCustomLayout({ id: "console", label: "Нет" }), null);
    assert.strictEqual(store.upsertCustomLayout({ id: "lay-two" }), null);
    assert.strictEqual(store.upsertCustomLayout(null), null);
    assert.strictEqual(events.length, 2);

    store.saveNow();
    const saved = MR.storage.get(MR.config.storageKey, null);
    assert.deepStrictEqual(saved.ui.customLayouts, [{
      id: "lay-one",
      label: "Обновлено",
      version: "1.2.0",
      size: 1235,
      updatedAt: 777,
    }]);
  } finally {
    off();
  }
});

test("upsert: девятая запись отклоняется по maxCount", () => {
  reset();
  const events = [];
  const off = store.on("ui", () => events.push("ui"));
  try {
    for (let i = 0; i < configLimit(); i += 1) {
      assert.ok(store.upsertCustomLayout({ id: "lay-" + i, label: "Своя " + i }));
    }
    assert.strictEqual(store.getCustomLayouts().length, configLimit());
    assert.strictEqual(store.upsertCustomLayout({ id: "lay-over", label: "Лишняя" }), null);
    assert.strictEqual(store.getCustomLayouts().length, configLimit());
    assert.strictEqual(events.length, configLimit());
  } finally {
    off();
  }
});

test("remove: удаляет запись, молчит при повторе, снимок переживает hydrate", () => {
  reset();
  store.upsertCustomLayout({ id: "lay-one", label: "Одна", version: "1.0.0", size: 10, updatedAt: 5 });
  store.upsertCustomLayout({ id: "lay-two", label: "Две", version: "1.0.0", size: 20, updatedAt: 6 });

  const events = [];
  const off = store.on("ui", () => events.push("ui"));
  try {
    const removed = store.removeCustomLayout("lay-one");
    assert.deepStrictEqual(removed, { id: "lay-one", label: "Одна", version: "1.0.0", size: 10, updatedAt: 5 });
    assert.strictEqual(events.length, 1);
    assert.deepStrictEqual(store.getCustomLayouts().map((item) => item.id), ["lay-two"]);

    assert.strictEqual(store.removeCustomLayout("lay-one"), null);
    assert.strictEqual(store.removeCustomLayout("Bad"), null);
    assert.strictEqual(events.length, 1);

    const snapshot = store.serialize();
    assert.deepStrictEqual(snapshot.ui.customLayouts.map((item) => item.id), ["lay-two"]);
    store.hydrate(snapshot);
    assert.deepStrictEqual(store.getCustomLayouts().map((item) => item.id), ["lay-two"]);
  } finally {
    off();
  }
});

function configLimit() {
  return MR.config.limits.layoutFiles.maxCount;
}

console.log("\n" + passed + " passed, " + failures.length + " failed\n");

if (failures.length > 0) {
  failures.forEach((failure) => {
    console.error("\n" + failure.name);
    console.error(failure.error.stack);
  });
  process.exit(1);
}
