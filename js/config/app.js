/**
 * config/app.js — общие константы приложения.
 * Никакой логики: только значения, которые используют другие модули.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  MR.config = {
    version: "3.23.3",
    storageKey: "multiradio:state:v2",
    /**
     * Префикс ключей хранилища собственных компоновок (Ф1): полный код и CSS
     * лежат в `multiradio:layout:<id>`, чтобы не раздувать основной снимок и
     * экспорт JSON. Метаданные — в `ui.customLayouts`.
     */
    layoutKeyPrefix: "multiradio:layout:",
    /** Слот резервной копии перед «Заменить», «Сбросить всё» и возвратом станций. */
    backupKey: "multiradio:backup:v1",
    statsKey: "multiradio:stats:v1",
    /** Отметки «станция уже проверялась автоматически» (без таймера). */
    autocheckKey: "multiradio:autocheck:v1",

    views: ["stations", "favorites", "equalizer", "recordings"],
    stationViews: ["list", "grid"],
    /**
     * Компоновки интерфейса (ui.layout): «Пульт» — основной вид и значение
     * по умолчанию, «Карточки» — прежний интерфейс. Компоновка не зависит
     * от темы и минималистичного режима.
     */
    layouts: ["console", "cards"],
    /**
     * Режимы темы (ui.theme): тёмная, светлая и «как в системе» —
     * при `auto` фактическая тема берётся из `prefers-color-scheme`.
     */
    themes: ["dark", "light", "auto"],
    visualizerModes: ["spectrum", "aurora", "orbit", "tunnel", "spiral", "voice"],
    /** Режимы компактной визуализации потока в плеере. */
    miniVisualizerModes: ["wave", "ribbon", "sparkle"],
    /** Три уровня прозрачности панелей (`.card`). */
    panelOpacities: ["solid", "soft", "glass"],
    /**
     * Настройки представления «Пульт» (ui.pult): видимые панели и колонки
     * таблицы, сортировка и акцентная палитра. Валидируются в state.js;
     * значения не зависят от «Карточек».
     */
    pult: {
      panels: ["sidebar", "player", "wave", "status", "groups"],
      columns: ["genre", "bitrate", "favorite"],
      sorts: ["name", "genre", "bitrate", "favorite"],
      accents: ["auto", "warm", "graphite", "green"],
      /**
       * Цвет нижних панелей «Пульта» (№2): "accent" — плеер и строка
       * состояния окрашиваются в производный от акцента цвет (с дефолтным
       * поведением B12), "bg" — нейтральные поверхности, как у статус-бара
       * прежде. Валидируется в state.js::normalizePultPrefs.
       */
      playerColors: ["accent", "bg"],
      /**
       * Режимы полосы потока (#pult-wave): три базовых (wave/ribbon/sparkle,
       * те же имена, что у мини-визуализатора «Карточек») плюс «большие»
       * визуализации spectrum/aurora/tunnel, адаптированные под
       * горизонтальную полосу в новом минималистичном стиле «Пульта» —
       * только акцентный цвет, без многоцветных градиентов. Выбор независим
       * от «Карточек». Режимы orbit/spiral/voice убраны из полосы (№5):
       * в фоновой визуализации «Карточек» (background.js) они остаются.
       */
      waveModes: [
        "wave", "ribbon", "sparkle",
        "spectrum", "aurora", "tunnel",
      ],
    },

    /**
     * Панели компоновки «Карточки» (ui.cardsPanels): порядок и ширина в
     * 12-колоночной сетке. Список id — контракт между стором и
     * ui/cards-panels.js; селекторы и подписи живут только в UI-модуле.
     * Дефолт сохраняет прежний вид: плеер на всю ширину, слева views/info,
     * справа quick/groups (main 8 + side 4) — быстрые действия над группами,
     * как в исходной вёрстке «Карточек».
     */
    cardsPanels: {
      ids: ["player", "views", "quick", "info", "groups"],
      spans: {
        player: 12,
        views: 8,
        quick: 4,
        info: 8,
        groups: 4,
      },
      /** Ширины, которые понимает упаковщик: 12/8/6/4 (3 — на планшете). */
      spansAllowed: [12, 8, 6, 4, 3],
    },

    /**
     * Степени периодической проверки станций (ui.autocheckMode):
     * visible — только видимые строки, all — все станции, off — без повтора.
     */
    autocheckModes: ["visible", "all", "off"],
    /** Интервал периодической проверки видимых станций, секунды. */
    autocheckIntervalSecDefault: 30,

    /** «Машина времени»: сколько минут эфира держать в памяти. */
    timemachine: {
      defaultMinutes: 3,
      options: [1, 2, 3, 5, 10],
    },

    health: {
      /** Таймаут одного источника. */
      probeTimeoutMs: 6000,
      /** Сколько источников проверять одновременно. */
      concurrency: 10,
      /** Пауза перед автопроверкой после добавления/правки станции (debounce). */
      autocheckDebounceMs: 500,
      /** Максимум отметок автопроверки в хранилище (старые вытесняются). */
      autocheckLimit: 200,
      /** Интервал повторной проверки видимой станции (мс с последней проверки). */
      recheckIntervalMs: 1800000,
      /** Диапазон интервала периодической проверки (сек, целые). */
      autocheckIntervalMinSec: 10,
      autocheckIntervalMaxSec: 600,
      /** Пауза между стартами фоновых проб планировщика (мс). */
      backgroundPauseMs: 350,
      /** Сколько фоновых проб URL может идти одновременно (по одной на старте). */
      backgroundConcurrency: 1,
      /**
       * №9 (справедливость планировщика): одна повторная задача на N
       * первичных, пока есть спрос в обеих очередях. Внутренняя политика
       * планировщика, не пользовательская настройка — в UI не отображается.
       */
      recheckFairShare: 4,
    },

    audio: {
      /** Сколько ждать начала воспроизведения, прежде чем перейти к резерву. */
      connectTimeoutMs: 12000,
      /** Сколько ждать, пока зависший после старта поток снова зазвучит. */
      stallTimeoutMs: 15000,
      /** Окно проверки живости звука (B6): сигнал waiting/stalled/error при
       *  играющем эфире сначала откладывается на это время, затем позиция
       *  <audio> сверяется с базой на момент сигнала. */
      livenessGraceMs: 3000,
      /** Насколько должен продвинуться currentTime за окно гейта, чтобы
       *  считать звук живым (секунды): продвижение = данные идут. */
      livenessMinAdvanceSec: 0.1,
      /** Пауза перед переключением на резервный источник. */
      retryDelayMs: 700,
      /** Автоповтор после ошибки всех источников: задержки нарастают (мс). */
      reconnectDelaysMs: [3000, 8000, 15000],
      /** Максимальное число источников (URL) у одной станции. */
      maxSources: 6,
      /** Допустимый битрейт одного источника, кбит/с. */
      minBitrate: 8,
      maxBitrate: 1024,
    },

    limits: {
      stations: 200,
      groups: 60,
      groupNameLength: 40,
      stationNameLength: 60,
      genreLength: 60,
      emojiLength: 8,
      /** Свои фоны (только URL) в коллекции. */
      backgrounds: 30,
      backgroundNameLength: 40,
      backgroundUrlLength: 2048,
      /** Сколько недавно включённых станций хранить в истории. */
      recent: 20,
      /** Свои пресеты эквалайзера: количество и длина названия. */
      eqCustomPresets: 20,
      eqPresetNameLength: 24,
      /**
       * Свои компоновки (Ф1 «Свои компоновки»): количество не ограничено —
       * только размеры и суммарная квота. Лимиты читают
       * `js/ui/layouts/manifest.js`, `loader.js` и `prompt.js`; hydrate
       * `ui.customLayouts` в `js/core/state.js` больше не режет список.
       */
      layoutFiles: {
        /** Размер файла целиком (JSON с кодом и CSS). */
        maxBytes: 393216,
        /** Строка `styles`. */
        maxCssBytes: 131072,
        /** Строка `code` (IIFE). */
        maxCodeBytes: 262144,
        /** Суммарная квота кода и CSS всех установленных компоновок. */
        maxTotalBytes: 4194304,
      },
    },
  };

  /** Локализованные подписи состояний воспроизведения. */
  MR.config.playbackLabels = {
    idle: "Готов к запуску",
    connecting: "Подключение…",
    buffering: "Буферизация…",
    playing: "Играет",
    paused: "Пауза",
    error: "Ошибка потока",
    blocked: "Нужен клик",
  };

  /** Подписи уровней прозрачности панелей. */
  MR.config.panelOpacityLabels = {
    solid: "Плотные",
    soft: "Полупрозрачные",
    glass: "Стекло",
  };

  /** Подписи компоновок интерфейса (ui.layout). */
  MR.config.layoutLabels = {
    console: "Пульт",
    cards: "Карточки",
  };

  /** Подписи степеней периодической проверки станций (ui.autocheckMode). */
  MR.config.autocheckModeLabels = {
    visible: "Относительная",
    all: "Абсолютная",
    off: "Отключено",
  };
})(window);
