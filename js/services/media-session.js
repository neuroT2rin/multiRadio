/**
 * services/media-session.js — системные медиаклавиши и метаданные.
 *
 * Интеграция с Media Session API: экран блокировки, уведомление ОС,
 * кнопки на наушниках и клавиатуре. Сервис не создаёт свои элементы
 * управления и не запускает таймеров — только синхронизирует состояние
 * стора с `navigator.mediaSession`. Если API недоступен, молча выключается.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const store = MR.store;

  const ARTWORK_SIZE = 256;
  const ARTWORK_FONT = '160px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';

  /** Действия ОС → вызовы движка. Обработчики ставятся один раз в init(). */
  const ACTIONS = {
    play: function () {
      const playback = store.state.playback;
      if (playback.isPlaying || playback.status === "connecting" ||
          playback.status === "buffering" || playback.status === "playing") return;
      MR.audio.toggle();
    },
    pause: function () {
      const status = store.state.playback.status;
      if (status === "idle" || status === "error" || status === "blocked") return;
      MR.audio.pause();
    },
    stop: function () {
      MR.audio.stop();
    },
    previoustrack: function () {
      MR.audio.prev();
    },
    nexttrack: function () {
      MR.audio.next();
    },
  };

  const HANDLER_NAMES = Object.keys(ACTIONS);

  let offPlayback = null;
  let offStations = null;
  let offNowPlaying = null;
  let disposed = false;
  let lastKey = "";
  let artworkCache = new Map();

  function getSession() {
    const navigator = global.navigator;
    const session = navigator && navigator.mediaSession;
    return session && typeof session === "object" ? session : null;
  }

  function isSupported() {
    return Boolean(getSession());
  }

  /** Картинка для уведомления: генерируем PNG с эмодзи станции. */
  function makeArtwork(emoji) {
    const key = emoji || "📻";
    if (artworkCache.has(key)) return artworkCache.get(key);

    let artwork = [];
    try {
      if (typeof document === "undefined" || typeof document.createElement !== "function") {
        artworkCache.set(key, artwork);
        return artwork;
      }
      const canvas = document.createElement("canvas");
      canvas.width = ARTWORK_SIZE;
      canvas.height = ARTWORK_SIZE;
      const context = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
      if (!context) {
        artworkCache.set(key, artwork);
        return artwork;
      }

      const gradient = context.createLinearGradient(0, 0, ARTWORK_SIZE, ARTWORK_SIZE);
      gradient.addColorStop(0, "#0b1220");
      gradient.addColorStop(1, "#12324a");
      context.fillStyle = gradient;
      context.fillRect(0, 0, ARTWORK_SIZE, ARTWORK_SIZE);
      context.font = ARTWORK_FONT;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(key, ARTWORK_SIZE / 2, ARTWORK_SIZE / 2 + 8);

      const src = canvas.toDataURL("image/png");
      if (src && /^data:image\//.test(src)) {
        artwork = [{ src: src, sizes: ARTWORK_SIZE + "x" + ARTWORK_SIZE, type: "image/png" }];
      }
    } catch (error) {
      artwork = [];
    }

    artworkCache.set(key, artwork);
    return artwork;
  }

  function playbackState() {
    switch (store.state.playback.status) {
      case "playing":
      case "buffering":
        return "playing";
      case "connecting":
      case "paused":
      case "blocked":
        return "paused";
      default:
        return "none";
    }
  }

  function buildKey(station, state) {
    if (!station) return "none|" + state;
    // F1: трек меняет подпись, чтобы ОС-метаданные обновились при смене песни.
    const track = MR.nowPlaying ? MR.nowPlaying.get() : null;
    const trackKey = track && track.stationId === station.id
      ? (track.artist || "") + "/" + (track.title || "")
      : "";
    return [
      station.id,
      station.name,
      station.genre,
      station.emoji,
      trackKey,
      state,
    ].join("|");
  }

  function sync() {
    if (disposed) return;
    const session = getSession();
    if (!session) return;

    const station = store.getCurrentStation();
    const state = playbackState();
    const key = buildKey(station, state);
    if (key === lastKey) return;

    // Флаг успеха записи metadata: при сбое ключ не запоминается, поэтому
    // та же станция повторит попытку при следующем sync(). Повтор инициируется
    // только событиями playback/stations/nowplaying — собственного таймера
    // у сервиса нет.
    let metadataOk = true;

    try {
      if (station && typeof global.MediaMetadata === "function") {
        // F1: если для станции известен трек — показываем его; иначе —
        // имя станции, как раньше.
        const track = MR.nowPlaying ? MR.nowPlaying.get() : null;
        const knownTrack = track && track.stationId === station.id &&
          (track.artist || track.title);
        session.metadata = new global.MediaMetadata({
          title: knownTrack ? (track.title || station.name) : station.name,
          artist: knownTrack ? (track.artist || station.name) : "MultiRadio",
          album: knownTrack ? (station.name + " · интернет-радио") : (station.genre || "Интернет-радио"),
          artwork: makeArtwork(station.emoji),
        });
      } else if (!station) {
        session.metadata = null;
      }
    } catch (error) {
      metadataOk = false; /* метаданные не обязательны для работы радио */
    }

    // lastKey обновляется только после успешной записи metadata —
    // разовый сбой не считается «станция уже показана».
    if (metadataOk) lastKey = key;

    try {
      session.playbackState = state;
    } catch (error) {
      /* некоторые браузеры только для чтения */
    }
  }

  function clearHandlers(session) {
    HANDLER_NAMES.forEach(function (name) {
      try {
        session.setActionHandler(name, null);
      } catch (error) {
        /* действие не поддерживается браузером */
      }
    });
  }

  function init() {
    disposed = false;
    lastKey = "";
    const session = getSession();
    if (!session) return;

    HANDLER_NAMES.forEach(function (name) {
      try {
        session.setActionHandler(name, ACTIONS[name]);
      } catch (error) {
        /* действие не поддерживается браузером */
      }
    });

    // Повторный init не должен удваивать подписки.
    if (offPlayback) offPlayback();
    if (offStations) offStations();
    if (offNowPlaying) offNowPlaying();
    offPlayback = store.on("playback", sync);
    offStations = store.on("stations", sync);
    // F1: смена трека обновляет и метаданные ОС.
    offNowPlaying = store.on("nowplaying", sync);
    sync();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;

    if (offPlayback) offPlayback();
    if (offStations) offStations();
    if (offNowPlaying) offNowPlaying();
    offPlayback = null;
    offStations = null;
    offNowPlaying = null;

    const session = getSession();
    if (!session) return;
    clearHandlers(session);
    try { session.metadata = null; } catch (error) { /* noop */ }
    try { session.playbackState = "none"; } catch (error) { /* noop */ }
    lastKey = "";
  }

  MR.mediaSession = {
    init: init,
    dispose: dispose,
    sync: sync,
    isSupported: isSupported,
  };
})(window);
