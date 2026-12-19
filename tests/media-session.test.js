/**
 * tests/media-session.test.js — интеграция Media Session API без браузера.
 * Запуск: node tests/media-session.test.js
 *
 * Проверяется: метаданные текущей станции, состояние воспроизведения,
 * повтор попытки после разового сбоя записи метаданных,
 * обработчики системных кнопок и корректное отключение без поддержки API.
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

const session = {
  metadata: null,
  playbackState: "none",
  handlers: {},
  setActionHandler(name, fn) {
    if (fn === null) delete this.handlers[name];
    else this.handlers[name] = fn;
  },
};

global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};
Object.defineProperty(global, "navigator", {
  value: { mediaSession: session },
  configurable: true,
  writable: true,
});
global.MediaMetadata = function MediaMetadata(data) {
  Object.assign(this, data);
};
global.document = {
  createElement: function (tag) {
    if (tag !== "canvas") return {};
    const context = {
      font: "",
      fillStyle: "",
      textAlign: "",
      textBaseline: "",
      createLinearGradient: function () {
        return { addColorStop: function () {} };
      },
      fillRect: function () {},
      fillText: function () {},
    };
    return {
      width: 0,
      height: 0,
      getContext: function () { return context; },
      toDataURL: function () { return "data:image/png;base64,TEST"; },
    };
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
  "js/services/media-session.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();

/* F1: заглушка now-playing — сервис метаданных читает только get(). */
MR.nowPlaying = {
  get: function () { return nowPlayingSignature; },
};
let nowPlayingSignature = null;

const calls = [];
MR.audio = {
  toggle: function () { calls.push("toggle"); },
  pause: function () { calls.push("pause"); },
  stop: function () { calls.push("stop"); },
  prev: function () { calls.push("prev"); },
  next: function () { calls.push("next"); },
};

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

function resetCalls() {
  calls.length = 0;
}

function idle() {
  store.setPlayback({
    status: "idle", stationId: null, urlIndex: 0, url: "",
    bitrate: null, sourceLabel: "", isPlaying: false, error: null,
  });
}

const service = MR.mediaSession;

test("без Media Session API сервис молча выключается", () => {
  const saved = global.navigator;
  global.navigator = {};
  assert.strictEqual(service.isSupported(), false);
  service.init();
  assert.doesNotThrow(() => service.sync());
  service.dispose();
  global.navigator = saved;
  assert.strictEqual(service.isSupported(), true);
});

test("init регистрирует обработчики системных кнопок", () => {
  idle();
  service.init();
  ["play", "pause", "stop", "previoustrack", "nexttrack"].forEach((name) => {
    assert.strictEqual(typeof session.handlers[name], "function", name);
  });
});

test("метаданные и состояние следуют за текущей станцией", () => {
  const fip = store.findStation("fip");
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });

  assert.strictEqual(session.metadata.title, fip.name);
  assert.strictEqual(session.metadata.artist, "MultiRadio");
  assert.strictEqual(session.metadata.album, fip.genre);
  assert.strictEqual(session.metadata.artwork[0].type, "image/png");
  assert.ok(/^data:image\/png/.test(session.metadata.artwork[0].src));
  assert.strictEqual(session.playbackState, "playing");

  store.setPlayback({ status: "paused", isPlaying: false });
  assert.strictEqual(session.playbackState, "paused");
  assert.strictEqual(session.metadata.title, fip.name);

  idle();
  assert.strictEqual(session.metadata, null);
  assert.strictEqual(session.playbackState, "none");
});

test("смена станции обновляет метаданные", () => {
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  const dfm = store.findStation("dfm");
  store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
  assert.strictEqual(session.metadata.title, dfm.name);
});

