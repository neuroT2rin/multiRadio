/**
 * ui/pult/panels.js — контентный слой «Пульта» (T11).
 *
 * Один активный немодальный слой #pult-panel-layer поверх #pult-main:
 * состояние, узлы, монтирование, подсветка кнопки библиотеки и возврат
 * фокуса. DOM-контракт, id и классы сохранены (B03/B04/№4/№19).
 *
 * T11: исходные openPanelLayer/closePanelLayer/… перенесены из index.js
 * дословно; исправлены два дефекта: openPanelModal закрывает живой слой
 * (см. index.js), source сохраняется при переключении слоя до первого
 * открытия.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const Pult = (MR.pult = MR.pult || {});
  const dom = MR.dom;

  /** Один активный слой; source — фокус до первого открытия. */
  const layerState = {
    id: null,
    spec: null,
    nodes: null,
    mountCalled: false,
    source: null,
    /** true — слой закрывается сменой слоя (keepSource), а не выходом. */
    switching: false,
  };
  let ctx = null;
  let root = null;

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

    // Снимок фокуса до первого открытия: сюда вернём его при закрытии.
    // T11: при смене слоя исходный source больше не обнуляется.
    if (!layerState.id) {
      layerState.source = document.activeElement &&
        root.contains(document.activeElement) ? document.activeElement : null;
    }

    const sameLayer = layerState.id === spec.id;
    if (!sameLayer) {
      // Другой слой открыт — закрываем его, сохраняя исходный фокус.
      if (layerState.id) closePanelLayer(false, true);
      layerState.id = spec.id;
      layerState.spec = spec;
      layerState.mountCalled = false;
    }

    nodes.title.textContent = spec.title || "";
    if (nodes.subtitle) {
      nodes.subtitle.textContent = spec.subtitle || "";
      nodes.subtitle.hidden = !spec.subtitle;
    }

    // B08: редактор группы занимает всю ширину рабочей области. Ширина
    // остальных летающих панелей по-прежнему ограничена --pult-layer-width
    // (№13); wide включает полноширинный вариант только для этой панели.
    nodes.layer.classList.toggle("pult-layer--wide", spec.wide === true && spec.id === "group-edit");

    // №4: «Назад» — единственная кнопка закрытия контентного слоя;
    // крестик дублировал её и убран (крестики — только в модалках).
    const closable = spec.closable !== false;
    nodes.back.hidden = !closable;

    nodes.main.classList.add("pult-main--layered");
    nodes.layer.hidden = false;
    nodes.layer.setAttribute("aria-label", spec.title || "Панель");
    // B07/B09: полноширинный слой. Остальные панели сохраняют эталон №13.
    nodes.layer.classList.toggle("pult-panel-layer--wide", spec.wide === true);
    // B09: контентные слои, которым нужна вся ширина #pult-main (поиск
    // станций), снимают общее ограничение --pult-layer-width = 912px.
    nodes.body.classList.toggle("pult-layer__body--wide", Boolean(spec.wide));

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

  /**
   * keepSource — внутренний флаг смены слоя: исходный фокус сохраняется
   * до первого явного закрытия (T11, дефект «source»).
   */
  function closePanelLayer(restoreFocus, keepSource) {
    if (!layerState.id) return false;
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
    if (nodes && nodes.body) nodes.body.classList.remove("pult-layer__body--wide");

    // B07/B08/B09: полноширинный режим живёт ровно столько, сколько открыт слой.
    if (nodes) {
      nodes.layer.classList.remove("pult-panel-layer--wide");
      nodes.layer.classList.remove("pult-layer--wide");
    }

    // 3.18.10: смена слоя (keepSource) — это не выход из «страницы»: onClose
    // видит флаг и не сбрасывает state.nav на прежнюю категорию.
    layerState.switching = Boolean(keepSource);
    try {
      if (typeof spec.onClose === "function") spec.onClose();
    } finally {
      layerState.switching = false;
    }

    if (restoreFocus !== false && layerState.source &&
        typeof layerState.source.focus === "function" &&
        root.contains(layerState.source)) {
      try { layerState.source.focus({ preventScroll: true }); }
      catch (error) { layerState.source.focus(); }
    }
    if (!keepSource) layerState.source = null;
    return true;
  }

  /** Публичный API слоя: контентная панель поверх основной области. */
  function openPanelLayerApi(options) {
    const opts = options || {};
    const id = String(opts.id || "");
    if (ctx && typeof ctx.isActive === "function" && !ctx.isActive()) return false;
    if (!id || !root) return false;
    return openPanelLayer({
      id: id,
      title: opts.title,
      subtitle: opts.subtitle,
      mount: typeof opts.mount === "function" ? opts.mount : null,
      onClose: typeof opts.onClose === "function" ? opts.onClose : null,
      closable: opts.closable !== false,
      wide: Boolean(opts.wide),
    });
  }

  function closePanelApi(restoreFocus) {
    if (!layerState.id) return false;
    closePanelLayer(restoreFocus);
    return true;
  }

  function isPanelOpenApi(id) {
    if (!layerState.id) return false;
    return id === undefined ? true : layerState.id === String(id);
  }

  /** 3.18.10: прямо сейчас слой снимается сменой слоя, а не выходом. */
  function isSwitching() {
    return Boolean(layerState.switching);
  }

  function init(context) {
    ctx = context || null;
    root = ctx && ctx.root ? ctx.root : null;
  }

  /** T11: снимает слой с DOM и забывает узлы/фокус; повторный init строит заново. */
  function dispose() {
    if (layerState.id) closePanelLayer(false);
    if (layerState.nodes) {
      const nodes = layerState.nodes;
      if (nodes.main) nodes.main.classList.remove("pult-main--layered");
      if (nodes.layer && nodes.layer.parentNode) nodes.layer.parentNode.removeChild(nodes.layer);
      layerState.nodes = null;
    }
    layerState.id = null;
    layerState.spec = null;
    layerState.mountCalled = false;
    layerState.source = null;
    ctx = null;
    root = null;
  }

  Pult.panels = {
    init: init,
    open: openPanelLayerApi,
    close: closePanelApi,
    isOpen: isPanelOpenApi,
    isSwitching: isSwitching,
    ensureNodes: ensureLayerNodes,
    highlight: updateOpenPanelHighlight,
    dispose: dispose,
    // Доступ к состоянию для фасада контроллера (T11).
    state: layerState,
  };
})(window);
