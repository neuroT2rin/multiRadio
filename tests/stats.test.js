/**
 * tests/stats.test.js — статистика прослушивания без браузера.
 * Запуск: node tests/stats.test.js
 *
 * Проверяется главное правило производительного режима: счётчики
 * замораживаются и после выхода продолжают расти с текущего момента,
 * а не догоняют время, проведённое в режиме. А также то, что ожидание
 * потока (buffering) не считается прослушиванием.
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

const windowListeners = {};
const documentListeners = {};

global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};
global.addEventListener = function (type, handler) {
  (windowListeners[type] = windowListeners[type] || []).push(handler);
};
global.document = {
  visibilityState: "visible",
  addEventListener: function (type, handler) {
    (documentListeners[type] = documentListeners[type] || []).push(handler);
  },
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

/* Управляемое время: статистика считает секунды по Date.now(). */
let fakeNow = 1000000;
const realNow = Date.now;
Date.now = function () { return fakeNow; };

try {
  MR.stats.init();

  test("воспроизведение копит секунды и сбрасывается", () => {
    MR.stats.reset();
    fakeNow = 1000000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 10000;
    store.setPlayback({ status: "paused", isPlaying: false });

    const summary = MR.stats.getSummary();
    near(summary.totalSeconds, 10, "всего секунд");
    assert.strictEqual(summary.stations[0].id, "fip");
    near(summary.stations[0].seconds, 10, "секунды FIP");
    assert.ok(summary.genres[0].name.length > 0, "жанр учтён");
  });

  test("производительный режим замораживает счётчики", () => {
    MR.stats.reset();
    fakeNow = 2000000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 5000;
    store.setPerfMode(true);

    const frozen = MR.stats.getSummary().totalSeconds;
    near(frozen, 5, "зафиксировано при входе в режим");

    fakeNow += 60000;
    // Событие воспроизведения внутри режима не должно запускать отсчёт.
    store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
    near(MR.stats.getSummary().totalSeconds, frozen, "счётчик во время режима");

    store.setPerfMode(false);
    fakeNow += 4000;
    store.setPlayback({ status: "paused", isPlaying: false });

    near(MR.stats.getSummary().totalSeconds, frozen + 4, "после выхода из режима");
  });

  test("пауза и повторное продолжение не теряют и не дублируют время", () => {
    MR.stats.reset();
    fakeNow = 3000000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 3000;
    store.setPlayback({ status: "paused", isPlaying: false });
    fakeNow += 30000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 2000;
    store.setPlayback({ status: "paused", isPlaying: false });

    near(MR.stats.getSummary().totalSeconds, 5, "суммарное время");
  });

  test("сброс во время воспроизведения продолжает отсчёт с нуля", () => {
    MR.stats.reset();
    fakeNow = 4000000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 7000;
    MR.stats.reset();
    fakeNow += 4000;
    store.setPlayback({ status: "paused", isPlaying: false });
    near(MR.stats.getSummary().totalSeconds, 4, "время после сброса");
  });

  test("экспорт JSON содержит полные stations, lastAt, genres и totalSeconds", () => {
    MR.stats.reset();
    fakeNow = 4500000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 12000;
    const fipLastAt = fakeNow;
    store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
    fakeNow += 8000;
    const dfmLastAt = fakeNow;
    store.setPlayback({ status: "paused", isPlaying: false });

    assert.strictEqual(typeof MR.stats.exportJson, "function");
    assert.strictEqual(typeof MR.stats.exportCsv, "function");

    const exportedAt = "2026-01-02T03:04:05.000Z";
    const parsed = JSON.parse(MR.stats.toJson(exportedAt));
    assert.strictEqual(parsed.version, 1);
    assert.strictEqual(parsed.exportedAt, exportedAt);
    near(parsed.totalSeconds, 20, "всего секунд в экспорте");

    assert.ok(parsed.stations.fip, "FIP есть в экспорте");
    near(parsed.stations.fip.seconds, 12, "секунды FIP");
    assert.strictEqual(parsed.stations.fip.lastAt, fipLastAt);
    assert.strictEqual(parsed.stations.fip.name, "FIP");
    assert.strictEqual(parsed.stations.fip.genre, "Jazz / World");
    assert.ok(parsed.stations.fip.emoji.length > 0, "эмодзи из стора");

    assert.ok(parsed.stations.dfm, "DFM есть в экспорте");
    near(parsed.stations.dfm.seconds, 8, "секунды DFM");
    assert.strictEqual(parsed.stations.dfm.lastAt, dfmLastAt);

    near(parsed.genres["Jazz"], 12, "жанр Jazz");
    near(parsed.genres["Dance"], 8, "жанр Dance");

    // Статистика по-прежнему не входит в общий экспорт настроек.
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(MR.store.exportData(), "stats"),
      false,
      "stats вне store.exportData()"
    );
  });

  test("экспорт пустой статистики даёт валидные JSON и CSV с заголовком", () => {
    MR.stats.reset();

    const parsed = JSON.parse(MR.stats.toJson());
    assert.strictEqual(parsed.totalSeconds, 0);
    assert.deepStrictEqual(parsed.stations, {});
    assert.deepStrictEqual(parsed.genres, {});
    assert.strictEqual(typeof parsed.exportedAt, "string");
    assert.ok(!Number.isNaN(Date.parse(parsed.exportedAt)), "время экспорта ISO");

    const csv = MR.stats.toCsv();
    assert.strictEqual(csv, "id,name,genre,seconds,lastAt\n");
  });

  test("экспорт CSV экранирует кавычки, запятые и переводы строк", () => {
    MR.stats.reset();
    fakeNow = 7000000;
    const escapedName = 'A "B", C\nD';
    const escapedGenre = 'Rock, "Roll"\nLive';
    const added = store.addStation({
      name: escapedName,
      genre: escapedGenre,
      emoji: "🎸",
      sources: [{ url: "https://example.com/escape-test.mp3", bitrate: 128 }],
    });
    assert.strictEqual(added.ok, true, "тестовая станция добавлена");
    const id = added.station.id;

    store.setPlayback({ status: "playing", stationId: id, isPlaying: true });
    fakeNow += 6000;
    store.setPlayback({ status: "paused", isPlaying: false });

    const csv = MR.stats.toCsv();
    assert.ok(csv.startsWith("id,name,genre,seconds,lastAt\n"), "заголовок CSV");
    const expectedRow = [
      id,
      '"A ""B"", C\nD"',
      '"Rock, ""Roll""\nLive"',
      "6",
      String(fakeNow),
    ].join(",");
    assert.ok(csv.indexOf(expectedRow) !== -1, "строка станции с экранированием");
    assert.ok(csv.indexOf("__total__") !== -1, "итог в CSV");
    assert.ok(csv.indexOf("genre:") !== -1, "жанры в CSV");

    store.removeStation(id);
  });

  test("удалённая станция вычищается из статистики и не всплывает после возврата", () => {
    MR.stats.reset();
    fakeNow = 5000000;
    store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
    fakeNow += 5000;
    store.setPlayback({ status: "paused", isPlaying: false });
    near(MR.stats.getSummary().totalSeconds, 5);
    assert.ok(MR.stats.getSummary().stations.some((item) => item.id === "dfm"));

    store.removeStation("dfm");
    assert.strictEqual(MR.stats.getSummary().stationsTracked, 0, "запись удалена");

    const readded = store.addStation({
      name: "DFM",
      genre: "Pop",
      emoji: "📻",
      sources: [{ url: "https://example.com/dfm-new.mp3", bitrate: 128 }],
    });
    assert.strictEqual(readded.ok, true);
    assert.strictEqual(readded.station.id, "dfm");
    assert.strictEqual(MR.stats.getSummary().stationsTracked, 0, "старые секунды не вернулись");
  });

  test("буферизация потока не считается прослушиванием", () => {
    MR.stats.reset();
    fakeNow = 3500000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 10000;
    // Ждём потока 40 с: isPlaying остаётся истинным, но время не идёт.
    store.setPlayback({ status: "buffering", isPlaying: true });
    fakeNow += 40000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 5000;
    store.setPlayback({ status: "paused", isPlaying: false });

    const summary = MR.stats.getSummary();
    near(summary.totalSeconds, 15, "всего секунд без буферизации");
    assert.strictEqual(summary.stations.length, 1, "одна станция в сводке");
    assert.strictEqual(summary.stations[0].id, "fip");
    near(summary.stations[0].seconds, 15, "секунды FIP без буферизации");
    assert.strictEqual(summary.genres.length, 1, "жанр учтён один раз");
    near(summary.genres[0].seconds, 15, "секунды жанра без буферизации");

    // Экспорт показывает те же 15 с.
    const parsed = JSON.parse(MR.stats.toJson());
    near(parsed.totalSeconds, 15, "всего секунд в экспорте");
    near(parsed.stations.fip.seconds, 15, "секунды FIP в экспорте");
    near(parsed.genres["Jazz"], 15, "жанр Jazz в экспорте");
  });

  test("скрытая вкладка с эфиром продолжает копить секунды", () => {
    MR.stats.reset();
    fakeNow = 3600000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    // Уход на скрытую вкладку: фиксация без остановки отсчёта.
    document.visibilityState = "hidden";
    documentListeners["visibilitychange"].forEach((handler) => handler());
    fakeNow += 8000;
    document.visibilityState = "visible";
    documentListeners["visibilitychange"].forEach((handler) => handler());
    store.setPlayback({ status: "paused", isPlaying: false });

    near(MR.stats.getSummary().totalSeconds, 8, "скрытая вкладка считается");
    document.visibilityState = "visible";
  });

  test("dispose снимает подписки: после него время не копится", () => {
    MR.stats.reset();
    MR.stats.init();
    MR.stats.dispose();
    const before = MR.stats.getSummary().totalSeconds;
    fakeNow = 6000000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 5000;
    store.setPlayback({ status: "paused", isPlaying: false });
    near(MR.stats.getSummary().totalSeconds, before, "без подписок");
  });

  /* --- D8: возврат статистики при отмене удаления станции --- */

  test("D8: «Вернуть» возвращает счётчики станции, общее время и жанр не удвоены", () => {
    // Предыдущий тест снял подписки dispose() — возвращаем сервис.
    MR.stats.init();
    MR.stats.reset();
    fakeNow = 8000000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 90000; // 90 с прослушивания
    store.setPlayback({ status: "paused", isPlaying: false });

    const before = MR.stats.getSummary();
    near(before.totalSeconds, 90, "до удаления: 90 с");
    assert.ok(before.stations.some((item) => item.id === "fip"), "FIP в сводке");

    // Снимок + удаление: pruneDeleted по событию stations убирает счётчик.
    const snapshot = store.createStationSnapshot("fip");
    assert.ok(store.removeStation("fip"), "станция удалена");
    const during = MR.stats.getSummary();
    assert.strictEqual(during.stationsTracked, 0, "счётчик станции скрыт");
    near(during.totalSeconds, 90, "общее время при удалении не вычитается");

    // Кнопка «Вернуть»: восстановление станции и среза счётчиков.
    const restored = store.restoreStation(snapshot);
    assert.strictEqual(restored.ok, true, JSON.stringify(restored.errors));
    assert.strictEqual(MR.stats.restoreDeleted("fip"), true, "срез возвращён");

    const after = MR.stats.getSummary();
    near(after.totalSeconds, 90, "общее время не удвоено");
    assert.strictEqual(after.stationsTracked, 1, "одна станция");
    near(after.stations[0].seconds, 90, "у станции снова 90 с");
    near(after.genres[0].seconds, 90, "жанр не удвоен");
    assert.strictEqual(after.genres.length, 1, "жанр один");
  });

  test("D8: после сброса статистики «Вернуть» не воскресает старые цифры", () => {
    MR.stats.reset();
    fakeNow = 8100000;
    store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
    fakeNow += 30000;
    store.setPlayback({ status: "paused", isPlaying: false });

    const snapshot = store.createStationSnapshot("dfm");
    assert.ok(store.removeStation("dfm"), "станция удалена");
    assert.strictEqual(MR.stats.canRestoreDeleted("dfm"), true, "срез сделан при удалении");

    // Сброс до отмены: срезы стираются вместе со статистикой.
    MR.stats.reset();
    assert.strictEqual(MR.stats.canRestoreDeleted("dfm"), false, "срез сброшен");

    const restored = store.restoreStation(snapshot);
    assert.strictEqual(restored.ok, true, "станция вернулась");
    assert.strictEqual(MR.stats.restoreDeleted("dfm"), false, "воскрешать нечего");

    const summary = MR.stats.getSummary();
    assert.strictEqual(summary.stationsTracked, 0, "счётчики не воскресли");
    near(summary.totalSeconds, 0, "общее время не воскресло");
  });

  test("D8: повторное удаление без возврата и чужой id безопасны", () => {
    MR.stats.reset();
    fakeNow = 8200000;
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    fakeNow += 5000;
    store.setPlayback({ status: "paused", isPlaying: false });

    const snapshot = store.createStationSnapshot("fip");
    assert.ok(store.removeStation("fip"));
    assert.strictEqual(MR.stats.canRestoreDeleted("fip"), true);

    // Неизвестный id и возврат без станции в сторе ничего не меняют.
    assert.strictEqual(MR.stats.restoreDeleted("nope"), false);
    assert.strictEqual(MR.stats.restoreDeleted("fip"), false, "станции нет в сторе");

    assert.strictEqual(store.restoreStation(snapshot).ok, true);
    assert.strictEqual(MR.stats.restoreDeleted("fip"), true, "срез вернулся");
    near(MR.stats.getSummary().stations[0].seconds, 5, "те же 5 с");

    // Повторный вызов для того же id ничего не меняет: срез уже потрачен.
    assert.strictEqual(MR.stats.restoreDeleted("fip"), false, "срез одноразовый");
    near(MR.stats.getSummary().stations[0].seconds, 5, "время не удвоено");

    // Возврат без «Вернуть» (на следующей загрузке) забывает срез.
    MR.stats.forgetDeleted("fip");
    assert.strictEqual(MR.stats.canRestoreDeleted("fip"), false);
  });
} finally {
  Date.now = realNow;
  MR.stats.init();
  MR.stats.dispose();
  store.setPerfMode(false);
}

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
