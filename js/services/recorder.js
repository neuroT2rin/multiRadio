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
      store.emit("notice", {
        level: "error",
        message: "Запись недоступна: поток без CORS или Web Audio отключён.",
      });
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
    cleanup();
  }

  MR.recorder = {
    start: start,
    stop: stop,
    dispose: dispose,
    supported: supported,
    isRecording: function () { return Boolean(recorder); },
    /**
     * D10: запись идёт ИЛИ её blob ещё сохраняется в архив. Пока true,
     * уход со страницы должен запрашивать предупреждение браузера.
     */
    isBusy: function () { return Boolean(recorder) || saving; },
    elapsedMs: function () { return startedAt ? Date.now() - startedAt : 0; },
  };
})(window);
