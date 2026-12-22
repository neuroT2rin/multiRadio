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
    timeMachine: false,
    voiceSearch: false,
    panelHost: true,
    inlineHealthProgress: false,
    settingsSurface: "console",
    iconSet: "svg",
  };

  function pultApi() {
    const pult = MR.pult;
    return pult && typeof pult.activate === "function" ? pult : null;
  }

  function pultUI() {
    return MR.pultUI && typeof MR.pultUI === "object" ? MR.pultUI : null;
  }

  /* ------------------------------------------------------------------------ */
  /* Контракт адаптера                                                          */
  /* ------------------------------------------------------------------------ */

  function init() {
    // Инициализацию «Пульта» ведёт main.js (MR.pultUI.init).
  }

  function activate() {
    const pult = pultApi();
    if (!pult) return;
    pult.activate();
  }

  function deactivate() {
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
    const api = pultUI();
    if (!api || typeof api.openView !== "function") return false;
    return Boolean(api.openView(view));
  }

  function openSettings(tab) {
    const api = pultUI();
    if (!api || typeof api.openSettings !== "function") return false;
    api.openSettings(tab);
    return true;
  }

  function focusSearch() {
    const api = pultUI();
    if (!api || typeof api.focusSearch !== "function") return false;
    return Boolean(api.focusSearch());
  }

  function isOverlayOpen() {
    const api = pultUI();
    if (!api || typeof api.isOverlayOpen !== "function") return false;
    return Boolean(api.isOverlayOpen());
  }

  /**
   * T13: полоса потока рисуется плеером «Пульта». Публичный drawWave сам
   * проверяет активность, но реестр вызывает метод только у активного
   * адаптера — двойная защита не нужна.
   */
  function drawStream(analysis) {
    const api = pultUI();
    if (api && typeof api.drawWave === "function") {
      api.drawWave(analysis);
      return true;
    }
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
    const api = pultUI();
    if (!api || typeof api.openPanel !== "function") return false;
    return Boolean(api.openPanel(spec));
  }

  function closePanel() {
    const api = pultUI();
    if (!api || typeof api.closePanel !== "function") return false;
    api.closePanel();
    return true;
  }

  function isPanelOpen(id) {
    const api = pultUI();
    if (!api || typeof api.isPanelOpen !== "function") return false;
    return Boolean(api.isPanelOpen(id));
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
    isOverlayOpen: isOverlayOpen,
    drawStream: drawStream,
    openGroupEditor: openGroupEditor,
    openPanel: openPanel,
    closePanel: closePanel,
    isPanelOpen: isPanelOpen,
  });
})(window);
