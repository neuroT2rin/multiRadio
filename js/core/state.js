/**
 * core/state.js — единое состояние приложения, действия и события.
 *
 * Правила:
 *  • Никакого DOM. Модуль можно тестировать в Node.
 *  • UI не меняет state напрямую — только через действия стора.
 *  • Каждое изменение публикует событие (см. MR.store.on).
 *  • Группы — единственный источник истины о принадлежности станции:
 *    stationIds внутри группы. Станция состоит максимум в одной группе.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const utils = MR.utils;
  const storage = MR.storage;
  const config = MR.config;
  const defaults = MR.defaults;

  const listeners = new Map();
  let saveTimer = null;
  let initialized = false;

  /** Режимы прослушивания архива записей: off — без перехода, next — следующая, repeat — с начала. */
  const RECORDINGS_MODES = ["off", "next", "repeat"];

  /**
   * Свои компоновки (Ф0): метаданные установленных файлов. id валидируется
   * тем же шаблоном, что и манифест (`MR.layoutManifest.ID_PATTERN`); локальная
   * копия нужна, потому что `ui/layouts/manifest.js` грузится позже ядра, а
   * `tests/store.test.js` подключает только core/config.
   */
  const CUSTOM_LAYOUT_ID_FALLBACK = /^[a-z][a-z0-9-]{1,23}$/;
  const CUSTOM_LAYOUT_RESERVED_FALLBACK = ["console", "cards"];
  const CUSTOM_LAYOUT_LABEL_MAX = 60;
  const CUSTOM_LAYOUT_VERSION_MAX = 24;

  /* ------------------------------------------------------------------------
     Ревизии для защиты от конфликтов двух вкладок (T2).

     Каждая запись основного ключа помечается числом rev — монотонно растущим,
     со случайным стартом при первом создании (две вкладки не «угадают» одну
     ревизию). Вкладка помнит:

       knownRev         — ревизия, которую она ждёт на диске (последнее чтение,
                          своя запись или чужое событие storage);
       foreignWriteSeen — видел ли эту чужую запись через событие storage;
       lastSyncedData   — данные (stations/groups/favorites/backgrounds/recent)
                          в сериализованной форме на момент последней сверки
                          с диском (init или своя запись).

     Перед debounce-записью save() читает ключ: rev на диске ≠ knownRev (событие
     пропущено) или foreignWriteSeen (чужая запись замечена, но состояние не
     сверено) → конфликт. «Последний пишет выигрывает» для данных недопустим:
     станции из другой вкладки не должны исчезать. Разрешение — в
     resolveTabConflict(): правки только настроек объединяются молча (одна
     запись), расхождение данных показывает выбор пользователю.
     ------------------------------------------------------------------------ */

  /** Ревизия, которую эта вкладка считает актуальной на диске. */
  let knownRev = null;

  /** Чужая запись замечена событием storage, но состояние ещё не сверено. */
  let foreignWriteSeen = false;

  /**
   * Снимок данных (в форме serialize) на момент последней сверки с диском:
   * init или собственная запись. Отличает «локально менялись только
   * настройки» (данные равны) от «локально менялись данные».
   */
  let lastSyncedData = null;

  /** Отложенный конфликт данных: пользователь ещё не сделал выбор. */
  let tabConflictPending = null;

  /** Ревизия, по которой пользователь уже отклонил выбор (не спамим окном). */
  let dismissedRev = null;

  /**
   * Событие `storage`: чужая запись в другой вкладке того же origin.
   * В тестах вызывается напрямую (браузерных событий в Node нет).
   * @param {{ key: string, newValue: string|null }} event
   */
  function handleStorageEvent(event) {
    if (!event || event.key !== config.storageKey) return;
    // Событие storage не приходит в вкладку, которая сама писала, —
    // любая такая запись чужая.
    foreignWriteSeen = true;
    const rev = parseSnapshotRev(event.newValue);
    if (rev !== null) knownRev = rev;
  }

  /** @type {ReturnType<typeof createInitialState>} */
  let state = createInitialState();

  function createInitialState() {
    return {
      stations: [],
      favorites: new Set(),
      groups: [],

      /** Свои фоны (только URL). Пресеты живут в MR.backgroundPresets. */
      backgrounds: [],

      /** Недавно включённые станции: [{ id, at }], новые первыми. */
      recent: [],

      filters: { favoritesOnly: false, workingOnly: false, recentOnly: false, groupId: null, query: "" },
      view: "stations",

      /**
       * Навигация (T04, §11.4): единственный источник истины о том, где
       * пользователь в библиотеке. `filters` и `view` — производные проекции:
       * их пересчитывает только setNav() (§11.4), старый язык filters
       * переводится в nav через setFilters().
       */
      nav: { scope: "all", groupId: null, query: "", workingOnly: false },

      playback: {
        status: "idle",
        stationId: null,
        urlIndex: 0,
        url: "",
        bitrate: null,
        sourceLabel: "",
        isPlaying: false,
        error: null,
      },

      volume: 0.8,
      muted: false,

      eqGains: defaults.eqBands.map(function () { return 0; }),
      eqPreset: "flat",
      /**
       * Предусиление EQ (дБ, −12…0): общий ослабляющий gain перед полосами,
       * защита от клиппинга усиленных полос. 0 — без изменения.
       */
      eqPreamp: 0,
      /** Свои пресеты эквалайзера: [{ id, name, gains, preamp }]. */
      eqCustomPresets: [],

      /** id → { sources:[{ok, reason}], checkedAt } */
      health: {},
      healthProgress: {
        running: false,
        done: 0,
        total: 0,
        stationsDone: 0,
        stationsTotal: 0,
        finishedAt: 0,
      },

      network: { online: true, status: "checking", effectiveType: "", downlink: null },

      ui: {
        bgEnabled: true,
        /**
         * Засветление фона в светлой теме: `true` — слой фона светлеет для
         * контраста (как раньше), `false` — изображение показывается как есть.
         * Настройка глобальная, но действует только в компоновке «Карточки»
         * (CSS гейтит по data-layout); у «Пульта» своего поля нет.
         */
        bgLighten: true,
        mode: "spectrum",
        miniMode: "wave",
        /** Id выбранного фона ("" — без фона, остаётся визуализация). */
        wallpaper: "",
        stationView: "list",
        /**
         * Режим темы: dark | light | auto. При `auto` фактическую тему
         * вычисляет ui/theme.js из prefers-color-scheme (светлая при
         * отсутствии API); в сторе хранится именно режим.
         */
        theme: "dark",
        /**
         * Компоновка интерфейса: console — «Пульт» (основной вид и значение
         * по умолчанию), cards — «Карточки» (прежний вид). Старые снимки без
         * поля открывают основную компоновку из config.layouts.
         */
        layout: config.layouts[0],
        panelOpacity: "soft",
        compatMode: false,
        bufferEnabled: true,
        bufferMinutes: config.timemachine.defaultMinutes,
        autoHealthCheck: true,
        /**
         * Степень периодической проверки станций (B22):
         * visible — только видимые строки (по умолчанию), all — все станции,
         * off — периодической проверки нет. Непроверенные станции, которые
         * стали видимыми, проверяются сразу, без интервалов.
         */
        autocheckMode: config.autocheckModes[0],
        /** Интервал периодической проверки, секунды (целое 10..600). */
        autocheckIntervalSec: config.autocheckIntervalSecDefault,
        /** Минималистичный режим: только избранное и плеер, без визуализации и проверок. */
        perfMode: false,
        /**
         * Режим прослушивания архива записей: off — без перехода, next —
         * следующая запись, repeat — повторять с начала. Старые снимки → off.
         */
        recordingsMode: "off",
        /**
         * Радиокнопки 1–9 (F15): цифра → id назначенной станции.
         * Хранится в снимке (persist); неизвестные id отбрасываются при hydrate.
         */
        stationHotkeys: {},
        /**
         * «Пульт» (U3): независимые настройки представления — какие панели
         * и колонки таблицы видны, сортировка и акцентная палитра. Хранятся
         * в снимке; старые снимки получают значения по умолчанию.
         */
        pult: {
          panels: { sidebar: true, player: true, wave: true, status: true, groups: true },
          columns: { genre: true, bitrate: true, favorite: true },
          sort: { key: "name", dir: "asc" },
          accent: "auto",
          /**
           * Режим полосы потока (B13): wave/ribbon/sparkle + «большие»
           * spectrum/aurora/tunnel. Удалённые режимы orbit/spiral/voice
           * при hydrate откатываются к "wave" (№5, валидация в
           * normalizePultPrefs по config.pult.waveModes).
           */
          waveMode: "wave",
          /**
           * Цвет нижних панелей «Пульта» (№2): "accent" — плеер и строка
           * состояния заливаются производным от акцента цветом (алгоритм
           * насыщения utils.deriveAccentSurface), "bg" — нейтральные
           * поверхности, как у статус-бара прежде. Дефолт — "accent"
           * (прежнее поведение B12). Валидация в normalizePultPrefs
           * по config.pult.playerColors.
           */
          playerColor: "accent",
          /**
           * BUG[13] (3.17.54): постоянное свечение на границе плеера
           * «Пульта» — вкл/выкл из настроек «Пульта» (вкладка «Акцент»,
           * строка «Свечение границы плеера»). Дефолт — включено; свечение
           * не зависит от hover и автоматически гаснет при скрытом плеере.
           */
          playerEdgeGlow: true,
        },
        /**
         * Панели «Карточек» (ui.cardsPanels): порядок и ширины (12-колоночная
         * сетка). Переживают reload; старые снимки без поля получают дефолт,
         * мусор/неизвестные id отбрасываются, недостающие панели дописываются
         * (normalizeCardsPanels). Меняется только действиями стора.
         */
        cardsPanels: createCardsPanelsDefaults(),
        /**
         * Установленные свои компоновки (Ф0): только метаданные
         * `{id, label, version, size, updatedAt}`. Код и CSS в снимок не
         * попадают. Неизвестные/зарезервированные id, дубликаты и записи
         * сверх `config.limits.layoutFiles.maxCount` отбрасываются при
         * hydrate; меняется только действиями стора.
         */
        customLayouts: [],
        /**
         * Сезонное новогоднее оформление (1 декабря – 15 января, локальная
         * дата): отдельный профиль для каждой компоновки. Настройки,
         * находящиеся в настройках компоновки, действуют только на неё:
         * enabled — мастер-выключатель оформления, snow/garland/player —
         * три эффекта (их значения сохраняются и при выключенном мастере).
         * Вне сезона модуль ui/newyear.js не показывает ни оформления, ни
         * настроек; значения сохраняются в снимке и ждут следующего сезона.
         * hydrate: только false выключает, мусор/старые снимки → всё включено;
         * старый плоский снимок {snow,garland,player} разворачивается в
         * одинаковые профили обеих компоновок.
         */
        newyear: {
          layouts: {
            console: { enabled: true, snow: true, garland: true, player: true },
            cards: { enabled: true, snow: true, garland: true, player: true },
          },
        },
        /**
         * Качество и экономия трафика (F2): режим «Лучшее» (как раньше,
         * по максимальному битрейту), лимит кбит/с или ручной выбор URL.
         * manualUrl — адрес конкретного источника; при смене станции или
         * «Авто» сбрасывается UI (валидность проверяет hydrate).
         */
        quality: { mode: "auto", limitKbps: 0, manualUrl: null },
        /**
         * Память навигации по представлениям (T04, §11.4): при переключении
         * компоновки каждое сохраняет свою точку, независимо от соседнего.
         * Старые снимки без поля читаются с дефолтами (hydrate).
         */
        nav: {
          console: { scope: "all", groupId: null, query: "", workingOnly: false },
          cards: { scope: "all", groupId: null, query: "", workingOnly: false },
        },
      },

      loadedAt: Date.now(),
    };
  }

  /* ------------------------------------------------------------------------
     События
     ------------------------------------------------------------------------ */

  /**
   * Подписка на событие.
   * @returns {() => void} функция отписки
   */
  function on(event, handler) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
    return function off() {
      const set = listeners.get(event);
      if (set) set.delete(handler);
    };
  }

  function emit(event, detail) {
    const set = listeners.get(event);
    if (!set || set.size === 0) return;
    Array.from(set).forEach(function (handler) {
      try {
        handler(detail);
      } catch (error) {
        console.error("[MultiRadio] Ошибка обработчика «" + event + "»:", error);
      }
    });
  }

  function emitAll() {
    [
      "stations", "favorites", "groups", "backgrounds", "recent", "filters", "view",
      "playback", "volume", "eq", "health", "health:progress",
      "network", "ui",
    ].forEach(function (event) { emit(event); });
  }

  /* ------------------------------------------------------------------------
     Нормализация данных (используется при загрузке и импорте)
     ------------------------------------------------------------------------ */

  function cleanEqPresetName(value) {
    if (typeof value !== "string") return "";
    return value.replace(/\s+/g, " ").trim().slice(0, config.limits.eqPresetNameLength);
  }

  function cleanText(value, maxLength) {
    if (typeof value !== "string") return "";
    return value.trim().slice(0, maxLength);
  }

  function cleanEmoji(value) {
    const text = typeof value === "string" ? value.trim() : "";
    return Array.from(text).slice(0, 8).join("") || "📻";
  }

  /** Жёсткий потолок длины id (см. isValidId). */
  const ID_MAX_LENGTH = 48;
  /** База id оставляет место суффиксу «-2»: 46 + 2 = 48. */
  const ID_BASE_MAX_LENGTH = 46;

  /**
   * Укорачивает базу id так, чтобы даже с суффиксом «-2» итоговый id
   * проходил isValidId: slug из длинного названия не должен вылезать
   * за лимит после первого же конфликта имён (D11).
   */
  function truncateIdBase(base) {
    const source = String(base || "");
    if (source.length <= ID_BASE_MAX_LENGTH) return source;
    return source.slice(0, ID_BASE_MAX_LENGTH).replace(/-+$/g, "") || "station";
  }

  function uniqueId(base, used) {
    const shortBase = truncateIdBase(base);
    let candidate = shortBase;
    let suffix = 2;
    while (used.has(candidate)) {
      // Для двузначных и более длинных суффиксов место под базу сжимается,
      // чтобы «база-суффикс» всегда укладывалась в лимит.
      const suffixText = "-" + suffix;
      const maxBase = ID_MAX_LENGTH - suffixText.length;
      const trimmed = shortBase.length > maxBase
        ? (shortBase.slice(0, maxBase).replace(/-+$/g, "") || "station")
        : shortBase;
      candidate = trimmed + suffixText;
      suffix += 1;
    }
    used.add(candidate);
    return candidate;
  }

  function isValidId(value) {
    return typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,47}$/.test(value);
  }

  /** Форма id без ограничения длины: строчные латиница/цифры/дефис. */
  function isLegacyIdShape(value) {
    return typeof value === "string" && /^[a-z0-9][a-z0-9-]*$/.test(value);
  }

  /**
   * Нормализует ссылку на станцию из старого снимка (D11): валидный id
   * проходит как есть, слишком длинный/некорректный ищется в карте
   * переноса; неизвестные ссылки дают null — запись отбрасывается.
   * @returns {string|null}
   */
  function normalizeStoredId(value, legacyIdMap) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (isValidId(trimmed)) return trimmed;
    if (!legacyIdMap) return null;
    const mapped = legacyIdMap.get(trimmed);
    return mapped === undefined ? null : mapped;
  }

  /* ------------------------------------------------------------------------
     Фоны: только URL, без файлов в проекте
     ------------------------------------------------------------------------ */

  function normalizeHexColor(value) {
    if (typeof value !== "string") return "";
    const match = /^#([0-9a-fA-F]{6})$/.exec(value.trim());
    return match ? "#" + match[1].toLowerCase() : "";
  }

  /** Имя своего фона из адреса: «…/2560px-Orion_Nebula.jpg» → «Orion Nebula». */
  function deriveBackgroundName(url) {
    const clean = String(url || "").split("#")[0].split("?")[0];
    const segments = clean.split("/").filter(Boolean);
    let last = segments.length ? segments[segments.length - 1] : "";
    try {
      last = decodeURIComponent(last);
    } catch (error) {
      // оставляем как есть
    }
    last = last
      .replace(/\.[a-z0-9]{2,5}$/i, "")
      .replace(/^\d+px-/i, "")
      .replace(/[-_+]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (last.length > config.limits.backgroundNameLength) {
      last = last.slice(0, config.limits.backgroundNameLength).trim();
    }
    return last || "Фон по ссылке";
  }

  function backgroundIdBase(name) {
    const slug = utils.slugify(name);
    return slug && slug !== "station" ? slug : "background";
  }

  /**
   * Пресеты из `MR.backgroundPresets` (config/backgrounds.js) в форме состояния.
   * Файл конфига может отсутствовать (старые тесты) — тогда список пуст.
   */
  function getPresetBackgrounds() {
    const presets = Array.isArray(MR.backgroundPresets) ? MR.backgroundPresets : [];
    const list = [];
    const used = new Set();

    presets.forEach(function (raw) {
      if (!raw || typeof raw !== "object") return;
      const id = typeof raw.id === "string" ? raw.id.trim() : "";
      const url = typeof raw.url === "string" ? raw.url.trim() : "";
      if (!id || used.has(id) || !utils.isHttpUrl(url)) return;
      used.add(id);

      list.push({
        id: id,
        name: cleanText(raw.name, config.limits.backgroundNameLength) || deriveBackgroundName(url),
        url: url,
        thumb: typeof raw.thumb === "string" && utils.isHttpUrl(raw.thumb.trim())
          ? raw.thumb.trim()
          : url,
        // Плитка в галерее (500 px) и набор вариантов для srcset (960/1280/1920/3840).
        // У своих фонов их нет: там только `url`, поэтому поля необязательные.
        tile: typeof raw.tile === "string" && utils.isHttpUrl(raw.tile.trim())
          ? raw.tile.trim()
          : "",
        srcset: typeof raw.srcset === "string" ? raw.srcset.trim() : "",
        accent: normalizeHexColor(raw.accent),
        accent2: normalizeHexColor(raw.accent2),
        accent3: normalizeHexColor(raw.accent3),
        ink: normalizeHexColor(raw.ink),
        credit: typeof raw.credit === "string" ? cleanText(raw.credit, 80) : "",
        builtin: true,
      });
    });

    return list;
  }

  /** Один свой фон из сохранённого снимка. Возвращает null, если он невалиден. */
  function normalizeBackground(raw, usedIds, usedUrls) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

    const url = typeof raw.url === "string" ? raw.url.trim() : "";
    if (!utils.isHttpUrl(url) || url.length > config.limits.backgroundUrlLength) return null;
    if (usedUrls.has(url)) return null;
    usedUrls.add(url);

    const name = cleanText(raw.name, config.limits.backgroundNameLength) || deriveBackgroundName(url);
    const id = uniqueId(backgroundIdBase(name), usedIds);

    return {
      id: id,
      name: name,
      url: url,
      accent: normalizeHexColor(raw.accent),
      accent2: normalizeHexColor(raw.accent2),
      accent3: normalizeHexColor(raw.accent3),
      ink: normalizeHexColor(raw.ink),
    };
  }

  /** Все доступные фоны: сначала пресеты, затем свои. */
  function listBackgrounds() {
    return getPresetBackgrounds().concat(state.backgrounds.map(function (background) {
      return Object.assign({}, background, { builtin: false });
    }));
  }

  function findBackground(id) {
    if (!id) return null;
    return listBackgrounds().find(function (background) {
      return background.id === id;
    }) || null;
  }

  /** Недавние станции из снимка: только существующие id, без дублей, с лимитом. */
  function normalizeRecent(raw, stationIds, legacyIdMap) {
    const result = [];
    const seen = new Set();

    (Array.isArray(raw) ? raw : []).forEach(function (item) {
      if (result.length >= config.limits.recent) return;
      const entry = typeof item === "string" ? { id: item, at: 0 } : item;
      if (!entry || typeof entry !== "object") return;

      const id = normalizeStoredId(entry.id, legacyIdMap);
      if (!id || !stationIds.has(id) || seen.has(id)) return;
      seen.add(id);

      const at = Number(entry.at);
      result.push({ id: id, at: Number.isFinite(at) && at > 0 ? at : 0 });
    });

    return result;
  }

  function normalizeStationBitrate(value) {
    const bitrate = utils.normalizeBitrate(value);
    if (!bitrate) return 0;
    return utils.clamp(bitrate, config.audio.minBitrate, config.audio.maxBitrate);
  }

  /**
   * Приводит источники станции к единому виду [{url, bitrate}].
   * Понимает и новый формат (sources), и старый (primary/fallbacks + bitrate):
   * в старом битрейт был общим, поэтому он проставляется каждой ссылке.
   */
  function normalizeStationSources(raw) {
    const legacyBitrate = normalizeStationBitrate(raw.bitrate);
    let list = Array.isArray(raw.sources) ? raw.sources : [];

    if (!list.length) {
      const primary = typeof raw.primary === "string" ? raw.primary.trim() : "";
      if (primary) list = [{ url: primary, bitrate: legacyBitrate }];
      (Array.isArray(raw.fallbacks) ? raw.fallbacks : []).forEach(function (url) {
        list.push({ url: url, bitrate: legacyBitrate });
      });
    }

    const seen = Object.create(null);
    const sources = [];

    list.forEach(function (item) {
      const url = typeof item === "string"
        ? item.trim()
        : (item && typeof item === "object" && typeof item.url === "string" ? item.url.trim() : "");
      if (!utils.isHttpUrl(url) || seen[url]) return;
      seen[url] = true;
      sources.push({
        url: url,
        bitrate: item && typeof item === "object" ? normalizeStationBitrate(item.bitrate) : 0,
      });
    });

    return sources.slice(0, config.audio.maxSources);
  }

  function normalizeStation(raw, usedIds, legacyIdMap) {
    if (!raw || typeof raw !== "object") return null;

    const name = cleanText(raw.name, config.limits.stationNameLength);
    const sources = normalizeStationSources(raw);

    if (!name || !sources.length) return null;

    const rawId = typeof raw.id === "string" ? raw.id.trim() : "";
    let baseId;
    if (isValidId(rawId)) {
      baseId = rawId;
    } else if (isLegacyIdShape(rawId)) {
      // Слишком длинный id из старого снимка: укорачиваем до лимита базы
      // и запоминаем перенос, чтобы связи нашли станцию по новому id.
      baseId = truncateIdBase(rawId);
    } else {
      baseId = utils.slugify(name);
    }
    const id = uniqueId(baseId, usedIds);

    if (legacyIdMap && rawId && isLegacyIdShape(rawId) && !isValidId(rawId)) {
      legacyIdMap.set(rawId, id);
    }

    return {
      id: id,
      name: name,
      genre: cleanText(raw.genre, config.limits.genreLength) || "Без жанра",
      emoji: cleanEmoji(raw.emoji),
      sources: sources,
    };
  }

  function normalizeGroup(raw, stationIds, usedIds, usedNames, legacyIdMap) {
    if (!raw || typeof raw !== "object") return null;

    let name = cleanText(raw.name, config.limits.groupNameLength);
    if (!name) return null;

    let suffix = 2;
    while (usedNames.has(name.toLowerCase())) {
      name = cleanText(raw.name, config.limits.groupNameLength) + " (" + suffix + ")";
      suffix += 1;
    }
    usedNames.add(name.toLowerCase());

    const rawId = typeof raw.id === "string" ? raw.id.trim() : "";
    // Длинные id групп из старых снимков тоже укорачиваются до лимита.
    const baseId = isValidId(rawId) ? rawId
      : isLegacyIdShape(rawId) ? truncateIdBase(rawId)
      : utils.uid("group");
    const id = uniqueId(baseId, usedIds);

    const seen = new Set();
    const members = (Array.isArray(raw.stationIds) ? raw.stationIds : [])
      .map(function (sid) { return normalizeStoredId(sid, legacyIdMap); })
      .filter(function (sid) {
        if (!sid || !stationIds.has(sid) || seen.has(sid)) return false;
        seen.add(sid);
        return true;
      });

    return { id: id, name: name, stationIds: members };
  }

  function cloneDefaultStations() {
    const used = new Set();
    return (defaults.stations || [])
      .map(function (raw) { return normalizeStation(raw, used); })
      .filter(Boolean);
  }

  /** Убирает станции из нескольких групп сразу (защита от рассинхрона). */
  function dedupeMembership(groups) {
    const assigned = new Set();
    groups.forEach(function (group) {
      group.stationIds = group.stationIds.filter(function (sid) {
        if (assigned.has(sid)) return false;
        assigned.add(sid);
        return true;
      });
    });
  }

  /**
   * Загружает данные из сохранённого снимка или старого формата v1.
   * Не публикует события — это делает вызывающая сторона.
   */
  function hydrate(data) {
    const payload = data && typeof data === "object" ? data : {};

    /* --- Станции --- */
    const usedStationIds = new Set();
    // Перенос старых слишком длинных id (D11): старый id → новый валидный.
    const legacyIdMap = new Map();
    let stations = [];
    if (Array.isArray(payload.stations)) {
      payload.stations.forEach(function (raw) {
        // Жёсткий лимит: повреждённый или специально раздутый JSON
        // не должен завешивать интерфейс тысячами станций.
        if (stations.length >= config.limits.stations) return;
        const station = normalizeStation(raw, usedStationIds, legacyIdMap);
        if (station) stations.push(station);
      });
    } else {
      stations = cloneDefaultStations();
    }

    const stationIds = new Set(stations.map(function (s) { return s.id; }));

    /* --- Группы + миграция stationGroups из v1 --- */
    const usedGroupIds = new Set();
    const usedGroupNames = new Set();
    const groupIdMap = new Map();
    const groups = [];

    (Array.isArray(payload.groups) ? payload.groups : []).forEach(function (raw) {
      if (groups.length >= config.limits.groups) return;
      const group = normalizeGroup(raw, stationIds, usedGroupIds, usedGroupNames, legacyIdMap);
      if (!group) return;
      if (raw && typeof raw.id === "string") groupIdMap.set(raw.id, group.id);
      groups.push(group);
    });

    if (payload.stationGroups && typeof payload.stationGroups === "object") {
      Object.keys(payload.stationGroups).forEach(function (sid) {
        // v1-миграция: старый длинный id станции тоже проходит через карту переноса.
        const mapped = normalizeStoredId(sid, legacyIdMap);
        if (!mapped || !stationIds.has(mapped)) return;
        const rawGroupId = payload.stationGroups[sid];
        const groupId = groupIdMap.get(rawGroupId) || rawGroupId;
        if (!usedGroupIds.has(groupId)) return;
        const group = groups.find(function (g) { return g.id === groupId; });
        if (!group) return;
        if (!groups.some(function (g) { return g.stationIds.indexOf(mapped) !== -1; })) {
          group.stationIds.push(mapped);
        }
      });
    }

    dedupeMembership(groups);

    /* --- Избранное --- */
    const favorites = new Set(
      (Array.isArray(payload.favorites) ? payload.favorites : [])
        .map(function (id) { return normalizeStoredId(id, legacyIdMap); })
        .filter(function (id) { return Boolean(id) && stationIds.has(id); })
    );

    /* --- Недавние станции --- */
    const recent = normalizeRecent(payload.recent, stationIds, legacyIdMap);

    /* --- Громкость и эквалайзер --- */
    let volume = 0.8;
    if (typeof payload.volume === "number" && Number.isFinite(payload.volume)) {
      volume = payload.volume > 1 && payload.volume <= 100 ? payload.volume / 100 : payload.volume;
      volume = utils.clamp(volume, 0, 1);
    }

    const bandCount = defaults.eqBands.length;
    let gains = new Array(bandCount).fill(0);
    let preset = "flat";
    // Предусиление: нечисловое/вне диапазона (−12…0) → 0.
    const preamp = payload.eq
      ? defaults.normalizeEqPreamp(payload.eq.preamp)
      : 0;

    if (payload.eq && Array.isArray(payload.eq.gains)) {
      gains = payload.eq.gains.slice(0, bandCount).map(function (value) {
        const numeric = Number(value);
        return Number.isFinite(numeric) ? utils.clamp(numeric, -20, 20) : 0;
      });
      while (gains.length < bandCount) gains.push(0);
    } else if (Array.isArray(payload.equalizer)) {
      // Формат v1: [{ frequency, type, gain }]
      gains = new Array(bandCount).fill(0);
      payload.equalizer.slice(0, bandCount).forEach(function (band, index) {
        const numeric = Number(band && band.gain);
        gains[index] = Number.isFinite(numeric) ? utils.clamp(numeric, -20, 20) : 0;
      });
    }

    /* --- Свои пресеты эквалайзера --- */
    const builtinEqIds = Object.keys(defaults.eqPresets);
    const usedEqIds = new Set(builtinEqIds);
    const usedEqNames = new Set();
    builtinEqIds.forEach(function (key) {
      usedEqNames.add(key.toLowerCase());
      usedEqNames.add(String(defaults.eqPresets[key].label || "").toLowerCase());
    });
    const eqCustomPresets = [];
    const rawEqPresets = payload.eq && Array.isArray(payload.eq.customPresets)
      ? payload.eq.customPresets
      : [];

    rawEqPresets.forEach(function (raw) {
      if (eqCustomPresets.length >= config.limits.eqCustomPresets) return;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;

      const name = cleanEqPresetName(raw.name);
      if (!name) return;
      const lowerName = name.toLowerCase();
      if (usedEqNames.has(lowerName)) return;
      if (!Array.isArray(raw.gains)) return;

      const presetGains = new Array(bandCount).fill(0).map(function (_, index) {
        const numeric = Number(raw.gains[index]);
        return Number.isFinite(numeric) ? utils.clamp(numeric, -20, 20) : 0;
      });
      // Старые пресеты без preamp получают 0 (без ослабления).
      const presetPreamp = defaults.normalizeEqPreamp(raw.preamp);

      const rawId = typeof raw.id === "string" ? raw.id : "";
      const id = rawId && isValidId(rawId) && !usedEqIds.has(rawId)
        ? rawId
        : uniqueId("my-" + (utils.slugify(name) || "preset"), usedEqIds);
      usedEqIds.add(id);
      usedEqNames.add(lowerName);
      eqCustomPresets.push({ id: id, name: name, gains: presetGains, preamp: presetPreamp });
    });

    const requestedPreset = payload.eq && typeof payload.eq.preset === "string"
      ? payload.eq.preset
      : "";
    if (requestedPreset && defaults.eqPresets[requestedPreset]) {
      preset = requestedPreset;
    } else if (requestedPreset && eqCustomPresets.some(function (item) { return item.id === requestedPreset; })) {
      preset = requestedPreset;
    } else {
      preset = defaults.findPreset(gains) || "custom";
    }

    /* --- Фоны (только URL) --- */
    const usedBackgroundIds = new Set(getPresetBackgrounds().map(function (background) {
      return background.id;
    }));
    const usedBackgroundUrls = new Set();
    const backgrounds = [];

    (Array.isArray(payload.backgrounds) ? payload.backgrounds : []).forEach(function (raw) {
      if (backgrounds.length >= config.limits.backgrounds) return;
      const background = normalizeBackground(raw, usedBackgroundIds, usedBackgroundUrls);
      if (background) backgrounds.push(background);
    });

    /* --- Вид --- */
    const ui = payload.ui && typeof payload.ui === "object" ? payload.ui : {};
    const view = config.views.indexOf(payload.view) !== -1 ? payload.view : "stations";
    const mode = config.visualizerModes.indexOf(ui.mode) !== -1 ? ui.mode : "spectrum";
    const miniMode = config.miniVisualizerModes.indexOf(ui.miniMode) !== -1 ? ui.miniMode : "wave";
    const stationView = config.stationViews.indexOf(ui.stationView) !== -1 ? ui.stationView : "list";
    // Тема-режим валидируется по config.themes (dark|light|auto);
    // неизвестное значение откатывается к «dark».
    const theme = config.themes.indexOf(ui.theme) !== -1 ? ui.theme : "dark";
    const panelOpacity = config.panelOpacities.indexOf(ui.panelOpacity) !== -1
      ? ui.panelOpacity
      : "soft";
    // Степень периодической проверки (B22): mode — только из config.autocheckModes
    // (иначе «visible»), интервал — целое в диапазоне, иначе дефолт.
    const autocheckMode = config.autocheckModes.indexOf(ui.autocheckMode) !== -1
      ? ui.autocheckMode
      : config.autocheckModes[0];
    const autocheckIntervalSec = normalizeAutocheckInterval(ui.autocheckIntervalSec);
    // Режим прослушивания архива: только известные значения, иначе off
    // (старые снимки без поля тоже получают off).
    const recordingsMode = RECORDINGS_MODES.indexOf(ui.recordingsMode) !== -1
      ? ui.recordingsMode
      : "off";
    // Компоновка интерфейса: неизвестное значение (в т.ч. старый снимок
    // без поля) открывает основную компоновку из config.layouts.
    const layout = config.layouts.indexOf(ui.layout) !== -1 ? ui.layout : config.layouts[0];
    const bufferMinutesValue = Number(ui.bufferMinutes);
    const bufferMinutes = config.timemachine.options.indexOf(bufferMinutesValue) !== -1
      ? bufferMinutesValue
      : config.timemachine.defaultMinutes;

    const wallpaperId = typeof ui.wallpaper === "string" ? ui.wallpaper.trim() : "";
    const wallpaperKnown = Boolean(wallpaperId) && (
      backgrounds.some(function (background) { return background.id === wallpaperId; }) ||
      getPresetBackgrounds().some(function (background) { return background.id === wallpaperId; })
    );

    // Радиокнопки 1–9 (F15): неизвестные id отбрасываются, у станции один номер.
    const stationHotkeys = normalizeStationHotkeys(ui.stationHotkeys, stationIds);

    // Качество и экономия трафика (F2): режим/лимит/ручной URL из снимка.
    const quality = normalizeQuality(ui.quality, stations);
    // «Пульт» (U3): собственные настройки представления, старые снимки → defaults.
    const pult = normalizePultPrefs(ui.pult);
    // Панели «Карточек»: порядок и ширины; старый снимок без поля → дефолт,
    // мусор/неизвестные id отбрасываются, недостающие панели дописываются.
    const cardsPanels = normalizeCardsPanels(ui.cardsPanels);
    // Свои компоновки (Ф0): только метаданные; мусор/дубликаты/лишние
    // записи отбрасываются, зарезервированные id не принимаются.
    const customLayouts = normalizeCustomLayouts(ui.customLayouts);
    // Новогоднее оформление: отдельные выключатели снега/гирлянды/плеера.
    const newyear = normalizeNewyearPrefs(ui.newyear);

    state.stations = stations;
    state.groups = groups;
    state.backgrounds = backgrounds;
    state.favorites = favorites;
    state.recent = recent;
    state.volume = volume;
    state.muted = Boolean(payload.muted);
    state.eqGains = gains;
    state.eqPreset = preset;
    state.eqPreamp = preamp;
    state.eqCustomPresets = eqCustomPresets;
    state.view = view;
    // Навигация (T04): память по представлениям. Старые снимки без ui.nav
    // читаются с дефолтами; неизвестный groupId отбрасывается (валидация
    // идёт уже по загруженным группам), мусорные scope откатываются к "all".
    const navMemory = normalizeNavMemory(ui.nav);
    state.ui = {
      bgEnabled: ui.bgEnabled !== false,
      // Засветление фона в светлой теме: только явное false выключает,
      // мусор и старые снимки без поля → true.
      bgLighten: ui.bgLighten !== false,
      mode: mode,
      miniMode: miniMode,
      wallpaper: wallpaperKnown ? wallpaperId : "",
      stationView: stationView,
      theme: theme,
      layout: layout,
      panelOpacity: panelOpacity,
      compatMode: Boolean(ui.compatMode),
      bufferEnabled: ui.bufferEnabled !== false,
      bufferMinutes: bufferMinutes,
      autoHealthCheck: ui.autoHealthCheck !== false,
      autocheckMode: autocheckMode,
      autocheckIntervalSec: autocheckIntervalSec,
      perfMode: Boolean(ui.perfMode),
      recordingsMode: recordingsMode,
      stationHotkeys: stationHotkeys,
      pult: pult,
      cardsPanels: cardsPanels,
      customLayouts: customLayouts,
      newyear: newyear,
      quality: quality,
      nav: navMemory,
    };
    // Навигация после загрузки — дефолт; filters — её проекция (T04).
    state.nav = createNav();
    state.filters = deriveFilters(state.nav);
    state.health = {};
    state.healthProgress = {
      running: false, done: 0, total: 0,
      stationsDone: 0, stationsTotal: 0, finishedAt: 0,
    };
    // После загрузки плеер показывает последнюю станцию из недавних, но звук
    // не запускает: браузер требует жест пользователя для воспроизведения.
    const lastStationId = recent.length ? recent[0].id : null;
    state.playback = {
      status: "idle", stationId: lastStationId, urlIndex: 0,
      url: "", bitrate: null, sourceLabel: "", isPlaying: false, error: null,
    };

    return {
      stations: stations.length,
      groups: groups.length,
      favorites: favorites.size,
      recent: recent.length,
    };
  }

  function init() {
    const saved = storage.get(config.storageKey, null);
    if (saved && typeof saved === "object") {
      hydrate(saved);
    } else {
      hydrate({});
    }
    // Стартовая ревизия — с диска. Снимок без rev (первый запуск или
    // хранилище до T2): вкладка создаёт свою случайную, чтобы ревизии
    // двух вкладок никогда не совпали «случайно».
    knownRev = snapshotRevOf(saved);
    if (knownRev === null) knownRev = randomRevSeed();
    lastSyncedData = extractDataSnapshot();
    storageEventsInit();
    initialized = true;
    return initialized;
  }

  /** Случайный старт ревизии: [1, 2^31), безопасно для JSON. */
  function randomRevSeed() {
    return Math.floor(Math.random() * 2147483646) + 1;
  }

  /**
   * Читает rev сохранённого снимка. null — ключа нет, запись повреждена
   * или rev отсутствует/мусорный (снимок до T2).
   */
  function snapshotRevOf(saved) {
    if (!saved || typeof saved !== "object") return null;
    const rev = Number(saved.rev);
    return Number.isFinite(rev) && rev > 0 ? rev : null;
  }

  /**
   * Разбор rev из сырой строки события `storage` (T2). null — значения нет,
   * оно не строка или JSON битый (в том числе удаление ключа).
   */
  function parseSnapshotRev(rawValue) {
    if (typeof rawValue !== "string" || !rawValue) return null;
    try {
      return snapshotRevOf(JSON.parse(rawValue));
    } catch (error) {
      return null;
    }
  }

  /**
   * Подписка на событие `storage` (чужие записи других вкладок того же
   * origin). Повторный init не плодит слушателей.
   */
  let storageEventsOn = false;
  function storageEventsInit() {
    if (storageEventsOn) return;
    if (typeof global.addEventListener !== "function") return;
    storageEventsOn = true;
    global.addEventListener("storage", handleStorageEvent);
  }

  /**
   * Сериализованные данные снимка (в форме serialize): станции, группы,
   * избранное, фоны, недавние. Сравнение этой формы отличает «локально
   * менялись только настройки» (данные равны) от «менялись данные».
   */
  function extractDataSnapshot() {
    return {
      stations: state.stations.map(function (station) {
        return {
          id: station.id,
          name: station.name,
          genre: station.genre,
          emoji: station.emoji,
          sources: station.sources.map(function (source) {
            return { url: source.url, bitrate: source.bitrate };
          }),
        };
      }),
      groups: state.groups.map(function (group) {
        return { id: group.id, name: group.name, stationIds: group.stationIds.slice() };
      }),
      favorites: Array.from(state.favorites),
      backgrounds: state.backgrounds.map(function (background) {
        return {
          id: background.id,
          name: background.name,
          url: background.url,
          accent: background.accent,
          accent2: background.accent2,
          accent3: background.accent3,
          ink: background.ink,
        };
      }),
      recent: state.recent.map(function (entry) { return { id: entry.id, at: entry.at }; }),
    };
  }

  /**
   * Глубокое равенство двух значений (массивы/объекты/примитивы). Порядок
   * элементов важен: порядок списков — часть данных.
   */
  function deepEqual(a, b) {
    if (a === b) return true;
    if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) {
      return false;
    }
    const aArray = Array.isArray(a);
    const bArray = Array.isArray(b);
    if (aArray !== bArray) return false;
    if (aArray && bArray) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i += 1) {
        if (!deepEqual(a[i], b[i])) return false;
      }
      return true;
    }
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (let i = 0; i < aKeys.length; i += 1) {
      const key = aKeys[i];
      if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
      if (!deepEqual(a[key], b[key])) return false;
    }
    return true;
  }

  /**
   * Разница данных по частям (локальные против сверенных): список имён
   * частей, которые изменились с последней сверки с диском.
   */
  function dataDiffKeys(local, disk) {
    const keys = ["stations", "groups", "favorites", "backgrounds", "recent"];
    const changed = [];
    keys.forEach(function (key) {
      if (!deepEqual(local[key], disk[key])) changed.push(key);
    });
    return changed;
  }

  /* ------------------------------------------------------------------------
     Сохранение
     ------------------------------------------------------------------------ */

  /** Новогодние профили всех компоновок в форме снимка. */
  function serializeNewyearPrefs() {
    const layouts = {};
    config.layouts.forEach(function (id) {
      const profile = getNewyearPrefs(id);
      layouts[id] = {
        enabled: profile.enabled,
        snow: profile.snow,
        garland: profile.garland,
        player: profile.player,
      };
    });
    return { layouts: layouts };
  }

  function serialize() {
    return {
      app: "MultiRadio",
      version: 2,
      savedAt: new Date().toISOString(),
      // Ревизия снимка (T2): монотонно растёт с каждой записью вкладки.
      rev: knownRev,
      stations: state.stations.map(function (station) {
        return {
          id: station.id,
          name: station.name,
          genre: station.genre,
          emoji: station.emoji,
          sources: station.sources.map(function (source) {
            return { url: source.url, bitrate: source.bitrate };
          }),
        };
      }),
      favorites: Array.from(state.favorites),
      groups: state.groups.map(function (group) {
        return { id: group.id, name: group.name, stationIds: group.stationIds.slice() };
      }),
      backgrounds: state.backgrounds.map(function (background) {
        return {
          id: background.id,
          name: background.name,
          url: background.url,
          accent: background.accent,
          accent2: background.accent2,
          accent3: background.accent3,
          ink: background.ink,
        };
      }),
      recent: state.recent
        .filter(function (entry) { return Boolean(findStation(entry.id)); })
        .map(function (entry) { return { id: entry.id, at: entry.at }; }),
      volume: state.volume,
      muted: state.muted,
      eq: {
        gains: state.eqGains.slice(),
        preset: state.eqPreset,
        preamp: state.eqPreamp,
        customPresets: state.eqCustomPresets.map(function (preset) {
          return {
            id: preset.id,
            name: preset.name,
            gains: preset.gains.slice(),
            preamp: preset.preamp,
          };
        }),
      },
      view: state.view,
      ui: {
        bgEnabled: state.ui.bgEnabled,
        // Засветление фона в светлой теме («Карточки»).
        bgLighten: state.ui.bgLighten,
        mode: state.ui.mode,
        miniMode: state.ui.miniMode,
        wallpaper: state.ui.wallpaper,
        stationView: state.ui.stationView,
        theme: state.ui.theme,
        // Компоновка интерфейса: cards | console (U3 / «Пульт»).
        layout: state.ui.layout,
        panelOpacity: state.ui.panelOpacity,
        compatMode: state.ui.compatMode,
        bufferEnabled: state.ui.bufferEnabled,
        bufferMinutes: state.ui.bufferMinutes,
        autoHealthCheck: state.ui.autoHealthCheck,
        autocheckMode: state.ui.autocheckMode,
        autocheckIntervalSec: state.ui.autocheckIntervalSec,
        perfMode: state.ui.perfMode,
        // Режим прослушивания архива записей: off | next | repeat.
        recordingsMode: state.ui.recordingsMode,
        // Радиокнопки 1–9 (F15): копия карты { "1": stationId }.
        stationHotkeys: getStationHotkeys(),
        // Настройки «Пульта» (U3): панели, колонки, сортировка, акцент.
        pult: JSON.parse(JSON.stringify(state.ui.pult)),
        // Панели «Карточек»: порядок и ширины (переживают reload/экспорт).
        cardsPanels: copyCardsPanels(state.ui.cardsPanels),
        // Свои компоновки (Ф0): только метаданные установленных файлов.
        customLayouts: getCustomLayouts(),
        // Сезонное новогоднее оформление: профиль на каждую компоновку.
        newyear: serializeNewyearPrefs(),
        // Качество и экономия трафика (F2).
        quality: {
          mode: state.ui.quality.mode,
          limitKbps: state.ui.quality.limitKbps,
          manualUrl: state.ui.quality.manualUrl,
        },
        // Память навигации по представлениям (T04, §11.4).
        nav: {
          console: copyNav(state.ui.nav && state.ui.nav.console),
          cards: copyNav(state.ui.nav && state.ui.nav.cards),
        },
      },
    };
  }

  /**
   * Запись снимка в хранилище с инкрементом ревизии.
   * @param {{ checkConflict?: boolean }} options — checkConflict: сверить
   *        rev на диске с известным этой вкладке (использует debounce save()).
   * @returns {{ ok, persisted } | { conflict: true, diskRev, diskData }} —
   *          при checkConflict и расхождении возвращает вердикт без записи.
   */
  function writeSnapshot(options) {
    const opts = options || {};

    if (opts.checkConflict) {
      const verdict = checkForeignWrite();
      if (verdict.conflict) return verdict;
    }

    // Ревизия растёт с каждой записью вкладки: чужая вкладка отличит
    // свежую запись от известной ей по этому числу.
    knownRev = nextOwnRev();

    const result = storage.set(config.storageKey, serialize());
    lastSyncedData = extractDataSnapshot();
    foreignWriteSeen = false;
    return { ok: Boolean(result && result.ok), persisted: Boolean(result && result.persisted) };
  }

  /** Ревизия для собственной записи: инкремент или случайный старт. */
  function nextOwnRev() {
    return (typeof knownRev === "number" && Number.isFinite(knownRev) && knownRev > 0)
      ? knownRev + 1
      : randomRevSeed();
  }

  /**
   * Сверка с диском перед записью (T2): читает текущий rev основного ключа
   * и сравнивает с knownRev. Конфликт — любое из условий:
   *  • rev на диске ≠ knownRev: записывала чужая вкладка, событие storage
   *    могло не дойти (вкладка в фоне) или запись сделана до загрузки;
   *  • foreignWriteSeen: событие storage заметило чужую запись, но
   *    состояние ещё не сверено с ней (событие не несёт полных данных).
   * @returns {{ conflict: boolean, diskRev: number|null, diskData: object|null }}
   */
  function checkForeignWrite() {
    const diskSnapshot = storage.peek(config.storageKey);
    const diskRev = diskSnapshot ? snapshotRevOf(diskSnapshot) : null;

    const mismatched = diskRev !== knownRev;
    // Ничья не означает «наш»: оба слот-условия должны быть согласованы.
    if (!mismatched && !foreignWriteSeen) {
      return { conflict: false, diskRev: diskRev, diskData: diskSnapshot };
    }

    return {
      conflict: true,
      diskRev: diskRev,
      diskData: diskSnapshot && typeof diskSnapshot === "object" ? diskSnapshot : null,
    };
  }

  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const result = writeSnapshot({ checkConflict: false });
    // Совместимость: старые вызовы ждут truthy (объект {ok, persisted} — truthy).
    return { ok: Boolean(result && result.ok), persisted: Boolean(result && result.persisted) };
  }

  /**
   * Отложенная запись (debounce 300 мс) со сверкой ревизий (T2): перед
   * записью читается rev с диска; если писал кто-то другой, запись не
   * выполняется молча — конфликт разбирает resolveTabConflict().
   */
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveTimer = null;
      const result = writeSnapshot({ checkConflict: true });
      if (result.conflict) {
        resolveTabConflict(result);
      }
    }, 300);
  }

  /**
   * Разрешение конфликта двух вкладок (T2). Матрица:
   *
   *   локальные данные менялись? | данные на диске отличны от локальных?
   *   нет                        | нет   → тихая объединяющая запись
   *   нет                        | да    → чужие данные + свои настройки (merge)
   *   да                         | нет   | редкий случай (чужая вкладка писала
   *                                     | только настройки): своя запись
   *   да                         | да    → выбор пользователя, состояние не
   *                                     | меняется до выбора
   *
   * Никаких циклов сохранений: каждый исход — не более одной записи,
   * «keep» (последний пишет выигрывает) допустим только по явному выбору
   * пользователя.
   */
  function resolveTabConflict(verdict) {
    const diskData = extractFromSnapshot(verdict && verdict.diskData);
    const localData = extractDataSnapshot();

    // Свежесть чужой записи: сверяем данные диска с последней сверкой
    // (lastSyncedData), а не с текущим локальным состоянием: локальные
    // правки настроек не должны «перетирать» чужие данные.
    const localDataChanged = lastSyncedData === null ||
      dataDiffKeys(localData, lastSyncedData).length > 0;

    const diskEmpty = diskData === null || (!diskData.stations && !diskData.groups &&
      !diskData.favorites && !diskData.backgrounds && !diskData.recent);

    // Диска нет (удалён/битый): наша копия — единственный источник.
    if (diskEmpty) {
      // knownRev мог остаться от удалённого ключа — запись создаст свежую.
      saveNow();
      return;
    }

    // Данные на диске отличны от известных нам на момент сверки: чужая
    // вкладка меняла коллекцию.
    const diskChanged = dataDiffKeys(diskData, lastSyncedData).length > 0;

    // Чужая вкладка писала только настройки: наши данные свежее или равны,
    // пишем своё состояние (настройки возьмутся наши).
    if (!diskChanged) {
      saveNow();
      return;
    }

    // Чужие данные новее, локально данные не менялись: аккуратно применяем
    // чужие данные + свои настройки, одна объединяющая запись.
    if (!localDataChanged) {
      applyDiskData(diskData);
      saveNow();
      return;
    }

    // Обе стороны правили данные: не перезаписываем молча — выбор пользователя.
    notifyTabConflict(verdict, diskData);
  }

  /**
   * Извлечение частей данных из чужого снимка. null у части означает
   * «в чужом снимке части нет» (v1-снимок без backgrounds/recent) —
   * при применении она не тронется.
   */
  function extractFromSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return null;
    return {
      stations: Array.isArray(snapshot.stations) ? snapshot.stations : null,
      groups: Array.isArray(snapshot.groups) ? snapshot.groups : null,
      favorites: Array.isArray(snapshot.favorites) ? snapshot.favorites : null,
      backgrounds: Array.isArray(snapshot.backgrounds) ? snapshot.backgrounds : null,
      recent: Array.isArray(snapshot.recent) ? snapshot.recent : null,
    };
  }

  /**
   * Кладёт чужие данные в state, НЕ трогая настройки (громкость, тема, вид,
   * EQ, буфер — всё вне stations/groups/favorites/backgrounds/recent).
   * Части с null остаются прежними. События публикуются, звук не трогается.
   */
  function applyDiskData(diskData) {
    const usedStationIds = new Set();
    const legacyIdMap = new Map();
    const stations = [];
    (diskData.stations || []).forEach(function (raw) {
      if (stations.length >= config.limits.stations) return;
      const station = normalizeStation(raw, usedStationIds, legacyIdMap);
      if (station) stations.push(station);
    });

    const stationIds = new Set(stations.map(function (s) { return s.id; }));
    const usedGroupIds = new Set();
    const usedGroupNames = new Set();
    const groups = [];
    (diskData.groups || []).forEach(function (raw) {
      if (groups.length >= config.limits.groups) return;
      const group = normalizeGroup(raw, stationIds, usedGroupIds, usedGroupNames, legacyIdMap);
      if (group) groups.push(group);
    });
    dedupeMembership(groups);

    if (diskData.stations) state.stations = stations;
    if (diskData.groups) state.groups = groups;

    if (diskData.favorites) {
      state.favorites = new Set(
        diskData.favorites
          .map(function (id) { return normalizeStoredId(id, legacyIdMap); })
          .filter(function (id) { return Boolean(id) && stationIds.has(id); })
      );
    }

    if (diskData.recent) {
      state.recent = normalizeRecent(diskData.recent, stationIds, legacyIdMap);
    }

    if (diskData.backgrounds) {
      const usedBackgroundIds = new Set(getPresetBackgrounds().map(function (b) {
        return b.id;
      }));
      const usedBackgroundUrls = new Set();
      const backgrounds = [];
      diskData.backgrounds.forEach(function (raw) {
        if (backgrounds.length >= config.limits.backgrounds) return;
        const background = normalizeBackground(raw, usedBackgroundIds, usedBackgroundUrls);
        if (background) backgrounds.push(background);
      });
      state.backgrounds = backgrounds;
    }

    // Выбранный фон мог исчезнуть из коллекции — валидация как при hydrate.
    if (state.ui.wallpaper) {
      const known = state.backgrounds.some(function (background) {
        return background.id === state.ui.wallpaper;
      }) || getPresetBackgrounds().some(function (background) {
        return background.id === state.ui.wallpaper;
      });
      if (!known) state.ui.wallpaper = "";
    }

    // Связи текущей станции могли потерять смысл (станция удалена на диске):
    // карточка сбрасывается, звук не трогаем (как hydrate).
    if (state.playback.stationId && !stationIds.has(state.playback.stationId)) {
      state.playback = {
        status: "idle", stationId: null, urlIndex: 0,
        url: "", bitrate: null, sourceLabel: "", isPlaying: false, error: null,
      };
    }

    emitAll();
  }

  /**
   * Конфликт данных (обе вкладки правили коллекцию): публикация выбора.
   * Событие `notice` с флагом tabConflict слушает ui/settings.js — оно
   * показывает тост с кнопками «Перечитать» / «Скачать мою копию JSON»
   * (тост с actions, как «Вернуть» при удалении). Одно уведомление на
   * ревизию: повторные save() не спамят, пока выбор не сделан или окно
   * не закрыто пользователем (тогда подавление до новой ревизии диска).
   */
  function notifyTabConflict(verdict, diskData) {
    if (tabConflictPending) return;
    if (verdict.diskRev !== null && verdict.diskRev === dismissedRev) return;

    tabConflictPending = {
      diskData: diskData,
      diskRev: verdict.diskRev,
    };

    const diskStations = Array.isArray(diskData.stations) ? diskData.stations.length : 0;
    const localStations = state.stations.length;

    emit("notice", {
      level: "warning",
      message:
        "В другой вкладке изменили коллекцию станций (там " + diskStations +
        ", здесь " + localStations + "). Перечитать её или скачать мою копию JSON?",
      tabConflict: true,
      diskStationCount: diskStations,
      localStationCount: localStations,
    });
  }

  /** Отмена выбора пользователем (тост закрыт без действия): подавление спама. */
  function dismissTabConflict() {
    const pending = tabConflictPending;
    tabConflictPending = null;
    if (pending && pending.diskRev !== null && pending.diskRev !== undefined) {
      dismissedRev = pending.diskRev;
    }
    return pending;
  }

  /**
   * Выбор пользователя при конфликте вкладок (T2).
   * @param {("reload"|"keep"|"export")} choice
   *  • "reload" — перечитать: данные с диска кладутся в state (настройки
   *    остаются локальными), ровно одна запись фиксирует итог;
   *  • "keep" — записать свою копию поверх чужой: «последний пишет
   *    выигрывает» только по явному согласию, ровно одна запись;
   *  • "export" — экспортировать свой JSON (записи нет, данные на диске
   *    не трогаются; после скачивания конфликт закрывается).
   * @returns {{ok: true, choice, persisted?} | {ok: false, reason}}
   */
  function resolveTabConflictChoice(choice) {
    const pending = tabConflictPending;
    if (!pending) return { ok: false, reason: "no-conflict" };

    if (choice === "reload") {
      tabConflictPending = null;
      dismissedRev = null;
      applyDiskData(pending.diskData);
      const saved = saveNow();
      return { ok: true, choice: "reload", persisted: saved.persisted };
    }

    if (choice === "keep") {
      tabConflictPending = null;
      dismissedRev = null;
      const saved = saveNow();
      return { ok: true, choice: "keep", persisted: saved.persisted };
    }

    if (choice === "export") {
      // Экспорт не пишет: диск остаётся с чужой записью, конфликт снят
      // (пользователь сохранил свою копию вручную). Ревизия диска принята
      // как известная, чтобы следующая save() не считала её чужой.
      tabConflictPending = null;
      dismissedRev = null;
      knownRev = (typeof pending.diskRev === "number" && Number.isFinite(pending.diskRev))
        ? pending.diskRev
        : knownRev;
      foreignWriteSeen = false;
      lastSyncedData = extractDataSnapshot();
      return { ok: true, choice: "export" };
    }

    return { ok: false, reason: "unknown-choice" };
  }

  /* ------------------------------------------------------------------------
     Селекторы
     ------------------------------------------------------------------------ */

  const findStation = function (id) {
    return state.stations.find(function (station) { return station.id === id; }) || null;
  };

  const getStationIndex = function (id) {
    return state.stations.findIndex(function (station) { return station.id === id; });
  };

  const getCurrentStation = function () {
    return findStation(state.playback.stationId);
  };

  const getGroup = function (id) {
    return state.groups.find(function (group) { return group.id === id; }) || null;
  };

  const getGroupOfStation = function (stationId) {
    return state.groups.find(function (group) {
      return group.stationIds.indexOf(stationId) !== -1;
    }) || null;
  };

  /**
   * Доступен ли минималистичный режим в активной компоновке.
   *
   * Режим — свойство компоновки «Карточки», а не приложение-глобальный
   * переключатель: адаптер объявляет его в `capabilities().perfMode`.
   * Пока реестр ещё не активировал представление (`activeId()` пуст),
   * доступность не ограничиваем — иначе стор, загруженный отдельно в
   * тестах/ранних модулях, не увидел бы сохранённую настройку.
   */
  function isPerfModeAvailable() {
    const layouts = MR.layouts;
    if (!layouts || typeof layouts.capabilities !== "function") return true;
    if (typeof layouts.activeId === "function" && !layouts.activeId()) return true;
    const caps = layouts.capabilities();
    return !caps || caps.perfMode !== false;
  }

  /**
   * Минималистичный режим активен = пользователь включил его (`ui.perfMode`,
   * настройка «Карточек», переживает reload) И активная компоновка его
   * поддерживает. В «Пульте» предпочтение сохраняется, но режим не
   * применяется — без записи в стор при переключении компоновки.
   */
  function isPerfModeActive() {
    return Boolean(state.ui.perfMode) && isPerfModeAvailable();
  }

  /**
   * Порядок станций для показа: сначала группы в порядке `state.groups`
   * (внутри — `group.stationIds`), затем станции без группы в порядке
   * `state.stations`. Если включён фильтр группы — только она.
   */
  function getOrderedStations() {
    const byId = new Map(state.stations.map(function (station) { return [station.id, station]; }));
    const seen = new Set();
    const ordered = [];
    const perf = isPerfModeActive();

    function push(stationId) {
      if (seen.has(stationId)) return;
      const station = byId.get(stationId);
      if (!station) return;
      seen.add(stationId);
      ordered.push(station);
    }

    // «Недавние»: порядок по времени прослушивания, новые первыми.
    // В минималистичном режиме фильтр не действует — там только избранное.
    if (state.filters.recentOnly && !perf) {
      state.recent.forEach(function (entry) { push(entry.id); });
      return ordered;
    }

    // Минималистичный режим: список — это избранное, порядок тот же, что
    // в «Избранных» (порядок вставки Set — его меняет перетаскивание).
    // Скрытые фильтры (группа, «Только рабочие», поиск, «Недавние»)
    // не действуют, поэтому порядок групп здесь не нужен.
    if (perf) {
      state.favorites.forEach(function (stationId) { push(stationId); });
      return ordered;
    }

    const groupId = state.filters.groupId;
    if (groupId) {
      const group = getGroup(groupId);
      if (!group) return ordered;
      group.stationIds.forEach(push);
      return ordered;
    }

    state.groups.forEach(function (group) {
      group.stationIds.forEach(push);
    });
    state.stations.forEach(function (station) { push(station.id); });

    return ordered;
  }

  /** Станция реально играбельна: есть health-запись и хотя бы один ok-источник. */
  function isStationWorking(stationId) {
    const health = state.health[stationId];
    if (!health) return false;
    const probes = Array.isArray(health.sources) ? health.sources : [];
    return probes.some(function (probe) { return Boolean(probe && probe.ok); });
  }

  function getVisibleStations() {
    // Общий разбор запроса (F13): ё→е и поиск по всем словам, как в палитре.
    const queryTerms = utils.parseSearchQuery(state.filters.query);
    const perf = isPerfModeActive();
    const recentOnly = state.filters.recentOnly && !perf;
    const recentIds = recentOnly
      ? new Set(state.recent.map(function (entry) { return entry.id; }))
      : null;
    const groupId = state.filters.groupId;
    const group = groupId ? getGroup(groupId) : null;

    return getOrderedStations().filter(function (station) {
      // Минималистичный режим оставляет только избранные станции и
      // игнорирует фильтры, чьи элементы управления скрыты в этом режиме.
      if (perf) return state.favorites.has(station.id);
      if (state.filters.favoritesOnly && !state.favorites.has(station.id)) return false;
      if (recentOnly && !recentIds.has(station.id)) return false;
      // «Недавние» вместе с выбранной группой показывают только её станции.
      if (recentOnly && groupId && (!group || group.stationIds.indexOf(station.id) === -1)) return false;
      if (state.filters.workingOnly && !isStationWorking(station.id)) return false;
      if (queryTerms.length) {
        const matches = utils.matchSearchQuery([station.name, station.genre], queryTerms);
        if (!matches) return false;
      }
      return true;
    });
  }

  /**
   * Станции, показанные на активной панели списка. В разделе «Избранные»
   * `#favorites-list` выводит все избранные в порядке вставки в Set, без
   * фильтров и поиска; в остальных случаях — `getVisibleStations()`
   * (фильтры, поиск, группа; в минималистичном режиме — избранные).
   * Экспорт плейлиста берёт только эти станции.
   */
  function getPanelStations() {
    if (state.view === "favorites") {
      return Array.from(state.favorites)
        .map(function (stationId) { return findStation(stationId); })
        .filter(Boolean);
    }
    return getVisibleStations();
  }

  /**
   * Пул случайной станции — ровно то, что пользователь видит на активной
   * панели. В «Пульте» таблица всегда строится из `getVisibleStations()`
   * (фильтры/поиск/группа/«Только рабочие»/«Недавние»/perfMode), даже в
   * разделе «Избранные», поэтому общий `getPanelStations()` (в «Избранных» —
   * все ★ без фильтров) брать нельзя. В «Карточках» активная панель — та,
   * что описана `getPanelStations()`: в «Избранных» список показывает все ★,
   * в остальных разделах — видимый список.
   *
   * Пустой массив означает «показывать нечего»: вызывающий не должен
   * подменять его всеми станциями.
   */
  function getRandomPool() {
    if (state.ui.layout === "console") return getVisibleStations();
    return getPanelStations();
  }

  /** Копия списка источников станции: [{url, bitrate}] в порядке ввода. */
  const getStationSources = function (station) {
    if (!station || !Array.isArray(station.sources)) return [];
    return station.sources.map(function (source) {
      return { url: source.url, bitrate: normalizeStationBitrate(source.bitrate) };
    });
  };

  /** URL источников в порядке ввода (для проверки доступности). */
  const getStationUrls = function (station) {
    return getStationSources(station).map(function (source) { return source.url; });
  };

  /**
   * Порядок воспроизведения: индексы источников по убыванию битрейта.
   * При равном битрейте сохраняется порядок ввода. Источники без битрейта
   * (0) идут последними.
   *
   * Качество и экономия трафика (F2) — порядок применяется БЕЗ изменения
   * `station.sources` и соответствия health (`probes[i]` остаётся привязан
   * к исходному индексу источника):
   *  • mode "limit": источники с bitrate > limitKbps исключаются из начала
   *    (в конец как крайний fallback, при попытке воспроизведения приходит
   *    предупреждение); порядок в пределах лимита — по убыванию битрейта;
   *  • mode "manual": выбранный URL ставится первым, далее остальные
   *    по убыванию битрейта;
   *  • mode "auto": прежнее поведение (лучший по битрейту первым).
   */
  const getPlaybackOrder = function (station) {
    const sources = getStationSources(station);
    const order = sources
      .map(function (source, index) { return index; })
      .sort(function (a, b) {
        const diff = (sources[b].bitrate || 0) - (sources[a].bitrate || 0);
        return diff !== 0 ? diff : a - b;
      });

    const quality = state.ui.quality;

    if (quality.mode === "manual" && quality.manualUrl) {
      const manualIndex = order.findIndex(function (index) {
        return sources[index].url === quality.manualUrl;
      });
      if (manualIndex !== -1) {
        const picked = order.splice(manualIndex, 1)[0];
        order.unshift(picked);
      }
      return order;
    }

    if (quality.mode === "limit" && quality.limitKbps > 0) {
      const limit = quality.limitKbps;
      // В пределах лимита — по убыванию битрейта (неизвестный (0) считается
      // «не выше лимита» и идёт последним в этой группе).
      const inLimit = order.filter(function (index) {
        return (sources[index].bitrate || 0) <= limit;
      });
      // Выше лимита — «крайний fallback» в конце: ближайший к лимиту
      // первым (по возрастанию битрейта), чтобы вынужденный выход за
      // лимит стоил как можно меньше трафика.
      const overLimit = order
        .filter(function (index) {
          return (sources[index].bitrate || 0) > limit;
        })
        .sort(function (a, b) {
          const diff = (sources[a].bitrate || 0) - (sources[b].bitrate || 0);
          return diff !== 0 ? diff : a - b;
        });
      // Если в пределах лимита пусто — используются выше-лимитные
      // (потребитель обязан явно предупредить о выходе за лимит).
      return inLimit.length ? inLimit.concat(overLimit) : overLimit;
    }

    return order;
  };

  /** Источники в порядке воспроизведения: [{url, bitrate, index}]. */
  const getPlaybackSources = function (station) {
    const sources = getStationSources(station);
    return getPlaybackOrder(station).map(function (index) {
      return { url: sources[index].url, bitrate: sources[index].bitrate, index: index };
    });
  };

  /**
   * План качества для станции (F2): что произойдёт при воспроизведении.
   * Возвращает { mode, limitKbps, manualUrl, inLimit, overLimit, overLimitOnly,
   * selectedUrl } — только чтение, без изменения station.sources.
   * overLimitOnly = true, когда в пределах лимита источников нет вообще
   * (плеер будет вынужден выйти за лимит — UI/тост обязаны предупредить).
   */
  const getQualityPlan = function (station) {
    const quality = state.ui.quality;
    const sources = getStationSources(station);

    if (quality.mode === "manual") {
      return {
        mode: "manual",
        limitKbps: 0,
        manualUrl: quality.manualUrl,
        inLimit: [],
        overLimit: [],
        overLimitOnly: false,
        selectedUrl: quality.manualUrl,
      };
    }

    if (quality.mode === "limit" && quality.limitKbps > 0) {
      const limit = quality.limitKbps;
      const inLimit = sources.filter(function (source) {
        return (source.bitrate || 0) <= limit;
      });
      const overLimit = sources.filter(function (source) {
        return (source.bitrate || 0) > limit;
      });
      return {
        mode: "limit",
        limitKbps: limit,
        manualUrl: null,
        inLimit: inLimit,
        overLimit: overLimit,
        overLimitOnly: inLimit.length === 0 && overLimit.length > 0,
        selectedUrl: null,
      };
    }

    return {
      mode: "auto",
      limitKbps: 0,
      manualUrl: null,
      inLimit: sources,
      overLimit: [],
      overLimitOnly: false,
      selectedUrl: null,
    };
  };

  /** Максимальный битрейт среди источников станции (0 — не указан). */
  const getStationBitrate = function (station) {
    return getStationSources(station).reduce(function (max, source) {
      return Math.max(max, source.bitrate || 0);
    }, 0);
  };

  function getHealth(stationId) {
    return state.health[stationId] || null;
  }

  function getHealthSummary() {
    const summary = {
      total: state.stations.length,
      checked: 0,
      online: 0,
      fallbackOnly: 0,
      offline: 0,
    };

    state.stations.forEach(function (station) {
      const health = state.health[station.id];
      if (!health) return;
      summary.checked += 1;

      const sources = getStationSources(station);
      const probes = Array.isArray(health.sources) ? health.sources : [];
      const bestBitrate = getStationBitrate(station);
      const anyOk = probes.some(function (probe) { return probe && probe.ok; });
      // «Онлайн» — когда доступен лучший по битрейту источник. Если таких
      // несколько (равный битрейт), достаточно любого из них.
      const bestOk = probes.some(function (probe, index) {
        return probe && probe.ok && (sources[index] ? sources[index].bitrate : 0) === bestBitrate;
      });

      if (bestOk) summary.online += 1;
      else if (anyOk) summary.fallbackOnly += 1;
      else summary.offline += 1;
    });

    return summary;
  }

  /* ------------------------------------------------------------------------
     Станции
     ------------------------------------------------------------------------ */

  /** Входные источники: новый формат (sources) или старый (primary/fallbacks). */
  function inputSourceList(source) {
    if (Array.isArray(source.sources)) {
      return source.sources.map(function (item) {
        if (typeof item === "string") return { url: item, bitrate: "" };
        return {
          url: item && typeof item.url === "string" ? item.url : "",
          bitrate: item ? item.bitrate : "",
        };
      });
    }

    const list = [];
    const primary = typeof source.primary === "string" ? source.primary.trim() : "";
    if (primary) list.push({ url: primary, bitrate: source.bitrate });
    const fallbacks = Array.isArray(source.fallbacks)
      ? source.fallbacks
      : utils.parseUrlList(source.fallbacks);
    fallbacks.forEach(function (url) {
      list.push({ url: url, bitrate: source.bitrate });
    });
    return list;
  }

  function validateStationInput(input, excludeId) {
    const source = input || {};
    const errors = {};

    const name = cleanText(source.name, config.limits.stationNameLength);
    if (!name) {
      errors.name = "Введите название станции";
    } else if (state.stations.some(function (station) {
      return station.id !== excludeId &&
        station.name.toLowerCase() === name.toLowerCase();
    })) {
      errors.name = "Станция с таким названием уже есть";
    }

    const inputs = inputSourceList(source);

    if (!inputs.length) {
      errors.sources = "Добавьте хотя бы один источник";
    } else if (inputs.length > config.audio.maxSources) {
      errors.sources = "Не больше " + config.audio.maxSources + " источников";
    }

    const seen = new Set();
    const sources = [];

    inputs.forEach(function (item, index) {
      const key = "sources." + index;
      const url = String(item.url || "").trim();
      const rawBitrate = item.bitrate;
      const rawText = rawBitrate === null || rawBitrate === undefined ? "" : String(rawBitrate).trim();
      const bitrate = utils.normalizeBitrate(rawBitrate);
      // Пустое поле и явный 0 означают «битрейт неизвестен».
      const hasBitrate = rawText !== "" && rawText !== "0";

      if (!url) {
        errors[key + ".url"] = "Введите адрес потока";
        return;
      }
      if (!utils.isHttpUrl(url)) {
        errors[key + ".url"] = "Нужен полный http(s)-адрес";
        return;
      }
      if (seen.has(url)) {
        errors[key + ".url"] = "Этот адрес уже есть в списке";
        return;
      }
      seen.add(url);

      const foreign = state.stations.find(function (station) {
        if (station.id === excludeId) return false;
        return getStationSources(station).some(function (item) { return item.url === url; });
      });
      if (foreign) {
        errors[key + ".url"] = "Этот поток уже добавлен у станции «" + foreign.name + "»";
      }

      if (hasBitrate &&
          (!bitrate || bitrate < config.audio.minBitrate || bitrate > config.audio.maxBitrate)) {
        errors[key + ".bitrate"] = "Целое число " +
          config.audio.minBitrate + "–" + config.audio.maxBitrate + " кбит/с";
      }

      sources.push({
        url: url,
        bitrate: bitrate
          ? utils.clamp(bitrate, config.audio.minBitrate, config.audio.maxBitrate)
          : 0,
      });
    });

    const genre = cleanText(source.genre, config.limits.genreLength);
    const emoji = cleanText(source.emoji, config.limits.emojiLength);
    const groupId = source.groupId ? String(source.groupId) : "";

    if (groupId && !getGroup(groupId)) {
      errors.groupId = "Группа не найдена";
    }

    return {
      ok: Object.keys(errors).length === 0,
      errors: errors,
      value: {
        name: name,
        genre: genre || "Без жанра",
        emoji: cleanEmoji(emoji),
        sources: sources,
        groupId: groupId,
      },
    };
  }

  function addStation(input) {
    if (state.stations.length >= config.limits.stations) {
      return { ok: false, errors: { general: "Достигнут лимит станций" } };
    }

    const check = validateStationInput(input);
    if (!check.ok) return check;

    const used = new Set(state.stations.map(function (station) { return station.id; }));
    const station = {
      id: uniqueId(utils.slugify(check.value.name), used),
      name: check.value.name,
      genre: check.value.genre,
      emoji: check.value.emoji,
      sources: check.value.sources.map(function (source) {
        return { url: source.url, bitrate: source.bitrate };
      }),
    };

    state.stations.push(station);

    if (check.value.groupId) {
      moveStationToGroup(station.id, check.value.groupId, false);
    }

    emit("stations");
    if (check.value.groupId) emit("groups");
    save();
    return { ok: true, station: station, errors: {} };
  }

  function updateStation(id, input) {
    const index = getStationIndex(id);
    if (index === -1) {
      return { ok: false, errors: { general: "Станция не найдена" } };
    }

    const check = validateStationInput(input, id);
    if (!check.ok) return check;

    const previous = state.stations[index];
    const next = {
      id: previous.id,
      name: check.value.name,
      genre: check.value.genre,
      emoji: check.value.emoji,
      sources: check.value.sources.map(function (source) {
        return { url: source.url, bitrate: source.bitrate };
      }),
    };

    state.stations[index] = next;

    const currentGroup = getGroupOfStation(id);
    const targetGroupId = check.value.groupId || null;
    if ((currentGroup ? currentGroup.id : null) !== targetGroupId) {
      moveStationToGroup(id, targetGroupId, false);
      emit("groups");
    }

    emit("stations");
    save();

    return {
      ok: true,
      station: next,
      errors: {},
      streamChanged: getStationUrls(previous).join("\n") !== getStationUrls(next).join("\n"),
    };
  }

  function removeStation(id) {
    const station = findStation(id);
    if (!station) return false;

    state.stations = state.stations.filter(function (item) { return item.id !== id; });
    state.favorites.delete(id);
    delete state.health[id];
    state.groups.forEach(function (group) {
      group.stationIds = group.stationIds.filter(function (sid) { return sid !== id; });
    });
    const hadRecent = state.recent.some(function (entry) { return entry.id === id; });
    if (hadRecent) {
      state.recent = state.recent.filter(function (entry) { return entry.id !== id; });
    }

    // Радиокнопки 1–9 (F15): удаление станции освобождает её слот.
    let hadHotkey = false;
    const hotkeys = {};
    Object.keys(state.ui.stationHotkeys).forEach(function (digit) {
      if (state.ui.stationHotkeys[digit] === id) {
        hadHotkey = true;
        return;
      }
      hotkeys[digit] = state.ui.stationHotkeys[digit];
    });
    if (hadHotkey) {
      state.ui = Object.assign({}, state.ui, { stationHotkeys: hotkeys });
    }

    if (state.playback.stationId === id) {
      setPlayback({
        status: "idle",
        stationId: null,
        urlIndex: 0,
        url: "",
        bitrate: null,
        sourceLabel: "",
        isPlaying: false,
        error: null,
      });
    }

    emit("stations");
    emit("favorites");
    emit("groups");
    emit("health");
    if (hadRecent) emit("recent");
    if (hadHotkey) emit("ui");
    save();
    return true;
  }

  /* ------------------------------------------------------------------------
     Отмена удаления станции и группы (снимок → восстановление)
     ------------------------------------------------------------------------ */

  function cloneHealth(health) {
    if (!health || typeof health !== "object") return null;
    return {
      sources: (Array.isArray(health.sources) ? health.sources : []).map(function (probe) {
        if (!probe || typeof probe !== "object") return { ok: false, reason: null };
        return { ok: Boolean(probe.ok), reason: probe.reason == null ? null : probe.reason };
      }),
      checkedAt: Number(health.checkedAt) || 0,
    };
  }

  /** Снимок станции до удаления: место в списках, группа, ★, недавние, health. */
  function createStationSnapshot(stationId) {
    const station = findStation(stationId);
    if (!station) return null;

    const group = getGroupOfStation(stationId);
    const favoriteList = Array.from(state.favorites);
    const recentIndex = state.recent.findIndex(function (entry) { return entry.id === stationId; });

    return {
      station: {
        id: station.id,
        name: station.name,
        genre: station.genre,
        emoji: station.emoji,
        sources: station.sources.map(function (source) {
          return { url: source.url, bitrate: source.bitrate };
        }),
      },
      index: getStationIndex(stationId),
      groupId: group ? group.id : null,
      groupIndex: group ? group.stationIds.indexOf(stationId) : -1,
      favoriteIndex: favoriteList.indexOf(stationId),
      recentIndex: recentIndex,
      recent: recentIndex === -1 ? null : { id: stationId, at: state.recent[recentIndex].at },
      health: cloneHealth(state.health[stationId]),
      wasCurrent: state.playback.stationId === stationId,
    };
  }

  /**
   * Возвращает удалённую станцию из снимка. Не перезаписывает конфликты:
   * если id/имя/URL уже заняты (например, успели добавить другую станцию),
   * возвращает {ok:false, errors}. Место в группе/избранном/недавних
   * восстанавливается, если контейнер ещё существует.
   */
  function restoreStation(snapshot) {
    if (!snapshot || !snapshot.station) {
      return { ok: false, errors: { general: "Нет данных станции для возврата" } };
    }
    if (state.stations.length >= config.limits.stations) {
      return { ok: false, errors: { general: "Достигнут лимит станций" } };
    }

    const raw = snapshot.station;
    const id = typeof raw.id === "string" ? raw.id : "";
    if (!id || !isValidId(id)) {
      return { ok: false, errors: { general: "Некорректный id станции" } };
    }
    if (findStation(id)) {
      return { ok: false, errors: { general: "Станция с таким id уже есть" } };
    }

    const check = validateStationInput({
      name: raw.name,
      genre: raw.genre,
      emoji: raw.emoji,
      sources: raw.sources,
      groupId: "",
    });
    if (!check.ok) return check;

    const station = {
      id: id,
      name: check.value.name,
      genre: check.value.genre,
      emoji: check.value.emoji,
      sources: check.value.sources,
    };

    const stationIndex = Math.max(0, Math.min(Number(snapshot.index) || 0, state.stations.length));
    state.stations.splice(stationIndex, 0, station);

    let groupRestored = false;
    if (snapshot.groupId && Number(snapshot.groupIndex) >= 0) {
      const group = getGroup(snapshot.groupId);
      const inAnyGroup = state.groups.some(function (item) {
        return item.stationIds.indexOf(id) !== -1;
      });
      if (group && !inAnyGroup) {
        const groupIndex = Math.max(0, Math.min(Number(snapshot.groupIndex) || 0, group.stationIds.length));
        group.stationIds.splice(groupIndex, 0, id);
        groupRestored = true;
      }
    }

    let favoriteRestored = false;
    if (Number(snapshot.favoriteIndex) >= 0) {
      const list = Array.from(state.favorites);
      if (list.indexOf(id) === -1) {
        const favoriteIndex = Math.max(0, Math.min(Number(snapshot.favoriteIndex) || 0, list.length));
        list.splice(favoriteIndex, 0, id);
        state.favorites = new Set(list);
        favoriteRestored = true;
      }
    }

    let recentRestored = false;
    if (snapshot.recent && !state.recent.some(function (entry) { return entry.id === id; })) {
      const recentIndex = Math.max(0, Math.min(Number(snapshot.recentIndex) || 0, state.recent.length));
      state.recent.splice(recentIndex, 0, {
        id: id,
        at: Number(snapshot.recent.at) || 0,
      });
      if (state.recent.length > config.limits.recent) {
        state.recent = state.recent.slice(0, config.limits.recent);
      }
      recentRestored = true;
    }

    const healthRestored = Boolean(snapshot.health);
    if (healthRestored) state.health[id] = cloneHealth(snapshot.health);

    emit("stations");
    if (groupRestored) emit("groups");
    if (favoriteRestored) emit("favorites");
    if (recentRestored) emit("recent");
    if (healthRestored) emit("health");

    if (snapshot.wasCurrent && state.playback.stationId === null && state.playback.status === "idle") {
      setPlayback({
        stationId: id,
        urlIndex: 0,
        bitrate: null,
        sourceLabel: "",
        error: null,
      });
    }

    save();
    return { ok: true, station: station, errors: {} };
  }

  /* ------------------------------------------------------------------------
     Избранное
     ------------------------------------------------------------------------ */

  function toggleFavorite(stationId) {
    if (!findStation(stationId)) return false;
    if (state.favorites.has(stationId)) {
      state.favorites.delete(stationId);
    } else {
      state.favorites.add(stationId);
    }
    emit("favorites");
    emit("stations");
    save();
    return state.favorites.has(stationId);
  }

  function clearFavorites() {
    if (state.favorites.size === 0) return;
    state.favorites.clear();
    emit("favorites");
    emit("stations");
    save();
  }

  /**
   * Переставляет элемент внутри списка id: sourceId к targetId (before/after).
   * targetId === null — в конец. Возвращает новый массив или null.
   */
  function reorderIds(ids, sourceId, targetId, place) {
    const from = ids.indexOf(sourceId);
    if (from === -1) return null;

    const rest = ids.filter(function (id) { return id !== sourceId; });

    if (targetId === null || targetId === undefined) {
      rest.push(sourceId);
      return rest;
    }
    if (targetId === sourceId) return null;

    const target = rest.indexOf(targetId);
    if (target === -1) return null;

    rest.splice(place === "after" ? target + 1 : target, 0, sourceId);
    return rest;
  }

  /** Порядок избранного = порядок вставки в Set. */
  function moveFavorite(stationId, targetId, place) {
    if (!findStation(stationId)) return false;
    if (!state.favorites.has(stationId)) return false;
    if (targetId !== null && targetId !== undefined && !state.favorites.has(targetId)) return false;

    const next = reorderIds(Array.from(state.favorites), stationId, targetId, place);
    if (!next) return false;

    state.favorites = new Set(next);
    emit("favorites");
    emit("stations");
    save();
    return true;
  }

  /* ------------------------------------------------------------------------
     Группы
     ------------------------------------------------------------------------ */

  function validateGroupInput(input, excludeId) {
    const source = input || {};
    const errors = {};
    const name = cleanText(source.name, config.limits.groupNameLength);

    if (!name) {
      errors.name = "Введите название группы";
    } else if (state.groups.some(function (group) {
      return group.id !== excludeId &&
        group.name.toLowerCase() === name.toLowerCase();
    })) {
      errors.name = "Группа с таким названием уже есть";
    }

    const requested = Array.isArray(source.stationIds) ? source.stationIds : [];
    const seen = new Set();
    const stationIds = requested.filter(function (sid) {
      if (typeof sid !== "string" || seen.has(sid) || !findStation(sid)) return false;
      seen.add(sid);
      return true;
    });

    return { ok: Object.keys(errors).length === 0, errors: errors, value: { name: name, stationIds: stationIds } };
  }

  /**
   * Внутреннее перемещение станции. Без событий и сохранения.
   */
  function moveStationToGroup(stationId, groupId, shouldSave) {
    state.groups.forEach(function (group) {
      group.stationIds = group.stationIds.filter(function (sid) { return sid !== stationId; });
    });
    if (groupId) {
      const target = getGroup(groupId);
      if (target) target.stationIds.push(stationId);
    }
    if (shouldSave) save();
  }

  function assignStationToGroup(stationId, groupId) {
    if (!findStation(stationId)) return false;
    if (groupId && !getGroup(groupId)) return false;
    moveStationToGroup(stationId, groupId || null, false);
    emit("groups");
    emit("stations");
    save();
    return true;
  }

  function removeStationFromGroup(stationId, groupId) {
    const group = getGroup(groupId);
    if (!group) return false;
    const before = group.stationIds.length;
    group.stationIds = group.stationIds.filter(function (sid) { return sid !== stationId; });
    if (group.stationIds.length === before) return false;
    emit("groups");
    emit("stations");
    save();
    return true;
  }

  /** Перестановка станции внутри группы (порядок = group.stationIds). */
  function moveGroupStation(groupId, stationId, targetId, place) {
    const group = getGroup(groupId);
    if (!group) return false;
    if (group.stationIds.indexOf(stationId) === -1) return false;

    const hasTarget = targetId !== null && targetId !== undefined;
    if (hasTarget && group.stationIds.indexOf(targetId) === -1) return false;

    const next = reorderIds(group.stationIds, stationId, hasTarget ? targetId : null, place);
    if (!next) return false;

    group.stationIds = next;
    emit("groups");
    emit("stations");
    save();
    return true;
  }

  /** Перестановка групп (порядок = state.groups). */
  function moveGroup(groupId, targetId, place) {
    const idList = state.groups.map(function (group) { return group.id; });
    if (idList.indexOf(groupId) === -1) return false;
    if (targetId !== null && targetId !== undefined && idList.indexOf(targetId) === -1) return false;

    const next = reorderIds(idList, groupId, targetId, place);
    if (!next) return false;

    const byId = new Map(state.groups.map(function (group) { return [group.id, group]; }));
    state.groups = next.map(function (id) { return byId.get(id); });
    emit("groups");
    emit("stations");
    save();
    return true;
  }

  function addGroup(input) {
    if (state.groups.length >= config.limits.groups) {
      return { ok: false, errors: { general: "Достигнут лимит групп" } };
    }

    const check = validateGroupInput(input);
    if (!check.ok) return check;

    const used = new Set(state.groups.map(function (group) { return group.id; }));
    const group = {
      id: uniqueId(utils.uid("group"), used),
      name: check.value.name,
      stationIds: check.value.stationIds.slice(),
    };

    // Станции, добавленные в новую группу, покидают прежние.
    state.groups.forEach(function (existing) {
      existing.stationIds = existing.stationIds.filter(function (sid) {
        return group.stationIds.indexOf(sid) === -1;
      });
    });

    state.groups.push(group);
    emit("groups");
    emit("stations");
    save();
    return { ok: true, group: group, errors: {} };
  }

  function updateGroup(id, input) {
    const group = getGroup(id);
    if (!group) return { ok: false, errors: { general: "Группа не найдена" } };

    const check = validateGroupInput(input, id);
    if (!check.ok) return check;

    const nextIds = new Set(check.value.stationIds);
    state.groups.forEach(function (other) {
      if (other.id === id) return;
      other.stationIds = other.stationIds.filter(function (sid) { return !nextIds.has(sid); });
    });

    group.name = check.value.name;
    // Ручной порядок группы важнее порядка чекбоксов (D7): чекбоксы меняют
    // только состав — снятые станции убираются, новые дописываются в конец,
    // прежние участники сохраняют свои позиции. Явная перестановка
    // по-прежнему выполняется через moveGroupStation.
    const requested = check.value.stationIds;
    const kept = group.stationIds.filter(function (sid) { return nextIds.has(sid); });
    const appended = requested.filter(function (sid) { return kept.indexOf(sid) === -1; });
    group.stationIds = kept.concat(appended);

    emit("groups");
    emit("stations");
    save();
    return { ok: true, group: group, errors: {} };
  }

  function deleteGroup(id) {
    const group = getGroup(id);
    if (!group) return false;

    state.groups = state.groups.filter(function (item) { return item.id !== id; });

    // Удалённая группа не должна оставаться в навигации: «группа» без
    // валидного groupId вырождается во «Все станции», «недавние» теряют
    // только фильтр группы (§11.4).
    if (state.nav.groupId === id) {
      setNav({ scope: state.nav.scope === "group" ? "all" : state.nav.scope, groupId: null });
    }

    emit("groups");
    emit("stations");
    save();
    return true;
  }

  /** Снимок группы до удаления: имя, состав и место в списке групп. */
  function createGroupSnapshot(groupId) {
    const group = getGroup(groupId);
    if (!group) return null;
    return {
      group: {
        id: group.id,
        name: group.name,
        stationIds: group.stationIds.slice(),
      },
      index: state.groups.indexOf(group),
    };
  }

  /**
   * Возвращает удалённую группу из снимка. Станции, которых уже нет или
   * которые успели попасть в другую группу, не забираются (инвариант
   * «станция максимум в одной группе»). Конфликт id/имени — {ok:false}.
   */
  function restoreGroup(snapshot) {
    if (!snapshot || !snapshot.group) {
      return { ok: false, errors: { general: "Нет данных группы для возврата" } };
    }
    if (state.groups.length >= config.limits.groups) {
      return { ok: false, errors: { general: "Достигнут лимит групп" } };
    }

    const raw = snapshot.group;
    const id = typeof raw.id === "string" ? raw.id : "";
    if (!id || !isValidId(id)) {
      return { ok: false, errors: { general: "Некорректный id группы" } };
    }
    if (getGroup(id)) {
      return { ok: false, errors: { general: "Группа с таким id уже есть" } };
    }

    const check = validateGroupInput({ name: raw.name, stationIds: [] });
    if (!check.ok) return check;

    const stationIds = (Array.isArray(raw.stationIds) ? raw.stationIds : []).filter(function (sid) {
      if (typeof sid !== "string" || !findStation(sid)) return false;
      return !state.groups.some(function (group) {
        return group.stationIds.indexOf(sid) !== -1;
      });
    });

    const group = {
      id: id,
      name: check.value.name,
      stationIds: stationIds,
    };
    const index = Math.max(0, Math.min(Number(snapshot.index) || 0, state.groups.length));
    state.groups.splice(index, 0, group);

    emit("groups");
    emit("stations");
    save();
    return { ok: true, group: group, errors: {} };
  }

  /* ------------------------------------------------------------------------
     Навигация (T04, §11.4): state.nav — источник, filters/view — проекции
     ------------------------------------------------------------------------ */

  /**
   * Допустимые области навигации (§11.4).
   * B21: «Настройки пульта» и «Статистика» в «Пульте» — полноценные состояния
   * навигации (как категории), а не разовые панельные слои.
   */
  const NAV_SCOPES = ["all", "favorites", "recent", "group", "equalizer", "recordings",
    "settings", "stats"];
  /** Потолок запроса — как у прежнего setFilters (state.js:2387). */
  const NAV_QUERY_MAX = 60;

  /** Дефолтная навигация: «Все станции», без группы и поиска. */
  function createNav() {
    return { scope: "all", groupId: null, query: "", workingOnly: false };
  }

  /** Копия NavState (наружу отдаём только копии, как filters раньше). */
  function copyNav(nav) {
    const source = nav && typeof nav === "object" ? nav : createNav();
    return {
      scope: NAV_SCOPES.indexOf(source.scope) !== -1 ? source.scope : "all",
      groupId: typeof source.groupId === "string" && source.groupId ? source.groupId : null,
      query: typeof source.query === "string" ? source.query : "",
      workingOnly: Boolean(source.workingOnly),
    };
  }

  /**
   * Нормализация NavState (§11.4): допустимый scope; groupId существует и
   * только у «группы»/«недавних»; query ≤ 60; workingOnly — boolean.
   * «Группа» без валидной группы вырождается во «Все станции».
   * У equalizer/recordings фильтры сброшены (инвариант §11.4). B21:
   * settings/stats — «страницы» «Пульта», группа им не нужна.
   */
  function normalizeNav(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const nav = {
      scope: NAV_SCOPES.indexOf(source.scope) !== -1 ? source.scope : "all",
      groupId: typeof source.groupId === "string" && source.groupId && getGroup(source.groupId)
        ? source.groupId
        : null,
      query: cleanText(source.query, NAV_QUERY_MAX),
      workingOnly: Boolean(source.workingOnly),
    };
    if (nav.scope === "group" && !nav.groupId) nav.scope = "all";
    if (nav.scope === "all" || nav.scope === "favorites" ||
        nav.scope === "equalizer" || nav.scope === "recordings" ||
        nav.scope === "settings" || nav.scope === "stats") {
      nav.groupId = null;
    }
    if (nav.scope === "equalizer" || nav.scope === "recordings") {
      nav.query = "";
      nav.workingOnly = false;
    }
    return nav;
  }

  /**
   * Проекция nav → filters (чистая функция, §11.4). Совместимость со старым
   * кодом: getVisibleStations и другие читают state.filters как раньше.
   */
  function deriveFilters(nav) {
    const source = nav && typeof nav === "object" ? nav : createNav();
    const scope = NAV_SCOPES.indexOf(source.scope) !== -1 ? source.scope : "all";
    return {
      favoritesOnly: scope === "favorites",
      workingOnly: Boolean(source.workingOnly),
      recentOnly: scope === "recent",
      groupId: typeof source.groupId === "string" && source.groupId ? source.groupId : null,
      query: typeof source.query === "string" ? source.query : "",
    };
  }

  /**
   * Проекция nav → view (чистая функция, §11.4). Никогда не возвращает
   * "console": компоновка — не навигация.
   */
  function deriveView(nav) {
    const scope = nav && NAV_SCOPES.indexOf(nav.scope) !== -1 ? nav.scope : "all";
    if (scope === "favorites") return "favorites";
    if (scope === "equalizer") return "equalizer";
    if (scope === "recordings") return "recordings";
    return "stations";
  }

  /** Память навигации представлений из снимка: console/cards с дефолтами. */
  function normalizeNavMemory(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const memory = {};
    config.layouts.forEach(function (layoutId) {
      const entry = source[layoutId];
      // Совместимость: «Карточки» могут помнить вкладку ({view}) — переводим
      // её в эквивалентный scope; полноценный NavState читается как есть.
      if (entry && typeof entry === "object" && entry.scope === undefined &&
          typeof entry.view === "string") {
        memory[layoutId] = normalizeNav({
          scope: entry.view === "favorites" ? "favorites"
            : entry.view === "equalizer" ? "equalizer"
              : entry.view === "recordings" ? "recordings" : "all",
        });
        return;
      }
      memory[layoutId] = normalizeNav(entry);
    });
    return memory;
  }

  /** Копия текущей навигации. */
  function getNav() {
    return copyNav(state.nav);
  }

  /**
   * Единственная точка записи навигации (§11.4): нормализация → filters =
   * deriveFilters(nav), view = deriveView(nav) для equalizer/recordings
   * (вкладки «Карточек» проецируются на переходах представлений, см. T02),
   * emit("filters"), emit("view") только при смене, save().
   */
  function setNav(patch) {
    const source = patch && typeof patch === "object" ? patch : {};
    const next = normalizeNav(Object.assign({}, state.nav, source));
    state.nav = next;
    state.filters = deriveFilters(next);
    emit("filters");
    if (next.scope === "equalizer" || next.scope === "recordings") {
      const nextView = deriveView(next);
      if (state.view !== nextView) {
        state.view = nextView;
        emit("view");
      }
    }
    save();
    return getNav();
  }

  /**
   * @deprecated 2026-12-22 (T17): оставлен как совместимый алиас — на него
   * ещё опираются js/ui/stations.js (3 вызова) и tests/nav-model.test.js;
   * внутренний код state.js сам setFilters не вызывает. Новый код — setNav.
   *
   * Алиас setNav для старого кода (§11.4): патч в языке filters переводится
   * в nav. Приоритет при конфликте: recentOnly > favoritesOnly > groupId >
   * все станции (зафиксировано в T04, п.4).
   */
  function setFilters(patch) {
    const source = patch && typeof patch === "object" ? patch : {};
    const current = deriveFilters(state.nav);
    const next = Object.assign({}, current, source);
    const navPatch = {
      query: next.query,
      workingOnly: next.workingOnly,
      groupId: null,
      scope: "all",
    };
    if (next.recentOnly) {
      navPatch.scope = "recent";
      navPatch.groupId = next.groupId || null;
    } else if (next.favoritesOnly) {
      navPatch.scope = "favorites";
    } else if (next.groupId && getGroup(next.groupId)) {
      navPatch.scope = "group";
      navPatch.groupId = next.groupId;
    }
    setNav(navPatch);
    return state.filters;
  }

  /** Сброс навигации к дефолту; возвращает NavState (§11.4). */
  function clearFilters() {
    setNav(createNav());
    return getNav();
  }

  /** Память навигации компоновки: копия ui.nav[layoutId] или null. */
  function getNavMemory(layoutId) {
    const id = typeof layoutId === "string" ? layoutId : "";
    if (!id || !state.ui.nav || !state.ui.nav[id]) return null;
    return copyNav(normalizeNav(state.ui.nav[id]));
  }

  /** Сохранить точку навигации компоновки в ui.nav (§11.4). */
  function setNavMemory(layoutId, nav) {
    const id = typeof layoutId === "string" ? layoutId : "";
    if (!id || config.layouts.indexOf(id) === -1) return;
    if (!state.ui.nav || typeof state.ui.nav !== "object") state.ui.nav = {};
    state.ui.nav[id] = normalizeNav(nav);
    save();
  }

  /* ------------------------------------------------------------------------
     Недавние станции
     ------------------------------------------------------------------------ */

  /**
   * Отмечает станцию как недавно включённую: переносит её в начало истории
   * без дублей и обрезает до `config.limits.recent`. Вызывается из setPlayback
   * при переходе в статус playing; повторный playing той же станции лишь
   * обновляет отметку времени, не меняя порядок.
   */
  function markStationPlayed(stationId) {
    if (!findStation(stationId)) return state.recent;

    const at = Date.now();
    const index = state.recent.findIndex(function (entry) { return entry.id === stationId; });

    if (index === 0) {
      state.recent = [{ id: stationId, at: at }].concat(state.recent.slice(1));
      save();
      return state.recent;
    }

    const rest = state.recent.filter(function (entry) { return entry.id !== stationId; });
    state.recent = [{ id: stationId, at: at }]
      .concat(rest)
      .slice(0, config.limits.recent);
    emit("recent");
    save();
    return state.recent;
  }

  /** Станции недавних в порядке прослушивания (новые первыми). */
  function getRecentStations() {
    return state.recent
      .map(function (entry) { return findStation(entry.id); })
      .filter(Boolean);
  }

  function clearRecent() {
    if (!state.recent.length) return;
    state.recent = [];
    emit("recent");
    save();
  }

  /* ------------------------------------------------------------------------
     Воспроизведение
     ------------------------------------------------------------------------ */

  function setPlayback(patch) {
    state.playback = Object.assign({}, state.playback, patch || {});
    if (state.playback.status === "playing" && state.playback.stationId) {
      markStationPlayed(state.playback.stationId);
    }
    emit("playback", state.playback);
    return state.playback;
  }

  /* ------------------------------------------------------------------------
     Громкость и эквалайзер
     ------------------------------------------------------------------------ */

  function setVolume(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return state.volume;
    state.volume = utils.clamp(numeric, 0, 1);
    emit("volume");
    save();
    return state.volume;
  }

  function toggleMute() {
    state.muted = !state.muted;
    emit("volume");
    save();
    return state.muted;
  }

  function setEqGain(index, gain) {
    if (index < 0 || index >= state.eqGains.length) return;
    const numeric = Number(gain);
    const value = Number.isFinite(numeric) ? utils.clamp(numeric, -20, 20) : 0;
    if (state.eqGains[index] === value) return;

    state.eqGains = state.eqGains.slice();
    state.eqGains[index] = value;
    state.eqPreset = defaults.findPreset(state.eqGains) || "custom";

    emit("eq");
    save();
    return state.eqGains;
  }

  /**
   * Предусиление EQ (−12…0 дБ): общий ослабляющий gain перед полосами.
   * Клампит вход, публикаует событие eq и возвращает фактическое значение.
   */
  function setEqPreamp(value) {
    const clamped = defaults.normalizeEqPreamp(value);
    if (state.eqPreamp === clamped) return state.eqPreamp;

    state.eqPreamp = clamped;
    emit("eq");
    save();
    return state.eqPreamp;
  }

  function findCustomEqPreset(id) {
    return state.eqCustomPresets.find(function (preset) { return preset.id === id; }) || null;
  }

  function applyEqPreset(key) {
    const preset = defaults.eqPresets[key] || findCustomEqPreset(key);
    if (!preset) return false;

    state.eqGains = preset.gains.slice();
    state.eqPreset = key;
    // Встроенные пресеты не хранят предусиление — оно остаётся текущим;
    // свой пресет восстанавливает сохранённое значение.
    if (preset.preamp !== undefined) {
      state.eqPreamp = defaults.normalizeEqPreamp(preset.preamp);
    }
    emit("eq");
    save();
    return true;
  }

  function setEqGains(gains) {
    if (!Array.isArray(gains)) return false;
    const bandCount = defaults.eqBands.length;
    state.eqGains = new Array(bandCount).fill(0).map(function (_, index) {
      const numeric = Number(gains[index]);
      return Number.isFinite(numeric) ? utils.clamp(numeric, -20, 20) : 0;
    });
    state.eqPreset = defaults.findPreset(state.eqGains) || "custom";
    emit("eq");
    save();
    return true;
  }

  function resetEq() {
    state.eqPreamp = 0;
    return applyEqPreset("flat");
  }

  /**
   * Сохраняет текущие полосы как свой пресет. Одноимённый свой пресет
   * обновляется (updated:true), имя встроенного пресета занято.
   * Возвращает {ok, preset?, updated?, errors}.
   */
  function saveEqPreset(name) {
    const errors = {};
    const cleaned = cleanEqPresetName(name);

    if (!cleaned) {
      errors.name = "Введите название пресета";
      return { ok: false, errors: errors };
    }

    const lower = cleaned.toLowerCase();
    const builtin = Object.keys(defaults.eqPresets).some(function (key) {
      const preset = defaults.eqPresets[key];
      return key.toLowerCase() === lower ||
        String(preset.label || "").toLowerCase() === lower;
    });
    if (builtin) {
      errors.name = "Такое имя уже есть у встроенного пресета";
      return { ok: false, errors: errors };
    }

    const existing = state.eqCustomPresets.find(function (preset) {
      return preset.name.toLowerCase() === lower;
    });
    if (existing) {
      state.eqCustomPresets = state.eqCustomPresets.map(function (preset) {
        return preset.id === existing.id
          ? {
            id: preset.id,
            name: preset.name,
            gains: state.eqGains.slice(),
            preamp: state.eqPreamp,
          }
          : preset;
      });
      state.eqPreset = existing.id;
      emit("eq");
      save();
      return { ok: true, preset: existing, updated: true, errors: {} };
    }

    if (state.eqCustomPresets.length >= config.limits.eqCustomPresets) {
      errors.general = "Достигнут лимит своих пресетов (" +
        config.limits.eqCustomPresets + ")";
      return { ok: false, errors: errors };
    }

    const used = new Set(Object.keys(defaults.eqPresets));
    state.eqCustomPresets.forEach(function (preset) { used.add(preset.id); });
    const id = uniqueId("my-" + (utils.slugify(cleaned) || "preset"), used);
    const preset = { id: id, name: cleaned, gains: state.eqGains.slice(), preamp: state.eqPreamp };

    state.eqCustomPresets = state.eqCustomPresets.concat([preset]);
    state.eqPreset = id;
    emit("eq");
    save();
    return { ok: true, preset: preset, updated: false, errors: {} };
  }

  /** Удаляет свой пресет; активным становится совпавший встроенный или custom. */
  function removeEqPreset(id) {
    if (!findCustomEqPreset(id)) return false;

    state.eqCustomPresets = state.eqCustomPresets.filter(function (preset) {
      return preset.id !== id;
    });
    if (state.eqPreset === id) {
      state.eqPreset = defaults.findPreset(state.eqGains) || "custom";
    }
    emit("eq");
    save();
    return true;
  }

  /* ------------------------------------------------------------------------
     Проверка станций
     ------------------------------------------------------------------------ */

  function setHealth(stationId, result) {
    if (!stationId || !result || !findStation(stationId)) return;
    state.health[stationId] = Object.assign({ checkedAt: Date.now() }, result);
    emit("health");
  }

  function setHealthBatch(results) {
    Object.keys(results || {}).forEach(function (stationId) {
      if (findStation(stationId)) {
        state.health[stationId] = Object.assign({ checkedAt: Date.now() }, results[stationId]);
      }
    });
    emit("health");
  }

  function setHealthProgress(patch) {
    state.healthProgress = Object.assign({}, state.healthProgress, patch || {});
    emit("health:progress", state.healthProgress);
  }

  /* ------------------------------------------------------------------------
     Сеть и интерфейс
     ------------------------------------------------------------------------ */

  function setNetwork(patch) {
    state.network = Object.assign({}, state.network, patch || {});
    emit("network");
  }

  function setView(view) {
    if (config.views.indexOf(view) === -1 || state.view === view) return state.view;
    state.view = view;
    emit("view");
    save();
    return state.view;
  }

  /* ------------------------------------------------------------------------
     Фоны (только URL)
     ------------------------------------------------------------------------ */

  /**
   * Добавляет свой фон по ссылке.
   * @returns {{ok: true, background: object, duplicate?: boolean} |
   *           {ok: false, errors: {url?: string, name?: string, general?: string}}}
   */
  function addBackground(input) {
    const data = input && typeof input === "object" ? input : {};
    const errors = {};

    const url = typeof data.url === "string" ? data.url.trim() : "";
    const name = cleanText(data.name, config.limits.backgroundNameLength);

    if (!url) {
      errors.url = "Вставьте ссылку на изображение.";
    } else if (!utils.isHttpUrl(url)) {
      errors.url = "Нужна прямая ссылка http(s) на изображение.";
    } else if (url.length > config.limits.backgroundUrlLength) {
      errors.url = "Ссылка слишком длинная.";
    } else {
      const existing = listBackgrounds().find(function (background) {
        return background.url === url;
      });
      if (existing) return { ok: true, background: existing, duplicate: true };

      if (state.backgrounds.length >= config.limits.backgrounds) {
        errors.general = "В коллекции уже " + config.limits.backgrounds +
          " фонов — удалите лишние, чтобы добавить новый.";
      }
    }

    if (Object.keys(errors).length) return { ok: false, errors: errors };

    const displayName = name || deriveBackgroundName(url);
    const usedIds = new Set(listBackgrounds().map(function (background) { return background.id; }));
    const id = uniqueId(backgroundIdBase(displayName), usedIds);

    const background = {
      id: id,
      name: displayName,
      url: url,
      accent: normalizeHexColor(data.accent),
      accent2: normalizeHexColor(data.accent2),
      accent3: normalizeHexColor(data.accent3),
      ink: normalizeHexColor(data.ink),
    };

    state.backgrounds = state.backgrounds.concat(background);
    emit("backgrounds");
    save();

    return {
      ok: true,
      background: Object.assign({}, background, { builtin: false }),
    };
  }

  /** Удаляет свой фон. Если он был выбран — возвращает выбор к визуализации. */
  function removeBackground(id) {
    const index = state.backgrounds.findIndex(function (background) {
      return background.id === id;
    });
    if (index === -1) return { ok: false, removed: 0 };

    state.backgrounds = state.backgrounds.slice(0, index).concat(state.backgrounds.slice(index + 1));

    const selectionCleared = state.ui.wallpaper === id;
    if (selectionCleared) state.ui = Object.assign({}, state.ui, { wallpaper: "" });

    emit("backgrounds");
    if (selectionCleared) emit("ui");
    save();

    return { ok: true, removed: 1, selectionCleared: selectionCleared };
  }

  /** Выбор фона по id; неизвестный id и "" означают «без фона». */
  function setWallpaper(id) {
    const requested = typeof id === "string" ? id.trim() : "";
    const value = requested && findBackground(requested) ? requested : "";
    if (state.ui.wallpaper === value) return value;

    state.ui = Object.assign({}, state.ui, { wallpaper: value });
    emit("ui");
    save();
    return value;
  }

  function setBgEnabled(enabled) {
    state.ui = Object.assign({}, state.ui, { bgEnabled: Boolean(enabled) });
    emit("ui");
    save();
    return state.ui.bgEnabled;
  }

  /**
   * Засветление фона в светлой теме («Карточки»). Как setPerfMode: значение
   * приводится к boolean, emit `ui` и save — только при реальном изменении.
   * Возвращает фактическое значение.
   */
  function setBgLighten(enabled) {
    const next = Boolean(enabled);
    if (state.ui.bgLighten === next) return state.ui.bgLighten;
    state.ui = Object.assign({}, state.ui, { bgLighten: next });
    emit("ui");
    save();
    return state.ui.bgLighten;
  }

  function toggleBg() {
    return setBgEnabled(!state.ui.bgEnabled);
  }

  function setVisualizerMode(mode) {
    if (config.visualizerModes.indexOf(mode) === -1) return state.ui.mode;
    state.ui = Object.assign({}, state.ui, { mode: mode });
    emit("ui");
    save();
    return mode;
  }

  function setMiniMode(mode) {
    if (config.miniVisualizerModes.indexOf(mode) === -1) return state.ui.miniMode;
    state.ui = Object.assign({}, state.ui, { miniMode: mode });
    emit("ui");
    save();
    return mode;
  }

  function setStationView(view) {
    if (config.stationViews.indexOf(view) === -1) return state.ui.stationView;
    state.ui = Object.assign({}, state.ui, { stationView: view });
    emit("ui");
    save();
    return view;
  }

  function setTheme(theme) {
    if (config.themes.indexOf(theme) === -1) return state.ui.theme;
    state.ui = Object.assign({}, state.ui, { theme: theme });
    emit("ui");
    save();
    return theme;
  }

  /**
   * Компоновка интерфейса (U3): cards — «Карточки», console — «Пульт».
   * Компоновка независима от темы и минималистичного режима: ни один
   * из переключателей не меняет это поле, звук при смене не трогается.
   */
  function setLayout(value, options) {
    if (config.layouts.indexOf(value) === -1) return state.ui.layout;
    if (state.ui.layout === value) return value;
    state.ui = Object.assign({}, state.ui, { layout: value });
    // T14: silent — тихий откат без эмита «ui» (например, активация упала),
    // чтобы не вызывать повторный apply; снимок всё равно сохраняется.
    const silent = Boolean(options && options.silent);
    if (!silent) emit("ui");
    save();
    return value;
  }

  /** Уровень прозрачности панелей: solid | soft | glass. */
  function setPanelOpacity(value) {
    if (config.panelOpacities.indexOf(value) === -1) return state.ui.panelOpacity;
    state.ui = Object.assign({}, state.ui, { panelOpacity: value });
    emit("ui");
    save();
    return value;
  }

  function setCompatMode(enabled) {
    state.ui = Object.assign({}, state.ui, { compatMode: Boolean(enabled) });
    emit("ui");
    save();
    return state.ui.compatMode;
  }

  /** Включает/выключает запись буфера эфира. Возвращает фактическое значение. */
  function setBufferEnabled(enabled) {
    state.ui = Object.assign({}, state.ui, { bufferEnabled: Boolean(enabled) });
    emit("ui");
    save();
    return state.ui.bufferEnabled;
  }

  /** Длительность буфера в минутах. Недопустимое значение → defaultMinutes. */
  function setBufferMinutes(minutes) {
    const numeric = Number(minutes);
    const value = config.timemachine.options.indexOf(numeric) !== -1
      ? numeric
      : config.timemachine.defaultMinutes;
    state.ui = Object.assign({}, state.ui, { bufferMinutes: value });
    emit("ui");
    save();
    return state.ui.bufferMinutes;
  }

  /** Радиокнопки 1–9 (F15): только строки "1"–"9" со станцией-владельцем. */
  const HOTKEY_DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

  /** Режимы качества воспроизведения (F2). */
  const QUALITY_MODES = ["auto", "limit", "manual"];

  /** Допустимые лимиты кбит/с для режима «Лимит» (F2). */
  const QUALITY_LIMITS = [64, 96, 128, 160, 256, 320];

  function normalizeHotkeyDigit(digit) {
    if (typeof digit === "number" && Number.isInteger(digit) && digit >= 1 && digit <= 9) {
      return String(digit);
    }
    const text = typeof digit === "string" ? digit.trim() : "";
    return /^[1-9]$/.test(text) ? text : null;
  }

  /**
   * Радиокнопки 1–9 (F15): назначает станцию на цифру. stationId === null
   * освобождает слот. Повторное назначение цифры другой станции
   * перезаписывает слот (прежняя станция теряет номер). Возвращает
   * прежнего владельца цифры (stationId | null) — тост в UI может
   * показать прежнее имя.
   */
  function setStationHotkey(digit, stationId) {
    const key = normalizeHotkeyDigit(digit);
    if (!key) return null;

    const next = {};
    HOTKEY_DIGITS.forEach(function (item) {
      if (state.ui.stationHotkeys[item]) next[item] = state.ui.stationHotkeys[item];
    });

    if (stationId === null || stationId === undefined || stationId === "") {
      delete next[key];
    } else {
      if (!findStation(stationId)) return null;
      // Назначение переносит номер: если станция уже занимала другую
      // цифру, старый слот освобождается — у станции не может быть двух
      // номеров, как и у цифры двух станций.
      HOTKEY_DIGITS.forEach(function (item) {
        if (item !== key && next[item] === stationId) delete next[item];
      });
      next[key] = stationId;
    }

    const previous = state.ui.stationHotkeys[key] || null;
    state.ui = Object.assign({}, state.ui, { stationHotkeys: next });
    emit("ui");
    save();
    return previous;
  }

  /** Копия карты радиокнопок: { "1": stationId, … } — только назначенные. */
  function getStationHotkeys() {
    const result = {};
    HOTKEY_DIGITS.forEach(function (digit) {
      if (state.ui.stationHotkeys[digit]) result[digit] = state.ui.stationHotkeys[digit];
    });
    return result;
  }

  /**
   * Нормализация радиокнопок из снимка: только цифры "1"–"9", только id
   * существующих станций, у станции — один номер (первая подходящая
   * цифра сохраняется, повторные пропускаются).
   */
  function normalizeStationHotkeys(raw, stationIds) {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const result = {};
    const used = new Set();

    HOTKEY_DIGITS.forEach(function (digit) {
      const value = source[digit];
      if (typeof value !== "string" || !value) return;
      const stationId = value.trim();
      if (!stationIds.has(stationId) || used.has(stationId)) return;
      used.add(stationId);
      result[digit] = stationId;
    });

    return result;
  }

  /**
   * Нормализация интервала периодической проверки (B22): целое в диапазоне
   * config.health.autocheckIntervalMinSec..MaxSec, иначе дефолт.
   */
  function normalizeAutocheckInterval(value) {
    const numeric = Number(value);
    const min = config.health.autocheckIntervalMinSec || 10;
    const max = config.health.autocheckIntervalMaxSec || 600;
    if (!Number.isFinite(numeric) || numeric < min || numeric > max) {
      return config.autocheckIntervalSecDefault || 30;
    }
    return Math.round(numeric);
  }

  /**
   * Нормализация качества воспроизведения из снимка (F2):
   *  • mode — только "auto" | "limit" | "manual" (иначе "auto");
   *  • limitKbps — положительное целое (0 и мусор → 0, лимит не задан),
   *    сохраняется только в режиме "limit";
   *  • manualUrl — только http(s)-адрес, реально существующий у одной из
   *    станций; иначе null (битая ссылка сбрасывается, режим остаётся).
   */
  function normalizeQuality(raw, stations) {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const mode = QUALITY_MODES.indexOf(source.mode) !== -1 ? source.mode : "auto";

    let limitKbps = 0;
    if (source.limitKbps !== null && source.limitKbps !== undefined) {
      const numeric = Number(source.limitKbps);
      if (Number.isFinite(numeric) && numeric > 0) {
        limitKbps = Math.round(utils.clamp(numeric, config.audio.minBitrate, config.audio.maxBitrate));
      }
    }

    let manualUrl = null;
    if (mode === "manual" && typeof source.manualUrl === "string") {
      const url = source.manualUrl.trim();
      const known = Array.isArray(stations) && stations.some(function (station) {
        return getStationSources(station).some(function (item) { return item.url === url; });
      });
      if (known && utils.isHttpUrl(url)) manualUrl = url;
    }

    if (mode !== "limit") limitKbps = 0;
    if (mode !== "manual") manualUrl = null;

    return { mode: mode, limitKbps: limitKbps, manualUrl: manualUrl };
  }

  /* ------------------------------------------------------------------------
     Свои компоновки (ui.customLayouts): метаданные установленных файлов
     ------------------------------------------------------------------------ */

  /** Шаблон id своих компоновок: манифест — источник, локальная копия — fallback. */
  function customLayoutIdPattern() {
    const manifest = MR.layoutManifest;
    return manifest && manifest.ID_PATTERN instanceof RegExp
      ? manifest.ID_PATTERN
      : CUSTOM_LAYOUT_ID_FALLBACK;
  }

  function customLayoutReserved() {
    const manifest = MR.layoutManifest;
    return manifest && Array.isArray(manifest.RESERVED_IDS)
      ? manifest.RESERVED_IDS
      : CUSTOM_LAYOUT_RESERVED_FALLBACK;
  }

  function customLayoutsLimit() {
    const spec = config.limits && config.limits.layoutFiles;
    const numeric = spec ? Number(spec.maxCount) : 0;
    return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 8;
  }

  function isCustomLayoutId(value) {
    const id = typeof value === "string" ? value.trim() : "";
    if (!id || !customLayoutIdPattern().test(id)) return false;
    return customLayoutReserved().indexOf(id) === -1;
  }

  /**
   * Нормализация одной записи метаданных. Мусор (не объект, плохой/
   * зарезервированный id, пустой label) отбрасывается — null.
   */
  function normalizeCustomLayoutMeta(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!isCustomLayoutId(id)) return null;
    const label = cleanText(raw.label, CUSTOM_LAYOUT_LABEL_MAX);
    if (!label) return null;
    const version = cleanText(raw.version, CUSTOM_LAYOUT_VERSION_MAX) || "1.0.0";
    const sizeValue = Number(raw.size);
    const size = Number.isFinite(sizeValue) && sizeValue >= 0 ? Math.round(sizeValue) : 0;
    const atValue = Number(raw.updatedAt);
    const updatedAt = Number.isFinite(atValue) && atValue > 0 ? Math.round(atValue) : 0;
    return { id: id, label: label, version: version, size: size, updatedAt: updatedAt };
  }

  /**
   * Нормализация списка: известные записи, дубликаты id — только первая,
   * не больше `config.limits.layoutFiles.maxCount`.
   */
  function normalizeCustomLayouts(raw) {
    const list = [];
    const seen = new Set();
    const limit = customLayoutsLimit();
    (Array.isArray(raw) ? raw : []).forEach(function (value) {
      if (list.length >= limit) return;
      const meta = normalizeCustomLayoutMeta(value);
      if (!meta || seen.has(meta.id)) return;
      seen.add(meta.id);
      list.push(meta);
    });
    return list;
  }

  function copyCustomLayout(meta) {
    return {
      id: meta.id,
      label: meta.label,
      version: meta.version,
      size: meta.size,
      updatedAt: meta.updatedAt,
    };
  }

  /** Копия списка метаданных своих компоновок для UI. */
  function getCustomLayouts() {
    return normalizeCustomLayouts(state.ui.customLayouts).map(copyCustomLayout);
  }

  /**
   * Добавить/обновить метаданные своей компоновки. Валидирует id по шаблону
   * манифеста и лимиту `maxCount`; emit `ui` + save только при реальном
   * изменении. @returns копия применённой записи или null.
   */
  function upsertCustomLayout(meta) {
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
    const record = normalizeCustomLayoutMeta(meta);
    if (!record) return null;

    const current = getCustomLayouts();
    const index = current.findIndex(function (item) { return item.id === record.id; });
    if (index === -1 && current.length >= customLayoutsLimit()) return null;

    if (index !== -1) {
      const previous = current[index];
      // Не указанные в патче поля сохраняют прежние значения.
      if (meta.size === undefined || meta.size === null) record.size = previous.size;
      if (meta.updatedAt === undefined || meta.updatedAt === null) {
        record.updatedAt = previous.updatedAt;
      }
      if (meta.version === undefined || meta.version === null) {
        record.version = previous.version;
      }
    }
    if (!record.updatedAt) record.updatedAt = Date.now();

    const next = current.slice();
    if (index === -1) next.push(record);
    else next[index] = record;

    if (JSON.stringify(next) === JSON.stringify(current)) {
      return copyCustomLayout(record);
    }
    state.ui = Object.assign({}, state.ui, { customLayouts: next });
    emit("ui");
    save();
    return copyCustomLayout(record);
  }

  /** Удалить метаданные своей компоновки. @returns удалённая запись или null. */
  function removeCustomLayout(id) {
    const key = typeof id === "string" ? id.trim() : "";
    if (!isCustomLayoutId(key)) return null;
    const current = getCustomLayouts();
    const index = current.findIndex(function (item) { return item.id === key; });
    if (index === -1) return null;
    const removed = current[index];
    const next = current.slice();
    next.splice(index, 1);
    state.ui = Object.assign({}, state.ui, { customLayouts: next });
    emit("ui");
    save();
    return copyCustomLayout(removed);
  }

  /* ------------------------------------------------------------------------
     Панели «Карточек» (ui.cardsPanels): порядок + ширины
     ------------------------------------------------------------------------ */

  /**
   * Дефолт раскладки панелей: копия конфигурации, без общих ссылок.
   * `hidden` — id скрытых пользователем панелей; по умолчанию пусто.
   */
  function createCardsPanelsDefaults() {
    const spec = config.cardsPanels;
    const order = spec.ids.slice();
    const spans = {};
    spec.ids.forEach(function (id) {
      spans[id] = normalizeCardsPanelSpan(spec.spans[id], spec.spans[id]);
    });
    return { order: order, spans: spans, hidden: [] };
  }

  /** Допустимая ширина панели: только из config.cardsPanels.spansAllowed. */
  function normalizeCardsPanelSpan(raw, fallback) {
    const numeric = Number(raw);
    if (config.cardsPanels.spansAllowed.indexOf(numeric) !== -1) return numeric;
    const fallbackNumeric = Number(fallback);
    return config.cardsPanels.spansAllowed.indexOf(fallbackNumeric) !== -1
      ? fallbackNumeric
      : config.cardsPanels.spansAllowed[0];
  }

  /**
   * Нормализация раскладки панелей «Карточек»: только известные id, без
   * дублей; недостающие панели дописываются в дефолтном порядке. Ширина
   * каждой панели — из spansAllowed, иначе дефолт этой панели. `hidden` —
   * массив известных id без дублей; мусор/неизвестные id отбрасываются,
   * отсутствие поля (старый снимок) даёт пустой массив. Мусор (не-объект,
   * массивы, строки) не ломает загрузку.
   */
  function normalizeCardsPanels(raw) {
    const spec = config.cardsPanels;
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const defaults = createCardsPanelsDefaults();
    const known = new Set(spec.ids);
    const order = [];

    (Array.isArray(source.order) ? source.order : []).forEach(function (value) {
      const id = typeof value === "string" ? value : "";
      if (!known.has(id) || order.indexOf(id) !== -1) return;
      order.push(id);
    });
    spec.ids.forEach(function (id) {
      if (order.indexOf(id) === -1) order.push(id);
    });

    const spansRaw = source.spans && typeof source.spans === "object" && !Array.isArray(source.spans)
      ? source.spans
      : {};
    const spans = {};
    spec.ids.forEach(function (id) {
      spans[id] = normalizeCardsPanelSpan(spansRaw[id], defaults.spans[id]);
    });

    const hidden = [];
    (Array.isArray(source.hidden) ? source.hidden : []).forEach(function (value) {
      const id = typeof value === "string" ? value : "";
      if (!known.has(id) || hidden.indexOf(id) !== -1) return;
      hidden.push(id);
    });

    return { order: order, spans: spans, hidden: hidden };
  }

  function copyCardsPanels(layout) {
    const normalized = normalizeCardsPanels(layout);
    const spans = {};
    Object.keys(normalized.spans).forEach(function (id) {
      spans[id] = normalized.spans[id];
    });
    return { order: normalized.order.slice(), spans: spans, hidden: normalized.hidden.slice() };
  }

  /** Копия текущей раскладки панелей «Карточек» для UI. */
  function getCardsPanels() {
    return copyCardsPanels(state.ui.cardsPanels);
  }

  /**
   * Установка раскладки панелей «Карточек»: частичный патч
   * `{ order?, spans?, hidden? }`, объединение с текущей и валидация.
   * Возвращает копию применённой раскладки; при отсутствии изменений
   * событие не шлётся. Невалидный `hidden` (не массив) не сбрасывает
   * текущий набор скрытых панелей.
   */
  function setCardsPanels(patch) {
    const source = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    const current = copyCardsPanels(state.ui.cardsPanels);
    const merged = {
      // Невалидный order (строка/объект) не должен сбрасывать раскладку.
      order: Array.isArray(source.order) ? source.order : current.order,
      spans: Object.assign({}, current.spans,
        source.spans && typeof source.spans === "object" && !Array.isArray(source.spans)
          ? source.spans
          : {}),
      hidden: Array.isArray(source.hidden) ? source.hidden : current.hidden,
    };
    const next = normalizeCardsPanels(merged);
    if (JSON.stringify(next) === JSON.stringify(current)) return current;
    state.ui = Object.assign({}, state.ui, { cardsPanels: next });
    emit("ui");
    save();
    return copyCardsPanels(next);
  }

  /**
   * Перенос панели на новую позицию (действие перетаскивания): `index` —
   * позиция в полном списке БЕЗ перемещаемой панели (0..n-1, включая скрытые
   * панели); UI пересчитывает индекс видимых слотов в полный перед fallback.
   * `span` (необязательно) — новая ширина из config.cardsPanels.spansAllowed;
   * мусор игнорируется. Возвращает копию раскладки или null, если id неизвестен.
   */
  function moveCardsPanel(id, index, span) {
    const current = copyCardsPanels(state.ui.cardsPanels);
    if (current.order.indexOf(id) === -1) return null;

    const order = current.order.filter(function (item) { return item !== id; });
    const numeric = Number(index);
    const target = Number.isFinite(numeric)
      ? utils.clamp(Math.round(numeric), 0, order.length)
      : order.length;
    order.splice(target, 0, id);

    const spans = Object.assign({}, current.spans);
    if (span !== undefined && span !== null) {
      const nextSpan = Number(span);
      if (config.cardsPanels.spansAllowed.indexOf(nextSpan) !== -1) {
        spans[id] = nextSpan;
      }
    }
    return setCardsPanels({ order: order, spans: spans });
  }

  /**
   * Скрыть/показать одну панель «Карточек» (`hidden` в ui.cardsPanels).
   * Действие валидирует id по config.cardsPanels.ids, пишет только при
   * реальном изменении (emit `ui` + save), возвращает копию раскладки.
   * Неизвестный id → null. Ограничение «минимум одна видимая панель» —
   * правило UI (`js/ui/cards-panels.js`), а не стора: снимок/импорт может
   * содержать любую комбинацию, а команда/дроп сами не скрывают последнюю.
   */
  function setCardsPanelHidden(id, hidden) {
    if (config.cardsPanels.ids.indexOf(id) === -1) return null;
    const current = copyCardsPanels(state.ui.cardsPanels);
    const nextHidden = current.hidden.filter(function (item) { return item !== id; });
    if (hidden) nextHidden.push(id);
    return setCardsPanels({ hidden: nextHidden });
  }

  /**
   * Нормализация настроек «Пульта» (U3): панели/колонки — только известные
   * ключи с булевым значением (по умолчанию true), сортировка — ключ из
   * config.pult.sorts и направление asc/desc, акцент — из config.pult.accents,
   * цвет нижних панелей — из config.pult.playerColors (№2). Неизвестные
   * поля отбрасываются, мусор не ломает загрузку.
   */
  function normalizePultPrefs(raw) {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const spec = config.pult;
    const panelsRaw = source.panels && typeof source.panels === "object" ? source.panels : {};
    const columnsRaw = source.columns && typeof source.columns === "object" ? source.columns : {};
    const sortRaw = source.sort && typeof source.sort === "object" ? source.sort : {};

    const panels = {};
    spec.panels.forEach(function (name) {
      panels[name] = panelsRaw[name] !== false;
    });
    const columns = {};
    spec.columns.forEach(function (name) {
      columns[name] = columnsRaw[name] !== false;
    });

    return {
      panels: panels,
      columns: columns,
      sort: {
        key: spec.sorts.indexOf(sortRaw.key) !== -1 ? sortRaw.key : "name",
        dir: sortRaw.dir === "desc" ? "desc" : "asc",
      },
      accent: spec.accents.indexOf(source.accent) !== -1 ? source.accent : "auto",
      // Режим полосы потока «Пульта» (B13) — из config.pult.waveModes
      // (те же имена, что у мини-визуализатора «Карточек», плюс
      // «большие» визуализации в стиле «Пульта»; удалённые режимы
      // orbit/spiral/voice откатываются к дефолту "wave", №5).
      waveMode: spec.waveModes.indexOf(source.waveMode) !== -1 ? source.waveMode : "wave",
      // Цвет нижних панелей (№2): акцентная заливка (дефолт) или нейтральный
      // фон, как у статус-бара прежде. Мусор откатывается к "accent".
      playerColor: spec.playerColors.indexOf(source.playerColor) !== -1 ? source.playerColor : "accent",
      // BUG[13]: постоянное свечение границы плеера — булев флаг, дефолт true.
      playerEdgeGlow: source.playerEdgeGlow !== false,
    };
  }

  /** Профиль одной компоновки: мастер-выключатель + три эффекта. */
  function normalizeNewyearProfile(raw) {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    return {
      enabled: source.enabled !== false,
      snow: source.snow !== false,
      garland: source.garland !== false,
      player: source.player !== false,
    };
  }

  /**
   * Нормализация новогоднего оформления (ui.newyear): профиль на каждую
   * компоновку из config.layouts. Понимает и новый формат
   * `{ layouts: { [id]: {enabled, snow, garland, player} } }`, и старый
   * плоский `{snow, garland, player}`: старый снимок разворачивается в
   * одинаковые профили обеих компоновок (enabled = true). Мусор, отсутствие
   * поля и мусорные значения → всё включено: выключает только явное false.
   */
  function normalizeNewyearPrefs(raw) {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
    const nested = source && source.layouts &&
      typeof source.layouts === "object" && !Array.isArray(source.layouts)
      ? source.layouts
      : null;
    const layouts = {};
    config.layouts.forEach(function (id) {
      layouts[id] = normalizeNewyearProfile(nested ? nested[id] : source);
    });
    return { layouts: layouts };
  }

  /** Валидный id компоновки: явный, иначе текущая ui.layout, иначе первая. */
  function resolveNewyearLayoutId(layoutId) {
    if (typeof layoutId === "string" && config.layouts.indexOf(layoutId) !== -1) {
      return layoutId;
    }
    const current = state.ui && state.ui.layout;
    if (config.layouts.indexOf(current) !== -1) return current;
    return config.layouts[0];
  }

  function copyNewyearProfile(profile) {
    const source = normalizeNewyearProfile(profile);
    return {
      enabled: source.enabled,
      snow: source.snow,
      garland: source.garland,
      player: source.player,
    };
  }

  /**
   * Настройки представления «Пульт» (U3): принимает частичный патч
   * ({panels, columns, sort, accent, playerColor}), объединяет с текущими
   * и валидирует. Возвращает копию применённых настроек. Звук и «Карточки»
   * не трогает.
   */
  function setPultPrefs(patch) {
    const current = state.ui.pult;
    const source = patch && typeof patch === "object" ? patch : {};
    const merged = {
      panels: Object.assign({}, current.panels,
        source.panels && typeof source.panels === "object" ? source.panels : {}),
      columns: Object.assign({}, current.columns,
        source.columns && typeof source.columns === "object" ? source.columns : {}),
      sort: Object.assign({}, current.sort,
        source.sort && typeof source.sort === "object" ? source.sort : {}),
      accent: source.accent !== undefined ? source.accent : current.accent,
      waveMode: source.waveMode !== undefined ? source.waveMode : current.waveMode,
      playerColor: source.playerColor !== undefined ? source.playerColor : current.playerColor,
      playerEdgeGlow: source.playerEdgeGlow !== undefined ? source.playerEdgeGlow : current.playerEdgeGlow,
    };
    const next = normalizePultPrefs(merged);
    if (JSON.stringify(next) === JSON.stringify(current)) {
      return JSON.parse(JSON.stringify(current));
    }
    state.ui = Object.assign({}, state.ui, { pult: next });
    emit("ui");
    save();
    return JSON.parse(JSON.stringify(next));
  }

  /**
   * Текущий профиль новогоднего оформления компоновки (копия).
   * layoutId не задан — берётся активная компоновка (state.ui.layout).
   * @returns {{enabled:boolean, snow:boolean, garland:boolean, player:boolean}}
   */
  function getNewyearPrefs(layoutId) {
    const id = resolveNewyearLayoutId(layoutId);
    const layouts = state.ui.newyear && state.ui.newyear.layouts;
    return copyNewyearProfile(layouts ? layouts[id] : null);
  }

  /**
   * Новогоднее оформление одной компоновки: частичный патч
   * { enabled, snow, garland, player }; настройки соседней компоновки не
   * меняются. Второй аргумент layoutId не задан — активная компоновка.
   * Неизвестные ключи игнорируются, мусорные значения → true; другие
   * настройки и звук не трогаются. Возвращает копию применённого профиля,
   * событие «ui» и save() — как у setPultPrefs.
   */
  function setNewyearPrefs(patch, layoutId) {
    const id = resolveNewyearLayoutId(layoutId);
    const current = getNewyearPrefs(id);
    const source = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
    const merged = {
      enabled: source.enabled !== undefined ? source.enabled : current.enabled,
      snow: source.snow !== undefined ? source.snow : current.snow,
      garland: source.garland !== undefined ? source.garland : current.garland,
      player: source.player !== undefined ? source.player : current.player,
    };
    const next = normalizeNewyearProfile(merged);
    if (JSON.stringify(next) === JSON.stringify(current)) {
      return copyNewyearProfile(current);
    }
    const layouts = Object.assign({}, state.ui.newyear.layouts);
    layouts[id] = next;
    state.ui = Object.assign({}, state.ui, { newyear: { layouts: layouts } });
    emit("ui");
    save();
    return copyNewyearProfile(next);
  }

  /**
   * Явный вариант для настроек конкретной компоновки:
   * setNewyearLayoutPrefs("cards", { snow: false }).
   */
  function setNewyearLayoutPrefs(layoutId, patch) {
    return setNewyearPrefs(patch, layoutId);
  }

  /**
   * Включает/выключает автоматическую проверку станций. Возвращает фактическое значение.
   */
  function setAutoHealthCheck(enabled) {
    state.ui = Object.assign({}, state.ui, { autoHealthCheck: Boolean(enabled) });
    emit("ui");
    save();
    return state.ui.autoHealthCheck;
  }

  /**
   * Степень периодической проверки станций (B22): visible | all | off.
   * Возвращает фактическое значение (мусор не меняет текущее).
   */
  function setAutocheckMode(value) {
    if (config.autocheckModes.indexOf(value) === -1) return state.ui.autocheckMode;
    if (state.ui.autocheckMode === value) return value;
    state.ui = Object.assign({}, state.ui, { autocheckMode: value });
    emit("ui");
    save();
    return value;
  }

  /**
   * Интервал периодической проверки станций (B22), секунды. Вне диапазона
   * 10..600 или нечисловое → значение по умолчанию (30). Возвращает фактическое.
   */
  function setAutocheckIntervalSec(value) {
    const normalized = normalizeAutocheckInterval(value);
    if (normalized === state.ui.autocheckIntervalSec) return normalized;
    state.ui = Object.assign({}, state.ui, { autocheckIntervalSec: normalized });
    emit("ui");
    save();
    return normalized;
  }

  /**
   *  Минималистичный режим: остаётся плеер и избранные станции, без визуализации,
   * фоновых проверок, буфера эфира, записи и статистики.
   */
  function setPerfMode(enabled) {
    const next = Boolean(enabled);
    if (state.ui.perfMode === next) return state.ui.perfMode;
    state.ui = Object.assign({}, state.ui, { perfMode: next });
    emit("ui");
    save();
    return state.ui.perfMode;
  }

  /**
   * Режим прослушивания архива записей: off (без перехода) | next (следующая
   * запись) | repeat (повторять с начала). Неизвестное значение ничего не
   * меняет; emit `ui` и save — только при реальном изменении.
   * Возвращает фактический режим.
   */
  function setRecordingsMode(mode) {
    if (RECORDINGS_MODES.indexOf(mode) === -1) return state.ui.recordingsMode;
    if (state.ui.recordingsMode === mode) return mode;
    state.ui = Object.assign({}, state.ui, { recordingsMode: mode });
    emit("ui");
    save();
    return mode;
  }

  /**
   * Качество и экономия трафика (F2). Принимает { mode, limitKbps, manualUrl }
   * (все поля опциональны; значения проверяются как в normalizeQuality).
   * Невалидное поле не затирает текущее значение. Возвращает копию
   * применённого качества.
   */
  function setQuality(patch) {
    const source = patch && typeof patch === "object" ? patch : {};

    const mode = QUALITY_MODES.indexOf(source.mode) !== -1
      ? source.mode
      : state.ui.quality.mode;

    // Лимит: невалидное новое значение не меняет текущее.
    let limitKbps = state.ui.quality.limitKbps;
    if (source.limitKbps !== undefined && source.limitKbps !== null) {
      const numeric = Number(source.limitKbps);
      if (Number.isFinite(numeric) && numeric > 0) {
        limitKbps = Math.round(utils.clamp(numeric, config.audio.minBitrate, config.audio.maxBitrate));
      }
    }

    // Ручной URL: строка проходит на валидацию (принадлежность станции).
    let manualUrl = state.ui.quality.manualUrl;
    if (source.manualUrl !== undefined) {
      manualUrl = typeof source.manualUrl === "string" ? source.manualUrl.trim() : null;
    }

    if (mode !== "limit") limitKbps = 0;
    if (mode !== "manual") manualUrl = null;

    if (mode === "manual" && manualUrl !== null) {
      const known = state.stations.some(function (station) {
        return getStationSources(station).some(function (item) { return item.url === manualUrl; });
      });
      if (!known || !utils.isHttpUrl(manualUrl)) manualUrl = null;
    }

    const next = { mode: mode, limitKbps: limitKbps, manualUrl: manualUrl };
    const current = state.ui.quality;
    if (
      current.mode === next.mode &&
      current.limitKbps === next.limitKbps &&
      current.manualUrl === next.manualUrl
    ) {
      return Object.assign({}, current);
    }

    state.ui = Object.assign({}, state.ui, { quality: next });
    emit("ui");
    save();
    return Object.assign({}, next);
  }

  /* ------------------------------------------------------------------------
     Импорт / экспорт / сброс
     ------------------------------------------------------------------------ */

  function exportData() {
    return serialize();
  }

  /**
   * Единое правило сопоставления дублей при merge-импорте — используется
   * и в previewImport (подсчёт совпадений), и в mergeImport (перенос связей),
   * чтобы правило не разъехалось. Возвращает { targetId, matched }:
   *  - matched: дубль уже есть в коллекции (совпало имя или любой URL);
   *  - targetId: id станции-цели для связей (★, группа, недавние).
   * Совпадение по имени (без учёта регистра) сильнее совпадения по URL.
   * Если имя и URL указывают на разные станции — конфликт: targetId = null,
   * связи не переносятся никуда и ничего не перезаписывается.
   * Без совпадений станция новая: targetId — входной id из файла
   * (после добавления он мапится на фактически созданный id).
   */
  function findMergeTarget(fileStation, localStations) {
    if (!fileStation || typeof fileStation !== "object") return null;

    const name = String(fileStation.name || "").trim().toLowerCase();
    const urls = normalizeStationSources(fileStation).map(function (source) {
      return source.url;
    });

    const byName = name
      ? localStations.find(function (station) {
          return String(station.name || "").trim().toLowerCase() === name;
        })
      : null;
    const byUrl = localStations.find(function (station) {
      return getStationSources(station).some(function (source) {
        return urls.indexOf(source.url) !== -1;
      });
    });

    if (byName && byUrl) {
      return byName.id === byUrl.id
        ? { targetId: byName.id, matched: true }
        : { targetId: null, matched: true };
    }
    if (byName) return { targetId: byName.id, matched: true };
    if (byUrl) return { targetId: byUrl.id, matched: true };
    return {
      targetId: isValidId(fileStation.id) ? fileStation.id : null,
      matched: false,
    };
  }

  /**
   * Слияние импорта с текущим состоянием: станции добавляются без дублей
   * по имени, группы объединяются по имени, избранное дополняется.
   * Настройки звука/вида остаются текущими. Связи пропущенного дубля
   * (★, группа, недавние) переносятся по правилу findMergeTarget.
   */
  function mergeImport(data) {
    // Входной id станции из файла → id станции-цели для её связей
    // (единое правило findMergeTarget: имя → id, иначе входной id;
    // конфликт имени и URL → null, связи не переносятся).
    const unionTargets = new Map();
    const rawStations = Array.isArray(data.stations) ? data.stations : [];
    let stationsAdded = 0;
    let stationsSkipped = 0;

    rawStations.forEach(function (raw) {
      if (!raw || typeof raw !== "object") return;

      const target = findMergeTarget(raw, state.stations);
      const sourceId = target && isValidId(raw.id) ? raw.id : null;
      if (sourceId) unionTargets.set(sourceId, target.targetId);

      if (target.matched) {
        // Дубль пропускается, но его связи (★, группа, недавние) переносятся
        // на цель; при конфликте имени и URL цели нет — связи отбрасываются.
        stationsSkipped += 1;
        return;
      }

      const result = addStation({
        name: raw.name,
        emoji: raw.emoji,
        genre: raw.genre,
        sources: raw.sources,
        bitrate: raw.bitrate,
        primary: raw.primary,
        fallbacks: Array.isArray(raw.fallbacks) ? raw.fallbacks : [],
        groupId: "",
      });

      if (result.ok) {
        stationsAdded += 1;
        if (sourceId) unionTargets.set(sourceId, result.station.id);
        return;
      }

      // Развилка без имени — не запись о станции: убираем её из сопоставления.
      if (sourceId) unionTargets.delete(sourceId);
      stationsSkipped += 1;
    });

    const rawGroups = Array.isArray(data.groups) ? data.groups : [];
    let groupsAdded = 0;
    let groupsMerged = 0;

    rawGroups.forEach(function (raw) {
      if (!raw || typeof raw !== "object") return;
      const name = String(raw.name || "").trim();
      if (!name) return;

      // unionTargets хранит и null (конфликт имени и URL): явная проверка has,
      // чтобы null не заменялся сырым входным id — связь должна отброситься.
      const mappedIds = (Array.isArray(raw.stationIds) ? raw.stationIds : [])
        .map(function (stationId) {
          return unionTargets.has(stationId) ? unionTargets.get(stationId) : stationId;
        })
        .filter(function (stationId) {
          return Boolean(stationId && findStation(stationId));
        });

      const existing = state.groups.find(function (group) {
        return group.name.toLowerCase() === name.toLowerCase();
      });

      if (existing) {
        const union = existing.stationIds.slice();
        mappedIds.forEach(function (stationId) {
          if (union.indexOf(stationId) === -1) union.push(stationId);
        });
        const updated = updateGroup(existing.id, { name: existing.name, stationIds: union });
        if (updated.ok) groupsMerged += 1;
        return;
      }

      const created = addGroup({ name: name, stationIds: mappedIds });
      if (created.ok) groupsAdded += 1;
    });

    const incomingFavorites = Array.isArray(data.favorites) ? data.favorites : [];
    let favoritesAdded = 0;
    incomingFavorites.forEach(function (stationId) {
      const mapped = unionTargets.has(stationId) ? unionTargets.get(stationId) : stationId;
      if (!mapped || !findStation(mapped) || state.favorites.has(mapped)) return;
      state.favorites.add(mapped);
      favoritesAdded += 1;
    });
    if (favoritesAdded) emit("favorites");

    // Недавние: id из файла мапятся на текущие станции, история объединяется
    // без дублей по id и сортируется по времени (новые первыми).
    const recentIncoming = Array.isArray(data.recent) ? data.recent : [];
    const recentMap = new Map(state.recent.map(function (entry) {
      return [entry.id, { id: entry.id, at: entry.at }];
    }));
    let recentAdded = 0;
    recentIncoming.forEach(function (raw) {
      const entry = typeof raw === "string" ? { id: raw, at: 0 } : raw;
      if (!entry || typeof entry !== "object") return;
      const mapped = unionTargets.has(entry.id) ? unionTargets.get(entry.id) : entry.id;
      if (typeof mapped !== "string" || !findStation(mapped)) return;

      const at = Number(entry.at);
      const timestamp = Number.isFinite(at) && at > 0 ? at : 0;
      const existing = recentMap.get(mapped);
      if (existing) {
        if (timestamp > existing.at) existing.at = timestamp;
        return;
      }
      recentMap.set(mapped, { id: mapped, at: timestamp });
      recentAdded += 1;
    });
    if (recentIncoming.length) {
      const mergedRecent = Array.from(recentMap.values())
        .sort(function (a, b) { return b.at - a.at; })
        .slice(0, config.limits.recent);
      const changed = mergedRecent.length !== state.recent.length ||
        mergedRecent.some(function (entry, index) {
          const current = state.recent[index];
          return !current || current.id !== entry.id || current.at !== entry.at;
        });
      if (changed) {
        state.recent = mergedRecent;
        emit("recent");
      }
    }

    // Фоны: свои ссылки добавляются без дублей по URL; выбранный фон не меняется.
    const rawBackgrounds = Array.isArray(data.backgrounds) ? data.backgrounds : [];
    let backgroundsAdded = 0;
    rawBackgrounds.forEach(function (raw) {
      if (!raw || typeof raw !== "object") return;
      const result = addBackground({
        name: raw.name,
        url: raw.url,
        accent: raw.accent,
        accent2: raw.accent2,
        accent3: raw.accent3,
        ink: raw.ink,
      });
      if (result.ok && !result.duplicate) backgroundsAdded += 1;
    });

    const saved = saveNow();
    emitAll();

    return {
      ok: true,
      mode: "merge",
      counts: {
        stations: stationsAdded,
        groups: groupsAdded + groupsMerged,
        groupsAdded: groupsAdded,
        groupsMerged: groupsMerged,
        favorites: favoritesAdded,
        recent: recentAdded,
        backgrounds: backgroundsAdded,
        skipped: stationsSkipped,
      },
      persisted: saved.persisted,
    };
  }

  /**
   * Единая структурная проверка снимка настроек для previewImport,
   * importData (replace и merge) и восстановления резервной копии.
   * Отсекает повреждённые и чужие файлы ДО записи бэкапа и остановки звука:
   *  • не-объект (включая null и массив) — «Файл не содержит объекта настроек»;
   *  • неизвестная версия — «Неподдерживаемая версия файла»;
   *  • `{"version":2}` без списка станций и `stations: null` — повреждённый файл.
   * Валидный экспорт пустой коллекции (v2, `stations: []`) и валидный v1
   * проходят проверку. `hydrate` остаётся снисходительным: он обслуживает
   * внутренние сбросы, а импортные точки входа проверяют структуру заранее.
   * @returns {{ok: true, version: number} | {ok: false, error: string}}
   */
  function validateSnapshot(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { ok: false, error: "Файл не содержит объекта настроек" };
    }
    const version = Number(data.version);
    if (version !== 1 && version !== 2) {
      return { ok: false, error: "Неподдерживаемая версия файла: " + (data.version || "—") };
    }
    if (!Array.isArray(data.stations)) {
      return { ok: false, error: "Повреждённый файл: «stations» должен быть списком станций" };
    }
    return { ok: true, version: version };
  }

  /**
   * Предпросмотр импорта без изменения состояния: что добавится, что совпадёт
   * с текущими данными и сколько записей не пройдёт лимит. Числа для режима
   * «Объединить»; «Заменить» применяет файл целиком.
   */
  function previewImport(data) {
    const check = validateSnapshot(data);
    if (!check.ok) return { ok: false, error: check.error };
    const version = check.version;

    const rawStations = data.stations;
    const limit = config.limits.stations;
    // Совпадения внутри самого файла: имена/URL уже добавленных записей.
    // Сопоставление с текущей коллекцией делает только findMergeTarget.
    const names = new Set();
    const urls = new Set();

    let added = 0;
    let duplicates = 0;
    let invalid = 0;
    let limited = 0;

    rawStations.forEach(function (raw) {
      if (!raw || typeof raw !== "object") {
        invalid += 1;
        return;
      }
      const name = String(raw.name || "").trim().toLowerCase();
      let list = Array.isArray(raw.sources) ? raw.sources : [];
      if (!list.length && raw.primary) list = [{ url: raw.primary }];
      if (!list.length && raw.url) list = [{ url: raw.url }];
      if (!list.length && Array.isArray(raw.fallbacks)) {
        list = raw.fallbacks.map(function (url) { return { url: url }; });
      }
      const streamUrls = list.map(function (source) {
        return typeof source === "string" ? source : (source && source.url);
      }).filter(function (url) {
        return typeof url === "string" && utils.isHttpUrl(url);
      });

      if (!name || !streamUrls.length) {
        invalid += 1;
        return;
      }
      // Единое правило сопоставления с mergeImport (findMergeTarget) —
      // дубль против текущей коллекции; множества names/urls ловят
      // совпадения внутри самого файла (preview состояние не меняет).
      const local = findMergeTarget(raw, state.stations).matched ||
        names.has(name) ||
        streamUrls.some(function (url) { return urls.has(url); });
      if (local) {
        duplicates += 1;
        return;
      }
      if (state.stations.length + added >= limit) {
        limited += 1;
        return;
      }
      added += 1;
      names.add(name);
      streamUrls.forEach(function (url) { urls.add(url); });
    });

    const rawGroups = Array.isArray(data.groups) ? data.groups : [];
    const existingGroupNames = new Set(state.groups.map(function (group) {
      return group.name.toLowerCase();
    }));
    let groupsNew = 0;
    let groupsMerged = 0;
    rawGroups.forEach(function (raw) {
      if (!raw || typeof raw !== "object") return;
      const name = String(raw.name || "").trim().toLowerCase();
      if (!name) return;
      if (existingGroupNames.has(name)) groupsMerged += 1;
      else groupsNew += 1;
    });

    return {
      ok: true,
      version: version,
      stations: {
        total: rawStations.length,
        added: added,
        duplicates: duplicates,
        invalid: invalid,
        limited: limited,
      },
      groups: {
        total: rawGroups.length,
        added: groupsNew,
        merged: groupsMerged,
      },
      favorites: Array.isArray(data.favorites) ? data.favorites.length : 0,
      recent: Array.isArray(data.recent) ? data.recent.length : 0,
      customPresets: data.eq && Array.isArray(data.eq.customPresets) ? data.eq.customPresets.length : 0,
      backgrounds: Array.isArray(data.backgrounds) ? data.backgrounds.length : 0,
      current: {
        stations: state.stations.length,
        groups: state.groups.length,
      },
    };
  }

  /**
   * Резервная копия текущих данных в отдельном слоте. Создаётся перед
   * разрушительными операциями (замена импортом, полный сброс, возврат
   * стандартных станций), чтобы их можно было отменить кнопкой восстановления.
   * `ok` означает «копия снята и сохранена на диск»: если localStorage
   * недоступен и запись осела в памяти (или не удалась вовсе), возвращается
   * `{ ok:false, reason:"unpersisted" }` — операциям нельзя обещать копию,
   * которой не будет после перезагрузки.
   */
  function createBackup() {
    const snapshot = serialize();
    const record = {
      app: "MultiRadio",
      backup: 1,
      savedAt: Date.now(),
      stationCount: state.stations.length,
      groupCount: state.groups.length,
      favoritesCount: state.favorites.size,
      data: snapshot,
    };
    const write = MR.storage.set(config.backupKey, record);
    const persisted = Boolean(write && write.ok && write.persisted);
    if (!persisted) {
      return {
        ok: false,
        reason: "unpersisted",
        savedAt: record.savedAt,
        stationCount: record.stationCount,
        error: write && write.error ? write.error : "Резервная копия записана только в память",
      };
    }
    return { ok: true, savedAt: record.savedAt, stationCount: record.stationCount };
  }

  /** Сведения о резервной копии без её применения (null — копии нет/повреждена). */
  function getBackupInfo() {
    const record = MR.storage.get(config.backupKey, null);
    if (!record || typeof record !== "object" || !record.data ||
        typeof record.data !== "object" || Array.isArray(record.data)) {
      return null;
    }
    // Единая структурная проверка снимка (D1): копия без списка станций
    // или с чужой версией считается отсутствующей — restoreBackup откажет
    // до импорта, а не «восстановит» пустую или битую коллекцию.
    const check = validateSnapshot(record.data);
    if (!check.ok) return null;
    return {
      savedAt: Number(record.savedAt) || 0,
      stationCount: Number(record.stationCount) || (Array.isArray(record.data.stations) ? record.data.stations.length : 0),
      groupCount: Number(record.groupCount) || 0,
      favoritesCount: Number(record.favoritesCount) || 0,
    };
  }

  function hasBackup() {
    return Boolean(getBackupInfo());
  }

  /** Восстанавливает данные из слота резервной копии (замена текущих). */
  function restoreBackup() {
    const record = MR.storage.get(config.backupKey, null);
    const info = getBackupInfo();
    if (!record || !info) {
      return { ok: false, error: "Резервная копия не найдена" };
    }
    // skipBackup: не затираем восстанавливаемую копию текущим состоянием.
    const result = importData(record.data, { mode: "replace", skipBackup: true });
    if (!result || !result.ok) {
      return { ok: false, error: (result && result.error) || "Не удалось восстановить копию" };
    }
    return {
      ok: true,
      mode: "replace",
      counts: result.counts,
      savedAt: info.savedAt,
    };
  }

  function importData(data, options) {
    // Единая структурная проверка ДО записи бэкапа: битый файл не должен
    // ни подменять слот копии, ни останавливать звук через hydrate.
    const check = validateSnapshot(data);
    if (!check.ok) {
      return { ok: false, error: check.error };
    }

    if (options && options.mode === "merge") {
      return mergeImport(data);
    }

    // Замена текущих данных: сохраняем копию, если это не восстановление из неё.
    // Без копии НА ДИСКЕ замена не начинается: текущие данные было бы не вернуть.
    let backup = null;
    if (!(options && options.skipBackup)) {
      backup = createBackup();
      if (!backup.ok) {
        return { ok: false, mode: "replace", reason: "backup-unpersisted", error: backup.error };
      }
    }

    const counts = hydrate(data);
    const saved = saveNow();
    emitAll();

    // persisted — запись основного ключа; правки могли остаться только в памяти.
    return {
      ok: true,
      mode: "replace",
      counts: counts,
      persisted: saved.persisted,
    };
  }

  function resetAll() {
    // Перед сбросом — резервная копия, чтобы сброс можно было отменить.
    // Если копия не легла на диск, сброс отменяется: иначе после перезагрузки
    // нечего было бы восстановить.
    const backup = createBackup();
    if (!backup.ok) {
      return { ok: false, reason: "backup-unpersisted", error: backup.error };
    }
    storage.remove(config.storageKey);
    hydrate({});
    state.nav = createNav();
    state.filters = deriveFilters(state.nav);
    state.view = "stations";
    state.healthProgress = {
      running: false, done: 0, total: 0,
      stationsDone: 0, stationsTotal: 0, finishedAt: 0,
    };
    emitAll();
    saveNow();
    return { ok: true };
  }

  function restoreDefaultStations() {
    // Перед заменой списка — резервная копия текущих данных; без записи
    // на диск операция отменяется.
    const backup = createBackup();
    if (!backup.ok) {
      return { ok: false, reason: "backup-unpersisted", error: backup.error };
    }
    const stations = cloneDefaultStations();
    const ids = new Set(stations.map(function (station) { return station.id; }));

    state.stations = stations;
    state.favorites = new Set(
      Array.from(state.favorites).filter(function (id) { return ids.has(id); })
    );
    state.recent = state.recent.filter(function (entry) { return ids.has(entry.id); });
    state.groups = state.groups.map(function (group) {
      return {
        id: group.id,
        name: group.name,
        stationIds: group.stationIds.filter(function (id) { return ids.has(id); }),
      };
    });
    state.health = {};

    if (state.playback.stationId && !ids.has(state.playback.stationId)) {
      setPlayback({
        status: "idle", stationId: null, urlIndex: 0,
        url: "", bitrate: null, sourceLabel: "", isPlaying: false, error: null,
      });
    }

    emitAll();
    save();
    return { ok: true };
  }

  /* ------------------------------------------------------------------------
     Публичный API
     ------------------------------------------------------------------------ */

  MR.store = {
    // Состояние только для чтения (по соглашению).
    state: state,
    get isInitialized() { return initialized; },

    init: init,
    on: on,
    emit: emit,
    save: save,
    saveNow: saveNow,
    serialize: serialize,
    hydrate: hydrate,

    /**
     * T2 (конфликты двух вкладок): ручная сверка ревизий перед записью.
     * Тесты и UI могут проверить, не писала ли другая вкладка.
     */
    checkForeignWrite: checkForeignWrite,
    /**
     * T2: выбор пользователя при конфликте данных вкладок.
     * "reload" — перечитать данные с диска (настройки остаются локальными);
     * "keep" — записать свою копию поверх (одна запись, по явному согласию);
     * "export" — экспорт JSON без записи (диск не трогается).
     */
    resolveTabConflictChoice: resolveTabConflictChoice,
    /** T2: отложенный конфликт вкладок (null — конфликта нет). */
    getTabConflict: function () { return tabConflictPending; },
    /**
     * T2: пользователь закрыл уведомление о конфликте без выбора —
     * подавление повторных уведомлений до новой ревизии на диске.
     */
    dismissTabConflict: dismissTabConflict,

    findStation: findStation,
    getStationIndex: getStationIndex,
    getCurrentStation: getCurrentStation,
    getGroup: getGroup,
    getGroupOfStation: getGroupOfStation,
    listBackgrounds: listBackgrounds,
    findBackground: findBackground,
    getVisibleStations: getVisibleStations,
    isPerfModeAvailable: isPerfModeAvailable,
    isPerfModeActive: isPerfModeActive,
    getPanelStations: getPanelStations,
    getRandomPool: getRandomPool,
    isStationWorking: isStationWorking,
    getStationSources: getStationSources,
    getStationUrls: getStationUrls,
    getPlaybackOrder: getPlaybackOrder,
    getPlaybackSources: getPlaybackSources,
    getQualityPlan: getQualityPlan,
    getStationBitrate: getStationBitrate,
    getRecentStations: getRecentStations,
    getHealth: getHealth,
    getHealthSummary: getHealthSummary,

    addStation: addStation,
    updateStation: updateStation,
    removeStation: removeStation,
    createStationSnapshot: createStationSnapshot,
    restoreStation: restoreStation,
    validateStationInput: validateStationInput,

    toggleFavorite: toggleFavorite,
    clearFavorites: clearFavorites,
    moveFavorite: moveFavorite,
    markStationPlayed: markStationPlayed,
    clearRecent: clearRecent,

    addGroup: addGroup,
    updateGroup: updateGroup,
    deleteGroup: deleteGroup,
    createGroupSnapshot: createGroupSnapshot,
    restoreGroup: restoreGroup,
    assignStationToGroup: assignStationToGroup,
    removeStationFromGroup: removeStationFromGroup,
    moveGroupStation: moveGroupStation,
    moveGroup: moveGroup,
    validateGroupInput: validateGroupInput,

    setFilters: setFilters,
    clearFilters: clearFilters,
    // T04 (§11.4): единая модель навигации; setFilters/clearFilters выше —
    // обратно совместимые алиасы старого языка filters.
    getNav: getNav,
    setNav: setNav,
    getNavMemory: getNavMemory,
    setNavMemory: setNavMemory,
    deriveFilters: deriveFilters,
    deriveView: deriveView,

    setPlayback: setPlayback,
    setVolume: setVolume,
    toggleMute: toggleMute,
    setEqGain: setEqGain,
    setEqGains: setEqGains,
    setEqPreamp: setEqPreamp,
    applyEqPreset: applyEqPreset,
    resetEq: resetEq,
    saveEqPreset: saveEqPreset,
    removeEqPreset: removeEqPreset,

    setHealth: setHealth,
    setHealthBatch: setHealthBatch,
    setHealthProgress: setHealthProgress,

    setNetwork: setNetwork,
    setView: setView,
    addBackground: addBackground,
    removeBackground: removeBackground,
    setWallpaper: setWallpaper,
    setBgEnabled: setBgEnabled,
    setBgLighten: setBgLighten,
    toggleBg: toggleBg,
    setVisualizerMode: setVisualizerMode,
    setMiniMode: setMiniMode,
    setStationView: setStationView,
    setTheme: setTheme,
    setLayout: setLayout,
    setPanelOpacity: setPanelOpacity,
    setCompatMode: setCompatMode,
    setBufferEnabled: setBufferEnabled,
    setBufferMinutes: setBufferMinutes,
    setAutoHealthCheck: setAutoHealthCheck,
    setAutocheckMode: setAutocheckMode,
    setAutocheckIntervalSec: setAutocheckIntervalSec,
    setPerfMode: setPerfMode,
    setRecordingsMode: setRecordingsMode,
    setPultPrefs: setPultPrefs,
    /** Панели «Карточек»: чтение/запись раскладки (порядок + ширины). */
    getCardsPanels: getCardsPanels,
    setCardsPanels: setCardsPanels,
    setCardsPanelHidden: setCardsPanelHidden,
    moveCardsPanel: moveCardsPanel,
    /** Свои компоновки (Ф0): метаданные установленных файлов. */
    getCustomLayouts: getCustomLayouts,
    upsertCustomLayout: upsertCustomLayout,
    removeCustomLayout: removeCustomLayout,
    setNewyearPrefs: setNewyearPrefs,
    setNewyearLayoutPrefs: setNewyearLayoutPrefs,
    getNewyearPrefs: getNewyearPrefs,
    setStationHotkey: setStationHotkey,
    getStationHotkeys: getStationHotkeys,
    setQuality: setQuality,
    /** Допустимые лимиты кбит/с для режима «Лимит» (F2). */
    qualityLimits: QUALITY_LIMITS,

    exportData: exportData,
    importData: importData,
    previewImport: previewImport,
    createBackup: createBackup,
    getBackupInfo: getBackupInfo,
    hasBackup: hasBackup,
    restoreBackup: restoreBackup,
    resetAll: resetAll,
    restoreDefaultStations: restoreDefaultStations,
  };
})(window);
