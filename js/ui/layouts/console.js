/**
 * ui/layouts/console.js — адаптер представления «Пульт» (T03).
 *
 * Активация/деактивация «Пульта» остаётся в его контроллере (pult/index.js):
 * там живут связи с библиотекой/таблицей/плеером, редактором группы, слоями
 * панелей и локальным состоянием фильтров. Адаптер делегирует им, а сам
 * отвечает только за контракт §11.2: id, подпись, capabilities и маршрутизацию.
 *
 * `data-layout` адаптер НЕ пишет — единственный писатель MR.layouts (§11.2).
 * `init()` — no-op: MR.pult.init() вызывает main.js, порядок
 * pult.init → layouts.init → visualizer.init обязателен (console.activate()
 * рендерит таблицу и стартует плеер).
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  const capabilities = {
    backgroundVisualizer: false,
    fullscreenVisualizer: false,
    streamWave: true,
    rowReorder: false,
    timeMachine: true,
    voiceSearch: false,
    panelHost: true,
    inlineHealthProgress: false,
    perfMode: false,
    settingsSurface: "console",
    iconSet: "svg",
  };

  function pultApi() {
    const pult = MR.pult;
    return pult && typeof pult.activate === "function" ? pult : null;
  }

  /* ------------------------------------------------------------------------ */
  /* Контракт адаптера                                                          */
  /* ------------------------------------------------------------------------ */

  function init() {
    // Инициализацию «Пульта» ведёт main.js (MR.pult.init).
  }

  /** В «Пульте» Hover Proximity тепловой карты не нужен (см. cards.js). */
  function setStatsHeatHover(active) {
    if (MR.statsHeat && typeof MR.statsHeat.setHoverProximity === "function") {
      try {
        MR.statsHeat.setHoverProximity(active);
      } catch (error) {
        // Сбой декоративного эффекта не должен отменять переключение компоновки.
        console.error("[MultiRadio] layouts: statsHeat.setHoverProximity:", error);
      }
    }
  }

  function activate() {
    setStatsHeatHover(false);
    const pult = pultApi();
    if (!pult) return;
    pult.activate();
  }

  function deactivate() {
    setStatsHeatHover(false);
    const pult = MR.pult;
    if (!pult || typeof pult.deactivate !== "function") return;
    if (!closeGroupEditorForLayout()) return false;
    pult.deactivate();
  }

  /**
   * T14: открытый редактор группы закрывается только через подтверждение.
   * requestClose() асинхронный (MR.modal.confirm), а контракт deactivate
   * синхронный: пока решения нет, переключение отменяется (false). После
   * согласия пользователя переключение повторяется тем же store.setLayout().
   * undefined/true — закрывать редактор не нужно, можно продолжать.
   */
  let pendingGroupClose = false;

  function closeGroupEditorForLayout() {
    const pult = MR.pult;
    const editor = pult && pult.groupEdit;
    if (!editor || typeof editor.isOpen !== "function" || !editor.isOpen()) return true;
    if (typeof editor.requestClose !== "function") return true;
    if (pendingGroupClose) return false;

    const store = MR.store;
    const target = store && store.state && store.state.ui ? store.state.ui.layout : null;
    let result;
    try {
      result = editor.requestClose("layout");
    } catch (error) {
      console.error("[MultiRadio] layouts: groupEdit.requestClose:", error);
      return true;
    }
    if (result === false) return false;
    if (result && typeof result.then === "function") {
      pendingGroupClose = true;
      result.then(function (closed) {
        pendingGroupClose = false;
        if (!closed || !target) return;
        const current = store && store.state && store.state.ui ? store.state.ui.layout : null;
        if (current === target) return;
        // Пока шёл диалог, пользователь мог уйти в другую компоновку —
        // не повторяем переключение вслепую.
        if (MR.layouts && typeof MR.layouts.activeId === "function" &&
            MR.layouts.activeId() !== "console") return;
        store.setLayout(target);
      }, function (error) {
        pendingGroupClose = false;
        console.error("[MultiRadio] layouts: groupEdit.requestClose:", error);
      });
      return false;
    }
    return true;
  }

  function openView(view) {
    const pult = MR.pult;
    if (!pult || typeof pult.openView !== "function") return false;
    return Boolean(pult.openView(view));
  }

  function openSettings(tab) {
    const pult = MR.pult;
    if (!pult || typeof pult.openSettings !== "function") return false;
    pult.openSettings(tab);
    return true;
  }

  function focusSearch() {
    const pult = MR.pult;
    if (!pult || typeof pult.focusSearch !== "function") return false;
    return Boolean(pult.focusSearch());
  }

  /**
   * B28 («случайная станция»): прокрутка таблицы к строке станции —
   * реализация в контроллере «Пульта» (Pult.scrollToStation).
   */
  function scrollToStation(stationId) {
    const pult = MR.pult;
    if (!pult || typeof pult.scrollToStation !== "function") return false;
    return Boolean(pult.scrollToStation(stationId));
  }

  function isOverlayOpen() {
    const pult = MR.pult;
    if (!pult || typeof pult.isOverlayOpen !== "function") return false;
    return Boolean(pult.isOverlayOpen());
  }

  /**
   * T13/T17: полоса потока рисуется плеером «Пульта» напрямую
   * (Pult.player.drawWave); реестр вызывает метод только у активного адаптера.
   */
  function drawStream(analysis) {
    const player = MR.pult && MR.pult.player;
    if (player && typeof player.drawWave === "function") {
      player.drawWave(analysis);
      return true;
    }
    return false;
  }

  /** T13: редактор группы в основной панели «Пульта» (Pult.groupEdit.open). */
  function openGroupEditor(groupId) {
    const pult = MR.pult;
    if (!pult || !pult.groupEdit || typeof pult.groupEdit.open !== "function") return false;
    pult.groupEdit.open(groupId);
    return true;
  }

  /** T13: контентный слой основной панели (поиск каталогов, статистика). */
  function openPanel(spec) {
    const pult = MR.pult;
    if (!pult || !pult.panels || typeof pult.panels.open !== "function") return false;
    return Boolean(pult.panels.open(spec));
  }

  function closePanel() {
    const pult = MR.pult;
    if (!pult || !pult.panels || typeof pult.panels.close !== "function") return false;
    pult.panels.close();
    return true;
  }

  function isPanelOpen(id) {
    const pult = MR.pult;
    if (!pult || !pult.panels || typeof pult.panels.isOpen !== "function") return false;
    return Boolean(pult.panels.isOpen(id));
  }

  /**
   * Плавающая панель поверх «Пульта» — общий маршрут реестра для контента,
   * который не должен подменять слой #pult-panel-layer. Реализация —
   * Pult.openFloatingPanel (тот же #pult-panel-modal и MR.modal).
   */
  function openFloatingPanel(spec) {
    const pult = MR.pult;
    if (!pult || typeof pult.openFloatingPanel !== "function") return false;
    return Boolean(pult.openFloatingPanel(spec));
  }

  function closeFloatingPanel() {
    const pult = MR.pult;
    if (!pult || typeof pult.closeFloatingPanel !== "function") return false;
    return Boolean(pult.closeFloatingPanel());
  }

  function isFloatingPanelOpen(id) {
    const pult = MR.pult;
    if (!pult || typeof pult.isFloatingPanelOpen !== "function") return false;
    return Boolean(pult.isFloatingPanelOpen(id));
  }

  MR.layouts.register({
    id: "console",
    label: "Пульт",
    capabilities: capabilities,
    init: init,
    activate: activate,
    deactivate: deactivate,
    openView: openView,
    openSettings: openSettings,
    focusSearch: focusSearch,
    scrollToStation: scrollToStation,
    isOverlayOpen: isOverlayOpen,
    drawStream: drawStream,
    openGroupEditor: openGroupEditor,
    openPanel: openPanel,
    closePanel: closePanel,
    isPanelOpen: isPanelOpen,
    openFloatingPanel: openFloatingPanel,
    closeFloatingPanel: closeFloatingPanel,
    isFloatingPanelOpen: isFloatingPanelOpen,
  });
})(window);
