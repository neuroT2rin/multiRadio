/**
 * ui/recorder.js — кнопка записи эфира и индикатор REC в плеере.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  let button = null;
  let chip = null;
  let timer = null;

  function formatElapsed(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return (minutes < 10 ? "0" : "") + minutes + ":" + (seconds < 10 ? "0" : "") + seconds;
  }

  function render() {
    if (!button) return;

    const active = MR.recorder.isRecording();
    button.classList.toggle("is-recording", active);
    button.setAttribute("aria-pressed", String(active));
    button.setAttribute("aria-label", active ? "Остановить запись эфира" : "Записать эфир");
    button.title = active ? "Остановить запись и сохранить в архив (R)" : "Записать эфир (R) — личная копия";

    if (chip) {
      chip.hidden = !active;
      if (active) chip.textContent = "REC " + formatElapsed(MR.recorder.elapsedMs());
    }

    if (active && !timer) {
      timer = setInterval(render, 500);
    } else if (!active && timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function toggle() {
    if (MR.recorder.isRecording()) MR.recorder.stop();
    else MR.recorder.start();
    render();
  }

  /**
   * D10: кнопка записи «занята» — идёт запись или её blob ещё сохраняется
   * в архив (isRecording() при этом уже false). Используется main.js
   * для предупреждения beforeunload и не ломает прежние контракты.
   */
  function isBusy() {
    if (MR.recorder && typeof MR.recorder.isBusy === "function") {
      return MR.recorder.isBusy();
    }
    return Boolean(MR.recorder.isRecording());
  }

  function init() {
    button = dom.$("#record-btn");
    chip = dom.$("#record-chip");

    // Команда записи принадлежит сервису, а не DOM «Карточек»: кнопка Пульта
    // (#pult-record), меню «Плеер», клавиша R и палитра используют ту же шину
    // record:toggle, поэтому регистрируем её всегда — даже если кнопки
    // старого плеера в разметке нет (B20). render() null-safe: без #record-btn
    // он лишь не обновляет чип «Карточек», событие "record" остаётся.
    MR.commands.register("record:toggle", toggle);
    store.on("record", render);
    render();
  }

  function dispose() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  MR.recorderUI = {
    init: init,
    render: render,
    isBusy: isBusy,
    dispose: dispose,
  };
})(window);
