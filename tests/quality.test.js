/**
 * tests/quality.test.js — выбор качества и экономия трафика (F2).
 * Запуск: node tests/quality.test.js
 *
 * Проверяется (сценарий приёмки §17):
 *  • для источников 320/128/64 при лимите 160 порядок: сначала 128, затем 64,
 *    320 — только крайним резервом (не пробуется, пока есть источники в лимите);
 *  • если источников в лимите нет — fallback на ближайший выше лимита
 *    с явным предупреждением (тост warning от audio.js);
 *  • ручной выбор URL — playbackOrder ставит его первым;
 *  • station.sources не переупорядочивается, health-массив остаётся в
 *    порядке ввода (соответствие index ↔ probe сохраняется);
 *  • снимок (serialize → hydrate) сохраняет режим/лимит/ручной URL,
 *    мусор отбрасывается;
 *  • «Авто» возвращает прежний порядок по убыванию битрейта.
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

global.window = global;
global.localStorage = createStorage();
global.addEventListener = function (type, handler) {
  (windowListeners[type] = windowListeners[type] || []).push(handler);
};
global.removeEventListener = function (type, handler) {
  const list = windowListeners[type] || [];
  const index = list.indexOf(handler);
  if (index !== -1) list.splice(index, 1);
};
Object.defineProperty(global, "navigator", {
  value: { onLine: true },
  configurable: true,
  writable: true,
});

/* Заглушка <audio>: play() успешен, currentSrc повторяет src. */
class FakeAudio {
  constructor() {
    this.handlers = {};
    this._src = "";
    this.currentSrc = "";
    this.volume = 1;
    this.preload = "";
    this.error = null;
    this.playCount = 0;
    FakeAudio.instances.push(this);
  }

  addEventListener(type, handler) {
    (this.handlers[type] = this.handlers[type] || []).push(handler);
  }

  emit(type) {
    (this.handlers[type] || []).slice().forEach((handler) => handler({ type: type }));
  }

  play() {
    this.playCount += 1;
    return Promise.resolve();
  }

  pause() {
    this.pauseCount = (this.pauseCount || 0) + 1;
  }
  load() {}

  removeAttribute(name) {
    if (name === "src") {
      this._src = "";
      this.currentSrc = "";
    }
  }

  get src() { return this._src; }
  set src(value) {
    this._src = value;
    this.currentSrc = value;
  }
}
FakeAudio.instances = [];

global.Audio = FakeAudio;

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/services/analyser.js",
  "js/services/audio.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();
MR.audio.init();

function lastAudio() {
  return FakeAudio.instances[FakeAudio.instances.length - 1];
}

/** Станция с источниками 320 / 128 / 64 (как в сценарии приёмки). */
function addLimitStation() {
  const result = store.addStation({
    name: "Лимитная",
    genre: "Test",
    emoji: "📻",
    sources: [
      { url: "https://example.com/q-320.mp3", bitrate: 320 },
      { url: "https://example.com/q-128.mp3", bitrate: 128 },
      { url: "https://example.com/q-64.mp3", bitrate: 64 },
    ],
  });
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  return result.station;
}

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name, error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

