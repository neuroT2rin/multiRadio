/**
 * ui/pult/sidebar.js — мобильная библиотека «Пульта» (T11).
 *
 * Узкий экран (≤900px): drawer #pult-sidebar, scrim, inert фона и focus trap.
 * T11: исходные openSidebar/closeSidebar/toggleSidebar/trapSidebarTab/
 * setBackgroundInert/sidebarFocusables и их обработчики перенесены из index.js
 * дословно; класс pult--sidebar-open и id сохранены.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const Pult = (MR.pult = MR.pult || {});
  const dom = MR.dom;

  const NARROW_BREAKPOINT = 900;

  let ctx = null;
  let root = null;
  let sidebarOpen = false;
  let backgroundInert = false;
  let bound = [];

  function isNarrow() {
    return typeof global.innerWidth === "number" && global.innerWidth <= NARROW_BREAKPOINT;
  }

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
    if (!ctx || !ctx.store) return;
    if (ctx.store.state.ui.pult.panels.sidebar === false) return;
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
    if (!sidebarOpen) {
      // Инвариант: закрытый drawer не оставляет фон inert.
      setBackgroundInert(false);
      return;
    }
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

  function onResize() {
    if (!isNarrow() && sidebarOpen) closeSidebar(false);
  }

  function listen(node, type, handler) {
    if (!node) return;
    node.addEventListener(type, handler);
    bound.push([node, type, handler]);
  }

  function unbind() {
    bound.forEach(function (entry) {
      if (entry[0] && typeof entry[0].removeEventListener === "function") {
        entry[0].removeEventListener(entry[1], entry[2]);
      }
    });
    bound = [];
  }

  function init(context) {
    ctx = context || null;
    root = ctx && ctx.root ? ctx.root : null;
    unbind();
    if (!root) return;

    listen(dom.$("#pult-sidebar-toggle", root), "click", function () { toggleSidebar(); });
    listen(dom.$("#pult-sidebar-close", root), "click", function () { closeSidebar(true); });
    listen(dom.$("#pult-sidebar-scrim", root), "click", function () { closeSidebar(true); });
    listen(global, "resize", onResize);
  }

  /** T11: закрывает drawer, снимает inert и отписывает обработчики. */
  function dispose() {
    closeSidebar(false);
    unbind();
    ctx = null;
    root = null;
  }

  Pult.sidebar = {
    init: init,
    open: openSidebar,
    close: closeSidebar,
    toggle: toggleSidebar,
    isOpen: function () { return sidebarOpen; },
    trapTab: trapSidebarTab,
    dispose: dispose,
  };
})(window);
