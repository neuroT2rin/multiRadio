/**
 * tests/import-preview.test.js — предпросмотр импорта без применения.
 * Запуск: node tests/import-preview.test.js
 *
 * Проверяется: previewImport() не меняет состояние; считает новые станции,
 * совпадения по имени/потоку, битые записи, лимит и группы; отвергает
 * неподдерживаемую версию; состояние и снимок до/после совпадают.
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

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
