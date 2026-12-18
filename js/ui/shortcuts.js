/**
 * ui/shortcuts.js — глобальные горячие клавиши и окно подсказки.
 *
 * Буквенные клавиши определяются по `event.code` (физическая клавиша),
 * поэтому раскладка (русская/английская) не важна. Space, V/М, Esc и
 * стрелки в меню/вкладках обрабатываются профильными модулями — здесь
 * только воспроизведение, звук, избранное, запись, справка и палитра.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const store = MR.store;

  const VOLUME_STEP = 0.05;

  const CODE_ACTIONS = {
    KeyN: "next",
    KeyP: "prev",
    KeyM: "mute",
    KeyS: "stop",
    KeyF: "favorite",
    KeyR: "record",
    Equal: "volume-up",
    NumpadAdd: "volume-up",
    Minus: "volume-down",
    NumpadSubtract: "volume-down",
    F1: "help",
  };

  let listening = false;

  /**
   * Чистая функция: клавиша → действие или null.
   * Ctrl/Meta+Alt не участвуют (оставляем браузерные сочетания);
   * исключение — Ctrl/⌘+K для командной палитры.
   */
  function matchShortcut(event) {
    if (!event) return null;

    if (event.code === "KeyK" && (event.ctrlKey || event.metaKey) &&
        !event.altKey && !event.shiftKey) {
      return "palette";
    }

    if (event.ctrlKey || event.metaKey || event.altKey) return null;

    if (event.key === "?") return "help";
    if (event.code === "Slash") return event.shiftKey ? "help" : "search";

    return CODE_ACTIONS[event.code] || null;
  }

  function isTypingTarget(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
  }

  function isOverlayOpen() {
    if (MR.modal && MR.modal.hasOpen) return true;
    const dom = MR.dom;
    if (!dom) return false;

    const header = dom.$("#app-header");
    if (header && header.classList.contains("is-nav-open")) return true;
    return Boolean(document.querySelector(".nav-group.is-open"));
  }

  function toggleFavorite() {
    const station = store.getCurrentStation();
    if (!station) {
      MR.toast.info("Сначала включите станцию — тогда её можно добавить в избранное.");
      return;
    }
    const added = store.toggleFavorite(station.id);
    MR.toast.success(added
      ? "Станция «" + station.name + "» добавлена в избранное."
      : "Станция «" + station.name + "» убрана из избранного.");
  }

  function openHelp() {
    const dom = MR.dom;
    if (!dom || !dom.$("#modal-shortcuts")) return;
    MR.modal.open("#modal-shortcuts", { initialFocus: "#shortcuts-close" });
  }

  /**
   * «/» — быстрый переход к поиску станций: открывает раздел «Станции»
   * и ставит фокус в поле поиска. В производительном режиме поиск скрыт,
   * поэтому показываем подсказку.
   */
  function focusSearch() {
    if (store.state.ui && store.state.ui.perfMode) {
      MR.toast.info("В производительном режиме поиск отключён.");
      return;
    }

    if (store.state.view !== "stations") store.setView("stations");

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
  }

  function runAction(action) {
    switch (action) {
      case "search":
        focusSearch();
        return true;
      case "next":
        MR.audio.next();
        return true;
      case "prev":
        MR.audio.prev();
        return true;
      case "stop":
        MR.audio.stop();
        return true;
      case "mute":
        store.toggleMute();
        return true;
      case "favorite":
        toggleFavorite();
        return true;
      case "record":
        return MR.commands.run("record:toggle");
      case "volume-up":
        store.setVolume(store.state.volume + VOLUME_STEP);
        return true;
      case "volume-down":
        store.setVolume(store.state.volume - VOLUME_STEP);
        return true;
      case "help":
        openHelp();
        return true;
      case "palette":
        return MR.commands.run("ui:command-palette");
      default:
        return false;
    }
  }

  function onKeydown(event) {
    if (!listening) return;
    if (event.defaultPrevented) return;

    const action = matchShortcut(event);
    if (!action) return;

    // Удержание повторяет только громкость; переключатели срабатывают один раз.
    if (event.repeat && action !== "volume-up" && action !== "volume-down") return;
    if (isTypingTarget(event.target)) return;
    if (isOverlayOpen()) return;

    event.preventDefault();
    runAction(action);
  }

  function init() {
    MR.commands.register("shortcuts:open", openHelp);

    if (listening) return;
    document.addEventListener("keydown", onKeydown);
    listening = true;
  }

  function dispose() {
    if (!listening) return;
    document.removeEventListener("keydown", onKeydown);
    listening = false;
  }

  MR.shortcuts = {
    init: init,
    dispose: dispose,
    match: matchShortcut,
    run: runAction,
    isTypingTarget: isTypingTarget,
    openHelp: openHelp,
    focusSearch: focusSearch,
    VOLUME_STEP: VOLUME_STEP,
  };
})(window);
