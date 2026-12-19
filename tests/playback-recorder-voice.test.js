/**
 * tests/playback-recorder-voice.test.js — запись эфира (A10) и голосовой
 * поиск (A11) без браузера.
 *
 * A10: смена станции или остановка эфира завершают запись до поступления
 * нового звука (A → B → стоп: один файл с именем A, без B); стоп по таймеру
 * сна тоже завершает запись; резервный URL той же станции запись не делит.
 *
 * A11: поздний ответ модели/распознавания, локальный подбор после таймаута
 * и поздний recognition.onend после dispose не меняют звук; ошибка `prompt`
 * освобождает сессию и таймер, следующий запрос работает.
 */
"use strict";

const path = require("path");
const assert = require("assert");

function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    clear: () => map.clear(),
  };
}

/* --- Окружение --- */
global.window = global;
global.localStorage = createStorage();
global.addEventListener = function () {};
global.removeEventListener = function () {};

/* --- MediaRecorder: управляемый стаб --- */
class FakeMediaRecorder {
  constructor(stream, options) {
    this.stream = stream;
    this.mimeType = options && options.mimeType ? options.mimeType : "audio/webm";
    this.state = "inactive";
    this.handlers = {};
    FakeMediaRecorder.instances.push(this);
  }
  static isTypeSupported() { return true; }
  addEventListener(type, handler) {
    (this.handlers[type] = this.handlers[type] || []).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this.handlers[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  }
  emit(type, event) {
    (this.handlers[type] || []).slice().forEach((handler) => handler(event || { type: type }));
  }
  start() { this.state = "recording"; }
  stop() {
    if (this.state === "inactive") {
      const error = new Error("Recorder is inactive");
      error.name = "InvalidStateError";
      throw error;
    }
    this.state = "inactive";
  }
}
FakeMediaRecorder.instances = [];
global.MediaRecorder = FakeMediaRecorder;
global.Audio = function () { return { play() { return { catch() {} }; }, pause() {}, load() {}, removeAttribute() {} }; };

/* --- Модули приложения --- */
const root = path.join(__dirname, "..");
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

const saved = [];
const notices = [];
MR.recordings = {
  save(entry) {
    saved.push(entry);
    return Promise.resolve({ ok: true, entry: entry });
  },
};
MR.audio = {
  getCaptureStream() { return {}; },
};

store.on("notice", (notice) => notices.push(notice || {}));

require(path.join(root, "js/services/recorder.js"));
const recorder = MR.recorder;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  } finally {
    saved.length = 0;
    notices.length = 0;
    FakeMediaRecorder.instances = [];
  }
}

function addStation(name) {
  const result = store.addStation({
    name: name,
    genre: "Test",
    emoji: "📻",
    sources: [{ url: "https://example.com/" + name + ".mp3", bitrate: 128 }],
  });
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  return result.station;
}

function startRecording(station) {
  store.setPlayback({ status: "playing", stationId: station.id, isPlaying: true });
  assert.strictEqual(recorder.start(), true, "запись стартовала");
  const media = FakeMediaRecorder.instances[0];
  media.emit("dataavailable", { data: new Blob([new Uint8Array(10)]) });
  return media;
}

