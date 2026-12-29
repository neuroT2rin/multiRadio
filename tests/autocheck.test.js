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
  probeQueue.push(function () { audio.emit("error"); });
};
FakeAudio.prototype.pause = function () {};
FakeAudio.prototype.removeAttribute = function () {};

function releaseProbes() {
  const queue = probeQueue;
  probeQueue = [];
  queue.forEach((fn) => fn());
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
    now: global.Date.now,
  };
  let now = 0;
  let seq = 0;
  const timeouts = new Map();
  const intervals = [];
  const epoch = original.now();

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
  // Планировщик сверяет сроки повторной проверки по Date.now: держим его
  // в одной системе координат с управляемыми таймерами.
  global.Date.now = function () {
    return epoch + now;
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
      global.Date.now = original.now;
    },
  };
}

/** Даёт отработать микрозадачам (промисы run/probe). */
function drain() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function tick(ms) {
  if (fakeTimers) {
    // Длинные интервалы прокручиваем кусковыми тиками: микрозадачи (завершение
    // проб) должны отрабатывать между кусками, иначе планировщик копит
    // паузы между стартами на всё виртуальное время.
    let remaining = Number(ms) || 0;
    while (remaining > 0) {
      const step = Math.min(remaining, 2000);
      fakeTimers.advance(step);
      remaining -= step;
      await drain();
      await drain();
    }
  }
  await drain();
  await drain();
}

/**
 * Прогоняет фоновый планировщик до тишины: паузы между стартами проб
 * (backgroundPauseMs) и цепочку отложенных прогонов. Планировщик идёт
 * по одной фоновой пробе за раз, поэтому сценарий ждёт несколько тиков.
 */
async function pumpBackground(maxSteps) {
  const limit = maxSteps || 600;
  for (let i = 0; i < limit; i += 1) {
    await tick(400);
    if (isIdle()) {
      // Двойная проверка: цепочка прогонов могла отложить следующий старт.
      await tick(400);
      if (isIdle()) return;
    }
  }
  throw new Error("планировщик не завершился за отведённые тики");
}

