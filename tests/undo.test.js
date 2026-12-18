/**
 * tests/undo.test.js — отмена удаления станции и группы без браузера.
 * Запуск: node tests/undo.test.js
 *
 * Проверяется: снимок сохраняет место в списках, группу, ★, недавние и health;
 * восстановление возвращает всё это и уведомляет подписчиков; конфликт id/имени/
 * URL не перезаписывает чужие данные; удалённая группа не забирает станции
 * из других групп.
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

function reset() {
  store.resetAll();
  return store.state;
}

function recentIds() {
  return store.state.recent.map((entry) => entry.id);
}

console.log("\nUndo");

test("снимок станции восстанавливает место, группу, ★, недавние, health и текущую станцию", () => {
  reset();
  const group = store.addGroup({ name: "Вечер", stationIds: ["fip", "dfm"] }).group;
  store.toggleFavorite("dfm");
  store.toggleFavorite("fip");
  store.markStationPlayed("dfm");
  store.markStationPlayed("fip");
  store.setHealth("fip", { sources: [{ ok: true, reason: null }], checkedAt: 111 });
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  store.setPlayback({ status: "paused", stationId: "fip", isPlaying: false });

  const before = {
    index: store.getStationIndex("fip"),
    sources: store.findStation("fip").sources.map((source) => ({ ...source })),
  };
  const snapshot = store.createStationSnapshot("fip");
  assert.ok(snapshot);
  assert.strictEqual(snapshot.wasCurrent, true);

  const events = { stations: 0, groups: 0, favorites: 0, recent: 0, health: 0 };
  const offs = Object.keys(events).map((name) => store.on(name, () => { events[name] += 1; }));

  assert.strictEqual(store.removeStation("fip"), true);
  assert.strictEqual(store.findStation("fip"), null);
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["dfm"]);
  assert.strictEqual(store.state.favorites.has("fip"), false);
  assert.deepStrictEqual(recentIds(), ["dfm"]);
  assert.strictEqual(store.getHealth("fip"), null);
  assert.strictEqual(store.state.playback.stationId, null);
  Object.keys(events).forEach((name) => { events[name] = 0; });

  const restored = store.restoreStation(snapshot);
  assert.strictEqual(restored.ok, true, JSON.stringify(restored.errors));
  assert.strictEqual(restored.station.id, "fip");
  assert.deepStrictEqual(restored.station.sources, before.sources);
  assert.strictEqual(store.getStationIndex("fip"), before.index, "место в списке станций");
  assert.deepStrictEqual(store.getGroup(group.id).stationIds, ["fip", "dfm"], "место в группе");
  assert.deepStrictEqual(Array.from(store.state.favorites), ["dfm", "fip"], "место в избранном");
  assert.deepStrictEqual(recentIds(), ["fip", "dfm"], "место в недавних");
  assert.strictEqual(store.getHealth("fip").checkedAt, 111);
  assert.deepStrictEqual(store.getHealth("fip").sources, [{ ok: true, reason: null }]);
  assert.strictEqual(store.state.playback.stationId, "fip");
  assert.strictEqual(store.state.playback.status, "idle");
  assert.deepStrictEqual(events, { stations: 1, groups: 1, favorites: 1, recent: 1, health: 1 });

  offs.forEach((off) => off());
  assert.strictEqual(store.createStationSnapshot("nope"), null);
  assert.strictEqual(store.restoreStation(null).ok, false);
});

test("конфликт id/имени или URL не даёт вернуть станцию поверх новой", () => {
  reset();
  const snapFip = store.createStationSnapshot("fip");
  store.removeStation("fip");

  const sameName = store.addStation({
    name: "FIP",
    genre: "Test",
    emoji: "📻",
    sources: [{ url: "https://example.com/other-fip.mp3", bitrate: 128 }],
  });
  assert.strictEqual(sameName.ok, true);
  const countAfterAdd = store.state.stations.length;
  const conflictName = store.restoreStation(snapFip);
  assert.strictEqual(conflictName.ok, false);
  assert.ok(conflictName.errors.general || conflictName.errors.name);
  assert.strictEqual(store.state.stations.length, countAfterAdd);
  assert.strictEqual(store.findStation("fip").sources[0].url, "https://example.com/other-fip.mp3");

  reset();
  const snapDfm = store.createStationSnapshot("dfm");
  const dfmUrl = snapDfm.station.sources[0].url;
  store.removeStation("dfm");
  const sameUrl = store.addStation({
    name: "Другая",
    genre: "Test",
    emoji: "📻",
    sources: [{ url: dfmUrl, bitrate: 128 }],
  });
  assert.strictEqual(sameUrl.ok, true);
  const countAfterUrl = store.state.stations.length;
  const conflictUrl = store.restoreStation(snapDfm);
  assert.strictEqual(conflictUrl.ok, false);
  assert.ok(conflictUrl.errors["sources.0.url"], "ошибка про занятый поток");
  assert.strictEqual(store.state.stations.length, countAfterUrl);
  assert.strictEqual(store.findStation("dfm"), null);
});

test("снимок группы возвращает её на место и не забирает станции из других групп", () => {
  reset();
  const alpha = store.addGroup({ name: "Альфа", stationIds: ["fip", "dfm"] }).group;
  const beta = store.addGroup({ name: "Бета", stationIds: ["groove-salad"] }).group;

  const snapshot = store.createGroupSnapshot(alpha.id);
  assert.deepStrictEqual(snapshot.group.stationIds, ["fip", "dfm"]);
  assert.strictEqual(snapshot.index, 0);

  store.deleteGroup(alpha.id);
  assert.deepStrictEqual(store.state.groups.map((group) => group.id), [beta.id]);

  // Пока группы не было, FIP успели перенести в «Бету».
  assert.strictEqual(store.assignStationToGroup("fip", beta.id), true);

  const restored = store.restoreGroup(snapshot);
  assert.strictEqual(restored.ok, true, JSON.stringify(restored.errors));
  assert.strictEqual(restored.group.id, alpha.id);
  assert.strictEqual(restored.group.name, "Альфа");
  assert.deepStrictEqual(restored.group.stationIds, ["dfm"], "FIP осталась в «Бете»");
  assert.deepStrictEqual(store.getGroup(beta.id).stationIds, ["groove-salad", "fip"]);
  assert.deepStrictEqual(store.state.groups.map((group) => group.name), ["Альфа", "Бета"]);
});

test("удалённую группу нельзя вернуть с занятым именем", () => {
  reset();
  const group = store.addGroup({ name: "Бета", stationIds: ["fip"] }).group;
  const snapshot = store.createGroupSnapshot(group.id);
  store.deleteGroup(group.id);

  const created = store.addGroup({ name: "Бета", stationIds: [] });
  assert.strictEqual(created.ok, true);

  const restored = store.restoreGroup(snapshot);
  assert.strictEqual(restored.ok, false);
  assert.ok(/названием/i.test(restored.errors.name));
  assert.strictEqual(store.state.groups.length, 1);

  assert.strictEqual(store.createGroupSnapshot("nope"), null);
  assert.strictEqual(store.restoreGroup(null).ok, false);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
