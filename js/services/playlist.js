/**
 * services/playlist.js — импорт станций из плейлистов M3U/M3U8, PLS и XSPF.
 *
 * Модуль не читает файлы и не трогает DOM: разбирает текст плейлиста
 * (`parse`) и добавляет найденные потоки в коллекцию через стор
 * (`importEntries`). Поддерживаются только http(s)-ссылки; дубликаты URL
 * внутри файла и уже известные коллекции пропускаются, названия станций
 * при необходимости делаются уникальными.
 *
 * XSPF хранит все источники с битрейтами, группу и избранное в собственном
 * расширении (`xmlns:mr`), поэтому экспорт и импорт симметричны. Чужие
 * плейлисты XSPF читаются по стандартным title/location.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const utils = MR.utils;
  const store = MR.store;
  const config = MR.config;

  const MAX_NAME = 120;
  const MAX_TEXT = 2 * 1024 * 1024;
  /** Стандартное пространство имён XSPF 1.0. */
  const XSPF_NS = "http://xspf.org/ns/0/";
  /** Наше расширение XSPF: источники, группа и избранное. */
  const MR_XSPF_NS = "https://multiradio.app/ns/xspf/1";

  /**
   * Теги манифеста HLS. Манифест (master с вариантами качества или media со
   * списком сегментов) — это описание потока, а не список радиостанций:
   * по расширению `.m3u8` его не отличить от обычного плейлиста M3U8.
   */
  const HLS_TAGS = /^[ \t]*#EXT-X-(?:STREAM-INF|MEDIA-SEQUENCE|TARGETDURATION|ENDLIST|PLAYLIST-TYPE|VERSION|KEY|MAP|BYTERANGE|DISCONTINUITY(?:-SEQUENCE)?|I-FRAME-STREAM-INF|SESSION-DATA|SESSION-KEY|PART|PART-INF|SERVER-CONTROL|GAP|SKIPPED-SEGMENTS|PRELOAD-HINT|RENDITION-REPORT|DEFINE|X-VERSION|X-TARGETDURATION|X-ENDLIST|X-MEDIA|X-STREAM-INF|X-PLAYLIST-TYPE|X-ALLOW-CACHE)\b/im;

  /** Есть ли в тексте строка с тегом HLS-манифеста (BOM не мешает первой строке). */
  function hasHlsTag(text) {
    return HLS_TAGS.test(String(text == null ? "" : text).replace(/^\uFEFF/, ""));
  }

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

  function escapeXml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function decodeXmlEntities(value) {
    return String(value == null ? "" : value).replace(
      /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
      function (match, code) {
        const lower = code.toLowerCase();
        if (lower === "amp") return "&";
        if (lower === "lt") return "<";
        if (lower === "gt") return ">";
        if (lower === "quot") return "\"";
        if (lower === "apos") return "'";
        const numeric = lower.charAt(1) === "x"
          ? parseInt(lower.slice(2), 16)
          : parseInt(lower.slice(1), 10);
        if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 0x10ffff) return match;
        try {
          return String.fromCodePoint(numeric);
        } catch (error) {
          return match;
        }
      }
    );
  }

  function parseXmlAttributes(text) {
    const attrs = {};
    const pattern = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let match = pattern.exec(text);
    while (match) {
      attrs[match[1]] = decodeXmlEntities(match[2] !== undefined ? match[2] : match[3]);
      match = pattern.exec(text);
    }
    return attrs;
  }

  /**
   * Минимальный XML-разборщик без DOMParser: он нужен и в браузере, и в
   * node-тестах без сборки. Строит дерево элементов с пространствами имён,
   * текстом и CDATA; при явной ошибке возвращает `{ ok:false, error }`.
   * Никакого HTML не исполняет и не создаёт.
   */
  function parseXml(text) {
    const source = String(text == null ? "" : text).replace(/^\uFEFF/, "");
    const documentNode = {
      name: "#document",
      local: "#document",
      ns: "",
      attrs: {},
      children: [],
      text: "",
      nsMap: {},
    };
    const stack = [documentNode];
    let root = null;
    let index = 0;

    function appendText(value) {
      if (value) stack[stack.length - 1].text += value;
    }

    while (index < source.length) {
      const lt = source.indexOf("<", index);
      if (lt === -1) {
        appendText(decodeXmlEntities(source.slice(index)));
        break;
      }
      if (lt > index) appendText(decodeXmlEntities(source.slice(index, lt)));
      index = lt;

      if (source.slice(index, index + 4) === "<!--") {
        const end = source.indexOf("-->", index + 4);
        if (end === -1) return { ok: false, error: "Некорректный XML: незакрытый комментарий." };
        index = end + 3;
        continue;
      }
      if (source.slice(index, index + 9) === "<![CDATA[") {
        const end = source.indexOf("]]>", index + 9);
        if (end === -1) return { ok: false, error: "Некорректный XML: незакрытый CDATA." };
        appendText(source.slice(index + 9, end));
        index = end + 3;
        continue;
      }
      if (source.slice(index, index + 2) === "<?") {
        const end = source.indexOf("?>", index + 2);
        if (end === -1) return { ok: false, error: "Некорректный XML: незакрытая инструкция." };
        index = end + 2;
        continue;
      }
      if (source.slice(index, index + 2) === "<!") {
        let cursor = index + 2;
        let depth = 0;
        let quote = "";
        while (cursor < source.length) {
          const ch = source.charAt(cursor);
          if (quote) {
            if (ch === quote) quote = "";
          } else if (ch === "\"" || ch === "'") {
            quote = ch;
          } else if (ch === "[") {
            depth += 1;
          } else if (ch === "]") {
            depth = Math.max(0, depth - 1);
          } else if (ch === ">" && depth === 0) {
            break;
          }
          cursor += 1;
        }
        if (cursor >= source.length) return { ok: false, error: "Некорректный XML: незакрытая декларация." };
        index = cursor + 1;
        continue;
      }

      let cursor = index + 1;
      let quote = "";
      while (cursor < source.length) {
        const ch = source.charAt(cursor);
        if (quote) {
          if (ch === quote) quote = "";
        } else if (ch === "\"" || ch === "'") {
          quote = ch;
        } else if (ch === ">") {
          break;
        }
        cursor += 1;
      }
      if (cursor >= source.length) return { ok: false, error: "Некорректный XML: незакрытый тег." };

      const raw = source.slice(index + 1, cursor);
      index = cursor + 1;

      if (raw.charAt(0) === "/") {
        const closeName = raw.slice(1).trim();
        const top = stack[stack.length - 1];
        if (stack.length <= 1 || top.name !== closeName) {
          return { ok: false, error: "Некорректный XML: несовпадающий закрывающий тег." };
        }
        stack.pop();
        continue;
      }

      const selfClosing = /\/\s*$/.test(raw);
      const body = selfClosing ? raw.replace(/\/\s*$/, "") : raw;
      const nameMatch = /^([^\s/>]+)/.exec(body);
      if (!nameMatch) return { ok: false, error: "Некорректный XML: пустое имя тега." };
      const name = nameMatch[1];
      const attrs = parseXmlAttributes(body.slice(name.length));

      const parent = stack[stack.length - 1];
      const nsMap = Object.assign({}, parent.nsMap);
      Object.keys(attrs).forEach(function (key) {
        if (key === "xmlns") nsMap[""] = attrs[key];
        else if (key.slice(0, 6) === "xmlns:") nsMap[key.slice(6)] = attrs[key];
      });

      const colon = name.indexOf(":");
      const prefix = colon === -1 ? "" : name.slice(0, colon);
      const local = (colon === -1 ? name : name.slice(colon + 1)).toLowerCase();
      const node = {
        name: name,
        local: local,
        ns: nsMap[prefix] || "",
        attrs: attrs,
        children: [],
        text: "",
        nsMap: nsMap,
      };

      parent.children.push(node);
      if (!root) root = node;
      if (!selfClosing) stack.push(node);
    }

    if (stack.length > 1) return { ok: false, error: "Некорректный XML: остались незакрытые теги." };
    if (!root) return { ok: false, error: "Некорректный XML: нет элементов." };
    return { ok: true, root: root };
  }

  function nodeText(node) {
    if (!node) return "";
    let text = node.text || "";
    (node.children || []).forEach(function (child) { text += nodeText(child); });
    return text;
  }

  function findChildren(node, local) {
    return (node && node.children ? node.children : []).filter(function (child) {
      return child.local === local;
    });
  }

  function findChild(node, local) {
    const list = findChildren(node, local);
    return list.length ? list[0] : null;
  }

  function getAttr(node, name) {
    if (!node || !node.attrs) return "";
    const target = String(name).toLowerCase();
    const keys = Object.keys(node.attrs);
    for (let i = 0; i < keys.length; i += 1) {
      if (keys[i].toLowerCase() === target) return node.attrs[keys[i]];
    }
    return "";
  }

  function findXspfExtension(track) {
    const extensions = findChildren(track, "extension");
    for (let i = 0; i < extensions.length; i += 1) {
      const extension = extensions[i];
      const application = String(getAttr(extension, "application")).trim();
      if (application === MR_XSPF_NS) return extension;
      const hasOwnNs = (extension.children || []).some(function (child) {
        return child.ns === MR_XSPF_NS;
      });
      if (hasOwnNs) return extension;
    }
    return null;
  }

  function normalizeImportBitrate(value) {
    const bitrate = utils.normalizeBitrate(value);
    if (!bitrate) return 0;
    return utils.clamp(bitrate, config.audio.minBitrate, config.audio.maxBitrate);
  }

  function bestSource(sources) {
    let best = null;
    sources.forEach(function (source) {
      if (!best || (source.bitrate || 0) > (best.bitrate || 0)) best = source;
    });
    return best;
  }

  function addImportSource(sources, seen, url, bitrate) {
    const clean = String(url == null ? "" : url).trim();
    if (!utils.isHttpUrl(clean) || seen[clean]) return;
    seen[clean] = true;
    sources.push({ url: clean, bitrate: normalizeImportBitrate(bitrate) });
  }

  function parseXspf(text) {
    const tree = parseXml(text);
    if (!tree.ok) return { entries: [], skipped: 0, error: tree.error };

    const root = tree.root;
    if (root.local !== "playlist") {
      return { entries: [], skipped: 0, error: "Файл не похож на плейлист XSPF." };
    }

    const trackList = findChild(root, "tracklist");
    const tracks = findChildren(trackList, "track");
    const limit = config.limits.stations;
    const maxSources = config.audio.maxSources;
    const entries = [];
    const seen = Object.create(null);
    let skipped = 0;

    tracks.forEach(function (track) {
      const title = cleanName(nodeText(findChild(track, "title")));
      const sources = [];
      const seenSources = Object.create(null);
      let group = "";
      let favorite = false;

      const extension = findXspfExtension(track);
      if (extension) {
        const groupNode = findChild(extension, "group");
        if (groupNode) {
          group = cleanName(nodeText(groupNode)).slice(0, config.limits.groupNameLength);
        }
        const favoriteNode = findChild(extension, "favorite");
        if (favoriteNode) {
          const value = String(nodeText(favoriteNode)).trim().toLowerCase();
          favorite = value === "1" || value === "true" || value === "yes" || value === "on";
        }
        const sourcesNode = findChild(extension, "sources");
        findChildren(sourcesNode, "source").forEach(function (sourceNode) {
          addImportSource(
            sources,
            seenSources,
            nodeText(sourceNode),
            getAttr(sourceNode, "bitrate")
          );
        });
      }

      // Стандартные location читаем после расширения: тогда наш битрейт не
      // теряется при совпадении URL, а чужие плейлисты тоже понимаются.
      findChildren(track, "location").forEach(function (locationNode) {
        addImportSource(sources, seenSources, nodeText(locationNode), 0);
      });

      if (!sources.length) {
        skipped += 1;
        return;
      }

      const limited = sources.slice(0, maxSources);
      const duplicate = limited.some(function (source) { return Boolean(seen[source.url]); });
      if (duplicate) {
        skipped += 1;
        return;
      }
      if (entries.length >= limit) {
        skipped += 1;
        return;
      }

      limited.forEach(function (source) { seen[source.url] = true; });
      const best = bestSource(limited);
      entries.push({
        name: title,
        url: best.url,
        sources: limited,
        group: group,
        favorite: favorite,
      });
    });

    return { entries: entries, skipped: skipped };
  }

  function detectFormat(text, filename) {
    const name = String(filename || "");
    if (/\.xspf$/i.test(name)) return "xspf";
    if (/\.pls$/i.test(name)) return "pls";
    if (/<([A-Za-z_][\w.-]*:)?playlist\b/i.test(text) &&
        (/xspf\.org\/ns\/0/i.test(text) ||
         /<([A-Za-z_][\w.-]*:)?trackList\b/i.test(text))) {
      return "xspf";
    }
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
   *
   * Манифесты HLS (master с вариантами качества и media со списком сегментов)
   * распознаются по тегам `#EXT-X-…`, а не по расширению: `.m3u8` может быть
   * и обычным списком станций. Варианты и сегменты не становятся станциями —
   * пользователь получает понятную причину отказа.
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

    // HLS-манифест пишется в формате M3U, поэтому проверяем теги перед
    // разбором: master и media-манифесты станциями не становятся. В PLS или
    // XSPF такой тег не делает файл манифестом.
    if (format === "m3u" && hasHlsTag(source)) {
      return {
        ok: false,
        error: "Это манифест HLS (поток одного вещателя), а не список радиостанций. " +
          "Добавьте в MultiRadio ссылку на сам поток, а не на его манифест.",
      };
    }

    const parsed = format === "xspf"
      ? parseXspf(source)
      : (format === "pls" ? parsePls(source) : parseM3u(source));

    if (parsed.error) {
      return { ok: false, error: parsed.error };
    }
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

  /** Источники записи импорта: новый XSPF-формат или одиночный URL M3U/PLS. */
  function normalizeImportSources(entry) {
    const raw = Array.isArray(entry.sources) && entry.sources.length
      ? entry.sources
      : [{ url: entry.url, bitrate: 0 }];
    const sources = [];
    const seen = Object.create(null);

    raw.forEach(function (item) {
      const url = typeof item === "string"
        ? item.trim()
        : (item && typeof item.url === "string" ? item.url.trim() : "");
      if (!utils.isHttpUrl(url) || seen[url]) return;
      seen[url] = true;
      sources.push({
        url: url,
        bitrate: normalizeImportBitrate(item && typeof item === "object" ? item.bitrate : 0),
      });
    });

    return sources.slice(0, config.audio.maxSources);
  }

  function isFavoriteFlag(value) {
    return value === true || value === 1 || value === "1" ||
      value === "true" || value === "yes" || value === "on";
  }

  /** Находит группу по имени, а при отсутствии создаёт пустую через стор. */
  function findOrCreateGroupId(name) {
    const clean = cleanName(name).slice(0, config.limits.groupNameLength);
    if (!clean) return "";

    const lower = clean.toLowerCase();
    const existing = store.state.groups.find(function (group) {
      return String(group.name || "").toLowerCase() === lower;
    });
    if (existing) return existing.id;

    if (store.state.groups.length >= config.limits.groups) return "";
    const added = store.addGroup({ name: clean, stationIds: [] });
    return added && added.ok && added.group ? added.group.id : "";
  }

  /**
   * Добавляет разобранные записи в коллекцию через `store.addStation`.
   * Возвращает `{added, skipped, failed}`; `skipped` — URL уже есть или
   * невалиден, `failed` — стор отклонил станцию (лимит, ошибка полей).
   * Для XSPF-записей дополнительно восстанавливает группу и избранное
   * через `store.addGroup`/`store.assignStationToGroup`/`store.toggleFavorite`.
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
      if (!entry) {
        result.skipped += 1;
        return;
      }

      const sources = normalizeImportSources(entry);
      if (!sources.length) {
        result.skipped += 1;
        return;
      }

      const duplicate = sources.some(function (source) { return knownUrls.has(source.url); });
      if (duplicate) {
        result.skipped += 1;
        return;
      }

      const base = cleanName(entry.name) || fallbackName(sources[0].url);
      const added = store.addStation({
        name: uniqueName(base),
        emoji: "🎧",
        genre: "Плейлист",
        sources: sources,
        groupId: "",
      });

      if (added && added.ok) {
        result.added += 1;
        sources.forEach(function (source) { knownUrls.add(source.url); });

        const station = added.station;
        if (entry.group) {
          const groupId = findOrCreateGroupId(entry.group);
          if (groupId) store.assignStationToGroup(station.id, groupId);
        }
        if (isFavoriteFlag(entry.favorite) && !store.state.favorites.has(station.id)) {
          store.toggleFavorite(station.id);
        }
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

  /**
   * Собирает XSPF 1.0 из станций. `location` — лучший источник
   * (`store.getPlaybackSources(station)[0]`), `title` — имя станции.
   * Все источники с битрейтами, группа и избранное пишутся в расширение
   * `mr` (`MR_XSPF_NS`) и симметрично читаются `parseXspf`.
   */
  function toXspf(stations) {
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<playlist version="1" xmlns="' + XSPF_NS + '" xmlns:mr="' + MR_XSPF_NS + '">',
      "  <trackList>",
    ];

    (Array.isArray(stations) ? stations : []).forEach(function (station) {
      if (!station) return;
      const sources = store.getStationSources(station);
      if (!sources.length) return;

      const ordered = store.getPlaybackSources(station);
      const best = ordered.length ? ordered[0] : sources[0];
      const name = cleanName(station.name) || fallbackName(best.url);
      const group = station.id ? store.getGroupOfStation(station.id) : null;
      const favorite = Boolean(
        station.id && store.state.favorites && store.state.favorites.has(station.id)
      );

      lines.push("    <track>");
      lines.push("      <location>" + escapeXml(best.url) + "</location>");
      lines.push("      <title>" + escapeXml(name) + "</title>");
      lines.push('      <extension application="' + MR_XSPF_NS + '">');
      lines.push("        <mr:sources>");
      sources.forEach(function (source) {
        lines.push(
          '          <mr:source bitrate="' + normalizeImportBitrate(source.bitrate) + '">' +
          escapeXml(source.url) + "</mr:source>"
        );
      });
      lines.push("        </mr:sources>");
      if (group && group.name) {
        const groupName = cleanName(group.name).slice(0, config.limits.groupNameLength);
        if (groupName) lines.push("        <mr:group>" + escapeXml(groupName) + "</mr:group>");
      }
      if (favorite) {
        lines.push("        <mr:favorite>1</mr:favorite>");
      }
      lines.push("      </extension>");
      lines.push("    </track>");
    });

    lines.push("  </trackList>");
    lines.push("</playlist>");
    return lines.join("\n") + "\n";
  }

  MR.playlist = {
    parse: parse,
    importEntries: importEntries,
    importText: importText,
    toM3u: toM3u,
    toXspf: toXspf,
    fallbackName: fallbackName,
  };
})(window);
