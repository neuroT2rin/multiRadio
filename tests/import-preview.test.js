/**
 * tests/import-preview.test.js — предпросмотр импорта без применения.
 * Запуск: node tests/import-preview.test.js
 *
 * Проверяется: previewImport() не меняет состояние; считает новые станции,
 * совпадения по имени/потоку, битые записи, лимит и группы; отвергает
 * неподдерживаемую версию; состояние и снимок до/после совпадают.
 * Дополнительно: единое правило сопоставления дублей (findMergeTarget) —
 * связи пропущенного дубликата (★, группа, недавние) переносятся по имени,
 * при конфликте имени и URL не переносятся никуда.
 */
"use strict";

const path = require("path");
const assert = require("assert");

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

console.log("\nImport preview");

test("предпросмотр не меняет состояние и снимок", () => {
  store.resetAll();
  const group = store.addGroup({ name: "Вечер", stationIds: [] }).group;
  function snapshot() {
    const data = store.serialize();
    delete data.savedAt;
    return JSON.stringify(data);
  }
  const before = snapshot();
  const data = store.exportData();
  data.stations = (data.stations || []).concat([
    {
      id: "new-one",
      name: "Новая волна",
      genre: "Test",
      emoji: "🎵",
      sources: [{ url: "https://example.com/new-wave.mp3", bitrate: 128 }],
    },
    {
      id: "new-two",
      name: "Новая волна",
      genre: "Test",
      emoji: "🎵",
      sources: [{ url: "https://example.com/another.mp3", bitrate: 128 }],
    },
  ]);
  data.groups = (data.groups || []).concat([
    { id: "g-new", name: "Новая группа", stationIds: ["new-one"] },
    { id: "g-old", name: "Вечер", stationIds: [] },
  ]);

  const preview = store.previewImport(data);
  assert.strictEqual(preview.ok, true, JSON.stringify(preview));
  assert.strictEqual(snapshot(), before, "состояние не изменилось");
  assert.strictEqual(store.state.groups.some((item) => item.name === "Новая группа"), false);
  assert.strictEqual(store.getGroup(group.id).name, "Вечер");

  assert.strictEqual(preview.stations.added, 1, "одна новая, вторая совпала по имени внутри файла");
  assert.strictEqual(preview.stations.duplicates >= 1, true, "совпадение посчитано");
  assert.strictEqual(preview.groups.added, 1);
  assert.strictEqual(preview.groups.merged, 2, "две записи «Вечер» сольются с текущей группой");
  assert.strictEqual(preview.current.stations, store.state.stations.length);
  assert.strictEqual(preview.current.groups, store.state.groups.length);
});

test("совпадение по потоку и битые записи учитываются отдельно", () => {
  store.resetAll();
  const fipUrl = store.getStationSources(store.findStation("fip"))[0].url;
  const incoming = {
    version: 2,
    stations: [
      {
        name: "Другое имя",
        emoji: "📻",
        genre: "Test",
        sources: [{ url: fipUrl, bitrate: 128 }],
      },
      { name: "", emoji: "📻", genre: "Test", sources: [] },
      { name: "Без потока", emoji: "📻", genre: "Test", sources: [{ url: "ftp://bad" }] },
      {
        name: "Валидная",
        emoji: "📻",
        genre: "Test",
        sources: [{ url: "https://example.com/valid-preview.mp3", bitrate: 128 }],
      },
    ],
    groups: [],
  };

  const preview = store.previewImport(incoming);
  assert.strictEqual(preview.ok, true);
  assert.strictEqual(preview.stations.total, 4);
  assert.strictEqual(preview.stations.added, 1);
  assert.strictEqual(preview.stations.duplicates, 1, "поток FIP уже есть");
  assert.strictEqual(preview.stations.invalid, 2, "пустое имя и ftp-поток");
  assert.strictEqual(preview.favorites, 0);
  assert.strictEqual(preview.recent, 0);
});

