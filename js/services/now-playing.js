/**
 * services/now-playing.js — «Что сейчас в эфире»: исполнитель и трек.
 *
 * F1. Для подтверждённой играющей станции спрашивает у каталога треков
 * (сейчас — SomaFM `api.somafm.com/songs/<channel>.json`, JSON с CORS `*`,
 * без ключа) и публикует результат событием стора `nowplaying` + прямыми
 * подписками `subscribe(fn)`. Адаптеры выбираются по домену потока —
 * станция из `config/stations.js` не меняется, определение динамическое.
 *
 * Правила:
 *  - опрос только при `status === "playing"` и подтверждённой станции;
 *  - смена станции/источника инкрементирует token: поздний ответ прежней
 *    станции игнорируется и не показывается;
 *  - в отмотке (звучит буфер `MR.timemachine.isBufferPlaying()`) трек из
 *    эфира НЕ подставывается: подпись очищается, чтобы не выдавать текущий
 *    трек за звучащий;
 *  - ошибка/нет данных/CORS → пустая подпись (UI показывает её скрытой);
 *  - интервал — setTimeout-цепочка (по умолчанию 30 с), снимается в
 *    `dispose()`; при паузе/стопе опроса нет. perfMode не гейтит запрос
 *    (лёгкий JSON), но в простое никто не опрашивает.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const store = MR.store;
  const utils = MR.utils;

  /** Пауза между опросами каталога, мс. */
  const POLL_INTERVAL_MS = 30000;
  /** Таймаут одного запроса, мс. */
  const REQUEST_TIMEOUT_MS = 8000;

  /**
   * Реестр адаптеров: `matches(url)` — подходит ли источник, `load(url)` →
   * промис с `{ artist, title }` (пустые строки — нет данных). Новый каталог
   * добавляется элементом этого списка.
   */
  const ADAPTERS = [
    {
      id: "somafm",
      matches: function (url) { return hostOf(url) === "somafm.com" || hostOf(url).endsWith(".somafm.com"); },
      load: loadSomaFm,
    },
  ];

  let pollTimer = null;
  let offPlayback = null;
  let offTimemachine = null;
  let token = 0;
  let disposed = false;
  /** Подписчики результата: fn({stationId, artist, title}). */
  const subscribers = new Set();

  /** Текущая подпись: { stationId, artist, title } или null. */
  let current = null;

  function hostOf(url) {
    if (!utils.isHttpUrl(url)) return "";
    try {
      return new URL(String(url)).hostname.toLowerCase();
    } catch (error) {
      return "";
    }
  }

  function adapterFor(url) {
    if (!url) return null;
    return ADAPTERS.find(function (adapter) { return adapter.matches(url); }) || null;
  }

  /* ------------------------------------------------------------------------
     Сеть
     ------------------------------------------------------------------------ */

  function createTimeout() {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, REQUEST_TIMEOUT_MS);
    return {
      signal: controller.signal,
      cleanup: function cleanup() { clearTimeout(timer); },
    };
  }

  async function fetchJson(url) {
    if (typeof global.fetch !== "function") throw new Error("fetch недоступен");
    const timeout = createTimeout();
    try {
      const response = await global.fetch(url, {
        signal: timeout.signal,
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      return await response.json();
    } finally {
      timeout.cleanup();
    }
  }

  /* ------------------------------------------------------------------------
     Адаптер SomaFM
     ------------------------------------------------------------------------ */

  /** `https://ice1.somafm.com/groovesalad-128-mp3` → `groovesalad`. */
  function somaChannelFromUrl(url) {
    try {
      const path = new URL(url).pathname.replace(/^\/+/, "");
      const segment = path.split("/")[0] || "";
      // Отрезаем суффикс битрейта/кодека: `groovesalad-128-mp3` → `groovesalad`.
      const base = segment.replace(/-(?:128|64|32)(?:-mp3|-aacp?-?)?$/i, "").replace(/-+$/, "");
      return base || "";
    } catch (error) {
      return "";
    }
  }

  async function loadSomaFm(url) {
    const channel = somaChannelFromUrl(url);
    if (!channel) return { artist: "", title: "" };
    const data = await fetchJson("https://api.somafm.com/songs/" + channel + ".json");
    const songs = data && Array.isArray(data.songs) ? data.songs : [];
    const first = songs[0] || {};
    return {
      artist: cleanMeta(first.artist),
      title: cleanMeta(first.title),
    };
  }

  function cleanMeta(value) {
    if (typeof value !== "string") return "";
    return value.replace(/\s+/g, " ").trim().slice(0, 120);
  }

  /* ------------------------------------------------------------------------
     Опрос и публикация
     ------------------------------------------------------------------------ */

  function publish(next) {
    current = next;
    store.emit("nowplaying", next);
    Array.from(subscribers).forEach(function (fn) {
      try {
        fn(next);
      } catch (error) {
        console.error("[MultiRadio] Ошибка подписчика now-playing:", error);
      }
    });
  }

  function clearPoll() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  }

  /** Смена станции: сброс подписи и игнор поздних ответов. */
  function resetStation() {
    token += 1;
    clearPoll();
    if (current) publish(null);
  }

  async function pollOnce() {
    if (disposed) return;
    const playback = store.state.playback;
    if (playback.status !== "playing" || !playback.stationId || !playback.url) return;

    const stationId = playback.stationId;
    const url = playback.url;
    const adapter = adapterFor(url);
    if (!adapter) return;

    // В отмотке звучит буфер: текущий трек эфира не выдавать за звучащий.
    if (MR.timemachine && typeof MR.timemachine.isBufferPlaying === "function" &&
        MR.timemachine.isBufferPlaying()) return;

    const myToken = token;

    let track = { artist: "", title: "" };
    try {
      track = await adapter.load(url);
    } catch (error) {
      /* нет данных / CORS / сеть — пустая подпись, не ошибка приложения */
      track = { artist: "", title: "" };
    }

    // Поздний ответ: станция уже сменилась (или опрос снят) — игнорируем.
    if (disposed || myToken !== token) return;

    const nowPlayback = store.state.playback;
    if (nowPlayback.stationId !== stationId || nowPlayback.status !== "playing") return;

    const next = (track.artist || track.title)
      ? { stationId: stationId, artist: track.artist, title: track.title }
      : null;

    // Повторяющуюся подпись не переизлучаем — без лишних перерисовок.
    if (next && current && current.stationId === stationId &&
        current.artist === next.artist && current.title === next.title) return;

    publish(next);
  }

  function schedulePoll(delayMs) {
    clearPoll();
    if (disposed) return;
    pollTimer = setTimeout(function () {
      pollTimer = null;
      pollOnce().then(rearmPoll).catch(rearmPoll);
    }, delayMs);
  }

  /**
   * Перепланирование интервала после завершённого опроса. Если более
   * свежий sync() уже назначил свой опрос (например, после смены станции) —
   * не трогаем его: поздний конкурент не должен отменять актуальный план.
   * В паузе/стопе цепочка гаснет — опрос продолжится только в playing.
   */
  function rearmPoll() {
    if (disposed || pollTimer) return;
    const playback = store.state.playback;
    if (playback.status !== "playing" || !playback.stationId || !playback.url) return;
    schedulePoll(POLL_INTERVAL_MS);
  }

  /** Синхронизация по событию playback: старт/сброс/пауза опроса. */
  function sync() {
    if (disposed) return;
    const playback = store.state.playback;

    if (playback.status !== "playing" || !playback.stationId || !playback.url) {
      // Не играем (пауза/стоп/ошибка/подключение) — не опрашивать,
      // подпись снимаем только при смене станции или полной остановке.
      if (playback.status === "idle" || playback.status === "error") resetStation();
      else clearPoll();
      return;
    }

    if (current && current.stationId !== playback.stationId) {
      resetStation();
    }

    schedulePoll(0);
  }

  /* ------------------------------------------------------------------------
     Жизненный цикл
     ------------------------------------------------------------------------ */

  function init() {
    disposed = false;
    token += 1;
    clearPoll();

    if (offPlayback) offPlayback();
    if (offTimemachine) offTimemachine();
    offPlayback = store.on("playback", sync);
    // Возврат в live / уход в отмотку: обновляем видимость подписи сразу.
    offTimemachine = store.on("timemachine", handleTimemachine);

    sync();
  }

  function handleTimemachine() {
    if (disposed) return;
    const bufferPlaying = Boolean(
      MR.timemachine && typeof MR.timemachine.isBufferPlaying === "function" &&
      MR.timemachine.isBufferPlaying()
    );
    if (bufferPlaying && current) {
      // Ушли в буфер: трек эфира больше не «звучащий» — прячем подпись.
      publish(null);
    } else if (!bufferPlaying && !current) {
      // Вернулись в live — можно спросить каталог заново.
      schedulePoll(0);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    token += 1;
    clearPoll();
    if (offPlayback) offPlayback();
    if (offTimemachine) offTimemachine();
    offPlayback = null;
    offTimemachine = null;
    if (current) publish(null);
  }

  MR.nowPlaying = {
    init: init,
    dispose: dispose,
    sync: sync,
    /** Подписка на результат: fn({stationId, artist, title}|null) → отписка. */
    subscribe: function subscribe(fn) {
      subscribers.add(fn);
      return function off() { subscribers.delete(fn); };
    },
    /** Текущая подпись (копия) или null. */
    get: function get() {
      return current ? { stationId: current.stationId, artist: current.artist, title: current.title } : null;
    },
    /** Есть ли у источника известный каталог треков. */
    supports: function supports(url) {
      return Boolean(adapterFor(url));
    },
  };
})(window);
