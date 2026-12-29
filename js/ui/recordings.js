/**
 * ui/recordings.js — вкладка «Записи»: архив фрагментов эфира.
 *
 * Список читается из `MR.recordings` асинхронно при открытии вкладки и после
 * события `record:saved`. Прослушивание — обычный `<audio>` с blob URL:
 * второй AudioContext не создаём. Blob URL освобождаются при удалении,
 * перерисовке и выгрузке страницы.
 *
 * Поиск по архиву (F12): фильтрация и сортировка работают только по
 * метаданным из `list()` (название, станция, дата, размер) — blob-ы не
 * читаются. Ввод в поиск не пересоздаёт карточки: не подошедшие записи
 * скрываются, видимые переставляются — звучащая запись не прерывается.
 *
 * Переполнение квоты (D3): по событию `record:quota` открывается окно
 * «Архив заполнен» со списком записей (имя, дата, размер) — чекбоксы
 * «что удалить» и кнопка «Удалить старые N». Никаких удалений без
 * согласия: отмена оставляет всё как было, новый фрагмент живёт в памяти
 * до перезагрузки (карточка помечена бейджем «до перезагрузки») и
 * скачивается как обычно. После выбора выбранные удаляются и сохранение
 * повторяется; карточки обновляются по `record:saved`.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;

  /** id записи → { audio, url, durationSec, seek, time, button, blobUrl } */
  const players = new Map();
  const RATES = [0.75, 1, 1.25, 1.5, 2];
  /** Задержка применения поиска, как у поиска станций. */
  const SEARCH_DEBOUNCE_MS = 150;

  /**
   * Вкладка «Записи» не владеет звуком сама: воспроизведение идёт через
   * MR.recorder.startPlayback (A1 — один слышимый источник). События
   * <audio> из services/recorder.js раздают состояния кнопкам здесь.
   */
  let offAudio = null;
  let offAudioPause = null;
  let offAudioEnded = null;

  let listEl = null;
  let emptyEl = null;
  let emptyTitleEl = null;
  let emptyTextEl = null;
  let countEl = null;
  let usageEl = null;
  let clearBtn = null;
  let fallbackEl = null;
  let loadingEl = null;
  let searchEl = null;
  let sortEl = null;
  let foundEl = null;
  let autoplayBtn = null;
  let repeatBtn = null;
  let offs = [];
  let loaded = false;
  let loadToken = 0;
  let usageToken = 0;
  let searchTimer = null;
  /* T12: подписки record:saved/record:quota остаются всегда — гейтится
     только загрузка/рендер архива, когда «Карточки» скрыты. */
  let active = true;
  let disposed = false;
  /** Метаданные архива с последнего list() — источник фильтрации. */
  let entries = [];

  /* ------------------------------------------------------------------------
     Окно «Архив заполнен» (D3): выбор, что удалить при переполнении квоты
     ------------------------------------------------------------------------ */

  /** Открытая квота-сессия: { entry, modal, rows, selected:Set, close } */
  let quotaSession = null;

  /** Скачивание blob стандартным механизмом проекта (как recorder.js). */
  function downloadEntryBlob(entry) {
    if (!entry || !entry.blob) return;

    let url = "";
    try {
      url = URL.createObjectURL(entry.blob);
    } catch (error) {
      return;
    }

    const link = document.createElement("a");
    link.href = url;
    link.download = MR.recordings.fileName(entry);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () {
      try { URL.revokeObjectURL(url); } catch (error) { /* уже отозван */ }
    }, 1000);
  }

  /** «Удалить старые N» — сколько записей предвыбрано (старые первыми). */
  function preselectOldest(items, count) {
    const oldest = items.slice().sort(function (a, b) {
      return (Number(a && a.createdAt) || 0) - (Number(b && b.createdAt) || 0);
    });
    return new Set(oldest.slice(0, Math.max(0, count)).map(function (item) {
      return item.id;
    }));
  }

  /**
   * Повтор сохранения после выбора пользователя: выбранные записи удаляются
   * (согласие получено), фрагмент сохраняется повторно через
   * `saveWithRemovals`. Отказ повторной записи — не катастрофа: фрагмент
   * остаётся в памяти (как при отмене), тост объясняет это.
   */
  function applyQuotaChoice(entry, selectedIds) {
    const promise = MR.recordings.saveWithRemovals(entry, selectedIds);

    promise.then(function (result) {
      if (result && result.ok && result.persistent) {
        store.emit("notice", {
          level: "success",
          message: "Запись сохранена в архив",
        });
        store.emit("record:saved", result.entry || entry);
        return;
      }

      if (result && result.ok) {
        // Место так и не освободилось (persistent:false) — фрагмент живёт
        // в памяти до перезагрузки, как при отмене выбора.
        MR.toast.warning("Запись сохранена до перезагрузки");
        store.emit("record:saved", result.entry || entry);
        return;
      }

      store.emit("notice", {
        level: "error",
        message: "Не удалось сохранить запись в архив. Попробуйте ещё раз.",
      });
    }).catch(function () {
      store.emit("notice", {
        level: "error",
        message: "Не удалось сохранить запись в архив. Попробуйте ещё раз.",
      });
    });
  }

  /** Строка записи в окне выбора: чекбокс, имя, дата, размер. */
  function createQuotaRow(entry, selected, onChange) {
    const checked = selected.has(entry.id);

    const box = dom.el("input", {
      class: "quota-check__input",
      type: "checkbox",
      checked: checked,
      attrs: { "aria-label": "Удалить запись «" + entryTitleText(entry) + "»" },
    });

    const label = dom.el("span", {
      class: "quota-check__name",
      text: entryTitleText(entry) || "Без названия",
      title: entryTitleText(entry),
    });
    const meta = dom.el("span", {
      class: "quota-check__meta",
      text: formatDate(entry.createdAt) + " · " + utils.formatBytes(entry.size),
    });

    box.addEventListener("change", function () {
      if (box.checked) selected.add(entry.id);
      else selected.delete(entry.id);
      onChange();
    });

    return dom.el(
      "li",
      { class: "quota-check", dataset: { recordId: entry.id } },
      dom.el("label", { class: "quota-check__row" }, box, label, meta)
    );
  }

  /** Открывает окно «Архив заполнен» для спасённого при квоте фрагмента. */
  function openQuotaModal(entry) {
    const modal = dom.$("#modal-rec-quota");
    if (!modal || !entry || !entry.id) return;

    // Повторное переполнение при открытом окне: заменяем сессию.
    if (quotaSession) closeQuotaSession("replace");

    const listBox = dom.$("#rec-quota-list", modal);
    const submitBtn = dom.$("#rec-quota-submit", modal);
    const oldBtn = dom.$("#rec-quota-oldest", modal);
    const foundEl2 = dom.$("#rec-quota-found", modal);
    if (!listBox || !submitBtn || !oldBtn) return;

    // Список кандидатов: текущий архив без сохраняемого фрагмента.
    const candidates = entries
      .filter(function (item) { return item && item.id !== entry.id; })
      .slice();

    const selected = preselectOldest(candidates, 1);
    let submitting = false;

    const session = {
      entry: entry,
      modal: modal,
      selected: selected,
      close: null,
    };

    function updateChromeQuota() {
      const count = selected.size;
      if (submitBtn) {
        submitBtn.textContent = count > 0
          ? "Удалить выбранные (" + count + ") и сохранить"
          : "Сохранить без удаления";
        submitBtn.disabled = false;
      }
      if (foundEl2) {
        let bytes = 0;
        candidates.forEach(function (item) {
          if (selected.has(item.id)) bytes += Number(item.size) || 0;
        });
        foundEl2.textContent = count > 0
          ? "Выбрано: " + count + " " + utils.pluralRu(count, "record") +
            " · " + utils.formatBytes(bytes)
          : "";
      }
    }

    function onChange() { updateChromeQuota(); }

    function handleOldClick() {
      // «Удалить старые N»: предвыбор N старейших записей (клик по кнопке
      // с текстом «Удалить старые 3» предвыбирает 3, и т.д.).
      const label = String(oldBtn.dataset && oldBtn.dataset.count || "1");
      const count = Math.max(1, parseInt(label, 10) || 1);
      selected.clear();
      preselectOldest(candidates, count).forEach(function (id) { selected.add(id); });
      Array.from(listBox.children).forEach(function (row) {
        const box = row.querySelector(".quota-check__input");
        if (box) box.checked = selected.has(row.dataset.recordId);
      });
      updateChromeQuota();
    }

    function handleSubmit() {
      if (submitting) return;
      submitting = true;
      if (submitBtn) submitBtn.disabled = true;

      closeQuotaSession("submit");
      applyQuotaChoice(entry, Array.from(selected));
    }

    // Сборка списка: карточки чекбоксами, старые первыми — проще выбрать
    // именно их (по умолчанию предвыбрана самая старая).
    const ordered = candidates.slice().sort(function (a, b) {
      return (Number(a && a.createdAt) || 0) - (Number(b && b.createdAt) || 0);
    });

    listBox.textContent = "";
    ordered.forEach(function (item) {
      listBox.appendChild(createQuotaRow(item, selected, onChange));
    });

    if (candidates.length === 0) {
      listBox.appendChild(dom.el("li", {
        class: "quota-check__empty",
        text: "Архив пуст — освобождать нечего. Запись останется в памяти до перезагрузки.",
      }));
    }

    if (oldBtn) {
      const oldestCount = Math.min(3, candidates.length);
      oldBtn.textContent = "Удалить старые " + oldestCount + " " +
        utils.pluralRu(oldestCount, "record");
      oldBtn.dataset.count = String(oldestCount);
      oldBtn.hidden = candidates.length < 2;
      oldBtn.disabled = false;
      oldBtn.removeEventListener("click", handleOldClick);
      oldBtn.addEventListener("click", handleOldClick);
    }

    updateChromeQuota();

    const offSubmit = submitBtn ? dom.on(submitBtn, "click", handleSubmit) : null;

    function closeQuotaModal() {
      if (submitBtn) submitBtn.disabled = false;
      if (offSubmit) offSubmit();
    }

    session.close = closeQuotaModal;

    MR.modal.open(modal, {
      onClose: function () {
        // Отмена (Esc/клик по фону/«Оставить»): ничего не удалено,
        // фрагмент живёт в памяти до перезагрузки и скачивается.
        if (quotaSession === session) quotaSession = null;
        if (offSubmit) offSubmit();
        if (submitBtn) submitBtn.disabled = false;
      },
    });

    quotaSession = session;
  }

  function closeQuotaSession(reason) {
    if (!quotaSession) return;
    const session = quotaSession;
    quotaSession = null;
    if (session.close) session.close();
    MR.modal.close(session.modal, { reason: reason || "manual" });
  }

  /* ------------------------------------------------------------------------
     Форматирование
     ------------------------------------------------------------------------ */

  /** Миллисекунды → «MM:SS» (или «H:MM:SS» для долгих записей). */
  function formatClock(ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    const pad = function (value) { return value < 10 ? "0" + value : String(value); };

    if (hours > 0) return hours + ":" + pad(minutes) + ":" + pad(seconds);
    return pad(minutes) + ":" + pad(seconds);
  }

  /** Дата и время записи: «24 нояб., 21:42». */
  function formatDate(timestamp) {
    if (!timestamp) return "—";
    const date = new Date(timestamp);
    const day = date.toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
    const time = date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    return day + ", " + time;
  }

  /* ------------------------------------------------------------------------
     Поиск и сортировка (F12) — только метаданные, без blob
     ------------------------------------------------------------------------ */

  /** Подпись записи: пользовательское имя или название станции. */
  function entryTitleText(entry) {
    const source = entry || {};
    return String(source.title || source.stationName || "");
  }

  /**
   * Фильтрация по запросу: все слова должны встретиться в названии записи
   * или станции. Общий поиск с ё→е (MR.utils, F13). Blob-ы не читаются.
   */
  function filterEntries(items, query) {
    const terms = utils.parseSearchQuery(query);
    if (!terms.length) return items.slice();
    return items.filter(function (entry) {
      if (!entry) return false;
      return utils.matchSearchQuery(
        [entryTitleText(entry), entry.stationName],
        terms
      );
    });
  }

  /** Свежие записи первыми (как в services/recordings.js). */
  function byNewest(a, b) {
    return (Number(b && b.createdAt) || 0) - (Number(a && a.createdAt) || 0);
  }

  /**
   * Сортировка выдачи: "date" — свежие первыми (по умолчанию, как list()),
   * "size" — крупные записи первыми.
   */
  function sortEntries(items, sortKey) {
    const list = items.slice();
    if (sortKey === "size") {
      list.sort(function (a, b) {
        return (Number(b && b.size) || 0) - (Number(a && a.size) || 0);
      });
    } else {
      list.sort(byNewest);
    }
    return list;
  }

  /**
   * Следующая запись в уже отфильтрованном и отсортированном видимом списке.
   * Текущей записи нет в списке → первая видимая; следующей нет → null.
   */
  function pickNextEntry(list, currentId) {
    const items = (Array.isArray(list) ? list : []).filter(Boolean);
    if (!items.length) return null;
    const index = items.findIndex(function (entry) { return entry.id === currentId; });
    if (index === -1) return items[0];
    return items[index + 1] || null;
  }

  /** «Найдено: 3 записи · 4.51 МБ» — итог выдачи для счётчика. */
  function formatFound(count, bytes) {
    return "Найдено: " + (Number(count) || 0) + " " +
      utils.pluralRu(count, "record") + " · " + utils.formatBytes(bytes);
  }

  /* ------------------------------------------------------------------------
     Blob URL: освобождение
     ------------------------------------------------------------------------ */

  function release(id) {
    const player = players.get(id);
    if (!player) return;

    // Прослушивание этой карточки было активно — служба снимает владение
    // арбитражем, иначе «пауза ради паузы» оставит эфир заглушённым.
    // (В тестах служба записи может быть не подключена.)
    if (MR.recorder && MR.recorder.getPlaybackAudio &&
        MR.recorder.getPlaybackAudio() === player.audio) {
      MR.recorder.stopPlayback();
    }

    try { player.audio.pause(); } catch (error) { /* элемент уже удалён */ }
    try {
      player.audio.removeAttribute("src");
      player.audio.load();
    } catch (error) {
      // Некоторые браузеры не дают load() без src — не критично.
    }

    if (player.url) {
      try { URL.revokeObjectURL(player.url); } catch (error) { /* уже отозван */ }
    }

    players.delete(id);
  }

  function releaseAll() {
    Array.from(players.keys()).forEach(release);
  }

  /* ------------------------------------------------------------------------
     Отрисовка
     ------------------------------------------------------------------------ */

  /** Текущий текст поиска (пусто, если поля нет в разметке). */
  function currentQuery() {
    return searchEl ? String(searchEl.value || "") : "";
  }

  /** Текущий режим сортировки: "date" (по умолчанию) или "size". */
  function currentSort() {
    return sortEl && sortEl.value === "size" ? "size" : "date";
  }

  /** Текущий режим прослушивания архива (off, если стор ещё не подключён). */
  function recordingsMode() {
    const ui = store && store.state ? store.state.ui : null;
    const value = ui ? ui.recordingsMode : "off";
    return value === "next" || value === "repeat" ? value : "off";
  }

  /** Синхронизирует кнопки режима в шапке с ui.recordingsMode. */
  function syncModeButtons() {
    const mode = recordingsMode();

    if (autoplayBtn) {
      const on = mode === "next";
      const label = "Автопродолжение: " + (on ? "включено" : "выключено");
      autoplayBtn.setAttribute("aria-pressed", String(on));
      autoplayBtn.setAttribute("aria-label", label);
      autoplayBtn.setAttribute("title", label);
    }

    if (repeatBtn) {
      const on = mode === "repeat";
      const label = "Автоповтор: " + (on ? "включено" : "выключено");
      repeatBtn.setAttribute("aria-pressed", String(on));
      repeatBtn.setAttribute("aria-label", label);
      repeatBtn.setAttribute("title", label);
    }
  }

  function toggleRecordingsAutoplay() {
    if (!store || typeof store.setRecordingsMode !== "function") return;
    store.setRecordingsMode(recordingsMode() === "next" ? "off" : "next");
    syncModeButtons();
  }

  function toggleRecordingsRepeat() {
    if (!store || typeof store.setRecordingsMode !== "function") return;
    store.setRecordingsMode(recordingsMode() === "repeat" ? "off" : "repeat");
    syncModeButtons();
  }

  /**
   * Счётчики и пустое состояние. Отличаем пустой архив («Архив пока пуст»)
   * от пустой выдачи поиска («Ничего не найдено»): при непустом архиве и
   * нулевой выдаче поиск не сошёлся.
   */
  function updateChrome(visibleEntries) {
    const visible = (visibleEntries || []).filter(Boolean);
    const total = entries.length;

    if (countEl) {
      countEl.textContent = total + " " + utils.pluralRu(total, "record");
    }
    if (clearBtn) clearBtn.hidden = total === 0;

    if (emptyEl) {
      const empty = total === 0
        ? {
            title: "Архив пока пуст",
            text: "Включите радио и нажмите ⏺ в плеере — запись появится здесь.",
          }
        : { title: "Ничего не найдено", text: "Измените запрос или очистите поиск." };

      if (emptyTitleEl) emptyTitleEl.textContent = empty.title;
      if (emptyTextEl) emptyTextEl.textContent = empty.text;
      emptyEl.hidden = visible.length > 0;
    }

    if (foundEl) {
      const active = utils.parseSearchQuery(currentQuery()).length > 0;
      if (active) {
        let bytes = 0;
        visible.forEach(function (entry) {
          bytes += Number(entry.size) || 0;
        });
        foundEl.textContent = formatFound(visible.length, bytes);
        foundEl.hidden = false;
      } else {
        foundEl.textContent = "";
        foundEl.hidden = true;
      }
    }
  }

  /**
   * Применяет поиск и сортировку к уже построенному списку карточек:
   * не подошедшие записи скрываются, видимые переставляются в порядок
   * сортировки. Карточки и плееры не пересоздаются — звучащая запись
   * не прерывается, blob-ы не перечитываются.
   */
  function applyControls() {
    if (!listEl) return;

    const visible = visibleEntries();
    const visibleIds = Object.create(null);
    visible.forEach(function (entry) {
      if (entry && entry.id) visibleIds[entry.id] = true;
    });

    Array.from(listEl.children).forEach(function (card) {
      const id = card.dataset ? card.dataset.recordId : "";
      if (!id) return;
      card.hidden = !visibleIds[id];
    });

    // appendChild переносит узел в конец — за проход получаем новый порядок.
    visible.forEach(function (entry) {
      const card = entry ? cardById(entry.id) : null;
      if (card && card.parentNode === listEl) listEl.appendChild(card);
    });

    updateChrome(visible);
  }

  /** Видимый порядок архива — тот же, что применяет applyControls. */
  function visibleEntries() {
    return sortEntries(filterEntries(entries, currentQuery()), currentSort());
  }

  /** Карточка записи в списке по id (или null). */
  function cardById(id) {
    if (!listEl || !id) return null;
    return listEl.querySelector('[data-record-id="' + id + '"]');
  }

  function scheduleSearchApply() {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(function () {
      searchTimer = null;
      applyControls();
    }, SEARCH_DEBOUNCE_MS);
  }

  function handleSearchInput() {
    scheduleSearchApply();
  }

  function handleSortChange() {
    applyControls();
  }

  /**
   * Занятый объём хранилища (navigator.storage.estimate через сервис).
   * Если оценка недоступна — элемент скрыт. Устаревший ответ не применяем.
   */
  function updateUsage() {
    if (!usageEl) return Promise.resolve();

    const token = (usageToken += 1);
    return MR.recordings.getUsage().then(function (info) {
      if (token !== usageToken || !usageEl) return;

      if (!info || !info.supported) {
        usageEl.hidden = true;
        usageEl.textContent = "";
        return;
      }

      let text = "Занято: " + utils.formatBytes(info.usedBytes || 0);
      if (Number(info.quotaBytes) > 0) {
        text += " из " + utils.formatBytes(info.quotaBytes);
      }
      usageEl.textContent = text;
      usageEl.hidden = false;
    }).catch(function () {
      if (token !== usageToken || !usageEl) return;
      usageEl.hidden = true;
      usageEl.textContent = "";
    });
  }

  function createCard(entry) {
    const durationSec = Math.max(0, (Number(entry.durationMs) || 0) / 1000);

    // blob подгружается лениво (по клику ▶/⤓ или при переименовании):
    // список записей не тянет аудио целиком, только метаданные.
    const audio = dom.el("audio", { preload: "metadata" });

    const toggle = dom.el("button", {
      class: "icon-btn icon-btn--sm record-card__toggle",
      type: "button",
      text: "▶",
      attrs: { "aria-label": "Слушать запись", "aria-pressed": "false" },
    });

    const seek = dom.el("input", {
      type: "range",
      class: "record-card__seek",
      min: "0",
      max: String(Math.max(0, Math.floor(durationSec))),
      step: "0.1",
      value: "0",
      attrs: { "aria-label": "Перемотка записи" },
    });
    seek.disabled = !(durationSec > 0);

    const time = dom.el("span", {
      class: "record-card__time",
      text: "00:00 / " + formatClock(entry.durationMs),
    });

    const download = dom.el("a", {
      class: "icon-btn icon-btn--sm record-card__download",
      href: "#",
      download: MR.recordings.fileName(entry),
      text: "⤓",
      attrs: { "aria-label": "Скачать запись", title: "Скачать файл" },
    });

    const removeBtn = dom.el("button", {
      class: "icon-btn icon-btn--sm record-card__remove",
      type: "button",
      text: "✕",
      attrs: { "aria-label": "Удалить запись", title: "Удалить запись" },
    });

    // Скорость воспроизведения записи: 0.75× / 1× / 1.25× / 1.5× / 2×.
    const speedBtn = dom.el("button", {
      class: "icon-btn icon-btn--sm record-card__speed",
      type: "button",
      text: "1×",
      attrs: {
        "aria-label": "Скорость воспроизведения: 1×",
        title: "Скорость воспроизведения",
      },
    });

    const player = {
      audio: audio,
      url: "",
      durationSec: durationSec,
      button: toggle,
      seek: seek,
      time: time,
      blobReady: null,
    };
    players.set(entry.id, player);

    function attachUrl() {
      if (player.url) return player.url;
      if (!entry.blob) return "";

      const url = URL.createObjectURL(entry.blob);
      player.url = url;
      audio.src = url;
      download.href = url;
      return url;
    }

    /** Ленивая загрузка blob по id; true — blob есть и URL готов. */
    function ensureBlob() {
      if (entry.blob) {
        attachUrl();
        return Promise.resolve(true);
      }
      if (player.blobReady) return player.blobReady;

      player.blobReady = MR.recordings.get(entry.id).then(function (full) {
        if (!full || !full.blob) return false;
        entry.blob = full.blob;
        if (Number.isFinite(Number(full.size))) entry.size = full.size;
        attachUrl();
        return true;
      }).catch(function () {
        return false;
      }).then(function (ok) {
        player.blobReady = null;
        return ok;
      });

      return player.blobReady;
    }

    function startPlayback() {
      // Одновременно слышим только один источник (A1): служба записи глушит
      // эфир и превью, а предыдущую запись останавливает сама.
      const url = attachUrl();
      if (!url) {
        store.emit("notice", {
          level: "warning",
          message: "Не удалось открыть запись — файл не найден в архиве.",
        });
        return;
      }
      if (!MR.recorder || typeof MR.recorder.startPlayback !== "function") {
        // Служба записи не подключена (заглушки тестов) — прямое включение.
        const started = audio.play();
        if (started && typeof started.catch === "function") {
          started.catch(function () { setPlaying(false); });
        }
        return;
      }
      MR.recorder.startPlayback(audio);
    }

    /** Общий путь карточки: ленивая догрузка blob → startPlayback (арбитраж A1). */
    function playStoredEntry() {
      return ensureBlob().then(function (ok) {
        if (!ok) {
          store.emit("notice", {
            level: "warning",
            message: "Не удалось открыть запись — файл не найден в архиве.",
          });
          return false;
        }
        startPlayback();
        return true;
      });
    }
    player.playStoredEntry = playStoredEntry;

    function totalLabel() {
      return formatClock(player.durationSec * 1000);
    }

    function syncTime() {
      time.textContent = formatClock(audio.currentTime * 1000) + " / " + totalLabel();
    }

    /** Сброс позиции карточки в начало: звук, ползунок и подпись. */
    function resetToStart() {
      audio.currentTime = 0;
      seek.value = "0";
      syncTime();
    }

    function syncDuration() {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        player.durationSec = audio.duration;
      }
      seek.max = String(Math.max(0, Math.floor(player.durationSec)));
      seek.disabled = !(player.durationSec > 0);
      syncTime();
    }

    function setPlaying(active) {
      toggle.textContent = active ? "⏸" : "▶";
      toggle.setAttribute("aria-pressed", String(active));
      toggle.setAttribute("aria-label", active ? "Пауза записи" : "Слушать запись");
    }

    toggle.addEventListener("click", function () {
      // Служба записи может быть не подключена (заглушки тестов).
      const recorderService = MR.recorder;
      if (recorderService && typeof recorderService.isPlaybackActive === "function") {
        if (recorderService.isPlaybackActive() && recorderService.getPlaybackAudio() === audio) {
          // Тот же источник — кнопка работает как пауза/продолжение.
          audio.pause();
          return;
        }
        if (recorderService.isPlaybackActive()) {
          // Звучит другая запись или источник — арбитраж сам их остановит.
          recorderService.stopPlayback();
        }
      }

      playStoredEntry();
    });

    audio.addEventListener("play", function () { setPlaying(true); });
    audio.addEventListener("pause", function () { setPlaying(false); });
    audio.addEventListener("ended", function () {
      // В конце записи кнопка всегда возвращается в паузу: даже если браузер
      // не прислал pause перед ended, UI не должен остаться с «⏸».
      setPlaying(false);

      const mode = recordingsMode();
      if (mode === "repeat") {
        resetToStart();
        startPlayback();
        return;
      }

      if (mode === "next") {
        const next = pickNextEntry(visibleEntries(), entry.id);
        const nextPlayer = next ? players.get(next.id) : null;
        if (nextPlayer && typeof nextPlayer.playStoredEntry === "function") {
          resetToStart();
          nextPlayer.playStoredEntry();
          return;
        }
      }

      // off и next без следующей видимой записи — штатный сброс без тоста.
      resetToStart();
      if (MR.recorder && typeof MR.recorder.stopPlayback === "function") {
        MR.recorder.stopPlayback();
      }
    });
    audio.addEventListener("timeupdate", function () {
      if (!seek.disabled) {
        seek.value = String(audio.currentTime);
      }
      syncTime();
    });
    audio.addEventListener("loadedmetadata", syncDuration);
    audio.addEventListener("durationchange", syncDuration);
    audio.addEventListener("error", function () {
      store.emit("notice", {
        level: "warning",
        message: "Запись не удалось прочитать — файл повреждён или пуст.",
      });
    });

    seek.addEventListener("input", function () {
      if (seek.disabled) return;
      const position = Math.max(0, Number(seek.value) || 0);
      try {
        audio.currentTime = position;
      } catch (error) {
        // Позиция за пределами длительности — оставляем как есть.
      }
      syncTime();
    });

    removeBtn.addEventListener("click", function () { removeCard(entry.id); });

    speedBtn.addEventListener("click", function () {
      const index = RATES.indexOf(audio.playbackRate);
      const next = RATES[(index + 1) % RATES.length];
      try {
        audio.playbackRate = next;
      } catch (error) {
        return;
      }
      const label = next + "×";
      speedBtn.textContent = label;
      speedBtn.setAttribute("aria-label", "Скорость воспроизведения: " + label);
      speedBtn.title = "Скорость воспроизведения: " + label;
    });

    const titleText = entry.title || entry.stationName;
    const titleEl = dom.el("span", { class: "record-card__station", text: titleText, title: titleText });
    const renameBtn = dom.el("button", {
      class: "icon-btn icon-btn--sm record-card__rename-btn",
      type: "button",
      text: "✎",
      attrs: { "aria-label": "Переименовать запись", title: "Переименовать запись" },
    });
    const metaEl = dom.el("span", {
      class: "record-card__meta",
      text: formatDate(entry.createdAt) + " · " + formatClock(entry.durationMs) +
        " · " + utils.formatBytes(entry.size),
    });

    renameBtn.addEventListener("click", function () {
      if (head.querySelector(".record-card__rename")) return;

      const input = dom.el("input", {
        class: "input input--compact record-card__rename",
        type: "text",
        value: entry.title || entry.stationName,
        maxlength: "80",
        autocomplete: "off",
        attrs: { "aria-label": "Название записи", placeholder: "Название записи" },
      });
      titleEl.hidden = true;
      renameBtn.hidden = true;
      head.insertBefore(input, metaEl);
      input.focus();
      if (typeof input.select === "function") input.select();

      let done = false;
      function finish(commit) {
        if (done) return;
        done = true;

        const value = input.value.trim();
        input.remove();
        titleEl.hidden = false;
        renameBtn.hidden = false;

        if (!commit) {
          renameBtn.focus();
          return;
        }
        if (value === (entry.title || entry.stationName)) return;

        MR.recordings.rename(entry.id, value).then(function (result) {
          if (!result || !result.ok) {
            MR.toast.error("Не удалось переименовать запись.");
            return;
          }
          entry.title = result.entry ? result.entry.title : value;
          titleEl.textContent = entry.title || entry.stationName;
          titleEl.title = titleEl.textContent;
          download.download = MR.recordings.fileName(entry);
          MR.toast.success(entry.title
            ? "Запись переименована."
            : "Записи возвращено имя станции.");
        });
      }

      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      });
      input.addEventListener("blur", function () { finish(true); });
    });

    download.addEventListener("click", function (event) {
      if (player.url) return;
      event.preventDefault();

      ensureBlob().then(function (ok) {
        if (!ok || !player.url) return;
        // Повторный клик уже с готовым href запускает обычное скачивание.
        download.click();
      });
    });

    if (entry.blob) attachUrl();

    // Запись, спасённая при переполнении квоты (D3): живёт в памяти до
    // перезагрузки — карточка честно помечается бейджем.
    let quotaBadge = null;
    if (typeof MR.recordings.isTemporary === "function" &&
        MR.recordings.isTemporary(entry.id)) {
      quotaBadge = dom.el("span", {
        class: "badge record-card__quota-badge",
        text: "до перезагрузки",
        attrs: { title: "Запись не поместилась в архив и хранится в памяти — скачайте её, чтобы не потерять." },
      });
    }

    const head = dom.el(
      "div",
      { class: "record-card__head" },
      titleEl,
      quotaBadge,
      renameBtn,
      metaEl
    );

    const row = dom.el(
      "div",
      { class: "record-card__player" },
      toggle,
      seek,
      time,
      speedBtn,
      download,
      removeBtn
    );

    return dom.el(
      "li",
      { class: "record-card", dataset: { recordId: entry.id } },
      head,
      row,
      audio
    );
  }

  function render(items) {
    if (!listEl) return;

    releaseAll();
    listEl.textContent = "";
    entries = Array.isArray(items) ? items.filter(Boolean) : [];

    entries.forEach(function (entry) {
      listEl.appendChild(createCard(entry));
    });

    applyControls();
  }

  /* ------------------------------------------------------------------------
     Загрузка и действия
     ------------------------------------------------------------------------ */

  function load() {
    if (!listEl) return Promise.resolve();

    syncModeButtons();

    const token = (loadToken += 1);
    loaded = false;

    if (loadingEl) loadingEl.hidden = false;
    if (emptyEl) emptyEl.hidden = true;

    return MR.recordings.list()
      .then(function (items) {
        if (token !== loadToken) return null;
        render(items);
        return MR.recordings.isPersistent();
      })
      .then(function (persistent) {
        if (token !== loadToken) return;
        if (fallbackEl) fallbackEl.hidden = Boolean(persistent);
      })
      .catch(function () {
        if (token !== loadToken) return;
        render([]);
        if (fallbackEl) fallbackEl.hidden = false;
      })
      .then(function () {
        if (token !== loadToken) return;
        loaded = true;
        if (loadingEl) loadingEl.hidden = true;
        updateUsage();
      });
  }

  /**
   * Переполнение квоты (D3): рекордер спас фрагмент в память и показал тост
   * с «Скачать». Здесь открываем окно выбора: список архива должен быть
   * актуальным, поэтому при не загруженной вкладке сначала читаем list().
   * Пока окно открыто, ничего не удаляется — только по кнопке.
   */
  function onQuota(entry) {
    if (!entry || !entry.id || !dom.$("#modal-rec-quota")) return;

    const show = function () { openQuotaModal(entry); };

    if (isVisible() && loaded) {
      show();
      return;
    }

    MR.recordings.list().then(function (items) {
      entries = Array.isArray(items) ? items.filter(Boolean) : [];
    }).catch(function () {
      entries = [];
    }).then(show);
  }

  function onSaved(entry) {
    if (!isVisible() || !listEl) return;

    // Вкладку ещё не открывали — просто подгрузим список целиком.
    if (!loaded || !entry || !entry.id) {
      load();
      return;
    }

    // После выбора в окне «Архив заполнен» часть записей удалена по
    // согласию пользователя — сверяем карточки с актуальным списком.
    MR.recordings.list().then(function (items) {
      if (!Array.isArray(items) || !listEl) return;

      entries = items.filter(Boolean);

      // Убираем карточки записей, которых больше нет в архиве…
      Array.from(listEl.querySelectorAll(".record-card")).forEach(function (card) {
        const id = card.getAttribute("data-record-id");
        if (!id || entries.some(function (item) { return item.id === id; })) return;
        release(id);
        if (card.parentNode) card.parentNode.removeChild(card);
      });

      // …и строим карточки записей, которых ещё нет в DOM: сервис пишет
      // в архив ДО события record:saved, поэтому свежая запись (и любые
      // появившиеся в списке) показывается сразу (№12) — и во вкладке
      // «Карточек», и в панели «Пульта».
      entries.forEach(function (item) {
        if (!item || !item.id || cardById(item.id)) return;
        listEl.appendChild(createCard(item));
      });

      // Запись из события, которой list() не отдал (архив в памяти,
      // гонка ответов) — показываем по данным события.
      if (entry && entry.id &&
          !entries.some(function (item) { return item && item.id === entry.id; }) &&
          !cardById(entry.id)) {
        entries.unshift(entry);
        listEl.appendChild(createCard(entry));
      }

      // Поиск и сортировка решают, показать ли новую карточку и где.
      applyControls();
      updateUsage();
    }).catch(function () {
      // list() не ответила — карточку добавим по данным события.
      if (entries.some(function (item) { return item && item.id === entry.id; }) ||
          cardById(entry.id)) {
        updateUsage();
        return;
      }
      entries.unshift(entry);
      listEl.appendChild(createCard(entry));
      applyControls();
      updateUsage();
    });
  }

  function removeCard(id) {
    MR.modal.confirm({
      title: "Удалить запись?",
      message: "Файл будет удалён из архива. Отменить это нельзя.",
      confirmLabel: "Удалить",
      cancelLabel: "Отмена",
      danger: true,
    }).then(function (ok) {
      if (!ok) return null;
      return MR.recordings.remove(id);
    }).then(function (result) {
      if (!result) return;
      if (result.ok === false) {
        store.emit("notice", { level: "error", message: "Не удалось удалить запись." });
        return;
      }

      release(id);
      const node = listEl ? listEl.querySelector('[data-record-id="' + id + '"]') : null;
      if (node && node.parentNode) node.parentNode.removeChild(node);
      entries = entries.filter(function (item) { return item && item.id !== id; });
      applyControls();
      updateUsage();
      store.emit("notice", { level: "success", message: "Запись удалена." });
    }).catch(function () {
      store.emit("notice", { level: "error", message: "Не удалось удалить запись." });
    });
  }

  function clearAll() {
    MR.modal.confirm({
      title: "Очистить архив?",
      message: "Все сохранённые записи будут удалены из этого браузера. Отменить это нельзя.",
      confirmLabel: "Удалить всё",
      cancelLabel: "Отмена",
      danger: true,
    }).then(function (ok) {
      if (!ok) return null;
      return MR.recordings.clear();
    }).then(function (result) {
      if (!result) return;
      if (result.ok === false) {
        store.emit("notice", { level: "error", message: "Не удалось очистить архив." });
        return;
      }

      render([]);
      updateUsage();
      store.emit("notice", { level: "success", message: "Архив записей очищен." });
    }).catch(function () {
      store.emit("notice", { level: "error", message: "Не удалось очистить архив." });
    });
  }

  function isVisible() {
    if (store.state.view === "recordings") return true;
    // №12: в «Пульте» панель «Записи» физически переносится в
    // #pult-panel-modal (или контентный слой), а state.view остаётся
    // "stations" — событие "view" не приходит. Панель считается открытой,
    // пока она фактически видима: hidden снят при переносе и возвращается
    // restorePanel при закрытии. Так record:saved обновляет архив вживую
    // и в «Пульте», а не только во вкладке «Карточек».
    const panel = listEl && typeof listEl.closest === "function"
      ? listEl.closest("#panel-recordings")
      : null;
    return Boolean(panel && !panel.hidden);
  }

  /* ------------------------------------------------------------------------
     Жизненный цикл
     ------------------------------------------------------------------------ */

  function init() {
    listEl = dom.$("#recordings-list");
    if (!listEl) return;

    emptyEl = dom.$("#recordings-empty");
    emptyTitleEl = emptyEl ? emptyEl.querySelector(".empty-state__title") : null;
    emptyTextEl = emptyEl ? emptyEl.querySelector(".empty-state__text") : null;
    countEl = dom.$("#recordings-count");
    usageEl = dom.$("#recordings-usage");
    clearBtn = dom.$("#recordings-clear");
    fallbackEl = dom.$("#recordings-fallback");
    loadingEl = dom.$("#recordings-loading");
    searchEl = dom.$("#rec-search");
    sortEl = dom.$("#rec-sort");
    foundEl = dom.$("#rec-found");
    autoplayBtn = dom.$("#recordings-autoplay");
    repeatBtn = dom.$("#recordings-repeat");

    MR.commands.register("recordings:clear", clearAll);
    MR.commands.register("recordings:autoplay", toggleRecordingsAutoplay);
    MR.commands.register("recordings:repeat", toggleRecordingsRepeat);

    // Кнопки режима синхронизируются по любому ui-событию: режим меняется
    // только действием стора setRecordingsMode.
    offs.push(store.on("ui", syncModeButtons));

    offs.push(store.on("view", function () {
      if (!active) return;
      if (isVisible()) load();
    }));

    offs.push(store.on("record:saved", onSaved));

    // Переполнение архива (D3): рекордер уже предупредил тостом и предложил
    // скачать фрагмент — здесь предлагаем выбор, что удалить, и повторяем
    // сохранение только по явному согласию. Отмена ничего не трогает.
    offs.push(store.on("record:quota", onQuota));

    if (searchEl) searchEl.addEventListener("input", handleSearchInput);
    if (sortEl) sortEl.addEventListener("change", handleSortChange);

    updateChrome([]);
    entries = [];
    syncModeButtons();

    if (isVisible()) load();
  }

  function dispose() {
    disposed = true;
    offs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    offs = [];
    if (quotaSession) closeQuotaSession("dispose");
    loadToken += 1;
    usageToken += 1;
    loaded = false;
    entries = [];
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    if (searchEl) searchEl.removeEventListener("input", handleSearchInput);
    if (sortEl) sortEl.removeEventListener("change", handleSortChange);
    releaseAll();
  }

  /**
   * T12: неактивность «Карточек» не отключает record:saved/record:quota
   * (панель «Записи» живёт и в «Пульте») — только откладывает load().
   */
  function setActive(next) {
    const value = Boolean(next);
    if (disposed || value === active) return;
    active = value;
    if (!value) {
      loadToken += 1;
      usageToken += 1;
      if (searchTimer) {
        clearTimeout(searchTimer);
        searchTimer = null;
      }
      return;
    }
    if (isVisible()) load();
  }

  MR.recordingsUI = {
    init: init,
    dispose: dispose,
    setActive: setActive,
    // №12: «Пульт» переносит панель в свою модалку/слой без события view —
    // при открытии список перечитывается этим методом (см. ui/pult/index.js).
    load: load,
    formatClock: formatClock,
    filterEntries: filterEntries,
    sortEntries: sortEntries,
    formatFound: formatFound,
    pickNextEntry: pickNextEntry,
    // D3: окно «Архив заполнен» — для тестов сценария приёмки.
    openQuotaModal: openQuotaModal,
    preselectOldest: preselectOldest,
  };
})(window);