test("лимит станций и неподдерживаемая версия", () => {
  store.resetAll();
  const limit = MR.config.limits.stations;
  const stations = [];
  for (let i = 0; i < limit + 5; i += 1) {
    stations.push({
      name: "Станция " + i,
      emoji: "📻",
      genre: "Test",
      sources: [{ url: "https://example.com/limit-" + i + ".mp3", bitrate: 128 }],
    });
  }
  const preview = store.previewImport({ version: 2, stations: stations, groups: [] });
  assert.strictEqual(preview.ok, true);
  assert.strictEqual(preview.stations.added, limit - store.state.stations.length);
  assert.strictEqual(preview.stations.limited, stations.length - preview.stations.added);

  const bad = store.previewImport({ version: 99, stations: [] });
  assert.strictEqual(bad.ok, false);
  assert.ok(/версия/i.test(bad.error));
  assert.strictEqual(store.previewImport(null).ok, false);
  assert.strictEqual(store.previewImport([]).ok, false);
});

test("v1-файл и старые поля станций понимаются предпросмотром", () => {
  store.resetAll();
  const preview = store.previewImport({
    version: 1,
    stations: [
      { name: "Старая", primary: "https://example.com/old-primary.mp3", bitrate: 128 },
    ],
    equalizer: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    favorites: ["fip"],
  });
  assert.strictEqual(preview.ok, true);
  assert.strictEqual(preview.stations.added, 1);
  assert.strictEqual(preview.favorites, 1);
});

/* --- D5: единое правило сопоставления связей дубликата при merge-импорте --- */

function makeLocalFixture() {
  // A — цель по URL, B — цель по id, C — цель конфликта имени/URL.
  const a = store.addStation({
    name: "Станция А", emoji: "🎯", genre: "Test",
    sources: [{ url: "https://example.com/station-a.mp3", bitrate: 128 }],
  }).station;
  const b = store.addStation({
    name: "Станция Б", emoji: "🆔", genre: "Test",
    sources: [{ url: "https://example.com/station-b.mp3", bitrate: 128 }],
  }).station;
  const c = store.addStation({
    name: "Станция В", emoji: "⚠️", genre: "Test",
    sources: [{ url: "https://example.com/station-c.mp3", bitrate: 128 }],
  }).station;
  return { a, b, c };
}

function fileStationX(target) {
  return {
    id: target.b.id,                       // входной id из файла — чужой (B)
    name: "Станция А",                     // имя указывает на A
    genre: "Test",
    emoji: "📻",
    sources: [{ url: target.a.sources[0].url, bitrate: 128 }], // URL тоже A
  };
}

test("сценарий пользователя: связи X (id=B, URL=A) переносятся на A, B не меняется", () => {
  store.resetAll();
  const target = makeLocalFixture();

  // Связи у локальных станций до импорта: B в недавних, локальная группа
  // «Импорт-группа» пуста — её состав должен прийти из файла через A.
  const group = store.addGroup({ name: "Импорт-группа", stationIds: [] }).group;
  store.markStationPlayed(target.b.id);
  const bRecentBefore = store.state.recent.find((entry) => entry.id === target.b.id);
  assert.ok(bRecentBefore, "B в недавних до импорта");

  const preview = store.previewImport({
    version: 2,
    stations: [fileStationX(target)],
    groups: [{ id: "g-file", name: "Импорт-группа", stationIds: [target.b.id] }],
    favorites: [target.b.id],
    recent: [{ id: target.b.id, at: bRecentBefore.at + 5000 }],
  });
  assert.strictEqual(preview.ok, true);
  assert.strictEqual(preview.stations.added, 0, "X — дубликат, ничего не добавляется");
  assert.strictEqual(preview.stations.duplicates, 1);

  const result = store.importData({
    version: 2,
    stations: [fileStationX(target)],
    groups: [{ id: "g-file", name: "Импорт-группа", stationIds: [target.b.id] }],
    favorites: [target.b.id],
    recent: [{ id: target.b.id, at: bRecentBefore.at + 5000 }],
  }, { mode: "merge" });
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.strictEqual(result.counts.stations, 0, "дубль пропущен");
  assert.strictEqual(result.counts.skipped, 1);
  assert.strictEqual(result.counts.favorites, 1, "★ перенесён на A");
  assert.strictEqual(result.counts.groupsMerged, 1);
  assert.strictEqual(result.counts.recent, 1, "A — новая запись истории");

  // ★ и группа — у A; недавние: A поднялась на вершину по времени из файла.
  assert.strictEqual(store.state.favorites.has(target.a.id), true, "★ у A");
  assert.strictEqual(store.state.favorites.has(target.b.id), false, "★ не у B");
  const groupAfter = store.getGroup(group.id);
  assert.deepStrictEqual(groupAfter.stationIds, [target.a.id], "в группе A вместо B");
  const recentIds = store.state.recent.map((entry) => entry.id);
  assert.strictEqual(recentIds[0], target.a.id, "недавние: A первая");
  assert.strictEqual(recentIds.includes(target.b.id), true, "история B сохраняется");

  // B не изменилась: не в ★, не в группе, sources не перезаписаны.
  const bAfter = store.findStation(target.b.id);
  assert.strictEqual(bAfter.sources[0].url, "https://example.com/station-b.mp3");
  assert.strictEqual(store.state.favorites.has(bAfter.id), false);
  assert.strictEqual(store.getGroupOfStation(bAfter.id), null);
});

