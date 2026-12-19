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
    config.audio.stallTimeoutMs = 60;
    config.audio.retryDelayMs = 20;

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

      audio.emit("waiting");
      assert.strictEqual(store.state.playback.status, "buffering");
      await sleep(160);
      assert.strictEqual(store.state.playback.urlIndex, 1, "перешли на резерв");
      assert.strictEqual(store.state.playback.status, "connecting");

      // Быстрый возврат потока до таймаута: резерв не включается.
      MR.audio.playStation(station.id, { urlIndex: 0 });
      audio = lastAudio();
      audio.emit("playing");
      audio.emit("waiting");
      await sleep(20);
      audio.emit("playing");
      await sleep(120);
      assert.strictEqual(store.state.playback.urlIndex, 0);
      assert.strictEqual(store.state.playback.status, "playing");
    } finally {
      config.audio.stallTimeoutMs = savedStall;
      config.audio.retryDelayMs = savedRetry;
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

      // Производительный режим сужает список до избранного.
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

  store.saveNow();
  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
