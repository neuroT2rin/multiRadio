/**
 * ui/timemachine.js — тайм-машина в фокус-режиме зоны визуализации потока.
 * Одна логика и одно состояние на две поверхности: «Карточки»
 * (.mini-visualizer, узлы #timemachine*) и «Пульт» (#pult-wave-wrap,
 * узлы #pult-timemachine*). Узлы лишь отображают состояние.
 *
 * Справа — живой эфир, левее — буфер последних минут. Позиция ползунка
 * считается от правого края: отмотка Δ остаётся постоянной, поэтому по мере
 * роста буфера ползунок сам сдвигается вправо, к эфиру.
 *
 * Режим фрагмента (F3): кнопка «✂ Фрагмент» поверх шкалы поднимает слой
 * выбора — две ручки (начало/конец) и подсветку выбранного куска. Границы
 * хранятся как отступы от живого края в прошлое: clipStart — сколько секунд
 * назад фрагмент начинается (старее), clipEnd — сколько секунд назад
 * заканчивается (новее); clipStart ≥ clipEnd + 1. Перетаскивание ручек и
 * два последовательных клика по шкале задают границы, стрелки двигают
 * активную ручку, Esc или повторный «✂» отменяют выбор.
 *
 * «⤓ WAV» в режиме фрагмента скачивает диапазон через
 * MR.timemachine.exportClip(clipEnd, clipStart − clipEnd) — параметры
 * сервиса отсчитываются от живого края, поэтому secondsBack = clipEnd.
 * Позиция прослушивания при этом не трогается. Если начало фрагмента
 * уже вытеснено буфером (окно сузилось), экспорт отказывает warning-тостом
 * «доступно с −N с», а не качает молча другой кусок.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;

  /*
   * Поверхности (surfaces) — одинаковый набор узлов тайм-машины в разных
   * компоновках («Карточки» — .mini-visualizer, «Пульт» — полоса
   * #pult-wave-wrap). Логика, состояние отмотки и границы фрагмента общие:
   * узлы лишь отображают одно и то же состояние. Новые id «Пульта» имеют
   * префикс pult-timemachine-… и не дублируют id «Карточек».
   */
  let surfaces = [];
  /** Поверхность «Карточек»: T12-заморозка скрывает только её отрисовку. */
  let cardsSurface = null;
  /** Вектор жеста фрагмента: какая поверхность тянет ручку. */
  let clipDragSurface = null;
  /* Общие глобальные слушатели и подписка (живут, пока есть поверхности). */
  let offs = [];
  let disposed = false;

  /** Сколько последних секунд буфера скачивать по кнопке (если буфер короче — весь). */
  const EXPORT_SECONDS = 30;
  /** Минимальная длина фрагмента, секунды. */
  const CLIP_MIN_SECONDS = 1;

  const EXPORT_ERRORS = {
    "perf-mode": "В минималистичном режиме экспорт буфера недоступен.",
    "disabled": "Буфер эфира выключен в настройках.",
    "unavailable": "Буфер эфира сейчас недоступен.",
    "empty": "Буфер эфира пуст — пока нечего экспортировать.",
  };

  /** Целые секунды отставания: «−5 с», начиная с минуты — «−1:05». */
  function formatLag(seconds) {
    const total = Math.max(1, Math.round(seconds));
    if (total >= 60) {
      const minutes = Math.floor(total / 60);
      return "−" + minutes + ":" + String(total % 60).padStart(2, "0");
    }
    return "−" + total + " с";
  }

  /** Граница фрагмента в подписи: всегда минуты:секунды — «−0:45», «−1:20». */
  function formatClipBound(seconds) {
    const total = Math.max(0, Math.round(seconds));
    const minutes = Math.floor(total / 60);
    return "−" + minutes + ":" + String(total % 60).padStart(2, "0");
  }

  /** Длительность фрагмента: «35 с», с минуты — «1:05». */
  function formatClipLength(seconds) {
    const total = Math.max(0, Math.round(seconds));
    if (total >= 60) {
      const minutes = Math.floor(total / 60);
      return minutes + ":" + String(total % 60).padStart(2, "0");
    }
    return total + " с";
  }

  /* --------------------------------------------------------------------
     Режим фрагмента: границы — отступы от живого края (секунды назад).
     clipStart — старая граница (больше секунд назад), clipEnd — новая.
     -------------------------------------------------------------------- */

  let clipMode = false;
  let clipStart = 0;
  let clipEnd = 0;
  /** Ручка, которую тянут: "start" | "end". */
  let clipDrag = null;
  /** Ждёт второй клик по шкале (первый задал начало). */
  let clipSecondClick = false;

  /** Доступное окно буфера в целых секундах (≥ 0). */
  function clipWindowSeconds() {
    if (!MR.timemachine.isEnabled() || store.state.ui.compatMode) return 0;
    const available = MR.timemachine.availableSeconds();
    if (!(available > 0)) return 0;
    return Math.max(1, Math.floor(available));
  }

  /**
   * Клампит границы в доступное окно. Вызывается при включении режима и
   * перед экспортом; рендер по событию timemachine окно не сужает —
   * вытесненное начало должно остаться видимым для предупреждения.
   * Перевёрнутые границы не разворачиваются: конец подтягивается под
   * начало с минимальной длиной.
   */
  function clampClipBounds() {
    const windowSeconds = clipWindowSeconds();
    if (windowSeconds < CLIP_MIN_SECONDS) return false;

    // Начало — от минимума до дна доступного окна.
    clipStart = Math.round(utils.clamp(clipStart, CLIP_MIN_SECONDS, windowSeconds));
    // Конец — между эфиром и началом с запасом минимальной длины.
    clipEnd = Math.round(utils.clamp(clipEnd, 0, Math.max(0, clipStart - CLIP_MIN_SECONDS)));
    return true;
  }

  /** Длительность выбранного фрагмента, секунды. */
  function clipDuration() {
    return Math.max(0, Math.round(clipStart - clipEnd));
  }

  /**
   * Начало фрагмента уже вытеснено буфером? Окно могло сузиться после того,
   * как пользователь поставил ручку: тогда запрошенный кусок в прошлом
   * больше недоступен.
   */
  function clipStartDisplaced() {
    if (!clipMode) return false;
    const windowSeconds = clipWindowSeconds();
    if (windowSeconds <= 0) return true;
    return clipStart > windowSeconds;
  }

  /** Доля (0..1) отступа в прошлое: 0 — живой край, 1 — дно окна. */
  function clipFraction(secondsBack) {
    const windowSeconds = clipWindowSeconds();
    if (windowSeconds <= 0) return 0;
    return utils.clamp(secondsBack / windowSeconds, 0, 1);
  }

  /** Отступ (секунды назад) для доли шкалы: 0 — эфир, 1 — самое старое. */
  function clipBackFromFraction(fraction) {
    const windowSeconds = clipWindowSeconds();
    if (windowSeconds <= 0) return 0;
    return utils.clamp(Math.round(utils.clamp(fraction, 0, 1) * windowSeconds), 0, windowSeconds);
  }

  /** Горизонтальная геометрия шкалы поверхности (клиентские координаты). */
  function sliderMetrics(s) {
    if (!s || !s.slider) return null;
    const rect = s.slider.getBoundingClientRect();
    if (!rect || !(rect.width > 0)) return null;
    return { left: rect.left, width: rect.width };
  }

  /** Переводит clientX в долю шкалы (0 = живой край, 1 = самое старое). */
  function fractionFromEvent(s, event) {
    const metrics = sliderMetrics(s);
    if (!metrics) return null;
    const x = utils.clamp(event.clientX - metrics.left, 0, metrics.width);
    return x / metrics.width;
  }

  /** Пересчитывает долю шкалы с учётом перевернутой оси. */
  function fractionForBack(secondsBack) {
    // Кадры: доля 0 (левый край) = самое старое, 1 (правый) = эфир,
    // а отступ в прошлое растёт справа налево. Но удобнее для пользователя
    // оставить ось шкалы: левый край — дно окна (старое), правый — эфир.
    // Тогда отступ в секундах назад убывает слева направо: доля = back/window.
    return clipFraction(secondsBack);
  }

  /** Обновляет DOM режима фрагмента на всех поверхностях. */
  function renderClip() {
    surfaces.forEach(renderClipSurface);
  }

  function renderClipSurface(s) {
    if (!s || !s.clipLayer) return;
    const layer = s.clipLayer;
    const range = s.clipRange;
    const startHandle = s.clipStartHandle;
    const endHandle = s.clipEndHandle;
    const label = s.clipLabel;
    if (!range || !startHandle || !endHandle) return;

    if (!clipMode) {
      layer.hidden = true;
      range.hidden = true;
      startHandle.hidden = true;
      endHandle.hidden = true;
      if (label) {
        label.hidden = true;
        label.textContent = "";
      }
      return;
    }

    // Ось шкалы: доля 0 — живой эфир, доля 1 — самое старое доступное.
    // Начало (старее) левее конца: startFraction ≤ endFraction.
    const startFraction = clipFraction(clipStart);
    const endFraction = clipFraction(clipEnd);

    layer.hidden = false;
    range.style.left = (startFraction * 100) + "%";
    range.style.width = Math.max(0, (endFraction - startFraction) * 100) + "%";
    range.hidden = false;

    startHandle.style.left = (startFraction * 100) + "%";
    endHandle.style.left = (endFraction * 100) + "%";
    startHandle.hidden = false;
    endHandle.hidden = false;

    const windowSeconds = clipWindowSeconds();
    startHandle.setAttribute("aria-valuemin", "0");
    startHandle.setAttribute("aria-valuemax", String(windowSeconds));
    startHandle.setAttribute("aria-valuenow", String(Math.round(clipStart)));
    endHandle.setAttribute("aria-valuemin", "0");
    endHandle.setAttribute("aria-valuemax", String(windowSeconds));
    endHandle.setAttribute("aria-valuenow", String(Math.round(clipEnd)));

    if (label) {
      let text = "Фрагмент: " + formatClipBound(clipStart) + " … " + formatClipBound(clipEnd) +
        " (" + formatClipLength(clipDuration()) + ")";
      if (clipStartDisplaced()) {
        text += " — начало уже вытеснено, доступно с " + formatBack(windowSeconds);
      }
      label.textContent = text;
      label.hidden = false;
    }
  }

  /**
   * Включает/выключает режим выбора фрагмента. При включении задаёт
   * разумные границы по текущему окну (30 с от живого края или меньше).
   */
  function toggleClipMode(force) {
    const next = typeof force === "boolean" ? force : !clipMode;
    if (next === clipMode) return clipMode;

    if (next) {
      const windowSeconds = clipWindowSeconds();
      if (windowSeconds < CLIP_MIN_SECONDS) {
        MR.toast.warning("Буфер эфира пуст — не из чего вырезать фрагмент.");
        renderClip();
        return clipMode;
      }
      clipMode = true;
      clipSecondClick = false;
      // Удобный стартовый выбор: последние 30 с, но не шире окна.
      clipEnd = 0;
      const wanted = Math.min(EXPORT_SECONDS, windowSeconds);
      clipStart = utils.clamp(wanted, clipEnd + CLIP_MIN_SECONDS, windowSeconds);
    } else {
      clipMode = false;
      clipSecondClick = false;
      clipDrag = null;
    }

    surfaces.forEach(function (s) {
      if (!s.clipButton) return;
      s.clipButton.setAttribute("aria-pressed", clipMode ? "true" : "false");
      s.clipButton.title = clipMode
        ? "Отменить выбор фрагмента (Esc)"
        : "Вырезать фрагмент из отмотки";
    });

    renderClip();
    render();
    return clipMode;
  }

  /** Скачивает выбранный диапазон как WAV: exportClip(secondsBack, duration). */
  function exportClipRange() {
    if (!clipMode) return exportClip();

    // Вытесненное начало — предупреждаем и не качаем молча другой кусок.
    if (clipStartDisplaced()) {
      const windowSeconds = clipWindowSeconds();
      MR.toast.warning("Начало фрагмента уже вытеснено из буфера — доступно с " +
        formatBack(windowSeconds) + ". Переставьте ручку начала ближе к эфиру.");
      return;
    }

    // Параметры сервиса отсчитываются от живого края: secondsBack — новая
    // граница (clipEnd), duration — длина куска в прошлое.
    const secondsBack = clipEnd;
    const duration = clipDuration();
    const result = MR.timemachine.exportClip(secondsBack, duration);
    if (!result || !result.ok) {
      const error = result && result.error;
      MR.toast.error(EXPORT_ERRORS[error] || "Не удалось экспортировать фрагмент эфира.");
      render();
      return;
    }

    downloadWav(result);
    MR.toast.success("Фрагмент вырезан: " + formatClipLength(result.seconds) + " (" +
      formatClipBound(clipStart) + " … " + formatClipBound(clipEnd) + ", WAV).");
  }

  /** Скачивание результата exportClip через Blob и object URL. */
  function downloadWav(result) {
    const blob = new Blob([result.buffer], { type: "audio/wav" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = result.filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  /** Тянет ручку границы по указателю. */
  function updateHandleFromPointer(s, event) {
    const fraction = fractionFromEvent(s, event);
    if (fraction === null) return;
    const back = clipBackFromFraction(fraction);
    setHandleBack(clipDrag, back);
  }

  /**
   * Ставит границу ручки с соблюдением минимальной длины и окна.
   * Границы позволяют перейти друг за друга: тогда фрагмент переворачивается.
   */
  function setHandleBack(which, back) {
    if (which !== "start" && which !== "end") return;
    const windowSeconds = clipWindowSeconds();
    if (windowSeconds < CLIP_MIN_SECONDS) return;

    const value = Math.round(utils.clamp(back, 0, windowSeconds));
    if (which === "start") {
      // Начало не может подойти к концу ближе минимальной длины и не моложе эфира.
      const min = Math.min(clipEnd + CLIP_MIN_SECONDS, windowSeconds);
      clipStart = utils.clamp(value, min, windowSeconds);
    } else {
      // Конец — между эфиром и началом с запасом минимальной длины.
      const max = Math.max(0, clipStart - CLIP_MIN_SECONDS);
      clipEnd = utils.clamp(value, 0, max);
    }
    renderClip();
  }

  /** Клик по шкале: первый задаёт начало, второй — конец. */
  function handleSliderClickForClip(s, event) {
    const fraction = fractionFromEvent(s, event);
    if (fraction === null) return;
    const windowSeconds = clipWindowSeconds();
    if (windowSeconds < CLIP_MIN_SECONDS) return;

    const back = clipBackFromFraction(fraction);

    if (!clipSecondClick) {
      // Первый клик — начало; конец ставим на эфир, чтобы кусок был «от сюда к эфиру».
      clipStart = utils.clamp(back, CLIP_MIN_SECONDS, windowSeconds);
      clipEnd = 0;
      clipSecondClick = true;
    } else {
      const clicked = utils.clamp(back, 0, windowSeconds);
      if (clicked < clipStart) {
        // Клик ближе к эфиру, чем текущее начало, — это конец фрагмента.
        clipEnd = clicked;
        clipSecondClick = false;
      } else {
        // Клик старее начала — начинаем новый выбор от этого места.
        clipStart = utils.clamp(clicked, CLIP_MIN_SECONDS, windowSeconds);
        clipEnd = 0;
        clipSecondClick = true;
      }
    }

    renderClip();
  }

  function onHandlePointerDown(s, event, which) {
    if (!clipMode) return;
    event.preventDefault();
    clipDrag = which;
    clipDragSurface = s;
    clipSecondClick = false;
    const target = which === "start" ? s.clipStartHandle : s.clipEndHandle;
    if (target && target.setPointerCapture) {
      try { target.setPointerCapture(event.pointerId); } catch (error) { /* noop */ }
    }
  }

  function onPointerMove(event) {
    if (!clipDrag || !clipDragSurface) return;
    updateHandleFromPointer(clipDragSurface, event);
  }

  function onPointerUp() {
    if (!clipDrag) return;
    clipDrag = null;
    clipDragSurface = null;
    renderClip();
  }

  function onClipKeydown(event, which) {
    if (!clipMode) return;
    const step = event.shiftKey ? 10 : 1;

    if (event.key === "Escape") {
      event.preventDefault();
      toggleClipMode(false);
      return;
    }

    let handled = true;
    const current = which === "start" ? clipStart : clipEnd;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      // Левее по шкале — старее: отступ в прошлое растёт.
      setHandleBack(which, current + step);
    } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      setHandleBack(which, current - step);
    } else {
      handled = false;
    }

    if (handled) event.preventDefault();
  }

  /** Esc в любом месте отменяет режим фрагмента. */
  function onDocumentKeydown(event) {
    if (!clipMode) return;
    if (event.key !== "Escape") return;
    if (MR.shortcuts && typeof MR.shortcuts.isTypingTarget === "function" &&
      MR.shortcuts.isTypingTarget(event.target)) return;
    event.preventDefault();
    toggleClipMode(false);
  }

  /** Граница «доступно с −N с» в тостах и подписи: «−40 с», «−1:20». */
  function formatBack(seconds) {
    const total = Math.max(0, Math.round(seconds));
    if (total >= 60) {
      const minutes = Math.floor(total / 60);
      return "−" + minutes + ":" + String(total % 60).padStart(2, "0");
    }
    return "−" + total + " с";
  }

  /** Бейдж отставания виден только пока слушается буфер. */
  function renderLag(s, buffered) {
    const lagBadge = s.lag;
    if (!lagBadge) return;

    const rewind = buffered ? MR.timemachine.getRewind() : 0;
    if (!buffered || !(rewind > 0)) {
      lagBadge.hidden = true;
      lagBadge.textContent = "";
      lagBadge.removeAttribute("title");
      lagBadge.removeAttribute("aria-label");
      return;
    }

    const total = Math.max(1, Math.round(rewind));
    lagBadge.textContent = formatLag(rewind);
    lagBadge.title = "Вы отстаёте от эфира на " + total + " " +
      utils.pluralRu(total, "second");
    lagBadge.setAttribute("aria-label", lagBadge.title);
    lagBadge.hidden = false;
  }

  /**
   * BUG[8]: класс-модификатор «звучит буфер» на виджете визуализатора.
   * css/layouts/cards.css при .is-buffer-live показывает кнопку LIVE даже вне
   * фокус-режима №26 — вернуться к прямому эфиру можно без двойного клика.
   * Остальные элементы (бейдж отставания, «⤓ WAV», «✂ Фрагмент», ползунок)
   * остаются скрытыми до .is-focused. Класс снимается при возврате в live,
   * паузе и выключенном буфере; render() зовёт по событию `timemachine`
   * стора (и раз в секунду его интервалом).
   */
  function renderLiveException(s, playing) {
    if (!s || !s.widget) return;
    s.widget.classList.toggle("is-buffer-live", Boolean(playing));
  }

  function render() {
    surfaces.forEach(renderSurface);
  }

  /** Отрисовка одной поверхности: узлы «Карточек» или «Пульта». */
  function renderSurface(s) {
    if (!s || !s.slider) return;
    // T12: скрытая поверхность «Карточек» не перерисовывается, пока
    // активна другая компоновка; при возврате render() вызовут заново.
    if (s === cardsSurface && s.frozen) return;

    const slider = s.slider;
    const liveButton = s.live;
    const exportButton = s.exportButton;
    const clipButton = s.clipButton;

    // Буфер выключен в настройках или недоступен в compat-режиме:
    // ползунок и кнопка LIVE не нужны.
    if (!MR.timemachine.isEnabled() || store.state.ui.compatMode) {
      slider.hidden = true;
      slider.disabled = true;
      if (liveButton) liveButton.hidden = true;
      if (s.lag) s.lag.hidden = true;
      if (exportButton) {
        exportButton.hidden = true;
        exportButton.disabled = true;
      }
      if (clipButton) {
        clipButton.hidden = true;
        clipButton.disabled = true;
      }
      if (clipMode) toggleClipMode(false);
      renderLiveException(s, false);
      return;
    }

    // BUG[8]: LIVE-исключение фокус-режима №26 — пока буфер звучит.
    renderLiveException(s,
      typeof MR.timemachine.isBufferPlaying === "function" &&
      MR.timemachine.isBufferPlaying()
    );

    slider.hidden = false;

    const available = MR.timemachine.availableSeconds();
    const buffered = MR.timemachine.isBuffered();
    const paused = store.state.playback.status === "paused";
    const max = Math.max(1, Math.floor(available));
    const ready = available >= 2;

    // Экспорт и выбор фрагмента доступны, как только в буфере есть хотя бы
    // один записанный сэмпл: выключенный/пустой буфер, compat и perfMode
    // кнопку скрывают.
    const canExport = available > 0;
    if (exportButton) {
      exportButton.hidden = !canExport;
      exportButton.disabled = !canExport;
      if (canExport) {
        exportButton.title = clipMode
          ? "Скачать выбранный фрагмент буфера эфира в WAV"
          : "Скачать последние секунды буфера эфира в WAV";
      }
    }
    if (clipButton) {
      clipButton.hidden = !canExport;
      clipButton.disabled = !canExport;
    }

    // max = весь буфер; value = max − Δ. Пока Δ постоянна, а буфер растёт,
    // ползунок пропорционально сдвигается вправо, к живому эфиру.
    slider.max = String(max);
    if (!s.dragging && !clipMode) {
      const value = buffered ? Math.max(0, max - MR.timemachine.getRewind()) : max;
      slider.value = String(value);
    }

    // В режиме фрагмента перемотка недоступна: шкала занята границами куска.
    slider.disabled = (!buffered && !ready) || clipMode;
    slider.classList.toggle(s.clippingClass || "timemachine--clipping", clipMode);
    if (clipMode) {
      slider.title = "Выбор фрагмента: тяните ручки или кликните по шкале дважды. Esc — отмена.";
    } else if (buffered) {
      slider.title = paused
        ? "Пауза. Потяните ползунок или нажмите ▶, чтобы слушать буфер."
        : "Вы слушаете буфер. Нажмите LIVE, чтобы вернуться к эфиру.";
      if (liveButton) liveButton.hidden = false;
    } else if (paused) {
      slider.title = ready
        ? "Пауза. Буфер сохранён: потяните влево, чтобы выбрать место."
        : "Пауза. Буфер эфира наполняется…";
      if (liveButton) liveButton.hidden = true;
    } else {
      slider.title = ready
        ? "Буфер эфира: " + Math.round(available) + " с. Потяните влево, чтобы отмотать."
        : "Буфер эфира наполняется…";
      if (liveButton) liveButton.hidden = true;
    }
    if (liveButton && clipMode) liveButton.hidden = true;

    renderClipSurface(s);
    renderLag(s, buffered);
  }

  function applyPosition(s) {
    const slider = s.slider;
    const max = Number(slider.max) || 1;
    const value = Number(slider.value);
    const secondsBack = max - value;

    if (secondsBack < 2) {
      MR.timemachine.returnLive();
    } else if (store.state.playback.isPlaying) {
      MR.timemachine.playFrom(secondsBack);
    } else {
      // На паузе только готовим буфер; Play продолжит с выбранного места.
      MR.timemachine.seek(secondsBack);
    }
  }

  /** Скачивает последние секунды буфера эфира как WAV (Blob + ссылка). */
  function exportClip() {
    if (clipMode) return exportClipRange();
    const result = MR.timemachine.exportClip(0, EXPORT_SECONDS);
    if (!result || !result.ok) {
      const error = result && result.error;
      MR.toast.error(EXPORT_ERRORS[error] || "Не удалось экспортировать фрагмент эфира.");
      render();
      return;
    }

    downloadWav(result);
    const seconds = Math.max(1, Math.round(result.seconds));
    MR.toast.success("Фрагмент эфира сохранён: " + seconds + " " +
      utils.pluralRu(seconds, "second") + " (WAV).");
  }

  /**
   * Собирает поверхность: одинаковые роли узлов в любой компоновке.
   * Отсутствие узлов (тестовый DOM, другая разметка) — поверхность
   * пропускается, модуль продолжает работать на оставшихся.
   */
  function makeSurface(spec) {
    if (!spec || !spec.slider) return null;
    return {
      widget: spec.widget || null,
      slider: spec.slider,
      live: spec.live || null,
      lag: spec.lag || null,
      exportButton: spec.exportButton || null,
      clipButton: spec.clipButton || null,
      clipLayer: spec.clipLayer || null,
      clipRange: spec.clipRange || null,
      clipStartHandle: spec.clipStartHandle || null,
      clipEndHandle: spec.clipEndHandle || null,
      clipLabel: spec.clipLabel || null,
      clippingClass: spec.clippingClass || "timemachine--clipping",
      dragging: false,
      frozen: false,
    };
  }

  function buildSurfaces() {
    cardsSurface = makeSurface({
      widget: dom.$(".mini-visualizer"),
      slider: dom.$("#timemachine"),
      live: dom.$("#timemachine-live"),
      lag: dom.$("#timemachine-lag"),
      exportButton: dom.$("#timemachine-export"),
      clipButton: dom.$("#timemachine-clip"),
      clipLayer: dom.$("#timemachine-clip-layer"),
      clipRange: dom.$("#timemachine-clip-range"),
      clipStartHandle: dom.$("#timemachine-clip-start"),
      clipEndHandle: dom.$("#timemachine-clip-end"),
      clipLabel: dom.$("#timemachine-clip-label"),
      clippingClass: "timemachine--clipping",
    });
    const pultSurface = makeSurface({
      widget: dom.$("#pult-wave-wrap"),
      slider: dom.$("#pult-timemachine"),
      live: dom.$("#pult-timemachine-live"),
      lag: dom.$("#pult-timemachine-lag"),
      exportButton: dom.$("#pult-timemachine-export"),
      clipButton: dom.$("#pult-timemachine-clip"),
      clipLayer: dom.$("#pult-timemachine-clip-layer"),
      clipRange: dom.$("#pult-timemachine-clip-range"),
      clipStartHandle: dom.$("#pult-timemachine-clip-start"),
      clipEndHandle: dom.$("#pult-timemachine-clip-end"),
      clipLabel: dom.$("#pult-timemachine-clip-label"),
      clippingClass: "pult-wave__tm-range--clipping",
    });
    surfaces = [cardsSurface, pultSurface].filter(Boolean);
  }

  /** Слушатели одной поверхности: все они меняют общее состояние. */
  function bindSurface(s) {
    const slider = s.slider;

    // input нужен только чтобы не перебивать позицию во время перетаскивания.
    // Применяем перемотку ровно один раз — по change.
    slider.addEventListener("input", function () {
      s.dragging = true;
    });

    slider.addEventListener("change", function () {
      s.dragging = false;
      if (clipMode) return;
      applyPosition(s);
    });

    // Клик по шкале в режиме фрагмента задаёт границы (два последовательных клика).
    slider.addEventListener("pointerdown", function (event) {
      if (!clipMode) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      handleSliderClickForClip(s, event);
    });

    if (s.live) {
      s.live.addEventListener("click", function () {
        MR.timemachine.returnLive();
      });
    }

    if (s.clipStartHandle) {
      s.clipStartHandle.addEventListener("pointerdown", function (event) {
        onHandlePointerDown(s, event, "start");
      });
      s.clipStartHandle.addEventListener("keydown", function (event) {
        onClipKeydown(event, "start");
      });
    }
    if (s.clipEndHandle) {
      s.clipEndHandle.addEventListener("pointerdown", function (event) {
        onHandlePointerDown(s, event, "end");
      });
      s.clipEndHandle.addEventListener("keydown", function (event) {
        onClipKeydown(event, "end");
      });
    }
  }

  function init() {
    buildSurfaces();
    if (!surfaces.length) return;

    if (MR.commands) {
      MR.commands.register("timemachine:export", exportClip);
      MR.commands.register("timemachine:clip", function () { toggleClipMode(); });
    }

    surfaces.forEach(bindSurface);

    subscribe();
    render();
  }

  function subscribe() {
    if (offs.length) return;
    document.addEventListener("pointermove", onPointerMove);
    offs.push(function () { document.removeEventListener("pointermove", onPointerMove); });
    document.addEventListener("pointerup", onPointerUp);
    offs.push(function () { document.removeEventListener("pointerup", onPointerUp); });
    document.addEventListener("pointercancel", onPointerUp);
    offs.push(function () { document.removeEventListener("pointercancel", onPointerUp); });
    document.addEventListener("keydown", onDocumentKeydown);
    offs.push(function () { document.removeEventListener("keydown", onDocumentKeydown); });
    offs.push(store.on("timemachine", render));
  }

  function unsubscribe() {
    offs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    offs = [];
  }

  /**
   * T12: false — заморозить отрисовку поверхности «Карточек» (компоновка
   * скрыта). Подписка и слушатели документа остаются общими: у «Пульта»
   * теперь своя поверхность тайм-машины в полосе потока, и снимать их
   * нельзя. Границы фрагмента тоже общие — режим не сбрасываем.
   */
  function setActive(next) {
    const value = Boolean(next);
    if (disposed || !cardsSurface) return;
    cardsSurface.frozen = !value;
    if (clipDragSurface === cardsSurface && !value) {
      clipDrag = null;
      clipDragSurface = null;
    }
    if (value) render();
  }

  function dispose() {
    disposed = true;
    unsubscribe();
    clipMode = false;
    clipDrag = null;
    clipDragSurface = null;
    surfaces.forEach(function (s) { renderLiveException(s, false); });
  }

  MR.timemachineUI = {
    init: init,
    render: render,
    exportClip: exportClip,
    dispose: dispose,
    setActive: setActive,
    /** Режим выбора фрагмента (F3): вкл/выкл и состояние для тестов. */
    toggleClipMode: function (force) { return toggleClipMode(force); },
    isClipMode: function () { return clipMode; },
    setClipBounds: function (start, end) {
      // Сначала включаем режим (дефолтные границы), затем ставим свои:
      // toggleClipMode перезаписал бы уже заданные значения.
      if (!clipMode && !toggleClipMode(true)) return;
      clipStart = Math.max(0, Math.round(Number(start) || 0));
      clipEnd = Math.max(0, Math.round(Number(end) || 0));
      clampClipBounds();
      renderClip();
    },
    getClipBounds: function () {
      return { start: clipStart, end: clipEnd, duration: clipDuration() };
    },
    clipStartDisplaced: clipStartDisplaced,
    exportClipRange: exportClipRange,
  };
})(window);
