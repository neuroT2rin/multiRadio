/**
 * tests/now-playing.test.js — «Что сейчас в эфире» без браузера и сети.
 * Запуск: node tests/now-playing.test.js
 *
 * Проверяется (F1):
 *  - опрос только при status === "playing" и подтверждённой станции;
 *  - смена станции сбрасывает подпись, поздний ответ прежней станции
 *    игнорируется (token);
 *  - отмотка (звучит буфер) не подставляет текущий трек эфира;
 *  - пауза/стоп останавливают опрос (нет таймеров);
 *  - ошибка/нет данных/CORS → пустая подпись;
 *  - dispose чистит таймеры и подписки;
 *  - событие стора nowplaying и подписка subscribe(fn) доставляют результат;
 *  - только подходящий источник (домен SomaFM) опрашивается.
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

global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};

/* Сеть полностью под контролем теста: ни одного реального запроса. */
const fetchCalls = [];
let fetchImpl = null;
global.fetch = function (url, options) {
  fetchCalls.push({ url: String(url), options: options || {} });
  if (!fetchImpl) return Promise.reject(new Error("нет заглушки fetch"));
  return fetchImpl(String(url), options || {});
};

/* AbortController нужен сервису для таймаута. */
global.AbortController = AbortController;

/* Тайм-машина: флаг «звучит буфер» переключается тестом. */
let bufferPlaying = false;
global.MR = { timemachine: { isBufferPlaying: function () { return bufferPlaying; } } };

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/services/now-playing.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();

const service = MR.nowPlaying;

let passed = 0;
const failures = [];

function test(name, fn) {
  return new Promise((resolve) => {
    try {
      const result = fn();
      Promise.resolve(result).then(() => {
        passed += 1;
        console.log("  ✓ " + name);
        resolve();
      }, (error) => {
        failures.push({ name, error });
        console.log("  ✗ " + name + " — " + error.message);
        resolve();
      });
    } catch (error) {
      failures.push({ name, error });
      console.log("  ✗ " + name + " — " + error.message);
      resolve();
    }
  });
}

function idle() {
  store.setPlayback({
    status: "idle", stationId: null, urlIndex: 0, url: "",
    bitrate: null, sourceLabel: "", isPlaying: false, error: null,
  });
}

function playSomafm(stationId, url) {
  store.setPlayback({
    status: "playing", stationId: stationId || "groove-salad",
    urlIndex: 0, url: url || "https://ice1.somafm.com/groovesalad-128-mp3",
    bitrate: 128, sourceLabel: "128 kbps · лучший источник",
    isPlaying: true, error: null,
  });
}

/** Заглушка ответа SomaFM songs JSON. */
function somafmResponse(songs) {
  return function () {
    return Promise.resolve({
      ok: true,
      status: 200,
      json: function () { return Promise.resolve({ id: "x", songs: songs }); },
    });
  };
}

const GROOVE_TRACK = { title: "Razz", artist: "Sounds From The Ground", album: "Luminal", date: "1797699999" };
const DRONE_TRACK = { title: "Mossfield", artist: "Marconi Union", album: "Dead Air", date: "1797700167" };

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 5));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* Отложенные ответы для проверки гонок. */
function deferredResponse(songs) {
  let resolveResponse = null;
  const promise = new Promise((resolve) => { resolveResponse = resolve; });
  return {
    promise,
    respond: function () {
      resolveResponse({
        ok: true,
        status: 200,
        json: function () { return Promise.resolve({ id: "x", songs: [songs] }); },
      });
    },
  };
}

