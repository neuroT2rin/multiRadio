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

  /** Размер PiP-окна. */
  const WINDOW_WIDTH = 320;
  const WINDOW_HEIGHT = 160;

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
     Закрытие и очистка
     ------------------------------------------------------------------ */

  /** Снимает подписки стора и закрывает окно (если ещё открыто). */
  function teardown(closeWindow) {
    // Устаревший ответ requestWindow (если запрос в полёте) будет отброшен.
    session += 1;
    pendingOpen = false;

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

  /** Собирает компактный пульт в документе PiP-окна. */
  function buildPanel(doc) {
    // Стили — инлайн-строкой: окно чужое, внешние css не подключаются.
    const style = doc.createElement("style");
    style.textContent = PIP_STYLES;
    doc.head.appendChild(style);

    doc.documentElement.setAttribute("data-pip-theme", currentTheme());

    const emoji = dom.el("span", {
      class: "pip-emoji",
      id: "pip-emoji",
      attrs: { "aria-hidden": "true" },
      text: "📻",
    });

    const station = dom.el("span", {
      class: "pip-station",
      id: "pip-station",
    });

    const genre = dom.el("span", {
      class: "pip-genre",
      id: "pip-genre",
    });

    const status = dom.el("span", {
      class: "pip-status",
      id: "pip-status",
      attrs: { role: "status" },
    });

    const playButton = dom.el("button", {
      type: "button",
      class: "pip-btn pip-btn--play",
      id: "pip-play",
      attrs: { "aria-label": "Воспроизвести" },
      onClick: onPlayPauseClick,
    },
      dom.el("span", {
        class: "pip-btn__icon",
        id: "pip-play-icon",
        attrs: { "aria-hidden": "true" },
        text: "▶",
      })
    );

    const nextButton = dom.el("button", {
      type: "button",
      class: "pip-btn pip-btn--next",
      id: "pip-next",
      attrs: { "aria-label": "Следующая станция" },
      title: "Следующая станция",
      onClick: onNextClick,
    },
      dom.el("span", {
        class: "pip-btn__icon",
        attrs: { "aria-hidden": "true" },
        text: "⏭",
      })
    );

    const muteButton = dom.el("button", {
      type: "button",
      class: "pip-btn pip-btn--mute",
      id: "pip-mute",
      attrs: { "aria-label": "Выключить звук", "aria-pressed": "false" },
      onClick: onMuteClick,
    },
      dom.el("span", {
        class: "pip-btn__icon",
        id: "pip-mute-icon",
        attrs: { "aria-hidden": "true" },
        text: "🔊",
      })
    );

    const slider = dom.el("input", {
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

    const volumeValue = dom.el("span", {
      class: "pip-volume__value",
      id: "pip-volume-value",
      text: "",
    });

    const volume = dom.el("div", { class: "pip-volume" },
      muteButton, slider, volumeValue
    );

    const controls = dom.el("div", { class: "pip-controls" },
      playButton, nextButton, volume
    );

    const head = dom.el("div", { class: "pip-head" },
      emoji, station, genre, status
    );

    const panel = dom.el("div", { class: "pip" },
      head, controls
    );

    doc.body.appendChild(panel);
  }

  /**
   * Открывает PiP-окно с пультом. Вызывается только из клика/команды —
   * requestWindow требует user gesture (дано: кнопки в UI).
   * @returns {boolean|Promise<boolean>} true при успехе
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
      buildPanel(win.document);
      render();

      // Двусторонность: PiP слушает события стора главного окна.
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

      return true;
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
