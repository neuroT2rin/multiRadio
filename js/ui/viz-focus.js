/**
 * ui/viz-focus.js — фокус-режим зоны визуализации потока (№26, B12).
 *
 * Двойной клик по зоне визуализации выделяет её акцентной рамкой
 * (класс .is-focused); клик вне контура виджета снимает выделение.
 * Собственных элементов управления модуль не создаёт: в «Карточках»
 * тайм-машина лежит в разметке .mini-visualizer, в «Пульте» — полоса
 * .pult-wave__tm внутри #pult-wave-wrap; показом владеет CSS по классу
 * .is-focused, данными и действиями — общий ui/timemachine.js.
 *
 * Подсказка при долгом наведении (≥ 1 с, div-хинт, паттерн
 * .volume-wheel-hint; title-атрибут не подходит — он всплывает сразу):
 *  • «Карточки» — «Двойной клик — управление» (фокус открывает
 *    тайм-машину, управление актуально);
 *  • «Пульт» — «Двойной клик — управление» (открывает тайм-машину).
 *
 * Виджеты (обе компоновки):
 *  • «Карточки» — .mini-visualizer (canvas #mini-canvas); дополнительные
 *    элементы — тайм-машина: ползунок отмотки #timemachine, кнопка LIVE,
 *    бейдж отставания #timemachine-lag, «⤓ WAV» и «✂ Фрагмент». Они уже
 *    есть в разметке; вне фокуса их прячет CSS (.mini-visualizer без
 *    .is-focused), логика timemachine.js не меняется.
 *  • «Пульт» — #pult-wave-wrap (canvas #pult-wave); фокус-режим открывает
 *    статичную полосу тайм-машины .pult-wave__tm (ползунок, LIVE, бейдж,
 *    WAV, «Фрагмент»). Узлы есть в разметке и оформлены css/layouts/
 *    console.css; логика — общая ui/timemachine.js (вторая поверхность).
 *    Модуль фокуса DOM не создаёт.
 *
 * Механика:
 *  • dblclick по виджету → .is-focused;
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

  /** Задержка долгого наведения до появления подсказки, мс. */
  const HOVER_HINT_MS = 1000;

  /** Обе компоновки открывают фокус-режим с управлением (тайм-машина). */
  const HINT_TEXT = "Двойной клик — управление";

  let cardsWidget = null;
  let pultWidget = null;
  let hint = null;
  let hintTimer = 0;
  let activeWidget = null;
  let disposed = false;

  /* ------------------------------------------------------------------ */
  /* Подсказка при долгом наведении                                      */
  /* ------------------------------------------------------------------ */

  function ensureHint() {
    if (hint && hint.parentNode) return hint;
    hint = dom.el("div", {
      class: "viz-hint",
      attrs: { "aria-hidden": "true", role: "tooltip" },
      text: HINT_TEXT,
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
    if (disposed || !widget) return;
    ensureHint();
    hint.textContent = HINT_TEXT;
    if (hint.parentNode !== widget) {
      if (hint.parentNode) hint.parentNode.removeChild(hint);
      widget.appendChild(hint);
    }
    if (hintTimer) global.clearTimeout(hintTimer);
    hintTimer = global.setTimeout(function () {
      hintTimer = 0;
      if (disposed || !hint) return;
      // В фокус-режиме подсказка не нужна: выделение уже включено.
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
    // одновременно быть не должно.
    if (focused) {
      [cardsWidget, pultWidget].forEach(function (other) {
        if (other && other !== widget) other.classList.remove("is-focused");
      });
    }

    widget.classList.toggle("is-focused", Boolean(focused));
    activeWidget = focused ? widget : null;
    hideHint();
  }

  /** Снимает фокус-режим с любого виджета (вызывается кликом вне). */
  function clearFocus() {
    if (activeWidget) setFocused(activeWidget, false);
    [cardsWidget, pultWidget].forEach(function (widget) {
      if (widget) widget.classList.remove("is-focused");
    });
    activeWidget = null;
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
    // вложенного элемента (ползунок тайм-машины «Карточек») не
    // переключает фокус-режим.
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

    document.addEventListener("click", onDocumentClick);
  }

  function dispose() {
    disposed = true;
    hideHint();
    if (hint && hint.parentNode) hint.parentNode.removeChild(hint);
    hint = null;
    document.removeEventListener("click", onDocumentClick);
    clearFocus();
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
      if (widget && hint.parentNode !== widget) {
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
  };
})(window);
