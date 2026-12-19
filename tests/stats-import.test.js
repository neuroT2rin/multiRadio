/**
 * tests/stats-import.test.js — S4 «Переносимая статистика».
 * Запуск: node tests/stats-import.test.js
 *
 * Проверяется: JSON экспорта несёт дневные итоги (локальная дата → секунды,
 * только реально накопленное); CSV «дата,секунды»; describeImportData —
 * предпросмотр периода; importFromData — замена ТОЛЬКО статистики
 * (повторная загрузка не удваивает время), приём старого экспорта без
 * дневных итогов, устойчивость к неверной дате и неизвестной станции.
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

/* Управляемое время. */
let fakeNow = 10000000;
const realNow = Date.now;
Date.now = function () { return fakeNow; };

/* Прослушивание в заданную локальную дату: commit() пишет день по Date(now). */
function listen(stationId, seconds, atMs) {
  fakeNow = atMs;
  store.setPlayback({ status: "playing", stationId: stationId, isPlaying: true });
  fakeNow += seconds * 1000;
  store.setPlayback({ status: "paused", isPlaying: false });
}

try {
  console.log("\nS4 portable stats");

  test("JSON экспорта содержит days по локальным датам", () => {
    MR.stats.reset();
    // 2026-03-07 (зима→лето не важно: commit берёт локальную дату Date).
    listen("fip", 3600, new Date(2026, 2, 7, 10, 0, 0).getTime());
    listen("dfm", 1800, new Date(2026, 2, 8, 22, 30, 0).getTime());

    const parsed = JSON.parse(MR.stats.toJson());
    near(parsed.totalSeconds, 5400, "всего секунд");
    const dayKeys = Object.keys(parsed.days).sort();
    assert.deepStrictEqual(dayKeys, ["2026-03-07", "2026-03-08"], "ключи-даты YYYY-MM-DD");
    near(parsed.days["2026-03-07"], 3600, "первый день");
    near(parsed.days["2026-03-08"], 1800, "второй день");
    assert.strictEqual(parsed.version, 1, "версия формата не менялась");
  });

  test("внутрисуточная смена дня делит время между двумя датами", () => {
    MR.stats.reset();
    // Играем 3600 с через полночь 2026-03-09 → 2026-03-10.
    listen("fip", 3600, new Date(2026, 2, 9, 23, 30, 0).getTime());

    const parsed = JSON.parse(MR.stats.toJson());
    const dayKeys = Object.keys(parsed.days).sort();
    assert.strictEqual(dayKeys.length, 2, "две даты");
    assert.strictEqual(dayKeys[0], "2026-03-09");
    assert.strictEqual(dayKeys[1], "2026-03-10");
    near(parsed.days["2026-03-09"], 1800, "до полуночи");
    near(parsed.days["2026-03-10"], 1800, "после полуночи");
    near(parsed.totalSeconds, 3600, "общее время не делится на два итога");
  });

  test("CSV «дата,секунды»: заголовок, порядок дат, пустая статистика", () => {
    MR.stats.reset();
    listen("fip", 120, new Date(2026, 5, 1, 8, 0, 0).getTime());
    listen("dfm", 90, new Date(2026, 5, 2, 9, 0, 0).getTime());
    listen("fip", 30, new Date(2026, 5, 1, 20, 0, 0).getTime());

    assert.strictEqual(typeof MR.stats.exportDailyCsv, "function");
    const csv = MR.stats.toDailyCsv();
    const lines = csv.trim().split("\n");
    assert.strictEqual(lines[0], "date,seconds", "заголовок");
    assert.strictEqual(lines.length, 3, "две даты после заголовка");
    assert.strictEqual(lines[1], "2026-06-01,150", "день суммируется");
    assert.strictEqual(lines[2], "2026-06-02,90");

    MR.stats.reset();
    assert.strictEqual(MR.stats.toDailyCsv(), "date,seconds\n", "пустая статистика");
  });

  test("предпросмотр describeImportData: период, дни, суммарное время", () => {
    MR.stats.reset();
    listen("fip", 5400, new Date(2026, 8, 10, 12, 0, 0).getTime());
    listen("dfm", 900, new Date(2026, 8, 12, 13, 0, 0).getTime());
    const file = JSON.parse(MR.stats.toJson());

    const info = MR.stats.describeImportData(file);
    assert.ok(info.ok, "предпросмотр ok");
    assert.strictEqual(info.dayCount, 2, "число дней");
    assert.strictEqual(info.firstDay, "2026-09-10");
    assert.strictEqual(info.lastDay, "2026-09-12");
    near(info.daysSeconds, 6300, "сумма по дням");
    assert.strictEqual(info.stationsCount, 2, "число станций");
    near(info.totalSeconds, 6300, "итог файла");

    assert.strictEqual(MR.stats.describeImportData(null).ok, false);
    assert.strictEqual(MR.stats.describeImportData([]).ok, false);
    assert.strictEqual(MR.stats.describeImportData({}).ok, false, "чужой/пустой JSON");
    assert.strictEqual(
      MR.stats.describeImportData({ stations: [{ id: "x" }] }).ok,
      false,
      "экспорт настроек не спутан со статистикой"
    );
  });

  test("importFromData заменяет ТОЛЬКО статистику; повтор не удваивает время", () => {
    // Состояние до импорта: свои станции, громкость, избранное.
    assert.strictEqual(store.state.volume > 0, true, "громкость до импорта");
    store.toggleFavorite("fip");
    const group = store.addGroup({ name: "Импорт-группа", stationIds: [] }).group;

    const file = {
      version: 1,
      exportedAt: "2026-01-15T10:00:00.000Z",
      totalSeconds: 7200,
      stations: {
        fip: { id: "fip", name: "FIP", genre: "Jazz / World", emoji: "📻", seconds: 7200, lastAt: 1700000000000 },
        ghost: { id: "ghost", name: "Удалённая", genre: "", emoji: "", seconds: 600, lastAt: 1700000000000 },
      },
      genres: { Jazz: 7200 },
      days: { "2026-01-14": 7200, "2026-01-15": 600 },
    };

    const first = MR.stats.importFromData(file);
    assert.deepStrictEqual(first, { ok: true }, "первый импорт");

    let summary = MR.stats.getSummary();
    near(summary.totalSeconds, 7800, "totalSeconds из файла");
    assert.strictEqual(summary.stationsTracked, 1, "ghost (неизвестная станция) не в сводке");
    near(summary.stations[0].seconds, 7200, "секунды FIP");
    near(summary.genres[0].seconds, 7200, "жанр из файла");

    // Замена: станции/настройки не тронуты.
    assert.ok(store.findStation("fip"), "станции на месте");
    assert.strictEqual(store.state.favorites.has("fip"), true, "избранное на месте");
    assert.ok(store.getGroup(group.id), "группы на месте");
    assert.strictEqual(store.state.stations.length, 8, "коллекция не менялась");

    // Повторная загрузка того же файла — снова замена, не сложение.
    const second = MR.stats.importFromData(file);
    assert.strictEqual(second.ok, true, "повторный импорт");
    summary = MR.stats.getSummary();
    near(summary.totalSeconds, 7800, "время не удвоено при повторе");
    near(summary.stations[0].seconds, 7200, "секунды FIP не удвоены");

    // Файл записан в localStorage как есть (формат ключа прежний).
    const stored = JSON.parse(storageMap.get(MR.config.statsKey));
    near(stored.totalSeconds, 7800, "localStorage после импорта");
    near(stored.days["2026-01-14"], 7200, "день из файла в localStorage");
  });

  test("старый экспорт без days принимается; days не выдумываются", () => {
    const oldExport = {
      version: 1,
      exportedAt: "2025-11-02T09:00:00.000Z",
      totalSeconds: 3600,
      stations: {
        fip: { id: "fip", name: "FIP", genre: "Jazz / World", emoji: "📻", seconds: 3600, lastAt: 1600000000000 },
      },
      genres: { Jazz: 3600 },
    };

    const info = MR.stats.describeImportData(oldExport);
    assert.strictEqual(info.ok, true, "старый файл понятен");
    assert.strictEqual(info.dayCount, 0, "дневных итогов нет");
    assert.strictEqual(info.firstDay, null);

    assert.strictEqual(MR.stats.importFromData(oldExport).ok, true);
    const summary = MR.stats.getSummary();
    near(summary.totalSeconds, 3600, "общее время из старого файла");
    near(summary.stations[0].seconds, 3600, "секунды станции");
    const parsed = JSON.parse(MR.stats.toJson());
    assert.deepStrictEqual(parsed.days, {}, "старые счётчики не распределяются по дням");
  });

  test("неверная дата и кривые числа не роняют импорт", () => {
    const messy = {
      version: 1,
      exportedAt: "2026-02-01T00:00:00.000Z",
      totalSeconds: 300,
      stations: {
        fip: { id: "fip", name: "FIP", seconds: 300, lastAt: 1600000000000 },
        broken: { id: "broken", seconds: "много", lastAt: "вчера" },
        negative: { id: "negative", seconds: -50 },
      },
      genres: { Jazz: 300, Плохой: null },
      days: {
        "2026-02-01": 300,
        "01.02.2026": 999,
        "не дата": 5,
        "2026-13-45": 7,
        "2026-02-02": -1,
      },
    };

    assert.strictEqual(MR.stats.importFromData(messy).ok, true, "импорт не падает");
    const parsed = JSON.parse(MR.stats.toJson());
    near(parsed.totalSeconds, 300, "итог из файла");
    assert.deepStrictEqual(Object.keys(parsed.days), ["2026-02-01"], "только валидные даты");
    near(parsed.days["2026-02-01"], 300, "секунды дня");
    assert.strictEqual(parsed.stations.fip.seconds, 300, "валидная станция");
    assert.strictEqual(parsed.stations.broken, undefined, "кривая станция отброшена");
    assert.strictEqual(parsed.stations.negative, undefined, "отрицательная отброшена");
    assert.deepStrictEqual(parsed.genres, { Jazz: 300 }, "жанры без мусора");
  });

  test("импорт во время игры продолжает отсчёт с нуля, perfMode запрещает импорт", () => {
    // Играющий эфир на момент импорта: отсчёт перезапускается без удвоения.
    listen("fip", 60000, new Date(2026, 3, 1, 10, 0, 0).getTime());
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    const importResult = MR.stats.importFromData({
      totalSeconds: 100,
      stations: { dfm: { seconds: 100, lastAt: 0 } },
      genres: {},
      days: { "2026-04-01": 100 },
    });
    assert.strictEqual(importResult.ok, true);
    fakeNow += 5000;
    store.setPlayback({ status: "paused", isPlaying: false });
    near(MR.stats.getSummary().totalSeconds, 105, "100 из файла + 5 с игры");
    const byId = {};
    MR.stats.getSummary().stations.forEach((item) => { byId[item.id] = item.seconds; });
    near(byId.dfm, 100, "dfm из файла не потерялся");
    near(byId.fip, 5, "текущий отрезок с нуля (не 65 с)");

    store.setPerfMode(true);
    const blocked = MR.stats.importFromData({
      totalSeconds: 1,
      stations: {},
      genres: {},
      days: {},
    });
    assert.deepStrictEqual(blocked, { ok: false, reason: "perf-mode" }, "импорт заблокирован");
    store.setPerfMode(false);
  });

  test("экспорт → импорт round-trip восстанавливает те же цифры", () => {
    MR.stats.reset();
    listen("fip", 2400, new Date(2026, 0, 5, 9, 0, 0).getTime());
    listen("dfm", 600, new Date(2026, 0, 6, 21, 0, 0).getTime());
    const snapshot = JSON.parse(MR.stats.toJson());

    MR.stats.reset();
    assert.strictEqual(MR.stats.importFromData(snapshot).ok, true);

    const restored = JSON.parse(MR.stats.toJson());
    near(restored.totalSeconds, snapshot.totalSeconds, "итог round-trip");
    assert.deepStrictEqual(restored.days, snapshot.days, "дни round-trip");
    near(restored.stations.fip.seconds, 2400, "FIP round-trip");
    near(restored.stations.dfm.seconds, 600, "DFM round-trip");
    assert.deepStrictEqual(restored.genres, snapshot.genres, "жанры round-trip");
  });
} finally {
  Date.now = realNow;
  store.setPerfMode(false);
  MR.stats.dispose();
}

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
