/**
 * ui/nav.js — полноценное меню: выпадающие группы, клавиатура,
 * мобильный drawer, синхронизация галочек с состоянием.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  let header = null;
  let nav = null;
  let toggle = null;
  let groups = [];
  // Мобильный drawer: заморозка основного контента и focus-trap.
  let contentRoot = null;
  let inertSupported = null;   // null — ещё не проверяли поддержку inert
  let lastFocusedInside = null; // последний сфокусированный элемент внутри drawer
  /* T12: глобальные слушатели и подписки, снимаемые при заморозке. */
  let offs = [];
  let desktopQuery = null;
  let handleBreakpoint = null;
  let active = true;

  function resolveContentRoot() {
    if (contentRoot) return contentRoot;
    try {
      // Основной контент — <main id="main">; запасной селектор — сетка контента.
      contentRoot = document.getElementById("main") || document.querySelector(".content-grid");
    } catch (error) {
      contentRoot = null;
    }
    return contentRoot;
  }

  function detectInertSupport(content) {
    try {
      return "inert" in content;
    } catch (error) {
      return false;
    }
  }

  function trySetInert(content, value) {
    try {
      content.inert = value;
      return true;
    } catch (error) {
      // Старый браузер без inert — тихий отказ, включится fallback.
      return false;
    }
  }

  /** Фокусируемое в drawer: кнопки групп и пункты только открытых меню. */
  function isFocusableInDrawer(node) {
    if (node.disabled) return false;
    if (isSubmenuCollapsed(node)) return false;
    const group = node.closest(".nav-group");
    if (!group || node.classList.contains("nav-btn")) return true;
    return group.classList.contains("is-open");
  }

  function getDrawerFocusables() {
    return dom.$$(".nav-btn, .nav-item", nav).filter(isFocusableInDrawer);
  }

  function focusDrawerNode(preferred) {
    const focusables = getDrawerFocusables();
    if (!focusables.length) return;
    const target =
      preferred && nav.contains(preferred) && focusables.indexOf(preferred) !== -1
        ? preferred
        : focusables[0];
    try {
      target.focus();
    } catch (error) {
      /* элемент мог исчезнуть — тихий отказ */
    }
  }

  /**
   * Пока drawer открыт, фокус не покидает панель меню: Tab/Shift+Tab
   * зацикливаются внутри nav, а фокус, ушедший наружу (клик или
   * fallback-режим без inert), возвращается в drawer.
   */
  function handleDrawerFocusIn(event) {
    if (!isDrawerOpen()) return;
    const target = event && event.target;
    if (!target) return;
    if (nav.contains(target)) {
      lastFocusedInside = target;
      return;
    }
    focusDrawerNode(lastFocusedInside);
  }

  function handleDrawerTabKeydown(event) {
    if (!event || event.key !== "Tab" || !isDrawerOpen()) return;
    const focusables = getDrawerFocusables();
    if (!focusables.length) return;
    const current = focusables.indexOf(event.target);
    let next;
    if (current === -1) {
      next = event.shiftKey ? focusables.length - 1 : 0;
    } else if (event.shiftKey) {
      // Shift+Tab на первом элементе ведёт в последний.
      next = (current - 1 + focusables.length) % focusables.length;
    } else {
      next = (current + 1) % focusables.length;
    }
    if (typeof event.preventDefault === "function") event.preventDefault();
    try {
      focusables[next].focus();
    } catch (error) {
      /* элемент мог исчезнуть — тихий отказ */
    }
  }

  /**
   * Заморозка основного контента при открытом drawer: свойство inert,
   * при отсутствии поддержки — aria-hidden + перехват focusin выше.
   */
  function applyContentInert(open) {
    const content = resolveContentRoot();

    // Перехват фокуса держится, пока drawer открыт (любой режим).
    if (open) {
      document.addEventListener("focusin", handleDrawerFocusIn);
    } else {
      document.removeEventListener("focusin", handleDrawerFocusIn);
    }

    if (!content) return;

    if (inertSupported === null) inertSupported = detectInertSupport(content);
    const applied = inertSupported ? trySetInert(content, Boolean(open)) : false;

    if (open && !applied) {
      // Fallback без inert: контент скрыт от вспомогательных технологий,
      // фокус не пускает перехват focusin (handleDrawerFocusIn).
      try {
        content.setAttribute("aria-hidden", "true");
      } catch (error) {
        /* тихий отказ */
      }
    } else {
      try {
        content.removeAttribute("aria-hidden");
      } catch (error) {
        /* тихий отказ */
      }
    }
  }

  function isDrawerOpen() {
    return header.classList.contains("is-nav-open");
  }

  function setDrawer(open) {
    header.classList.toggle("is-nav-open", open);
    document.body.classList.toggle("nav-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Закрыть меню" : "Открыть меню");

    applyContentInert(open);

    if (open) {
      closeGroups();
      lastFocusedInside = null;
      const first = nav.querySelector(".nav-btn");
      if (first) first.focus();
      return;
    }

    // Фокус мог остаться внутри скрытого drawer — вернуть на переключатель.
    let active = null;
    try {
      active = document.activeElement;
    } catch (error) {
      active = null;
    }
    if (active && nav.contains(active) && typeof toggle.focus === "function") {
      toggle.focus();
    }
  }

  function setExpanded(group, expanded) {
    const button = group.querySelector(".nav-btn");
    group.classList.toggle("is-open", expanded);
    if (button) button.setAttribute("aria-expanded", String(expanded));
    // Закрытие группы сворачивает и её подменю: иначе при следующем
    // открытии меню остался бы «висящий» aria-expanded.
    if (!expanded) closeSubmenus(group);
  }

  function closeGroups(except) {
    groups.forEach(function (group) {
      if (group !== except) setExpanded(group, false);
    });
  }

  function toggleGroup(group) {
    const willOpen = !group.classList.contains("is-open");
    closeGroups(group);
    setExpanded(group, willOpen);
    // Открытие меню — точка синхронизации: состояние могло измениться,
    // пока меню было закрыто (например, drop на зону скрытия).
    if (willOpen) syncChecked();
  }

  /* ------------------------------------------------------------------------
     Подменю «Вид → Интерфейс»: пункт-меню раскрывает вложенный список.
     ------------------------------------------------------------------------ */

  /** Панель подменю, которой управляет кнопка (aria-controls → id). */
  function submenuPanel(toggle) {
    const id = toggle && toggle.getAttribute("aria-controls");
    if (!id) return null;
    try {
      return document.getElementById(id);
    } catch (error) {
      return null;
    }
  }

  function isSubmenuToggle(node) {
    return Boolean(node && node.classList &&
      node.classList.contains("view-submenu__toggle"));
  }

  /** Пункт внутри свёрнутого подменю не должен получать фокус со стрелок/Tab. */
  function isSubmenuCollapsed(node) {
    if (!node || typeof node.closest !== "function") return false;
    const panel = node.closest(".view-submenu__panel");
    return Boolean(panel && (panel.hidden || panel.hasAttribute("hidden")));
  }

  function setSubmenuExpanded(toggle, expanded) {
    if (!toggle) return;
    const wrapper = toggle.closest(".view-submenu");
    const panel = submenuPanel(toggle);
    const open = Boolean(expanded);
    toggle.setAttribute("aria-expanded", String(open));
    if (wrapper) wrapper.classList.toggle("is-open", open);
    if (panel) {
      panel.hidden = !open;
      if (open) panel.removeAttribute("hidden");
      else panel.setAttribute("hidden", "");
    }
  }

  /** Сворачивает подменю внутри root (по умолчанию — все в nav). */
  function closeSubmenus(root) {
    const scope = root || nav;
    if (!scope) return;
    dom.$$(".view-submenu", scope).forEach(function (wrapper) {
      const toggle = wrapper.querySelector(".view-submenu__toggle");
      if (toggle) setSubmenuExpanded(toggle, false);
    });
  }

  function toggleSubmenu(toggle) {
    const willOpen = toggle.getAttribute("aria-expanded") !== "true";
    closeSubmenus();
    setSubmenuExpanded(toggle, willOpen);
  }

  /** Фокус в первый/последний пункт открытого подменю. */
  function focusSubmenuItem(toggle, index) {
    const panel = submenuPanel(toggle);
    if (!panel || panel.hidden) return;
    const items = dom.$$(".nav-item", panel).filter(function (node) {
      return !node.disabled;
    });
    if (!items.length) return;
    const target = items[(index + items.length) % items.length];
    try {
      target.focus();
    } catch (error) {
      /* элемент мог исчезнуть — тихий отказ */
    }
  }

  /** Приводит aria-expanded/hidden к фактическому состоянию разметки. */
  function syncSubmenus() {
    if (!nav) return;
    dom.$$(".view-submenu", nav).forEach(function (wrapper) {
      const toggle = wrapper.querySelector(".view-submenu__toggle");
      if (!toggle) return;
      const panel = submenuPanel(toggle);
      const expanded = Boolean(panel && !panel.hidden &&
        !panel.hasAttribute("hidden"));
      toggle.setAttribute("aria-expanded", String(expanded));
      wrapper.classList.toggle("is-open", expanded);
      if (panel && !expanded) panel.setAttribute("hidden", "");
    });
  }

  /** Пункты группы, доступные фокусу: скрытые подменю не считаются. */
  function menuItems(group) {
    return dom.$$(".nav-item", group).filter(function (node) {
      return !node.disabled && !isSubmenuCollapsed(node);
    });
  }

  function focusItem(group, index) {
    const items = menuItems(group);
    if (!items.length) return;
    const target = items[(index + items.length) % items.length];
    target.focus();
  }

  function closeAll(options) {
    closeGroups();
    closeSubmenus();
    if (isDrawerOpen()) setDrawer(false);
    if (options && options.restoreFocus && toggle) toggle.focus();
  }

  /**
   * Пункт-переключатель, который не закрывает меню при нажатии: чекбокс
   * состояния (`role="menuitemcheckbox"`) или кнопка с `aria-pressed`
   * (вкл/выкл). Радиопункты `menuitemradio` и обычные действия меню
   * закрывают его как раньше. Определяем по ARIA-роли/атрибуту, а не по
   * порядку или набору классов: состояния и команды у пунктов разные.
   */
  function isPersistentMenuItem(item) {
    if (!item) return false;
    return item.getAttribute("role") === "menuitemcheckbox" ||
      item.getAttribute("aria-pressed") !== null;
  }

  function syncChecked() {
    const state = store.state;

    nav.querySelectorAll('[data-command^="view:"]').forEach(function (item) {
      item.setAttribute("aria-checked", String(item.dataset.command === "view:" + state.view));
    });

    nav.querySelectorAll('[data-command="ui:toggle-bg"]').forEach(function (item) {
      item.setAttribute("aria-checked", String(state.ui.bgEnabled));
    });

    nav.querySelectorAll('[data-command="ui:mode"]').forEach(function (item) {
      item.setAttribute("aria-checked", String(item.dataset.mode === state.ui.mode));
    });

    nav.querySelectorAll('[data-command="ui:mini-mode"]').forEach(function (item) {
      item.setAttribute("aria-checked", String(item.dataset.miniMode === state.ui.miniMode));
    });

    nav.querySelectorAll('[data-command="ui:panel-opacity"]').forEach(function (item) {
      item.setAttribute("aria-checked", String(item.dataset.opacity === state.ui.panelOpacity));
    });

    nav.querySelectorAll('[data-command="ui:perf-mode"]').forEach(function (item) {
      item.setAttribute("aria-checked", String(Boolean(state.ui.perfMode)));
    });

    // «Вид → Интерфейс»: галочки видимости панелей «Карточек». Последняя
    // видимая панель не скрывается — её чекбокс disabled.
    const panelToggles = nav.querySelectorAll('[data-command="cards:panel-toggle"]');
    if (panelToggles.length) {
      const cardsPanels = typeof store.getCardsPanels === "function"
        ? store.getCardsPanels()
        : null;
      const hidden = cardsPanels && Array.isArray(cardsPanels.hidden)
        ? cardsPanels.hidden
        : [];
      panelToggles.forEach(function (item) {
        const id = item.dataset.panelId;
        const isHidden = hidden.indexOf(id) !== -1;
        const disabled = !isHidden && hidden.length >= panelToggles.length - 1;
        item.setAttribute("aria-checked", String(!isHidden));
        item.disabled = disabled;
        item.setAttribute("aria-disabled", String(disabled));
      });
    }
  }

  function onDocumentClick(event) {
    if (!isDrawerOpen() && !nav.querySelector(".nav-group.is-open")) return;
    if (toggle.contains(event.target)) return;

    if (isDrawerOpen()) {
      // На мобильных клик по пустому месту вне панели закрывает drawer.
      const insideNav = nav.contains(event.target);
      if (!insideNav) setDrawer(false);
      return;
    }

    if (!nav.contains(event.target)) closeGroups();
  }

  function onDocumentKeydown(event) {
    // Nav уже обработал Esc (например, свернул подменю и оставил меню).
    if (event.defaultPrevented) return;
    if (event.key !== "Escape") return;
    if (nav.querySelector(".nav-group.is-open") || isDrawerOpen()) {
      closeAll({ restoreFocus: true });
    }
  }

  function onBreakpointChange(event) {
    if (event.matches) setDrawer(false);
  }

  function subscribe() {
    if (offs.length) return;
    document.addEventListener("click", onDocumentClick);
    offs.push(function () { document.removeEventListener("click", onDocumentClick); });
    document.addEventListener("keydown", onDocumentKeydown);
    offs.push(function () { document.removeEventListener("keydown", onDocumentKeydown); });

    desktopQuery = global.matchMedia("(min-width: 1081px)");
    handleBreakpoint = onBreakpointChange;
    if (typeof desktopQuery.addEventListener === "function") {
      desktopQuery.addEventListener("change", handleBreakpoint);
      offs.push(function () {
        if (typeof desktopQuery.removeEventListener === "function") {
          desktopQuery.removeEventListener("change", handleBreakpoint);
        }
      });
    } else if (typeof desktopQuery.addListener === "function") {
      desktopQuery.addListener(handleBreakpoint);
      offs.push(function () {
        if (typeof desktopQuery.removeListener === "function") {
          desktopQuery.removeListener(handleBreakpoint);
        }
      });
    }

    offs.push(store.on("view", syncChecked));
    offs.push(store.on("ui", syncChecked));
  }

  function unsubscribe() {
    offs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    offs = [];
  }

  /**
   * T12: false — закрыть меню/drawer и снять глобальные слушатели;
   * true — вернуть их и синхронизировать галочки. Идемпотентно.
   */
  function setActive(next) {
    const value = Boolean(next);
    if (value === active) return;
    active = value;
    if (!value) {
      closeAll({ restoreFocus: false });
      unsubscribe();
      return;
    }
    unsubscribe();
    subscribe();
    syncChecked();
  }

  function init() {
    header = dom.$("#app-header");
    nav = dom.$("#main-nav");
    toggle = dom.$("#nav-toggle");
    if (!header || !nav) return;

    // <main id="main"> мог отсутствовать на момент предыдущей проверки.
    contentRoot = null;
    inertSupported = null;

    groups = dom.$$(".nav-group", nav);

    groups.forEach(function (group) {
      const menu = group.querySelector(".nav-menu");
      const button = group.querySelector(".nav-btn");
      if (menu) {
        menu.setAttribute("role", "menu");
        const label = button ? button.textContent.trim() : "";
        menu.setAttribute("aria-label", label);
      }
    });

    nav.addEventListener("click", function (event) {
      const submenuToggle = event.target.closest(".view-submenu__toggle");
      if (submenuToggle) {
        toggleSubmenu(submenuToggle);
        return;
      }
      const button = event.target.closest(".nav-btn");
      if (button) {
        toggleGroup(button.closest(".nav-group"));
        return;
      }
      const item = event.target.closest(".nav-item[data-command]");
      if (item) {
        // Переключатель (чекбокс/aria-pressed) оставляет меню и подменю
        // открытыми: команда выполнится общей шиной, aria-checked обновится,
        // фокус останется на пункте — можно нажать несколько пунктов подряд.
        if (isPersistentMenuItem(item)) return;
        // Обычное действие и радиопункт закрывают все меню, как раньше.
        closeAll();
        return;
      }
      // Клик по другому пункту/пустому месту меню закрывает вложенный список,
      // но не само меню «Вид» (его закроет команда пункта или клик вне).
      if (!event.target.closest(".view-submenu__panel")) closeSubmenus();
    });

    nav.addEventListener("keydown", function (event) {
      // Focus-trap drawer: Tab/Shift+Tab не выводят за пределы панели
      // (drawer открыт — иначе обработчик ничего не делает).
      if (event.key === "Tab") {
        handleDrawerTabKeydown(event);
        if (event.defaultPrevented) return;
      }

      const button = event.target.closest(".nav-btn");

      if (button) {
        const group = button.closest(".nav-group");

        if (event.key === "ArrowDown") {
          event.preventDefault();
          if (!group.classList.contains("is-open")) {
            closeGroups(group);
            setExpanded(group, true);
          }
          focusItem(group, 0);
          return;
        }

        if (event.key === "ArrowUp") {
          event.preventDefault();
          closeGroups(group);
          setExpanded(group, true);
          focusItem(group, -1);
          return;
        }

        if (event.key === "Escape") {
          event.preventDefault();
          closeAll({ restoreFocus: true });
        }
        return;
      }

      const item = event.target.closest(".nav-item");
      if (!item) return;

      if (isSubmenuToggle(item)) {
        if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
          event.preventDefault();
          toggleSubmenu(item);
          return;
        }
        if (event.key === "ArrowRight") {
          event.preventDefault();
          setSubmenuExpanded(item, true);
          focusSubmenuItem(item, 0);
          return;
        }
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          setSubmenuExpanded(item, false);
          return;
        }
      }

      const itemSubmenuPanel = item.closest(".view-submenu__panel");
      if (itemSubmenuPanel && (event.key === "ArrowLeft" || event.key === "Escape")) {
        // Esc/← внутри подменю сворачивают только его и возвращают фокус на
        // пункт-меню; повторный Esc закрывает меню «Вид» как раньше.
        event.preventDefault();
        const wrapper = itemSubmenuPanel.closest(".view-submenu");
        const submenuToggle = wrapper
          ? wrapper.querySelector(".view-submenu__toggle")
          : null;
        setSubmenuExpanded(submenuToggle, false);
        if (submenuToggle) submenuToggle.focus();
        return;
      }

      const group = item.closest(".nav-group");
      const items = menuItems(group);
      const index = items.indexOf(item);

      if (event.key === "ArrowDown") {
        event.preventDefault();
        focusItem(group, index + 1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        focusItem(group, index - 1);
      } else if (event.key === "Home") {
        event.preventDefault();
        focusItem(group, 0);
      } else if (event.key === "End") {
        event.preventDefault();
        focusItem(group, -1);
      } else if (event.key === "Escape") {
        event.preventDefault();
        closeAll();
        const buttonInGroup = group.querySelector(".nav-btn");
        if (buttonInGroup) buttonInGroup.focus();
      } else if (event.key === "Tab") {
        closeGroups();
      }
    });

    toggle.addEventListener("click", function () {
      setDrawer(!isDrawerOpen());
    });

    syncSubmenus();

    // Повторный init (тесты/пересборка DOM) не должен копить слушатели:
    // старые снимаем и вешаем на текущий document.
    if (active) {
      unsubscribe();
      subscribe();
    }

    const brand = dom.$("#brand-link");
    if (brand) {
      brand.addEventListener("click", function (event) {
        event.preventDefault();
        global.scrollTo({
          top: 0,
          behavior: MR.utils.prefersReducedMotion() ? "auto" : "smooth",
        });
        closeAll();
      });
    }

    syncChecked();
  }

  /** Диагностика: контент сейчас заморожен (inert или fallback). */
  function isContentInert() {
    const content = resolveContentRoot();
    if (!content) return false;
    if (inertSupported) return content.inert === true;
    return content.getAttribute("aria-hidden") === "true";
  }

  /** Диагностика: работает fallback-режим (inert недоступен). */
  function isFallbackActive() {
    return inertSupported === false;
  }

  MR.navUI = {
    init: init,
    setActive: setActive,
    closeAll: closeAll,
    isContentInert: isContentInert,
    isFallbackActive: isFallbackActive,
  };
})(window);
