/**
 * tests/autocheck.test.js — автопроверка станций без браузера.
 * Запуск: node tests/autocheck.test.js
 *
 * Проверяется событийная модель: таймера нет, а станция проверяется один раз —
 * пока не изменились её источники. Отметки живут в отдельном ключе хранилища.
 */
"use strict";

const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const HEALTH_FILE = path.join(root, "js/services/health.js");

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

/* Заглушка <audio>: по умолчанию сразу «падает» (поток недоступен).
 * С holdProbes=true проверка «зависает» до releaseProbes() — это нужно,
 * чтобы проверить очередь отложенного прогона. */
const probed = [];
let probeQueue = [];
let holdProbes = false;

function FakeAudio() {
  this.preload = "";
  this.muted = false;
  this.volume = 1;
  this.src = "";
  this.handlers = {};
  this.fired = false;
}

FakeAudio.prototype.addEventListener = function (type, handler) {
  (this.handlers[type] = this.handlers[type] || []).push(handler);
};
FakeAudio.prototype.emit = function (type) {
  (this.handlers[type] || []).slice().forEach((handler) => handler({ type }));
};
FakeAudio.prototype.load = function () {
  if (this.fired) return;
  this.fired = true;
  probed.push(this.src);
  if (!holdProbes) {
    this.emit("error");
    return;
  }
  const audio = this;
  const entry = {
    url: audio.src,
    audio: audio,
    fire: function () { audio.emit("error"); },
  };
  probeQueue.push(entry);
};
FakeAudio.prototype.pause = function () {};
FakeAudio.prototype.removeAttribute = function () {};

function releaseProbes() {
  const queue = probeQueue;
  probeQueue = [];
  queue.forEach((entry) => entry.fire());
}

/** Отпускает все удерживаемые пробы, кроме перечисленных URL (для A5). */
function releaseExcept(keepUrls) {
  const kept = [];
  const rest = [];
  probeQueue.forEach((entry) => {
    if (keepUrls.indexOf(entry.url) === -1) rest.push(entry);
    else kept.push(entry);
  });
  probeQueue = kept;
  rest.forEach((entry) => entry.fire());
}

/** Аудио-элемент удерживаемой пробы URL: тест решает, чем она завершится. */
function heldAudioFor(url) {
  const entry = probeQueue.filter((item) => item.url === url)[0];
  return entry ? entry.audio : null;
}

/**
 * Полный дрен удержанных проб: пул health вмещает 10 источников, после
 * релиза партии стартует следующая — повторяем, пока проб не осталось.
 */
async function drainAllProbes() {
  for (let round = 0; round < 20 && probeQueue.length; round += 1) {
    releaseProbes();
    await drain();
    await drain();
  }
}

global.window = global;
global.localStorage = createStorage();
global.Audio = FakeAudio;

/* Окно и документ: health.js подписывается на online и visibilitychange. */
const windowListeners = {};
const documentListeners = {};

global.addEventListener = function (type, handler) {
  (windowListeners[type] = windowListeners[type] || []).push(handler);
};
global.removeEventListener = function (type, handler) {
  const list = windowListeners[type] || [];
  const index = list.indexOf(handler);
  if (index !== -1) list.splice(index, 1);
};
global.document = {
  visibilityState: "visible",
  addEventListener(type, handler) {
    (documentListeners[type] = documentListeners[type] || []).push(handler);
  },
  removeEventListener(type, handler) {
    const list = documentListeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  },
};

function fireWindow(type) {
  (windowListeners[type] || []).slice().forEach((handler) => handler({ type }));
}
function fireDocument(type) {
  (documentListeners[type] || []).slice().forEach((handler) => handler({ type }));
}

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

/* --- Псевдо-таймеры с виртуальным временем --- */
let fakeTimers = null;

