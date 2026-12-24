/**
 * ui/stations.js — списки станций, поиск, фильтры, избранное.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;

  const REASONS = {
    timeout: "таймаут",
    "media-error": "поток не открылся",
    offline: "нет сети",
    "invalid-url": "некорректный адрес",
    "no-url": "нет адреса",
  };

  /** B02: предел удержания строк без перерисовки, если pointerup потерялся. */
  const PRESS_SAFETY_MS = 10000;

  /**
   * T04: «Карточки» читают навигацию из стора (§11.4), а не из filters.
   * Отображение прежнее: scope проецируется в те же признаки.
   */
  function navState() {
    return store.getNav();
  }

  /** Радиокнопки 1–9 (F15): цифра, назначенная станции, или null. */
  function stationHotkeyDigit(stationId) {
    const hotkeys = store.getStationHotkeys ? store.getStationHotkeys() : {};
    const digits = Object.keys(hotkeys);
    for (let i = 0; i < digits.length; i += 1) {
      if (hotkeys[digits[i]] === stationId) return digits[i];
    }
    return null;
  }

  /** Станция, для которой открыто меню назначения цифры (null — меню закрыто). */
  let hotkeyMenuStationId = null;

  /**
   * Меню «Радиокнопка 1–9»: подсказка-тост для назначения цифры.
   * Открывается командой station:assign-hotkey — из редактора станции
   * (кнопка #station-hotkey в #modal-station, режим правки) и из меню
   * строки «⋯» в «Пульте»; цифры перечислены в подписи — пользователь
   * выбирает конкретную цифру нажатием 1–9 (Esc/повторный вызов —
   * закрыть без изменений).
   */
  function openHotkeyMenu(stationId) {
    const station = store.findStation(stationId);
    if (!station) return;

    hotkeyMenuStationId = stationId;
    const currentDigit = stationHotkeyDigit(stationId);
    const lines = ["Назначьте цифру для «" + station.name + "»: нажмите 1–9."];
    if (currentDigit) {
      lines.push("Сейчас закреплена цифра " + currentDigit + " — Esc снимает её.");
    }
    MR.toast.info(lines.join(" "), { timeout: 6000 });
  }

  /** Закрывает меню назначения цифры (снимая номер, если requested). */
  function closeHotkeyMenu(clearSlot) {
    if (!hotkeyMenuStationId) return;
    const stationId = hotkeyMenuStationId;
    hotkeyMenuStationId = null;
    if (clearSlot) {
      const digit = stationHotkeyDigit(stationId);
      if (digit) store.setStationHotkey(digit, null);
    }
  }

  /**
   * Назначение цифры из UI (F15). store.setStationHotkey возвращает
   * прежнего владельца слота: null — слот был свободен (успех), id —
   * перезапись (успех, тост называет прежнее имя). Ошибка — только
   * реальный отказ (станция не найдена, прежний владелец исчез).
   */
  function assignHotkey(stationId, digit) {
    const station = store.findStation(stationId);
    if (!station || !digit) {
      MR.toast.error("Не удалось назначить цифру " + digit + ".");
      return;
    }

    const previous = store.setStationHotkey(digit, stationId);
    if (previous === null || previous === undefined) {
      // Слот был свободен — назначение прошло успешно.
      MR.toast.success("Цифра " + digit + " закреплена за «" + station.name + "».", { timeout: 3000 });
      return;
    }

    if (previous === station.id) {
      // Станция уже владеет этой цифрой — ничего не изменилось.
      MR.toast.info("Цифра " + digit + " уже закреплена за «" + station.name + "».");
      return;
    }

    const previousStation = store.findStation(previous);
    if (!previousStation) {
      MR.toast.error("Не удалось назначить цифру " + digit + ".");
      return;
    }

    MR.toast.success(
      "Цифра " + digit + " закреплена за «" + station.name + "» (было: «" + previousStation.name + "»).",
      { timeout: 3400 }
    );
  }

  /**
   * Цифра при открытом меню назначения — закрепление станции; без меню —
   * запуск назначенной станции (гейты как у глобальных горячих клавиш).
   * Вызывается из ui/shortcuts.js до общих действий. Меню открывают
   * кнопка ⌗ в редакторе станции и меню строки «⋯» в «Пульте».
   * @returns {boolean} true, если цифра обработана здесь.
   */
  function handleHotkeyDigit(digit) {
    if (!/^[1-9]$/.test(String(digit || ""))) return false;

    // Открытое меню назначения: цифра выбирает слот для выбранной станции.
    if (hotkeyMenuStationId) {
      assignHotkey(hotkeyMenuStationId, String(digit));
      hotkeyMenuStationId = null;
      return true;
    }

    return false;
  }

  /** Esc закрывает меню назначения (снимая закреплённую цифру). */
  function handleHotkeyEscape() {
    if (!hotkeyMenuStationId) return false;
    closeHotkeyMenu(true);
    return true;
  }


  let list = null;
  let favoritesList = null;
  let empty = null;
  let favoritesEmpty = null;
  let countLabel = null;
  let favoritesCountLabel = null;
  let searchInput = null;
  let workingChip = null;
  let recentChip = null;
  let recentClear = null;
  let groupChip = null;
  let groupChipName = null;
  let viewButtons = [];
  let renderQueued = false;
  let healthRenderTimer = null;
  /** Во время перетаскивания DOM под пальцем не перерисовываем. */
  let dragRenderPending = false;
  /**
   * B02: пока кнопка мыши/палец нажаты внутри списка, перерисовку не делаем.
   * Клик — это пара pointerdown → pointerup: если между ними заменить строку,
   * нажатая кнопка исчезает из DOM, и браузер не присылает click вовсе
   * (редактор станции, ★, ссылка и радиокнопка «не срабатывали» во время
   * проверки источников, когда health-события перерисовывали список).
   */
  let pointerPressed = false;
  let pressRenderPending = false;
  let pressSafetyTimer = null;
  let pointerOffs = [];
  /* T12: подписки и ручки перетаскивания, снимаемые при заморозке. */
  let storeOffs = [];
  let reorderOffs = [];
  let active = true;
  let disposed = false;

  /* ------------------------------------------------------------------------
     Сохранение фокуса при перерисовке списка (T1)
     ------------------------------------------------------------------------ */

  /**
   * Можно ли трогать фокус после перерисовки. Если пользователь печатает
   * в поле ввода (поиск и т.п.) или открыто модальное окно — фокус не наш:
   * перерисовка списка не должна перехватывать его.
   */
  function canRestoreFocus() {
    if (MR.modal && MR.modal.hasOpen) return false;
    const active = document.activeElement;
    if (!active || active === document.body || active === list || active === favoritesList) {
      return true;
    }
    if (active.isContentEditable) return false;
    const tag = active.tagName;
    return tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT";
  }

  /**
   * «Отпечаток» фокуса: id станции, команда кнопки и позиция строки в списке.
   * null — фокус не в строке списка (или его вообще нет).
   */
  function focusTokenFor(container) {
    const active = document.activeElement;
    if (!active || !active.getAttribute) return null;
    if (!container || !container.contains(active)) return null;
    const row = active.closest ? active.closest(".station-row") : null;
    if (!row) return null;

    let stationId = row.getAttribute("data-station-id");
    let command = active.getAttribute("data-command");
    let idAttr = "data-station-id";
    let value = stationId;

    // Кнопка внутри строки сама несёт data-station-id; строка может быть
    // найдена и по кнопке (например, ✕ в списке группы).
    if (!stationId && active.getAttribute("data-station-id")) {
      stationId = active.getAttribute("data-station-id");
      idAttr = "data-station-id";
      value = stationId;
    }
    if (!stationId && !command) return null;
    if (!value) {
      // Строка без id не восстанавливается по id — только соседом.
      value = null;
    }

    const rows = container.querySelectorAll(".station-row");
    const index = Array.prototype.indexOf.call(rows, row);

    return {
      id: value,
      command: command,
      idAttr: idAttr,
      rowIndex: index,
      rowSelector: ".station-row",
    };
  }

  /**
   * Возвращает фокус после перестройки списка: ищем элемент с тем же
   * id и командой; если строка исчезла — фокус на соседнюю строку
   * (прежде по индексу, затем первую/последнюю), не на body.
   */
  function restoreFocus(container, token) {
    if (!token || !container) return;
    const rows = container.querySelectorAll(".station-row");
    if (!rows || !rows.length) return;

    if (token.id) {
      const row = Array.prototype.find.call(rows, function (item) {
        return item.getAttribute("data-station-id") === token.id;
      });
      if (row) {
        const target = token.command
          ? row.querySelector('[data-command="' + token.command + '"]')
          : null;
        (target || row.querySelector("button") || row).focus({ preventScroll: true });
        return;
      }
    }

    // Строки больше нет (фильтр «Только рабочие» скрыл её): выбираем соседнюю.
    const total = rows.length;
    let index = token.rowIndex;
    if (typeof index !== "number" || index < 0) index = 0;
    if (index >= total) index = total - 1;

    // Сначала сосед по прежней позиции (после — раньше), затем первый/последний.
    const candidates = [index, index - 1, index + 1, 0, total - 1];
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      if (candidate < 0 || candidate >= total) continue;
      const row = rows[candidate];
      const target = token.command
        ? row.querySelector('[data-command="' + token.command + '"]')
        : null;
      (target || row.querySelector("button") || row).focus({ preventScroll: true });
      return;
    }
  }

  function isDragActive() {
    if (!MR.reorder) return false;
    if (MR.reorder.isBusy) return MR.reorder.isBusy();
    return MR.reorder.isDragging();
  }

  /* ------------------------------------------------------------------------
     B02: клик по кнопке строки не теряется при перерисовке списка
     ------------------------------------------------------------------------ */

  function isPrimaryPointer(event) {
    return !event ||
      ((event.button === undefined || event.button === 0) && event.isPrimary !== false);
  }

  function clearPressSafetyTimer() {
    if (pressSafetyTimer === null) return;
    clearTimeout(pressSafetyTimer);
    pressSafetyTimer = null;
  }

  /** Нажатие началось в списке: держим строки в DOM до отпускания. */
  function onListPointerDown(event) {
    if (!isPrimaryPointer(event)) return;
    pointerPressed = true;
    clearPressSafetyTimer();
    // Страховка: pointerup может не прийти (окно ушло в фон, жест отменён
    // браузером) — рендер не должен остаться отложенным навсегда.
    pressSafetyTimer = setTimeout(function () {
      pressSafetyTimer = null;
      releasePointerPress();
    }, PRESS_SAFETY_MS);
  }

  /** Кнопка отпущена (pointerup/cancel/blur): дорисовываем отложенное. */
  function releasePointerPress() {
    const wasPressed = pointerPressed;
    pointerPressed = false;
    clearPressSafetyTimer();
    if (!wasPressed || !pressRenderPending) return;
    pressRenderPending = false;
    // Не рисуем прямо здесь: click (команда station:edit и т.п.) ещё не
    // обработан, а замена строки до него снова потеряла бы нажатие.
    scheduleRender();
  }

  function attachPointerDeferral() {
    if (pointerOffs.length || !list) return;
    [list, favoritesList].forEach(function (node) {
      if (!node) return;
      pointerOffs.push(dom.on(node, "pointerdown", onListPointerDown, { passive: true }));
    });
    // Отпустить кнопку можно вне списка — ловим на документе.
    pointerOffs.push(dom.on(document, "pointerup", releasePointerPress, { passive: true }));
    pointerOffs.push(dom.on(document, "pointercancel", releasePointerPress, { passive: true }));
    if (global.addEventListener) {
      pointerOffs.push(dom.on(global, "blur", releasePointerPress));
    }
  }

  function detachPointerDeferral() {
    pointerOffs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    pointerOffs = [];
    pointerPressed = false;
    pressRenderPending = false;
    clearPressSafetyTimer();
  }

  function flushDeferredRender() {
    if (!dragRenderPending) return;
    dragRenderPending = false;
    // Рисуем синхронно в том же задании, что и снятие щели: иначе браузер
    // успевает показать кадр со старым порядком (карточки «прыгают» назад).
    renderQueued = false;
    render();
  }

  /**
   * Конец жеста перетаскивания. События стора пришли, пока MR.reorder был
   * занят, поэтому дорисовываем и список станций, и карточки групп
   * (счётчики станций в них).
   */
  function finishDrag() {
    flushDeferredRender();
    if (MR.groupsUI && MR.groupsUI.flushDeferredRender) MR.groupsUI.flushDeferredRender();
  }

  function applyViewMode() {
    const isGrid = store.state.ui.stationView === "grid";
    [list, favoritesList].forEach(function (node) {
      if (!node) return;
      node.classList.toggle("stations-list--grid", isGrid);
    });
    viewButtons.forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.stationView === store.state.ui.stationView));
    });
  }

  function bitrateSummary(station) {
    const values = store.getStationSources(station)
      .map(function (source) { return source.bitrate; })
      .filter(Boolean);
    if (!values.length) return "битрейт не указан";
    const max = Math.max.apply(null, values);
    const unique = Array.from(new Set(values));
    return unique.length > 1 ? "до " + max + " kbps" : max + " kbps";
  }

  function healthInfo(station) {
    const health = store.getHealth(station.id);
    if (!health) {
      if (store.state.healthProgress.running) {
        return { state: "checking", title: "Проверяется…" };
      }
      return { state: "unknown", title: "Ещё не проверялась" };
    }

    const probes = Array.isArray(health.sources) ? health.sources : [];
    if (!probes.length) return { state: "unknown", title: "Нет источников для проверки" };

    const sources = store.getStationSources(station);
    const order = store.getPlaybackOrder(station);
    const bestIndex = order[0];
    const bestProbe = probes[bestIndex];
    const bestBitrate = store.getStationBitrate(station);
    const bestLabel = bestBitrate ? "Источник " + bestBitrate + " kbps" : "Лучший источник";

    if (bestProbe && bestProbe.ok) {
      return { state: "online", title: bestLabel + " отвечает" };
    }

    const workingIndex = order.find(function (index) {
      return probes[index] && probes[index].ok;
    });

    if (workingIndex !== undefined) {
      const workingBitrate = sources[workingIndex] ? sources[workingIndex].bitrate : 0;
      const workingLabel = workingBitrate ? workingBitrate + " kbps" : "резервный";
      return {
        state: "fallback",
        title: (bestBitrate ? bestBitrate + " kbps" : "Лучший источник") +
          " не отвечает, доступен " + workingLabel,
      };
    }

    const reason = bestProbe && bestProbe.reason;
    return {
      state: "offline",
      title: "Источники недоступны" + (reason ? " · " + (REASONS[reason] || reason) : ""),
    };
  }

  function createRow(station) {
    const playback = store.state.playback;
    const isActive = playback.stationId === station.id;
    const isFavorite = store.state.favorites.has(station.id);
    const group = store.getGroupOfStation(station.id);
    const health = healthInfo(station);

    const nameLine = dom.el("span", { class: "station-row__name" },
      dom.el("span", { text: station.name }),
      group ? dom.el("span", { class: "station-row__group", text: group.name }) : null
    );

    const main = dom.el("button", {
      class: "station-row__main",
      type: "button",
      "data-command": "station:play",
      "data-station-id": station.id,
      "aria-label": (isActive ? "Пауза или продолжение: " : "Включить станцию: ") + station.name + ".",
      title: isActive ? "Пауза / продолжить" : "Включить станцию",
    },
      dom.el("span", { class: "station-row__emoji", "aria-hidden": "true" }, station.emoji),
      dom.el("span", { class: "station-row__body" },
        nameLine,
        dom.el("span", { class: "station-row__meta" },
          station.genre + " · " + bitrateSummary(station))
      )
    );


    const healthDot = dom.el("span", {
      class: "health-dot",
      "data-health": health.state,
      role: "img",
      title: health.title,
      "aria-label": health.title,
    });

    const favoriteButton = dom.el("button", {
      class: "icon-btn icon-btn--sm fav-btn",
      type: "button",
      "data-command": "station:favorite",
      "data-station-id": station.id,
      "aria-pressed": String(isFavorite),
      "aria-label": isFavorite ? "Убрать из избранного" : "Добавить в избранное",
      title: isFavorite ? "Убрать из избранного" : "В избранное",
    }, "★");

    const editButton = dom.el("button", {
      class: "icon-btn icon-btn--sm",
      type: "button",
      "data-command": "station:edit",
      "data-station-id": station.id,
      "aria-label": "Редактировать станцию " + station.name,
      title: "Редактировать",
    }, "✎");

    // Ссылка (🔗) и радиокнопка (⌗) перенесены с плашки станции в редактор
    // (js/ui/station-form.js, #modal-station) по требованию владельца:
    // «Ссылка» — кнопка #station-share в подвале формы, радиокнопка 1–9 —
    // кнопка #station-hotkey там же (только в режиме правки существующей
    // станции). В строке списка остаются ★, ✎ и точка здоровья. В «Пульте»
    // эти действия по-прежнему доступны в меню строки «⋯» (pult/menus.js).
    // Меню назначения цифры (openHotkeyMenu/handleHotkeyDigit/
    // handleHotkeyEscape) остаётся здесь: его открывает команда
    // station:assign-hotkey, которую дергает и «Пульт», и редактор станции.

    const row = dom.el("li", {
      class: "station-row" + (isActive ? " is-active" : ""),
      "data-station-id": station.id,
    }, main, dom.el("div", { class: "station-row__actions" },
      healthDot,
      favoriteButton,
      editButton
    ));
    return row;
  }

  function updateEmptyState(container, visible, total, message) {
    if (!container) return;
    const title = container.querySelector(".empty-state__title");
    const text = container.querySelector(".empty-state__text");
    const isEmpty = visible.length === 0;
    container.hidden = !isEmpty;
    if (!isEmpty) return;

    if (total === 0) {
      if (title) title.textContent = "Пока нет станций";
      if (text) text.textContent = "Добавьте свою станцию: понадобится адрес потока и, по желанию, резервные адреса.";
    } else {
      if (title) title.textContent = message.title;
      if (text) text.textContent = message.text;
    }
  }

  function render() {
    if (!list) return;

    const all = store.state.stations;
    const visible = store.getVisibleStations();
    // Порядок избранного — порядок вставки в Set (его меняет перетаскивание).
    const favorites = Array.from(store.state.favorites)
      .map(function (stationId) { return store.findStation(stationId); })
      .filter(Boolean);

    // T1: запоминаем фокус до перестройки DOM (по id станции и команде),
    // чтобы вернуть его после — или перевести на соседнюю строку.
    const restore = canRestoreFocus();
    const mainToken = restore ? focusTokenFor(list) : null;
    const favToken = restore && favoritesList ? focusTokenFor(favoritesList) : null;

    list.innerHTML = "";
    const fragment = document.createDocumentFragment();
    visible.forEach(function (station) { fragment.appendChild(createRow(station)); });
    list.appendChild(fragment);

    if (favoritesList) {
      favoritesList.innerHTML = "";
      const favFragment = document.createDocumentFragment();
      favorites.forEach(function (station) { favFragment.appendChild(createRow(station)); });
      favoritesList.appendChild(favFragment);
    }

    // T1: возвращаем фокус в перестроенный список (фокус в поле ввода
    // или модалке не трогаем — там своя логика).
    if (mainToken) restoreFocus(list, mainToken);
    if (favToken) restoreFocus(favoritesList, favToken);

    let emptyMessage = { title: "Ничего не найдено", text: "Попробуйте изменить запрос или сбросить фильтры." };
    if (store.state.ui.perfMode) {
      emptyMessage = {
        title: "В избранном пусто",
        text: "Минималистичный режим показывает только избранные станции. Выключите его в меню «Вид», чтобы увидеть все.",
      };
    } else if (navState().workingOnly) {
      emptyMessage = {
        title: "Нет рабочих станций",
        text: "Дождитесь окончания проверки или снимите фильтр.",
      };
    } else if (navState().scope === "favorites") {
      emptyMessage = { title: "В избранном пусто", text: "Нажмите ★ у станции — она появится здесь." };
    } else if (navState().groupId) {
      const group = store.getGroup(navState().groupId);
      emptyMessage = {
        title: "В группе пусто",
        text: group ? "Добавьте станции в группу «" + group.name + "»." : "Группа не найдена.",
      };
    } else if (navState().scope === "recent") {
      emptyMessage = store.getRecentStations().length
        ? { title: "Ничего не найдено", text: "Попробуйте изменить запрос или сбросить фильтры." }
        : { title: "Недавних станций пока нет", text: "Включите любую станцию — она появится здесь." };
    }

    updateEmptyState(empty, visible, all.length, emptyMessage);
    updateEmptyState(favoritesEmpty, favorites, all.length, emptyMessage);

    /* BUG[6]: счётчик в тулбаре «Избранных» — переключатель вида там же. */
    if (favoritesCountLabel) {
      favoritesCountLabel.textContent = favorites.length + " " +
        utils.pluralRu(favorites.length, "station");
    }

    // Обновляем набор строк наблюдателя: планировщик health должен знать,
    // какие строки активной панели реально показаны (в т.ч. после смены
    // фильтров, поиска и минималистичного режима).
    observeRows();

    if (countLabel) {
      const current = navState();
      const filtered = current.scope !== "all" || current.workingOnly ||
        current.groupId || current.query || store.state.ui.perfMode;
      const text = filtered
        ? visible.length + " из " + all.length + " " + utils.pluralRu(all.length, "stationGen")
        : all.length + " " + utils.pluralRu(all.length, "station");
      countLabel.textContent = text;
    }

    if (searchInput && document.activeElement !== searchInput &&
        searchInput.value !== navState().query) {
      searchInput.value = navState().query;
    }

    if (workingChip) {
      workingChip.setAttribute("aria-pressed", String(navState().workingOnly));
    }

    if (recentChip) {
      recentChip.setAttribute("aria-pressed", String(navState().scope === "recent"));
    }

    if (recentClear) {
      recentClear.hidden = !(navState().scope === "recent" && store.state.recent.length > 0);
    }

    if (groupChip && groupChipName) {
      const group = store.getGroup(navState().groupId);
      groupChip.hidden = !group;
      if (group) groupChipName.textContent = group.name;
    }

    applyViewMode();
  }

  /**
   * Проверка станций присылает событие на каждый источник: без троттлинга
   * список из 200 строк перестраивался бы десятки раз за прогон.
   */
  function scheduleHealthRender() {
    if (healthRenderTimer) return;
    healthRenderTimer = setTimeout(function () {
      healthRenderTimer = null;
      scheduleRender();
    }, 220);
  }

  /* ------------------------------------------------------------------------
     Наблюдение за видимыми строками активной панели (планировщик health)
     ------------------------------------------------------------------------ */

  /**
   * IntersectionObserver сообщает планировщику health, какие строки активной
   * панели реально на экране. Повторная проверка по интервалу выполняется
   * только для видимых строк: ушедшие с экрана снимают ожидающие повторы
   * (возврат на экран не обнуляет срок и не копит повторы).
   */
  let rowObserver = null;
  /** Свежие события наблюдателя между rAF-коалесингом (id -> visible). */
  let rowVisibility = null;
  let rowFlushQueued = false;

  function flushRowVisibility() {
    rowFlushQueued = false;
    const updates = rowVisibility;
    rowVisibility = null;
    if (!updates || !MR.health || !MR.health.noteStationVisible) return;
    updates.forEach(function (visible, stationId) {
      if (visible) MR.health.noteStationVisible(stationId);
      else MR.health.noteStationHidden(stationId);
    });
  }

  function queueRowVisibility() {
    if (rowFlushQueued) return;
    rowFlushQueued = true;
    requestAnimationFrame(function () {
      if (!rowFlushQueued) return;
      flushRowVisibility();
    });
  }

  function ensureRowObserver() {
    if (rowObserver || typeof global.IntersectionObserver !== "function") return rowObserver;
    rowObserver = new IntersectionObserver(function (entries) {
      if (!rowVisibility) rowVisibility = new Map();
      entries.forEach(function (entry) {
        const row = entry.target;
        const stationId = row && row.getAttribute ? row.getAttribute("data-station-id") : "";
        if (!stationId) return;
        rowVisibility.set(stationId, Boolean(entry.isIntersecting));
      });
      queueRowVisibility();
    }, { root: null, rootMargin: "0px", threshold: 0.05 });
    return rowObserver;
  }

  /** Сообщает планировщику health актуальный набор строк активной панели. */
  function syncObservableStations() {
    if (!MR.health || !MR.health.setObservableStations) return;
    if (!active) return;
    // «Карточки» скрыты, пока активен «Пульт»: набором строк владеет он.
    // Арбитраж health всё равно отклонит запись, но лишнюю работу не делаем.
    if (store.state.ui.layout === "console") return;
    const map = new Map();
    [list, favoritesList].forEach(function (container) {
      if (!container) return;
      Array.prototype.forEach.call(container.querySelectorAll(".station-row"), function (row) {
        const stationId = row.getAttribute("data-station-id");
        if (stationId) map.set(stationId, { el: row });
      });
    });
    MR.health.setObservableStations(map, "cards");
  }

  function observeRows() {
    if (!active) return;
    const observer = ensureRowObserver();
    if (!observer) {
      // Без IntersectionObserver вторая очередь просто не наполняется:
      // первичная проверка всех станций работает как раньше.
      if (MR.health && MR.health.setObservableStations) {
        MR.health.setObservableStations(null, "cards");
      }
      return;
    }

    // render() перестраивает список целиком: старые узлы уничтожены,
    // снимаем устаревшие наблюдения, чтобы observer не копил ссылки.
    observer.disconnect();
    syncObservableStations();
    Array.prototype.forEach.call(document.querySelectorAll(".station-row"), function (row) {
      observer.observe(row);
    });
    // Ничего не изменилось — observer сам пришлёт записи для видимых строк.
  }

  function detachRowObserver() {
    if (rowObserver) {
      rowObserver.disconnect();
    }
    rowVisibility = null;
    rowFlushQueued = false;
    if (MR.health && MR.health.setObservableStations) {
      MR.health.setObservableStations(null, "cards");
    }
  }

  function scheduleRender() {
    if (isDragActive()) {
      dragRenderPending = true;
      return;
    }
    // B02: под нажатой кнопкой мыши/пальцем строки не пересоздаём — иначе
    // click не придёт (см. onListPointerDown).
    if (pointerPressed) {
      pressRenderPending = true;
      return;
    }
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(function () {
      // Синхронный flush после drop уже перерисовал список — кадр лишний.
      if (!renderQueued) return;
      renderQueued = false;
      // К этому моменту мог начаться жест — не разрушаем DOM под пальцем.
      if (isDragActive()) {
        dragRenderPending = true;
        return;
      }
      // Или нажатие уже началось после планирования кадра (B02).
      if (pointerPressed) {
        pressRenderPending = true;
        return;
      }
      render();
    });
  }

  /* ------------------------------------------------------------------------
     Перетаскивание станции на карточку группы (перенос между группами)
     ------------------------------------------------------------------------ */

  /**
   * Hit-test, подсветку цели и подавление перестановки порядка делает
   * MR.reorder; здесь только решение «можно ли бросить в эту группу».
   */
  function allowGroupDrop(sourceId, groupId) {
    if (!sourceId || !groupId) return false;
    // В минималистичном режиме (и при скрытых группах) карточек групп нет.
    if (store.state.ui && store.state.ui.perfMode) return false;
    if (!store.findStation(sourceId)) return false;
    return Boolean(store.getGroup(groupId));
  }

  function onGroupDrop(sourceId, groupId) {
    const station = store.findStation(sourceId);
    const group = store.getGroup(groupId);
    if (!station || !group) return false;

    const current = store.getGroupOfStation(sourceId);
    if (current && current.id === group.id) {
      MR.toast.info("Станция уже в этой группе.", { timeout: 2400 });
      return false;
    }

    // Стор сам убирает станцию из прежней группы и добавляет в конец целевой.
    if (!store.assignStationToGroup(sourceId, group.id)) return false;

    // Списки перерисуются по событиям groups/stations (после жеста).
    MR.toast.success(
      "Станция «" + station.name + "» теперь в группе «" + group.name + "».",
      { timeout: 2600 }
    );
    return true;
  }

  function isRecentOnlyView() {
    return navState().scope === "recent" && !store.state.ui.perfMode;
  }

  /** Перетаскивание: станции внутри выбранной группы или избранного. */
  function attachReorder() {
    if (!MR.reorder) return;
    if (reorderOffs.length) return;

    reorderOffs.push(MR.reorder.attach(list, {
      kind: "station",
      allowDrop: function () {
        // В минималистичном режиме список — это избранное (вкладки скрыты):
        // разрешаем перестановку порядка избранного без фильтра группы.
        if (store.state.ui.perfMode) return true;
        return Boolean(navState().groupId) && !isRecentOnlyView();
      },
      allowGroupDrop: allowGroupDrop,
      onGroupDrop: onGroupDrop,
      scrollContainer: list,
      onDragEnd: finishDrag,
      onDrop: function (sourceId, targetId, place) {
        if (isRecentOnlyView()) return false;
        // В минималистичном режиме видимые строки — избранное: порядок
        // живёт в store.moveFavorite и переживает выход из режима и reload.
        if (store.state.ui.perfMode) {
          return store.moveFavorite(sourceId, targetId, place);
        }
        const groupId = navState().groupId;
        if (!groupId) return false;
        return store.moveGroupStation(groupId, sourceId, targetId, place);
      },
      onReject: function () {
        if (isRecentOnlyView()) {
          MR.toast.info(
            "Порядок «Недавних» задаётся временем прослушивания.",
            { timeout: 3600 }
          );
          return;
        }
        // В минималистичном режиме drop разрешён всегда — сюда попасть
        // не должны, но тост про «Все станции» там будет ложным.
        if (store.state.ui.perfMode) return;
        MR.toast.info(
          "Порядок в «Все станции» задаётся группами — перетащите внутри группы или в «Избранных».",
          { timeout: 4200 }
        );
      },
    }));

    if (favoritesList) {
      reorderOffs.push(MR.reorder.attach(favoritesList, {
        kind: "station",
        allowGroupDrop: allowGroupDrop,
        onGroupDrop: onGroupDrop,
        scrollContainer: favoritesList,
        onDragEnd: finishDrag,
        onDrop: function (sourceId, targetId, place) {
          return store.moveFavorite(sourceId, targetId, place);
        },
      }));
    }
  }

  /** T12: снять ручки перетаскивания, полученные от MR.reorder.attach. */
  function detachReorder() {
    reorderOffs.forEach(function (detach) {
      if (typeof detach === "function") detach();
    });
    reorderOffs = [];
  }

  /** T12: подписки активного представления. */
  function subscribeStore() {
    if (storeOffs.length) return;
    storeOffs.push(store.on("stations", scheduleRender));
    storeOffs.push(store.on("favorites", scheduleRender));
    storeOffs.push(store.on("groups", scheduleRender));
    storeOffs.push(store.on("filters", scheduleRender));
    storeOffs.push(store.on("recent", scheduleRender));
    storeOffs.push(store.on("playback", scheduleRender));
    storeOffs.push(store.on("health", scheduleHealthRender));
    storeOffs.push(store.on("ui", function () {
      applyViewMode();
      // Настройки вида могут менять состав списка (например, минималистичный режим).
      scheduleRender();
    }));
  }

  function unsubscribeStore() {
    storeOffs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    storeOffs = [];
  }

  /**
   * T12: заморозка скрытого представления. false — снять подписки,
   * наблюдатель строк и перетаскивание; true — вернуть их и один render().
   * Идемпотентно; после dispose — no-op.
   */
  function setActive(next) {
    const value = Boolean(next);
    if (disposed || value === active) return;
    active = value;

    if (!value) {
      unsubscribeStore();
      detachRowObserver();
      detachReorder();
      detachPointerDeferral();
      if (healthRenderTimer) {
        clearTimeout(healthRenderTimer);
        healthRenderTimer = null;
      }
      renderQueued = false;
      dragRenderPending = false;
      return;
    }

    subscribeStore();
    attachReorder();
    attachPointerDeferral();
    render();
  }

  function init() {
    list = dom.$("#stations-list");
    favoritesList = dom.$("#favorites-list");
    empty = dom.$("#stations-empty");
    favoritesEmpty = dom.$("#favorites-empty");
    countLabel = dom.$("#stations-count");
    favoritesCountLabel = dom.$("#favorites-count");
    searchInput = dom.$("#stations-search");
    workingChip = dom.$("#filter-working");
    recentChip = dom.$("#filter-recent");
    recentClear = dom.$("#filter-recent-clear");
    groupChip = dom.$("#group-filter-chip");
    groupChipName = dom.$("#group-filter-name");
    // BUG[6]: переключатели вида живут в двух тулбарах — «Все станции» и
    // «Избранные» (режим отображения общий). Выбираем по команде, а не по
    // классу: .view-switch__btn есть и у поиска станций (data-search-view),
    // его кнопки синхронизирует ui/station-search.js.
    viewButtons = dom.$$('[data-command="stations:view"]');
    if (!list) return;

    MR.commands.registerMany({
      "station:play": function (payload) {
        const stationId = payload && payload.dataset ? payload.dataset.stationId : "";
        if (!stationId) return;
        const playback = store.state.playback;
        // Текущая станция (играет, на паузе, подключается или зависла) —
        // это переключатель play/pause, как кнопка ▶ в плеере и подпись строки.
        if (playback.stationId === stationId) {
          MR.audio.toggle();
        } else {
          MR.audio.playStation(stationId);
        }
      },
      "station:favorite": function (payload) {
        const stationId = payload && payload.dataset ? payload.dataset.stationId : "";
        if (stationId) store.toggleFavorite(stationId);
      },
      "station:edit": function (payload) {
        const stationId = payload && payload.dataset ? payload.dataset.stationId : "";
        if (stationId) MR.stationForm.open({ mode: "edit", stationId: stationId });
      },
      "station:assign-hotkey": function (payload) {
        const stationId = payload && payload.dataset ? payload.dataset.stationId : "";
        if (stationId) openHotkeyMenu(stationId);
      },
      "filter:working": function () {
        store.setFilters({ workingOnly: !navState().workingOnly });
      },
      "filter:recent": function () {
        store.setFilters({ recentOnly: navState().scope !== "recent" });
      },
      "recent:clear": function () {
        if (!store.state.recent.length) return;
        store.clearRecent();
        MR.toast.success("История недавних станций очищена.");
      },
      "stations:view": function (payload) {
        const view = payload && payload.dataset ? payload.dataset.stationView : "";
        if (view) store.setStationView(view);
      },
    });

    if (searchInput) {
      const applySearch = utils.debounce(function (value) {
        store.setFilters({ query: value });
      }, 150);
      searchInput.addEventListener("input", function (event) {
        applySearch(event.target.value);
      });
    }

    subscribeStore();

    attachReorder();
    attachPointerDeferral();
    render();
  }

  /** Снимает наблюдение строк (вызывается из main.js cleanup). */
  function dispose() {
    disposed = true;
    unsubscribeStore();
    detachRowObserver();
    detachReorder();
    detachPointerDeferral();
  }

  MR.stationsUI = {
    init: init,
    render: render,
    dispose: dispose,
    setActive: setActive,
    /** F15: цифра при открытом меню строки назначает станцию (true — обработано). */
    handleHotkeyDigit: handleHotkeyDigit,
    /** F15: Esc закрывает меню назначения, снимая закреплённую цифру. */
    handleHotkeyEscape: handleHotkeyEscape,
    /** F15: станция с открытым меню назначения цифры (null — меню закрыто). */
    isHotkeyMenuOpen: function () { return Boolean(hotkeyMenuStationId); },
  };
})(window);
