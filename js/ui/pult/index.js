/**
 * ui/pult/index.js — контроллер представления «Пульт» (U3).
 *
 * «Пульт» — отдельный DOM (#pult-root), отдельные меню/панели/настройки и
 * свой плеер. Он не перебирает старый интерфейс по кускам: старый экран
 * скрывается CSS, а общими остаются MR.store, MR.audio, команды и сервисы.
 *
 * Здесь: активность представления, связка фильтров с общим стором,
 * видимость панелей, боковая панель на телефоне, перенос общих панелей
 * (эквалайзер/записи/источники) по запросу, контентный слой основной
 * панели (MR.pultUI.openPanel/closePanel/isPanelOpen) и публичный API.
 * B04: настройки «Пульта» открываются этим же слоем (id "settings"),
 * а открытая панель подсвечивает кнопку data-pult-open в библиотеке.
 * №19: при открытом слое активна только кнопка панели — подсветка
 * категории/группы библиотеки гаснет (refreshLibraryTabs) и возвращается
 * при закрытии.
 *
 * T06: рендер разбит на зоны (`Pult.render(zones)`): подписки на стор
 * перерисовывают только то, что зависит от события; health обновляет строки
 * таблицы точечно и коалесится в один кадр; ввод поиска дебаунсится.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const Pult = (MR.pult = MR.pult || {});
  const dom = MR.dom;
  const store = MR.store;

  const NARROW_BREAKPOINT = 900;
  /** T06: задержка поиска «Пульта» (как у «Карточек», §15.6). */
  const SEARCH_DEBOUNCE = 150;
  /**
   * T06 (§15.1): зоны рендера в каноническом порядке. Полный набор —
   * renderAll(); render(zones) — только запрошенные зоны.
   */
  const ALL_ZONES = ["prefs", "heading", "toolbar", "library", "table", "player", "settings"];
  const panels = {
    equalizer: { node: "#panel-equalizer", title: "Эквалайзер", subtitle: "10 полос и предусиление" },
    recordings: { node: "#panel-recordings", title: "Записи эфира", subtitle: "Личные копии фрагментов" },
    // «info» (Источники и сеть) открывается контентным слоем openInfoLayer(),
    // не модалкой: плеер и строка состояния остаются доступными (B03).
  };

  let root = null;
  let ctx = null;
  let initialized = false;
  let active = false;
  // T03: пока идёт activate(), подписки на данные уже живы (реестр вызывает
  // активацию после bindStoreEvents) — глушим промежуточные renderAll, как
  // было, когда активация шла до подписки. Финальный renderAll — в конце.
  let activating = false;
  let offs = [];
  let sidebarOpen = false;
  let backgroundInert = false;
  let panelState = null;
  let panelModal = null;
  let documentKeydownHandler = null;
  let resizeHandler = null;

  // Рендер таблицы, отложенный на время открытого меню строки: пересборка
  // tbody убила бы строку-якорь, а безусловный closeRow — само меню (баг 1).
  let tableRenderPending = false;
  /** T06: событие health уже запланировало один updateRowStates() в кадре. */
  let healthRenderQueued = false;
  /** T06: отмена устаревшего debounce-ввода поиска (очистка/деактивация). */
  let searchSeq = 0;
  /** T06 (§15.2): снимок ui до прошлого события `ui` — дешёвый diff префов. */
  let uiSnapshot = null;

  function isNarrow() {
    return typeof global.innerWidth === "number" && global.innerWidth <= NARROW_BREAKPOINT;
  }

  /* ------------------------------------------------------------------------ */
  /* Навигация (T04): единственный источник — store.nav (§11.4)                 */
  /* ------------------------------------------------------------------------ */

  /** Копия NavState из стора (T04). */
  function nav() {
    return store.getNav();
  }

  /**
   * Живое представление навигации для подсистем «Пульта» (library/menus/
   * table/player читают ctx.state.category/groupId/query/workingOnly и
   * менять их не должны). Геттеры читают стор — второй истины нет.
   */
  const navView = {
    get category() { return nav().scope; },
    get groupId() { return nav().groupId; },
    get query() { return nav().query; },
    get workingOnly() { return nav().workingOnly; },
  };

  /** Запись навигации — только через стор; «второй истины» больше нет. */
  function syncFilters(patch) {
    return store.setNav(patch || {});
  }

  function selectCategory(category) {
    if (["all", "favorites", "recent"].indexOf(category) === -1) return;
    // B02: переход в категорию библиотеки закрывает редактор группы;
    // при несохранённом составе — с подтверждением.
    if (Pult.groupEdit && Pult.groupEdit.isOpen()) {
      Pult.groupEdit.requestClose("navigate").then(function (closed) {
        if (closed) applyCategory(category);
      });
      return;
    }
    applyCategory(category);
  }

  function applyCategory(category) {
    if (layerState.id) closePanelLayer(false);
    closeSidebar(true);
    syncFilters({ scope: category, groupId: null });
  }

  function selectGroup(groupId) {
    if (!store.getGroup(groupId)) {
      MR.toast.error("Группа не найдена.");
      return;
    }
    // B02: переход к группе закрывает редактор (с подтверждением при
    // несохранённом составе).
    if (Pult.groupEdit && Pult.groupEdit.isOpen()) {
      Pult.groupEdit.requestClose("navigate").then(function (closed) {
        if (closed) applyGroup(groupId);
      });
      return;
    }
    applyGroup(groupId);
  }

  function applyGroup(groupId) {
    if (layerState.id) closePanelLayer(false);
    closeSidebar(true);
    syncFilters({ scope: "group", groupId: groupId });
  }

  function sortBy(key) {
    const requested = String(key || "");
    const spec = MR.config.pult;
    if (spec.sorts.indexOf(requested) === -1) return;
    const current = store.state.ui.pult.sort;
    const dir = current.key === requested ? (current.dir === "asc" ? "desc" : "asc") : "asc";
    store.setPultPrefs({ sort: { key: requested, dir: dir } });
  }

  function toggleFavorite(stationId) {
    if (stationId) store.toggleFavorite(stationId);
  }

  function playStation(stationId) {
    if (!stationId) return;
    const playback = store.state.playback;
    if (playback.stationId === stationId) {
      if (MR.audio && typeof MR.audio.toggle === "function") MR.audio.toggle();
      return;
    }
    if (MR.audio && typeof MR.audio.playStation === "function") {
      MR.audio.playStation(stationId);
    }
  }

  /**
   * Команды разделов из общей шины («view:*») в «Пультах» открывают
   * категории библиотеки или встроенные панели, а не скрытые вкладки «Карточек».
   */
  function openView(name) {
    switch (String(name || "")) {
      case "stations":
        selectCategory("all");
        return true;
      case "favorites":
        selectCategory("favorites");
        return true;
      case "recent":
        selectCategory("recent");
        return true;
      case "equalizer":
      case "recordings":
      case "stats":
      case "settings":
        if (layerState.id) closePanelLayer(false);
        openPanel(name);
        return true;
      default:
        return false;
    }
  }

  /** «/» в «Пультах» переводит фокус в собственный поиск, не трогая скрытый старый. */
  function focusSearch() {
    if (!active || !root) return;
    if (sidebarOpen) closeSidebar(false);
    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false });
    const search = dom.$("#pult-search", root);
    if (!search) return;
    search.focus();
    if (typeof search.select === "function") search.select();
  }

  function showAllStations() {
    selectCategory("all");
  }

  function clearSearch() {
    // T06 (§15.6): очистка — немедленно, отложенный ввод устаревает.
    searchSeq += 1;
    const search = dom.$("#pult-search", root);
    if (search) search.value = "";
    updateSearchClear("");
    const current = nav();
    if (current.query !== "" || current.workingOnly) {
      syncFilters({ query: "", workingOnly: false });
    }
    updateToolbar();
  }

  /* ------------------------------------------------------------------------ */
  /* Меню, настройки и панели                                                   */
  /* ------------------------------------------------------------------------ */

  /**
   * Настройки «Пульта» (B04): контентный слой #pult-panel-layer поверх
   * основной панели — плеер и строка состояния остаются доступными.
   * Контент строит Pult.settings (вкладки «Интерфейс/Панели/Таблица/Фон/
   * Акцент», mountBackground/releaseBackground как раньше). Если слой
   * недоступен — модалка #pult-settings-modal (фолбэк, как group-edit.js).
   */
  function openSettings(tab) {
    closeSidebar(false);
    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false });
    if (openSettingsLayer(tab)) return;
    if (Pult.settings) Pult.settings.open(tab);
  }

  function openSettingsLayer(tab) {
    if (!Pult.settings || typeof Pult.settings.buildDom !== "function") return false;
    // Слой уже открыт с этим id: применяем вкладку без повторного mount.
    if (isPanelOpenApi("settings")) {
      Pult.settings.selectTab(tab);
      return true;
    }
    const opened = openPanelLayerApi({
      id: "settings",
      title: "Настройки пульта",
      subtitle: "Представление, панели, таблица, фон и акцент",
      mount: function (body, actions) {
        const built = Pult.settings.buildDom(tab);
        if (!built || !body) return;
        const extraNode = actions ? Pult.settings.buildExtraButtonDom() : null;
        Pult.settings.mountInto(body, extraNode);
        if (extraNode && actions) {
          actions.textContent = "";
          actions.appendChild(extraNode);
        }
      },
      onClose: function () {
        // Снимает контент, возвращает #bg-gallery на место; модалку не
        // трогает (она закрыта — это путь слоя).
        if (Pult.settings) Pult.settings.close();
      },
    });
    return opened;
  }

  function openLegacySettings() {
    // Настройки «Пульта» (слой или модалка) закрываются: старое окно
    // «Карточек» не должно открыться под ними.
    if (isPanelOpenApi("settings")) closePanelLayer(false);
    if (Pult.settings) Pult.settings.close();
    closeSidebar(false);
    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false });
    MR.commands.run("settings:open-legacy");
  }

  function openRowMenu(button, stationId) {
    if (Pult.menus) Pult.menus.openRow(button, stationId);
  }

  function closePultModals() {
    if (Pult.settings) Pult.settings.close();
    closePanelModal();
  }

  function openPanel(kind) {
    closeSidebar(false);
    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false });

    // B02: открытие панели закрывает редактор группы (с подтверждением
    // при несохранённом составе) — редактор не должен остаться под слоем.
    if (Pult.groupEdit && Pult.groupEdit.isOpen()) {
      Pult.groupEdit.requestClose("navigate").then(function (closed) {
        if (closed) openPanelNow(kind);
      });
      return;
    }
    openPanelNow(kind);
  }

  function openPanelNow(kind) {
    if (kind === "settings") {
      openSettings();
      return;
    }
    if (kind === "stats") {
      MR.commands.run("stats:open");
      return;
    }
    if (kind === "info") {
      openInfoLayer();
      return;
    }
    if (!panels[kind]) return;
    openPanelModal(kind);
  }

  /**
   * «Источники и сеть»: контентный слой #pult-panel-layer с физическим
   * переносом #info-card (паттерн mountBackground/releaseBackground).
   * Плеер и строка состояния остаются доступными — это не модалка (B03).
   */
  function openInfoLayer() {
    const source = dom.$("#info-card");
    if (!source) {
      MR.toast.error("Панель «Источники и сеть» недоступна.");
      return;
    }

    if (isPanelOpenApi("info")) {
      // Слой уже открыт — переиспользуем, повторного mount не будет.
      return;
    }

    let home = null;

    openPanelLayerApi({
      id: "info",
      title: "Источники и сеть",
      subtitle: "Как приложение выбрало текущий поток",
      mount: function (body) {
        home = {
          parent: source.parentNode,
          next: source.nextSibling,
          hidden: source.hidden,
        };
        source.hidden = false;
        source.classList.add("pult-embedded-panel");
        body.appendChild(source);
      },
      onClose: function () {
        if (!home) return;
        if (source.parentNode) source.parentNode.removeChild(source);
        if (home.parent) {
          if (home.next && home.next.parentNode === home.parent) {
            home.parent.insertBefore(source, home.next);
          } else {
            home.parent.appendChild(source);
          }
        }
        source.hidden = home.hidden;
        source.classList.remove("pult-embedded-panel");
        home = null;
      },
    });
  }

  function openPanelModal(kind) {
    const spec = panels[kind];
    const source = spec ? dom.$(spec.node) : null;
    if (!spec || !source || !panelModal) return;

    if (panelState) {
      // Уже открыта другая общая панель — вернём её на место.
      if (MR.modal.isOpen(panelModal)) MR.modal.close(panelModal, { reason: "switch-panel" });
      else restorePanel();
    }

    if (Pult.settings) Pult.settings.close();

    const body = dom.$("#pult-panel-body", root);
    const title = dom.$("#pult-panel-title", root);
    const subtitle = dom.$("#pult-panel-subtitle", root);
    const actions = dom.$("#pult-panel-actions", root);
    if (!body) return;
    if (title) title.textContent = spec.title;
    if (subtitle) subtitle.textContent = spec.subtitle;
    if (actions) actions.hidden = kind !== "equalizer";

    panelState = {
      node: source,
      parent: source.parentNode,
      next: source.nextSibling,
      hidden: source.hidden,
      kind: kind,
    };

    source.hidden = false;
    source.classList.add("pult-embedded-panel");
    body.appendChild(source);

    // №12: панель «Записи» открывается в «Пульте» без события view — список
    // перечитываем при открытии, иначе карточки устаревают, пока панель была
    // закрыта (record:saved обновляет только открытую панель).
    if (kind === "recordings" && MR.recordingsUI &&
        typeof MR.recordingsUI.load === "function") {
      MR.recordingsUI.load();
    }

    MR.modal.open(panelModal, {
      onClose: restorePanel,
    });
  }

  function restorePanel() {
    if (!panelState) return;
    const state = panelState;
    panelState = null;

    const body = dom.$("#pult-panel-body", root);
    const source = state.node;
    if (source.parentNode) source.parentNode.removeChild(source);

    if (state.parent) {
      if (state.next && state.next.parentNode === state.parent) {
        state.parent.insertBefore(source, state.next);
      } else {
        state.parent.appendChild(source);
      }
    }

    source.hidden = state.hidden;
    source.classList.remove("pult-embedded-panel");
    if (body) body.textContent = "";
    const actions = dom.$("#pult-panel-actions", root);
    if (actions) actions.hidden = true;
  }

  function closePanelModal() {
    if (!panelModal) return;
    if (MR.modal.isOpen(panelModal)) MR.modal.close(panelModal, { reason: "pult" });
    else restorePanel();
  }

  /* ------------------------------------------------------------------------ */
  /* Контентный слой основной панели (#pult-panel-layer, B03)                  */
  /* ------------------------------------------------------------------------ */

  /**
   * Немодальный слой ПОВЕРХ #pult-main (плеер и строка состояния остаются
   * доступными — отличие от модалки #pult-panel-modal). Один активный слой;
   * повторный openPanel с тем же id переиспользует его без повторного mount.
   */
  const layerState = {
    id: null,
    spec: null,
    nodes: null,
    mountCalled: false,
    source: null,
  };

  function ensureLayerNodes() {
    if (layerState.nodes || !root) return layerState.nodes;
    const main = dom.$("#pult-main", root);
    if (!main) return null;

    const back = dom.el("button", {
      type: "button",
      class: "pult-layer__back",
      attrs: { "aria-label": "Назад к списку станций" },
    },
      dom.el("span", { class: "pult-icon", attrs: { "aria-hidden": "true" }, dataset: { pultIcon: "arrowLeft" } }),
      dom.el("span", { class: "pult-layer__back-label", text: "Назад" })
    );

    // №4: в шапке контентных слоёв нет крестика — «Назад» и Esc уже
    // закрывают слой; крестики остаются только в модалках-фолбэках
    // (#pult-panel-modal, #pult-settings-modal), где «Назад» нет.

    const layer = dom.el("div", {
      class: "pult-panel-layer",
      id: "pult-panel-layer",
      attrs: { role: "region", "aria-label": "Панель" },
    },
      dom.el("header", { class: "pult-layer__head" },
        back,
        dom.el("div", { class: "pult-layer__titles" },
          dom.el("h2", { class: "pult-layer__title", id: "pult-layer-title", text: "" }),
          dom.el("p", { class: "pult-layer__subtitle", id: "pult-layer-subtitle", text: "" })
        )
      ),
      dom.el("div", { class: "pult-layer__body", id: "pult-layer-body" }),
      dom.el("footer", { class: "pult-layer__actions", id: "pult-layer-actions", attrs: { hidden: "" } })
    );

    layer.hidden = true;
    main.appendChild(layer);
    if (ctx && ctx.icons) ctx.icons.apply(layer);

    back.addEventListener("click", function () { closePanelApi(); });

    layerState.nodes = {
      main: main,
      layer: layer,
      back: back,
      title: dom.$("#pult-layer-title", layer),
      subtitle: dom.$("#pult-layer-subtitle", layer),
      body: dom.$("#pult-layer-body", layer),
      actions: dom.$("#pult-layer-actions", layer),
    };
    return layerState.nodes;
  }

  function openPanelLayer(spec) {
    const nodes = ensureLayerNodes();
    if (!nodes) return false;

    // Снимок фокуса до открытия: сюда вернём его при закрытии.
    if (!layerState.id) {
      layerState.source = document.activeElement &&
        root.contains(document.activeElement) ? document.activeElement : null;
    }

    const sameLayer = layerState.id === spec.id;
    if (!sameLayer) {
      // Другой слой открыт — закрываем его без возврата фокуса.
      if (layerState.id) closePanelLayer(false);
      layerState.id = spec.id;
      layerState.spec = spec;
      layerState.mountCalled = false;
    }

    nodes.title.textContent = spec.title || "";
    if (nodes.subtitle) {
      nodes.subtitle.textContent = spec.subtitle || "";
      nodes.subtitle.hidden = !spec.subtitle;
    }

    // №4: «Назад» — единственная кнопка закрытия контентного слоя;
    // крестик дублировал её и убран (крестики — только в модалках).
    const closable = spec.closable !== false;
    nodes.back.hidden = !closable;

    nodes.main.classList.add("pult-main--layered");
    nodes.layer.hidden = false;
    nodes.layer.setAttribute("aria-label", spec.title || "Панель");

    // B04: открытая панель подсвечивает свою кнопку в библиотеке
    // (data-pult-open с тем же id) — как выделенная категория.
    updateOpenPanelHighlight(true);

    // №19: при открытом контентном слое активна ТОЛЬКО кнопка панели —
    // подсветка категории/группы библиотеки гаснет (визуально,
    // состояние навигации в сторе не меняется).
    refreshLibraryTabs();

    if (!layerState.mountCalled && typeof spec.mount === "function") {
      layerState.mountCalled = true;
      spec.mount(nodes.body, nodes.actions);
      if (ctx && ctx.icons) ctx.icons.apply(nodes.layer);
    }

    // Фокус: «Назад» (или шапка) — первый интерактивный элемент слоя.
    if (closable) nodes.back.focus();
    return true;
  }

  /**
   * B04: подсветка активной вкладки библиотеки. Кнопка
   * [data-pult-open="<id>"] в #pult-sidebar получает .is-active и
   * aria-current (как у категорий — см. setActive в library.js).
   */
  function updateOpenPanelHighlight(active) {
    if (!layerState.id || !root) return;
    const sidebar = dom.$("#pult-sidebar", root);
    if (!sidebar) return;
    Array.prototype.forEach.call(
      sidebar.querySelectorAll("[data-pult-open]"),
      function (button) {
        const match = button.getAttribute("data-pult-open") === layerState.id;
        button.classList.toggle("is-active", Boolean(active && match));
        if (active && match) button.setAttribute("aria-current", "page");
        else button.removeAttribute("aria-current");
      }
    );
  }

  /**
   * №19: одна активная вкладка библиотеки. Контентный слой подсвечивает
   * свою кнопку (updateOpenPanelHighlight), а категория и выбранная
   * группа на время гаснут; при закрытии слоя подсветка возвращается.
   * Обновление точечное (refreshActive в library.js): список групп не
   * пересобирается, фокус в библиотеке не теряется.
   */
  function refreshLibraryTabs() {
    if (Pult.library && typeof Pult.library.refreshActive === "function") {
      Pult.library.refreshActive();
    }
  }

  function closePanelLayer(restoreFocus) {
    if (!layerState.id) return;
    const nodes = layerState.nodes;
    const spec = layerState.spec;

    // B04: панель закрыта — снимаем подсветку кнопки в библиотеке
    // (до сброса id: функция читает layerState.id).
    updateOpenPanelHighlight(false);

    layerState.id = null;
    layerState.spec = null;
    layerState.mountCalled = false;

    if (nodes) {
      nodes.layer.hidden = true;
      nodes.main.classList.remove("pult-main--layered");
      if (nodes.body) nodes.body.textContent = "";
      if (nodes.actions) nodes.actions.textContent = "";
    }

    // №19: слой закрыт — категория/группа библиотеки снова активны.
    refreshLibraryTabs();

    if (typeof spec.onClose === "function") spec.onClose();

    if (restoreFocus !== false && layerState.source &&
        typeof layerState.source.focus === "function" &&
        root.contains(layerState.source)) {
      try { layerState.source.focus({ preventScroll: true }); }
      catch (error) { layerState.source.focus(); }
    }
    layerState.source = null;
  }

  /** Публичный API слоя: контентная панель поверх основной области. */
  function openPanelLayerApi(options) {
    const opts = options || {};
    const id = String(opts.id || "");
    if (!id || !active || !root) return false;
    return openPanelLayer({
      id: id,
      title: opts.title,
      subtitle: opts.subtitle,
      mount: typeof opts.mount === "function" ? opts.mount : null,
      onClose: typeof opts.onClose === "function" ? opts.onClose : null,
      closable: opts.closable !== false,
    });
  }

  function closePanelApi() {
    if (!layerState.id) return false;
    closePanelLayer(true);
    return true;
  }

  function isPanelOpenApi(id) {
    if (!layerState.id) return false;
    return id === undefined ? true : layerState.id === String(id);
  }

  /* ------------------------------------------------------------------------ */
  /* Панели «Пульта»                                                            */
  /* ------------------------------------------------------------------------ */

  /* ------------------------------------------------------------------------ */
  /* Цвет нижних панелей «Пульта» (№2)                                          */
  /* ------------------------------------------------------------------------ */

  /**
   * Производный акцентный цвет плеера и строки состояния. Источники:
   * палитры warm/graphite/green (фиксированные hex), «Из фона» — inline
   * --wallpaper-accent (или --accent) из MR.wallpaper (applyAccents), без
   * фона в «auto» — тёплый дефолт. hex → HSL: S = clamp(S*2.1, 0.35..0.7),
   * L = 0.16..0.24 (тёмная) / 0.88..0.93 (светлая) — utils.deriveAccentSurface.
   * Значения пишутся inline на <html> как --pult-player-accent /
   * --pult-player-accent-ink (pult.css гейтит их по data-pult-player-color).
   * В режиме «bg» и на ошибку разбора переменные снимаются.
   */
  function applyPlayerColor() {
    const html = document.documentElement;
    const style = html.style;
    const supportsVars = style && typeof style.setProperty === "function" &&
      typeof style.removeProperty === "function";
    if (!root || !html.classList || !html.dataset) return;
    const prefs = store.state.ui.pult;
    const accentMode = prefs.playerColor !== "bg";

    if (html.dataset.pultPlayerColor !== (accentMode ? "accent" : "bg")) {
      html.dataset.pultPlayerColor = accentMode ? "accent" : "bg";
    }
    if (!supportsVars) return;
    style.removeProperty("--pult-player-accent");
    style.removeProperty("--pult-player-accent-ink");
    if (!accentMode) return;

    const derived = MR.utils.deriveAccentSurface(
      resolvePultAccentHex(html),
      { light: isLightPultTheme() }
    );
    if (!derived) return; // неразборчивый цвет: pult.css оставит цвет темы
    style.setProperty("--pult-player-accent", derived.hex);
    style.setProperty("--pult-player-accent-ink", derived.ink);
  }

  /** hex текущего акцента «Пульта»: палитры или «Из фона». */
  function resolvePultAccentHex(html) {
    const prefs = store.state.ui.pult;
    const map = {
      warm: { dark: "#d2a05e", light: "#9c6a2e" },
      graphite: { dark: "#c8cbd1", light: "#4b525c" },
      green: { dark: "#8fb58f", light: "#416e46" },
    };
    const light = isLightPultTheme();
    if (prefs.accent === "warm" || prefs.accent === "graphite" || prefs.accent === "green") {
      const palette = map[prefs.accent];
      if (palette) return light ? palette.light : palette.dark;
    }
    // «auto»: акцент обоев (--wallpaper-accent/--accent из wallpaper.js),
    // без фона — тёплый дефолт (токен темы).
    if (typeof getComputedStyle === "function") {
      const computed = getComputedStyle(html);
      const wallpaper = computed.getPropertyValue("--wallpaper-accent");
      if (wallpaper && String(wallpaper).trim().charAt(0) === "#") {
        return String(wallpaper).trim();
      }
      const accent = computed.getPropertyValue("--accent");
      if (accent && String(accent).trim().charAt(0) === "#") {
        return String(accent).trim();
      }
    }
    return light ? "#9c6a2e" : "#d2a05e";
  }

  /** Фактическая светлая тема: auto учитывает prefers-color-scheme. */
  function isLightPultTheme() {
    const theme = store.state.ui.theme;
    if (theme === "auto") {
      if (MR.themeUI && typeof MR.themeUI.effectiveTheme === "function") {
        return MR.themeUI.effectiveTheme() === "light";
      }
      return Boolean(global.matchMedia && global.matchMedia("(prefers-color-scheme: light)").matches);
    }
    return theme === "light";
  }

  function applyPrefs() {
    if (!root) return;
    const ui = store.state.ui;
    const prefs = ui.pult;
    const html = document.documentElement;

    // В изолированных тестах документ бывает без <html>; в браузере он есть
    // всегда. Без узла настройки темы/акцента применять некуда.
    if (html && html.dataset) {
      html.dataset.pultAccent = prefs.accent || "auto";
      // №2: производный цвет нижних панелей (плеер + строка состояния).
      applyPlayerColor();
    }
    root.classList.toggle("pult--no-sidebar", prefs.panels.sidebar === false);
    root.classList.toggle("pult--no-player", prefs.panels.player === false);
    root.classList.toggle("pult--no-wave", prefs.panels.wave === false);
    root.classList.toggle("pult--no-status", prefs.panels.status === false);
    root.classList.toggle("pult--no-groups", prefs.panels.groups === false);

    // Минималистичный режим: в «Карточках» из него видно только избранное;
    // в «Пультах» убираем библиотеку и поиск, оставляя таблицу избранного.
    root.classList.toggle("pult--perf", Boolean(ui.perfMode));
    if (ui.perfMode && sidebarOpen) closeSidebar(false);
    if (ui.perfMode && layerState.id) closePanelLayer(false);

    const sidebarToggle = dom.$("#pult-sidebar-toggle", root);
    if (sidebarToggle) sidebarToggle.hidden = prefs.panels.sidebar === false;
    if (prefs.panels.sidebar === false && sidebarOpen) closeSidebar(false);
  }

  function updateHeading() {
    const heading = dom.$("#pult-heading", root);
    if (!heading) return;

    const current = nav();
    let label = "Все станции";
    if (store.state.ui.perfMode) {
      label = "Избранные";
    } else if (current.scope === "favorites") {
      label = "Избранные";
    } else if (current.scope === "recent") {
      label = "Недавние";
    } else if (current.scope === "group") {
      const group = store.getGroup(current.groupId);
      label = group ? group.name : "Группа";
    }
    heading.textContent = label;
  }

  function updateToolbar() {
    const search = dom.$("#pult-search", root);
    const clear = dom.$("#pult-search-clear", root);
    const working = dom.$("#pult-working", root);

    const current = nav();
    if (search && search.value !== current.query) search.value = current.query;
    if (clear) clear.hidden = !String(current.query || "");
    if (working) working.setAttribute("aria-pressed", String(Boolean(current.workingOnly)));
  }

  /**
   * T06: кнопка очистки поиска — по значению поля, а не по стору. Нужна,
   * чтобы индикатор появлялся сразу при вводе (запись в стор — после debounce).
   */
  function updateSearchClear(value) {
    const clear = dom.$("#pult-search-clear", root);
    if (!clear) return;
    clear.hidden = !String(value == null ? "" : value);
  }

  /** T06 (§15.6): немедленная очистка поиска (кнопка/Escape). */
  function clearQuery() {
    searchSeq += 1;
    const search = dom.$("#pult-search", root);
    if (search) search.value = "";
    updateSearchClear("");
    if (nav().query !== "") syncFilters({ query: "" });
    updateToolbar();
  }

  /** Дорисовка отложенного рендера таблицы (вызывается menus.js menuClosed). */
  function flushDeferredTableRender() {
    if (!tableRenderPending) return;
    tableRenderPending = false;
    if (active) renderZones(["table"]);
  }

  /* ------------------------------------------------------------------------ */
  /* Зоны рендера (T06)                                                        */
  /* ------------------------------------------------------------------------ */

  /**
   * Зона "table": при открытом меню строки полная пересборка tbody убила бы
   * строку-якорь (баг 1), поэтому рендер откладывается до menuClosed.
   * Pult.table.render() сам решает: пересобрать DOM или обновить строки.
   */
  function renderTableZone() {
    if (!Pult.table || typeof Pult.table.render !== "function") return;
    if (Pult.menus && typeof Pult.menus.isRowOpen === "function" && Pult.menus.isRowOpen()) {
      tableRenderPending = true;
      return;
    }
    tableRenderPending = false;
    Pult.table.render();
  }

  function applyZone(zone) {
    if (zone === "prefs") { applyPrefs(); return; }
    if (zone === "heading") { updateHeading(); return; }
    if (zone === "toolbar") { updateToolbar(); return; }
    if (zone === "library") {
      if (Pult.library && typeof Pult.library.render === "function") Pult.library.render();
      return;
    }
    if (zone === "table") { renderTableZone(); return; }
    if (zone === "player") {
      if (Pult.player && typeof Pult.player.render === "function") Pult.player.render();
      return;
    }
    if (zone === "settings") {
      if (Pult.settings && typeof Pult.settings.sync === "function") Pult.settings.sync();
    }
  }

  /**
   * T06 §15.1/§17: рендер запрошенных зон. Без аргументов — полный набор.
   * Неизвестная зона игнорируется (с предупреждением); порядок зон всегда
   * канонический, поэтому результат не зависит от порядка аргументов.
   *
   * @param {string|string[]} [zones]
   * @returns {string[]} фактически отрисованные зоны.
   */
  function renderZones(zones) {
    if (!active || !ctx) return [];
    const requested = zones === undefined || zones === null
      ? ALL_ZONES.slice()
      : (Array.isArray(zones) ? zones : [zones]);
    const wanted = [];
    requested.forEach(function (zone) {
      const name = String(zone == null ? "" : zone);
      if (!name || wanted.indexOf(name) !== -1) return;
      if (ALL_ZONES.indexOf(name) === -1) {
        if (global.console && typeof global.console.warn === "function") {
          global.console.warn("[MultiRadio] Pult.render: неизвестная зона «" + name + "»");
        }
        return;
      }
      wanted.push(name);
    });
    ALL_ZONES.forEach(function (zone) {
      if (wanted.indexOf(zone) === -1) return;
      applyZone(zone);
    });
    return wanted;
  }

  /** Полный рендер (алиас полного набора зон, §15.1). */
  function renderAll() {
    return renderZones(ALL_ZONES);
  }

  /**
   * T06: точечное обновление строк таблицы (health/playback). При открытом
   * меню строки полная пересборка tbody убила бы якорь (баг 1) — тогда
   * дорисовываем при закрытии через tableRenderPending, как и раньше.
   */
  function refreshTableRows() {
    if (!Pult.table || typeof Pult.table.updateRowStates !== "function") return;
    if (Pult.menus && typeof Pult.menus.isRowOpen === "function" && Pult.menus.isRowOpen()) {
      tableRenderPending = true;
      return;
    }
    const pointwise = Pult.table.updateRowStates();
    // Набор видимых строк изменился (например, health + «Только рабочие») —
    // таблица пересобрана; счётчики/мета библиотеки тоже устарели.
    if (pointwise === false && Pult.library && typeof Pult.library.render === "function") {
      Pult.library.render();
    }
  }

  /**
   * T06 (§15.7): health приходит по станции — N событий в одном кадре дают
   * ровно один updateRowStates(). Кадр одноразовый (флаг снимается в
   * колбэке), нового rAF-цикла здесь нет.
   */
  function queueHealthRows() {
    if (healthRenderQueued) return;
    if (!Pult.table || typeof Pult.table.updateRowStates !== "function") return;
    healthRenderQueued = true;
    const flush = function () {
      healthRenderQueued = false;
      if (!active || !ctx) return;
      // updateRowStates() сам проверит ключ таблицы: если набор/порядок строк
      // изменился (например, включён фильтр «Только рабочие»), он пересоберёт
      // таблицу; иначе обновит health-точки существующих строк.
      refreshTableRows();
    };
    if (typeof global.requestAnimationFrame === "function") {
      global.requestAnimationFrame(flush);
    } else {
      flush();
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Подписки на события стора (T06 §15.2)                                     */
  /* ------------------------------------------------------------------------ */

  /** Какие зоны перерисовывает событие (таблица §15.2). */
  const ZONES_BY_EVENT = {
    stations: ["heading", "library", "table"],
    favorites: ["heading", "library", "table"],
    groups: ["heading", "library", "table"],
    recent: ["heading", "library", "table"],
    filters: ["heading", "toolbar", "library", "table"],
    view: ["heading", "library"],
    network: ["player"],
  };

  /** Снимок ui для дешёвого сравнения префов между событиями `ui`. */
  function uiStateSnapshot() {
    const ui = store.state.ui;
    const prefs = ui.pult || {};
    return {
      theme: String(ui.theme || ""),
      perfMode: Boolean(ui.perfMode),
      layout: String(ui.layout || ""),
      columns: JSON.stringify(prefs.columns || {}),
      sort: JSON.stringify(prefs.sort || {}),
      panels: JSON.stringify(prefs.panels || {}),
      accent: String(prefs.accent || ""),
      waveMode: String(prefs.waveMode || ""),
      playerColor: String(prefs.playerColor || ""),
    };
  }

  function bindStoreEvents() {
    uiSnapshot = uiStateSnapshot();
    offs.push(store.on("ui", onUiPrefsChanged));

    Object.keys(ZONES_BY_EVENT).forEach(function (name) {
      const zones = ZONES_BY_EVENT[name];
      offs.push(store.on(name, function () {
        if (!active || activating) return;
        renderZones(zones);
      }));
    });

    // T06 §15.2/§15.5: playback — только строка состояния таблицы и плеер.
    offs.push(store.on("playback", function () {
      if (!active || activating) return;
      refreshTableRows();
      if (Pult.player && typeof Pult.player.render === "function") Pult.player.render();
    }));

    // T06 §15.2/§15.7: health — только строки таблицы, с коалесингом по кадру.
    offs.push(store.on("health", function () {
      if (!active || activating) return;
      queueHealthRows();
    }));

    ["nowplaying", "record", "volume"].forEach(function (name) {
      offs.push(store.on(name, function () {
        if (active && Pult.player) Pult.player.render();
      }));
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Боковая панель (узкий экран)                                               */
  /* ------------------------------------------------------------------------ */

  function setBackgroundInert(next) {
    if (backgroundInert === Boolean(next)) return;
    backgroundInert = Boolean(next);
    [dom.$("#pult-topbar", root), dom.$("#pult-main", root),
      dom.$("#pult-player", root), dom.$("#pult-status", root)].forEach(function (node) {
      if (node) node.inert = backgroundInert;
    });
  }

  function sidebarFocusables() {
    const sidebar = dom.$("#pult-sidebar", root);
    if (!sidebar) return [];
    return Array.prototype.slice.call(
      sidebar.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), ' +
        'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(function (node) {
      return node.getClientRects && node.getClientRects().length > 0;
    });
  }

  function openSidebar() {
    if (sidebarOpen || !isNarrow() || !root) return;
    if (store.state.ui.pult.panels.sidebar === false) return;
    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false });

    sidebarOpen = true;
    root.classList.add("pult--sidebar-open");
    const scrim = dom.$("#pult-sidebar-scrim", root);
    if (scrim) scrim.hidden = false;
    const toggle = dom.$("#pult-sidebar-toggle", root);
    if (toggle) toggle.setAttribute("aria-expanded", "true");
    setBackgroundInert(true);

    const close = dom.$("#pult-sidebar-close", root);
    global.setTimeout(function () {
      if (sidebarOpen && close) {
        try { close.focus({ preventScroll: true }); } catch (error) { close.focus(); }
      }
    }, 0);
  }

  function closeSidebar(restoreFocus) {
    if (!sidebarOpen) return;
    sidebarOpen = false;
    if (root) root.classList.remove("pult--sidebar-open");
    const scrim = dom.$("#pult-sidebar-scrim", root);
    if (scrim) scrim.hidden = true;
    const toggle = dom.$("#pult-sidebar-toggle", root);
    if (toggle) toggle.setAttribute("aria-expanded", "false");
    setBackgroundInert(false);

    if (restoreFocus && toggle && typeof toggle.focus === "function") {
      try { toggle.focus({ preventScroll: true }); } catch (error) { toggle.focus(); }
    }
  }

  function toggleSidebar() {
    if (sidebarOpen) closeSidebar(true);
    else openSidebar();
  }

  function trapSidebarTab(event) {
    const sidebar = dom.$("#pult-sidebar", root);
    const items = sidebarFocusables();
    if (!sidebar || !items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const current = document.activeElement;

    if (event.shiftKey) {
      if (current === first || !sidebar.contains(current)) {
        event.preventDefault();
        last.focus();
      }
    } else if (current === last || !sidebar.contains(current)) {
      event.preventDefault();
      first.focus();
    }
  }

  /* ------------------------------------------------------------------------ */
  /* События документа                                                          */
  /* ------------------------------------------------------------------------ */

  function onDocumentKeydown(event) {
    if (event.defaultPrevented) return;
    if (Pult.menus && Pult.menus.isOpen && Pult.menus.isOpen()) return;
    if (MR.modal && MR.modal.hasOpen) return;

    if (event.key === "Escape") {
      // Слой панели открыт — Esc закрывает его, а не меню/библиотеку.
      if (layerState.id) {
        event.preventDefault();
        closePanelLayer(true);
        return;
      }
      if (sidebarOpen) {
        event.preventDefault();
        closeSidebar(true);
      }
      return;
    }

    if (event.key === "Tab" && sidebarOpen) {
      trapSidebarTab(event);
    }
  }

  function onResize() {
    if (!isNarrow() && sidebarOpen) closeSidebar(false);
  }

  /* ------------------------------------------------------------------------ */
  /* Активация представления                                                    */
  /* ------------------------------------------------------------------------ */

  /**
   * T03: активацию/деактивацию «Пульта» вызывает адаптер console.js
   * (MR.pult.activate/deactivate). `data-layout` здесь не пишется: атрибут
   * ставит только реестр MR.layouts после activate() (§11.2 шаг 7).
   */
  function activate() {
    if (active) return;
    active = true;
    activating = true;
    try {
      activateNow();
    } finally {
      activating = false;
    }
  }

  function activateNow() {
    // Если в «Карточках» был включён полноэкранный режим визуализации,
    // выходим из него до отрисовки «Пульта»: звук при этом не трогаем.
    if (MR.visualizer && typeof MR.visualizer.isVizMode === "function" &&
        MR.visualizer.isVizMode() && typeof MR.visualizer.setVizMode === "function") {
      MR.visualizer.setVizMode(false);
    }

    // T04: точка навигации «Пульта» — в ui.nav.console (§11.4). Записи могло
    // не быть (старый снимок или первый вход) — тогда это «Все станции».
    // Поиск и «Только рабочие» принадлежат старому экрану: не тащим их
    // в новый вид, чтобы «Пульт» открывался в предсказуемом состоянии.
    const memory = store.getNavMemory("console") || { scope: "all", groupId: null };
    syncFilters({
      scope: memory.scope,
      groupId: memory.groupId,
      query: "",
      workingOnly: false,
    });

    // Старая модалка настроек могла быть открыта в момент переключения.
    const legacySettings = dom.$("#modal-settings");
    if (legacySettings && MR.modal.isOpen(legacySettings)) {
      MR.modal.close(legacySettings, { reason: "layout" });
    }

    if (Pult.player) Pult.player.start();
    applyPrefs();
    renderAll();
    // T06: базовая точка diff'а префов — после полной отрисовки.
    uiSnapshot = uiStateSnapshot();
  }

  function deactivate() {
    if (!active) return;
    active = false;
    // T06: отложенный ввод поиска и кадр health не должны сработать в «Карточках».
    searchSeq += 1;
    healthRenderQueued = false;

    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false, internal: true });
    // Редактор группы закрываем тихо: подтверждение поверх уже не нужно.
    if (Pult.groupEdit) Pult.groupEdit.close();
    // Наблюдение строк таблицы больше не нужно: представление скрыто,
    // набор строк для планировщика health вернёт ui/stations.js.
    if (Pult.table && typeof Pult.table.dispose === "function") Pult.table.dispose();
    if (Pult.player) Pult.player.stop();
    if (layerState.id) closePanelLayer(false);
    closeSidebar(false);
    closePultModals();
    setBackgroundInert(false);

    // T04: сохраняем точку «Пульта» (менеджер layouts делает это сам шагом 3
    // §11.2, но изолированный контроллер в тестах живёт без реестра) и
    // проецируем категорию во вкладку «Карточек» (T02): view = deriveView(nav).
    const current = store.getNav();
    if (typeof store.setNavMemory === "function") store.setNavMemory("console", current);
    store.setView(store.deriveView(current));
    // Поиск и «Только рабочие» — принадлежность «Пульта»: в «Карточках»
    // фильтры не должны переживать уход представления (T02, кейс 6).
    if (typeof store.setNav === "function") {
      store.setNav({ scope: current.scope, groupId: current.groupId, query: "", workingOnly: false });
    }

    const oldSearch = dom.$("#stations-search");
    if (oldSearch) oldSearch.value = "";
  }

  /**
   * T03: переключение представлений вынесено в реестр MR.layouts.
   * Метод остаётся публичным (MR.pultUI.apply) и делегирует реестру; без
   * загруженного реестра (изолированный контроллер в тестах) работает
   * прежняя ветка переключения.
   */
  function applyLayout() {
    if (MR.layouts && typeof MR.layouts.apply === "function") {
      MR.layouts.apply();
      return;
    }
    const consoleLayout = store.state.ui.layout === "console";
    if (consoleLayout && !active) {
      activate();
    } else if (!consoleLayout && active) {
      deactivate();
    } else if (consoleLayout) {
      applyPrefs();
      renderAll();
    }
  }

  /**
   * Своя реакция «Пульта» на событие `ui` (акцент, панели, колонки, тема):
   * переключение представлений сюда больше не входит — его ведёт MR.layouts.
   * T06 §15.2: сравнение с прошлым снимком ui — перерисовываем только зоны,
   * которые действительно зависят от изменившихся префов.
   */
  function onUiPrefsChanged() {
    if (!active || activating) return;
    if (store.state.ui.layout !== "console") return;
    const next = uiStateSnapshot();
    const previous = uiSnapshot;
    uiSnapshot = next;
    if (!previous || previous.layout !== next.layout) {
      renderZones(ALL_ZONES);
      return;
    }

    const zones = ["prefs", "settings"];
    if (previous.perfMode !== next.perfMode) {
      // Минималистичный режим меняет видимый набор и заголовок.
      zones.push("heading", "library", "table");
    }
    if (previous.sort !== next.sort || previous.columns !== next.columns) {
      zones.push("table");
    }
    if (previous.theme !== next.theme || previous.accent !== next.accent ||
        previous.waveMode !== next.waveMode || previous.playerColor !== next.playerColor ||
        previous.panels !== next.panels) {
      zones.push("player");
    }
    renderZones(zones);
  }

  /* ------------------------------------------------------------------------ */
  /* Инициализация                                                              */
  /* ------------------------------------------------------------------------ */

  function bindDomEvents() {
    const menubar = dom.$("#pult-menubar", root);
    if (menubar) {
      menubar.addEventListener("click", function (event) {
        const button = event.target.closest
          ? event.target.closest("[data-pult-menu]")
          : null;
        if (!button) return;
        if (Pult.menus) Pult.menus.openTop(button.getAttribute("data-pult-menu"), button);
      });
    }

    const mobileMenu = dom.$("#pult-menu-mobile", root);
    if (mobileMenu) {
      mobileMenu.addEventListener("click", function () {
        if (Pult.menus) Pult.menus.openMobile(mobileMenu);
      });
    }

    // B8: отдельной кнопки настроек в топбаре больше нет — настройки
    // открываются ссылкой библиотеки, меню «Пульт» и командой settings:open.

    const sidebarToggle = dom.$("#pult-sidebar-toggle", root);
    if (sidebarToggle) {
      sidebarToggle.addEventListener("click", function () {
        toggleSidebar();
      });
    }

    const sidebarClose = dom.$("#pult-sidebar-close", root);
    if (sidebarClose) {
      sidebarClose.addEventListener("click", function () {
        closeSidebar(true);
      });
    }

    const scrim = dom.$("#pult-sidebar-scrim", root);
    if (scrim) {
      scrim.addEventListener("click", function () {
        closeSidebar(true);
      });
    }

    const search = dom.$("#pult-search", root);
    if (search) {
      // T06 §15.6: ввод дебаунсится (150 мс, как в «Карточках»), а запись
      // навигации происходит только при реальном изменении значения.
      // searchSeq отменяет устаревший вызов после очистки/деактивации.
      const applySearch = MR.utils.debounce(function (value, token) {
        if (token !== searchSeq) return;
        if (!active) return;
        if (nav().query === value) return;
        syncFilters({ query: value });
      }, SEARCH_DEBOUNCE);
      search.addEventListener("input", function () {
        searchSeq += 1;
        // Кнопка очистки видна сразу, хотя запрос уйдёт в стор через debounce.
        updateSearchClear(search.value);
        applySearch(search.value, searchSeq);
      });
      search.addEventListener("keydown", function (event) {
        if (event.key !== "Escape") return;
        event.preventDefault();
        clearQuery();
      });
    }

    const clear = dom.$("#pult-search-clear", root);
    if (clear) {
      clear.addEventListener("click", function () {
        clearQuery();
        if (search) search.focus();
      });
    }

    const working = dom.$("#pult-working", root);
    if (working) {
      working.addEventListener("click", function () {
        syncFilters({ workingOnly: !nav().workingOnly });
        updateToolbar();
      });
    }

    root.addEventListener("click", function (event) {
      const button = event.target.closest
        ? event.target.closest("[data-pult-open]")
        : null;
      if (!button || !root.contains(button)) return;
      openPanel(button.getAttribute("data-pult-open"));
    });

    documentKeydownHandler = onDocumentKeydown;
    document.addEventListener("keydown", documentKeydownHandler);

    resizeHandler = onResize;
    global.addEventListener("resize", resizeHandler);
  }

  function init() {
    if (initialized) return;
    root = dom.$("#pult-root");
    if (!root) return;
    initialized = true;

    if (MR.pultIcons) MR.pultIcons.apply(root);
    panelModal = dom.$("#pult-panel-modal", root);

    ctx = {
      root: root,
      store: store,
      utils: MR.utils,
      icons: MR.pultIcons,
      // T04: подсистемы читают навигацию из стора; запись — только actions.
      state: navView,
      pultTable: Pult.table,
      actions: {
        selectCategory: selectCategory,
        selectGroup: selectGroup,
        syncFilters: syncFilters,
        sortBy: sortBy,
        toggleFavorite: toggleFavorite,
        playStation: playStation,
        openRowMenu: openRowMenu,
        openSettings: openSettings,
        openLegacySettings: openLegacySettings,
        openPanel: openPanel,
        closeSidebar: closeSidebar,
        menuClosed: flushDeferredTableRender,
        // B02: редактор группы закрылся — перерисовать основной экран.
        onGroupEditorClose: function () {
          if (active) renderZones(ALL_ZONES);
        },
      },
    };

    bindDomEvents();

    MR.commands.registerMany({
      "pult:show-all": showAllStations,
      "pult:clear-search": clearSearch,
    });

    if (Pult.menus) Pult.menus.init(ctx);
    if (Pult.library) Pult.library.init(ctx);
    if (Pult.table) Pult.table.init(ctx);
    if (Pult.player) Pult.player.init(ctx);
    if (Pult.settings) Pult.settings.init(ctx);
    if (Pult.groupEdit) Pult.groupEdit.init(ctx);

    // Начальное состояние до подписки на стор: дальше события обрабатываются
    // в bindStoreEvents. T03: при загруженном реестре первичную активацию
    // делает MR.layouts.init() (main.js: pult.init → layouts.init), чтобы
    // адаптеры получили init(ctx) до activate(). Без реестра (изолированный
    // контроллер в тестах) активируемся сами, как раньше.
    if (!MR.layouts || typeof MR.layouts.init !== "function") applyLayout();
    bindStoreEvents();
  }

  function dispose() {
    if (!initialized) return;
    initialized = false;

    offs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    offs = [];

    if (documentKeydownHandler) {
      document.removeEventListener("keydown", documentKeydownHandler);
      documentKeydownHandler = null;
    }
    if (resizeHandler) {
      global.removeEventListener("resize", resizeHandler);
      resizeHandler = null;
    }

    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false, internal: true });
    if (Pult.table && typeof Pult.table.dispose === "function") Pult.table.dispose();
    if (Pult.groupEdit) Pult.groupEdit.dispose();
    if (Pult.player) {
      Pult.player.stop();
      Pult.player.dispose();
    }
    if (layerState.id) closePanelLayer(false);
    closeSidebar(false);
    closePultModals();
    setBackgroundInert(false);
    tableRenderPending = false;
    healthRenderQueued = false;
    searchSeq += 1;
    uiSnapshot = null;
    active = false;
  }

  MR.pultUI = {
    init: init,
    dispose: dispose,
    apply: applyLayout,
    // T06 §16: публичный рендер для тестов и внешних вызовов.
    render: renderZones,
    renderAll: renderAll,
    isActive: function () { return Boolean(active && store.state.ui.layout === "console"); },
    isOverlayOpen: function () {
      return Boolean((Pult.menus && Pult.menus.isOpen && Pult.menus.isOpen()) || sidebarOpen || layerState.id);
    },
    openView: openView,
    openSettings: openSettings,
    selectCategory: selectCategory,
    focusSearch: focusSearch,
    openPanel: openPanelLayerApi,
    closePanel: closePanelApi,
    isPanelOpen: isPanelOpenApi,
    drawWave: function (analysis) {
      if (active && Pult.player) Pult.player.drawWave(analysis);
    },
  };

  /**
   * T03: точки входа для адаптера console.js (MR.layouts). Публичный
   * MR.pultUI остаётся прежним; здесь — только то, что нужно реестру,
   * чтобы не переписывать внутренние связи «Пульта».
   */
  Pult.activate = activate;
  Pult.deactivate = deactivate;
  // T06 §8/§16: Pult.render(zones) и алиас полного набора.
  Pult.render = renderZones;
  Pult.renderAll = renderAll;
})(window);