function installFakeTimers() {
  const original = {
    setTimeout: global.setTimeout,
    clearTimeout: global.clearTimeout,
    setInterval: global.setInterval,
    clearInterval: global.clearInterval,
  };
  let now = 0;
  let seq = 0;
  const timeouts = new Map();
  const intervals = [];

  global.setTimeout = function (fn, ms) {
    seq += 1;
    const timer = { id: seq, fn: fn, at: now + (Number(ms) || 0), ms: Number(ms) || 0 };
    timeouts.set(timer.id, timer);
    return timer.id;
  };
  global.clearTimeout = function (id) {
    timeouts.delete(id);
  };
  global.setInterval = function (fn, ms) {
    const timer = { fn: fn, ms: ms, cleared: false };
    intervals.push(timer);
    return timer;
  };
  global.clearInterval = function (timer) {
    if (timer && typeof timer === "object") timer.cleared = true;
  };

  return {
    intervals: intervals,
    get pending() { return timeouts.size; },
    /** Прокручивает виртуальное время на ms и выполняет наступившие таймауты. */
    advance(ms) {
      const target = now + (Number(ms) || 0);
      let guard = 0;
      while (timeouts.size > 0) {
        const next = Array.from(timeouts.values())
          .filter((timer) => timer.at <= target)
          .sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!next) break;
        guard += 1;
        if (guard > 1000) throw new Error("слишком много таймеров за один тик");
        timeouts.delete(next.id);
        now = next.at;
        next.fn();
      }
      now = target;
    },
    restore() {
      global.setTimeout = original.setTimeout;
      global.clearTimeout = original.clearTimeout;
      global.setInterval = original.setInterval;
      global.clearInterval = original.clearInterval;
    },
  };
}

/** Даёт отработать микрозадачам (промисы run/probe). */
function drain() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function tick(ms) {
  if (fakeTimers) fakeTimers.advance(ms);
  await drain();
  await drain();
}

/* --- Загрузка/выгрузка health.js между сценариями --- */
let health = null;

function loadHealth() {
  const resolved = require.resolve(HEALTH_FILE);
  delete require.cache[resolved];
  require(resolved);
  return MR.health;
}

function resetEnvironment(options) {
  const opts = options || {};
  if (health) {
    health.dispose();
    health = null;
  }
  if (fakeTimers) {
    fakeTimers.restore();
    fakeTimers = null;
  }
  reset();
  global.localStorage.removeItem(MR.config.autocheckKey);
  store.setAutoHealthCheck(opts.auto !== false);
  probed.length = 0;
  probeQueue = [];
  holdProbes = Boolean(opts.hold);
  global.document.visibilityState = "visible";
  fakeTimers = installFakeTimers();
}

function bootHealth() {
  health = loadHealth();
  health.init();
  return health;
}

function signature(station) {
  return store.getStationSources(station)
    .map((source) => source.url + "|" + (source.bitrate || 0))
    .join("\n");
}

/** Актуальные отметки для всех текущих станций. */
function marksForAll() {
  const stations = {};
  store.state.stations.forEach((station) => {
    stations[station.id] = { sig: signature(station), at: Date.now() };
  });
  return stations;
}

function writeMarks(stations) {
  global.localStorage.setItem(
    MR.config.autocheckKey,
    JSON.stringify({ v: 1, stations: stations })
  );
}

function readMarks() {
  return JSON.parse(global.localStorage.getItem(MR.config.autocheckKey));
}

function stationById(id) {
  return store.state.stations.filter((station) => station.id === id)[0];
}

function inputFor(station, sources) {
  return { name: station.name, genre: station.genre, emoji: station.emoji, sources: sources };
}

/* --- Мини-раннер --- */
const tests = [];
let passed = 0;
const failures = [];

function test(name, fn) {
  tests.push({ name: name, fn: fn });
}

function reset() {
  store.resetAll();
  return store.state;
}

function readSaved() {
  return JSON.parse(global.localStorage.getItem(MR.config.storageKey));
}

console.log("\nАвтопроверка: настройка");

test("по умолчанию автопроверка включена", () => {
  reset();
  assert.strictEqual(store.state.ui.autoHealthCheck, true);
  assert.strictEqual(store.serialize().ui.autoHealthCheck, true);
});

