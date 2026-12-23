/**
 * services/audio.js — движок воспроизведения.
 *
 * Отвечает за:
 *  • цепочку Web Audio: элемент → громкость → предусиление EQ (P0, отдельный
 *    GainNode перед полосами) → 10 полос EQ → анализатор → выход;
 *  • перебор источников станции (primary → fallbacks) при ошибке или таймауте;
 *  • режим совместимости: если поток не отдаёт CORS, Web Audio даёт тишину.
 *    Тогда звук идёт напрямую через <audio>, а эквалайзер/спектр (включая
 *    предусиление) отключаются.
 *
 * Модуль не работает с DOM интерфейса — только публикует состояние в store.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const utils = MR.utils;
  const store = MR.store;
  const config = MR.config;
  const defaults = MR.defaults;

  let audioEl = null;
  let ctx = null;
  let sourceNode = null;
  let gainNode = null;
  /** Предусиление EQ: ослабляющий GainNode ПЕРЕД цепочкой полос (P0). */
  let preampNode = null;
  let analyserNode = null;
  let filters = [];

  let compat = false;
  let graphReady = false;
  let graphFailed = false;
  let captureDestination = null;
  /** Отдельная шина «машины времени» в том же AudioContext (без второго контекста). */
  let bufferBus = null;
  /** Пока слушаем буфер «машины времени», живой эфир беззвучен, но продолжает играть. */
  let bufferSilent = false;

  /* ------------------------------------------------------------------------
     PCM-tap для «машины времени»: AudioWorklet с возвратом к ScriptProcessor
     ------------------------------------------------------------------------ */

  /** Имя, под которым зарегистрирован PCM-процессор в AudioWorklet. */
  const PCM_WORKLET_NAME = "mr-pcm-tap";

  /**
   * Код worklet-процессора для захвата PCM (T3). Живёт строкой и грузится
   * через Blob-URL: на file:// отдельный .js-файл для AudioWorklet
   * блокируется (модуль с file:// имеет opaque origin), а blob:-URL
   * наследует origin документа, и addModule проходит в Chrome. Синтаксис
   * class/registerProcessor исполняется внутри AudioWorkletGlobalScope,
   * а не как файл приложения — ограничение «без ES-модулей» на js/ не
   * нарушается. process() копирует input[0][0] в новый Float32Array и
   * пересылает его через port.postMessage с transfer-списком [data.buffer] —
   * данные не остаются в worklet-потоке и не затираются следующим блоком.
   */
  const PCM_WORKLET_SOURCE =
    "(function(){ 'use strict';" +
    "class PCMProcessor extends AudioWorkletProcessor{" +
    "constructor(){super();}" +
    "process(inputs){" +
    "var channel=inputs[0]&&inputs[0][0];" +
    "if(channel&&channel.length){" +
    "var data=new Float32Array(channel.length);data.set(channel);" +
    "this.port.postMessage(data,[data.buffer]);" +
    "}" +
    "return true;}" +
    "}" +
    "registerProcessor('" + PCM_WORKLET_NAME + "',PCMProcessor);})();";

  /** Сколько ждём addModule(blobUrl) — дальше fallback на ScriptProcessorNode. */
  const PCM_WORKLET_TIMEOUT_MS = 3000;
  /** Blob-URL загруженного модуля (отзывается в dispose и при отказе). */
  let pcmWorkletUrl = null;
  /** addModule уже завершён (успех или отказ) — не грузим модуль дважды. */
  let pcmWorkletState = "idle"; // idle | loading | ready | failed
  /** Ожидание текущей загрузки worklet-модуля (см. loadPCMTapWorklet). */
  let pcmWorkletPending = [];

  /** Отзывает Blob-URL worklet-модуля, если он был создан. */
  function revokeWorkletUrl() {
    if (pcmWorkletUrl && typeof URL.revokeObjectURL === "function") {
      try { URL.revokeObjectURL(pcmWorkletUrl); } catch (error) { /* noop */ }
    }
    pcmWorkletUrl = null;
  }

  /**
   * Готовит AudioWorklet-модуль для PCM-tap: Blob-URL + addModule с тайм-аутом.
   * Возвращает Promise, который разрешается true при успехе; повторные вызовы
   * (пока загрузка идёт) присоединяются к той же попытке. Отказ (SecurityError
   * на file://, тайм-аут, отсутствие Blob/URL) разрешается false — вызывающий
   * код уходит в fallback на ScriptProcessorNode.
   */
  function loadPCMTapWorklet(context) {
    if (pcmWorkletState === "ready") return Promise.resolve(true);
    if (pcmWorkletState === "failed") return Promise.resolve(false);
    if (pcmWorkletState === "loading") {
      // Возврат к текущей попытке: колбэк pending resolve(ready/failed).
      return new Promise(function (resolve) {
        pcmWorkletPending.push(resolve);
      });
    }

    pcmWorkletState = "loading";

    let settled = false;
    function settle(ok) {
      if (settled) return;
      settled = true;
      pcmWorkletState = ok ? "ready" : "failed";
      const waiters = pcmWorkletPending;
      pcmWorkletPending = [];
      waiters.forEach(function (fn) { fn(ok); });
    }

    // Blob-URL из строки: на file:// отдельный worklet-файл не загрузить
    // (opaque origin), а blob: наследует origin документа.
    try {
      const blob = new Blob([PCM_WORKLET_SOURCE], { type: "application/javascript" });
      pcmWorkletUrl = URL.createObjectURL(blob);
    } catch (error) {
      pcmWorkletState = "failed";
      return Promise.resolve(false);
    }

    return new Promise(function (resolve) {
      pcmWorkletPending.push(resolve);

      const timer = setTimeout(function () {
        // Зависший addModule — скорее всего сработает позже, но тапу нужен
        // ответ сейчас: считаем модуль недоступным и идём в fallback.
        settle(false);
      }, PCM_WORKLET_TIMEOUT_MS);

      let modulePromise = null;
      try {
        modulePromise = context.audioWorklet.addModule(pcmWorkletUrl);
      } catch (error) {
        // Синхронный отказ (например, SecurityError на file:// в некоторых
        // браузерах) — сразу fallback.
        clearTimeout(timer);
        settle(false);
        return;
      }

      if (!modulePromise || typeof modulePromise.then !== "function") {
        clearTimeout(timer);
        settle(Boolean(modulePromise));
        return;
      }

      modulePromise.then(
        function () {
          clearTimeout(timer);
          settle(true);
        },
        function () {
          clearTimeout(timer);
          settle(false);
        }
      );
    });
  }

  let intendedPlaying = false;
  let activeUrl = "";
  let currentToken = 0;
  let connectTimer = null;
  let stallTimer = null;
  let onlineRetryTimer = null;
  let retryTimer = null;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let fadeTimer = null;
  let fadeDone = null;
  let fadeFactor = 1;
  let syncingCompat = false;
  let noticeShown = false;
  /**
   * Станция, при запуске которой compat включился автоматически (CORS-фолбэк
   * в tryNext). Пока играющая станция совпадает с ней, предлагать включить
   * поддержку эквалайзера нечестно: поток уже показал, что без CORS-заголовков
   * через Web Audio не звучит (№18). Сбрасывается при выходе из compat.
   */
  let autoCompatStationId = null;
  /** Слышимый источник вместо эфира: превью поиска («preview») или запись архива («recording»). */
  let audibleOwner = null;

  /* ------------------------------------------------------------------------
     Гейт живости звука (B6): «умные остановки» не должны верить сигналам
     waiting/stalled/error, пока позиция элемента реально продвигается.
     Продвигающийся currentTime = данные идут = звук есть. Сигнал при живом
     статусе (playing/buffering) не обрабатывается немедленно: через
     livenessGraceMs позиция сверяется с базой, снятой в момент сигнала.
     ------------------------------------------------------------------------ */

  /** Таймер отложенной проверки живости (один на сигнал, без опроса). */
  let livenessTimer = null;
  /** Последняя известная позиция элемента (обновляется на timeupdate). */
  let lastKnownTime = -1;

  /** Снимает отложенную проверку живости (смена источника, пауза, стоп...). */
  function clearLivenessTimer() {
    if (livenessTimer) {
      clearTimeout(livenessTimer);
      livenessTimer = null;
    }
  }

  /** Насколько позиция должна уйти вперёд, чтобы считать звук живым. */
  function livenessMinAdvance() {
    const value = Number(config.audio.livenessMinAdvanceSec);
    return Number.isFinite(value) && value > 0 ? value : 0.1;
  }

  /** Двинулась ли позиция элемента с указанной точки (данные идут = звук есть). */
  function timeProgressedSince(base) {
    if (!audioEl) return false;
    if (typeof base !== "number" || base < 0) return false;
    const position = audioEl.currentTime;
    if (typeof position !== "number") return false;
    return position > base + livenessMinAdvance();
  }

  /**
   * Гейт живости (B6) для waiting/stalled/error при уже звучавшем эфире:
   * НЕ действуем немедленно — через livenessGraceMs сверяем currentTime с
   * базой, снятой в момент сигнала. Продвинулся — звук жив, подавляем
   * ложный сигнал (штатная обработка не вызывается, сторож не взводится);
   * стоит — выполняем штатную обработку (fallback). Гейт не применяется к
   * connect-фазе (connecting/blocked): звука ещё не было, там работает
   * connectTimer со своим окном.
   */
  function gateLiveness(fallback) {
    if (!intendedPlaying || !audioEl) {
      fallback();
      return;
    }

    const playback = store.state.playback;
    if (playback.status !== "playing" && playback.status !== "buffering") {
      fallback();
      return;
    }

    clearLivenessTimer();

    const token = currentToken;
    const stationId = playback.stationId;
    const base = typeof audioEl.currentTime === "number" ? audioEl.currentTime : -1;
    const graceMs = Number(config.audio.livenessGraceMs) || 3000;

    livenessTimer = setTimeout(function () {
      livenessTimer = null;
      // За окно гейта эфир могли отменить/перезапустить/сменить станцию —
      // позднее решение не должно трогать новый запуск.
      if (!intendedPlaying || token !== currentToken) return;
      if (store.state.playback.stationId !== stationId) return;
      // Позиция продвигалась — данные идут, звук жив: ложный сигнал подавлен.
      if (timeProgressedSince(base)) return;
      fallback();
    }, graceMs);
  }

  /**
   * timeupdate при живом запуске: позиция пошла, а статус buffering —
   * звук вернулся без события playing. Возвращаем playing и снимаем сторож
   * зависания, иначе фоновый таймер переключит резерв под живым звуком.
   */
  function onTimeUpdate() {
    if (!audioEl) return;
    const position = audioEl.currentTime;
    if (typeof position !== "number") return;

    if (intendedPlaying && store.state.playback.status === "buffering" &&
        lastKnownTime >= 0 && position > lastKnownTime + livenessMinAdvance()) {
      clearStallTimer();
      clearLivenessTimer();
      store.setPlayback({ status: "playing", isPlaying: true });
    }
    lastKnownTime = position;
  }

  /* ------------------------------------------------------------------------
     Элемент и Web Audio
     ------------------------------------------------------------------------ */

  function createElement() {
    if (audioEl) destroyElement();

    audioEl = new Audio();
    audioEl.preload = "none";
    // crossOrigin выставляется в ensureGraph() строго до первой загрузки:
    // без CORS поток нельзя пропустить через Web Audio, но с ним нельзя
    // и просто проиграть. Поэтому режим совместимости обходится без него.

    audioEl.addEventListener("playing", onPlaying);
    audioEl.addEventListener("pause", onPause);
    audioEl.addEventListener("waiting", onWaiting);
    audioEl.addEventListener("stalled", onWaiting);
    audioEl.addEventListener("error", onError);
    audioEl.addEventListener("ended", onEnded);
    audioEl.addEventListener("canplay", onCanPlay);
    // B6: продвижение позиции — единственный честный признак живого звука.
    audioEl.addEventListener("timeupdate", onTimeUpdate);

    applyVolume();
  }

  function destroyElement() {
    if (!audioEl) return;
    try {
      audioEl.pause();
      audioEl.removeAttribute("src");
      audioEl.load();
    } catch (error) {
      /* элемент уже мог быть уничтожен */
    }
    audioEl = null;
    activeUrl = "";
    // B6: новый элемент начинает с нуля — прежняя позиция не применима.
    clearLivenessTimer();
    lastKnownTime = -1;
  }

  function ensureGraph() {
    if (compat || graphFailed) return false;
    if (graphReady) return true;

    const AudioContextClass = global.AudioContext || global.webkitAudioContext;
    if (!AudioContextClass) {
      markGraphFailed("Web Audio API недоступен: звук идёт напрямую, спектр и эквалайзер отключены.");
      return false;
    }

    try {
      ctx = new AudioContextClass();
      audioEl.crossOrigin = "anonymous";
      sourceNode = ctx.createMediaElementSource(audioEl);

      gainNode = ctx.createGain();
      gainNode.gain.value = store.state.muted ? 0 : store.state.volume;

      analyserNode = ctx.createAnalyser();
      analyserNode.fftSize = 2048;
      analyserNode.smoothingTimeConstant = 0.82;

      filters = defaults.eqBands.map(function (band) {
        const filter = ctx.createBiquadFilter();
        filter.type = band.type;
        filter.frequency.value = band.freq;
        filter.Q.value = 1;
        filter.gain.value = 0;
        return filter;
      });

      // Предусиление EQ (P0): отдельный GainNode строго ПЕРЕД полосами.
      // Архитектурный выбор: preamp как отдельный узел в графе, а не умножение
      // в общий gainNode громкости — громкость (и затухание таймера сна)
      // остаются в своей точке графа, а preamp применяется к сигналу до
      // полос, где усиленные полосы могли бы клиппировать. Диапазон −12…0 дБ
      // задаёт линейное ослабление (10^(dB/20)), 0 дБ = gain 1.
      preampNode = ctx.createGain();
      preampNode.gain.value = preampGainValue();

      // Цепочка: элемент → громкость → ПРЕДУСИЛЕНИЕ → полосы → анализатор → выход.
      let node = sourceNode;
      node.connect(gainNode);
      node = gainNode;
      node.connect(preampNode);
      node = preampNode;
      filters.forEach(function (filter) {
        node.connect(filter);
        node = filter;
      });
      node.connect(analyserNode);
      analyserNode.connect(ctx.destination);

      MR.analyser.attach(analyserNode);
      graphReady = true;

      applyVolume();
      applyEq();
      resumeContext();
      return true;
    } catch (error) {
      console.error("[MultiRadio] Не удалось создать аудиограф:", error);
      markGraphFailed("Не удалось включить Web Audio: звук идёт напрямую, спектр недоступен.");
      return false;
    }
  }

  /**
   * Аварийный переход в режим совместимости.
   * ВАЖНО: после createMediaElementSource элемент нельзя вернуть к обычному
   * выводу, поэтому создаём новый <audio> без crossOrigin.
   */
  function markGraphFailed(message) {
    graphFailed = true;
    teardownGraph();
    notifyOnce("warning", message);

    if (!compat) {
      compat = true;
      syncingCompat = true;
      store.setCompatMode(true);
      syncingCompat = false;
      createElement();
    }
  }

  function teardownGraph() {
    MR.analyser.detach();
    try {
      if (sourceNode) sourceNode.disconnect();
      if (gainNode) gainNode.disconnect();
      if (preampNode) preampNode.disconnect();
      if (analyserNode) analyserNode.disconnect();
      if (bufferBus) bufferBus.gain.disconnect();
      filters.forEach(function (filter) { filter.disconnect(); });
    } catch (error) {
      /* узлы уже могли быть отключены */
    }
    filters = [];
    sourceNode = null;
    gainNode = null;
    preampNode = null;
    analyserNode = null;
    captureDestination = null;
    bufferBus = null;
    bufferSilent = false;
    graphReady = false;
    // Worklet-модуль привязан к закрываемому контексту — новый граф загрузит
    // его заново, а Blob-URL (модуль уже не нужен) отзываем. Висящие попытки
    // addModule разрешаем отказом, чтобы тапы старого графа доиграли disconnect.
    pcmWorkletState = "idle";
    const waiters = pcmWorkletPending;
    pcmWorkletPending = [];
    waiters.forEach(function (fn) { fn(false); });
    revokeWorkletUrl();

    if (ctx) {
      const context = ctx;
      ctx = null;
      if (typeof context.close === "function") {
        context.close().catch(function () {});
      }
    }
  }

  function resumeContext() {
    if (!ctx) return;
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      ctx.resume().catch(function () {});
    }
  }

  function graphUsable() {
    return graphReady && !compat;
  }

  /** Временно глушит живой эфир под воспроизведение буфера. */
  function setBufferSilent(silent) {
    bufferSilent = Boolean(silent);
    applyVolume();
  }

  /**
   * Шина для «машины времени»: собственный GainNode в уже существующем
   * AudioContext (второй контекст не создаётся). Через неё буфер играет
   * мимо живого GainNode и эквалайзера, поэтому громкость и mute выставляет
   * сама «машина времени». Возвращает { context, gain } или null.
   */
  function getBufferBus() {
    if (!graphUsable() || !ctx) return null;
    if (bufferBus && bufferBus.context === ctx) return bufferBus;

    try {
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(ctx.destination);
      bufferBus = { context: ctx, gain: gain };
    } catch (error) {
      bufferBus = null;
    }
    return bufferBus;
  }

  /**
   * PCM-ответвление для «тайм-машины» (T3): отдаёт сырые сэмплы после
   * анализатора, не влияя на звук (второй путь уходит в gain=0).
   *
   * При доступном ctx.audioWorklet модуль процессора грузится Blob-URL
   * ("mr-pcm-tap", addModule с тайм-аутом 3 с), данные идут через
   * port.onmessage (Float32Array-копия из worklet, transfer). Отказ
   * addModule (SecurityError на file://), тайм-аут или отсутствие
   * audioWorklet — возврат к прежнему пути: ScriptProcessorNode (4096, 1, 1,
   * onaudioprocess, та же точка подключения). Частота контекста
   * (ctx.sampleRate) и формат колбэка onSamples(left, right, rate) не
   * меняются. Возвращает объект с disconnect() (отключает узлы; Blob-URL
   * отзывается в teardownGraph/dispose) или null, если граф недоступен.
   */
  function createPCMTap(onSamples) {
    if (!graphUsable() || !sourceNode || !ctx) return null;

    // Современный путь: AudioWorklet (без onaudioprocess в main-потоке,
    // данные не теряются при загрузке UI). Модуль грузится Blob-URL.
    if (ctx.audioWorklet && typeof ctx.audioWorklet.addModule === "function") {
      return createWorkletTap(onSamples);
    }

    return createScriptProcessorTap(onSamples);
  }

  /**
   * Тап на AudioWorkletNode. addModule/Blob-URL — асинхронные: на время
   * загрузки модуля возвращается «пустой» тап, который активируется по
   * готовности; если модуль не поднялся (SecurityError на file://, тайм-аут,
   * отсутствие AudioWorklet) — прозрачно подменяет себя ScriptProcessor-тапом.
   * onSamples получает те же (left, right, sampleRate), что и раньше.
   */
  function createWorkletTap(onSamples) {
    const context = ctx;
    const rate = context.sampleRate;

    let node = null;
    let fallback = null;
    let disconnected = false;

    function deliver(channel) {
      if (disconnected) return;
      onSamples(channel, channel, rate);
    }

    loadPCMTapWorklet(context).then(function (ok) {
      if (disconnected) return;

      if (!ok) {
        // Модуль недоступен (SecurityError, тайм-аут, файловая загрузка):
        // возврат к текущему пути — ScriptProcessorNode.
        fallback = createScriptProcessorTap(onSamples);
        return;
      }

      try {
        node = new AudioWorkletNode(context, PCM_WORKLET_NAME);
      } catch (error) {
        fallback = createScriptProcessorTap(onSamples);
        return;
      }

      node.port.onmessage = function (event) {
        // Worklet пересылает Float32Array-копию с transfer-ом: данные уже
        // принадлежат main-потоку и не затираются следующим блоком.
        const data = event.data;
        if (data instanceof Float32Array) deliver(data);
      };

      try {
        // Ответвляемся до GainNode: «машина времени» должна продолжать писать
        // живой эфир даже когда он беззвучен из-за прослушивания буфера.
        sourceNode.connect(node);
      } catch (error) {
        try { node.disconnect(); } catch (disconnectError) { /* noop */ }
        node = null;
        fallback = createScriptProcessorTap(onSamples);
      }
    });

    return {
      disconnect: function () {
        if (disconnected) return;
        disconnected = true;
        if (node) {
          try { node.port.onmessage = null; } catch (error) { /* noop */ }
          try { sourceNode.disconnect(node); } catch (error) { /* узел уже отключён */ }
          try { node.disconnect(); } catch (error) { /* noop */ }
          node = null;
        }
        if (fallback) {
          fallback.disconnect();
          fallback = null;
        }
      },
    };
  }

  /**
   * Тап на ScriptProcessorNode — прежний путь (T3). Сохранён дословно:
   * та же точка подключения, размер блока и формат колбэка.
   */
  function createScriptProcessorTap(onSamples) {
    if (!graphUsable() || !sourceNode || !ctx) return null;
    if (typeof ctx.createScriptProcessor !== "function") return null;

    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const sink = ctx.createGain();
    sink.gain.value = 0;

    // Ответвляемся до GainNode: «машина времени» должна продолжать писать
    // живой эфир даже когда он беззвучен из-за прослушивания буфера.
    sourceNode.connect(processor);
    processor.connect(sink);
    sink.connect(ctx.destination);

    processor.onaudioprocess = function (event) {
      const input = event.inputBuffer;
      const left = input.getChannelData(0);
      const right = input.numberOfChannels > 1 ? input.getChannelData(1) : left;
      onSamples(left, right, ctx ? ctx.sampleRate : 44100);
    };

    let stopped = false;

    return {
      disconnect: function () {
        if (stopped) return;
        stopped = true;
        try {
          processor.onaudioprocess = null;
          sourceNode.disconnect(processor);
        } catch (error) {
          /* узел уже отключён */
        }
        try { processor.disconnect(); } catch (error) { /* noop */ }
        try { sink.disconnect(); } catch (error) { /* noop */ }
      },
    };
  }

  function getCaptureStream() {
    if (graphUsable() && analyserNode && ctx) {
      if (!captureDestination) {
        try {
          captureDestination = ctx.createMediaStreamDestination();
          analyserNode.connect(captureDestination);
        } catch (error) {
          captureDestination = null;
        }
      }
      return captureDestination ? captureDestination.stream : null;
    }

    if (compat && audioEl && typeof audioEl.captureStream === "function") {
      try {
        return audioEl.captureStream();
      } catch (error) {
        return null;
      }
    }

    return null;
  }

  /* ------------------------------------------------------------------------
     Арбитраж слышимых источников (A1)
     Один слышимый источник: эфир, превью поиска или запись из архива.
     Последний выбор выигрывает; панель сообщает о закрытии через endAudibleSession.
     ------------------------------------------------------------------------ */

  /** Идёт ли сейчас слышимое воспроизведение в обход эфира (превью/запись). */
  function audibleOwnerActive() {
    return Boolean(audibleOwner && audibleOwner.owner && audibleOwner.owner.isActive());
  }

  /**
   * Панель заявляет свой слышимый источник. Эфир ставится на паузу (если играл);
   * «машина времени» возвращает в живой эфир, потому что слушать буфер поверх
   * превью бессмысленно. Возвращает false, если тот же источник уже активен.
   */
  function beginAudibleSession(owner) {
    if (!owner || typeof owner.isActive !== "function") return false;

    // Тот же владелец уже владеет звуком (может, ещё не заиграл) — ничего
    // делать не нужно, и это не ошибка панели.
    if (audibleOwner && audibleOwner.owner === owner) return false;

    // Прежний слышимый источник (превью поиска или другая запись) замолкает:
    // слышен только последний выбор.
    if (audibleOwner && audibleOwner.owner) {
      const previous = audibleOwner.owner;
      audibleOwner = null;
      if (typeof previous.stop === "function") {
        try { previous.stop(); } catch (error) { /* уже остановлен */ }
      }
    }

    audibleOwner = { owner: owner };

    if (MR.timemachine && typeof MR.timemachine.returnLive === "function" &&
        MR.timemachine.isBuffered()) {
      MR.timemachine.returnLive();
    }

    if (store.state.playback.isPlaying || store.state.playback.status === "connecting" ||
        store.state.playback.status === "buffering") {
      pause();
    }
    return true;
  }

  /**
   * Панель закрыта или её источник остановлен пользователем. Эфир НЕ
   * возобновляется автоматически: пользователь слышал другой источник и
   * должен включать эфир сам.
   */
  function endAudibleSession(owner) {
    if (!audibleOwner || (owner && audibleOwner.owner !== owner)) return false;
    audibleOwner = null;
    return true;
  }

  /**
   * Эфир снова играет: слышимый источник панели (превью/запись) устарел —
   * он останавливается, не дожидаясь реакции панели.
   */
  function supersedeAudibleOwner() {
    if (!audibleOwner) return;
    const owner = audibleOwner.owner;
    audibleOwner = null;
    if (owner && typeof owner.stop === "function") {
      try { owner.stop(); } catch (error) { /* панель уже могла закрыться */ }
    }
  }

  /** Для тестов и диагностики: какой источник сейчас владеет звуком. */
  function audibleOwnerKey() {
    return audibleOwner && audibleOwner.owner ? audibleOwner.owner.key || "" : "";
  }

  /* ------------------------------------------------------------------------
     Громкость и эквалайзер
     ------------------------------------------------------------------------ */

  function applyVolume() {
    const base = store.state.muted || bufferSilent ? 0 : store.state.volume;
    const effective = base * fadeFactor;

    if (gainNode && ctx) {
      try {
        gainNode.gain.setTargetAtTime(effective, ctx.currentTime, 0.03);
      } catch (error) {
        gainNode.gain.value = effective;
      }
    }

    if (audioEl) {
      // Если звук идёт через Web Audio, громкость задаёт GainNode,
      // иначе — сам элемент.
      audioEl.volume = graphUsable() ? 1 : effective;
    }

    // Затухание таймера сна должно гасить и буфер «машины времени»,
    // который играет через отдельную шину в обход живого GainNode.
    if (MR.timemachine && typeof MR.timemachine.applyVolume === "function") {
      MR.timemachine.applyVolume();
    }
  }

  /** Линейное значение предусиления (дБ → множитель): 0 дБ = 1. */
  function preampGainValue() {
    const db = Number(store.state.eqPreamp) || 0;
    return Math.pow(10, db / 20);
  }

  function applyEq() {
    if (!graphReady || !ctx) return;
    // Предусиление (P0): применяется в графе, в compat-режиме не действует
    // (как и сами полосы — Web Audio недоступен).
    if (preampNode) {
      const preamp = preampGainValue();
      try {
        preampNode.gain.setTargetAtTime(preamp, ctx.currentTime, 0.03);
      } catch (error) {
        preampNode.gain.value = preamp;
      }
    }
    filters.forEach(function (filter, index) {
      const target = store.state.eqGains[index] || 0;
      try {
        filter.gain.setTargetAtTime(target, ctx.currentTime, 0.03);
      } catch (error) {
        filter.gain.value = target;
      }
    });
  }

  /* ------------------------------------------------------------------------
     Плавное затухание (таймер сна)
     ------------------------------------------------------------------------ */

  /** Останавливает затухание и возвращает громкость к обычной. */
  function cancelFade() {
    const pending = fadeDone;
    fadeDone = null;
    if (fadeTimer) {
      clearInterval(fadeTimer);
      fadeTimer = null;
    }
    if (fadeFactor !== 1) {
      fadeFactor = 1;
      applyVolume();
    }
    // Отменённое затухание сообщает об этом колбэком (false), чтобы таймер
    // сна мог снять состояние «Затухание…» и не останавливать радио.
    if (pending) pending(false);
  }

  /**
   * Плавно гасит звук за durationMs без изменения сохранённой громкости.
   * Работает и через GainNode, и в режиме совместимости (audioEl.volume).
   * По завершении вызывает done(true); при отмене — done(false). Пауза, стоп
   * и смена станции отменяют затухание и восстанавливают громкость.
   */
  function fadeOut(durationMs, done) {
    cancelFade();
    const duration = Math.max(0, Number(durationMs) || 0);
    const callback = typeof done === "function" ? done : null;
    const playback = store.state.playback;

    if (duration <= 0 || (!intendedPlaying && !playback.isPlaying)) {
      if (callback) callback(true);
      return;
    }

    fadeDone = callback;
    fadeFactor = 1;
    const startedAt = Date.now();

    fadeTimer = setInterval(function () {
      const progress = Math.min(1, (Date.now() - startedAt) / duration);
      fadeFactor = 1 - progress;
      applyVolume();

      if (progress >= 1) {
        const finish = fadeDone;
        fadeDone = null;
        clearInterval(fadeTimer);
        fadeTimer = null;
        // Звук уже на нуле; следующий playStation вернёт громкость из state.
        fadeFactor = 1;
        if (finish) finish(true);
      }
    }, 100);
  }

  /* ------------------------------------------------------------------------
     Воспроизведение
     ------------------------------------------------------------------------ */

  /**
   * Подпись источника: лучший по битрейту запускается первым, остальные —
   * резерв по убыванию. index — позиция в порядке воспроизведения.
   * В режиме лимита (F2) отмечает источники выше лимита; в ручном режиме
   * выбранный источник называется выбранным, а не «лучшим».
   */
  function sourceLabel(station, index) {
    if (!station) return "—";
    const sources = store.getPlaybackSources(station);
    const source = sources[index];
    if (!source) return "—";

    const quality = store.state.ui.quality;
    const bitrate = utils.formatBitrate(source.bitrate);
    const hasBitrate = bitrate !== "— kbps";
    const overLimit = quality.mode === "limit" && quality.limitKbps > 0 &&
      (source.bitrate || 0) > quality.limitKbps;

    if (quality.mode === "manual" && index === 0) {
      return hasBitrate ? bitrate + " · выбранный источник" : "выбранный источник";
    }
    if (index === 0) {
      if (overLimit) {
        return (hasBitrate ? bitrate + " · " : "") + "выше лимита " + quality.limitKbps + " kbps";
      }
      return hasBitrate ? bitrate + " · лучший источник" : "лучший источник";
    }
    const mark = overLimit ? "резерв " + index + " из " + (sources.length - 1) + " · выше лимита" :
      "резерв " + index + " из " + (sources.length - 1);
    return (hasBitrate ? bitrate + " · " : "") + mark;
  }

  function startConnectTimer(station, urlIndex) {
    clearConnectTimer();
    connectTimer = setTimeout(function () {
      connectTimer = null;
      if (!intendedPlaying) return;
      if (store.state.playback.status === "playing") return;
      tryNext(station, urlIndex, "источник не ответил за " + Math.round(config.audio.connectTimeoutMs / 1000) + " с");
    }, config.audio.connectTimeoutMs);
  }

  function clearConnectTimer() {
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  }

  function clearStallTimer() {
    if (stallTimer) {
      clearTimeout(stallTimer);
      stallTimer = null;
    }
  }

  /**
   * Поток завис уже после старта: если за stallTimeoutMs так и не зазвучал,
   * переходим к следующему источнику (tryNext), как при ошибке загрузки.
   * B6: перед переключением убеждаемся, что звук реально отсутствует —
   * позиция элемента не продвигалась с момента взвода (продвигающийся
   * currentTime = данные идут = звук есть). Транзиентные waiting→playing
   * на живом буфере не должны выбивать резерв.
   */
  function startStallTimer() {
    if (stallTimer) return;

    const playback = store.state.playback;
    const station = store.findStation(playback.stationId);
    if (!station) return;

    const stationId = station.id;
    const urlIndex = playback.urlIndex;
    const waitMs = Number(config.audio.stallTimeoutMs) || 15000;
    const armTime = typeof audioEl.currentTime === "number" ? audioEl.currentTime : -1;

    stallTimer = setTimeout(function () {
      stallTimer = null;
      if (!intendedPlaying) return;
      const current = store.state.playback;
      if (current.status === "playing") return;
      if (current.stationId !== stationId) return;
      // Позиция продвинулась — поток жив, сторож сработал ложно: не глушим.
      if (armTime >= 0 && audioEl && timeProgressedSince(armTime)) return;
      tryNext(station, urlIndex, "поток перестал отвечать");
    }, waitMs);
  }

  function clearOnlineRetry() {
    if (onlineRetryTimer) {
      clearTimeout(onlineRetryTimer);
      onlineRetryTimer = null;
    }
  }

  /** Отменяет отложенное переключение на резерв (tryNext/режим совместимости). */
  function clearRetryTimer() {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  /** Отменяет отложенный автоповтор после ошибки всех источников. */
  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function resetReconnect() {
    clearReconnectTimer();
    reconnectAttempt = 0;
  }

  /**
   * Отменяет незавершённый запуск эфира: connect-фазу (connectTimer и сторож
   * зависания), отложенный переход на резерв (retryTimer) и ожидающие
   * автоповторы (reconnectTimer и online-retry). Нужен таймеру сна: истечение
   * в статусе connecting/error должно оставить тишину до ручного запуска,
   * даже если поток ответит или вернётся сеть позже. Играющий эфир и пауза —
   * не «незавершённый запуск» (их останавливают штатные pause/stop, затухание
   * не трогается); новый playStation сбрасывает все отмены. Возвращает true,
   * если отмена применена к неиграющему плееру.
   */
  function cancelPendingStart() {
    const playback = store.state.playback;
    if (playback.isPlaying || playback.status === "paused") return false;

    intendedPlaying = false;
    currentToken += 1;
    clearConnectTimer();
    clearStallTimer();
    clearOnlineRetry();
    clearRetryTimer();
    clearLivenessTimer();
    resetReconnect();

    if (playback.status !== "idle") {
      store.setPlayback({
        status: "idle",
        isPlaying: false,
        url: "",
        bitrate: null,
        sourceLabel: "",
        urlIndex: 0,
        error: null,
      });
    }

    // Отменённое подключение не должно продолжать грузить поток в фоне:
    // снимаем src, иначе поздний ответ потока зазвучит мимо intendedPlaying.
    if (audioEl && (audioEl.src || audioEl.currentSrc)) {
      try {
        audioEl.pause();
        audioEl.removeAttribute("src");
        audioEl.load();
      } catch (error) {
        /* элемент уже мог быть уничтожен */
      }
      activeUrl = "";
    }
    return true;
  }

  /**
   * Возврат сети после ошибки потока: пробуем включить ту же станцию ещё раз.
   * Не трогаем паузу, остановку и успешное воспроизведение — только статус
   * `error`; короткая задержка даёт сети стабилизироваться после события online.
   */
  function onOnlineRetry() {
    const playback = store.state.playback;
    if (playback.status !== "error" || !playback.stationId) return;

    const stationId = playback.stationId;
    const station = store.findStation(stationId);
    if (!station) return;
    if (global.navigator && global.navigator.onLine === false) return;

    clearOnlineRetry();
    onlineRetryTimer = setTimeout(function () {
      onlineRetryTimer = null;
      const current = store.state.playback;
      if (current.status !== "error" || current.stationId !== stationId) return;
      if (global.navigator && global.navigator.onLine === false) return;

      store.emit("notice", {
        level: "info",
        message: "Сеть вернулась — пробуем снова включить «" + station.name + "».",
      });
      playStation(stationId);
    }, 400);
  }

  /** Предупреждение о выходе за лимит качества (F2): показывается один раз на запуск. */
  let overLimitNotified = false;

  function notifyOverLimit(station, source) {
    if (overLimitNotified) return;
    overLimitNotified = true;
    const quality = store.state.ui.quality;
    const bitrate = source && source.bitrate ? source.bitrate + " kbps" : "неизвестный битрейт";
    store.emit("notice", {
      level: "warning",
      message: "«" + station.name + "»: источников в пределах лимита " +
        quality.limitKbps + " kbps нет — включаем " + bitrate +
        " (выше лимита, экономия трафика не действует).",
    });
  }

  function playStation(stationId, options) {
    const station = store.findStation(stationId);
    if (!station) return false;

    const sources = store.getPlaybackSources(station);
    if (!sources.length) {
      store.setPlayback({
        status: "error",
        stationId: stationId,
        isPlaying: false,
        bitrate: null,
        error: "У станции нет источников",
      });
      return false;
    }

    const requested = Number(options && options.urlIndex);
    const urlIndex = utils.clamp(Number.isFinite(requested) ? requested : 0, 0, sources.length - 1);
    const url = sources[urlIndex].url;

    intendedPlaying = true;
    currentToken += 1;
    // Эфир снова включили вручную: превью поиска и запись из архива умолкают.
    supersedeAudibleOwner();
    clearConnectTimer();
    clearStallTimer();
    clearOnlineRetry();
    clearRetryTimer();
    clearReconnectTimer();
    clearLivenessTimer();
    lastKnownTime = -1;
    // Новый ручной запуск начинает серию автоповторов заново.
    if (!(options && options.fromReconnect)) reconnectAttempt = 0;
    cancelFade();
    overLimitNotified = false;

    // Выход за лимит качества (F2): в пределах лимита источников нет,
    // плеер вынужден играть выше лимита — предупреждаем явно.
    const quality = store.state.ui.quality;
    if (quality.mode === "limit" && quality.limitKbps > 0 &&
      (sources[urlIndex].bitrate || 0) > quality.limitKbps) {
      notifyOverLimit(station, sources[urlIndex]);
    }

    store.setPlayback({
      status: "connecting",
      stationId: stationId,
      urlIndex: urlIndex,
      url: url,
      bitrate: sources[urlIndex].bitrate || null,
      sourceLabel: sourceLabel(station, urlIndex),
      isPlaying: false,
      error: null,
    });

    if (!compat) ensureGraph();
    resumeContext();
    applyVolume();

    activeUrl = url;

    try {
      audioEl.pause();
      audioEl.src = url;
      audioEl.load();
    } catch (error) {
      console.warn("[MultiRadio] Не удалось назначить источник:", error);
    }

    startConnectTimer(station, urlIndex);

    const token = currentToken;
    const promise = audioEl.play();
    if (promise && typeof promise.catch === "function") {
      promise.catch(function (error) {
        handlePlayRejection(error, token, station, urlIndex);
      });
    }

    return true;
  }

  function handlePlayRejection(error, token, station, urlIndex) {
    if (token !== currentToken || !intendedPlaying) return;

    const name = error && error.name;

    if (name === "AbortError") return;

    if (name === "NotAllowedError") {
      intendedPlaying = false;
      clearConnectTimer();
      clearLivenessTimer();
      store.setPlayback({
        status: "blocked",
        isPlaying: false,
        error: "Браузер требует нажатия для запуска звука",
      });
      return;
    }

    tryNext(station, urlIndex, "браузер не смог начать воспроизведение");
  }

  function tryNext(station, fromIndex, reason) {
    if (!intendedPlaying) return;

    clearConnectTimer();
    clearStallTimer();
    clearLivenessTimer();

    const sources = store.getPlaybackSources(station);
    const nextIndex = fromIndex + 1;

    if (nextIndex < sources.length) {
      store.setPlayback({
        status: "connecting",
        isPlaying: false,
        error: null,
        urlIndex: nextIndex,
        url: sources[nextIndex].url,
        bitrate: sources[nextIndex].bitrate || null,
        sourceLabel: sourceLabel(station, nextIndex),
      });
      // Предупреждение о выходе за лимит (F2) покажет playStation,
      // который подключит этот источник через retryTimer.

      const token = currentToken;
      clearRetryTimer();
      retryTimer = setTimeout(function () {
        retryTimer = null;
        if (!intendedPlaying || token !== currentToken) return;
        if (store.state.playback.stationId !== station.id) return;
        playStation(station.id, { urlIndex: nextIndex });
      }, config.audio.retryDelayMs);
      return;
    }

    // Все адреса испробованы. Если Web Audio ещё включён, вероятная причина —
    // отсутствие CORS. Пробуем тот же поток в режиме совместимости.
    if (!compat && !graphFailed) {
      const wasPlaying = intendedPlaying;
      // №18:_compat включён автоматически для ЭТОЙ станции (CORS-фолбэк) —
      // предлагать для неё «включить поддержку EQ» нечестно.
      autoCompatStationId = station.id;
      applyCompatMode(true, { restart: false });
      store.emit("notice", {
        level: "warning",
        message: "Поток не отдаёт CORS-заголовки. Включён режим совместимости: звук есть, эквалайзер и спектр недоступны.",
      });

      const token = currentToken;
      clearRetryTimer();
      retryTimer = setTimeout(function () {
        retryTimer = null;
        if (!wasPlaying || !intendedPlaying || token !== currentToken) return;
        if (store.state.playback.stationId !== station.id) return;
        playStation(station.id, { urlIndex: 0 });
      }, 250);
      return;
    }

    // Ошибка всех источников: если есть ещё попытки автоповтора с нарастающей
    // задержкой и браузер в сети — планируем повтор, не снимая intendedPlaying.
    const delays = Array.isArray(config.audio.reconnectDelaysMs)
      ? config.audio.reconnectDelaysMs : [];
    const offline = global.navigator && global.navigator.onLine === false;
    if (reconnectAttempt < delays.length && !offline) {
      const delay = Math.max(0, Number(delays[reconnectAttempt]) || 0);
      reconnectAttempt += 1;
      clearReconnectTimer();
      const token = currentToken;
      store.setPlayback({
        status: "error",
        isPlaying: false,
        bitrate: null,
        error: reason || "все источники недоступны",
      });
      store.emit("notice", {
        level: "warning",
        message: "«" + station.name + "»: все источники недоступны (" + (reason || "ошибка") +
          "). Повтор через " + Math.max(1, Math.round(delay / 1000)) + " с (" +
          reconnectAttempt + " из " + delays.length + ").",
      });
      reconnectTimer = setTimeout(function () {
        reconnectTimer = null;
        if (!intendedPlaying || token !== currentToken) return;
        const current = store.state.playback;
        if (current.status !== "error" || current.stationId !== station.id) return;
        if (global.navigator && global.navigator.onLine === false) return;
        store.emit("notice", {
          level: "info",
          message: "Пробуем снова включить «" + station.name + "».",
        });
        playStation(station.id, { urlIndex: 0, fromReconnect: true });
      }, delay);
      return;
    }

    intendedPlaying = false;
    store.setPlayback({
      status: "error",
      isPlaying: false,
      bitrate: null,
      error: reason || "все источники недоступны",
    });
    store.emit("notice", {
      level: "error",
      message: "«" + station.name + "»: все источники недоступны (" + (reason || "ошибка") + ").",
    });
  }

  function describeMediaError() {
    const error = audioEl && audioEl.error;
    if (!error) return "неизвестная ошибка";
    switch (error.code) {
      case 1: return "загрузка прервана";
      case 2: return "сетевая ошибка";
      case 3: return "ошибка декодирования";
      case 4: return "формат не поддерживается или поток заблокирован";
      default: return "ошибка медиа";
    }
  }

  /* ------------------------------------------------------------------------
     События аудиоэлемента
     ------------------------------------------------------------------------ */

  function onPlaying() {
    clearConnectTimer();
    clearStallTimer();
    // Поток зазвучал — серия автоповторов завершена.
    clearReconnectTimer();
    reconnectAttempt = 0;
    // B6: событие playing — надёжный признак живого звука, гейт не нужен.
    clearLivenessTimer();
    if (typeof audioEl.currentTime === "number") lastKnownTime = audioEl.currentTime;
    if (!intendedPlaying) return;
    store.setPlayback({
      status: "playing",
      isPlaying: true,
      error: null,
    });
  }

  function onPause() {
    if (intendedPlaying) return; // пауза при переключении источника
    const status = store.state.playback.status;
    if (status === "playing" || status === "buffering") {
      store.setPlayback({ status: "paused", isPlaying: false });
    }
  }

  /**
   * waiting/stalled (B6): при уже звучавшем эфире сигнал сначала проходит
   * гейт живости — немедленно реагируем только на connect-фазу и паузу
   * (там гейт не нужен: звука либо ещё не было, либо он уже остановлен).
   * Если через окно гейта позиция не продвигалась — штатный переход в
   * buffering и сторож зависания.
   */
  function onWaiting() {
    if (!intendedPlaying) return;
    const status = store.state.playback.status;
    if (status === "connecting" || status === "paused") {
      store.setPlayback({ status: "buffering", isPlaying: true });
      startStallTimer();
      return;
    }
    if (status === "playing" || status === "buffering") {
      gateLiveness(function () {
        store.setPlayback({ status: "buffering", isPlaying: true });
        startStallTimer();
      });
    }
  }

  function onCanPlay() {
    if (!intendedPlaying) return;
    if (store.state.playback.status === "connecting") {
      store.setPlayback({ status: "buffering", isPlaying: true });
    }
  }

  function onEnded() {
    clearConnectTimer();
    clearStallTimer();
    clearRetryTimer();
    clearReconnectTimer();
    clearLivenessTimer();
    reconnectAttempt = 0;
    cancelFade();
    intendedPlaying = false;
    store.setPlayback({ status: "idle", isPlaying: false, bitrate: null });
  }

  function onError() {
    if (!intendedPlaying) return;

    // Событие могло прийти от предыдущего источника.
    if (activeUrl && audioEl && audioEl.currentSrc && audioEl.currentSrc !== activeUrl) {
      return;
    }

    const station = store.findStation(store.state.playback.stationId);
    if (!station) return;

    clearConnectTimer();

    // B6: браузер мог бросить error по сетевому сбою одного сегмента, но
    // звук продолжает идти из буфера (позиция продвигается). При живом
    // статусе не глушим немедленно — гейт живости решает через окно:
    // позиция движется (в т.ч. audioEl.error при живом currentTime —
    // браузер уже восстановился) → сигнал подавлен; стоит → штатный
    // tryNext, как раньше.
    gateLiveness(function () {
      tryNext(station, store.state.playback.urlIndex, describeMediaError());
    });
  }

  /* ------------------------------------------------------------------------
     Режим совместимости
     ------------------------------------------------------------------------ */

  function applyCompatMode(enabled, options) {
    if (enabled === compat) return;

    const resumeId = store.state.playback.stationId;
    const resumeIndex = store.state.playback.urlIndex;
    const shouldRestart = Boolean(options && options.restart) && intendedPlaying;

    compat = enabled;
    // Ручное выключение режима совместимости — шанс снова собрать Web Audio:
    // сбрасываем флаг аварийного отказа, иначе граф больше не поднимется.
    if (!enabled) {
      graphFailed = false;
      noticeShown = false;
      // №18: пользователь вышел из compat — для новой станции предложение
      // «включить поддержку EQ» снова честное, прежний авто-фолбэк не помеха.
      autoCompatStationId = null;
    }

    syncingCompat = true;
    store.setCompatMode(enabled);
    syncingCompat = false;

    teardownGraph();
    createElement();
    applyVolume();

    if (shouldRestart && resumeId) {
      playStation(resumeId, { urlIndex: resumeIndex });
    }
  }

  function onUiChange() {
    if (syncingCompat) return;
    const desired = Boolean(store.state.ui.compatMode);
    if (desired === compat) return;

    applyCompatMode(desired, { restart: true });
    if (desired) {
      store.emit("notice", {
        level: "info",
        message: "Включён режим совместимости: звук без Web Audio, эквалайзер недоступен.",
      });
    }
  }

  /* ------------------------------------------------------------------------
     Публичное управление
     ------------------------------------------------------------------------ */

  function pause() {
    intendedPlaying = false;
    currentToken += 1;
    clearConnectTimer();
    clearStallTimer();
    clearOnlineRetry();
    clearRetryTimer();
    clearLivenessTimer();
    resetReconnect();
    cancelFade();
    if (audioEl) {
      try { audioEl.pause(); } catch (error) { /* noop */ }
    }
    if (store.state.playback.status !== "idle") {
      store.setPlayback({ status: "paused", isPlaying: false });
    }
  }

  function stop() {
    intendedPlaying = false;
    currentToken += 1;
    // Ручной стоп эфира отменяет и слышимый источник панели: тишина по воле
    // пользователя, ни превью, ни запись не должны звучать поверх неё.
    if (audibleOwner && audibleOwner.owner) {
      const owner = audibleOwner.owner;
      audibleOwner = null;
      if (typeof owner.stop === "function") {
        try { owner.stop(); } catch (error) { /* панель уже закрыта */ }
      }
    }
    clearConnectTimer();
    clearStallTimer();
    clearOnlineRetry();
    clearRetryTimer();
    clearLivenessTimer();
    resetReconnect();
    cancelFade();

    if (audioEl) {
      try {
        audioEl.pause();
        audioEl.removeAttribute("src");
        audioEl.load();
      } catch (error) {
        /* noop */
      }
    }
    activeUrl = "";
    store.setPlayback({
      status: "idle",
      isPlaying: false,
      url: "",
      bitrate: null,
      sourceLabel: "",
      urlIndex: 0,
      error: null,
    });
  }

  function toggle() {
    const playback = store.state.playback;

    if (playback.isPlaying || playback.status === "connecting" || playback.status === "buffering") {
      pause();
      return;
    }

    const station = store.findStation(playback.stationId);
    if (!station) {
      const order = playbackOrder();
      if (!order.length) {
        // Пустая активная панель (например, «Избранные» без ★) — не стартуем
        // станции, которых пользователь сейчас не видит.
        store.emit("notice", { level: "info", message: "Сначала добавьте хотя бы одну станцию." });
        return;
      }
      playStation(order[0].id);
      return;
    }

    // Пауза на живом потоке: продолжаем с буфера, а не перезагружаем его.
    // Статус «connecting» и подключённый сторож нужны, чтобы зависший при
    // возобновлении поток не залип в «паузе» навсегда — перейдём к резерву.
    if (playback.status === "paused" && audioEl && audioEl.src) {
      intendedPlaying = true;
      currentToken += 1;
      // Возобновление эфира мимо панели: слышимый источник панели умолкает.
      supersedeAudibleOwner();
      const token = currentToken;
      clearConnectTimer();
      clearStallTimer();
      clearOnlineRetry();
      clearRetryTimer();
      clearLivenessTimer();
      lastKnownTime = -1;
      store.setPlayback({ status: "connecting", isPlaying: false, error: null });
      startConnectTimer(station, playback.urlIndex);
      resumeContext();
      applyVolume();
      const promise = audioEl.play();
      if (promise && typeof promise.catch === "function") {
        promise.catch(function (error) {
          handlePlayRejection(error, token, station, playback.urlIndex);
        });
      }
      return;
    }

    playStation(station.id, {
      urlIndex: playback.status === "error" ? 0 : playback.urlIndex,
    });
  }

  /**
   * Порядок переключения next/prev: список активной панели
   * (store.getPanelStations) — «Избранные» дают порядок ★ без фильтров,
   * остальные вкладки — видимый список (избранное в минималистичном
   * режиме, фильтр группы, поиск, «Недавние»). Пул случайной станции
   * считается отдельно — `store.getRandomPool()` (B18), потому что таблица
   * «Пульта» в «Избранных» показывает `getVisibleStations`, а не все ★.
   *
   * В отличие от прежнего `visible || все станции`, при пустом списке панели
   * next/prev НИЧЕГО не включают: пустое избранное или пустой
   *  Минималистичный режим — не повод стартовать станции, которых пользователь
   * на этой панели не видит.
   */
  function playbackOrder() {
    if (store && typeof store.getPanelStations === "function") {
      return store.getPanelStations();
    }
    const visible = store.getVisibleStations();
    return visible.length ? visible : store.state.stations;
  }

  function next() {
    const stations = playbackOrder();
    if (!stations.length) return;
    const index = stations.findIndex(function (station) {
      return station.id === store.state.playback.stationId;
    });
    const nextIndex = index === -1 ? 0 : (index + 1) % stations.length;
    playStation(stations[nextIndex].id);
  }

  function prev() {
    const stations = playbackOrder();
    if (!stations.length) return;
    const index = stations.findIndex(function (station) {
      return station.id === store.state.playback.stationId;
    });
    const prevIndex = index === -1 ? stations.length - 1 : (index - 1 + stations.length) % stations.length;
    playStation(stations[prevIndex].id);
  }

  /**
   * Случайная станция ровно из того списка, который пользователь видит на
   * активной панели: «Пульт» — таблица (`getVisibleStations`), «Карточки» —
   * `getPanelStations` (в «Избранных» — все ★). Текущая станция исключается,
   * если есть из кого выбрать; при пустом списке звук не меняется, только
   * info-тост — никакого фолбэка на все станции.
   */
  function random() {
    const stations = store && typeof store.getRandomPool === "function"
      ? store.getRandomPool()
      : playbackOrder();
    if (!stations.length) {
      const all = store && store.state && Array.isArray(store.state.stations)
        ? store.state.stations.length
        : 0;
      store.emit("notice", {
        level: "info",
        message: all
          ? "В показанном списке нет станций — случайную выбрать не из чего."
          : "Сначала добавьте хотя бы одну станцию.",
      });
      return;
    }

    const currentId = store.state.playback.stationId;
    const pool = stations.length > 1
      ? stations.filter(function (station) { return station.id !== currentId; })
      : stations;
    if (!pool.length) return;

    const index = Math.floor(Math.random() * pool.length);
    playStation(pool[index].id);
  }

  function notifyOnce(level, message) {
    if (noticeShown) return;
    noticeShown = true;
    store.emit("notice", { level: level, message: message });
  }

  function init() {
    compat = Boolean(store.state.ui.compatMode);
    createElement();

    store.on("volume", applyVolume);
    store.on("eq", applyEq);
    store.on("ui", onUiChange);
    global.addEventListener("online", onOnlineRetry);

    // Любой сброс воспроизведения в idle (удаление станции, импорт/сброс
    // настроек, hydrate) останавливает звук: иначе старый поток продолжит
    // играть «в никуда», даже если stationId уже указывает на другую станцию.
    store.on("playback", function (playback) {
      const current = playback || store.state.playback;
      if (current.status === "idle" && !current.isPlaying && intendedPlaying) {
        intendedPlaying = false;
        currentToken += 1;
        clearConnectTimer();
        clearStallTimer();
        clearOnlineRetry();
        clearRetryTimer();
        clearLivenessTimer();
        resetReconnect();
        cancelFade();
        if (audioEl) {
          try {
            audioEl.pause();
            audioEl.removeAttribute("src");
            audioEl.load();
          } catch (error) {
            /* noop */
          }
        }
        activeUrl = "";
        return;
      }

      // Ручной выбор снова стал слышимым: превью поиска и прослушивание
      // записи из архива умолкают, чтобы звучал только последний выбор.
      if (current.isPlaying) {
        supersedeAudibleOwner();
      }
    });
  }

  function dispose() {
    intendedPlaying = false;
    clearConnectTimer();
    clearStallTimer();
    clearOnlineRetry();
    clearRetryTimer();
    clearLivenessTimer();
    resetReconnect();
    cancelFade();
    if (typeof global.removeEventListener === "function") {
      global.removeEventListener("online", onOnlineRetry);
    }
    if (audioEl) {
      try { audioEl.pause(); } catch (error) { /* noop */ }
    }
    teardownGraph();
  }

  MR.audio = {
    init: init,
    dispose: dispose,
    playStation: playStation,
    toggle: toggle,
    pause: pause,
    stop: stop,
    cancelPendingStart: cancelPendingStart,
    next: next,
    prev: prev,
    random: random,
    get isCompat() { return compat; },
    get isGraphReady() { return graphReady; },
    /** №18: граф упал аварийно (Web Audio недоступен/отказ) — предложение EQ нечестно. */
    get isGraphFailed() { return graphFailed; },
    /**
     * №18: станция, чей запуск сам переключил плеер в compat (CORS-фолбэк).
     * null — compat не включался автоматически (или уже сброшен вручную).
     * Для такой станции «включить поддержку EQ» не предложит B21-тост №18.
     */
    get autoCompatStationId() { return autoCompatStationId; },
    fadeOut: fadeOut,
    cancelFade: cancelFade,
    get isFading() { return Boolean(fadeTimer); },
    getFadeFactor: function () { return fadeFactor; },
    getSourceLabel: sourceLabel,
    getCaptureStream: getCaptureStream,
    createPCMTap: createPCMTap,
    setBufferSilent: setBufferSilent,
    getBufferBus: getBufferBus,
    beginAudibleSession: beginAudibleSession,
    endAudibleSession: endAudibleSession,
    supersedeAudibleOwner: supersedeAudibleOwner,
    /** Какой слышимый источник владеет звуком сейчас: "preview" | "recording" | "" */
    get audibleOwner() { return audibleOwnerKey(); },
  };
})(window);
