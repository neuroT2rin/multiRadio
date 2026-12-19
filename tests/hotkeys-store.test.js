/**
 * tests/hotkeys-store.test.js — радиокнопки 1–9 (F15): логика стора.
 * Запуск: node tests/hotkeys-store.test.js
 *
 * Проверяется: назначение и замена цифры, перенос номера между цифрами,
 * освобождение слота, удаление станции, снимок (serialize) и валидация
 * при hydrate (неизвестные id отбрасываются).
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

console.log("\nHotkeys store (F15)");

test("назначение цифры станции и чтение карты", () => {
  store.resetAll();
  assert.deepStrictEqual(store.getStationHotkeys(), {});

  const previous = store.setStationHotkey("3", "fip");
  assert.strictEqual(previous, null, "слот 3 был свободен");
  assert.deepStrictEqual(store.getStationHotkeys(), { "3": "fip" });
  assert.strictEqual(store.state.ui.stationHotkeys["3"], "fip");
});

test("повторное назначение цифры перезаписывает слот и возвращает прежнего владельца", () => {
  store.resetAll();
  store.setStationHotkey("5", "fip");
  const previous = store.setStationHotkey("5", "groove-salad");
  assert.strictEqual(previous, "fip", "перед перезаписью вернулся прежний id");
  assert.deepStrictEqual(store.getStationHotkeys(), { "5": "groove-salad" });
});

test("станция занимает только одну цифру: новая цифра освобождает прежнюю", () => {
  store.resetAll();
  store.setStationHotkey("2", "fip");
  store.setStationHotkey("7", "fip");
  assert.deepStrictEqual(store.getStationHotkeys(), { "7": "fip" }, "слот 2 освобождён");
});

test("stationId === null освобождает слот", () => {
  store.resetAll();
  store.setStationHotkey("1", "fip");
  const previous = store.setStationHotkey("1", null);
  assert.strictEqual(previous, "fip");
  assert.deepStrictEqual(store.getStationHotkeys(), {});
});

test("неизвестная станция и некорректная цифра отклоняются", () => {
  store.resetAll();
  assert.strictEqual(store.setStationHotkey("1", "no-such-station"), null);
  assert.deepStrictEqual(store.getStationHotkeys(), {});
  assert.strictEqual(store.setStationHotkey("0", "fip"), null);
  assert.strictEqual(store.setStationHotkey("10", "fip"), null);
  assert.strictEqual(store.setStationHotkey("x", "fip"), null);
  assert.deepStrictEqual(store.getStationHotkeys(), {});
});

test("удаление станции освобождает её слот", () => {
  store.resetAll();
  store.setStationHotkey("4", "fip");
  store.setStationHotkey("9", "groove-salad");
  store.removeStation("fip");
  assert.deepStrictEqual(store.getStationHotkeys(), { "9": "groove-salad" });
});

test("изменение состояния публикует событие ui", () => {
  store.resetAll();
  let fired = 0;
  const off = store.on("ui", () => { fired += 1; });
  store.setStationHotkey("6", "fip");
  store.setStationHotkey("6", null);
  off();
  assert.strictEqual(fired, 2, "событие ui пришло на назначение и на освобождение");
});

test("снимок сериализует stationHotkeys и восстанавливает их (reload)", () => {
  store.resetAll();
  store.setStationHotkey("1", "fip");
  store.setStationHotkey("2", "groove-salad");

  const snapshot = store.serialize();
  assert.deepStrictEqual(snapshot.ui.stationHotkeys, { "1": "fip", "2": "groove-salad" });

  // Перезагрузка: снимок применяется через hydrate, как это делает
  // store.init() после чтения localStorage.
  store.resetAll();
  assert.deepStrictEqual(store.getStationHotkeys(), {}, "сброс очистил карту");

  const result = store.hydrate(JSON.parse(JSON.stringify(snapshot)));
  assert.ok(result);
  assert.deepStrictEqual(store.getStationHotkeys(), { "1": "fip", "2": "groove-salad" });
});

test("hydrate отбрасывает неизвестные id и мусорные ключи", () => {
  store.resetAll();
  const snapshot = store.serialize();
  snapshot.ui.stationHotkeys = {
    "1": "fip",
    "2": "ghost-station",
    "3": 42,
    "0": "groove-salad",
    "10": "groove-salad",
    bogus: "fip",
  };

  store.hydrate(snapshot);
  assert.deepStrictEqual(store.getStationHotkeys(), { "1": "fip" });
});

test("hydrate оставляет первой цифру, если станция указана в двух слотах", () => {
  store.resetAll();
  const snapshot = store.serialize();
  snapshot.ui.stationHotkeys = { "2": "fip", "5": "fip" };

  store.hydrate(snapshot);
  assert.deepStrictEqual(store.getStationHotkeys(), { "2": "fip" });
});

test("старый снимок без stationHotkeys даёт пустую карту", () => {
  store.resetAll();
  const snapshot = store.serialize();
  delete snapshot.ui.stationHotkeys;

  store.hydrate(snapshot);
  assert.deepStrictEqual(store.getStationHotkeys(), {});
});

test("порядок списка не влияет на назначения (привязка по stationId)", () => {
  store.resetAll();
  store.setStationHotkey("1", "fip");
  store.setStationHotkey("2", "groove-salad");

  // Перестановка внутри избранного и групп не меняет карту.
  store.toggleFavorite("fip");
  store.toggleFavorite("groove-salad");
  store.moveFavorite("fip", "groove-salad", "after");
  assert.deepStrictEqual(store.getStationHotkeys(), { "1": "fip", "2": "groove-salad" });

  const group = store.addGroup({ name: "Группа F15", stationIds: ["fip", "groove-salad"] }).group;
  store.moveGroupStation(group.id, "groove-salad", "fip", "before");
  assert.deepStrictEqual(store.getStationHotkeys(), { "1": "fip", "2": "groove-salad" });
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