(async () => {
  /* --- 1. Играющая станция: запрос ушёл в каталог, подпись получена --- */
  await test("играющая станция опрашивает каталог и публикует трек", async () => {
    service.dispose();
    idle();
    fetchCalls.length = 0;
    fetchImpl = somafmResponse([GROOVE_TRACK]);
    service.init();
    playSomafm();
    await flushMicrotasks();
    await flushMicrotasks();

    assert.strictEqual(fetchCalls.length, 1, "ровно один запрос");
    assert.ok(
      fetchCalls[0].url.indexOf("https://api.somafm.com/songs/groovesalad.json") === 0,
      "URL каталога: " + fetchCalls[0].url
    );
    const signature = service.get();
    assert.ok(signature, "подпись есть");
    assert.strictEqual(signature.stationId, "groove-salad");
    assert.strictEqual(signature.artist, "Sounds From The Ground");
    assert.strictEqual(signature.title, "Razz");
  });

  await test("событие стора nowplaying и subscribe доставляют результат", async () => {
    const events = [];
    const off = store.on("nowplaying", (payload) => events.push(payload));
    let seen = null;
    const off2 = service.subscribe((sig) => { seen = sig; });

    service.dispose();
    fetchImpl = somafmResponse([GROOVE_TRACK]);
    service.init();
    playSomafm();
    await flushMicrotasks();
    await flushMicrotasks();

    assert.ok(events.length >= 1, "событие стора пришло");
    assert.strictEqual(events[events.length - 1].title, "Razz");
    assert.ok(seen, "подписчик получил подпись");
    assert.strictEqual(seen.artist, "Sounds From The Ground");
    off();
    off2();
  });

  /* --- 2. Смена станции: сброс, поздний ответ игнорируется --- */
  await test("смена станции сбрасывает подпись и игнорирует поздний ответ", async () => {
    service.dispose();
    idle();

    // Ответ groovesalad завис; запрос dronezone тоже висит без ответа —
    // чтобы после игнора позднего ответа ничто не публикулось.
    const groovePending = deferredResponse(GROOVE_TRACK);
    const dronePending = deferredResponse(DRONE_TRACK);
    fetchImpl = function (url) {
      return String(url).indexOf("groovesalad") !== -1 ? groovePending.promise : dronePending.promise;
    };
    service.init();
    playSomafm("groove-salad");
    await flushMicrotasks();

    assert.strictEqual(service.get(), null, "пока нет ответа — подписи нет");

    // Смена станции: подпись сброшена синхронно, token инкрементируется.
    playSomafm("drone-zone", "https://ice1.somafm.com/dronezone-128-mp3");
    assert.strictEqual(service.get(), null, "при смене станции подпись сброшена");

    // Поздний ответ первой станции приходит сейчас — должен быть проигнорирован.
    groovePending.respond();
    await flushMicrotasks();
    await flushMicrotasks();

    const signature = service.get();
    assert.strictEqual(signature, null, "поздний ответ groove-salad проигнорирован");
    dronePending.respond();
    await flushMicrotasks();
    await flushMicrotasks();
    const afterDrone = service.get();
    assert.ok(afterDrone && afterDrone.stationId === "drone-zone", "ответ новой станции принят");
  });

  await test("смена станции сбрасывает уже показанную подпись", async () => {
    service.dispose();
    idle();
    fetchCalls.length = 0;
    fetchImpl = function (url) {
      // Для новой станции отвечаем только после явного resolve.
      const deferred = deferredResponse(DRONE_TRACK);
      if (String(url).indexOf("groovesalad") !== -1) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: function () { return Promise.resolve({ songs: [GROOVE_TRACK] }); },
        });
      }
      return deferred.promise; // dronezone висит
    };
    service.init();
    playSomafm("groove-salad");
    await flushMicrotasks();
    await flushMicrotasks();
    assert.ok(service.get(), "подпись первой станции получена");

    playSomafm("drone-zone", "https://ice1.somafm.com/dronezone-128-mp3");
    assert.strictEqual(service.get(), null, "подпись сброшена сразу при смене станции");
    await flushMicrotasks();
    await flushMicrotasks();
    assert.strictEqual(service.get(), null, "новой станции ещё нет ответа — подписи нет");
  });

  /* --- 3. Отмотка: трек эфира не выдавать за звучащий --- */
  await test("в отмотке (звучит буфер) трек не обновляется и подпись скрыта", async () => {
    service.dispose();
    idle();
    bufferPlaying = false;
    fetchCalls.length = 0;
    fetchImpl = somafmResponse([GROOVE_TRACK]);
    service.init();
    playSomafm("groove-salad");
    await flushMicrotasks();
    await flushMicrotasks();
    assert.ok(service.get(), "в live подпись есть");

    // Уходим в буфер: событие timemachine + isBufferPlaying() === true.
    bufferPlaying = true;
    store.emit("timemachine");
    assert.strictEqual(service.get(), null, "подпись спрятана в отмотке");

    // Прямой вызов sync в отмотке не должен опрашивать каталог.
    fetchCalls.length = 0;
    service.sync();
    await flushMicrotasks();
    await flushMicrotasks();
    assert.strictEqual(fetchCalls.length, 0, "в отмотке каталог не опрашивается");

    // Возврат в live восстанавливает опрос.
    bufferPlaying = false;
    store.emit("timemachine");
    await flushMicrotasks();
    await flushMicrotasks();
    assert.ok(service.get(), "возврат в live вернул подпись");
  });

  /* --- 4. Пауза/стоп: опрос останавливается --- */
  await test("пауза останавливает опрос, возобновление — возвращает", async () => {
    service.dispose();
    idle();
    bufferPlaying = false;
    fetchCalls.length = 0;
    fetchImpl = somafmResponse([GROOVE_TRACK]);
    service.init();
    playSomafm("groove-salad");
    await flushMicrotasks();
    await flushMicrotasks();
    assert.ok(service.get());

    store.setPlayback({ status: "paused", isPlaying: false });
    fetchCalls.length = 0;
    // В паузе новый sync не должен запускать запрос (только в playing).
    service.sync();
    await flushMicrotasks();
    await flushMicrotasks();
    assert.strictEqual(fetchCalls.length, 0, "в паузе каталог не опрашивается");
    // Подпись при паузе сохраняется (она не «звучащая ложь» — плеер на паузе
    // той же станции), но опрос остановлен; проверяем сохранение подписи
    // как факт для UI, скрывающего строку по playback.
    assert.ok(service.get(), "подпись сохранена на паузе для быстрого возврата");

    // Возобновление возвращает опрос.
    fetchImpl = function (url) {
      return Promise.resolve({
        ok: true, status: 200,
        json: function () { return Promise.resolve({ songs: [DRONE_TRACK] }); },
      });
    };
    store.setPlayback({ status: "playing", isPlaying: true });
    await flushMicrotasks();
    await flushMicrotasks();
    assert.ok(service.get(), "после возобновления подпись есть");
  });

  await test("стоп сбрасывает станцию и подпись", async () => {
    service.dispose();
    idle();
    bufferPlaying = false;
    fetchImpl = somafmResponse([GROOVE_TRACK]);
    service.init();
    playSomafm("groove-salad");
    await flushMicrotasks();
    await flushMicrotasks();
    assert.ok(service.get());

    store.setPlayback({ status: "idle", stationId: null, url: "", isPlaying: false });
    assert.strictEqual(service.get(), null, "после стопа подписи нет");
  });

  /* --- 5. Ошибка/нет данных/CORS → пусто --- */
  await test("ошибка сети или CORS даёт пустую подпись без исключения", async () => {
    service.dispose();
    idle();
    fetchImpl = function () { return Promise.reject(new TypeError("Failed to fetch")); };
    service.init();
    playSomafm("groove-salad");
    await flushMicrotasks();
    await flushMicrotasks();
    assert.strictEqual(service.get(), null);

    fetchImpl = function () { return Promise.resolve({ ok: false, status: 404 }); };
    playSomafm("groove-salad");
    store.setPlayback({ status: "paused", isPlaying: false });
    store.setPlayback({ status: "playing", isPlaying: true });
    await flushMicrotasks();
    await flushMicrotasks();
    assert.strictEqual(service.get(), null, "HTTP 404 → пустая подпись");
  });

  await test("пустой список песен даёт пустую подпись", async () => {
    service.dispose();
    idle();
    fetchImpl = somafmResponse([]);
    service.init();
    playSomafm("groove-salad");
    await flushMicrotasks();
    await flushMicrotasks();
    assert.strictEqual(service.get(), null);
  });

  /* --- 6. Неизвестный домен: каталог не трогаем --- */
  await test("источник без известного каталога не опрашивается", async () => {
    service.dispose();
    idle();
    fetchCalls.length = 0;
    fetchImpl = somafmResponse([GROOVE_TRACK]);
    service.init();
    store.setPlayback({
      status: "playing", stationId: "fip", urlIndex: 0,
      url: "https://icecast.radiofrance.fr/fip-hifi.aac",
      bitrate: 192, sourceLabel: "x", isPlaying: true, error: null,
    });
    await flushMicrotasks();
    await flushMicrotasks();
    assert.strictEqual(fetchCalls.length, 0, "запросов нет");
    assert.strictEqual(service.get(), null);
    assert.strictEqual(service.supports("https://icecast.radiofrance.fr/fip-hifi.aac"), false);
    assert.strictEqual(service.supports("https://ice2.somafm.com/groovesalad-128-mp3"), true);
  });

  /* --- 7. dispose чистит таймеры и подписки --- */
  await test("dispose снимает таймер опроса и подписки стора", async () => {
    service.dispose();
    idle();
    bufferPlaying = false;
    fetchImpl = somafmResponse([GROOVE_TRACK]);
    service.init();
    playSomafm("groove-salad");
    await flushMicrotasks();
    await flushMicrotasks();
    assert.ok(service.get());

    service.dispose();
    assert.strictEqual(service.get(), null, "dispose сбросил подпись");

    // После dispose события стора не должны дёргать fetch.
    fetchCalls.length = 0;
    playSomafm("drone-zone", "https://ice1.somafm.com/dronezone-128-mp3");
    await flushMicrotasks();
    await flushMicrotasks();
    assert.strictEqual(fetchCalls.length, 0, "после dispose запросов нет");
  });

  /* --- 8. Периодический опрос: следующий запрос после интервала --- */
  await test("опрос повторяется по интервалу, трек меняется — событие летит", async () => {
    service.dispose();
    idle();
    bufferPlaying = false;
    fetchCalls.length = 0;
    let call = 0;
    fetchImpl = function () {
      call += 1;
      const songs = call === 1 ? [GROOVE_TRACK] : [DRONE_TRACK];
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ songs }) });
    };
    const events = [];
    const off = store.on("nowplaying", (p) => events.push(p ? p.title : null));
    service.init();
    playSomafm("groove-salad");
    await flushMicrotasks();
    await flushMicrotasks();
    assert.strictEqual(service.get().title, "Razz");

    // Интервал в тесте — 30 с; проверяем лишь то, что цепочка не умерла:
    // следующий sync (как событие playback) снова спрашивает каталог.
    store.setPlayback({ status: "playing", isPlaying: true });
    await flushMicrotasks();
    await flushMicrotasks();
    assert.ok(events.indexOf("Mossfield") !== -1, "новый трек опубликован событием");
    off();
  });

  /* --- 9. Имя канала вырезается из URL --- */
  await test("имя канала SomaFM извлекается из URL с битрейтом и кодеком", async () => {
    // Проверяем через фактический URL запроса.
    service.dispose();
    idle();
    fetchCalls.length = 0;
    fetchImpl = somafmResponse([GROOVE_TRACK]);
    service.init();
    playSomafm("secret-agent", "https://ice4.somafm.com/secretagent-128-mp3");
    await flushMicrotasks();
    await flushMicrotasks();
    assert.ok(
      fetchCalls.length === 1 && fetchCalls[0].url === "https://api.somafm.com/songs/secretagent.json",
      "URL: " + (fetchCalls[0] && fetchCalls[0].url)
    );
  });

  // Финальный cleanup: снимаем оставшийся таймер опроса, чтобы процесс
  // теста завершился сам (без висящих 30-секундных таймеров).
  service.dispose();
  idle();

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
})();
