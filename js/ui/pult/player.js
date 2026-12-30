/**
 * ui/pult/player.js — закреплённый плеер «Пульта» и его строка состояния.
 *
 * Полоса потока здесь — часть нижней панели плеера (canvas #pult-wave),
 * а не отдельная карточка. Анализ приходит из единственного rAF-цикла
 * visualizer/index.js через drawWave(analysis); своих rAF-циклов нет.
 * Управление использует общие команды (playback:*, record:toggle) и общий
 * MR.store, поэтому звук и второй плеер не создаются.
 *
 * Три режима полосы (ui.pult.waveMode, §12K): те же имена, что у мини-
 * визуализатора «Карточек» (wave/ribbon/sparkle), но математика из
 * visualizer/mini.js адаптирована под горизонтальную полосу: 72 опорные
 * точки, косинусная выборка спектра, Catmull-Rom, ATTACK/RELEASE.
 * Дополнительные режимы spectrum/aurora/tunnel (B13+); режимы
 * orbit/spiral/voice убраны из полосы (№5) и остаются только в фоновой
 * визуализации «Карточек» (visualizer/background.js). «Сияние» (№7) —
 * «дышащий туман»: три горизонтальные вуали по пять мягких пятен вместо
 * синусоидальных лент. Вуали плывут вдоль полосы с разной скоростью и
 * направлением (скорость растёт с уровнем), бас качает нижнюю, середина и
 * высокие — среднюю (×0.8) и верхнюю (×0.65), бит даёт упругий импульс
 * плотности, а в тишине работает «дыхание» 0.1 + 0.05·sin(t). Радиальные
 * градиенты кешируются по квантованной альфе (24 шага) и рисуются в
 * единичных координатах (save/translate/scale/restore); размытых теней нет
 * — свечение чистое аддитивное, края пятен прозрачные.
 * Буферы точек создаются один раз (init/measure), в кадре нет аллокаций;
 * свечение — globalAlpha + globalCompositeOperation:"lighter" одним
 * акцентным цветом waveColor (кроме «sparkle»: №6 — частицы без свечения,
 * чистые линии/точки, чтобы не подсвечивать границы виджета).
 * Perf-гейт уже в visualizer/index.js (`.pult--no-wave` скрывает полосу).
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const Pult = (MR.pult = MR.pult || {});
  const dom = MR.dom;

  const NETWORK_LABELS = {
    checking: "Сеть: проверка…",
    online: "Сеть: онлайн",
    restricted: "Сеть: ограничена",
    offline: "Сеть: офлайн",
  };

  /**
   * B10: идущее время записи — тот же формат mm:ss, что и REC-чип
   * «Карточек» (js/ui/recorder.js::formatElapsed): «00:00», «00:12», «12:05».
   */
  function formatElapsed(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return (minutes < 10 ? "0" : "") + minutes + ":" + (seconds < 10 ? "0" : "") + seconds;
  }

  /* Полоса потока: те же опорные константы, что в visualizer/mini.js. */
  const WAVE_POINTS = 72;
  const WAVE_ATTACK = 0.34;
  const WAVE_RELEASE = 0.11;
  const WAVE_FREQUENCY_CURVE = 1.5;
  /** Ленты тоньше и строже карточных: 2–3 слоя, тонкие линии. */
  const RIBBON_LAYERS = 3;
  /**
   * №6: «Искры» без свечения. Частицы «под музыку» живут в пуле
   * фиксированной длины (переиспользуемые объекты, §9): спавн на битах и
   * пиках уровня, подъём/дрейф и затухание по времени жизни. Точки и
   * чёрточки рисуются чистым акцентным цветом без ореолов/градиентов,
   * чтобы не подсвечивать прямоугольные границы виджета.
   */
  const PARTICLE_POOL = 96;
  /** Часть пула, занятая «музыкальными» частицами бита. */
  const PARTICLE_BEAT_SHARE = 0.25;
  /** «Спектр»: 48 зеркальных полос (24 левых + 24 правых). */
  const SPECTRUM_BARS = 48;
  /** «Туннель»: 10 перспективных колец. */
  const TUNNEL_RINGS = 10;

  /* «Сияние» (№7) — концепт «дышащий туман»: три горизонтальные вуали из   */
  /* мягких пятен. Радиальные градиенты кешируются по квантованной альфе и  */
  /* рисуются в единичных координатах (save/translate/scale/restore) —       */
  /* паттерн §9, как кеши «авроры» в background.js.                         */
  const MIST_LAYERS = 3;
  /** Пятен в каждой вуали (базовые X задаются в resetWaveState). */
  const MIST_SPOTS = 5;
  /** Шаг квантования альфы для кеша радиальных градиентов (24 ступени). */
  const MIST_ALPHA_STEPS = 24;
  /** Лимит записей кеша: тон/размер меняются — старые записи не копятся. */
  const MIST_CACHE_LIMIT = 200;
  /** Потолок шага времени: после простоя вуаль не прыгает через полосу. */
  const MIST_DT_CAP = 0.08;
  /** Затухание упругого импульса бита (1/с): ~0.4 с «выдоха» плотности. */
  const MIST_PULSE_DECAY = 2.6;
  /**
   * B20: ширина краевого затухания «Сияния» — доля ширины полосы на каждую
   * сторону (10–20%). Пятна у кромки canvas растворяются в фоне, а не
   * обрываются вертикальной границей.
   */
  const MIST_EDGE_FADE = 0.16;
  /** B20: шагов градиента-маски на каждую сторону (сборка вне кадра). */
  const MIST_FADE_STEPS = 8;
  /** Общий «пустой» буфер: dispose отдаёт его вместо новых аллокаций. */
  const MIST_EMPTY_BUFFER = new Float32Array(0);

  /* Громкость колесом мыши (№10): шаг и нормализация дельты — те же
     константы, что в js/ui/player.js (карточный плеер), чтобы жест
     ощущался одинаково в обеих компоновках. */
  const WHEEL_STEP = 0.05;
  const WHEEL_NOTCH_PX = 120;
  const WHEEL_LINE_PX = 16;
  const WHEEL_PAGE_PX = 400;
  const WHEEL_THROTTLE_MS = 40;
  const WHEEL_HINT_MS = 850;
  const WHEEL_ACC_LIMIT = WHEEL_NOTCH_PX * 2;

  let ctx = null;
  let els = null;
  let tickTimer = null;
  let resizeObserver = null;
  let surfaceObserver = null;
  let resizeHandler = null;
  let lastAnalysis = null;
  let checkHideTimer = null;
  let checkOff = null;

  // №10: громкость колесом — накопитель дельты, троттлинг шага и подсказка.
  let wheelHint = null;
  let wheelAccumulator = 0;
  let wheelLastStepAt = 0;
  let wheelHintTimer = null;

  // Canvas полосы потока.
  let bottomCanvas = null;
  let canvas = null;
  let c2d = null;
  let waveWidth = 0;
  let waveHeight = 0;
  let waveDpr = 1;
  let waveColor = "";
  let waveBorder = "";
  let measured = false;

  // Буферы кадра: создаются один раз (resetWaveState), чтобы rAF не
  // мусорил аллокациями (паттерн mini.js §13). При смене режима — сброс.
  let waveLevels = new Float32Array(WAVE_POINTS);
  let waveTargets = new Float32Array(WAVE_POINTS);
  let waveTop = [];
  let waveBottom = [];
  let waveBottomReversed = [];
  let ribbonSets = [];
  /** №6: пул частиц «искр» фиксированной длины — без new в кадре. */
  let particles = [];
  /** Число живых частиц: пул не уменьшается, хвост переиспользуется. */
  let particleCount = 0;
  let lastParticleFrameAt = 0;
  /** Накопитель пиков уровня: рождает частицы без спама в каждом кадре. */
  let particleBurstCooldown = 0;
  let waveMode = "wave";

  // Буферы дополнительных режимов (spectrum/aurora/tunnel).
  let spectrumBarLevels = new Float32Array(SPECTRUM_BARS / 2);
  let tunnelCamera = 0;
  let tunnelSpeed = 0;
  let tunnelLastAt = 0;

  // Буферы «Сияния» (№7): базовые X пятен вуали на слой (0..1, задаются в
  // resetWaveState), фаза дрейфа слоя, время кадра и сглаженные уровни.
  // Всё создано вне кадра (§9): в drawAuroraMode только чтение/запись.
  let mistDrift = new Float32Array(MIST_LAYERS);
  let mistSpotX = new Float32Array(MIST_LAYERS * MIST_SPOTS);
  let mistLastAt = 0;
  let mistLevels = new Float32Array(MIST_LAYERS);
  let mistPulse = 0;
  /** Кеш радиальных градиентов: ключ «цвет·шаг альфы», лимит записей. */
  let mistGradCache = new Map();
  /** Тон пятен — rgb-компоненты акцента Пульта (waveColor). */
  let mistRed = 255;
  let mistGreen = 255;
  let mistBlue = 255;
  /** Числовой ключ тона для кеша градиентов (без строк в кадре). */
  let mistColorKey = 0;
  /** B20: кеш маски краевого затухания по X — градиент под текущую ширину. */
  let mistFadeGrad = null;

  /** Разбор computed color «rgb(r,g,b)»/«rgba(…)»/«#rrggbb» — вне кадра. */
  const MIST_RGB_PREFIX = "rgb";
  function parseMistColor(color) {
    let red = 255;
    let green = 255;
    let blue = 255;
    if (typeof color === "string" && color) {
      if (color.lastIndexOf(MIST_RGB_PREFIX, 0) === 0) {
        // «rgb(210, 160, 94)» / «rgba(210, 160, 94, 0.5)»
        const parts = color.substring(color.indexOf("(") + 1, color.indexOf(")")).split(",");
        red = parseInt(parts[0], 10) || 0;
        green = parseInt(parts[1], 10) || 0;
        blue = parseInt(parts[2], 10) || 0;
      } else if (color.charCodeAt(0) === 35 && color.length === 7) {
        // «#d2a05e»
        red = parseInt(color.substring(1, 3), 16) || 0;
        green = parseInt(color.substring(3, 5), 16) || 0;
        blue = parseInt(color.substring(5, 7), 16) || 0;
      }
    }
    if (red === mistRed && green === mistGreen && blue === mistBlue) return;
    mistRed = red;
    mistGreen = green;
    mistBlue = blue;
    mistColorKey = (red << 16) + (green << 8) + blue;
  }

  function formatPercent(volume) {
    return Math.round(Math.max(0, Math.min(1, Number(volume) || 0)) * 100) + "%";
  }

  function formatClock(date) {
    return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
  }

  function formatRemaining(ms) {
    const total = Math.max(0, Math.ceil(Number(ms) / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0");
  }

  function readNetworkState() {
    const network = ctx.store.state.network || {};
    return network.status || "checking";
  }

  function renderNowPlaying() {
    const store = ctx.store;
    const station = typeof store.getCurrentStation === "function" ? store.getCurrentStation() : null;
    const playback = store.state.playback || {};

    if (!station) {
      els.station.textContent = "Выберите станцию";
      els.meta.textContent = "Список станций — ниже";
      els.track.hidden = true;
      return;
    }

    els.station.textContent = station.name;
    els.meta.textContent = station.genre || "Без жанра";

    let track = null;
    if (MR.nowPlaying && typeof MR.nowPlaying.get === "function") {
      track = MR.nowPlaying.get();
    }
    if (track && track.stationId === station.id && (track.artist || track.title)) {
      els.track.textContent = [track.artist, track.title].filter(Boolean).join(" — ");
      els.track.hidden = false;
    } else {
      els.track.hidden = true;
    }

    // При ошибке статус остаётся в строке состояния; в подписи плеера
    // показываем понятную причину, не подменяя имя станции.
    if (playback.status === "error" && playback.error) {
      els.meta.textContent = "Ошибка потока: " + playback.error;
    }
  }

  function renderTransport() {
    const playback = ctx.store.state.playback || {};
    const active = Boolean(playback.isPlaying) ||
      playback.status === "connecting" || playback.status === "buffering";

    if (ctx.icons) {
      ctx.icons.set(els.playIcon, active ? "pause" : "play", 20);
      ctx.icons.set(els.muteIcon, ctx.store.state.muted ? "mute" : "volume", 18);
    }

    els.play.setAttribute("aria-label", active ? "Пауза" : "Воспроизвести");
    els.play.title = active ? "Пауза (Space)" : "Воспроизвести (Space)";
    els.play.setAttribute("aria-pressed", String(active));

    els.mute.setAttribute("aria-pressed", String(Boolean(ctx.store.state.muted)));
    els.mute.setAttribute("aria-label", ctx.store.state.muted ? "Включить звук" : "Выключить звук");
    els.mute.title = "Звук (M)";
  }

  function renderVolume() {
    const store = ctx.store;
    const level = Math.max(0, Math.min(1, Number(store.state.volume) || 0));
    const percent = Math.round(level * 100);
    els.volume.value = String(percent);
    els.volume.style.setProperty("--range-progress", percent + "%");
    // 3.22.3: заливка ползунка идёт по ходу бегунка (у краёв он смещён на
    // половину своего диаметра), поэтому шкала — безразмерная доля, а
    // смещение считает CSS. Иначе у 0% заливка короче бегунка, у 100% —
    // длиннее: казалось, будто громкость меняется несимметрично.
    els.volume.style.setProperty("--range-share", String(level));
    els.volumeValue.textContent = formatPercent(store.state.volume);
    if (wheelHint) wheelHint.textContent = formatPercent(store.state.volume);
  }

  /* ------------------------------------------------------------------------ */
  /* Громкость колесом мыши (№10): паттерн js/ui/player.js, адаптированный    */
  /* под плеер «Пульта». Шаг ±5%, мелкие дельты копятся, preventDefault —     */
  /* прокрутка страницы не уводит блок громкости, подсказка всплывает над     */
  /* блоком и гаснет сама.                                                    */
  /* ------------------------------------------------------------------------ */

  /** Нормализует deltaY колеса в пиксели: pixels · lines ×16 · pages ×400. */
  function normalizeWheelDelta(event) {
    const delta = Number(event.deltaY);
    if (!Number.isFinite(delta) || delta === 0) return 0;

    if (event.deltaMode === 1) return delta * WHEEL_LINE_PX;
    if (event.deltaMode === 2) return (delta > 0 ? 1 : -1) * WHEEL_PAGE_PX;
    return delta;
  }

  /** Подсказка «N%» над блоком громкости — создаётся лениво, живёт в .pult-player__volume. */
  function ensureWheelHint() {
    if (wheelHint && wheelHint.parentNode === els.volumeBox) return wheelHint;

    wheelHint = dom.el("span", {
      class: "pult-volume-hint",
      attrs: { "aria-hidden": "true" },
      text: formatPercent(ctx.store.state.volume),
    });
    els.volumeBox.appendChild(wheelHint);
    return wheelHint;
  }

  function hideWheelFeedback() {
    wheelHintTimer = null;
    wheelAccumulator = 0; // жест закончился — не копим дельту между прокрутками
    if (els && els.volumeBox) els.volumeBox.classList.remove("is-wheeling");
    if (wheelHint) wheelHint.classList.remove("is-visible");
  }

  function showWheelFeedback() {
    if (!els || !els.volumeBox) return;

    const hint = ensureWheelHint();
    hint.textContent = formatPercent(ctx.store.state.volume);
    hint.classList.add("is-visible");
    els.volumeBox.classList.add("is-wheeling");

    if (wheelHintTimer) global.clearTimeout(wheelHintTimer);
    wheelHintTimer = global.setTimeout(hideWheelFeedback, WHEEL_HINT_MS);
  }

  /** Колесо над блоком громкости «Пульта»: 5% за деление. */
  function onVolumeWheel(event) {
    if (!els || !els.volumeBox) return;

    const delta = normalizeWheelDelta(event);
    if (!delta) return;
    if (event.ctrlKey) return; // Ctrl+колесо — масштаб браузера

    // Курсор над блоком громкости — прокрутку забираем себе.
    event.preventDefault();

    wheelAccumulator = ctx.utils.clamp(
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

    const next = ctx.utils.clamp(ctx.store.state.volume - sign * WHEEL_STEP, 0, 1);
    if (next === ctx.store.state.volume) return;

    if (ctx.store.state.muted) {
      ctx.store.toggleMute();
      if (MR.toast) MR.toast.success("Звук включён", { timeout: 1800 });
    }
    ctx.store.setVolume(next);
  }

  function renderRecord() {
    const recording = Boolean(MR.recorder && typeof MR.recorder.isRecording === "function" && MR.recorder.isRecording());
    els.record.classList.toggle("is-recording", recording);
    els.record.setAttribute("aria-pressed", String(recording));
    els.record.setAttribute("aria-label", recording ? "Остановить запись эфира" : "Записать эфир");
    els.record.title = recording
      ? "Остановить запись и сохранить в архив (R)"
      : "Записать эфир (R) — личная копия";
    els.rec.hidden = !recording;

    // B10: в строке состояния видно идущее время записи. Источник истины —
    // recorder.elapsedMs(); тикает уже существующий 1-секундный интервал
    // плеера (renderClock/renderSleep/renderRecord), отдельного таймера нет.
    if (els.recTime) {
      const elapsed = recording && MR.recorder && typeof MR.recorder.elapsedMs === "function"
        ? MR.recorder.elapsedMs()
        : 0;
      els.recTime.textContent = formatElapsed(elapsed);
    }
  }

  function renderNetwork() {
    const state = readNetworkState();
    els.net.textContent = NETWORK_LABELS[state] || NETWORK_LABELS.checking;
    els.netDot.dataset.state = state;
    els.netDot.title = els.net.textContent;
  }

  function renderStatus() {
    const store = ctx.store;
    const state = store.state;
    const playback = state.playback || {};
    const labels = (MR.config && MR.config.playbackLabels) || {};
    const playbackLabel = labels[playback.status] || "Готов к запуску";

    els.playbackStatus.textContent = playbackLabel;
    els.playbackStatus.dataset.state = playback.status || "idle";

    let bitrate = playback.bitrate || 0;
    if (!bitrate && typeof store.getCurrentStation === "function") {
      const station = store.getCurrentStation();
      if (station && typeof store.getStationBitrate === "function") {
        bitrate = store.getStationBitrate(station);
      }
    }
    els.bitrate.textContent = "Битрейт: " + (bitrate ? bitrate + " kbps" : "—");
    els.count.textContent = state.stations.length + " " +
      ctx.utils.pluralRu(state.stations.length, "station");
  }

  function renderClock() {
    els.clock.textContent = formatClock(new Date());
  }

  function renderSleep() {
    if (!els.sleep) return;
    const sleep = MR.sleepTimer;
    if (!sleep || typeof sleep.remainingMs !== "number" || sleep.remainingMs <= 0) {
      els.sleep.hidden = true;
      els.sleep.textContent = "";
      return;
    }

    if (sleep.isFading) {
      els.sleep.textContent = "Затухание…";
    } else {
      els.sleep.textContent = "Сон " + formatRemaining(sleep.remainingMs);
    }
    els.sleep.hidden = false;
  }

  /* ------------------------------------------------------------------------ */
  /* Индикатор проверки станций (№1): компактная строка в #pult-status.       */
  /* Fixed-полоса в «Пульте» больше не показывается (ui/header.js её гейтит), */
  /* прогресс живёт здесь: точка-спиннер + «Проверка X/Y» по health:progress, */
  /* после финиша — итог пару секунд, затем скрытие.                          */
  /* ------------------------------------------------------------------------ */

  let checkFinishShown = null;

  function clearCheckHideTimer() {
    if (checkHideTimer !== null) {
      global.clearTimeout(checkHideTimer);
      checkHideTimer = null;
    }
  }

  function hideCheck() {
    if (!els || !els.check) return;
    clearCheckHideTimer();
    els.check.hidden = true;
    els.check.classList.remove("is-done");
    els.check.dataset.state = "idle";
    checkFinishShown = null;
  }

  function renderCheck(progress) {
    if (!els || !els.check || !els.checkText) return;
    // Событие может прийти без payload — читаем стор (контракт §5.4).
    const data = progress || ctx.store.state.healthProgress || {};

    if (data.running) {
      clearCheckHideTimer();
      checkFinishShown = null;
      els.check.hidden = false;
      els.check.classList.remove("is-done");
      els.check.dataset.state = "running";
      const stationsDone = data.stationsDone || 0;
      const stationsTotal = data.stationsTotal || 0;
      els.checkText.textContent = "Проверка " + stationsDone + "/" + stationsTotal;
      els.check.title = "Идёт проверка станций: " + stationsDone + " из " + stationsTotal;
      return;
    }

    // Не было прогона — индикатор скрыт.
    if (!data.finishedAt) {
      hideCheck();
      els.checkText.textContent = "";
      els.check.title = "";
      return;
    }

    // Финиш: показываем итог и через пару секунд скрываем. Поздние render()
    // (playback/network/…) этот итог не воскрешают: момент уже показан
    // (checkFinishShown) или пропущен (индикатор скрыт).
    if (els.check.hidden || checkFinishShown === data.finishedAt) return;
    checkFinishShown = data.finishedAt;

    els.check.hidden = false;
    els.check.classList.add("is-done");
    els.check.dataset.state = "done";
    const total = data.stationsTotal || 0;
    const stationsWord = ctx.utils.pluralRu(total, "station");
    els.checkText.textContent = "Проверено " + total + " " + stationsWord;
    const summary = typeof ctx.store.getHealthSummary === "function"
      ? ctx.store.getHealthSummary()
      : null;
    const online = summary ? summary.online : 0;
    els.check.title = "Проверено " + total + " " + stationsWord + " · " + online + " онлайн";

    clearCheckHideTimer();
    checkHideTimer = global.setTimeout(function () {
      checkHideTimer = null;
      if (ctx && ctx.store.state.healthProgress.running) return;
      if (!els || !els.check) return;
      els.check.hidden = true;
      els.check.classList.remove("is-done");
      els.check.dataset.state = "idle";
    }, 2000);
  }

  function render() {
    if (!ctx || !els) return;
    renderNowPlaying();
    renderTransport();
    renderVolume();
    renderRecord();
    renderNetwork();
    renderStatus();
    renderClock();
    renderSleep();
    renderCheck();
    syncWaveMode();
    refreshWaveColors();
  }

  /* ------------------------------------------------------------------------ */
  /* Полоса потока (canvas)                                                     */
  /* ------------------------------------------------------------------------ */

  function createPointSet(count) {
    const points = new Array(count);
    for (let i = 0; i < count; i += 1) points[i] = { x: 0, y: 0 };
    return points;
  }

  /**
   * Пул частиц «искр» (№6): все объекты создаются заранее и
   * переиспользуются; спавн — перезапись «мертвой» ячейки, смерть —
   * свап с хвостом. Никаких аллокаций в кадре (§9).
   */
  function createParticlePool(count) {
    const pool = new Array(count);
    for (let i = 0; i < count; i += 1) {
      pool[i] = { x: 0, y: 0, vx: 0, vy: 0, life: 0, decay: 1, dash: 0 };
    }
    return pool;
  }

  function resetParticlePool() {
    if (particleCount === 0 && particles.length === PARTICLE_POOL) return;
    particles = createParticlePool(PARTICLE_POOL);
    particleCount = 0;
    lastParticleFrameAt = 0;
    particleBurstCooldown = 0;
  }

  /**
   * Полный сброс буферов: пересоздаём опорные точки, гасим частицы и
   * кеш градиентов «Сияния», обнуляем состояние дополнительных режимов.
   * Вызывается при init, реальном resize и смене режима.
   */
  function resetWaveState() {
    waveLevels = new Float32Array(WAVE_POINTS);
    waveTargets = new Float32Array(WAVE_POINTS);
    waveTop = createPointSet(WAVE_POINTS);
    waveBottom = createPointSet(WAVE_POINTS);
    waveBottomReversed = createPointSet(WAVE_POINTS);
    ribbonSets = [];
    for (let layer = 0; layer < RIBBON_LAYERS; layer += 1) {
      ribbonSets.push(createPointSet(WAVE_POINTS));
    }
    resetParticlePool();
    // Дополнительные режимы: полосы и туннель.
    spectrumBarLevels = new Float32Array(SPECTRUM_BARS / 2);
    tunnelCamera = 0;
    tunnelSpeed = 0;
    tunnelLastAt = 0;
    // «Сияние» (№7): пятна вуали раскладываем по слоям равномерно.
    mistDrift = new Float32Array(MIST_LAYERS);
    mistSpotX = new Float32Array(MIST_LAYERS * MIST_SPOTS);
    for (let layer = 0; layer < MIST_LAYERS; layer += 1) {
      for (let spot = 0; spot < MIST_SPOTS; spot += 1) {
        mistSpotX[layer * MIST_SPOTS + spot] = (spot + 0.5) / MIST_SPOTS;
      }
    }
    mistLastAt = 0;
    mistLevels = new Float32Array(MIST_LAYERS);
    mistPulse = 0;
    // Кеш привязан к размеру полосы и тону акцента — после сброса он
    // непригоден: записи создаются заново в первом кадре нового режима.
    if (mistGradCache) mistGradCache.clear();
  }

  /**
   * Читает ui.pult.waveMode из стора (валидация уже в normalizePultPrefs);
   * при смене сбрасывает внутренние буферы и перерисовывает полосу.
   */
  function syncWaveMode() {
    let next = "wave";
    if (ctx && ctx.store && ctx.store.state.ui.pult) {
      next = ctx.store.state.ui.pult.waveMode || "wave";
    }
    if (next === waveMode) return;
    waveMode = next;
    resetWaveState();
    if (canvas) drawWave(lastAnalysis);
  }

  function measureWave(force) {
    syncWaveSurface();
    if (!canvas) return false;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    const dpr = Math.min(global.devicePixelRatio || 1, 2);
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (!force && measured && width === waveWidth && height === waveHeight && dpr === waveDpr) {
      return false;
    }

    measured = true;
    waveWidth = width;
    waveHeight = height;
    waveDpr = dpr;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    // Буферы кадра и кеш градиентов «Сияния» привязаны к геометрии полосы —
    // resetWaveState пересоздаёт их и чистит кеш (в кадре — только чтение).
    resetWaveState();
    if (!c2d) return true;
    c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    // B20: маска краевого затухания «Сияния» привязана к ширине полосы —
    // пересобираем здесь, вне кадра (в rAF читается только кеш).
    buildMistFadeMask();

    const style = global.getComputedStyle(canvas);
    waveColor = style.color || "";
    waveBorder = style.getPropertyValue("--pult-line") || "rgba(255,255,255,0.08)";
    // Тон пятен «Сияния» следует за акцентом; кеш градиентов привязан к
    // цвету ключом — при смене тона записи просто не находятся и
    // пересоздаются, а старые вытесняются лимитом кеша.
    parseMistColor(waveColor);
    return true;
  }

  function drawBaseline() {
    if (!c2d) return;
    c2d.save();
    c2d.globalAlpha = 0.9;
    c2d.strokeStyle = waveBorder;
    c2d.lineWidth = 1;
    c2d.beginPath();
    c2d.moveTo(0, Math.round(waveHeight / 2) + 0.5);
    c2d.lineTo(waveWidth, Math.round(waveHeight / 2) + 0.5);
    c2d.stroke();
    c2d.restore();
  }

  function smoothStep(t) {
    return t * t * (3 - 2 * t);
  }

  /** Плавная выборка спектра: косинусная интерполяция соседних бинов (mini.js). */
  function sampleSpectrum(spectrum, t) {
    if (!spectrum || !spectrum.length) return 0;
    const pos = ctx.utils.clamp(t, 0, 1) * (spectrum.length - 1);
    const index = Math.floor(pos);
    const fraction = pos - index;
    const a = spectrum[index] || 0;
    const b = spectrum[Math.min(index + 1, spectrum.length - 1)] || 0;
    return a + (b - a) * smoothStep(fraction);
  }

  /** Целевые уровни точек: края сходятся к нулю, низы получают больше места. */
  function targetLevels(spectrum) {
    for (let i = 0; i < WAVE_POINTS; i += 1) {
      const t = i / (WAVE_POINTS - 1);
      const taper = Math.pow(Math.sin(Math.PI * t), 0.45);
      const frequency = Math.pow(t, WAVE_FREQUENCY_CURVE);
      const value = Math.pow(ctx.utils.clamp(sampleSpectrum(spectrum, frequency), 0, 1), 0.86);
      waveTargets[i] = value * taper;
    }
    return waveTargets;
  }

  /** Экспоненциальное сглаживание: быстрый подъём (ATTACK), мягкий спад. */
  function blendLevels(targets) {
    for (let i = 0; i < WAVE_POINTS; i += 1) {
      const target = targets[i];
      const previous = waveLevels[i];
      const k = target > previous ? WAVE_ATTACK : WAVE_RELEASE;
      waveLevels[i] = previous + (target - previous) * k;
    }
  }

  /** Сглаженная кривая Catmull-Rom, добавляемая к текущему пути (mini.js). */
  function appendSmooth(points) {
    const last = points.length - 1;
    for (let i = 0; i < last; i += 1) {
      const p0 = points[i - 1] || points[i];
      const p1 = points[i];
      const p2 = points[i + 1];
      const p3 = points[i + 2] || p2;

      c2d.bezierCurveTo(
        p1.x + (p2.x - p0.x) / 6,
        p1.y + (p2.y - p1.y) / 6,
        p2.x - (p3.x - p1.x) / 6,
        p2.y - (p3.y - p1.y) / 6,
        p2.x,
        p2.y
      );
    }
  }

  /* ------------------------------ Режим «wave» ---------------------------- */

  function renderWaveShape(opacity) {
    const middle = waveHeight / 2;
    const amplitudeMax = waveHeight * 0.4;

    for (let i = 0; i < WAVE_POINTS; i += 1) {
      const x = (i / (WAVE_POINTS - 1)) * waveWidth;
      const amplitude = Math.max(0.5, waveLevels[i] * amplitudeMax);
      const top = waveTop[i];
      const bottom = waveBottom[i];
      top.x = x;
      top.y = middle - amplitude;
      bottom.x = x;
      bottom.y = middle + amplitude;
    }

    // Зеркальная «лента»: нижний гребень обходим в обратном порядке через
    // заранее созданный массив-отражение (без slice().reverse()).
    for (let i = 0; i < WAVE_POINTS; i += 1) {
      waveBottomReversed[i] = waveBottom[WAVE_POINTS - 1 - i];
    }

    // Мягкая заливка под волной даёт «полосу потока» без лишних панелей.
    c2d.save();
    c2d.globalAlpha = opacity * 0.16;
    c2d.fillStyle = waveColor;
    c2d.beginPath();
    c2d.moveTo(waveTop[0].x, waveTop[0].y);
    appendSmooth(waveTop);
    c2d.lineTo(waveWidth, middle);
    c2d.lineTo(waveBottomReversed[0].x, waveBottomReversed[0].y);
    appendSmooth(waveBottomReversed);
    c2d.lineTo(0, middle);
    c2d.closePath();
    c2d.fill();

    // Гребень волны акцентом.
    c2d.globalAlpha = opacity;
    c2d.strokeStyle = waveColor;
    c2d.lineWidth = 1.25;
    c2d.lineJoin = "round";
    c2d.lineCap = "round";
    c2d.beginPath();
    c2d.moveTo(waveTop[0].x, waveTop[0].y);
    appendSmooth(waveTop);
    c2d.stroke();
    c2d.restore();
  }

  function drawWaveMode(analysis) {
    const spectrum = analysis && analysis.spectrum;
    if (spectrum && spectrum.length) {
      blendLevels(targetLevels(spectrum));
    } else {
      // В тишине — лёгкая «дыхательная» волна, а не пустая панель.
      for (let i = 0; i < WAVE_POINTS; i += 1) {
        const t = i / (WAVE_POINTS - 1);
        const ripple = 0.05 + 0.03 * Math.sin(t * Math.PI * 3.1);
        waveLevels[i] = ripple * Math.pow(Math.sin(Math.PI * t), 0.45);
      }
    }
    renderWaveShape(1);
  }

  /* ----------------------------- Режим «ribbon» --------------------------- */

  function drawRibbonMode(analysis) {
    const spectrum = analysis && analysis.spectrum && analysis.active ? analysis.spectrum : null;
    const now = global.performance.now();
    const level = spectrum ? ctx.utils.clamp(analysis.level, 0, 1) : 0;
    const bass = spectrum ? ctx.utils.clamp(analysis.bass, 0, 1) : 0;

    // 2–3 тонкие световые ленты: центр и симметричные края.
    const base = waveHeight / 2;
    const offsets = [-waveHeight * 0.2, 0, waveHeight * 0.2];

    c2d.save();
    // Аддитивное свечение одним акцентным цветом (без цветных градиентов).
    c2d.globalCompositeOperation = "lighter";
    c2d.lineCap = "round";

    for (let layer = 0; layer < RIBBON_LAYERS; layer += 1) {
      const points = ribbonSets[layer];
      const amplitude = waveHeight * (0.26 - layer * 0.05);
      const phase = now * (0.0006 + layer * 0.0003) + layer * 1.7;
      const offset = offsets[layer];

      for (let i = 0; i < WAVE_POINTS; i += 1) {
        const t = i / (WAVE_POINTS - 1);
        const value = spectrum
          ? Math.pow(ctx.utils.clamp(sampleSpectrum(spectrum, Math.pow(t, 1.15 + layer * 0.2)), 0, 1), 0.9)
          : 0.05 + 0.04 * Math.sin(t * 8.5 + layer * 1.7);
        const taper = Math.pow(Math.sin(Math.PI * t), 0.32);
        const drift = Math.sin(t * Math.PI * 2 + phase) * waveHeight * 0.03;
        const point = points[i];
        point.x = t * waveWidth;
        point.y = base + offset - value * amplitude * taper + drift;
      }

      c2d.beginPath();
      c2d.moveTo(points[0].x, points[0].y);
      appendSmooth(points);
      // Тоньше и строже карточных: линии 0.8–1.4, свечение через alpha.
      c2d.globalAlpha = ctx.utils.clamp(0.2 + level * 0.34 - layer * 0.04, 0.12, 0.6);
      c2d.strokeStyle = waveColor;
      c2d.lineWidth = 0.8 + layer * 0.2 + bass * 0.4;
      c2d.stroke();
    }

    c2d.restore();
    drawBaseline();
  }

  /* ---------------------------- Режим «sparkle» --------------------------- */
  /*
   * №6: «Искры» без свечения. Прежний градиент-ореол «основания» выдавал
   * прямоугольные границы виджета — теперь полоса рисуется чистыми
   * акцентными линиями/точками (плоский минимализм «Пульта»): ни теней
   * (shadow), ни размытых градиентов, ни additive-режима lighter.
   *
   * Частицы «под музыку»: пул фиксированной длины (PARTICLE_POOL объектов,
   * созданных в resetWaveState — вне кадра, §9). Спавн на битах и пиках
   * уровня (analysis.beat/level/bass), лёгкий подъём/дрейф с гравитацией,
   * затухание по времени жизни. Тихий эфир — деликатное мерцание уже
   * существующих частиц, без спавна.
   */

  /** Рождает частицу в свободной ячейке пула (перезапись, без new). */
  function spawnParticle(energy, isBeat) {
    if (particleCount >= PARTICLE_POOL) return;
    const p = particles[particleCount];
    particleCount += 1;
    p.x = 0.06 + Math.random() * 0.88;
    p.y = 0.92 + Math.random() * 0.06;
    // Дрейф по X и лёгкий подъём: бит подбрасывает сильнее.
    p.vx = (Math.random() - 0.5) * 0.03;
    p.vy = -(0.05 + Math.random() * 0.1) * (0.6 + energy) * (isBeat ? 1.8 : 1);
    p.life = 1;
    p.decay = 0.7 + Math.random() * 0.9;
    // Чёрточка длиннее у битовых частиц: «искра» читается как штрих.
    p.dash = isBeat ? 2.6 + Math.random() * 2.4 : 1 + Math.random() * 1.4;
  }

  /**
   * Обновление частиц: спавн на битах/пиках уровня, физика подъёма/дрейфа
   * и гашение по жизни. Мёртвая частица уходит в хвост пула свапом —
   * массив никогда не растёт и не splice-ится.
   */
  function stepParticles(dt, level, bass, beat) {
    // Спавн: постоянный «фон» от громкости + всплеск на бите.
    const baseRate = 6 + level * 26 + bass * 12;
    let spawnCount = Math.min(3, Math.round(baseRate * dt));
    if (beat && particleBurstCooldown <= 0) {
      const burst = Math.max(2, Math.round((2 + level * 6) * (0.5 + PARTICLE_BEAT_SHARE)));
      spawnCount = Math.min(PARTICLE_POOL - particleCount, spawnCount + burst);
      particleBurstCooldown = 0.16;
    }
    if (particleBurstCooldown > 0) particleBurstCooldown -= dt;

    for (let i = 0; i < spawnCount; i += 1) {
      spawnParticle(level, Boolean(beat));
    }

    let i = 0;
    while (i < particleCount) {
      const p = particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      // Лёгкая гравитация гасит подъём — искра всплывает и оседает.
      p.vy += 0.09 * dt;
      p.life -= p.decay * dt;

      if (p.life <= 0 || p.y < -0.05 || p.x < -0.05 || p.x > 1.05) {
        // Свап с последней живой: пул остаётся компактным, без splice.
        particleCount -= 1;
        const tail = particles[particleCount];
        particles[particleCount] = p;
        particles[i] = tail;
        continue; // На позиции i теперь другая частица — проверим её же.
      }
      i += 1;
    }
  }

  /**
   * Рисование частиц: маленькие точки и чёрточки акцентным цветом без
   * ореолов. Каждый штрих — короткая линия по вектору движения, точка —
   * rect 2×2 (круги с arc радиусом тоже допустимы, но прямой штрих дешевле
   * и визуально строже). globalAlpha растёт к рождению и гаснет по жизни.
   */
  function drawParticles(twinkle) {
    c2d.save();
    c2d.strokeStyle = waveColor;
    c2d.fillStyle = waveColor;
    c2d.lineCap = "round";
    c2d.lineWidth = 1.2;

    for (let i = 0; i < particleCount; i += 1) {
      const p = particles[i];
      const x = p.x * waveWidth;
      const y = p.y * waveHeight;
      const life = Math.max(0, p.life);
      // Тихий эфир — деликатное мерцание существующих частиц.
      const flicker = twinkle
        ? 0.5 + 0.5 * Math.sin(performance.now() * 0.004 + i * 1.7)
        : 1;
      c2d.globalAlpha = life * 0.8 * flicker;

      // Чёрточка по направлению движения.
      const dx = p.vx * waveWidth * 0.6;
      const dy = p.vy * waveHeight * 0.6;
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      const scale = p.dash / len;
      c2d.beginPath();
      c2d.moveTo(x, y);
      c2d.lineTo(x - dx * scale, y - dy * scale);
      c2d.stroke();

      // Точка-«искра» на конце.
      c2d.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
    }

    c2d.restore();
  }

  /**
   * Основание без свечения: тонкая акцентная линия по низу полосы с
   * плотностью точек по громкости (спектральная «гребёнка»), плюс
   * hairline-разделитель. Никаких градиентов/заливок — границы виджета
   * не подсвечиваются.
   */
  function drawSparkleFloorLine(level, spectrum) {
    const baseY = waveHeight - 2;
    c2d.save();
    c2d.strokeStyle = waveColor;
    c2d.globalAlpha = 0.22 + level * 0.4;
    c2d.lineWidth = 1;
    c2d.beginPath();
    c2d.moveTo(0, baseY + 0.5);
    c2d.lineTo(waveWidth, baseY + 0.5);
    c2d.stroke();

    // «Гребёнка» из тонких вертикальных штрихов по спектру — живой пульс
    // основания, но плоские линии, не заливка.
    if (spectrum) {
      c2d.lineWidth = 1;
      const slots = 24;
      const slot = waveWidth / slots;
      for (let i = 0; i < slots; i += 1) {
        const t = i / (slots - 1);
        const value = sampleSpectrum(spectrum, Math.pow(t, 1.4));
        const height = 2 + value * waveHeight * 0.22;
        c2d.globalAlpha = 0.12 + value * 0.3;
        c2d.beginPath();
        c2d.moveTo((i + 0.5) * slot, baseY - height);
        c2d.lineTo((i + 0.5) * slot, baseY);
        c2d.stroke();
      }
    }
    c2d.restore();
  }

  function drawSparkleMode(analysis) {
    const active = Boolean(analysis && analysis.active);
    const level = active ? ctx.utils.clamp(analysis.level, 0, 1) : 0;
    const bass = active ? ctx.utils.clamp(analysis.bass, 0, 1) : 0;
    const beat = active && Boolean(analysis.beat);
    const spectrum = active && analysis.spectrum ? analysis.spectrum : null;

    const nowMs = global.performance.now();
    let dt = lastParticleFrameAt ? (nowMs - lastParticleFrameAt) / 1000 : 0.016;
    lastParticleFrameAt = nowMs;
    dt = Math.min(dt, 0.06);

    drawSparkleFloorLine(level, spectrum);
    // Тихий эфир: физика продолжается (оседание/мерцание), спавна нет.
    if (active) {
      stepParticles(dt, level, bass, beat);
    } else {
      stepParticles(dt, 0, 0, false);
      // В полной тишине пул быстро пустеет — деликатная idle-искра внизу.
      if (particleCount === 0) drawIdleSparkleDots();
    }
    drawParticles(!active);
  }

  /**
   * Idle-мерцание: 14 статичных точек вдоль основания, лёгкая волна
   * яркости — полоса не выглядит мёртвой, при этом ничего не спавнит.
   */
  function drawIdleSparkleDots() {
    const baseY = waveHeight - 4;
    c2d.save();
    c2d.fillStyle = waveColor;
    const count = 14;
    const step = waveWidth / (count + 1);
    for (let i = 0; i < count; i += 1) {
      const x = (i + 1) * step;
      const y = baseY - Math.sin(i * 0.7) * 2;
      c2d.globalAlpha = 0.1 + 0.18 * Math.abs(Math.sin(performance.now() * 0.0016 + i * 1.3));
      c2d.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
    }
    c2d.restore();
  }

  /* ======================================================================== */
  /* Дополнительные режимы «Пульта» (B13+): большие визуализации,             */
  /* переосмысленные для горизонтальной полосы. Новый минималистичный стиль:  */
  /* один акцентный waveColor, аддитивное свечение (lighter), тонкие линии,   */
  /* кешированные градиенты по квантованным уровням, буферы вне кадра.       */
  /* ======================================================================== */

  /**
   * Общие данные кадра для дополнительных режимов. Один объект на модуль:
   * поля перезаписываются, а не создаются заново — литералов в кадре нет
   * (§9, правило нулевых аллокаций rAF).
   */
  const analysisFrame = {
    active: false,
    level: 0,
    bass: 0,
    mid: 0,
    treble: 0,
    beat: false,
    spectrum: null,
  };

  /** Заполняет покадровый срез: уровень/полосы/бит/спектр (без new). */
  function readAnalysis(analysis) {
    const active = Boolean(analysis && analysis.active);
    analysisFrame.active = active;
    analysisFrame.level = active ? ctx.utils.clamp(analysis.level, 0, 1) : 0;
    analysisFrame.bass = active ? ctx.utils.clamp(analysis.bass, 0, 1) : 0;
    analysisFrame.mid = active ? ctx.utils.clamp(analysis.mid, 0, 1) : 0;
    analysisFrame.treble = active ? ctx.utils.clamp(analysis.treble, 0, 1) : 0;
    analysisFrame.beat = active && Boolean(analysis.beat);
    analysisFrame.spectrum = active && analysis.spectrum ? analysis.spectrum : null;
    return analysisFrame;
  }

  /* ---------------------------- Режим «spectrum» -------------------------- */
  /* Круговой спектр в виде вертикальных полос из центра полосы:             */
  /* 48 зеркальных полос, тонкие линии, свечение аддитивным акцентом.        */

  function drawSpectrumMode(analysis) {
    const data = readAnalysis(analysis);
    const middle = waveHeight / 2;
    const halfBars = SPECTRUM_BARS / 2;
    const slot = waveWidth / SPECTRUM_BARS;
    const maxLen = waveHeight * 0.46;

    // Полосы сглаживаем теми же ATTACK/RELEASE, что волну: набор уровней
    // живёт в spectrumBarLevels (буфер вне кадра).
    const target = spectrumBarLevels;
    for (let i = 0; i < halfBars; i += 1) {
      const t = i / (halfBars - 1);
      const value = data.spectrum
        ? Math.pow(ctx.utils.clamp(sampleSpectrum(data.spectrum, Math.pow(t, 1.3)), 0, 1), 0.9)
        : 0.06 + 0.04 * Math.sin(i * 0.9 + global.performance.now() * 0.0009);
      const taper = Math.pow(Math.sin(Math.PI * t), 0.2);
      target[i] = value * taper;
    }
    for (let i = 0; i < halfBars; i += 1) {
      const k = target[i] > spectrumBarLevels[i] ? WAVE_ATTACK : WAVE_RELEASE;
      spectrumBarLevels[i] += (target[i] - spectrumBarLevels[i]) * k;
    }

    c2d.save();
    c2d.globalCompositeOperation = "lighter";
    c2d.lineCap = "round";
    c2d.strokeStyle = waveColor;

    // Зеркальные полосы: частота слева, отражение справа (центр — база).
    for (let i = 0; i < halfBars; i += 1) {
      const value = spectrumBarLevels[i];
      const len = Math.max(1.2, value * maxLen * (0.5 + data.level * 0.5));
      const x = (i + 0.5) * slot;
      c2d.globalAlpha = ctx.utils.clamp(0.14 + value * 0.6, 0.08, 0.75);
      c2d.lineWidth = 1.6;
      c2d.beginPath();
      c2d.moveTo(x, middle - len);
      c2d.lineTo(x, middle + len);
      c2d.stroke();

      const xMirror = waveWidth - (i + 0.5) * slot;
      c2d.beginPath();
      c2d.moveTo(xMirror, middle - len);
      c2d.lineTo(xMirror, middle + len);
      c2d.stroke();
    }

    c2d.restore();
    drawBaseline();
  }

  /* ----------------------------- Режим «aurora» --------------------------- */
  /* №7 — «дышащий туман»: три горизонтальные вуали мягких пятен, которые  */
  /* плывут вдоль полосы с разной скоростью и направлением. Каждая вуаль —  */
  /* MIST_SPOTS пятен в Float32Array-буфере (базовые X задаются в            */
  /* resetWaveState, дрейф слоя — отдельная фаза). Бас качает нижнюю вуаль, */
  /* середина и высокие питают среднюю (×0.8) и верхнюю (×0.65); бит даёт    */
  /* упругий импульс плотности (взлёт + экспоненциальное затухание), а в     */
  /* тишине работает «дыхание» 0.1 + 0.05·sin(t) — полоса не гаснет.         */
  /* Пятна — радиальные градиенты кеша mistGradCache по квантованной альфе   */
  /* (24 ступени, ключ «цвет·шаг», лимит 200 записей) и рисуются в           */
  /* единичных координатах 0..1 через save/translate/scale/restore (§9).     */
  /* Тон — акцент Пульта (waveColor → rgb в measureWave, вне кадра).         */
  /* Свечение аддитивное («lighter»), края пятен прозрачные — кромок виджета */
  /* не видно; размытых теней и линейных заливок нет.                       */
  /* B20: поверх вуалей — единая маска краевого затухания (destination-out  */
  /* по кешированному линейному градиенту): свет у левого/правого края       */
  /* плавно сходит на нет за MIST_EDGE_FADE ширины, без «обрыва» на кромке. */

  /** Мягкое пятно с прозрачными краями: единичный градиент 0..1 из кеша. */
  function mistGradient(alphaStep) {
    // Числовой ключ «цвет + шаг альфы»: без строк в кадре.
    const key = mistColorKey * (MIST_ALPHA_STEPS + 1) + alphaStep;
    let gradient = mistGradCache.get(key);
    if (!gradient) {
      // Альфа с полом: даже первый шаг читается как лёгкая дымка, а не ноль.
      const alpha = 0.08 + (alphaStep / MIST_ALPHA_STEPS) * 0.42;
      gradient = c2d.createRadialGradient(0.5, 0.5, 0, 0.5, 0.5, 0.5);
      gradient.addColorStop(0, "rgba(" + mistRed + "," + mistGreen + "," + mistBlue + "," + alpha.toFixed(3) + ")");
      gradient.addColorStop(1, "rgba(" + mistRed + "," + mistGreen + "," + mistBlue + ",0)");
      if (mistGradCache.size > MIST_CACHE_LIMIT) mistGradCache.clear();
      mistGradCache.set(key, gradient);
    }
    return gradient;
  }

  /**
   * Одно пятно тумана: градиент единичный (0..1), позиция/размер — через
   * translate/scale, центр пятна в точке (x, y). Без аллокаций в кадре.
   */
  function fillMistSpot(gradient, x, y, width, height, alpha) {
    c2d.save();
    c2d.globalAlpha = alpha;
    c2d.translate(x - width / 2, y - height / 2);
    c2d.scale(width, height);
    c2d.fillStyle = gradient;
    c2d.fillRect(0, 0, 1, 1);
    c2d.restore();
  }

  /**
   * B20: профиль краевого затухания по нормированной X (0..1).
   * Возвращает силу стирания: 1 — у самого края (полностью прозрачно),
   * 0 — в центральной зоне (не трогаем). Гладкий smoothstep от расстояния
   * до ближайшего края: без излома на границе fade-зоны. Чистая функция —
   * из неё собирается градиент-маска, её же проверяет регрессионный тест.
   */
  function mistEdgeMask(t) {
    if (!(t > 0) || !(t < 1)) return 1;
    const distance = Math.min(t, 1 - t);
    if (distance >= MIST_EDGE_FADE) return 0;
    const k = distance / MIST_EDGE_FADE;
    return 1 - k * k * (3 - 2 * k);
  }

  /**
   * B20: собирает кеш маски краевого затухания под текущую ширину полосы.
   * Вызывается из measureWave (resize/старт), т.е. вне кадра: в drawAuroraMode
   * только читается готовый градиент (§9, без createLinearGradient в rAF).
   */
  function buildMistFadeMask() {
    if (!c2d || !waveWidth) {
      mistFadeGrad = null;
      return;
    }
    // Fade-зона не уже 4 px — на узкой полосе маска не вырождается в ноль.
    const fade = Math.max(4, waveWidth * MIST_EDGE_FADE);
    const span = Math.min(0.5, fade / waveWidth);
    const gradient = c2d.createLinearGradient(0, 0, waveWidth, 0);
    for (let i = 0; i <= MIST_FADE_STEPS; i += 1) {
      const t = (i / MIST_FADE_STEPS) * span;
      const color = "rgba(0,0,0," + mistEdgeMask(t).toFixed(3) + ")";
      gradient.addColorStop(t, color);
    }
    for (let i = MIST_FADE_STEPS; i >= 0; i -= 1) {
      const t = 1 - (i / MIST_FADE_STEPS) * span;
      const color = "rgba(0,0,0," + mistEdgeMask(t).toFixed(3) + ")";
      gradient.addColorStop(t, color);
    }
    mistFadeGrad = gradient;
  }

  function drawAuroraMode(analysis) {
    const data = readAnalysis(analysis);
    const now = global.performance.now();
    let dt = mistLastAt ? (now - mistLastAt) / 1000 : 0.016;
    mistLastAt = now;
    dt = ctx.utils.clamp(dt, 0, MIST_DT_CAP);

    // Упругий импульс бита: мгновенный взлёт плотности и экспоненциальный
    // «выдох» (~0.4 с) — удар чувствуется, но не мигает.
    mistPulse *= Math.exp(-dt * MIST_PULSE_DECAY);
    if (data.beat) mistPulse = Math.min(1, mistPulse + 0.45 + data.bass * 0.35);

    // «Дыхание» — нижний порог плотности: полоса живёт и в паузе, и в
    // тишине без данных анализатора (period ≈ 10.5 с).
    const breathing = 0.1 + 0.05 * Math.sin(now * 0.0006);
    const k = data.active ? WAVE_ATTACK : 0.02;
    for (let layer = 0; layer < MIST_LAYERS; layer += 1) {
      const band = layer === 0 ? data.bass
        : layer === 1 ? data.mid * 0.8
          : data.treble * 0.65;
      const target = data.active
        ? Math.max(breathing, ctx.utils.clamp(band + data.level * 0.22, 0, 1))
        : breathing;
      mistLevels[layer] += (target - mistLevels[layer]) * k;
    }

    c2d.save();
    // Аддитивное свечение: полупрозрачные пятна складываются в туман.
    c2d.globalCompositeOperation = "lighter";

    for (let layer = 0; layer < MIST_LAYERS; layer += 1) {
      // Дрейф вдоль полосы: у каждой вуали своя скорость и направление,
      // уровень подхватывает скорость. Фаза завёрнута в 0..1, поэтому
      // базовые X пятен не пересчитываются.
      const speed = 0.05 - layer * 0.012;
      const direction = layer % 2 === 0 ? 1 : -1;
      mistDrift[layer] += dt * speed * direction * (0.55 + data.level * 0.9);
      mistDrift[layer] -= Math.floor(mistDrift[layer]);

      const density = ctx.utils.clamp(mistLevels[layer] + mistPulse * 0.22, 0, 1);
      // Вуали на своей высоте: бас ниже середины, высокие — выше.
      const baseY = waveHeight * (0.68 - layer * 0.19);
      const spotH = waveHeight * 0.56;
      const spotW = waveWidth * (0.32 - layer * 0.024);

      // Квантованная альфа: градиент берётся из кеша и пересоздаётся только
      // при смене шага (паттерн §9). Пол «дыхания» держит шаг ≥ 1.
      const alphaStep = ctx.utils.clamp(Math.round(density * MIST_ALPHA_STEPS), 1, MIST_ALPHA_STEPS);
      const gradient = mistGradient(alphaStep);
      const layerAlpha = ctx.utils.clamp(0.3 + density * 0.32, 0.3, 0.62);

      for (let spot = 0; spot < MIST_SPOTS; spot += 1) {
        const base = mistSpotX[layer * MIST_SPOTS + spot];
        let x = base + mistDrift[layer];
        x -= Math.floor(x);

        // Пятно тает у краёв полосы: прозрачные края не выдают ни
        // вертикальных, ни горизонтальных кромок виджета.
        const edgeFade = Math.pow(Math.sin(Math.PI * x), 0.65);
        // Медленное вертикальное «дыхание» вуали (period ≈ 15.7 с).
        const bob = Math.sin(now * 0.0004 + spot * 1.26 + layer * 2.1) * waveHeight * 0.05;
        const y = baseY + bob;
        const alpha = layerAlpha * edgeFade;

        // Пятно рисуется в единичных координатах (save/translate/scale/
        // restore, §9); к краям полосы его альфа сходит на нет, поэтому
        // дрейф не обрывается жёсткой кромкой canvas.
        fillMistSpot(gradient, x * waveWidth, y, spotW, spotH, alpha);
      }
    }

    // B20: маска краевого затухания. destination-out умножает альфу уже
    // сложенного тумана на (1 − маска), поэтому у кромок canvas свет гаснет
    // плавно и не «режется» вертикальной границей; центр не меняется.
    if (mistFadeGrad) {
      c2d.globalCompositeOperation = "destination-out";
      c2d.globalAlpha = 1;
      c2d.fillStyle = mistFadeGrad;
      c2d.fillRect(0, 0, waveWidth, waveHeight);
    }

    c2d.restore();
  }

  /* ----------------------------- Режим «tunnel» --------------------------- */
  /* Туннель: перспективные «кольца» (эллипсы), летящие к зрителю вдоль     */
  /* горизонтальной оси полосы; скорость зависит от громкости/темпа.        */

  function drawTunnelMode(analysis) {
    const data = readAnalysis(analysis);
    const now = global.performance.now();
    const dt = tunnelLastAt ? Math.min((now - tunnelLastAt) / 1000, 0.08) : 0.016;
    tunnelLastAt = now;

    // Скорость: тихо — дрейф, громко — полёт; сглаживание без рывков.
    const targetSpeed = data.active
      ? ctx.utils.clamp(0.35 + data.level * 0.9 + (data.beat ? 0.25 : 0), 0.3, 1.6)
      : 0.18;
    tunnelSpeed += (targetSpeed - tunnelSpeed) * Math.min(1, dt * 3.5);
    tunnelCamera += dt * tunnelSpeed;

    const cx = waveWidth / 2;
    const cy = waveHeight / 2;
    const spacing = 1 / TUNNEL_RINGS;
    const offset = tunnelCamera % spacing;

    c2d.save();
    c2d.globalCompositeOperation = "lighter";
    c2d.strokeStyle = waveColor;

    for (let order = 0; order < TUNNEL_RINGS; order += 1) {
      const depth = ((order * spacing - offset + 1) % 1);
      // Перспектива: ближние кольца крупнее (в логарифмической глубине).
      const perspective = Math.pow(1 - depth, 1.6);
      const rx = waveWidth * 0.55 * perspective + 2;
      const ry = waveHeight * 0.48 * perspective + 1;
      const alpha = ctx.utils.clamp(perspective * (0.1 + data.level * 0.3), 0.04, 0.45);
      const wobble = 1 + Math.sin(now * 0.0012 + order * 1.3) * 0.06;

      c2d.globalAlpha = alpha;
      c2d.lineWidth = 0.7 + perspective * 0.9;
      c2d.beginPath();
      c2d.ellipse(cx, cy, rx * wobble, ry * wobble, 0, 0, Math.PI * 2);
      c2d.stroke();
    }

    c2d.restore();
    drawBaseline();
  }

  /* --------------------------- Точка входа кадра -------------------------- */

  /**
   * 3.22.4: поверхность полосы. Пока открыт полноэкранный плеер «Пульта»,
   * тот же кадр рисуется в его более крупный виджет (дубль визуализатора
   * внизу оверлея); когда оверлей закрыт — снова нижняя полоса. Кадр один:
   * второго rAF/AudioContext нет, состояние модуля переключается на лету.
   */
  function waveSurface() {
    const fs = MR.pult && MR.pult.playerFullscreen;
    if (fs && typeof fs.isOpen === "function" && fs.isOpen() &&
        typeof fs.waveCanvas === "function") {
      const node = fs.waveCanvas();
      if (node) return node;
    }
    return bottomCanvas;
  }

  /** Переключить canvas/контекст, если активная поверхность сменилась. */
  function syncWaveSurface() {
    const next = waveSurface();
    if (!next || next === canvas) return false;
    canvas = next;
    c2d = typeof next.getContext === "function" ? next.getContext("2d") : null;
    // Геометрия/цвет другой поверхности: следующий кадр перемерит её.
    measured = false;
    observeWaveSurface();
    return true;
  }

  /**
   * 3.22.4: у поверхности оверлея свой ResizeObserver — ширина может
   * измениться после первой отрисовки (появление/исчезновение полосы
   * прокрутки), и без перезамера canvas остаётся растянутым.
   */
  function observeWaveSurface() {
    if (surfaceObserver) {
      surfaceObserver.disconnect();
      surfaceObserver = null;
    }
    if (!canvas || canvas === bottomCanvas) return;
    if (typeof global.ResizeObserver === "function") {
      surfaceObserver = new global.ResizeObserver(onWaveResize);
      surfaceObserver.observe(canvas);
    }
  }

  /**
   * Принудительно перемерить активную поверхность и перерисовать кадр —
   * вызывается при открытии/закрытии оверлея и resize, вне rAF.
   */
  function refreshWave() {
    syncWaveSurface();
    measured = false;
    measureWave(true);
    drawWave(lastAnalysis);
  }

  function drawWave(analysis) {
    syncWaveSurface();
    if (!canvas || !c2d) return;
    // Размер/цвет читаем не каждый кадр: при resize его сбрасывает
    // ResizeObserver, а при смене темы/акцента — refreshWaveColors().
    if (!measured) measureWave(true);
    if (!waveWidth || !waveHeight) return;

    lastAnalysis = analysis;
    c2d.clearRect(0, 0, waveWidth, waveHeight);

    if (waveMode === "ribbon") {
      drawRibbonMode(analysis);
      return;
    }

    if (waveMode === "sparkle") {
      drawSparkleMode(analysis);
      return;
    }

    if (waveMode === "spectrum") {
      drawSpectrumMode(analysis);
      return;
    }

    if (waveMode === "aurora") {
      drawAuroraMode(analysis);
      return;
    }

    if (waveMode === "tunnel") {
      drawTunnelMode(analysis);
      return;
    }

    drawBaseline();
    drawWaveMode(analysis);
  }

  function onWaveResize() {
    measureWave(true);
    drawWave(lastAnalysis);
  }

  /** Перечитать цвет акцента после смены темы/палитры. */
  function refreshWaveColors() {
    if (!canvas) return;
    const style = global.getComputedStyle(canvas);
    const nextColor = style.color || "";
    if (nextColor === waveColor && measured) return;
    measureWave(true);
    drawWave(lastAnalysis);
  }

  /* ------------------------------------------------------------------------ */
  /* Жизненный цикл                                                             */
  /* ------------------------------------------------------------------------ */

  function start() {
    render();
    measureWave(true);
    drawWave(lastAnalysis);
    if (tickTimer !== null) return;
    tickTimer = global.setInterval(function () {
      renderClock();
      renderSleep();
      renderRecord();
    }, 1000);
  }

  function stop() {
    if (tickTimer !== null) {
      global.clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  function init(context) {
    ctx = context;
    els = {
      station: dom.$("#pult-station", ctx.root),
      meta: dom.$("#pult-meta", ctx.root),
      track: dom.$("#pult-track", ctx.root),
      play: dom.$("#pult-play", ctx.root),
      playIcon: dom.$("#pult-play-icon", ctx.root),
      mute: dom.$("#pult-mute", ctx.root),
      muteIcon: dom.$("#pult-mute-icon", ctx.root),
      volume: dom.$("#pult-volume", ctx.root),
      volumeValue: dom.$("#pult-volume-value", ctx.root),
      volumeBox: dom.$(".pult-player__volume", ctx.root),
      record: dom.$("#pult-record", ctx.root),
      rec: dom.$("#pult-rec", ctx.root),
      recTime: dom.$("#pult-rec-time", ctx.root),
      net: dom.$("#pult-net", ctx.root),
      netDot: dom.$("#pult-net-dot", ctx.root),
      playbackStatus: dom.$("#pult-playback-status", ctx.root),
      bitrate: dom.$("#pult-bitrate", ctx.root),
      count: dom.$("#pult-count", ctx.root),
      clock: dom.$("#pult-clock", ctx.root),
      sleep: dom.$("#pult-sleep", ctx.root),
      info: dom.$("#pult-info", ctx.root),
      check: dom.$("#pult-check", ctx.root),
      checkText: dom.$("#pult-check-text", ctx.root),
    };

    // №1: прогресс проверки станций — компактный индикатор строки состояния.
    if (ctx.store && typeof ctx.store.on === "function") {
      checkOff = ctx.store.on("health:progress", renderCheck);
    }

    bottomCanvas = dom.$("#pult-wave", ctx.root);
    canvas = bottomCanvas;
    if (canvas && canvas.getContext) c2d = canvas.getContext("2d");

    if (els.volume) {
      els.volume.addEventListener("input", function () {
        ctx.store.setVolume(Number(els.volume.value) / 100);
      });
      els.volume.title = "Громкость: колесо мыши при наведении, клавиши = / + и −";
    }

    // №10: колесо мыши над блоком громкости меняет громкость ±5%.
    if (els.volumeBox) {
      els.volumeBox.addEventListener("wheel", onVolumeWheel, { passive: false });
    }

    if (els.info) {
      els.info.addEventListener("click", function () {
        ctx.actions.openPanel("info");
      });
    }

    if (canvas) {
      if (typeof global.ResizeObserver === "function") {
        resizeObserver = new global.ResizeObserver(onWaveResize);
        resizeObserver.observe(canvas);
      } else {
        resizeHandler = onWaveResize;
        global.addEventListener("resize", resizeHandler);
      }
    }

    resetWaveState();
    syncWaveMode();
    render();
  }

  function dispose() {
    stop();
    // №1: снимаем подписку на health:progress и прячем индикатор.
    clearCheckHideTimer();
    if (typeof checkOff === "function") {
      checkOff();
      checkOff = null;
    }
    hideCheck();
    // №10: чистим колесо громкости — таймер подсказки, накопитель и классы.
    if (wheelHintTimer !== null) {
      global.clearTimeout(wheelHintTimer);
      wheelHintTimer = null;
    }
    if (els && els.volumeBox) {
      els.volumeBox.classList.remove("is-wheeling");
      els.volumeBox.removeEventListener("wheel", onVolumeWheel);
    }
    if (wheelHint) wheelHint.classList.remove("is-visible");
    wheelHint = null;
    wheelAccumulator = 0;
    wheelLastStepAt = 0;
    // №6: чистим пул частиц; №7: буферы «Сияния» и кеш его градиентов.
    particleCount = 0;
    particles = [];
    lastParticleFrameAt = 0;
    particleBurstCooldown = 0;
    mistDrift = MIST_EMPTY_BUFFER;
    mistSpotX = MIST_EMPTY_BUFFER;
    mistLevels = MIST_EMPTY_BUFFER;
    mistPulse = 0;
    mistLastAt = 0;
    mistFadeGrad = null;
    if (mistGradCache) mistGradCache.clear();
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (surfaceObserver) {
      surfaceObserver.disconnect();
      surfaceObserver = null;
    }
    if (resizeHandler) {
      global.removeEventListener("resize", resizeHandler);
      resizeHandler = null;
    }
  }

  Pult.player = {
    init: init,
    render: render,
    start: start,
    stop: stop,
    drawWave: drawWave,
    refreshWave: refreshWave,
    // B20: чистый профиль краевого затухания — для регрессионного теста.
    mistEdgeMask: mistEdgeMask,
    dispose: dispose,
  };
})(window);
