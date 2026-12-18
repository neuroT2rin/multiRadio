/**
 * services/stats.js — статистика прослушивания.
 *
 * Копит секунды по станции и жанру, пока идёт воспроизведение, и хранит
 * их отдельным ключом localStorage (не часть основного снимка состояния).
 * Не трогает DOM: UI подписан на событие store «stats».
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const store = MR.store;

  const KEY = MR.config.statsKey;

  let data = { totalSeconds: 0, stations: {}, genres: {} };
  let startedAt = 0;
  let activeStationId = null;
  let saveTimer = null;
  let tickTimer = null;
  let offHandlers = [];
  let onVisibility = null;
  let onBeforeUnload = null;

  function fresh() {
    return { totalSeconds: 0, stations: {}, genres: {} };
  }

  function normalize(raw) {
    const result = fresh();
    if (!raw || typeof raw !== "object") return result;

    const total = Number(raw.totalSeconds);
    if (Number.isFinite(total) && total > 0) result.totalSeconds = total;

    if (raw.stations && typeof raw.stations === "object") {
      Object.keys(raw.stations).forEach(function (id) {
        const entry = raw.stations[id];
        const seconds = Number(entry && entry.seconds);
        if (!Number.isFinite(seconds) || seconds <= 0) return;
        result.stations[id] = {
          seconds: seconds,
          lastAt: Number(entry.lastAt) || 0,
        };
      });
    }

    if (raw.genres && typeof raw.genres === "object") {
      Object.keys(raw.genres).forEach(function (name) {
        const seconds = Number(raw.genres[name]);
        if (!Number.isFinite(seconds) || seconds <= 0) return;
        result.genres[name] = seconds;
      });
    }

    return result;
  }

  function load() {
    data = normalize(MR.storage.get(KEY, null));
  }

  function genreOf(station) {
    if (!station || !station.genre) return "Без жанра";
    const head = station.genre.split("/")[0].trim();
    return head || "Без жанра";
  }

  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(function () {
      saveTimer = null;
      saveNow();
    }, 4000);
  }

  function saveNow() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    MR.storage.set(KEY, data);
    store.emit("stats");
  }

  function commit(now) {
    if (!startedAt || !activeStationId) return;
    const seconds = (now - startedAt) / 1000;
    startedAt = now;
    if (seconds < 0.5) return;

    data.totalSeconds += seconds;

    const entry = data.stations[activeStationId] ||
      (data.stations[activeStationId] = { seconds: 0, lastAt: 0 });
    entry.seconds += seconds;
    entry.lastAt = now;

    const genre = genreOf(store.findStation(activeStationId));
    data.genres[genre] = (data.genres[genre] || 0) + seconds;

    scheduleSave();
  }

  function isPerfMode() {
    return Boolean(store.state.ui && store.state.ui.perfMode);
  }

  function sync() {
    const playback = store.state.playback;
    // Производительный режим замораживает счётчики: уже накопленные секунды
    // фиксируются, а новое время не идёт до выхода из режима.
    const frozen = isPerfMode();

    if (playback.isPlaying && playback.stationId && !frozen) {
      if (activeStationId && activeStationId !== playback.stationId) {
        commit(Date.now());
        startedAt = 0;
      }
      if (!startedAt) {
        activeStationId = playback.stationId;
        startedAt = Date.now();
      }
      return;
    }

    if (startedAt) {
      commit(Date.now());
      startedAt = 0;
      saveNow();
    }
    activeStationId = null;
  }

  /** Топ станций и жанров для панели. */
  function getSummary() {
    const stations = Object.keys(data.stations)
      .map(function (id) {
        const station = store.findStation(id);
        if (!station) return null;
        return {
          id: id,
          name: station.name,
          emoji: station.emoji,
          seconds: data.stations[id].seconds,
        };
      })
      .filter(Boolean)
      .sort(function (a, b) { return b.seconds - a.seconds; });

    const genres = Object.keys(data.genres)
      .map(function (name) { return { name: name, seconds: data.genres[name] }; })
      .filter(function (item) { return item.seconds >= 1; })
      .sort(function (a, b) { return b.seconds - a.seconds; });

    return {
      totalSeconds: data.totalSeconds,
      stations: stations.slice(0, 5),
      genres: genres.slice(0, 5),
      stationsTracked: stations.length,
    };
  }

  function reset() {
    data = fresh();
    startedAt = 0;
    activeStationId = null;
    MR.storage.remove(KEY);
    // Если радио играет, отсчёт продолжается с текущего момента.
    sync();
    store.emit("stats");
  }

  function init() {
    if (tickTimer || offHandlers.length) dispose();
    load();

    offHandlers = [
      store.on("playback", sync),
      // Вход в производительный режим фиксирует накопленное время, выход — снова
      // запускает отсчёт, если радио играет.
      store.on("ui", sync),
      store.on("stations", pruneDeleted),
    ];

    onVisibility = function () {
      if (document.visibilityState === "hidden") {
        if (startedAt) commit(Date.now());
        saveNow();
      } else {
        sync();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    onBeforeUnload = function () {
      if (startedAt) commit(Date.now());
      saveNow();
    };
    global.addEventListener("beforeunload", onBeforeUnload);

    tickTimer = setInterval(function () {
      // Производительный режим не накапливает статистику.
      if (isPerfMode()) return;
      if (startedAt) {
        commit(Date.now());
        saveNow();
      }
    }, 30000);

    sync();
  }

  /** Удалённые станции не должны висеть в статистике вечно. */
  function pruneDeleted() {
    let changed = false;
    Object.keys(data.stations).forEach(function (id) {
      if (!store.findStation(id)) {
        delete data.stations[id];
        changed = true;
      }
    });
    if (changed) scheduleSave();
  }

  function dispose() {
    while (offHandlers.length) {
      const off = offHandlers.pop();
      if (typeof off === "function") off();
    }
    if (onVisibility) {
      if (typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      onVisibility = null;
    }
    if (onBeforeUnload) {
      if (typeof global.removeEventListener === "function") {
        global.removeEventListener("beforeunload", onBeforeUnload);
      }
      onBeforeUnload = null;
    }
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = null;
    if (startedAt) commit(Date.now());
    saveNow();
  }

  MR.stats = {
    init: init,
    dispose: dispose,
    getSummary: getSummary,
    reset: reset,
    saveNow: saveNow,
  };
})(window);
