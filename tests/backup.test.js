/**
 * tests/backup.test.js — резервная копия перед разрушительными операциями.
 * Запуск: node tests/backup.test.js
 *
 * Проверяется: сброс, замена импортом и возврат стандартных станций создают
 * копию прошлого состояния; восстановление возвращает станции/группы/избранное;
 * объединение импорта копию не трогает; без копии восстановление отказывает;
 * явная связка createBackup() → getBackupInfo() → restoreBackup() (сценарий §17).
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

function addCustom(name) {
  const result = store.addStation({
    name: name,
    genre: "Test",
    emoji: "🎵",
    sources: [{ url: "https://example.com/" + name.toLowerCase().replace(/\s+/g, "-") + ".mp3", bitrate: 128 }],
  });
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  return result.station;
}

console.log("\nBackup");

test("полный сброс сохраняет копию, восстановление возвращает станции, группу и ★", () => {
  store.resetAll();
  // Копия при первом сбросе — пустая; добавляем свои данные и делаем сброс снова.
  addCustom("Моя волна");
  const group = store.addGroup({ name: "Вечер", stationIds: [] }).group;
  const station = store.findStation("moya-volna") || store.state.stations[store.state.stations.length - 1];
  store.toggleFavorite(station.id);
  store.assignStationToGroup(station.id, group.id);

  store.resetAll();
  assert.strictEqual(store.findStation(station.id), null, "после сброса станции нет");
  const info = store.getBackupInfo();
  assert.ok(info, "копия есть");
  assert.strictEqual(info.stationCount, 9, "в копии 9 станций (8 стандартных + своя)");
  assert.strictEqual(info.groupCount, 1);
  assert.strictEqual(info.favoritesCount, 1);

  const restored = store.restoreBackup();
  assert.strictEqual(restored.ok, true, JSON.stringify(restored));
  assert.ok(store.findStation(station.id), "станция вернулась");
  assert.strictEqual(store.getGroup(group.id).name, "Вечер");
  assert.strictEqual(store.state.favorites.has(station.id), true);
  assert.ok(store.hasBackup(), "копия остаётся доступной после восстановления");
  assert.strictEqual(store.state.stations.length, 9);
});

test("замена импортом сохраняет копию, а объединение — нет", () => {
  store.resetAll();
  addCustom("До импорта");
  const before = store.state.stations.length;
  store.resetAll();
  // Сейчас в state только стандартные; берём копию от «До импорта» и …
  assert.strictEqual(store.restoreBackup().ok, true, "вернули состояние с «До импорта»");
  assert.strictEqual(store.state.stations.length, before);

  const infoBefore = store.getBackupInfo();
  const incoming = store.exportData();
  incoming.stations = incoming.stations.filter(function (station) { return station.id === "fip"; });

  // merge не должен менять слот копии.
  const merged = store.importData(incoming, { mode: "merge" });
  assert.strictEqual(merged.ok, true);
  assert.deepStrictEqual(store.getBackupInfo(), infoBefore, "merge не тронул копию");

  // replace сохраняет состояние перед заменой.
  const stateBeforeReplace = store.state.stations.length;
  const replaced = store.importData(incoming, { mode: "replace" });
  assert.strictEqual(replaced.ok, true);
  assert.strictEqual(store.state.stations.length, 1);
  const info = store.getBackupInfo();
  assert.strictEqual(info.stationCount, stateBeforeReplace, "копия снята до замены");
  assert.strictEqual(info.groupCount >= 0, true);
  assert.ok(info.savedAt >= infoBefore.savedAt, "метка копии не старше предыдущей");

  const restored = store.restoreBackup();
  assert.strictEqual(restored.ok, true);
  assert.strictEqual(store.state.stations.length, stateBeforeReplace);
});

// Сценарий «сделать копию → прочитать сведения → восстановить» из §17:
// createBackup() обязана вернуть ок и снять копию до разрушительной операции.
test("createBackup → getBackupInfo → restoreBackup возвращает данные и восстанавливает состояние", () => {
  store.resetAll();
  const custom = addCustom("Копия-тест");
  store.toggleFavorite(custom.id);

  const created = store.createBackup();
  assert.strictEqual(created.ok, true, JSON.stringify(created));
  assert.ok(created.savedAt > 0, "метка времени есть");
  assert.strictEqual(created.stationCount, store.state.stations.length);

  const info = store.getBackupInfo();
  assert.ok(info, "getBackupInfo возвращает данные копии");
  assert.strictEqual(info.savedAt, created.savedAt);
  assert.strictEqual(info.stationCount, created.stationCount);
  assert.strictEqual(info.favoritesCount, store.state.favorites.size);

  // После разрушительной замены состояние другое, копия — прежнее.
  store.resetAll();
  assert.strictEqual(store.findStation(custom.id), null);
  assert.strictEqual(store.getBackupInfo().stationCount, created.stationCount);

  const restored = store.restoreBackup();
  assert.strictEqual(restored.ok, true, JSON.stringify(restored));
  assert.strictEqual(restored.savedAt, created.savedAt);
  assert.ok(store.findStation(custom.id), "станция из копии вернулась");
  assert.ok(store.state.favorites.has(custom.id), "★ вернулся");
});

test("возврат стандартных станций сохраняет копию со своими станциями", () => {
  store.resetAll();
  const custom = addCustom("Своя");
  const count = store.state.stations.length;

  store.restoreDefaultStations();
  assert.strictEqual(store.findStation(custom.id), null);
  const info = store.getBackupInfo();
  assert.strictEqual(info.stationCount, count);

  assert.strictEqual(store.restoreBackup().ok, true);
  assert.ok(store.findStation(custom.id), "своя станция вернулась");
});

test("без копии восстановление отказывает, битая копия игнорируется", () => {
  store.resetAll();
  // После resetAll копия уже есть; убираем её из хранилища напрямую.
  MR.storage.remove(MR.config.backupKey);
  assert.strictEqual(store.hasBackup(), false);
  assert.strictEqual(store.getBackupInfo(), null);
  const missing = store.restoreBackup();
  assert.strictEqual(missing.ok, false);
  assert.ok(/не найдена/i.test(missing.error));

  MR.storage.set(MR.config.backupKey, { backup: 1, data: { version: 99 } });
  assert.strictEqual(store.getBackupInfo(), null, "неподдерживаемая версия");
  assert.strictEqual(store.restoreBackup().ok, false);

  MR.storage.set(MR.config.backupKey, { backup: 1, savedAt: 123, data: "oops" });
  assert.strictEqual(store.hasBackup(), false);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
