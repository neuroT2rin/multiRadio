/**
 * tests/audio.test.js — автоповтор потока при возвращении сети без браузера.
 * Запуск: node tests/audio.test.js
 *
 * Проверяется: ошибка всех источников переводит плеер в `error`, событие
 * `online` при `navigator.onLine === true` повторяет ту же станцию, офлайн и
 * ручная остановка повтор не запускают, `dispose()` снимает слушатель;
 * `cancelPendingStart()` (таймер сна) отменяет connect-фазу и автоповтор —
 * поздний `onPlaying` и событие `online` тишину не нарушают, играющий эфир
 * и пауза не затрагиваются.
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

/* Заглушка <audio>: play() успешен, currentSrc повторяет src. B6: позиция
   currentTime управляется извне (advance) — «поток завис» означает, что
   позиция стоит и timeupdate не приходит, как у реального элемента. */
class FakeAudio {
  constructor() {
    this.handlers = {};
    this._src = "";
    this.currentSrc = "";
    this.volume = 1;
    this.preload = "";
    this.error = null;
    this.playCount = 0;
    this.pauseCount = 0;
    this._currentTime = 0;
    FakeAudio.instances.push(this);
  }

  get currentTime() { return this._currentTime; }
  set currentTime(value) { this._currentTime = Number(value) || 0; }

  /** Сдвигает позицию (секунды) — «звук идёт» (для живых сценариев). */
  advance(seconds) {
    this._currentTime += Number(seconds) || 0;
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
    this.pauseCount += 1;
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dispatchOnline() {
  (windowListeners.online || []).slice().forEach((handler) => handler({ type: "online" }));
}

function lastAudio() {
  return FakeAudio.instances[FakeAudio.instances.length - 1];
}

function addTestStation() {
  const result = store.addStation({
    name: "Тестовая",
    genre: "Test",
    emoji: "📻",
    sources: [{ url: "https://example.com/test-retry.mp3", bitrate: 128 }],
  });
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  return result.station;
}

let passed = 0;
const failures = [];

/** Настоящий Math.random — некоторые проверки подменяют его на детерминированный. */
const savedRandom = Math.random;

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

(async () => {
  console.log("\nAudio retry");

  await test("ошибка всех источников и повтор при возвращении сети", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const station = addTestStation();

    MR.audio.playStation(station.id);
    const audio = lastAudio();
    assert.strictEqual(store.state.playback.status, "connecting");
    assert.strictEqual(audio.src, station.sources[0].url);

    audio.emit("error");
    assert.strictEqual(store.state.playback.status, "error");
    assert.strictEqual(store.state.playback.stationId, station.id);

    // Событие online, пока браузер считает сеть офлайн, повтор не запускает.
    global.navigator.onLine = false;
    dispatchOnline();
    await sleep(500);
    assert.strictEqual(store.state.playback.status, "error");

    // Сеть вернулась — тот же поток пробуется снова.
    const notices = [];
    const off = store.on("notice", (notice) => notices.push(notice));
    global.navigator.onLine = true;
    dispatchOnline();
    await sleep(500);
    off();

    assert.strictEqual(store.state.playback.status, "connecting");
    assert.strictEqual(store.state.playback.stationId, station.id);
    assert.ok(notices.some((notice) => /Сеть вернулась/.test(notice.message)));
    assert.ok(lastAudio().playCount >= 2, "play() вызван повторно");

    // После ручной остановки событие online ничего не перезапускает.
    MR.audio.stop();
    assert.strictEqual(store.state.playback.status, "idle");
    dispatchOnline();
    await sleep(500);
    assert.strictEqual(store.state.playback.status, "idle");
  });

  await test("зависший поток переключается на резерв, а быстрый возврат отменяет переключение", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const config = MR.config;
    const savedStall = config.audio.stallTimeoutMs;
    const savedRetry = config.audio.retryDelayMs;
    const savedGrace = config.audio.livenessGraceMs;
    config.audio.stallTimeoutMs = 60;
    config.audio.retryDelayMs = 20;
    config.audio.livenessGraceMs = 20;
    const resumeAudioConfig = () => {
      config.audio.stallTimeoutMs = savedStall;
      config.audio.retryDelayMs = savedRetry;
      config.audio.livenessGraceMs = savedGrace;
    };

    try {
      const result = store.addStation({
        name: "Зависшая",
        genre: "Test",
        emoji: "📻",
        sources: [
          { url: "https://example.com/stall-high.mp3", bitrate: 256 },
          { url: "https://example.com/stall-low.mp3", bitrate: 128 },
        ],
      });
      assert.strictEqual(result.ok, true);
      const station = result.station;

      MR.audio.playStation(station.id);
      let audio = lastAudio();
      audio.emit("playing");
      assert.strictEqual(store.state.playback.urlIndex, 0);

      // Настоящее зависание: позиция стоит, timeupdate не приходит —
      // гейт живости пропускает сигнал, переводит в buffering и включает
      // сторож зависания.
      audio.emit("waiting");
      await sleep(60);
      assert.strictEqual(store.state.playback.status, "buffering", "гейт пропустил настоящий waiting");
      await sleep(100);
      assert.strictEqual(store.state.playback.urlIndex, 1, "перешли на резерв");
      assert.strictEqual(store.state.playback.status, "connecting");

      // Быстрый возврат потока до таймаута: резерв не включается.
      MR.audio.playStation(station.id, { urlIndex: 0 });
      audio = lastAudio();
      audio.emit("playing");
      // Спуриозный waiting при живом звуке: позиция движется — сторож не
      // взводится, резерв не включается (B6).
      audio.advance(0.5);
      audio.emit("timeupdate");
      audio.emit("waiting");
      await sleep(20);
      audio.advance(0.5);
      audio.emit("timeupdate");
      audio.emit("playing");
      await sleep(120);
      assert.strictEqual(store.state.playback.urlIndex, 0);
      assert.strictEqual(store.state.playback.status, "playing");
    } finally {
      resumeAudioConfig();
      MR.audio.stop();
    }
  });

  await test("плавное затухание: завершение, отмена и восстановление громкости", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const station = addTestStation();

    // Затухание до нуля вызывает колбэк с true и не меняет сохранённую громкость.
    MR.audio.playStation(station.id);
    const audio = lastAudio();
    audio.emit("playing");
    assert.strictEqual(store.state.playback.status, "playing");

    const finished = [];
    MR.audio.fadeOut(200, (completed) => finished.push(completed));
    assert.strictEqual(MR.audio.isFading, true);
    await sleep(360);
    assert.deepStrictEqual(finished, [true]);
    assert.strictEqual(MR.audio.isFading, false);
    assert.ok(audio.volume < 0.01, "громкость элемента у нуля: " + audio.volume);
    assert.strictEqual(store.state.volume, 0.8);

    // Новый запуск возвращает громкость из state.
    MR.audio.playStation(station.id);
    assert.ok(Math.abs(lastAudio().volume - 0.8) < 0.01, "громкость восстановлена");
    lastAudio().emit("playing");

    // Отмена (в т.ч. паузой) сообщает false и сразу возвращает громкость.
    const cancelled = [];
    MR.audio.fadeOut(3000, (completed) => cancelled.push(completed));
    await sleep(150);
    assert.ok(lastAudio().volume < 0.8, "звук успел затихнуть");
    MR.audio.cancelFade();
    assert.deepStrictEqual(cancelled, [false]);
    assert.ok(Math.abs(lastAudio().volume - 0.8) < 0.01, "громкость вернулась");
    assert.strictEqual(MR.audio.isFading, false);

    const cancelledByPause = [];
    MR.audio.fadeOut(3000, (completed) => cancelledByPause.push(completed));
    await sleep(120);
    MR.audio.pause();
    assert.deepStrictEqual(cancelledByPause, [false]);
    assert.strictEqual(store.state.playback.status, "paused");
    assert.ok(Math.abs(lastAudio().volume - 0.8) < 0.01, "громкость вернулась после паузы");
  });

