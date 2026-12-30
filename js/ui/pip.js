/**
 * js/ui/pip.js — мини-плеер поверх других окон (Document Picture-in-Picture).
 *
 * Из меню «Вид» или командной палитры по жесту пользователя открывает
 * Document PiP-окно с компактным пультом: станция, жанр, ▶/пауза, ⏭ следующая,
 * громкость и mute. Это пульт того же MR.audio — второй поток не создаётся,
 * все кнопки зовут те же публичные методы: MR.audio.toggle(), MR.audio.next(),
 * store.setVolume(), store.toggleMute().
 *
 * Двустороннее обновление: PiP слушает события стора (playback, volume,
 * stations) и обновляет подписи/иконку/слайдер; главное окно не меняется —
 * звук общий. Закрытие PiP-окна (pagehide/unload/closed) чистит слушатели,
 * isOpen() честно false, повторное открытие пересоздаёт окно без дублей.
 *
 * Тема фиксируется при открытии (тёмная по умолчанию, светлая при
 * data-theme="light" в главном окне); слежение за ui-событиями для темы не
 * нужно — окно чужое, стили инлайном в строке <style>.
 *
 * При отсутствии API пункт меню/палитры скрыт, toggle() — no-op с info-тостом.
 * Обычный запуск (file://) не зависит от поддержки плавающих окон.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;

  /** Размер PiP-окна. */
  const WINDOW_WIDTH = 320;
  const WINDOW_HEIGHT = 160;

  /** Громкость колесом мыши (№10): шаг и троттлинг — как в js/ui/player.js. */
  const WHEEL_STEP = 0.05;
  const WHEEL_NOTCH_PX = 120;
  const WHEEL_LINE_PX = 16;
  const WHEEL_PAGE_PX = 400;
  const WHEEL_THROTTLE_MS = 40;
  const WHEEL_HINT_MS = 850;
  const WHEEL_ACC_LIMIT = WHEEL_NOTCH_PX * 2;

  /** Стили инлайном: окно чужое, внешние css не подключаются. */
  const PIP_STYLES = [
    ":root {",
    "  --pip-bg: #0f1114;",
    "  --pip-surface: rgba(255, 255, 255, 0.05);",
    "  --pip-border: rgba(255, 255, 255, 0.12);",
    "  --pip-text: #f3f4f6;",
    "  --pip-muted: #9ca3af;",
    "  --pip-accent: #38bdf8;",
    "  --pip-accent-ink: #06212e;",
    "  --pip-danger: #f87171;",
    "  font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;",
    "  color-scheme: dark;",
    "}",
    "",
    "html[data-pip-theme='light'] {",
    "  --pip-bg: #f4f5f7;",
    "  --pip-surface: rgba(15, 23, 42, 0.05);",
    "  --pip-border: rgba(15, 23, 42, 0.16);",
    "  --pip-text: #111827;",
    "  --pip-muted: #4b5563;",
    "  --pip-accent: #0b78a8;",
    "  --pip-accent-ink: #ffffff;",
    "  --pip-danger: #b91c1c;",
    "  color-scheme: light;",
    "}",
    "",
    "* { box-sizing: border-box; margin: 0; padding: 0; }",
    "",
    "html, body {",
    "  width: 100%;",
    "  height: 100%;",
    "  overflow: hidden;",
    "}",
    "",
    "body {",
    "  display: flex;",
    "  align-items: stretch;",
    "  background: var(--pip-bg);",
    "  color: var(--pip-text);",
    "}",
    "",
    ".pip {",
    "  display: flex;",
    "  flex-direction: column;",
    "  width: 100%;",
    "  padding: 10px 12px 12px;",
    "  gap: 8px;",
    "}",
    "",
    ".pip-head {",
    "  display: flex;",
    "  align-items: baseline;",
    "  gap: 8px;",
    "  min-width: 0;",
    "}",
    "",
    ".pip-emoji {",
    "  font-size: 18px;",
    "  line-height: 1;",
    "}",
    "",
    ".pip-station {",
    "  font-size: 13px;",
    "  font-weight: 600;",
    "  line-height: 1.25;",
    "  white-space: nowrap;",
    "  overflow: hidden;",
    "  text-overflow: ellipsis;",
    "}",
    "",
    ".pip-genre {",
    "  font-size: 10.5px;",
    "  color: var(--pip-muted);",
    "  line-height: 1.25;",
    "  white-space: nowrap;",
    "  overflow: hidden;",
    "  text-overflow: ellipsis;",
    "  flex: 1;",
    "  min-width: 0;",
    "}",
    "",
    ".pip-status {",
    "  font-size: 10.5px;",
    "  color: var(--pip-muted);",
    "  white-space: nowrap;",
    "}",
    "",
    ".pip-status[data-state='error'] {",
    "  color: var(--pip-danger);",
    "}",
    "",
    ".pip-controls {",
    "  display: flex;",
    "  align-items: center;",
    "  gap: 6px;",
    "}",
    "",
    ".pip-btn {",
    "  display: inline-flex;",
    "  align-items: center;",
    "  justify-content: center;",
    "  width: 34px;",
    "  height: 34px;",
    "  border: 1px solid var(--pip-border);",
    "  border-radius: 10px;",
    "  background: var(--pip-surface);",
    "  color: var(--pip-text);",
    "  font-size: 15px;",
    "  line-height: 1;",
    "  cursor: pointer;",
    "  transition: background 0.15s ease, border-color 0.15s ease;",
    "}",
    "",
    ".pip-btn:hover {",
    "  background: rgba(255, 255, 255, 0.09);",
    "  border-color: rgba(255, 255, 255, 0.2);",
    "}",
    "",
    "html[data-pip-theme='light'] .pip-btn:hover {",
    "  background: rgba(15, 23, 42, 0.09);",
    "  border-color: rgba(15, 23, 42, 0.24);",
    "}",
    "",
    ".pip-btn--play .pip-btn__icon,",
    ".pip-btn--next .pip-btn__icon {",
    "  font-size: 16px;",
    "}",
    "",
    ".pip-btn--mute {",
    "  width: 30px;",
    "  height: 30px;",
    "  font-size: 13px;",
    "}",
    "",
    ".pip-btn[aria-pressed='true'] {",
    "  background: var(--pip-accent);",
    "  border-color: var(--pip-accent);",
    "  color: var(--pip-accent-ink);",
    "}",
    "",
    ".pip-volume {",
    "  display: flex;",
    "  align-items: center;",
    "  gap: 6px;",
    "  flex: 1;",
    "  min-width: 0;",
    "}",
    "",
    ".pip-volume__slider {",
    "  flex: 1;",
    "  min-width: 0;",
    "  height: 4px;",
    "  appearance: none;",
    "  -webkit-appearance: none;",
    "  background: var(--pip-border);",
    "  border-radius: 2px;",
    "  outline: none;",
    "  cursor: pointer;",
    "}",
    "",
    ".pip-volume__slider::-webkit-slider-thumb {",
    "  appearance: none;",
    "  -webkit-appearance: none;",
    "  width: 12px;",
    "  height: 12px;",
    "  border-radius: 50%;",
    "  background: var(--pip-text);",
    "  border: none;",
    "}",
    "",
    ".pip-volume__slider::-moz-range-thumb {",
    "  width: 12px;",
    "  height: 12px;",
    "  border-radius: 50%;",
    "  background: var(--pip-text);",
    "  border: none;",
    "}",
    "",
    ".pip-volume__value {",
    "  font-size: 10px;",
    "  color: var(--pip-muted);",
    "  min-width: 30px;",
    "  text-align: right;",
    "  font-variant-numeric: tabular-nums;",
    "}",
    "",
    "/* №10: подсказка громкости при прокрутке колесом — инлайн, окно чужое. */",
    ".pip-volume {",
    "  position: relative;",
    "}",
    "",
    ".pip-volume.is-wheeling .pip-volume__slider {",
    "  box-shadow: 0 0 0 3px var(--pip-accent);",
    "}",
    "",
    ".pip-volume__hint {",
    "  position: absolute;",
    "  right: 0;",
    "  bottom: calc(100% + 4px);",
    "  z-index: 3;",
    "  padding: 2px 7px;",
    "  font-size: 10px;",
    "  font-weight: 600;",
    "  font-variant-numeric: tabular-nums;",
    "  line-height: 1.2;",
    "  color: var(--pip-accent-ink);",
    "  white-space: nowrap;",
    "  background: var(--pip-accent);",
    "  border-radius: 7px;",
    "  opacity: 0;",
    "  pointer-events: none;",
    "  transform: translateY(3px);",
    "  transition: opacity 0.16s ease-out, transform 0.16s ease-out;",
    "}",
    "",
    ".pip-volume__hint.is-visible {",
    "  opacity: 1;",
    "  transform: translateY(0);",
    "}",
    "",
    "@media (prefers-reduced-motion: reduce) {",
    "  .pip-volume__hint {",
    "    transition: none;",
    "    transform: none;",
    "  }",
    "}",
  ].join("\n");

  let initialized = false;
  /** Активное PiP-окно (window чужого документа). */
  let pipWindow = null;
  /** Кнопка в меню «Вид». */
  let menuItem = null;
  /** Подписки стора главного окна. */
  let storeOffs = [];
  /** Признак закрытия, выставленный нами же (dispose/повторное открытие). */
  let closingByUs = false;
  /** Идёт запрос requestWindow — второй не запускаем. */
  let pendingOpen = false;
  /** Растёт при teardown/init: устаревший ответ requestWindow отбрасывается. */
  let session = 0;

  /** №10: блок громкости PiP-окна, его подсказка и состояние колеса мыши. */
  let pipVolumeBox = null;
  let pipWheelHint = null;
  let wheelAccumulator = 0;
  let wheelLastStepAt = 0;
  let wheelHintTimer = null;

  /** Доступен ли Document PiP API. */
  function isSupported() {
    return typeof global.documentPictureInPicture === "object" &&
      global.documentPictureInPicture !== null &&
      typeof global.documentPictureInPicture.requestWindow === "function";
  }

  function isOpen() {
    return Boolean(pipWindow && !pipWindow.closed);
  }

  /* ------------------------------------------------------------------
     Отрисовка пульта в PiP-окне
     ------------------------------------------------------------------ */

  function pipDoc() {
    return pipWindow ? pipWindow.document : null;
  }

  /**
   * Элемент документа PiP-окна.
   *
   * Построение пульта идёт ровно в тот момент, когда браузер уже
   * материализовал новое окно: любая лишняя работа main-thread в этом такте
   * отзывается на идущем эфире. Поэтому узлы создаются в самом PiP-документе,
   * а не через MR.dom.el — тот по контракту (js/core/utils.js) создаёт узлы
   * главного документа, и каждый appendChild в чужой документ делает неявное
   * adoption: лишняя работа в главном документе с открытой панелью
   * эквалайзера. Соглашения те же, что у utils.el: class/attrs/text/on*,
   * дети — отдельными аргументами.
   */
  function panelEl(doc, tag, props) {
    const node = doc.createElement(tag);
    const options = props || {};

    Object.keys(options).forEach(function (key) {
      const value = options[key];
      if (value === undefined || value === null || value === false) return;

      if (key === "class" || key === "className") {
        node.className = value;
      } else if (key === "id") {
        node.id = value;
      } else if (key === "text") {
        node.textContent = value;
      } else if (key === "title") {
        node.title = value;
      } else if (key === "type") {
        node.type = value;
      } else if (key === "value") {
        node.value = value;
      } else if (key === "dataset") {
        Object.assign(node.dataset, value);
      } else if (key === "style" && typeof value === "object") {
        Object.assign(node.style, value);
      } else if (key === "attrs") {
        Object.keys(value).forEach(function (attr) {
          if (value[attr] === undefined || value[attr] === null) return;
          node.setAttribute(attr, String(value[attr]));
        });
      } else if (key.slice(0, 2) === "on" && typeof value === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      }
    });

    // 0 — документ, 1 — тег, 2 — свойства, дальше — дети.
    for (let i = 3; i < arguments.length; i += 1) {
      const child = arguments[i];
      if (child === undefined || child === null || child === false) continue;
      if (typeof child === "string") node.textContent += child;
      else node.appendChild(child);
    }

    return node;
  }

  function statusText(playback) {
    const labels = (MR.config && MR.config.playbackLabels) || {};
    return labels[playback.status] || playback.status || "";
  }

  /** Обновляет подпись станции, жанр и статус. */
  function renderStation() {
    const doc = pipDoc();
    if (!doc) return;

    const station = store.getCurrentStation();
    const playback = store.state.playback || {};

    const name = doc.getElementById("pip-station");
    if (name) name.textContent = station ? station.name : "Выберите станцию";

    const genre = doc.getElementById("pip-genre");
    if (genre) genre.textContent = station ? (station.genre || "") : "";

    const emoji = doc.getElementById("pip-emoji");
    if (emoji) emoji.textContent = station ? (station.emoji || "📻") : "📻";

    const status = doc.getElementById("pip-status");
    if (status) {
      status.textContent = station ? statusText(playback) : "";
      if (station && playback.status === "error") {
        status.dataset.state = "error";
      } else {
        delete status.dataset.state;
      }
    }

    renderControls();
  }

  /** Обновляет иконку ▶/⏸ и aria-подписи. */
  function renderControls() {
    const doc = pipDoc();
    if (!doc) return;

    const playback = store.state.playback || {};
    const active = playback.isPlaying ||
      playback.status === "connecting" ||
      playback.status === "buffering";

    const icon = doc.getElementById("pip-play-icon");
    if (icon) icon.textContent = active ? "⏸" : "▶";

    const button = doc.getElementById("pip-play");
    if (button) {
      button.setAttribute("aria-label", active ? "Пауза" : "Воспроизвести");
      button.title = active ? "Пауза" : "Воспроизвести";
    }
  }

  /** Обновляет слайдер громкости, подпись и mute. */
  function renderVolume() {
    const doc = pipDoc();
    if (!doc) return;

    const percent = Math.round(store.state.volume * 100);
    const muted = store.state.muted;

    const slider = doc.getElementById("pip-volume");
    if (slider) {
      slider.value = String(percent);
      slider.setAttribute("aria-valuetext", percent + "%");
    }

    const value = doc.getElementById("pip-volume-value");
    if (value) value.textContent = percent + "%";

    // №10: подсказка колеса показывает текущее значение и после смены
    // громкости из главного окна (событие volume).
    if (pipWheelHint) pipWheelHint.textContent = percent + "%";

    const muteButton = doc.getElementById("pip-mute");
    if (muteButton) {
      muteButton.setAttribute("aria-pressed", String(muted));
      muteButton.title = muted ? "Включить звук" : "Выключить звук";
      const icon = doc.getElementById("pip-mute-icon");
      if (icon) {
        icon.textContent = muted || percent === 0
          ? "🔇"
          : (percent < 45 ? "🔈" : "🔊");
      }
    }
  }

  /** Полная перерисовка при любом событии стора. */
  function render() {
    if (!isOpen()) return;
    renderStation();
    renderVolume();
  }

  /* ------------------------------------------------------------------
     Обработчики кнопок PiP — те же публичные методы, без дублирования
     ------------------------------------------------------------------ */

  function onPlayPauseClick() {
    if (MR.audio && typeof MR.audio.toggle === "function") {
      MR.audio.toggle();
    }
  }

  function onNextClick() {
    if (MR.audio && typeof MR.audio.next === "function") {
      MR.audio.next();
    }
  }

  function onMuteClick() {
    store.toggleMute();
  }

  function onVolumeInput(event) {
    const value = Number(event.target.value);
    if (Number.isFinite(value)) {
      store.setVolume(value / 100);
    }
  }

  /* ------------------------------------------------------------------
     №10: громкость колесом мыши над блоком громкости PiP (паттерн
     js/ui/player.js, но DOM — чужой документ с инлайн-стилями: подсказка
     строится panelEl прямо в PiP-документе — без узла в главном документе
     и adoption — и чистится при закрытии окна).
     ------------------------------------------------------------------ */

  /** Нормализует deltaY колеса в пиксели: pixels · lines ×16 · pages ×400. */
  function normalizeWheelDelta(event) {
    const delta = Number(event.deltaY);
    if (!Number.isFinite(delta) || delta === 0) return 0;

    if (event.deltaMode === 1) return delta * WHEEL_LINE_PX;
    if (event.deltaMode === 2) return (delta > 0 ? 1 : -1) * WHEEL_PAGE_PX;
    return delta;
  }

  function hideWheelFeedback() {
    wheelHintTimer = null;
    wheelAccumulator = 0; // жест закончился — не копим дельту между прокрутками
    if (pipVolumeBox) pipVolumeBox.classList.remove("is-wheeling");
    if (pipWheelHint) pipWheelHint.classList.remove("is-visible");
  }

  function showWheelFeedback() {
    if (!pipVolumeBox || !pipDoc()) return;

    if (!pipWheelHint || pipWheelHint.parentNode !== pipVolumeBox) {
      pipWheelHint = panelEl(pipDoc(), "span", {
        class: "pip-volume__hint",
        id: "pip-volume-hint",
        attrs: { "aria-hidden": "true" },
        text: "",
      });
      pipVolumeBox.appendChild(pipWheelHint);
    }

    pipWheelHint.textContent = Math.round(store.state.volume * 100) + "%";
    pipWheelHint.classList.add("is-visible");
    pipVolumeBox.classList.add("is-wheeling");

    if (wheelHintTimer) global.clearTimeout(wheelHintTimer);
    wheelHintTimer = global.setTimeout(hideWheelFeedback, WHEEL_HINT_MS);
  }

  /** Колесо над блоком громкости PiP: 5% за деление, store.setVolume. */
  function onVolumeWheel(event) {
    if (!pipVolumeBox || !isOpen()) return;

    const delta = normalizeWheelDelta(event);
    if (!delta) return;
    if (event.ctrlKey) return; // Ctrl+колесо — масштаб браузера

    // Курсор над блоком громкости — прокрутку забираем себе.
    event.preventDefault();

    wheelAccumulator = utils.clamp(
      wheelAccumulator + delta,
      -WHEEL_ACC_LIMIT,
      WHEEL_ACC_LIMIT
    );

    showWheelFeedback();

    const now = Date.now();
    if (now - wheelLastStepAt < WHEEL_THROTTLE_MS) return;

    const notches = Math.trunc(wheelAccumulator / WHEEL_NOTCH_PX);
    if (!notches) return;

    const sign = notches < 0 ? -1 : 1; // вверх (deltaY < 0) — громче
    wheelAccumulator -= sign * WHEEL_NOTCH_PX;
    wheelLastStepAt = now;

    const next = utils.clamp(store.state.volume - sign * WHEEL_STEP, 0, 1);
    if (next === store.state.volume) return;

    if (store.state.muted) {
      // Тост живёт в главном окне и из PiP не виден — включаем звук тихо:
      // обратная связь уже здесь (подсказка «N%» и иконка mute).
      store.toggleMute();
    }
    store.setVolume(next);
  }

  /** Снимает колесо громкости PiP: таймер, подсказку и накопитель. */
  function resetWheelFeedback() {
    if (wheelHintTimer !== null) {
      global.clearTimeout(wheelHintTimer);
      wheelHintTimer = null;
    }
    if (pipVolumeBox) {
      pipVolumeBox.classList.remove("is-wheeling");
      pipVolumeBox.removeEventListener("wheel", onVolumeWheel);
    }
    pipVolumeBox = null;
    pipWheelHint = null;
    wheelAccumulator = 0;
    wheelLastStepAt = 0;
  }

  /* ------------------------------------------------------------------
     Закрытие и очистка
     ------------------------------------------------------------------ */

  /** Снимает подписки стора и закрывает окно (если ещё открыто). */
  function teardown(closeWindow) {
    // Устаревший ответ requestWindow (если запрос в полёте) будет отброшен.
    session += 1;
    pendingOpen = false;

    // №10: чистим колесо громкости PiP — таймер, классы и накопитель.
    resetWheelFeedback();

    storeOffs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    storeOffs = [];

    const doc = pipDoc();
    if (doc && doc.body) {
      doc.body.textContent = "";
    }

    if (closeWindow && pipWindow && !pipWindow.closed) {
      closingByUs = true;
      try {
        pipWindow.close();
      } catch (error) {
        /* окно уже закрылось — штатная ситуация */
      }
    }
    pipWindow = null;
    closingByUs = false;

    if (menuItem) {
      menuItem.setAttribute("aria-checked", "false");
    }
  }

  /** pagehide/unload PiP-окна: чистим слушатели, isOpen() становится false. */
  function onPipWindowClosed() {
    if (closingByUs) return; // уже чистим сами — не дублируем очистку
    teardown(false);
  }

  /* ------------------------------------------------------------------
     Открытие
     ------------------------------------------------------------------ */

  /** Определяет тему главного окна (фиксируется при открытии). */
  function currentTheme() {
    try {
      const theme = document.documentElement.getAttribute("data-theme");
      return theme === "light" ? "light" : "dark";
    } catch (error) {
      return "dark";
    }
  }

  /**
   * Пустой каркас окна: тема и фон видны сразу, до построения пульта.
   *
   * Так окно не «мигает» белым, пока строится пульт, и — главное — такт, в
   * котором браузер создал окно, не содержит разбора ~230 строк инлайн-CSS и
   * создания узлов пульта. Постройка идёт следующим тактом (см. open()).
   */
  function showEmptyFrame(doc) {
    const theme = currentTheme();
    doc.documentElement.setAttribute("data-pip-theme", theme);
    if (doc.body && doc.body.style) {
      doc.body.style.background = theme === "light" ? "#f4f5f7" : "#0f1114";
    }
  }

  /** Собирает компактный пульт в документе PiP-окна. */
  function buildPanel(doc) {
    // Стили — инлайн-строкой: окно чужое, внешние css не подключаются.
    const style = doc.createElement("style");
    style.textContent = PIP_STYLES;
    doc.head.appendChild(style);

    const emoji = panelEl(doc, "span", {
      class: "pip-emoji",
      id: "pip-emoji",
      attrs: { "aria-hidden": "true" },
      text: "📻",
    });

    const station = panelEl(doc, "span", {
      class: "pip-station",
      id: "pip-station",
    });

    const genre = panelEl(doc, "span", {
      class: "pip-genre",
      id: "pip-genre",
    });

    const status = panelEl(doc, "span", {
      class: "pip-status",
      id: "pip-status",
      attrs: { role: "status" },
    });

    const playButton = panelEl(doc, "button", {
      type: "button",
      class: "pip-btn pip-btn--play",
      id: "pip-play",
      attrs: { "aria-label": "Воспроизвести" },
      onClick: onPlayPauseClick,
    },
      panelEl(doc, "span", {
        class: "pip-btn__icon",
        id: "pip-play-icon",
        attrs: { "aria-hidden": "true" },
        text: "▶",
      })
    );

    const nextButton = panelEl(doc, "button", {
      type: "button",
      class: "pip-btn pip-btn--next",
      id: "pip-next",
      attrs: { "aria-label": "Следующая станция" },
      title: "Следующая станция",
      onClick: onNextClick,
    },
      panelEl(doc, "span", {
        class: "pip-btn__icon",
        attrs: { "aria-hidden": "true" },
        text: "⏭",
      })
    );

    const muteButton = panelEl(doc, "button", {
      type: "button",
      class: "pip-btn pip-btn--mute",
      id: "pip-mute",
      attrs: { "aria-label": "Выключить звук", "aria-pressed": "false" },
      onClick: onMuteClick,
    },
      panelEl(doc, "span", {
        class: "pip-btn__icon",
        id: "pip-mute-icon",
        attrs: { "aria-hidden": "true" },
        text: "🔊",
      })
    );

    const slider = panelEl(doc, "input", {
      type: "range",
      class: "pip-volume__slider",
      id: "pip-volume",
      attrs: {
        min: "0",
        max: "100",
        step: "1",
        "aria-label": "Громкость",
      },
      onInput: onVolumeInput,
    });

    const volumeValue = panelEl(doc, "span", {
      class: "pip-volume__value",
      id: "pip-volume-value",
      text: "",
    });

    const volume = panelEl(doc, "div", { class: "pip-volume" },
      muteButton, slider, volumeValue
    );

    // №10: колесо мыши над блоком громкости PiP меняет громкость того же
    // эфира (store.setVolume); подсказку showWheelFeedback рисует инлайн.
    pipVolumeBox = volume;
    volume.addEventListener("wheel", onVolumeWheel, { passive: false });

    const controls = panelEl(doc, "div", { class: "pip-controls" },
      playButton, nextButton, volume
    );

    const head = panelEl(doc, "div", { class: "pip-head" },
      emoji, station, genre, status
    );

    const panel = panelEl(doc, "div", { class: "pip" },
      head, controls
    );

    doc.body.appendChild(panel);
  }

  /**
   * Открывает PiP-окно с пультом. Вызывается только из клика/команды —
   * requestWindow требует user gesture (дано: кнопки в UI).
   * @returns {boolean|Promise<boolean>} false — API нет или запрос уже в
   *   полёте; true — окно уже открыто; Promise<boolean> — при фактическом
   *   открытии: резолвится после сборки пульта (false — окно закрыли до неё).
   */
  function open() {
    if (!isSupported()) {
      MR.toast.info("Плавающее окно не поддерживается браузером.");
      return false;
    }

    // Окно уже открыто — просто фокусируем, без дублей слушателей.
    if (isOpen()) {
      try { pipWindow.focus(); } catch (error) { /* noop */ }
      return true;
    }

    // Окно умерло без pagehide (старый браузер) — почистить остатки.
    if (pipWindow && pipWindow.closed) {
      teardown(false);
    }

    // Запрос уже в полёте — не запускаем второй.
    if (pendingOpen) return false;

    let requestPromise;
    try {
      requestPromise = global.documentPictureInPicture.requestWindow({
        width: WINDOW_WIDTH,
        height: WINDOW_HEIGHT,
      });
    } catch (error) {
      // requestWindow может кидать синхронно (например, без user gesture).
      MR.toast.warning("Не удалось открыть плавающее окно: " +
        ((error && error.message) || error));
      return false;
    }

    pendingOpen = true;
    const mySession = session;

    return Promise.resolve(requestPromise).then(function (win) {
      pendingOpen = false;

      // Запрос устарел: пока окно открывалось, его закрыли или переоткрыли.
      if (mySession !== session || !win) {
        if (win && !win.closed) {
          try { win.close(); } catch (error) { /* noop */ }
        }
        return false;
      }

      pipWindow = win;
      const doc = win.document;
      // Окно уже видно: тема и фон выставлены без разбора стилей и DOM.
      showEmptyFrame(doc);

      // Двусторонность: PiP слушает события стора главного окна. render()
      // безопасен и для пустого каркаса (узлы ищутся через getElementById).
      ["playback", "volume", "stations"].forEach(function (event) {
        storeOffs.push(store.on(event, render));
      });

      // Закрытие окна пользователем: чистим слушатели.
      win.addEventListener("pagehide", onPipWindowClosed);
      win.addEventListener("unload", onPipWindowClosed);
      // Chrome 127+ отдаёт promise closed; не все версии — fallback pagehide.
      if (win.closed && typeof win.closed.then === "function") {
        win.closed.then(onPipWindowClosed).catch(function () { /* noop */ });
      }

      if (menuItem) {
        menuItem.setAttribute("aria-checked", "true");
      }

      // Пульт строится следующим тактом, а не в такте материализации окна:
      // разбор 250 строк инлайн-CSS и полсотни узлов не должны делить одну
      // задачу с созданием окна (в этот момент идёт эфир). open() по-прежнему
      // резолвится, когда пульт уже собран.
      return new Promise(function (resolve) {
        global.setTimeout(function () {
          if (mySession !== session || !isOpen()) {
            resolve(false);
            return;
          }
          try {
            buildPanel(doc);
            render();
          } catch (error) {
            // Сборка не удалась — не оставляем пустое окно и не подвешиваем
            // Promise: закрываем окно и честно отдаём false.
            MR.toast.warning("Не удалось построить пульт плавающего окна: " +
              ((error && error.message) || error));
            teardown(true);
            resolve(false);
            return;
          }
          resolve(true);
        }, 0);
      });
    }).catch(function (error) {
      pendingOpen = false;
      // NotAllowedError и т.п. — warning-тост, состояние не ломается.
      MR.toast.warning("Не удалось открыть плавающее окно: " +
        ((error && error.message) || error));
      return false;
    });
  }

  /** Закрывает PiP-окно, если открыто. */
  function close() {
    teardown(true);
  }

  /**
   * Переключает PiP: открыто → закрыть, закрыто → открыть.
   * Команда ui:pip из меню «Вид» и командной палитры.
   * Возвращает результат open() — boolean или Promise<boolean>.
   */
  function toggle() {
    if (isOpen()) {
      close();
      return true;
    }
    return open();
  }

  /* ------------------------------------------------------------------
     Жизненный цикл модуля
     ------------------------------------------------------------------ */

  function init() {
    menuItem = dom.$("#view-pip-toggle");

    MR.commands.register("ui:pip", toggle);

    if (menuItem) {
      // Нет API — не показываем нерабочий пункт (скрыт и в палитре).
      menuItem.hidden = !isSupported();
      menuItem.setAttribute("aria-checked", "false");
    }

    initialized = true;
  }

  function dispose() {
    if (!initialized) return;
    initialized = false;
    teardown(true);
    menuItem = null;
  }

  MR.pip = {
    init: init,
    dispose: dispose,
    isOpen: isOpen,
    toggle: toggle,
    open: open,
    close: close,
    get supported() { return isSupported(); },
  };
})(window);