(async () => {
  console.log("\nКачество (F2)");

  await test("по умолчанию — «Лучшее», прежний порядок по убыванию битрейта", () => {
    store.resetAll();
    const station = addLimitStation();

    assert.deepStrictEqual(store.state.ui.quality, {
      mode: "auto",
      limitKbps: 0,
      manualUrl: null,
    });
    assert.deepStrictEqual(
      store.getPlaybackSources(station).map((source) => source.bitrate),
      [320, 128, 64]
    );
  });

  await test("лимит 160 при 320/128/64: сначала 128, затем 64, 320 — в конце", () => {
    store.resetAll();
    const station = addLimitStation();
    const before = station.sources.map((source) => ({ url: source.url, bitrate: source.bitrate }));

    const applied = store.setQuality({ mode: "limit", limitKbps: 160 });
    assert.deepStrictEqual(applied, { mode: "limit", limitKbps: 160, manualUrl: null });

    const ordered = store.getPlaybackSources(station);
    assert.deepStrictEqual(
      ordered.map((source) => source.bitrate),
      [128, 64, 320]
    );
    assert.deepStrictEqual(
      ordered.map((source) => source.url),
      [
        "https://example.com/q-128.mp3",
        "https://example.com/q-64.mp3",
        "https://example.com/q-320.mp3",
      ]
    );

    // station.sources не меняется: порядок ввода и соответствие health.
    assert.deepStrictEqual(
      station.sources.map((source) => ({ url: source.url, bitrate: source.bitrate })),
      before
    );
    // Индексы — позиции в исходном (вводном) массиве источников.
    assert.deepStrictEqual(ordered.map((source) => source.index), [1, 2, 0]);
  });

  await test("плейлист: getQualityPlan отличает источники в лимите и выше", () => {
    store.resetAll();
    const station = addLimitStation();
    store.setQuality({ mode: "limit", limitKbps: 160 });
    const plan = store.getQualityPlan(station);
    assert.strictEqual(plan.mode, "limit");
    assert.strictEqual(plan.limitKbps, 160);
    assert.strictEqual(plan.overLimitOnly, false);
    assert.deepStrictEqual(plan.inLimit.map((s) => s.bitrate), [128, 64]);
    assert.deepStrictEqual(plan.overLimit.map((s) => s.bitrate), [320]);
  });

  await test("playStation при лимите 160 пробует 128, затем 64, и не трогает 320", async () => {
    store.resetAll();
    const station = addLimitStation();
    store.setQuality({ mode: "limit", limitKbps: 160 });

    const savedRetry = MR.config.audio.retryDelayMs;
    MR.config.audio.retryDelayMs = 15;
    try {
      MR.audio.playStation(station.id);
      let audio = lastAudio();
      assert.strictEqual(store.state.playback.status, "connecting");
      assert.strictEqual(audio.src, "https://example.com/q-128.mp3", "первым — 128");
      assert.strictEqual(store.state.playback.bitrate, 128);

      // 128 не ответил — следующий в лимите: 64.
      audio.emit("error");
      await sleep(40);
      assert.strictEqual(store.state.playback.status, "connecting");
      audio = lastAudio();
      assert.strictEqual(audio.src, "https://example.com/q-64.mp3", "вторым — 64");
      assert.strictEqual(store.state.playback.bitrate, 64);

      MR.audio.stop();
    } finally {
      MR.config.audio.retryDelayMs = savedRetry;
    }
  });

  await test("выход за лимит: warning-тост, источник выше лимита явно назван", async () => {
    store.resetAll();
    const station = addLimitStation();
    store.setQuality({ mode: "limit", limitKbps: 160 });

    const notices = [];
    const off = store.on("notice", (notice) => notices.push(notice));

    const savedRetry = MR.config.audio.retryDelayMs;
    MR.config.audio.retryDelayMs = 15;
    try {
      MR.audio.playStation(station.id);
      let audio = lastAudio();

      // 128 и 64 не отвечают — вынужденный выход за лимит: 320.
      audio.emit("error");
      await sleep(40);
      audio = lastAudio();
      audio.emit("error");
      await sleep(40);
      audio = lastAudio();
      audio.emit("playing");
      assert.strictEqual(store.state.playback.status, "playing");
      assert.strictEqual(audio.src, "https://example.com/q-320.mp3", "последним — 320");
      assert.strictEqual(store.state.playback.bitrate, 320);

      const overLimitNotice = notices.find(
        (notice) => notice.level === "warning" && /выше лимита/.test(notice.message)
      );
      assert.ok(overLimitNotice, "предупреждение о выходе за лимит показано");
      assert.ok(/160/.test(overLimitNotice.message), "лимит назван");
      assert.ok(/320 kbps/.test(overLimitNotice.message), "битрейт назван");
      assert.ok(/Лимитная/.test(overLimitNotice.message), "станция названа");

      // Предупреждение одно на запуск, не по кругу.
      const warnings = notices.filter(
        (notice) => notice.level === "warning" && /выше лимита/.test(notice.message)
      );
      assert.strictEqual(warnings.length, 1, "тост один");

      MR.audio.stop();
    } finally {
      MR.config.audio.retryDelayMs = savedRetry;
      off();
    }
  });

  await test("источников в лимите нет: fallback выше лимита с предупреждением", async () => {
    store.resetAll();
    const result = store.addStation({
      name: "Только высокая",
      genre: "Test",
      emoji: "📻",
      sources: [
        { url: "https://example.com/only-256.mp3", bitrate: 256 },
        { url: "https://example.com/only-512.mp3", bitrate: 512 },
      ],
    });
    assert.strictEqual(result.ok, true);
    const station = result.station;

    store.setQuality({ mode: "limit", limitKbps: 160 });
    const plan = store.getQualityPlan(station);
    assert.strictEqual(plan.overLimitOnly, true, "в лимите пусто");
    assert.deepStrictEqual(plan.inLimit, []);

    // Ближайший к лимиту первым: 256, затем 512.
    assert.deepStrictEqual(
      store.getPlaybackSources(station).map((source) => source.bitrate),
      [256, 512]
    );

    const notices = [];
    const off = store.on("notice", (notice) => notices.push(notice));
    try {
      MR.audio.playStation(station.id);
      const audio = lastAudio();
      assert.strictEqual(audio.src, "https://example.com/only-256.mp3");
      const warning = notices.find(
        (notice) => notice.level === "warning" && /выше лимита/.test(notice.message)
      );
      assert.ok(warning, "предупреждение о выходе за лимит сразу при запуске");
      MR.audio.stop();
    } finally {
      off();
    }
  });

  await test("ручной выбор URL: playbackOrder ставит его первым, playback играет его", async () => {
    store.resetAll();
    const station = addLimitStation();
    const before = station.sources.map((source) => ({ url: source.url, bitrate: source.bitrate }));

    const applied = store.setQuality({
      mode: "manual",
      manualUrl: "https://example.com/q-64.mp3",
    });
    assert.deepStrictEqual(applied, {
      mode: "manual",
      limitKbps: 0,
      manualUrl: "https://example.com/q-64.mp3",
    });

    const ordered = store.getPlaybackSources(station);
    assert.strictEqual(ordered[0].url, "https://example.com/q-64.mp3");
    assert.strictEqual(ordered[0].index, 2, "индекс — позиция в исходном массиве");
    assert.deepStrictEqual(
      ordered.slice(1).map((source) => source.bitrate),
      [320, 128],
      "остальные — по убыванию битрейта"
    );
    assert.deepStrictEqual(
      station.sources.map((source) => ({ url: source.url, bitrate: source.bitrate })),
      before,
      "station.sources не тронут"
    );

    MR.audio.playStation(station.id);
    const audio = lastAudio();
    assert.strictEqual(audio.src, "https://example.com/q-64.mp3", "playback с ручного URL");
    assert.strictEqual(store.state.playback.bitrate, 64);
    assert.ok(
      /выбранный источник/.test(store.state.playback.sourceLabel),
      "подпись: " + store.state.playback.sourceLabel
    );
    MR.audio.stop();
  });

  await test("ручной URL чужой станции отклоняется", () => {
    store.resetAll();
    const station = addLimitStation();
    const other = store.addStation({
      name: "Другая",
      genre: "Test",
      emoji: "📻",
      sources: [{ url: "https://example.com/other.mp3", bitrate: 96 }],
    });
    assert.strictEqual(other.ok, true);

    const applied = store.setQuality({ mode: "manual", manualUrl: "https://example.com/other.mp3" });
    assert.strictEqual(applied.mode, "manual");
    assert.strictEqual(applied.manualUrl, "https://example.com/other.mp3", "URL принадлежит одной из станций");

    // URL, которого нет ни у одной станции, — сброс в null.
    const rejected = store.setQuality({
      mode: "manual",
      manualUrl: "https://example.com/no-such-url.mp3",
    });
    assert.strictEqual(rejected.mode, "manual");
    assert.strictEqual(rejected.manualUrl, null, "неизвестный URL не закрепляется");

    // Порядок возвращается к обычному.
    assert.deepStrictEqual(
      store.getPlaybackSources(station).map((source) => source.bitrate),
      [320, 128, 64]
    );
  });

  await test("смена режима в «Авто» возвращает прежний порядок", () => {
    store.resetAll();
    const station = addLimitStation();

    store.setQuality({ mode: "limit", limitKbps: 160 });
    assert.deepStrictEqual(
      store.getPlaybackSources(station).map((source) => source.bitrate),
      [128, 64, 320]
    );

    store.setQuality({ mode: "auto" });
    assert.deepStrictEqual(
      store.getPlaybackSources(station).map((source) => source.bitrate),
      [320, 128, 64]
    );
  });

  await test("снимок сохраняет качество, reload восстанавливает режим и лимит", () => {
    store.resetAll();
    addLimitStation();
    store.setQuality({ mode: "limit", limitKbps: 96 });

    const snapshot = store.serialize();
    assert.strictEqual(snapshot.ui.quality.mode, "limit");
    assert.strictEqual(snapshot.ui.quality.limitKbps, 96);
    assert.strictEqual(snapshot.ui.quality.manualUrl, null);

    store.hydrate(snapshot);
    assert.deepStrictEqual(store.state.ui.quality, {
      mode: "limit",
      limitKbps: 96,
      manualUrl: null,
    });
  });

  await test("снимок сохраняет ручной URL, reload восстанавливает его", () => {
    store.resetAll();
    const station = addLimitStation();
    store.setQuality({ mode: "manual", manualUrl: "https://example.com/q-128.mp3" });

    const snapshot = store.serialize();
    assert.strictEqual(snapshot.ui.quality.manualUrl, "https://example.com/q-128.mp3");

    store.hydrate(snapshot);
    assert.deepStrictEqual(store.state.ui.quality, {
      mode: "manual",
      limitKbps: 0,
      manualUrl: "https://example.com/q-128.mp3",
    });

    const ordered = store.getPlaybackSources(station);
    assert.strictEqual(ordered[0].url, "https://example.com/q-128.mp3");
  });

  await test("hydrate валидирует качество: мусор → «Авто», битый URL сбрасывается", () => {
    store.resetAll();
    addLimitStation();

    store.hydrate({
      app: "MultiRadio",
      version: 2,
      stations: store.serialize().stations,
      ui: { quality: { mode: "turbo", limitKbps: -5, manualUrl: "javascript:alert(1)" } },
    });
    assert.deepStrictEqual(store.state.ui.quality, {
      mode: "auto",
      limitKbps: 0,
      manualUrl: null,
    });

    // manualUrl, которого нет у станций — сброс в null.
    store.hydrate({
      app: "MultiRadio",
      version: 2,
      stations: store.serialize().stations,
      ui: { quality: { mode: "manual", manualUrl: "https://example.com/unknown.mp3" } },
    });
    assert.strictEqual(store.state.ui.quality.mode, "manual");
    assert.strictEqual(store.state.ui.quality.manualUrl, null);
  });

  await test("setQuality игнорирует неверные значения и не шумит событиями", () => {
    store.resetAll();
    addLimitStation();
    store.setQuality({ mode: "limit", limitKbps: 160 });

    // Неизвестный режим и мусорный лимит не меняют текущее состояние.
    let events = 0;
    const off = store.on("ui", () => { events += 1; });

    const same = store.setQuality({ mode: "unknown-mode", limitKbps: "abc" });
    assert.deepStrictEqual(same, { mode: "limit", limitKbps: 160, manualUrl: null });
    assert.strictEqual(events, 0, "без изменений нет события");

    // Повторная установка того же качества — тоже без события.
    store.setQuality({ mode: "limit", limitKbps: 160 });
    assert.strictEqual(events, 0);

    off();

    const changed = store.setQuality({ mode: "limit", limitKbps: 320 });
    assert.deepStrictEqual(changed, { mode: "limit", limitKbps: 320, manualUrl: null });
  });

  await test("лимит не ломает соответствие health (sources-массив станции не тронут)", () => {
    store.resetAll();
    const station = addLimitStation();
    store.setQuality({ mode: "limit", limitKbps: 64 });

    // Health пишется в порядке ввода — как station.sources.
    store.setHealth(station.id, {
      sources: [
        { ok: false, reason: "media-error" },
        { ok: false, reason: "media-error" },
        { ok: true, reason: null },
      ],
      checkedAt: Date.now(),
    });

    const health = store.getHealth(station.id);
    assert.deepStrictEqual(
      health.sources.map((probe) => probe.ok),
      [false, false, true]
    );

    // При этом порядок воспроизведения — 64 первым (он и живой).
    const ordered = store.getPlaybackSources(station);
    assert.strictEqual(ordered[0].bitrate, 64);
    assert.strictEqual(ordered[0].index, 2);
    // probe[2] соответствует источнику 64 — соответствие сохранено.
    assert.strictEqual(health.sources[ordered[0].index].ok, true);
  });

  await test("неизвестный битрейт (0) не считается выше лимита", () => {
    store.resetAll();
    const result = store.addStation({
      name: "Неизвестный битрейт",
      genre: "Test",
      emoji: "📻",
      sources: [
        { url: "https://example.com/unk-1.mp3", bitrate: 320 },
        { url: "https://example.com/unk-2.mp3", bitrate: 0 },
      ],
    });
    assert.strictEqual(result.ok, true);

    store.setQuality({ mode: "limit", limitKbps: 128 });
    const ordered = store.getPlaybackSources(result.station);
    assert.deepStrictEqual(ordered.map((source) => source.bitrate), [0, 320]);
    assert.strictEqual(ordered[0].url, "https://example.com/unk-2.mp3");
  });

  store.saveNow();
  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
