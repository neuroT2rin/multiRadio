/**
 * tests/autocheck-modes.test.js — степени периодической проверки станций (B22).
 * Запуск: node tests/autocheck-modes.test.js
 *
 * Управляемые часы (паттерн tests/health-queue.test.js): одна система
 * координат для setTimeout/setInterval и Date.now. Проверяется:
 *  (а) валидация полей в hydrate (мусор → дефолты);
 *  (б) mode "off" — интервального планирования нет, первичная проверка
 *      новых станций работает;
 *  (в) mode "visible" — по истечении интервала очередь получает только
 *      наблюдаемые станции;
 *  (г) mode "all" — очередь получает все станции;
 *  (д) интервал < 10 или > 600 → 30;
 *  (е) смена интервала пересоздаёт таймер (один активный);
 *  (ж) dispose снимает таймер;
 *  (з) perfMode/autoHealthCheck глушат интервальный прогон.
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

global.window = global;
global.localStorage = createStorage();
global.Audio = FakeAudio;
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

/* --- Управляемые часы: setTimeout + setInterval + Date.now --- */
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
  const intervals = new Map(); // id -> {fn, ms, cleared}
  const epoch = original.now();

  global.setTimeout = function (fn, ms) {
    seq += 1;
    const timer = { id: seq, fn: fn, at: now + (Number(ms) || 0) };
    timeouts.set(timer.id, timer);
    return timer.id;
  };
  global.clearTimeout = function (id) {
    timeouts.delete(id);
  };
  global.setInterval = function (fn, ms) {
    seq += 1;
    const timer = { id: seq, fn: fn, ms: Number(ms) || 0, next: now + (Number(ms) || 0), cleared: false };
    intervals.set(timer.id, timer);
    return timer;
  };
  global.clearInterval = function (timer) {
    if (!timer) return;
    if (timer && typeof timer === "object") {
      timer.cleared = true;
      intervals.delete(timer.id);
    } else {
      intervals.delete(timer);
    }
  };
  global.Date.now = function () {
    return epoch + now;
  };

  return {
    get pending() { return timeouts.size; },
    get intervalCount() {
      let count = 0;
      intervals.forEach(function (timer) { if (!timer.cleared) count += 1; });
      return count;
    },
    intervalTimers() {
      const active = [];
      intervals.forEach(function (timer) {
        if (!timer.cleared) active.push(timer);
      });
      return active;
    },
    advance(ms) {
      const target = now + (Number(ms) || 0);
      let guard = 0;
      while (now < target) {
        // Раньше срабатывает ближайший таймаут или интервал (не дальше цели).
        let nextTimeout = null;
        timeouts.forEach(function (timer) {
          if (!nextTimeout || timer.at < nextTimeout.at) nextTimeout = timer;
        });
        let nextInterval = null;
        intervals.forEach(function (timer) {
          if (timer.cleared) return;
          if (!nextInterval || timer.next < nextInterval.next) nextInterval = timer;
        });

        const candidates = [];
        if (nextTimeout && nextTimeout.at <= target) {
          candidates.push({ at: nextTimeout.at, fn: nextTimeout.fn, after: () => { timeouts.delete(nextTimeout.id); } });
        }
        if (nextInterval && nextInterval.next <= target) {
          candidates.push({ at: nextInterval.next, fn: nextInterval.fn, after: () => { nextInterval.next += nextInterval.ms; } });
        }
        if (candidates.length === 0) break;

        candidates.sort((a, b) => a.at - b.at);
        const first = candidates[0];
        guard += 1;
        if (guard > 4000) throw new Error("слишком много таймеров за один тик");
        first.after();
        now = first.at;
        if (typeof first.fn === "function") first.fn();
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
  if (opts.mode) store.setAutocheckMode(opts.mode);
  if (opts.interval) store.setAutocheckIntervalSec(opts.interval);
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
    // Таймеры ожидания повторной проверки — не фоновая задача: снимаем их.
    // Интервальный таймер B22 живёт отдельно (clearTimers его не трогает)
    // и проверяется сценариями ниже через fakeTimers.intervalTimers().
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

console.log("\nB22: степени периодической проверки — поля стора");

test("(а) hydrate: мусор в autocheckMode/IntervalSec → дефолты", () => {
  resetEnvironment();
  // Дефолты.
  assert.strictEqual(store.state.ui.autocheckMode, "visible");
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 30);
  assert.strictEqual(store.serialize().ui.autocheckMode, "visible");
  assert.strictEqual(store.serialize().ui.autocheckIntervalSec, 30);

  // Мусор в снимке.
  store.hydrate({
    version: 2,
    ui: { autocheckMode: "sometimes", autocheckIntervalSec: "abc" },
  });
  assert.strictEqual(store.state.ui.autocheckMode, "visible");
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 30);

  store.hydrate({
    version: 2,
    ui: { autocheckMode: null, autocheckIntervalSec: null },
  });
  assert.strictEqual(store.state.ui.autocheckMode, "visible");
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 30);

  store.hydrate({ version: 2, ui: {} });
  assert.strictEqual(store.state.ui.autocheckMode, "visible");
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 30);

  // Валидные значения сохраняются.
  store.hydrate({ version: 2, ui: { autocheckMode: "all", autocheckIntervalSec: 120 } });
  assert.strictEqual(store.state.ui.autocheckMode, "all");
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 120);
  assert.strictEqual(store.serialize().ui.autocheckMode, "all");
  assert.strictEqual(store.serialize().ui.autocheckIntervalSec, 120);
});

