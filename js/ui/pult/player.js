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
 * Буферы точек создаются один раз (init/measure), в кадре нет аллокаций;
 * свечение — globalAlpha + globalCompositeOperation:"lighter" одним
 * акцентным цветом waveColor. Perf-гейт уже в visualizer/index.js
 * (`.pult--no-wave`/`.pult--perf` полосу скрывают).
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

  /* Полоса потока: те же опорные константы, что в visualizer/mini.js. */
  const WAVE_POINTS = 72;
  const WAVE_ATTACK = 0.34;
  const WAVE_RELEASE = 0.11;
  const WAVE_FREQUENCY_CURVE = 1.5;
  /** Ленты тоньше и строже карточных: 2–3 слоя, тонкие линии. */
  const RIBBON_LAYERS = 3;
  const SPARK_LIMIT = 40;
  /** Кеш градиента «основания» искр: уровень квантуем (sparkFloorCache-паттерн). */
  const SPARK_FLOOR_STEPS = 10;
  /** «Аврора»: два слоя сияний, шаг выборки по X. */
  const AURORA_LAYERS = 2;
  const AURORA_STEP = 24;
  /** «Спектр»: 48 зеркальных полос (24 левых + 24 правых). */
  const SPECTRUM_BARS = 48;
  /** «Орбита»: 3 планеты со следами. */
  const ORBIT_SATS = 3;
  /** «Туннель»: 10 перспективных колец. */
  const TUNNEL_RINGS = 10;
  /** «Спираль»: два рукава, шаг оси. */
  const SPIRAL_ARMS = 2;
  const SPIRAL_STEPS = 40;
  /** «Голос»: число точек осциллограммы. */
  const VOICE_POINTS = 64;

  let ctx = null;
  let els = null;
  let tickTimer = null;
  let resizeObserver = null;
  let resizeHandler = null;
  let lastAnalysis = null;
  let checkHideTimer = null;
  let checkOff = null;

  // Canvas полосы потока.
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
  let sparks = [];
  let lastSparkFrameAt = 0;
  let sparkFloorCache = new Map();
  let waveMode = "wave";

  // Буферы дополнительных режимов (spectrum/aurora/orbit/tunnel/spiral/voice).
  let spectrumBarLevels = new Float32Array(SPECTRUM_BARS / 2);
  let orbitSats = [];
  let tunnelCamera = 0;
  let tunnelSpeed = 0;
  let tunnelLastAt = 0;
  let spiralSpin = 0;
  let spiralLastAt = 0;
  let voiceWave = new Float32Array(VOICE_POINTS);
  let voiceBands = [0, 0, 0];
  let voiceLastAt = 0;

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
    const percent = Math.round((Number(store.state.volume) || 0) * 100);
    els.volume.value = String(percent);
    els.volume.style.setProperty("--range-progress", percent + "%");
    els.volumeValue.textContent = formatPercent(store.state.volume);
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
   * Полный сброс буферов: пересоздаём опорные точки, гасим искры и кеш
   * градиентов, обнуляем состояние дополнительных режимов. Вызывается при
   * init, реальном resize и смене режима.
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
    sparks = [];
    lastSparkFrameAt = 0;
    // Дополнительные режимы: полосы, орбиты, туннель, спираль, голос.
    spectrumBarLevels = new Float32Array(SPECTRUM_BARS / 2);
    orbitSats = [];
    for (let i = 0; i < ORBIT_SATS; i += 1) {
      orbitSats.push({
        speed: 0.0009 + i * 0.00035,
        offset: i * 2.1,
        size: 1.1 + (i % 2) * 0.5,
      });
    }
    tunnelCamera = 0;
    tunnelSpeed = 0;
    tunnelLastAt = 0;
    spiralSpin = 0;
    spiralLastAt = 0;
    voiceWave = new Float32Array(VOICE_POINTS);
    voiceBands = [0, 0, 0];
    voiceLastAt = 0;
    if (sparkFloorCache) sparkFloorCache.clear();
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
    // Градиенты «искр» привязаны к высоте полосы — после resize кеш непригоден.
    if (sparkFloorCache) sparkFloorCache.clear();
    resetWaveState();
    if (!c2d) return true;
    c2d.setTransform(dpr, 0, 0, dpr, 0, 0);

    const style = global.getComputedStyle(canvas);
    waveColor = style.color || "";
    waveBorder = style.getPropertyValue("--pult-line") || "rgba(255,255,255,0.08)";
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

  function spawnSparks(count, level) {
    // Сдержанные искры: мелкие, из основания, редкий спавн.
    for (let i = 0; i < count && sparks.length < SPARK_LIMIT; i += 1) {
      sparks.push({
        x: Math.random(),
        y: 1,
        vx: (Math.random() - 0.5) * 0.04,
        vy: -(0.1 + Math.random() * 0.22) * (0.5 + level),
        gravity: 0.1 + Math.random() * 0.08,
        life: 1,
        decay: 0.7 + Math.random() * 0.9,
        size: 0.5 + Math.random() * 1.2,
      });
    }
  }

  function stepSparks(dt, level, bass) {
    const perSecond = 8 + level * 30 + bass * 14;
    const count = Math.min(2, Math.round(perSecond * dt));
    spawnSparks(count, level);

    for (let i = sparks.length - 1; i >= 0; i -= 1) {
      const spark = sparks[i];
      spark.x += spark.vx * dt;
      spark.y += spark.vy * dt;
      spark.vy += spark.gravity * dt;
      spark.life -= spark.decay * dt;
      if (spark.life <= 0 || spark.y < -0.1 || spark.x < -0.1 || spark.x > 1.1) {
        sparks.splice(i, 1);
      }
    }
  }

  function drawSparkleFloor(level, bass) {
    // Градиент дорогой: квантуем уровень и кешируем (sparkFloorCache-паттерн).
    const step = Math.round(ctx.utils.clamp(level, 0, 1) * SPARK_FLOOR_STEPS);
    const bassStep = Math.round(ctx.utils.clamp(bass, 0, 1) * SPARK_FLOOR_STEPS);
    const key = step + ":" + bassStep;
    let floor = sparkFloorCache.get(key);

    if (!floor) {
      const levelValue = step / SPARK_FLOOR_STEPS;
      const bassValue = bassStep / SPARK_FLOOR_STEPS;
      floor = c2d.createLinearGradient(0, waveHeight, 0, 0);
      floor.addColorStop(0, "rgba(255, 255, 255, " + (0.05 + levelValue * 0.16) + ")");
      floor.addColorStop(0.6, "rgba(255, 255, 255, " + (0.02 + bassValue * 0.06) + ")");
      floor.addColorStop(1, "rgba(255, 255, 255, 0)");
      if (sparkFloorCache.size > 200) sparkFloorCache.clear();
      sparkFloorCache.set(key, floor);
    }

    c2d.save();
    c2d.globalAlpha = 0.5;
    c2d.fillStyle = floor;
    c2d.fillRect(0, 0, waveWidth, waveHeight);
    c2d.restore();
  }

  function drawSparkParticles() {
    c2d.save();
    c2d.globalCompositeOperation = "lighter";
    c2d.fillStyle = waveColor;

    for (let i = 0; i < sparks.length; i += 1) {
      const spark = sparks[i];
      const x = spark.x * waveWidth;
      const y = spark.y * waveHeight;
      const life = Math.max(0, spark.life);
      const radius = spark.size * (0.4 + life * 0.7);

      c2d.globalAlpha = life * 0.75;
      c2d.beginPath();
      c2d.arc(x, y, radius, 0, Math.PI * 2);
      c2d.fill();
    }

    c2d.restore();
  }

  function drawSparkleMode(analysis) {
    const active = Boolean(analysis && analysis.active);
    const level = active ? ctx.utils.clamp(analysis.level, 0, 1) : 0;
    const bass = active ? ctx.utils.clamp(analysis.bass, 0, 1) : 0;

    const nowMs = global.performance.now();
    let dt = lastSparkFrameAt ? (nowMs - lastSparkFrameAt) / 1000 : 0.016;
    lastSparkFrameAt = nowMs;
    dt = Math.min(dt, 0.06);

    drawSparkleFloor(level, bass);
    if (active) stepSparks(dt, level, bass);
    drawSparkParticles();
  }

  /* ======================================================================== */
  /* Дополнительные режимы «Пульта» (B13+): большие визуализации,             */
  /* переосмысленные для горизонтальной полосы. Новый минималистичный стиль:  */
  /* один акцентный waveColor, аддитивное свечение (lighter), тонкие линии,   */
  /* кешированные градиенты по квантованным уровням, буферы вне кадра.       */
  /* ======================================================================== */

  /** Общие данные кадра для новых режимов: уровень/полосы/спектр. */
  function readAnalysis(analysis) {
    const active = Boolean(analysis && analysis.active);
    return {
      active: active,
      level: active ? ctx.utils.clamp(analysis.level, 0, 1) : 0,
      bass: active ? ctx.utils.clamp(analysis.bass, 0, 1) : 0,
      mid: active ? ctx.utils.clamp(analysis.mid, 0, 1) : 0,
      treble: active ? ctx.utils.clamp(analysis.treble, 0, 1) : 0,
      beat: active && Boolean(analysis.beat),
      spectrum: active && analysis.spectrum ? analysis.spectrum : null,
      wave: active && analysis.wave ? analysis.wave : null,
    };
  }

  /** Полоса лог-частот: средняя энергия в диапазоне Гц (анализатор лог). */
  function bandAverage(spectrum, fromHz, toHz) {
    if (!spectrum) return 0;
    const steps = spectrum.length;
    const minLog = Math.log(30);
    const maxLog = Math.log(16000);
    const from = ctx.utils.clamp(
      Math.floor((steps * (Math.log(fromHz) - minLog)) / (maxLog - minLog)), 0, steps - 1);
    const to = ctx.utils.clamp(
      Math.ceil((steps * (Math.log(toHz) - minLog)) / (maxLog - minLog)), from + 1, steps);
    let sum = 0;
    for (let i = from; i < to; i += 1) sum += spectrum[i];
    return sum / (to - from);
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
  /* Волны-«сияния»: 2 слоя полупрозрачных синусоидальных лент,              */
  /* движущихся вдоль полосы; бас качает амплитуду, верх — частоту.          */

  function drawAuroraMode(analysis) {
    const data = readAnalysis(analysis);
    const now = global.performance.now();
    const middle = waveHeight / 2;

    c2d.save();
    c2d.globalCompositeOperation = "lighter";

    for (let layer = 0; layer < AURORA_LAYERS; layer += 1) {
      const baseY = middle + (layer === 0 ? -waveHeight * 0.1 : waveHeight * 0.08);
      const amplitude = waveHeight * (0.1 + data.bass * 0.24) * (layer === 0 ? 1 : 0.7);
      const phase = now * (0.00022 + layer * 0.00008) + layer * 2.3;
      const frequency = (0.003 + data.treble * 0.0024) * (1 + layer * 0.3);

      // Кеш градиента по квантованной энергии (sparkFloorCache-паттерн).
      const step = Math.round(ctx.utils.clamp(data.level, 0, 1) * SPARK_FLOOR_STEPS);
      const key = "aurora" + layer + ":" + step;
      let fill = sparkFloorCache.get(key);
      if (!fill) {
        const alpha = 0.04 + (step / SPARK_FLOOR_STEPS) * 0.13;
        fill = c2d.createLinearGradient(0, 0, 0, waveHeight);
        fill.addColorStop(0, "rgba(255,255,255,0)");
        fill.addColorStop(0.5, "rgba(255,255,255," + alpha.toFixed(3) + ")");
        fill.addColorStop(1, "rgba(255,255,255,0)");
        if (sparkFloorCache.size > 200) sparkFloorCache.clear();
        sparkFloorCache.set(key, fill);
      }

      // Тело сияния: путь в нормализованных координатах по вертикали,
      // затем заливка градиентом всей полосы (трансформ не нужен —
      // градиент уже в координатах полосы).
      c2d.beginPath();
      c2d.moveTo(0, baseY);
      for (let x = 0; x <= waveWidth + AURORA_STEP; x += AURORA_STEP) {
        const y = baseY +
          Math.sin(x * frequency + phase) * amplitude +
          Math.sin(x * frequency * 0.37 + phase * 1.7) * amplitude * 0.5;
        c2d.lineTo(x, y);
      }
      c2d.strokeStyle = waveColor;
      c2d.lineWidth = 1.1;
      c2d.globalAlpha = ctx.utils.clamp(0.18 + data.level * 0.3, 0.1, 0.55);
      c2d.stroke();

      // Мягкая заливка — «сияние» под кромкой.
      c2d.globalAlpha = 1;
      c2d.lineTo(waveWidth, baseY);
      c2d.lineTo(0, baseY);
      c2d.closePath();
      c2d.fillStyle = fill;
      c2d.fill();
    }

    c2d.restore();
    drawBaseline();
  }

  /* ----------------------------- Режим «orbit» ---------------------------- */
  /* Орбиты: 3 «планеты» бегут по эллиптическим орбитам вокруг центра,       */
  /* радиус ядра и яркость зависят от level/bass; следы — точки.            */

  function drawOrbitMode(analysis) {
    const data = readAnalysis(analysis);
    const now = global.performance.now();
    const cx = waveWidth / 2;
    const cy = waveHeight / 2;
    const base = Math.min(waveWidth, waveHeight);
    const coreRadius = base * (0.12 + data.level * 0.1 + data.bass * 0.06);

    c2d.save();
    c2d.globalCompositeOperation = "lighter";

    // Ядро: пульсирующий акцентный диск (радиус зависит от уровня).
    c2d.globalAlpha = ctx.utils.clamp(0.25 + data.level * 0.4, 0.15, 0.7);
    c2d.fillStyle = waveColor;
    c2d.beginPath();
    c2d.arc(cx, cy, coreRadius, 0, Math.PI * 2);
    c2d.fill();

    // Двойной ореол.
    c2d.globalAlpha = ctx.utils.clamp(0.1 + data.level * 0.2, 0.06, 0.35);
    c2d.strokeStyle = waveColor;
    c2d.lineWidth = 1;
    for (let ring = 0; ring < 2; ring += 1) {
      c2d.beginPath();
      c2d.arc(cx, cy, coreRadius * (1.5 + ring * 0.7), 0, Math.PI * 2);
      c2d.stroke();
    }

    // Планеты на вытянутых эллиптических орбитах (горизонтальная полоса:
    // rx много больше ry) со следами из точек.
    for (let i = 0; i < ORBIT_SATS; i += 1) {
      const sat = orbitSats[i];
      const angle = now * sat.speed + sat.offset;
      const radius = base * (0.28 + i * 0.16);
      const x = cx + Math.cos(angle) * radius * 2.4;
      const y = cy + Math.sin(angle) * radius * 0.28;

      // След: хвост из 8 точек позади планеты.
      for (let k = 7; k >= 1; k -= 1) {
        const trailAngle = angle - k * 0.12;
        const tx = cx + Math.cos(trailAngle) * radius * 2.4;
        const ty = cy + Math.sin(trailAngle) * radius * 0.28;
        const alpha = (1 - k / 8) * 0.2;
        c2d.globalAlpha = alpha;
        c2d.beginPath();
        c2d.arc(tx, ty, Math.max(0.4, sat.size * (1 - k / 12)), 0, Math.PI * 2);
        c2d.fill();
      }

      c2d.globalAlpha = ctx.utils.clamp(0.35 + data.level * 0.4, 0.2, 0.8);
      c2d.beginPath();
      c2d.arc(x, y, sat.size * (1 + data.level * 0.5), 0, Math.PI * 2);
      c2d.fill();
    }

    c2d.restore();
    drawBaseline();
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

  /* ----------------------------- Режим «spiral» --------------------------- */
  /* Спираль: две симметричные спирали Архимеда из центра, раскручивающиеся  */
  /* по горизонтали; полосы спектра светятся вдоль оси.                     */

  function drawSpiralMode(analysis) {
    const data = readAnalysis(analysis);
    const now = global.performance.now();
    const dt = spiralLastAt ? Math.min((now - spiralLastAt) / 1000, 0.08) : 0.016;
    spiralLastAt = now;

    // Вращение: спокойный дрейф, ускоряющийся громкостью.
    spiralSpin += dt * (0.35 + data.level * 1.1 + data.treble * 0.4);

    const cx = waveWidth / 2;
    const cy = waveHeight / 2;
    const base = Math.min(waveWidth, waveHeight);
    const inner = base * 0.06;
    const outer = base * 0.52;

    c2d.save();
    c2d.globalCompositeOperation = "lighter";
    c2d.lineCap = "round";
    c2d.strokeStyle = waveColor;

    for (let arm = 0; arm < SPIRAL_ARMS; arm += 1) {
      const armOffset = Math.PI * arm;

      // Ось спирали.
      c2d.globalAlpha = 0.12;
      c2d.lineWidth = 0.9;
      c2d.beginPath();
      for (let s = 0; s <= SPIRAL_STEPS; s += 1) {
        const t = s / SPIRAL_STEPS;
        const angle = armOffset + t * Math.PI * 3 + spiralSpin;
        const radius = inner + (outer - inner) * t;
        const x = cx + Math.cos(angle) * radius * 1.9;
        const y = cy + Math.sin(angle) * radius * 0.42;
        if (s === 0) c2d.moveTo(x, y);
        else c2d.lineTo(x, y);
      }
      c2d.stroke();

      // Полосы спектра вдоль оси: точки, вынесенные наружу.
      if (data.spectrum) {
        const count = data.spectrum.length;
        for (let i = 0; i < count; i += 2) {
          const t = (i + 0.5) / count;
          const value = Math.pow(ctx.utils.clamp(data.spectrum[i], 0, 1), 0.9);
          if (value < 0.04) continue;
          const angle = armOffset + t * Math.PI * 3 + spiralSpin;
          const radius = inner + (outer - inner) * t;
          const x = cx + Math.cos(angle) * radius * 1.9;
          const y = cy + Math.sin(angle) * radius * 0.42;
          c2d.globalAlpha = ctx.utils.clamp(0.1 + value * 0.7, 0.06, 0.85);
          c2d.beginPath();
          c2d.arc(x, y, 0.6 + value * 2.2, 0, Math.PI * 2);
          c2d.fill();
        }
      }
    }

    c2d.restore();
    drawBaseline();
  }

  /* ----------------------------- Режим «voice» ---------------------------- */
  /* «Голос»: сглаженная осциллограмма из analysis.wave + три формантные     */
  /* дуги (200–800 / 800–2000 / 2000–4500 Гц), минималистичные, акцентом.    */

  function drawVoiceMode(analysis) {
    const data = readAnalysis(analysis);
    const now = global.performance.now();
    const dt = voiceLastAt ? Math.min((now - voiceLastAt) / 1000, 0.08) : 0.016;
    voiceLastAt = now;
    const middle = waveHeight / 2;
    const halfSpan = waveWidth * 0.42;

    // Форманты: сглаженные полосы (attack/release через exp).
    const targets = [
      bandAverage(data.spectrum, 200, 800),
      bandAverage(data.spectrum, 800, 2000),
      bandAverage(data.spectrum, 2000, 4500),
    ];
    for (let i = 0; i < 3; i += 1) {
      const tau = targets[i] > voiceBands[i] ? 0.05 : 0.22;
      voiceBands[i] += (targets[i] - voiceBands[i]) * (1 - Math.exp(-dt / tau));
    }

    // Осциллограмма: 64 точки из analysis.wave, сглаженные.
    const wave = data.wave;
    const waveLength = wave ? wave.length : 0;
    for (let i = 0; i < VOICE_POINTS; i += 1) {
      let target = 0;
      if (waveLength > 1) {
        const index = Math.round((i / (VOICE_POINTS - 1)) * (waveLength - 1));
        target = (wave[index] - 128) / 128;
      }
      voiceWave[i] += (target - voiceWave[i]) * (1 - Math.exp(-dt / 0.035));
    }

    c2d.save();
    c2d.globalCompositeOperation = "lighter";
    c2d.lineCap = "round";
    c2d.lineJoin = "round";

    // Осевая линия.
    c2d.globalAlpha = 0.12;
    c2d.strokeStyle = waveColor;
    c2d.lineWidth = 1;
    c2d.beginPath();
    c2d.moveTo(waveWidth / 2 - halfSpan, middle);
    c2d.lineTo(waveWidth / 2 + halfSpan, middle);
    c2d.stroke();

    // Осциллограмма (центральная, «тело голоса»).
    const amplitude = waveHeight * 0.34 * (0.25 + data.level * 0.9);
    const x0 = waveWidth / 2 - halfSpan;
    const stepX = (halfSpan * 2) / (VOICE_POINTS - 1);
    c2d.globalAlpha = ctx.utils.clamp(0.3 + data.level * 0.5, 0.2, 0.8);
    c2d.lineWidth = 1.2;
    c2d.beginPath();
    for (let i = 0; i < VOICE_POINTS; i += 1) {
      const y = middle + voiceWave[i] * amplitude;
      if (i === 0) c2d.moveTo(x0, y);
      else c2d.lineTo(x0 + i * stepX, y);
    }
    c2d.stroke();

    // Формантные дуги: верхняя/нижняя половинки эллипса, разрывы по бокам.
    for (let band = 0; band < 3; band += 1) {
      const value = voiceBands[band];
      const rx = halfSpan * (0.35 + band * 0.18) * (1 + value * 0.3);
      const ry = waveHeight * (0.18 + band * 0.08) * (1 + value * 0.25);
      const gap = 0.2 + (1 - value) * 0.1;
      const cx = waveWidth / 2;

      c2d.globalAlpha = ctx.utils.clamp(0.1 + value * 0.5, 0.06, 0.6);
      c2d.lineWidth = 0.8 + value * 1.6;
      c2d.beginPath();
      c2d.ellipse(cx, middle, rx, ry, 0, Math.PI + gap, Math.PI * 2 - gap);
      c2d.stroke();
      c2d.beginPath();
      c2d.ellipse(cx, middle, rx, ry, 0, gap, Math.PI - gap);
      c2d.stroke();
    }

    c2d.restore();
  }

  /* --------------------------- Точка входа кадра -------------------------- */

  function drawWave(analysis) {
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

    if (waveMode === "orbit") {
      drawOrbitMode(analysis);
      return;
    }

    if (waveMode === "tunnel") {
      drawTunnelMode(analysis);
      return;
    }

    if (waveMode === "spiral") {
      drawSpiralMode(analysis);
      return;
    }

    if (waveMode === "voice") {
      drawVoiceMode(analysis);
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
      record: dom.$("#pult-record", ctx.root),
      rec: dom.$("#pult-rec", ctx.root),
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

    canvas = dom.$("#pult-wave", ctx.root);
    if (canvas && canvas.getContext) c2d = canvas.getContext("2d");

    if (els.volume) {
      els.volume.addEventListener("input", function () {
        ctx.store.setVolume(Number(els.volume.value) / 100);
      });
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
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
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
    dispose: dispose,
  };
})(window);
