/**
 * services/playlist.js — импорт станций из плейлистов M3U/M3U8 и PLS.
 *
 * Модуль не читает файлы и не трогает DOM: разбирает текст плейлиста
 * (`parse`) и добавляет найденные потоки в коллекцию через стор
 * (`importEntries`). Поддерживаются только http(s)-ссылки; дубликаты URL
 * внутри файла и уже известные коллекции пропускаются, названия станций
 * при необходимости делаются уникальными.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const utils = MR.utils;
  const store = MR.store;
  const config = MR.config;

  const MAX_NAME = 120;
  const MAX_TEXT = 2 * 1024 * 1024;

  function cleanName(value) {
    return String(value == null ? "" : value)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_NAME);
  }

  /** Имя станции из EXTINF: заголовок после первой запятой вне кавычек. */
  function parseExtinf(line) {
    const body = String(line).replace(/^#EXTINF:/i, "");
    let quote = "";
    let comma = -1;

    for (let i = 0; i < body.length; i += 1) {
      const ch = body.charAt(i);
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ",") {
        comma = i;
        break;
      }
    }

    return comma === -1 ? "" : cleanName(body.slice(comma + 1));
  }

  function detectFormat(text, filename) {
    const name = String(filename || "");
    if (/\.pls$/i.test(name)) return "pls";
    if (/^\s*\[playlist\]/im.test(text) || /^\s*File\d*\s*=/im.test(text)) return "pls";
    return "m3u";
  }

  function parseM3u(text) {
    const entries = [];
    const seen = new Set();
    const limit = config.limits.stations;
    let pendingName = "";
    let skipped = 0;

    String(text).replace(/^\uFEFF/, "").split(/\r?\n/).forEach(function (rawLine) {
      const line = rawLine.trim();
      if (!line) return;

      if (line.charAt(0) === "#") {
        if (/^#EXTINF:/i.test(line)) pendingName = parseExtinf(line);
        return;
      }

      const name = pendingName;
      pendingName = "";

      if (!utils.isHttpUrl(line) || seen.has(line)) {
        skipped += 1;
        return;
      }
      if (entries.length >= limit) {
        skipped += 1;
        return;
      }

      seen.add(line);
      entries.push({ name: name, url: line });
    });

    return { entries: entries, skipped: skipped };
  }

  function parsePls(text) {
    const files = new Map();
    const titles = new Map();
    let skipped = 0;

    String(text).replace(/^\uFEFF/, "").split(/\r?\n/).forEach(function (rawLine) {
      const line = rawLine.trim();
      if (!line || line.charAt(0) === "#" || line.charAt(0) === ";") return;

      const fileMatch = /^File(\d*)\s*=\s*(.*)$/i.exec(line);
      if (fileMatch) {
        files.set(fileMatch[1] || "0", fileMatch[2].trim());
        return;
      }
      const titleMatch = /^Title(\d*)\s*=\s*(.*)$/i.exec(line);
      if (titleMatch) {
        titles.set(titleMatch[1] || "0", cleanName(titleMatch[2]));
      }
    });

    const keys = Array.from(files.keys()).sort(function (a, b) {
      const na = Number(a);
      const nb = Number(b);
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
      return String(a).localeCompare(String(b));
    });

    const entries = [];
    const seen = new Set();
    const limit = config.limits.stations;

    keys.forEach(function (key) {
      const url = files.get(key) || "";
      if (!utils.isHttpUrl(url) || seen.has(url) || entries.length >= limit) {
        skipped += 1;
        return;
      }
      seen.add(url);
      entries.push({ name: titles.get(key) || "", url: url });
    });

    return { entries: entries, skipped: skipped };
  }

  /**
   * Разбирает текст плейлиста. Возвращает
   * `{ ok:true, format, entries:[{name,url}], skipped }` или
   * `{ ok:false, error }`. Ничего не меняет в сторе.
   */
  function parse(text, filename) {
    const source = String(text == null ? "" : text);
    if (!source.trim()) {
      return { ok: false, error: "Файл плейлиста пуст." };
    }
    if (source.length > MAX_TEXT) {
      return { ok: false, error: "Плейлист слишком большой (максимум 2 МБ)." };
    }

    const format = detectFormat(source, filename);
    const parsed = format === "pls" ? parsePls(source) : parseM3u(source);

    if (!parsed.entries.length) {
      return { ok: false, error: "В плейлисте не найдено http(s)-ссылок на потоки." };
    }

    return {
      ok: true,
      format: format,
      entries: parsed.entries,
      skipped: parsed.skipped,
    };
  }

  /** Имя станции, если в плейлисте его нет: домен потока. */
  function fallbackName(url) {
    try {
      const host = new URL(url).hostname.replace(/^www\./i, "");
      return cleanName(host) || "Радио";
    } catch (error) {
      return "Радио";
    }
  }

  function uniqueName(base) {
    const limit = config.limits.stationNameLength;
    const lower = function (value) { return value.toLowerCase(); };
    const taken = function (value) {
      return store.state.stations.some(function (station) {
        return lower(station.name) === lower(value);
      });
    };

    if (!taken(base)) return base;

    for (let n = 2; n < 1000; n += 1) {
      const suffix = " " + n;
      const candidate = base.slice(0, Math.max(1, limit - suffix.length)).trim() + suffix;
      if (!taken(candidate)) return candidate;
    }
    return base.slice(0, Math.max(1, limit - 6)) + " " + Date.now().toString(36);
  }

  /**
   * Добавляет разобранные записи в коллекцию через `store.addStation`.
   * Возвращает `{added, skipped, failed}`; `skipped` — URL уже есть или
   * невалиден, `failed` — стор отклонил станцию (лимит, ошибка полей).
   */
  function importEntries(entries) {
    const result = { added: 0, skipped: 0, failed: 0 };
    const knownUrls = new Set();

    store.state.stations.forEach(function (station) {
      store.getStationSources(station).forEach(function (source) {
        knownUrls.add(source.url);
      });
    });

    (Array.isArray(entries) ? entries : []).forEach(function (entry) {
      if (!entry || typeof entry.url !== "string") {
        result.skipped += 1;
        return;
      }

      const url = entry.url.trim();
      if (!utils.isHttpUrl(url) || knownUrls.has(url)) {
        result.skipped += 1;
        return;
      }

      const base = cleanName(entry.name) || fallbackName(url);
      const added = store.addStation({
        name: uniqueName(base),
        emoji: "🎧",
        genre: "Плейлист",
        sources: [{ url: url, bitrate: 0 }],
        groupId: "",
      });

      if (added && added.ok) {
        result.added += 1;
        knownUrls.add(url);
      } else {
        result.failed += 1;
      }
    });

    return result;
  }

  /** Разобрать текст и сразу добавить станции: общий путь для UI и тестов. */
  function importText(text, filename) {
    const parsed = parse(text, filename);
    if (!parsed.ok) return parsed;

    const counts = importEntries(parsed.entries);
    return {
      ok: true,
      format: parsed.format,
      entries: parsed.entries.length,
      skippedInFile: parsed.skipped,
      added: counts.added,
      skipped: counts.skipped,
      failed: counts.failed,
    };
  }

  /**
   * Собирает M3U из станций: одна запись на станцию — лучший по битрейту
   * источник (`store.getPlaybackSources(station)[0]`). Имена с переводами
   * строк сворачиваются в пробелы; запятые в названии допустимы (заголовок
   * EXTINF — всё после первой запятой).
   */
  function toM3u(stations) {
    const lines = ["#EXTM3U"];

    (Array.isArray(stations) ? stations : []).forEach(function (station) {
      if (!station) return;
      const sources = store.getPlaybackSources(station);
      if (!sources.length) return;

      const name = cleanName(station.name) || fallbackName(sources[0].url);
      lines.push("#EXTINF:-1," + name);
      lines.push(sources[0].url);
    });

    return lines.join("\n") + "\n";
  }

  MR.playlist = {
    parse: parse,
    importEntries: importEntries,
    importText: importText,
    toM3u: toM3u,
    fallbackName: fallbackName,
  };
})(window);