test("разовый сбой метаданных повторяется до смены станции", () => {
  // Сбрасываем lastKey через init на паузе fip:
  // следующее playing станет для сервиса новым ключом.
  store.setPlayback({ status: "paused", stationId: "fip", isPlaying: false });
  service.init();

  // Первая попытка задания metadata кидает исключение.
  const savedDescriptor = Object.getOwnPropertyDescriptor(session, "metadata");
  let metadataAttempts = 0;
  Object.defineProperty(session, "metadata", {
    configurable: true,
    get: function () { return this._metadata || null; },
    set: function (value) {
      metadataAttempts += 1;
      if (metadataAttempts === 1) throw new Error("metadata write failed");
      this._metadata = value;
    },
  });

  // Первая попытка: metadata кидает, станция остаётся «не показанной».
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  assert.strictEqual(metadataAttempts, 1);
  assert.strictEqual(session.metadata, null);

  // Тот же sync() без смены станции: ключ тот же, но metadata ещё не
  // записана успешно — попытка повторяется и теперь проходит.
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  assert.strictEqual(metadataAttempts, 2);
  assert.strictEqual(session.metadata.title, store.findStation("fip").name);

  // Без смены станции и без событий sync() больше не пытается писать.
  service.sync();
  assert.strictEqual(metadataAttempts, 2);

  // Восстанавливаем обычное поле metadata для последующих тестов.
  Object.defineProperty(session, "metadata", savedDescriptor);
});

test("системные кнопки вызывают движок в нужном состоянии", () => {
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  resetCalls();
  session.handlers.play(); // уже играет — не переключаем на паузу
  assert.deepStrictEqual(calls, []);

  store.setPlayback({ status: "paused", isPlaying: false });
  resetCalls();
  session.handlers.play();
  assert.deepStrictEqual(calls, ["toggle"]);

  resetCalls();
  session.handlers.pause();
  session.handlers.stop();
  session.handlers.nexttrack();
  session.handlers.previoustrack();
  assert.deepStrictEqual(calls, ["pause", "stop", "next", "prev"]);

  idle();
  resetCalls();
  session.handlers.play(); // первая станция выбирается через toggle
  assert.deepStrictEqual(calls, ["toggle"]);
  resetCalls();
  session.handlers.pause(); // на idle пауза не нужна
  assert.deepStrictEqual(calls, []);
});

test("dispose снимает обработчики и отписывается от стора", () => {
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  service.dispose();

  assert.deepStrictEqual(Object.keys(session.handlers), []);
  assert.strictEqual(session.metadata, null);
  assert.strictEqual(session.playbackState, "none");

  store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
  assert.strictEqual(session.metadata, null);
});

test("F1: известный трек становится title/artist метаданных ОС", () => {
  nowPlayingSignature = null;
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  service.init();
  assert.strictEqual(session.metadata.title, store.findStation("fip").name);
  assert.strictEqual(session.metadata.artist, "MultiRadio");

  // Появился трек той же станции — ОС показывает исполнителя и название.
  nowPlayingSignature = {
    stationId: "fip",
    artist: "Keith Jarrett",
    title: "The Köln Concert",
  };
  service.sync();
  assert.strictEqual(session.metadata.title, "The Köln Concert");
  assert.strictEqual(session.metadata.artist, "Keith Jarrett");

  // Событие nowplaying тоже обновляет метаданные.
  nowPlayingSignature = {
    stationId: "fip",
    artist: "Sun Ra",
    title: "Space Is the Place",
  };
  store.emit("nowplaying", nowPlayingSignature);
  assert.strictEqual(session.metadata.title, "Space Is the Place");
  assert.strictEqual(session.metadata.artist, "Sun Ra");

  // Подпись чужой станции не подменяет имя станции в метаданных.
  nowPlayingSignature = { stationId: "dfm", artist: "X", title: "Y" };
  store.emit("nowplaying", nowPlayingSignature);
  assert.strictEqual(session.metadata.title, store.findStation("fip").name);

  nowPlayingSignature = null;
  store.emit("nowplaying", null);
  assert.strictEqual(session.metadata.title, store.findStation("fip").name);
  assert.strictEqual(session.metadata.artist, "MultiRadio");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
