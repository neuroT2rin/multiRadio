/**
 * ui/pult/group-edit.js — редактор группы «Пульта» в контентном слое (B02/№20).
 *
 * Редактор группы (и редактирование, и СОЗДАНИЕ — open(null)): шапка с полем
 * имени и списком ВСЕХ станций коллекции — у каждой строки слева чек-бокс
 * (отмечена = станция состоит в группе), клик по строке переключает чек-бокс
 * (НЕ запускает воспроизведение), внизу — панель управления: «Сохранить»
 * (в создании — «Создать»), «Отмена», «Удалить группу» (у новой группы
 * скрыта). Звёзды и меню строки работают как обычно. Плеер снизу не
 * перекрывается.
 *
 * Контракт интеграции с панельным слоем (b03): модуль НЕ завязан на его API.
 * Панельный слой вызывает buildDom(groupId, { onDone }) и вставляет root
 * в свой контейнер; open() — и с groupId, и с null (№20) — использует слой
 * (Pult.panels.open, id "group-edit"): тот же «Назад», та же ширина
 * летающих панелей (.pult-layer__body → var(--pult-layer-width), №13).
 * Слой недоступен — модалка #pult-panel-modal (перенос контейнера), чтобы
 * фича работала и без контроллера представления.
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
  /** Только fallback: контейнер редактора, живущий в #pult-main. */
  let container = null;
  /** Состояние тулбара до входа в режим (поиск скрывается). */
  let savedToolbar = null;
  /** id редактируемой группы; null — режим создания. */
  let editingGroupId = null;
  /** Снимок начального состояния для проверки «грязности». */
  let baseline = null;
  /** true — открыт через панельный слой (b03), false — модалка-фолбэк. */
  let panelMode = false;
  /** T01: подписки/слушатели/таймеры режима живут одной областью. */
  let scope = null;
  let openToken = 0;

  function noop() {}

  /* ------------------------------------------------------------------------ */
  /* Состояние режима                                                           */
  /* ------------------------------------------------------------------------ */

  function editingGroup() {
    return editingGroupId ? ctx.store.getGroup(editingGroupId) : null;
  }

  function collectInput() {
    if (!root) return { name: "", stationIds: [] };
    const inputs = dom.$$("[data-pult-ge-check]", root);
    const stationIds = inputs
      .filter(function (input) { return input.checked; })
      .map(function (input) { return input.getAttribute("data-pult-ge-check"); });
    const nameField = dom.$("#pult-ge-name", root);
    return { name: nameField ? String(nameField.value || "") : "", stationIds: stationIds };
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
    const favorite = ctx.store.state.favorites.has(station.id);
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

    // Звезда и меню строки работают как обычно: клики по ним — свои кнопки,
    // обработчик списка такие клики пропускает (toggle чек-бокса не мешает).
    row.appendChild(dom.el("span", { class: "pult-group-edit__cell pult-group-edit__cell--favorite" },
      dom.el("button", {
        type: "button",
        class: "pult-group-edit__star" + (favorite ? " is-favorite" : ""),
        dataset: { pultFavorite: station.id },
        attrs: {
          "aria-pressed": String(favorite),
          "aria-label": favorite ? "Убрать из избранного" : "Добавить в избранное",
          title: favorite ? "Убрать из избранного" : "В избранное",
        },
      }, dom.el("span", {
        class: "pult-icon",
        "data-pult-icon": favorite ? "starFill" : "star",
        attrs: { "aria-hidden": "true" },
      }))
    ));
    row.appendChild(dom.el("span", { class: "pult-group-edit__cell pult-group-edit__cell--actions" },
      dom.el("button", {
        type: "button",
        class: "pult-group-edit__more",
        dataset: { pultRowMenu: station.id },
        attrs: {
          "aria-haspopup": "menu",
          "aria-expanded": "false",
          "aria-label": "Действия со станцией " + name,
          title: "Действия",
        },
      }, dom.el("span", { class: "pult-icon", "data-pult-icon": "more", attrs: { "aria-hidden": "true" } }))
    ));

    return row;
  }

  function createHeadRow() {
    const columns = visibleColumns();
    const row = dom.el("div", {
      class: "pult-group-edit__columnhead",
      attrs: { "aria-hidden": "true" },
    });
    row.appendChild(dom.el("span", {
      class: "pult-group-edit__col pult-group-edit__col--check",
      attrs: { "aria-label": "В группе" },
    }, dom.el("span", { class: "pult-group-edit__headmark" })));
    row.appendChild(dom.el("span", {
      class: "pult-group-edit__col pult-group-edit__col--name",
      attrs: { "aria-label": "Название" },
    }, dom.el("span", { class: "pult-group-edit__label", text: "Название" })));
    if (columns.genre) {
      row.appendChild(dom.el("span", {
        class: "pult-group-edit__col pult-group-edit__col--genre",
        attrs: { "aria-label": "Жанр" },
      }, dom.el("span", { class: "pult-group-edit__label", text: "Жанр" })));
    }
    if (columns.bitrate) {
      row.appendChild(dom.el("span", {
        class: "pult-group-edit__col pult-group-edit__col--bitrate",
        attrs: { "aria-label": "Битрейт" },
      }, dom.el("span", { class: "pult-group-edit__label", text: "Битрейт" })));
    }
    row.appendChild(dom.el("span", {
      class: "pult-group-edit__col pult-group-edit__col--favorite",
      attrs: { "aria-label": "Избранное" },
    }));
    row.appendChild(dom.el("span", {
      class: "pult-group-edit__col pult-group-edit__col--actions",
    }));
    return row;
  }

  function buildTable() {
    const store = ctx.store;
    const group = editingGroup();
    const selected = new Set(group ? group.stationIds : []);
    const stations = sortStations(store.state.stations.slice());

    const thead = dom.$("#pult-ge-thead", root);
    const tbody = dom.$("#pult-ge-body", root);
    const empty = dom.$("#pult-ge-empty", root);
    if (!thead || !tbody) return;

    thead.textContent = "";
    thead.appendChild(createHeadRow());

    tbody.textContent = "";
    if (!stations.length) {
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;

    const fragment = document.createDocumentFragment();
    stations.forEach(function (station) {
      fragment.appendChild(createRow(station, selected.has(station.id)));
    });
    tbody.appendChild(fragment);
    if (ctx.icons && typeof ctx.icons.apply === "function") ctx.icons.apply(tbody);
  }

  function buildHeader() {
    if (!root) return;
    const group = editingGroup();
    const title = dom.$("#pult-ge-title", root);
    const nameField = dom.$("#pult-ge-name", root);
    const hint = dom.$("#pult-ge-hint", root);
    const deleteButton = dom.$("#pult-ge-delete", root);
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
    if (saveButton) saveButton.textContent = group ? "Сохранить" : "Создать";
  }

  function updateFooterMeta() {
    if (!root || !ctx) return;
    const meta = dom.$("#pult-ge-meta", root);
    const total = ctx.store.state.stations.length;
    const selected = collectInput().stationIds.length;

    if (meta) {
      meta.textContent = editingGroupId
        ? "Отмечено " + selected + " " + ctx.utils.pluralRu(selected, "station") + " из " + total
        : total + " " + ctx.utils.pluralRu(total, "station") + " в коллекции";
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
    // Кнопки строки (★, ⋯) и сам чек-бокс работают по-своему.
    if (event.target.closest("button, a, input, select, textarea")) return;

    const favorite = event.target.closest("[data-pult-favorite]");
    if (favorite && root.contains(favorite)) return;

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
    syncRowState(input);
    updateFooterMeta();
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
  /* Тулбар основного экрана: поиск скрывается в режиме редактирования          */
  /* ------------------------------------------------------------------------ */

  function saveToolbarState() {
    if (savedToolbar || !ctx || !ctx.root) return;
    const main = dom.$("#pult-main", ctx.root);
    if (!main) return;
    const toolbar = main.querySelector(".pult-toolbar");
    if (!toolbar) return;
    const meta = dom.$("#pult-heading-meta", main);
    savedToolbar = {
      toolbar: toolbar,
      hidden: toolbar.hidden,
      meta: meta,
      metaHidden: meta ? meta.hidden : null,
    };
  }

  function applyToolbarHidden(hidden) {
    if (!savedToolbar) return;
    savedToolbar.toolbar.hidden = Boolean(hidden);
    if (savedToolbar.meta) savedToolbar.meta.hidden = Boolean(hidden);
  }

  function restoreToolbar() {
    if (!savedToolbar) return;
    savedToolbar.toolbar.hidden = savedToolbar.hidden;
    if (savedToolbar.meta) savedToolbar.meta.hidden = savedToolbar.metaHidden;
    savedToolbar = null;
  }

  /* ------------------------------------------------------------------------ */
  /* Esc                                                                        */
  /* ------------------------------------------------------------------------ */

  function onDocumentKeydown(event) {
    if (event.key !== "Escape") return;
    if (event.defaultPrevented) return;
    if (MR.modal && MR.modal.hasOpen && MR.modal.hasOpen()) return;
    if (Pult.menus && Pult.menus.isOpen && Pult.menus.isOpen()) return;
    if (!root) return;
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
        buildTable();
        baseline = baselineFor(group);
      }
      buildHeader();
      updateFooterMeta();
    });
    ["stations", "health"].forEach(function (name) {
      scope.store(name, function () {
        if (token !== openToken || !root) return;
        const current = collectInput();
        buildTable();
        dom.$$("[data-pult-ge-check]", root).forEach(function (input) {
          input.checked = current.stationIds.indexOf(input.getAttribute("data-pult-ge-check")) !== -1;
          syncRowState(input);
        });
        // Удалённая извне станция исчезает и из группы в сторе — точка
        // отсчёта не должна её помнить, иначе выход спросит подтверждение
        // без реальных правок (№22).
        if (baseline) {
          baseline.stationIds = baseline.stationIds.filter(function (sid) {
            return ctx.store.findStation(sid);
          });
        }
        updateFooterMeta();
      });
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
        dom.el("p", { class: "pult-empty__title", text: "Станций пока нет" }),
        dom.el("p", { class: "pult-empty__text", text: "Добавьте станции — они появятся в списке." })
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

    // Звёзды и меню строки — как в таблице: через контекст «Пульта».
    node.addEventListener("click", function (event) {
      if (!event.target || !event.target.closest) return;
      const favorite = event.target.closest("[data-pult-favorite]");
      if (favorite && node.contains(favorite)) {
        if (ctx.actions && typeof ctx.actions.toggleFavorite === "function") {
          ctx.actions.toggleFavorite(favorite.getAttribute("data-pult-favorite"));
        }
        return;
      }
      const more = event.target.closest("[data-pult-row-menu]");
      if (more && node.contains(more)) {
        if (ctx.actions && typeof ctx.actions.openRowMenu === "function") {
          ctx.actions.openRowMenu(more, more.getAttribute("data-pult-row-menu"));
        }
      }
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
        const current = collectInput();
        buildTable();
        dom.$$("[data-pult-ge-check]", root).forEach(function (input) {
          input.checked = current.stationIds.indexOf(input.getAttribute("data-pult-ge-check")) !== -1;
          syncRowState(input);
        });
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

  /** Тихий выход из режима: без вопросов, DOM возвращается на место. */
  function close() {
    if (!root || !ctx) return;
    const wasPanelMode = panelMode;
    openToken += 1;
    if (scope) {
      scope.dispose();
      scope = null;
    }

    // Гасим состояние ДО закрытия хоста: панельный слой/модалка зовут
    // onClose → requestClose, и уже закрытый редактор не должен ни о чём
    // спрашивать (№22). Это же делает повторный вход/выход чистым.
    root = null;
    panelMode = false;
    editingGroupId = null;
    baseline = null;

    restoreToolbar();

    if (wasPanelMode) {
      // Панельный слой (b03) закрывает свою панель сам.
      if (Pult.panels && typeof Pult.panels.close === "function") {
        try { Pult.panels.close(); } catch (error) { /* noop */ }
      }
    } else if (container) {
      const modal = dom.$("#pult-panel-modal", ctx.root);
      // T10: domHost возвращает контейнер на якорь, затем чистим содержимое.
      if (MR.domHost && MR.domHost.isMounted("group-edit")) {
        MR.domHost.unmount("group-edit");
      } else if (container.parentNode) {
        container.parentNode.removeChild(container);
      }
      container.hidden = true;
      container.textContent = "";
      resetMenuZ();
      if (modal && MR.modal && typeof MR.modal.isOpen === "function" && MR.modal.isOpen(modal)) {
        MR.modal.close(modal, { reason: "pult-group-edit" });
      }
      container = null;
      notifyClosed();
      return;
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
   * Открывает редактор группы: null — СОЗДАНИЕ (№20), как и редактирование —
   * контентным слоем «Пульта» (b03, Pult.panels.open, id "group-edit"),
   * тем же кодом и с той же шапкой «Назад»: ширина контента общая у
   * летающих панелей (.pult-layer__body → var(--pult-layer-width), №13).
   * Слой недоступен (контроллер не активен/не инициализирован) — модалка
   * #pult-panel-modal с переносом контейнера: редактор не должен «висеть»
   * невидимым, открытие всегда видимое.
   */
  function open(groupId) {
    if (!ctx || !ctx.root) return false;
    const group = groupId ? ctx.store.getGroup(groupId) : null;
    if (groupId && !group) {
      MR.toast.error("Группа не найдена — возможно, её уже удалили.");
      return false;
    }

    if (root) close();

    // Панельный слой (b03/№20): контентный слой поверх #pult-main —
    // один и тот же путь для редактирования и создания.
    if (Pult.panels && typeof Pult.panels.open === "function") {
      const built = buildDom(groupId, {});
      if (!built) return false;
      const opened = Pult.panels.open({
        id: "group-edit",
        // B08: форма использует всю ширину рабочей области, а не общую
        // ширину летающих панелей (№13); остальные панели не меняются.
        wide: true,
        title: group ? "Редактирование группы" : "Новая группа",
        subtitle: group ? "Состав и имя группы" : "Назовите группу и выберите станции",
        mount: function (body) {
          if (body && built.root) body.appendChild(built.root);
        },
        onClose: function () {
          if (!root) return;
          requestClose("panel").catch(noop);
        },
      });
      if (opened) {
        panelMode = true;
        notifyOpened();
        return true;
      }
      // Слой не открылся: гасим черновик (подписки/точку отсчёта) и
      // уходим в модалку-фолбэк — редактор не должен «висеть» невидимым.
      openToken += 1;
      if (scope) {
        scope.dispose();
        scope = null;
      }
      root = null;
      editingGroupId = null;
      baseline = null;
    }

    // Fallback: контейнер в #pult-main + модалка #pult-panel-modal.
    const main = dom.$("#pult-main", ctx.root);
    const modal = dom.$("#pult-panel-modal", ctx.root);
    if (!main || !modal || !MR.modal) return false;

    container = dom.$("#pult-ge-container", main);
    if (!container) {
      container = dom.el("div", { class: "pult-group-edit__container", id: "pult-ge-container" });
      const tablewrap = dom.$("#pult-tablewrap", main);
      if (tablewrap && tablewrap.parentNode) {
        tablewrap.parentNode.insertBefore(container, tablewrap.nextSibling);
      } else {
        main.appendChild(container);
      }
    }
    panelMode = false;

    const built = buildDom(groupId, {});
    if (!built) return false;
    container.textContent = "";
    container.hidden = false;
    container.appendChild(built.root);

    saveToolbarState();
    applyToolbarHidden(true);

    const body = dom.$("#pult-panel-body", modal);
    const title = dom.$("#pult-panel-title", modal);
    const subtitle = dom.$("#pult-panel-subtitle", modal);
    const actions = dom.$("#pult-panel-actions", modal);

    if (title) title.textContent = group ? "Редактирование группы" : "Новая группа";
    if (subtitle) subtitle.textContent = group
      ? "Отметьте станции — они войдут в группу"
      : "Назовите группу и выберите станции";
    if (actions) actions.hidden = true;
    if (body && MR.domHost) {
      MR.domHost.mount({
        id: "group-edit",
        nodeOrFactory: container,
        host: body,
      });
    }

    raiseMenuZ();

    const nameField = dom.$("#pult-ge-name", root);
    const reopen = function () {
      if (!root) return;
      MR.modal.open(modal, {
        initialFocus: dom.$("#pult-ge-name", root) || nameField,
        onClose: handleModalClose,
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

    scope.on(document, "keydown", onDocumentKeydown);

    MR.modal.open(modal, {
      initialFocus: nameField,
      onClose: handleModalClose,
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