test("hydrate: отсутствие поля включает автопроверку", () => {
  store.hydrate({ version: 2, ui: { bufferEnabled: false } });
  assert.strictEqual(store.state.ui.autoHealthCheck, true);
});

test("hydrate: false выключает автопроверку", () => {
  store.hydrate({ version: 2, ui: { autoHealthCheck: false } });
  assert.strictEqual(store.state.ui.autoHealthCheck, false);
});

test("hydrate: только явный false выключает автопроверку", () => {
  store.hydrate({ version: 2, ui: { autoHealthCheck: true } });
  assert.strictEqual(store.state.ui.autoHealthCheck, true);

  store.hydrate({ version: 2, ui: { autoHealthCheck: 0 } });
  assert.strictEqual(store.state.ui.autoHealthCheck, true);
});

test("setAutoHealthCheck возвращает фактическое значение", () => {
  reset();
  assert.strictEqual(store.setAutoHealthCheck(false), false);
  assert.strictEqual(store.state.ui.autoHealthCheck, false);
  assert.strictEqual(store.setAutoHealthCheck(true), true);
  assert.strictEqual(store.state.ui.autoHealthCheck, true);
  assert.strictEqual(store.setAutoHealthCheck(0), false);
  assert.strictEqual(store.setAutoHealthCheck("yes"), true);
});

test("setAutoHealthCheck сохраняется и сбрасывается", () => {
  reset();
  let events = 0;
  const off = store.on("ui", function () { events += 1; });

  store.setAutoHealthCheck(false);
  off();
  assert.strictEqual(events, 1);

  store.saveNow();
  assert.strictEqual(readSaved().ui.autoHealthCheck, false);

  store.resetAll();
  assert.strictEqual(store.state.ui.autoHealthCheck, true);
  assert.strictEqual(readSaved().ui.autoHealthCheck, true);
});

console.log("\nАвтопроверка: триггеры без таймера");

test("нет периодического таймера: init не создаёт ни одного интервала", async () => {
  resetEnvironment();
  bootHealth();
  assert.strictEqual(fakeTimers.intervals.length, 0, "setInterval не используется");

  await tick(250);
  assert.ok(probed.length > 0, "стартовая проверка выполняется один раз");
  const afterStart = probed.length;

  await tick(300000); // пять минут виртуального времени
  assert.strictEqual(probed.length, afterStart, "повторных прогонов по таймеру нет");
});

test("станция без отметки попадает в автопроверку", async () => {
  resetEnvironment();
  bootHealth();
  assert.strictEqual(readMarks(), null, "до проверки отметок нет");

  await tick(250);

  const stations = store.state.stations;
  assert.ok(probed.length > 0, "источники проверялись");
  assert.strictEqual(
    Object.keys(store.state.health).length,
    stations.length,
    "здоровье записано для всех станций"
  );

  const marks = readMarks();
  assert.strictEqual(marks.v, 1);
  stations.forEach((station) => {
    assert.ok(marks.stations[station.id], "отметка для " + station.id);
    assert.strictEqual(marks.stations[station.id].sig, signature(station));
  });
});

test("станция с актуальной отметкой не проверяется", async () => {
  resetEnvironment();
  writeMarks(marksForAll());
  bootHealth();

  await tick(250);

  assert.strictEqual(probed.length, 0, "проверять нечего — все отметки свежие");
  assert.strictEqual(Object.keys(store.state.health).length, 0);
  assert.strictEqual(store.state.healthProgress.running, false);
});

test("изменение источников сбрасывает отметку и проверяет только эту станцию", async () => {
  resetEnvironment();
  bootHealth();
  await tick(250);
  assert.ok(probed.length > 0, "стартовая проверка прошла");

  const before = stationById(store.state.stations[0].id);
  assert.ok(readMarks().stations[before.id], "отметка появилась");

  probed.length = 0;
  const newSources = [
    { url: "https://example.com/updated-" + before.id + ".mp3", bitrate: 192 },
    { url: "https://example.com/updated-" + before.id + "-2.mp3", bitrate: 128 },
  ];
  const result = store.updateStation(before.id, inputFor(before, newSources));
  assert.strictEqual(result.ok, true, "станция обновлена");

  await tick(600);

  const after = stationById(before.id);
  assert.deepStrictEqual(probed.slice().sort(), newSources.map((source) => source.url).sort(),
    "проверялись только источники изменённой станции");
  assert.strictEqual(readMarks().stations[after.id].sig, signature(after), "отметка обновлена");
});