  await test("сброс playback в idle с другим stationId (hydrate/импорт) останавливает звук", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const station = addTestStation();

    MR.audio.playStation(station.id);
    const audio = lastAudio();
    audio.emit("playing");
    assert.strictEqual(store.state.playback.status, "playing");
    const pausesBefore = audio.pauseCount || 0;

    // Импорт/сброс с recent оставляет stationId последней станции, но статус idle.
    store.setPlayback({
      status: "idle", stationId: "fip", urlIndex: 0, url: "",
      bitrate: null, sourceLabel: "", isPlaying: false, error: null,
    });

    assert.ok((audio.pauseCount || 0) > pausesBefore, "звук остановлен");
    assert.strictEqual(audio.src, "", "src снят");
    assert.strictEqual(store.state.playback.stationId, "fip");
  });

  await test("случайная станция выбирается из видимого списка и не повторяет текущую", () => {
    store.resetAll();
    global.navigator.onLine = true;
    const savedRandom = Math.random;
    Math.random = () => 0;

    try {
      MR.audio.random();
      const first = store.state.playback.stationId;
      const visible = store.getVisibleStations();
      assert.ok(visible.some((station) => station.id === first), "первая из видимого списка");

      MR.audio.random();
      const second = store.state.playback.stationId;
      assert.ok(second && second !== first, "текущая станция не повторяется");

      // Минималистичный режим сужает список до избранного.
      store.setPerfMode(true);
      store.toggleFavorite("groove-salad");
      MR.audio.random();
      assert.strictEqual(store.state.playback.stationId, "groove-salad");
    } finally {
      store.setPerfMode(false);
      Math.random = savedRandom;
      MR.audio.stop();
    }
  });

  await test("отложенный переход на резерв отменяется новым запуском станции", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const savedRetry = MR.config.audio.retryDelayMs;
    MR.config.audio.retryDelayMs = 40;
    try {
      const result = store.addStation({
        name: "Два потока",
        genre: "Test",
        emoji: "📻",
        sources: [
          { url: "https://example.com/retry-a.mp3", bitrate: 256 },
          { url: "https://example.com/retry-b.mp3", bitrate: 128 },
        ],
      });
      assert.strictEqual(result.ok, true);
      const station = result.station;

      MR.audio.playStation(station.id);
      lastAudio().emit("error");
      assert.strictEqual(store.state.playback.status, "connecting");

      // Пользователь сам запускает станцию заново до срабатывания таймера.
      MR.audio.playStation(station.id, { urlIndex: 0 });
      await sleep(120);
      assert.strictEqual(store.state.playback.urlIndex, 0, "старый таймер не переключил резерв");
      assert.strictEqual(store.state.playback.status, "connecting");
      MR.audio.stop();
    } finally {
      MR.config.audio.retryDelayMs = savedRetry;
    }
  });

  await test("возобновление с паузы ставит «connecting» и сторожа зависания", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const savedConnect = MR.config.audio.connectTimeoutMs;
    MR.config.audio.connectTimeoutMs = 50;
    try {
      const station = addTestStation();
      MR.audio.playStation(station.id);
      let audio = lastAudio();
      audio.emit("playing");
      MR.audio.pause();
      assert.strictEqual(store.state.playback.status, "paused");

      MR.audio.toggle();
      assert.strictEqual(store.state.playback.status, "connecting", "возобновление не залипает в паузе");
      audio = lastAudio();
      audio.emit("waiting");
      assert.strictEqual(store.state.playback.status, "buffering");
      await sleep(110);
      // Сторож сработал: без резерва и без Web Audio — честная ошибка, а не вечная пауза.
      assert.strictEqual(store.state.playback.status, "error");
      MR.audio.stop();
    } finally {
      MR.config.audio.connectTimeoutMs = savedConnect;
    }
  });

  await test("выключение режима совместимости снова поднимает Web Audio", () => {
    store.resetAll();
    function fakeNode() {
      return {
        gain: { value: 1, setTargetAtTime() {} },
        frequency: { value: 0 },
        Q: { value: 0 },
        fftSize: 0,
        smoothingTimeConstant: 0,
        connect() {},
        disconnect() {},
      };
    }
    function FakeContext() {
      this.currentTime = 0;
      this.state = "running";
      this.destination = {};
      this.createMediaElementSource = () => fakeNode();
      this.createGain = () => fakeNode();
      this.createAnalyser = () => fakeNode();
      this.createBiquadFilter = () => fakeNode();
      this.resume = () => Promise.resolve();
      this.close = () => Promise.resolve();
    }
    delete global.AudioContext;
    try {
      const station = addTestStation();
      MR.audio.playStation(station.id);
      assert.strictEqual(MR.audio.isCompat, true, "без AudioContext включился compat");
      assert.strictEqual(MR.audio.isGraphReady, false);

      // Браузер «научился» Web Audio: пользователь снимает режим совместимости.
      global.AudioContext = FakeContext;
      store.setCompatMode(false);
      assert.strictEqual(MR.audio.isCompat, false, "compat выключен пользователем");
      assert.strictEqual(MR.audio.isGraphReady, true, "граф собрался заново");
      MR.audio.stop();
    } finally {
      delete global.AudioContext;
      store.setCompatMode(true);
    }
  });

  await test("затухание отдаёт множитель громкости для шины буфера", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const station = addTestStation();
    MR.audio.playStation(station.id);
    lastAudio().emit("playing");

    MR.audio.fadeOut(200, () => {});
    await sleep(120);
    const factor = MR.audio.getFadeFactor();
    assert.ok(typeof factor === "number" && factor >= 0 && factor < 0.85, "множитель затухания: " + factor);
    MR.audio.cancelFade();
    assert.strictEqual(MR.audio.getFadeFactor(), 1);
    MR.audio.stop();
  });

  await test("автоповтор после ошибки: нарастающие задержки, лимит и отмена паузой", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const savedDelays = MR.config.audio.reconnectDelaysMs;
    MR.config.audio.reconnectDelaysMs = [30, 60];
    try {
      const station = addTestStation();
      MR.audio.playStation(station.id);
      lastAudio().emit("error");
      assert.strictEqual(store.state.playback.status, "error");
      assert.strictEqual(lastAudio().playCount, 1);

      await sleep(50);
      assert.strictEqual(store.state.playback.status, "connecting", "первый автоповтор");
      assert.strictEqual(lastAudio().playCount, 2);

      lastAudio().emit("error");
      await sleep(90);
      assert.strictEqual(store.state.playback.status, "connecting", "второй автоповтор");
      assert.strictEqual(lastAudio().playCount, 3);

      lastAudio().emit("error");
      assert.strictEqual(store.state.playback.status, "error");
      await sleep(110);
      assert.strictEqual(store.state.playback.status, "error", "лимит попыток исчерпан");
      assert.strictEqual(lastAudio().playCount, 3, "лишних запусков нет");

      // Ручной запуск снова даёт серию повторов, пауза её отменяет.
      MR.audio.playStation(station.id);
      lastAudio().emit("error");
      MR.audio.pause();
      await sleep(60);
      assert.strictEqual(store.state.playback.status, "paused", "пауза отменила повтор");
      assert.strictEqual(lastAudio().playCount, 4, "после паузы автоповтора нет");
      MR.audio.stop();
    } finally {
      MR.config.audio.reconnectDelaysMs = savedDelays;
    }
  });

  await test("dispose снимает слушатель online и отменяет отложенный повтор", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const station = addTestStation();

    MR.audio.playStation(station.id);
    lastAudio().emit("error");
    assert.strictEqual(store.state.playback.status, "error");

    dispatchOnline();
    MR.audio.dispose();
    assert.strictEqual((windowListeners.online || []).length, 0);

    await sleep(500);
    assert.strictEqual(store.state.playback.status, "error");
    assert.strictEqual(store.state.playback.stationId, station.id);
  });

  await test("cancelPendingStart при connecting: поздний onPlaying не включает звук", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const station = addTestStation();

    MR.audio.playStation(station.id);
    const audio = lastAudio();
    assert.strictEqual(store.state.playback.status, "connecting");
    const pausesBefore = audio.pauseCount || 0;
    assert.strictEqual(MR.audio.cancelPendingStart(), true, "отмена применена");
    assert.strictEqual(store.state.playback.status, "idle");
    assert.strictEqual(store.state.playback.isPlaying, false);
    assert.strictEqual(store.state.playback.error, null);

    // Поздний ответ потока после отмены: тишина до ручного ▶.
    audio.emit("playing");
    assert.strictEqual(store.state.playback.status, "idle", "поздний onPlaying игнорирован");
    assert.strictEqual(store.state.playback.isPlaying, false);
    assert.strictEqual(store.state.playback.stationId, station.id, "имя станции осталось на карточке");
    assert.strictEqual(audio.src, "", "src снят — поток не грузится в фоне");
    assert.ok((audio.pauseCount || 0) > pausesBefore, "элемент поставлен на паузу");

    // Новый запуск сбрасывает отмену: эфир включается как обычно.
    MR.audio.playStation(station.id);
    assert.strictEqual(store.state.playback.status, "connecting");
    lastAudio().emit("playing");
    assert.strictEqual(store.state.playback.status, "playing");
    MR.audio.stop();
  });

  await test("cancelPendingStart при error: событие online не включает звук", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const savedDelays = MR.config.audio.reconnectDelaysMs;
    MR.config.audio.reconnectDelaysMs = [30, 60];
    try {
      const station = addTestStation();

      MR.audio.playStation(station.id);
      lastAudio().emit("error");
      assert.strictEqual(store.state.playback.status, "error", "ошибка всех источников");
      const playCountAfterError = lastAudio().playCount;

      // Отмена во время отложенного автоповтора (reconnectTimer ещё живёт).
      assert.strictEqual(MR.audio.cancelPendingStart(), true);
      assert.strictEqual(store.state.playback.status, "idle");

      await sleep(80);
      assert.strictEqual(store.state.playback.status, "idle", "автоповтор отменён — эфир не включился");
      assert.strictEqual(lastAudio().playCount, playCountAfterError, "play() не вызывался");

      // Возврат сети при error не запускает onOnlineRetry после отмены
      // (playback уже в idle) — тишина сохраняется.
      MR.audio.playStation(station.id);
      lastAudio().emit("error");
      assert.strictEqual(store.state.playback.status, "error");
      MR.audio.cancelPendingStart();
      global.navigator.onLine = true;
      dispatchOnline();
      await sleep(500);
      assert.strictEqual(store.state.playback.status, "idle", "online после отмены не включает звук");
      MR.audio.stop();
    } finally {
      MR.config.audio.reconnectDelaysMs = savedDelays;
    }
  });

  await test("cancelPendingStart не трогает играющий эфир и паузу", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const station = addTestStation();

    MR.audio.playStation(station.id);
    const audio = lastAudio();
    audio.emit("playing");
    assert.strictEqual(store.state.playback.status, "playing");
    assert.strictEqual(MR.audio.cancelPendingStart(), false, "играющий эфир не отменяется");
    assert.strictEqual(store.state.playback.status, "playing");
    assert.strictEqual(store.state.playback.isPlaying, true);

    MR.audio.pause();
    assert.strictEqual(store.state.playback.status, "paused");
    assert.strictEqual(MR.audio.cancelPendingStart(), false, "пауза не отменяется");
    assert.strictEqual(store.state.playback.status, "paused");
    assert.strictEqual(audio.src, station.sources[0].url, "src паузы сохранён");

    MR.audio.stop();
    assert.strictEqual(MR.audio.cancelPendingStart(), true, "после stop отмена безопасна");
  });

  await test("лимит качества: 128 первым, 320 — только после отказа 64 (F2)", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const savedRetry = MR.config.audio.retryDelayMs;
    MR.config.audio.retryDelayMs = 20;
    try {
      const result = store.addStation({
        name: "Лимит качества",
        genre: "Test",
        emoji: "📻",
        sources: [
          { url: "https://example.com/ql-320.mp3", bitrate: 320 },
          { url: "https://example.com/ql-128.mp3", bitrate: 128 },
          { url: "https://example.com/ql-64.mp3", bitrate: 64 },
        ],
      });
      assert.strictEqual(result.ok, true);
      const station = result.station;

      store.setQuality({ mode: "limit", limitKbps: 160 });

      MR.audio.playStation(station.id);
      let audio = lastAudio();
      assert.strictEqual(audio.src, "https://example.com/ql-128.mp3", "в лимите первым — 128");
      assert.strictEqual(store.state.playback.bitrate, 128);
      assert.ok(
        /лучший источник/.test(store.state.playback.sourceLabel),
        "подпись в лимите: " + store.state.playback.sourceLabel
      );

      // 128 не отвечает — следующий в лимите: 64, не 320.
      audio.emit("error");
      await sleep(60);
      assert.strictEqual(store.state.playback.status, "connecting");
      audio = lastAudio();
      assert.strictEqual(audio.src, "https://example.com/ql-64.mp3", "вторым — 64, не 320");

      // 64 не отвечает — вынужденный выход за лимит: 320 + warning-тост.
      const notices = [];
      const off = store.on("notice", (notice) => notices.push(notice));
      try {
        audio.emit("error");
        await sleep(60);
        audio = lastAudio();
        assert.strictEqual(audio.src, "https://example.com/ql-320.mp3", "последним — 320");
        const warning = notices.find(
          (notice) => notice.level === "warning" && /выше лимита/.test(notice.message)
        );
        assert.ok(warning, "предупреждение о выходе за лимит");
        assert.ok(
          /выше лимита/.test(store.state.playback.sourceLabel),
          "подпись источника: " + store.state.playback.sourceLabel
        );
      } finally {
        off();
      }

      // «Авто» возвращает прежний порядок: 320 первым.
      store.setQuality({ mode: "auto" });
      MR.audio.playStation(station.id, { urlIndex: 0 });
      assert.strictEqual(lastAudio().src, "https://example.com/ql-320.mp3", "«Авто»: 320 первым");
      MR.audio.stop();
    } finally {
      MR.config.audio.retryDelayMs = savedRetry;
    }
  });

  
  /* ------------------------------------------------------------------------
     A4 вЂ” РїРѕСЂСЏРґРѕРє РїР°РЅРµР»Рё Рё Р°СЂР±РёС‚СЂР°Р¶ СЃР»С‹С€РёРјС‹С… РёСЃС‚РѕС‡РЅРёРєРѕРІ (A1).
     ------------------------------------------------------------------------ */

  function makeOwnerStub(key) {
    const owner = {
      key: key,
      stoppedCount: 0,
      active: false,
      isActive() { return owner.active; },
      stop() { owner.stoppedCount += 1; owner.active = false; },
    };
    return owner;
  }

  await test("A4: next/prev/random РёРґСѓС‚ РїРѕ РїРѕСЂСЏРґРєСѓ РѕС‚РєСЂС‹С‚РѕР№ РїР°РЅРµР»Рё", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    Math.random = savedRandom;

    // РџР°РЅРµР»СЊ СЃ Р°РєС‚РёРІРЅС‹Рј РїРѕРёСЃРєРѕРј СЃРѕРґРµСЂР¶РёС‚ С‚РѕР»СЊРєРѕ СЃРѕРІРїР°РІС€РёРµ СЃС‚Р°РЅС†РёРё.
    store.setFilters({ query: "fip" });
    const visible = store.getVisibleStations();
    assert.ok(visible.length >= 1, "РїРѕРёСЃРє РЅР°С…РѕРґРёС‚ СЃС‚Р°РЅС†РёРё");
    assert.strictEqual(visible.length, store.getPanelStations().length, "РїР°РЅРµР»СЊ = РІРёРґРёРјС‹Р№ СЃРїРёСЃРѕРє");

    // РўРµРєСѓС‰РµР№ СЃС‚Р°РЅС†РёРё РЅРµС‚ вЂ” next Р±РµСЂС‘С‚ РїРµСЂРІСѓСЋ РїР°РЅРµР»Рё.
    MR.audio.next();
    assert.strictEqual(store.state.playback.stationId, visible[0].id, "next Р±РµР· С‚РµРєСѓС‰РµР№ Р±РµСЂС‘С‚ РїРµСЂРІСѓСЋ РїР°РЅРµР»Рё");

    // РўРµРєСѓС‰Р°СЏ СЃС‚Р°РЅС†РёСЏ РІРЅРµ РїР°РЅРµР»Рё (РїРѕРёСЃРє СЃСѓР·РёР»СЃСЏ): next РЅР°С‡РёРЅР°РµС‚ СЃ РїРµСЂРІРѕР№.
    store.setFilters({ query: "groove" });
    assert.strictEqual(store.getPanelStations().length, 1, "РїР°РЅРµР»СЊ СЃСѓР·РёР»Р°СЃСЊ РґРѕ РѕРґРЅРѕР№");
    MR.audio.next();
    assert.strictEqual(store.state.playback.stationId, "groove-salad", "next РІРЅРµ СЃРїРёСЃРєР° РЅР°С‡РёРЅР°РµС‚ СЃ РїРµСЂРІРѕР№ РїР°РЅРµР»Рё");

    // РџР°РЅРµР»СЊ Р±РµР· С„РёР»СЊС‚СЂРѕРІ: next СЃРґРІРёРіР°РµС‚ РІРїРµСЂС‘Рґ РїРѕ РїР°РЅРµР»Рё, prev РІРѕР·РІСЂР°С‰Р°РµС‚ РЅР°Р·Р°Рґ.
    store.setFilters({ query: "" });
    const panel = store.getPanelStations();
    assert.ok(panel.length > 1, "РїР°РЅРµР»СЊ РїРѕРєР°Р·С‹РІР°РµС‚ РІСЃРµ СЃС‚Р°РЅС†РёРё");
    MR.audio.next(); // current "groove-salad" СѓР¶Рµ РІ РїР°РЅРµР»Рё вЂ” СЃРґРІРёРі РЅР° СЃР»РµРґСѓСЋС‰СѓСЋ
    const afterNext = store.state.playback.stationId;
    const nextIndex = panel.findIndex((s) => s.id === "groove-salad");
    assert.strictEqual(afterNext, panel[(nextIndex + 1) % panel.length].id,
      "next РёРґС‘С‚ РїРѕ РїРѕСЂСЏРґРєСѓ РїР°РЅРµР»Рё");
    MR.audio.prev();
    assert.strictEqual(store.state.playback.stationId, "groove-salad", "prev РІРѕР·РІСЂР°С‰Р°РµС‚ РЅР°Р·Р°Рґ РїРѕ РїР°РЅРµР»Рё");

    // РЎР»СѓС‡Р°Р№РЅР°СЏ СЃС‚Р°РЅС†РёСЏ вЂ” РёР· СЃРїРёСЃРєР° РїР°РЅРµР»Рё, РЅРµ РїРѕРІС‚РѕСЂСЏСЏ С‚РµРєСѓС‰СѓСЋ.
    const currentBefore = store.state.playback.stationId;
    Math.random = () => 0;
    try {
      MR.audio.random();
      const pool = panel.filter((s) => s.id !== currentBefore);
      assert.strictEqual(store.state.playback.stationId, pool[0].id, "random РёРґС‘С‚ РїРѕ РїР°РЅРµР»Рё");
    } finally {
      Math.random = savedRandom;
      MR.audio.stop();
    }
  });

  await test("A4: в…-РїР°РЅРµР»СЊ РґР°С‘С‚ РїРѕСЂСЏРґРѕРє РёР·Р±СЂР°РЅРЅРѕРіРѕ, РїСѓСЃС‚РѕРµ в… РЅРёС‡РµРіРѕ РЅРµ РІРєР»СЋС‡Р°РµС‚", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    Math.random = savedRandom;

    store.setView("favorites");
    // «Пульт» включает раздел через nav → filters.favoritesOnly: таблица
    // строится из getVisibleStations, а не из view.
    store.setFilters({ favoritesOnly: true });
    // РџСѓСЃС‚РѕРµ РёР·Р±СЂР°РЅРЅРѕРµ: next/prev/random/Space РЅРµ РІРєР»СЋС‡Р°СЋС‚ СЃС‚Р°РЅС†РёРё РјРёРјРѕ РїР°РЅРµР»Рё.
    assert.strictEqual(store.getPanelStations().length, 0, "РёР·Р±СЂР°РЅРЅРѕРµ РїСѓСЃС‚Рѕ");
    const playsBefore = lastAudio() ? lastAudio().playCount : 0;
    MR.audio.next();
    MR.audio.prev();
    Math.random = () => 0;
    try {
      MR.audio.random();
    } finally {
      Math.random = savedRandom;
    }
    MR.audio.toggle();
    assert.strictEqual(store.state.playback.status, "idle", "РїСѓСЃС‚РѕРµ в… РЅРµ СЃС‚Р°СЂС‚СѓРµС‚ СЌС„РёСЂ");
    assert.strictEqual(store.state.playback.isPlaying, false);
    assert.strictEqual(lastAudio().playCount, playsBefore, "play() РЅРµ РІС‹Р·С‹РІР°Р»СЃСЏ");

    // Р”РѕР±Р°РІРёРј РёР·Р±СЂР°РЅРЅРѕРµ РІ РЅРµСЃС‚Р°РЅРґР°СЂС‚РЅРѕРј РїРѕСЂСЏРґРєРµ: РїР°РЅРµР»СЊ РµРіРѕ СЃРѕС…СЂР°РЅСЏРµС‚.
    store.toggleFavorite("dfm");
    store.toggleFavorite("groove-salad");
    store.moveFavorite("groove-salad", "dfm", "before");
    const panel = store.getPanelStations();
    assert.deepStrictEqual(
      panel.map((s) => s.id),
      ["groove-salad", "dfm"],
      "РїР°РЅРµР»СЊ В«РР·Р±СЂР°РЅРЅС‹РµВ» С…СЂР°РЅРёС‚ СЂСѓС‡РЅРѕР№ РїРѕСЂСЏРґРѕРє"
    );

    MR.audio.next();
    assert.strictEqual(store.state.playback.stationId, "groove-salad", "next РЅР°С‡РёРЅР°РµС‚ СЃ РїРµСЂРІРѕР№ в…");

    MR.audio.prev();
    assert.strictEqual(store.state.playback.stationId, "dfm", "prev СЃ РїРµСЂРІРѕР№ Р·Р°РјС‹РєР°РµС‚ в…-РїР°РЅРµР»СЊ");
    MR.audio.stop();

    // РџСЂРѕРёР·РІРѕРґРёС‚РµР»СЊРЅС‹Р№ СЂРµР¶РёРј: С‚РѕР»СЊРєРѕ РёР·Р±СЂР°РЅРЅРѕРµ; РїСѓСЃС‚РѕРµ в… РјРѕР»С‡РёС‚.
    store.setPerfMode(true);
    store.clearFavorites();
    assert.strictEqual(store.getPanelStations().length, 0);
    const playsBeforePerf = lastAudio().playCount;
    Math.random = () => 0;
    try {
      MR.audio.random();
    } finally {
      Math.random = savedRandom;
    }
    MR.audio.next();
    MR.audio.prev();
    assert.strictEqual(store.state.playback.status, "idle", "perfMode СЃ РїСѓСЃС‚С‹Рј в… РјРѕР»С‡РёС‚");
    assert.strictEqual(lastAudio().playCount, playsBeforePerf, "Р»РёС€РЅРёС… Р·Р°РїСѓСЃРєРѕРІ РЅРµС‚");
    store.setPerfMode(false);
  });

  await test("A4: РїСѓСЃС‚РѕР№ РїРѕРёСЃРє РЅРµ РїРѕРґРјРµРЅСЏРµС‚ РїР°РЅРµР»СЊ РІСЃРµРјРё СЃС‚Р°РЅС†РёСЏРјРё", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    store.setFilters({ query: "РЅРµС‚-С‚Р°РєРѕР№-СЃС‚Р°РЅС†РёРё-xyz" });
    assert.strictEqual(store.getVisibleStations().length, 0, "РїРѕРёСЃРє РїСѓСЃС‚");
    assert.strictEqual(store.getPanelStations().length, 0, "РїР°РЅРµР»СЊ РїСѓСЃС‚Р°");

    Math.random = savedRandom;
    try {
      MR.audio.random();
    } finally {
      Math.random = savedRandom;
    }
    MR.audio.next();
    MR.audio.prev();
    assert.strictEqual(store.state.playback.stationId, null, "РїСѓСЃС‚РѕР№ РїРѕРёСЃРє РЅРµ РІРєР»СЋС‡Р°РµС‚ СЃС‚Р°РЅС†РёРё");
    MR.audio.stop();
  });

  await test("A4: random — только показанный список Пульта/Карточек, пусто → тост без звука", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    store.setLayout("console");
    store.toggleFavorite("fip");
    store.toggleFavorite("groove-salad");
    store.toggleFavorite("dfm");
    store.setView("favorites");
    store.setFilters({ favoritesOnly: true });
    store.setFilters({ query: "groove" });

    // В «Пульте» таблица «Избранных» показывает видимый список с поиском,
    // а не все ★ (getPanelStations). Random обязан идти по таблице.
    assert.deepStrictEqual(store.getVisibleStations().map((s) => s.id), ["groove-salad"]);
    assert.deepStrictEqual(
      store.getPanelStations().map((s) => s.id),
      ["fip", "groove-salad", "dfm"]
    );
    Math.random = () => 0;
    try {
      MR.audio.random();
      assert.strictEqual(store.state.playback.stationId, "groove-salad",
        "random «Пульта» берёт только строку из отфильтрованной таблицы");
      MR.audio.stop();

      // «Карточки»: в «Избранных» показан список всех ★ — пул совпадает с ним,
      // текущая станция исключается.
      store.setLayout("cards");
      MR.audio.random();
      assert.strictEqual(store.state.playback.stationId, "fip",
        "random «Карточек» идёт по показанному списку ★ и не повторяет текущую");
      MR.audio.stop();

      // Пустой показанный список не подменяется всеми станциями.
      store.setLayout("console");
      store.setFilters({ query: "нет-такой-станции-xyz" });
      const notices = [];
      const off = store.on("notice", (notice) => notices.push(notice));
      const playsBefore = lastAudio() ? lastAudio().playCount : 0;
      try {
        MR.audio.random();
      } finally {
        off();
      }
      assert.strictEqual(store.state.playback.status, "idle", "пустой список не запускает эфир");
      assert.strictEqual(lastAudio().playCount, playsBefore, "play() не вызывался");
      assert.ok(
        notices.some((notice) => notice.level === "info" && /показанном списке/.test(notice.message)),
        "пустой список даёт info-тост"
      );
    } finally {
      Math.random = savedRandom;
      store.setLayout("console");
      MR.audio.stop();
    }
  });

  await test("A1: РїСЂРµРІСЊСЋ РіР»СѓС€РёС‚ СЌС„РёСЂ, СЌС„РёСЂ РіР»СѓС€РёС‚ РїСЂРµРІСЊСЋ вЂ” СЃР»С‹С€РµРЅ РїРѕСЃР»РµРґРЅРёР№ РІС‹Р±РѕСЂ", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const station = addTestStation();

    // Р­С„РёСЂ РёРіСЂР°РµС‚...
    MR.audio.playStation(station.id);
    let audio = lastAudio();
    audio.emit("playing");
    assert.strictEqual(store.state.playback.status, "playing");

    // ...РїСЂРµРІСЊСЋ РїРѕРёСЃРєР° Р·Р°СЏРІР»СЏРµС‚ СЃРµР±СЏ вЂ” СЌС„РёСЂ СЃС‚Р°РІРёС‚СЃСЏ РЅР° РїР°СѓР·Сѓ.
    const preview = makeOwnerStub("preview");
    assert.strictEqual(MR.audio.beginAudibleSession(preview), true);
    assert.strictEqual(store.state.playback.status, "paused", "СЌС„РёСЂ Р·Р°РіР»СѓС€С‘РЅ РїСЂРµРІСЊСЋ");
    assert.strictEqual(MR.audio.audibleOwner, "preview");

    // Р­С„РёСЂ РІРєР»СЋС‡Р°СЋС‚ СЃРЅРѕРІР° (РєР»Р°РІРёС€Р° N вЂ” РґСЂСѓРіР°СЏ СЃС‚Р°РЅС†РёСЏ): РїСЂРµРІСЊСЋ СѓРјРѕР»РєР°РµС‚.
    MR.audio.playStation(station.id);
    assert.strictEqual(preview.stoppedCount, 1, "РїСЂРµРІСЊСЋ РѕСЃС‚Р°РЅРѕРІР»РµРЅРѕ СЌС„РёСЂРѕРј");
    assert.strictEqual(MR.audio.audibleOwner, "", "РІР»Р°РґРµРЅРёРµ СЃРЅСЏС‚Рѕ");
    lastAudio().emit("playing");
    assert.strictEqual(store.state.playback.status, "playing");

    // Р СѓС‡РЅРѕР№ СЃС‚РѕРї СЌС„РёСЂР° С‚РѕР¶Рµ РіР°СЃРёС‚ РїР°РЅРµР»СЊРЅС‹Р№ РёСЃС‚РѕС‡РЅРёРє.
    const preview2 = makeOwnerStub("preview");
    MR.audio.beginAudibleSession(preview2);
    assert.strictEqual(store.state.playback.status, "paused");
    MR.audio.stop();
    assert.strictEqual(preview2.stoppedCount, 1, "СЂСѓС‡РЅРѕР№ СЃС‚РѕРї СЌС„РёСЂР° РіР»СѓС€РёС‚ РїСЂРµРІСЊСЋ");
    assert.strictEqual(store.state.playback.status, "idle");
    // Р—Р°РєСЂС‹С‚РёРµ РїР°РЅРµР»Рё РїРѕСЃР»Рµ СЂСѓС‡РЅРѕРіРѕ СЃС‚РѕРїР° РЅРµ РІРѕР·РѕР±РЅРѕРІР»СЏРµС‚ СЌС„РёСЂ.
    MR.audio.endAudibleSession(preview2);
    assert.strictEqual(store.state.playback.status, "idle", "СЌС„РёСЂ РЅРµ РІРѕР·РѕР±РЅРѕРІРёР»СЃСЏ СЃР°Рј");
    assert.strictEqual(store.state.playback.isPlaying, false);
  });

  await test("A1: Р·Р°РїРёСЃСЊ Р°СЂС…РёРІР° Рё РїСЂРµРІСЊСЋ СЃРјРµРЅСЏСЋС‚ РґСЂСѓРі РґСЂСѓРіР°, СЌС„РёСЂ РІС‹С‚РµСЃРЅСЏРµС‚ Р·Р°РїРёСЃСЊ", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const station = addTestStation();

    MR.audio.playStation(station.id);
    lastAudio().emit("playing");

    // Р—Р°РїРёСЃСЊ РёР· Р°СЂС…РёРІР° Р·Р°СЏРІР»СЏРµС‚ СЃРµР±СЏ вЂ” СЌС„РёСЂ РЅР° РїР°СѓР·Рµ.
    const recording = makeOwnerStub("recording");
    MR.audio.beginAudibleSession(recording);
    assert.strictEqual(store.state.playback.status, "paused");
    assert.strictEqual(MR.audio.audibleOwner, "recording");

    // РџСЂРµРІСЊСЋ РїРѕРёСЃРєР° СЃРјРµРЅСЏРµС‚ Р·Р°РїРёСЃСЊ: СЃР»С‹С€РµРЅ С‚РѕР»СЊРєРѕ РїРѕСЃР»РµРґРЅРёР№ РІС‹Р±РѕСЂ.
    const preview = makeOwnerStub("preview");
    MR.audio.beginAudibleSession(preview);
    assert.strictEqual(recording.stoppedCount, 1, "Р·Р°РїРёСЃСЊ РѕСЃС‚Р°РЅРѕРІР»РµРЅР° РїСЂРµРІСЊСЋ");
    assert.strictEqual(MR.audio.audibleOwner, "preview");

    // Р’РѕР·РѕР±РЅРѕРІР»РµРЅРёРµ СЃ РїР°СѓР·С‹ (Space) С‚РѕР¶Рµ РІРѕР·РІСЂР°С‰Р°РµС‚ СЌС„РёСЂ Рё РіР»СѓС€РёС‚ РїР°РЅРµР»СЊ.
    MR.audio.pause();
    const preview2 = makeOwnerStub("preview");
    MR.audio.beginAudibleSession(preview2);
    assert.strictEqual(store.state.playback.status, "paused");
    MR.audio.toggle();
    assert.strictEqual(preview2.stoppedCount, 1, "РІРѕР·РѕР±РЅРѕРІР»РµРЅРёРµ СЌС„РёСЂР° РіР»СѓС€РёС‚ РїР°РЅРµР»СЊ");
    MR.audio.stop();
  });

  await test("A1: РїРѕРІС‚РѕСЂРЅС‹Р№ beginAudibleSession С‚РѕРіРѕ Р¶Рµ РІР»Р°РґРµР»СЊС†Р° РЅРёС‡РµРіРѕ РЅРµ Р»РѕРјР°РµС‚", async () => {
    store.resetAll();
    global.navigator.onLine = true;
    const owner = makeOwnerStub("preview");

    assert.strictEqual(MR.audio.beginAudibleSession(owner), true);
    assert.strictEqual(MR.audio.beginAudibleSession(owner), false, "С‚РѕС‚ Р¶Рµ РІР»Р°РґРµР»РµС† вЂ” false");
    assert.strictEqual(MR.audio.audibleOwner, "preview");
    assert.strictEqual(owner.stoppedCount, 0, "РІР»Р°РґРµР»РµС† РЅРµ Р±С‹Р» РѕСЃС‚Р°РЅРѕРІР»РµРЅ СЃР°Рј");

    // endAudibleSession С‡СѓР¶РѕРіРѕ РІР»Р°РґРµР»СЊС†Р° РёРіРЅРѕСЂРёСЂСѓРµС‚СЃСЏ.
    const stranger = makeOwnerStub("preview");
    assert.strictEqual(MR.audio.endAudibleSession(stranger), false);
    assert.strictEqual(MR.audio.audibleOwner, "preview");

    MR.audio.endAudibleSession(owner);
    assert.strictEqual(MR.audio.audibleOwner, "");
  });


  store.saveNow();
  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
