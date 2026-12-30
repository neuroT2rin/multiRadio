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

  /** Радиокнопки 1–9 (F15): Digit1..Digit9 → запуск назначенной станции. */
  const DIGIT_CODES = {};
  for (let digit = 1; digit <= 9; digit += 1) {
    DIGIT_CODES["Digit" + digit] = String(digit);
    DIGIT_CODES["Numpad" + digit] = String(digit);
  }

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
   * Ctrl/Meta/Alt не участвуют (оставляем браузерные сочетания) —
   * палитру открывает чистая физическая клавиша Backquote (Ё в русской
   * раскладке, ` в английской). Shift+Backquote (заглавная Ё / ~) не
   * перехватывается: это «текстовые» варианты клавиши. Гейты
   * isTypingTarget()/isOverlayOpen() применяются в onKeydown.
   */
  function isPaletteKey(event) {
    if (!event) return false;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
    // Физическая клавиша — основной признак (раскладка не важна).
    if (event.code === "Backquote") return true;
    // B17: страховка для сред, где event.code пуст/недоступен (удалённый
    // рабочий стол, экранные клавиатуры, старые движки): та же клавиша
    // узнаётся по символу. Shift/модификаторы уже отсечены выше, Ё с
    // CapsLock (key «Ё» при shiftKey:false) тоже считается этой клавишей.
    return event.key === "`" || event.key === "ё" || event.key === "Ё";
  }

  function matchShortcut(event) {
    if (!event) return null;

    // Палитра: Backquote без модификаторов (Ё часто вводят в текст —
    // поля ввода гейтятся ниже, поэтому палитру не открываем и с Shift).
    if (isPaletteKey(event)) return "palette";

    if (event.ctrlKey || event.metaKey || event.altKey) return null;

    if (event.key === "?") return "help";
    if (event.code === "Slash") return event.shiftKey ? "help" : "search";

    // Радиокнопки 1–9 (F15): только без Shift (Shift+1 — «!» и пр.).
    if (DIGIT_CODES[event.code] && !event.shiftKey) {
      return "station-" + DIGIT_CODES[event.code];
    }

    return CODE_ACTIONS[event.code] || null;
  }

  /**
   * Выход из своей компоновки: Ctrl/⌘+Shift+L по физической клавише KeyL
   * (раскладка не важна). В общей карте клавиш модификаторы не участвуют —
   * это отдельная capture-ветка, см. onExitLayoutKeydown.
   */
  function isExitLayoutKey(event) {
    if (!event) return false;
    if (event.altKey || !event.shiftKey) return false;
    if (!event.ctrlKey && !event.metaKey) return false;
    return event.code === "KeyL";
  }

  /**
   * Действие выхода: только когда активна установленная пользовательская
   * компоновка. Общих названий компоновок здесь нет — всё решает загрузчик.
   */
  function exitCustomLayout() {
    const loader = MR.layoutLoader;
    if (!loader || typeof loader.isCustomActive !== "function" ||
        typeof loader.exitToDefault !== "function") return false;
    if (!loader.isCustomActive()) return false;
    return Boolean(loader.exitToDefault());
  }

  /**
   * Отдельный capture-слушатель: выход срабатывает даже при открытом оверлее,
   * фокусе в поле ввода или собственном keydown-обработчике компоновки.
   * preventDefault/stopPropagation — только при фактическом выходе.
   */
  function onExitLayoutKeydown(event) {
    if (!listening) return;
    if (event.repeat) return;
    if (!isExitLayoutKey(event)) return;
    if (!exitCustomLayout()) return;
    event.preventDefault();
    if (typeof event.stopPropagation === "function") event.stopPropagation();
    if (typeof event.stopImmediatePropagation === "function") {
      event.stopImmediatePropagation();
    }
  }

  function isTypingTarget(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
  }

  /**
   * B17: видим ли узел. Скрытые (в т.ч. оставшиеся от прежней компоновки)
   * оверлеи не должны блокировать глобальные клавиши: после перехода в
   * «Пульт» шапка/меню «Карточек» скрыты CSS, но их классы is-open/
   * is-nav-open могут ещё висеть в DOM. Без проверки видимости такой
   * «фантомный» оверлей навсегда съедал Backquote.
   */
  function isVisible(node) {
    if (!node || node.hidden) return false;
    if (typeof node.getClientRects === "function") {
      return node.getClientRects().length > 0;
    }
    return true;
  }

  function isOverlayOpen() {
    if (MR.modal && MR.modal.hasOpen) return true;
    if (MR.layouts && typeof MR.layouts.route === "function" &&
        MR.layouts.route("isOverlayOpen")) return true;
    const dom = MR.dom;
    if (!dom) return false;

    const header = dom.$("#app-header");
    if (header && header.classList.contains("is-nav-open") && isVisible(header)) return true;
    return isVisible(document.querySelector(".nav-group.is-open"));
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
   * и ставит фокус в поле поиска. В минималистичном режиме поиск скрыт,
   * поэтому показываем подсказку.
   */
  function focusSearch() {
    if (store.isPerfModeActive()) {
      MR.toast.info("В минималистичном режиме поиск отключён.");
      return;
    }

    // T13: поверхность поиска выбирает активный адаптер. «Пульт» фокусирует
    // свой #pult-search, «Карточки» — #stations-search; без layouts ниже
    // остаётся прежний fallback.
    if (MR.layouts && typeof MR.layouts.route === "function" &&
        MR.layouts.route("focusSearch")) return;

    // T04: раздел читаем из навигации стора. «/» — поиск по станциям, поэтому
    // из служебных разделов (эквалайзер/записи) выходим: навигация → «все»,
    // вкладка → stations (setNav сам view не переключает — это делает
    // переход представления). В остальных случаях поведение прежнее: не
    // трогаем выбранную категорию, только скрытую вкладку.
    const nav = store.getNav();
    if (nav.scope === "equalizer" || nav.scope === "recordings") {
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
  }

  /**
   * Радиокнопки 1–9 (F15): цифра запускает назначенную станцию.
   * Если открыто меню назначения (кнопка в строке списка) — цифра
   * закрепляется за этой станцией, станция не запускается.
   * В минималистичном режиме назначенная станция обязана быть в
   * видимом списке (избранное): иначе — тост, звук не включается.
   */
  function runHotkeyDigit(digit) {
    const stationsUI = MR.stationsUI;
    if (stationsUI && typeof stationsUI.handleHotkeyDigit === "function") {
      if (stationsUI.handleHotkeyDigit(digit)) return true;
    }

    const hotkeys = store.getStationHotkeys ? store.getStationHotkeys() : {};
    const stationId = hotkeys[digit];
    if (!stationId) {
      MR.toast.info("Цифра " + digit + " не закреплена ни за одной станцией.");
      return true;
    }

    const station = store.findStation(stationId);
    if (!station) {
      MR.toast.info("Цифра " + digit + " больше не привязана к станции.");
      return true;
    }

    if (store.isPerfModeActive()) {
      // В минималистичном режиме список видимых = избранное: не-★ станцию
      // из пула запускать нельзя (гейт как у next/prev).
      const visible = typeof store.getVisibleStations === "function"
        ? store.getVisibleStations()
        : [];
      const visibleIds = new Set(visible.map(function (item) { return item.id; }));
      if (!visibleIds.has(stationId)) {
        MR.toast.info(
          "Минималистичный режим: «" + station.name + "» не в избранном — цифра " + digit + " не включает её."
        );
        return true;
      }
    }

    MR.audio.playStation(stationId);
    return true;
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
      case "exit-layout":
        return exitCustomLayout();
      default:
        if (action.indexOf("station-") === 0) {
          return runHotkeyDigit(action.slice("station-".length));
        }
        return false;
    }
  }

  function onKeydown(event) {
    if (!listening) return;
    if (event.defaultPrevented) return;

    // Меню назначения радиокнопки (F15) живёт поверх страницы: Esc снимает
    // закреплённую цифру и закрывает меню раньше остальных Esc-обработчиков
    // (модалки, меню, визуализация). Проверка стоит до matchShortcut —
    // Esc сам по себе не имеет действия в карте клавиш.
    if (event.key === "Escape" && !event.repeat &&
        MR.stationsUI &&
        typeof MR.stationsUI.handleHotkeyEscape === "function" &&
        MR.stationsUI.handleHotkeyEscape()) {
      event.preventDefault();
      return;
    }

    // Открытое меню назначения (F15) — единственный случай, когда цифра
    // работает поверх оверлеев: меню запускается из редактора станции
    // (модалка #modal-station), и цифра 1–9 обязана закрепиться за
    // станцией, а не гейтиться isOverlayOpen. Окрытые поля ввода формы
    // не трогаем — там цифры печатают текст.
    if (DIGIT_CODES[event.code] && !event.shiftKey && !event.repeat &&
        !isTypingTarget(event.target) &&
        MR.stationsUI &&
        typeof MR.stationsUI.isHotkeyMenuOpen === "function" &&
        MR.stationsUI.isHotkeyMenuOpen() &&
        typeof MR.stationsUI.handleHotkeyDigit === "function" &&
        MR.stationsUI.handleHotkeyDigit(DIGIT_CODES[event.code])) {
      event.preventDefault();
      return;
    }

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
    // Слушатель выхода — отдельный и в capture-фазе: он не меняет приоритеты
    // bubble-обработчика (Esc/меню) и не входит в общую карту клавиш.
    document.addEventListener("keydown", onExitLayoutKeydown, true);
    listening = true;
  }

  function dispose() {
    if (!listening) return;
    document.removeEventListener("keydown", onKeydown);
    document.removeEventListener("keydown", onExitLayoutKeydown, true);
    listening = false;
  }

  MR.shortcuts = {
    init: init,
    dispose: dispose,
    match: matchShortcut,
    run: runAction,
    isExitLayoutKey: isExitLayoutKey,
    exitCustomLayout: exitCustomLayout,
    isTypingTarget: isTypingTarget,
    openHelp: openHelp,
    focusSearch: focusSearch,
    /** F15: цифра 1–9 запускает назначенную станцию (или назначает при открытом меню). */
    runHotkeyDigit: runHotkeyDigit,
    VOLUME_STEP: VOLUME_STEP,
  };
})(window);
