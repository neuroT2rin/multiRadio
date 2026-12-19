/**
 * services/health.js — проверка станций на откликаемость.
 *
 * Источник считается живым, если браузер смог загрузить его метаданные.
 * Проверка идёт без crossOrigin: нам важна именно воспроизводимость,
 * а не поддержка CORS. Результаты и прогресс публикуются в store —
 * полоса прогресса в шапке подписана на health:progress.
 *
 * Автопроверка событийная: таймера нет. Станция проверяется один раз,
 * признак «уже проверялась» лежит в отдельном ключе хранилища вместе с
 * подписью источников (url+bitrate), поэтому правка источника снова делает
 * станцию непроверенной.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const store = MR.store;
  const config = MR.config;
  const utils = MR.utils;

  let running = false;
  /** Поколение прогона: dispose() увеличивает его, и старый прогон замолкает. */
  let runGeneration = 0;
  let startTimer = null;
  let debounceTimer = null;
  /** Прогон, отложенный до конца текущей проверки: не больше одного. */
  let pendingRun = false;
  /** Отметки автопроверки: { v, stations: { [id]: { sig, at } } }. */
  let marks = null;
  /** Подписи источников на момент последнего разбора события "stations". */
  let knownSigs = null;
  let queuedIds = null;
  const offHandlers = [];

  /** Автопроверки в фоне выполняются, только если пользователь их не выключил. */
  function autoCheckEnabled() {
    return store.state.ui.autoHealthCheck !== false;
  }

  function sourcesSignature(station) {
    return store.getStationSources(station)
      .map(function (source) { return source.url + "|" + (source.bitrate || 0); })
      .join("\n");
  }

  /**
   * A5: сверка подписи источников с зафиксированной на старте прогона.
   * false — станцию удалили или изменили её источники во время прогона:
   * результат устарел и не должен описывать текущую станцию.
   */
  function liveSig(stationId, fixed) {
    const station = store.findStation(stationId);
    if (!station) return false;
    return sourcesSignature(station) === fixed;
  }

  function snapshotSigs() {
    const map = new Map();
    store.state.stations.forEach(function (station) {
      map.set(station.id, sourcesSignature(station));
    });
    return map;
  }

  /* ------------------------------------------------------------------------
     Отметки «станция уже проверялась автоматически»
     ------------------------------------------------------------------------ */

  /** Читает отметки из хранилища: мусор, удалённые станции и хвост отбрасываются. */
  function loadMarks() {
    const result = { v: 1, stations: {} };
    const raw = MR.storage.get(config.autocheckKey, null);
    const saved = raw && typeof raw === "object" ? raw.stations : null;
    if (!saved || typeof saved !== "object") return result;

    const alive = {};
    Object.keys(saved).forEach(function (stationId) {
      const entry = saved[stationId];
      if (!entry || typeof entry !== "object") return;
      if (typeof entry.sig !== "string" || !entry.sig) return;
      alive[stationId] = { sig: entry.sig, at: Number(entry.at) || 0 };
    });

    const limit = config.health.autocheckLimit || 200;
    Object.keys(alive)
      .filter(function (stationId) { return Boolean(store.findStation(stationId)); })
      .sort(function (a, b) { return alive[b].at - alive[a].at; })
      .slice(0, limit)
      .forEach(function (stationId) { result.stations[stationId] = alive[stationId]; });

    return result;
  }

  function ensureMarks() {
    if (!marks) marks = loadMarks();
    return marks;
  }

  /** Записывает отметки, обрезая удалённые станции: ключ не должен расти. */
  function saveMarks() {
    if (!marks) return;
    const limit = config.health.autocheckLimit || 200;
    const alive = marks.stations;
    const next = {};
    Object.keys(alive)
      .filter(function (stationId) { return Boolean(store.findStation(stationId)); })
      .sort(function (a, b) { return (alive[b].at || 0) - (alive[a].at || 0); })
      .slice(0, limit)
      .forEach(function (stationId) { next[stationId] = alive[stationId]; });

    marks.stations = next;
    MR.storage.set(config.autocheckKey, { v: 1, stations: next });
  }

  /** Станция проверялась автоматически и источники с тех пор не менялись. */
  function isVerified(station) {
    if (!station) return false;
    const entry = ensureMarks().stations[station.id];
    return Boolean(entry) && entry.sig === sourcesSignature(station);
  }

  /** @param {{id: string, sig: string}[]} entries */
  function markVerified(entries) {
    const book = ensureMarks();
    const now = Date.now();
    entries.forEach(function (entry) {
      book.stations[entry.id] = { sig: entry.sig, at: now };
    });
    saveMarks();
  }

  /** Станции, у которых нет актуальной отметки автопроверки. */
  function collectUnverified() {
    return store.state.stations.filter(function (station) {
      return !isVerified(station);
    });
  }

  /* ------------------------------------------------------------------------
     Проверка источников
     ------------------------------------------------------------------------ */

  /**
   * Проверяет один адрес через <audio preload="metadata">.
   * Это точнее, чем HEAD: подтверждает, что поток реально декодируется.
   */
  function probeUrl(url) {
    return new Promise(function (resolve) {
      if (!utils.isHttpUrl(url)) {
        resolve({ ok: false, reason: "invalid-url" });
        return;
      }

      let audio = null;
      let finished = false;
      let timer = null;

      function finish(ok, reason) {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        if (audio) {
          try {
            audio.pause();
            audio.removeAttribute("src");
            audio.load();
          } catch (error) {
            /* элемент уже мог быть удалён */
          }
        }
        audio = null;
        resolve({ ok: ok, reason: reason || null });
      }

      try {
        audio = new Audio();
        audio.preload = "metadata";
        audio.muted = true;
        audio.volume = 0;
        audio.addEventListener("loadedmetadata", function () { finish(true, "metadata"); });
        audio.addEventListener("canplay", function () { finish(true, "canplay"); });
        audio.addEventListener("error", function () { finish(false, "media-error"); });

        timer = setTimeout(function () { finish(false, "timeout"); }, config.health.probeTimeoutMs);
        audio.src = url;
        audio.load();
      } catch (error) {
        finish(false, "exception");
      }
    });
  }

  /** Пул воркеров: не больше N одновременных проверок. */
  async function runPool(tasks, limit) {
    let cursor = 0;
    const workers = new Array(Math.min(limit, tasks.length)).fill(null).map(async function () {
      while (cursor < tasks.length) {
        const index = cursor;
        cursor += 1;
        try {
          await tasks[index]();
        } catch (error) {
          console.warn("[MultiRadio] Ошибка проверки источника:", error);
        }
      }
    });
    await Promise.all(workers);
  }

  function selectStations(stationIds) {
    const all = store.state.stations;
    if (!stationIds) return all.slice();
    const wanted = new Set(stationIds);
    return all.filter(function (station) { return wanted.has(station.id); });
  }

  /** Прогон завершён: отпускаем очередь и, если надо, повторяем один раз. */
  function finishRun(dropPending, gen) {
    // Устаревший прогон не должен сбрасывать состояние нового.
    if (gen !== undefined && gen !== runGeneration) return;
    running = false;
    if (dropPending) {
      pendingRun = false;
      return;
    }
    if (!pendingRun) return;
    pendingRun = false;
    startBackground("queued");
  }

  /**
   * Полная проверка станций.
   * @param {{manual?: boolean, stationIds?: string[], reason?: string}} [options]
   *        stationIds ограничивает проверку списком; без него проверяются все станции.
   */
  /**
   * Публичная обёртка: любое исключение внутри прогона не должно оставить
   * флаг running включённым навсегда (иначе автопроверки больше не запустятся).
   */
  async function run(options) {
    const gen = runGeneration;
    try {
      return await executeRun(options, gen);
    } catch (error) {
      if (gen === runGeneration) {
        running = false;
        pendingRun = false;
        try {
          store.setHealthProgress({ running: false, finishedAt: Date.now() });
        } catch (progressError) { /* noop */ }
      }
      console.warn("[MultiRadio] Проверка станций прервана:", error);
      return { ok: false, reason: "exception" };
    }
  }

  async function executeRun(options, gen) {
    const manual = Boolean(options && options.manual);
    const requestedIds = options && Array.isArray(options.stationIds) ? options.stationIds : null;

    // Производительный режим: никаких проверок и сетевых запросов.
    if (store.state.ui.perfMode) {
      if (manual) {
        store.emit("notice", {
          level: "info",
          message: "В производительном режиме проверки отключены.",
        });
      }
      return { ok: false, reason: "perf-mode" };
    }

    if (running) {      if (manual) {
        store.emit("notice", { level: "info", message: "Проверка уже идёт — дождитесь результата." });
      } else {
        // Станции, пришедшие во время прогона, проверим сразу после него.
        pendingRun = true;
      }
      return { ok: false, reason: "busy" };
    }

    const stations = selectStations(requestedIds);

    if (stations.length === 0) {
      if (manual) {
        store.emit("notice", { level: "info", message: "Нет станций для проверки." });
      }
      return { ok: false, reason: "empty" };
    }

    const offline = global.navigator ? global.navigator.onLine === false : false;
    const startedAt = Date.now();
    const playback = store.state.playback;
    /** Подписи фиксируем на старте: станцию могли изменить во время прогона. */
    const signatures = new Map();
    stations.forEach(function (station) {
      signatures.set(station.id, sourcesSignature(station));
    });

    running = true;

    let totalUrls = 0;
    stations.forEach(function (station) {
      totalUrls += store.getStationUrls(station).length;
    });

    if (offline) {
      const results = {};
      stations.forEach(function (station) {
        const urls = store.getStationUrls(station);
        results[station.id] = {
          sources: urls.map(function () { return { ok: false, reason: "offline" }; }),
          checkedAt: Date.now(),
        };
      });
      store.setHealthBatch(results);
      store.setHealthProgress({
        running: false,
        done: totalUrls,
        total: totalUrls,
        stationsDone: stations.length,
        stationsTotal: stations.length,
        startedAt: startedAt,
        finishedAt: Date.now(),
      });
      // Сеть недоступна — отметок не ставим, отложенный прогон бессмысленен.
      finishRun(true, gen);
      if (manual) {
        store.emit("notice", { level: "warning", message: "Сеть недоступна — проверка отложена." });
      }
      return { ok: false, reason: "offline" };
    }

    let done = 0;
    let stationsDone = 0;
    const perStation = new Map();
    /** Одинаковые адреса разных станций проверяем один раз. */
    const uniqueUrls = new Map();
    /** Адрес, который сейчас звучит, повторно не запрашиваем: второй запрос
     *  к тому же потоку может оборвать вещание (ограничение сервера/браузера). */
    const playingUrl = playback.isPlaying && playback.url ? playback.url : "";

    stations.forEach(function (station) {
      const urls = store.getStationUrls(station);
      const entry = {
        station: station,
        urls: urls,
        results: new Array(urls.length).fill(null),
        remaining: urls.length,
      };
      perStation.set(station.id, entry);

      urls.forEach(function (url, index) {
        if (url === playingUrl) {
          entry.results[index] = { ok: true, reason: "now-playing" };
          entry.remaining -= 1;
          return;
        }
        if (!uniqueUrls.has(url)) uniqueUrls.set(url, url);
      });

      if (entry.remaining === 0 && urls.length > 0) {
        stationsDone += 1;
        // A5: подпись сверена перед записью — источники не менялись.
        if (liveSig(station.id, signatures.get(station.id))) {
          store.setHealth(station.id, {
            sources: entry.results.map(function (result) {
              return result || { ok: false, reason: "no-url" };
            }),
            checkedAt: Date.now(),
          });
        }
      }
    });

    const totalToProbe = uniqueUrls.size;

    store.setHealthProgress({
      running: true,
      done: 0,
      total: totalToProbe,
      stationsDone: 0,
      stationsTotal: stations.length,
      startedAt: startedAt,
      finishedAt: 0,
    });

    // Станции без адресов завершаем сразу — их нечем проверять.
    perStation.forEach(function (entry, stationId) {
      if (entry.urls.length > 0) return;
      // A5: станцию правили во время прогона — её «пустой» результат не пишем.
      if (!liveSig(stationId, signatures.get(stationId))) return;
      stationsDone += 1;
      store.setHealth(stationId, {
        sources: [],
        checkedAt: Date.now(),
      });
    });

    const tasks = [];

    uniqueUrls.forEach(function (url) {
      tasks.push(async function () {
        const result = await probeUrl(url);
        // Прогон отменён (dispose) — не трогаем состояние и прогресс.
        if (gen !== runGeneration) return;
        done += 1;

        perStation.forEach(function (entry, stationId) {
          let matched = false;
          entry.urls.forEach(function (stationUrl, index) {
            if (stationUrl !== url) return;
            entry.results[index] = result;
            entry.remaining -= 1;
            matched = true;
          });
          if (!matched) return;

          if (entry.remaining === 0) {
            // A5: станцию правили во время прогона — старый ответ не пишем,
            // заменённый URL попадёт в отложенный прогон после debounce.
            stationsDone += 1;
            if (!liveSig(stationId, signatures.get(stationId))) return;
            store.setHealth(stationId, {
              sources: entry.results.map(function (result) {
                return result || { ok: false, reason: "no-url" };
              }),
              checkedAt: Date.now(),
            });
          }
        });

        store.setHealthProgress({
          done: done,
          total: totalToProbe,
          stationsDone: stationsDone,
        });
      });
    });

    await runPool(tasks, config.health.concurrency);

    if (gen !== runGeneration) return { ok: false, reason: "disposed" };

    const results = {};
    perStation.forEach(function (entry, stationId) {
      // A5: устаревшая станция не попадает в батч — старый ответ не затирает
      // текущее состояние; заменённый URL проверит отложенный прогон.
      if (!liveSig(stationId, signatures.get(stationId))) return;
      results[stationId] = {
        sources: entry.results.map(function (result) {
          return result || { ok: false, reason: "no-url" };
        }),
        checkedAt: Date.now(),
      };
    });

    store.setHealthBatch(results);
    store.setHealthProgress({
      running: false,
      done: totalToProbe,
      total: totalToProbe,
      stationsDone: stations.length,
      stationsTotal: stations.length,
      startedAt: startedAt,
      finishedAt: Date.now(),
    });

    // Ручная проверка — тоже проверка: отметки ставим для всех проверенных станций.
    markVerified(stations.map(function (station) {
      return { id: station.id, sig: signatures.get(station.id) };
    }).filter(function (entry) {
      // A5: правленную во время прогона станцию не отмечаем — она остаётся
      // непроверенной и попадёт в следующий отложенный прогон.
      return Boolean(liveSig(entry.id, entry.sig));
    }));

    const summary = store.getHealthSummary();

    if (manual) {
      store.emit("notice", {
        level: summary.offline === summary.total ? "warning" : "success",
        message: "Проверка завершена: " + summary.online + " онлайн, " +
          summary.fallbackOnly + " только через резерв, " + summary.offline + " недоступно.",
      });
    }

    finishRun(false, gen);

    return { ok: true, summary: summary };
  }

  /**
   * Проверяет только станции без актуальной отметки автопроверки.
   * Если таких нет — тихо выходит.
   */
  async function runUnverified(reason) {
    if (running) {
      pendingRun = true;
      return { ok: false, reason: "busy" };
    }

    const stations = collectUnverified();
    if (stations.length === 0) return { ok: false, reason: "nothing" };

    return run({
      manual: false,
      stationIds: stations.map(function (station) { return station.id; }),
      reason: reason,
    });
  }

  function startBackground(reason) {
    const promise = runUnverified(reason);
    if (promise && typeof promise.catch === "function") {
      promise.catch(function (error) {
        console.warn("[MultiRadio] Автопроверка не выполнена:", error);
      });
    }
    return promise;
  }

  /* ------------------------------------------------------------------------
     Событийные триггеры
     ------------------------------------------------------------------------ */

  /** Новые станции и станции с изменёнными источниками. */
  function takeChangedStations() {
    const current = snapshotSigs();
    const previous = knownSigs;
    knownSigs = current;
    if (!previous) return [];

    const changed = [];
    current.forEach(function (sig, stationId) {
      if (previous.get(stationId) !== sig) changed.push(stationId);
    });
    return changed;
  }

  /** Только правка/добавление станции: debounce, чтобы импорт не плодил прогоны. */
  function scheduleChangedRun(stationIds) {
    queuedIds = (queuedIds || []).concat(stationIds);
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function () {
      debounceTimer = null;
      const ids = Array.from(new Set(queuedIds || []));
      queuedIds = null;
      if (ids.length === 0) return;
      // Прямое следствие действия пользователя — тумблер здесь не проверяем.
      const promise = run({ manual: false, stationIds: ids, reason: "stations" });
      if (promise && typeof promise.catch === "function") {
        promise.catch(function (error) {
          console.warn("[MultiRadio] Автопроверка станции не выполнена:", error);
        });
      }
    }, config.health.autocheckDebounceMs || 500);
  }

  function onStationsChange() {
    const changed = takeChangedStations();
    if (changed.length === 0) return;
    scheduleChangedRun(changed);
  }

  function onNetworkChange(payload) {
    const network = payload || store.state.network;
    if (!network || network.status !== "online") return;
    if (!autoCheckEnabled()) return;
    startBackground("network");
  }

  function onWindowOnline() {
    onNetworkChange({ status: "online", online: true });
  }

  function onVisibilityChange() {
    const doc = global.document;
    if (!doc || doc.visibilityState !== "visible") return;
    if (!autoCheckEnabled()) return;
    startBackground("visibility");
  }

  function init() {
    marks = null;
    ensureMarks();
    knownSigs = snapshotSigs();

    offHandlers.push(store.on("stations", onStationsChange));
    offHandlers.push(store.on("network", onNetworkChange));

    const doc = global.document;
    if (doc && typeof doc.addEventListener === "function") {
      doc.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof global.addEventListener === "function") {
      global.addEventListener("online", onWindowOnline);
    }

    // Небольшая задержка, чтобы интерфейс успел отрисоваться.
    startTimer = setTimeout(function () {
      startTimer = null;
      if (!autoCheckEnabled()) return;
      startBackground("start");
    }, 250);
  }

  function dispose() {
    runGeneration += 1;
    if (startTimer) clearTimeout(startTimer);
    if (debounceTimer) clearTimeout(debounceTimer);
    startTimer = null;
    debounceTimer = null;
    const wasRunning = running;
    running = false;
    pendingRun = false;
    queuedIds = null;
    if (wasRunning) {
      try {
        store.setHealthProgress({ running: false, finishedAt: Date.now() });
      } catch (error) { /* noop */ }
    }

    while (offHandlers.length) {
      const off = offHandlers.pop();
      if (typeof off === "function") off();
    }

    const doc = global.document;
    if (doc && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof global.removeEventListener === "function") {
      global.removeEventListener("online", onWindowOnline);
    }

    knownSigs = null;
    marks = null;
  }

  MR.health = {
    init: init,
    run: run,
    runUnverified: runUnverified,
    dispose: dispose,
    get isRunning() { return running; },
  };
})(window);
