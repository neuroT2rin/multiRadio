/**
 * ui/toast.js — уведомления вместо alert() и подмены статуса плеера.
 * Подписывается на событие store 'notice' и показывает аккуратные тосты.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  const ICONS = { success: "✓", error: "✕", warning: "!", info: "i" };
  const LIMIT = 4;
  let region = null;

  function dismiss(toast) {
    if (!toast || !toast.parentNode) return;
    toast.classList.add("is-leaving");
    setTimeout(function () {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 220);
  }

  /**
   * Тосты, которые ещё не начали уезжать. Уходящий тост остаётся в DOM
   * ~220 мс ради анимации, поэтому считать `children.length` нельзя:
   * иначе `while` в show() не уменьшает длину и зависает.
   */
  function activeToasts() {
    return Array.prototype.filter.call(region.children, function (node) {
      return !node.classList.contains("is-leaving");
    });
  }

  function show(message, options) {
    if (!region) return function () {};
    if (!message) return function () {};

    const opts = options || {};
    const type = ICONS[opts.type] ? opts.type : "info";
    const timeout = typeof opts.timeout === "number" ? opts.timeout : (type === "error" ? 6000 : 4200);

    const toast = dom.el("div", { class: "toast toast--" + type });
    toast.appendChild(dom.el("span", { class: "toast__icon", "aria-hidden": "true" }, ICONS[type]));
    toast.appendChild(dom.el("p", { class: "toast__text", text: message }));

    if (opts.action && opts.action.label && typeof opts.action.onClick === "function") {
      const action = opts.action;
      toast.appendChild(dom.el("button", {
        class: "toast__action",
        type: "button",
        text: String(action.label),
        onClick: function () {
          dismiss(toast);
          try {
            action.onClick();
          } catch (error) {
            console.error("[MultiRadio] Ошибка действия уведомления:", error);
          }
        },
      }));
    }

    toast.appendChild(dom.el("button", {
      class: "toast__close",
      type: "button",
      "aria-label": "Закрыть уведомление",
      onClick: function () { dismiss(toast); },
    }, "✕"));

    region.appendChild(toast);

    // Один проход по списку вместо повторного filter на каждой итерации.
    const active = activeToasts();
    let excess = active.length - LIMIT;
    for (let i = 0; excess > 0; i += 1, excess -= 1) {
      dismiss(active[i]);
    }

    let timer = null;
    if (timeout > 0) {
      timer = setTimeout(function () { dismiss(toast); }, timeout);
      toast.addEventListener("mouseenter", function () {
        if (timer) clearTimeout(timer);
      });
      toast.addEventListener("mouseleave", function () {
        timer = setTimeout(function () { dismiss(toast); }, 1600);
      });
    }

    return function () {
      if (timer) clearTimeout(timer);
      dismiss(toast);
    };
  }

  function init() {
    region = dom.$("#toast-region");

    store.on("notice", function (notice) {
      if (!notice) return;
      show(notice.message, { type: notice.level || "info" });
    });
  }

  MR.toast = {
    init: init,
    show: show,
    success: function (message, options) { return show(message, Object.assign({ type: "success" }, options)); },
    error: function (message, options) { return show(message, Object.assign({ type: "error" }, options)); },
    warning: function (message, options) { return show(message, Object.assign({ type: "warning" }, options)); },
    info: function (message, options) { return show(message, Object.assign({ type: "info" }, options)); },
  };
})(window);
