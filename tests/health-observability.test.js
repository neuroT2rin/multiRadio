/**
 * tests/health-observability.test.js — арбитраж набора видимых строк (T05).
 * Запуск: node tests/health-observability.test.js
 *
 * Один владелец набора строк планировщика health: «Пульт» ("console") или
 * «Карточки» ("cards"). Запись не-владельца игнорируется (возвращает false),
 * смена владельца очищает прежний набор, вызов без ownerId работает как
 * раньше (совместимость). Поведение проверяется через планировщик: повторная
 * проверка по сроку выполняется только для реально видимых строк набора.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const HEALTH_FILE = path.join(root, "js/services/health.js");
const STATIONS_UI = path.join(root, "js/ui/stations.js");
const PULT_TABLE = path.join(root, "js/ui/pult/table.js");

/* --- Минимальное окружение браузера (как в tests/health-queue.test.js) --- */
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

const probed = [];

function FakeAudio() {
  this.preload = "";
  this.muted = false;
  this.volume = 0;
  this.fired = false;
  this.handlers = {};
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
  this.emit("error");
};
FakeAudio.prototype.pause = function () {};
FakeAudio.prototype.removeAttribute = function () {};

global.window = global;
global.localStorage = createStorage();
global.Audio = FakeAudio;
/* navigator до загрузки модулей: в Node 24 global.navigator — getter-only. */
Object.defineProperty(global, "navigator", {
  value: { onLine: true, language: "ru" },
  configurable: true,
  writable: true,
});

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

/* Повторная проверка — единственный источник проб в этих тестах: B22-таймер
 * выключен, поэтому временем (виртуальным) управляет только recheckDue. */
const INTERVAL_MS = 60000;
MR.config.health.recheckIntervalMs = INTERVAL_MS;

/* --- Управляемые часы (setTimeout + Date.now в одной системе координат) --- */
let fakeTimers = null;

function installFakeTimers() {
  const original = {
    setTimeout: global.setTimeout,
    clearTimeout: global.clearTimeout,
    now: global.Date.now,
  };
  let now = 0;
  let seq = 0;
  const timeouts = new Map();
  const epoch = original.now();

  global.setTimeout = function (fn, ms) {
    seq += 1;
    timeouts.set(seq, { id: seq, fn, at: now + (Number(ms) || 0) });
    return seq;
  };
  global.clearTimeout = function (id) {
    timeouts.delete(id);
  };
  global.Date.now = function () {
    return epoch + now;
  };

  return {
    get pending() { return timeouts.size; },
    advance(ms) {
      const target = now + (Number(ms) || 0);
      let guard = 0;
      while (timeouts.size > 0) {
        const next = Array.from(timeouts.values())
          .filter((timer) => timer.at <= target)
          .sort((a, b) => a.at - b.at || a.id - b.id)[0];
        if (!next) break;
        guard += 1;
        if (guard > 2000) throw new Error("слишком много таймеров за один тик");
        timeouts.delete(next.id);
        now = next.at;
        next.fn();
      }
      now = target;
    },
    restore() {
      global.setTimeout = original.setTimeout;
      global.clearTimeout = original.clearTimeout;
      global.Date.now = original.now;
    },
  };
}

