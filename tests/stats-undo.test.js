/**
 * tests/stats-undo.test.js — D8 «Возвращать статистику при отмене удаления».
 * Запуск: node tests/stats-undo.test.js
 *
 * Отдельное хранилище (не shared-стейт других тестов) проверяет полный
 * сценарий приёмки: 90 с прослушивания → удаление → «Вернуть» → у станции
 * снова 90 с, общее время и жанр не удвоены; экспорт после возврата
 * показывает те же цифры (то, что увидит reload по ключу
 * multiradio:stats:v1).
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Изолированное localStorage и минимальный document/window --- */
const storageMap = new Map();
global.window = global;
global.localStorage = {
  getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
  setItem: (key, value) => { storageMap.set(key, String(value)); },
  removeItem: (key) => { storageMap.delete(key); },
  clear: () => storageMap.clear(),
};
global.Audio = function () {};
global.addEventListener = function () {};
global.document = {
  visibilityState: "visible",
  addEventListener: function () {},
};

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/services/stats.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();
MR.stats.init();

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

function near(actual, expected, message) {
  assert.ok(
    Math.abs(actual - expected) < 0.01,
    (message || "значение") + ": ожидалось " + expected + ", получено " + actual
  );
}

/* Управляемое время: Date.now подменяется, как в tests/stats.test.js. */
let fakeNow = 9000000;
const realNow = Date.now;
Date.now = function () { return fakeNow; };

try {
  console.log("\nD8 stats undo");

  test("90 с → удалить → «Вернуть» → 90 с на месте, ничего не удвоено", () => {
    MR.stats.reset();
    fakeNow = 9100000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 90000;
    store.setPlayback({ status: "paused", isPlaying: false });

    let summary = MR.stats.getSummary();
    near(summary.totalSeconds, 90, "до удаления");
    assert.strictEqual(summary.stations[0].id, "fip");
    near(summary.stations[0].seconds, 90, "секунды FIP до удаления");
    assert.strictEqual(summary.genres.length, 1);
    near(summary.genres[0].seconds, 90, "жанр до удаления");

    const snapshot = store.createStationSnapshot("fip");
    assert.ok(store.removeStation("fip"), "станция удалена");
    summary = MR.stats.getSummary();
    assert.strictEqual(summary.stationsTracked, 0, "после удаления счётчика нет");
    near(summary.totalSeconds, 90, "общее время при удалении не изменилось");

    // «Вернуть» в тосте: restoreStation + срез счётчиков stats.
    assert.strictEqual(store.restoreStation(snapshot).ok, true);
    assert.strictEqual(MR.stats.restoreDeleted("fip"), true, "срез возвращён");

    summary = MR.stats.getSummary();
    near(summary.totalSeconds, 90, "общее время не удвоено");
    assert.strictEqual(summary.stationsTracked, 1);
    assert.strictEqual(summary.stations[0].id, "fip");
    near(summary.stations[0].seconds, 90, "у станции снова 90 с");
    near(summary.genres[0].seconds, 90, "жанр не удвоен");
    assert.strictEqual(summary.genres.length, 1, "жанр один");

    // Экспорт (то, что видит reload по ключу multiradio:stats:v1).
    const parsed = JSON.parse(MR.stats.toJson());
    near(parsed.totalSeconds, 90, "всего секунд в JSON после возврата");
    near(parsed.stations.fip.seconds, 90, "секунды FIP в JSON после возврата");
    near(parsed.genres.Jazz, 90, "жанр Jazz в JSON после возврата");
    const stored = JSON.parse(storageMap.get(MR.config.statsKey));
    near(stored.stations.fip.seconds, 90, "секунды FIP в localStorage");
    near(stored.totalSeconds, 90, "totalSeconds в localStorage");
    Object.keys(stored.days).forEach((key) => {
      near(stored.days[key], 90, "день " + key + " не удвоен");
    });
  });

  test("сброс до отмены: «Вернуть» не воскресает старые цифры", () => {
    MR.stats.reset();
    fakeNow = 9200000;
    store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
    fakeNow += 45000;
    store.setPlayback({ status: "paused", isPlaying: false });

    const snapshot = store.createStationSnapshot("dfm");
    assert.ok(store.removeStation("dfm"));
    assert.strictEqual(MR.stats.canRestoreDeleted("dfm"), true, "срез при удалении");

    MR.stats.reset();
    assert.strictEqual(store.restoreStation(snapshot).ok, true, "станция вернулась");
    assert.strictEqual(MR.stats.restoreDeleted("dfm"), false, "среза нет после reset");
    const summary = MR.stats.getSummary();
    assert.strictEqual(summary.stationsTracked, 0, "цифры не воскресли");
    near(summary.totalSeconds, 0, "общее время не воскресло");
  });

  test("срез одноразовый: повторный вызов restoreDeleted ничего не меняет", () => {
    MR.stats.reset();
    fakeNow = 9300000;
    store.setPlayback({ status: "playing", stationId: "groove-salad", isPlaying: true });
    fakeNow += 20000;
    store.setPlayback({ status: "paused", isPlaying: false });

    const snapshot = store.createStationSnapshot("groove-salad");
    assert.ok(store.removeStation("groove-salad"));
    assert.strictEqual(store.restoreStation(snapshot).ok, true);
    assert.strictEqual(MR.stats.restoreDeleted("groove-salad"), true);
    near(MR.stats.getSummary().stations[0].seconds, 20, "20 с вернулись");

    assert.strictEqual(MR.stats.restoreDeleted("groove-salad"), false, "срез потрачен");
    near(MR.stats.getSummary().stations[0].seconds, 20, "второй раз не добавляет");

    // Удаление снова делает новый срез — уже с актуальными цифрами.
    const snapshot2 = store.createStationSnapshot("groove-salad");
    assert.ok(store.removeStation("groove-salad"));
    assert.strictEqual(store.restoreStation(snapshot2).ok, true);
    assert.strictEqual(MR.stats.restoreDeleted("groove-salad"), true, "новый срез");
    near(MR.stats.getSummary().stations[0].seconds, 20, "новый срез с теми же 20 с");
  });

  test("жанр станции меняют — возврат не дублирует старый жанр", () => {
    MR.stats.reset();
    fakeNow = 9400000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 60000;
    store.setPlayback({ status: "paused", isPlaying: false });

    const snapshot = store.createStationSnapshot("fip");
    assert.ok(store.removeStation("fip"));
    // Пока станции нет, её жанр меняют у «другой» станции с тем же именем —
    // в нашем случае просто добавляем новую с жанром «Рок» и тем же потоком
    // нельзя (конфликт URL), поэтому проверяем на переименованной копии.
    const renamed = store.addStation({
      name: "FIP Radio",
      genre: "Рок",
      emoji: "📻",
      sources: [{ url: "https://example.com/fip-renamed.mp3", bitrate: 128 }],
    });
    assert.strictEqual(renamed.ok, true);
    store.removeStation(renamed.station.id);

    assert.strictEqual(store.restoreStation(snapshot).ok, true);
    assert.strictEqual(MR.stats.restoreDeleted("fip"), true);
    const summary = MR.stats.getSummary();
    near(summary.genres[0].seconds, 60, "жанр не удвоен");
    assert.strictEqual(summary.genres.length, 1, "один жанр в сводке");
  });
} finally {
  Date.now = realNow;
  MR.stats.dispose();
}

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
