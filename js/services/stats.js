/**
 * services/stats.js — статистика прослушивания.
 *
 * Копит секунды по станции и жанру, пока эфир реально звучит (статус
 * «playing»; buffering — ожидание потока, время не идёт), и хранит их
 * отдельным ключом localStorage (не часть основного снимка состояния).
 * Считает и дневные итоги по локальным датам (YYYY-MM-DD, только реально
 * накопленное), поддерживает экспорт JSON/CSV (включая «дата,секунды») и
 * импорт своего JSON (importFromData: предпросмотр и замена ТОЛЬКО
 * статистики). Удаление станции сохраняет срез счётчика для «Вернуть»
 * в тосте (restoreDeleted).
 * Не трогает DOM: UI подписан на событие store «stats».
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const store = MR.store;

  const KEY = MR.config.statsKey;

  let data = { totalSeconds: 0, stations: {}, genres: {}, days: {} };
  let startedAt = 0;
  let activeStationId = null;
  let saveTimer = null;
  let tickTimer = null;
  let offHandlers = [];
  let onVisibility = null;
  let onBeforeUnload = null;
  /**
   * Срезы счётчиков удалённых станций для отмены удаления («Вернуть» в тосте).
   * Срез берётся в момент удаления и живёт только до первой отмены, сброса
   * статистики или загрузки из хранилища — намеренно, чтобы reset() не
   * воскрешал стёртые цифры.
   */
  let stashes = new Map();

  function fresh() {
    return { totalSeconds: 0, stations: {}, genres: {}, days: {} };
  }

  /** Локальная дата YYYY-MM-DD для дневных итогов. */
  function localDateKey(ms) {
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return null;
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return date.getFullYear() + "-" + month + "-" + day;
  }

  /**
   * Проверка ключа даты «YYYY-MM-DD» по настоящему календарю: 2026-13-45
   * и 2026-02-30 отбрасываются, 2024-02-29 (високосный) принимается.
   */
  function isValidDateKey(dateKey) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return false;
    const year = Number(dateKey.slice(0, 4));
    const month = Number(dateKey.slice(5, 7));
    const day = Number(dateKey.slice(8, 10));
    if (month < 1 || month > 12 || day < 1) return false;
    return day <= new Date(year, month, 0).getDate();
  }

  /** Следующая локальная полночь после момента (месяц/год и DST учтены). */
  function nextLocalMidnight(ms) {
    const date = new Date(ms);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
  }

  /** Начало локального дня (полночь) для дневных окон. */
  function startOfLocalDay(ms) {
    const date = new Date(ms);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  }

  /** Локальный день через N дней (DST и 29 февраля решает Date). */
  function addLocalDays(ms, count) {
    const date = new Date(ms);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count).getTime();
  }

  /** «YYYY-MM-DD» → локальная полночь; кривая дата даёт null. */
  function parseDateKeyToMs(dateKey) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
    const year = Number(dateKey.slice(0, 4));
    const month = Number(dateKey.slice(5, 7));
    const day = Number(dateKey.slice(8, 10));
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 ||
        date.getDate() !== day) return null;
    return date.getTime();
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

    // Дневные итоги — необязательное поле: старые хранилища и экспорты
    // без него принимаются, кривые даты и значения отбрасываются.
    if (raw.days && typeof raw.days === "object") {
      Object.keys(raw.days).forEach(function (dateKey) {
        const seconds = Number(raw.days[dateKey]);
        if (!isValidDateKey(dateKey)) return;
        if (!Number.isFinite(seconds) || seconds <= 0) return;
        result.days[dateKey] = seconds;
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

  /** Дневной итог: только реально накопленное время, положительное. */
  function addDaySeconds(dateKey, seconds) {
    if (!dateKey || seconds <= 0) return;
    data.days[dateKey] = (data.days[dateKey] || 0) + seconds;
  }

  function commit(now) {
    if (!startedAt || !activeStationId) return;
    const seconds = (now - startedAt) / 1000;
    const from = startedAt;
    startedAt = now;
    if (seconds < 0.5) return;

    data.totalSeconds += seconds;

    const entry = data.stations[activeStationId] ||
      (data.stations[activeStationId] = { seconds: 0, lastAt: 0 });
    entry.seconds += seconds;
    entry.lastAt = now;

    const genre = genreOf(store.findStation(activeStationId));
    data.genres[genre] = (data.genres[genre] || 0) + seconds;

    // Дневные итоги: только реально накопленное время, по локальной дате.
    // Отрезок через полночь делится между двумя датами (тики 30 с, поэтому
    // больше двух дат за один commit не бывает; защита от сна машины —
    // не больше трёх полуночей на отрезок, остальное честно попадает в
    // totalSeconds, но не в дни).
    let cursor = from;
    let rest = seconds;
    for (let guard = 0; guard < 3; guard += 1) {
      const midnight = nextLocalMidnight(cursor);
      if (now <= midnight) {
        addDaySeconds(localDateKey(cursor), rest);
        break;
      }
      addDaySeconds(localDateKey(cursor), (midnight - cursor) / 1000);
      rest -= (midnight - cursor) / 1000;
      cursor = midnight;
    }

    scheduleSave();
  }

  function isPerfMode() {
    return Boolean(store && typeof store.isPerfModeActive === "function" &&
      store.isPerfModeActive());
  }

  /**
   * Секунды копятся только пока эфир реально звучит: buffering — это
   * ожидание потока (isPlaying остаётся истинным), а не прослушивание.
   */
  function isAudible(status) {
    return status === "playing";
  }

  function sync(payload) {
    // payload события может отсутствовать (emitAll) — тогда берём состояние.
    const playback = payload || store.state.playback;
    // Минималистичный режим замораживает счётчики: уже накопленные секунды
    // фиксируются, а новое время не идёт до выхода из режима.
    const frozen = isPerfMode();

    if (playback.isPlaying && isAudible(playback.status) &&
        playback.stationId && !frozen) {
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

  /**
   * Сводка за период (S3). Период — окно в N дней, заканчивающееся
   * сегодняшним днём включительно (последние 7 или 30 дней), либо
   * «всё время» (period = 0 / "all").
   *
   * Границы периода считаются по локальным датам дневных итогов:
   * текущий и предыдущий периоды равной длины не пересекаются.
   * todayMs в тестах подменяет Date.now().
   *
   * Честность данных:
   *  - seconds учитывает только days (общий totalSeconds может быть
   *    больше: старые счётчики без дневных итогов в окно не попадают);
   *  - activeDays — дни с накопленными секундами (value > 0);
   *  - покрытие полного окна не гарантировано: если первый день учёта
   *    позже начала окна, complete = false («период ещё не полный»),
   *    а coveredDays — сколько дней окна реально покрыто учётом;
   *  - сравнение с предыдущим равным периодом не выводится, пока
   *    предыдущее окно не покрыто учётом полностью (hasBase = false);
   *  - жанры возвращает ТОЛЬКО для «всё время»: genres нельзя разбить
   *    по дням, поэтому для 7/30 дней поле genres пустое — UI честно
   *    показывает «данные по жанрам за период не сохранились».
   */
  function periodWindow(period, todayMs) {
    if (!period) {
      return { currentFrom: null, currentTo: null, previousFrom: null, previousTo: null };
    }
    const today = startOfLocalDay(todayMs);
    const currentTo = addLocalDays(today, 1); // конец периода — конец сегодняшнего дня
    const currentFrom = addLocalDays(today, -(period - 1));
    const previousTo = currentFrom;
    const previousFrom = addLocalDays(currentFrom, -period);
    return { currentFrom: currentFrom, currentTo: currentTo, previousFrom: previousFrom, previousTo: previousTo };
  }

  function daySecondsInWindow(days, fromMs, toMs) {
    let seconds = 0;
    const keys = Object.keys(days);
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      const ms = parseDateKeyToMs(key);
      if (ms === null) continue;
      if (ms < fromMs || ms >= toMs) continue;
      const value = Number(days[key]);
      if (Number.isFinite(value) && value > 0) seconds += value;
    }
    return seconds;
  }

  function activeDayKeys(days, fromMs, toMs) {
    return Object.keys(days).filter(function (key) {
      const ms = parseDateKeyToMs(key);
      if (ms === null || ms < fromMs || ms >= toMs) return false;
      return Number(days[key]) > 0;
    });
  }

  /** Первый день с накоплениями (по календарю, не по ключам мусора). */
  function firstTrackedDayMs(days) {
    let first = null;
    Object.keys(days).forEach(function (key) {
      const ms = parseDateKeyToMs(key);
      if (ms === null) return;
      if (first === null || ms < first) first = ms;
    });
    return first;
  }

  function getPeriodSummary(period, todayMs) {
    const now = Number.isFinite(Number(todayMs)) ? todayMs : Date.now();
    const periodDays = period === 7 ? 7 : (period === 30 ? 30 : 0);
    const days = data.days;

    // «Всё время»: общий итог без окна и без жанровых ограничений.
    if (!periodDays) {
      const allActiveDays = activeDayKeys(days, 0, Infinity).length;
      return {
        period: 0,
        seconds: data.totalSeconds,
        activeDays: allActiveDays,
        averageSecondsPerActiveDay: allActiveDays ? data.totalSeconds / allActiveDays : 0,
        hasBase: false,
        deltaPercent: null,
        previousSeconds: null,
        complete: true,
        coveredDays: null,
        windowDays: null,
        genres: genreShares(data.genres),
      };
    }

    const window = periodWindow(periodDays, now);
    const seconds = daySecondsInWindow(days, window.currentFrom, window.currentTo);
    const active = activeDayKeys(days, window.currentFrom, window.currentTo);
    const average = active.length ? seconds / active.length : 0;

    // Покрытие окна учётом: окно полное, если дни есть раньше его начала.
    const firstTracked = firstTrackedDayMs(days);
    const coveredFrom = Math.max(window.currentFrom, firstTracked || window.currentFrom);
    const coveredDays = Math.round((window.currentTo - coveredFrom) / 86400000);
    const complete = firstTracked === null ? false : firstTracked <= window.currentFrom;

    // База сравнения: предыдущее окно должно быть полностью покрыто учётом
    // (не путём «пустых дней», а реальным началом учёта до него).
    const baseComplete = firstTracked !== null && firstTracked <= window.previousFrom;
    const previousSeconds = baseComplete
      ? daySecondsInWindow(days, window.previousFrom, window.previousTo)
      : null;

    let deltaPercent = null;
    if (baseComplete && previousSeconds !== null && previousSeconds > 0) {
      deltaPercent = Math.round(((seconds - previousSeconds) / previousSeconds) * 100);
    }

    return {
      period: periodDays,
      seconds: seconds,
      activeDays: active.length,
      averageSecondsPerActiveDay: average,
      hasBase: baseComplete,
      deltaPercent: deltaPercent,
      previousSeconds: previousSeconds,
      complete: complete,
      coveredDays: Math.max(0, coveredDays),
      windowDays: periodDays,
      genres: [],
    };
  }

  /**
   * Доли жанров для «всё время»: жанр → секунды и процент от суммы.
   * Жанры нельзя разбить по дням, поэтому только общий счётчик.
   */
  function genreShares(genres) {
    const total = Object.keys(genres).reduce(function (sum, name) {
      return sum + (Number(genres[name]) || 0);
    }, 0);
    return Object.keys(genres)
      .map(function (name) {
        const seconds = Number(genres[name]) || 0;
        return {
          name: name,
          seconds: seconds,
          percent: total > 0 ? Math.round((seconds / total) * 100) : 0,
        };
      })
      .filter(function (item) { return item.seconds > 0; })
      .sort(function (a, b) { return b.seconds - a.seconds; });
  }

  /**
   * Топ станций периода: станция входит в период, если её последняя
   * прослушка (lastAt) попала в окно; удалённые станции учитываются
   * в итоге (данные live), но имеют station: null — UI не даёт клик.
   * todayMs в тестах подменяет Date.now().
   */
  function getPeriodStationRating(period, todayMs) {
    const now = Number.isFinite(Number(todayMs)) ? todayMs : Date.now();
    const periodDays = period === 7 ? 7 : (period === 30 ? 30 : 0);
    const result = [];
    Object.keys(data.stations).forEach(function (id) {
      const entry = data.stations[id];
      if (!entry || typeof entry !== "object") return;
      const seconds = Number(entry.seconds) || 0;
      const lastAt = Number(entry.lastAt) || 0;
      if (!periodDays) {
        if (seconds <= 0) return;
        result.push({
          id: id,
          station: store.findStation(id) || null,
          seconds: seconds,
          lastAt: lastAt,
        });
        return;
      }
      if (seconds <= 0 || !lastAt) return;
      const lastDay = startOfLocalDay(lastAt);
      const window = periodWindow(periodDays, now);
      if (lastDay >= window.currentFrom && lastDay < window.currentTo) {
        result.push({
          id: id,
          station: store.findStation(id) || null,
          seconds: seconds,
          lastAt: lastAt,
        });
      }
    });
    result.sort(function (a, b) { return b.seconds - a.seconds; });
    return result;
  }

  /**
   * Полные станции для экспорта: источник истины — data.stations,
   * имя/жанр/эмодзи по возможности берутся из справочника станций.
   */
  function exportStations() {
    const stations = {};
    Object.keys(data.stations)
      .map(function (id) { return { id: id, entry: data.stations[id] }; })
      .sort(function (a, b) {
        return b.entry.seconds - a.entry.seconds || a.id.localeCompare(b.id);
      })
      .forEach(function (item) {
        const station = store.findStation(item.id);
        stations[item.id] = {
          id: item.id,
          name: station ? station.name : "",
          genre: station ? station.genre : "",
          emoji: station ? station.emoji : "",
          seconds: item.entry.seconds,
          lastAt: item.entry.lastAt,
        };
      });
    return stations;
  }

  function exportGenres() {
    const genres = {};
    Object.keys(data.genres)
      .sort(function (a, b) { return data.genres[b] - data.genres[a]; })
      .forEach(function (name) { genres[name] = data.genres[name]; });
    return genres;
  }

  function exportDate(value) {
    if (value && typeof value === "object" && !(value instanceof Date) &&
        Object.prototype.hasOwnProperty.call(value, "now")) {
      value = value.now;
    }
    const date = value === undefined || value === null
      ? new Date(Date.now())
      : new Date(value);
    return Number.isNaN(date.getTime())
      ? new Date(Date.now()).toISOString()
      : date.toISOString();
  }

  /** Дневные итоги по возрастанию дат. */
  function exportDays() {
    const days = {};
    Object.keys(data.days)
      .sort()
      .forEach(function (dateKey) { days[dateKey] = data.days[dateKey]; });
    return days;
  }

  function buildExport(now) {
    return {
      version: 1,
      exportedAt: exportDate(now),
      totalSeconds: data.totalSeconds,
      stations: exportStations(),
      genres: exportGenres(),
      days: exportDays(),
    };
  }

  /** JSON-строка экспорта со всеми станциями и жанрами. */
  function toJson(now) {
    return JSON.stringify(buildExport(now), null, 2);
  }

  function csvCell(value) {
    let text = value === null || value === undefined ? "" : String(value);
    if (/[",\r\n]/.test(text)) {
      text = '"' + text.replace(/"/g, '""') + '"';
    }
    return text;
  }

  function csvRow(values) {
    return values.map(csvCell).join(",");
  }

  /**
   * CSV со станциями (id, name, genre, seconds, lastAt), итогом и жанрами.
   * Пустая статистика даёт валидный CSV из одного заголовка.
   */
  function toCsv() {
    const lines = [csvRow(["id", "name", "genre", "seconds", "lastAt"])];
    const stations = exportStations();
    const stationIds = Object.keys(stations);
    stationIds.forEach(function (id) {
      const item = stations[id];
      lines.push(csvRow([item.id, item.name, item.genre, item.seconds, item.lastAt]));
    });

    const genres = exportGenres();
    const genreNames = Object.keys(genres);
    if (stationIds.length || genreNames.length || data.totalSeconds > 0) {
      lines.push(csvRow(["__total__", "", "", data.totalSeconds, ""]));
      genreNames.forEach(function (name) {
        lines.push(csvRow(["genre:" + name, name, "", genres[name], ""]));
      });
    }
    return lines.join("\n") + "\n";
  }

  /**
   * CSV «дата,секунды» — дневные итоги по возрастанию дат.
   * Пустая статистика даёт валидный CSV из одного заголовка.
   */
  function toDailyCsv() {
    const lines = [csvRow(["date", "seconds"])];
    Object.keys(exportDays()).forEach(function (dateKey) {
      lines.push(csvRow([dateKey, data.days[dateKey]]));
    });
    return lines.join("\n") + "\n";
  }

  /* ------------------------------------------------------------------------
     Импорт своей статистики (замена, без сложения)
     ------------------------------------------------------------------------ */

  /** Разбор одного значения секунд: конечное неотрицательное число. */
  function importSeconds(value) {
    const seconds = Number(value);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  }

  /**
   * Разбор файла статистики. Принимает и старый экспорт без дневных итогов
   * (тогда days пустой — старые общие счётчики не распределяются по дням
   * задним числом). Битые записи (неверная дата, кривое число, неизвестные
   * поля) пропускаются, а не роняют импорт.
   */
  function parseImport(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: "bad-shape" };
    }

    // Файл должен хотя бы отдалённо походить на статистику: чужой JSON
    // (например, экспорт настроек со stations-массивом) отклоняем целиком,
    // чтобы случайный файл не стёр накопленное.
    const looksLikeStats =
      raw.totalSeconds !== undefined ||
      (raw.stations && typeof raw.stations === "object" && !Array.isArray(raw.stations)) ||
      (raw.genres && typeof raw.genres === "object" && !Array.isArray(raw.genres)) ||
      (raw.days && typeof raw.days === "object" && !Array.isArray(raw.days));
    if (!looksLikeStats) return { ok: false, error: "bad-shape" };

    const parsed = fresh();
    const total = Number(raw.totalSeconds);
    if (Number.isFinite(total) && total > 0) parsed.totalSeconds = total;

    Object.keys(raw.stations && typeof raw.stations === "object" && !Array.isArray(raw.stations)
      ? raw.stations
      : {}).forEach(function (id) {
      const entry = raw.stations[id];
      const seconds = importSeconds(entry && entry.seconds);
      if (!seconds) return;
      parsed.stations[id] = {
        seconds: seconds,
        lastAt: Number(entry.lastAt) || 0,
      };
    });

    Object.keys(raw.genres && typeof raw.genres === "object" && !Array.isArray(raw.genres)
      ? raw.genres
      : {}).forEach(function (name) {
      const seconds = importSeconds(raw.genres[name]);
      if (!seconds) return;
      parsed.genres[name] = seconds;
    });

    Object.keys(raw.days && typeof raw.days === "object" && !Array.isArray(raw.days)
      ? raw.days
      : {}).forEach(function (dateKey) {
      if (!isValidDateKey(dateKey)) return;
      const seconds = importSeconds(raw.days[dateKey]);
      if (!seconds) return;
      parsed.days[dateKey] = seconds;
    });

    // Согласование итога: totalSeconds не может быть меньше суммы счётчиков
    // станций или суммы дней (старые файлы, правка руками). Недостающее
    // добирается до большего из них — цифры не выдумываются, но панель
    // и CSV не показывают итог меньше суммы строк.
    const stationsSum = Object.keys(parsed.stations).reduce(function (sum, id) {
      return sum + parsed.stations[id].seconds;
    }, 0);
    if (stationsSum > parsed.totalSeconds) parsed.totalSeconds = stationsSum;
    const daysSum = Object.keys(parsed.days).reduce(function (sum, key) {
      return sum + parsed.days[key];
    }, 0);
    if (daysSum > parsed.totalSeconds) parsed.totalSeconds = daysSum;

    return { ok: true, data: parsed };
  }

  /** Дни с накоплениями по возрастанию дат. */
  function sortedDayKeys(days) {
    return Object.keys(days).sort();
  }

  /**
   * Итоги файла статистики для предпросмотра: период дневных итогов,
   * число дней с накоплениями и суммарное время за этот период.
   * Менять ничего не вызывает.
   */
  function describeImportData(raw) {
    const parsed = parseImport(raw);
    if (!parsed.ok) return parsed;

    const dateKeys = sortedDayKeys(parsed.data.days);
    const daysSum = dateKeys.reduce(function (sum, key) {
      return sum + parsed.data.days[key];
    }, 0);
    const stationsSum = Object.keys(parsed.data.stations).reduce(function (sum, id) {
      return sum + parsed.data.stations[id].seconds;
    }, 0);

    return {
      ok: true,
      totalSeconds: parsed.data.totalSeconds,
      dayCount: dateKeys.length,
      firstDay: dateKeys.length ? dateKeys[0] : null,
      lastDay: dateKeys.length ? dateKeys[dateKeys.length - 1] : null,
      daysSeconds: daysSum,
      stationsCount: Object.keys(parsed.data.stations).length,
      stationsSeconds: stationsSum,
      genresCount: Object.keys(parsed.data.genres).length,
    };
  }

  /**
   * Полная замена текущей статистики разобранными данными (не сложение,
   * поэтому повторная загрузка того же файла не удваивает время).
   * Текущие срезы удалённых станций сбрасываются: после замены старые
   * цифры «Вернуть» не воскресит. Если радио играет, отсчёт текущего
   * отрезка начинается заново с момента замены (sync()), чтобы играющий
   * эфир продолжал копиться и не терял время до смены статуса.
   */
  function applyImportData(parsed) {
    data = parsed;
    startedAt = 0;
    activeStationId = null;
    stashes = new Map();
    saveNow();
    sync();
  }

  /**
   * Импорт статистики из объекта (точка входа для UI: MR.stats.importFromData).
   * В минималистичном режиме запрещён — статистика там заморожена.
   * Согласие пользователя (MR.modal.confirm) запрашивает UI до вызова,
   * здесь выполняется только замена.
   */
  function importFromData(raw) {
    if (isPerfMode()) return { ok: false, reason: "perf-mode" };
    const parsed = parseImport(raw);
    if (!parsed.ok) return { ok: false, reason: "bad-data" };
    applyImportData(parsed.data);
    return { ok: true };
  }

  /**
   * Полный сброс статистики. Срезы удалённых станций стираются вместе с ней:
   * «Вернуть» после сброса возвращает станцию без старых секунд (старые цифры
   * не воскресают, см. комментарий к stashes).
   */
  function reset() {
    data = fresh();
    startedAt = 0;
    activeStationId = null;
    stashes = new Map();
    MR.storage.remove(KEY);
    // Если радио играет, отсчёт продолжается с текущего момента.
    sync();
    store.emit("stats");
  }

  function init() {
    if (tickTimer || offHandlers.length) dispose();
    load();
    // Срезы живут не дольше тоста: после перезагрузки страницы их нет.
    stashes = new Map();

    offHandlers = [
      store.on("playback", sync),
      // Вход в минималистичный режим фиксирует накопленное время, выход — снова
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
      // Минималистичный режим не накапливает статистику.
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
        // Срез счётчиков станции до удаления — точка опоры для «Вернуть»
        // в тосте (restoreDeleted). Общее время, жанры и дневные итоги
        // pruneDeleted не трогает, поэтому срез минимальный: одной записи
        // станции достаточно для возврата без удвоения.
        if (!stashes.has(id)) {
          stashes.set(id, {
            station: {
              seconds: data.stations[id].seconds,
              lastAt: data.stations[id].lastAt,
            },
          });
        }
        delete data.stations[id];
        changed = true;
      }
    });
    if (changed) scheduleSave();
  }

  /**
   * Возвращает счётчики станции из среза, сделанного при её удалении
   * (кнопка «Вернуть» в тосте). Возвращает true, если срез был и станция
   * снова есть в сторе; false — среза нет (сброс статистики, новая загрузка
   * страницы) или станция не восстановилась — тогда ничего не меняется.
   *
   * Общее время, жанры и дневные итоги при удалении не вычитаются
   * (pruneDeleted чистит только запись станции), поэтому возврат одной
   * записи станции не может удвоить ни общий итог, ни жанр, ни день.
   */
  function restoreDeleted(stationId) {
    if (!stationId) return false;
    const stash = stashes.get(stationId);
    if (!stash || !stash.station) return false;
    if (!store.findStation(stationId)) return false;

    data.stations[stationId] = {
      seconds: Number(stash.station.seconds) || 0,
      lastAt: Number(stash.station.lastAt) || 0,
    };
    stashes.delete(stationId);
    saveNow();
    return true;
  }

  /** Есть ли срез счётчиков удалённой станции (для тестов и UI). */
  function canRestoreDeleted(stationId) {
    return stashes.has(stationId);
  }

  /** Срез станции больше не нужен: восстановление не состоялось. */
  function forgetDeleted(stationId) {
    stashes.delete(stationId);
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
    getPeriodSummary: getPeriodSummary,
    getPeriodStationRating: getPeriodStationRating,
    toJson: toJson,
    exportJson: toJson,
    toCsv: toCsv,
    exportCsv: toCsv,
    toDailyCsv: toDailyCsv,
    exportDailyCsv: toDailyCsv,
    describeImportData: describeImportData,
    importFromData: importFromData,
    reset: reset,
    restoreDeleted: restoreDeleted,
    canRestoreDeleted: canRestoreDeleted,
    forgetDeleted: forgetDeleted,
    saveNow: saveNow,
  };
})(window);
