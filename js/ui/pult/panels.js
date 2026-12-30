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
 *
 * 3.21.1: стек возврата слоёв. Слой с `returns: true` (поиск станций,
 * редактор группы) при открытии поверх другого запоминает источник:
 * возобновляемый слой (`resumable: true` — страницы настроек/статистики/
 * записей, редактор группы) + необязательный токен контроллера
 * (capturePanelSource/restorePanelSource — навигация и плавающая модалка).
 * «Назад»/Esc закрывают текущий слой и возвращают источник; явное закрытие
 * close(false) и открытие слоя без `returns` стек сбрасывают/финализируют.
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
    /**
     * Стек возврата: кадры { layer: { id, spec }|null, token }.
     * layer — возобновляемый слой-источник (вернётся повтором mount),
     * token — то, что контроллер сохранил про навигацию/плавающую модалку.
     */
    returnStack: [],
  };
  let ctx = null;
  let root = null;

  function reportError(context, error) {
    if (global.console && typeof global.console.warn === "function") {
      global.console.warn("[MultiRadio] pult.panels: " + context + ":", error);
    }
  }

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

  /** Показать слой (или обновить уже открытый слой с тем же id) без стека. */
  function showPanelLayer(spec) {
    const nodes = ensureLayerNodes();
    if (!nodes) return false;

    const sameLayer = layerState.id === spec.id;
    if (!sameLayer) {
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
   * Стек возврата: слой с `returns: true` запоминает, куда вернуться.
   * Возобновляемый слой-источник (`resumable: true`) вернётся повтором mount;
   * токен контроллера (навигация, плавающая модалка) вернёт
   * restorePanelSource. Явное открытие слоя без `returns` и закрытие
   * close(false) стек финализируют (см. dropReturnStack).
   */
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
      if (spec.returns === true) {
        let prev = null;
        if (layerState.id && layerState.spec && layerState.spec.resumable === true) {
          prev = { id: layerState.id, spec: layerState.spec };
        }
        // Невозобновляемый источник обрывает прежнюю цепочку возврата.
        if (!prev && layerState.returnStack.length) dropReturnStack();
        const frame = { layer: prev, token: null };
        if (ctx && ctx.actions && typeof ctx.actions.capturePanelSource === "function") {
          try { frame.token = ctx.actions.capturePanelSource(spec); }
          catch (error) { reportError("capturePanelSource", error); }
        }
        layerState.returnStack.push(frame);
      } else {
        dropReturnStack();
      }
      // Другой слой открыт — закрываем его, сохраняя исходный фокус.
      // Смена слоя (keepSource) не считается выходом из «страницы».
      if (layerState.id) closePanelLayer(false, true);
    }
    return showPanelLayer(spec);
  }

  /** Финализирует отложенные слои стека (вызывается вне смены слоя). */
  function dropReturnStack() {
    if (!layerState.returnStack.length) return;
    const frames = layerState.returnStack.splice(0, layerState.returnStack.length).reverse();
    frames.forEach(function (frame) {
      const spec = frame && frame.layer && frame.layer.spec;
      if (!spec || typeof spec.onClose !== "function") return;
      const switching = layerState.switching;
      layerState.switching = false;
      try { spec.onClose(); }
      catch (error) { reportError("dropReturnStack onClose", error); }
      finally { layerState.switching = switching; }
    });
  }

  /** Вернуть кадр стека: возобновляемый слой + токен контроллера. */
  function restoreReturnFrame(frame) {
    if (!frame) return;
    let restored = false;
    if (frame.layer && frame.layer.spec) {
      try { restored = showPanelLayer(frame.layer.spec); }
      catch (error) { reportError("restoreReturnFrame", error); }
    }
    if (ctx && ctx.actions && typeof ctx.actions.restorePanelSource === "function") {
      try { ctx.actions.restorePanelSource(frame.token, { layerRestored: restored }); }
      catch (error) { reportError("restorePanelSource", error); }
    }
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

    // «Назад»/Esc слоя с returns и стеком → после onClose вернуть источник.
    const returnFrame = !keepSource && restoreFocus !== false && spec &&
      spec.returns === true && layerState.returnStack.length > 0
      ? layerState.returnStack[layerState.returnStack.length - 1] : null;
    const sourceBefore = layerState.source;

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

    if (returnFrame) {
      layerState.returnStack.pop();
      // Исходный фокус (до первого открытия) переживает восстановление
      // слоя-источника: вернём его, когда закроют уже восстановленный слой.
      layerState.source = sourceBefore;
      restoreReturnFrame(returnFrame);
      return true;
    }

    if (restoreFocus !== false && layerState.source &&
        typeof layerState.source.focus === "function" &&
        root.contains(layerState.source)) {
      try { layerState.source.focus({ preventScroll: true }); }
      catch (error) { layerState.source.focus(); }
    }
    if (!keepSource) {
      layerState.source = null;
      if (layerState.returnStack.length) dropReturnStack();
    }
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
      // Стек возврата слоёв (3.21.1): см. шапку файла.
      returns: opts.returns === true,
      resumable: opts.resumable === true,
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

  /** Слой сейчас активен ИЛИ лежит в стеке возврата (ждёт «Назад»). */
  function hasPanelApi(id) {
    const key = id === undefined ? null : String(id);
    if (layerState.id && (key === null || layerState.id === key)) return true;
    return layerState.returnStack.some(function (frame) {
      return Boolean(frame && frame.layer &&
        (key === null || frame.layer.id === key));
    });
  }

  /** Слой лежит в стеке возврата (не активен) и ждёт «Назад»/Esc. */
  function isStackedApi(id) {
    const key = String(id);
    return layerState.returnStack.some(function (frame) {
      return Boolean(frame && frame.layer && frame.layer.id === key);
    });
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
    if (layerState.returnStack.length) dropReturnStack();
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
    /** Активен или ждёт возврата в стеке (страница под поиском/редактором). */
    has: hasPanelApi,
    /** Лежит в стеке возврата (не активен). */
    isStacked: isStackedApi,
    isSwitching: isSwitching,
    ensureNodes: ensureLayerNodes,
    highlight: updateOpenPanelHighlight,
    dispose: dispose,
    // Доступ к состоянию для фасада контроллера (T11).
    state: layerState,
  };
})(window);
