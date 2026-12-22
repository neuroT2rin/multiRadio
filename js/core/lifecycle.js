/**
 * core/lifecycle.js — области ресурсов для подписок, таймеров и слушателей.
 * Не содержит политики представлений и не создаёт DOM.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  function noop() {}

  /**
   * Область ресурсов. Все подписки/таймеры/слушатели, созданные через scope,
   * освобождаются одним вызовом dispose().
   * @param {string} name — для отладки
   * @returns {LayoutScope}
   */
  function createScope(name) {
    const label = name == null ? "scope" : String(name);
    const disposers = [];
    let disposed = false;

    function reportDisposeError(error) {
      if (global.console && typeof global.console.error === "function") {
        global.console.error("[MultiRadio] lifecycle «" + label + "»: ошибка dispose:", error);
      }
    }

    /**
     * Подписка на DOM-событие.
     * @returns {() => void} off
     */
    function on(target, type, handler, options) {
      if (disposed || !target || typeof target.addEventListener !== "function") {
        return noop;
      }

      target.addEventListener(type, handler, options);
      const off = function () {
        target.removeEventListener(type, handler, options);
      };
      disposers.push(off);
      return off;
    }

    /**
     * Подписка на стор. MR.store читается в момент вызова, а не при создании
     * области: стор может быть инициализирован позже.
     * @returns {() => void} off
     */
    function store(event, handler) {
      if (disposed) return noop;

      const storeApi = MR.store;
      if (!storeApi || typeof storeApi.on !== "function") {
        if (global.console && typeof global.console.warn === "function") {
          global.console.warn("[MultiRadio] lifecycle «" + label + "»: MR.store недоступен");
        }
        return noop;
      }

      const off = storeApi.on(event, handler);
      const disposer = typeof off === "function" ? off : noop;
      disposers.push(disposer);
      return disposer;
    }

    /** Добавить произвольную функцию освобождения. */
    function add(disposeFn) {
      if (disposed || typeof disposeFn !== "function") return;
      disposers.push(disposeFn);
    }

    function schedule(kind, callback, ms) {
      if (disposed) return 0;

      const id = kind === "timeout"
        ? global.setTimeout(callback, ms)
        : global.setInterval(callback, ms);

      disposers.push(function () {
        if (kind === "timeout") global.clearTimeout(id);
        else global.clearInterval(id);
      });
      return id;
    }

    /** @returns {number} id таймера */
    function timeout(fn, ms) {
      return schedule("timeout", fn, ms);
    }

    /** @returns {number} id интервала */
    function interval(fn, ms) {
      return schedule("interval", fn, ms);
    }

    /** Одноразовый rAF (не цикл). @returns {number} id кадра */
    function raf(fn) {
      if (disposed) return 0;

      const id = global.requestAnimationFrame(fn);
      disposers.push(function () {
        global.cancelAnimationFrame(id);
      });
      return id;
    }

    /** Снять всё. Идемпотентно. */
    function dispose() {
      if (disposed) return;
      disposed = true;

      const pending = disposers.splice(0).reverse();
      pending.forEach(function (disposeFn) {
        try {
          disposeFn();
        } catch (error) {
          reportDisposeError(error);
        }
      });
    }

    return {
      on: on,
      store: store,
      add: add,
      timeout: timeout,
      interval: interval,
      raf: raf,
      dispose: dispose,
      get size() {
        return disposers.length;
      },
      get disposed() {
        return disposed;
      },
    };
  }

  const lifecycle = (MR.lifecycle = MR.lifecycle || {});
  lifecycle.createScope = createScope;
})(window);
