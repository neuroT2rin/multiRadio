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

/* Управляемое время: savedAt копий и id станций берутся из Date.now().
   Фиксация часов делает сравнение меток в тестах детерминированным
   (реальный флак: два createBackup внутри resetAll расходились на 1 мс). */
const realNow = Date.now;
let fakeNow = 1700000000000;
Date.now = function () { return fakeNow; };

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

/** Продвинуть фиксированные часы (например, чтобы метки копий различались). */
function tick(ms) {
  fakeNow += (typeof ms === "number" ? ms : 1);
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

/* ---- D1: единая структурная проверка снимка копии и импорта ---- */

test("повреждённая копия (stations:null или v2 без станций) считается отсутствующей", () => {
  store.resetAll();
  const good = store.createBackup();
  assert.strictEqual(good.ok, true, JSON.stringify(good));
  const goodInfo = store.getBackupInfo();

  // `{"version":2}` без списка станций и `stations: null` — битая копия.
  [
    { app: "MultiRadio", backup: 1, savedAt: 1, data: { version: 2 } },
    { app: "MultiRadio", backup: 1, savedAt: 1, data: { version: 2, stations: null } },
    { app: "MultiRadio", backup: 1, savedAt: 1, data: { version: 1, stations: null } },
    { app: "MultiRadio", backup: 1, savedAt: 1, data: "oops" },
    { app: "MultiRadio", backup: 1, savedAt: 1, data: [] },
    { app: "MultiRadio", backup: 1, savedAt: 1, data: { version: 99, stations: [] } },
  ].forEach((record) => {
    MR.storage.set(MR.config.backupKey, record);
    assert.strictEqual(store.getBackupInfo(), null, "getBackupInfo: " + JSON.stringify(record.data));
    assert.strictEqual(store.hasBackup(), false, "hasBackup: " + JSON.stringify(record.data));
    const restored = store.restoreBackup();
    assert.strictEqual(restored.ok, false, "restoreBackup: " + JSON.stringify(record.data));
    assert.ok(restored.error && restored.error.length, "restoreBackup называет причину");
    // Коллекция не подменена «пустой»: в ней 8 стандартных станций.
    assert.strictEqual(store.state.stations.length, 8);
  });

  // После проверок валидная копия снова доступна и восстанавливается.
  MR.storage.set(MR.config.backupKey, {
    app: "MultiRadio", backup: 1, savedAt: good.savedAt,
    stationCount: good.stationCount, data: store.serialize(),
  });
  assert.deepStrictEqual(store.getBackupInfo().stationCount, goodInfo.stationCount);
});

test("валидная копия пустой коллекции восстанавливается как пустая", () => {
  store.resetAll();
  assert.ok(store.hasBackup(), "копия от resetAll есть");

  // Снимаем копию валидного пустого состояния и заменяем коллекцию.
  const emptyExport = store.exportData();
  emptyExport.stations = [];
  emptyExport.groups = [];
  emptyExport.favorites = [];
  emptyExport.recent = [];
  assert.strictEqual(store.importData(emptyExport, { mode: "replace" }).ok, true, "замена на пустую прошла");
  assert.strictEqual(store.state.stations.length, 0);

  // Копия от resetAll (8 станций) на месте и возвращается одной заменой.
  const restored = store.restoreBackup();
  assert.strictEqual(restored.ok, true, JSON.stringify(restored));
  assert.strictEqual(store.state.stations.length, 8);
});

/* ---- D2: операции не обещают копию, которой нет на диске ---- */

/**
 * Стаб записи: localStorage отказывает только для выбранных ключей
 * (как при переполнении квоты). Возвращает функцию восстановления.
 */
function failSetItemFor(shouldFail) {
  const realSetItem = global.localStorage.setItem;
  const realWarn = console.warn;
  console.warn = function () {};
  global.localStorage.setItem = function (key, value) {
    if (shouldFail(key)) {
      const error = new Error("QuotaExceededError");
      error.name = "QuotaExceededError";
      throw error;
    }
    return realSetItem(key, value);
  };
  return function () {
    global.localStorage.setItem = realSetItem;
    console.warn = realWarn;
  };
}

test("запись только в память: createBackup честно сообщает ok:false/unpersisted", () => {
  store.resetAll();
  addCustom("Честная копия");
  const restoreSetItem = failSetItemFor((key) => key === MR.config.backupKey);
  try {
    const created = store.createBackup();
    assert.strictEqual(created.ok, false, JSON.stringify(created));
    assert.strictEqual(created.reason, "unpersisted");
    assert.ok(created.savedAt > 0, "метка времени сохраняется для отчёта");
    assert.strictEqual(created.stationCount, store.state.stations.length);
    // Значение принято в память — приложение продолжает видеть копию.
    assert.ok(store.hasBackup(), "копия в памяти видна");
  } finally {
    restoreSetItem();
  }
});

test("гейт сброса: копия не записалась на диск — сброс отменяется", () => {
  store.resetAll();
  const station = addCustom("Гейт-сброс");
  store.toggleFavorite(station.id);
  const stationsBefore = store.state.stations.length;
  const beforeDiskMain = global.localStorage.getItem(MR.config.storageKey);
  const beforeDiskBackup = global.localStorage.getItem(MR.config.backupKey);

  const restoreSetItem = failSetItemFor((key) => key === MR.config.backupKey);
  let result;
  try {
    result = store.resetAll();
  } finally {
    restoreSetItem();
  }

  assert.strictEqual(result.ok, false, JSON.stringify(result));
  assert.strictEqual(result.reason, "backup-unpersisted");
  // Состояние не менялось: станция, ★ и состав коллекции на месте.
  assert.strictEqual(store.state.stations.length, stationsBefore);
  assert.ok(store.findStation(station.id), "своя станция не удалена");
  assert.strictEqual(store.state.favorites.has(station.id), true);
  // На диске ничего не тронуто: прежняя копия и прежняя коллекция.
  assert.strictEqual(global.localStorage.getItem(MR.config.backupKey), beforeDiskBackup);
  assert.strictEqual(global.localStorage.getItem(MR.config.storageKey), beforeDiskMain);
  const diskBackup = JSON.parse(beforeDiskBackup);
  const diskNames = diskBackup.data.stations.map(function (item) { return item.name; });
  assert.ok(diskNames.indexOf("Честная копия") !== -1, "на диске копия, снятая до этого теста");
  assert.ok(diskNames.indexOf("Гейт-сброс") === -1, "копия не перезаписана сбросом");

  // После восстановления записи сброс проходит как раньше.
  const retried = store.resetAll();
  assert.strictEqual(retried.ok, true);
  assert.strictEqual(store.findStation(station.id), null);
});

test("гейт возврата стандартных станций и замены импортом", () => {
  store.resetAll();
  const station = addCustom("Гейт-станции");
  const beforeDiskMain = global.localStorage.getItem(MR.config.storageKey);
  const incoming = store.exportData();
  incoming.stations = incoming.stations.filter(function (item) { return item.id === "fip"; });

  const restoreSetItem = failSetItemFor((key) => key === MR.config.backupKey);
  let resetStations;
  let replaced;
  try {
    resetStations = store.restoreDefaultStations();
    replaced = store.importData(incoming, { mode: "replace" });
  } finally {
    restoreSetItem();
  }

  assert.strictEqual(resetStations.ok, false, JSON.stringify(resetStations));
  assert.strictEqual(resetStations.reason, "backup-unpersisted");
  assert.ok(store.findStation(station.id), "своя станция пережила отказ");
  assert.strictEqual(replaced.ok, false, JSON.stringify(replaced));
  assert.strictEqual(replaced.reason, "backup-unpersisted");
  assert.strictEqual(store.state.stations.length, 9, "замена не применилась");
  assert.strictEqual(global.localStorage.getItem(MR.config.storageKey), beforeDiskMain, "диск не тронут");

  // Merge не гейтится копией (она при merge не пишется), основной ключ пишется.
  const merged = store.importData(incoming, { mode: "merge" });
  assert.strictEqual(merged.ok, true, JSON.stringify(merged));
  assert.strictEqual(merged.persisted, true);
});

/* ---- D6: импорт в память отличается от записи на диск ---- */

test("replace-импорт при отказе основного ключа: ok:true, persisted:false, правки в памяти", () => {
  store.resetAll();
  const incoming = store.exportData();
  incoming.stations = [{
    id: "persisted-test", name: "Импорт-в-память", genre: "Test", emoji: "🎵",
    sources: [{ url: "https://example.com/persisted.mp3", bitrate: 96 }],
  }];
  incoming.groups = [];
  incoming.favorites = [];
  incoming.recent = [];

  const beforeDiskMain = global.localStorage.getItem(MR.config.storageKey);
  const restoreSetItem = failSetItemFor((key) => key === MR.config.storageKey);
  let result;
  try {
    result = store.importData(incoming, { mode: "replace" });
  } finally {
    restoreSetItem();
  }

  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.strictEqual(result.mode, "replace");
  assert.strictEqual(result.persisted, false, "основной ключ не записан на диск");
  assert.strictEqual(result.counts.stations, 1);
  // Правки в состоянии: serialize/экспорт их отдаёт.
  assert.ok(store.findStation("persisted-test"), "станция из файла в состоянии");
  const exported = store.serialize();
  assert.ok(exported.stations.some(function (item) { return item.name === "Импорт-в-память"; }), "экспорт содержит правки");
  // Диск с основным ключом не изменился; копия ДО замены записана на диск.
  assert.strictEqual(global.localStorage.getItem(MR.config.storageKey), beforeDiskMain);
  assert.strictEqual(store.getBackupInfo().stationCount, 8, "копия перед заменой (8 стандартных) записана на диск");
});

test("merge-импорт при отказе основного ключа: ok:true, persisted:false", () => {
  store.resetAll();
  const beforeDiskMain = global.localStorage.getItem(MR.config.storageKey);
  const incoming = store.exportData();
  incoming.stations = [{
    id: "merge-memory", name: "Слияние-в-память", genre: "Test", emoji: "🎵",
    sources: [{ url: "https://example.com/merge-memory.mp3", bitrate: 96 }],
  }];

  const restoreSetItem = failSetItemFor((key) => key === MR.config.storageKey);
  let result;
  try {
    result = store.importData(incoming, { mode: "merge" });
  } finally {
    restoreSetItem();
  }

  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.strictEqual(result.mode, "merge");
  assert.strictEqual(result.persisted, false);
  assert.strictEqual(result.counts.stations, 1);
  const addedNames = store.state.stations.map(function (item) { return item.name; });
  assert.ok(addedNames.indexOf("Слияние-в-память") !== -1, "станция добавлена в память");
  assert.strictEqual(global.localStorage.getItem(MR.config.storageKey), beforeDiskMain, "прежняя коллекция на диске не тронута");

  // После восстановления записи основной ключ снова сохраняется на диск.
  const saved = store.saveNow();
  assert.strictEqual(saved.persisted, true);
});

Date.now = realNow;
console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
