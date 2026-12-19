/**
 * ui/station-repair.js — кнопка «Найти потоки» в форме станции.
 *
 * Пользователь ввёл станцию вручную и знает только один адрес. Модуль ищет
 * ту же станцию по всем каталогам (services/radio-search.js), собирает
 * дополнительные потоки и с согласия пользователя дописывает их строками
 * в форму. В store ничего не пишется: сохранение делает штатная кнопка формы,
 * поэтому отрабатывает обычная проверка адресов, дублей и лимита источников.
 *
 * Если станция уже заполнена (config.audio.maxSources источников), окно
 * предлагает режим замены (F11): пользователь выбирает конкретную строку
 * существующего источника и один найденный поток. Выбранная замена меняет
 * только черновик формы (station-form.js::replaceSource): отмена сохраняет
 * прежний URL, сохранение заменяет ровно один источник без перестановки
 * остальных. Порядок и health остальных источников не затрагиваются.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;
  const config = MR.config;

  const MAX_CANDIDATES = 20;
  const PROBE_LIMIT = 12;

  const STATE_LABELS = {
    checking: "проверяется…",
    online: "отвечает",
    fallback: "отвечает",
    offline: "не отвечает",
    unknown: "не проверялся",
  };

  let button = null;
  let modal = null;
  let titleNode = null;
  let subtitleNode = null;
  let hintNode = null;
  let replaceSection = null;
  let oldList = null;
  let statusNode = null;
  let listNode = null;
  let submitButton = null;
  let originalLabel = "";

  const state = {
    open: false,
    running: false,
    stationName: "",
    /** id редактируемой станции (для health в выборе заменяемой строки). */
    stationId: null,
    /** Режим замены (F11): станция заполнена до maxSources. */
    replaceMode: false,
    /** Строки существующих источников черновика для выбора замены. */
    oldSources: [],
    /** Индекс выбранной для замены строки или null. */
    replaceIndex: null,
    candidates: [],
    controller: null,
    probeDone: 0,
    probeTotal: 0,
  };

  /* ------------------------------------------------------------------------
     Помощники
     ------------------------------------------------------------------------ */

  function hostOf(url) {
    try {
      return new URL(String(url)).hostname.replace(/^www\./i, "").toLowerCase();
    } catch (error) {
      return "";
    }
  }

  function bitrateLabel(bitrate) {
    return bitrate ? bitrate + " kbps" : "битрейт не указан";
  }

  function findCandidate(url) {
    return state.candidates.find(function (candidate) { return candidate.url === url; }) || null;
  }

  function setBusy(busy) {
    if (!button) return;
    button.disabled = Boolean(busy);
    if (busy) {
      button.setAttribute("aria-busy", "true");
      button.textContent = "Ищу…";
      return;
    }
    button.removeAttribute("aria-busy");
    button.textContent = originalLabel || "🔎 Найти потоки";
  }

  /* ------------------------------------------------------------------------
     Поиск той же станции
     ------------------------------------------------------------------------ */

  /** Точное совпадение нормализованного имени, иначе — вхождение (≤ 20). */
  function pickMatches(records, stationName) {
    const target = MR.radioSearch.normalizeName(stationName);
    if (!target) return [];

    const exact = [];
    const loose = [];

    (Array.isArray(records) ? records : []).forEach(function (record) {
      const name = MR.radioSearch.normalizeName(record && record.name);
      if (!name) return;
      if (name === target) {
        exact.push(record);
      } else if (target.length >= 3 && (name.indexOf(target) !== -1 || target.indexOf(name) !== -1)) {
        loose.push(record);
      }
    });

    return exact.length ? exact : loose.slice(0, MAX_CANDIDATES);
  }

  /** Что уже занято: адреса в форме и адреса других станций коллекции. */
  function collectContext(draft) {
    const formUrls = new Set();
    (draft.sources || []).forEach(function (source) {
      const url = String(source.url || "").trim();
      if (url) formUrls.add(url);
    });

    const foreign = new Map();
    store.state.stations.forEach(function (station) {
      if (station.id === draft.id) return;
      store.getStationSources(station).forEach(function (source) {
        if (!foreign.has(source.url)) foreign.set(source.url, station.name);
      });
    });

    return { formUrls: formUrls, foreign: foreign };
  }

  /**
   * Кандидаты для обоих режимов. Занятые адреса (в форме или у других станций)
   * не предлагаются: в режиме замены (F11) замена на уже существующий адрес
   * либо ничего не меняет, либо создаёт дубль и не пройдёт валидацию.
   */
  function extractCandidates(records, context) {
    const candidates = [];
    const seen = new Set();

    (Array.isArray(records) ? records : []).forEach(function (record) {
      (record.sources || []).forEach(function (source) {
        const url = String(source.url || "").trim();
        if (!utils.isHttpUrl(url)) return;
        if (context.formUrls.has(url)) return;
        if (context.foreign.has(url)) return;
        if (seen.has(url)) return;

        seen.add(url);
        const providerLabel = source.providerLabel ||
          (record.providers[0] && record.providers[0].label) ||
          "Каталог";

        candidates.push({
          url: url,
          bitrate: utils.clamp(utils.normalizeBitrate(source.bitrate), 0, config.audio.maxBitrate),
          providerLabel: providerLabel,
          stationName: record.name,
          domain: hostOf(url) || url,
          state: "unknown",
          title: STATE_LABELS.unknown,
          // В режиме замены выбор делает пользователь (один поток).
          selected: !state.replaceMode,
          node: null,
          checkbox: null,
          stateNode: null,
        });
      });
    });

    candidates.sort(function (a, b) {
      const diff = (b.bitrate || 0) - (a.bitrate || 0);
      return diff !== 0 ? diff : a.url.localeCompare(b.url);
    });

    return candidates.slice(0, MAX_CANDIDATES);
  }

  /* ------------------------------------------------------------------------
     Режим замены: список существующих источников (F11)
     ------------------------------------------------------------------------ */

  /** Строки существующих источников черновика, пригодные для замены. */
  function collectOldSources(draft) {
    const rows = [];
    (draft.sources || []).forEach(function (source, index) {
      const url = String(source.url || "").trim();
      if (!url) return;
      const bitrate = utils.normalizeBitrate(source.bitrate);
      rows.push({
        index: index,
        url: url,
        bitrate: bitrate,
        domain: hostOf(url) || url,
        node: null,
        input: null,
      });
    });
    return rows;
  }

  function paintOldSelection() {
    state.oldSources.forEach(function (row) {
      if (row.input) row.input.checked = state.replaceIndex === row.index;
      if (row.node) row.node.classList.toggle("is-selected", state.replaceIndex === row.index);
    });
  }

  function createOldItem(row, position, total) {
    const input = dom.el("input", {
      class: "repair-old__input",
      type: "radio",
      name: "repair-replace-target",
      attrs: {
        "aria-label": "Заменить источник " + position + " из " + total + ": " + row.domain,
      },
    });
    input.checked = state.replaceIndex === row.index;

    const item = dom.el("label", {
      class: "repair-old__item",
      "data-replace-index": String(row.index),
      title: row.url,
    },
      input,
      dom.el("div", { class: "repair-old__body" },
        dom.el("span", { class: "repair-old__url", text: row.domain }),
        dom.el("span", { class: "repair-old__bitrate", text: bitrateLabel(row.bitrate) })
      )
    );

    row.node = item;
    row.input = input;
    return item;
  }

  function renderOldList() {
    if (!oldList) return;
    oldList.innerHTML = "";
    state.oldSources.forEach(function (row, position) {
      oldList.appendChild(createOldItem(row, position + 1, state.oldSources.length));
    });
    paintOldSelection();
  }

  /** Индекс строки-цели замены: первый сбойный источник, иначе лучший. */
  function defaultReplaceIndex() {
    if (!state.oldSources.length) return null;

    const health = state.stationId ? store.getHealth(state.stationId) : null;
    const probes = health && Array.isArray(health.sources) ? health.sources : null;

    // Сбойный источник — по health, в порядке ввода; при отсутствии данных — null.
    if (probes) {
      for (let i = 0; i < state.oldSources.length; i += 1) {
        const row = state.oldSources[i];
        const probe = probes[row.index];
        if (probe && probe.ok === false) return row.index;
      }
    }

    return null;
  }

  function onOldListChange(event) {
    const input = event.target;
    if (!input || input.type !== "radio") return;
    const item = input.closest(".repair-old__item");
    if (!item) return;
    const index = Number(item.dataset.replaceIndex);
    if (!Number.isFinite(index)) return;

    state.replaceIndex = index;
    paintOldSelection();
    updateSubmitLabel();
  }

  /* ------------------------------------------------------------------------
     Модалка
     ------------------------------------------------------------------------ */

  function createItem(candidate) {
    const checkbox = dom.el("input", { type: "checkbox" });
    checkbox.checked = Boolean(candidate.selected);
    checkbox.setAttribute("aria-label", state.replaceMode
      ? "Заменить выбранный поток на " + candidate.domain
      : "Добавить поток " + candidate.domain);

    const stateNode = dom.el("div", {
      class: "repair-item__state",
      "data-state": candidate.state,
      title: candidate.title,
      text: STATE_LABELS[candidate.state] || STATE_LABELS.unknown,
    });

    const item = dom.el("label", {
      class: "check-item repair-item",
      "data-repair-url": candidate.url,
      title: candidate.url,
    },
      checkbox,
      dom.el("div", { class: "repair-item__body" },
        dom.el("div", { class: "repair-item__head" },
          dom.el("div", { class: "repair-item__provider", text: candidate.providerLabel }),
          dom.el("div", { class: "repair-item__bitrate", text: bitrateLabel(candidate.bitrate) }),
          stateNode
        ),
        dom.el("div", { class: "repair-item__url", text: candidate.domain })
      )
    );

    candidate.node = item;
    candidate.checkbox = checkbox;
    candidate.stateNode = stateNode;
    return item;
  }

  function renderList() {
    if (!listNode) return;
    listNode.innerHTML = "";
    state.candidates.forEach(function (candidate) {
      listNode.appendChild(createItem(candidate));
    });
    if (submitButton) submitButton.disabled = state.candidates.length === 0;
  }

  function paintState(candidate) {
    if (!candidate.stateNode) return;
    candidate.stateNode.dataset.state = candidate.state;
    candidate.stateNode.textContent = STATE_LABELS[candidate.state] || STATE_LABELS.unknown;
    candidate.stateNode.title = candidate.title || "";
  }

  function paintSelection(candidate) {
    if (candidate.checkbox) candidate.checkbox.checked = Boolean(candidate.selected);
  }

  function updateStatus(final) {
    if (!statusNode) return;
    if (!state.probeTotal) {
      statusNode.textContent = "";
      statusNode.hidden = true;
      return;
    }

    statusNode.hidden = false;
    if (!final) {
      statusNode.textContent = "Проверяем потоки… " +
        Math.min(state.probeDone, state.probeTotal) + " из " + state.probeTotal;
      return;
    }

    const online = state.candidates.filter(function (candidate) {
      return candidate.state === "online" || candidate.state === "fallback";
    }).length;

    statusNode.textContent = online
      ? "Отвечают " + online + " из " + state.probeTotal + ". Живые потоки — первыми в списке."
      : "Ни один поток не ответил — проверьте адреса перед сохранением.";
  }

  function onListChange(event) {
    const checkbox = event.target;
    if (!checkbox || checkbox.type !== "checkbox") return;
    const item = checkbox.closest(".repair-item");
    if (!item) return;
    const candidate = findCandidate(item.dataset.repairUrl);
    if (!candidate) return;

    candidate.selected = checkbox.checked;
    if (state.replaceMode) {
      // Одиночный выбор: отмеченный поток снимает отметку с остальных.
      state.candidates.forEach(function (other) {
        if (other !== candidate) other.selected = false;
        paintSelection(other);
      });
      updateSubmitLabel();
    }
  }

  function updateSubmitLabel() {
    if (!submitButton) return;
    if (state.replaceMode) {
      submitButton.textContent = "Заменить выбранный поток";
    } else {
      submitButton.textContent = "Добавить выбранные";
    }
  }

  /* ------------------------------------------------------------------------
     Проверка живости (пул и кеш — внутри radio-search)
     ------------------------------------------------------------------------ */

  function probeCandidate(candidate, signal) {
    candidate.state = "checking";
    candidate.title = STATE_LABELS.checking;
    paintState(candidate);

    MR.radioSearch.probeStation({
      name: candidate.stationName,
      sources: [{ url: candidate.url, bitrate: candidate.bitrate }],
    }, { signal: signal }).then(function (result) {
      if (!state.open) return;
      if (!result || result.aborted) {
        candidate.state = "unknown";
        candidate.title = STATE_LABELS.unknown;
      } else {
        candidate.state = result.state || "unknown";
        candidate.title = result.title || STATE_LABELS.unknown;
        if (candidate.state === "online" || candidate.state === "fallback") {
          if (!state.replaceMode || !anyCandidateSelected()) {
            candidate.selected = true;
          }
        } else if (candidate.state === "offline") {
          candidate.selected = false;
        }
      }
      paintState(candidate);
      paintSelection(candidate);
    }).catch(function () {
      if (!state.open) return;
      candidate.state = "unknown";
      candidate.title = "Не удалось проверить поток";
      paintState(candidate);
    }).finally(function () {
      state.probeDone += 1;
      if (!state.open) return;
      updateStatus(state.probeDone >= state.probeTotal);
      if (state.probeDone >= state.probeTotal) finishProbing();
    });
  }

  /** Есть ли уже выбранный кандидат (режим замены). */
  function anyCandidateSelected() {
    return state.candidates.some(function (candidate) { return candidate.selected; });
  }

  function startProbing() {
    const signal = state.controller ? state.controller.signal : undefined;
    state.probeDone = 0;
    state.probeTotal = Math.min(state.candidates.length, PROBE_LIMIT);

    if (!state.probeTotal) {
      updateStatus(true);
      return;
    }

    state.candidates.slice(0, state.probeTotal).forEach(function (candidate) {
      probeCandidate(candidate, signal);
    });
  }

  /** После проверки живые потоки поднимаются наверх; выбор сохраняется. */
  function finishProbing() {
    state.candidates.sort(function (a, b) {
      function rank(candidate) {
        if (candidate.state === "online" || candidate.state === "fallback") return 0;
        if (candidate.state === "unknown" || candidate.state === "checking") return 1;
        return 2;
      }
      const diff = rank(a) - rank(b);
      return diff !== 0 ? diff : (b.bitrate || 0) - (a.bitrate || 0);
    });
    renderList();
  }

  /* ------------------------------------------------------------------------
     Применение выбора
     ------------------------------------------------------------------------ */

  function submitSelection() {
    if (state.replaceMode) {
      submitReplace();
      return;
    }

    if (typeof MR.stationForm.appendSources !== "function") return;

    const selected = state.candidates.filter(function (candidate) {
      return candidate.selected;
    });

    if (!selected.length) {
      MR.toast.warning("Выберите хотя бы один поток.");
      return;
    }

    const draft = typeof MR.stationForm.getDraft === "function" ? MR.stationForm.getDraft() : null;
    const rows = draft ? draft.sources.length : 0;
    const room = Math.max(0, config.audio.maxSources - rows);

    closeRepair();

    if (!room) {
      MR.toast.warning("В станции уже " + config.audio.maxSources +
        " источников — удалите лишний и попробуйте снова.");
      return;
    }

    const added = MR.stationForm.appendSources(selected.slice(0, room).map(function (candidate) {
      return { url: candidate.url, bitrate: candidate.bitrate };
    }));

    if (added < selected.length) {
      MR.toast.warning("Добавлено " + added + " из " + selected.length +
        ": в станции не больше " + config.audio.maxSources +
        " источников. Проверьте и нажмите «Сохранить».");
      return;
    }

    MR.toast.success("Добавлено " + added + " " + utils.pluralRu(added, "source") +
      " — проверьте и нажмите «Сохранить».");
  }

  /** Замена ровно одного источника черновика (F11). */
  function submitReplace() {
    if (typeof MR.stationForm.replaceSource !== "function") {
      MR.toast.error("Замена источника недоступна.");
      return;
    }

    const candidate = state.candidates.find(function (item) { return item.selected; }) || null;

    if (state.replaceIndex === null || state.replaceIndex === undefined) {
      MR.toast.warning("Выберите источник, который нужно заменить.");
      return;
    }

    if (!candidate) {
      MR.toast.warning("Отметьте найденный поток для замены.");
      return;
    }

    const index = state.replaceIndex;
    const url = candidate.url;
    const bitrate = candidate.bitrate;

    closeRepair();

    const replaced = MR.stationForm.replaceSource(index, { url: url, bitrate: bitrate });
    if (!replaced) {
      MR.toast.error("Не удалось заменить источник: строка не найдена или адрес неверен.");
      return;
    }

    MR.toast.success("Источник " + (index + 1) + " заменён — проверьте и нажмите «Сохранить».");
  }

  /* ------------------------------------------------------------------------
     Открытие и запуск
     ------------------------------------------------------------------------ */

  function handleClose() {
    state.open = false;
    if (state.controller) {
      state.controller.abort();
      state.controller = null;
    }
    state.candidates = [];
    state.replaceMode = false;
    state.stationId = null;
    state.oldSources = [];
    state.replaceIndex = null;
    state.probeDone = 0;
    state.probeTotal = 0;
    if (listNode) listNode.innerHTML = "";
    if (oldList) oldList.innerHTML = "";
    if (replaceSection) replaceSection.hidden = true;
    if (statusNode) {
      statusNode.textContent = "";
      statusNode.hidden = true;
    }
  }

  function closeRepair() {
    if (modal && MR.modal.isOpen(modal)) MR.modal.close(modal);
  }

  function openRepair() {
    if (!modal) return;
    state.open = true;

    if (titleNode) {
      titleNode.textContent = state.replaceMode
        ? "Замена потока станции «" + state.stationName + "»"
        : "Дополнительные потоки станции «" + state.stationName + "»";
    }

    const providers = [];
    state.candidates.forEach(function (candidate) {
      if (providers.indexOf(candidate.providerLabel) === -1) providers.push(candidate.providerLabel);
    });

    if (subtitleNode) {
      subtitleNode.textContent = "Найдено в каталогах: " + providers.join(", ") + ".";
    }

    if (hintNode) {
      hintNode.textContent = state.replaceMode
        ? "Все " + config.audio.maxSources + " источников станции заняты. Сверху выберите " +
          "заменяемую строку — виден старый адрес с битрейтом; ниже отметьте один найденный " +
          "поток — его адрес и битрейт. Замена меняет только черновик формы: «Отмена» в окне " +
          "станции сохранит прежний адрес, «Сохранить» заменит ровно один источник."
        : "Отметьте потоки, которые нужно добавить. Они появятся строками " +
          "в «Источниках потока» — сохраните станцию кнопкой «Сохранить», чтобы сработала " +
          "обычная проверка адресов и дублей.";
    }

    if (replaceSection) replaceSection.hidden = !state.replaceMode;
    if (state.replaceMode) renderOldList();

    updateSubmitLabel();
    renderList();
    updateStatus(false);

    MR.modal.open(modal, {
      initialFocus: submitButton || undefined,
      onClose: handleClose,
    });

    startProbing();
  }

  async function runRepair() {
    if (state.running) return;

    if (!MR.radioSearch || typeof MR.radioSearch.search !== "function") {
      MR.toast.error("Поиск по каталогам недоступен.");
      return;
    }
    if (!MR.stationForm || typeof MR.stationForm.getDraft !== "function") return;

    const draft = MR.stationForm.getDraft();
    if (!draft || !draft.id) {
      MR.toast.info("Корректировка доступна только при редактировании станции.");
      return;
    }

    const name = String(draft.name || "").trim();
    if (!name) {
      MR.toast.warning("Сначала введите название станции.");
      return;
    }

    const maxSources = config.audio.maxSources;
    // Заполненная станция (F11): вместо отказа открываем режим замены.
    state.replaceMode = draft.sources.length >= maxSources;
    state.stationId = draft.id;

    state.running = true;
    state.stationName = name;

    const genre = String(draft.genre || "").trim();
    const context = collectContext(draft);

    if (state.replaceMode) {
      state.oldSources = collectOldSources(draft);
      state.replaceIndex = defaultReplaceIndex();
    } else {
      state.oldSources = [];
      state.replaceIndex = null;
    }

    if (state.controller) state.controller.abort();
    state.controller = new AbortController();
    const signal = state.controller.signal;

    setBusy(true);

    try {
      const first = await MR.radioSearch.search({ query: name }, { signal: signal });
      if (signal.aborted || first.aborted) return;

      let records = pickMatches(first.results, name);
      let errors = first.errors || [];
      let resultsCount = (first.results || []).length;

      // По имени пусто — пробуем жанр: каталоги индексируют названия по-разному.
      if (!records.length && genre) {
        const byGenre = await MR.radioSearch.search({ genre: genre }, { signal: signal });
        if (signal.aborted || byGenre.aborted) return;
        records = pickMatches(byGenre.results, name);
        errors = byGenre.errors || [];
        resultsCount = (byGenre.results || []).length;
      }

      state.candidates = extractCandidates(records, context);

      if (!state.candidates.length) {
        if (!resultsCount && errors.length) {
          MR.toast.error("Каталоги не ответили: " +
            errors.map(function (item) { return item.label || item.provider; }).join(", ") +
            ". Попробуйте позже.");
        } else {
          MR.toast.info("Дополнительных потоков не найдено.");
        }
        return;
      }

      openRepair();
    } catch (error) {
      console.error("[MultiRadio] Корректировка станции:", error);
      MR.toast.error("Не удалось выполнить поиск по каталогам. Попробуйте ещё раз.");
    } finally {
      state.running = false;
      setBusy(false);
    }
  }

  /* ------------------------------------------------------------------------
     Инициализация
     ------------------------------------------------------------------------ */

  function init() {
    modal = dom.$("#modal-repair");
    button = dom.$("#st-repair");

    if (button) originalLabel = button.textContent;

    MR.commands.register("station:repair", function () {
      runRepair();
    });

    if (!modal) return;

    titleNode = dom.$("#repair-modal-title");
    subtitleNode = dom.$("#repair-modal-subtitle");
    hintNode = dom.$("#repair-hint");
    replaceSection = dom.$("#repair-replace");
    oldList = dom.$("#repair-old");
    statusNode = dom.$("#repair-status");
    listNode = dom.$("#repair-list");
    submitButton = dom.$("#repair-submit");

    if (listNode) listNode.addEventListener("change", onListChange);
    if (oldList) oldList.addEventListener("change", onOldListChange);
    if (submitButton) submitButton.addEventListener("click", submitSelection);
  }

  MR.stationRepair = {
    init: init,
    open: runRepair,
    get isOpen() { return Boolean(modal && MR.modal.isOpen(modal)); },
  };
})(window);
