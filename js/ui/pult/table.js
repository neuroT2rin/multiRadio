/**
 * ui/pult/table.js — таблица станций «Пульта».
 *
 * Это не копия старого списка: своя таблица с настоящими колонками,
 * сортировкой по заголовкам, строковым меню и без перетаскивания.
 * Данные берутся из общего MR.store через getVisibleStations()/getStationBitrate.
 * Сортировка живёт в ui.pult.sort; видимость колонок — в ui.pult.columns.
 *
 * Видимость строк наблюдается IntersectionObserver (root — скролл-контейнер
 * #pult-tablewrap): планировщик health (H1) перепроверяет только реально
 * видимые строки, паттерн тот же, что в ui/stations.js.
 *
 * T06: полная пересборка thead/tbody — только при изменении ключа (`id` в
 * порядке отрисовки + сортировка + видимые колонки). Остальные события
 * (health, смена текущей/играющей станции, избранное, правка текста) идут
 * через updateRowStates(): уже нарисованные строки обновляются точечно,
 * без новых узлов и без пересоздания IntersectionObserver.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const Pult = (MR.pult = MR.pult || {});
  const dom = MR.dom;

  const SORT_LABELS = {
    name: "названию",
    genre: "жанру",
    bitrate: "битрейту",
    favorite: "избранному",
  };

  let ctx = null;
  let table = null;
  let tablewrap = null;
  let thead = null;
  let tbody = null;
  let emptyBox = null;
  let emptyTitle = null;
  let emptyText = null;
  let emptyAction = null;
  /** T06: ключ последней полной пересборки thead/tbody. */
  let lastRenderKey = null;
  const collator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });

  function normalizeHealthState(state) {
    return state === "online" || state === "fallback" || state === "offline" || state === "checking"
      ? state
      : "unknown";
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

    if (best && best.ok) {
      return { state: "online", title: "Основной источник отвечает" };
    }
    if (fallbackIndex !== undefined) {
      return { state: "fallback", title: "Основной источник не отвечает, доступен резервный" };
    }
    return { state: "offline", title: "Источники станции недоступны" };
  }

  function stationBitrate(station) {
    if (typeof ctx.store.getStationBitrate === "function") {
      return ctx.store.getStationBitrate(station);
    }
    return Math.max.apply(null, [0].concat((station.sources || []).map(function (source) {
      return Number(source.bitrate) || 0;
    })));
  }

  function isFavorite(stationId) {
    return ctx.store.state.favorites.has(stationId);
  }

  function sortStations(list) {
    const prefs = ctx.store.state.ui.pult;
    const key = prefs.sort.key;
    const dir = prefs.sort.dir === "desc" ? -1 : 1;
    const result = list.slice();

    result.sort(function (a, b) {
      let diff = 0;

      if (key === "favorite") {
        const favoriteA = isFavorite(a.id) ? 1 : 0;
        const favoriteB = isFavorite(b.id) ? 1 : 0;
        // Для избранного «по возрастанию» — сначала избранные, затем остальные.
        if (favoriteA !== favoriteB) return dir > 0 ? favoriteB - favoriteA : favoriteA - favoriteB;
      } else if (key === "bitrate") {
        const bitrateA = stationBitrate(a) || 0;
        const bitrateB = stationBitrate(b) || 0;
        const unknownA = bitrateA === 0;
        const unknownB = bitrateB === 0;
        if (unknownA !== unknownB) return unknownA ? 1 : -1;
        diff = (bitrateA - bitrateB) * dir;
        if (diff !== 0) return diff;
      } else {
        const valueA = String(key === "genre" ? a.genre || "" : a.name || "");
        const valueB = String(key === "genre" ? b.genre || "" : b.name || "");
        diff = collator.compare(valueA, valueB) * dir;
        if (diff !== 0) return diff;
      }

      // Устойчивый вторичный порядок — по названию, чтобы сортировка
      // не зависела от порядка групп/коллекции.
      return collator.compare(String(a.name || ""), String(b.name || ""));
    });

    return result;
  }

  function isSortActive(key) {
    return ctx.store.state.ui.pult.sort.key === key;
  }

  function sortAria(key) {
    if (!isSortActive(key)) return "none";
    return ctx.store.state.ui.pult.sort.dir === "desc" ? "descending" : "ascending";
  }

  /**
   * T06 (§15.4): строковый ключ состава tbody — станции в порядке отрисовки,
   * сортировка и видимые колонки. Совпал ключ — пересборка не нужна.
   */
  function renderKey(stations, columns) {
    const sort = ctx.store.state.ui.pult.sort;
    return stations.map(function (station) { return station.id; }).join("\u0001") +
      "\u0002" + sort.key + ":" + sort.dir +
      "\u0002" + columns.map(function (column) { return column.key; }).join(",");
  }

  function columnSpec() {
    const columns = ctx.store.state.ui.pult.columns;
    return [
      { key: "name", label: "Название", enabled: true, className: "pult-col--name", sortable: true },
      { key: "genre", label: "Жанр", enabled: columns.genre !== false, className: "pult-col--genre", sortable: true },
      { key: "bitrate", label: "Битрейт", enabled: columns.bitrate !== false, className: "pult-col--bitrate", sortable: true },
      { key: "favorite", label: "Избранное", enabled: columns.favorite !== false, className: "pult-col--favorite", sortable: true, icon: "star" },
      { key: "actions", label: "", enabled: true, className: "pult-col--actions", sortable: false },
    ].filter(function (column) { return column.enabled; });
  }

  function buildHeader(columns) {
    const row = dom.el("tr", { role: "row" });
    columns.forEach(function (column) {
      const th = dom.el("th", {
        role: "columnheader",
        class: "pult-th " + column.className,
        attrs: { scope: "col" },
      });

      if (column.label) th.setAttribute("aria-label", column.label);
      if (column.sortable) th.setAttribute("aria-sort", sortAria(column.key));

      if (column.sortable) {
        const active = isSortActive(column.key);
        const button = dom.el("button", {
          type: "button",
          class: "pult-th__btn" + (active ? " is-active" : "") + (column.key === "favorite" ? " pult-th__btn--icon" : ""),
          dataset: { pultSort: column.key },
          attrs: {
            title: "Сортировать по " + SORT_LABELS[column.key] +
              (active ? " (сейчас " + (ctx.store.state.ui.pult.sort.dir === "desc" ? "по убыванию" : "по возрастанию") + ")" : ""),
            "aria-label": column.key === "favorite"
              ? "Сортировать по избранному"
              : "Сортировать по " + SORT_LABELS[column.key],
          },
        },
          column.icon
            ? dom.el("span", { class: "pult-icon pult-th__icon", "data-pult-icon": column.icon, attrs: { "aria-hidden": "true" } })
            : dom.el("span", { class: "pult-th__label", text: column.label }),
          column.icon ? dom.el("span", { class: "sr-only", text: "Избранное" }) : null,
          dom.el("span", { class: "pult-th__arrow" + (active ? " is-active" : ""), "data-pult-icon": "chevronDown", attrs: { "aria-hidden": "true" } })
        );
        th.appendChild(button);
      }

      row.appendChild(th);
    });
    return row;
  }

  function playPauseButton(stationId, station) {
    const playback = ctx.store.state.playback;
    const current = playback.stationId === stationId && playback.isPlaying;
    return dom.el("span", {
      class: "pult-row__state" + (current ? " is-playing" : ""),
      attrs: { "aria-hidden": "true", title: current ? "Играет" : "Нажмите, чтобы включить" },
    },
      dom.el("span", {
        class: "pult-icon",
        "data-pult-icon": current ? "wave" : "radio",
      })
    );
  }

  function createRow(station) {
    const store = ctx.store;
    const health = healthInfo(station);
    const favorite = isFavorite(station.id);
    const bitrate = stationBitrate(station);
    const isCurrent = store.state.playback.stationId === station.id;
    const isPlaying = isCurrent && store.state.playback.isPlaying;
    const columns = columnSpec();

    const row = dom.el("tr", {
      class: "pult-row" + (isCurrent ? " is-current" : "") + (isPlaying ? " is-playing" : ""),
      dataset: { stationId: station.id },
      attrs: { tabindex: "0" },
    });

    columns.forEach(function (column) {
      if (column.key === "name") {
        const cell = dom.el("td", { class: "pult-td pult-col--name" },
          playPauseButton(station.id, station)
        );
        const nameBox = dom.el("span", { class: "pult-row__namebox" },
          dom.el("span", { class: "pult-row__name", text: station.name || "Без названия" })
        );
        const dot = dom.el("span", {
          class: "pult-row__health",
          dataset: { health: health.state },
          attrs: { title: health.title, "aria-label": health.title, role: "img" },
        });
        nameBox.appendChild(dot);
        cell.appendChild(nameBox);
        row.appendChild(cell);
      } else if (column.key === "genre") {
        row.appendChild(dom.el("td", { class: "pult-td pult-col--genre", text: station.genre || "—" }));
      } else if (column.key === "bitrate") {
        row.appendChild(dom.el("td", {
          class: "pult-td pult-col--bitrate",
          text: bitrate ? bitrate + " kbps" : "—",
        }));
      } else if (column.key === "favorite") {
        const cell = dom.el("td", { class: "pult-td pult-col--favorite" });
        const star = dom.el("button", {
          type: "button",
          class: "pult-row__star" + (favorite ? " is-favorite" : ""),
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
        }));
        cell.appendChild(star);
        row.appendChild(cell);
      } else if (column.key === "actions") {
        const cell = dom.el("td", { class: "pult-td pult-col--actions" });
        cell.appendChild(dom.el("button", {
          type: "button",
          class: "pult-row__more",
          dataset: { pultRowMenu: station.id },
          attrs: { "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": "Действия со станцией " + (station.name || ""), title: "Действия" },
        }, dom.el("span", { class: "pult-icon", "data-pult-icon": "more", attrs: { "aria-hidden": "true" } })));
        row.appendChild(cell);
      }
    });

    return row;
  }

  function setEmptyAction(label, command) {
    if (!emptyAction) return;
    if (!command) {
      emptyAction.hidden = true;
      return;
    }
    emptyAction.hidden = false;
    emptyAction.textContent = label;
    emptyAction.setAttribute("data-command", command);
  }

  function setEmptyState(visible) {
    if (!emptyBox) return;
    emptyBox.hidden = !visible;
    if (!visible) return;

    const state = ctx.store.state;
    const local = ctx.state;
    const hasQuery = Boolean(String(local.query || "").trim());
    const hasFilter = Boolean(local.workingOnly);
    const group = local.category === "group" && local.groupId
      ? ctx.store.getGroup(local.groupId)
      : null;

    if (state.ui.perfMode && !state.favorites.size) {
      emptyTitle.textContent = "В избранном пусто";
      emptyText.textContent = "Минималистичный режим показывает только избранные станции.";
      setEmptyAction("", "");
    } else if (!state.stations.length) {
      emptyTitle.textContent = "Станций пока нет";
      emptyText.textContent = "Добавьте первую станцию — она появится в библиотеке.";
      setEmptyAction("Добавить станцию", "station:add");
    } else if (local.category === "favorites" && !state.favorites.size) {
      emptyTitle.textContent = "В избранном пусто";
      emptyText.textContent = "Нажмите на звезду в строке станции — она появится здесь.";
      setEmptyAction("Показать все станции", "pult:show-all");
    } else if (local.category === "recent" && !state.recent.length) {
      emptyTitle.textContent = "Недавних станций нет";
      emptyText.textContent = "Включите станцию — она появится в истории.";
      setEmptyAction("Показать все станции", "pult:show-all");
    } else if (local.category === "group" && group && !group.stationIds.length) {
      emptyTitle.textContent = "В группе нет станций";
      emptyText.textContent = "Добавьте станции в группу через меню строки — «Переместить в группу».";
      setEmptyAction("Показать все станции", "pult:show-all");
    } else if (hasQuery || hasFilter) {
      emptyTitle.textContent = "Ничего не найдено";
      emptyText.textContent = "Измените запрос или снимите фильтр.";
      const label = hasQuery && hasFilter
        ? "Сбросить поиск и фильтр"
        : (hasQuery ? "Сбросить поиск" : "Сбросить фильтр");
      setEmptyAction(label, "pult:clear-search");
    } else {
      emptyTitle.textContent = "Ничего не найдено";
      emptyText.textContent = "Проверьте выбранный раздел библиотеки.";
      setEmptyAction("Показать все станции", "pult:show-all");
    }
  }

  /** Токен фокуса внутри таблицы: сортировка, строка или её действие. */
  function captureFocus() {
    const active = document.activeElement;
    if (!active || active === document.body) return null;
    if (!thead.contains(active) && !tbody.contains(active)) return null;

    const sort = active.closest ? active.closest("[data-pult-sort]") : null;
    if (sort) return { sort: sort.getAttribute("data-pult-sort") };

    const row = active.closest ? active.closest("[data-station-id]") : null;
    if (!row) return null;
    let action = "";
    if (active.closest("[data-pult-favorite]")) action = "favorite";
    else if (active.closest("[data-pult-row-menu]")) action = "menu";
    return { stationId: row.getAttribute("data-station-id"), action: action };
  }

  function restoreFocus(token) {
    if (!token) return;
    let target = null;

    if (token.sort) {
      target = thead.querySelector('[data-pult-sort="' + token.sort + '"]');
    } else {
      const rows = tbody.querySelectorAll("[data-station-id]");
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        if (row.getAttribute("data-station-id") !== token.stationId) continue;
        if (token.action === "favorite") target = row.querySelector("[data-pult-favorite]");
        else if (token.action === "menu") target = row.querySelector("[data-pult-row-menu]");
        if (!target) target = row;
        break;
      }
    }

    // Строка исчезла (например, сняли звезду в «Избранном») — держим фокус
    // в таблице, а при пустом списке возвращаем его в поиск.
    if (!target) {
      target = tbody.querySelector(".pult-row") || dom.$("#pult-search", ctx.root);
    }
    if (target && typeof target.focus === "function") {
      try { target.focus({ preventScroll: true }); } catch (error) { target.focus(); }
    }
  }

  /* ------------------------------------------------------------------------
     T06: точечное обновление строк (без пересборки DOM и observer'а)
     ------------------------------------------------------------------------ */

  /** Записать текст, только если он реально изменился. */
  function setTextIfChanged(node, text) {
    if (!node) return;
    const next = text == null ? "" : String(text);
    if (node.textContent !== next) node.textContent = next;
  }

  /** Записать атрибут, только если значение изменилось. */
  function setAttrIfChanged(node, name, value) {
    if (!node) return;
    const next = value == null ? "" : String(value);
    if (node.getAttribute(name) !== next) node.setAttribute(name, next);
  }

  /** Сменить иконку узла, только если она другая (SVG пересобирается один раз). */
  function setIconIfChanged(node, name) {
    if (!node || !ctx || !ctx.icons || typeof ctx.icons.set !== "function") return;
    if (node.getAttribute("data-pult-icon") === name) return;
    ctx.icons.set(node, name);
  }

  /**
   * T06 (§15.3): обновить состояние уже нарисованных строк — health-точка,
   * избранное, текущая/играющая станция, тексты ячеек. DOM-узлы и
   * IntersectionObserver не пересоздаются, поэтому фокус, скролл и открытое
   * меню строки не страдают.
   *
   * @returns {boolean} true — обновление точечное; false — понадобилась
   *   пересборка (изменился ключ: набор, порядок, сортировка или колонки).
   */
  function updateRowStates() {
    if (!ctx || !tbody) return false;
    const store = ctx.store;
    const playback = store.state.playback;
    const columns = columnSpec();
    const visibleStations = typeof store.getVisibleStations === "function"
      ? store.getVisibleStations()
      : store.state.stations;
    const stations = sortStations(visibleStations);

    // Набор/порядок/сортировка/колонки изменились — точечного обновления мало.
    if (renderKey(stations, columns) !== lastRenderKey) {
      render();
      return false;
    }

    Array.prototype.forEach.call(tbody.querySelectorAll("[data-station-id]"), function (row) {
      const stationId = row.getAttribute("data-station-id");
      const station = typeof store.findStation === "function" ? store.findStation(stationId) : null;
      if (!station) return;

      const health = healthInfo(station);
      const dot = row.querySelector(".pult-row__health");
      if (dot) {
        setAttrIfChanged(dot, "data-health", health.state);
        setAttrIfChanged(dot, "title", health.title);
        setAttrIfChanged(dot, "aria-label", health.title);
      }

      const isCurrent = playback.stationId === stationId;
      const isPlaying = isCurrent && Boolean(playback.isPlaying);

      setTextIfChanged(row.querySelector(".pult-row__name"), station.name || "Без названия");
      setTextIfChanged(row.querySelector(".pult-col--genre"), station.genre || "—");
      const bitrate = stationBitrate(station);
      setTextIfChanged(row.querySelector(".pult-col--bitrate"), bitrate ? bitrate + " kbps" : "—");

      const favorite = isFavorite(stationId);
      const star = row.querySelector("[data-pult-favorite]");
      if (star) {
        star.classList.toggle("is-favorite", favorite);
        setAttrIfChanged(star, "aria-pressed", String(favorite));
        setAttrIfChanged(star, "aria-label",
          favorite ? "Убрать из избранного" : "Добавить в избранное");
        setAttrIfChanged(star, "title", favorite ? "Убрать из избранного" : "В избранное");
        setIconIfChanged(star.querySelector(".pult-icon"), favorite ? "starFill" : "star");
      }

      row.classList.toggle("is-current", isCurrent);
      row.classList.toggle("is-playing", isPlaying);

      const stateBox = row.querySelector(".pult-row__state");
      if (stateBox) {
        stateBox.classList.toggle("is-playing", isPlaying);
        setAttrIfChanged(stateBox, "title", isPlaying ? "Играет" : "Нажмите, чтобы включить");
        setIconIfChanged(stateBox.querySelector(".pult-icon"), isPlaying ? "wave" : "radio");
      }
    });

    return true;
  }

  /**
   * Отрисовка таблицы. T06: полная пересборка — только когда изменился ключ
   * (набор/порядок/сортировка/колонки) или передан `{ force: true }`; иначе
   * обновляются состояния уже нарисованных строк.
   *
   * @param {{force?: boolean}} [options]
   * @returns {boolean} true — таблица пересобрана; false — точечное обновление.
   */
  function render(options) {
    if (!ctx || !table || !thead || !tbody) return false;

    const opts = options && typeof options === "object" ? options : {};
    const columns = columnSpec();
    const visibleStations = typeof ctx.store.getVisibleStations === "function"
      ? ctx.store.getVisibleStations()
      : ctx.store.state.stations;
    const stations = sortStations(visibleStations);
    const key = renderKey(stations, columns);

    if (opts.force !== true && key === lastRenderKey) {
      // T06: thead/tbody/observer не трогаем — обновляем только состояния строк.
      table.hidden = false;
      setEmptyState(stations.length === 0);
      updateRowStates();
      return false;
    }

    const focusToken = captureFocus();

    thead.textContent = "";
    thead.appendChild(buildHeader(columns));

    tbody.textContent = "";
    const fragment = document.createDocumentFragment();
    stations.forEach(function (station) {
      fragment.appendChild(createRow(station));
    });
    tbody.appendChild(fragment);

    table.hidden = false;
    setEmptyState(stations.length === 0);
    if (ctx.icons) ctx.icons.apply(thead);
    if (ctx.icons) ctx.icons.apply(tbody);
    restoreFocus(focusToken);
    lastRenderKey = key;

    // Обновляем набор строк для планировщика health: render() перестроил
    // tbody, старые наблюдения больше не нужны.
    observeRows();
    return true;
  }

  /* ------------------------------------------------------------------------
     Наблюдение за видимыми строками таблицы (планировщик health, H1)
     ------------------------------------------------------------------------ */

  /**
   * IntersectionObserver сообщает планировщику health, какие строки
   * таблицы реально на экране (root — скролл-контейнер #pult-tablewrap).
   * Повторная проверка по интервалу — только для видимых строк; ушедшие
   * с экрана снимают ожидающие повторы. Паттерн ui/stations.js.
   */
  let rowObserver = null;
  /** Свежие события наблюдателя между кадрами (id -> visible). */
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
    // rAF уже доступен (общий цикл приложения); коалесинг событий
    // наблюдателя — тот же, что в ui/stations.js.
    global.requestAnimationFrame(function () {
      if (!rowFlushQueued) return;
      flushRowVisibility();
    });
  }

  function ensureRowObserver() {
    if (rowObserver || typeof global.IntersectionObserver !== "function") return rowObserver;
    rowObserver = new global.IntersectionObserver(function (entries) {
      if (!rowVisibility) rowVisibility = new Map();
      entries.forEach(function (entry) {
        const row = entry.target;
        const stationId = row && row.getAttribute ? row.getAttribute("data-station-id") : "";
        if (!stationId) return;
        rowVisibility.set(stationId, Boolean(entry.isIntersecting));
      });
      queueRowVisibility();
    }, { root: tablewrap || null, rootMargin: "0px", threshold: 0.05 });
    return rowObserver;
  }

  /** Сообщает планировщику health актуальный набор строк таблицы. */
  function syncObservableStations() {
    if (!MR.health || !MR.health.setObservableStations) return;
    const map = new Map();
    if (tbody) {
      Array.prototype.forEach.call(tbody.querySelectorAll("[data-station-id]"), function (row) {
        const stationId = row.getAttribute("data-station-id");
        if (stationId) map.set(stationId, { el: row });
      });
    }
    MR.health.setObservableStations(map, "console");
  }

  function observeRows() {
    const observer = ensureRowObserver();
    if (!observer) {
      // Без IntersectionObserver вторая очередь просто не наполняется:
      // первичная проверка всех станций работает как раньше.
      if (MR.health && MR.health.setObservableStations) {
        MR.health.setObservableStations(null, "console");
      }
      return;
    }

    // render() перестраивает tbody целиком: старые узлы уничтожены,
    // снимаем устаревшие наблюдения, чтобы observer не копил ссылки.
    observer.disconnect();
    syncObservableStations();
    Array.prototype.forEach.call(tbody.querySelectorAll("[data-station-id]"), function (row) {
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
      MR.health.setObservableStations(null, "console");
    }
  }

  function onHeaderClick(event) {
    const button = event.target.closest
      ? event.target.closest("[data-pult-sort]")
      : null;
    if (!button) return;
    ctx.actions.sortBy(button.getAttribute("data-pult-sort"));
  }

  function onBodyClick(event) {
    if (!event.target.closest) return;

    const favorite = event.target.closest("[data-pult-favorite]");
    if (favorite && tbody.contains(favorite)) {
      ctx.actions.toggleFavorite(favorite.getAttribute("data-pult-favorite"));
      return;
    }

    const more = event.target.closest("[data-pult-row-menu]");
    if (more && tbody.contains(more)) {
      ctx.actions.openRowMenu(more, more.getAttribute("data-pult-row-menu"));
      return;
    }

    if (event.target.closest("button, a, input, select, textarea")) return;

    const row = event.target.closest("[data-station-id]");
    if (row && tbody.contains(row)) {
      const stationId = row.getAttribute("data-station-id");
      ctx.actions.playStation(stationId);
    }
  }

  function onBodyKeydown(event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    const row = event.target.closest ? event.target.closest("[data-station-id]") : null;
    if (!row || !tbody.contains(row)) return;
    if (event.target.closest("button, a, input, select, textarea")) return;
    event.preventDefault();
    ctx.actions.playStation(row.getAttribute("data-station-id"));
  }

  function init(context) {
    ctx = context;
    table = dom.$("#pult-table", ctx.root);
    tablewrap = dom.$("#pult-tablewrap", ctx.root);
    thead = dom.$("#pult-table-head", ctx.root);
    tbody = dom.$("#pult-stations", ctx.root);
    emptyBox = dom.$("#pult-empty", ctx.root);
    emptyTitle = dom.$("#pult-empty-title", ctx.root);
    emptyText = dom.$("#pult-empty-text", ctx.root);
    emptyAction = dom.$("#pult-empty-action", ctx.root);

    thead.addEventListener("click", onHeaderClick);
    tbody.addEventListener("click", onBodyClick);
    tbody.addEventListener("keydown", onBodyKeydown);

    render();
  }

  /** Снимает наблюдение строк (вызывается из pult/index.js dispose). */
  function dispose() {
    detachRowObserver();
    // T06: следующая активация должна пересобрать tbody и заново подписать
    // observer, а не довольствоваться ключом прошлой отрисовки.
    lastRenderKey = null;
  }

  Pult.table = {
    init: init,
    render: render,
    updateRowStates: updateRowStates,
    dispose: dispose,
    sortStations: sortStations,
  };
})(window);
