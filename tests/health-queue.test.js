/**
 * tests/health-queue.test.js — планировщик автопроверки H1 без браузера.
 * Запуск: node tests/health-queue.test.js
 *
 * Проверяется единый планировщик: одна фоновая проба за раз с паузой между
 * стартами; чередование первичных и повторных задач; дедупликация URL между
 * очередями и звучащим эфиром; приоритет ручной проверки; гейты perfMode,
 * скрытой вкладки, офлайна, connecting/buffering; dispose отменяет очередь
 * без ложных ошибок.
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

const probed = [];
let holdProbes = false;
let probeQueue = [];
/** Порядок стартов: [{url, at}] — для проверки пауз между стартами. */
const startedAt = [];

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
  startedAt.push({ url: this.src, at: Date.now() });
  if (!holdProbes) {
    this.emit("error");
    return;
  }
  const audio = this;
  probeQueue.push(function () { audio.emit("error"); });
};
FakeAudio.prototype.pause = function () {};
FakeAudio.prototype.removeAttribute = function () {};

global.window = global;
global.localStorage = createStorage();
global.Audio = FakeAudio;
/* navigator подменяется до загрузки модулей: в Node 24 global.navigator —
 * getter-only, а health.js читает navigator.onLine для гейта офлайна. */
const navigatorMock = { onLine: true, language: "ru" };
Object.defineProperty(global, "navigator", {
  value: navigatorMock,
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
function fireWindow(type) {
  (windowListeners[type] || []).slice().forEach((handler) => handler({ type }));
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
  store.resetAll();
  global.localStorage.removeItem(MR.config.autocheckKey);
  store.setAutoHealthCheck(opts.auto !== false);
  probed.length = 0;
  startedAt.length = 0;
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

/** Фоновой прогон до тишины (пауза между стартами = 350 мс виртуальных). */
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
  if (!health || typeof health.schedulerStats !== "function") return true;
  if (health.isRunning) return false;
  const stats = health.schedulerStats();
  if (stats.primary > 0 || stats.recheck > 0 || stats.inFlight > 0) return false;
  if (stats.timers > 0) {
    health._test.clearTimers();
    return true;
  }
  return true;
}

/* --- Мини-раннер --- */
const tests = [];
let passed = 0;
const failures = [];

function test(name, fn) {
  tests.push({ name: name, fn: fn });
}

/* --- Тесты --- */

test("одна фоновая проба за раз: старты идут с паузой, без параллели", async () => {
  resetEnvironment({ hold: true });
  const seeded = [];
  for (let i = 0; i < 5; i += 1) {
    seeded.push(addStation("Q" + i, "https://example.com/q" + i + ".mp3"));
  }
  bootHealth();

  await tick(250);
  assert.strictEqual(health.isRunning, true, "фоновый прогон идёт");

  // Несколько пауз подряд: должна быть ровно одна незавершённая проба.
  await tick(700);
  await tick(700);
  assert.strictEqual(probed.length, 1,
    "за несколько пауз стартует только одна проба (concurrency=1)");
  assert.ok(health.isRunning, "прогон ждёт очередь");

  holdProbes = false;
  probeQueue.splice(0).forEach((fn) => fn());
  probeQueue = [];
  await pumpBackground();

  const seededUrls = seeded.flatMap((station) => store.getStationUrls(station));
  const uniq = new Set(probed);
  assert.strictEqual(probed.length, uniq.size, "без дубликатов URL");
  seededUrls.forEach((url) => {
    assert.ok(uniq.has(url), "сеансная станция проверена: " + url);
  });
  // Между стартами соблюдается пауза backgroundPauseMs (350 мс виртуальных).
  const pauses = [];
  for (let i = 1; i < startedAt.length; i += 1) {
    pauses.push(startedAt[i].at - startedAt[i - 1].at);
  }
  pauses.forEach((gap, index) => {
    assert.ok(gap >= 350,
      "пауза между стартами " + (index + 1) + "-й и " + (index + 2) + "-й пробы: " + gap);
  });
});

test("чередование: первичные задачи идут вперемешку с повторными", async () => {
  resetEnvironment();
  const a = addStation("A", "https://example.com/mix-a.mp3");
  const b = addStation("B", "https://example.com/mix-b.mp3");
  bootHealth();
  await pumpBackground();

  // Обе станции проверены и получили сроки; строки видны.
  MR.health.setObservableStations(new Map([
    [a.id, { el: {}, visible: false }],
    [b.id, { el: {}, visible: false }],
  ]));

  // Новая станция — первичная задача; истёкший срок A — повторная.
  addStation("C", "https://example.com/mix-c.mp3");
  await tick(MR.config.health.recheckIntervalMs + 1000);
  await pumpBackground();

  // Все три URL проверены; повторная очередь отработала без дублей.
  const uniq = new Set(probed);
  assert.ok(uniq.has("https://example.com/mix-c.mp3"), "первичная проверка C");
  assert.ok(uniq.has("https://example.com/mix-a.mp3"), "повторная проверка A");
  assert.ok(uniq.has("https://example.com/mix-b.mp3"), "повторная проверка B");
  assert.strictEqual(uniq.size, probed.length, "без дубликатов URL");
});

test("звучащий URL не ставится в очередь повторной проверки", async () => {
  resetEnvironment();
  const station = addStation("Live", "https://example.com/live.mp3");
  bootHealth();
  await pumpBackground();

  MR.health.setObservableStations(new Map([[station.id, { el: {}, visible: false }]]));
  MR.health.noteStationVisible(station.id);

  // Включаем эфир с URL станции.
  store.setPlayback({ status: "playing", isPlaying: true, url: "https://example.com/live.mp3" });

  probed.length = 0;
  await tick(MR.config.health.recheckIntervalMs + 1000);
  await pumpBackground();

  assert.strictEqual(probed.length, 0, "звучащий URL не проверяется повторно");
  assert.strictEqual(health.schedulerStats().recheck, 0, "очередь повтора пуста");
});

test("perfMode снимает планировщик: таймеров нет, пробы не стартуют", async () => {
  resetEnvironment();
  addStation("Perf", "https://example.com/perf.mp3");
  bootHealth();
  await pumpBackground();
  assert.ok(health.schedulerStats().on, "планировщик был включён");

  store.setPerfMode(true);
  const stats = health.schedulerStats();
  assert.strictEqual(stats.on, false, "планировщик снят");

  probed.length = 0;
  await tick(MR.config.health.recheckIntervalMs + 5000);
  assert.strictEqual(probed.length, 0, "в perfMode нет фоновых проб");
  assert.strictEqual(health.schedulerStats().timers, 0, "таймеры сняты");

  // Ручная проверка в perfMode по-прежнему отвечает отказом (контракт §10).
  const result = await health.run({ manual: true });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, "perf-mode");

  store.setPerfMode(false);
  assert.strictEqual(health.schedulerStats().on, true, "после выхода планировщик вернулся");
});

test("тумблер автопроверки снимает планировщик, ручная проверка работает", async () => {
  resetEnvironment();
  const station = addStation("Toggle", "https://example.com/toggle.mp3");
  bootHealth();
  await pumpBackground();

  store.setAutoHealthCheck(false);
  assert.strictEqual(health.schedulerStats().on, false, "планировщик снят");

  // Фоновые триггеры (visibility, сеть, runUnverified) молчат.
  probed.length = 0;
  (documentListeners.visibilitychange || []).forEach((handler) => handler({ type: "visibilitychange" }));
  fireWindow("online");
  await tick(600);
  assert.strictEqual(probed.length, 0, "фоновые триггеры при выключенном тумблере молчат");

  // Прямое следствие действия пользователя — новая станция проверяется
  // всегда (контракт §10), даже с выключенным тумблером.
  addStation("После тумблера", "https://example.com/after-toggle.mp3");
  await tick(600);
  assert.ok(probed.indexOf("https://example.com/after-toggle.mp3") !== -1,
    "новая станция проверена");
  assert.ok(probed.indexOf("https://example.com/toggle.mp3") === -1,
    "прочие станции не перепроверяются");

  // Ручная проверка работает всегда.
  const result = await health.run({ manual: true });
  assert.strictEqual(result.ok, true);
  await drain();
  assert.ok(store.state.health[station.id], "результат записан");

  store.setAutoHealthCheck(true);
  assert.strictEqual(health.schedulerStats().on, true, "планировщик вернулся");
});

test("скрытая вкладка приостанавливает фоновые пробы, возврат возобновляет без всплеска", async () => {
  resetEnvironment({ hold: true });
  const seeded = [];
  for (let i = 0; i < 4; i += 1) {
    seeded.push(addStation("H" + i, "https://example.com/h" + i + ".mp3"));
  }
  bootHealth();
  await tick(250);
  assert.ok(health.isRunning, "стартовый прогон идёт");

  // Прячем вкладку посреди прогона.
  global.document.visibilityState = "hidden";
  (documentListeners.visibilitychange || []).forEach((handler) => handler({ type: "visibilitychange" }));
  await drain();

  const before = probed.length;
  await tick(2000);
  await tick(2000);
  assert.strictEqual(probed.length, before, "новых фоновых стартов нет при скрытой вкладке");

  // Возврат на вкладку: прогон возобновляется по одной пробе.
  global.document.visibilityState = "visible";
  (documentListeners.visibilitychange || []).forEach((handler) => handler({ type: "visibilitychange" }));
  holdProbes = false;
  probeQueue.splice(0).forEach((fn) => fn());
  await pumpBackground();

  const uniq = new Set(probed);
  seeded.flatMap((station) => store.getStationUrls(station)).forEach((url) => {
    assert.ok(uniq.has(url), "сеансная станция проверена после возврата: " + url);
  });
  assert.strictEqual(health.schedulerStats().paused, false, "пауза снята");
});

test("офлайн приостанавливает очередь, возврат сети пересчитывает её", async () => {
  resetEnvironment({ hold: true });
  const seeded = [];
  for (let i = 0; i < 3; i += 1) {
    seeded.push(addStation("N" + i, "https://example.com/n" + i + ".mp3"));
  }
  bootHealth();
  await tick(250);

  // Офлайн посреди прогона: фоновые пробы останавливаются.
  navigatorMock.onLine = false;
  store.setNetwork({ status: "offline", online: false });
  await drain();

  const before = probed.length;
  await tick(2000);
  assert.strictEqual(probed.length, before, "при офлайне новых стартов нет");

  // Сеть вернулась — прогон возобновляется.
  navigatorMock.onLine = true;
  fireWindow("online");
  holdProbes = false;
  probeQueue.splice(0).forEach((fn) => fn());
  await pumpBackground();

  const uniq = new Set(probed);
  seeded.flatMap((station) => store.getStationUrls(station)).forEach((url) => {
    assert.ok(uniq.has(url), "сеансная станция проверена: " + url);
  });
});

test("connecting/buffering эфира приостанавливает фоновые пробы", async () => {
  resetEnvironment({ hold: true });
  const seeded = [];
  for (let i = 0; i < 3; i += 1) {
    seeded.push(addStation("P" + i, "https://example.com/p" + i + ".mp3"));
  }
  bootHealth();
  await tick(250);
  assert.ok(health.isRunning);

  // Эфир подключается — фоновые запросы замолкают.
  store.setPlayback({ status: "connecting", isPlaying: false, url: "https://example.com/other.mp3" });
  await drain();
  const before = probed.length;
  await tick(2000);
  assert.strictEqual(probed.length, before, "при connecting нет новых фоновых стартов");

  // buffering — тоже пауза.
  store.setPlayback({ status: "buffering", isPlaying: true });
  await drain();
  await tick(2000);
  assert.strictEqual(probed.length, before, "при buffering нет новых фоновых стартов");

  // Эфир заиграл — очередь возобновляется.
  store.setPlayback({ status: "playing", isPlaying: true });
  holdProbes = false;
  probeQueue.splice(0).forEach((fn) => fn());
  await pumpBackground();

  const uniq = new Set(probed);
  seeded.flatMap((station) => store.getStationUrls(station)).forEach((url) => {
    assert.ok(uniq.has(url), "сеансная станция проверена: " + url);
  });
});

test("ручная проверка приоритетнее: на время manual фоновые старты стоят", async () => {
  resetEnvironment({ hold: true });
  for (let i = 0; i < 3; i += 1) addStation("M" + i, "https://example.com/m" + i + ".mp3");
  bootHealth();
  await tick(250);
  assert.ok(health.isRunning, "фоновый прогон занял очередь");

  // Ручная проверка в это время отвечает «занято» и не плодит второй поток.
  const result = await health.run({ manual: true });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, "busy");

  holdProbes = false;
  probeQueue.splice(0).forEach((fn) => fn());
  await pumpBackground();
  assert.strictEqual(probed.length, new Set(probed).size, "без дубликатов URL");
  assert.ok(uniq(probed, "https://example.com/m2.mp3"), "фоновый прогон завершился штатно");
});

