/**
 * ui/panels.js — три уровня прозрачности панелей (`.card`).
 *
 * Значение хранится в `ui.panelOpacity`, применяется атрибутом
 * `data-panels` на <html>; сами цвета и размытие задаёт css/panels.css.
 * Переключатели — в меню «Вид» и в настройках.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const config = MR.config;

  function apply() {
    document.documentElement.dataset.panels = store.state.ui.panelOpacity;

    dom.$$('[data-command="ui:panel-opacity"]').forEach(function (item) {
      const label = config.panelOpacityLabels[item.dataset.opacity];
      if (label) item.title = label;
    });
  }

  function init() {
    MR.commands.register("ui:panel-opacity", function (payload) {
      const dataset = payload && payload.dataset ? payload.dataset : {};
      store.setPanelOpacity(dataset.opacity);
    });

    store.on("ui", apply);
    apply();
  }

  MR.panelsUI = {
    init: init,
    apply: apply,
  };
})(window);
