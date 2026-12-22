/**
 * core/utils.js — небольшие чистые функции без побочных эффектов.
 * Загружается первым и не зависит от других модулей.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  const TRANSLIT = {
    а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh",
    з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o",
    п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "c",
    ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu",
    я: "ya", і: "i", ї: "yi", є: "ye", ґ: "g",
  };

  const PLURALS = {
    station: ["станция", "станции", "станций"],
    // Родительный падеж после «из»: «1 из 1 станции», «3 из 8 станций».
    stationGen: ["станции", "станций", "станций"],
    group: ["группа", "группы", "групп"],
    source: ["источник", "источника", "источников"],
    check: ["проверка", "проверки", "проверок"],
    record: ["запись", "записи", "записей"],
    second: ["секунда", "секунды", "секунд"],
  };

  /** Первый элемент по селектору. */
  function qs(selector, root) {
    return (root || document).querySelector(selector);
  }

  /** Все элементы по селектору в виде массива. */
  function qsa(selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector));
  }

  /**
   * Создаёт DOM-элемент без innerHTML (защита от XSS).
   * el('button', { class: 'btn', text: 'Ок', onClick: fn }, 'доп. текст', childNode)
   */
  function el(tag, props) {
    const node = document.createElement(tag);
    const options = props || {};

    Object.keys(options).forEach(function (key) {
      const value = options[key];
      if (value === undefined || value === null || value === false) return;

      if (key === "class" || key === "className") {
        node.className = value;
      } else if (key === "text") {
        node.textContent = value;
      } else if (key === "dataset") {
        Object.assign(node.dataset, value);
      } else if (key === "style" && typeof value === "object") {
        Object.assign(node.style, value);
      } else if (key === "attrs") {
        Object.keys(value).forEach(function (attr) {
          node.setAttribute(attr, String(value[attr]));
        });
      } else if (key.slice(0, 2) === "on" && typeof value === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key in node) {
        node[key] = value;
      } else {
        node.setAttribute(key, String(value));
      }
    });

    append(node, Array.prototype.slice.call(arguments, 2));
    return node;
  }

  /** Добавляет детей в узел, разворачивая массивы и пропуская пустые значения. */
  function append(node, children) {
    const list = Array.isArray(children) ? children : [children];
    list.forEach(function (child) {
      if (child === undefined || child === null || child === false) return;
      if (Array.isArray(child)) {
        append(node, child);
      } else if (child instanceof global.Node) {
        node.appendChild(child);
      } else {
        node.appendChild(document.createTextNode(String(child)));
      }
    });
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function uid(prefix) {
    const random =
      global.crypto && typeof global.crypto.randomUUID === "function"
        ? global.crypto.randomUUID().replace(/-/g, "").slice(0, 10)
        : Math.random().toString(36).slice(2, 12);
    return (prefix ? prefix + "-" : "") + random;
  }

  /** Транслитерирует название в безопасный id: «Наше Радио» → «nashe-radio». */
  function slugify(text) {
    const source = String(text || "").toLowerCase();
    let result = "";
    for (let i = 0; i < source.length; i += 1) {
      const char = source[i];
      result += Object.prototype.hasOwnProperty.call(TRANSLIT, char) ? TRANSLIT[char] : char;
    }
    result = result
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    return result || "station";
  }

  /** Проверяет, что строка — абсолютный http(s)-URL. */
  function isHttpUrl(value) {
    if (typeof value !== "string" || !value.trim()) return false;
    try {
      const url = new URL(value.trim());
      return url.protocol === "http:" || url.protocol === "https:";
    } catch (error) {
      return false;
    }
  }

  /** Разбирает список URL из строки: перевод строки, запятая, точка с запятой. */
  function parseUrlList(text) {
    const seen = Object.create(null);
    return String(text || "")
      .split(/[\s,;]+/)
      .map(function (item) { return item.trim(); })
      .filter(function (item) {
        if (!item || seen[item]) return false;
        seen[item] = true;
        return true;
      });
  }

  /** Приводит битрейт к целому кбит/с: «320 kbps» → 320, пусто/мусор → 0. */
  function normalizeBitrate(value) {
    if (typeof value === "number") {
      return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
    }
    const match = String(value === undefined || value === null ? "" : value).match(/\d+/);
    const parsed = match ? parseInt(match[0], 10) : 0;
    return parsed > 0 ? parsed : 0;
  }

  /** Битрейт для интерфейса: 320 → «320 kbps», 0 → «— kbps». */
  function formatBitrate(bitrate) {
    const value = normalizeBitrate(bitrate);
    return value ? value + " kbps" : "— kbps";
  }

  /** Форма числа: kind — ключ PLURALS (kind + "Gen" — родительный падеж после «из»). */
  function pluralRu(count, kind) {
    const forms = PLURALS[kind] || PLURALS.station;
    const n = Math.abs(Number(count) || 0);
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return forms[0];
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
    return forms[2];
  }

  /** Миллисекунды → «01:23:45». */
  function formatDuration(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return [h, m, s].map(function (part) {
      return String(part).padStart(2, "0");
    }).join(":");
  }

  /** Относительное время: «только что», «5 мин назад», «2 ч назад». */
  function formatRelative(timestamp, now) {
    if (!timestamp) return "—";
    const diff = Math.max(0, (now || Date.now()) - timestamp);
    if (diff < 45 * 1000) return "только что";
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return "меньше минуты назад";
    if (minutes < 60) return minutes + " мин назад";
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + " ч назад";
    return new Date(timestamp).toLocaleDateString("ru-RU", {
      day: "numeric",
      month: "short",
    });
  }

  function formatBytes(bytes) {
    if (!bytes) return "0 Б";
    if (bytes < 1024) return bytes + " Б";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " КБ";
    return (bytes / (1024 * 1024)).toFixed(2) + " МБ";
  }

  function debounce(fn, wait) {
    let timer = null;
    return function debounced() {
      const args = arguments;
      const context = this;
      clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        fn.apply(context, args);
      }, wait);
    };
  }

  function prefersReducedMotion() {
    return Boolean(
      global.matchMedia && global.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  /**
   * Общий текстовый нормализатор поиска (F13): нижний регистр, ё → е,
   * буква «ё» в запросе и названиях считается буквой «е». Названия станций
   * не меняются — нормализация только для сопоставления.
   */
  function normalizeSearchText(value) {
    return String(value == null ? "" : value)
      .toLowerCase()
      .replace(/ё/g, "е")
      .replace(/Ё/g, "е");
  }

  /**
   * Разбирает запрос на слова: разделители — любые пробельные символы
   * (в том числе двойные пробелы), пустые токены отбрасываются.
   */
  function parseSearchQuery(query) {
    return normalizeSearchText(query)
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  }

  /**
   * Общий хелпер «все слова запроса встречаются в тексте» (F13).
   * Используется в getVisibleStations (поиск по коллекции) и в командной
   * палитре (filterItems), чтобы поведение совпадало.
   */
  function matchSearchQuery(haystackParts, query) {
    const terms = Array.isArray(query) ? query : parseSearchQuery(query);
    if (!terms.length) return true;
    const haystack = normalizeSearchText(
      (Array.isArray(haystackParts) ? haystackParts : [haystackParts])
        .filter(Boolean)
        .join(" ")
    );
    return terms.every(function (term) { return haystack.indexOf(term) !== -1; });
  }

  /* ------------------------------------------------------------------------
     Цвет: производная «акцентная поверхность» (№2, «Пульт»)
     ------------------------------------------------------------------------ */

  /**
   * Диапазоны алгоритма насыщения (№2): акцент приводится к цвету нижних
   * панелей «Пульта» — приятно насыщенному, но не режущему глаза.
   */
  const ACCENT_SURFACE_SPEC = {
    satMin: 0.35,           // нижняя граница насыщенности
    satMax: 0.7,            // верхняя граница насыщенности
    satBoost: 2.1,          // множитель: мутный акцент «оживляется»
    darkL: [0.16, 0.24],    // светлота поверхности в тёмной теме
    lightL: [0.88, 0.93],   // светлота поверхности в светлой теме
    inkDark: "#1c1a15",     // чернила на светлой поверхности
    inkLight: "#f4f1ea",    // чернила на тёмной поверхности
  };

  /** #rgb/#rrggbb → {r,g,b}; мусор → null. */
  function hexToRgbParts(value) {
    if (typeof value !== "string") return null;
    let hex = value.trim().replace(/^#/, "");
    if (hex.length === 3) {
      hex = hex.charAt(0) + hex.charAt(0) +
        hex.charAt(1) + hex.charAt(1) +
        hex.charAt(2) + hex.charAt(2);
    }
    if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }

  function rgbToHexParts(rgb) {
    const parts = [rgb.r, rgb.g, rgb.b].map(function (channel) {
      const part = clamp(Math.round(channel), 0, 255).toString(16);
      return part.length === 1 ? "0" + part : part;
    });
    return "#" + parts.join("");
  }

  /** @returns {{h: number, s: number, l: number}} h — 0..360, s/l — 0..1 */
  function rgbToHslParts(rgb) {
    const r = clamp(rgb.r, 0, 255) / 255;
    const g = clamp(rgb.g, 0, 255) / 255;
    const b = clamp(rgb.b, 0, 255) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const l = (max + min) / 2;
    if (delta < 0.00001) return { h: 0, s: 0, l: l };
    const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    let h;
    if (max === r) h = (g - b) / delta + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    return { h: (h * 60 + 360) % 360, s: s, l: l };
  }

  function hueToRgbParts(p, q, t) {
    let value = t;
    if (value < 0) value += 1;
    if (value > 1) value -= 1;
    if (value < 1 / 6) return p + (q - p) * 6 * value;
    if (value < 1 / 2) return q;
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
    return p;
  }

  function hslToRgbParts(hsl) {
    const h = ((hsl.h % 360) + 360) % 360 / 360;
    const s = clamp(hsl.s, 0, 1);
    const l = clamp(hsl.l, 0, 1);
    if (s === 0) {
      const value = Math.round(l * 255);
      return { r: value, g: value, b: value };
    }
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return {
      r: Math.round(hueToRgbParts(p, q, h + 1 / 3) * 255),
      g: Math.round(hueToRgbParts(p, q, h) * 255),
      b: Math.round(hueToRgbParts(p, q, h - 1 / 3) * 255),
    };
  }

  function channelLuminanceParts(value) {
    const c = clamp(value, 0, 255) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  /** Относительная яркость WCAG (0..1). */
  function relativeLuminance(rgb) {
    return 0.2126 * channelLuminanceParts(rgb.r) +
      0.7152 * channelLuminanceParts(rgb.g) +
      0.0722 * channelLuminanceParts(rgb.b);
  }

  /**
   * Производная «акцентная поверхность» нижних панелей «Пульта» (№2):
   * hex → HSL, насыщенность поднимается множителем и клампится в
   * 0.35–0.7, светлота — в 0.16–0.24 (тёмная тема) или 0.88–0.93
   * (светлая); к поверхности подбираются контрастные чернила. Офлайн,
   * без внешних API; тот же алгоритм для палитр «Тёплый/Графит/Зелёный»
   * и «Из фона» (wallpaper-акцент).
   * @param {string} hex цвет акцента (#rgb или #rrggbb)
   * @param {{light?: boolean}} options light — фактическая светлая тема
   * @returns {{hex: string, ink: string}|null} null — цвет не разобран
   */
  function deriveAccentSurface(hex, options) {
    const rgb = hexToRgbParts(hex);
    if (!rgb) return null;

    const light = Boolean(options && options.light);
    const hsl = rgbToHslParts(rgb);
    const saturation = clamp(
      hsl.s * ACCENT_SURFACE_SPEC.satBoost,
      ACCENT_SURFACE_SPEC.satMin,
      ACCENT_SURFACE_SPEC.satMax
    );
    const range = light ? ACCENT_SURFACE_SPEC.lightL : ACCENT_SURFACE_SPEC.darkL;
    const lightness = clamp(hsl.l, range[0], range[1]);

    const surface = hslToRgbParts({ h: hsl.h, s: saturation, l: lightness });
    const ink = relativeLuminance(surface) > 0.4
      ? ACCENT_SURFACE_SPEC.inkDark
      : ACCENT_SURFACE_SPEC.inkLight;
    return { hex: rgbToHexParts(surface), ink: ink };
  }

  MR.utils = {
    qs: qs,
    qsa: qsa,
    el: el,
    append: append,
    clamp: clamp,
    uid: uid,
    slugify: slugify,
    isHttpUrl: isHttpUrl,
    parseUrlList: parseUrlList,
    pluralRu: pluralRu,
    formatDuration: formatDuration,
    formatRelative: formatRelative,
    formatBytes: formatBytes,
    normalizeBitrate: normalizeBitrate,
    formatBitrate: formatBitrate,
    debounce: debounce,
    prefersReducedMotion: prefersReducedMotion,
    normalizeSearchText: normalizeSearchText,
    parseSearchQuery: parseSearchQuery,
    matchSearchQuery: matchSearchQuery,
    hexToRgb: hexToRgbParts,
    rgbToHex: rgbToHexParts,
    rgbToHsl: rgbToHslParts,
    hslToRgb: hslToRgbParts,
    relativeLuminance: relativeLuminance,
    deriveAccentSurface: deriveAccentSurface,
    ACCENT_SURFACE_SPEC: ACCENT_SURFACE_SPEC,
  };
})(window);
