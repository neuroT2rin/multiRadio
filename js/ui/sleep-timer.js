/**
 * ui/sleep-timer.js — таймер сна: останавливает радио через заданное время.
 * Кнопка с оставшимся временем живёт в шапке, меню — обычный nav-group.
 * При старте/отмене эмитится событие стора «ui»: строка состояния «Пульта»
 * (#pult-sleep, renderSleep) обновляется сразу, не дожидаясь своего
 * секундного интервала.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  /** Сколько секунд длится плавное затухание перед остановкой. */
  const FADE_MS = 12000;

  let button = null;
  let label = null;
  let endAt = 0;
  let timerId = null;
  let fading = false;
  let offPlayback = null;
  /* T12: интервал отсчёта остаётся, гейтится только рендер скрытой кнопки. */
  let active = true;
  let disposed = false;

  function formatLeft(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    const pad = function (value) { return value < 10 ? "0" + value : String(value); };
    return hours > 0
      ? hours + ":" + pad(minutes) + ":" + pad(seconds)
      : pad(minutes) + ":" + pad(seconds);
  }

  function render() {
    if (!active) return;
    if (!button || !label) return;

    if (!endAt) {
      if (fading) {
        label.textContent = "Затухание…";
        button.classList.add("is-active");
        button.title = "Таймер сна: радио плавно затихает";
        button.setAttribute("aria-label", "Таймер сна: плавное затухание");
        return;
      }
      label.textContent = "Таймер";
      button.classList.remove("is-active");
      button.title = "Таймер сна: остановить радио через заданное время";
      button.setAttribute("aria-label", "Таймер сна");
      return;
    }

    const left = endAt - Date.now();
    label.textContent = formatLeft(left);
    button.classList.add("is-active");
    button.title = "До остановки радио: " + formatLeft(left) + ". Нажмите, чтобы изменить.";
    button.setAttribute("aria-label", "Таймер сна, осталось " + formatLeft(left));
  }

  function clear() {
    if (timerId) clearInterval(timerId);
    timerId = null;
    endAt = 0;
    render();
  }

  function stopAndNotify() {
    const playback = store.state.playback;
    if (playback.isPlaying || playback.status === "paused") {
      MR.audio.stop();
      store.emit("notice", {
        level: "success",
        message: "Таймер сна: воспроизведение остановлено.",
      });
      return;
    }
    // Радио не играет, но запуск мог остаться незавершённым: connect-фаза
    // (connecting) или ожидающий автоповтор после ошибки (error). Отменяем их,
    // чтобы поздний ответ потока или возврат сети не включили звук после
    // таймера сна. Для idle это безопасный no-op без уведомления.
    if (typeof MR.audio.cancelPendingStart === "function") {
      MR.audio.cancelPendingStart();
    }
    render();
  }

  function fire() {
    const wasActive = Boolean(endAt);
    clear();
    if (!wasActive) return;

    if (store.state.playback.isPlaying && store.state.playback.stationId) {
      fading = true;
      render();
      store.emit("notice", {
        level: "info",
        message: "Таймер сна: радио плавно затихает и остановится через " +
          Math.round(FADE_MS / 1000) + " с.",
      });
      MR.audio.fadeOut(FADE_MS, function (completed) {
        if (!fading) return;
        fading = false;
        if (completed) stopAndNotify();
        render();
      });
      return;
    }

    // На паузе — остановить и сообщить; если радио уже не играет (idle/error),
    // просто снимаем таймер без ложного уведомления.
    stopAndNotify();
  }

  /**
   * Плеер остановлен вручную или состояние сброшено (idle): таймеру больше
   * нечего останавливать — снимаем отсчёт и возможное затухание.
   */
  function onPlaybackChange(payload) {
    const current = payload || store.state.playback;
    if (current.status !== "idle" || current.isPlaying) return;

    if (fading) {
      if (typeof MR.audio.cancelFade === "function") MR.audio.cancelFade();
      fading = false;
    }
    if (endAt) {
      clear();
    } else {
      render();
    }
  }

  function ensureSubscribed() {
    if (!offPlayback && store && typeof store.on === "function") {
      offPlayback = store.on("playback", onPlaybackChange);
    }
  }

  function start(minutes) {
    const value = Number(minutes);
    if (!Number.isFinite(value) || value <= 0) return;

    ensureSubscribed();
    if (fading) {
      if (typeof MR.audio.cancelFade === "function") MR.audio.cancelFade();
      fading = false;
    }

    endAt = Date.now() + value * 60000;
    if (timerId) clearInterval(timerId);
    timerId = setInterval(function () {
      render();
      if (Date.now() >= endAt) fire();
    }, 1000);
    render();

    // Пульт узнаёт об отсчёте не по своему секундному интервалу, а сразу:
    // событие «ui» перерисовывает его строку состояния (renderSleep).
    if (store && typeof store.emit === "function") store.emit("ui");

    store.emit("notice", {
      level: "info",
      message: "Таймер сна: радио остановится через " + value + " мин.",
    });
  }

  function cancel() {
    const wasFading = fading;
    if (fading) {
      if (typeof MR.audio.cancelFade === "function") MR.audio.cancelFade();
      fading = false;
    }
    if (!endAt && !wasFading) return;
    clear();
    // Мгновенно снимаем «Сон MM:SS»/«Затухание…» в строке состояния «Пульта».
    if (store && typeof store.emit === "function") store.emit("ui");
    store.emit("notice", { level: "info", message: "Таймер сна отменён." });
  }

  function init() {
    button = dom.$("#sleep-timer");
    label = dom.$("#sleep-timer-label");
    ensureSubscribed();
    if (!button) return;

    MR.commands.registerMany({
      "timer:start": function (payload) {
        const minutes = payload && payload.dataset ? payload.dataset.minutes : "";
        start(minutes);
      },
      "timer:cancel": cancel,
    });

    render();
  }

  /**
   * T12: false — не писать в скрытую кнопку (интервал и отсчёт живут);
   * true — один render() с актуальным остатком.
   */
  function setActive(next) {
    const value = Boolean(next);
    if (disposed || value === active) return;
    active = value;
    if (value) render();
  }

  function dispose() {
    disposed = true;
    if (offPlayback) {
      offPlayback();
      offPlayback = null;
    }
    if (timerId) clearInterval(timerId);
    timerId = null;
    endAt = 0;
    fading = false;
  }

  MR.sleepTimer = {
    init: init,
    dispose: dispose,
    setActive: setActive,
    start: start,
    cancel: cancel,
    FADE_MS: FADE_MS,
    get isFading() { return fading; },
    get remainingMs() { return endAt ? Math.max(0, endAt - Date.now()) : 0; },
  };
})(window);
