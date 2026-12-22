/**
 * ui/groups.js — создание, редактирование и фильтрация групп станций.
 *
 * Исправляет прежние проблемы:
 *  • создание через prompt() и «тихие» дубликаты;
 *  • рассинхрон station.stationIds и state.stationGroups;
 *  • фильтр группы не переключал вкладку и не отображался в списке.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;

  let container = null;
  let empty = null;
  let modal = null;
  let form = null;
  let nameInput = null;
  let checklist = null;
  let submitButton = null;
  let deleteButton = null;
  let shareButton = null;
  let title = null;
  let subtitle = null;
  let errorBox = null;
  let editingId = null;
  let searchInput = null;
  let query = "";
  /** id группы, у которой раскрыт список станций (не более одной). */
  let expandedGroupId = null;
  /** Токен отложенного измерения высоты списка групп. */
  let measureToken = 0;
  /** Перерисовка, отложенная на время перетаскивания. */
  let dragRenderPending = false;
  /* T12: подписки и ручка перетаскивания, снимаемые при заморозке. */
  let storeOffs = [];
  let reorderOff = null;
  let active = true;

  /* ------------------------------------------------------------------------
     Сохранение фокуса при перерисовке списка групп (T1)
     ------------------------------------------------------------------------ */

  /**
   * Можно ли возвращать фокус после перерисовки: пока пользователь печатает
   * в поле ввода (поиск групп, редактор) или открыто модальное окно, фокус
   * не принадлежит списку — не перехватываем его.
   */
  function canRestoreFocus() {
    if (MR.modal && MR.modal.hasOpen) return false;
    const active = document.activeElement;
    if (!active || active === document.body || active === container) return true;
    if (active.isContentEditable) return false;
    const tag = active.tagName;
    return tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT";
  }

  /** «Отпечаток» фокуса: id группы, команда кнопки и позиция карточки. */
  function focusTokenFor() {
    const active = document.activeElement;
    if (!active || !active.getAttribute) return null;
    if (!container || !container.contains(active)) return null;
    const card = active.closest ? active.closest(".group-card") : null;
    if (!card) return null;

    const groupId = card.getAttribute("data-group-id");
    const command = active.getAttribute("data-command");
    if (!groupId && !command) return null;

    const cards = container.querySelectorAll(".group-card");
    const index = Array.prototype.indexOf.call(cards, card);
    return { id: groupId, command: command, rowIndex: index, rowSelector: ".group-card" };
  }

  /**
   * Возвращает фокус после перестройки: тот же id и команда; если карточки
   * больше нет — соседняя (по прежней позиции, затем первый/последний).
   */
  function restoreFocus(token) {
    if (!token || !container) return;
    const cards = container.querySelectorAll(".group-card");
    if (!cards || !cards.length) return;

    if (token.id) {
      const card = Array.prototype.find.call(cards, function (item) {
        return item.getAttribute("data-group-id") === token.id;
      });
      if (card) {
        const target = token.command
          ? card.querySelector('[data-command="' + token.command + '"]')
          : null;
        (target || card.querySelector("button") || card).focus({ preventScroll: true });
        return;
      }
    }

    const total = cards.length;
    let index = token.rowIndex;
    if (typeof index !== "number" || index < 0) index = 0;
    if (index >= total) index = total - 1;

    const candidates = [index, index - 1, index + 1, 0, total - 1];
    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      if (candidate < 0 || candidate >= total) continue;
      const card = cards[candidate];
      const target = token.command
        ? card.querySelector('[data-command="' + token.command + '"]')
        : null;
      (target || card.querySelector("button") || card).focus({ preventScroll: true });
      return;
    }
  }

  /* ------------------------------------------------------------------------
     Модальное окно
     ------------------------------------------------------------------------ */

  function buildChecklist(selectedIds) {
    checklist.innerHTML = "";

    if (store.state.stations.length === 0) {
      checklist.appendChild(dom.el("p", { class: "field__hint", text: "Сначала добавьте хотя бы одну станцию." }));
      return;
    }

    const selected = new Set(selectedIds || []);

    store.state.stations.forEach(function (station) {
      const input = dom.el("input", {
        type: "checkbox",
        value: station.id,
        checked: selected.has(station.id),
      });

      const label = dom.el("label", { class: "check-item" },
        input,
        dom.el("span", { text: station.emoji + " " + station.name })
      );

      checklist.appendChild(label);
    });
  }

  function clearErrors() {
    const nameError = dom.$('[data-error-for="name"]', modal);
    if (nameError) nameError.textContent = "";
    if (nameInput) nameInput.removeAttribute("aria-invalid");
    if (errorBox) {
      errorBox.hidden = true;
      errorBox.textContent = "";
    }
  }

  function showErrors(errors) {
    const nameError = dom.$('[data-error-for="name"]', modal);
    if (nameError) nameError.textContent = errors.name || "";
    if (nameInput) {
      if (errors.name) nameInput.setAttribute("aria-invalid", "true");
      else nameInput.removeAttribute("aria-invalid");
    }

    if (errors.general) {
      errorBox.hidden = false;
      errorBox.textContent = errors.general;
    }

    if (errors.name) nameInput.focus();
  }

  function openEditor(groupId) {
    editingId = groupId || null;
    const group = groupId ? store.getGroup(groupId) : null;

    if (groupId && !group) {
      MR.toast.error("Группа не найдена — возможно, её уже удалили.");
      return;
    }

    title.textContent = group ? "Редактировать группу" : "Создать группу";
    subtitle.textContent = group
      ? "Переименуйте группу или измените состав станций."
      : "Название и станции, которые войдут в группу.";
    nameInput.value = group ? group.name : "";
    submitButton.textContent = group ? "Сохранить" : "Создать";
    deleteButton.hidden = !group;
    if (shareButton) {
      shareButton.hidden = !group;
      if (group) shareButton.dataset.groupId = group.id;
      else delete shareButton.dataset.groupId;
    }

    clearErrors();
    buildChecklist(group ? group.stationIds : []);

    MR.modal.open(modal, { initialFocus: nameInput });
  }

  function closeEditor() {
    editingId = null;
    MR.modal.close(modal);
  }

  function collectInput() {
    const stationIds = dom.$$('input[type="checkbox"]:checked', checklist).map(function (input) {
      return input.value;
    });
    return { name: nameInput.value, stationIds: stationIds };
  }

  function handleSubmit(event) {
    event.preventDefault();

    const input = collectInput();
    const result = editingId
      ? store.updateGroup(editingId, input)
      : store.addGroup(input);

    if (!result.ok) {
      showErrors(result.errors || {});
      return;
    }

    const name = result.group.name;
    const wasEditing = Boolean(editingId);
    closeEditor();

    MR.toast.success(
      wasEditing ? "Группа «" + name + "» обновлена." : "Группа «" + name + "» создана.",
      { timeout: 2800 }
    );
  }

  async function confirmDelete(group) {
    if (!group) return;

    const confirmed = await MR.modal.confirm({
      title: "Удалить группу?",
      message: "Группа «" + group.name + "» будет удалена. Сами станции останутся в общем списке.",
      confirmLabel: "Удалить группу",
      cancelLabel: "Оставить",
      danger: true,
    });

    if (!confirmed) return false;

    const snapshot = typeof store.createGroupSnapshot === "function"
      ? store.createGroupSnapshot(group.id)
      : null;

    if (store.deleteGroup(group.id)) {
      if (snapshot && typeof store.restoreGroup === "function") {
        MR.toast.show("Группа «" + group.name + "» удалена.", {
          type: "success",
          timeout: 9000,
          action: {
            label: "Вернуть",
            onClick: function () {
              const restored = store.restoreGroup(snapshot);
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
      return true;
    }
    return false;
  }

  /* ------------------------------------------------------------------------
     Список групп
     ------------------------------------------------------------------------ */

  function createGroupCard(group) {
    const stations = group.stationIds
      .map(function (stationId) { return store.findStation(stationId); })
      .filter(Boolean);

    const isFiltered = store.getNav().groupId === group.id;

    const filterButton = dom.el("button", {
      class: "icon-btn icon-btn--sm",
      type: "button",
      "data-command": "group:filter",
      "data-group-id": group.id,
      "aria-pressed": String(isFiltered),
      "aria-label": isFiltered ? "Сбросить фильтр группы " + group.name : "Показать станции группы " + group.name,
      title: isFiltered ? "Сбросить фильтр" : "Показать станции",
    }, isFiltered ? "◉" : "◎");

    const actions = dom.el("div", { class: "group-card__actions" },
      filterButton,
      dom.el("button", {
        class: "icon-btn icon-btn--sm",
        type: "button",
        "data-command": "group:edit",
        "data-group-id": group.id,
        "aria-label": "Редактировать группу " + group.name,
        title: "Редактировать",
      }, "✎"),
      dom.el("button", {
        class: "icon-btn icon-btn--sm",
        type: "button",
        "data-command": "group:delete",
        "data-group-id": group.id,
        "aria-label": "Удалить группу " + group.name,
        title: "Удалить",
      }, "🗑")
    );

    const isExpanded = expandedGroupId === group.id;
    const bodyId = "group-body-" + group.id;

    const toggle = dom.el("button", {
      class: "group-card__toggle",
      type: "button",
      "data-command": "group:toggle",
      "data-group-id": group.id,
      "aria-expanded": String(isExpanded),
      "aria-controls": bodyId,
      title: isExpanded ? "Скрыть станции группы" : "Показать станции группы",
    },
      dom.el("span", { class: "group-card__chev", "aria-hidden": "true" }, "▸"),
      dom.el("span", { class: "group-card__name", text: group.name }),
      dom.el("span", {
        class: "group-card__count",
        text: stations.length + " " + utils.pluralRu(stations.length, "station"),
      })
    );

    const head = dom.el("div", { class: "group-card__head" }, toggle, actions);

    let body;
    if (stations.length === 0) {
      body = dom.el("p", {
        class: "group-card__empty",
        id: bodyId,
        hidden: !isExpanded,
        text: "Пока пусто — добавьте станции.",
      });
    } else {
      body = dom.el("div", {
        class: "group-card__stations",
        id: bodyId,
        hidden: !isExpanded,
      },
        stations.map(function (station) {
          return dom.el("span", { class: "group-station" },
            dom.el("span", { text: station.emoji + " " + station.name }),
            dom.el("button", {
              class: "group-station__remove",
              type: "button",
              "data-command": "group:remove-station",
              "data-group-id": group.id,
              "data-station-id": station.id,
              "aria-label": "Убрать «" + station.name + "» из группы",
              title: "Убрать из группы",
            }, "✕")
          );
        })
      );
    }

    return dom.el("article", {
      class: "group-card" + (isFiltered ? " is-filtered" : "") + (isExpanded ? " is-expanded" : ""),
      "data-group-id": group.id,
    }, head, body);
  }

  function setEmptyText(titleText, textText) {
    if (!empty) return;
    const title = empty.querySelector(".empty-state__title");
    const text = empty.querySelector(".empty-state__text");
    if (title) title.textContent = titleText;
    if (text) text.textContent = textText;
  }

  function render() {
    if (!container) return;

    if (expandedGroupId && !store.getGroup(expandedGroupId)) {
      expandedGroupId = null;
    }

    const all = store.state.groups;

    if (searchInput) {
      searchInput.hidden = all.length <= 10;
      if (all.length <= 10 && query) {
        query = "";
        searchInput.value = "";
      }
    }

    // №14 (F13): поиск групп живёт по общим правилам поиска по коллекции —
    // utils.matchSearchQuery с нормализацией ё→е и разбором запроса на
    // слова. Нестрогий матчинг сохранён: каждое слово ищется вхождением
    // (подстрока в середине названия находит группу, как раньше).
    const groups = query
      ? all.filter(function (group) { return utils.matchSearchQuery([group.name], query); })
      : all;

    // T1: запоминаем фокус до перестройки DOM, чтобы вернуть его после —
    // или перевести на соседнюю карточку, если эта исчезла.
    const token = canRestoreFocus() ? focusTokenFor() : null;

    container.innerHTML = "";
    container.style.maxHeight = "";
    container.classList.remove("is-scrollable");

    if (empty) {
      if (all.length === 0) {
        empty.hidden = false;
        setEmptyText(
          "Групп ещё нет",
          "Создайте группу «Для работы», «Вечер» или любую другую — и фильтруйте станции одним кликом."
        );
      } else if (groups.length === 0) {
        empty.hidden = false;
        setEmptyText("Группы не найдены", "Измените поисковый запрос.");
      } else {
        empty.hidden = true;
      }
    }

    if (groups.length === 0) {
      // T1: список опустел — фокус не теряем, переводим его на первый
      // фокусируемый элемент панели (не на body).
      if (token) restoreFocus(token);
      return;
    }

    const fragment = document.createDocumentFragment();
    groups.forEach(function (group) {
      fragment.appendChild(createGroupCard(group));
    });
    container.appendChild(fragment);

    // T1: возвращаем фокус в перестроенный список.
    if (token) restoreFocus(token);

    // Больше пяти групп — показываем пять и включаем прокрутку.
    // Измерение откладываем на кадр: к этому моменту браузер уже посчитал
    // раскладку, и getBoundingClientRect не вызывает принудительный reflow.
    if (groups.length > 5) {
      const token = ++measureToken;
      requestAnimationFrame(function () {
        if (token !== measureToken) return;
        // Панель может быть скрыта (минималистичный режим / мобильный drawer):
        // тогда размеры нулевые и max-height ставить нельзя.
        if (!container.getClientRects().length) return;
        const cards = container.querySelectorAll(".group-card");
        if (cards.length <= 5) return;
        const listRect = container.getBoundingClientRect();
        const fifthRect = cards[4].getBoundingClientRect();
        const next = Math.ceil(fifthRect.bottom - listRect.top);
        if (next > 0) {
          container.style.maxHeight = next + "px";
          container.classList.add("is-scrollable");
        }
      });
    }
  }

  /* ------------------------------------------------------------------------
     Команды
     ------------------------------------------------------------------------ */

  function toggleGroupFilter(groupId) {
    if (!store.getGroup(groupId)) {
      MR.toast.error("Группа не найдена.");
      return;
    }

    // T04: навигация — единая модель в сторе; «Карточки» больше не пишут
    // filters напрямую (§11.4).
    if (store.getNav().groupId === groupId && store.getNav().scope === "group") {
      store.setNav({ scope: "all", groupId: null });
      return;
    }

    // Фильтр имеет смысл только на вкладке станций: setNav снимает
    // favoritesOnly/recentOnly сам (scope="group"); саму вкладку «Карточек»
    // переключаем как раньше.
    store.setView("stations");
    store.setNav({ scope: "group", groupId: groupId });
  }

  /** Пока идёт перетаскивание, не перерисовываем список под указателем. */
  function requestRender() {
    if (MR.reorder && MR.reorder.isBusy && MR.reorder.isBusy()) {
      dragRenderPending = true;
      return;
    }
    render();
  }

  function flushDeferredRender() {
    if (!dragRenderPending) return;
    dragRenderPending = false;
    render();
  }

  /**
   * B02: в «Пульте» редактор группы открывается в основной панели
   * (MR.pult.groupEdit), а не в модалке «Карточек». Проверка — через
   * публичный активатор представления, не по полю состояния.
   */
  function openGroupEditor(groupId) {
    if (MR.pultUI && typeof MR.pultUI.isActive === "function" && MR.pultUI.isActive() &&
        MR.pult && MR.pult.groupEdit) {
      MR.pult.groupEdit.open(groupId);
      return;
    }
    openEditor(groupId);
  }

  function init() {
    container = dom.$("#groups-list");
    empty = dom.$("#groups-empty");
    modal = dom.$("#modal-group");
    form = dom.$("#group-form");
    nameInput = dom.$("#gr-name");
    checklist = dom.$("#group-station-options");
    submitButton = dom.$("#group-submit");
    deleteButton = dom.$("#group-delete");
    shareButton = dom.$("#group-share");
    title = dom.$("#group-modal-title");
    subtitle = dom.$("#group-modal-subtitle");
    errorBox = dom.$("#group-form-error");
    searchInput = dom.$("#groups-search");
    if (!container || !modal) return;

    if (searchInput) {
      const applyQuery = utils.debounce(function (value) {
        // №14 (F13): исходный текст запроса храним как есть — нормализация
        // ё→е и разбор на слова делает общий матчер utils.matchSearchQuery.
        query = String(value || "").trim();
        render();
      }, 120);
      searchInput.addEventListener("input", function (event) {
        applyQuery(event.target.value);
      });
    }

    const titleElement = dom.$("#group-modal-title");
    if (titleElement) titleElement.setAttribute("aria-live", "polite");

    MR.commands.registerMany({
      "group:create": function () { openGroupEditor(null); },
      "group:edit": function (payload) {
        const groupId = payload && payload.dataset ? payload.dataset.groupId : "";
        if (groupId) openGroupEditor(groupId);
      },
      "group:delete": function (payload) {
        const groupId = payload && payload.dataset ? payload.dataset.groupId : "";
        const group = store.getGroup(groupId);
        if (group) confirmDelete(group);
      },
      "group:filter": function (payload) {
        const groupId = payload && payload.dataset ? payload.dataset.groupId : "";
        if (groupId) toggleGroupFilter(groupId);
      },
      "group:toggle": function (payload) {
        const groupId = payload && payload.dataset ? payload.dataset.groupId : "";
        if (!groupId || !store.getGroup(groupId)) return;
        // Одновременно раскрыта не более чем одна группа.
        expandedGroupId = expandedGroupId === groupId ? null : groupId;
        render();
      },
      "group:clear-filter": function () {
        store.setNav({ scope: "all", groupId: null });
      },
      "group:remove-station": function (payload) {
        const dataset = (payload && payload.dataset) || {};
        if (!dataset.groupId || !dataset.stationId) return;
        if (store.removeStationFromGroup(dataset.stationId, dataset.groupId)) {
          const station = store.findStation(dataset.stationId);
          MR.toast.info("«" + (station ? station.name : "Станция") + "» убрана из группы.", { timeout: 2400 });
        }
      },
    });

    form.addEventListener("submit", handleSubmit);

    if (deleteButton) {
      deleteButton.addEventListener("click", async function () {
        const group = editingId ? store.getGroup(editingId) : null;
        if (!group) return;
        // Редактор закрываем только после подтверждения: при «Оставить»
        // введённые изменения и контекст группы не теряются.
        const deleted = await confirmDelete(group);
        if (deleted && editingId === group.id) closeEditor();
      });
    }

    subscribeStore();
    attachReorder();

    render();
  }

  function subscribeStore() {
    if (storeOffs.length) return;
    storeOffs.push(store.on("groups", requestRender));
    storeOffs.push(store.on("stations", requestRender));
    storeOffs.push(store.on("filters", requestRender));
  }

  function unsubscribeStore() {
    storeOffs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    storeOffs = [];
  }

  function attachReorder() {
    if (!MR.reorder || !container || reorderOff) return;
    reorderOff = MR.reorder.attach(container, {
      kind: "group",
      scrollContainer: container,
      onDragEnd: flushDeferredRender,
      onDrop: function (sourceId, targetId, place) {
        return store.moveGroup(sourceId, targetId, place);
      },
    });
  }

  function detachReorder() {
    if (typeof reorderOff === "function") reorderOff();
    reorderOff = null;
  }

  /**
   * T12: заморозка скрытого представления. false — снять подписки и
   * перетаскивание; true — вернуть их и один render(). Идемпотентно.
   */
  function setActive(next) {
    const value = Boolean(next);
    if (value === active) return;
    active = value;
    if (!value) {
      unsubscribeStore();
      detachReorder();
      dragRenderPending = false;
      return;
    }
    subscribeStore();
    attachReorder();
    render();
  }

  MR.groupsUI = {
    init: init,
    render: render,
    setActive: setActive,
    openEditor: openEditor,
    // Жест мог начаться в списке станций: тогда onDragEnd вызывает этот flush.
    flushDeferredRender: flushDeferredRender,
  };
})(window);