test("добавление станции проверяет её даже при выключенном тумблере", async () => {
  resetEnvironment({ auto: false });
  bootHealth();

  await tick(250);
  assert.strictEqual(probed.length, 0, "стартовая проверка выключена");
  assert.strictEqual(store.state.healthProgress.running, false);

  const added = store.addStation({
    name: "Новая волна",
    genre: "test",
    emoji: "🌊",
    sources: [{ url: "https://example.com/new-wave.mp3", bitrate: 128 }],
  });
  assert.strictEqual(added.ok, true, "станция добавлена");

  await tick(600);

  assert.deepStrictEqual(probed, ["https://example.com/new-wave.mp3"],
    "проверена ровно добавленная станция");
  assert.ok(store.state.health[added.station.id], "результат записан в store");
  assert.ok(readMarks().stations[added.station.id], "отметка сохранена в хранилище");
});

test("изменение избранного не запускает проверку", async () => {
  resetEnvironment();
  bootHealth();
  await tick(250);
  probed.length = 0;

  store.toggleFavorite(store.state.stations[0].id);
  await tick(600);

  assert.strictEqual(probed.length, 0, "событие stations без правки источников игнорируется");
});

test("debounce: импорт нескольких станций даёт один прогон", async () => {
  resetEnvironment();
  bootHealth();
  await tick(250);
  probed.length = 0;

  const urls = [
    "https://example.com/imp-1.mp3",
    "https://example.com/imp-2.mp3",
    "https://example.com/imp-3.mp3",
  ];
  urls.forEach((url, index) => {
    store.addStation({
      name: "Импорт " + (index + 1),
      genre: "test",
      emoji: "📦",
      sources: [{ url: url, bitrate: 128 }],
    });
  });

  await tick(300);
  assert.strictEqual(probed.length, 0, "до истечения debounce ничего не запущено");

  await tick(300);
  assert.deepStrictEqual(probed.slice().sort(), urls.slice().sort(), "один прогон на все новые станции");
});

test("возврат на вкладку проверяет только непроверенные", async () => {
  resetEnvironment();
  const marks = marksForAll();
  const onlyId = store.state.stations[0].id;
  delete marks[onlyId];
  writeMarks(marks);
  bootHealth();

  await drain();
  assert.strictEqual(probed.length, 0, "до события ничего не запущено");

  fireDocument("visibilitychange");
  await drain();
  await drain();

  assert.deepStrictEqual(probed.slice().sort(), store.getStationUrls(stationById(onlyId)).sort(),
    "проверена только станция без отметки");
  assert.ok(readMarks().stations[onlyId], "отметка восстановлена");
});

test("восстановление сети проверяет только непроверенные", async () => {
  resetEnvironment();
  const marks = marksForAll();
  const onlyId = store.state.stations[1].id;
  delete marks[onlyId];
  writeMarks(marks);
  bootHealth();
  await drain();

  store.setNetwork({ status: "checking" });
  await drain();
  assert.strictEqual(probed.length, 0, "статус checking не запускает проверку");

  fireWindow("online");
  await drain();
  await drain();

  assert.deepStrictEqual(probed.slice().sort(), store.getStationUrls(stationById(onlyId)).sort());
});

test("тумблер выключен: визибилити и сеть не запускают проверку", async () => {
  resetEnvironment({ auto: false });
  bootHealth();
  await tick(250);

  fireDocument("visibilitychange");
  fireWindow("online");
  await drain();
  await drain();

  assert.strictEqual(probed.length, 0, "фоновые триггеры уважают тумблер");
});

