/**
 * ui/console.js — «Пульт» (U3): альтернативная компоновка всего приложения.
 *
 * Модуль не создаёт второй плеер, второй список станций и не запускает
 * повторный boot: он лишь переключает `html[data-layout]` («cards» /
 * «console») и управляет тем, что есть только в «Пульте»:
 *   • левая библиотека (категории «Все станции / Избранные / Недавние» и
 *     фильтр «группа») использует тот же стор и те же команды;
 *   • строка состояния внизу: статусы сети/плеера переносятся из шапки
 *     (DOM один), к ним добавляются битрейт, счётчик станций и часы;
 *   • меню строки станции: правка, ссылка, перенос в группу, радиокнопка;
 *   • на узком экране библиотека раскрывается поверх списка;
 *   • панель «Источники и сеть» открывается по запросу из строки состояния.
 *
 * Все стили «Пульта» — в css/console.css (селекторы `html[data-layout="console"]`).
 * Состояние компоновки живёт в ui.layout (MR.store.setLayout) и попадает
 * в снимок настроек; старые снимки открывают «Карточки».
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;

  /** Ширина, ниже которой библиотека «Пульта» становится раскрываемой. */
  const MOBILE_BREAKPOINT = 900;

  let offs = [];
  let clockTimer = null;
  let initialized = false;

  // Строка состояния: .status-bar из шапки переносится сюда в «Пульте».
  let statusBar = null;
  let statusSlot = null;
  let statusOriginalParent = null;
  let statusOriginalNext = null;

  // Меню строки станции.
  let rowMenu = null;
  let rowMenuTrigger = null;
  let rowMenuStationId = "";
  let rowMenuPane = "main";
  let rowMenuDocOffs = [];

  // Раскрываемая библиотека и панель «Источники и сеть».
  let libraryOpen = false;
  let infoOpen = false;
  let backgroundInert = false;

  // Обработчики документа/окна (снимаются в dispose).
  let documentKeydownHandler = null;
  let windowResizeHandler = null;
  let scrimClickOff = null;

  function isConsoleLayout() {
    return Boolean(store.state && store.state.ui && store.state.ui.layout === "console");
  }

  function currentLayout() {
    return isConsoleLayout() ? "console" : "cards";
  }

  function setText(selector, text) {
    const node = dom.$(selector);
    if (node) node.textContent = text == null ? "" : String(text);
  }

  /* ------------------------------------------------------------------------ */
  /* Раскрываемая библиотека (узкий экран)                                     */
  /* ------------------------------------------------------------------------ */

  function isNarrowViewport() {
    return typeof global.innerWidth === "number" &&
      global.innerWidth <= MOBILE_BREAKPOINT;
  }

  function isLibraryOpen() {
    return Boolean(libraryOpen && isConsoleLayout());
  }

  /**
   * Пока раскрытая библиотека перекрывает экран, всё, что под ней, не
   * должно получать фокус с клавиатуры: шапка, таблица и строка состояния
   * становятся inert. Панель библиотеки и тосты остаются доступными.
   */
  function setBackgroundInert(active) {
    if (backgroundInert === Boolean(active)) return;
    backgroundInert = Boolean(active);
    [dom.$("#app-header"), dom.$(".content-main"), dom.$("#console-status")].forEach(function (node) {
      if (node) node.inert = backgroundInert;
    });
  }

  function syncLibraryOpen() {
    const body = document.body;
    if (!body) return;

    const open = isLibraryOpen();
    body.classList.toggle("console-lib-open", open);

    const toggle = dom.$("#console-lib-toggle");
    if (toggle) toggle.setAttribute("aria-expanded", String(open));

    const scrim = dom.$("#console-lib-scrim");
    if (scrim) scrim.hidden = !open;

    setBackgroundInert(open);
  }

  /**
   * Открыть/закрыть библиотеку на узком экране. На широком экране левая
   * панель видна всегда, поэтому «открытое» состояние там бессмысленно.
   */
  function setLibraryOpen(next, options) {
    // На широком экране библиотека — постоянная левая панель: «раскрывать»
    // её нечего, и слой-подложка там не нужен.
    if (!isConsoleLayout() || !isNarrowViewport()) next = false;
    const open = Boolean(next);
    if (libraryOpen === open) {
      syncLibraryOpen();
      return;
    }
    libraryOpen = open;
    syncLibraryOpen();

    const opts = options || {};
    if (open) {
      const close = dom.$("#console-lib-close");
      // Панель переходит из visibility:hidden в видимое; фокус ставим после
      // пересчёта стилей, иначе браузер проигнорирует focus() у ещё скрытой
      // кнопки (на узком экране библиотека — оверлей).
      global.setTimeout(function () {
        if (libraryOpen && isNarrowViewport() && close && typeof close.focus === "function") {
          close.focus();
        }
      }, 0);
      return;
    }

    if (opts.restoreFocus) {
      const toggle = dom.$("#console-lib-toggle");
      if (toggle) toggle.focus();
    }
  }

  function toggleLibrary() {
    if (libraryOpen) {
      setLibraryOpen(false, { restoreFocus: true });
      return;
    }
    setLibraryOpen(true);
  }

  /** Фокусируемые элементы открытой библиотеки — для зацикливания Tab. */
  function getLibraryFocusables() {
    const side = dom.$("#content-side");
    if (!side) return [];
    return Array.prototype.slice.call(
      side.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), ' +
        'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(function (node) {
      return node.getClientRects && node.getClientRects().length > 0;
    });
  }

  function trapLibraryTab(event) {
    const side = dom.$("#content-side");
    const items = getLibraryFocusables();
    if (!side || !items.length) return;

    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || !side.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !side.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  /**
   * Клик по пункту библиотеки сначала сворачивает её, а затем выполняет
   * команду (шина команд слушает document). Так на телефоне выбор категории,
   * группы или «Настроек» сразу показывает результат, а не оставляет
   * оверлей поверх него.
   */
  function onLibraryClick(event) {
    if (!isLibraryOpen() || !isNarrowViewport()) return;
    const button = event.target && event.target.closest
      ? event.target.closest("button[data-command]")
      : null;
    if (!button) return;
    // Кнопка закрытия сама переключает состояние — не открываем её обратно.
    if (button.dataset.command === "console:toggle-library") return;
    // Фокус возвращаем на переключатель библиотеки; если команда откроет
    // модалку, она сама переставит фокус на своё первое поле.
    setLibraryOpen(false, { restoreFocus: true });
  }

  /* ------------------------------------------------------------------------ */
  /* Панель «Источники и сеть»                                                 */
  /* ------------------------------------------------------------------------ */

  function syncInfo() {
    const body = document.body;
    if (!body) return;
    const open = Boolean(infoOpen && isConsoleLayout());
    body.classList.toggle("console-info-open", open);
    const toggle = dom.$("#console-info-toggle");
    if (toggle) toggle.setAttribute("aria-expanded", String(open));
  }

  function setInfoOpen(next) {
    infoOpen = Boolean(next);
    syncInfo();
  }

  function toggleInfo() {
    setInfoOpen(!infoOpen);
  }

  /* ------------------------------------------------------------------------ */
  /* Строка состояния                                                          */
  /* ------------------------------------------------------------------------ */

  function captureStatusBar() {
    if (statusBar) return;
    statusBar = document.querySelector(".status-bar");
    if (!statusBar) return;
    statusOriginalParent = statusBar.parentNode;
    statusOriginalNext = statusBar.nextSibling;
    statusSlot = dom.$("#console-status-slot");
  }

  /**
   * Переносит .status-bar из шапки в строку состояния «Пульта» и обратно.
   * DOM один: сетевой бейдж и статус плеера не дублируются, их обновляет
   * ui/header.js как обычно.
   */
  function relocateStatusBar(consoleMode) {
    captureStatusBar();
    if (!statusBar) return;

    if (consoleMode) {
      if (statusSlot && statusBar.parentNode !== statusSlot) {
        statusSlot.appendChild(statusBar);
      }
      return;
    }

    if (statusBar.parentNode !== statusOriginalParent && statusOriginalParent) {
      if (statusOriginalNext && statusOriginalNext.parentNode === statusOriginalParent) {
        statusOriginalParent.insertBefore(statusBar, statusOriginalNext);
      } else {
        statusOriginalParent.appendChild(statusBar);
      }
    }
  }

  function channelLabel(bitrate) {
    return bitrate ? bitrate + " kbps" : "—";
  }

  function renderStatusCount() {
    const label = dom.$("#console-status-count");
    if (!label) return;

    const state = store.state;
    const total = state.stations.length;
    let visible = total;

    if (state.view === "favorites") {
      visible = state.favorites.size;
    } else if (state.view === "stations" && typeof store.getVisibleStations === "function") {
      visible = store.getVisibleStations().length;
    }

    let text;
    if (visible === total) {
      text = total + " " + utils.pluralRu(total, "station");
    } else {
      // После «из» — родительный падеж: «3 из 8 станций».
      text = visible + " из " + total + " " + utils.pluralRu(total, "stationGen");
    }
    label.textContent = text;
  }

  function renderStatusBitrate() {
    const label = dom.$("#console-status-bitrate");
    if (!label) return;

    const playback = store.state.playback || {};
    let bitrate = playback.bitrate;
    if (!bitrate && typeof store.getCurrentStation === "function") {
      const station = store.getCurrentStation();
      if (station && typeof store.getStationBitrate === "function") {
        bitrate = store.getStationBitrate(station);
      }
    }
    label.textContent = channelLabel(bitrate);
  }

  function syncStatus() {
    renderStatusCount();
    renderStatusBitrate();
    renderClock();
  }

  function formatClock(date) {
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return hours + ":" + minutes;
  }

  function renderClock() {
    const clock = dom.$("#console-clock");
    if (clock) clock.textContent = formatClock(new Date());
  }

  function startClock() {
    renderClock();
    if (clockTimer !== null) return;
    // 10 секунд: минута на часах обновляется без заметной задержки.
    clockTimer = global.setInterval(renderClock, 10000);
  }

  function stopClock() {
    if (clockTimer === null) return;
    global.clearInterval(clockTimer);
    clockTimer = null;
  }

  /* ------------------------------------------------------------------------ */
  /* Левая библиотека и полоса потока                                           */
  /* ------------------------------------------------------------------------ */

  function syncLibrary() {
    const state = store.state;
    const filters = state.filters || {};
    let active = "all";

    if (state.view === "equalizer") active = "equalizer";
    else if (state.view === "recordings") active = "recordings";
    else if (state.view === "favorites") active = "favorites";
    else if (filters.favoritesOnly) active = "favorites";
    else if (filters.recentOnly) active = "recent";
    // Выбранная группа — отдельный активный пункт в дереве групп; «Все
    // станции» при этом не подсвечиваем.
    else if (filters.groupId) active = "";

    dom.$$(".console-nav__item[data-console-nav]").forEach(function (item) {
      const isActive = item.dataset.consoleNav === active;
      item.classList.toggle("is-active", isActive);
      if (isActive) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    });

    setText("#console-count-all", state.stations.length);
    setText("#console-count-favorites", state.favorites.size);
    setText("#console-count-recent", state.recent.length);
  }

  function syncStripModes() {
    const mode = store.state.ui.miniMode;
    dom.$$(".console-strip-modes [data-mini-mode]").forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.miniMode === mode));
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Меню строки станции                                                        */
  /* ------------------------------------------------------------------------ */

  function isRowMenuOpen() {
    return Boolean(rowMenu && !rowMenu.hidden);
  }

  function getRowMenuItems() {
    if (!rowMenu) return [];
    return Array.prototype.slice.call(
      rowMenu.querySelectorAll('[role="menuitem"]:not([disabled]), [role="menuitemradio"]:not([disabled])')
    );
  }

  function focusRowMenuItem(index) {
    const items = getRowMenuItems();
    if (!items.length) return;
    const next = ((index % items.length) + items.length) % items.length;
    items[next].focus();
  }

  function hotkeyOfStation(stationId) {
    if (typeof store.getStationHotkeys !== "function") return "";
    const map = store.getStationHotkeys();
    const digits = Object.keys(map);
    for (let i = 0; i < digits.length; i += 1) {
      if (map[digits[i]] === stationId) return digits[i];
    }
    return "";
  }

  function createRowMenuItem(label, icon, options) {
    const opts = options || {};
    const dataset = {};
    if (opts.command) dataset.command = opts.command;
    if (opts.stationId) dataset.stationId = opts.stationId;
    if (opts.groupId !== undefined) dataset.groupId = opts.groupId;
    if (opts.action) dataset.rowAction = opts.action;

    const attrs = {};
    if (opts.role) attrs.role = opts.role;
    if (opts.role === "menuitemradio") attrs["aria-checked"] = String(Boolean(opts.current));

    return dom.el("button", {
      type: "button",
      class: "row-menu__item" + (opts.current ? " is-current" : ""),
      dataset: dataset,
      attrs: attrs,
      title: opts.title || "",
      "data-command": undefined,
      role: opts.role || "menuitem",
    },
      dom.el("span", { class: "row-menu__item-ico", "aria-hidden": "true", text: icon }),
      dom.el("span", { class: "row-menu__item-label", text: label }),
      opts.arrow
        ? dom.el("span", { class: "row-menu__item-arrow", "aria-hidden": "true", text: opts.arrow })
        : null
    );
  }

  function openRowMenu(payload) {
    if (!isConsoleLayout() || !rowMenu) return;

    const source = payload && payload.source ? payload.source : null;
    const dataset = (payload && payload.dataset) || {};
    const stationId = (dataset && dataset.stationId) ||
      (source && source.dataset ? source.dataset.stationId : "") || "";
    const station = store.findStation(stationId);
    if (!station) return;

    if (isRowMenuOpen()) closeRowMenu({ restoreFocus: false });

    rowMenuTrigger = source;
    rowMenuStationId = stationId;
    rowMenuPane = "main";
    renderRowMenu();
    rowMenu.hidden = false;
    if (source) source.setAttribute("aria-expanded", "true");

    positionRowMenu(source);
    attachRowMenuDocumentListeners();
    focusRowMenuItem(0);
  }

  function closeRowMenu(options) {
    if (!rowMenu) return;
    if (!isRowMenuOpen()) {
      detachRowMenuDocumentListeners();
      return;
    }

    const opts = options || {};
    const trigger = rowMenuTrigger;
    const stationId = rowMenuStationId;
    rowMenu.hidden = true;
    detachRowMenuDocumentListeners();

    if (trigger) trigger.setAttribute("aria-expanded", "false");
    rowMenuTrigger = null;
    rowMenuStationId = "";

    if (opts.restoreFocus) {
      let target = trigger;
      if (!target || !document.body || !document.body.contains(target)) {
        target = stationId
          ? document.querySelector('.row-menu-btn[data-station-id="' + stationId + '"]')
          : null;
      }
      if (target && typeof target.focus === "function") target.focus();
    }
  }

  function appendRowMenuTitle(name) {
    rowMenu.appendChild(
      dom.el("div", { class: "row-menu__title", role: "presentation", text: name })
    );
  }

  function appendRowMenuSeparator() {
    rowMenu.appendChild(
      dom.el("div", { class: "row-menu__sep", role: "separator" })
    );
  }

  function renderRowMenu() {
    if (!rowMenu) return;
    const station = store.findStation(rowMenuStationId);
    if (!station) {
      closeRowMenu({ restoreFocus: false });
      return;
    }

    rowMenu.textContent = "";

    if (rowMenuPane === "move") {
      appendRowMenuTitle("Переместить «" + station.name + "»");
      rowMenu.appendChild(
        createRowMenuItem("Назад", "←", { action: "back", title: "К действиям станции" })
      );
      appendRowMenuSeparator();

      const currentGroup = store.getGroupOfStation(rowMenuStationId);
      if (currentGroup) {
        rowMenu.appendChild(
          createRowMenuItem("Без группы", "◦", {
            command: "console:row-move",
            stationId: rowMenuStationId,
            groupId: "",
            title: "Убрать станцию из группы",
          })
        );
      }

      if (store.state.groups.length === 0) {
        rowMenu.appendChild(
          dom.el("p", {
            class: "row-menu__empty",
            role: "presentation",
            text: "Групп пока нет — создайте их в левой панели.",
          })
        );
      } else {
        store.state.groups.forEach(function (group) {
          const isCurrent = Boolean(currentGroup && currentGroup.id === group.id);
          rowMenu.appendChild(
            createRowMenuItem(group.name, isCurrent ? "✓" : "·", {
              command: "console:row-move",
              stationId: rowMenuStationId,
              groupId: group.id,
              role: "menuitemradio",
              current: isCurrent,
              title: isCurrent ? "Станция уже в этой группе" : "Переместить в «" + group.name + "»",
            })
          );
        });
      }
      return;
    }

    appendRowMenuTitle("Действия · " + station.name);
    rowMenu.appendChild(
      createRowMenuItem("Редактировать…", "✎", {
        command: "station:edit",
        stationId: rowMenuStationId,
        title: "Название, жанр, источники",
      })
    );
    rowMenu.appendChild(
      createRowMenuItem("Ссылка…", "🔗", {
        command: "station:share",
        stationId: rowMenuStationId,
        title: "Поделиться станцией",
      })
    );
    const digit = hotkeyOfStation(rowMenuStationId);
    rowMenu.appendChild(
      createRowMenuItem("Радиокнопка " + (digit ? digit : "1–9") + "…", "⌗", {
        command: "station:assign-hotkey",
        stationId: rowMenuStationId,
        title: "Назначить цифру 1–9",
      })
    );
    appendRowMenuSeparator();
    rowMenu.appendChild(
      createRowMenuItem("Переместить в группу…", "⇄", {
        action: "move",
        arrow: "›",
        title: "Перенести станцию в другую группу",
      })
    );
  }

  function positionRowMenu(trigger) {
    if (!rowMenu) return;
    if (!trigger || typeof trigger.getBoundingClientRect !== "function") {
      rowMenu.style.left = "12px";
      rowMenu.style.top = "12px";
      return;
    }

    const margin = 8;
    const rect = trigger.getBoundingClientRect();
    const menuRect = rowMenu.getBoundingClientRect();
    const viewportWidth = global.innerWidth || document.documentElement.clientWidth || 0;
    const viewportHeight = global.innerHeight || document.documentElement.clientHeight || 0;

    let left = rect.right - menuRect.width;
    if (left < margin) left = margin;
    if (viewportWidth && left + menuRect.width > viewportWidth - margin) {
      left = Math.max(margin, viewportWidth - margin - menuRect.width);
    }

    let top = rect.bottom + 2;
    if (viewportHeight && top + menuRect.height > viewportHeight - margin) {
      top = rect.top - menuRect.height - 2;
    }
    if (top < margin) top = margin;

    rowMenu.style.left = Math.round(left) + "px";
    rowMenu.style.top = Math.round(top) + "px";
  }

  function onRowMenuClick(event) {
    if (!rowMenu) return;
    const button = event.target && event.target.closest
      ? event.target.closest("button")
      : null;
    if (!button || !rowMenu.contains(button)) return;

    const action = button.dataset.rowAction || "";
    if (action === "move") {
      event.preventDefault();
      rowMenuPane = "move";
      renderRowMenu();
      positionRowMenu(rowMenuTrigger);
      focusRowMenuItem(0);
      return;
    }
    if (action === "back") {
      event.preventDefault();
      rowMenuPane = "main";
      renderRowMenu();
      positionRowMenu(rowMenuTrigger);
      // «Назад» — первый пункт, но фокус ставим на «Редактировать…»,
      // чтобы не возвращаться на общий заголовок.
      focusRowMenuItem(1);
      return;
    }

    // Команда выполнится общей шиной (слушатель на document сработает
    // после нас). Сворачиваем меню без возврата фокуса: обработчик команды
    // сам откроет модалку/тост.
    if (button.dataset.command) {
      closeRowMenu({ restoreFocus: false });
    }
  }

  function onRowMenuKeydown(event) {
    if (!isRowMenuOpen()) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeRowMenu({ restoreFocus: true });
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp" ||
        event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const items = getRowMenuItems();
      if (!items.length) return;
      const current = items.indexOf(document.activeElement);
      if (event.key === "Home") {
        focusRowMenuItem(0);
      } else if (event.key === "End") {
        focusRowMenuItem(items.length - 1);
      } else if (event.key === "ArrowDown") {
        focusRowMenuItem(current === -1 ? 0 : current + 1);
      } else {
        focusRowMenuItem(current === -1 ? items.length - 1 : current - 1);
      }
      return;
    }

    if (event.key === "Tab") {
      // Меню — не часть последовательности Tab: закрываем и возвращаем
      // фокус на кнопку строки.
      event.preventDefault();
      closeRowMenu({ restoreFocus: true });
    }
  }

  function onDocumentPointerDown(event) {
    if (!isRowMenuOpen()) return;
    const target = event.target;
    if (rowMenu && target && rowMenu.contains(target)) return;
    if (rowMenuTrigger && target && rowMenuTrigger.contains(target)) return;
    closeRowMenu({ restoreFocus: false });
  }

  function onDocumentScroll() {
    if (isRowMenuOpen()) closeRowMenu({ restoreFocus: false });
  }

  function attachRowMenuDocumentListeners() {
    detachRowMenuDocumentListeners();
    rowMenuDocOffs = [
      dom.on(document, "pointerdown", onDocumentPointerDown, true),
      dom.on(document, "scroll", onDocumentScroll, true),
    ];
  }

  function detachRowMenuDocumentListeners() {
    rowMenuDocOffs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    rowMenuDocOffs = [];
  }

  function moveStationToGroup(payload) {
    const dataset = (payload && payload.dataset) || {};
    const stationId = dataset.stationId || rowMenuStationId;
    const groupId = dataset.groupId || null;
    if (!stationId) return;

    const station = store.findStation(stationId);
    if (!station) {
      closeRowMenu({ restoreFocus: false });
      return;
    }

    const current = store.getGroupOfStation(stationId);
    if (current && current.id === groupId) {
      closeRowMenu({ restoreFocus: false });
      MR.toast.info("Станция уже в этой группе.");
      return;
    }

    const result = store.assignStationToGroup(stationId, groupId);
    if (!result) {
      MR.toast.error("Не удалось переместить станцию.");
      return;
    }

    closeRowMenu({ restoreFocus: false });
    if (groupId) {
      const group = store.getGroup(groupId);
      MR.toast.success(
        "«" + station.name + "» перемещена в группу «" + (group ? group.name : groupId) + "»."
      );
    } else {
      MR.toast.success("«" + station.name + "» убрана из группы.");
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Применение компоновки                                                      */
  /* ------------------------------------------------------------------------ */

  function syncUi() {
    syncLibrary();
    syncStripModes();
    syncStatus();
    syncInfo();
    syncLibraryOpen();
  }

  /**
   * Связка двух моделей «Избранных»: в «Карточках» это вкладка (state.view
   * = favorites), в «Пульте» — категория библиотеки (filters.favoritesOnly
   * на вкладке станций). Переключая компоновку, переносим выбранное, чтобы
   * пользователь не потерял контекст. Звук при этом не трогается.
   */
  function bridgeFavorites(consoleMode) {
    if (consoleMode) {
      if (store.state.view === "favorites") {
        store.setView("stations");
        store.setFilters({ favoritesOnly: true, recentOnly: false, groupId: null });
      }
      return;
    }

    if (store.state.filters.favoritesOnly) {
      store.setFilters({ favoritesOnly: false });
      if (store.state.view === "stations") store.setView("favorites");
    }
  }

  function applyLayout() {
    const layout = currentLayout();
    const root = document.documentElement;
    const consoleMode = layout === "console";

    if (root.dataset.layout !== layout) root.dataset.layout = layout;

    // В «Пультах» фоновая визуализация и полноэкранный режим не работают:
    // если пользователь вышел из полного экрана при смене компоновки —
    // возвращаем интерфейс, не прерывая звук.
    if (consoleMode && MR.visualizer && typeof MR.visualizer.isVizMode === "function" &&
        MR.visualizer.isVizMode() && typeof MR.visualizer.setVizMode === "function") {
      MR.visualizer.setVizMode(false);
    }

    relocateStatusBar(consoleMode);
    bridgeFavorites(consoleMode);

    if (consoleMode) {
      startClock();
      if (!store.state.ui.perfMode) syncUi();
    } else {
      stopClock();
      setLibraryOpen(false, { restoreFocus: false });
      setInfoOpen(false);
      closeRowMenu({ restoreFocus: false });
    }

    syncUi();
  }

  /* ------------------------------------------------------------------------ */
  /* События и команды                                                          */
  /* ------------------------------------------------------------------------ */

  function onDocumentKeydown(event) {
    if (event.defaultPrevented) return;

    if (event.key === "Tab" && isLibraryOpen()) {
      trapLibraryTab(event);
      return;
    }

    if (event.key !== "Escape" || event.repeat) return;
    if (MR.modal && MR.modal.hasOpen) return;

    if (isRowMenuOpen()) {
      event.preventDefault();
      event.stopPropagation();
      closeRowMenu({ restoreFocus: true });
      return;
    }
    if (libraryOpen) {
      event.preventDefault();
      event.stopPropagation();
      setLibraryOpen(false, { restoreFocus: true });
      return;
    }
    if (infoOpen && isConsoleLayout()) {
      event.preventDefault();
      event.stopPropagation();
      setInfoOpen(false);
    }
  }

  function onWindowResize() {
    if (!isNarrowViewport()) {
      if (libraryOpen) setLibraryOpen(false, { restoreFocus: false });
      if (isRowMenuOpen()) positionRowMenu(rowMenuTrigger);
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    rowMenu = dom.$("#row-menu");
    if (rowMenu) {
      rowMenu.addEventListener("click", onRowMenuClick);
      rowMenu.addEventListener("keydown", onRowMenuKeydown);
    }

    captureStatusBar();

    MR.commands.registerMany({
      "console:toggle-library": function () { toggleLibrary(); },
      "console:toggle-info": function () { toggleInfo(); },
      "console:show-recent": function () {
        store.setFilters({ favoritesOnly: false, recentOnly: true, groupId: null });
        store.setView("stations");
      },
      "console:row-menu": function (payload) { openRowMenu(payload); },
      "console:row-move": function (payload) { moveStationToGroup(payload); },
    });

    offs.push(store.on("ui", applyLayout));
    offs.push(store.on("stations", syncUi));
    offs.push(store.on("favorites", syncUi));
    offs.push(store.on("recent", syncUi));
    offs.push(store.on("filters", syncUi));
    offs.push(store.on("view", syncUi));
    offs.push(store.on("playback", syncUi));
    offs.push(store.on("groups", syncUi));

    documentKeydownHandler = onDocumentKeydown;
    document.addEventListener("keydown", documentKeydownHandler);

    windowResizeHandler = onWindowResize;
    global.addEventListener("resize", windowResizeHandler);

    const scrim = dom.$("#console-lib-scrim");
    if (scrim) {
      scrimClickOff = dom.on(scrim, "click", function () {
        setLibraryOpen(false, { restoreFocus: true });
      });
    }

    const side = dom.$("#content-side");
    if (side) offs.push(dom.on(side, "click", onLibraryClick));

    // Производительный режим скрывает тяжёлое UI: открытая панель источников
    // не должна остаться «висящей» поверх него.
    offs.push(store.on("ui", function () {
      if (store.state.ui.perfMode && infoOpen) setInfoOpen(false);
    }));

    applyLayout();
  }

  function dispose() {
    if (!initialized) return;
    initialized = false;

    offs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    offs = [];

    stopClock();
    closeRowMenu({ restoreFocus: false });

    if (documentKeydownHandler) {
      document.removeEventListener("keydown", documentKeydownHandler);
      documentKeydownHandler = null;
    }
    if (windowResizeHandler) {
      global.removeEventListener("resize", windowResizeHandler);
      windowResizeHandler = null;
    }
    if (scrimClickOff) {
      if (typeof scrimClickOff === "function") scrimClickOff();
      scrimClickOff = null;
    }
    if (rowMenu) {
      rowMenu.removeEventListener("click", onRowMenuClick);
      rowMenu.removeEventListener("keydown", onRowMenuKeydown);
    }

    document.body.classList.remove("console-lib-open", "console-info-open");
    libraryOpen = false;
    infoOpen = false;
    setBackgroundInert(false);
    relocateStatusBar(false);
  }

  MR.consoleUI = {
    init: init,
    dispose: dispose,
    apply: applyLayout,
    isOverlayOpen: function () { return isRowMenuOpen() || isLibraryOpen(); },
    isRowMenuOpen: isRowMenuOpen,
    isLibraryOpen: isLibraryOpen,
    openRowMenu: openRowMenu,
    closeRowMenu: closeRowMenu,
    toggleInfo: toggleInfo,
  };
})(window);