function uniq(list, url) {
  return new Set(list).has(url);
}

test("правка станции во время фоновой пробы: старый ответ не пишет статус (A5)", async () => {
  resetEnvironment({ hold: true });
  const station = addStation("Edit", "https://example.com/edit-old.mp3");
  bootHealth();
  await tick(250);
  assert.strictEqual(probed.length, 1, "проба старого URL стартовала");

  // Меняем источник, пока проба висит.
  const updated = store.updateStation(station.id, {
    name: station.name,
    genre: station.genre,
    emoji: station.emoji,
    sources: [{ url: "https://example.com/edit-new.mp3", bitrate: 96 }],
  });
  assert.strictEqual(updated.ok, true);

  // Старая проба завершается ошибкой — статус станции не пишется.
  probeQueue.splice(0).forEach((fn) => fn());
  await drain();
  await drain();

  assert.strictEqual(store.state.health[station.id], undefined,
    "устаревший ответ не записан в health");

  // Новый URL проверяется отдельной пробой (debounce правки).
  holdProbes = false;
  await pumpBackground();
  assert.ok(probed.indexOf("https://example.com/edit-new.mp3") !== -1,
    "новый URL проверен отдельной пробой");
  assert.ok(store.state.health[station.id], "свежий ответ записан");
});

test("dispose отменяет очередь без ложных ошибок", async () => {
  resetEnvironment({ hold: true });
  for (let i = 0; i < 3; i += 1) addStation("D" + i, "https://example.com/d" + i + ".mp3");
  bootHealth();
  await tick(250);
  assert.ok(health.isRunning);

  health.dispose();
  await drain();
  assert.strictEqual(health.isRunning, false, "running сброшен");
  assert.strictEqual(store.state.healthProgress.running, false,
    "прогресс не остался висеть");

  // Хвост пробы завершается после dispose: состояние не трогается.
  const healthBefore = JSON.stringify(store.state.health);
  probeQueue.splice(0).forEach((fn) => fn());
  await drain();
  await drain();
  assert.strictEqual(JSON.stringify(store.state.health), healthBefore,
    "dispose глушит устаревший прогон");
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
