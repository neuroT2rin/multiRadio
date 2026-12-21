/**
 * services/recorder.js — запись текущего эфира через MediaRecorder.
 *
 * Записываем звук после анализатора (с эквалайзером), поэтому файл совпадает
 * с тем, что слышно. Это личная копия эфира: она уходит в локальный архив
 * (`MR.recordings`), никуда не загружается и не скачивается автоматически —
 * скачать файл можно вручную во вкладке «Записи». Если архив недоступен
 * (`save` вернул `persistent: false`, например на `file://`), запись живёт
 * только в памяти: рекордер сразу предупреждает тостом «до перезагрузки»
 * и предлагает скачать файл кнопкой «Скачать».
 *
 * Незавершённая запись защищена при уходе со страницы (D10): пока идёт
 * запись или её blob сохраняется в архив, сервис «занят» (`isBusy`), и
 * `main.js` просит у браузера штатное предупреждение beforeunload. При
 * реальном закрытии запись сознательно не спасаем — асинхронное
 * сохранение в момент unload браузер не гарантирует.
 *
 * Арбитраж слышимых источников (A1/A10): пока запись играет из архива,
 * эфир стоит на паузе; включение эфира или превью поиска останавливает
 * прослушивание записи, чтобы в файл не попал другой эфир.
 *
 * №17: если запись упёрлась в совместимый режим (Web Audio выключен, прямой
 * захват элемента браузер не отдаёт), тост об отказе несёт кнопку «Выключить
 * совместимый режим»: сброс идёт через store.setCompatMode(false) — тем же
 * путём, что и кнопка B21 в эквалайзере, — эфир перезапускается пересборкой
 * графа, и запись стартует сама при первом playing. Не вышло — штатный
 * отказ start() (тост, при повторном compat — снова с кнопкой).
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const store = MR.store;

  const MAX_MS = 60 * 60 * 1000;
  const MIME_CANDIDATES = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/mp4",
  ];

  let recorder = null;
  let chunks = [];
  let startedAt = 0;
  let mimeType = "";
  let station = { id: "", name: "" };
  let limitTimer = null;
  // D10: true, пока запись уже остановлена (событие stop обработано), но
  // blob ещё сохраняется в архив — промис MR.recordings.save не завершился.
  // В это время isRecording() уже false, но терять запись всё ещё нельзя.
  let saving = false;

  /**
   * №17: отложенный повтор записи после сброса совместимого режима.
   * Пока эфир перезапускается (connecting), запись не начать: статус
   * playing вернётся событием — тогда и стартуем. Таймер — страховка.
   */
  let compatRetry = null;
  const COMPAT_RETRY_TIMEOUT_MS = 15000;

  /** Прослушивание записи из архива: сам `<audio>` и владение арбитражем. */
  let playback = null;

  /** Останавливает прослушивание записи из архива (если оно есть) и снимает владение. */
  function stopPlayback() {
    if (!playback) return;
    MR.audio.endAudibleSession(playback.owner);
    try { playback.audio.pause(); } catch (error) { /* элемент уже удалён */ }
    playback = null;
  }

  /**
   * Прослушивание сохранённой записи из архива: одновременно слышим только
   * один источник, поэтому запуск снимает и превью, и звучащий эфир.
   * Элемент приходит из ui/recordings.js (карточка держит на нём перемотку
   * и тайм-код); служба владеет только арбитражем.
   */
  function startPlayback(audio) {
    if (!audio || typeof audio.play !== "function") return false;

    const owner = {
      key: "recording",
      isActive: function () {
        return Boolean(playback && playback.audio === audio && !audio.paused);
      },
      stop: function () {
        // Эфир или превью вытеснили запись: глушим, но src оставляем,
        // чтобы пользователь мог продолжить с того же места.
        try { audio.pause(); } catch (error) { /* noop */ }
      },
    };

    playback = { audio: audio, owner: owner };
    // Эфир и превью глушатся арбитражем до первого звука записи.
    MR.audio.beginAudibleSession(owner);

    const started = audio.play();
    if (started && typeof started.catch === "function") {
      started.catch(function () {
        if (playback && playback.audio === audio) playback = null;
      });
    }
    return true;
  }

  /** Активное ли прослушивание записи сейчас (для ui/recordings.js). */
  function isPlaybackActive() {
    return Boolean(playback && !playback.audio.paused);
  }

  /** Элемент, которым сейчас владеет прослушивание записи, или null. */
  function getPlaybackAudio() {
    return playback ? playback.audio : null;
  }

  function supported() {
    return typeof global.MediaRecorder === "function";
  }

  function pickMime() {
    if (!supported() || typeof MediaRecorder.isTypeSupported !== "function") return "";
    for (let i = 0; i < MIME_CANDIDATES.length; i += 1) {
      if (MediaRecorder.isTypeSupported(MIME_CANDIDATES[i])) return MIME_CANDIDATES[i];
    }
    return "";
  }

  function onDataAvailable(event) {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  }

  function cleanup() {
    if (limitTimer) clearInterval(limitTimer);
    limitTimer = null;
    if (recorder) {
      try {
        recorder.removeEventListener("dataavailable", onDataAvailable);
        recorder.removeEventListener("stop", finish);
      } catch (error) {
        /* обработчики уже могли быть сняты */
      }
    }
    recorder = null;
    startedAt = 0;
    chunks = [];
    station = { id: "", name: "" };
    store.emit("record");
  }

  /**
   * Скачивает blob стандартным механизмом проекта (как ui/timemachine.js
   * и ui/stats.js): временная ссылка `<a download>` + object URL с отложенным
   * отзывом. Имя файла — `MR.recordings.fileName`.
   */
  function downloadBlob(blob, filename) {
    if (typeof global.document === "undefined" || !global.document.body) return;
    if (typeof global.URL === "undefined" || typeof global.URL.createObjectURL !== "function") return;

    let url = "";
    try {
      url = global.URL.createObjectURL(blob);
    } catch (error) {
      return;
    }

    const link = global.document.createElement("a");
    link.href = url;
    link.download = filename || "";
    global.document.body.appendChild(link);
    link.click();
    global.document.body.removeChild(link);
    setTimeout(function () {
      try { global.URL.revokeObjectURL(url); } catch (e) { /* уже отозван */ }
    }, 1000);
  }

  function finish() {
    const type = mimeType || "audio/webm";
    const blob = new Blob(chunks, { type: type });
    const durationMs = startedAt ? Date.now() - startedAt : 0;
    const current = store.getCurrentStation();
    const stationId = station.id || (current ? String(current.id) : "");
    const stationName = station.name || (current ? String(current.name) : "Радио");

    cleanup();

    if (!blob.size) {
      store.emit("notice", {
        level: "warning",
        message: "Запись пустая — похоже, поток не отдавал звук.",
      });
      return;
    }

    const entry = {
      id: MR.utils.uid("rec"),
      stationId: stationId,
      stationName: stationName,
      createdAt: Date.now(),
      durationMs: durationMs,
      mimeType: type,
      size: blob.size,
      blob: blob,
    };

    // D10: сохранение асинхронно — помечаем сервис «занятым», чтобы
    // beforeunload в main.js не считал страницу свободной для ухода.
    saving = true;
    MR.recordings.save(entry).then(function (result) {
      saving = false;
      store.emit("record");
      if (result && result.ok) {
        const savedEntry = result.entry || entry;
        const quota = Boolean(result.quota);

        if (result.persistent === false) {
          // Архив недоступен или переполнен (D3): запись живёт только до
          // перезагрузки. Честно предупреждаем и предлагаем скачать файл
          // прямо из плеера. Тост с кнопкой действия возможен только
          // через прямой вызов MR.toast: шина "notice" не передаёт action.
          const message = quota
            ? "Архив заполнен — запись сохранена до перезагрузки"
            : "Запись сохранена до перезагрузки";
          if (MR.toast && typeof MR.toast.warning === "function") {
            MR.toast.warning(message, {
              timeout: 8000,
              action: {
                label: "Скачать",
                onClick: function () { downloadBlob(blob, MR.recordings.fileName(entry)); },
              },
            });
          } else {
            store.emit("notice", { level: "warning", message: message });
          }
          // Карточка появляется в архиве сразу (с пометкой «до перезагрузки»
          // при квоте — по isTemporary в services/recordings.js).
          store.emit("record:saved", savedEntry);
          // Переполнение квоты: модуль «Записи» открывает окно выбора,
          // что удалить (согласие пользователя — D3). После выбора он
          // сам повторит сохранение и снова поднимет record:saved.
          if (quota) store.emit("record:quota", savedEntry);
          return;
        }

        store.emit("notice", {
          level: "success",
          message: "Запись сохранена в архив",
        });
        store.emit("record:saved", savedEntry);
        return;
      }

      store.emit("notice", {
        level: "error",
        message: result && result.quota
          ? "Не хватает места в архиве — удалите старые записи во вкладке «Записи»."
          : "Не удалось сохранить запись в архив. Попробуйте ещё раз.",
      });
    }).catch(function () {
      saving = false;
      store.emit("record");
      store.emit("notice", {
        level: "error",
        message: "Не удалось сохранить запись в архив. Попробуйте ещё раз.",
      });
    });
  }

  /* ------------------------------------------------------------------------
     №17: сброс совместимого режима из тоста о невозможности записи
     ------------------------------------------------------------------------ */

  function clearCompatRetry() {
    if (!compatRetry) return;
    if (compatRetry.off) compatRetry.off();
    if (compatRetry.timer) clearTimeout(compatRetry.timer);
    compatRetry = null;
  }

  /**
   * Эфир вернулся в playing после пересборки графа — пробуем записать снова.
   * Повтор идёт тем же start(): успех даст обычный rec-тост, отказ — штатный
   * тост о невозможности (с кнопкой, если compat включился обратно).
   */
  function onPlaybackForCompatRetry(payload) {
    if (!compatRetry) return;
    const playbackState = payload || store.state.playback;
    if (playbackState.status === "playing" && playbackState.isPlaying) {
      clearCompatRetry();
      start();
    }
  }

  /**
   * Действие тоста №17: выключить совместимый режим и снова попробовать
   * запись. Сброс идёт тем же путём, что и кнопка B21 в эквалайзере
   * (`eq:compat-reset`): `store.setCompatMode(false)` — audio.js по событию
   * "ui" пересоберёт граф и перезапустит эфир (текущее воспроизведение не
   * останавливается «вручную»). Запись стартует при первом playing;
   * если эфир не вернулся за COMPAT_RETRY_TIMEOUT_MS — штатный отказ start().
   */
  function resetCompatAndRetry() {
    if (!store.state.ui.compatMode) return;
    clearCompatRetry();
    store.setCompatMode(false);
    compatRetry = {
      off: store.on("playback", onPlaybackForCompatRetry),
      timer: setTimeout(function () {
        const retry = compatRetry;
        compatRetry = null;
        if (retry && retry.off) retry.off();
        start();
      }, COMPAT_RETRY_TIMEOUT_MS),
    };
  }

  function start() {
    if (recorder) return false;

    if (store.state.ui.perfMode) {
      store.emit("notice", {
        level: "info",
        message: "В производительном режиме запись отключена.",
      });
      return false;
    }

    if (!supported()) {
      store.emit("notice", {
        level: "warning",
        message: "Браузер не поддерживает запись звука (MediaRecorder).",
      });
      return false;
    }

    if (!store.state.playback.isPlaying) {
      store.emit("notice", {
        level: "warning",
        message: "Сначала включите радио — записывать пока нечего.",
      });
      return false;
    }

    const stream = MR.audio.getCaptureStream();
    if (!stream) {
      // №17: единственная причина при включённом compat-режиме — Web Audio
      // выключен, а прямой захват <audio> браузер не отдаёт. В том же тосте
      // предлагаем выключить совместимый режим и попробовать запись снова.
      // Тост с действием возможен только прямым вызовом MR.toast: шина
      // "notice" не передаёт action.
      if (store.state.ui.compatMode && MR.toast && typeof MR.toast.warning === "function") {
        MR.toast.warning("Запись недоступна: поток без CORS или Web Audio отключён.", {
          timeout: 8000,
          action: {
            label: "Выключить совместимый режим",
            onClick: resetCompatAndRetry,
          },
        });
      } else {
        store.emit("notice", {
          level: "error",
          message: "Запись недоступна: поток без CORS или Web Audio отключён.",
        });
      }
      return false;
    }

    mimeType = pickMime();

    try {
      recorder = new MediaRecorder(stream, mimeType ? { mimeType: mimeType } : undefined);
    } catch (error) {
      store.emit("notice", {
        level: "error",
        message: "Не удалось начать запись: " + (error.message || error),
      });
      recorder = null;
      return false;
    }

    chunks = [];
    startedAt = Date.now();
    const current = store.getCurrentStation();
    station = {
      id: current ? String(current.id) : "",
      name: current ? String(current.name) : "Радио",
    };

    recorder.addEventListener("dataavailable", onDataAvailable);
    recorder.addEventListener("stop", finish);

    try {
      recorder.start(1000);
    } catch (error) {
      recorder = null;
      store.emit("notice", { level: "error", message: "Не удалось начать запись." });
      return false;
    }

    limitTimer = setInterval(function () {
      if (startedAt && Date.now() - startedAt >= MAX_MS) {
        stop();
      }
    }, 5000);

    store.emit("notice", {
      level: "success",
      message: "Запись эфира началась. Это личная копия — не распространяйте её.",
    });
    store.emit("record");
    return true;
  }

  /**
   * Завершает запись ДО поступления звука другой станции (A10): смена станции
   * или остановка эфира (включая стоп по таймеру сна) закрывают текущий файл,
   * поэтому «A → B → стоп» даёт один файл с именем A и без звука B.
   * Переход на резервный URL той же станции запись не делит.
   */
  function onPlaybackChange(payload) {
    if (!recorder) return;
    const playbackState = payload || store.state.playback;

    // Смена станции видна уже в фазе connecting: playStation публикует её
    // до подмены src, поэтому рекордер закрывается раньше звука B.
    if (station.id && playbackState.stationId && playbackState.stationId !== station.id) {
      const nextStation = store.findStation(playbackState.stationId);
      stop();
      store.emit("notice", {
        level: "info",
        message: "Запись остановлена: эфир сменился на «" +
          (nextStation ? nextStation.name : "другую станцию") + "».",
      });
      return;
    }

    if (playbackState.status === "idle" && !playbackState.isPlaying) {
      // Стоп (в том числе по таймеру сна): сохраняем то, что успело записаться.
      stop();
    }
    // Пауза и ошибка поток не глушат, запись продолжает ждать возврата эфира.
  }

  /**
   * Подписка на смену эфира ставится сразу при загрузке модуля: main.js не
   * вызывает recorder.init, а завершение записи при смене станции должно
   * работать всегда. Пока записи нет, обработчик ничего не делает.
   */
  let offPlayback = store.on("playback", onPlaybackChange);

  function stop() {
    if (!recorder) return false;
    // Повторный stop() до события stop (двойное нажатие R) не должен
    // бросать исключение и сбрасывать накопленные чанки: ждём событие stop.
    if (recorder.state === "inactive") return true;
    try {
      recorder.stop();
    } catch (error) {
      // Если recorder уже неактивен, finish ещё получит stop/dataavailable
      // и сохранит запись — состояние не чистим вручную.
      if (recorder && recorder.state !== "inactive") cleanup();
    }
    return true;
  }

  function dispose() {
    if (offPlayback) {
      offPlayback();
      offPlayback = null;
    }
    if (recorder) {
      // Снимаем обработчики до stop: после dispose запись не должна
      // сохраняться и слать тосты.
      try {
        recorder.removeEventListener("dataavailable", onDataAvailable);
        recorder.removeEventListener("stop", finish);
        if (recorder.state !== "inactive") recorder.stop();
      } catch (error) {
        /* уже остановлена */
      }
    }
    // Финальная выгрузка: висящее сохранение больше не считается «занятостью»
    // (его результат всё равно уже никому не нужен в этой странице).
    saving = false;
    // №17: отложенный повтор записи больше не должен сработать.
    clearCompatRetry();
    cleanup();
    stopPlayback();
  }

  MR.recorder = {
    start: start,
    stop: stop,
    dispose: dispose,
    supported: supported,
    isRecording: function () { return Boolean(recorder); },
    isPlaybackActive: isPlaybackActive,
    getPlaybackAudio: getPlaybackAudio,
    startPlayback: startPlayback,
    stopPlayback: stopPlayback,
    /**
     * D10: запись идёт ИЛИ её blob ещё сохраняется в архив. Пока true,
     * уход со страницы должен запрашивать предупреждение браузера.
     */
    isBusy: function () { return Boolean(recorder) || saving; },
    elapsedMs: function () { return startedAt ? Date.now() - startedAt : 0; },
  };
})(window);