test("(а) setAutocheckMode/setAutocheckIntervalSec: валидация и события", () => {
  resetEnvironment();
  let events = 0;
  const off = store.on("ui", function () { events += 1; });

  assert.strictEqual(store.setAutocheckMode("all"), "all");
  assert.strictEqual(store.state.ui.autocheckMode, "all");
  assert.strictEqual(store.setAutocheckMode("nonsense"), "all", "мусор не меняет режим");
  assert.strictEqual(store.setAutocheckMode("off"), "off");
  assert.strictEqual(store.setAutocheckMode("visible"), "visible");

  assert.strictEqual(store.setAutocheckIntervalSec(15), 15);
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 15);
  assert.strictEqual(store.setAutocheckIntervalSec(45), 45);
  assert.strictEqual(events, 5, "каждое изменение полем шлёт событие ui");

  off();
});

test("(д) интервал < 10 или > 600 → 30", () => {
  resetEnvironment();
  store.setAutocheckIntervalSec(5);
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 30, "ниже минимума");
  store.setAutocheckIntervalSec(601);
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 30, "выше максимума");
  store.setAutocheckIntervalSec(-100);
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 30, "отрицательный");
  store.setAutocheckIntervalSec("abc");
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 30, "не число");

  store.hydrate({ version: 2, ui: { autocheckIntervalSec: 9 } });
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 30, "hydrate ниже минимума");
  store.hydrate({ version: 2, ui: { autocheckIntervalSec: 1000 } });
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 30, "hydrate выше максимума");

  // Границы диапазона валидны.
  store.hydrate({ version: 2, ui: { autocheckIntervalSec: 10 } });
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 10);
  store.hydrate({ version: 2, ui: { autocheckIntervalSec: 600 } });
  assert.strictEqual(store.state.ui.autocheckIntervalSec, 600);
});

console.log("\nB22: планировщик периодической проверки");

test("(б) mode off: интервального таймера нет, первичная проверка новых станций работает", async () => {
  resetEnvironment({ mode: "off" });
  addStation("OffA", "https://example.com/off-a.mp3");
  bootHealth();

  // Стартовый прогон (250 мс) — первичная проверка непроверенных работает.
  await pumpBackground();
  assert.ok(probed.indexOf("https://example.com/off-a.mp3") !== -1,
    "первичная проверка новой станции при mode=off выполняется");

  const stats = health.schedulerStats();
  assert.strictEqual(stats.autocheckMode, "off");
  assert.strictEqual(stats.autocheckTimerMs, 0, "интервал-таймер не создан");

  // Интервального прогона нет: время идёт, новых проб не появляется.
  probed.length = 0;
  await tick(120 * 1000);
  await drain();
  assert.strictEqual(probed.length, 0, "при mode=off нет периодических прогонов");

  // Новая станция всё равно проверяется (действие пользователя).
  addStation("OffB", "https://example.com/off-b.mp3");
  await tick(600);
  assert.ok(probed.indexOf("https://example.com/off-b.mp3") !== -1,
    "новая станция проверяется сразу даже при mode=off");
});

