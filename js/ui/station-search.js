/**
 * ui/station-search.js — панель поиска станций по нескольким каталогам.
 *
 * Состояние поиска локальное: в MR.store попадают только добавленные станции.
 * Запросы отменяются через AbortController, каталоги опрашиваются параллельно,
 * результаты дорисовываются после каждого ответившего сервиса. Проверка
 * работоспособности запускается только для видимых карточек (IntersectionObserver);
 * кнопка «↻ Проверить видимые» перепроверяет их вручную с refresh: true —
 * мимо кеша проб в MR.radioSearch (в минималистичном режиме скрыта).
 *
 * B10: в «Пульте» поиск открывается контентным слоем основной панели
 * (маршрут openPanel, id "search") — физический перенос .modal__panel
 * в .pult-layer__body по образцу domHost-переноса панелей; плеер и строка
 * состояния остаются доступными. В «Карточках» и при недоступном слое —
 * модалка #modal-search, как раньше. Закрытие изнутри (кнопка «✕»/Esc от
 * модалки) и закрытие слоя завершаются одним cleanupSearch(). T13: выбор
 * поверхности — только через capabilities()/route() активного адаптера.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;
  const providersConfig = MR.searchProviders || {};
  const SETTINGS = providersConfig.settings || {};

  const SEARCH_DEBOUNCE = SETTINGS.debounceMs || 300;
  const PROBE_FALLBACK_LIMIT = SETTINGS.probeFallbackLimit || 12;

  let modal = null;
  let modalBody = null;
  let modalPanel = null;
  let queryInput = null;
  let countrySelect = null;
  let genreInput = null;
  let languageSelect = null;
  let resultsList = null;
  let emptyNode = null;
  let countLabel = null;
  let statusNode = null;
  let errorNode = null;
  let viewButtons = [];
  let clearButton = null;
  let recheckButton = null;
  let offStations = null;
  let offUi = null;
  let addMenu = null;
  let addMenuPanel = null;
  let menuContext = null;
  const documentOffs = [];

  /* ------------------------------------------------------------------------
     B10: режим панельного слоя «Пульта». true — поиск открыт слоем
     openPanel (id "search") в #pult-main; false — модалкой.
     ------------------------------------------------------------------------ */

  let panelMode = false;

  const state = {
    open: false,
    view: "list",
    results: [],
    errors: [],
    loading: false,
    seq: 0,
    controller: null,
    healthController: null,
    recheckController: null,
    rechecking: false,
    health: new Map(),
    probing: new Set(),
    cardNodes: new Map(),
    observer: null,
  };

  /* ------------------------------------------------------------------------
     Разметка
     ------------------------------------------------------------------------ */

  function populateSelects() {
    if (countrySelect && !countrySelect.dataset.ready) {
      countrySelect.appendChild(dom.el("option", { value: "", text: "Все страны" }));
      (providersConfig.countries || []).forEach(function (country) {
        countrySelect.appendChild(dom.el("option", {
          value: country.code,
          text: country.name,
        }));
      });
      countrySelect.dataset.ready = "true";
    }

    if (languageSelect && !languageSelect.dataset.ready) {
      languageSelect.appendChild(dom.el("option", { value: "", text: "Любой язык" }));
      (providersConfig.languages || []).forEach(function (language) {
        languageSelect.appendChild(dom.el("option", {
          value: language.code,
          text: language.name,
        }));
      });
      languageSelect.dataset.ready = "true";
    }
  }

  /* ------------------------------------------------------------------------
     BUG[3] (страна) + BUG[10] (язык): кастомные дропдауны фильтров.
     Нативный popup <select> браузер рисует сам (~24+ строки, без
     ограничений) — он упирается в край экрана. Кнопка-триггер + список
     role=listbox с потолком max-height: calc(15 строк) и внутренней
     прокруткой. Значение остаётся в скрытом нативном select: тот же
     контракт value/change, что и раньше — collectFilters()/resetFilters()
     не меняются. Один экземпляр компонента на фильтр (страна, язык).
     ------------------------------------------------------------------------ */

  /**
   * Экземпляр компонента-дропдауна над скрытым select.
   * spec: { select, prefix, emptyLabel }
   * prefix — префикс id: #<prefix>-trigger, #<prefix>-value, #<prefix>-list.
   */
  function createSearchDropdown(spec) {
    const select = spec.select;
    const prefix = spec.prefix;
    const emptyLabel = spec.emptyLabel;
    let trigger = null;
    let valueLabel = null;
    let list = null;
    let open = false;

    /** Пункты списка (button role=option), живущие в list. */
    function optionNodes() {
      if (!list) return [];
      return Array.prototype.slice.call(list.querySelectorAll('[role="option"]'));
    }

    /** Отображаемое имя выбранного — из скрытого select, как источник истины. */
    function valueName() {
      if (!select) return "";
      const code = select.value;
      if (!code) return emptyLabel;
      const options = Array.prototype.slice.call(select.querySelectorAll("option"));
      const match = options.find(function (option) { return option.value === code; });
      return match ? match.textContent : code;
    }

    /** Синхронизирует подпись триггера и подсветку выбранного пункта. */
    function sync() {
      if (valueLabel) valueLabel.textContent = valueName();
      const code = select ? select.value : "";
      optionNodes().forEach(function (node) {
        const selected = node.dataset.value === code;
        node.setAttribute("aria-selected", String(selected));
        node.classList.toggle("is-selected", selected);
      });
    }

    /** Заполняет список пунктов по скрытому select (после populateSelects). */
    function build() {
      if (!list || !select || list.dataset.ready) return;
      const fragment = document.createDocumentFragment();
      Array.prototype.slice.call(select.querySelectorAll("option")).forEach(function (option) {
        fragment.appendChild(dom.el("button", {
          class: "search-dropdown__option",
          type: "button",
          role: "option",
          tabindex: "-1",
          dataset: { value: option.value },
          text: option.textContent,
        }));
      });
      list.appendChild(fragment);
      list.dataset.ready = "true";
    }

    /** Прокрутка пункта в видимую часть списка (как родной select). */
    function scrollOptionIntoView(node) {
      if (!node || !list || typeof node.offsetTop !== "number") return;
      const top = node.offsetTop;
      const bottom = top + node.offsetHeight;
      if (top < list.scrollTop) {
        list.scrollTop = top;
      } else if (bottom > list.scrollTop + list.clientHeight) {
        // +1px запас: дробные высоты строк оставляют хвост в 2–3px.
        list.scrollTop = bottom - list.clientHeight + 1;
      }
    }

    function focusOption(node) {
      if (!node) return;
      try { node.focus({ preventScroll: true }); } catch (error) { node.focus(); }
      scrollOptionIntoView(node);
    }

    function openList() {
      if (!list || open) return;
      // Одновременно открыт только один дропдаун: второй фильтр закрывает первый.
      searchDropdowns.forEach(function (other) {
        if (other !== api && other.isOpen()) other.close({ refocus: false });
      });
      open = true;
      list.hidden = false;
      if (trigger) trigger.setAttribute("aria-expanded", "true");

      const code = select ? select.value : "";
      const items = optionNodes();
      const initial = items.find(function (node) { return node.dataset.value === code; }) ||
        (items.length ? items[0] : null);
      if (initial) focusOption(initial);
    }

    function close(options) {
      if (!list || !open) return;
      const opts = options || {};
      open = false;
      list.hidden = true;
      if (trigger) {
        trigger.setAttribute("aria-expanded", "false");
        if (opts.refocus) {
          try { trigger.focus({ preventScroll: true }); } catch (error) { trigger.focus(); }
        }
      }
    }

    /**
     * Выбор пункта: значение пишется в скрытый select, слушатель change
     * запускает поиск — тот же эффект, что у прежнего select.
     */
    function choose(code) {
      if (!select || select.value === code) {
        close({ refocus: true });
        return;
      }
      select.value = code;
      sync();
      close({ refocus: true });
      select.dispatchEvent(new global.Event("change"));
    }

    function onTriggerClick() {
      if (open) close({ refocus: true });
      else openList();
    }

    function onListClick(event) {
      const target = event.target;
      if (!(target instanceof global.Element)) return;
      const option = typeof target.closest === "function"
        ? target.closest('[role="option"]')
        : null;
      if (!option || !list.contains(option)) return;
      event.preventDefault();
      choose(option.dataset.value || "");
    }

    /** Клавиатура списка: ↑/↓/Home/End двигают фокус, Enter/Space выбирают. */
    function onListKeydown(event) {
      if (!open) return;
      const keys = ["ArrowDown", "ArrowUp", "Home", "End", "Enter", " ", "Spacebar"];
      if (keys.indexOf(event.key) === -1) return;

      const items = optionNodes();
      if (!items.length) return;

      event.preventDefault();
      const current = items.indexOf(document.activeElement);
      let next = current;

      if (event.key === "Home") next = 0;
      else if (event.key === "End") next = items.length - 1;
      else if (event.key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
      else if (event.key === "ArrowUp") next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
      else if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
        const node = items[current >= 0 ? current : 0];
        if (node) choose(node.dataset.value || "");
        return;
      }

      const node = items[next];
      if (node) focusOption(node);
    }

    function onTriggerKeydown(event) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp" ||
          event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openList();
      } else if (event.key === "Escape" && open) {
        event.preventDefault();
        event.stopImmediatePropagation();
        close({ refocus: true });
      }
    }

    function setup() {
      trigger = dom.$("#" + prefix + "-trigger", modal);
      valueLabel = dom.$("#" + prefix + "-value", modal);
      list = dom.$("#" + prefix + "-list", modal);
      if (!trigger || !list || !select) return false;

      build();
      sync();

      trigger.addEventListener("click", onTriggerClick);
      trigger.addEventListener("keydown", onTriggerKeydown);
      list.addEventListener("click", onListClick);
      list.addEventListener("keydown", onListKeydown);
      return true;
    }

    function teardown() {
      close({ refocus: false });
      trigger = null;
      valueLabel = null;
      list = null;
    }

    const api = {
      setup: setup,
      teardown: teardown,
      sync: sync,
      close: close,
      isOpen: function () { return open; },
      containsNode: function (node) { return Boolean(list && list.contains(node)); },
      boxContains: function (node) {
        const box = trigger && trigger.parentNode ? trigger.parentNode : null;
        return Boolean(box && box.contains(node));
      },
    };
    return api;
  }

  /** Экземпляры дропдаунов фильтров (страна, язык); создаются в init. */
  let searchDropdowns = [];

  function setupSearchDropdowns() {
    searchDropdowns = [
      createSearchDropdown({ select: countrySelect, prefix: "search-country", emptyLabel: "Все страны" }),
      createSearchDropdown({ select: languageSelect, prefix: "search-language", emptyLabel: "Любой язык" }),
    ];
    searchDropdowns.forEach(function (dropdown) { dropdown.setup(); });
  }

  function syncSearchDropdowns() {
    searchDropdowns.forEach(function (dropdown) { dropdown.sync(); });
  }

  function closeSearchDropdowns(refocus) {
    searchDropdowns.forEach(function (dropdown) { dropdown.close({ refocus: Boolean(refocus) }); });
  }

  function teardownSearchDropdowns() {
    searchDropdowns.forEach(function (dropdown) { dropdown.teardown(); });
    searchDropdowns = [];
  }

  /** Esc закрывает открытый список, не закрывая панель поиска. */
  function onSearchDropdownKeydown(event) {
    if (event.key !== "Escape") return;
    const openDropdown = searchDropdowns.find(function (dropdown) { return dropdown.isOpen(); });
    if (!openDropdown) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openDropdown.close({ refocus: true });
  }

  /** Клик вне закрывает открытый список. */
  function onSearchDropdownDocumentClick(event) {
    const target = event.target;
    if (!(target instanceof global.Element)) return;
    searchDropdowns.forEach(function (dropdown) {
      if (!dropdown.isOpen()) return;
      if (dropdown.boxContains(target)) return;
      dropdown.close({ refocus: false });
    });
  }

  /** Прокрутка панели и resize закрывают список (не липнет к полю). */
  function onSearchDropdownViewportChange() {
    searchDropdowns.forEach(function (dropdown) {
      if (dropdown.isOpen()) dropdown.close({ refocus: false });
    });
  }

  function onSearchDropdownPanelScroll(event) {
    searchDropdowns.forEach(function (dropdown) {
      if (!dropdown.isOpen()) return;
      if (dropdown.containsNode(event.target)) return;
      dropdown.close({ refocus: false });
    });
  }
  function languageLabel(code) {
    const value = String(code || "").toLowerCase();
    if (!value) return "";
    const match = (providersConfig.languages || []).find(function (language) {
      return language.code === value;
    });
    return match ? match.name : value;
  }

  function collectFilters() {
    return {
      query: queryInput ? queryInput.value : "",
      countryCode: countrySelect ? countrySelect.value : "",
      genre: genreInput ? genreInput.value : "",
      language: languageSelect ? languageSelect.value : "",
    };
  }

  function cardKey(record) {
    if (!record) return "";
    return record.primaryUrl || (record.sources[0] && record.sources[0].url) || "";
  }

  function addError(error) {
    if (!error) return;
    const label = error.label || error.provider || "Каталог";
    if (state.errors.some(function (item) { return item.label === label; })) return;
    state.errors.push({ label: label, message: error.message || "" });
  }

  /* ------------------------------------------------------------------------
     Карточка результата
     ------------------------------------------------------------------------ */

  function setButtonAdded(button, record, added) {
    if (!button) return;
    const label = button.querySelector(".search-card__add-label");
    if (added) {
      button.disabled = true;
      button.classList.add("is-added");
      if (label) label.textContent = "Добавлена";
      button.setAttribute("aria-label", "Станция «" + record.name + "» уже добавлена");
    } else {
      button.disabled = false;
      button.classList.remove("is-added");
      if (label) label.textContent = "Добавить";
      button.setAttribute("aria-label", "Добавить станцию " + record.name);
    }
  }

  /* ------------------------------------------------------------------------
     Прослушивание потока до добавления (одно на панель)
     ------------------------------------------------------------------------ */

  let previewAudio = null;
  let previewKey = "";
  let previewButton = null;
  /** Владение арбитражем слышимых источников (эфир ↔ превью ↔ запись). */
  let previewOwner = null;

  function setPreviewButton(button, playing) {
    if (!button) return;
    const name = button.dataset.previewName || "";
    button.textContent = playing ? "⏸" : "▶";
    button.setAttribute("aria-pressed", String(playing));
    button.setAttribute("aria-label", (playing ? "Остановить прослушивание: " : "Прослушать поток: ") + name);
    button.title = playing ? "Остановить прослушивание" : "Прослушать поток";
  }

  /**
   * Останавливает превью и снимает владение арбитражем. quiet — когда звук
   * остановлен по внешней причине (рендер, закрытие панели, новый источник):
   * кнопка найдётся по data-preview-key, потому что ссылка на старый узел
   * могла погибнуть при перерисовке.
   */
  /** Безопасный доступ к арбитражу (в тестах MR.audio может отсутствовать). */
  function audioArbiter() {
    return (MR.audio && typeof MR.audio.beginAudibleSession === "function") ? MR.audio : null;
  }

  function stopPreview() {
    const arbiter = audioArbiter();
    if (arbiter) arbiter.endAudibleSession(previewOwner);
    previewOwner = null;

    const button = previewButton || (previewKey
      ? resultsList.querySelector('[data-preview-key="' + cssEscape(previewKey) + '"]')
      : null);
    previewButton = null;
    previewKey = "";
    if (previewAudio) {
      try {
        previewAudio.pause();
        previewAudio.removeAttribute("src");
        previewAudio.load();
      } catch (error) {
        /* элемент уже мог быть удалён */
      }
    }
    setPreviewButton(button, false);
  }

  /** Экранирует строку для селектора атрибута (URL содержит кавычки редко, но бывает). */
  function cssEscape(value) {
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function recordStreamUrl(record) {
    if (!record) return "";
    if (record.primaryUrl) return record.primaryUrl;
    const sources = Array.isArray(record.sources) ? record.sources : [];
    const sorted = sources.slice().sort(function (a, b) {
      return (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
    });
    return sorted.length && sorted[0].url ? sorted[0].url : "";
  }

  function togglePreview(record, key, button) {
    // Тот же результат и тот же URL: клик по активной кнопке — это стоп.
    if (previewAudio && previewKey === key && !previewAudio.paused) {
      stopPreview();
      return;
    }

    const url = recordStreamUrl(record);
    if (!url) {
      store.emit("notice", { level: "warning", message: "У этой станции нет адреса для прослушивания." });
      return;
    }

    // Новый результат или другой URL той же карточки: прошлый звук гасим.
    stopPreview();

    if (!previewAudio) {
      previewAudio = new global.Audio();
      previewAudio.preload = "none";
      previewAudio.addEventListener("playing", function () {
        if (previewButton) setPreviewButton(previewButton, true);
      });
      previewAudio.addEventListener("pause", function () {
        if (previewButton) setPreviewButton(previewButton, false);
      });
      previewAudio.addEventListener("ended", function () {
        stopPreview();
        try { previewAudio.removeAttribute("src"); } catch (error) { /* noop */ }
      });
      previewAudio.addEventListener("error", function () {
        if (!previewKey) return;
        stopPreview();
        store.emit("notice", {
          level: "warning",
          message: "Не удалось включить поток. Попробуйте другую станцию.",
        });
      });
    }

    previewKey = key;
    previewButton = button;
    previewOwner = createPreviewOwner();
    const arbiter = audioArbiter();
    if (arbiter) arbiter.beginAudibleSession(previewOwner);

    previewAudio.src = url;
    previewAudio.preload = "auto";
    try {
      previewAudio.load();
    } catch (error) { /* noop */ }
    setPreviewButton(button, true);
    const started = previewAudio.play();
    if (started && typeof started.catch === "function") {
      started.catch(function () {
        if (previewKey !== key) return;
        stopPreview();
        store.emit("notice", {
          level: "warning",
          message: "Не удалось включить поток. Попробуйте другую станцию.",
        });
      });
    }
  }

  /** Владелец арбитража для текущего превью; создаётся при каждом запуске. */
  function createPreviewOwner() {
    return {
      key: "preview",
      isActive: function () {
        return Boolean(previewAudio && !previewAudio.paused);
      },
      stop: function () {
        // Эфир включили мимо панели: гасим превью и возвращаем кнопке ▶,
        // не трогая владение арбитражем (оно уже снято вызывающим).
        const current = previewButton ||
          (previewKey ? resultsList.querySelector('[data-preview-key="' + cssEscape(previewKey) + '"]') : null);
        if (previewAudio) {
          try {
            previewAudio.pause();
            previewAudio.removeAttribute("src");
          } catch (error) { /* noop */ }
        }
        previewKey = "";
        setPreviewButton(current, false);
      },
    };
  }

  function createCard(record, index) {
    const key = cardKey(record);
    const health = state.health.get(key) || {
      state: "unknown",
      title: "Ещё не проверялась",
    };

    const previewButton = dom.el("button", {
      class: "icon-btn icon-btn--sm search-card__preview",
      type: "button",
      text: "▶",
      dataset: {
        previewName: record.name,
        // Ключ результата для повторной привязки звука после перерисовки (A3).
        previewKey: key,
      },
      "aria-label": "Прослушать поток: " + record.name,
      "aria-pressed": "false",
      title: "Прослушать поток",
    });
    previewButton.addEventListener("click", function () {
      togglePreview(record, key, previewButton);
    });

    const badges = dom.el("span", { class: "search-card__badges" },
      record.providers.map(function (provider) {
        return dom.el("span", { class: "station-row__group", text: provider.label });
      })
    );

    const metaParts = [];
    if (record.bitrates.length) {
      metaParts.push(record.bitrates.join(" · ") + " kbps");
    } else {
      metaParts.push("битрейт не указан");
    }
    const country = record.country || providersConfig.countryName(record.countryCode);
    if (country) metaParts.push(country);
    if (record.genre) metaParts.push(record.genre);

    const extraParts = [];
    if (record.language) extraParts.push("язык: " + languageLabel(record.language));
    if (record.codec) extraParts.push(record.codec.toUpperCase());
    if (record.sources.length > 1) {
      extraParts.push(record.sources.length + " " + utils.pluralRu(record.sources.length, "source"));
    }

    const dot = dom.el("span", {
      class: "health-dot",
      "data-health": health.state,
      role: "img",
      title: health.title,
      "aria-label": health.title,
    });

    const addButton = dom.el("button", {
      class: "btn btn-primary btn-sm search-card__add",
      type: "button",
      "data-search-add": "",
      "data-search-index": String(index),
      title: "Добавить в коллекцию",
      "aria-label": "Добавить станцию " + record.name,
    },
      dom.el("span", { "aria-hidden": "true", text: "➕" }),
      dom.el("span", { class: "search-card__add-label", text: "Добавить" })
    );

    const addToggle = dom.el("button", {
      class: "btn btn-primary btn-sm search-card__add-toggle",
      type: "button",
      "data-search-add-toggle": "",
      "data-search-index": String(index),
      title: "Добавить в группу",
      "aria-label": "Добавить в группу",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
    },
      dom.el("span", { "aria-hidden": "true", text: "▾" })
    );

    const addGroup = dom.el("div", { class: "search-card__add-group" }, addButton, addToggle);

    const existing = MR.radioSearch.findStationByRecord(record);
    setButtonAdded(addButton, record, Boolean(existing));

    const card = dom.el("li", {
      class: "search-card",
      "data-search-url": key,
      "data-search-index": String(index),
    },
      dom.el("div", { class: "search-card__main" },
        dom.el("div", { class: "search-card__head" },
          dom.el("span", { class: "search-card__name", text: record.name, title: record.name }),
          badges
        ),
        dom.el("p", { class: "search-card__meta", text: metaParts.join(" · ") }),
        extraParts.length
          ? dom.el("p", { class: "search-card__extra", text: extraParts.join(" · ") })
          : null
      ),
      dom.el("div", { class: "search-card__side" }, dot, previewButton, addGroup)
    );

    state.cardNodes.set(key, {
      card: card,
      dot: dot,
      button: addButton,
      toggle: addToggle,
      record: record,
    });

    return card;
  }

  function appendSkeletons() {
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < 4; index += 1) {
      fragment.appendChild(dom.el("li", {
        class: "search-card search-card--skeleton",
        "aria-hidden": "true",
      },
        dom.el("span", { class: "search-skeleton__line search-skeleton__line--title" }),
        dom.el("span", { class: "search-skeleton__line search-skeleton__line--meta" })
      ));
    }
    resultsList.appendChild(fragment);
  }

  /* ------------------------------------------------------------------------
     Рендер
     ------------------------------------------------------------------------ */

  function render() {
    if (!resultsList) return;

    // Догрузка каталога перестраивает карточки, но не должна обрывать
    // прослушивание: если результат превью (ключ + URL) остался в выдаче,
    // звук продолжается без паузы — перепривязывается только кнопка.
    // Иначе (результат исчез) — штатный stopPreview. Новый запрос и закрытие
    // панели гасят звук отдельно (runSearch/cleanupSearch).
    const keep = previewAudio && previewKey && !previewAudio.paused
      ? { key: previewKey, url: previewAudio.currentSrc || previewAudio.src || "" }
      : null;
    let keepRecord = null;
    if (keep && keep.url) {
      keepRecord = state.results.find(function (item) {
        return cardKey(item) === keep.key;
      }) || null;
      if (keepRecord && recordStreamUrl(keepRecord) !== keep.url) keepRecord = null;
    }

    if (!keepRecord) stopPreview();
    closeGroupMenu({ refocus: false });

    viewButtons.forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.searchView === state.view));
    });
    resultsList.classList.toggle("search-results--grid", state.view === "grid");

    const count = state.results.length;
    if (countLabel) {
      countLabel.textContent = count + " " + utils.pluralRu(count, "station");
    }

    resultsList.innerHTML = "";
    state.cardNodes.clear();

    if (state.loading && count === 0) {
      appendSkeletons();
    } else {
      const fragment = document.createDocumentFragment();
      state.results.forEach(function (record, index) {
        fragment.appendChild(createCard(record, index));
      });
      resultsList.appendChild(fragment);
    }

    // Результат остался в выдаче — продолжаем тот же Audio: привязываем
    // звук к новой кнопке (по data-preview-key), не создавая второй Audio
    // и не стартуя поток заново. Владение арбитражем не менялось: прежний
    // previewOwner остаётся у арбитра — новый объект вызвал бы stop()
    // прежнего владельца и заглушил продолжающийся звук.
    if (keepRecord) {
      const button = resultsList.querySelector('[data-preview-key="' + cssEscape(keep.key) + '"]');
      if (button) {
        previewButton = button;
        previewKey = keep.key;
        if (!previewOwner) {
          previewOwner = createPreviewOwner();
          const arbiter = audioArbiter();
          if (arbiter) arbiter.beginAudibleSession(previewOwner);
        }
        setPreviewButton(button, true);
      }
    }

    if (emptyNode) {
      emptyNode.hidden = count > 0 || (state.loading && count === 0);
      if (!emptyNode.hidden) {
        const title = emptyNode.querySelector(".empty-state__title");
        const text = emptyNode.querySelector(".empty-state__text");
        if (state.errors.length) {
          if (title) title.textContent = "Каталоги не ответили";
          if (text) text.textContent = "Проверьте сеть и попробуйте ещё раз. Встроенный каталог не нашёл совпадений.";
        } else {
          if (title) title.textContent = "Ничего не найдено";
          if (text) text.textContent = "Попробуйте изменить название, страну или жанр.";
        }
      }
    }

    if (statusNode) {
      statusNode.hidden = !state.loading;
      statusNode.textContent = state.loading
        ? (count ? "Дополняем результаты…" : "Поиск по каталогам…")
        : "";
    }

    if (errorNode) {
      errorNode.hidden = state.errors.length === 0;
      if (state.errors.length) {
        errorNode.textContent = "Не ответили: " +
          state.errors.map(function (item) { return item.label; }).join(", ") +
          ". Показаны результаты встроенного каталога и ответивших сервисов.";
      }
    }

    // Кнопка ручной перепроверки появляется вместе с карточками результатов.
    syncRecheckVisibility();

    observeCards();
  }

  /* ------------------------------------------------------------------------
     Проверка видимых карточек
     ------------------------------------------------------------------------ */

  /** Сколько живёт отметка health в карточке поиска, прежде чем её перепроверить. */
  const HEALTH_TTL = 60000;

  function setHealth(key, info) {
    info.at = Date.now();
    state.health.set(key, info);
    const item = state.cardNodes.get(key);
    if (!item || !item.dot) return;
    item.dot.dataset.health = info.state;
    item.dot.title = info.title;
    item.dot.setAttribute("aria-label", info.title);
  }

  /** Сводка по видимой карточке из результата probeStation. */
  function healthFromProbe(record, result) {
    const best = record.bitrates.length ? Math.max.apply(null, record.bitrates) : 0;
    if (result.state === "online") {
      return {
        state: "online",
        title: "Поток отвечает" + (best ? " · до " + best + " kbps" : ""),
      };
    }
    if (result.state === "fallback") {
      return { state: "fallback", title: "Основной поток не отвечает, доступен резервный" };
    }
    if (result.state === "offline") {
      return { state: "offline", title: result.title || "Потоки не отвечают" };
    }
    return { state: "unknown", title: result.title || "Не удалось проверить поток" };
  }

  /**
   * Поиск открыт и виден: модалкой (режим «Карточек») или контентным
   * слоем «Пульта» (B10). Заменяет прямую проверку MR.modal.isOpen.
   */
  function isSearchVisible() {
    if (!modal || !state.open) return false;
    if (panelMode) {
      return Boolean(MR.layouts && typeof MR.layouts.route === "function" &&
        MR.layouts.route("isPanelOpen", "search"));
    }
    return !MR.modal || Boolean(MR.modal.isOpen(modal));
  }

  /**
   * Ручная перепроверка всех видимых карточек: как авто-проба видимых, но
   * всегда с refresh: true — мимо кеша проб в MR.radioSearch.
   */
  function runRecheck() {
    if (!state.open || !isSearchVisible()) return;
    if (!MR.radioSearch || typeof MR.radioSearch.probeStation !== "function") return;

    // Единый гейт с авто-пробами и предпрослушиванием: в минималистичном
    // режиме проверок и сетевых запросов нет.
    if (store.isPerfModeActive()) {
      store.emit("notice", {
        level: "info",
        message: "В минималистичном режиме проверки отключены.",
      });
      return;
    }

    // Повторный клик не плодит параллельных прогонов.
    if (state.rechecking) return;

    const entries = Array.from(state.cardNodes.values()).filter(function (item) {
      return item.card && item.card.isConnected && item.record;
    });
    if (!entries.length) return;

    if (state.recheckController) state.recheckController.abort();
    state.recheckController = typeof global.AbortController === "function"
      ? new AbortController()
      : null;
    state.rechecking = true;
    renderRecheck();

    const seq = state.seq;
    const signal = state.recheckController ? state.recheckController.signal : undefined;

    const probes = entries.map(function (item) {
      const key = cardKey(item.record);
      // Сразу показываем «Проверяется…» и снимаем устаревшую отметку.
      state.probing.add(key);
      setHealth(key, { state: "checking", title: "Проверяется…" });

      return MR.radioSearch.probeStation(item.record, { signal: signal, refresh: true })
        .then(function (result) {
          state.probing.delete(key);
          if (!state.open || seq !== state.seq) return;
          if (!result || result.aborted) {
            setHealth(key, { state: "unknown", title: "Проверка отменена" });
            return;
          }
          setHealth(key, healthFromProbe(item.record, result));
        })
        .catch(function () {
          state.probing.delete(key);
          if (!state.open || seq !== state.seq) return;
          setHealth(key, { state: "unknown", title: "Не удалось проверить поток" });
        });
    });

    const done = function () {
      if (seq !== state.seq) return;
      state.rechecking = false;
      state.recheckController = null;
      renderRecheck();
    };
    Promise.all(probes).then(done, done);
  }

  function cancelRecheck() {
    if (state.recheckController) state.recheckController.abort();
    state.recheckController = null;
    state.rechecking = false;
    renderRecheck();
  }

  /** Спиннер-состояние кнопки перепроверки: disabled на время прогона. */
  function renderRecheck() {
    if (!recheckButton) return;
    recheckButton.disabled = state.rechecking;
    recheckButton.classList.toggle("is-busy", state.rechecking);
    const label = recheckButton.querySelector(".search-recheck__label");
    if (label) label.textContent = state.rechecking ? "Проверка…" : "Проверить видимые";
    recheckButton.setAttribute(
      "aria-label",
      state.rechecking ? "Идёт проверка видимых станций" : "Перепроверить видимые станции"
    );
  }

  /** Видимость кнопки: минималистичный режим и пустой список её скрывают. */
  function syncRecheckVisibility() {
    if (!recheckButton) return;
    recheckButton.hidden = store.isPerfModeActive() || !state.cardNodes.size;
  }

  function maybeProbe(record, key) {
    const known = state.health.get(key);
    const expired = known && Date.now() - (known.at || 0) >= HEALTH_TTL;
    if (known && !expired && known.state !== "checking") return;
    if (state.probing.has(key)) return;

    state.probing.add(key);
    setHealth(key, { state: "checking", title: "Проверяется…" });

    const signal = state.healthController ? state.healthController.signal : undefined;
    const seq = state.seq;
    MR.radioSearch.probeStation(record, { signal: signal, refresh: Boolean(expired) }).then(function (result) {
      if (!state.open || seq !== state.seq) return;
      state.probing.delete(key);
      if (!result || result.aborted) {
        // Не оставляем «Проверяется…» навсегда: при возврате/новом поиске
        // карточка проверится снова.
        setHealth(key, { state: "unknown", title: "Проверка отменена" });
        return;
      }
      setHealth(key, result);
    }).catch(function () {
      if (!state.open || seq !== state.seq) return;
      state.probing.delete(key);
      setHealth(key, { state: "unknown", title: "Не удалось проверить поток" });
    });
  }

  /**
   * Корень прокрутки для наблюдения видимых карточек: в модалке это
   * .modal__body, в слое «Пульта» прокрутку держит .pult-layer__body
   * (B10) — панель поиска целиком не скроллится.
   */
  function scrollRoot() {
    if (panelMode && modalPanel && typeof modalPanel.closest === "function") {
      const layer = modalPanel.closest(".pult-panel-layer");
      const body = layer ? layer.querySelector(".pult-layer__body") : null;
      if (body) return body;
    }
    return modalBody;
  }

  function observeCards() {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    if (!state.open || !state.cardNodes.size) return;

    const entries = Array.from(state.cardNodes.entries());

    if (typeof global.IntersectionObserver !== "function") {
      entries.slice(0, PROBE_FALLBACK_LIMIT).forEach(function (entry) {
        maybeProbe(entry[1].record, entry[0]);
      });
      return;
    }

    state.observer = new global.IntersectionObserver(function (records) {
      records.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        const key = entry.target.dataset.searchUrl;
        const item = state.cardNodes.get(key);
        if (!item) return;
        state.observer.unobserve(entry.target);
        maybeProbe(item.record, key);
      });
    }, {
      root: scrollRoot(),
      rootMargin: "120px",
    });

    entries.forEach(function (entry) {
      state.observer.observe(entry[1].card);
    });
  }

  function syncAddedStates() {
    state.cardNodes.forEach(function (item) {
      const existing = MR.radioSearch.findStationByRecord(item.record);
      setButtonAdded(item.button, item.record, Boolean(existing));
    });
  }

  /* ------------------------------------------------------------------------
     Меню выбора группы (правая часть разделённой кнопки)
     ------------------------------------------------------------------------ */

  const MENU_GAP = 6;
  const MENU_EDGE = 8;

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  /**
   * №14 (F13): локальная сверка имён — через общий нормализатор поиска
   * (нижний регистр, ё→е), как во всех локальных матчерах коллекции.
   * Серверные запросы каталогов не меняются.
   */
  function normalizeStationName(name) {
    return utils.normalizeSearchText(name).trim();
  }

  /**
   * Станция в коллекции: сначала по пересечению URL, затем по названию —
   * каталоги иногда отдают тот же поток по другому адресу.
   */
  function findStationForRecord(record) {
    const byUrl = MR.radioSearch.findStationByRecord(record);
    if (byUrl) return byUrl;

    const name = normalizeStationName(record && record.name);
    if (!name) return null;

    return store.state.stations.find(function (station) {
      return normalizeStationName(station.name) === name;
    }) || null;
  }

  function ensureGroupMenu() {
    if (addMenu && addMenu.isConnected) return addMenu;

    // B10: в режиме слоя меню позиционируется внутри перенесённой панели.
    addMenuPanel = (panelMode ? modalPanel : null) ||
      (modal && modal.querySelector(".modal__panel")) || modal;
    addMenu = dom.el("div", {
      class: "search-add-menu",
      role: "menu",
      "aria-label": "Группы станций",
      hidden: true,
    });

    addMenu.addEventListener("click", onGroupMenuClick);
    addMenu.addEventListener("keydown", onGroupMenuKeydown);
    addMenuPanel.appendChild(addMenu);
    return addMenu;
  }

  function createGroupMenuItem(options) {
    const opts = options || {};
    const classes = ["search-add-menu__item"];
    if (opts.current) classes.push("is-current");
    if (opts.create) classes.push("search-add-menu__item--create");

    return dom.el("button", {
      class: classes.join(" "),
      type: "button",
      role: "menuitem",
      dataset: opts.dataset || {},
      disabled: opts.disabled ? true : null,
      "aria-current": opts.current ? "true" : null,
    },
      opts.current
        ? dom.el("span", { class: "search-add-menu__check", "aria-hidden": "true", text: "✓" })
        : null,
      dom.el("span", { class: "search-add-menu__label", text: opts.label || "" }),
      opts.count === undefined || opts.count === null
        ? null
        : dom.el("span", { class: "search-add-menu__count", text: String(opts.count) })
    );
  }

  function fillGroupMenu(currentGroupId) {
    clearNode(addMenu);

    const groups = (store.state.groups || []).slice().sort(function (a, b) {
      return a.name.localeCompare(b.name, "ru");
    });

    addMenu.appendChild(createGroupMenuItem({
      dataset: { groupOption: "" },
      label: "Без группы",
      current: !currentGroupId,
    }));

    if (!groups.length) {
      addMenu.appendChild(dom.el("button", {
        class: "search-add-menu__item is-disabled",
        type: "button",
        role: "menuitem",
        disabled: true,
        "aria-disabled": "true",
        text: "Групп пока нет",
      }));
    } else {
      groups.forEach(function (group) {
        addMenu.appendChild(createGroupMenuItem({
          dataset: { groupOption: group.id },
          label: group.name,
          count: group.stationIds.length,
          current: group.id === currentGroupId,
        }));
      });
    }

    addMenu.appendChild(dom.el("div", { class: "search-add-menu__sep", role: "separator" }));
    addMenu.appendChild(createGroupMenuItem({
      dataset: { groupCreate: "" },
      label: "Создать группу…",
      create: true,
    }));
  }

  function menuItems() {
    if (!addMenu) return [];
    return Array.prototype.slice.call(addMenu.querySelectorAll('[role="menuitem"]'))
      .filter(function (node) { return node.tagName === "BUTTON" && !node.disabled; });
  }

  function positionGroupMenu(button) {
    const panel = addMenuPanel;
    if (!panel || !button) return;

    const panelRect = panel.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();
    const width = addMenu.offsetWidth;
    const height = addMenu.offsetHeight;
    const maxLeft = Math.max(MENU_EDGE, panel.clientWidth - width - MENU_EDGE);

    let left = utils.clamp(buttonRect.right - panelRect.left - width, MENU_EDGE, maxLeft);
    let top = buttonRect.bottom - panelRect.top + MENU_GAP;

    const bottomLimit = panel.clientHeight - MENU_EDGE;
    if (top + height > bottomLimit) {
      const above = buttonRect.top - panelRect.top - height - MENU_GAP;
      top = above >= MENU_EDGE ? above : Math.max(MENU_EDGE, bottomLimit - height);
    }

    addMenu.style.left = Math.round(left) + "px";
    addMenu.style.top = Math.round(top) + "px";
  }

  function closeGroupMenu(options) {
    const opts = options || {};
    const context = menuContext;
    menuContext = null;

    if (!addMenu || addMenu.hidden) return;

    addMenu.hidden = true;
    if (context && context.button) {
      context.button.setAttribute("aria-expanded", "false");
      if (opts.refocus) {
        try { context.button.focus({ preventScroll: true }); } catch (error) { /* noop */ }
      }
    }
  }

  function openGroupMenu(button, index) {
    const record = state.results[index];
    if (!button || !record) return;

    closeGroupMenu({ refocus: false });
    ensureGroupMenu();

    const existing = findStationForRecord(record);
    const currentGroup = existing ? store.getGroupOfStation(existing.id) : null;
    fillGroupMenu(currentGroup ? currentGroup.id : "");

    menuContext = { button: button, index: index, record: record };
    button.setAttribute("aria-expanded", "true");
    addMenu.hidden = false;
    positionGroupMenu(button);

    const first = menuItems()[0];
    if (first) {
      try { first.focus({ preventScroll: true }); } catch (error) { first.focus(); }
    }
  }

  function toggleGroupMenu(button, index) {
    if (menuContext && menuContext.button === button && addMenu && !addMenu.hidden) {
      closeGroupMenu({ refocus: true });
      return;
    }
    openGroupMenu(button, index);
  }

  function groupMenuItemFromEvent(event) {
    const target = event.target;
    if (!target || typeof target.closest !== "function") return null;
    return target.closest("[data-group-option], [data-group-create]");
  }

  function onGroupMenuClick(event) {
    const item = groupMenuItemFromEvent(event);
    if (!item || !addMenu || !addMenu.contains(item) || item.disabled) return;

    event.preventDefault();

    if (item.hasAttribute("data-group-create")) {
      // Меню закрываем до открытия редактора и сразу уводим фокус из него:
      // модалка запоминает текущий activeElement и вернёт фокус туда при
      // закрытии. Фокус в скрытом списке потеряется вместе с меню.
      const toggle = menuContext ? menuContext.button : null;
      closeGroupMenu({ refocus: false });
      if (toggle && typeof toggle.focus === "function") {
        try { toggle.focus({ preventScroll: true }); } catch (error) { toggle.focus(); }
      }
      // B02: команда сама выбирает редактор — модалку «Карточек» или
      // режим редактирования в основной панели «Пульта».
      MR.commands.run("group:create");
      return;
    }

    const context = menuContext;
    if (!context) {
      closeGroupMenu({ refocus: false });
      return;
    }

    applyGroupChoice(context, item.getAttribute("data-group-option") || null);
  }

  function onGroupMenuKeydown(event) {
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
    if (keys.indexOf(event.key) === -1) return;
    if (!addMenu || addMenu.hidden) return;

    const items = menuItems();
    if (!items.length) return;

    event.preventDefault();
    const current = items.indexOf(document.activeElement);
    let next = current;

    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
    else if (event.key === "ArrowUp") next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;

    const target = items[next];
    if (target) target.focus();
  }

  function onDocumentKeydown(event) {
    if (event.key !== "Escape") return;
    if (!addMenu || addMenu.hidden) return;
    // Меню перехватывает Esc раньше модалки: она не должна закрываться.
    event.preventDefault();
    event.stopImmediatePropagation();
    closeGroupMenu({ refocus: true });
  }

  function onDocumentClick(event) {
    if (!addMenu || addMenu.hidden) return;
    const target = event.target;
    if (!(target instanceof global.Element)) return;
    if (addMenu.contains(target)) return;
    if (target.closest("[data-search-add-toggle]")) return;
    closeGroupMenu({ refocus: false });
  }

  function onViewportChange() {
    closeGroupMenu({ refocus: false });
  }

  function onPanelScroll(event) {
    if (!addMenu || addMenu.hidden) return;
    if (addMenu.contains(event.target)) return;
    closeGroupMenu({ refocus: false });
  }

  /* ------------------------------------------------------------------------
     Поиск
     ------------------------------------------------------------------------ */

  function runSearch() {
    if (!state.open) return;

    if (state.controller) state.controller.abort();
    if (state.healthController) state.healthController.abort();
    // Новый запрос гасит превью: результаты и их URL устарели вместе с seq.
    stopPreview();
    // Новый поиск отменяет ручную перепроверку: её результаты устарели.
    cancelRecheck();
    state.controller = new AbortController();
    state.healthController = new AbortController();
    state.seq += 1;
    const seq = state.seq;

    state.loading = true;
    state.errors = [];
    state.results = [];
    state.probing.clear();
    // Новый поиск проверяет карточки заново: старые отметки health не липнут.
    state.health.clear();
    render();

    const filters = collectFilters();

    MR.radioSearch.search(filters, {
      signal: state.controller.signal,
      onBatch: function (batch) {
        if (seq !== state.seq) return;
        state.results = batch.results || [];
        if (batch.error) addError(batch.error);
        render();
      },
      onDone: function (payload) {
        if (seq !== state.seq) return;
        state.loading = false;
        state.results = payload.results || state.results;
        state.errors = payload.errors || state.errors;
        render();
      },
    }).then(function (payload) {
      if (seq !== state.seq) return;
      if (payload && !payload.aborted && state.loading) {
        state.loading = false;
        state.results = payload.results || state.results;
        state.errors = payload.errors || state.errors;
        render();
      }
    }).catch(function () {
      if (seq !== state.seq) return;
      state.loading = false;
      render();
    });
  }

  const debouncedSearch = utils.debounce(runSearch, SEARCH_DEBOUNCE);

  /* ------------------------------------------------------------------------
     Добавление
     ------------------------------------------------------------------------ */

  function addErrorMessage(errors) {
    const map = errors || {};
    return map.general || map.name || map.sources ||
      Object.keys(map).map(function (key) { return map[key]; })[0] ||
      "Не удалось добавить станцию.";
  }

  function addResult(index) {
    const record = state.results[index];
    if (!record) return;

    const result = MR.radioSearch.addRecord(record);

    if (result.ok) {
      MR.toast.success("Станция «" + result.station.name + "» добавлена.", { timeout: 2800 });
      syncAddedStates();
      return;
    }

    if (result.reason === "exists") {
      MR.toast.info("Станция «" + result.station.name + "» уже добавлена.");
      syncAddedStates();
      return;
    }

    MR.toast.error(addErrorMessage(result.errors));
  }

  /** Вход в store.addStation для записи каталога — как в radio-search, плюс группа. */
  function buildStationInput(record, groupId) {
    const limits = (MR.config && MR.config.audio) || {};
    const maxSources = limits.maxSources || 6;
    const sources = (record.sources || []).slice(0, maxSources).map(function (source) {
      return { url: source.url, bitrate: source.bitrate || 0 };
    });

    return {
      name: record.name,
      emoji: "🎧",
      genre: record.genre,
      sources: sources,
      groupId: groupId || "",
    };
  }

  /**
   * Пункт меню выбран: станция либо добавляется сразу в группу, либо
   * (если уже есть в коллекции) переносится — без дубликата.
   */
  function applyGroupChoice(context, groupId) {
    const record = context.record;
    const group = groupId ? store.getGroup(groupId) : null;

    if (groupId && !group) {
      MR.toast.error("Группа не найдена — возможно, её уже удалили.");
      syncAddedStates();
      closeGroupMenu({ refocus: false });
      return;
    }

    const existing = findStationForRecord(record);

    if (existing) {
      const previousGroup = store.getGroupOfStation(existing.id);
      const assigned = store.assignStationToGroup(existing.id, groupId);
      if (!assigned) {
        MR.toast.error("Не удалось изменить группу станции.");
      } else if (group) {
        MR.toast.success("Добавлено в группу «" + group.name + "».", { timeout: 2800 });
      } else if (previousGroup) {
        MR.toast.success("Станция «" + existing.name + "» убрана из группы.", { timeout: 2800 });
      } else {
        MR.toast.info("Станция «" + existing.name + "» уже без группы.");
      }
      syncAddedStates();
      closeGroupMenu({ refocus: true });
      return;
    }

    const result = store.addStation(buildStationInput(record, groupId));
    if (result.ok) {
      MR.toast.success(
        group
          ? "Добавлено в группу «" + group.name + "»."
          : "Станция «" + result.station.name + "» добавлена.",
        { timeout: 2800 }
      );
      syncAddedStates();
      closeGroupMenu({ refocus: true });
      return;
    }

    MR.toast.error(addErrorMessage(result.errors));
    closeGroupMenu({ refocus: false });
  }

  /* ------------------------------------------------------------------------
     Открытие и закрытие
     ------------------------------------------------------------------------ */

  function cleanupSearch() {
    state.open = false;
    state.seq += 1;

    closeGroupMenu({ refocus: false });
    closeSearchDropdowns(false);
    stopPreview();

    if (state.controller) state.controller.abort();
    if (state.healthController) state.healthController.abort();
    state.controller = null;
    state.healthController = null;

    // Ручная перепроверка: отменяем сигнал, не трогая уже идущие пробы.
    if (state.recheckController) state.recheckController.abort();
    state.recheckController = null;
    state.rechecking = false;
    renderRecheck();

    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }

    state.probing.clear();
    state.health.clear();
    state.cardNodes.clear();
  }

  /**
   * B10: поиск открыт контентным слоем «Пульта»? Доступность самого слоя
   * T13: capability panelHost + живой активный адаптер; сам слой открывает
   * openPanelLayer() через route("openPanel", spec).
   */
  function pultLayerAvailable() {
    const layouts = MR.layouts;
    if (!layouts || typeof layouts.capabilities !== "function" || !modalPanel) return false;
    if (!layouts.capabilities().panelHost) return false;
    return Boolean(typeof layouts.active === "function" && layouts.active());
  }

  /**
   * B10: контентный слой основной панели «Пульта». Физический перенос
   * .modal__panel модалки поиска в .pult-layer__body (паттерн MR.domHost
   * из pult/index.js: снимок позиции, класс встраивания, возврат при
   * закрытии). Модалка #modal-search остаётся скрытой у себя в DOM — поиск
   * «живёт» в слое, плеер и строка состояния остаются кликабельными.
   */
  function openPanelLayer() {
    panelMode = true;

    const opened = Boolean(MR.layouts && typeof MR.layouts.route === "function" &&
      MR.layouts.route("openPanel", {
        id: "search",
        title: "Поиск станций",
        subtitle: "Каталоги интернет-радио",
        // B09: поиск занимает всю ширину #pult-main, а не «плавающую»
        // колонку 912px, как редактор группы или «Источники и сеть».
        wide: true,
        // 3.21.1: «Назад»/Esc возвращают слой-источник (страницу, редактор
        // группы, категорию, плавающую панель) через стек Pult.panels.
        returns: true,
        mount: function (body) {
          if (!MR.domHost || !body) return;
          MR.domHost.mount({
            id: "search",
            nodeOrFactory: modalPanel,
            host: body,
            className: "pult-embedded-panel",
          });
          // Класс панели поиска — поверх переноса; domHost восстановит
          // class целиком при unmount.
          modalPanel.classList.add("pult-search-panel");
        },
        onClose: function () {
          returnPanelToModal();
          panelMode = false;
          cleanupSearch();
        },
      }));

    if (!opened) {
      panelMode = false;
      return false;
    }
    return true;
  }

  /**
   * B10: возврат .modal__panel на прежнее место в модалке (вызывается при
   * закрытии слоя — как onClose, так и снятие слоя контроллером).
   */
  function returnPanelToModal() {
    if (addMenu && addMenu.parentNode) addMenu.parentNode.removeChild(addMenu);
    addMenuPanel = null;

    if (!modalPanel || !MR.domHost) return;
    if (MR.domHost.isMounted("search")) MR.domHost.unmount("search");
  }

  function openPanel() {
    if (!modal) return;

    if (store.isPerfModeActive()) {
      store.emit("notice", {
        level: "info",
        message: "В минималистичном режиме поиск по каталогам отключён.",
      });
      return;
    }

    // B10: «Пульт» — контентный слой; «Карточки» и недоступный слой — модалка.
    if (pultLayerAvailable()) {
      if (panelMode || (MR.layouts && typeof MR.layouts.route === "function" &&
          MR.layouts.route("isPanelOpen", "search"))) {
        if (queryInput) queryInput.focus();
        return;
      }
      state.open = true;
      populateSelects();
      if (openPanelLayer()) runSearch();
      else openModal();
      return;
    }

    openModal();
  }

  function openModal() {
    if (MR.modal.isOpen(modal)) {
      if (queryInput) queryInput.focus();
      return;
    }

    panelMode = false;
    state.open = true;
    populateSelects();
    MR.modal.open(modal, {
      initialFocus: queryInput || undefined,
      onClose: function () {
        panelMode = false;
        cleanupSearch();
      },
    });
    runSearch();
  }

  /**
   * Закрытие изнутри: кнопка «✕»/Esc в модалке или прямой вызов API.
   * B10: в «Пульте» закрывает СЛОЙ (модуль продолжает «думать», что
   * закрывает модалку, — cleanup выполнит onClose слоя).
   */
  function closePanel() {
    if (panelMode) {
      if (MR.layouts && typeof MR.layouts.route === "function") {
        MR.layouts.route("closePanel");
      }
      return;
    }
    if (modal) MR.modal.close(modal);
  }

  function resetFilters() {
    if (queryInput) queryInput.value = "";
    if (genreInput) genreInput.value = "";
    if (countrySelect) countrySelect.value = "";
    if (languageSelect) languageSelect.value = "";
    // BUG[3]/BUG[10]: подписи триггеров должны следовать за сброшенными значениями.
    syncSearchDropdowns();
    runSearch();
    if (queryInput) queryInput.focus();
  }

  /* ------------------------------------------------------------------------
     Инициализация
     ------------------------------------------------------------------------ */

  function init() {
    modal = dom.$("#modal-search");
    if (!modal) return;

    modalBody = modal.querySelector(".modal__body");
    modalPanel = modal.querySelector(".modal__panel") || modal;
    queryInput = dom.$("#search-query", modal);
    countrySelect = dom.$("#search-country", modal);
    genreInput = dom.$("#search-genre", modal);
    languageSelect = dom.$("#search-language", modal);
    resultsList = dom.$("#search-results", modal);
    emptyNode = dom.$("#search-empty", modal);
    countLabel = dom.$("#search-count", modal);
    statusNode = dom.$("#search-status", modal);
    errorNode = dom.$("#search-error", modal);
    clearButton = dom.$("#search-clear", modal);
    recheckButton = dom.$("#search-recheck", modal);
    viewButtons = dom.$$("[data-search-view]", modal);

    populateSelects();

    // BUG[3]/BUG[10]: кастомные дропдауны «Страна» и «Язык» над скрытыми
    // нативными select.
    setupSearchDropdowns();

    MR.commands.register("search:open", openPanel);

    // B10: в слое «Пульта» кнопка «✕» панели не всплывает до #modal-search,
    // поэтому закрываем слой сами (в модалке её закрывает modal.js).
    if (modalPanel) {
      modalPanel.addEventListener("click", function (event) {
        if (!panelMode) return;
        const trigger = event.target && event.target.closest
          ? event.target.closest("[data-close-modal]")
          : null;
        if (trigger && modalPanel.contains(trigger)) {
          event.stopPropagation();
          closePanel();
        }
      });
    }

    if (queryInput) queryInput.addEventListener("input", debouncedSearch);
    if (genreInput) genreInput.addEventListener("input", debouncedSearch);
    if (countrySelect) countrySelect.addEventListener("change", runSearch);
    if (languageSelect) languageSelect.addEventListener("change", runSearch);
    if (clearButton) clearButton.addEventListener("click", resetFilters);
    if (recheckButton) recheckButton.addEventListener("click", runRecheck);

    // Минималистичный режим: кнопка перепроверки скрывается/появляется.
    offUi = store.on("ui", syncRecheckVisibility);

    viewButtons.forEach(function (button) {
      button.addEventListener("click", function () {
        state.view = button.dataset.searchView === "grid" ? "grid" : "list";
        render();
      });
    });

    if (resultsList) {
      resultsList.addEventListener("click", function (event) {
        const toggle = event.target.closest("[data-search-add-toggle]");
        if (toggle && !toggle.disabled) {
          toggleGroupMenu(toggle, Number(toggle.dataset.searchIndex));
          return;
        }

        const button = event.target.closest("[data-search-add]");
        if (!button || button.disabled) return;
        addResult(Number(button.dataset.searchIndex));
      });
    }

    // Esc и клик вне: слушатели ставятся до открытия модалки, поэтому
    // перехватывают Esc раньше её собственного обработчика.
    documentOffs.push(dom.on(document, "keydown", onDocumentKeydown, true));
    documentOffs.push(dom.on(document, "click", onDocumentClick));
    documentOffs.push(dom.on(global, "resize", onViewportChange));
    // BUG[3]/BUG[10]: те же события для кастомных дропдаунов фильтров.
    documentOffs.push(dom.on(document, "keydown", onSearchDropdownKeydown, true));
    documentOffs.push(dom.on(document, "click", onSearchDropdownDocumentClick));
    documentOffs.push(dom.on(global, "resize", onSearchDropdownViewportChange));
    // B10: capture на документе ловит прокрутку и модального .modal__body,
    // и .pult-layer__body слоя «Пульта» (scroll не всплывает).
    documentOffs.push(dom.on(document, "scroll", onPanelScroll, true));
    documentOffs.push(dom.on(document, "scroll", onSearchDropdownPanelScroll, true));

    offStations = store.on("stations", syncAddedStates);
  }

  function dispose() {
    // B10: слой мог быть открыт — возвращаем панель на место.
    if (panelMode && MR.layouts && typeof MR.layouts.route === "function") {
      try { MR.layouts.route("closePanel"); } catch (error) { /* слой уже снят */ }
    }
    panelMode = false;
    teardownSearchDropdowns();
    returnPanelToModal();
    cleanupSearch();
    if (offStations) offStations();
    offStations = null;
    if (offUi) offUi();
    offUi = null;
    while (documentOffs.length) {
      const off = documentOffs.pop();
      if (typeof off === "function") off();
    }
    if (addMenu && addMenu.parentNode) addMenu.parentNode.removeChild(addMenu);
    addMenu = null;
    addMenuPanel = null;
    MR.radioSearch.dispose();
  }

  MR.stationSearch = {
    init: init,
    dispose: dispose,
    open: openPanel,
    close: closePanel,
    get isOpen() { return isSearchVisible(); },
    // B10: true — поиск открыт контентным слоем «Пульта», а не модалкой.
    get isPanelMode() { return Boolean(panelMode); },
  };
})(window);