test("событие о новой станции во время прогона проверяет её после завершения", async () => {
  resetEnvironment({ hold: true });
  bootHealth();
  await tick(250);
  assert.strictEqual(health.isRunning, true, "стартовая проверка идёт");

  const added = store.addStation({
    name: "Поздняя",
    genre: "test",
    emoji: "⏰",
    sources: [{ url: "https://example.com/late.mp3", bitrate: 128 }],
  });
  assert.strictEqual(added.ok, true);

  await tick(600);
  assert.strictEqual(health.isRunning, true, "первый прогон ещё не завершён");

  holdProbes = false;
  releaseProbes();
  await drain();
  await drain();
  await drain();

  assert.strictEqual(health.isRunning, false, "оба прогона завершены");
  assert.ok(probed.indexOf("https://example.com/late.mp3") !== -1,
    "новая станция проверена отложенным прогоном");
  assert.ok(store.state.health[added.station.id], "результат записан");
});

test("ручная проверка ставит отметки и не блокирует автопроверку новых станций", async () => {
  resetEnvironment({ auto: false });
  bootHealth();
  await tick(250);
  assert.strictEqual(readMarks(), null);

  await health.run({ manual: true });
  await drain();

  const marks = readMarks();
  assert.ok(marks, "ручная проверка сохраняет отметки");
  assert.strictEqual(Object.keys(marks.stations).length, store.state.stations.length);

  probed.length = 0;
  const added = store.addStation({
    name: "После ручной",
    genre: "test",
    emoji: "🎯",
    sources: [{ url: "https://example.com/after-manual.mp3", bitrate: 96 }],
  });
  await tick(600);

  assert.deepStrictEqual(probed, ["https://example.com/after-manual.mp3"]);
  assert.ok(store.state.health[added.station.id]);
});

test("отметки удалённых станций вычищаются при загрузке", async () => {
  resetEnvironment();
  const marks = marksForAll();
  const onlyId = store.state.stations[0].id;
  delete marks[onlyId]; // чтобы прогон состоялся и переписал хранилище
  marks["deleted-station"] = { sig: "https://example.com/gone.mp3|128", at: Date.now() };
  writeMarks(marks);
  bootHealth();
  await tick(250);

  const saved = readMarks();
  assert.strictEqual(saved.stations["deleted-station"], undefined, "запись удалённой станции убрана");
  assert.strictEqual(Object.keys(saved.stations).length, store.state.stations.length);
});

test("run({stationIds}) ограничивает проверку списком", async () => {
  resetEnvironment({ auto: false });
  bootHealth();
  await tick(250);
  probed.length = 0;

  const station = store.state.stations[2];
  const result = await health.run({ stationIds: [station.id] });
  await drain();

  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(probed.slice().sort(), store.getStationUrls(station).sort());
  assert.strictEqual(Object.keys(store.state.health).length, 1, "остальные станции не тронуты");
});

/* --- A5: результат проверки старого URL не показывается --- */

