/**
 * ui/wallpaper.js — обои (фоновое изображение) и акцентные цвета интерфейса.
 *
 * Слой `#bg-wallpaper` лежит под canvas визуализации (z-index: 0) и содержит
 * ровно один <img>. Выбранный фон хранится в `ui.wallpaper`, описание берётся
 * из каталога `store.findBackground(id)`. Если в описании есть `accent`/
 * `accent2`/`accent3`/`ink` — они применяются сразу; иначе палитра извлекается
 * из лёгкого превью изображения (`extractPalette`) на offscreen-canvas. Для внешних
 * обоев нужен CORS: если canvas «испорчен», акценты возвращаются к теме и в
 * консоли появляется предупреждение — интерфейс при этом не ломается.
 *
 * Загрузка в два этапа: сначала лёгкое превью 960 px (`thumb`) — фон
 * появляется почти сразу, — затем на уже показанный <img> ставится `srcset`
 * (960/1280/1920/3840), и браузер сам выбирает вариант по ширине окна и DPR.
 * Старое изображение остаётся на экране, пока новое не декодируется, поэтому
 * подмена не даёт вспышки. На медленной сети (saveData, 2g/3g) крупный
 * вариант не запрашивается — остаётся превью. Палитра акцентов тоже берётся
 * из превью (`thumb` или `currentSrc`): 3840 px ради 32×32-сэмплов не качаем.
 * Там же считается тон кадра (`data-bg-tone` на <html>): светлая тема
 * «Карточек» с выключенным засветлением поднимает по нему контраст панелей.
 *
 * Своего rAF и постоянных таймеров нет: единственный таймер — страж загрузки
 * изображения на 8 с. В минималистичном режиме фон скрыт CSS, а загрузка и
 * извлечение палитры не запускаются (экономия сети и CPU).
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const store = MR.store;

  const LAYER_ID = "bg-wallpaper";
  const IMAGE_CLASS = "bg-wallpaper__img";

  /* Свои inline-переменные: при выключении фона их надо снять, чтобы тема
     вернула значения из base.css. */
  const ACCENT_VARS = [
    "--accent",
    "--accent-2",
    "--accent-3",
    "--accent-ink",
    "--accent-soft",
    "--accent-softer",
    "--glow-accent",
    "--wallpaper-accent",
  ];

  const SAMPLE_SIZE = 32;          // offscreen-canvas для разбора картинки
  const SECTOR_COUNT = 12;         // секторов тона по 30°
  const PALETTE_TIMEOUT = 8000;    // мс на загрузку изображения
  const TONE_LIGHT_THRESHOLD = 0.4; // средняя яркость фона: >= — светлый
  const BG_TONES = ["dark", "light", "unknown"];

  /* Локальные контрастные акценты панелей «Карточек» для light+off.
     Худшая эффективная подложка — самый тёмный стоп панели из cards.css
     (rgba(240, 246, 253, 0.92)) поверх чистого чёрного; для обычного текста
     и ссылок нужно >= 4.5:1. H/S сохраняются, L понижается до первого
     прохождения; S не даём упасть ниже 0.35, чтобы оттенок не выцвел. */
  const CARDS_INK_VARS = [
    "--cards-ink-accent",
    "--cards-ink-accent-2",
    "--cards-ink-accent-3",
    "--cards-ink-accent-ink",
  ];
  const CARDS_INK_MIN_CONTRAST = 4.5;
  const CARDS_INK_MIN_SATURATION = 0.35;
  const CARDS_WORST_PANEL = {
    r: 240 * 0.92,
    g: 246 * 0.92,
    b: 253 * 0.92,
  };
  const THEME_LIGHT_ACCENTS = ["#0b78a8", "#6d4fd8", "#0e93a6"]; // base.css light

  const DARK_PANEL = { r: 16, g: 26, b: 44 };   // #101a2c — панель тёмной темы
  const INK_DARK = { r: 4, g: 18, b: 31 };      // #04121f
  const INK_LIGHT = { r: 255, g: 255, b: 255 };
  const WHITE = { r: 255, g: 255, b: 255 };

  const MIN_PANEL_CONTRAST = 3;     // акцент на панели (WCAG для крупных элементов)
  const MIN_INK_CONTRAST = 4.5;     // текст на акценте
  const LIGHT_ACCENT_MAX_LIGHTNESS = 0.42;

  let layer = null;
  let image = null;
  let offUi = null;
  let appliedId = "";               // id фона, уже разобранного модулем
  let appliedPalette = null;        // фактически записанные hex-акценты
  let failedUrl = "";               // адрес, на котором сработал onerror
  let paletteToken = 0;             // защита от гонки асинхронного извлечения
  let loadedId = "";                // id фона, для которого начата загрузка
  let loadedStage = "none";         // none | thumb (превью) | full (srcset)
  let fullFailedId = "";            // фон, у которого крупный вариант не пришёл

  /* Кеш разбора картинки: адрес сэмпла → Promise<{palette, tone}|null>.
     Ошибки кешируются как null, чтобы не грузить битую картинку повторно на
     каждое событие `ui`. Ключ — thumb (превью 960 px): повторное применение
     того же фона не должно повторно грузить картинку ради палитры/тона. */
  const analysisCache = new Map();

  /* ------------------------------------------------------------------------
     Цветовые преобразования
     ------------------------------------------------------------------------ */

  function clamp(value, min, max) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }

  function hexToRgb(value) {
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

  function rgbToHex(rgb) {
    const parts = [rgb.r, rgb.g, rgb.b].map(function (value) {
      const part = clamp(Math.round(value), 0, 255).toString(16);
      return part.length === 1 ? "0" + part : part;
    });
    return "#" + parts.join("");
  }

  /** @returns {{h: number, s: number, l: number}} h — 0..360, s/l — 0..1 */
  function rgbToHsl(rgb) {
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
    if (max === r) {
      h = (g - b) / delta + (g < b ? 6 : 0);
    } else if (max === g) {
      h = (b - r) / delta + 2;
    } else {
      h = (r - g) / delta + 4;
    }
    return { h: (h * 60 + 360) % 360, s: s, l: l };
  }

  function hueToRgb(p, q, t) {
    let value = t;
    if (value < 0) value += 1;
    if (value > 1) value -= 1;
    if (value < 1 / 6) return p + (q - p) * 6 * value;
    if (value < 1 / 2) return q;
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
    return p;
  }

  function hslToRgb(hsl) {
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
      r: Math.round(hueToRgb(p, q, h + 1 / 3) * 255),
      g: Math.round(hueToRgb(p, q, h) * 255),
      b: Math.round(hueToRgb(p, q, h - 1 / 3) * 255),
    };
  }

  function shiftHue(hsl, delta) {
    return hslToRgb({ h: hsl.h + delta, s: hsl.s, l: hsl.l });
  }

  function channelLuminance(value) {
    const c = clamp(value, 0, 255) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function luminance(rgb) {
    return 0.2126 * channelLuminance(rgb.r) +
      0.7152 * channelLuminance(rgb.g) +
      0.0722 * channelLuminance(rgb.b);
  }

  /** Относительная яркость WCAG: общая формула из MR.utils, локальный fallback. */
  function relativeLuminance(rgb) {
    if (MR.utils && typeof MR.utils.relativeLuminance === "function") {
      return MR.utils.relativeLuminance(rgb);
    }
    return luminance(rgb);
  }

  /** Контраст по WCAG 2.x: 1..21. */
  function contrastRatio(a, b) {
    const first = luminance(a);
    const second = luminance(b);
    const light = Math.max(first, second);
    const dark = Math.min(first, second);
    return (light + 0.05) / (dark + 0.05);
  }

  /** Поднимает/опускает светлоту, пока контраст с фоном не станет >= min. */
  function ensureContrast(rgb, background, min) {
    if (contrastRatio(rgb, background) >= min) return rgb;

    const hsl = rgbToHsl(rgb);
    // На тёмной поверхности цвет высветляем, на светлой — затемняем.
    const step = luminance(background) > 0.4 ? -0.01 : 0.01;
    let lightness = hsl.l;

    for (let i = 0; i < 100; i += 1) {
      lightness += step;
      if (lightness <= 0.03 || lightness >= 0.97) break;
      const candidate = hslToRgb({ h: hsl.h, s: hsl.s, l: lightness });
      if (contrastRatio(candidate, background) >= min) return candidate;
    }
    return step > 0 ? { r: 255, g: 255, b: 255 } : { r: 0, g: 0, b: 0 };
  }

  /**
   * Светлая тема: акцент не должен «светиться» на белом (L <= 0.42), а `ink`
   * обязан читаться на самой плашке. Если в выбранной по каппингу светлоте
   * ни тёмный, ни белый ink не дают 4.5 — затемняем акцент ещё немного,
   * пока не начнёт читаться один из них.
   */
  function darkenForLightSurface(rgb) {
    const hsl = rgbToHsl(rgb);
    let lightness = Math.min(hsl.l, LIGHT_ACCENT_MAX_LIGHTNESS);
    let candidate = hslToRgb({ h: hsl.h, s: hsl.s, l: lightness });

    while (lightness > 0.1) {
      const readableOnWhite = contrastRatio(candidate, WHITE) >= MIN_PANEL_CONTRAST;
      const bestInk = Math.max(
        contrastRatio(candidate, INK_DARK),
        contrastRatio(candidate, INK_LIGHT)
      );
      if (readableOnWhite && bestInk >= MIN_INK_CONTRAST) break;

      lightness -= 0.01;
      candidate = hslToRgb({ h: hsl.h, s: hsl.s, l: lightness });
    }
    return candidate;
  }

  function readableAccent(rgb) {
    return isLightTheme()
      ? darkenForLightSurface(rgb)
      : ensureContrast(rgb, DARK_PANEL, MIN_PANEL_CONTRAST);
  }

  /**
   * Контрастный акцент для текста/ссылок внутри панелей «Карточек» при
   * light+off. Оттенок H и насыщенность S сохраняются (S клампится снизу),
   * светлота L понижается до первого значения с контрастом >= 4.5:1 к
   * худшей эффективной подложке панели (0.92 самого тёмного стопа поверх
   * чёрного). Возвращает RGB; null — цвет не разобран.
   */
  function inkAccentForCards(rgb) {
    if (!rgb) return null;
    const hsl = rgbToHsl(rgb);
    const saturation = clamp(hsl.s, CARDS_INK_MIN_SATURATION, 1);
    let lightness = hsl.l;
    let candidate = hslToRgb({ h: hsl.h, s: saturation, l: lightness });

    if (contrastRatio(candidate, CARDS_WORST_PANEL) >= CARDS_INK_MIN_CONTRAST) {
      return candidate;
    }

    // Шаг мелкий: нужно «первое» прохождение, а не максимальное затемнение.
    for (let i = 0; i < 200; i += 1) {
      lightness = Math.max(0, lightness - 0.005);
      candidate = hslToRgb({ h: hsl.h, s: saturation, l: lightness });
      if (contrastRatio(candidate, CARDS_WORST_PANEL) >= CARDS_INK_MIN_CONTRAST) {
        return candidate;
      }
      if (lightness === 0) break;
    }
    return { r: 0, g: 0, b: 0 };
  }

  /** Цвет текста на акцентной плашке: тёмный, если он читается, иначе белый. */
  function pickInkRgb(accentRgb) {
    const onDark = contrastRatio(accentRgb, INK_DARK);
    if (onDark >= MIN_INK_CONTRAST) return INK_DARK;

    const onLight = contrastRatio(accentRgb, INK_LIGHT);
    if (onLight >= MIN_INK_CONTRAST) return INK_LIGHT;

    return onDark >= onLight ? INK_DARK : INK_LIGHT;
  }

  function resolveInk(accentRgb, providedHex) {
    const provided = hexToRgb(providedHex);
    if (provided && contrastRatio(accentRgb, provided) >= MIN_INK_CONTRAST) {
      return provided;
    }
    return pickInkRgb(accentRgb);
  }

  /* ------------------------------------------------------------------------
     Палитра
     ------------------------------------------------------------------------ */

  /**
   * Собирает палитру из базового акцента и (необязательных) полей каталога.
   * Теме здесь ещё не подстраиваемся — это делает applyAccents().
   */
  function buildPalette(accentRgb, source) {
    const hsl = rgbToHsl(accentRgb);
    const bg = source || {};
    const second = hexToRgb(bg.accent2) || shiftHue(hsl, 38);
    const third = hexToRgb(bg.accent3) || shiftHue(hsl, -34);
    const ink = hexToRgb(bg.ink) || pickInkRgb(accentRgb);

    return {
      accent: rgbToHex(accentRgb),
      accent2: rgbToHex(second),
      accent3: rgbToHex(third),
      ink: rgbToHex(ink),
    };
  }

  /** Палитра, заданная в каталоге фонов. null — если акцента нет. */
  function paletteFromBackground(bg) {
    const accent = hexToRgb(bg.accent);
    if (!accent) return null;
    return buildPalette(accent, bg);
  }

  /**
   * Синхронный тон палитры (пока картинка не разобрана): средняя яркость
   * акцентов. Это не яркость кадра, а безопасное начальное значение — после
   * загрузки его уточняет toneFromImage(). Неизвестная палитра → "unknown":
   * CSS для unknown включает самый контрастный вариант панелей.
   */
  function toneFromPalette(palette) {
    if (!palette) return "unknown";
    const colors = [palette.accent, palette.accent2, palette.accent3]
      .map(hexToRgb)
      .filter(Boolean);
    if (!colors.length) return "unknown";
    const average = colors.reduce(function (sum, rgb) {
      return sum + relativeLuminance(rgb);
    }, 0) / colors.length;
    return average >= TONE_LIGHT_THRESHOLD ? "light" : "dark";
  }

  /**
   * Разбор изображения: 32×32, пиксели с насыщенностью > 0.25 и светлотой
   * 0.15–0.9, 12 секторов тона, самый «весомый» сектор (вес — насыщенность,
   * с поправкой на среднюю светлоту), усреднение, затем читаемость на тёмной
   * панели.
   */
  function paletteFromImage(img) {
    const canvas = document.createElement("canvas");
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;

    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;

    context.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);

    // На «испорченном» canvas (нет CORS) getImageData бросает SecurityError —
    // вызывающий код ловит это и возвращает null.
    const pixels = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;

    const buckets = [];
    for (let i = 0; i < SECTOR_COUNT; i += 1) {
      buckets.push({ weight: 0, count: 0, r: 0, g: 0, b: 0 });
    }

    const sectorSize = 360 / SECTOR_COUNT;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 128) continue;

      const rgb = { r: pixels[i], g: pixels[i + 1], b: pixels[i + 2] };
      const hsl = rgbToHsl(rgb);
      if (hsl.s < 0.25 || hsl.l < 0.15 || hsl.l > 0.9) continue;

      // Серые и почти чёрные/белые пиксели не должны перетягивать средний тон.
      const weight = hsl.s * (1 - Math.abs(hsl.l - 0.55) * 1.4);
      if (weight <= 0) continue;

      const index = Math.floor(hsl.h / sectorSize) % SECTOR_COUNT;
      const bucket = buckets[index];
      bucket.weight += weight;
      bucket.count += 1;
      bucket.r += rgb.r;
      bucket.g += rgb.g;
      bucket.b += rgb.b;
    }

    let best = null;
    buckets.forEach(function (bucket) {
      if (bucket.count === 0) return;
      if (!best || bucket.weight > best.weight) best = bucket;
    });
    if (!best) return null;

    const average = {
      r: best.r / best.count,
      g: best.g / best.count,
      b: best.b / best.count,
    };
    const hsl = rgbToHsl(average);

    // Доводим до «акцентного» вида: средний тон картинки часто блёклый.
    const vivid = hslToRgb({
      h: hsl.h,
      s: clamp(hsl.s, 0.45, 1),
      l: clamp(hsl.l, 0.52, 0.72),
    });

    // По контракту extractPalette приводит акцент к читаемости на тёмной панели;
    // для светлой темы applyAccents() затемнит его ещё раз.
    return buildPalette(ensureContrast(vivid, DARK_PANEL, MIN_PANEL_CONTRAST), null);
  }

  /**
   * Тон текущего фона по картинке: средняя относительная яркость пикселей
   * 32×32-сэмпла (WCAG). Canvas «испорчен» без CORS — getImageData бросает
   * SecurityError, вызывающий код превращает это в "unknown".
   * @returns {"dark"|"light"|"unknown"}
   */
  function toneFromImage(img) {
    const canvas = document.createElement("canvas");
    canvas.width = SAMPLE_SIZE;
    canvas.height = SAMPLE_SIZE;

    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return "unknown";

    context.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const pixels = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;

    let total = 0;
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 128) continue;
      total += relativeLuminance({ r: pixels[i], g: pixels[i + 1], b: pixels[i + 2] });
      count += 1;
    }
    if (!count) return "unknown";
    return total / count >= TONE_LIGHT_THRESHOLD ? "light" : "dark";
  }

  /**
   * Выбирает адрес картинки для разбора палитры. Приоритет — лёгкое превью:
   * 32×32-сэмплу всё равно, 960 там px или 3840, а трафик разница заметная.
   * `currentSrc` учитывается, только когда совпадает с thumb/url: после
   * смены фона <img> ещё показывает прошлую картинку, и сэмпл по нему
   * перекрасил бы новый фон в цвета старого.
   * @returns {string} непустой адрес или ""
   */
  function pickPaletteSource(source) {
    const info = source && typeof source === "object" ? source : {};
    const url = typeof info.url === "string" ? info.url.trim() : "";
    const thumb = typeof info.thumb === "string" ? info.thumb.trim() : "";
    if (!url && !thumb) return "";

    const current = typeof info.currentSrc === "string" ? info.currentSrc.trim() : "";
    const sampled = thumb || url;
    if (current && (current === thumb || current === url)) return current;

    return sampled;
  }

  /**
   * Асинхронный разбор изображения: палитра и тон одним сэмплом 32×32.
   * Аргумент — адрес сэмпла. Кешируется по адресу (включая null при ошибке),
   * поэтому палитра и тон не грузят картинку дважды.
   * @returns {Promise<{palette: object|null, tone: "dark"|"light"|"unknown"}|null>}
   */
  function analyzeSource(src) {
    if (!src) return Promise.resolve(null);
    if (analysisCache.has(src)) return analysisCache.get(src);

    const promise = new Promise(function (resolve) {
      let settled = false;
      let timer = 0;
      const img = new Image();

      function finish(result) {
        if (settled) return;
        settled = true;
        global.clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
        resolve(result);
      }

      timer = global.setTimeout(function () {
        finish(null);
      }, PALETTE_TIMEOUT);

      img.crossOrigin = "anonymous";
      img.decoding = "async";

      img.onload = function () {
        let result = null;
        try {
          result = {
            palette: paletteFromImage(img),
            tone: toneFromImage(img),
          };
        } catch (error) {
          console.warn("[MultiRadio] Палитра фона недоступна (CORS): " + src);
          result = null;
        }
        finish(result);
      };

      img.onerror = function () {
        finish(null);
      };

      img.src = src;
    });

    analysisCache.set(src, promise);
    return promise;
  }

  /**
   * Палитра по изображению. Аргумент — описание фона `{url, thumb,
   * currentSrc}` или адрес-строка (старый контракт, sample = url).
   * @returns {Promise<{accent: string, accent2: string, accent3: string, ink: string}|null>}
   */
  function extractPalette(source) {
    return analyzeSource(pickPaletteSource(source)).then(function (result) {
      return result ? result.palette : null;
    });
  }

  /** Тон фона по изображению для data-bg-tone. */
  function extractTone(source) {
    return analyzeSource(pickPaletteSource(source)).then(function (result) {
      return result && result.tone ? result.tone : "unknown";
    });
  }

  /**
   * Пишет локальные контрастные акценты панелей «Карточек» (light+off).
   * Порядок: accent, accent2, accent3. `--cards-ink-accent-ink` — читаемый
   * текст на новой акцентной плашке (белый/тёмный по контрасту).
   */
  function applyCardsInkAccents(accent, accent2, accent3) {
    const source = [accent, accent2, accent3];
    const inks = source.map(inkAccentForCards);
    if (!inks[0]) {
      clearCardsInkAccents();
      return;
    }

    const style = document.documentElement.style;
    inks.forEach(function (rgb, index) {
      if (!rgb) return;
      style.setProperty(CARDS_INK_VARS[index], rgbToHex(rgb));
    });
    style.setProperty("--cards-ink-accent-ink", rgbToHex(pickInkRgb(inks[0])));
  }

  /** Фолбэк CORS/unknown: тот же алгоритм от дефолтных акцентов светлой темы. */
  function applyFallbackCardsInkAccents() {
    const fallback = THEME_LIGHT_ACCENTS.map(hexToRgb);
    applyCardsInkAccents(fallback[0], fallback[1], fallback[2]);
  }

  function clearCardsInkAccents() {
    CARDS_INK_VARS.forEach(function (name) {
      document.documentElement.style.removeProperty(name);
    });
  }

  /** Записывает акценты в inline-переменные на <html>. */
  function applyAccents(palette) {
    const base = hexToRgb(palette.accent);
    if (!base) return;

    const accent = readableAccent(base);
    const hsl = rgbToHsl(accent);
    const second = hexToRgb(palette.accent2) || shiftHue(hsl, 38);
    const third = hexToRgb(palette.accent3) || shiftHue(hsl, -34);
    const accent2 = readableAccent(second);
    const accent3 = readableAccent(third);
    const ink = resolveInk(accent, palette.ink);

    const style = document.documentElement.style;
    const r = accent.r;
    const g = accent.g;
    const b = accent.b;

    style.setProperty("--accent", rgbToHex(accent));
    style.setProperty("--accent-2", rgbToHex(accent2));
    style.setProperty("--accent-3", rgbToHex(accent3));
    style.setProperty("--accent-ink", rgbToHex(ink));
    style.setProperty("--accent-soft", "rgba(" + r + ", " + g + ", " + b + ", 0.12)");
    style.setProperty("--accent-softer", "rgba(" + r + ", " + g + ", " + b + ", 0.07)");
    style.setProperty("--glow-accent", "0 0 32px rgba(" + r + ", " + g + ", " + b + ", 0.28)");
    // Отдельный канал палитры обоев: свотч «Из фона» в настройках «Пульта»
    // показывает именно палитру фона, а не текущий акцент (B14).
    style.setProperty("--wallpaper-accent", rgbToHex(accent));

    appliedPalette = {
      accent: rgbToHex(accent),
      accent2: rgbToHex(accent2),
      accent3: rgbToHex(accent3),
      ink: rgbToHex(ink),
    };

    // Локальные акценты «Карточек» для light+off: оттенок фона сохраняется,
    // но светлота доводится до контраста на почти белой подложке панели.
    applyCardsInkAccents(accent, accent2, accent3);
  }

  /** Сбрасывает inline-акценты: тема возвращает свои токены из base.css. */
  function clearAccents() {
    const root = document.documentElement;
    ACCENT_VARS.forEach(function (name) {
      root.style.removeProperty(name);
    });
    appliedPalette = null;
  }

  /* ------------------------------------------------------------------------
     Состояние и DOM
     ------------------------------------------------------------------------ */

  function readUi() {
    const state = store && store.state;
    return (state && state.ui) || {};
  }

  function readWallpaperId() {
    const id = readUi().wallpaper;
    return typeof id === "string" ? id.trim() : "";
  }

  /**
   * Фактическая светлая тема: при режиме `auto` учитывается решение
   * ui/theme.js (prefers-color-scheme), а не сам режим.
   */
  function isLightTheme() {
    const theme = readUi().theme;
    if (theme === "auto" && MR.themeUI && typeof MR.themeUI.effectiveTheme === "function") {
      return MR.themeUI.effectiveTheme() === "light";
    }
    return theme === "light";
  }

  function isPerfMode() {
    return Boolean(store && typeof store.isPerfModeActive === "function" &&
      store.isPerfModeActive());
  }

  /**
   * Засветление фона в светлой теме (`ui.bgLighten`). Атрибут на <html>
   * читает css/wallpaper.css: это настройка «Карточек» (CSS гейтит светлый
   * скрим по on/off), а «Пульт» в светлой теме светлеет всегда — без гейта
   * data-bg-lighten. Тёмная тема обеих компоновок — базовый тёмный скрим.
   * Ставится до ранних return: не зависит от выбранного фона и perfMode.
   */
  function applyLightenAttribute() {
    const enabled = readUi().bgLighten !== false;
    document.documentElement.dataset.bgLighten = enabled ? "on" : "off";
  }

  /**
   * Тон текущего фона для CSS: `data-bg-tone="dark|light|unknown"` на <html>.
   * В «Карточках» светлая тема с выключенным засветлением поднимает по нему
   * непрозрачность панелей и затемняет локальные чернила. `unknown` — штатный
   * безопасный вариант (CORS/ошибка разбора): CSS трактует его как худший
   * случай. Без выбранного фона атрибут снимается — панели не меняются.
   */
  function applyToneAttribute(tone) {
    const value = BG_TONES.indexOf(tone) !== -1 ? tone : "unknown";
    document.documentElement.dataset.bgTone = value;
  }

  function clearToneAttribute() {
    document.documentElement.removeAttribute("data-bg-tone");
  }

  function findBackground(id) {
    if (!id || !store || typeof store.findBackground !== "function") return null;
    return store.findBackground(id) || null;
  }

  function getLayer() {
    if (layer && layer.isConnected) return layer;
    layer = document.getElementById(LAYER_ID);
    return layer;
  }

  /**
   * Один <img> на слой: создаётся при первом обращении, дальше только src.
   * Обработчики — свойства onload/onerror: apply() зовёт ensureImage на каждое
   * событие `ui`, и addEventListener копил бы одинаковые подписки.
   */
  function ensureImage(node) {
    if (image && image.parentNode === node) return image;

    const existing = node.querySelector("." + IMAGE_CLASS);
    if (existing) {
      image = existing;
      image.alt = image.alt || "";
    } else {
      image = document.createElement("img");
      image.className = IMAGE_CLASS;
      image.alt = "";
      image.decoding = "async";
      image.setAttribute("aria-hidden", "true");
      node.appendChild(image);
    }

    image.onerror = handleImageError;
    image.onload = handleImageLoad;
    return image;
  }

  /**
   * Медленная сеть и экономия трафика: крупный вариант не запрашиваем,
   * остаётся превью 960 px. Само решение принимает только этот гейт —
   * `srcset` дальше выбирает ширину по DPR.
   */
  function allowsLargeImage() {
    const connection = global.navigator && global.navigator.connection;
    if (!connection) return true;
    if (connection.saveData) return false;
    const effective = String(connection.effectiveType || "");
    return effective !== "slow-2g" && effective !== "2g" && effective !== "3g";
  }

  /** Первый этап: лёгкое превью; крупный вариант подхватит handleImageLoad. */
  function startThumbLoad(img, bg) {
    if (loadedId !== bg.id) fullFailedId = "";
    loadedId = bg.id;
    loadedStage = "thumb";

    const thumb = bg.thumb || bg.url;
    img.dataset.thumb = thumb;
    img.removeAttribute("srcset");
    img.removeAttribute("sizes");
    img.fetchPriority = "high";

    // Превью уже в памяти (например, вернулись из минималистичного режима) —
    // событие load не придёт, крупный вариант просим сразу.
    if (img.getAttribute("src") === thumb && img.complete && img.naturalWidth > 0) {
      upgradeToFull(img, bg);
      return;
    }

    img.src = thumb;
  }

  /** Второй этап: srcset — браузер сам выберет ширину под окно и DPR. */
  function upgradeToFull(img, bg) {
    if (!bg.srcset) return;
    loadedStage = "full";
    img.fetchPriority = "low";
    img.srcset = bg.srcset;
    img.sizes = "100vw";
  }

  function handleImageLoad() {
    if (loadedStage !== "thumb" || loadedId !== appliedId) return;
    if (loadedId === fullFailedId) return; // крупный уже падал — не зацикливаемся
    if (isPerfMode()) return; // в минималистичном режиме крупный не запрашиваем
    const bg = findBackground(loadedId);
    if (!bg) return;
    if (!allowsLargeImage()) return;
    upgradeToFull(image, bg);
  }

  function handleImageError() {
    // Ошибка чужого (уже сменённого) фона не должна гасить текущий слой.
    if (!loadedId || loadedId !== appliedId) return;

    // Крупный вариант не пришёл — остаёмся на уже показанном превью.
    if (loadedStage === "full") {
      fullFailedId = loadedId;
      loadedStage = "thumb";
      if (image) {
        image.removeAttribute("srcset");
        image.removeAttribute("sizes");
        image.src = image.dataset.thumb || "";
      }
      console.warn("[MultiRadio] Крупный вариант фона не загрузился, остаётся превью.");
      return;
    }

    const url = image ? image.getAttribute("src") || "" : "";
    failedUrl = url;
    loadedStage = "none";
    paletteToken += 1;
    if (layer) layer.classList.remove("is-active");
    // Без картинки возвращаем штатный фон визуализации и акценты темы.
    document.documentElement.classList.remove("has-wallpaper");
    clearAccents();
    applyFallbackCardsInkAccents();
    applyToneAttribute("unknown");
    console.warn("[MultiRadio] Фон не загрузился: " + url);
  }

  /** Снимает фон и все свои акценты — тема возвращает значения из base.css. */
  function clearWallpaper() {
    paletteToken += 1;
    appliedPalette = null;
    failedUrl = "";
    loadedId = "";
    loadedStage = "none";

    if (image) {
      image.removeAttribute("srcset");
      image.removeAttribute("sizes");
      image.removeAttribute("src");
      delete image.dataset.thumb;
    }
    if (layer) layer.classList.remove("is-active");

    const root = document.documentElement;
    root.classList.remove("has-wallpaper");
    root.dataset.wallpaper = "off";
    clearToneAttribute();
    clearCardsInkAccents();
    ACCENT_VARS.forEach(function (name) {
      root.style.removeProperty(name);
    });
  }

  /* ------------------------------------------------------------------------
     Публичное поведение
     ------------------------------------------------------------------------ */

  /** Идемпотентное применение выбранного фона и акцентов. */
  function apply() {
    applyLightenAttribute();

    const id = readWallpaperId();
    const bg = id ? findBackground(id) : null;
    const node = getLayer();

    if (!bg || !bg.url) {
      clearWallpaper();
      appliedId = "";
      return;
    }

    // Разметки слоя нет — молча выходим: модуль не должен падать.
    if (!node) return;

    const img = ensureImage(node);
    const root = document.documentElement;
    // Смена фона отменяет незавершённое извлечение палитры прошлого фона,
    // даже если новый применяется из каталога или в минималистичном режиме.
    const changed = appliedId !== id;
    if (changed) paletteToken += 1;
    // Выбрали другой фон — снимаем отметку о прошлой неудаче: вернувшись
    // к битому адресу, пользователь вправе попробовать ещё раз.
    if (changed) failedUrl = "";
    const blocked = failedUrl === bg.url;
    const perf = isPerfMode();

    // Загрузка идёт один раз на фон: в минималистичном режиме не начинается,
    // при выходе из него — стартует (loadedId ещё не совпадает с id).
    if (!perf && !blocked && loadedId !== id) {
      startThumbLoad(img, bg);
    } else if (!perf && !blocked && loadedId === id && loadedStage === "thumb" &&
               loadedId !== fullFailedId && img.complete && img.naturalWidth > 0) {
      // Превью уже загрузилось, пока действовал минималистичный режим, —
      // после выхода просим крупный вариант.
      upgradeToFull(img, bg);
    }

    node.classList.toggle("is-active", !blocked);
    if (blocked) {
      root.classList.remove("has-wallpaper");
    } else {
      root.classList.add("has-wallpaper");
      root.dataset.wallpaper = id;
    }
    appliedId = id;

    // 1. Палитра из каталога — применяем сразу; по ней же сразу ставим
    //    начальный тон, чтобы CSS не ждал загрузки картинки.
    const palette = paletteFromBackground(bg);
    if (palette) {
      applyAccents(palette);
    } else {
      // Палитры ещё нет (свой URL/ошибка): локальные акценты «Карточек» —
      // от дефолтных акцентов светлой темы, чтобы unknown не остался без них.
      applyFallbackCardsInkAccents();
    }

    // 2. Битая картинка: фона нет, палитры нет — безопасный unknown.
    if (blocked) {
      applyToneAttribute("unknown");
      return;
    }

    applyToneAttribute(palette ? toneFromPalette(palette) : "unknown");

    // 3. Минималистичный режим: фон скрыт, canvas-разбор не запускаем.
    //    Синхронный тон палитры уже стоит; реальный кадр не анализируем.
    if (perf) return;

    // 4. Палитра и реальный тон по картинке — асинхронно, с защитой от гонки.
    //    Сэмпл берём с лёгкого превью: уже загруженный thumb попадает в
    //    HTTP-кеш, и отдельного запроса 3840 px ради 32×32-сэмпла не будет.
    const token = paletteToken;
    const source = {
      url: bg.url,
      thumb: bg.thumb,
      currentSrc: typeof img.currentSrc === "string" ? img.currentSrc : "",
    };
    analyzeSource(pickPaletteSource(source)).then(function (result) {
      if (token !== paletteToken) return; // фон или тему успели сменить
      if (!result) {
        // CORS/ошибка разбора: неизвестный тон — безопасный дефолт.
        if (!palette) {
          // Чужие акценты не оставляем — возвращаем тему.
          clearAccents();
          console.warn("[MultiRadio] Не удалось извлечь палитру фона: " + bg.url);
        }
        applyToneAttribute("unknown");
        return;
      }
      if (!palette) {
        if (result.palette) {
          applyAccents(result.palette);
        } else {
          clearAccents();
          applyFallbackCardsInkAccents();
          console.warn("[MultiRadio] Не удалось извлечь палитру фона: " + bg.url);
        }
      }
      applyToneAttribute(result.tone);
    });
  }

  /** Текущий применённый фон и его палитра (для настроек/отладки). */
  function getCurrent() {
    if (!appliedId) return null;
    const bg = findBackground(appliedId);
    return {
      id: appliedId,
      name: bg && typeof bg.name === "string" ? bg.name : "",
      url: bg && typeof bg.url === "string" ? bg.url : "",
      palette: appliedPalette ? Object.assign({}, appliedPalette) : null,
      active: Boolean(layer && layer.classList.contains("is-active")),
    };
  }

  function dispose() {
    if (offUi) {
      offUi();
      offUi = null;
    }

    clearWallpaper();
    appliedId = "";
    analysisCache.clear();

    if (image) {
      image.onerror = null;
      image.onload = null;
    }
    image = null;
    layer = null;
  }

  function init() {
    if (offUi) dispose(); // повторный init не должен плодить подписки

    const node = getLayer();
    if (node) ensureImage(node);

    if (store && typeof store.on === "function") {
      offUi = store.on("ui", apply);
    }
    apply();
  }

  MR.wallpaper = {
    init: init,
    apply: apply,
    dispose: dispose,
    extractPalette: extractPalette,
    extractTone: extractTone,
    getCurrent: getCurrent,
  };
})(window);