test("конфликт: имя указывает на A, URL на C — связи не переносятся никуда", () => {
  store.resetAll();
  const target = makeLocalFixture();

  const incoming = {
    version: 2,
    stations: [{
      id: target.b.id,
      name: "Станция А",                                     // имя → A
      genre: "Test",
      emoji: "📻",
      sources: [{ url: target.c.sources[0].url, bitrate: 128 }], // URL → C
    }],
    groups: [{ id: "g-file", name: "Конфликт-группа", stationIds: [target.b.id] }],
    favorites: [target.b.id],
    recent: [{ id: target.b.id, at: 1000 }],
  };

  const preview = store.previewImport(incoming);
  assert.strictEqual(preview.ok, true);
  assert.strictEqual(preview.stations.duplicates, 1, "совпадение засчитано");

  const before = store.serialize();
  const result = store.importData(incoming, { mode: "merge" });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.counts.skipped, 1, "дубль пропущен");
  assert.strictEqual(result.counts.favorites, 0, "★ не перенесён");
  assert.strictEqual(result.counts.recent, 0, "история не перенесена");

  // Группа из файла — самостоятельная сущность (создаётся и без станций),
  // но связь конфликтной станции в неё не попадает.
  assert.strictEqual(result.counts.groups, 1, "пустая группа из файла создана");
  const created = store.state.groups.find((group) => group.name === "Конфликт-группа");
  assert.ok(created, "группа есть");
  assert.deepStrictEqual(created.stationIds, [], "связь станции не перенесена");

  // Ничего не перезаписано: избранное и история пусты, станции не изменились.
  assert.strictEqual(store.state.favorites.size, 0);
  assert.strictEqual(store.state.recent.length, 0);
  assert.strictEqual(store.getGroupOfStation(target.b.id), null);
  assert.strictEqual(store.getGroupOfStation(target.a.id), null);
  assert.strictEqual(store.getGroupOfStation(target.c.id), null);
  const aStation = store.findStation(target.a.id);
  assert.strictEqual(aStation.sources[0].url, "https://example.com/station-a.mp3");
  assert.deepStrictEqual(
    store.state.stations.map((station) => station.id),
    before.stations.map((station) => station.id),
    "состав станций не изменился"
  );
  const cStation = store.findStation(target.c.id);
  assert.strictEqual(cStation.sources[0].url, "https://example.com/station-c.mp3");
});

test("дубликат по имени без совпадения id: связи переносятся на локальную по имени", () => {
  store.resetAll();
  const target = makeLocalFixture();

  const incoming = {
    version: 2,
    stations: [{
      id: "file-x-id",
      name: "станция б",                                    // имя без учёта регистра → B
      genre: "Test",
      emoji: "📻",
      sources: [{ url: "https://example.com/station-x-other.mp3", bitrate: 128 }],
    }],
    favorites: ["file-x-id"],
    recent: [{ id: "file-x-id", at: 777 }],
  };

  const preview = store.previewImport(incoming);
  assert.strictEqual(preview.ok, true);
  assert.strictEqual(preview.stations.added, 0);
  assert.strictEqual(preview.stations.duplicates, 1);

  const result = store.importData(incoming, { mode: "merge" });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.counts.stations, 0);
  assert.strictEqual(result.counts.favorites, 1, "★ перенесён на B");
  assert.strictEqual(result.counts.recent, 1);

  assert.strictEqual(store.state.favorites.has(target.b.id), true);
  assert.deepStrictEqual(
    store.state.recent.map((entry) => entry.id),
    [target.b.id]
  );
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
