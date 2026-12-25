/**
 * ui/pult/settings.js — собственные настройки «Пульта».
 *
 * Это не старая модалка «Карточек»: здесь управляются только параметры
 * представления (компоновка, тема, акцент, видимые панели и колонки).
 * Фон и остальные общие настройки открываются отдельной кнопкой.
 *
 * Контент — единый DOM-узел (.pult-settings), который строится buildDom()
 * и переносится либо в контентный слой основной панели (B04: mountInto
 * вызывается pult/index.js через Pult.panels.open, id "settings"), либо
 * в модалку #pult-settings-modal (фолбэк при недоступном слое — паттерн
 * group-edit.js). Вкладка «Фон» временно переносит #bg-gallery
 * (mountBackground/releaseBackground); «Дополнительные настройки…»
 * открывают старое окно командой settings:open-legacy.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const Pult = (MR.pult = MR.pult || {});
  const dom = MR.dom;

  const THEME_LABELS = { dark: "Тёмная", light: "Светлая", auto: "Система" };
  const LAYOUT_LABELS = { cards: "Карточки", console: "Пульт" };
  const ACCENT_LABELS = {
    auto: "Из фона",
    warm: "Тёплый",
    graphite: "Графит",
    green: "Зелёный",
  };
  const PLAYER_COLOR_LABELS = {
    accent: "Цвет акцента",
    bg: "Цвет основного фона",
  };
  const PANEL_LABELS = {
    sidebar: ["Библиотека", "Левая панель со списком разделов и групп"],
    player: ["Плеер", "Нижняя панель управления воспроизведением"],
    wave: ["Полоса потока", "График звука в панели плеера"],
    status: ["Строка состояния", "Сеть, битрейт, счётчик и часы"],
    groups: ["Группы", "Список групп в левой панели"],
  };
  const WAVE_MODE_LABELS = {
    wave: "Волна",
    ribbon: "Ленты",
    sparkle: "Искры",
    spectrum: "Спектр",
    aurora: "Сияние",
    tunnel: "Туннель",
  };
  const COLUMN_LABELS = {
    genre: ["Жанр", "Показывать колонку жанра"],
    bitrate: ["Битрейт", "Показывать колонку битрейта"],
    favorite: ["Избранное", "Показывать колонку со звездой"],
  };
  const TABS = [
    { id: "interface", label: "Интерфейс" },
    { id: "panels", label: "Панели" },
    { id: "table", label: "Таблица" },
    { id: "background", label: "Фон" },
    { id: "accent", label: "Акцент" },
  ];
  const BACKGROUND_HINT = "Готовые фоны и свои ссылки. В «Пульте» фон остаётся за панелями и задаёт акцент в режиме «Из фона».";

  let ctx = null;
  let modal = null;
  /** Модалка-фолбэк: контейнер #pult-settings-body. */
  let modalBody = null;
  let extraButton = null;
  let activeTab = "interface";
  let controls = null;
  let backgroundSection = null;
  let backgroundSlot = null;
  // T10: переносом владеет MR.domHost; локально — только подсказка раздела
  // (её текст меняется на время показа внутри «Пульта»).
  let backgroundHint = null;
  let backgroundHintText = "";

  /** Контент настроек: единый узел, переносимый в слой или модалку (B04). */
  let contentRoot = null;
  /** Куда контент смонтирован сейчас (узел-хост) или null. */
  let mountedHost = null;

  function segmented(options, value, onChange) {
    const wrap = dom.el("div", { class: "pult-segmented", role: "group" });
    options.forEach(function (option) {
      const button = dom.el("button", {
        type: "button",
        class: "pult-segmented__btn",
        dataset: { value: option.value },
        attrs: { "aria-pressed": String(option.value === value) },
        text: option.label,
      });
      button.addEventListener("click", function () {
        onChange(option.value, button);
      });
      wrap.appendChild(button);
    });
    return wrap;
  }

  function row(title, hint, control) {
    return dom.el("div", { class: "pult-setting-row" },
      dom.el("div", { class: "pult-setting-row__text" },
        dom.el("span", { class: "pult-setting-row__title", text: title }),
        hint ? dom.el("span", { class: "pult-setting-row__hint", text: hint }) : null
      ),
      dom.el("div", { class: "pult-setting-row__control" }, control)
    );
  }

  function checkbox(label, hint, checked, onChange) {
    const input = dom.el("input", { type: "checkbox", checked: Boolean(checked) });
    input.addEventListener("change", function () {
      onChange(Boolean(input.checked));
    });
    const wrapper = dom.el("label", { class: "pult-checkbox" },
      input,
      dom.el("span", { class: "pult-checkbox__box", "aria-hidden": "true" }),
      dom.el("span", { class: "pult-checkbox__text" },
        dom.el("span", { class: "pult-checkbox__title", text: label }),
        hint ? dom.el("span", { class: "pult-checkbox__hint", text: hint }) : null
      )
    );
    return { wrapper: wrapper, input: input };
  }

  function buildInterface() {
    const section = dom.el("section", {
      id: "pult-settings-interface",
      class: "pult-settings__section",
      dataset: { section: "interface" },
      attrs: { role: "tabpanel", "aria-labelledby": "pult-settings-tab-interface" },
    });

    const layout = segmented([
      { value: "console", label: LAYOUT_LABELS.console },
      { value: "cards", label: LAYOUT_LABELS.cards },
    ], ctx.store.state.ui.layout, function (value) {
      if (value === "cards") {
        closeHost();
        ctx.store.setLayout("cards");
      }
    });
    section.appendChild(row("Компоновка", "«Пульт» — основной вид. «Карточки» — прежний интерфейс.", layout));

    const theme = segmented([
      { value: "dark", label: THEME_LABELS.dark },
      { value: "light", label: THEME_LABELS.light },
      { value: "auto", label: THEME_LABELS.auto },
    ], ctx.store.state.ui.theme, function (value, trigger) {
      // Смена темы — с круговой волной от нажатого сегмента (ui/theme.js).
      if (MR.themeUI && typeof MR.themeUI.setMode === "function") {
        MR.themeUI.setMode(value, trigger);
      } else {
        ctx.store.setTheme(value);
      }
    });
    section.appendChild(row("Тема", "Оформление применяется и к «Пульту», и к «Карточкам».", theme));

    controls.layout = Array.prototype.slice.call(layout.querySelectorAll("[data-value]"));
    controls.theme = Array.prototype.slice.call(theme.querySelectorAll("[data-value]"));

    return section;
  }

  function buildPanels() {
    const section = dom.el("section", {
      id: "pult-settings-panels",
      class: "pult-settings__section",
      dataset: { section: "panels" },
      attrs: { role: "tabpanel", "aria-labelledby": "pult-settings-tab-panels" },
      hidden: true,
    });
    controls.panels = {};

    ["sidebar", "player", "wave", "status", "groups"].forEach(function (key) {
      const item = PANEL_LABELS[key];
      const control = checkbox(item[0], item[1], ctx.store.state.ui.pult.panels[key], function (checked) {
        ctx.store.setPultPrefs({ panels: { [key]: checked } });
      });
      controls.panels[key] = control.input;
      section.appendChild(control.wrapper);
    });

    // Режим полосы потока — отдельная настройка «Пульта» (ui.pult.waveMode),
    // независимая от мини-визуализатора «Карточек» (ui.miniMode). Три
    // базовых режима + «большие» визуализации spectrum/aurora/tunnel в
    // минималистичном стиле «Пульта» (только акцентный цвет, без цветных
    // градиентов); режимы orbit/spiral/voice из полосы убраны (№5).
    const waveModeSpec = (MR.config && MR.config.pult && MR.config.pult.waveModes) ||
      ["wave", "ribbon", "sparkle"];
    const waveMode = segmented(waveModeSpec.map(function (value) {
      return { value: value, label: WAVE_MODE_LABELS[value] || value };
    }), ctx.store.state.ui.pult.waveMode || "wave", function (value) {
      ctx.store.setPultPrefs({ waveMode: value });
    });
    section.appendChild(row("Полоса потока", "Визуализация звука в панели плеера: от Волны до Туннеля.", waveMode));
    controls.waveMode = Array.prototype.slice.call(waveMode.querySelectorAll("[data-value]"));

    section.appendChild(dom.el("p", {
      class: "pult-settings__note",
      text: "Скрытые панели можно вернуть здесь или в меню «Вид → Панели».",
    }));

    return section;
  }

  function buildTable() {
    const section = dom.el("section", {
      id: "pult-settings-table",
      class: "pult-settings__section",
      dataset: { section: "table" },
      attrs: { role: "tabpanel", "aria-labelledby": "pult-settings-tab-table" },
      hidden: true,
    });
    controls.columns = {};

    ["genre", "bitrate", "favorite"].forEach(function (key) {
      const item = COLUMN_LABELS[key];
      const control = checkbox(item[0], item[1], ctx.store.state.ui.pult.columns[key], function (checked) {
        ctx.store.setPultPrefs({ columns: { [key]: checked } });
      });
      controls.columns[key] = control.input;
      section.appendChild(control.wrapper);
    });

    section.appendChild(dom.el("p", {
      class: "pult-settings__note",
      text: "Колонку «Название» скрыть нельзя. Сортировка включается кликом по заголовку.",
    }));

    return section;
  }

  function buildAccent() {
    const section = dom.el("section", {
      id: "pult-settings-accent",
      class: "pult-settings__section",
      dataset: { section: "accent" },
      attrs: { role: "tabpanel", "aria-labelledby": "pult-settings-tab-accent" },
      hidden: true,
    });
    const grid = dom.el("div", { class: "pult-accent-grid" });
    controls.accents = [];

    Object.keys(ACCENT_LABELS).forEach(function (key) {
      const button = dom.el("button", {
        type: "button",
        class: "pult-accent",
        dataset: { accent: key },
        attrs: { "aria-pressed": "false", title: ACCENT_LABELS[key] },
      },
        dom.el("span", { class: "pult-accent__swatch", attrs: { "aria-hidden": "true" } }),
        dom.el("span", { class: "pult-accent__label", text: ACCENT_LABELS[key] })
      );
      button.addEventListener("click", function () {
        ctx.store.setPultPrefs({ accent: key });
      });
      controls.accents.push(button);
      grid.appendChild(button);
    });

    section.appendChild(dom.el("p", {
      class: "pult-settings__hint",
      text: "«Из фона» берёт палитру у выбранных обоев, а без фона использует тёплый акцент.",
    }));
    section.appendChild(grid);
    section.appendChild(dom.el("p", {
      class: "pult-settings__note",
      text: "Нейтральные панели и один акцент — без цветных подложек и свечения.",
    }));

    // №2: цвет нижних панелей — акцентная заливка (дефолт, B12) или
    // нейтральный фон, как у статус-бара прежде. Живёт рядом с выбором
    // акцента: цвет панелей — производная от выбранной палитры.
    const playerColorSpec = (MR.config && MR.config.pult && MR.config.pult.playerColors) ||
      ["accent", "bg"];
    const playerColor = segmented(playerColorSpec.map(function (value) {
      return { value: value, label: PLAYER_COLOR_LABELS[value] || value };
    }), ctx.store.state.ui.pult.playerColor || "accent", function (value) {
      ctx.store.setPultPrefs({ playerColor: value });
    });
    section.appendChild(row(
      "Плеер",
      "Цвет плеера и строки состояния: акцент (насыщенный, но не режущий глаз) или основной фон.",
      playerColor
    ));
    controls.playerColor = Array.prototype.slice.call(playerColor.querySelectorAll("[data-value]"));

    // BUG[13]: постоянное свечение над плеером — отдельная настройка
    // (вкл/выкл). Живёт рядом с цветом плеера: свечение принадлежит плееру,
    // цвет — акцент (градиент строится из --pult-accent). Свечение только
    // СВЕРХУ (полоса ::before от кромки плеера вверх), 3.17.56.
    const edgeGlow = checkbox(
      "Свечение границы плеера",
      "Постоянное акцентное свечение над плеером (от кромки вверх, с плавным затуханием). Отключается вместе с плеером.",
      ctx.store.state.ui.pult.playerEdgeGlow !== false,
      function (checked) {
        ctx.store.setPultPrefs({ playerEdgeGlow: checked });
      }
    );
    section.appendChild(edgeGlow.wrapper);
    controls.playerEdgeGlow = edgeGlow.input;

    return section;
  }

  /**
   * Фон — общий функционал. Вкладка не копирует галерею и её обработчики,
   * а временно переносит готовый раздел «Фон» из общей модалки настроек.
   * При закрытии «Пульта» раздел возвращается на прежнее место.
   */
  function buildBackground() {
    const section = dom.el("section", {
      id: "pult-settings-background",
      class: "pult-settings__section",
      dataset: { section: "background" },
      attrs: { role: "tabpanel", "aria-labelledby": "pult-settings-tab-background" },
      hidden: true,
    });
    backgroundSlot = dom.el("div", { class: "pult-background-slot" });
    section.appendChild(backgroundSlot);
    return section;
  }

  function mountBackground() {
    if (!backgroundSection || !backgroundSlot) return;
    if (!MR.domHost) return;
    if (MR.domHost.isMounted("bg-section")) return;
    // BUG[2]: дефолтная плитка в «Пульте» называется «Без фона» (§9:
    // фоновой визуализации здесь нет), подпись обновляется до показа.
    if (MR.settingsUI && typeof MR.settingsUI.syncBackgrounds === "function") {
      MR.settingsUI.syncBackgrounds();
    }

    if (!backgroundHint) {
      backgroundHint = backgroundSection.querySelector(".settings-section__hint");
      backgroundHintText = backgroundHint ? backgroundHint.textContent : "";
    }

    MR.domHost.mount({
      id: "bg-section",
      nodeOrFactory: backgroundSection,
      host: backgroundSlot,
      className: "pult-background",
    });
    if (backgroundHint) backgroundHint.textContent = BACKGROUND_HINT;
  }

  function releaseBackground() {
    if (!backgroundSection || !MR.domHost) return;
    if (!MR.domHost.isMounted("bg-section")) return;

    MR.domHost.unmount("bg-section");
    // Возврат в «Карточки»: подпись дефолтной плитки снова «Визуализация».
    if (MR.settingsUI && typeof MR.settingsUI.syncBackgrounds === "function") {
      MR.settingsUI.syncBackgrounds();
    }
    if (backgroundHint) backgroundHint.textContent = backgroundHintText;
    backgroundHint = null;
    backgroundHintText = "";
  }

  function bindTabsKeyboard(tabsHost) {
    if (!tabsHost || tabsHost.__pultTabsBound) return;
    tabsHost.__pultTabsBound = true;
    tabsHost.addEventListener("keydown", function (event) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" &&
          event.key !== "ArrowUp" && event.key !== "ArrowDown" &&
          event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      const tabs = TABS.map(function (tab) { return tab.id; });
      // Считаем от вкладки в фокусе (а не только от активной): клик мышью
      // переключает вкладку, но фокус может остаться на другой вкладке.
      const focused = event.target && typeof event.target.getAttribute === "function"
        ? event.target.getAttribute("data-pult-settings-tab")
        : null;
      let index = tabs.indexOf(focused || activeTab);
      if (index < 0) index = 0;
      // B25: на десктопе вкладки — вертикальная колонка, поэтому работают
      // и стрелки вверх/вниз; горизонтальные вкладки телефона — влево/вправо.
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        index = (index + 1) % tabs.length;
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        index = (index - 1 + tabs.length) % tabs.length;
      } else if (event.key === "Home") index = 0;
      else index = tabs.length - 1;
      setTab(tabs[index]);
      const next = tabsHost.querySelector('[data-pult-settings-tab="' + tabs[index] + '"]');
      if (next) next.focus();
    });
  }

  function buildTabs() {
    const tabsHost = dom.el("div", {
      id: "pult-settings-tabs",
      class: "pult-settings__tabs",
      attrs: { role: "tablist", "aria-label": "Разделы настроек" },
    });

    TABS.forEach(function (tab) {
      const button = dom.el("button", {
        id: "pult-settings-tab-" + tab.id,
        type: "button",
        role: "tab",
        class: "pult-settings__tab",
        dataset: { pultSettingsTab: tab.id },
        attrs: { "aria-selected": String(tab.id === activeTab), "aria-controls": "pult-settings-" + tab.id },
        tabIndex: tab.id === activeTab ? 0 : -1,
        text: tab.label,
      });
      button.addEventListener("click", function () {
        setTab(tab.id);
      });
      tabsHost.appendChild(button);
    });

    return tabsHost;
  }

  function buildContentRoot() {
    controls = { layout: [], theme: [], panels: {}, columns: {}, accents: [], waveMode: [], playerColor: [] };

    const node = dom.el("div", { class: "pult-settings" });

    const tabsHost = buildTabs();
    const contentHost = dom.el("div", { class: "pult-settings__content", id: "pult-settings-content" });
    contentHost.appendChild(buildInterface());
    contentHost.appendChild(buildPanels());
    contentHost.appendChild(buildTable());
    contentHost.appendChild(buildBackground());
    contentHost.appendChild(buildAccent());

    node.appendChild(tabsHost);
    node.appendChild(contentHost);
    return node;
  }

  /** «Дополнительные настройки…»: старое окно «Карточек». */
  function onExtraClick() {
    closeHost();
    ctx.actions.openLegacySettings();
  }

  /** Строит кнопку «Дополнительные настройки…» (для слоя, без id-дубля). */
  function buildExtraButton() {
    const button = dom.el("button", {
      type: "button",
      class: "pult-btn pult-btn--ghost",
      attrs: { "aria-label": "Дополнительные настройки… — старое окно настроек «Карточек»" },
      text: "Дополнительные настройки…",
    });
    button.addEventListener("click", onExtraClick);
    return button;
  }

  /** Кнопка «Дополнительные…» готова к работе (без повторных обработчиков). */
  function ensureExtraButton(extraNode) {
    if (extraNode) {
      if (!extraNode.__pultExtraBound) {
        extraNode.__pultExtraBound = true;
        extraNode.addEventListener("click", onExtraClick);
      }
      return extraNode;
    }
    const button = buildExtraButton();
    button.__pultExtraOwn = true;
    return button;
  }

  function setTab(id) {
    activeTab = TABS.some(function (tab) { return tab.id === id; }) ? id : "interface";
    const tabsHost = contentRoot ? dom.$("#pult-settings-tabs", contentRoot) : null;
    const contentHost = contentRoot ? dom.$("#pult-settings-content", contentRoot) : null;
    if (!tabsHost || !contentHost) return;
    Array.prototype.forEach.call(tabsHost.querySelectorAll("[data-pult-settings-tab]"), function (button) {
      const active = button.getAttribute("data-pult-settings-tab") === activeTab;
      button.setAttribute("aria-selected", String(active));
      button.classList.toggle("is-active", active);
      button.tabIndex = active ? 0 : -1;
    });
    Array.prototype.forEach.call(contentHost.querySelectorAll("[data-section]"), function (section) {
      section.hidden = section.getAttribute("data-section") !== activeTab;
    });
    // Фон переносится, пока вкладка активна (контент смонтирован в слой
    // или модалку), и возвращается при уходе с неё.
    if (activeTab === "background") mountBackground();
    else if (MR.domHost && MR.domHost.isMounted("bg-section")) releaseBackground();
  }

  function sync() {
    if (!ctx || !controls) return;
    const ui = ctx.store.state.ui;

    (controls.layout || []).forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.value === ui.layout));
    });
    (controls.theme || []).forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.value === ui.theme));
    });

    if (controls.panels) {
      Object.keys(controls.panels).forEach(function (key) {
        controls.panels[key].checked = ui.pult.panels[key] !== false;
      });
    }
    if (controls.columns) {
      Object.keys(controls.columns).forEach(function (key) {
        controls.columns[key].checked = ui.pult.columns[key] !== false;
      });
    }
    (controls.accents || []).forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.accent === ui.pult.accent));
    });
    (controls.waveMode || []).forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.value === (ui.pult.waveMode || "wave")));
    });
    (controls.playerColor || []).forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.value === (ui.pult.playerColor || "accent")));
    });
    if (controls.playerEdgeGlow) {
      controls.playerEdgeGlow.checked = ui.pult.playerEdgeGlow !== false;
    }

    if (controls.panels && controls.panels.groups) {
      const sidebarVisible = ui.pult.panels.sidebar !== false;
      controls.panels.groups.disabled = !sidebarVisible;
      const label = controls.panels.groups.closest(".pult-checkbox");
      if (label) label.classList.toggle("is-disabled", !sidebarVisible);
    }
  }

  /** Выбирает вкладку фоновой вкладки при открытии (mountBackground). */
  function applyOpenTab() {
    if (activeTab === "background") mountBackground();
  }

  /**
   * Переносит контент настроек в хост (контентный слой или модалка).
   * @param {Node} host контейнер (.pult-layer__body / #pult-settings-body)
   * @param {Node|null} extraNode кнопка «Дополнительные настройки…»:
   *   в слое её строит pult/index.js (buildExtraButtonDom), в модалке —
   *   переиспользуется кнопка из футера #pult-settings-extra; null —
   *   создаётся новая (кнопка ставится рядом с контентом).
   */
  function mountInto(host, extraNode) {
    if (!contentRoot || !host) return false;
    if (mountedHost === host) {
      // Уже смонтирован здесь: только обновляем состояние.
      sync();
      setTab(activeTab);
      applyOpenTab();
      return true;
    }
    unmount();

    mountedHost = host;
    host.textContent = "";
    host.appendChild(contentRoot);
    extraButton = ensureExtraButton(extraNode);
    if (!extraNode && extraButton) {
      // Хост без своей кнопки (только в тестах): кладём её после контента.
      host.appendChild(extraButton);
    }
    bindTabsKeyboard(dom.$("#pult-settings-tabs", contentRoot));
    sync();
    setTab(activeTab);
    applyOpenTab();
    return true;
  }

  /** Снимает контент с текущего хоста (без уничтожения DOM). */
  function unmount() {
    if (contentRoot && contentRoot.parentNode) {
      contentRoot.parentNode.removeChild(contentRoot);
    }
    mountedHost = null;
    // Кнопку убираем только если она наша (создана для слоя/теста);
    // кнопка модалки из index.html остаётся в её футере.
    if (extraButton && extraButton.__pultExtraOwn && extraButton.parentNode) {
      extraButton.parentNode.removeChild(extraButton);
    }
    if (extraButton && extraButton.__pultExtraOwn) extraButton = null;
  }

  /**
   * Закрывает текущий хост: контент снимается, фон возвращается, модалка
   * (если открыта) закрывается. Вызывается при переключении компоновки и
   * переходе в «Дополнительные настройки…».
   */
  function closeHost() {
    if (!contentRoot) return;
    unmount();
    releaseBackground();
    if (modal && MR.modal && typeof MR.modal.isOpen === "function" &&
        MR.modal.isOpen(modal)) {
      MR.modal.close(modal, { reason: "switch" });
    }
  }

  /**
   * Строит контент настроек (B04) для панельного слоя «Пульта».
   * Возвращает { root, setTab, sync, unmount } — слой вставляет root
   * в .pult-layer__body и держит открытым, пока панель не закроют.
   */
  function buildDom(tab) {
    if (!ctx) return null;
    if (tab) activeTab = tab;
    if (!contentRoot) contentRoot = buildContentRoot();
    sync();
    setTab(activeTab);
    return {
      root: contentRoot,
      setTab: setTab,
      sync: sync,
      unmount: unmount,
    };
  }

  /** Фолбэк: модалка #pult-settings-modal (слой недоступен). */
  function open(tab) {
    if (!modal || !modalBody) return;
    if (tab) activeTab = tab;
    buildDom(activeTab);
    // Контент переносится в тело модалки; кнопка «Дополнительные…» уже
    // живёт в футере модалки (#pult-settings-extra в index.html) —
    // перевешиваем её обработчик и переиспользуем.
    const existingExtra = dom.$("#pult-settings-extra", modal);
    mountInto(modalBody, existingExtra || null);
    MR.modal.open(modal, { onClose: closeHost });
    sync();
  }

  /** Выбирает вкладку по имени (внешний вызов при открытом контенте). */
  function selectTab(id) {
    if (!TABS.some(function (tab) { return tab.id === id; })) return;
    activeTab = id;
    if (id === "background") mountBackground();
    setTab(id);
  }

  function close() {
    if (!contentRoot) return;
    if (modal && MR.modal && typeof MR.modal.isOpen === "function" &&
        MR.modal.isOpen(modal)) {
      MR.modal.close(modal);
      return;
    }
    // Слой закрывает вызывающий (pult/index.js): снимаем контент и фон.
    closeHost();
  }

  function init(context) {
    ctx = context;
    modal = dom.$("#pult-settings-modal", ctx.root);
    modalBody = dom.$("#pult-settings-body", ctx.root);

    const wallpaperHeading = dom.$("#settings-wallpaper");
    backgroundSection = wallpaperHeading && wallpaperHeading.closest
      ? wallpaperHeading.closest(".settings-section")
      : null;
  }

  Pult.settings = {
    init: init,
    buildDom: buildDom,
    buildExtraButtonDom: buildExtraButton,
    mountInto: mountInto,
    unmount: unmount,
    selectTab: selectTab,
    open: open,
    close: close,
    sync: sync,
  };
})(window);
