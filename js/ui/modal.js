/**
 * ui/modal.js — единый менеджер модальных окон.
 *
 * Умеет: открытие/закрытие, Escape, клик по подложке, focus trap,
 * возврат фокуса, подтверждение действия через Promise.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;

  const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  // База совпадает с `.modal { z-index: 500 }` из components.css; каждая
  // следующая открытая модалка выше предыдущей на шаг — иначе окно,
  // стоящее в DOM раньше, уходит под уже открытое.
  const MODAL_BASE_Z = 500;
  const MODAL_Z_STEP = 10;

  const openStack = [];
  // Отложенные установки фокуса (по одной на открытие, в порядке очереди):
  // кадр ещё не наступил, и план может устареть — см. scheduleInitialFocus.
  const pendingFocusPlans = [];
  let pendingConfirm = null;

  function toElement(target) {
    return typeof target === "string" ? dom.$(target) : target;
  }

  function getFocusable(modal) {
    return dom.$$(FOCUSABLE, modal).filter(function (node) {
      return node.getClientRects().length > 0;
    });
  }

  /** Снимает отложенный фокус окна — например, когда окно закрыли до кадра. */
  function cancelPendingFocus(modal) {
    for (let i = pendingFocusPlans.length - 1; i >= 0; i -= 1) {
      if (pendingFocusPlans[i].modal === modal) pendingFocusPlans.splice(i, 1);
    }
  }

  /**
   * initial.focus() исполняется в следующем кадре, но к тому моменту окно
   * могут закрыть или накрыть новым. Фокус ставится только если план не
   * отменён, окно всё ещё открыто, верхнее и новее его открытий нет:
   * «открыли A и B, B закрыли до кадра» оставляет фокус в A, а повторное
   * открытие A с другим начальным полем не перебивается устаревшим планом.
   */
  function scheduleInitialFocus(modal, initial) {
    const plan = { modal: modal, initial: initial };
    pendingFocusPlans.push(plan);

    requestAnimationFrame(function () {
      const index = pendingFocusPlans.indexOf(plan);
      if (index === -1) return; // план отменён (окно закрыли до кадра)
      pendingFocusPlans.splice(index, 1);
      if (openStack.indexOf(modal) === -1) return;
      if (openStack[openStack.length - 1] !== modal) return;
      // Есть более новое открытие, ещё ждущее своего кадра, — уступаем ему.
      if (pendingFocusPlans.some(function (later) {
        return later.modal !== modal;
      })) return;

      if (initial && typeof initial.focus === "function") {
        try { initial.focus({ preventScroll: true }); } catch (error) { /* noop */ }
      }
    });
  }

  function isOpen(target) {
    const modal = toElement(target);
    return Boolean(modal && openStack.indexOf(modal) !== -1);
  }

  function open(target, options) {
    const modal = toElement(target);
    if (!modal || isOpen(modal)) return;

    const opts = options || {};
    const previouslyFocused = document.activeElement;

    cancelPendingFocus(modal); // повторное открытие после быстрого закрытия — новое поколение

    modal.hidden = false;
    modal.classList.add("is-open");
    modal.style.zIndex = String(MODAL_BASE_Z + openStack.length * MODAL_Z_STEP);
    document.body.classList.add("modal-open");
    openStack.push(modal);

    function onKeydown(event) {
      // Esc и Tab обрабатывает только верхняя модалка: иначе Esc закроет
      // окно под текущим (например, редактор группы под поиском станций).
      if (openStack[openStack.length - 1] !== modal) return;

      if (event.key === "Escape") {
        // Верхний слой мог уже обработать Esc (например, меню строки «Пульта»):
        // не закрываем окно дважды.
        if (event.defaultPrevented) return;
        // 3.17.36: открытое меню назначения радиокнопки (F15) старше Esc
        // модалки — меню запускается прямо из редактора станции, и первый
        // Esc обязан снять цифру/закрыть меню (ui/shortcuts.js, bubble),
        // а не закрыть окно. Пропускаем событие без preventDefault/close;
        // повторный Esc (меню уже закрыто) закроет модалку как обычно.
        if (MR.stationsUI &&
            typeof MR.stationsUI.isHotkeyMenuOpen === "function" &&
            MR.stationsUI.isHotkeyMenuOpen()) return;
        // Окно может уступить Esc более приоритетному всплывающему слою.
        if (typeof opts.canCloseOnEscape === "function" && !opts.canCloseOnEscape(event)) return;
        event.preventDefault();
        close(modal, { reason: "escape" });
        return;
      }
      if (event.key !== "Tab") return;

      const focusable = getFocusable(modal);
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    function onBackdrop(event) {
      const trigger = event.target.closest("[data-close-modal]");
      if (trigger && modal.contains(trigger)) {
        close(modal, { reason: "backdrop" });
      }
    }

    modal.__closeHandler = function (reason) {
      document.removeEventListener("keydown", onKeydown, true);
      modal.removeEventListener("click", onBackdrop);
      modal.classList.remove("is-open");
      modal.hidden = true;
      modal.style.removeProperty("z-index");

      const index = openStack.indexOf(modal);
      if (index !== -1) openStack.splice(index, 1);

      // Прокрутку возвращаем только когда закрылась последняя модалка:
      // иначе под открытым окном дёргается страница.
      if (openStack.length === 0) document.body.classList.remove("modal-open");

      if (typeof opts.onClose === "function") {
        try { opts.onClose(reason); } catch (error) { console.error(error); }
      }

      if (previouslyFocused && typeof previouslyFocused.focus === "function") {
        try { previouslyFocused.focus({ preventScroll: true }); } catch (error) { /* noop */ }
      }
    };

    document.addEventListener("keydown", onKeydown, true);
    modal.addEventListener("click", onBackdrop);

    const initial = opts.initialFocus
      ? (typeof opts.initialFocus === "string" ? dom.$(opts.initialFocus, modal) : opts.initialFocus)
      : getFocusable(modal)[0];

    scheduleInitialFocus(modal, initial);
  }

  function close(target, options) {
    const modal = toElement(target);
    if (!modal || !isOpen(modal)) return;
    const reason = (options && options.reason) || "manual";
    const handler = modal.__closeHandler;
    modal.__closeHandler = null;
    cancelPendingFocus(modal); // окно закрыли до кадра — отложенный фокус не ставим
    if (handler) handler(reason);
  }

  function closeAll() {
    openStack.slice().reverse().forEach(function (modal) { close(modal); });
    pendingFocusPlans.length = 0; // страховка: отложенных фокусов без открытых окон не остаётся
  }

  /**
   * Модальное подтверждение.
   * @returns {Promise<boolean>}
   */
  function confirm(options) {
    const opts = options || {};
    const modal = dom.$("#modal-confirm");
    if (!modal) return Promise.resolve(false);

    if (pendingConfirm) {
      pendingConfirm(false);
      pendingConfirm = null;
    }

    return new Promise(function (resolve) {
      dom.setText("#confirm-title", opts.title || "Подтвердите действие");
      dom.setText("#confirm-message", opts.message || "");

      const okButton = dom.$("#confirm-ok");
      const cancelButton = dom.$("#confirm-cancel");

      okButton.textContent = opts.confirmLabel || "Подтвердить";
      cancelButton.textContent = opts.cancelLabel || "Отмена";
      okButton.className = "btn " + (opts.danger === false ? "btn-primary" : "btn-danger");

      let settled = false;

      function settle(value) {
        if (settled) return;
        settled = true;
        pendingConfirm = null;
        offOk();
        offCancel();
        close(modal);
        resolve(value);
      }

      const offOk = dom.on(okButton, "click", function () { settle(true); });
      const offCancel = dom.on(cancelButton, "click", function () { settle(false); });

      pendingConfirm = settle;
      open(modal, {
        initialFocus: cancelButton,
        onClose: function () { settle(false); },
      });
    });
  }

  function init() {
    document.addEventListener("click", function (event) {
      const trigger = event.target.closest("[data-close-modal]");
      if (!trigger) return;
      const modal = trigger.closest(".modal");
      if (modal) close(modal, { reason: "button" });
    });
  }

  MR.modal = {
    init: init,
    open: open,
    close: close,
    closeAll: closeAll,
    confirm: confirm,
    isOpen: isOpen,
    get hasOpen() { return openStack.length > 0; },
  };
})(window);