test("(в) mode visible: по истечении интервала очередь получает только наблюдаемые станции", async () => {
  resetEnvironment({ mode: "visible", interval: 15 });
  const seeded = [];
  for (let i = 0; i < 6; i += 1) {
    seeded.push(addStation("Vis" + i, "https://example.com/vis-" + i + ".mp3"));
  }
  bootHealth();
  await pumpBackground();

  const stats1 = health.schedulerStats();
  assert.strictEqual(stats1.autocheckMode, "visible");
  assert.strictEqual(stats1.autocheckTimerMs, 15000, "интервал-таймер создан на 15 с");

  // Две строки «видимы» (IntersectionObserver сообщает health).
  const visibleIds = [seeded[0].id, seeded[1].id];
  const visibleUrls = new Set(visibleIds.flatMap((id) => store.getStationUrls(store.findStation(id))));
  MR.health.setObservableStations(new Map(visibleIds.map((id) => [id, { el: {}, visible: false }])));
  visibleIds.forEach((id) => MR.health.noteStationVisible(id));

  // Первичная проверка при видимости уже отработала; чистим журнал.
  probed.length = 0;

  // Интервал истёк: очередь получает только наблюдаемые станции.
  await tick(16 * 1000);
  await pumpBackground();

  assert.ok(probed.length > 0, "периодическая проверка видимых станций стартовала");
  const uniq = new Set(probed);
  probed.forEach((url) => {
    assert.ok(visibleUrls.has(url), "проба только для наблюдаемой станции: " + url);
  });
  assert.ok(uniq.size <= visibleUrls.size, "число проб не шире видимых строк");
});

test("(г) mode all: очередь получает все станции", async () => {
  resetEnvironment({ mode: "all", interval: 15 });
  const seeded = [];
  for (let i = 0; i < 5; i += 1) {
    seeded.push(addStation("All" + i, "https://example.com/all-" + i + ".mp3"));
  }
  bootHealth();
  await pumpBackground();

  const stats1 = health.schedulerStats();
  assert.strictEqual(stats1.autocheckMode, "all");
  assert.strictEqual(stats1.autocheckTimerMs, 15000);

  // Ни одной видимой строки — при mode=all проверяются все станции стора.
  MR.health.setObservableStations(null);
  probed.length = 0;

  await tick(16 * 1000);
  await pumpBackground();

  const allUrls = new Set(
    seeded.flatMap((station) => store.getStationUrls(station))
  );
  const uniq = new Set(probed);
  allUrls.forEach((url) => {
    assert.ok(uniq.has(url), "при mode=all проверена каждая станция: " + url);
  });
  // За время пумпа интервал тикает несколько раз — повторы допустимы,
  // но каждый URL проверяется хотя бы один раз (см. uniq выше).
  assert.ok(probed.length >= uniq.size, "прогоны идут без пустых тиков");
});

test("(е) смена интервала пересоздаёт таймер (один активный)", async () => {
  resetEnvironment({ mode: "visible", interval: 15 });
  addStation("Timer", "https://example.com/timer.mp3");
  bootHealth();
  await pumpBackground();

  let active = fakeTimers.intervalTimers();
  assert.strictEqual(active.length, 1, "ровно один интервал-таймер");
  assert.strictEqual(active[0].ms, 15000, "интервал 15 с");

  // Смена интервала: старый таймер снят, новый — один, с новым сроком.
  store.setAutocheckIntervalSec(45);
  await drain();
  active = fakeTimers.intervalTimers();
  assert.strictEqual(active.length, 1, "после смены интервала таймер по-прежнему один");
  assert.strictEqual(active[0].ms, 45000, "интервал пересоздан на 45 с");

  // Смена режима на off снимает таймер.
  store.setAutocheckMode("off");
  await drain();
  active = fakeTimers.intervalTimers();
  assert.strictEqual(active.length, 0, "при mode=off интервал-таймер снят");

  // Возврат режима возвращает таймер (интервал сохранён).
  store.setAutocheckMode("visible");
  await drain();
  active = fakeTimers.intervalTimers();
  assert.strictEqual(active.length, 1, "возврат режима восстанавливает таймер");
  assert.strictEqual(active[0].ms, 45000);
});

