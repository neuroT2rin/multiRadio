/**
 * ui/layouts/cards.js — адаптер представления «Карточки» (T03).
 *
 * «Карточки» — прежний интерфейс: его модули (stations/groups/nav/...) живут
 * в общем DOM и инициализируются в main.js, как раньше. Поэтому `init()` здесь
 * пуст: адаптер не поднимает и не рендерит чужую подсистему, он лишь
 * восстанавливает/сохраняет точку навигации, когда её начнёт вести стор (T04).
 *
 * `data-layout` адаптер НЕ пишет — это делает MR.layouts (шаг 7 §11.2).
 * Вызовы store.getNav/setNav/getNavMemory — только под guard: до T04 их нет,
 * и тогда поведение остаётся прежним (проекцию категории «Пульта» во
 * view/filters выполняет console.deactivate() через существующие сеттеры).
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const store = MR.store;

  const ID = "cards";

  const capabilities = {
    backgroundVisualizer: true,
    fullscreenVisualizer: true,
    streamWave: true,
    rowReorder: true,
    timeMachine: true,
    voiceSearch: true,
    panelHost: false,
    inlineHealthProgress: true,
    settingsSurface: "cards",
    iconSet: "emoji",
  };

  /**
   * T12: модули «Карточек», у которых есть публичный setActive(active).
   * Список фиксированный (без нового реестра): отсутствующие/не умеющие
   * замораживаться модули пропускаются проверкой typeof.
   */
  const CARD_MODULES = [
    MR.stationsUI,
    MR.groupsUI,
    MR.headerUI,
    MR.playerUI,
    MR.settingsUI,
    MR.eqUI,
    MR.recordingsUI,
    MR.infoUI,
    MR.statsUI,
    MR.navUI,
    MR.timemachineUI,
    MR.sleepTimer,
    MR.voiceSearch,
    MR.stationForm,
    MR.performance,
  ];

  /** Синхронное состояние модулей: null — ещё не выставляли. */
  let modulesActive = null;

  function setModulesActive(active) {
    const value = Boolean(active);
    if (value === modulesActive) return;
    modulesActive = value;

    CARD_MODULES.forEach(function (module) {
      if (!module || typeof module.setActive !== "function") return;
      try {
        module.setActive(value);
      } catch (error) {
        console.error("[MultiRadio] layouts: setActive «cards»:", error);
      }
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Навигация (T04) — только под guard                                         */
  /* ------------------------------------------------------------------------ */

  function navReady() {
    return Boolean(store &&
      typeof store.setNav === "function" &&
      typeof store.getNavMemory === "function" &&
      typeof store.setNavMemory === "function");
  }

  /** Сохранить точку навигации «Карточек» через API стора (T04, §11.4). */
  function saveNav() {
    if (!navReady() || typeof store.getNav !== "function") return;
    try {
      store.setNavMemory(ID, store.getNav());
    } catch (error) {
      console.warn("[MultiRadio] layouts: не удалось сохранить навигацию «cards»:", error);
    }
  }

  /** Восстановить точку навигации «Карточек» (когда появится T04). */
  function restoreNav() {
    if (!navReady()) return;
    let nav = null;
    try {
      nav = store.getNavMemory(ID);
    } catch (error) {
      console.warn("[MultiRadio] layouts: не удалось прочитать навигацию «cards»:", error);
      return;
    }
    if (!nav) return;
    try {
      store.setNav(nav);
    } catch (error) {
      console.warn("[MultiRadio] layouts: не удалось восстановить навигацию «cards»:", error);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Контракт адаптера                                                          */
  /* ------------------------------------------------------------------------ */

  function init() {
    // Модули «Карточек» инициализирует main.js — здесь ничего не поднимаем.
    // T12: если стартовая компоновка не «Карточки», скрытые модули сразу
    // замораживаются (deactivate() первого apply() для них не вызывается).
    setModulesActive(Boolean(store && store.state.ui.layout === ID));
  }

  function activate() {
    // Сначала сохраняем/восстанавливаем навигацию (сейчас — no-op без T04),
    // затем сама подсистема уже видима: её никто не скрывал, CSS решает по
    // data-layout, который поставит менеджер.
    restoreNav();
    setModulesActive(true);
  }

  function deactivate() {
    saveNav();
    setModulesActive(false);
  }

  /* ------------------------------------------------------------------------ */
  /* T13: маршрутизация команд. «Карточки» обслуживают их сами — реестр      */
  /* вызывает только активный адаптер, fallback остаётся для ранней загрузки. */
  /* ------------------------------------------------------------------------ */

  function openView(view) {
    if (!store || typeof store.setView !== "function" || !view) return false;
    const views = MR.config && Array.isArray(MR.config.views) ? MR.config.views : null;
    if (views && views.indexOf(view) === -1) return false;
    store.setView(view);
    return true;
  }

  /**
   * «Карточки» открывают прежнее окно настроек. Отдельная legacy-команда
   * остаётся точкой входа для расширенных настроек и не зацикливается на
   * settings:open (он маршрутизируется только в активный адаптер).
   */
  function openSettings() {
    if (!MR.commands || typeof MR.commands.run !== "function") return false;
    const result = MR.commands.run("settings:open-legacy");
    return result !== false;
  }

  function focusSearch() {
    if (!store || !store.state || !store.state.ui) return false;
    const nav = typeof store.getNav === "function" ? store.getNav() : null;
    if (nav && (nav.scope === "equalizer" || nav.scope === "recordings")) {
      store.setNav({ scope: "all", groupId: null });
      store.setView("stations");
    } else if (store.state.view !== "stations") {
      store.setView("stations");
    }

    const focus = function () {
      const dom = MR.dom;
      const input = dom && dom.$("#stations-search");
      if (!input || typeof input.focus !== "function") return;
      input.focus();
      if (typeof input.select === "function") input.select();
    };
    if (typeof global.requestAnimationFrame === "function") {
      global.requestAnimationFrame(focus);
    } else {
      focus();
    }
    return true;
  }

  function isOverlayOpen() {
    return Boolean(MR.modal && MR.modal.hasOpen);
  }

  /** В «Карточках» полосы потока «Пульта» нет. */
  function drawStream() {
    return false;
  }

  function openPanel() {
    return false;
  }

  function closePanel() {
    return false;
  }

  MR.layouts.register({
    id: ID,
    label: "Карточки",
    capabilities: capabilities,
    init: init,
    activate: activate,
    deactivate: deactivate,
    setActive: setModulesActive,
    openView: openView,
    openSettings: openSettings,
    focusSearch: focusSearch,
    isOverlayOpen: isOverlayOpen,
    drawStream: drawStream,
    openPanel: openPanel,
    closePanel: closePanel,
  });
})(window);
