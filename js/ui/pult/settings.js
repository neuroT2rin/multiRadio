/**
 * ui/pult/settings.js — собственный диалог настроек «Пульта».
 *
 * Это не старая модалка «Карточек»: здесь управляются только параметры
 * представления (компоновка, тема, акцент, видимые панели и колонки).
 * Фон и остальные общие настройки открываются отдельной кнопкой.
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
    orbit: "Орбита",
    tunnel: "Туннель",
    spiral: "Спираль",
    voice: "Голос",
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
  let tabsHost = null;
  let contentHost = null;
  let extraButton = null;
  let activeTab = "interface";
  let controls = null;
  let backgroundSection = null;
  let backgroundSlot = null;
  let backgroundHome = null;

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
        onChange(option.value);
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
        MR.modal.close(modal, { reason: "layout" });
        ctx.store.setLayout("cards");
      }
    });
    section.appendChild(row("Компоновка", "«Пульт» — основной вид. «Карточки» — прежний интерфейс.", layout));

    const theme = segmented([
      { value: "dark", label: THEME_LABELS.dark },
      { value: "light", label: THEME_LABELS.light },
      { value: "auto", label: THEME_LABELS.auto },
    ], ctx.store.state.ui.theme, function (value) {
      ctx.store.setTheme(value);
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
    // базовых режима + шесть «больших» визуализаций в минималистичном
    // стиле «Пульта» (только акцентный цвет, без цветных градиентов).
    const waveModeSpec = (MR.config && MR.config.pult && MR.config.pult.waveModes) ||
      ["wave", "ribbon", "sparkle"];
    const waveMode = segmented(waveModeSpec.map(function (value) {
      return { value: value, label: WAVE_MODE_LABELS[value] || value };
    }), ctx.store.state.ui.pult.waveMode || "wave", function (value) {
      ctx.store.setPultPrefs({ waveMode: value });
    });
    section.appendChild(row("Полоса потока", "Визуализация звука в панели плеера: от Волны до Голоса.", waveMode));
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
    if (backgroundSection.parentNode === backgroundSlot) return;

    if (!backgroundHome) {
      const hint = backgroundSection.querySelector(".settings-section__hint");
      backgroundHome = {
        parent: backgroundSection.parentNode,
        next: backgroundSection.nextSibling,
        hint: hint,
        hintText: hint ? hint.textContent : "",
      };
    }

    backgroundSection.classList.add("pult-background");
    backgroundSlot.appendChild(backgroundSection);
    if (backgroundHome.hint) backgroundHome.hint.textContent = BACKGROUND_HINT;
  }

  function releaseBackground() {
    if (!backgroundHome || !backgroundSection) return;

    const home = backgroundHome;
    backgroundHome = null;

    if (backgroundSection.parentNode === backgroundSlot) {
      if (home.parent) {
        if (home.next && home.next.parentNode === home.parent) {
          home.parent.insertBefore(backgroundSection, home.next);
        } else {
          home.parent.appendChild(backgroundSection);
        }
      }
    }
    backgroundSection.classList.remove("pult-background");
    if (home.hint) home.hint.textContent = home.hintText;
  }

  function build() {
    controls = { layout: [], theme: [], panels: {}, columns: {}, accents: [], waveMode: [] };

    tabsHost.textContent = "";
    contentHost.textContent = "";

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

    contentHost.appendChild(buildInterface());
    contentHost.appendChild(buildPanels());
    contentHost.appendChild(buildTable());
    contentHost.appendChild(buildBackground());
    contentHost.appendChild(buildAccent());
  }

  function setTab(id) {
    activeTab = TABS.some(function (tab) { return tab.id === id; }) ? id : "interface";
    Array.prototype.forEach.call(tabsHost.querySelectorAll("[data-pult-settings-tab]"), function (button) {
      const active = button.getAttribute("data-pult-settings-tab") === activeTab;
      button.setAttribute("aria-selected", String(active));
      button.classList.toggle("is-active", active);
      button.tabIndex = active ? 0 : -1;
    });
    Array.prototype.forEach.call(contentHost.querySelectorAll("[data-section]"), function (section) {
      section.hidden = section.getAttribute("data-section") !== activeTab;
    });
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

    if (controls.panels && controls.panels.groups) {
      const sidebarVisible = ui.pult.panels.sidebar !== false;
      controls.panels.groups.disabled = !sidebarVisible;
      const label = controls.panels.groups.closest(".pult-checkbox");
      if (label) label.classList.toggle("is-disabled", !sidebarVisible);
    }
  }

  function open(tab) {
    if (!modal) return;
    if (tab) activeTab = tab;
    mountBackground();
    sync();
    setTab(activeTab);
    MR.modal.open(modal, { onClose: releaseBackground });
    sync();
  }

  function close() {
    if (modal) MR.modal.close(modal);
  }

  function init(context) {
    ctx = context;
    modal = dom.$("#pult-settings-modal", ctx.root);
    tabsHost = dom.$("#pult-settings-tabs", ctx.root);
    contentHost = dom.$("#pult-settings-content", ctx.root);
    extraButton = dom.$("#pult-settings-extra", ctx.root);

    const wallpaperHeading = dom.$("#settings-wallpaper");
    backgroundSection = wallpaperHeading && wallpaperHeading.closest
      ? wallpaperHeading.closest(".settings-section")
      : null;

    if (!modal || !tabsHost || !contentHost) return;

    build();
    sync();

    if (extraButton) {
      extraButton.addEventListener("click", function () {
        MR.modal.close(modal, { reason: "extra" });
        ctx.actions.openLegacySettings();
      });
    }

    tabsHost.addEventListener("keydown", function (event) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" &&
          event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      const tabs = TABS.map(function (tab) { return tab.id; });
      let index = tabs.indexOf(activeTab);
      if (event.key === "ArrowRight") index = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft") index = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") index = 0;
      else index = tabs.length - 1;
      setTab(tabs[index]);
      const next = tabsHost.querySelector('[data-pult-settings-tab="' + tabs[index] + '"]');
      if (next) next.focus();
    });
  }

  Pult.settings = {
    init: init,
    open: open,
    close: close,
    sync: sync,
  };
})(window);