function drain() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function tick(ms) {
  if (fakeTimers) {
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

async function pumpBackground(maxSteps) {
  const limit = maxSteps || 600;
  for (let i = 0; i < limit; i += 1) {
    await tick(400);
    if (isIdle()) {
      await tick(400);
      if (isIdle()) return;
    }
  }
  throw new Error("планировщик не завершился за отведённые тики");
}

function isIdle() {
  if (!health) return true;
  if (health.isRunning) return false;
  const stats = health.schedulerStats();
  if (stats.primary > 0 || stats.recheck > 0 || stats.inFlight > 0) return false;
  if (stats.timers > 0) {
    health._test.clearTimers();
    return true;
  }
  return true;
}

let health = null;

function loadHealth() {
  const resolved = require.resolve(HEALTH_FILE);
  delete require.cache[resolved];
  require(resolved);
  return MR.health;
}

function resetEnvironment() {
  if (health) {
    health.dispose();
    health = null;
  }
  if (fakeTimers) {
    fakeTimers.restore();
    fakeTimers = null;
  }
  store.resetAll();
  global.localStorage.removeItem(MR.config.autocheckKey);
  store.setAutoHealthCheck(true);
  // B22-таймер выключен: повторные пробы ставит только recheckDue.
  store.setAutocheckMode("off");
  probed.length = 0;
  global.document.visibilityState = "visible";
  fakeTimers = installFakeTimers();
}

function bootHealth() {
  health = loadHealth();
  health.init();
  return health;
}

function addStation(name, url) {
  const result = store.addStation({
    name: name,
    genre: "test",
    emoji: "🎧",
    sources: [{ url: url, bitrate: 128 }],
  });
  assert.strictEqual(result.ok, true, "станция добавлена: " + name);
  return result.station;
}

/** Свежие отметки автопроверки: noteStationVisible не запускает первичную пробу. */
function seedMarks(stations) {
  const meta = {};
  stations.forEach((station) => {
    const sig = store.getStationSources(station)
      .map((source) => source.url + "|" + (source.bitrate || 0))
      .join("\n");
    meta[station.id] = { sig: sig, at: Date.now() };
  });
  MR.storage.set(MR.config.autocheckKey, { v: 1, stations: meta });
}

function observableMap(stations) {
  return new Map(stations.map((station) => [station.id, { el: {} }]));
}

function probedUrls() {
  // В сторе есть демо-станции, которые проверяются при старте: в тестах
  // арбитража учитываем только созданные здесь.
  return Array.from(new Set(probed.filter((url) => url.indexOf("/t05-") !== -1)));
}

/* --- Мини-раннер --- */
const tests = [];
let passed = 0;
const failures = [];

function test(name, fn) {
  tests.push({ name: name, fn: fn });
}

/* --- Тесты --- */

test("владелец A пишет набор: запись принята, строка реально видима", async () => {
  resetEnvironment();
  const a = addStation("A", "https://example.com/t05-a.mp3");
  seedMarks([a]);
  bootHealth();

  assert.strictEqual(health.setObservableOwner("console"), undefined);
  assert.strictEqual(
    health.setObservableStations(observableMap([a]), "console"), true,
    "владелец пишет свой набор"
  );
  health.noteStationVisible(a.id);

  probed.length = 0;
  await tick(INTERVAL_MS + 1000);
  await pumpBackground();

  assert.deepStrictEqual(probedUrls(), ["https://example.com/t05-a.mp3"],
    "повторной проверке подлежит строка набора владельца");
});

test("владелец B не перезаписывает набор A: запись игнорируется", async () => {
  resetEnvironment();
  const a = addStation("A", "https://example.com/t05-own-a.mp3");
  const b = addStation("B", "https://example.com/t05-own-b.mp3");
  seedMarks([a, b]);
  bootHealth();

  health.setObservableOwner("console");
  assert.strictEqual(health.setObservableStations(observableMap([a]), "console"), true);
  health.noteStationVisible(a.id);

  assert.strictEqual(
    health.setObservableStations(observableMap([b]), "cards"), false,
    "запись не-владельца отклонена"
  );
  assert.strictEqual(health.getObservableOwner(), "console", "владелец не сменился");

  probed.length = 0;
  await tick(INTERVAL_MS + 1000);
  await pumpBackground();

  assert.deepStrictEqual(probedUrls(), ["https://example.com/t05-own-a.mp3"],
    "набор A уцелел: строка B в него не попала");
});

test("смена владельца очищает прежний набор", async () => {
  resetEnvironment();
  const a = addStation("A", "https://example.com/t05-switch-a.mp3");
  const b = addStation("B", "https://example.com/t05-switch-b.mp3");
  seedMarks([a, b]);
  bootHealth();

  health.setObservableOwner("console");
  assert.strictEqual(health.setObservableStations(observableMap([a]), "console"), true);
  health.noteStationVisible(a.id);

  health.setObservableOwner("cards");
  assert.strictEqual(health.getObservableOwner(), "cards", "владелец сменён");
  assert.strictEqual(
    health.setObservableStations(observableMap([a]), "console"), false,
    "прежний владелец больше не пишет"
  );

  // Смена владельца сама очищает прежний набор: строка A больше не видима.
  probed.length = 0;
  await tick(INTERVAL_MS + 1000);
  await pumpBackground();
  assert.deepStrictEqual(probedUrls(), [],
    "набор прежнего владельца очищен, повторных проб нет");

  assert.strictEqual(health.setObservableStations(observableMap([b]), "cards"), true);
  health.noteStationVisible(b.id);

  probed.length = 0;
  await tick(INTERVAL_MS + 1000);
  await pumpBackground();

  assert.deepStrictEqual(probedUrls(), ["https://example.com/t05-switch-b.mp3"],
    "после смены владельца проверяется только его набор");
});

test("null-map очищает набор только своего владельца", async () => {
  resetEnvironment();
  const a = addStation("A", "https://example.com/t05-null-a.mp3");
  seedMarks([a]);
  bootHealth();

  health.setObservableOwner("console");
  assert.strictEqual(health.setObservableStations(observableMap([a]), "console"), true);
  health.noteStationVisible(a.id);

  assert.strictEqual(health.setObservableStations(null, "cards"), false,
    "чужой null-map отклонён");
  probed.length = 0;
  await tick(INTERVAL_MS + 1000);
  await pumpBackground();
  assert.deepStrictEqual(probedUrls(), ["https://example.com/t05-null-a.mp3"],
    "набор владельца не тронут чужой очисткой");

  assert.strictEqual(health.setObservableStations(null, "console"), true,
    "свой null-map принят");
  probed.length = 0;
  await tick(INTERVAL_MS + 1000);
  await pumpBackground();
  assert.deepStrictEqual(probedUrls(), [],
    "после очистки своего набора повторных проб нет");
});

test("noteStationVisible после смены владельца не возвращает старый набор", async () => {
  resetEnvironment();
  const a = addStation("A", "https://example.com/t05-note-a.mp3");
  const b = addStation("B", "https://example.com/t05-note-b.mp3");
  seedMarks([a, b]);
  bootHealth();

  health.setObservableOwner("console");
  assert.strictEqual(health.setObservableStations(observableMap([a]), "console"), true);
  health.noteStationVisible(a.id);

  health.setObservableOwner("cards");
  // Старое представление ещё присылает видимость — это fallback-регистрация,
  // а не возврат в набор: новый владелец её сбрасывает своей записью.
  health.noteStationVisible(a.id);
  assert.strictEqual(health.setObservableStations(observableMap([b]), "cards"), true,
    "новый владелец пишет свой набор");
  health.noteStationVisible(b.id);
  assert.strictEqual(health.getObservableOwner(), "cards", "владелец стабилен");

  probed.length = 0;
  await tick(INTERVAL_MS + 1000);
  await pumpBackground();

  assert.deepStrictEqual(probedUrls(), ["https://example.com/t05-note-b.mp3"],
    "видимыми считаются строки нового владельца, старый набор не вернулся");
});

test("вызов без ownerId применяется всегда (совместимость)", async () => {
  resetEnvironment();
  const a = addStation("A", "https://example.com/t05-legacy-a.mp3");
  const b = addStation("B", "https://example.com/t05-legacy-b.mp3");
  seedMarks([a, b]);
  bootHealth();

  health.setObservableOwner("console");
  assert.strictEqual(health.setObservableStations(observableMap([a]), "console"), true);
  health.noteStationVisible(a.id);

  assert.strictEqual(health.setObservableStations(observableMap([b])), true,
    "без ownerId набор применяется при любом владельце");
  health.noteStationVisible(b.id);

  probed.length = 0;
  await tick(INTERVAL_MS + 1000);
  await pumpBackground();

  assert.deepStrictEqual(probedUrls(), ["https://example.com/t05-legacy-b.mp3"],
    "применён новый набор; прежний заменён");
});

test("getObservableOwner: null по умолчанию, смена и сброс", async () => {
  resetEnvironment();
  const a = addStation("A", "https://example.com/t05-owner.mp3");
  seedMarks([a]);
  bootHealth();

  assert.strictEqual(health.getObservableOwner(), null, "владелец ещё не назначен");
  health.setObservableOwner("cards");
  assert.strictEqual(health.getObservableOwner(), "cards");
  health.setObservableOwner("cards");
  assert.strictEqual(health.getObservableOwner(), "cards", "повтор идемпотентен");
  health.setObservableOwner(null);
  assert.strictEqual(health.getObservableOwner(), null, "сброс владельца");
});

test("UI-модули передают ожидаемых владельцев (статическая проверка)", async () => {
  const stationsSource = fs.readFileSync(STATIONS_UI, "utf8");
  const tableSource = fs.readFileSync(PULT_TABLE, "utf8");

  const stationsCalls = stationsSource.match(/setObservableStations\([^)]*\)/g) || [];
  assert.ok(stationsCalls.length >= 3, "вызовы setObservableStations в stations.js найдены");
  stationsCalls.forEach((call) => {
    assert.ok(call.indexOf('"cards"') !== -1,
      'stations.js передаёт владельца "cards": ' + call);
  });

  const tableCalls = tableSource.match(/setObservableStations\([^)]*\)/g) || [];
  assert.ok(tableCalls.length >= 3, "вызовы setObservableStations в pult/table.js найдены");
  tableCalls.forEach((call) => {
    assert.ok(call.indexOf('"console"') !== -1,
      'pult/table.js передаёт владельца "console": ' + call);
  });

  // Владельца назначает адаптер представления (T03), а не сами UI-модули.
  assert.ok(stationsSource.indexOf("setObservableOwner") === -1,
    "stations.js не назначает владельца");
  assert.ok(tableSource.indexOf("setObservableOwner") === -1,
    "pult/table.js не назначает владельца");

  const healthSource = fs.readFileSync(HEALTH_FILE, "utf8");
  assert.ok(/function setObservableOwner\(ownerId\)/.test(healthSource),
    "health.js: сигнатура setObservableOwner(ownerId)");
  assert.ok(/function getObservableOwner\(\)/.test(healthSource),
    "health.js: getObservableOwner()");
  assert.ok(/function setObservableStations\(mapOrNull, ownerId\)/.test(healthSource),
    "health.js: setObservableStations(mapOrNull, ownerId)");
});

/* --- Запуск --- */
(async function run() {
  for (const item of tests) {
    try {
      await item.fn();
      passed += 1;
      process.stdout.write("  ✓ " + item.name + "\n");
    } catch (error) {
      failures.push({ name: item.name, error: error });
      process.stdout.write("  ✗ " + item.name + " — " + error.message + "\n");
      if (process.env.DSH_TEST_VERBOSE) {
        process.stdout.write((error && error.stack ? error.stack : String(error)) + "\n");
      }
    }
  }
  if (health) health.dispose();
  if (fakeTimers) fakeTimers.restore();
  process.stdout.write("\n" + passed + "/" + tests.length + " тестов health-observability\n");
  if (failures.length) {
    process.exitCode = 1;
  }
})();