function isIdle() {
  if (!health || typeof health.schedulerStats !== "function") return true;
  if (health.isRunning) return false;
  const stats = health.schedulerStats();
  if (stats.primary > 0 || stats.recheck > 0 || stats.inFlight > 0) return false;
  if (stats.timers > 0) {
    // Таймер срока повторной проверки — не фоновая задача: снимаем его
    // (управляемые часы двигаются скачками, см. tick/recheckIntervalMs).
    health._test.clearTimers();
    return true;
  }
  return true;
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

test("периодический таймер B22: интервал есть в режиме visible, «off» — нет", async () => {
  resetEnvironment();
  bootHealth();
  // B22: единый интервал-таймер периодической проверки (по умолчанию visible).
  assert.strictEqual(fakeTimers.intervals.length, 1, "setInterval создан (mode=visible)");
  assert.strictEqual(fakeTimers.intervals[0].ms, MR.config.autocheckIntervalSecDefault * 1000,
    "интервал — autocheckIntervalSec секунд");

  await pumpBackground();
  assert.ok(probed.length > 0, "стартовая проверка выполняется один раз");

  // Без видимых строк периодический тик не порождает задач (нечего
  // проверять повторно — контракт H1 сохранён), но интервал жив.
  probed.length = 0;
  await tick(5 * 60 * 1000);
  await drain();
  assert.strictEqual(probed.length, 0,
    "повторных прогонов без видимых строк нет (прежний контракт H1)");

  // mode=off: интервала нет.
  store.setAutocheckMode("off");
  await drain();
  await drain();
  assert.strictEqual(fakeTimers.intervals.filter((t) => !t.cleared).length, 0,
    "при mode=off активных интервалов нет");
});

test("станция без отметки попадает в автопроверку", async () => {
  resetEnvironment();
  bootHealth();
  assert.strictEqual(readMarks(), null, "до проверки отметок нет");

  await pumpBackground();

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
  await pumpBackground();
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

  await pumpBackground();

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
  await pumpBackground();
  probed.length = 0;

  store.toggleFavorite(store.state.stations[0].id);
  await tick(600);

  assert.strictEqual(probed.length, 0, "событие stations без правки источников игнорируется");
});

test("debounce: импорт нескольких станций даёт один прогон", async () => {
  resetEnvironment();
  bootHealth();
  await pumpBackground();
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

  await pumpBackground();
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
  await pumpBackground();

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
  await pumpBackground();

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
  await pumpBackground();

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
  await pumpBackground();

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

test("run({stationIds}) проверяет все источники станции, включая резервы", async () => {
  resetEnvironment({ auto: false });
  bootHealth();
  await tick(250);

  const added = store.addStation({
    name: "Три источника",
    genre: "test",
    emoji: "🎚",
    sources: [
      { url: "https://example.com/main.mp3", bitrate: 320 },
      { url: "https://example.com/reserve-1.mp3", bitrate: 192 },
      { url: "https://example.com/reserve-2.mp3", bitrate: 96 },
    ],
  });
  assert.strictEqual(added.ok, true);
  probed.length = 0;

  const result = await health.run({ stationIds: [added.station.id] });
  assert.strictEqual(result.ok, true);
  assert.deepStrictEqual(
    probed.slice().sort(),
    [
      "https://example.com/main.mp3",
      "https://example.com/reserve-1.mp3",
      "https://example.com/reserve-2.mp3",
    ].sort(),
    "проверены все источники станции, а не только основной"
  );
  assert.strictEqual(store.state.health[added.station.id].sources.length, 3,
    "health содержит Probe для каждого источника");
});

/* ------------------------------------------------------------------------
   Приёмка H1: планировщик, повторная проверка видимых строк, паузы
   ------------------------------------------------------------------------ */

console.log("\nПриёмка H1: планировщик автопроверки");

/** Коллекция из N станций по одному URL (для сценариев на 200 станций). */
function seedMany(count, prefix) {
  const added = [];
  const room = MR.config.limits.stations - store.state.stations.length;
  for (let i = 0; i < Math.min(count, room); i += 1) {
    const result = store.addStation({
      name: "H1 " + prefix + " " + (i + 1),
      genre: "test",
      emoji: "🎛",
      sources: [{ url: "https://example.com/" + prefix + "/" + (i + 1) + ".mp3", bitrate: 128 }],
      favorite: false,
    });
    if (result.ok) added.push(result.station);
  }
  return added;
}

/** Ставит все текущие станции в первичную очередь планировщика. */
function enqueueAllPrimary() {
  const ids = store.state.stations.map((station) => station.id);
  const added = health.enqueuePrimary(ids, "test");
  return added;
}

test("H1: 200 станций, видны 8 — первичная проверка доходит и до скрытых", async () => {
  resetEnvironment();
  seedMany(MR.config.limits.stations - 8, "prime");
  bootHealth();

  const stats0 = health.schedulerStats();
  assert.strictEqual(stats0.on, true, "планировщик включён при автопроверке");

  // Первичная очередь наполняется стартовым прогоном и доходит до конца
  // (скрытые и вне экрана станции входят в первичную проверку).
  await pumpBackground();

  assert.ok(probed.length >= MR.config.limits.stations - 8,
    "все станции проверены (включая скрытые и вне экрана)");
  assert.strictEqual(Object.keys(store.state.health).length,
    MR.config.limits.stations,
    "здоровье записано для всех станций");
  const stats = health.schedulerStats();
  assert.strictEqual(stats.primary, 0, "первичная очередь пуста");
  assert.strictEqual(stats.inFlight, 0, "нет зависших проб");
});

test("H1: две непроверенные за экраном — обе проверяются первичной очередью", async () => {
  resetEnvironment();
  bootHealth();
  await pumpBackground();

  // Все проверены; добавляем две станции вне «экрана» (observable не задаём).
  probed.length = 0;
  const a = store.addStation({
    name: "За экраном A", genre: "test", emoji: "🎬",
    sources: [{ url: "https://example.com/off-a.mp3", bitrate: 128 }],
  });
  const b = store.addStation({
    name: "За экраном B", genre: "test", emoji: "🎬",
    sources: [{ url: "https://example.com/off-b.mp3", bitrate: 128 }],
  });
  assert.ok(a.ok && b.ok);

  await pumpBackground();

  assert.deepStrictEqual(probed.slice().sort(),
    ["https://example.com/off-a.mp3", "https://example.com/off-b.mp3"],
    "обе непроверенные проверены независимо от видимости");
  assert.ok(store.state.health[a.station.id] && store.state.health[b.station.id]);
});

test("H1: срок истёк у всех — повторно проверяются только 8 видимых", async () => {
  resetEnvironment();
  seedMany(MR.config.limits.stations - 8, "re");
  bootHealth();
  await pumpBackground();
  assert.ok(probed.length >= MR.config.limits.stations - 8, "первичный прогон прошёл");

  // Активная панель: 8 строк реально видны.
  const visibleIds = store.state.stations.slice(0, 8).map((station) => station.id);
  const visibleUrls = new Set(
    visibleIds.flatMap((id) => store.getStationUrls(store.findStation(id)))
  );
  MR.health.setObservableStations(new Map(visibleIds.map((id) => [id, { el: {}, visible: false }])));
  visibleIds.forEach((id) => MR.health.noteStationVisible(id));

  probed.length = 0;
  // Проверенные в этом тесте станции получили срок от текущего момента.
  // Перематываем время за интервал повторной проверки.
  await tick(MR.config.health.recheckIntervalMs + 1000);
  await pumpBackground();

  assert.ok(probed.length > 0, "повторная проверка началась");
  const uniq = new Set(probed);
  assert.ok(uniq.size === probed.length, "без дубликатов URL");
  assert.ok(uniq.size <= visibleUrls.size,
    "повторно проверяются только видимые строки (" + uniq.size + " URL из " +
    visibleUrls.size + " видимых)");
  probed.forEach((url) => {
    assert.ok(visibleUrls.has(url), "повторная проба только для видимой строки: " + url);
  });
});

test("H1: прокрутка (строка ушла с экрана) снимает ожидающий повтор", async () => {
  resetEnvironment();
  seedMany(30, "scroll");
  bootHealth();
  await pumpBackground();

  // 8 строк видны; их срок наступает вместе с интервалом.
  const ids = store.state.stations.slice(0, 8).map((station) => station.id);
  const stayedUrls = new Set(
    ids.slice(4).flatMap((id) => store.getStationUrls(store.findStation(id)))
  );
  ids.forEach((id) => MR.health.noteStationVisible(id));

  // Половина строк «уходит с экрана» до истечения срока.
  ids.slice(0, 4).forEach((id) => MR.health.noteStationHidden(id));

  probed.length = 0;
  await tick(MR.config.health.recheckIntervalMs + 1000);
  await pumpBackground();

  const uniq = new Set(probed);
  assert.strictEqual(uniq.size, stayedUrls.size,
    "повторно проверены только оставшиеся видимые строки (" + stayedUrls.size + " URL)");
  probed.forEach((url) => {
    assert.ok(stayedUrls.has(url), "ушедшие строки (1-4) сняты с очереди: " + url);
  });
});

test("H1: возврат на экран не обнуляет срок и не копит повторы", async () => {
  resetEnvironment();
  bootHealth();
  await pumpBackground();

  const id = store.state.stations[0].id;
  const rowUrls = store.getStationUrls(store.findStation(id));
  MR.health.setObservableStations(new Map([[id, { el: {}, visible: false }]]));

  // Строка видима — срок от свежей отметки; скрыта — срок снят.
  MR.health.noteStationVisible(id);
  const stats1 = health.schedulerStats();
  const due1 = stats1.pendingRecheck;
  MR.health.noteStationHidden(id);
  const stats2 = health.schedulerStats();
  assert.strictEqual(stats2.pendingRecheck, due1 - 1, "скрытие снимает ожидающий повтор");

  // Возврат на экран: срок снова от mark.at (не от «сейчас»), дубликат не копится.
  MR.health.noteStationVisible(id);
  MR.health.noteStationVisible(id);
  MR.health.noteStationVisible(id);
  const stats3 = health.schedulerStats();
  assert.strictEqual(stats3.pendingRecheck, due1, "повторный «visibility» не копит повторы");

  // Прокрутка времени меньше интервала: повторной проверки нет.
  probed.length = 0;
  await tick(MR.config.health.recheckIntervalMs / 2);
  assert.strictEqual(probed.length, 0, "срок не истёк — проб нет");

  await tick(MR.config.health.recheckIntervalMs / 2 + 1000);
  await pumpBackground();
  const uniq = new Set(probed);
  assert.strictEqual(uniq.size, rowUrls.length,
    "к моменту истечения срока перепроверена ровно эта строка (все её URL)");
  probed.forEach((url) => {
    assert.ok(rowUrls.indexOf(url) !== -1, "проба строки: " + url);
  });
});

test("H1: смена панели (observable очищен) — ни одной лишней пробы", async () => {
  resetEnvironment();
  seedMany(40, "panel");
  bootHealth();
  await pumpBackground();

  // Панель «Избранные»: 5 строк видны.
  const ids = store.state.stations.slice(0, 5).map((station) => station.id);
  const rowUrls = new Set(
    ids.flatMap((id) => store.getStationUrls(store.findStation(id)))
  );
  MR.health.setObservableStations(new Map(ids.map((id) => [id, { el: {}, visible: false }])));
  ids.forEach((id) => MR.health.noteStationVisible(id));

  // Панель сменилась: observable очищен, все сроки сняты.
  MR.health.setObservableStations(null);

  probed.length = 0;
  await tick(MR.config.health.recheckIntervalMs + 1000);
  await pumpBackground();

  assert.strictEqual(probed.length, 0, "ни одной фоновой пробы после смены панели");

  // Возврат панели: срок держится от последней проверки (не переносится на
  // «сейчас + интервал»), пропущенный срок не копит повторы: строка получает
  // ровно один повтор сразу после возврата.
  ids.forEach((id) => MR.health.noteStationVisible(id));
  await tick(1000);
  await pumpBackground();
  const uniq = new Set(probed);
  assert.strictEqual(uniq.size, rowUrls.size,
    "перепроверены ровно видимые строки, без дублей за пропущенный срок");
  probed.forEach((url) => {
    assert.ok(rowUrls.has(url), "проба видимой строки: " + url);
  });

  // После повтора счётчик начинается заново: пол-интервала — без проб.
  probed.length = 0;
  await tick(MR.config.health.recheckIntervalMs / 2);
  assert.strictEqual(probed.length, 0, "новый срок не истёк");
});

/* ------------------------------------------------------------------------
   №9: справедливость планировщика — много станций + малый период повтора
   ------------------------------------------------------------------------ */

/** Минимальный период периодической проверки (сек): тик каждые 25×400 мс. */
function fireAutocheckTick() {
  // Управляемые часы autocheck.test.js не крутят setInterval сами —
  // дёргаем захваченный интервальный таймер B22 вручную, как браузер.
  fakeTimers.intervals.filter((t) => !t.cleared).forEach((t) => t.fn());
}

test("№9: 200 станций, малый период повтора — хвост списка доходит до первичной проверки", async () => {
  resetEnvironment();
  seedMany(MR.config.limits.stations - 8, "fair");
  // «Абсолютная» степень с минимальным периодом (10 с): каждые 25 тиков все
  // свободные URL попадают в повторную очередь — худший случай №9, когда
  // повторы массово конкурируют с первичной проверкой.
  store.setAutocheckMode("all");
  store.setAutocheckIntervalSec(10);
  bootHealth();

  const total = store.state.stations.length;
  assert.strictEqual(total, MR.config.limits.stations, "200 станций в коллекции");
  const tail = store.state.stations.slice(Math.floor(total / 2)).map((s) => s.id);

  let ticks = 0;
  let allChecked = false;
  while (ticks < 350 && !allChecked) {
    await tick(400);
    ticks += 1;
    if (ticks % 25 === 0) fireAutocheckTick(); // 10 с виртуальных — период
    allChecked = tail.every((id) => store.state.health[id]);
  }

  assert.ok(allChecked,
    "все станции второй половины списка прошли первичную проверку за " + ticks +
    " тиков (лимит 350): повторы не перебивают первичную очередь");
  assert.strictEqual(health.schedulerStats().primary, 0,
    "первичная очередь обслужена до конца");

  // Повторные задачи тоже обслуживались — доля не нулевая.
  const stats = health.schedulerStats();
  assert.ok(stats.servedPrimary > 0, "первичные задачи обслуживались (" + stats.servedPrimary + ")");
  assert.ok(stats.servedRecheck > 0, "повторные задачи обслуживались (" + stats.servedRecheck + ")");
  assert.ok(stats.servedPrimary >= stats.servedRecheck * 3,
    "первичные пробы доминируют над повторными (" + stats.servedPrimary +
    " против " + stats.servedRecheck + ")");
});

test("№9: повторные задачи не голодают при строгом приоритете первичных", async () => {
  resetEnvironment();
  seedMany(60, "share");
  store.setAutocheckMode("all");
  store.setAutocheckIntervalSec(10);
  bootHealth();

  // Ждём первичную проверку всех станций (68 станций, ~77 URL).
  let ticks = 0;
  let allChecked = false;
  while (ticks < 400 && !allChecked) {
    await tick(400);
    ticks += 1;
    if (ticks % 25 === 0) fireAutocheckTick();
    allChecked = store.state.stations.every((s) => store.state.health[s.id]);
  }
  assert.ok(allChecked, "первичная проверка завершена за " + ticks + " тиков");

  const before = health.schedulerStats().servedRecheck;
  // Продолжаем тикать: период подкладывает повторные задачи, и они
  // продолжают обслуживаться, несмотря на приоритет первичных.
  for (let i = 0; i < 80; i += 1) {
    await tick(400);
    if (i % 25 === 24) fireAutocheckTick();
  }

  const stats = health.schedulerStats();
  assert.ok(stats.servedRecheck > before,
    "повторные пробы продолжаются после первичной проверки (" +
    before + " → " + stats.servedRecheck + "): доля не голодает");
  assert.strictEqual(stats.primary, 0, "первичная очередь пуста");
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
