/**
 * ui/pult/player.js — закреплённый плеер «Пульта» и его строка состояния.
 *
 * Полоса потока здесь — часть нижней панели плеера (canvas #pult-wave),
 * а не отдельная карточка. Анализ приходит из единственного rAF-цикла
 * visualizer/index.js через drawWave(analysis); своих rAF-циклов нет.
 * Управление использует общие команды (playback:*, record:toggle) и общий
 * MR.store, поэтому звук и второй плеер не создаются.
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

  let ctx = null;
  let els = null;
  let tickTimer = null;
  let resizeObserver = null;
  let resizeHandler = null;
  let lastAnalysis = null;

  // Canvas полосы потока.
  let canvas = null;
  let c2d = null;
  let waveWidth = 0;
  let waveHeight = 0;
  let waveDpr = 1;
  let waveColor = "";
  let waveBorder = "";
  let measured = false;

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
    refreshWaveColors();
  }

  /* ------------------------------------------------------------------------ */
  /* Полоса потока (canvas)                                                     */
  /* ------------------------------------------------------------------------ */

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

  function drawWave(analysis) {
    if (!canvas || !c2d) return;
    // Размер/цвет читаем не каждый кадр: при resize его сбрасывает
    // ResizeObserver, а при смене темы/акцента — refreshWaveColors().
    if (!measured) measureWave(true);
    if (!waveWidth || !waveHeight) return;

    lastAnalysis = analysis;
    c2d.clearRect(0, 0, waveWidth, waveHeight);
    drawBaseline();

    const wave = analysis && analysis.wave;
    if (!wave || wave.length < 2) {
      // В тишине — тонкая линия акцента, а не пустая панель.
      c2d.save();
      c2d.globalAlpha = 0.34;
      c2d.strokeStyle = waveColor;
      c2d.lineWidth = 1;
      c2d.beginPath();
      c2d.moveTo(0, waveHeight / 2 + 0.5);
      c2d.lineTo(waveWidth, waveHeight / 2 + 0.5);
      c2d.stroke();
      c2d.restore();
      return;
    }

    const middle = waveHeight / 2;
    const amplitude = waveHeight * 0.42;
    const points = Math.min(wave.length, 180);
    const step = waveWidth / (points - 1);

    c2d.save();
    c2d.strokeStyle = waveColor;
    c2d.lineWidth = 1.25;
    c2d.lineJoin = "round";
    c2d.lineCap = "round";
    c2d.beginPath();
    for (let i = 0; i < points; i += 1) {
      const value = (Number(wave[i]) - 128) / 128;
      const x = i * step;
      const y = middle - value * amplitude;
      if (i === 0) c2d.moveTo(x, y);
      else c2d.lineTo(x, y);
    }
    c2d.stroke();

    // Мягкая заливка под волной даёт «полосу потока» без свечения и
    // дополнительных панелей.
    c2d.globalAlpha = 0.14;
    c2d.lineTo(waveWidth, middle);
    c2d.lineTo(0, middle);
    c2d.closePath();
    c2d.fillStyle = waveColor;
    c2d.fill();
    c2d.restore();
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
    };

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

    render();
  }

  function dispose() {
    stop();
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
