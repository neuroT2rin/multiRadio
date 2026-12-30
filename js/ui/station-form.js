/**
 * ui/station-form.js — добавление и редактирование станции в одном окне.
 * Источники редактируются списком: у каждой ссылки свой битрейт, поэтому
 * внутри одной станции можно держать потоки разного качества.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const config = MR.config;
  const utils = MR.utils;

  const FIELD_IDS = {
    name: "st-name",
    genre: "st-genre",
    groupId: "st-group",
  };

  let modal = null;
  let form = null;
  let title = null;
  let subtitle = null;
  let submitButton = null;
  let deleteButton = null;
  let shareButton = null;
  let hotkeyButton = null;
  let groupSelect = null;
  let summary = null;
  let sourcesList = null;
  let addSourceButton = null;
  let repairButton = null;
  let editingId = null;

  // Активные проверки источников: строка → { controller, url }.
  // Статус проверки живёт только в DOM строки и не попадает в store/черновик.
  const rowChecks = new Map();

  function isPerfMode() {
    return Boolean(store && typeof store.isPerfModeActive === "function" &&
      store.isPerfModeActive());
  }

  function sourceRows() {
    return sourcesList ? dom.$$(".source-row", sourcesList) : [];
  }

  function lowerFirst(text) {
    return text ? text.charAt(0).toLowerCase() + text.slice(1) : "";
  }

  /** Текст статуса проверки одного URL для `.source-row__probe`. */
  function probeMessage(result) {
    if (!result) return "Не удалось проверить поток.";
    if (result.state === "online" || result.state === "fallback") return "Поток доступен.";
    const title = result.title ? String(result.title).replace(/[.\s]+$/, "") : "";
    if (result.state === "offline") {
      return title
        ? "Поток не отвечает: " + lowerFirst(title) + "."
        : "Поток не отвечает.";
    }
    return title
      ? "Не удалось проверить поток: " + lowerFirst(title) + "."
      : "Не удалось проверить поток.";
  }

  function setProbeStatus(row, text, state) {
    const node = row ? row.querySelector(".source-row__probe") : null;
    if (!node) return;
    node.textContent = text == null ? "" : String(text);
    if (state) node.dataset.state = state;
    else delete node.dataset.state;
  }

  /** Отменяет проверку строки; её устаревший ответ больше не попадёт в DOM. */
  function cancelCheck(row, clearStatus) {
    const entry = row ? rowChecks.get(row) : null;
    if (entry) {
      rowChecks.delete(row);
      if (entry.controller) entry.controller.abort();
    }
    if (clearStatus) setProbeStatus(row, "", null);
  }

  function cancelAllChecks(clearStatus) {
    Array.from(rowChecks.keys()).forEach(function (row) { cancelCheck(row, clearStatus); });
    if (clearStatus && sourcesList) {
      sourceRows().forEach(function (row) {
        if (!rowChecks.has(row)) setProbeStatus(row, "", null);
      });
    }
  }

  /**
   * Радиокнопки 1–9 (F15): цифра, назначенная редактируемой станции,
   * или null. Карта хранится «цифра → id станции», поэтому ищем по значению.
   */
  function stationHotkeyDigit(stationId) {
    if (!stationId || !store.getStationHotkeys) return null;
    const hotkeys = store.getStationHotkeys();
    const digits = Object.keys(hotkeys);
    for (let i = 0; i < digits.length; i += 1) {
      if (hotkeys[digits[i]] === stationId) return digits[i];
    }
    return null;
  }

  /**
   * Кнопка ⌗ в редакторе станции: показывает назначенную цифру
   * («⌗ Радиокнопка 4») или нейтральную подписку без назначения.
   * Вызывается при открытии формы и на каждое событие `ui` (назначение
   * цифры меняет ui.stationHotkeys, в том числе когда меню назначения
   * открыто прямо из этой формы).
   */
  function updateHotkeyButton() {
    if (!hotkeyButton || !editingId) return;
    const digit = stationHotkeyDigit(editingId);
    hotkeyButton.textContent = digit ? "⌗ Радиокнопка " + digit : "⌗ Радиокнопка";
    hotkeyButton.title = digit
      ? "Цифра " + digit + " закреплена — нажмите, чтобы изменить или снять (Esc)"
      : "Назначить цифру 1–9: нажмите ⌗, затем цифру";
    hotkeyButton.setAttribute("aria-label",
      digit ? "Радиокнопка " + digit + " — изменить назначение" : "Назначить радиокнопку 1–9");
  }

  /** Минималистичный режим: проверки источников скрыты. */
  function applyPerfMode() {
    if (!sourcesList) return;
    const perf = isPerfMode();
    if (perf) cancelAllChecks(true);
    sourceRows().forEach(function (row) {
      const button = row.querySelector(".source-row__check");
      if (button) button.hidden = perf;
    });
  }

  function fieldFor(key) {
    if (FIELD_IDS[key]) return dom.$("#" + FIELD_IDS[key], modal);

    if (key === "sources") {
      const first = sourceRows()[0];
      return first ? first.querySelector('[data-field="url"]') : null;
    }

    const match = /^sources\.(\d+)\.(url|bitrate)$/.exec(key);
    if (match) {
      const row = sourceRows()[Number(match[1])];
      return row ? row.querySelector('[data-field="' + match[2] + '"]') : null;
    }

    return null;
  }

  function clearErrors() {
    dom.$$("[data-error-for]", modal).forEach(function (node) { node.textContent = ""; });
    dom.$$("[aria-invalid]", modal).forEach(function (node) { node.removeAttribute("aria-invalid"); });
    if (summary) {
      summary.hidden = true;
      summary.textContent = "";
    }
  }

  function showErrors(errors) {
    clearErrors();
    let firstInvalid = null;

    Object.keys(errors || {}).forEach(function (key) {
      if (key === "general") {
        if (summary) {
          summary.hidden = false;
          summary.textContent = errors.general;
        }
        return;
      }

      const errorNode = dom.$('[data-error-for="' + key + '"]', modal);
      if (errorNode) errorNode.textContent = errors[key];

      const field = fieldFor(key);
      if (field) {
        field.setAttribute("aria-invalid", "true");
        if (!firstInvalid) firstInvalid = field;
      }
    });

    if (firstInvalid) firstInvalid.focus();
  }

  function fillGroupOptions(selectedId) {
    if (!groupSelect) return;
    groupSelect.innerHTML = "";
    groupSelect.appendChild(dom.el("option", { value: "", text: "Без группы" }));

    store.state.groups.forEach(function (group) {
      groupSelect.appendChild(dom.el("option", {
        value: group.id,
        text: group.name,
        selected: group.id === selectedId,
      }));
    });
  }

  function createSourceRow(source) {
    const data = source || {};

    const url = dom.el("input", {
      class: "input source-row__url",
      type: "url",
      autocomplete: "off",
      placeholder: "https://example.com/stream.mp3",
      attrs: { inputmode: "url" },
    });
    url.dataset.field = "url";
    url.value = data.url || "";

    const bitrate = dom.el("input", {
      class: "input source-row__bitrate",
      type: "number",
      step: "1",
      placeholder: "128",
      attrs: {
        min: String(config.audio.minBitrate),
        max: String(config.audio.maxBitrate),
        inputmode: "numeric",
        list: "bitrate-options",
      },
    });
    bitrate.dataset.field = "bitrate";
    bitrate.value = data.bitrate ? String(data.bitrate) : "";

    const remove = dom.el("button", {
      class: "icon-btn icon-btn--sm source-row__remove",
      type: "button",
      text: "✕",
      title: "Удалить источник",
    });

    const check = dom.el("button", {
      class: "btn btn-outline btn-sm source-row__check",
      type: "button",
      text: "Проверить",
      title: "Проверить поток",
      attrs: { "aria-label": "Проверить источник" },
    });
    check.hidden = isPerfMode();

    const urlError = dom.el("p", { class: "field__error source-row__error" });
    const bitrateError = dom.el("p", { class: "field__error source-row__error" });
    const probeStatus = dom.el("p", {
      class: "field__error source-row__error source-row__probe",
      attrs: { role: "status", "aria-live": "polite", "aria-atomic": "true" },
    });

    return dom.el("div", { class: "source-row" },
      url,
      dom.el("span", { class: "source-row__rate" },
        bitrate,
        dom.el("span", { class: "source-row__unit", text: "kbps" })
      ),
      check,
      remove,
      urlError,
      bitrateError,
      probeStatus
    );
  }

  function reindexRows() {
    const rows = sourceRows();
    const max = config.audio.maxSources;

    rows.forEach(function (row, index) {
      row.dataset.sourceIndex = String(index);

      const url = row.querySelector('[data-field="url"]');
      const bitrate = row.querySelector('[data-field="bitrate"]');
      const remove = row.querySelector(".source-row__remove");
      const check = row.querySelector(".source-row__check");
      const errors = row.querySelectorAll(".source-row__error");

      if (url) url.setAttribute("aria-label", "URL источника " + (index + 1));
      if (bitrate) {
        bitrate.setAttribute("aria-label", "Битрейт источника " + (index + 1) + ", кбит/с");
      }
      if (remove) {
        remove.setAttribute("aria-label", "Удалить источник " + (index + 1));
        remove.disabled = rows.length === 1;
      }
      if (check) {
        check.setAttribute("aria-label", "Проверить источник " + (index + 1));
        check.hidden = isPerfMode();
      }
      if (errors[0]) errors[0].setAttribute("data-error-for", "sources." + index + ".url");
      if (errors[1]) errors[1].setAttribute("data-error-for", "sources." + index + ".bitrate");
    });

    if (addSourceButton) addSourceButton.disabled = rows.length >= max;
  }

  function renderSources(sources) {
    if (!sourcesList) return;
    cancelAllChecks(true);
    sourcesList.innerHTML = "";

    const list = Array.isArray(sources) && sources.length ? sources : [{ url: "", bitrate: 0 }];
    list.slice(0, config.audio.maxSources).forEach(function (source) {
      sourcesList.appendChild(createSourceRow(source));
    });

    reindexRows();
  }

  function addSource() {
    if (sourceRows().length >= config.audio.maxSources) return;
    sourcesList.appendChild(createSourceRow({ url: "", bitrate: 0 }));
    reindexRows();

    const rows = sourceRows();
    const last = rows[rows.length - 1];
    const input = last ? last.querySelector('[data-field="url"]') : null;
    if (input) input.focus();
  }

  function removeSource(button) {
    if (sourceRows().length <= 1) return;
    const row = button.closest(".source-row");
    if (!row) return;
    cancelCheck(row, true);
    row.remove();
    clearErrors();
    reindexRows();
  }

  /**
   * Ручная проверка одного источника: только URL этой строки, без перебора
   * резервов и без записи в store. Повторный клик/смена URL/закрытие формы
   * отменяют прошлую пробу, а её запоздавший ответ игнорируется.
   */
  function checkSourceRow(button) {
    if (isPerfMode()) return;
    const row = button.closest(".source-row");
    if (!row) return;

    const urlInput = row.querySelector('[data-field="url"]');
    const url = urlInput ? urlInput.value.trim() : "";

    cancelCheck(row, false);

    if (!url) {
      setProbeStatus(row, "Не указан адрес потока.", "unknown");
      return;
    }
    if (!MR.radioSearch || typeof MR.radioSearch.probeSource !== "function") {
      setProbeStatus(row, "Проверка недоступна.", "unknown");
      return;
    }

    const controller = typeof global.AbortController === "function"
      ? new global.AbortController()
      : null;
    const entry = {
      controller: controller,
      url: url,
    };
    rowChecks.set(row, entry);

    setProbeStatus(row, "Проверяется…", "checking");

    let probe;
    try {
      probe = MR.radioSearch.probeSource(url, {
        signal: controller ? controller.signal : undefined,
        refresh: true,
      });
    } catch (error) {
      probe = Promise.reject(error);
    }

    Promise.resolve(probe).then(function (result) {
      if (rowChecks.get(row) !== entry) return;
      rowChecks.delete(row);
      if (isPerfMode()) return;

      const currentUrl = urlInput ? urlInput.value.trim() : "";
      if (currentUrl !== url) return;

      if (result && result.aborted) {
        setProbeStatus(row, "Проверка отменена.", "unknown");
        return;
      }

      const state = result && result.state === "fallback" ? "online" : (result && result.state) || "unknown";
      setProbeStatus(row, probeMessage(result), state);
    }, function () {
      if (rowChecks.get(row) !== entry) return;
      rowChecks.delete(row);
      if (isPerfMode()) return;

      const currentUrl = urlInput ? urlInput.value.trim() : "";
      if (currentUrl !== url) return;
      setProbeStatus(row, "Не удалось проверить поток.", "unknown");
    });
  }

  function collectSources() {
    return sourceRows().map(function (row) {
      const url = row.querySelector('[data-field="url"]');
      const bitrate = row.querySelector('[data-field="bitrate"]');
      return {
        url: url ? url.value.trim() : "",
        bitrate: bitrate ? bitrate.value : "",
      };
    });
  }

  /** Черновик формы для соседних модулей (например, «Найти потоки»). */
  function getDraft() {
    return {
      id: editingId,
      name: dom.$("#st-name", modal) ? dom.$("#st-name", modal).value : "",
      genre: dom.$("#st-genre", modal) ? dom.$("#st-genre", modal).value : "",
      sources: collectSources(),
    };
  }

  /**
   * Добавляет строки источников в форму (без записи в store) и возвращает
   * число реально добавленных: больше, чем позволяет config.audio.maxSources,
   * строк не появится.
   */
  function appendSources(sources) {
    if (!sourcesList) return 0;
    const room = Math.max(0, config.audio.maxSources - sourceRows().length);
    const list = (Array.isArray(sources) ? sources : []).slice(0, room);

    list.forEach(function (source) {
      const data = source || {};
      sourcesList.appendChild(createSourceRow({
        url: data.url || "",
        bitrate: data.bitrate || 0,
      }));
    });

    if (list.length) {
      clearErrors();
      reindexRows();
    }

    return list.length;
  }

  /**
   * Заменяет ровно один источник черновика (строку index) новым адресом и
   * битрейтом, не трогая остальные строки и их порядок (F11). Store не
   * меняется: сохранение — штатной кнопкой, как у appendSources. Возвращает
   * true, если строка реально заменена.
   */
  function replaceSource(index, source) {
    if (!sourcesList) return false;

    const rows = sourceRows();
    if (!Number.isInteger(index) || index < 0 || index >= rows.length) return false;

    const data = source || {};
    const url = String(data.url || "").trim();
    if (!utils.isHttpUrl(url)) return false;

    const row = rows[index];
    const urlInput = row.querySelector('[data-field="url"]');
    const bitrateInput = row.querySelector('[data-field="bitrate"]');
    if (!urlInput || !bitrateInput) return false;

    // Замена URL делает прежний статус проверки строки неактуальным.
    cancelCheck(row, true);

    urlInput.value = url;
    bitrateInput.value = data.bitrate ? String(utils.normalizeBitrate(data.bitrate)) : "";

    clearErrors();
    reindexRows();
    return true;
  }

  function open(options) {
    const opts = options || {};
    const mode = opts.mode === "edit" ? "edit" : "add";
    const station = mode === "edit" ? store.findStation(opts.stationId) : null;

    if (mode === "edit" && !station) {
      MR.toast.error("Станция не найдена.");
      return;
    }

    cancelAllChecks(true);
    editingId = station ? station.id : null;
    clearErrors();

    title.textContent = station ? "Редактировать станцию" : "Добавить станцию";
    subtitle.textContent = station
      ? "Изменения сохранятся сразу; играет источник с максимальным битрейтом."
      : "У каждой ссылки свой битрейт — играет лучший из доступных.";
    submitButton.textContent = station ? "Сохранить" : "Добавить";
    deleteButton.hidden = !station;
    if (shareButton) {
      shareButton.hidden = !station;
      if (station) shareButton.dataset.stationId = station.id;
      else delete shareButton.dataset.stationId;
    }
    if (hotkeyButton) {
      // Радиокнопка 1–9 имеет смысл только для существующей станции:
      // у новой ещё нет id — назначать цифру нечему.
      hotkeyButton.hidden = !station;
      if (station) hotkeyButton.dataset.stationId = station.id;
      else delete hotkeyButton.dataset.stationId;
      updateHotkeyButton();
      if (!station) {
        // Сброс подписи из прошлой правки: updateHotkeyButton при пустом
        // editingId выходит рано и оставил бы «⌗ Радиокнопка N» (кнопка
        // скрыта, но текст не должен протекать в DOM).
        hotkeyButton.textContent = "⌗ Радиокнопка";
        hotkeyButton.removeAttribute("title");
        hotkeyButton.removeAttribute("aria-label");
      }
    }
    if (repairButton) {
      // Корректировка по каталогам имеет смысл только для существующей станции.
      repairButton.hidden = !station;
      repairButton.disabled = false;
      repairButton.removeAttribute("aria-busy");
    }

    const group = station ? store.getGroupOfStation(station.id) : null;
    // T04: предзаполнение группы — из навигации стора, а не из filters.
    const selectedGroupId = store.getNav().groupId;
    const preselectedGroup = station ? (group ? group.id : "") : (selectedGroupId || "");

    dom.$("#st-name", modal).value = station ? station.name : "";
    dom.$("#st-emoji", modal).value = station ? station.emoji : "📻";
    dom.$("#st-genre", modal).value = station ? station.genre : "";
    renderSources(station ? station.sources : []);
    applyPerfMode();

    fillGroupOptions(preselectedGroup);
    MR.modal.open(modal, {
      initialFocus: dom.$("#st-name", modal),
      onClose: function () { cancelAllChecks(true); },
    });
  }

  function collect() {
    return {
      name: dom.$("#st-name", modal).value,
      emoji: dom.$("#st-emoji", modal).value,
      genre: dom.$("#st-genre", modal).value,
      sources: collectSources(),
      groupId: groupSelect ? groupSelect.value : "",
    };
  }

  function highlightCreatedStation(stationId) {
    requestAnimationFrame(function () {
      const row = document.querySelector('.station-row[data-station-id="' + stationId + '"]');
      if (row) row.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }

  function handleSubmit(event) {
    event.preventDefault();

    const input = collect();
    const result = editingId
      ? store.updateStation(editingId, input)
      : store.addStation(input);

    if (!result.ok) {
      showErrors(result.errors || {});
      return;
    }

    const wasEditing = Boolean(editingId);
    const station = result.station;
    const streamChanged = Boolean(result.streamChanged);

    MR.modal.close(modal);
    editingId = null;

    MR.toast.success(
      wasEditing ? "Станция «" + station.name + "» сохранена." : "Станция «" + station.name + "» добавлена.",
      { timeout: 2800 }
    );

    if (!wasEditing) {
      // Новая станция должна быть видна, даже если включён поиск. Категория
      // «Группа» — навигация пользователя и сохраняется: полный сброс filters
      // здесь терял её (дефект §6.3, T04). «Избранные»/«Недавние» показать
      // новую станцию не могут в принципе (её там нет), поэтому из них
      // осознанно выходим ко всем станциям — иначе добавление выглядело бы
      // как «станция не появилась».
      const nav = store.getNav();
      if (nav.scope === "favorites" || nav.scope === "recent") {
        store.setNav({ scope: "all", groupId: null, query: "" });
      } else {
        store.setNav({ query: "" });
      }
      highlightCreatedStation(station.id);
      return;
    }

    if (streamChanged && store.state.playback.stationId === station.id && store.state.playback.isPlaying) {
      MR.audio.playStation(station.id);
      MR.toast.info("Поток изменился — воспроизведение перезапущено.");
    }
  }

  async function handleDelete() {
    if (!editingId) return;

    const station = store.findStation(editingId);
    if (!station) {
      MR.modal.close(modal);
      return;
    }

    const stationId = editingId;

    // Спрашиваем подтверждение, не закрывая форму: при «Оставить»
    // несохранённые правки и контекст редактирования остаются на месте.
    const confirmed = await MR.modal.confirm({
      title: "Удалить станцию?",
      message: "Станция «" + station.name + "» будет удалена из списка, избранного и групп.",
      confirmLabel: "Удалить станцию",
      cancelLabel: "Оставить",
      danger: true,
    });

    if (!confirmed) return;

    MR.modal.close(modal);
    editingId = null;

    const snapshot = typeof store.createStationSnapshot === "function"
      ? store.createStationSnapshot(stationId)
      : null;

    if (store.state.playback.stationId === stationId) {
      MR.audio.stop();
    }

    if (store.removeStation(stationId)) {
      if (snapshot && typeof store.restoreStation === "function") {
        MR.toast.show("Станция «" + station.name + "» удалена.", {
          type: "success",
          timeout: 9000,
          action: {
            label: "Вернуть",
            onClick: function () {
              const restored = store.restoreStation(snapshot);
              if (restored && restored.ok) {
                // Возврат счётчиков из среза services/stats.js (срез сделан
                // при удалении); после сброса статистики среза нет, и старые
                // цифры намеренно не воскресают.
                if (MR.stats && typeof MR.stats.restoreDeleted === "function") {
                  if (!MR.stats.restoreDeleted(stationId) &&
                      typeof MR.stats.forgetDeleted === "function") {
                    MR.stats.forgetDeleted(stationId);
                  }
                }
                MR.toast.success("Станция «" + restored.station.name + "» возвращена.");
              } else {
                // Станция не вернулась — срез счётчиков больше не пригодится.
                if (MR.stats && typeof MR.stats.forgetDeleted === "function") {
                  MR.stats.forgetDeleted(stationId);
                }
                MR.toast.error("Не удалось вернуть станцию: имя или адрес уже заняты.");
              }
            },
          },
        });
      } else {
        MR.toast.success("Станция «" + station.name + "» удалена.");
      }
    }
  }

  function init() {
    modal = dom.$("#modal-station");
    form = dom.$("#station-form");
    title = dom.$("#station-modal-title");
    subtitle = dom.$("#station-modal-subtitle");
    submitButton = dom.$("#station-submit");
    deleteButton = dom.$("#station-delete");
    shareButton = dom.$("#station-share");
    hotkeyButton = dom.$("#station-hotkey");
    groupSelect = dom.$("#st-group");
    summary = dom.$("#station-form-error");
    sourcesList = dom.$("#st-sources");
    addSourceButton = dom.$("#st-add-source");
    repairButton = dom.$("#st-repair");
    if (!modal || !form) return;

    MR.commands.register("station:add", function () { open({ mode: "add" }); });

    // Кнопки проверки скрываются и перестают работать в минималистичном режиме.
    store.on("ui", applyPerfMode);
    // Назначение радиокнопки (F15) можно запустить из этой же формы —
    // подпись кнопки ⌗ обязана видеть новую цифру без переоткрытия.
    store.on("ui", updateHotkeyButton);

    form.addEventListener("submit", handleSubmit);
    deleteButton.addEventListener("click", handleDelete);

    if (addSourceButton) addSourceButton.addEventListener("click", addSource);

    if (sourcesList) {
      sourcesList.addEventListener("click", function (event) {
        const checkButton = event.target.closest(".source-row__check");
        if (checkButton) {
          checkSourceRow(checkButton);
          return;
        }
        const button = event.target.closest(".source-row__remove");
        if (button) removeSource(button);
      });

      sourcesList.addEventListener("input", function (event) {
        const field = event.target;
        if (!field || !field.dataset || !field.dataset.field) return;

        field.removeAttribute("aria-invalid");
        const row = field.closest(".source-row");
        if (row) {
          // Изменение URL делает прежний статус проверки неактуальным.
          if (field.dataset.field === "url") cancelCheck(row, true);
          const key = "sources." + row.dataset.sourceIndex + "." + field.dataset.field;
          const errorNode = dom.$('[data-error-for="' + key + '"]', modal);
          if (errorNode) errorNode.textContent = "";
        }

        const general = dom.$('[data-error-for="sources"]', modal);
        if (general) general.textContent = "";
        if (summary) {
          summary.hidden = true;
          summary.textContent = "";
        }
      });
    }

    // Живое снятие ошибки при редактировании статического поля.
    form.addEventListener("input", function (event) {
      const field = event.target;
      if (!field || !field.id) return;
      field.removeAttribute("aria-invalid");
      const key = Object.keys(FIELD_IDS).find(function (name) { return FIELD_IDS[name] === field.id; });
      if (!key) return;
      const errorNode = dom.$('[data-error-for="' + key + '"]', modal);
      if (errorNode) errorNode.textContent = "";
    });
  }

  MR.stationForm = {
    init: init,
    open: open,
    getDraft: getDraft,
    appendSources: appendSources,
    replaceSource: replaceSource,
  };
})(window);
