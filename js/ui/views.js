/**
 * ui/views.js — переключение разделов «Станции / Избранные / Эквалайзер / Записи».
 * Панели и кнопки-табы синхронизируются с state.view.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  let tabs = [];
  let panels = [];

  function applyView() {
    const view = store.state.view;

    tabs.forEach(function (tab) {
      const isActive = tab.dataset.command === "view:" + view;
      tab.setAttribute("aria-selected", String(isActive));
      tab.tabIndex = isActive ? 0 : -1;
    });

    panels.forEach(function (panel) {
      panel.hidden = panel.id !== "panel-" + view;
    });
  }

  function onTabKeydown(event) {
    const current = event.currentTarget;
    let nextIndex = null;

    // Скрытые разделы (например, в производительном режиме) не участвуют.
    const visibleTabs = tabs.filter(function (tab) {
      return tab.offsetParent !== null && !tab.hidden;
    });
    if (visibleTabs.length === 0) return;

    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (visibleTabs.indexOf(current) + 1) % visibleTabs.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (visibleTabs.indexOf(current) - 1 + visibleTabs.length) % visibleTabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = visibleTabs.length - 1;
    }

    if (nextIndex === null) return;

    event.preventDefault();
    const next = visibleTabs[nextIndex];
    next.focus();
    store.setView(next.dataset.command.split(":")[1]);
  }

  /**
   * В «Пультах» разделы — это категории библиотеки и собственные панели.
   * Общая шина команд должна вести туда, а не переключать скрытые вкладки.
   */
  function openView(view) {
    if (MR.pultUI && typeof MR.pultUI.isActive === "function" && MR.pultUI.isActive() &&
        typeof MR.pultUI.openView === "function") {
      return MR.pultUI.openView(view);
    }
    return false;
  }

  function init() {
    tabs = dom.$$(".view-tab");
    panels = dom.$$(".view-panel");

    MR.commands.registerMany({
      "view:stations": function () {
        if (!openView("stations")) store.setView("stations");
      },
      "view:favorites": function () {
        if (!openView("favorites")) store.setView("favorites");
      },
      "view:equalizer": function () {
        if (!openView("equalizer")) store.setView("equalizer");
      },
      "view:recordings": function () {
        if (!openView("recordings")) store.setView("recordings");
      },
    });

    tabs.forEach(function (tab) {
      tab.addEventListener("keydown", onTabKeydown);
    });

    store.on("view", applyView);
    applyView();
  }

  MR.views = {
    init: init,
    apply: applyView,
    set: function (view) { store.setView(view); },
  };
})(window);
