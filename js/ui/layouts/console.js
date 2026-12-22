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
    pult.deactivate();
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
  });
})(window);