test("(ж) dispose снимает таймер", async () => {
  resetEnvironment({ mode: "visible", interval: 15 });
  addStation("Disp", "https://example.com/disp.mp3");
  bootHealth();
  await pumpBackground();

  assert.strictEqual(fakeTimers.intervalTimers().length, 1, "таймер был создан");
  health.dispose();
  assert.strictEqual(fakeTimers.intervalTimers().length, 0, "dispose снял интервал-таймер");
  assert.strictEqual(health.schedulerStats().autocheckTimerMs, 0);

  // После dispose время идёт — периодических прогонов нет.
  probed.length = 0;
  await tick(60 * 1000);
  assert.strictEqual(probed.length, 0, "после dispose нет периодических прогонов");
});

test("(з) perfMode глушит интервальный прогон", async () => {
  resetEnvironment({ mode: "visible", interval: 15 });
  const station = addStation("Perf", "https://example.com/perf.mp3");
  bootHealth();
  await pumpBackground();

  const visibleId = station.id;
  const visibleUrls = new Set(store.getStationUrls(station));
  MR.health.setObservableStations(new Map([[visibleId, { el: {}, visible: false }]]));
  MR.health.noteStationVisible(visibleId);

  store.setPerfMode(true);
  await drain();
  assert.strictEqual(fakeTimers.intervalTimers().length, 0, "в perfMode интервал-таймер снят");

  probed.length = 0;
  await tick(60 * 1000);
  assert.strictEqual(probed.length, 0, "в perfMode периодических прогонов нет");

  // Выход из режима возвращает таймер.
  store.setPerfMode(false);
  await drain();
  assert.strictEqual(fakeTimers.intervalTimers().length, 1, "после выхода таймер вернулся");
});

test("(з) тумблер autoHealthCheck глушит интервальный прогон", async () => {
  resetEnvironment({ mode: "all", interval: 15 });
  addStation("Toggle", "https://example.com/toggle.mp3");
  bootHealth();
  await pumpBackground();

  assert.strictEqual(fakeTimers.intervalTimers().length, 1, "таймер был создан");
  store.setAutoHealthCheck(false);
  await drain();
  assert.strictEqual(fakeTimers.intervalTimers().length, 0, "тумблер снял интервал-таймер");

  probed.length = 0;
  await tick(60 * 1000);
  assert.strictEqual(probed.length, 0, "при выключенном тумблере нет периодических прогонов");

  store.setAutoHealthCheck(true);
  await drain();
  assert.strictEqual(fakeTimers.intervalTimers().length, 1, "возврат тумблера восстановил таймер");
});

test("(бонус) непроверенная видимая станция проверяется сразу, без интервалов", async () => {
  resetEnvironment({ mode: "off", interval: 600 });
  bootHealth();
  await pumpBackground(); // стартовый прогон завершён, все проверены

  probed.length = 0;
  const late = addStation("Late", "https://example.com/late-visible.mp3");
  // Строка появилась на экране: непроверенная станция — сразу в очередь,
  // не дожидаясь ни debounce-прогона, ни интервалов.
  MR.health.setObservableStations(new Map([[late.id, { el: {}, visible: false }]]));
  MR.health.noteStationVisible(late.id);
  await tick(400);
  await drain();
  await drain();

  assert.ok(probed.indexOf("https://example.com/late-visible.mp3") !== -1,
    "непроверенная видимая станция проверяется сразу");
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