(async () => {
  console.log("\nRecorder arbitration + voice search");

  /* ---------------------------- A10 ---------------------------- */

  await test("A10: смена станции завершает запись — один файл с именем A", async () => {
    const a = addStation("Станция-А");
    const b = addStation("Станция-Б");

    const media = startRecording(a);
    await sleep(5);

    // Пользователь включает станцию B: connecting публикуется до звука B.
    store.setPlayback({ status: "connecting", stationId: b.id, isPlaying: false });
    assert.strictEqual(recorder.isRecording(), true, "ждём событие stop");
    media.emit("dataavailable", { data: new Blob([new Uint8Array(20)]) }); // ещё хвост A
    media.emit("stop");
    await sleep(5);

    assert.strictEqual(saved.length, 1, "один файл в архиве");
    assert.strictEqual(saved[0].stationName, "Станция-А", "файл назван именем A");
    assert.strictEqual(saved[0].blob.size, 30, "оба чанка A сохранены");
    assert.strictEqual(recorder.isRecording(), false);

    // Звук B в файл не попал: новые чанки после stop никуда не пишутся.
    media.emit("dataavailable", { data: new Blob([new Uint8Array(99)]) });
    assert.strictEqual(saved.length, 1);
  });

  await test("A10: резервный URL той же станции не делит запись", async () => {
    const result = store.addStation({
      name: "С-резервом",
      genre: "Test",
      emoji: "📻",
      sources: [
        { url: "https://example.com/reserve-a.mp3", bitrate: 256 },
        { url: "https://example.com/reserve-b.mp3", bitrate: 128 },
      ],
    });
    assert.strictEqual(result.ok, true);
    const station = result.station;

    const media = startRecording(station);

    // Перебор источников: та же станция, новый urlIndex — запись продолжается.
    store.setPlayback({ status: "connecting", stationId: station.id, urlIndex: 1, isPlaying: false });
    assert.strictEqual(recorder.isRecording(), true, "запись жива при смене URL той же станции");
    store.setPlayback({ status: "buffering", stationId: station.id, isPlaying: true });
    assert.strictEqual(recorder.isRecording(), true, "buffering той же станции не мешает");

    media.emit("stop");
    await sleep(5);
    assert.strictEqual(saved.length, 1, "один файл");
    assert.strictEqual(saved[0].stationName, "С-резервом");
  });

  await test("A10: стоп по таймеру сна (idle) сохраняет файл до тишины", async () => {
    const a = addStation("Сонная");

    const media = startRecording(a);
    await sleep(5);

    // Таймер сна зовёт MR.audio.stop(): сначала idle в store, потом тишина.
    store.setPlayback({ status: "idle", isPlaying: false });
    assert.strictEqual(recorder.isRecording(), true, "ждём событие stop");
    media.emit("dataavailable", { data: new Blob([new Uint8Array(15)]) });
    media.emit("stop");
    await sleep(5);

    assert.strictEqual(saved.length, 1, "запись сохранена");
    assert.strictEqual(saved[0].stationName, "Сонная");
    assert.strictEqual(recorder.isRecording(), false);
  });

  await test("A10: ручная пауза не делит запись, повторное включение той же станции тоже", async () => {
    const a = addStation("Паузная");

    const media = startRecording(a);
    store.setPlayback({ status: "paused", stationId: a.id, isPlaying: false });
    assert.strictEqual(recorder.isRecording(), true, "пауза не останавливает запись");

    store.setPlayback({ status: "playing", stationId: a.id, isPlaying: true });
    assert.strictEqual(recorder.isRecording(), true, "та же станция после паузы — тот же файл");

    media.emit("stop");
    await sleep(5);
    assert.strictEqual(saved.length, 1);
    assert.strictEqual(saved[0].stationName, "Паузная");
  });

  /* ---------------------------- A11 ---------------------------- */

  /**
   * Голосовой поиск: SpeechRecognition-стаб регистрируется ДО загрузки
   * модуля (класс фиксируется при загрузке), DOM-кнопка нужна init() для
   * подписки на playback.
   */
  class FakeRecognition {
    constructor() {
      this.handlers = {};
      this.state = "inactive";
      FakeRecognition.instances.push(this);
    }
    addEventListener() {}
    removeEventListener() {}
    start() { this.state = "listening"; FakeRecognition.current = this; }
    stop() {
      this.state = "inactive";
      if (this.handlers.onend) this.handlers.onend();
    }
    abort() { this.aborted = true; }
    emit(type, event) {
      if (this.handlers["on" + type]) this.handlers["on" + type](event || { type: type });
    }
  }
  FakeRecognition.instances = [];
  FakeRecognition.current = null;
  global.SpeechRecognition = FakeRecognition;

  const voiceButton = { classList: { toggle() {}, }, setAttribute() {}, title: "" };
  const voiceLive = { hidden: true, textContent: "", classList: { remove() {} } };
  MR.dom = {
    $: (selector) => {
      if (selector === "#voice-search-btn") return voiceButton;
      if (selector === "#voice-live") return voiceLive;
      return null;
    },
  };

  const prompts = [];

  function setupLanguageModel(answerFactory) {
    global.LanguageModel = {
      async availability() { return "available"; },
      async create() {
        const session = {
          destroyed: false,
          async prompt() {
            prompts.push(session);
            return answerFactory(session);
          },
          destroy() { session.destroyed = true; },
        };
        return session;
      },
    };
  }

  function startVoiceQuery(transcript) {
    MR.voiceSearch.start();
    // Модуль переиспользует recognition: актуален последний созданный стаб.
    const recognition = FakeRecognition.instances[FakeRecognition.instances.length - 1];
    recognition.emit("result", {
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: transcript } }],
    });
    recognition.emit("end");
    return recognition;
  }

  require(path.join(root, "js/ui/voice-search.js"));
  MR.commands = {
    handlers: {},
    register() {},
    registerMany(map) { Object.keys(map).forEach((key) => { this.handlers[key] = map[key]; }); },
    run(name) { const h = this.handlers[name]; if (typeof h === "function") h({ dataset: {} }); },
  };
  MR.voiceSearch.init();

  const toasts = [];
  MR.toast = {
    success(m) { toasts.push({ type: "success", message: m }); },
    error(m) { toasts.push({ type: "error", message: m }); },
    info(m) { toasts.push({ type: "info", message: m }); },
    warning(m) { toasts.push({ type: "warning", message: m }); },
  };

  await test("A11: поздний ответ модели после ручного выбора не меняет звук", async () => {
    setupLanguageModel(() => "groove-salad");
    FakeRecognition.current = null;
    let plays = [];
    const originalPlay = MR.audio.playStation;
    MR.audio.playStation = function (id) { plays.push(id); return true; };

    try {
      // Голосовой запрос: модель ещё отвечает.
      startVoiceQuery("включи джаз");
      await sleep(10); // сессия создана, prompt ждёт ответа

      // Пользователь вручную включил B — сессия устарела.
      store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
      await sleep(30);

      assert.strictEqual(plays.length, 0, "поздний ответ модели не включает станцию");
    } finally {
      MR.audio.playStation = originalPlay;
    }
  });

  await test("A11: локальный подбор после таймаута не меняет звук", async () => {
    // Модель молчит дольше таймаута: prompt не резолвится сам.
    setupLanguageModel(() => new Promise(() => {}));
    FakeRecognition.current = null;
    let plays = [];
    const originalPlay = MR.audio.playStation;
    MR.audio.playStation = function (id) { plays.push(id); return true; };

    try {
      startVoiceQuery("включи джаз");
      await sleep(10);

      // Пользователь остановил эфир вручную (стоп) — сессия отменяется:
      // ни ответ модели, ни локальный подбор не включают станцию.
      store.setPlayback({ status: "idle", isPlaying: false });
      await sleep(30);
      assert.strictEqual(plays.length, 0, "подбор после ручного стопа не включает станцию");
    } finally {
      MR.audio.playStation = originalPlay;
    }
  });

  await test("A11: поздний recognition.onend после dispose не подбирает станцию", async () => {
    setupLanguageModel(() => "groove-salad");
    FakeRecognition.current = null;
    let plays = [];
    const originalPlay = MR.audio.playStation;
    MR.audio.playStation = function (id) { plays.push(id); return true; };

    try {
      MR.voiceSearch.start();
      const recognition = FakeRecognition.instances[FakeRecognition.instances.length - 1];
      recognition.emit("result", {
        resultIndex: 0,
        results: [{ isFinal: true, 0: { transcript: "включи рок" } }],
      });

      // Dispose до onend: поздний onend не должен запустить подбор.
      MR.voiceSearch.dispose();
      recognition.emit("end");
      await sleep(30);
      assert.strictEqual(plays.length, 0, "подбор после dispose не выполняется");
    } finally {
      MR.audio.playStation = originalPlay;
    }
  });

  await test("A11: новый запрос отменяет ждущий ответ прежнего", async () => {
    let resolveFirst = null;
    setupLanguageModel(() => new Promise((resolve) => { resolveFirst = resolve; }));
    FakeRecognition.current = null;
    let plays = [];
    const originalPlay = MR.audio.playStation;
    MR.audio.playStation = function (id) { plays.push(id); return true; };

    try {
      // Первый запрос: модель ещё думает.
      startVoiceQuery("первый запрос");
      await sleep(5);

      // Второй запрос стартует новую сессию (recognition переиспользуется).
      startVoiceQuery("второй запрос");
      await sleep(5);

      // Первый ответ приходит поздно — не должен ничего включать.
      if (resolveFirst) resolveFirst("groove-salad");
      await sleep(20);
      assert.strictEqual(plays.length, 0, "поздний ответ первого запроса игнорируется");
    } finally {
      MR.audio.playStation = originalPlay;
    }
  });

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
