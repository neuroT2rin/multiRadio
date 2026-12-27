/**
 * ui/newyear.js — сезонное новогоднее оформление.
 *
 * Работает только с 1 декабря по 15 января включительно (локальная дата).
 * Вне сезона не создаёт DOM-элементов, не подписывается на стор и не держит
 * таймеров. В сезон:
 *   • мелкий снег и редкие кристаллы — слой #newyear-snow, только CSS-анимации
 *     (без своих циклов);
 *   • гирлянда — .newyear-garland, смонтированная ВНУТРЬ шапки: модуль ищет
 *     общие слоты .newyear-garland-host (их даёт разметка компоновок: шапка
 *     «Карточек» и топбар «Пульта») и кладёт по копии в каждый. Названий
 *     компоновок модуль не знает; если слотов нет — кладёт слой в body;
 *   • украшение плеера — только CSS по data-атрибутам <html>.
 *
 * Настройки — store.state.ui.newyear.layouts[layoutId]
 * { enabled, snow, garland, player } (булевы, по умолчанию true): у каждой
 * компоновки свой профиль, поэтому переключатели в «Карточках» не меняют
 * «Пульт» (и наоборот). enabled — мастер-выключатель оформления компоновки;
 * при нём три эффекта сохраняются, но неактивны и не рисуются. Активный
 * профиль берётся по MR.layouts.activeId() (fallback — state.ui.layout).
 * Запись: store.setNewyearPrefs(patch, layoutId) /
 * store.setNewyearLayoutPrefs(layoutId, patch); при выключенном пункте
 * элемент остаётся в DOM сезона, но скрыт (hidden) и CSS-гейт его не рисует.
 * Вне сезона модуль удаляет и оформление, и созданные им секции настроек.
 *
 * Настройки поверхностей («Карточки»/«Пульт») создают секцию через
 * createSettings({ idPrefix, hint, layoutId, control, controlClass }) —
 * общий модуль названий компоновок не знает; различия оформления заданы
 * в css/newyear.css по data-layout. layoutId определяет, какой профиль
 * редактирует секция (не задан — активная компоновка).
 *
 * Дата тестируема: MR.newyear.init({ now: () => new Date(...) }) и чистая
 * MR.newyear.isInSeason(date). refresh() перепроверяет сезон вручную.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  const KEYS = ["snow", "garland", "player"];
  const MASTER_KEY = "enabled";
  const LABELS = {
    snow: "Снег",
    garland: "Гирлянда",
    player: "Украшение плеера",
  };
  const HINTS = {
    snow: "Мелкие снежинки и редкие резные кристаллы медленно падают сверху.",
    garland: "Лампады на гирлянде, вплетённой в верхнюю кромку шапки.",
    player: "Золотая рамка и снежинка на афише плеера.",
  };
  const DEFAULT_HINT =
    "Праздничное оформление интерфейса. Доступно только с 1 декабря по 15 января.";
  const MASTER_HINT =
    "Полностью включает или выключает новогоднее оформление этой компоновки. Выключение не сбрасывает значения снега, гирлянды и плеера.";

  /* Количество декоративных узлов — небольшие, фиксированные значения. */
  const SNOW_COUNT = 24;
  /** Каждая четвёртая снежинка — резной кристалл (класс --crystal). */
  const SNOW_CRYSTAL_EVERY = 4;
  const GARLAND_SWAGS = 8;
  const GARLAND_BULBS = 3;
  /** Общий контракт разметки: слоты для гирлянды (без имён компоновок). */
  const GARLAND_HOST_SELECTOR = ".newyear-garland-host";
  /** Таймер границы сезона не бывает длиннее этого отрезка (мс). */
  const BOUNDARY_CHUNK_MS = 6 * 60 * 60 * 1000;

  let active = false;
  let clock = defaultClock;
  let snowLayer = null;
  let garlandLayers = [];
  let offUi = null;
  let scope = null;
  let boundaryScheduled = false;
  let settingsRegistry = [];
  let seasonListeners = [];
  let offLayoutChange = null;

  function defaultClock() {
    return new Date();
  }

  /** Дата из Date/числа; всё остальное — null. */
  function coerceDate(value) {
    if (value instanceof Date) {
      return isNaN(value.getTime()) ? null : value;
    }
    if (typeof value === "number" && isFinite(value)) {
      const parsed = new Date(value);
      return isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
  }

  function currentDate() {
    try {
      return coerceDate(typeof clock === "function" ? clock() : clock);
    } catch (error) {
      return null;
    }
  }

  /** Локальная дата: декабрь целиком или 1–15 января включительно. */
  function isDateInSeason(date) {
    if (!date) return false;
    const month = date.getMonth();
    const day = date.getDate();
    return month === 11 || (month === 0 && day >= 1 && day <= 15);
  }

  /** Чистая проверка даты; без аргумента — по текущим часам модуля. */
  function isInSeason(value) {
    if (value === undefined) return isDateInSeason(currentDate());
    return isDateInSeason(coerceDate(value));
  }

  /** Начало следующего дня после 15 января — сезон уже выключен. */
  function seasonEndAfter(date) {
    const year = date.getMonth() === 11 ? date.getFullYear() + 1 : date.getFullYear();
    return new Date(year, 0, 16, 0, 0, 0, 0);
  }

  /**
   * Активная компоновка: MR.layouts.activeId() (реестр), иначе ui.layout
   * из стора. Названий компоновок модуль не знает.
   */
  function activeLayoutId() {
    const layouts = MR.layouts;
    if (layouts && typeof layouts.activeId === "function") {
      try {
        const id = layouts.activeId();
        if (id) return String(id);
      } catch (error) {
        // Реестр ещё не инициализирован — безопасный fallback ниже.
      }
    }
    const ui = store && store.state ? store.state.ui : null;
    if (ui && typeof ui.layout === "string" && ui.layout) return ui.layout;
    return "";
  }

  /** Профиль компоновки как есть (мастер + сохранённые значения эффектов). */
  function readProfile(layoutId) {
    const id = typeof layoutId === "string" && layoutId ? layoutId : activeLayoutId();
    if (store && typeof store.getNewyearPrefs === "function") {
      try {
        const profile = store.getNewyearPrefs(id || undefined);
        if (profile && typeof profile === "object") {
          return {
            enabled: profile.enabled !== false,
            snow: profile.snow !== false,
            garland: profile.garland !== false,
            player: profile.player !== false,
          };
        }
      } catch (error) {
        // Ниже — терпимый разбор старого плоского снимка.
      }
    }
    const ui = store && store.state ? store.state.ui : null;
    const raw = ui ? ui.newyear : null;
    const layouts = raw && typeof raw === "object" ? raw.layouts : null;
    const source = layouts && typeof layouts === "object"
      ? (layouts[id] || {})
      : (raw && typeof raw === "object" ? raw : {});
    const profile = source && typeof source === "object" ? source : {};
    return {
      enabled: profile.enabled !== false,
      snow: profile.snow !== false,
      garland: profile.garland !== false,
      player: profile.player !== false,
    };
  }

  /**
   * Фактические значения для рендера: мастер выключен → все эффекты
   * выключены, хотя сохранённые значения профиля остаются нетронутыми.
   */
  function effectiveSettings(profile) {
    const enabled = profile.enabled !== false;
    return {
      enabled: enabled,
      snow: enabled && profile.snow !== false,
      garland: enabled && profile.garland !== false,
      player: enabled && profile.player !== false,
    };
  }

  /** Настройки активной/заданной компоновки для рендера. */
  function readSettings(layoutId) {
    return effectiveSettings(readProfile(layoutId));
  }

  function setRootState(settings) {
    const root = document.documentElement;
    if (!root) return;
    root.setAttribute("data-newyear", settings.enabled ? "on" : "off");
    KEYS.forEach(function (key) {
      root.setAttribute("data-newyear-" + key, settings[key] ? "on" : "off");
    });
  }

  function clearRootState() {
    const root = document.documentElement;
    if (!root) return;
    root.removeAttribute("data-newyear");
    KEYS.forEach(function (key) {
      root.removeAttribute("data-newyear-" + key);
    });
  }

  function syncVisibility(settings) {
    if (snowLayer) snowLayer.hidden = !settings.snow;
    garlandLayers.forEach(function (node) {
      node.hidden = !settings.garland;
    });
  }

  function syncSettingsInputs() {
    settingsRegistry.forEach(function (record) {
      const profile = readProfile(record.layoutId);
      const off = profile.enabled === false;
      if (record.enabledInput) record.enabledInput.checked = !off;
      KEYS.forEach(function (key) {
        const input = record.inputs[key];
        if (!input) return;
        input.checked = profile[key] !== false;
        input.disabled = off;
        const row = record.rows[key];
        if (row) {
          row.classList.toggle("is-disabled", off);
          if (input.disabled) row.setAttribute("aria-disabled", "true");
          else row.removeAttribute("aria-disabled");
        }
      });
      if (record.section) record.section.classList.toggle("is-newyear-off", off);
    });
  }

  function applyPrefs() {
    const settings = readSettings();
    setRootState(settings);
    syncVisibility(settings);
    syncSettingsInputs();
    return settings;
  }

  /* ------------------------------------------------------------------------
     Снег: детерминированные позиции, только CSS-анимации (без rAF).
     ------------------------------------------------------------------------ */

  function seededRandom(seed) {
    let state = seed >>> 0;
    return function () {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }

  function buildSnow() {
    const layer = dom.el("div", {
      id: "newyear-snow",
      class: "newyear-snow",
      attrs: { "aria-hidden": "true" },
    });
    const random = seededRandom(1201);
    for (let index = 0; index < SNOW_COUNT; index += 1) {
      const crystal = index % SNOW_CRYSTAL_EVERY === SNOW_CRYSTAL_EVERY - 1;
      const flake = dom.el("span", {
        class: crystal
          ? "newyear-snow__flake newyear-snow__flake--crystal"
          : "newyear-snow__flake",
      });
      flake.style.setProperty("--ny-x", (random() * 100).toFixed(2) + "%");
      if (crystal) {
        // Крупный кристалл: медленнее, тише по прозрачности, со своим размером.
        flake.style.setProperty("--ny-size", (7 + random() * 5).toFixed(1) + "px");
        flake.style.setProperty("--ny-opacity", (0.34 + random() * 0.3).toFixed(2));
        flake.style.setProperty("--ny-duration", (24 + random() * 14).toFixed(1) + "s");
        flake.style.setProperty("--ny-delay", (-random() * 36).toFixed(1) + "s");
        flake.style.setProperty("--ny-drift", ((random() * 2 - 1) * 8).toFixed(1) + "vw");
      } else {
        flake.style.setProperty("--ny-size", (1.8 + random() * 2.8).toFixed(1) + "px");
        flake.style.setProperty("--ny-opacity", (0.3 + random() * 0.45).toFixed(2));
        flake.style.setProperty("--ny-duration", (18 + random() * 14).toFixed(1) + "s");
        flake.style.setProperty("--ny-delay", (-random() * 30).toFixed(1) + "s");
        flake.style.setProperty("--ny-drift", ((random() * 2 - 1) * 10).toFixed(1) + "vw");
      }
      layer.appendChild(flake);
    }
    return layer;
  }

  /* ------------------------------------------------------------------------
     Гирлянда: провисающие дуги и лампочки; анимация только мерцания.
     ------------------------------------------------------------------------ */

  function buildGarland() {
    const layer = dom.el("div", {
      class: "newyear-garland",
      attrs: { "aria-hidden": "true" },
    });
    for (let swagIndex = 0; swagIndex < GARLAND_SWAGS; swagIndex += 1) {
      const swag = dom.el("span", { class: "newyear-garland__swag" });
      for (let bulbIndex = 0; bulbIndex < GARLAND_BULBS; bulbIndex += 1) {
        const bulb = dom.el("span", { class: "newyear-garland__bulb" });
        const delay = (swagIndex * 0.37 + bulbIndex * 0.61) % 2.8;
        bulb.style.setProperty("--ny-twinkle-delay", delay.toFixed(2) + "s");
        swag.appendChild(bulb);
      }
      layer.appendChild(swag);
    }
    return layer;
  }

  /** Слоты гирлянды, которые есть в разметке (шапка, топбар). */
  function findGarlandHosts() {
    if (!document || typeof document.querySelectorAll !== "function") return [];
    try {
      return Array.prototype.slice.call(
        document.querySelectorAll(GARLAND_HOST_SELECTOR)
      );
    } catch (error) {
      return [];
    }
  }

  function mountDecorations() {
    if (!document || !document.body) return;
    if (!snowLayer) snowLayer = buildSnow();
    garlandLayers = garlandLayers.filter(function (node) {
      return Boolean(node && node.parentNode);
    });
    if (!garlandLayers.length) {
      const hosts = findGarlandHosts();
      // Резерв для окружений без слотов (тесты/старая разметка): слой в body.
      const targets = hosts.length ? hosts : [document.body];
      targets.forEach(function (host) {
        const layer = buildGarland();
        host.appendChild(layer);
        garlandLayers.push(layer);
      });
    }
    if (!snowLayer.parentNode) document.body.appendChild(snowLayer);
  }

  function removeDecorations() {
    garlandLayers.concat([snowLayer]).forEach(function (node) {
      if (node && node.parentNode && typeof node.parentNode.removeChild === "function") {
        node.parentNode.removeChild(node);
      }
    });
    garlandLayers = [];
    snowLayer = null;
  }

  /* ------------------------------------------------------------------------
     Секции настроек для поверхностей. Тексты про компоновки задаёт вызывающий.
     ------------------------------------------------------------------------ */

  /** Запись профиля компоновки: явный API → общий setNewyearPrefs. */
  function writePrefs(layoutId, patch) {
    if (!store) return null;
    if (layoutId && typeof store.setNewyearLayoutPrefs === "function") {
      return store.setNewyearLayoutPrefs(layoutId, patch);
    }
    if (typeof store.setNewyearPrefs === "function") {
      return store.setNewyearPrefs(patch, layoutId || undefined);
    }
    return null;
  }

  /**
   * Строка настройки: по умолчанию — `.settings-row` + тумблер `.switch`
   * («Карточки»). opts.control === "checkbox" — нативный чекбокс с
   * кастомной рамкой; префикс классов задаёт opts.controlClass (например,
   * «Пульт» передаёт свои `pult-checkbox*` — общий модуль компоновок не
   * называет). Возвращает { row, input }.
   */
  function createRow(options) {
    const opts = options || {};
    const input = dom.el("input", {
      type: "checkbox",
      id: opts.inputId,
      checked: Boolean(opts.checked),
    });
    input.addEventListener("change", function () {
      opts.onChange(Boolean(input.checked));
    });

    let row;
    if (opts.control === "checkbox") {
      const base = typeof opts.controlClass === "string" && opts.controlClass
        ? opts.controlClass
        : "newyear-checkbox";
      row = dom.el("label", {
        class: base + " newyear-settings__row newyear-settings__row--check",
        attrs: { for: opts.inputId },
      },
        input,
        dom.el("span", {
          class: base + "__box",
          attrs: { "aria-hidden": "true" },
        }),
        dom.el("span", { class: base + "__text" },
          dom.el("span", { class: base + "__title", text: opts.title }),
          dom.el("span", { class: base + "__hint", text: opts.hint })
        )
      );
    } else {
      row = dom.el("label", {
        class: "settings-row newyear-settings__row",
        attrs: { for: opts.inputId },
      },
        dom.el("span", { class: "settings-row__text" },
          dom.el("span", { class: "settings-row__title", text: opts.title }),
          dom.el("span", { class: "settings-row__hint", text: opts.hint })
        ),
        dom.el("span", { class: "switch switch--inline" },
          input,
          dom.el("span", { class: "switch__track", attrs: { "aria-hidden": "true" } },
            dom.el("span", { class: "switch__knob" })
          )
        )
      );
    }
    return { row: row, input: input };
  }

  function createSettings(options) {
    if (!active) return null;
    const opts = options && typeof options === "object" ? options : {};
    const prefix = typeof opts.idPrefix === "string" &&
      /^[A-Za-z][A-Za-z0-9-]*$/.test(opts.idPrefix)
      ? opts.idPrefix
      : "newyear";
    // Секция редактирует профиль конкретной компоновки. Названий компоновок
    // модуль не знает: id передаёт вызывающая поверхность либо берётся активная.
    const layoutId = typeof opts.layoutId === "string" && opts.layoutId
      ? opts.layoutId
      : activeLayoutId();
    const sectionId = prefix + "-settings";
    // Повторный вызов с тем же профилем — не дубль. Если секция осталась от
    // другой компоновки (её открывали до смены), пересоздаём под текущую.
    const existing = document.querySelector && document.querySelector("#" + sectionId)
      ? document.querySelector("#" + sectionId)
      : null;
    if (existing) {
      const existingLayout = existing.getAttribute("data-newyear-layout") || "";
      if (existingLayout === layoutId) return null;
      const recordIndex = settingsRegistry.findIndex(function (record) {
        return record.section === existing;
      });
      if (recordIndex !== -1) {
        settingsRegistry.splice(recordIndex, 1);
      }
      if (existing.parentNode && typeof existing.parentNode.removeChild === "function") {
        existing.parentNode.removeChild(existing);
      }
    }
    const profile = readProfile(layoutId);
    const control = opts.control === "checkbox" ? "checkbox" : "switch";
    const controlClass = typeof opts.controlClass === "string" ? opts.controlClass : "";
    const titleId = prefix + "-title";
    const section = dom.el("section", {
      id: sectionId,
      class: "settings-section newyear-settings",
      attrs: {
        "aria-labelledby": titleId,
        "data-newyear-layout": layoutId,
      },
    });
    section.appendChild(dom.el("h3", {
      id: titleId,
      class: "settings-section__title",
      text: "Новогоднее оформление",
    }));
    section.appendChild(dom.el("p", {
      class: "settings-section__hint newyear-settings__hint",
      text: typeof opts.hint === "string" && opts.hint ? opts.hint : DEFAULT_HINT,
    }));

    const master = createRow({
      inputId: prefix + "-enabled",
      title: "Новогоднее оформление",
      hint: MASTER_HINT,
      checked: profile.enabled !== false,
      control: control,
      controlClass: controlClass,
      onChange: function (checked) {
        writePrefs(layoutId, { enabled: checked });
      },
    });
    master.row.classList.add("newyear-settings__row--master");
    section.appendChild(master.row);

    const inputs = {};
    const rows = {};
    KEYS.forEach(function (key) {
      const row = createRow({
        inputId: prefix + "-" + key,
        title: LABELS[key],
        hint: HINTS[key],
        checked: profile[key] !== false,
        control: control,
        controlClass: controlClass,
        onChange: function (checked) {
          writePrefs(layoutId, { [key]: checked });
        },
      });
      inputs[key] = row.input;
      rows[key] = row.row;
      section.appendChild(row.row);
    });

    settingsRegistry.push({
      section: section,
      inputs: inputs,
      rows: rows,
      layoutId: layoutId,
      enabledInput: master.input,
    });
    syncSettingsInputs();
    return section;
  }

  function removeSettings() {
    settingsRegistry.forEach(function (record) {
      const node = record.section;
      if (node && node.parentNode && typeof node.parentNode.removeChild === "function") {
        node.parentNode.removeChild(node);
      }
    });
    settingsRegistry = [];
  }

  /* ------------------------------------------------------------------------
     Подписка поверхностей на смену сезона. Нужна, чтобы вкладка
     «Новогоднее» в настройках «Пульта» исчезала сразу 16 января, а не
     после перезагрузки страницы.
     ------------------------------------------------------------------------ */

  function notifySeason(activeNow) {
    seasonListeners.slice().forEach(function (listener) {
      try {
        listener(activeNow);
      } catch (error) {
        // Ошибка подписчика не должна ломать сезонное оформление.
      }
    });
  }

  /**
   * Подписка на смену сезона: listener(active) вызывается только на
   * переходах (появление/окончание сезона).
   * @returns {Function} отписка
   */
  function onSeasonChange(listener) {
    if (typeof listener !== "function") return function () {};
    seasonListeners.push(listener);
    return function () {
      const index = seasonListeners.indexOf(listener);
      if (index !== -1) seasonListeners.splice(index, 1);
    };
  }

  /* ------------------------------------------------------------------------
     Сезон и таймер границы. Таймер живёт только пока сезон активен.
     ------------------------------------------------------------------------ */

  function scheduleBoundary() {
    if (!active || boundaryScheduled) return;
    const date = currentDate();
    if (!date) return;
    const delay = seasonEndAfter(date).getTime() - date.getTime();
    if (!isFinite(delay) || delay <= 0) return;
    if (!scope) return;
    boundaryScheduled = true;
    scope.timeout(function () {
      boundaryScheduled = false;
      refresh();
    }, Math.min(delay, BOUNDARY_CHUNK_MS));
  }

  function onStoreUi() {
    if (!active) return;
    if (!isDateInSeason(currentDate())) {
      refresh();
      return;
    }
    applyPrefs();
  }

  /** Смена компоновки: у каждой свой профиль — перерисовать атрибуты/слои. */
  function onLayoutChange() {
    if (!active) return;
    applyPrefs();
  }

  function activate() {
    if (active) return;
    active = true;
    mountDecorations();
    const lifecycle = MR.lifecycle;
    if (lifecycle && typeof lifecycle.createScope === "function") {
      scope = lifecycle.createScope("newyear");
      scope.store("ui", onStoreUi);
    } else if (store && typeof store.on === "function") {
      // Резерв для окружений без lifecycle (в приложении он загружен всегда).
      offUi = store.on("ui", onStoreUi);
    }
    // Реестр компоновок может быть ещё не инициализирован (newyear.init
    // идёт до layouts.init), но подписка на onChange от этого не зависит.
    const layouts = MR.layouts;
    if (layouts && typeof layouts.onChange === "function") {
      offLayoutChange = layouts.onChange(onLayoutChange);
    }
    boundaryScheduled = false;
    notifySeason(true);
  }

  function deactivate() {
    const wasActive = active;
    if (scope) {
      scope.dispose();
      scope = null;
    }
    if (offUi) {
      try { offUi(); } catch (error) { /* подписка уже снята */ }
      offUi = null;
    }
    if (offLayoutChange) {
      try { offLayoutChange(); } catch (error) { /* подписка уже снята */ }
      offLayoutChange = null;
    }
    boundaryScheduled = false;
    removeDecorations();
    removeSettings();
    clearRootState();
    active = false;
    if (wasActive) notifySeason(false);
  }

  /** Перепроверить сезон (например, после смены инъекции часов в тестах). */
  function refresh() {
    if (!isDateInSeason(currentDate())) {
      deactivate();
      return false;
    }
    if (!active) {
      activate();
    } else if (
      !garlandLayers.length ||
      garlandLayers.some(function (node) { return !node.parentNode; }) ||
      !snowLayer ||
      !snowLayer.parentNode
    ) {
      mountDecorations();
    }
    applyPrefs();
    scheduleBoundary();
    return true;
  }

  /**
   * Инициализация. options.now — функция, возвращающая Date/число (для тестов);
   * по умолчанию — () => new Date() (локальная дата).
   * @returns {boolean} активен ли сезон после инициализации
   */
  function init(options) {
    dispose();
    const opts = options && typeof options === "object" ? options : {};
    clock = typeof opts.now === "function" ? opts.now : defaultClock;
    return refresh();
  }

  /** Снимает оформление, настройки-секции, подписку и таймер. */
  function dispose() {
    deactivate();
    clock = defaultClock;
  }

  MR.newyear = {
    init: init,
    dispose: dispose,
    refresh: refresh,
    isInSeason: isInSeason,
    isActive: function () { return active; },
    /** Сохранённый профиль активной/заданной компоновки (мастер + эффекты). */
    getSettings: function (layoutId) { return readProfile(layoutId); },
    /** Фактически включён ли мастер оформления компоновки. */
    isEnabled: function (layoutId) {
      return active && readProfile(layoutId).enabled !== false;
    },
    /** Фактически ли рисуется эффект (учитывает сезон и мастер). */
    isEffectEnabled: function (key, layoutId) {
      return active && KEYS.indexOf(key) !== -1 && readSettings(layoutId)[key] !== false;
    },
    createSettings: createSettings,
    onSeasonChange: onSeasonChange,
    SNOW_COUNT: SNOW_COUNT,
    SNOW_CRYSTAL_EVERY: SNOW_CRYSTAL_EVERY,
    GARLAND_SWAGS: GARLAND_SWAGS,
    GARLAND_HOST_SELECTOR: GARLAND_HOST_SELECTOR,
    SETTINGS_KEYS: KEYS.slice(),
  };
})(window);
