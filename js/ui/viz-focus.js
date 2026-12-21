/**
 * ui/viz-focus.js — фокус-режим зоны визуализации потока (№26).
 *
 * Дополнительные элементы (отмотка, кнопки) в обычном состоянии скрыты.
 * Двойной клик по зоне визуализации выделяет её акцентным цветом
 * (класс .is-focused) и показывает дополнительные элементы управления;
 * клик вне контура виджета снимает выделение и снова прячет элементы.
 * При долгом наведении курсора (≥ 1 с) над виджетом появляется
 * лёгковесная подсказка «Двойной клик — управление» (div-хинт, паттерн
 * .volume-wheel-hint; title-атрибут не подходит — он всплывает сразу).
 *
 * Виджеты (обе компоновки):
 *  • «Карточки» — .mini-visualizer (canvas #mini-canvas); дополнительные
 *    элементы — тайм-машина: ползунок отмотки #timemachine, кнопка LIVE,
 *    бейдж отставания #timemachine-lag, «⤓ WAV» и «✂ Фрагмент». Они уже
 *    есть в разметке; вне фокуса их прячет CSS (.mini-visualizer без
 *    .is-focused), логика timemachine.js не меняется.
 *  • «Пульт» — #pult-wave-wrap (canvas #pult-wave); контейнер кнопок
 *    .pult-wave__controls строится этим модулем в стиле «Пульта»
 *    (минималистичные SVG-иконки MR.pultIcons, без эмодзи): смена режима
 *    волны (цикл ui.pult.waveMode), пауза визуализации полосы (кадр
 *    замирает, не трогая звук и общий rAF) и скрытые панели не дублируются.
 *
 * Механика:
 *  • dblclick по виджету → .is-focused (+ показ контролов);
 *  • клик ВНЕ контура виджета (document click) → снять выделение;
 *  • hint: pointerenter → таймер 1 с → показать; pointerleave/клик/
 *    фокус-режим → скрыть и снять таймер;
 *  • Enter на виджете (tabindex="0") дублирует dblclick — доступность
 *    без конфликта с глобальным Space (play/pause);
 *  • своих rAF-циклов нет; dispose() снимает все слушатели.
 *
 * Фокус-режим — состояние вида, не данных: в снимок стора не пишется
 * и не переживает reload (как границы фрагмента F3).
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  /** Задержка долгого наведения до появления подсказки, мс. */
  const HOVER_HINT_MS = 1000;

  let cardsWidget = null;
  let pultWidget = null;
  let pultControls = null;
  let hint = null;
  let hintTimer = 0;
  let activeWidget = null;
  let disposed = false;
  let offUi = null;

  /* ------------------------------------------------------------------ */
  /* Подсказка при долгом наведении                                      */
  /* ------------------------------------------------------------------ */

  function ensureHint() {
    if (hint && hint.parentNode) return hint;
    hint = dom.el("div", {
      class: "viz-hint",
      attrs: { "aria-hidden": "true", role: "tooltip" },
      text: "Двойной клик — управление",
    });
    return hint;
  }

  function hideHint() {
    if (hintTimer) {
      global.clearTimeout(hintTimer);
      hintTimer = 0;
    }
    if (hint) hint.classList.remove("is-visible");
  }

  function scheduleHint(widget) {
    if (disposed) return;
    ensureHint();
    if (hint.parentNode !== widget) {
      if (hint.parentNode) hint.parentNode.removeChild(hint);
      widget.appendChild(hint);
    }
    if (hintTimer) global.clearTimeout(hintTimer);
    hintTimer = global.setTimeout(function () {
      hintTimer = 0;
      if (disposed || !hint) return;
      // В фокус-режиме подсказка не нужна: контролы уже видны.
      if (activeWidget) return;
      hint.classList.add("is-visible");
    }, HOVER_HINT_MS);
  }

  /* ------------------------------------------------------------------ */
  /* Фокус-режим                                                         */
  /* ------------------------------------------------------------------ */

  function isFocused(widget) {
    return Boolean(widget && widget.classList.contains("is-focused"));
  }

  /** Включает/выключает фокус-режим виджета (фокус — один на приложение). */
  function setFocused(widget, focused) {
    if (!widget) return;
    if (isFocused(widget) === Boolean(focused)) return;

    // Включение снимает выделение с другого виджета: акцентной рамки
    // с контролами одновременно быть не должно.
    if (focused) {
      [cardsWidget, pultWidget].forEach(function (other) {
        if (other && other !== widget) other.classList.remove("is-focused");
      });
    }

    widget.classList.toggle("is-focused", Boolean(focused));
    activeWidget = focused ? widget : null;
    hideHint();

    if (widget === pultWidget) renderPultControls();
    else if (pultWidget) renderPultControls();
  }

  /** Снимает фокус-режим с любого виджета (вызывается кликом вне). */
  function clearFocus() {
    if (activeWidget) setFocused(activeWidget, false);
    [cardsWidget, pultWidget].forEach(function (widget) {
      if (widget) widget.classList.remove("is-focused");
    });
    activeWidget = null;
    if (pultWidget) renderPultControls();
  }

  /* ------------------------------------------------------------------ */
  /* Кнопки «Пульта»: смена режима волны и пауза визуализации            */
  /* ------------------------------------------------------------------ */

  /** Порядок режимов — из конфига, с фолбэком на базовые три. */
  function waveModeList() {
    const modes = (MR.config && MR.config.pult && MR.config.pult.waveModes) ||
      ["wave", "ribbon", "sparkle"];
    return modes.slice();
  }

  const WAVE_MODE_LABELS = {
    wave: "Волна",
    ribbon: "Ленты",
    sparkle: "Искры",
    spectrum: "Спектр",
    aurora: "Сияние",
    tunnel: "Туннель",
  };

  function currentWaveMode() {
    const pult = store.state.ui.pult || {};
    return pult.waveMode || "wave";
  }

  function nextWaveMode() {
    const modes = waveModeList();
    const index = modes.indexOf(currentWaveMode());
    return modes[(index + 1) % modes.length] || modes[0];
  }

  /** Пауза визуализации полосы: класс на виджете, кадр замирает. */
  function isWavePaused() {
    return Boolean(pultWidget && pultWidget.classList.contains("pult-wave--paused"));
  }

  function setWavePaused(paused) {
    if (!pultWidget) return;
    pultWidget.classList.toggle("pult-wave--paused", Boolean(paused));
    renderPultControls();
  }

  /** Контейнер кнопок «Пульта» в стиле интерфейса (MR.pultIcons, без эмодзи). */
  function buildPultControls() {
    const wrap = dom.el("div", {
      class: "pult-wave__controls",
      attrs: { role: "group", "aria-label": "Управление полосой потока" },
    });

    const modeBtn = dom.el("button", {
      type: "button",
      class: "pult-wave__ctrl pult-wave__ctrl--mode",
      attrs: { "aria-label": "Режим полосы потока" },
      onClick: function () {
        store.setPultPrefs({ waveMode: nextWaveMode() });
      },
    }, dom.el("span", { class: "pult-icon", attrs: { "data-pult-icon": "wave" } }));

    const modeLabel = dom.el("span", {
      class: "pult-wave__ctrl-label",
      text: WAVE_MODE_LABELS[currentWaveMode()] || currentWaveMode(),
    });

    const pauseBtn = dom.el("button", {
      type: "button",
      class: "pult-wave__ctrl pult-wave__ctrl--pause",
      attrs: {
        "aria-label": "Пауза визуализации полосы",
        "aria-pressed": "false",
      },
      onClick: function () { setWavePaused(!isWavePaused()); },
    }, dom.el("span", { class: "pult-icon", attrs: { "data-pult-icon": "pause" } }));

    wrap.appendChild(modeBtn);
    wrap.appendChild(modeLabel);
    wrap.appendChild(pauseBtn);

    return { wrap: wrap, modeBtn: modeBtn, modeLabel: modeLabel, pauseBtn: pauseBtn };
  }

  /** Обновляет подписи/состояние кнопок по текущему стору и классам. */
  function renderPultControls() {
    if (!pultControls || !pultWidget) return;

    const focused = isFocused(pultWidget);
    pultControls.wrap.hidden = !focused;
    if (!focused) return;

    const mode = currentWaveMode();
    const modes = waveModeList();
    pultControls.modeLabel.textContent = WAVE_MODE_LABELS[mode] || mode;
    pultControls.modeBtn.title = "Режим полосы потока: " +
      (WAVE_MODE_LABELS[mode] || mode) + " (следующий — " +
      (WAVE_MODE_LABELS[nextWaveMode()] || nextWaveMode()) + ")";

    const paused = isWavePaused();
    pultControls.pauseBtn.setAttribute("aria-pressed", String(paused));
    pultControls.pauseBtn.title = paused
      ? "Показать живую полосу"
      : "Заморозить картинку полосы";
    if (ctxIcons()) MR.pultIcons.set(pultControls.pauseBtn.firstElementChild, paused ? "play" : "pause", 14);
  }

  function ctxIcons() {
    return Boolean(MR.pultIcons && typeof MR.pultIcons.set === "function" &&
      typeof global.document.createElementNS === "function");
  }

  /* ------------------------------------------------------------------ */
  /* Слушатели виджета                                                   */
  /* ------------------------------------------------------------------ */

  function bindWidget(widget) {
    if (!widget) return;

    widget.addEventListener("dblclick", function (event) {
      if (event.defaultPrevented) return;
      setFocused(widget, !isFocused(widget));
    });

    widget.addEventListener("pointerenter", function () {
      if (disposed) return;
      scheduleHint(widget);
    });
    widget.addEventListener("pointerleave", hideHint);
    widget.addEventListener("pointerdown", hideHint);

    // Доступность: Enter дублирует двойной клик. Space не трогаем — он
    // глобально управляет воспроизведением (ui/player.js). Enter с
    // вложенного контрола (ползунок, кнопки) не переключает фокус-режим.
    widget.addEventListener("keydown", function (event) {
      if (event.key !== "Enter" || event.defaultPrevented) return;
      if (event.target !== widget) return;
      event.preventDefault();
      setFocused(widget, !isFocused(widget));
    });
  }

  /** Клик вне контура виджета снимает фокус-режим. */
  function onDocumentClick(event) {
    if (!activeWidget) return;
    const target = event.target;
    if (target && activeWidget.contains(target)) return;
    clearFocus();
  }

  /* ------------------------------------------------------------------ */
  /* Жизненный цикл                                                      */
  /* ------------------------------------------------------------------ */

  function init() {
    cardsWidget = dom.$(".mini-visualizer");
    pultWidget = dom.$("#pult-wave-wrap");

    bindWidget(cardsWidget);
    bindWidget(pultWidget);

    // «Пульт»: контейнер кнопок создаётся один раз и живёт в разметке
    // полосы; показывается только в фокус-режиме.
    if (pultWidget && !dom.$(".pult-wave__controls", pultWidget)) {
      pultControls = buildPultControls();
      pultWidget.appendChild(pultControls.wrap);
      if (ctxIcons() && MR.pultIcons.apply) MR.pultIcons.apply(pultControls.wrap);
      renderPultControls();
    } else if (pultWidget) {
      pultControls = {
        wrap: dom.$(".pult-wave__controls", pultWidget),
        modeBtn: dom.$(".pult-wave__ctrl--mode", pultWidget),
        modeLabel: dom.$(".pult-wave__ctrl-label", pultWidget),
        pauseBtn: dom.$(".pult-wave__ctrl--pause", pultWidget),
      };
      renderPultControls();
    }

    // Подпись режима и состояние кнопок обновляются по событию ui
    // (смена waveMode настройками/палитрой, смена темы).
    if (store && typeof store.on === "function") {
      offUi = store.on("ui", function () {
        renderPultControls();
      });
    }

    document.addEventListener("click", onDocumentClick);
  }

  function dispose() {
    disposed = true;
    hideHint();
    if (offUi) {
      offUi();
      offUi = null;
    }
    if (hint && hint.parentNode) hint.parentNode.removeChild(hint);
    hint = null;
    document.removeEventListener("click", onDocumentClick);
    clearFocus();
    if (pultControls && pultControls.wrap && pultControls.wrap.parentNode) {
      pultControls.wrap.parentNode.removeChild(pultControls.wrap);
    }
    pultControls = null;
    cardsWidget = null;
    pultWidget = null;
    activeWidget = null;
  }

  MR.vizFocus = {
    init: init,
    dispose: dispose,
    /** Фокус-режим виджета (для тестов и вызова из других модулей). */
    setFocused: function (widget, focused) { setFocused(widget, Boolean(focused)); },
    isFocused: isFocused,
    /** Снимает выделение со всех виджетов. */
    clearFocus: clearFocus,
    /** Подсказка: показ/скрытие и таймер (для тестов). */
    showHintNow: function (widget) {
      scheduleHint(widget);
      if (hintTimer) {
        global.clearTimeout(hintTimer);
        hintTimer = 0;
      }
      ensureHint();
      if (hint.parentNode !== widget && widget) {
        if (hint.parentNode) hint.parentNode.removeChild(hint);
        widget.appendChild(hint);
      }
      if (!activeWidget) hint.classList.add("is-visible");
    },
    hideHint: hideHint,
    isHintVisible: function () {
      return Boolean(hint && hint.classList.contains("is-visible"));
    },
    /** Виджеты (для тестов). */
    get cardsWidget() { return cardsWidget; },
    get pultWidget() { return pultWidget; },
    get pultControls() { return pultControls; },
    isWavePaused: isWavePaused,
    nextWaveMode: nextWaveMode,
  };
})(window);
