/**
 * ui/pult/group-edit.js — редактор группы «Пульта» в плавающей панели (B02/№20/B15).
 *
 * Редактор группы (и редактирование, и СОЗДАНИЕ — open(null)): шапка с полем
 * имени, поиском по станциям и списком ВСЕХ станций коллекции — у каждой
 * строки слева чек-бокс (отмечена = станция состоит в группе), клик по строке
 * переключает чек-бокс (НЕ запускает воспроизведение), внизу — панель
 * управления: «Сохранить» (в создании — «Создать»), «Удалить группу» (у новой
 * группы скрыта). «Отмена» есть только в режиме редактирования (B27): у новой
 * группы панель закрывают Esc/«Назад». Плеер и статус не перекрываются.
 *
 * B27: колонки «Название/Жанр/Битрейт» сортируются кликом по заголовку —
 * порядок и направление те же, что у таблицы «Пульта» (`ui.pult.sort`),
 * поэтому сортировка переживает перерисовку и переоткрытие. Поиск
 * (`#pult-ge-search`) фильтрует список по названию/жанру общим разбором
 * `utils.parseSearchQuery`/`matchSearchQuery` (ё→е) и НЕ меняет отмеченный
 * состав: выбранные станции живут в `selectedIds`, а не только в видимых
 * чек-боксах. Счётчик «Отмечено N станций из M» считается по полному составу.
 * Звёзды и меню строки из выбора состава убраны — здесь они не нужны.
 *
 * Контракт интеграции: buildDom(groupId, { onDone }) строит содержимое;
 * open() — и с groupId, и с null (№20) — открывает редактор в КОНТЕНТНОМ
 * СЛОЕ основной панели: Pult.panels.open({ id: "group-edit", wide, mount })
 * монтирует контент в #pult-panel-layer внутри #pult-main (плеер/статус
 * остаются видимыми и кликабельными, фон не затемняется, шапка слоя даёт
 * «Назад» — №4). Контент переносится через MR.domHost (id "group-edit"),
 * «Назад»/Esc закрывают слой через requestClose с подтверждением при
 * несохранённых правках (№22).
 *
 * B21 (фолбэк-путь): поверх открытой «страницы» (настройки/статистика —
 * Pult.isPageLayerOpen) редактор НЕ должен сбрасывать её scope: он
 * открывается прежней плавающей модалкой #pult-panel-modal поверх страницы,
 * без затемнения таблицы слоя. Слой закрыт — редактор живёт в слое
 * #pult-panel-layer, как «Все станции» и создание группы (замечание
 * владельца: редактор — состояние основной панели, а не отдельное окно).
 *
 * Сохранение состава — store.updateGroup(id, { name, stationIds }) полным
 * списком выбранных id: ручной порядок участников сохраняет стор (§13, D7).
 *
 * «Грязность» (№22): сравниваются имя (с обрезкой пробелов, как чистит
 * стор) и состав как МНОЖЕСТВО — порядок строк в редакторе это общая
 * сортировка таблицы (ui.pult.sort), а не правка. Точка отсчёта
 * фиксируется при открытии (для новой группы — пустое имя + пустой
 * состав), следует за стором, пока редактор совпадает с ним (внешние
 * правки состава не делают форму «грязной»), и сбрасывается успешным
 * «Сохранить»; закрытие хоста (слой/модалка) гасит состояние до вызова
 * onClose — без правок и после сохранения подтверждение выхода не
 * спрашивается. «Сохранить» с пустым именем — валидация стора (ошибка
 * в строке, редактор остаётся открытым).
 *
 * DOM строится только через dom.el/textContent — разметка со строками
 * пользователя не собирается конкатенацией HTML.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const Pult = (MR.pult = MR.pult || {});
  const dom = MR.dom;

  let ctx = null;
  let root = null;
  /** Контейнер редактора, переносимый domHost в слой или модалку. */
  let container = null;
  /** id редактируемой группы; null — режим создания. */
  let editingGroupId = null;
  /** Снимок начального состояния для проверки «грязности». */
  let baseline = null;
  /** true — редактор смонтирован в плавающую панель #pult-panel-modal (фолбэк поверх «страницы»). */
  let modalMode = false;
  /** Реальный узел панели, открытой для этого редактора. */
  let modalNode = null;
  /** Элемент, с которого открыли панель: возвращаем на него фокус. */
  let opener = null;
  /** T01: подписки/слушатели/таймеры режима живут одной областью. */
  let scope = null;
  let openToken = 0;
  /** B27: отмеченные станции — независимо от поиска/фильтра списка. */
  let selectedIds = new Set();
  /** B27: запрос поиска по станциям редактора (не навигация «Пульта»). */
  let searchQuery = "";
  /** B27: ключ последней отрисовки списка (сортировка + колонки). */
  let lastRenderToken = "";

  const SORT_LABELS = { name: "названию", genre: "жанру", bitrate: "битрейту" };

  function noop() {}

  /* ------------------------------------------------------------------------ */
  /* Состояние режима                                                           */
  /* ------------------------------------------------------------------------ */

  function editingGroup() {
    return editingGroupId ? ctx.store.getGroup(editingGroupId) : null;
  }

  function collectInput() {
    if (!root) return { name: "", stationIds: [] };
    const nameField = dom.$("#pult-ge-name", root);
    return {
      name: nameField ? String(nameField.value || "") : "",
      stationIds: selectedStationIds(),
    };
  }

  /**
   * B27: состав — из модели `selectedIds`, а не из видимых чек-боксов:
   * поиск может скрыть строку, но отмеченная станция остаётся в группе.
   * Порядок — как у списка редактора (общая сортировка `ui.pult.sort`), его
   * использует стор для дописывания новых участников (D7).
   */
  function selectedStationIds() {
    if (!ctx) return [];
    return sortStations(ctx.store.state.stations.slice())
      .filter(function (station) { return selectedIds.has(station.id); })
      .map(function (station) { return station.id; });
  }

  /** Переносит состояние видимых чек-боксов в модель (скрытые не трогает). */
  function syncSelectionFromDom() {
    if (!root) return;
    dom.$$("[data-pult-ge-check]", root).forEach(function (input) {
      const id = input.getAttribute("data-pult-ge-check");
      if (!id) return;
      if (input.checked) selectedIds.add(id);
      else selectedIds.delete(id);
    });
  }

  /** Имя группы без лишних пробелов — так его хранит стор (cleanText). */
  function trimName(value) {
    return String(value || "").trim();
  }

  /**
   * Состав отличается от снимка? Сравнение как МНОЖЕСТВО (№22): порядок
   * чек-боксов — это сортировка таблицы, а не правка; updateGroup хранит
   * ручной порядок участников (D7) и дописывает новых в конец.
   */
  function sameIdSet(a, b) {
    if (a === b) return true;
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    const seen = new Set(a);
    if (seen.size !== a.length) return false; // дубликат = уже не множество
    for (let i = 0; i < b.length; i += 1) {
      if (!seen.has(b[i])) return false;
    }
    return true;
  }

  function sameBaseline(input) {
    if (!baseline) return true;
    if (trimName(baseline.name) !== trimName(input.name)) return false;
    return sameIdSet(baseline.stationIds, input.stationIds);
  }

  function isDirty() {
    if (!root) return false;
    return !sameBaseline(collectInput());
  }

  /** Снимок «сохранённого» состояния группы для сравнения при выходе. */
  function baselineFor(group) {
    return {
      name: group ? group.name : "",
      stationIds: group ? group.stationIds.slice() : [],
    };
  }

  /* ------------------------------------------------------------------------ */
  /* Сортировка и данные строк — общий порядок таблицы (ui.pult.sort)           */
  /* ------------------------------------------------------------------------ */

  function sortStations(list) {
    if (ctx.pultTable && typeof ctx.pultTable.sortStations === "function") {
      return ctx.pultTable.sortStations(list);
    }
    return list.slice();
  }

  /** B27: ключ отрисовки — сортировка и видимость колонок редактора. */
  function renderToken() {
    const prefs = ctx.store.state.ui.pult;
    return prefs.sort.key + ":" + prefs.sort.dir +
      ":" + (prefs.columns.genre === false ? "0" : "1") +
      (prefs.columns.bitrate === false ? "0" : "1");
  }

  /** B27: поиск по названию/жанру тем же разбором, что «Все станции». */
  function matchesSearch(station) {
    if (!searchQuery) return true;
    const utils = ctx.utils;
    const terms = utils.parseSearchQuery(searchQuery);
    if (!terms.length) return true;
    return utils.matchSearchQuery([station.name || "", station.genre || ""], terms);
  }

  /** B27: индикатор направления на активной колонке + доступное имя кнопки. */
  function sortTitle(key, active) {
    const dir = ctx.store.state.ui.pult.sort.dir === "desc" ? "по убыванию" : "по возрастанию";
    return "Сортировать по " + SORT_LABELS[key] + (active ? " (сейчас " + dir + ")" : "");
  }

  function sortAria(key) {
    const sort = ctx.store.state.ui.pult.sort;
    if (sort.key !== key) return null;
    return sort.dir === "desc" ? "descending" : "ascending";
  }

  function stationBitrate(station) {
    if (typeof ctx.store.getStationBitrate === "function") {
      return ctx.store.getStationBitrate(station);
    }
    return Math.max.apply(null, [0].concat((station.sources || []).map(function (source) {
      return Number(source.bitrate) || 0;
    })));
  }

  function healthInfo(station) {
    const store = ctx.store;
    const health = typeof store.getHealth === "function" ? store.getHealth(station.id) : null;
    if (!health || !Array.isArray(health.sources)) {
      return { state: "unknown", title: "Станция ещё не проверялась" };
    }
    const probes = health.sources;
    const order = typeof store.getPlaybackOrder === "function"
      ? store.getPlaybackOrder(station)
      : station.sources.map(function (_, index) { return index; });
    const bestIndex = order.length ? order[0] : -1;
    const best = bestIndex >= 0 ? probes[bestIndex] : null;
    const fallbackIndex = order.find(function (index) {
      return probes[index] && probes[index].ok;
    });
    if (best && best.ok) return { state: "online", title: "Основной источник отвечает" };
    if (fallbackIndex !== undefined) {
      return { state: "fallback", title: "Основной источник не отвечает, доступен резервный" };
    }
    return { state: "offline", title: "Источники станции недоступны" };
  }

  /* ------------------------------------------------------------------------ */
  /* Построение DOM                                                             */
  /* ------------------------------------------------------------------------ */

  function visibleColumns() {
    const columns = ctx.store.state.ui.pult.columns;
    return {
      genre: columns.genre !== false,
      bitrate: columns.bitrate !== false,
    };
  }

  /**
   * Строка списка — своя разметка «Пульта» (B08), не таблица «Все станции»:
   * div-grid с тем же набором колонок, но БЕЗ play-индикатора и классов
   * основной таблицы. Слева от названия — чек-бокс состава группы.
   */
  function createRow(station, checked) {
    const columns = visibleColumns();
    const health = healthInfo(station);
    const bitrate = stationBitrate(station);
    const name = station.name || "Без названия";

    const check = dom.el("input", {
      type: "checkbox",
      class: "pult-group-edit__check",
      dataset: { pultGeCheck: station.id },
      attrs: { "aria-label": "«" + name + "» состоит в группе" },
    });
    check.checked = Boolean(checked);

    const row = dom.el("div", {
      class: "pult-group-edit__row" + (checked ? " is-checked" : ""),
      dataset: { stationId: station.id },
      attrs: {
        tabindex: "0",
        role: "option",
        "aria-selected": String(Boolean(checked)),
      },
    },
      dom.el("span", { class: "pult-group-edit__cell pult-group-edit__cell--check" }, check),
      dom.el("span", { class: "pult-group-edit__cell pult-group-edit__cell--name" },
        dom.el("span", { class: "pult-group-edit__namebox" },
          dom.el("span", { class: "pult-group-edit__name", text: name }),
          dom.el("span", {
            class: "pult-group-edit__health",
            dataset: { health: health.state },
            attrs: { title: health.title, "aria-label": health.title, role: "img" },
          })
        )
      )
    );

    if (columns.genre) {
      row.appendChild(dom.el("span", {
        class: "pult-group-edit__cell pult-group-edit__cell--genre",
        text: station.genre || "—",
      }));
    }
    if (columns.bitrate) {
      row.appendChild(dom.el("span", {
        class: "pult-group-edit__cell pult-group-edit__cell--bitrate",
        text: bitrate ? bitrate + " kbps" : "—",
      }));
    }

    return row;
  }

  /** B27: заголовок сортируемой колонки — кнопка с индикатором направления. */
  function createSortCell(key, label) {
    const active = ctx.store.state.ui.pult.sort.key === key;
    const button = dom.el("button", {
      type: "button",
      class: "pult-group-edit__sortbtn" + (active ? " is-active" : ""),
      dataset: { pultGeSort: key },
      attrs: {
        title: sortTitle(key, active),
        "aria-label": "Сортировать по " + SORT_LABELS[key],
      },
    },
      dom.el("span", { class: "pult-group-edit__sortlabel", text: label }),
      dom.el("span", {
        class: "pult-icon pult-group-edit__sortarrow" + (active ? " is-active" : ""),
        "data-pult-icon": "chevronDown",
        attrs: { "aria-hidden": "true" },
      })
    );

    const col = dom.el("span", {
      class: "pult-group-edit__col pult-group-edit__col--" + key,
      attrs: { role: "columnheader" },
    }, button);
    const ariaSort = sortAria(key);
    if (ariaSort) col.setAttribute("aria-sort", ariaSort);
    return col;
  }

  function createHeadRow() {
    const columns = visibleColumns();
    const row = dom.el("div", {
      class: "pult-group-edit__columnhead",
      attrs: { role: "row" },
    });
    row.appendChild(dom.el("span", {
      class: "pult-group-edit__col pult-group-edit__col--check",
      attrs: { "aria-label": "В группе", role: "columnheader" },
    }, dom.el("span", { class: "pult-group-edit__headmark" })));
    row.appendChild(createSortCell("name", "Название"));
    if (columns.genre) {
      row.appendChild(createSortCell("genre", "Жанр"));
    }
    if (columns.bitrate) {
      row.appendChild(createSortCell("bitrate", "Битрейт"));
    }
    return row;
  }

  function buildTable() {
    const store = ctx.store;
    const allStations = sortStations(store.state.stations.slice());
    const stations = allStations.filter(matchesSearch);
    lastRenderToken = renderToken();

    const thead = dom.$("#pult-ge-thead", root);
    const tbody = dom.$("#pult-ge-body", root);
    const empty = dom.$("#pult-ge-empty", root);
    if (!thead || !tbody) return;

    thead.textContent = "";
    thead.appendChild(createHeadRow());
    if (ctx.icons && typeof ctx.icons.apply === "function") ctx.icons.apply(thead);

    tbody.textContent = "";
    if (!stations.length) {
      if (empty) {
        const emptyTitle = dom.$("#pult-ge-empty-title", root);
        const emptyText = dom.$("#pult-ge-empty-text", root);
        if (!allStations.length) {
          if (emptyTitle) emptyTitle.textContent = "Станций пока нет";
          if (emptyText) emptyText.textContent = "Добавьте станции — они появятся в списке.";
        } else {
          if (emptyTitle) emptyTitle.textContent = "Ничего не найдено";
          if (emptyText) emptyText.textContent = "Попробуйте изменить запрос или очистить поиск.";
        }
        empty.hidden = false;
      }
      return;
    }
    if (empty) empty.hidden = true;

    const fragment = document.createDocumentFragment();
    stations.forEach(function (station) {
      fragment.appendChild(createRow(station, selectedIds.has(station.id)));
    });
    tbody.appendChild(fragment);
    if (ctx.icons && typeof ctx.icons.apply === "function") ctx.icons.apply(tbody);
  }

  /**
   * B27: пересборка списка без потери отмеченного состава, введённого имени
   * и фокуса на кнопке сортировки.
   */
  function rebuildPreservingState(options) {
    if (!root) return;
    const opts = options || {};
    const doc = global.document;
    const active = doc && doc.activeElement ? doc.activeElement : null;
    let focusSort = null;
    if (opts.keepSortFocus && active && typeof active.closest === "function") {
      const button = active.closest("[data-pult-ge-sort]");
      if (button) focusSort = button.getAttribute("data-pult-ge-sort");
    }

    syncSelectionFromDom();
    buildTable();
    updateFooterMeta();

    if (focusSort && root) {
      const next = dom.$('[data-pult-ge-sort="' + focusSort + '"]', root);
      if (next && typeof next.focus === "function") {
        try { next.focus({ preventScroll: true }); } catch (error) { next.focus(); }
      }
    }
  }

  function buildHeader() {
    if (!root) return;
    const group = editingGroup();
    const title = dom.$("#pult-ge-title", root);
    const nameField = dom.$("#pult-ge-name", root);
    const hint = dom.$("#pult-ge-hint", root);
    const deleteButton = dom.$("#pult-ge-delete", root);
    const cancelButton = dom.$("#pult-ge-cancel", root);
    const saveButton = dom.$("#pult-ge-save", root);

    if (title) {
      title.textContent = group
        ? "Редактирование группы: " + group.name
        : "Новая группа";
    }
    if (nameField) {
      nameField.value = group ? group.name : "";
      nameField.setAttribute("placeholder", group ? "" : "Название группы");
    }
    if (hint) {
      hint.textContent = group
        ? "Отметьте станции, которые должны входить в группу."
        : "Назовите группу и отметьте станции — они войдут в неё.";
    }
    if (deleteButton) deleteButton.hidden = !group;
    // B27: у новой группы «Отмену» убрали — панель закрывают Esc/крестик/фон.
    if (cancelButton) cancelButton.hidden = !group;
    if (saveButton) saveButton.textContent = group ? "Сохранить" : "Создать";
  }

  function updateFooterMeta() {
    if (!root || !ctx) return;
    const meta = dom.$("#pult-ge-meta", root);
    const total = ctx.store.state.stations.length;
    const selected = selectedIds.size;

    if (meta) {
      // B27: счётчик — по ПОЛНОМУ составу, поиск на него не влияет.
      meta.textContent = "Отмечено " + selected + " " +
        ctx.utils.pluralRu(selected, "station") + " из " + total;
    }
  }

  function clearError() {
    if (!root) return;
    const errorBox = dom.$("#pult-ge-error", root);
    const nameField = dom.$("#pult-ge-name", root);
    if (errorBox) {
      errorBox.hidden = true;
      errorBox.textContent = "";
    }
    if (nameField) nameField.removeAttribute("aria-invalid");
  }

  function showError(errors) {
    const errorBox = dom.$("#pult-ge-error", root);
    const nameField = dom.$("#pult-ge-name", root);
    if (errorBox) {
      errorBox.hidden = false;
      errorBox.textContent = errors.name || errors.general || "Не удалось сохранить группу";
    }
    if (nameField && (errors.name || errors.general)) {
      nameField.setAttribute("aria-invalid", "true");
      try { nameField.focus({ preventScroll: true }); } catch (error) { nameField.focus(); }
    }
  }

  /* ------------------------------------------------------------------------ */
  /* События списка и кнопок                                                    */
  /* ------------------------------------------------------------------------ */

  function toggleStation(stationId) {
    if (!root) return;
    const input = dom.$('[data-pult-ge-check="' + stationId + '"]', root);
    if (!input || input.disabled) return;
    input.checked = !input.checked;
    if (input.checked) selectedIds.add(stationId);
    else selectedIds.delete(stationId);
    syncRowState(input);
    updateFooterMeta();
  }

  function syncRowState(input) {
    if (!input || !input.closest) return;
    const row = input.closest("[data-station-id]");
    if (!row) return;
    row.classList.toggle("is-checked", Boolean(input.checked));
    row.setAttribute("aria-selected", String(Boolean(input.checked)));
  }

  function onListClick(event) {
    if (!event.target || !event.target.closest) return;
    // Кнопки/поля строки и сам чек-бокс работают по-своему.
    if (event.target.closest("button, a, input, select, textarea")) return;

    const row = event.target.closest("[data-station-id]");
    if (row && root.contains(row)) {
      event.preventDefault();
      toggleStation(row.getAttribute("data-station-id"));
    }
  }

  function onListKeydown(event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    if (!event.target || !event.target.closest) return;
    if (event.target.closest("button, a, input, select, textarea")) return;

    const row = event.target.closest("[data-station-id]");
    if (!row || !root.contains(row)) return;
    event.preventDefault();
    toggleStation(row.getAttribute("data-station-id"));
  }

  function onListChange(event) {
    const input = event.target;
    if (!input || !input.getAttribute || !input.getAttribute("data-pult-ge-check")) return;
    const id = input.getAttribute("data-pult-ge-check");
    if (input.checked) selectedIds.add(id);
    else selectedIds.delete(id);
    syncRowState(input);
    updateFooterMeta();
  }

  /* ------------------------------------------------------------------------ */
  /* B27: поиск по станциям                                                     */
  /* ------------------------------------------------------------------------ */

  function updateSearchClear() {
    if (!root) return;
    const clear = dom.$("#pult-ge-search-clear", root);
    if (clear) clear.hidden = !searchQuery;
  }

  function setSearchQuery(value) {
    const next = String(value == null ? "" : value);
    if (next === searchQuery) return;
    searchQuery = next;
    updateSearchClear();
    rebuildPreservingState();
  }

  /** Очистка поиска: список снова полный, отмеченный состав сохраняется. */
  function clearSearchQuery(focusField) {
    searchQuery = "";
    if (root) {
      const field = dom.$("#pult-ge-search", root);
      if (field) field.value = "";
    }
    updateSearchClear();
    rebuildPreservingState();
    if (focusField && root) {
      const field = dom.$("#pult-ge-search", root);
      if (field && typeof field.focus === "function") {
        try { field.focus({ preventScroll: true }); } catch (error) { field.focus(); }
      }
    }
  }

  function handleSave() {
    if (!root) return;
    const input = collectInput();
    const result = editingGroupId
      ? ctx.store.updateGroup(editingGroupId, input)
      : ctx.store.addGroup(input);

    if (!result.ok) {
      showError(result.errors || {});
      return;
    }

    const group = result.group;
    const wasEditing = Boolean(editingGroupId);
    // Сохранение применено: сбрасываем «грязность» ДО закрытия, чтобы
    // подтверждение выхода после «Сохранить» не спрашивалось (№22).
    baseline = baselineFor(group);
    selectedIds = new Set(group.stationIds);
    close();
    MR.toast.success(
      wasEditing
        ? "Группа «" + group.name + "» обновлена."
        : "Группа «" + group.name + "» создана.",
      { timeout: 2800 }
    );
  }

  async function confirmDelete() {
    if (!ctx || !root) return;
    const group = editingGroup();
    if (!group) return;

    const confirmed = await MR.modal.confirm({
      title: "Удалить группу?",
      message: "Группа «" + group.name + "» будет удалена. Сами станции останутся в общем списке.",
      confirmLabel: "Удалить группу",
      cancelLabel: "Оставить",
      danger: true,
    });
    if (!confirmed) return;

    const snapshot = typeof ctx.store.createGroupSnapshot === "function"
      ? ctx.store.createGroupSnapshot(group.id)
      : null;

    if (ctx.store.deleteGroup(group.id)) {
      close();
      if (snapshot && typeof ctx.store.restoreGroup === "function") {
        MR.toast.show("Группа «" + group.name + "» удалена.", {
          type: "success",
          timeout: 9000,
          action: {
            label: "Вернуть",
            onClick: function () {
              const restored = ctx.store.restoreGroup(snapshot);
              if (restored && restored.ok) {
                MR.toast.success("Группа «" + restored.group.name + "» возвращена.");
              } else {
                const errors = (restored && restored.errors) || {};
                MR.toast.error(errors.name || errors.general || "Не удалось вернуть группу.");
              }
            },
          },
        });
      } else {
        MR.toast.success("Группа «" + group.name + "» удалена.");
      }
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Esc (модалка-фолбэк поверх «страницы»)                                     */
  /* ------------------------------------------------------------------------ */

  function onDocumentKeydown(event) {
    if (event.key !== "Escape") return;
    if (event.defaultPrevented) return;
    if (MR.modal && MR.modal.hasOpen && MR.modal.hasOpen()) return;
    if (Pult.menus && Pult.menus.isOpen && Pult.menus.isOpen()) return;
    if (!root) return;
    if (searchQuery) {
      event.preventDefault();
      clearSearchQuery(true);
      return;
    }
    event.preventDefault();
    requestClose("escape").catch(noop);
  }

  /* ------------------------------------------------------------------------ */
  /* Подписки стора                                                             */
  /* ------------------------------------------------------------------------ */

  function bindStoreEvents() {
    const token = openToken;
    scope.store("groups", function () {
      if (token !== openToken || !root) return;
      const group = editingGroup();
      if (editingGroupId && !group) {
        // Редактируемую группу удалили извне — выходим из режима.
        close();
        return;
      }
      if (!isDirty()) {
        // Состав меняли не здесь (например, «Переместить в группу» из
        // меню строки): перечитываем чек-боксы из стора и принимаем его
        // состояние за новую точку отсчёта — внешние правки не делают
        // форму «грязной» (№22).
        selectedIds = new Set(group ? group.stationIds : []);
        buildTable();
        updateFooterMeta();
        baseline = baselineFor(group);
      }
      buildHeader();
      updateFooterMeta();
    });
    ["stations", "health"].forEach(function (name) {
      scope.store(name, function () {
        if (token !== openToken || !root) return;
        syncSelectionFromDom();
        selectedIds.forEach(function (id) {
          if (!ctx.store.findStation(id)) selectedIds.delete(id);
        });
        buildTable();
        updateFooterMeta();
        // Удалённая извне станция исчезает и из группы в сторе — точка
        // отсчёта не должна её помнить, иначе выход спросит подтверждение
        // без реальных правок (№22).
        if (baseline) {
          baseline.stationIds = baseline.stationIds.filter(function (sid) {
            return ctx.store.findStation(sid);
          });
        }
      });
    });
    // B27: сортировка/колонки — общие `ui.pult.*`; пересобираем список только
    // когда ключ отрисовки изменился (смена темы, панелей и т.п. не трогает
    // введённое имя и не сбрасывает фокус).
    scope.store("ui", function () {
      if (token !== openToken || !root) return;
      if (renderToken() === lastRenderToken) return;
      rebuildPreservingState({ keepSortFocus: true });
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Сборка контента                                                            */
  /* ------------------------------------------------------------------------ */

  function buildContent() {
    const columns = visibleColumns();
    const node = dom.el("div", {
      class: "pult-group-edit" +
        (columns.genre ? "" : " pult-group-edit--no-genre") +
        (columns.bitrate ? "" : " pult-group-edit--no-bitrate"),
    });

    const header = dom.el("header", { class: "pult-group-edit__header" },
      dom.el("div", { class: "pult-group-edit__head" },
        dom.el("h2", { class: "pult-group-edit__title", id: "pult-ge-title" }),
        dom.el("span", { class: "pult-group-edit__hint", id: "pult-ge-hint" })
      ),
      dom.el("label", { class: "pult-group-edit__field" },
        dom.el("span", { class: "sr-only", text: "Название группы" }),
        dom.el("input", {
          type: "text",
          class: "pult-group-edit__input",
          id: "pult-ge-name",
          attrs: {
            maxlength: String(MR.config && MR.config.limits ? MR.config.limits.groupNameLength : 40),
            autocomplete: "off",
            spellcheck: "false",
          },
        })
      ),
      // B27: поиск по станциям — как в «Все станции», но фильтрует только
      // список редактора; на отмеченный состав не влияет.
      dom.el("label", { class: "pult-group-edit__search" },
        dom.el("span", {
          class: "pult-icon pult-group-edit__search-icon",
          "data-pult-icon": "search",
          attrs: { "aria-hidden": "true" },
        }),
        dom.el("input", {
          type: "search",
          class: "pult-group-edit__searchinput",
          id: "pult-ge-search",
          attrs: {
            placeholder: "Найти станцию",
            autocomplete: "off",
            spellcheck: "false",
            "aria-label": "Поиск станций",
          },
        }),
        dom.el("button", {
          type: "button",
          class: "pult-group-edit__searchclear",
          id: "pult-ge-search-clear",
          hidden: true,
          attrs: { "aria-label": "Очистить поиск", title: "Очистить поиск" },
        }, dom.el("span", {
          class: "pult-icon",
          "data-pult-icon": "close",
          attrs: { "aria-hidden": "true" },
        }))
      ),
      dom.el("div", {
        class: "pult-group-edit__error",
        id: "pult-ge-error",
        hidden: true,
        attrs: { role: "alert", "aria-live": "polite" },
      })
    );

    const tableWrap = dom.el("div", { class: "pult-group-edit__tablewrap", id: "pult-ge-list" },
      dom.el("div", { id: "pult-ge-thead" }),
      dom.el("div", {
        class: "pult-group-edit__list",
        id: "pult-ge-body",
        attrs: {
          role: "listbox",
          "aria-multiselectable": "true",
          "aria-label": "Станции группы",
        },
      }),
      dom.el("div", { class: "pult-empty pult-group-edit__empty", id: "pult-ge-empty", hidden: true },
        dom.el("span", { class: "pult-empty__icon pult-icon", "data-pult-icon": "library", attrs: { "aria-hidden": "true" } }),
        dom.el("p", { class: "pult-empty__title", id: "pult-ge-empty-title", text: "Станций пока нет" }),
        dom.el("p", { class: "pult-empty__text", id: "pult-ge-empty-text", text: "Добавьте станции — они появятся в списке." })
      )
    );

    const footer = dom.el("footer", { class: "pult-group-edit__footer" },
      dom.el("span", { class: "pult-group-edit__meta", id: "pult-ge-meta", attrs: { "aria-live": "polite" } }),
      dom.el("div", { class: "pult-group-edit__actions" },
        dom.el("button", {
          type: "button",
          class: "pult-btn pult-btn--ghost",
          id: "pult-ge-cancel",
          text: "Отмена",
        }),
        dom.el("button", {
          type: "button",
          class: "pult-btn pult-btn--danger",
          id: "pult-ge-delete",
          text: "Удалить группу",
        }),
        dom.el("button", {
          type: "button",
          class: "pult-btn pult-btn--primary",
          id: "pult-ge-save",
          text: "Сохранить",
        })
      )
    );

    node.appendChild(header);
    node.appendChild(tableWrap);
    node.appendChild(footer);
    return node;
  }

  function bindEvents(node) {
    const nameField = dom.$("#pult-ge-name", node);
    if (nameField) {
      nameField.addEventListener("keydown", function (event) {
        if (event.key === "Enter") {
          event.preventDefault();
          handleSave();
        }
      });
      nameField.addEventListener("input", clearError);
    }

    // B27: поиск фильтрует список, не трогая отмеченный состав.
    const searchField = dom.$("#pult-ge-search", node);
    if (searchField) {
      searchField.addEventListener("input", function () {
        setSearchQuery(searchField.value);
      });
    }
    const searchClear = dom.$("#pult-ge-search-clear", node);
    if (searchClear) {
      searchClear.addEventListener("click", function () {
        clearSearchQuery(true);
      });
    }

    // B27: сортировка — клик по заголовку колонки (общий `ui.pult.sort`).
    const thead = dom.$("#pult-ge-thead", node);
    if (thead) {
      thead.addEventListener("click", function (event) {
        if (!event.target || !event.target.closest) return;
        const button = event.target.closest("[data-pult-ge-sort]");
        if (!button) return;
        const key = button.getAttribute("data-pult-ge-sort");
        if (!key || !ctx.actions || typeof ctx.actions.sortBy !== "function") return;
        ctx.actions.sortBy(key);
      });
    }

    const tbody = dom.$("#pult-ge-body", node);
    if (tbody) {
      tbody.addEventListener("click", onListClick);
      tbody.addEventListener("keydown", onListKeydown);
      tbody.addEventListener("change", onListChange);
    }

    const saveButton = dom.$("#pult-ge-save", node);
    if (saveButton) saveButton.addEventListener("click", handleSave);

    const cancelButton = dom.$("#pult-ge-cancel", node);
    if (cancelButton) {
      cancelButton.addEventListener("click", function () {
        requestClose("cancel").catch(noop);
      });
    }

    const deleteButton = dom.$("#pult-ge-delete", node);
    if (deleteButton) deleteButton.addEventListener("click", function () {
      confirmDelete().catch(noop);
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Публичный API                                                              */
  /* ------------------------------------------------------------------------ */

  /**
   * Строит содержимое редактора группы для панельного слоя (b03):
   * возвращает { root, refresh(), getDirty(), requestClose(reason) }.
   * Панельный слой вставляет root в свой контейнер и зовёт onClose по
   * завершении; сам модуль в его API не обращается.
   */
  function buildDom(groupId, options) {
    if (!ctx) return null;
    const opts = options || {};
    editingGroupId = groupId || null;
    const group = editingGroup();
    // B27: модель состава и поиска — своя у каждого открытия редактора.
    selectedIds = new Set(group ? group.stationIds : []);
    searchQuery = "";
    openToken += 1;
    if (scope) scope.dispose();
    scope = MR.lifecycle.createScope("pult.group-edit");

    const node = buildContent();
    root = node;

    buildHeader();
    buildTable();
    updateFooterMeta();
    bindEvents(node);
    baseline = baselineFor(editingGroup());
    bindStoreEvents();

    return {
      root: node,
      onDone: typeof opts.onDone === "function" ? opts.onDone : null,
      refresh: function () {
        if (!root || root !== node) return;
        syncSelectionFromDom();
        buildTable();
        buildHeader();
        updateFooterMeta();
      },
      getDirty: function () { return root === node ? isDirty() : false; },
      requestClose: function (reason) {
        if (root !== node) return Promise.resolve(true);
        return requestClose(reason);
      },
      getEditingGroupId: function () { return root === node ? editingGroupId : null; },
    };
  }

  /**
   * Выход из режима с подтверждением, если состав менялся.
   * @returns {Promise<boolean>} true — редактор закрыт.
   */
  async function requestClose(reason) {
    if (!root) return true;
    // B27: Esc сначала очищает поиск редактора — слой остаётся открытым.
    if (reason === "escape" && searchQuery) {
      clearSearchQuery(true);
      return false;
    }
    if (isDirty()) {
      const confirmed = await MR.modal.confirm({
        title: "Закрыть редактор группы?",
        message: "Изменения состава группы не сохранены — они будут потеряны.",
        confirmLabel: "Закрыть без сохранения",
        cancelLabel: "Продолжить редактирование",
        danger: true,
      });
      if (!confirmed) return false;
    }
    close();
    return true;
  }

  /**
   * Тихий выход из режима: без вопросов, DOM возвращается на место.
   * @param {string|boolean} [focusBack] true — вернуть фокус на кнопку-источник
   *   после закрытия слоя (по умолчанию — да).
   */
  function close(focusBack) {
    if (!root || !ctx) return;
    const wasModalMode = modalMode;
    openToken += 1;
    if (scope) {
      scope.dispose();
      scope = null;
    }

    // Гасим состояние ДО закрытия хоста: модалка зовёт onClose → requestClose,
    // и уже закрытый редактор не должен ни о чём спрашивать (№22).
    root = null;
    modalMode = false;
    editingGroupId = null;
    baseline = null;
    selectedIds = new Set();
    searchQuery = "";

    if (wasModalMode) {
      if (MR.domHost && MR.domHost.isMounted("group-edit")) {
        MR.domHost.unmount("group-edit");
      }
      if (container) {
        container.hidden = true;
        container.textContent = "";
        container = null;
      }
      resetMenuZ();
      const modal = modalNode || dom.$("#pult-panel-modal", ctx.root);
      modalNode = null;
      if (modal) {
        if (modal.classList && typeof modal.classList.remove === "function") {
          modal.classList.remove("pult-group-edit-modal");
        }
        if (MR.modal && typeof MR.modal.isOpen === "function" && MR.modal.isOpen(modal)) {
          MR.modal.close(modal, { reason: "pult-group-edit" });
        }
      }
      restoreOpener();
      notifyClosed();
      return;
    }

    // Контентный слой: снимаем его через панельный API (onClose слоя сам
    // погасит контейнер/подписки). Возврат фокуса — к кнопке-источнику.
    if (Pult.panels && typeof Pult.panels.isOpen === "function" &&
        Pult.panels.isOpen("group-edit")) {
      const restore = focusBack === undefined ? true : Boolean(focusBack);
      Pult.panels.close(restore);
    }

    notifyClosed();
  }

  function notifyClosed() {
    if (ctx && ctx.actions && typeof ctx.actions.onGroupEditorClose === "function") {
      try { ctx.actions.onGroupEditorClose(); } catch (error) { /* noop */ }
    }
  }

  function notifyOpened() {
    if (ctx && ctx.actions && typeof ctx.actions.onGroupEditorOpen === "function") {
      try { ctx.actions.onGroupEditorOpen(); } catch (error) { /* noop */ }
    }
  }

  /** Возврат фокуса на кнопку/пункт, с которого открыли плавающую панель. */
  function restoreOpener() {
    const target = opener;
    opener = null;
    if (!target || typeof target.focus !== "function") return;
    const doc = global.document;
    if (doc && doc.documentElement && typeof doc.documentElement.contains === "function" &&
        !doc.documentElement.contains(target)) return;
    try { target.focus({ preventScroll: true }); } catch (error) { /* noop */ }
  }

  /** Открыто ли всплывающее меню «Пульта» (ему Esc принадлежит первым). */
  function menuIsOpen() {
    return Boolean(Pult.menus && typeof Pult.menus.isOpen === "function" && Pult.menus.isOpen());
  }

  /**
   * B27: Esc в редакторе. Меню строки закрывается первым; затем Esc очищает
   * поиск (список снова полный), и только следующий закрывает панель.
   */
  function canCloseOnEscape() {
    if (menuIsOpen()) return false;
    if (searchQuery) {
      clearSearchQuery(true);
      return false;
    }
    return true;
  }

  /** Меню строки должно быть над модалкой-фолбэком (z-index модалок 500+). */
  function raiseMenuZ() {
    if (!ctx || !ctx.root) return;
    const menu = dom.$("#pult-menu", ctx.root);
    if (menu) menu.style.zIndex = "620";
  }

  function resetMenuZ() {
    if (!ctx || !ctx.root) return;
    const menu = dom.$("#pult-menu", ctx.root);
    if (menu) menu.style.removeProperty("z-index");
  }

  /**
   * Открывает редактор группы: null — СОЗДАНИЕ (№20), как и редактирование.
   *
   * Основной путь — контентный слой основной панели (замечание владельца к
   * «Пульту»): Pult.panels.open({ id: "group-edit", wide, mount }) строит
   * #pult-panel-layer внутри #pult-main — как «Все станции»/создание группы,
   * без затемнения фона и без перекрытия плеера/статуса; «Назад» в шапке
   * слоя (№4) и Esc закрывают редактор через requestClose (№22).
   *
   * B21 (фолбэк): поверх открытой «страницы» (настройки/статистика —
   * Pult.isPageLayerOpen) редактор открывается прежней плавающей модалкой
   * #pult-panel-modal: она не сбрасывает scope страницы и остаётся над её
   * слоем. Контент в обоих случаях переносится только через MR.domHost.
   */
  function open(groupId) {
    if (!ctx || !ctx.root) return false;
    const group = groupId ? ctx.store.getGroup(groupId) : null;
    if (groupId && !group) {
      MR.toast.error("Группа не найдена — возможно, её уже удалили.");
      return false;
    }

    // B21: «страницы» (settings/stats) — состояние навигации; редактор
    // поверх них открывается модалкой и их scope не сбрасывает.
    const pageLayer = typeof Pult.isPageLayerOpen === "function" && Pult.isPageLayerOpen();
    if (pageLayer) return openInModal(groupId, group);
    return openInLayer(groupId, group);
  }

  /**
   * Основной путь: контентный слой #pult-panel-layer в #pult-main.
   * Возвращает false, если слой недоступен (нет #pult-main/panels) —
   * вызывающий может открыть модалку-фолбэк.
   */
  function openInLayer(groupId, group) {
    if (root) close();
    opener = global.document && global.document.activeElement ? global.document.activeElement : null;

    if (!Pult.panels || typeof Pult.panels.open !== "function" || !MR.domHost) return false;

    // Переключение панелей: закрываем открытый контентный слой (поиск
    // каталогов) и плавающую панель, возвращая их узлы на место.
    if (Pult.panels.isOpen()) Pult.panels.close(false);
    if (typeof Pult.closePanelModal === "function") {
      Pult.closePanelModal();
    } else {
      const modal = dom.$("#pult-panel-modal", ctx.root);
      if (modal && MR.modal && MR.modal.isOpen(modal)) {
        MR.modal.close(modal, { reason: "switch-panel" });
      }
    }

    const built = buildDom(groupId, {});
    if (!built) return false;

    container = dom.el("div", {
      class: "pult-group-edit__container pult-group-edit__container--layer",
    });
    container.appendChild(built.root);

    const opened = Pult.panels.open({
      id: "group-edit",
      title: group ? "Редактирование группы" : "Новая группа",
      subtitle: group
        ? "Отметьте станции — они войдут в группу"
        : "Назовите группу и выберите станции",
      // B08: редактору нужна вся ширина рабочей области (все станции+колонки).
      wide: true,
      mount: function (body) {
        if (!body || !MR.domHost) return;
        MR.domHost.mount({
          id: "group-edit",
          nodeOrFactory: container,
          host: body,
          className: "pult-group-edit__host",
        });
      },
      onClose: function () {
        // Слой снят (навигация/«Назад»/Esc/deactivate): контент и подписки
        // редактора гасим здесь — панельный слой сам чистит #pult-layer-body.
        if (MR.domHost && MR.domHost.isMounted("group-edit")) {
          MR.domHost.unmount("group-edit");
        }
        if (container) {
          container.hidden = true;
          container.textContent = "";
          container = null;
        }
        if (root) close();
      },
    });
    if (!opened) {
      container.textContent = "";
      container = null;
      openToken += 1;
      if (scope) {
        scope.dispose();
        scope = null;
      }
      root = null;
      editingGroupId = null;
      baseline = null;
      return false;
    }

    modalMode = false;
    modalNode = null;
    notifyOpened();

    // Фокус: поле имени — как в прежней плавающей панели; «Назад» в шапке
    // слоя остаётся достижимым Tab'ом (панельный слой не ловит фокус).
    const nameField = dom.$("#pult-ge-name", root);
    if (nameField) {
      scope.timeout(function () {
        if (!root) return;
        try { nameField.focus({ preventScroll: true }); } catch (error) { nameField.focus(); }
        if (typeof nameField.select === "function") nameField.select();
      }, 0);
    }
    return true;
  }

  /**
   * B21-фолбэк: плавающая модалка #pult-panel-modal поверх открытой
   * «страницы» (settings/stats) — их scope и слой остаются под редактором.
   */
  function openInModal(groupId, group) {
    if (root) close();

    const modal = dom.$("#pult-panel-modal", ctx.root);
    if (!modal || !MR.modal) return false;
    const body = dom.$("#pult-panel-body", modal);
    const title = dom.$("#pult-panel-title", modal);
    const subtitle = dom.$("#pult-panel-subtitle", modal);
    const actions = dom.$("#pult-panel-actions", modal);
    if (!body || !MR.domHost) return false;

    // B21: слой «страницы» не закрываем и её узлы не трогаем; только уже
    // открытую общую плавающую панель (эквалайзер/записи/инфо) возвращаем.
    if (typeof Pult.closePanelModal === "function") {
      Pult.closePanelModal();
    } else if (MR.modal.isOpen(modal)) {
      MR.modal.close(modal, { reason: "switch-panel" });
    }

    const built = buildDom(groupId, {});
    if (!built) return false;

    container = dom.el("div", {
      class: "pult-group-edit__container pult-group-edit__container--floating",
    });
    container.appendChild(built.root);
    body.textContent = "";
    if (title) title.textContent = group ? "Редактирование группы" : "Новая группа";
    if (subtitle) subtitle.textContent = group
      ? "Отметьте станции — они войдут в группу"
      : "Назовите группу и выберите станции";
    if (actions) actions.hidden = true;

    const handle = MR.domHost.mount({
      id: "group-edit",
      nodeOrFactory: container,
      host: body,
      className: "pult-group-edit__host",
    });
    if (!handle) {
      openToken += 1;
      if (scope) {
        scope.dispose();
        scope = null;
      }
      root = null;
      editingGroupId = null;
      baseline = null;
      container.textContent = "";
      container = null;
      return false;
    }
    modalMode = true;
    modalNode = modal;
    modal.classList.add("pult-group-edit-modal");
    raiseMenuZ();

    const nameField = dom.$("#pult-ge-name", root);
    const reopen = function () {
      if (!root) return;
      MR.modal.open(modal, {
        initialFocus: dom.$("#pult-ge-name", root) || nameField,
        onClose: handleModalClose,
        canCloseOnEscape: canCloseOnEscape,
      });
    };
    const handleModalClose = function () {
      if (!root) return;
      if (!isDirty()) {
        close();
        return;
      }
      MR.modal.confirm({
        title: "Закрыть редактор группы?",
        message: "Изменения состава группы не сохранены — они будут потеряны.",
        confirmLabel: "Закрыть без сохранения",
        cancelLabel: "Продолжить редактирование",
        danger: true,
      }).then(function (confirmed) {
        if (confirmed) close();
        else reopen();
      });
    };

    MR.modal.open(modal, {
      initialFocus: nameField,
      onClose: handleModalClose,
      canCloseOnEscape: canCloseOnEscape,
    });
    notifyOpened();

    if (nameField) {
      scope.timeout(function () {
        if (!root) return;
        try { nameField.focus({ preventScroll: true }); } catch (error) { nameField.focus(); }
        if (typeof nameField.select === "function") nameField.select();
      }, 0);
    }
    return true;
  }

  function isOpen(groupId) {
    if (!root) return false;
    if (typeof groupId === "string") return editingGroupId === groupId;
    return true;
  }

  function init(context) {
    ctx = context;
  }

  function dispose() {
    close();
    ctx = null;
  }

  Pult.groupEdit = {
    init: init,
    dispose: dispose,
    open: open,
    close: close,
    isOpen: isOpen,
    buildDom: buildDom,
    requestClose: requestClose,
    editingGroupId: function () { return editingGroupId; },
  };
})(window);
