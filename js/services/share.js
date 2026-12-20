/**
 * services/share.js — ссылки для передачи станции или группы.
 *
 * Ссылка выглядит как `index.html#share=<base64url>` и не требует сервера:
 * payload — это UTF-8 JSON, закодированный в base64url без внешних библиотек.
 * Получатель открывает ссылку, видит предпросмотр и решает, добавлять ли данные.
 * Совпавшая станция (по имени или URL) не создаёт дубль: кнопка
 * «Добавить источники» сливает списки источников в существующую станцию
 * (store.updateStation), сохраняя её группу и ★.
 *
 * Безопасность: версия payload проверяется, источники допускаются только
 * http(s), число источников и длина ссылки ограничены, никакой код из ссылки
 * не выполняется. Кнопка «QR-код» рисует QR на canvas через services/qr.js
 * без каких-либо зависимостей.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const utils = MR.utils;
  const config = MR.config;

  /** Версия формата. Ссылки другой версии игнорируются. */
  const VERSION = 1;
  /** Больше этого payload не принимаем и предупреждаем при генерации. */
  const MAX_PAYLOAD_LENGTH = 12000;
  /** Сколько станций максимум может быть в ссылке на группу. */
  const MAX_GROUP_STATIONS = 100;

  /* ------------------------------------------------------------------------
     base64url ↔ UTF-8 JSON

     encodeURIComponent превращает строку в ASCII-последовательность %XX,
     которую можно скормить btoa. Обратное преобразование делает atob.
     ------------------------------------------------------------------------ */

  function toBase64(binary) {
    if (typeof global.btoa === "function") return global.btoa(binary);
    if (typeof Buffer !== "undefined") return Buffer.from(binary, "binary").toString("base64");
    throw new Error("Кодирование base64 недоступно");
  }

  function fromBase64(base64) {
    if (typeof global.atob === "function") return global.atob(base64);
    if (typeof Buffer !== "undefined") return Buffer.from(base64, "base64").toString("binary");
    throw new Error("Декодирование base64 недоступно");
  }

  /** Объект → компактная base64url-строка. */
  function encode(payload) {
    const json = JSON.stringify(payload);
    if (typeof json !== "string") throw new Error("Не удалось закодировать данные");

    const binary = encodeURIComponent(json).replace(/%([0-9A-F]{2})/g, function (_, hex) {
      return String.fromCharCode(parseInt(hex, 16));
    });

    return toBase64(binary)
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  }

  /** base64url-строка → объект. Бросает понятную ошибку при повреждении. */
  function decode(text) {
    if (typeof text !== "string" || !text) throw new Error("Пустая ссылка");

    let base64 = text.replace(/-/g, "+").replace(/_/g, "/");
    while (base64.length % 4 !== 0) base64 += "=";

    let binary;
    try {
      binary = fromBase64(base64);
    } catch (error) {
      throw new Error("Ссылка повреждена");
    }

    let json = "";
    try {
      json = decodeURIComponent(Array.prototype.map.call(binary, function (char) {
        return "%" + ("00" + char.charCodeAt(0).toString(16)).slice(-2);
      }).join(""));
    } catch (error) {
      throw new Error("Ссылка повреждена");
    }

    try {
      return JSON.parse(json);
    } catch (error) {
      throw new Error("Ссылка повреждена");
    }
  }

  /* ------------------------------------------------------------------------
     Валидация payload
     ------------------------------------------------------------------------ */

  function cleanText(value, maxLength) {
    if (typeof value !== "string") return "";
    return value.trim().slice(0, maxLength);
  }

  function fail(error) {
    return { ok: false, error: error };
  }

  function validateStationNode(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return fail("Станция в ссылке повреждена");
    }

    const name = cleanText(raw.name, config.limits.stationNameLength);
    if (!name) return fail("В ссылке нет названия станции");

    const list = Array.isArray(raw.sources) ? raw.sources : [];
    if (!list.length) return fail("В ссылке нет источников у станции «" + name + "»");
    if (list.length > config.audio.maxSources) {
      return fail("У станции «" + name + "» слишком много источников");
    }

    const seen = Object.create(null);
    const sources = [];

    list.forEach(function (item) {
      const url = typeof item === "string"
        ? item.trim()
        : (item && typeof item === "object" && typeof item.url === "string" ? item.url.trim() : "");

      if (!utils.isHttpUrl(url)) {
        throw new ShareError("Недопустимый адрес источника у станции «" + name + "»");
      }
      if (seen[url]) return;
      seen[url] = true;

      const rawBitrate = item && typeof item === "object" ? utils.normalizeBitrate(item.bitrate) : 0;
      const bitrate = rawBitrate
        ? utils.clamp(rawBitrate, config.audio.minBitrate, config.audio.maxBitrate)
        : 0;

      sources.push({ url: url, bitrate: bitrate });
    });

    if (!sources.length) return fail("В ссылке нет источников у станции «" + name + "»");

    return {
      ok: true,
      value: {
        name: name,
        genre: cleanText(raw.genre, config.limits.genreLength) || "Без жанра",
        emoji: cleanText(raw.emoji, config.limits.emojiLength) || "📻",
        sources: sources,
      },
    };
  }

  /** Служебная ошибка внутри валидации одного источника. */
  function ShareError(message) {
    this.name = "ShareError";
    this.message = message;
  }
  ShareError.prototype = Object.create(Error.prototype);
  ShareError.prototype.constructor = ShareError;

  /** Нормализует необязательный цвет палитры фона. */
  function cleanColor(value) {
    if (typeof value !== "string") return "";
    const trimmed = value.trim();
    return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : "";
  }

  /** Ссылка на фон: только URL изображения и подпись, без исполняемых данных. */
  function validateBackgroundNode(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return fail("Фон в ссылке повреждён");
    }

    const url = typeof raw.url === "string" ? raw.url.trim() : "";
    if (!utils.isHttpUrl(url)) return fail("В ссылке нет допустимого адреса фона");
    if (url.length > config.limits.backgroundUrlLength) return fail("Ссылка на фон слишком длинная");

    const name = cleanText(raw.name, config.limits.backgroundNameLength) || "Фон по ссылке";

    return {
      ok: true,
      value: {
        name: name,
        url: url,
        accent: cleanColor(raw.accent),
        accent2: cleanColor(raw.accent2),
        accent3: cleanColor(raw.accent3),
        ink: cleanColor(raw.ink),
        credit: cleanText(raw.credit, 80),
      },
    };
  }

  /**
   * Проверяет и нормализует payload.
   * @returns {{ok: boolean, payload?: object, error?: string}}
   */
  function validate(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return fail("Ссылка не содержит данных");
    }
    if (Number(payload.v) !== VERSION) {
      return fail("Неподдерживаемая версия ссылки");
    }

    try {
      if (payload.type === "station") {
        const station = validateStationNode(payload.station);
        if (!station.ok) return station;
        return { ok: true, payload: { v: VERSION, type: "station", station: station.value } };
      }

      if (payload.type === "group") {
        const name = cleanText(payload.group && payload.group.name, config.limits.groupNameLength);
        if (!name) return fail("В ссылке нет названия группы");

        const list = Array.isArray(payload.stations) ? payload.stations : [];
        if (!list.length) return fail("В группе «" + name + "» нет станций");
        if (list.length > MAX_GROUP_STATIONS) {
          return fail("В группе «" + name + "» слишком много станций");
        }

        const seenNames = Object.create(null);
        const stations = [];
        for (let i = 0; i < list.length; i += 1) {
          const station = validateStationNode(list[i]);
          if (!station.ok) return station;
          const key = station.value.name.toLowerCase();
          if (seenNames[key]) continue;
          seenNames[key] = true;
          stations.push(station.value);
        }

        if (!stations.length) return fail("В группе «" + name + "» нет станций");
        return { ok: true, payload: { v: VERSION, type: "group", group: { name: name }, stations: stations } };
      }

      if (payload.type === "background") {
        const background = validateBackgroundNode(payload.background);
        if (!background.ok) return background;
        return {
          ok: true,
          payload: { v: VERSION, type: "background", background: background.value },
        };
      }
    } catch (error) {
      if (error instanceof ShareError) return fail(error.message);
      throw error;
    }

    return fail("Неизвестный тип ссылки");
  }

  /** base64url payload → проверенный объект. */
  function parsePayload(text) {
    if (typeof text !== "string" || !text) return fail("Пустая ссылка");
    if (text.length > MAX_PAYLOAD_LENGTH) return fail("Ссылка слишком длинная");

    let data;
    try {
      data = decode(text);
    } catch (error) {
      return fail(error.message || "Ссылка повреждена");
    }
    return validate(data);
  }

  /* ------------------------------------------------------------------------
     Сборка ссылок
     ------------------------------------------------------------------------ */

  /** Адрес текущей страницы без hash и без query (работает и для file://). */
  function baseUrl() {
    const location = global.location;
    if (!location || !location.href) return "";
    return String(location.href).split("#")[0].split("?")[0];
  }

  function stationNode(station) {
    return {
      name: station.name,
      genre: station.genre,
      emoji: station.emoji,
      sources: (Array.isArray(station.sources) ? station.sources : []).map(function (source) {
        return { url: source.url, bitrate: source.bitrate };
      }),
    };
  }

  /** payload для станции из state. */
  function payloadFromStation(station) {
    return {
      v: VERSION,
      type: "station",
      station: stationNode(station),
    };
  }

  /** payload для группы из state: состав берётся из stationIds. */
  function payloadFromGroup(group) {
    const store = MR.store;
    const stations = (Array.isArray(group.stationIds) ? group.stationIds : [])
      .map(function (stationId) { return store ? store.findStation(stationId) : null; })
      .filter(Boolean)
      .map(stationNode);

    return {
      v: VERSION,
      type: "group",
      group: { name: group.name },
      stations: stations,
    };
  }

  /** payload для фона: ссылка на изображение и подпись. */
  function payloadFromBackground(background) {
    return {
      v: VERSION,
      type: "background",
      background: {
        name: background.name,
        url: background.url,
        accent: background.accent,
        accent2: background.accent2,
        accent3: background.accent3,
        ink: background.ink,
        credit: background.credit,
      },
    };
  }

  /** payload → абсолютная ссылка на текущую страницу. */
  function buildLink(payload) {
    const check = validate(payload);
    if (!check.ok) throw new Error(check.error);
    return baseUrl() + "#share=" + encode(check.payload);
  }

  function buildStationLink(station) {
    if (!station) throw new Error("Станция не найдена");
    return buildLink(payloadFromStation(station));
  }

  function buildGroupLink(group) {
    if (!group) throw new Error("Группа не найдена");
    const payload = payloadFromGroup(group);
    if (!payload.stations.length) throw new Error("В группе нет станций");
    return buildLink(payload);
  }

  function buildBackgroundLink(background) {
    if (!background || !background.url) throw new Error("Фон не найден");
    return buildLink(payloadFromBackground(background));
  }

  /* ------------------------------------------------------------------------
     Чтение location
     ------------------------------------------------------------------------ */

  function safeDecode(value) {
    try {
      return decodeURIComponent(value);
    } catch (error) {
      return value;
    }
  }

  /** Достаёт сырой payload из #share= (или ?share=). */
  function readShareParam() {
    const location = global.location;
    if (!location) return "";

    const hash = typeof location.hash === "string" ? location.hash : "";
    const hashMatch = /(?:^#|&)share=([^&]*)/.exec(hash);
    if (hashMatch) return safeDecode(hashMatch[1]);

    const search = typeof location.search === "string" ? location.search : "";
    const searchMatch = /(?:^\?|&)share=([^&]*)/.exec(search);
    if (searchMatch) return safeDecode(searchMatch[1]);

    return "";
  }

  /** Достаёт `bg=`/`bgname=` из hash или query, не обрезая URL по `&`. */
  function extractBackgroundFrom(text) {
    if (typeof text !== "string" || !text) return null;

    const match = /(?:^[#?]|&)bg=([\s\S]*)$/.exec(text);
    if (!match) return null;

    const rest = match[1];
    const nameAt = rest.indexOf("&bgname=");
    const url = nameAt === -1 ? rest : rest.slice(0, nameAt);
    const name = nameAt === -1 ? "" : rest.slice(nameAt + "&bgname=".length);

    return { url: safeDecode(url), name: safeDecode(name) };
  }

  /**
   * Прямая ссылка на фон: `#bg=<url>&bgname=<имя>` (или `?bg=`).
   * Это «подключение по ссылке с путём к фону», без base64-обёртки.
   * @returns {{url: string, name: string} | null}
   */
  function readBackgroundParam() {
    const location = global.location;
    if (!location) return null;
    return extractBackgroundFrom(location.hash) || extractBackgroundFrom(location.search);
  }

  /** Есть ли в адресе share/bg — даже если параметр пустой или битый. */
  function hasLocationLink() {
    const location = global.location;
    if (!location) return false;
    const text = String(location.hash || "") + " " + String(location.search || "");
    return /(?:^|[#?&])(?:share|bg)=/.test(text);
  }

  /** Убирает только share/bg/bgname из query, сохраняя остальные параметры. */
  function stripQueryParams(search) {
    if (typeof search !== "string" || search.charAt(0) !== "?") return "";
    const parts = search.slice(1).split("&").filter(Boolean);
    const kept = parts.filter(function (part) {
      const name = safeDecode(part.split("=")[0]);
      return name !== "share" && name !== "bg" && name !== "bgname";
    });
    return kept.length ? "?" + kept.join("&") : "";
  }

  /** Убирает share/bg из hash, не трогая посторонние фрагменты. */
  function stripHashParams(hash) {
    if (typeof hash !== "string" || hash.charAt(0) !== "#") return "";
    let body = hash.slice(1);
    if (!body) return "";

    // Прямая ссылка на фон занимает хвост hash: bg=<url>[&bgname=<имя>].
    const bgAt = /(?:^|&)bg=/.exec(body);
    if (bgAt) body = body.slice(0, bgAt.index).replace(/&$/, "");

    const kept = body ? body.split("&").filter(function (part) {
      if (!part) return false;
      const name = safeDecode(part.split("=")[0]);
      return name !== "share" && name !== "bg" && name !== "bgname";
    }) : [];

    return kept.length ? "#" + kept.join("&") : "";
  }

  /** Собирает адрес без параметров импорта, сохраняя остальной query/hash. */
  function cleanLocationHref(href, search, hash) {
    const source = String(href || "");
    const queryAt = source.indexOf("?");
    const hashAt = source.indexOf("#");
    let end = source.length;
    if (queryAt !== -1) end = Math.min(end, queryAt);
    if (hashAt !== -1) end = Math.min(end, hashAt);

    return source.slice(0, end) + stripQueryParams(search) + stripHashParams(hash);
  }

  /**
   * Разбирает ссылку из адресной строки.
   * Поддерживаются `#share=<base64url>` и прямая `#bg=<url>[&bgname=<имя>]`.
   * @returns {{ok: boolean, payload?: object, error?: string}}
   */
  function parseLocation() {
    const raw = readShareParam();
    if (raw) return parsePayload(raw);

    const direct = readBackgroundParam();
    if (!direct) return fail("В ссылке нет данных для импорта");

    return validate({
      v: VERSION,
      type: "background",
      background: { name: direct.name, url: direct.url },
    });
  }

  /**
   * Убирает только параметры импорта (share/bg/bgname) из адресной строки,
   * чтобы перезагрузка не импортировала снова и не терялся остальной query.
   */
  function clearLocation() {
    const location = global.location;
    if (!location) return;

    const href = String(location.href || "");
    const search = typeof location.search === "string" ? location.search : "";
    const hash = typeof location.hash === "string" ? location.hash : "";
    const nextSearch = stripQueryParams(search);
    const nextHash = stripHashParams(hash);
    if (!hasLocationLink() && nextSearch === search && nextHash === hash) return;

    const target = cleanLocationHref(href, search, hash);
    const history = global.history;

    if (history && typeof history.replaceState === "function") {
      // Абсолютный URL работает на http(s); file:// в Chrome его запрещает.
      try {
        history.replaceState(null, "", target);
        return;
      } catch (error) {
        // переходим к относительным вариантам
      }
      try {
        history.replaceState(null, "", (location.pathname || "./") + nextSearch + nextHash);
        return;
      } catch (error) {
        // ниже — только hash
      }
      try {
        history.replaceState(null, "", nextSearch + nextHash || "?");
        return;
      } catch (error) {
        // остаётся мягкий откат
      }
    }

    try {
      if (hash && nextHash !== hash) location.hash = nextHash;
    } catch (error) {
      // адресную строку изменить нельзя — импорт просто повторится
    }
  }

  /* ------------------------------------------------------------------------
     Применение payload
     ------------------------------------------------------------------------ */

  function firstError(errors) {
    const keys = Object.keys(errors || {});
    if (!keys.length) return "";
    return errors[keys[0]] || "";
  }

  function findExistingStation(station) {
    const store = MR.store;
    if (!store) return null;

    const name = station.name.toLowerCase();
    const urls = station.sources.map(function (source) { return source.url; });

    return store.state.stations.find(function (item) {
      if (item.name.toLowerCase() === name) return true;
      return (item.sources || []).some(function (source) {
        return urls.indexOf(source.url) !== -1;
      });
    }) || null;
  }

  /**
   * Объединяет источники станции из ссылки с существующей: уникальные URL,
   * порядок — сначала источники существующей, лимит config.audio.maxSources
   * (лишние отбрасываются). Меняет только sources: имя, жанр, эмодзи,
   * группа и ★ станции не трогаются.
   * @returns {{ok: boolean, station?: object, added?: number, dropped?: number,
   *            error?: string}}
   */
  function mergeStationSources(existingId, incoming) {
    const store = MR.store;
    const existing = store.findStation(existingId);
    if (!existing) return { ok: false, error: "Станция не найдена" };

    const max = config.audio.maxSources;
    const merged = existing.sources.map(function (source) {
      return { url: source.url, bitrate: source.bitrate };
    });
    const seen = Object.create(null);
    merged.forEach(function (source) { seen[source.url] = true; });

    let added = 0;
    let dropped = 0;
    for (let i = 0; i < incoming.sources.length; i += 1) {
      const source = incoming.sources[i];
      if (seen[source.url]) continue;
      if (merged.length >= max) {
        dropped = incoming.sources.length - i;
        break;
      }
      seen[source.url] = true;
      merged.push({ url: source.url, bitrate: source.bitrate });
      added += 1;
    }

    if (!added) {
      return { ok: true, station: existing, added: 0, dropped: dropped };
    }

    // updateStation принимает полное описание; группу сохраняем текущей,
    // иначе пустой groupId выкинет станцию из её группы.
    const holder = typeof store.getGroupOfStation === "function"
      ? store.getGroupOfStation(existingId)
      : null;
    const updated = store.updateStation(existingId, {
      name: existing.name,
      genre: existing.genre,
      emoji: existing.emoji,
      sources: merged,
      groupId: holder ? holder.id : "",
    });

    if (!updated.ok) {
      return { ok: false, error: firstError(updated.errors) || "Не удалось обновить станцию." };
    }

    return { ok: true, station: updated.station, added: added, dropped: dropped };
  }

  /**
   * Есть ли у совпавшей станции новые источники и место под них.
   * @returns {{existing: object, newCount: number}|null}
   */
  function stationMergeOffer(existing, incoming) {
    if (!existing) return null;
    const max = config.audio.maxSources;
    const knownUrls = Object.create(null);
    existing.sources.forEach(function (source) { knownUrls[source.url] = true; });
    const newSources = incoming.sources.filter(function (source) {
      return !knownUrls[source.url];
    });
    if (!newSources.length || existing.sources.length >= max) return null;
    return { existing: existing, newCount: newSources.length };
  }

  /**
   * Подбирает станции из ссылки на группу, совпадающие с существующими,
   * у которых есть новые источники для слияния.
   * @returns {{station: object, existing: object, newCount: number}|null}
   */
  function findMergeSources(data) {
    const store = MR.store;
    if (!store) return null;

    for (let i = 0; i < data.stations.length; i += 1) {
      const station = data.stations[i];
      const offer = stationMergeOffer(findExistingStation(station), station);
      if (offer) {
        return {
          station: station,
          existing: offer.existing,
          newCount: offer.newCount,
        };
      }
    }

    return null;
  }

  function applyStation(station) {
    const existing = findExistingStation(station);
    if (existing) {
      const offer = stationMergeOffer(existing, station);
      return {
        ok: false,
        duplicate: true,
        type: "station",
        name: existing.name,
        existingId: existing.id,
        newCount: offer ? offer.newCount : 0,
        mergeable: Boolean(offer),
        error: "Станция «" + existing.name + "» уже есть в списке.",
      };
    }

    const result = MR.store.addStation({
      name: station.name,
      genre: station.genre,
      emoji: station.emoji,
      sources: station.sources,
      groupId: "",
    });

    if (!result.ok) {
      return {
        ok: false,
        type: "station",
        name: station.name,
        error: firstError(result.errors) || "Не удалось добавить станцию.",
      };
    }

    return {
      ok: true,
      type: "station",
      name: result.station.name,
      stationId: result.station.id,
      message: "Станция «" + result.station.name + "» добавлена.",
    };
  }

  function applyGroup(data, options) {
    const store = MR.store;
    const skipMerge = Boolean(options && options.skipMerge);
    const stationIds = [];
    let reused = 0;
    let added = 0;
    let lastError = "";

    data.stations.forEach(function (station) {
      const existing = findExistingStation(station);
      if (existing) {
        if (!skipMerge) mergeStationSources(existing.id, station);
        reused += 1;
        if (stationIds.indexOf(existing.id) === -1) stationIds.push(existing.id);
        return;
      }

      const created = store.addStation({
        name: station.name,
        genre: station.genre,
        emoji: station.emoji,
        sources: station.sources,
        groupId: "",
      });

      if (created.ok) {
        added += 1;
        stationIds.push(created.station.id);
      } else {
        lastError = firstError(created.errors) || lastError;
      }
    });

    if (!stationIds.length) {
      return {
        ok: false,
        type: "group",
        name: data.group.name,
        error: lastError || "Не удалось добавить станции из ссылки.",
      };
    }

    const groupName = data.group.name;
    const existingGroup = store.state.groups.find(function (group) {
      return group.name.toLowerCase() === groupName.toLowerCase();
    });

    if (existingGroup) {
      const union = existingGroup.stationIds.slice();
      stationIds.forEach(function (stationId) {
        if (union.indexOf(stationId) === -1) union.push(stationId);
      });

      const updated = store.updateGroup(existingGroup.id, {
        name: existingGroup.name,
        stationIds: union,
      });

      if (!updated.ok) {
        return {
          ok: false,
          type: "group",
          name: existingGroup.name,
          error: firstError(updated.errors) || "Не удалось обновить группу.",
        };
      }

      return {
        ok: true,
        type: "group",
        name: existingGroup.name,
        groupId: existingGroup.id,
        stationsAdded: added,
        stationsReused: reused,
        merged: true,
        message: "Станции добавлены в группу «" + existingGroup.name + "».",
      };
    }

    const createdGroup = store.addGroup({ name: groupName, stationIds: stationIds });
    if (!createdGroup.ok) {
      return {
        ok: false,
        type: "group",
        name: groupName,
        error: firstError(createdGroup.errors) || "Не удалось добавить группу.",
      };
    }

    return {
      ok: true,
      type: "group",
      name: createdGroup.group.name,
      groupId: createdGroup.group.id,
      stationsAdded: added,
      stationsReused: reused,
      merged: false,
      message: "Группа «" + createdGroup.group.name + "» добавлена · станций: " +
        createdGroup.group.stationIds.length + ".",
    };
  }

  /** Фон из ссылки: добавляется в «Мои фоны» и сразу включается. */
  function applyBackground(background) {
    const result = MR.store.addBackground({
      name: background.name,
      url: background.url,
      accent: background.accent,
      accent2: background.accent2,
      accent3: background.accent3,
      ink: background.ink,
    });

    if (!result.ok) {
      return {
        ok: false,
        type: "background",
        name: background.name,
        error: firstError(result.errors) || "Не удалось добавить фон.",
      };
    }

    MR.store.setWallpaper(result.background.id);

    return {
      ok: true,
      type: "background",
      name: result.background.name,
      backgroundId: result.background.id,
      duplicate: Boolean(result.duplicate),
      message: "Фон «" + result.background.name + "» " +
        (result.duplicate ? "уже был в коллекции — включён." : "добавлен и включён."),
    };
  }

  /**
   * Добавляет данные из payload через действия стора.
   * Дубликаты по имени или URL не создаются; совпавшая станция получает
   * предложение «Добавить источники» (см. applyStation.mergeable и
   * mergeStationSources).
   * @returns {{ok: boolean, type: string, message?: string, error?: string, duplicate?: boolean}}
   */
  function apply(payload, options) {
    const check = validate(payload);
    if (!check.ok) return { ok: false, type: "", error: check.error };
    if (!MR.store) return { ok: false, type: "", error: "Хранилище недоступно" };

    const type = check.payload.type;
    if (type === "station") return applyStation(check.payload.station);
    if (type === "background") return applyBackground(check.payload.background);
    return applyGroup(check.payload, options);
  }

  /* ------------------------------------------------------------------------
     Копирование в буфер
     ------------------------------------------------------------------------ */

  function fallbackCopy(text) {
    if (!global.document || !global.document.body) return false;
    let area = null;
    try {
      area = global.document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.top = "-1000px";
      area.style.opacity = "0";
      global.document.body.appendChild(area);
      area.select();
      const ok = typeof global.document.execCommand === "function"
        ? global.document.execCommand("copy")
        : false;
      return Boolean(ok);
    } catch (error) {
      return false;
    } finally {
      if (area && area.parentNode) area.parentNode.removeChild(area);
    }
  }

  /** Копирует текст. @returns {Promise<boolean>} */
  function copy(text) {
    const value = String(text === null || text === undefined ? "" : text);
    const navigator = global.navigator;

    if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(value).then(
        function () { return true; },
        function () { return fallbackCopy(value); }
      );
    }

    return Promise.resolve(fallbackCopy(value));
  }

  /* ------------------------------------------------------------------------
     Модальное окно #modal-share
     ------------------------------------------------------------------------ */

  let modal = null;
  let title = null;
  let subtitle = null;
  let preview = null;
  let warning = null;
  let linkRow = null;
  let linkInput = null;
  let hint = null;
  let copyButton = null;
  let addButton = null;
  let cancelButton = null;
  let qrButton = null;
  let qrCanvas = null;

  /** "link" — показываем готовую ссылку, "import" — предпросмотр входящей. */
  let mode = "link";
  let currentPayload = null;

  function el(tag, props) {
    const dom = MR.dom;
    if (!dom || typeof dom.el !== "function") return null;
    return dom.el.apply(null, arguments);
  }

  function sourceListNode(sources) {
    const max = sources.reduce(function (value, source) {
      return Math.max(value, Number(source.bitrate) || 0);
    }, 0);

    const items = sources.map(function (source) {
      const bitrate = Number(source.bitrate) || 0;
      return el("li", { class: "share-source" },
        el("span", { class: "share-source__url", text: source.url }),
        el("span", {
          class: "share-source__bitrate" + (bitrate && bitrate === max ? " is-best" : ""),
          text: utils.formatBitrate(bitrate),
        })
      );
    });

    return el("ul", { class: "share-preview__list" }, items);
  }

  function renderStationPreview(station) {
    return [
      el("p", { class: "share-preview__name", text: station.emoji + " " + station.name }),
      el("p", { class: "share-preview__meta", text: station.genre }),
      sourceListNode(station.sources),
    ];
  }

  function renderGroupPreview(payload) {
    const stations = payload.stations;
    const count = stations.length;

    const items = stations.map(function (station) {
      const max = station.sources.reduce(function (value, source) {
        return Math.max(value, Number(source.bitrate) || 0);
      }, 0);
      return el("li", { class: "share-station" },
        el("span", { class: "share-station__name", text: station.emoji + " " + station.name }),
        el("span", { class: "share-station__bitrate", text: utils.formatBitrate(max) })
      );
    });

    return [
      el("p", { class: "share-preview__name", text: "Группа «" + payload.group.name + "»" }),
      el("p", {
        class: "share-preview__meta",
        text: count + " " + utils.pluralRu(count, "station"),
      }),
      el("ul", { class: "share-preview__list" }, items),
    ];
  }

  /**
   * Картинка для предпросмотра: у пресета берём лёгкое превью 960 px, а не
   * `url` 3840 — иначе модалка качала бы несколько мегабайт ради миниатюры.
   * Своя ссылка показывается как есть.
   */
  function previewImageSource(background) {
    const url = background && background.url ? String(background.url) : "";
    if (!url || !MR.store || typeof MR.store.listBackgrounds !== "function") return url;
    const preset = MR.store.listBackgrounds().find(function (item) {
      return item.url === url;
    });
    return (preset && (preset.thumb || preset.tile)) || url;
  }

  function renderBackgroundPreview(background) {
    let host = "";
    try {
      host = new URL(background.url).host;
    } catch (error) {
      host = "";
    }

    const meta = [host, background.credit].filter(Boolean).join(" · ");
    const swatches = ["accent", "accent2", "accent3"]
      .map(function (key) { return background[key]; })
      .filter(Boolean)
      .map(function (color) {
        return el("span", { class: "share-swatch", style: { backgroundColor: color } });
      });

    return [
      el("img", {
        class: "share-preview__image",
        src: previewImageSource(background),
        alt: background.name,
        loading: "lazy",
        decoding: "async",
      }),
      el("p", { class: "share-preview__name", text: background.name }),
      meta ? el("p", { class: "share-preview__meta", text: meta }) : null,
      swatches.length ? el("p", { class: "share-preview__swatches" }, swatches) : null,
    ];
  }

  function renderPreview(payload) {
    if (!preview) return;
    preview.innerHTML = "";

    let nodes;
    if (payload.type === "group") {
      nodes = renderGroupPreview(payload);
    } else if (payload.type === "background") {
      nodes = renderBackgroundPreview(payload.background);
    } else {
      nodes = renderStationPreview(payload.station);
    }

    nodes.forEach(function (node) {
      if (node) preview.appendChild(node);
    });
  }

  function openModal(options) {
    if (!modal) return;
    const opts = options || {};
    MR.modal.open(modal, {
      initialFocus: opts.initialFocus,
      onClose: function () {
        hideQr();
        // Входящая ссылка не должна импортироваться повторно при перезагрузке.
        if (mode === "import") clearLocation();
        currentPayload = null;
      },
    });
  }

  /* ------------------------------------------------------------------------
     QR-код ссылки (services/qr.js, Model 2, версии 1–40, уровень L)
     ------------------------------------------------------------------------ */

  /** Рисует матрицу QR на квадратный canvas с рамкой «тихой зоны». */
  function drawQr(text) {
    if (!qrCanvas || !MR.qr) return;
    const matrix = MR.qr.encode(text);
    if (!matrix.ok) {
      MR.toast.warning(
        "Слишком длинная ссылка для QR (лимит ~3 КБ). Скопируйте её вручную."
      );
      return;
    }

    const modules = matrix.modules;
    // Большие версии плотнее: масштаб подбирается так, чтобы канвас
    // оставался ~232×232 px с целым числом пикселей на модуль (иначе
    // билинейное сглаживание размывает модули и сканеры с трудом читают).
    const scale = Math.max(2, Math.min(8, Math.floor(240 / (matrix.size + 8))));
    const quietZone = 4;
    const side = (matrix.size + quietZone * 2) * scale;

    qrCanvas.width = side;
    qrCanvas.height = side;
    qrCanvas.hidden = false;

    const context = qrCanvas.getContext("2d");
    if (!context) return;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, side, side);
    context.fillStyle = "#111111";
    for (let row = 0; row < matrix.size; row += 1) {
      for (let col = 0; col < matrix.size; col += 1) {
        if (modules[row][col]) {
          context.fillRect(
            (quietZone + col) * scale,
            (quietZone + row) * scale,
            scale,
            scale
          );
        }
      }
    }
  }

  function hideQr() {
    if (qrCanvas) {
      qrCanvas.hidden = true;
      qrCanvas.width = 0;
      qrCanvas.height = 0;
    }
  }

  function handleQr() {
    if (!linkInput || !linkInput.value) return;
    drawQr(linkInput.value);
  }

  function openLinkModal(payload) {
    if (!modal) return;

    const check = validate(payload);
    if (!check.ok) {
      MR.toast.error(check.error || "Не удалось создать ссылку.");
      return;
    }

    let link;
    try {
      link = buildLink(check.payload);
    } catch (error) {
      MR.toast.error("Не удалось создать ссылку.");
      return;
    }

    const data = check.payload;
    const isGroup = data.type === "group";
    const isBackground = data.type === "background";
    const name = isGroup
      ? data.group.name
      : isBackground ? data.background.name : data.station.name;
    const tooLong = link.length > MAX_PAYLOAD_LENGTH;

    mode = "link";
    currentPayload = null;
    hideQr();

    title.textContent = isBackground
      ? "Ссылка на фон"
      : isGroup ? "Ссылка на группу" : "Ссылка на станцию";
    subtitle.textContent = isBackground
      ? "Фон «" + name + "»"
      : isGroup ? "Группа «" + name + "»" : "Станция «" + name + "»";
    renderPreview(data);

    if (linkInput) linkInput.value = link;
    if (linkRow) linkRow.hidden = false;
    if (copyButton) copyButton.hidden = false;
    if (qrButton) qrButton.hidden = false;
    if (addButton) addButton.hidden = true;
    if (cancelButton) cancelButton.textContent = "Закрыть";

    if (warning) {
      warning.hidden = !tooLong;
      warning.textContent = tooLong
        ? "Ссылка получилась очень длинной — некоторые мессенджеры могут её обрезать. " +
          "Попробуйте передать данные по частям."
        : "";
    }

    if (hint) {
      if (isBackground) {
        hint.textContent = "Отправьте ссылку — получатель сможет включить этот фон.";
      } else if (isGroup) {
        hint.textContent = "Отправьте ссылку — получатель сможет добавить группу.";
      } else {
        hint.textContent = "Отправьте ссылку — получатель сможет добавить станцию.";
      }
    }

    openModal({ initialFocus: linkInput });
  }

  function openImportModal(payload) {
    if (!modal) return;

    const isGroup = payload.type === "group";
    const isBackground = payload.type === "background";
    const name = isGroup
      ? payload.group.name
      : isBackground ? payload.background.name : payload.station.name;

    // Предложение слияния: совпавшая станция с новыми источниками.
    const mergeOffer = isGroup ? findMergeSources(payload) : null;

    mode = "import";
    currentPayload = payload;
    hideQr();

    title.textContent = isBackground
      ? "Вам передали фон"
      : isGroup ? "Вам передали группу" : "Вам передали станцию";
    subtitle.textContent = isBackground
      ? "Фон «" + name + "»"
      : isGroup ? "Группа «" + name + "»" : "Станция «" + name + "»";
    renderPreview(payload);

    if (linkRow) linkRow.hidden = true;
    if (linkInput) linkInput.value = "";
    if (copyButton) copyButton.hidden = true;
    if (qrButton) qrButton.hidden = true;
    if (addButton) addButton.hidden = false;
    if (cancelButton) cancelButton.textContent = "Отмена";
    if (warning) {
      warning.hidden = true;
      warning.textContent = "";
    }
    if (hint) {
      if (isBackground) {
        hint.textContent = "Фон добавится в коллекцию и включится после нажатия «Добавить». " +
          "Ссылка на изображение остаётся в интернете.";
      } else if (mergeOffer) {
        hint.textContent = "Данные добавляются только после нажатия «Добавить». " +
          "Станция «" + mergeOffer.existing.name + "» уже есть — из ссылки можно добавить " +
          mergeOffer.newCount + " " + utils.pluralRu(mergeOffer.newCount, "source") +
          " (кнопка станет «Добавить источники»). Существующие станции не дублируются.";
      } else {
        hint.textContent = "Данные добавляются только после нажатия «Добавить». " +
          "Существующие станции не дублируются.";
      }
    }

    openModal({ initialFocus: addButton });
  }

  function handleAdd() {
    if (!currentPayload) return;

    const result = apply(currentPayload);

    if (!result.ok) {
      if (result.duplicate && result.mergeable) {
        // «Добавить источники»: слияние в существующую станцию.
        const merged = mergeStationSources(result.existingId, currentPayload.station);
        if (!merged.ok) {
          MR.toast.error(merged.error || "Не удалось добавить источники.");
          return;
        }
        if (!merged.added) {
          MR.toast.info("Новых источников для этой станции нет.", { timeout: 3200 });
          MR.modal.close(modal);
          return;
        }
        const droppedNote = merged.dropped
          ? " (лишние отброшены: " + merged.dropped + ")"
          : "";
        MR.toast.success(
          "Источники добавлены к станции «" + merged.station.name + "» — " +
            merged.added + " " + utils.pluralRu(merged.added, "source") + droppedNote + ".",
          { timeout: 3600 }
        );
        MR.modal.close(modal);
        return;
      }
      if (result.duplicate) {
        MR.toast.info(result.error || "Это уже есть в списке.", { timeout: 3400 });
        MR.modal.close(modal);
        return;
      }
      MR.toast.error(result.error || "Не удалось добавить данные из ссылки.");
      return;
    }

    MR.toast.success(result.message || "Добавлено.", { timeout: 3200 });
    MR.modal.close(modal);
  }

  function handleCopy() {
    const value = linkInput ? linkInput.value : "";
    copy(value).then(function (ok) {
      if (ok) {
        MR.toast.success("Ссылка скопирована");
      } else {
        MR.toast.error("Не удалось скопировать. Выделите ссылку и скопируйте вручную.");
      }
    });
  }

  /**
   * Esc закрывает только окно ссылки: иначе вместе с ним закрылась бы
   * форма станции/группы, из которой окно открыли.
   */
  function handleKeydown(event) {
    if (event.key !== "Escape" || !modal || modal.hidden) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    MR.modal.close(modal, { reason: "escape" });
  }

  /** Разбирает адресную строку и показывает предпросмотр. @returns {boolean} */
  function processLocation() {
    const parsed = parseLocation();
    if (!parsed.ok) {
      if (hasLocationLink() && MR.toast && typeof MR.toast.error === "function") {
        const message = parsed.error && parsed.error !== "В ссылке нет данных для импорта"
          ? parsed.error
          : "Ссылка пуста или повреждена.";
        MR.toast.error(message);
      }
      return false;
    }
    openImportModal(parsed.payload);
    return true;
  }

  function shareStation(stationId) {
    const station = MR.store.findStation(stationId);
    if (!station) {
      MR.toast.error("Станция не найдена.");
      return;
    }
    openLinkModal(payloadFromStation(station));
  }

  function shareGroup(groupId) {
    const group = MR.store.getGroup(groupId);
    if (!group) {
      MR.toast.error("Группа не найдена.");
      return;
    }
    if (!group.stationIds.length) {
      MR.toast.warning("В группе нет станций — ссылку создать не из чего.");
      return;
    }
    openLinkModal(payloadFromGroup(group));
  }

  function shareBackground(backgroundId) {
    const background = MR.store.findBackground(backgroundId);
    if (!background) {
      MR.toast.error("Фон не найден.");
      return;
    }
    openLinkModal(payloadFromBackground(background));
  }

  function init() {
    const dom = MR.dom;
    if (!dom) return;

    modal = dom.$("#modal-share");
    if (!modal) return;

    title = dom.$("#share-title");
    subtitle = dom.$("#share-subtitle");
    preview = dom.$("#share-preview");
    warning = dom.$("#share-warning");
    linkRow = dom.$("#share-link-row");
    linkInput = dom.$("#share-link");
    hint = dom.$("#share-hint");
    copyButton = dom.$("#share-copy");
    addButton = dom.$("#share-add");
    cancelButton = dom.$("#share-cancel");
    qrButton = dom.$("#share-qr");
    qrCanvas = dom.$("#share-qr-canvas");

    MR.commands.registerMany({
      "station:share": function (payload) {
        const stationId = payload && payload.dataset ? payload.dataset.stationId : "";
        shareStation(stationId);
      },
      "group:share": function (payload) {
        const groupId = payload && payload.dataset ? payload.dataset.groupId : "";
        shareGroup(groupId);
      },
      "background:share": function (payload) {
        const backgroundId = payload && payload.dataset ? payload.dataset.backgroundId : "";
        shareBackground(backgroundId);
      },
    });

    if (copyButton) copyButton.addEventListener("click", handleCopy);
    if (addButton) addButton.addEventListener("click", handleAdd);
    if (qrButton) qrButton.addEventListener("click", handleQr);

    document.addEventListener("keydown", handleKeydown, true);
  }

  MR.share = {
    // Чистые функции — используются тестами без DOM.
    encode: encode,
    decode: decode,
    validate: validate,
    parsePayload: parsePayload,

    buildLink: buildLink,
    buildStationLink: buildStationLink,
    buildGroupLink: buildGroupLink,
    buildBackgroundLink: buildBackgroundLink,

    parseLocation: parseLocation,
    apply: apply,
    mergeStationSources: mergeStationSources,
    findMergeSources: findMergeSources,
    clearLocation: clearLocation,
    copy: copy,

    // Интерфейс.
    init: init,
    processLocation: processLocation,
    openStationLink: function (stationId) { shareStation(stationId); },
    openGroupLink: function (groupId) { shareGroup(groupId); },
    openBackgroundLink: function (backgroundId) { shareBackground(backgroundId); },
    get isOpen() { return Boolean(modal) && !modal.hidden; },
    MAX_PAYLOAD_LENGTH: MAX_PAYLOAD_LENGTH,
  };
})(window);
