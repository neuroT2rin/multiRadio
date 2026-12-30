/**
 * main.js — точка входа. Инициализирует модули в правильном порядке
 * и освобождает ресурсы при окончательном закрытии страницы.
 *
 * Жизненный цикл с учётом кеша страниц браузера (bfcache, T6):
 *  - pagehide с persisted=true — страница лишь уходит в кеш: JS-состояние и
 *    слушатели сохраняются, поэтому финальный cleanup НЕ выполняется.
 *    Останавливается только uptime-интервал (лёгкое действие), сам отсчёт
 *    продолжится с прежней точки после возврата.
 *  - pageshow с persisted=true — возврат по «Назад/Вперёд» из кеша: boot НЕ
 *    повторяется (второй boot надушил бы дубли слушателей: N переключал бы
 *    станции дважды, Ё/` (Backquote) открывал бы палитру поверх), uptime возобновляется.
 *  - Окончательный уход (pagehide/beforeunload с persisted=false) — прежний
 *    полный cleanup.
 *  - Повторный вызов boot() в том же исполнении JS игнорируется по флагу booted.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  let uptimeTimer = null;
  let startedAt = 0;
  let cleanedUp = false;
  let booted = false;

  /**
   * Осталась ли запись (или её асинхронное сохранение), которую нельзя
   * терять при уходе. D10: между событием stop MediaRecorder и завершением
   * MR.recordings.save записи формально уже нет, но незавершённое
   * сохранение терять тоже нельзя — учитываем isBusy().
   */
  function isRecordBusy() {
    try {
      if (MR.recorder && typeof MR.recorder.isRecording === "function" && MR.recorder.isRecording()) {
        return true;
      }
    } catch (error) { /* сервис недоступен — не мешаем уходу */ }
    try {
      if (MR.recorder && typeof MR.recorder.isBusy === "function" && MR.recorder.isBusy()) {
        return true;
      }
    } catch (error) { /* сервис недоступен — не мешаем уходу */ }
    try {
      if (MR.recorderUI && typeof MR.recorderUI.isBusy === "function" && MR.recorderUI.isBusy()) {
        return true;
      }
    } catch (error) { /* модуль недоступен — не мешаем уходу */ }
    return false;
  }

  /**
   * D10: пока идёт запись или её сохранение, просим у браузера штатное
   * предупреждение перед уходом (через beforeunload returnValue). Состояние
   * перепроверяется в момент события: предупреждение снимается сразу после
   * завершения сохранения (успех или ошибка), а не «до» — иначе уход во
   * время висящего сохранения потерял бы запись. Реальный cleanup только
   * при фактическом уходе (pagehide с persisted=false / beforeunload без
   * записи); асинхронную запись при закрытии не обещаем.
   */
  function handleBeforeUnload(event) {
    // bfcache-вход не уход со страницы: предупреждение и cleanup не нужны.
    if (event && event.persisted) return;
    if (!booted) return;

    if (isRecordBusy()) {
      // Хром съедает строку диалога, важен сам факт установки returnValue.
      event.preventDefault();
      event.returnValue = "";
      return;
    }
    // Предупреждение не нужно: завершаем приложение как обычный уход.
    cleanup();
  }

  /**
   * №25: единый рендер uptime (одна точка форматирования для старта и
   * возобновления — прежде две копии колбэка могли разойтись). Узел #uptime
   * запрашивается на каждом тике: ссылка, снятая при старте, могла уйти
   * в detached DOM (подвал — общий узел, общие панели между представлениями
   * физически перемещаются) — тогда интервал писал бы в снятый узел, а
   * плашка в подвале замирала на стартовом «00:00:00».
   * Время считается от startedAt по Date.now(), поэтому возврат из скрытой
   * вкладки не «догоняет» секунды — показывается честный прошедший интервал.
   */
  function renderUptime() {
    const label = dom.$("#uptime");
    if (!label) return;
    label.textContent = "Время работы: " + MR.utils.formatDuration(Date.now() - startedAt);
  }

  function startUptime() {
    if (uptimeTimer) clearInterval(uptimeTimer);
    startedAt = Date.now();
    if (!dom.$("#uptime")) return;
    renderUptime();
    uptimeTimer = setInterval(renderUptime, 1000);
  }

  /**
   * Уход в кеш страниц: clearInterval снимает только счётчик времени.
   * Слушатели модулей, store-подписки и аудио остаются жить — их сохраняет
   * bfcache вместе с JS-состоянием.
   */
  function suspendUptime() {
    if (uptimeTimer) clearInterval(uptimeTimer);
    uptimeTimer = null;
  }

  /**
   * Возврат из кеша страниц: интервал продолжается с прежней точки (startedAt
   * не сбрасывался), время за период в кеше не пропадает со счётчика.
   */
  function resumeUptime() {
    if (!booted || cleanedUp || uptimeTimer) return;
    if (!dom.$("#uptime")) return;
    renderUptime();
    uptimeTimer = setInterval(renderUptime, 1000);
  }

  /** Финальный cleanup — только при настоящем уходе со страницы. */
  function cleanup() {
    if (cleanedUp) return;
    cleanedUp = true;
    booted = false;

    suspendUptime();

    try { store.saveNow(); } catch (error) { console.warn(error); }

    MR.mediaSession.dispose();
    MR.nowPlaying.dispose();
    if (MR.commandPalette) MR.commandPalette.dispose();
    if (MR.shortcuts) MR.shortcuts.dispose();
    MR.audio.dispose();
    MR.health.dispose();
    MR.network.dispose();
    MR.stationSearch.dispose();
    if (MR.statsHeat) MR.statsHeat.dispose();
    MR.stats.dispose();
    MR.recorder.dispose();
    MR.recorderUI.dispose();
    MR.recordingsUI.dispose();
    MR.timemachine.dispose();
    MR.sleepTimer.dispose();
    MR.voiceSearch.dispose();
    if (MR.wallpaper) MR.wallpaper.dispose();
    if (MR.themeUI) MR.themeUI.dispose();
    if (MR.newyear && typeof MR.newyear.dispose === "function") MR.newyear.dispose();
    if (MR.pip) MR.pip.dispose();
    if (MR.vizFocus) MR.vizFocus.dispose();
    if (MR.customLayoutsUI && typeof MR.customLayoutsUI.dispose === "function") MR.customLayoutsUI.dispose();
    if (MR.layoutLoader && typeof MR.layoutLoader.dispose === "function") MR.layoutLoader.dispose();
    if (MR.pult && typeof MR.pult.dispose === "function") MR.pult.dispose();
    if (MR.cardsPanels && typeof MR.cardsPanels.dispose === "function") MR.cardsPanels.dispose();
    MR.visualizer.dispose();
    MR.infoUI.dispose();
  }

  /** pagehide: различаем уход в кеш (persisted) и окончательный выход. */
  function handlePageHide(event) {
    if (!booted) return;
    if (event && event.persisted) {
      // T6: страница попадает в bfcache — это не окончательный выход.
      suspendUptime();
      return;
    }
    cleanup();
  }

  /** pageshow: возврат по «Назад» из кеша — управление продолжает жить. */
  function handlePageShow(event) {
    if (event && event.persisted) {
      resumeUptime();
    }
  }

  function boot() {
    // Защита от повторного boot: слушатели модулей уже живы, второй
    // init удвоил бы горячие клавиши, палитру и команды (T6).
    if (booted) return;
    booted = true;
    cleanedUp = false;

    // 0. Свои компоновки (Ф1): до store.init() — метаданные расширяют
    // config.layouts, иначе hydrate откатил бы ui.layout к «Пульту».
    if (MR.layoutLoader && typeof MR.layoutLoader.init === "function") MR.layoutLoader.init();

    // 1. Данные и сервисы уведомлений/окон.
    store.init();

    MR.toast.init();
    // Предупреждения загрузчика (потерянный/повреждённый файл) — после тостов.
    if (MR.layoutLoader && typeof MR.layoutLoader.flushNotices === "function") {
      MR.layoutLoader.flushNotices();
    }
    MR.modal.init();
    MR.commands.init();

    // 2. Аудио и сеть.
    MR.audio.init();
    MR.mediaSession.init();
    MR.network.init();
    MR.radioSearch.init();
    MR.nowPlaying.init();
    MR.stats.init();
    if (MR.statsHeat) MR.statsHeat.init();
    // 3. Интерфейс: сначала шина команд и разделы, затем всё остальное.
    MR.views.init();
    MR.navUI.init();
    MR.headerUI.init();
    MR.playerUI.init();
    MR.recorderUI.init();
    MR.recordingsUI.init();
    MR.timemachine.init();
    MR.timemachineUI.init();
    MR.stationsUI.init();
    MR.groupsUI.init();
    MR.eqUI.init();
    MR.stationForm.init();
    MR.stationSearch.init();
    MR.stationRepair.init();
    // Сезонное новогоднее оформление (1 декабря – 15 января, локальная дата).
    // До настроек: их сезонная глава создаётся сразу при инициализации.
    if (MR.newyear && typeof MR.newyear.init === "function") MR.newyear.init();
    MR.settingsUI.init();
    if (MR.customLayoutsUI && typeof MR.customLayoutsUI.init === "function") MR.customLayoutsUI.init();
    MR.infoUI.init();
    MR.statsUI.init();
    MR.sleepTimer.init();
    MR.voiceSearch.init();
    MR.themeUI.init();
    MR.panelsUI.init();
    MR.wallpaper.init();
    // №26: фокус-режим зоны визуализации (двойной клик, подсказка при
    // долгом наведении) — после панелей, до «Пульта» и визуализатора.
    if (MR.vizFocus) MR.vizFocus.init();
    // «Пульт» (U3) инициализируется до visualizer, чтобы цикл кадров сразу
    // знал о его активной полосе потока и не рисовал фоновую визуализацию.
    if (MR.pult && typeof MR.pult.init === "function") MR.pult.init();
    // T03: реестр представлений — между «Пультом» и визуализатором. Порядок
    // обязателен: layouts.init() активирует представление, которому нужны
    // инициализированные подсистемы «Пульта» (библиотека, таблица, плеер),
    // а visualizer ещё не должен рисовать фоновую визуализацию.
    if (MR.layouts && typeof MR.layouts.init === "function") MR.layouts.init();
    // Панели «Карточек»: сетку/порядок восстанавливаем после активации
    // представления (компоновка могла открыться сразу «Карточками»).
    if (MR.cardsPanels && typeof MR.cardsPanels.init === "function") MR.cardsPanels.init();
    MR.visualizer.init();
    MR.performance.init();
    MR.pip.init();
    MR.commandPalette.init();
    MR.shortcuts.init();

    // 4. Обмен ссылками: модалки и команды готовы, можно читать #share=.
    MR.share.init();
    MR.share.processLocation();

    // 5. Проверка станций — последней, чтобы интерфейс уже был готов.
    MR.health.init();

    startUptime();

    // Окончательный уход: beforeunload (обычные переходы/закрытие) и
    // pagehide без persisted. pagehide с persisted — только suspendUptime.
    global.addEventListener("beforeunload", handleBeforeUnload);
    global.addEventListener("pagehide", handlePageHide);
    // Возврат по «Назад» из кеша страниц: boot не повторяем, uptime продолжается.
    global.addEventListener("pageshow", handlePageShow);

    console.info(
      "[MultiRadio] Готово. Версия " + MR.config.version +
      ", станций: " + store.state.stations.length +
      ", групп: " + store.state.groups.length
    );
  }

  dom.ready(boot);
})(window);
