/**
 * services/health.js — проверка станций на откликаемость.
 *
 * Источник считается живым, если браузер смог загрузить его метаданные.
 * Проверка идёт без crossOrigin: нам важна именно воспроизводимость,
 * а не поддержка CORS. Результаты и прогресс публикуются в store —
 * полоса прогресса в шапке подписана на health:progress.
 *
 * Автопроверка (H1) — один планировщик с двумя источниками задач в одной
 * очереди ограниченной нагрузки:
 *  1. Первичная проверка всех станций без отметки (включая скрытые и вне
 *     экрана); изменение URL (подпись `url|bitrate`) требует новой проверки.
 *  2. Повторная — только по истечении интервала с последней проверки
 *     (config.health.recheckIntervalMs) и только для реально видимых строк
 *     активной панели: список строк сообщает ui/stations.js через
 *     IntersectionObserver. Ушедшие с экрана строки снимают ожидающие
 *     повторы; возврат на экран не обнуляет срок и не копит повторы.
 *  3. B22: периодическая проверка по настраиваемому интервалу
 *     (ui.autocheckIntervalSec, по умолчанию 30 с) со степенями:
 *     «Относительная» (ui.autocheckMode === "visible", по умолчанию) —
 *     каждые N секунд в очередь повторов попадают только видимые строки;
 *     «Абсолютная» ("all") — все станции стора; «Отключено» ("off") —
 *     периодической проверки нет. Один interval-таймер на сервис,
 *     пересоздаётся при смене режима/интервала, снимается в dispose().
 *     Непроверенная станция, ставшая видимой, стартует первичную проверку
 *     сразу (noteStationVisible), без ожидания интервалов.
 *  4. Один планировщик: таймеров на строку нет, фоновая проба URL — одна
 *     за раз (config.health.backgroundConcurrency) с паузой между стартами
 *     (config.health.backgroundPauseMs). Справедливость №9: первичные
 *     задачи имеют строгий приоритет, повторные — гарантированную долю
 *     (одна повторная на config.health.recheckFairShare первичных,
 *     по умолчанию 1:4): поток повторов не перебивает первичную проверку
 *     хвоста списка, а сами повторы не голодают. Совпадающие и звучащий
 *     URL не дублируются, перед стартом сверяется актуальность очереди.
 *     Статусы пишутся пакетно (прогон завершается одним setHealthBatch;
 *     точечные setHealth — по ходу).
 *  5. В минималистичном режиме или при выключенной автопроверке планировщик
 *     снят: таймеры очищены, новые фоновые пробы не стартуют. При скрытой
 *     вкладке, офлайне, подключении/буферизации эфира новые фоновые запросы
 *     приостанавливаются; после паузы очередь пересчитывается без всплеска.
 *
 * Ручная проверка (и проверка изменённой станции) идёт вне планировщика
 * обычным пулом и приоритетнее фоновой: на время ручного прогона фоновые
 * старты приостановлены, совпадающие URL не дублируются.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const store = MR.store;
  const config = MR.config;
  const utils = MR.utils;

  /* ------------------------------------------------------------------------
     Состояние прогона
     ------------------------------------------------------------------------ */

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
  /** Активный фоновый/ручной прогон: perStation, счётчики, подписи. */
  let activeRun = null;

  /* ------------------------------------------------------------------------
     Планировщик H1: две очереди задач, одна фоновая проба за раз
     ------------------------------------------------------------------------ */

  let schedulerOn = false;
  let paused = false;
  let pauseReason = "";
  /** Пауза между стартами фоновых проб (config.health.backgroundPauseMs). */
  let probeTimer = null;
  /** Ближайший срок повторной проверки видимых строк. */
  let recheckTimer = null;
  let recheckDueAt = 0;
  /**
   * B22: единый таймер периодической проверки (setInterval). «off» — снят;
   * «visible»/«all» — каждые ui.autocheckIntervalSec секунд ставит задачи
   * в повторную очередь планировщика. Смена режима/интервала пересоздаёт его.
   */
  let autocheckTimer = null;
  /** Интервал текущего autocheckTimer (мс) — для пересоздания при смене. */
  let autocheckTimerMs = 0;
  /**
   * №9 (справедливость): сколько первичных проб обслужено подряд без
   * единой повторной. Пока обе очереди непусты, первичные задачи имеют
   * строгий приоритет, но не более (recheckFairShare − 1) подряд —
   * каждая recheckFairShare-я задача отдаётся повторной, чтобы те
   * не голодали, а первичная проверка хвоста списка доходит до конца.
   */
  let runsSinceRecheck = 0;
  /** Счётчики обслуженных задач планировщика (№9: статистика и тесты). */
  let servedPrimary = 0;
  let servedRecheck = 0;
  /** url -> Set<stationId>: первичные задачи (станции без отметки). */
  const primaryUrls = new Map();
  /** url -> Set<stationId>: повторные задачи (видимые строки с истёкшим сроком). */
  const recheckUrls = new Map();
  /**
   * URL, которые в относительном режиме уже один раз переставлены в конец
   * очереди из-за невидимости. Если задача снова дошла до головы и строка
   * всё ещё скрыта — снимаем её (в visible-режиме скрытые не проверяются).
   */
  const deferredHidden = new Set();
  /** url -> { gen, manual }: идущие пробы (включая прямые, вне планировщика). */
  const inFlight = new Map();
  /** stationId -> { el, visible }: строки активной панели (от ui/stations.js). */
  const observable = new Map();
  /** stationId -> true: строки, заявленные видимыми без наблюдателя (fallback). */
  const registeredFallback = new Set();
  /**
   * Владелец набора видимых строк: "cards" | "console" | null. Пока владелец
   * назначен, записи другого представления игнорируются — скрытая панель не
   * может перезаписать набор строк видимой.
   */
  let observableOwner = null;
  /** stationId -> срок повторной проверки (мс, абсолютные). */
  const recheckDue = new Map();
  /** Ожидающие завершения очереди фоновые прогоны. */
  let drainWaiters = [];

  function healthConfig() {
    return (config && config.health) || {};
  }

  function recheckIntervalMs() {
    return healthConfig().recheckIntervalMs || 1800000;
  }

  function backgroundPauseMs() {
    return healthConfig().backgroundPauseMs || 350;
  }

  function backgroundConcurrency() {
    return healthConfig().backgroundConcurrency || 1;
  }

  /**
   * №9: гарантированная доля повторных задач — одна повторная на N
   * первичных, пока есть спрос в обеих очередях. Внутренняя политика
   * планировщика (config.health.recheckFairShare), не настройка UI.
   */
  function recheckFairShare() {
    const value = Number(healthConfig().recheckFairShare);
    return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 4;
  }

  /** B22: текущая степень периодической проверки из стора. */
  function autocheckMode() {
    const ui = store.state.ui || {};
    return config.autocheckModes.indexOf(ui.autocheckMode) !== -1
      ? ui.autocheckMode
      : config.autocheckModes[0];
  }

  /** B22: интервал периодической проверки в миллисекундах. */
  function autocheckIntervalMs() {
    const seconds = Number(store.state.ui.autocheckIntervalSec);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return (config.autocheckIntervalSecDefault || 30) * 1000;
    }
    return seconds * 1000;
  }

  /** Автопроверки в фоне выполняются, только если пользователь их не выключил. */
  function autoCheckEnabled() {
    return store.state.ui.autoHealthCheck !== false;
  }

  /**
   * Фоновые запросы приостанавливаются при скрытой вкладке, офлайне и
   * подключении/буферизации эфира — а также ручной проверкой и perfMode.
   */
  function backgroundAllowed() {
    if (paused) return false;
    if (store.state.ui.perfMode) return false;
    if (!autoCheckEnabled()) return false;
    const doc = global.document;
    if (doc && doc.visibilityState === "hidden") return false;
    if (global.navigator && global.navigator.onLine === false) return false;
    const status = store.state.playback.status;
    if (status === "connecting" || status === "buffering") return false;
    return true;
  }

  function sourcesSignature(station) {
    return store.getStationSources(station)
      .map(function (source) { return source.url + "|" + (source.bitrate || 0); })
      .join("\n");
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

    const limit = healthConfig().autocheckLimit || 200;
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
    const limit = healthConfig().autocheckLimit || 200;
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
     Очереди планировщика
     ------------------------------------------------------------------------ */

  function schedulerInFlight() {
    let count = 0;
    inFlight.forEach(function (info) { if (!info.manual) count += 1; });
    return count;
  }

  function isUrlQueued(url) {
    return primaryUrls.has(url) || recheckUrls.has(url) || inFlight.has(url);
  }

  function enqueue(url, stationIds, kind) {
    const target = kind === "recheck" ? recheckUrls : primaryUrls;
    let who = target.get(url);
    if (!who) {
      who = new Set();
      target.set(url, who);
    }
    stationIds.forEach(function (stationId) {
      who.add(stationId);
      // Станция, добавленная в очередь во время прогона, должна попасть в
      // его perStation — иначе finishProbeUrl не найдёт её и результат
      // пробы потеряется (актуальная подпись/URL фиксируются здесь же).
      registerRunStation(store.findStation(stationId), kind);
    });
  }

  /** Убирает URL из очередей (целиком или только перечисленные станции). */
  function removeFromQueue(url, stationIds) {
    [primaryUrls, recheckUrls].forEach(function (map) {
      const who = map.get(url);
      if (!who) return;
      if (stationIds) {
        stationIds.forEach(function (stationId) { who.delete(stationId); });
        if (who.size === 0) map.delete(url);
      } else {
        map.delete(url);
      }
    });
    if (!primaryUrls.has(url) && !recheckUrls.has(url)) deferredHidden.delete(url);
  }

  function stationsWithUrl(perStation, url) {
    const ids = [];
    perStation.forEach(function (entry, stationId) {
      if (entry.urls.indexOf(url) !== -1) ids.push(stationId);
    });
    return ids;
  }

  /** Ставит URL фонового прогона в первичную очередь. false — уже в очереди/в работе. */
  function enqueueRunUrl(url, stationIds) {
    if (isUrlQueued(url)) return false;
    enqueue(url, stationIds, "primary");
    return true;
  }

  /**
   * №9 (справедливость): строгий приоритет первичных задач с гарантированной
   * долей повторных. Пока есть спрос в обеих очередях, повторная задача
   * обслуживается не реже каждой recheckFairShare-й: первичные проверки
   * не перебиваются потоком повторов (хвост списка доходит до проверки),
   * а повторные сами не голодают. Очередь без спроса не влияет на выбор.
   */
  /**
   * В относительном режиме скрытая строка не должна занимать голову очереди:
   * сначала отдаём URL с видимой строкой. Полностью невидимый URL один раз
   * переставляем в конец, а если он снова дошёл до головы — снимаем.
   * Без наблюдателя видимость неизвестна, поэтому работает прежний FIFO
   * (H1: первичная проверка включает и скрытые строки).
   */
  function visibilityKnown() {
    return autocheckMode() !== "all" && observingRows();
  }

  function isStationHidden(stationId) {
    if (!visibilityKnown()) return false;
    const meta = observable.get(stationId);
    return Boolean(meta) && !meta.visible;
  }

  function stationEligibleForBackground(station) {
    return Boolean(station) && !isStationHidden(station.id);
  }

  function taskFullyHidden(map, url) {
    if (!visibilityKnown()) return false;
    const who = map.get(url);
    if (!who || who.size === 0) return false;
    let known = 0;
    let hidden = true;
    who.forEach(function (stationId) {
      const meta = observable.get(stationId);
      if (!meta) {
        hidden = false;
        return;
      }
      known += 1;
      if (meta.visible) hidden = false;
    });
    return known > 0 && hidden;
  }

  function takeNextTask(map) {
    if (!visibilityKnown()) return map.size > 0 ? map.keys().next().value : null;
    let guard = map.size * 2 + 4;
    while (map.size > 0 && guard > 0) {
      guard -= 1;
      const url = map.keys().next().value;
      if (!taskFullyHidden(map, url)) return url;
      if (deferredHidden.has(url)) {
        removeFromQueue(url);
        deferredHidden.delete(url);
        continue;
      }
      deferredHidden.add(url);
      const who = map.get(url);
      map.delete(url);
      map.set(url, who);
    }
    return map.size > 0 ? map.keys().next().value : null;
  }

  function pickNextUrl() {
    const hasPrimary = primaryUrls.size > 0;
    const hasRecheck = recheckUrls.size > 0;
    if (!hasPrimary && !hasRecheck) return null;

    if (!visibilityKnown()) {
      if (hasPrimary && hasRecheck) {
        const share = recheckFairShare();
        const target = runsSinceRecheck >= share - 1 ? recheckUrls : primaryUrls;
        return target.keys().next().value;
      }
      if (hasPrimary) return primaryUrls.keys().next().value;
      return recheckUrls.keys().next().value;
    }

    // Относительный режим: сначала видимые задачи. Строгий приоритет
    // первичных и доля повторных (№9) сохранены для равной видимости.
    if (hasPrimary && hasRecheck) {
      const share = recheckFairShare();
      const preferred = runsSinceRecheck >= share - 1 ? recheckUrls : primaryUrls;
      const other = preferred === primaryUrls ? recheckUrls : primaryUrls;
      const first = takeNextTask(preferred);
      if (first) return first;
      return takeNextTask(other);
    }
    return takeNextTask(hasPrimary ? primaryUrls : recheckUrls);
  }

  function clearProbeTimer() {
    if (probeTimer) {
      clearTimeout(probeTimer);
      probeTimer = null;
    }
  }

  function clearRecheckTimer() {
    if (recheckTimer) {
      clearTimeout(recheckTimer);
      recheckTimer = null;
    }
    recheckDueAt = 0;
  }

  /** B22: снимает единый интервал-таймер периодической проверки. */
  function clearAutocheckTimer() {
    if (autocheckTimer) {
      clearInterval(autocheckTimer);
      autocheckTimer = null;
    }
    autocheckTimerMs = 0;
  }

  /**
   * B22: единый интервал-таймер периодической проверки. mode «off» и
   * снятый планировщик — таймера нет; смена режима/интервала пересоздаёт его.
   */
  function syncAutocheckTimer() {
    if (!schedulerOn) {
      clearAutocheckTimer();
      return;
    }
    if (autocheckMode() === "off") {
      clearAutocheckTimer();
      return;
    }
    const ms = autocheckIntervalMs();
    // Пересоздание только при смене интервала: лишних тиков не плодим.
    // В браузере setInterval возвращает Number — свойство на него не
    // ставится (strict TypeError), интервал храним отдельно (B22).
    if (autocheckTimer) {
      if (autocheckTimerMs === ms) return;
      clearAutocheckTimer();
    }
    autocheckTimer = setInterval(function () { onAutocheckInterval(); }, ms);
    autocheckTimerMs = ms;
  }

  /** B22: истёк интервал периодической проверки — ставим задачи. */
  function onAutocheckInterval() {
    if (!schedulerOn || paused) return;
    if (!backgroundAllowed()) return; // perfMode, hidden, офлайн, тумблер
    const mode = autocheckMode();
    if (mode === "off") return;

    const playback = store.state.playback;
    const playingUrl = playback.isPlaying && playback.url ? playback.url : "";
    let addedAny = false;

    if (mode === "all") {
      // «Абсолютная»: периодическая проверка всех станций стора.
      store.state.stations.forEach(function (station) {
        store.getStationUrls(station).forEach(function (url) {
          if (url === playingUrl) return;
          if (!utils.isHttpUrl(url)) return;
          if (isUrlQueued(url)) return;
          enqueue(url, [station.id], "recheck");
          addedAny = true;
        });
      });
    } else {
      // «Относительная»: только реально видимые строки активной панели.
      const visibleIds = [];
      store.state.stations.forEach(function (station) {
        if (isRowVisible(station.id)) visibleIds.push(station.id);
      });
      visibleIds.forEach(function (stationId) {
        const station = store.findStation(stationId);
        if (!station) return;
        store.getStationUrls(station).forEach(function (url) {
          if (url === playingUrl) return;
          if (!utils.isHttpUrl(url)) return;
          if (isUrlQueued(url)) return;
          enqueue(url, [stationId], "recheck");
          addedAny = true;
        });
      });
    }

    if (addedAny) ensureBackgroundRun("autocheck-" + mode);
  }

  /**
   * Единственная точка старта фоновых проб: одна за раз, с паузой между
   * стартами. Повторная задача перед стартом сверяется с актуальным
   * состоянием строки — ушедшие с экрана снимаются с очереди.
   */
  function pump() {
    if (!schedulerOn || probeTimer) return;
    for (;;) {
      if (!running || !backgroundAllowed()) return;
      if (schedulerInFlight() >= backgroundConcurrency()) {
        // Занято: повторяем попытку после паузы (без всплеска запросов).
        probeTimer = setTimeout(function () {
          probeTimer = null;
          pump();
        }, backgroundPauseMs());
        return;
      }

      const url = pickNextUrl();
      if (!url) {
        if (recheckTimer) clearRecheckTimer();
        runsSinceRecheck = 0; // обе очереди пусты — эпоха начинается заново
        notifyDrainIfEmpty();
        return;
      }
      deferredHidden.delete(url);

      // Звучащий URL не проверяем повторно: второй запрос к тому же потоку
      // может оборвать вещание.
      const playback = store.state.playback;
      const playingUrl = playback.isPlaying && playback.url ? playback.url : "";
      if (url === playingUrl) {
        removeFromQueue(url);
        continue;
      }

      const primary = primaryUrls.has(url);
      const who = (primary ? primaryUrls : recheckUrls).get(url) || new Set();

      if (!primary) {
        // Повторная проверка: в режиме visible строка должна оставаться
        // реально видимой (ушедшие с экрана снимаются); в режиме all
        // проверяются все станции независимо от видимости.
        const requireVisible = autocheckMode() !== "all";
        const alive = Array.from(who).filter(function (stationId) {
          return !requireVisible || isRowVisible(stationId);
        });
        if (alive.length === 0) {
          removeFromQueue(url);
          continue;
        }
      }

      if (primary) {
        runsSinceRecheck += 1; // №9: первичная обслужена — растим «дефицит»
        servedPrimary += 1;
      } else {
        runsSinceRecheck = 0;  // №9: повторная обслужена — доля погашена
        servedRecheck += 1;
      }
      removeFromQueue(url);
      inFlight.set(url, { gen: runGeneration, manual: false });
      startProbeAsync(url, Array.from(who), runGeneration);
      probeTimer = setTimeout(function () {
        probeTimer = null;
        pump();
      }, backgroundPauseMs());
      return;
    }
  }

  /** Немедленная попытка старта (первая проба — без паузы). */
  function kick() {
    pump();
  }

  function startProbeAsync(url, stationIds, gen) {
    const promise = probeUrl(url).then(function (result) {
      const info = inFlight.get(url);
      if (info && info.gen === gen && info.manual === false) inFlight.delete(url);
      if (gen !== runGeneration) return;
      if (activeRun && activeRun.gen === runGeneration && !activeRun.finished) {
        finishProbeUrl(url, stationIds, result);
        return;
      }
      // Вне активного прогона (повторная очередь): записываем результат
      // напрямую, с той же сверкой подписи.
      let handled = false;
      stationIds.forEach(function (stationId) {
        if (applyStandaloneProbeResult(stationId, url, result)) handled = true;
      });
      if (!handled) {
        // Станции нет/URL устарел — пометим отметку недействительной без записи.
        stationIds.forEach(function (stationId) {
          recheckDue.delete(stationId);
        });
      }
      notifyDrainIfEmpty();
    });
    // Прямые прогоны (ручная проверка, правка станции) могут разделить
    // эту пробу вместо дублирующего запроса к тому же потоку.
    const info = inFlight.get(url);
    if (info && info.gen === gen) info.promise = promise;
    return promise;
  }

  /**
   * Фоновая проба завершилась: заполняем результаты активного прогона,
 * станция с полностью проверенными источниками получает health сразу
   * (пакетный setHealthBatch будет в конце прогона).
   */
  function finishProbeUrl(url, stationIds, result) {
    const runState = activeRun;
    if (!runState || runState.gen !== runGeneration) {
      notifyDrainIfEmpty();
      return;
    }

    countProbeDone(runState, url);
    const ids = new Set(stationIds || []);
    // Станция могла быть зарегистрирована в прогоне уже после старта пробы
    // (новые/изменённые станции): общий URL получает результат по perStation.
    runState.perStation.forEach(function (entry, stationId) {
      if (entry.urls.indexOf(url) !== -1) ids.add(stationId);
    });
    ids.forEach(function (stationId) {
      const entry = runState.perStation.get(stationId);
      if (!entry) return;
      entry.urls.forEach(function (stationUrl, index) {
        if (stationUrl !== url) return;
        entry.results[index] = result;
        entry.remaining -= 1;
      });
      if (entry.remaining <= 0 && entry.urls.length > 0 && !entry.finished) {
        entry.finished = true;
        runState.stationsDone += 1;
        markStationChecked(runState, stationId, Date.now());
      }
    });

    store.setHealthProgress({
      done: runState.done,
      total: runState.totalToProbe,
      stationsDone: runState.stationsDone,
    });
    notifyDrainIfEmpty();
  }

  /**
   * Прогресс считает каждый URL один раз: повторная проба того же адреса
   * в рамках одного прогона (recheck) не раздувает done сверх total.
   */
  function countProbeDone(runState, url) {
    if (!runState.doneUrls) runState.doneUrls = new Set();
    if (runState.doneUrls.has(url)) return;
    runState.doneUrls.add(url);
    runState.done += 1;
  }

  /**
   * Регистрирует станцию в активном прогоне. Нужна для станций, которые
   * появились/изменились (или попали в повторную очередь) посреди прогона:
   * pump проверит их URL, а finishProbeUrl запишет результат по актуальной
   * подписи (A5), не дожидаясь конца прогона и отложенного pendingRun.
   * Возвращает true, если perStation получил новую/обновлённую запись.
   */
  function registerRunStation(station, kind) {
    const runState = activeRun;
    if (!running || !runState || !station) return false;
    if (runState.gen !== runGeneration) return false;
    // Ручная проверка идёт своим пулом и не обслуживает очередь планировщика:
    // регистрация в её perStation потеряла бы результат. Отложим прогон —
    // после manual новый URL подхватит фоновый прогон.
    if (paused && pauseReason === "manual") {
      pendingRun = true;
      return false;
    }

    const urls = store.getStationUrls(station);
    const sig = sourcesSignature(station);
    const existing = runState.perStation.get(station.id);
    if (existing && existing.sig === sig && !existing.finished) return false;

    if (!existing) {
      runState.stationsTotal += 1;
    } else if (existing.finished) {
      runState.stationsDone = Math.max(0, runState.stationsDone - 1);
    }

    const entry = {
      station: station,
      sig: sig,
      urls: urls,
      results: new Array(urls.length).fill(null),
      remaining: urls.length,
      finished: false,
      sharedInFlight: new Set(),
      adopted: true,
    };
    runState.perStation.set(station.id, entry);
    if (!runState.knownUrls) runState.knownUrls = new Set();

    const playback = store.state.playback;
    const playingUrl = playback.isPlaying && playback.url ? playback.url : "";
    urls.forEach(function (url, index) {
      if (url === playingUrl) {
        entry.results[index] = { ok: true, reason: "now-playing" };
        entry.remaining -= 1;
        return;
      }
      if (!utils.isHttpUrl(url)) {
        entry.results[index] = { ok: false, reason: "invalid-url" };
        entry.remaining -= 1;
        return;
      }
      if (!runState.knownUrls.has(url)) {
        runState.knownUrls.add(url);
        runState.totalToProbe += 1;
      }
      if (inFlight.has(url)) {
        // Проба уже идёт: finishProbeUrl сам найдёт станцию по perStation.
        entry.sharedInFlight.add(url);
        return;
      }
      // URL уже в очереди — enqueue добавит станцию в его список ожидания.
      enqueue(url, [station.id], kind);
    });

    if (entry.remaining <= 0 && urls.length > 0 && !entry.finished) {
      entry.finished = true;
      runState.stationsDone += 1;
      markStationChecked(runState, station.id, Date.now());
    }

    store.setHealthProgress({
      done: runState.done,
      total: runState.totalToProbe,
      stationsDone: runState.stationsDone,
      stationsTotal: runState.stationsTotal,
    });
    return true;
  }

  /**
   * Повторная проба URL вне активного прогона (очередь повтора без задач
   * прогона): результат применяется напрямую, с той же сверкой подписи A5,
   * что и у прогонов. Возвращает true, если статус записан.
   */
  function applyStandaloneProbeResult(stationId, url, result) {
    const station = store.findStation(stationId);
    if (!station) return false;
    if (store.getStationUrls(station).indexOf(url) === -1) return false;
    const previous = store.getHealth(stationId);
    const sources = store.getStationSources(station);
    const probes = previous && Array.isArray(previous.sources)
      ? previous.sources.slice(0)
      : sources.map(function () { return null; });
    sources.forEach(function (source, index) {
      if (source.url === url) probes[index] = result;
    });
    const mark = ensureMarks().stations[stationId];
    if (!mark) return false;
    store.setHealth(stationId, {
      sources: probes.map(function (item) {
        return item || { ok: false, reason: "unknown" };
      }),
      checkedAt: Date.now(),
    });
    if (isRowVisible(stationId)) {
      recheckDue.set(stationId, Date.now() + recheckIntervalMs());
      syncRecheckTimer();
    }
    return true;
  }
  /**
   * A5: ответ устаревшей пробы не должен менять статус станции, если её
   * источники изменились во время проверки. Сверка подписи перед каждой
   * записью: setHealth, setHealthBatch и отметками (§17 A5).
   */
  function markStationChecked(runState, stationId, at) {
    const entry = runState.perStation.get(stationId);
    const station = store.findStation(stationId);
    if (!entry || !station) return;
    const current = sourcesSignature(station);
    if (entry.sig !== current) {
      // URL менялся — старый ответ не применяется, отметка не ставится.
      entry.stale = true;
      return;
    }
    entry.stale = false;
    store.setHealth(stationId, {
      sources: entry.results.map(function (item) {
        return item || { ok: false, reason: "no-url" };
      }),
      checkedAt: at || Date.now(),
    });
    if (isRowVisible(stationId)) {
      // Строка осталась на экране: планируем следующий срок.
      recheckDue.set(stationId, Date.now() + recheckIntervalMs());
      syncRecheckTimer();
    }
  }

  /** Очередь пуста и ничего не проверяется — будим ожидающий прогон. */
  function notifyDrainIfEmpty() {
    if (primaryUrls.size > 0 || recheckUrls.size > 0) return;
    if (schedulerInFlight() > 0) return;
    const waiters = drainWaiters;
    drainWaiters = [];
    waiters.forEach(function (notify) { notify(); });
  }

  /** Принудительно будим ожидающий прогон (пауза/отключение планировщика). */
  function releaseDrainWaiters() {
    const waiters = drainWaiters;
    drainWaiters = [];
    waiters.forEach(function (notify) { notify(); });
  }

  function waitForQueueDrain() {
    return new Promise(function (resolve) {
      drainWaiters.push(resolve);
    });
  }

  /* ------------------------------------------------------------------------
     Повторная проверка видимых строк (по интервалу)
     ------------------------------------------------------------------------ */

  function syncRecheckTimer() {
    if (!schedulerOn) return;
    let nearest = 0;
    recheckDue.forEach(function (dueAt) {
      if (!nearest || dueAt < nearest) nearest = dueAt;
    });
    if (!nearest) {
      clearRecheckTimer();
      return;
    }
    if (recheckTimer && recheckDueAt === nearest) return;
    clearRecheckTimer();
    recheckDueAt = nearest;
    recheckTimer = setTimeout(function () {
      recheckTimer = null;
      onRecheckDue();
    }, Math.max(0, nearest - Date.now()));
  }

  /** Истёк срок повторной проверки: ставим задачи только для видимых строк. */
  function onRecheckDue() {
    recheckDueAt = 0;
    const now = Date.now();
    const due = [];
    recheckDue.forEach(function (dueAt, stationId) {
      if (!isRowVisible(stationId)) {
        // Ушедшая с экрана строка: ожидающий повтор снимается.
        recheckDue.delete(stationId);
        return;
      }
      const station = store.findStation(stationId);
      if (!station) {
        recheckDue.delete(stationId);
        return;
      }
      if (!isVerified(station)) {
        // Нет отметки — станцию проверит первичная очередь.
        recheckDue.delete(stationId);
        return;
      }
      const mark = ensureMarks().stations[stationId];
      if (mark && (now - mark.at) < recheckIntervalMs()) {
        // Срок ещё не истёк (возврат на экран не обнуляет срок) — пересчёт.
        recheckDue.set(stationId, mark.at + recheckIntervalMs());
        return;
      }
      recheckDue.delete(stationId);
      due.push(stationId);
    });

    let addedAny = false;
    if (due.length > 0) {
      const playback = store.state.playback;
      const playingUrl = playback.isPlaying && playback.url ? playback.url : "";
      due.forEach(function (stationId) {
        const station = store.findStation(stationId);
        if (!station) return;
        store.getStationUrls(station).forEach(function (url) {
          if (url === playingUrl) return;        // звучащий URL не дублируем
          if (!utils.isHttpUrl(url)) return;
          if (isUrlQueued(url)) return;          // уже в очереди или в работе
          enqueue(url, [stationId], "recheck");
          addedAny = true;
        });
      });
    }

    if (addedAny) ensureBackgroundRun("recheck");
    syncRecheckTimer();
  }

  /**
   * Гарантирует прогон для очередей планировщика. Если прогон уже идёт —
   * очередь подхватывается им; иначе запускается фоновый прогон.
   */
  function ensureBackgroundRun(reason) {
    if (running) {
      kick();
      return;
    }
    startBackground(reason);
  }

  /** Станция стала видимой: строка получает (или сохраняет) срок повтора. */
  function noteStationVisible(stationId) {
    const meta = observable.get(stationId);
    if (meta) {
      meta.visible = true;
    } else {
      // Регистрация без наблюдателя (fallback, тесты).
      registeredFallback.add(stationId);
    }
    gateScheduler();
    if (!schedulerOn) return false;

    const station = store.findStation(stationId);
    if (!station) return false;
    const mark = ensureMarks().stations[stationId];
    const fresh = Boolean(mark) &&
      mark.sig === sourcesSignature(station) &&
      (Date.now() - mark.at) < recheckIntervalMs();

    if (!fresh) {
      if (!mark || mark.sig !== sourcesSignature(station)) {
        // B22: непроверенная видимая станция — первичная проверка сразу,
        // без ожидания интервалов. URL уже в очереди/в работе не дублируем.
        recheckDue.delete(stationId);
        enqueueUnverifiedVisible(station);
        return true;
      }
      // Срок истёк — повторная проверка прямо сейчас.
      recheckDue.set(stationId, Date.now());
    } else {
      // Возврат на экран не обнуляет срок и не копит повторы.
      recheckDue.set(stationId, mark.at + recheckIntervalMs());
    }
    syncRecheckTimer();
    return true;
  }

  /**
   * B22: ставит URL непроверенной станции в первичную очередь планировщика
   * (без дублирования уже стоящих/звучащих). Возвращает число новых URL.
   */
  function enqueueUnverifiedVisible(station) {
    const playback = store.state.playback;
    const playingUrl = playback.isPlaying && playback.url ? playback.url : "";
    let added = 0;
    store.getStationUrls(station).forEach(function (url) {
      if (url === playingUrl) return;
      if (!utils.isHttpUrl(url)) return;
      if (isUrlQueued(url)) return;
      enqueue(url, [station.id], "primary");
      added += 1;
    });
    if (added > 0) ensureBackgroundRun("visible-unverified");
    return added;
  }

  /** Строка ушла с экрана: снимаем ожидающий повтор и очередь повтора. */
  function noteStationHidden(stationId) {
    const meta = observable.get(stationId);
    if (meta) meta.visible = false;
    registeredFallback.delete(stationId);
    recheckDue.delete(stationId);
    Array.from(recheckUrls.keys()).forEach(function (url) {
      removeFromQueue(url, [stationId]);
    });
    syncRecheckTimer();
  }

  /**
   * Назначает владельца набора видимых строк (адаптер представления при
   * активации). Смена владельца сбрасывает прежний набор и fallback-регистрации;
   * сроки повторной проверки (recheckDue) живут отдельно и снимаются по
   * невидимости в onRecheckDue.
   */
  function setObservableOwner(ownerId) {
    const next = ownerId == null ? null : String(ownerId);
    if (next === observableOwner) return;
    observable.clear();
    registeredFallback.clear();
    observableOwner = next;
  }

  /** Владелец набора видимых строк или null, если он ещё не назначен. */
  function getObservableOwner() {
    return observableOwner;
  }

  /**
   * Представление сообщает актуальный набор своих строк. Запись принимается,
   * только если ownerId не передан (совместимость со старыми вызовами) или
   * совпадает с назначенным владельцем. Возвращает true, если набор применён.
   */
  function setObservableStations(mapOrNull, ownerId) {
    if (ownerId != null && ownerId !== observableOwner) return false;
    observable.clear();
    registeredFallback.clear();
    if (mapOrNull) {
      mapOrNull.forEach(function (meta, stationId) {
        observable.set(stationId, { el: meta && meta.el ? meta.el : null, visible: false });
      });
    }
    return true;
  }

  /** Нет наблюдателя (fallback): все зарегистрированные строки считаются на экране. */
  function observingRows() {
    return observable.size > 0;
  }

  /** Строка считается «реально видимой»: с наблюдателем — по его отметке. */
  function isRowVisible(stationId) {
    const meta = observable.get(stationId);
    if (meta) return Boolean(meta.visible);
    // Без наблюдателя (IntersectionObserver недоступен или API вызван
    // напрямую) явная регистрация noteStationVisible трактуется как видимость.
    return registeredFallback.has(stationId);
  }

  /* ------------------------------------------------------------------------
     Пауза/возобновление и гейт планировщика
     ------------------------------------------------------------------------ */

  function pauseScheduler(reason) {
    if (paused && pauseReason === reason) return;
    paused = true;
    pauseReason = reason || "pause";
    clearProbeTimer();
    clearRecheckTimer();
    releaseDrainWaiters();
  }

  /**
   * После паузы очередь пересчитывается без всплеска: максимум один новый
   * старт немедленно, дальше — с паузой между стартами.
   */
  function resumeScheduler() {
    paused = false;
    pauseReason = "";
    if (!schedulerOn) return;
    if (!running && (primaryUrls.size > 0 || recheckUrls.size > 0)) {
      ensureBackgroundRun("resumed");
      syncAutocheckTimer();
      return;
    }
    kick();
    syncRecheckTimer();
    syncAutocheckTimer();
  }

  /** Планировщик включён, только пока автопроверка включена и не perfMode. */
  function gateScheduler() {
    const should = autoCheckEnabled() && !store.state.ui.perfMode;
    if (should && !schedulerOn) {
      schedulerOn = true;
      kick();
      syncRecheckTimer();
      syncAutocheckTimer();
    } else if (!should && schedulerOn) {
      // Снять таймер и наблюдение; очередь сохраняется до возврата режима.
      schedulerOn = false;
      clearProbeTimer();
      clearRecheckTimer();
      clearAutocheckTimer();
      observable.clear();
      registeredFallback.clear();
      releaseDrainWaiters();
    }
  }

  /** Сводка состояния планировщика (для тестов и отладки). */
  function schedulerStats() {
    return {
      on: schedulerOn,
      paused: paused,
      pauseReason: pauseReason,
      primary: primaryUrls.size,
      recheck: recheckUrls.size,
      inFlight: schedulerInFlight(),
      pendingRecheck: recheckDue.size,
      timers: (probeTimer ? 1 : 0) + (recheckTimer ? 1 : 0) + (autocheckTimer ? 1 : 0),
      autocheckMode: autocheckMode(),
      autocheckTimerMs: autocheckTimer ? autocheckTimerMs : 0,
      /* №9: справедливость — счётчики обслуженных задач планировщика. */
      sinceRecheck: runsSinceRecheck,
      servedPrimary: servedPrimary,
      servedRecheck: servedRecheck,
    };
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

        timer = setTimeout(function () { finish(false, "timeout"); }, healthConfig().probeTimeoutMs);
        audio.src = url;
        audio.load();
      } catch (error) {
        finish(false, "exception");
      }
    });
  }

  /** Пул воркеров: не больше N одновременных проверок (ручной путь). */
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
   * @param {{manual?: boolean, stationIds?: string[], reason?: string,
   *          background?: boolean}} [options]
   *        stationIds ограничивает проверку списком; без него проверяются все
   *        станции. background=true — фоновый прогон через планировщик
   *        (по одной пробе с паузой), иначе обычный пул.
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
        activeRun = null;
        if (paused && pauseReason === "manual") resumeScheduler();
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
    const background = Boolean(options && options.background) && !manual;
    const requestedIds = options && Array.isArray(options.stationIds) ? options.stationIds : null;

    // Минималистичный режим: никаких проверок и сетевых запросов.
    if (store.state.ui.perfMode) {
      if (manual) {
        store.emit("notice", {
          level: "info",
          message: "В минималистичном режиме проверки отключены.",
        });
      }
      return { ok: false, reason: "perf-mode" };
    }

    if (running) {
      if (manual) {
        store.emit("notice", { level: "info", message: "Проверка уже идёт — дождитесь результата." });
        return { ok: false, reason: "busy" };
      }
      // Станции, пришедшие/изменившиеся во время прогона, встают в его
      // очередь сразу (perStation получает актуальную подпись и URL).
      let adopted = 0;
      if (requestedIds) {
        selectStations(requestedIds).forEach(function (station) {
          if (!stationEligibleForBackground(station)) return;
          if (registerRunStation(station, "primary")) adopted += 1;
        });
      }
      if (adopted > 0) {
        kick();
        return { ok: false, reason: "queued" };
      }
      // Нечего добавить в текущий прогон — прежний отложенный прогон.
      pendingRun = true;
      return { ok: false, reason: "busy" };
    }

    let stations = selectStations(requestedIds);
    // В относительном режиме скрытые строки не проверяются. Без наблюдателя
    // видимость неизвестна — сохраняем первичную проверку всех станций (H1).
    if (background && visibilityKnown()) {
      stations = stations.filter(stationEligibleForBackground);
    }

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
    // Ручная проверка приоритетнее фоновой: на время прогона фоновые
    // старты приостановлены (проверка только что изменённой станции
    // идёт обычным пулом и планировщик не глушит).
    if (manual) pauseScheduler("manual");

    let totalUrls = 0;
    stations.forEach(function (station) {
      totalUrls += store.getStationUrls(station).length;
    });

    const runState = {
      gen: gen,
      perStation: new Map(),
      done: 0,
      stationsDone: 0,
      totalToProbe: 0,
      stationsTotal: stations.length,
      startedAt: startedAt,
      totalUrls: totalUrls,
      knownUrls: new Set(),
    };
    activeRun = runState;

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
      activeRun = null;
      // Сеть недоступна — отметок не ставим, отложенный прогон бессмысленен.
      finishRun(true, gen);
      if (manual) {
        store.emit("notice", { level: "warning", message: "Сеть недоступна — проверка отложена." });
      }
      return { ok: false, reason: "offline" };
    }

    const perStation = runState.perStation;
    /** Одинаковые адреса разных станций проверяем один раз. */
    const uniqueUrls = new Map();
    /** Адрес, который сейчас звучит, повторно не запрашиваем: второй запрос
     *  к тому же потоку может оборвать вещание (ограничение сервера/браузера). */
    const playingUrl = playback.isPlaying && playback.url ? playback.url : "";

    stations.forEach(function (station) {
      const urls = store.getStationUrls(station);
      const entry = {
        station: station,
        /** Подпись на старте — сверяется при каждой записи (A5). */
        sig: signatures.get(station.id),
        urls: urls,
        results: new Array(urls.length).fill(null),
        remaining: urls.length,
        finished: false,
        /** Пробы, которые идёт в планировщике: результат придёт оттуда. */
        sharedInFlight: new Set(),
      };
      perStation.set(station.id, entry);

      urls.forEach(function (url, index) {
        if (url === playingUrl) {
          entry.results[index] = { ok: true, reason: "now-playing" };
          entry.remaining -= 1;
          return;
        }
        if (!utils.isHttpUrl(url)) {
          // Невалидный адрес не создаёт Audio и завершается сразу.
          entry.results[index] = { ok: false, reason: "invalid-url" };
          entry.remaining -= 1;
          return;
        }
        if (inFlight.has(url)) {
          // Проба уже идёт (планировщик): разделяем её, не дублируя запрос
          // к тому же потоку. Результат запишет сама фоновая проба.
          entry.sharedInFlight.add(url);
          return;
        }
        if (!uniqueUrls.has(url)) uniqueUrls.set(url, url);
      });

      if (entry.remaining === 0 && urls.length > 0 && !entry.finished) {
        entry.finished = true;
        runState.stationsDone += 1;
        markStationChecked(runState, station.id, Date.now());
      }
    });

    runState.totalToProbe = uniqueUrls.size;
    runState.knownUrls = new Set(uniqueUrls.keys());

    store.setHealthProgress({
      running: true,
      done: 0,
      total: runState.totalToProbe,
      stationsDone: 0,
      stationsTotal: stations.length,
      startedAt: startedAt,
      finishedAt: 0,
    });

    // Станции без адресов завершаем сразу — их нечем проверять.
    perStation.forEach(function (entry, stationId) {
      if (entry.urls.length > 0) return;
      entry.finished = true;
      runState.stationsDone += 1;
      markStationChecked(runState, stationId, Date.now());
    });

    if (background) {
      // H1: фоновый прогон ставит URL в единый планировщик — по одной пробе
      // за раз с паузой между стартами, с чередованием и дедупликацией.
      // URL, уже стоящие в очереди (повторная проверка), подхватит pump.
      let enqueued = 0;
      uniqueUrls.forEach(function (url) {
        if (enqueueRunUrl(url, stationsWithUrl(perStation, url))) enqueued += 1;
      });
      kick();
      await waitForQueueDrain();
    } else {
      const tasks = [];

      uniqueUrls.forEach(function (url) {
        if (inFlight.has(url)) return; // уже проверяется планировщиком
        tasks.push(async function () {
          inFlight.set(url, { gen: gen, manual: true });
          let result;
          try {
            result = await probeUrl(url);
          } finally {
            inFlight.delete(url);
            // Прямая проверка обновила URL — ожидающие задачи снимаются,
            // чтобы планировщик не повторял только что проверенный адрес.
            primaryUrls.delete(url);
            recheckUrls.delete(url);
          }
          // Прогон отменён (dispose) — не трогаем состояние и прогресс.
          if (gen !== runGeneration) return;
          countProbeDone(runState, url);

          perStation.forEach(function (entry, stationId) {
            let matched = false;
            entry.urls.forEach(function (stationUrl, index) {
              if (stationUrl !== url) return;
              entry.results[index] = result;
              entry.remaining -= 1;
              matched = true;
            });
            if (!matched) return;

            if (entry.remaining <= 0 && !entry.finished) {
              entry.finished = true;
              runState.stationsDone += 1;
              markStationChecked(runState, stationId, Date.now());
            }
          });

          store.setHealthProgress({
            done: runState.done,
            total: runState.totalToProbe,
            stationsDone: runState.stationsDone,
          });
        });
      });

      await runPool(tasks, healthConfig().concurrency);
    }

    if (gen !== runGeneration) return { ok: false, reason: "disposed" };

    // URL, отправленные на совместное использование фоновых проб, но ещё не
    // завершённые к концу прогона, остаются без отметки: их завершат
    // фоновые пробы, и результаты будут записаны без второй ошибки.
    perStation.forEach(function (entry, stationId) {
      if (entry.finished) return;
      if (entry.remaining === 0) {
        entry.finished = true;
        entry.pendingShared = false;
        return;
      }
      entry.pendingShared = entry.sharedInFlight.size > 0;
    });

    // Планировщик могли снять посреди прогона (perfMode, тумблер, пауза):
    // недопроверенные станции не получают ложных ошибок и остаются без
    // отметки — их подхватит следующий фоновый прогон. Устаревшие записи
    // (URL менялся во время прогона) не попадают в пакет и отметки.
    const results = {};
    const verifiedEntries = [];
    perStation.forEach(function (entry, stationId) {
      if (!entry.finished) return;
      if (entry.pendingShared) return;
      if (entry.stale) return;
      results[stationId] = {
        sources: entry.results.map(function (result) {
          return result || { ok: false, reason: "no-url" };
        }),
        checkedAt: Date.now(),
      };
      verifiedEntries.push({ id: stationId, sig: entry.sig });
    });

    if (Object.keys(results).length > 0) {
      store.setHealthBatch(results);
    }
    store.setHealthProgress({
      running: false,
      done: runState.done,
      total: runState.totalToProbe,
      stationsDone: runState.stationsDone,
      stationsTotal: runState.stationsTotal,
      startedAt: startedAt,
      finishedAt: Date.now(),
    });

    // Ручная проверка — тоже проверка: отметки ставим для проверенных станций.
    if (verifiedEntries.length > 0) {
      markVerified(verifiedEntries);
    }

    activeRun = null;

    // Очередь не опустела (планировщик вернулся) — продолжим фоновым прогоном.
    if (!manual && schedulerOn && (primaryUrls.size > 0 || recheckUrls.size > 0)) {
      pendingRun = true;
    }

    const summary = store.getHealthSummary();

    if (manual) {
      resumeScheduler();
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
   * Проверяет станции без актуальной отметки автопроверки и очередь
   * повторных проверок видимых строк. Если задач нет — тихо выходит.
   */
  async function runUnverified(reason) {
    // Фоновая проверка уважает тумблер: с выключенной автопроверкой
    // планировщик снят и очередь не обслуживается.
    if (!autoCheckEnabled()) return { ok: false, reason: "autocheck-disabled" };

    if (running) {
      // Непроверенные станции добавляем в текущий прогон, а не ждём его
      // конца: их URL уходят в очередь и проверяются тем же планировщиком.
      let adopted = 0;
      collectUnverified().forEach(function (station) {
        if (!stationEligibleForBackground(station)) return;
        if (registerRunStation(station, "primary")) adopted += 1;
      });
      pendingRun = true;
      kick();
      return { ok: false, reason: adopted > 0 ? "queued" : "busy" };
    }

    gateScheduler();

    const stations = collectUnverified();
    const ids = stations.map(function (station) { return station.id; });
    // Повторные задачи, уже стоящие в очереди планировщика.
    recheckUrls.forEach(function (who) {
      who.forEach(function (stationId) {
        if (ids.indexOf(stationId) === -1) ids.push(stationId);
      });
    });

    if (ids.length === 0) return { ok: false, reason: "nothing" };

    return run({
      manual: false,
      background: true,
      stationIds: ids,
      reason: reason,
    });
  }

  function startBackground(reason) {
    gateScheduler();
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
      // Относительный режим: скрытые строки не проверяются; без наблюдателя
      // видимость неизвестна и сохраняется прежнее поведение.
      const runIds = ids.filter(function (stationId) {
        return stationEligibleForBackground(store.findStation(stationId));
      });
      if (runIds.length === 0) return;
      // Прямое следствие действия пользователя — тумблер здесь не проверяем.
      const promise = run({ manual: false, stationIds: runIds, reason: "stations" });
      if (promise && typeof promise.catch === "function") {
        promise.catch(function (error) {
          console.warn("[MultiRadio] Автопроверка станции не выполнена:", error);
        });
      }
    }, healthConfig().autocheckDebounceMs || 500);
  }

  function onStationsChange() {
    const changed = takeChangedStations();
    if (changed.length === 0) return;
    scheduleChangedRun(changed);
  }

  function onNetworkChange(payload) {
    const network = payload || store.state.network;
    if (!network || network.status !== "online") {
      // Офлайн: новые фоновые запросы приостанавливаются.
      if (schedulerOn) pauseScheduler("offline");
      return;
    }
    if (paused && pauseReason === "offline") resumeScheduler();
    if (!autoCheckEnabled()) return;
    startBackground("network");
  }

  function onWindowOnline() {
    onNetworkChange({ status: "online", online: true });
  }

  function onVisibilityChange() {
    const doc = global.document;
    if (!doc) return;
    if (doc.visibilityState !== "visible") {
      // Скрытая вкладка: фоновые запросы приостанавливаются.
      pauseScheduler("hidden");
      return;
    }
    if (paused && pauseReason === "hidden") resumeScheduler();
    if (!autoCheckEnabled()) return;
    startBackground("visibility");
  }

  function onUiChange() {
    // B22: смена режима/интервала — пересоздать единый интервал-таймер.
    syncAutocheckTimer();
    gateScheduler();
    if (!schedulerOn || paused) return;
    if (primaryUrls.size > 0 || recheckUrls.size > 0) kick();
    syncRecheckTimer();
  }

  function onPlaybackChange() {
    if (!schedulerOn) return;
    const status = store.state.playback.status;
    if (status === "connecting" || status === "buffering") {
      // Эфир устанавливает соединение — не мешаем вторыми запросами.
      pauseScheduler("playback");
      return;
    }
    if (paused && pauseReason === "playback") resumeScheduler();
  }

  function init() {
    marks = null;
    ensureMarks();
    knownSigs = snapshotSigs();

    offHandlers.push(store.on("stations", onStationsChange));
    offHandlers.push(store.on("network", onNetworkChange));
    offHandlers.push(store.on("ui", onUiChange));
    offHandlers.push(store.on("playback", onPlaybackChange));

    const doc = global.document;
    if (doc && typeof doc.addEventListener === "function") {
      doc.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof global.addEventListener === "function") {
      global.addEventListener("online", onWindowOnline);
    }

    gateScheduler();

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
    activeRun = null;
    schedulerOn = false;
    paused = false;
    pauseReason = "";
    runsSinceRecheck = 0;
    servedPrimary = 0;
    servedRecheck = 0;
    clearProbeTimer();
    clearRecheckTimer();
    clearAutocheckTimer();
    primaryUrls.clear();
    recheckUrls.clear();
    deferredHidden.clear();
    inFlight.clear();
    observable.clear();
    registeredFallback.clear();
    recheckDue.clear();
    releaseDrainWaiters();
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

    /* Планировщик H1: набор видимых строк сообщает ui/stations.js. */
    setObservableOwner: setObservableOwner,
    getObservableOwner: getObservableOwner,
    setObservableStations: setObservableStations,
    noteStationVisible: noteStationVisible,
    noteStationHidden: noteStationHidden,
    /** Ставит станции в первичную очередь (триггеры, тесты). Возвращает число новых URL. */
    enqueuePrimary: function (stationIds, reason) {
      gateScheduler();
      if (!schedulerOn) return 0;
      const wanted = new Set(Array.isArray(stationIds) ? stationIds : []);
      const playback = store.state.playback;
      const playingUrl = playback.isPlaying && playback.url ? playback.url : "";
      let added = 0;
      store.state.stations.forEach(function (station) {
        if (!wanted.has(station.id)) return;
        store.getStationUrls(station).forEach(function (url) {
          if (url === playingUrl) return;
          if (!utils.isHttpUrl(url)) return;
          if (isUrlQueued(url)) return;
          enqueue(url, [station.id], "primary");
          added += 1;
        });
      });
      if (added > 0) ensureBackgroundRun(reason || "enqueue");
      return added;
    },
    schedulerStats: schedulerStats,
    /** Тестовые крюки: пауза/возобновление и снятие таймеров. */
    _test: {
      pause: function (reason) { pauseScheduler(reason || "test"); },
      resume: function () { resumeScheduler(); },
      /** Снимает таймеры ожидания повторной проверки (клон тестовых часов).
       *  Интервальный таймер B22 не трогает — для него есть отдельный крюк. */
      clearTimers: function () { clearProbeTimer(); clearRecheckTimer(); },
      /** B22: интервал-таймер периодической проверки (снимается тестами). */
      clearAutocheckTimer: function () { clearAutocheckTimer(); },
      /** B22: пересоздаёт интервал-таймер по текущим mode/interval. */
      syncAutocheckTimer: function () { syncAutocheckTimer(); },
    },
  };
})(window);