test("A5: замена URL во время пробы — старый ответ не меняет «Только рабочие», новый URL проверяется", async () => {
  resetEnvironment({ hold: true });
  bootHealth();

  const station = store.state.stations[0];
  const oldUrl = store.getStationUrls(station)[0];
  const newUrl = "https://example.com/a5-replaced.mp3";

  // Стартовая автопроверка пошла: старый URL удерживается «в воздухе».
  await tick(250);
  assert.strictEqual(health.isRunning, true, "проба старого URL идёт");
  assert.ok(probed.indexOf(oldUrl) !== -1, "старый URL в работе");

  // Пользователь заменяет источник станции во время пробы.
  const newSources = [{ url: newUrl, bitrate: 128 }];
  const updated = store.updateStation(station.id, inputFor(station, newSources));
  assert.strictEqual(updated.ok, true, "URL заменён во время пробы");

  // Фильтр «Только рабочие» пока ничего не показывает: ответа нет.
  store.setFilters({ workingOnly: true });
  assert.deepStrictEqual(
    store.getVisibleStations().map((item) => item.id),
    [],
    "без результата проверки список пуст"
  );

  // Дрен старого прогона: старая проба завершается успехом первой.
  const oldAudio = heldAudioFor(oldUrl);
  assert.ok(oldAudio, "старая проба удерживается");
  oldAudio.emit("loadedmetadata");
  await drainAllProbes();
  await drain();

  assert.strictEqual(store.state.health[station.id], undefined,
    "устаревший ответ не записан в health");
  assert.deepStrictEqual(store.getVisibleStations().map((item) => item.id), [],
    "старый ответ не попал в «Только рабочие»");

  // Отметки не сохранены: прогон не завершён (или запись устаревшая).
  const marksAfterOld = readMarks();
  assert.strictEqual(
    marksAfterOld && marksAfterOld.stations[station.id], undefined,
    "станция с заменённым URL не отмечена проверенной"
  );

  // Новый URL проверяется отложенным прогоном после debounce.
  await tick(600);
  assert.ok(probed.indexOf(newUrl) !== -1, "новый URL проверен");
  assert.strictEqual(health.isRunning, true, "новая проба ещё удерживается");

  // Новый URL отвечает — прогресс завершается, результат записан.
  heldAudioFor(newUrl).emit("loadedmetadata");
  await drainAllProbes();
  await drain();
  await drain();

  assert.strictEqual(health.isRunning, false, "прогон завершён");
  const healthEntry = store.state.health[station.id];
  assert.ok(healthEntry, "результат новой пробы записан");
  assert.strictEqual(healthEntry.sources[0].ok, true, "новый URL жив");
  assert.deepStrictEqual(store.getVisibleStations().map((item) => item.id), [station.id],
    "«Только рабочие» показывает станцию по результату нового URL");
  assert.strictEqual(readMarks().stations[station.id].sig, signature(stationById(station.id)),
    "отметка поставлена по актуальной подписи");
});

test("A5: правка во время прогона не мешает завершению остальных станций", async () => {
  resetEnvironment({ hold: true });
  bootHealth();

  await tick(250);
  assert.strictEqual(health.isRunning, true);

  const edited = store.state.stations[0];
  const untouched = store.state.stations[1];
  const newUrl = "https://example.com/a5-only-" + edited.id + ".mp3";
  store.updateStation(edited.id, inputFor(edited, [{ url: newUrl, bitrate: 128 }]));

  // Debounce правки: прогон по новой станции запланирован на время прогона.
  await tick(600);

  // Дрен старого прогона, кроме нового URL: правленая станция не получает
  // устаревший результат, остальные — получают.
  releaseExcept([newUrl]);
  await drain();
  await drain();
  await drain();

  assert.ok(store.state.health[untouched.id], "нетронутая станция получила результат");
  assert.strictEqual(store.state.health[edited.id], undefined,
    "правленная станция осталась без устаревшего результата");
  assert.strictEqual(health.isRunning, true, "отложенный прогон проверяет новый URL");

  // Отложенный прогон завершается: новый URL даёт валидный результат.
  await drainAllProbes();
  await drain();
  await drain();

  assert.strictEqual(health.isRunning, false, "прогон завершается без зависаний");
  const editedHealth = store.state.health[edited.id];
  assert.ok(editedHealth, "новый URL проверен отложенным прогоном");
  assert.strictEqual(editedHealth.sources.length, 1, "результат ровно по новому источнику");
  assert.strictEqual(readMarks().stations[edited.id].sig, signature(stationById(edited.id)),
    "отметка по актуальной подписи");
  assert.strictEqual(store.state.healthProgress.running, false, "прогресс закрыт");
});

/* --- Запуск --- */
(async function runAll() {
  for (const item of tests) {
    try {
      await item.fn();
      passed += 1;
      console.log("  ✓ " + item.name);
    } catch (error) {
      failures.push({ name: item.name, error: error });
      console.log("  ✗ " + item.name + " — " + error.message);
    }
  }

  if (health) health.dispose();
  if (fakeTimers) fakeTimers.restore();

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");

  if (failures.length > 0) {
    failures.forEach((failure) => {
      console.error("\n" + failure.name);
      console.error(failure.error.stack);
    });
    process.exit(1);
  }
})();
