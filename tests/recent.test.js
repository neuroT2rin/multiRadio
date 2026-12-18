/**
 * tests/recent.test.js — история недавних станций без браузера.
 * Запуск: node tests/recent.test.js
 *
 * Проверяется: порядок «новые первыми», отсутствие дублей, лимит, фильтр
 * «Недавние» (включая группу и производительный режим), persist/импорт/удаление.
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

function ids() {
  return store.state.recent.map((entry) => entry.id);
}

function visibleIds() {
  return store.getVisibleStations().map((station) => station.id);
}

function addStation(name) {
  const result = store.addStation({
    name: name,
    genre: "Test",
    emoji: "📻",
    sources: [{ url: "https://example.com/" + encodeURIComponent(name) + ".mp3", bitrate: 128 }],
  });
  assert.strictEqual(result.ok, true, name + ": " + JSON.stringify(result.errors));
  return result.station;
}

console.log("\nRecent");

test("включение станции двигает её в начало без дублей", () => {
  reset();
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
  assert.deepStrictEqual(ids(), ["dfm", "fip"]);
  assert.deepStrictEqual(store.getRecentStations().map((s) => s.id), ["dfm", "fip"]);

  store.markStationPlayed("fip");
  assert.deepStrictEqual(ids(), ["fip", "dfm"]);
  assert.strictEqual(ids().length, 2);

  // Повторное playing той же станции не меняет порядок и не плодит записи.
  store.setPlayback({ status: "paused", stationId: "fip", isPlaying: false });
  assert.deepStrictEqual(ids(), ["fip", "dfm"]);
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  assert.deepStrictEqual(ids(), ["fip", "dfm"]);

  // Пауза и выбор другой станции без playing не добавляют в историю.
  store.setPlayback({ status: "paused", stationId: "groove-salad", isPlaying: false });
  assert.deepStrictEqual(ids(), ["fip", "dfm"]);
  store.markStationPlayed("nope");
  assert.deepStrictEqual(ids(), ["fip", "dfm"]);
});

test("история ограничена лимитом и хранит новые первыми", () => {
  reset();
  const added = [];
  for (let i = 0; i < MR.config.limits.recent + 5; i += 1) {
    added.push(addStation("Station " + i));
  }
  added.forEach((station) => store.markStationPlayed(station.id));

  const recent = ids();
  assert.strictEqual(recent.length, MR.config.limits.recent);
  assert.strictEqual(recent[0], added[added.length - 1].id);
  assert.strictEqual(recent[recent.length - 1], added[5].id);
  assert.strictEqual(new Set(recent).size, recent.length);
});

test("события recent: отметка, повтор и очистка", () => {
  reset();
  let events = 0;
  const off = store.on("recent", () => { events += 1; });

  store.markStationPlayed("fip");
  assert.strictEqual(events, 1);
  store.markStationPlayed("fip"); // уже первая — только обновление времени
  assert.strictEqual(events, 1);
  store.markStationPlayed("dfm");
  assert.strictEqual(events, 2);

  store.clearRecent();
  assert.deepStrictEqual(ids(), []);
  assert.strictEqual(events, 3);
  store.clearRecent();
  assert.strictEqual(events, 3);

  off();
  store.markStationPlayed("fip");
  assert.strictEqual(events, 3);
});

test("фильтр «Недавние» задаёт порядок и совмещается с группой", () => {
  reset();
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
  store.setPlayback({ status: "playing", stationId: "groove-salad", isPlaying: true });

  store.setFilters({ recentOnly: true });
  assert.deepStrictEqual(visibleIds(), ["groove-salad", "dfm", "fip"]);

  const group = store.addGroup({ name: "Недавние-группа", stationIds: ["fip", "dfm"] });
  assert.strictEqual(group.ok, true);
  store.setFilters({ groupId: group.group.id });
  assert.deepStrictEqual(visibleIds(), ["dfm", "fip"]);

  store.setFilters({ recentOnly: false, groupId: null });
  assert.strictEqual(store.state.filters.recentOnly, false);
  store.clearFilters();
  assert.strictEqual(store.state.filters.recentOnly, false);
});

test("в производительном режиме фильтр «Недавние» и скрытые фильтры не мешают избранному", () => {
  reset();
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
  store.toggleFavorite("groove-salad");
  const group = store.addGroup({ name: "Группа вне избранного", stationIds: ["fip"] });
  assert.strictEqual(group.ok, true);
  store.setFilters({
    recentOnly: true,
    workingOnly: true,
    query: "fip",
    groupId: group.group.id,
  });
  store.setPerfMode(true);

  assert.deepStrictEqual(visibleIds(), ["groove-salad"]);
  store.setPerfMode(false);
  store.setFilters({ recentOnly: false, workingOnly: false, query: "", groupId: null });
});

test("recent сохраняется в снимок и восстанавливается с валидацией", () => {
  reset();
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });

  const saved = store.serialize();
  assert.deepStrictEqual(saved.recent.map((entry) => entry.id), ["dfm", "fip"]);
  assert.ok(saved.recent.every((entry) => typeof entry.at === "number" && entry.at > 0));

  store.hydrate(saved);
  assert.deepStrictEqual(ids(), ["dfm", "fip"]);

  const counts = store.hydrate({
    version: 2,
    recent: [
      { id: "fip", at: 111 },
      { id: "fip", at: 222 },
      { id: "unknown", at: 333 },
      "dfm",
      null,
      42,
      { id: 7 },
    ],
  });
  assert.strictEqual(counts.recent, 2);
  assert.deepStrictEqual(ids(), ["fip", "dfm"]);
  assert.strictEqual(store.state.recent[0].at, 111);

  store.hydrate({ version: 2, recent: "bad" });
  assert.deepStrictEqual(ids(), []);
});

test("удаление станции и возврат стандартных чистят историю", () => {
  reset();
  store.markStationPlayed("fip");
  const temp = addStation("Временная");
  store.markStationPlayed(temp.id);
  assert.deepStrictEqual(ids(), [temp.id, "fip"]);

  let events = 0;
  const off = store.on("recent", () => { events += 1; });
  store.removeStation(temp.id);
  assert.deepStrictEqual(ids(), ["fip"]);
  assert.strictEqual(events, 1);
  off();

  store.markStationPlayed(temp.id); // неизвестная станция игнорируется
  addStation("Ещё временная");
  store.markStationPlayed("fip");
  store.restoreDefaultStations();
  assert.strictEqual(ids().every((id) => Boolean(store.findStation(id))), true);
  assert.strictEqual(ids().includes("fip"), true);
});

test("слияние импорта переносит историю на новые id станций", () => {
  reset();
  const result = store.importData({
    version: 2,
    stations: [{
      id: "the-old",
      name: "Новая волна",
      genre: "Pop",
      emoji: "📻",
      sources: [{ url: "https://example.com/new-wave.mp3", bitrate: 128 }],
    }],
    recent: [{ id: "the-old", at: 1000 }],
  }, { mode: "merge" });

  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.mode, "merge");
  assert.strictEqual(result.counts.recent, 1);
  const added = store.state.stations.find((station) => station.name === "Новая волна");
  assert.ok(added);
  assert.notStrictEqual(added.id, "the-old");
  assert.deepStrictEqual(ids(), [added.id]);
});

test("после загрузки показывается последняя станция из недавних без автозапуска", () => {
  reset();
  assert.strictEqual(store.getCurrentStation(), null);

  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
  store.setPlayback({ status: "paused", stationId: "dfm", isPlaying: false });
  const saved = store.serialize();

  store.hydrate(saved);
  assert.strictEqual(store.getCurrentStation().id, "dfm");
  assert.strictEqual(store.state.playback.status, "idle");
  assert.strictEqual(store.state.playback.isPlaying, false);
  assert.strictEqual(store.state.playback.url, "");
  assert.strictEqual(store.state.playback.error, null);

  store.hydrate({ version: 2, recent: [{ id: "fip", at: 1 }] });
  assert.strictEqual(store.getCurrentStation().id, "fip");
  assert.strictEqual(store.state.playback.status, "idle");

  store.hydrate({ version: 2 });
  assert.strictEqual(store.getCurrentStation(), null);

  store.resetAll();
  assert.strictEqual(store.getCurrentStation(), null);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
