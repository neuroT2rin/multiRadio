/**
 * visualizer/index.js — единый цикл отрисовки.
 *
 * Один requestAnimationFrame обслуживает мини-спектр, фоновую визуализацию
 * и индикаторы эквалайзера. Данные анализатора читаются один раз за кадр.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  let rafId = null;
  let lastTs = 0;
  let lastBgAt = 0;
  let lastEqAt = 0;
  let lastPultDrawAt = 0;
  let lastMiniHint = "";
  let miniNeedsIdle = true;
  let bgEnabled = true;
  let vizMode = false;
  let reducedMotion = false;
  let perfMode = false;
  let savedScroll = 0;
  let offUi = null;
  let offPlayback = null;
  let visibilityHandler = null;
  let reducedQuery = null;
  let reducedHandler = null;

  const MINI_HINTS = {
    compat: "режим совместимости · без спектра",
    silent: "нет данных спектра (CORS)",
    idle: "визуализация потока",
  };

  function setMiniHint(next) {
    if (next === lastMiniHint) return;
    lastMiniHint = next;
    dom.setText("#mini-hint", next);
  }

  function updateHints(analysis) {
    const compat = store.state.ui.compatMode;

    if (compat) {
      setMiniHint(MINI_HINTS.compat);
      return;
    }

    if (analysis && analysis.silent) {
      setMiniHint(MINI_HINTS.silent);
      return;
    }

    setMiniHint(MINI_HINTS.idle);
  }

  /**
   * T13: возможности интерфейса — только через реестр представлений.
   * На первом кадре MR.layouts может ещё не быть (порядок init) — тогда
   * helpers возвращают null и цикл работает по прежней ветке «Карточек».
   */
  function capabilities() {
    const layouts = MR.layouts;
    if (!layouts || typeof layouts.capabilities !== "function") return null;
    return layouts.capabilities();
  }

  /** «Пульт» (U3): полоса потока вместо фоновой визуализации и мини-спектра. */
  function streamWaveEnabled() {
    const caps = capabilities();
    return Boolean(caps && caps.streamWave && !caps.backgroundVisualizer);
  }

  /** Полноэкранная визуализация доступна? Без layouts — прежнее поведение. */
  function fullscreenVisualizerAllowed() {
    const caps = capabilities();
    return !caps || caps.fullscreenVisualizer !== false;
  }

  function drawStreamWave(analysis) {
    const layouts = MR.layouts;
    if (!layouts || typeof layouts.route !== "function") return false;
    return Boolean(layouts.route("drawStream", analysis));
  }

  function startLoop() {
    if (rafId || reducedMotion || perfMode) return;
    lastTs = 0;
    rafId = requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
  }

  function frame(ts) {
    // В минималистичном режиме цикл не должен работать вовсе.
    if (perfMode) {
      rafId = null;
      return;
    }

    // Скрытая вкладка: rAF в браузерах не тикает сам, но сюда ещё ведут
    // отложенные возвраты (visibilitychange сбрасывает таймеры) и единичные
    // вызовы из других модулей — рисовать не нужно. Анализатор не читаем,
    // кадр пропускаем. rAF перепланируется, чтобы цикл продолжился после
    // возврата на вкладку.
    if (global.document && global.document.hidden) {
      rafId = requestAnimationFrame(frame);
      return;
    }

    rafId = requestAnimationFrame(frame);

    const streamWave = streamWaveEnabled();

    // «Уменьшение движения» включили на лету: один статичный кадр и стоп.
    if (reducedMotion) {
      stopLoop();
      if (streamWave) {
        drawStreamWave(null);
      } else {
        if (showBackground()) MR.bg.draw(null, 0, ts);
        MR.mini.drawIdle();
      }
      return;
    }

    if (!lastTs) lastTs = ts;
    const dt = Math.min(80, ts - lastTs);
    lastTs = ts;

    const playing = Boolean(store.state.playback.isPlaying);
    const background = showBackground();
    // Эквалайзер виден только на своей вкладке — данные анализатора нужны только там.
    const eqVisible = !streamWave && store.state.view === "equalizer" && !vizMode;

    // Пауза, фон выключен, эквалайзер не показан, «Пульт» выключен: читать
    // спектр незачем. Оставляем только редкое обновление подсказки, чтобы
    // не жечь CPU впустую.
    if (!playing && !background && !eqVisible && !streamWave) {
      if (miniNeedsIdle) {
        MR.mini.drawIdle();
        miniNeedsIdle = false;
      }
      if (ts - lastEqAt > 700) {
        updateHints(null);
        lastEqAt = ts;
      }
      return;
    }

    const analysis = MR.analyser.read(ts);

    if (streamWave) {
      // В «Пультах» старые мини-визуализатор и фон не рисуются: полоса
      // потока теперь часть нижней панели плеера. В паузе обновляем её
      // реже, чтобы не тратить кадры впустую.
      if (playing || ts - lastPultDrawAt > 250) {
        drawStreamWave(analysis);
        lastPultDrawAt = ts;
      }
      return;
    }

    if (playing) {
      MR.mini.draw(analysis);
      miniNeedsIdle = true;
    } else if (miniNeedsIdle) {
      MR.mini.drawIdle();
      miniNeedsIdle = false;
    }

    if (eqVisible && ts - lastEqAt > 50) {
      MR.eqUI.tick(analysis);
      lastEqAt = ts;
    } else if (ts - lastEqAt > 50) {
      lastEqAt = ts;
    }

    if (background) {
      const bgInterval = playing ? 33 : vizMode ? 60 : 110;
      if (ts - lastBgAt >= bgInterval) {
        MR.bg.draw(analysis, lastBgAt ? ts - lastBgAt : 16, ts);
        lastBgAt = ts;
      }
    }

    updateHints(analysis);
  }

  function showBackground() {
    return !perfMode && (bgEnabled || vizMode) && !streamWaveEnabled();
  }

  function applyUi() {
    const ui = store.state.ui;
    bgEnabled = Boolean(ui.bgEnabled);
    perfMode = store.isPerfModeActive();

    const container = dom.$("#bg-visualizer");
    if (container) container.classList.toggle("is-hidden", !showBackground());

    MR.bg.setMode(ui.mode);
    MR.mini.setMode(ui.miniMode);

    if (perfMode) {
      // Минималистичный режим: ни одного кадра визуализации.
      stopLoop();
      return;
    }

    if (reducedMotion) {
      // При включённом «уменьшении движения» рисуем один статичный кадр.
      stopLoop();
      if (streamWaveEnabled()) {
        drawStreamWave(null);
      } else {
        if (showBackground()) MR.bg.draw(null, 0, 4000);
        MR.mini.drawIdle();
      }
    } else {
      if (showBackground()) lastBgAt = 0;
      startLoop();
    }

    updateHints(null);

    const modeSelect = dom.$("#setting-mode");
    if (modeSelect) modeSelect.value = store.state.ui.mode;
  }

  function setVizMode(next) {
    const willEnable = Boolean(next);

    if (willEnable === vizMode) return;

    if (willEnable && perfMode) {
      store.emit("notice", {
        level: "info",
        message: "В минималистичном режиме визуализация отключена.",
      });
      return;
    }

    if (willEnable && !fullscreenVisualizerAllowed()) {
      store.emit("notice", {
        level: "info",
        message: "В «Пультах» остаётся только полоса потока в плеере.",
      });
      return;
    }

    vizMode = willEnable;
    document.body.classList.toggle("is-viz-mode", vizMode);

    // Плотность дальнего плана туннеля зависит от режима экрана: в полный
    // экран линий больше, при панелях — прорежено. Пересборка буферов вне
    // кадра; birth-фазы рассеяны, залпа появления не будет.
    if (MR.bg && typeof MR.bg.onLayoutChanged === "function") {
      MR.bg.onLayoutChanged();
    }

    const toggle = dom.$("#viz-toggle");
    if (toggle) toggle.setAttribute("aria-pressed", String(vizMode));
    if (toggle) toggle.title = vizMode ? "Выйти из режима визуализации (Esc)" : "Режим визуализации (V)";

    if (vizMode) {
      savedScroll = global.scrollY || 0;
      lastBgAt = 0;
    }

    if (MR.navUI) MR.navUI.closeAll();

    applyUi();

    if (!vizMode) {
      // Возвращаем пользователя туда, где он был до входа в режим.
      requestAnimationFrame(function () {
        global.scrollTo(0, savedScroll);
      });
    }
  }

  function onPlayback() {
    if (!store.state.playback.isPlaying) {
      miniNeedsIdle = true;
      lastBgAt = 0;
    } else {
      lastTs = 0;
    }
    updateHints(null);
  }

  function isTypingTarget(target) {
    if (!target) return false;
    return target.isContentEditable ||
      /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || "");
  }

  function isOverlayOpen() {
    if (MR.modal && MR.modal.hasOpen) return true;
    if (MR.layouts && typeof MR.layouts.route === "function" &&
        MR.layouts.route("isOverlayOpen")) return true;
    const header = dom.$("#app-header");
    return Boolean(
      (header && header.classList.contains("is-nav-open")) ||
      document.querySelector(".nav-group.is-open")
    );
  }

  function onKeydown(event) {
    if (event.key === "Escape") {
      if (!vizMode || isOverlayOpen()) return;
      setVizMode(false);
      return;
    }

    if (
      (event.key === "v" || event.key === "V" || event.key === "м" || event.key === "М") &&
      !event.ctrlKey && !event.metaKey && !event.altKey &&
      !event.repeat && !event.defaultPrevented &&
      !isOverlayOpen() && !isTypingTarget(event.target)
    ) {
      setVizMode(!vizMode);
    }
  }

  function init() {
    reducedMotion = MR.utils.prefersReducedMotion();

    MR.mini.init();
    MR.bg.init();

    MR.commands.registerMany({
      "ui:toggle-bg": function () {
        store.toggleBg();
      },
      "ui:mode": function (payload) {
        const mode = payload && payload.dataset ? payload.dataset.mode : "";
        if (mode) store.setVisualizerMode(mode);
      },
      "ui:viz-mode": function () {
        setVizMode(!vizMode);
      },
      "ui:mini-mode": function (payload) {
        const miniMode = payload && payload.dataset ? payload.dataset.miniMode : "";
        if (miniMode) store.setMiniMode(miniMode);
      },
    });

    offUi = store.on("ui", applyUi);
    offPlayback = store.on("playback", onPlayback);

    applyUi();
    MR.mini.drawIdle();

    // capture: срабатываем раньше меню и модалок, чтобы не выйти из режима
    // одним Esc вместе с закрытием меню.
    document.addEventListener("keydown", onKeydown, true);

    visibilityHandler = function () {
      if (document.visibilityState === "visible") {
        lastTs = 0;
        lastBgAt = 0;
      }
    };
    document.addEventListener("visibilitychange", visibilityHandler);

    // Смена настройки «уменьшение движения» в ОС подхватывается на лету.
    if (typeof global.matchMedia === "function") {
      reducedQuery = global.matchMedia("(prefers-reduced-motion: reduce)");
      reducedHandler = function (event) {
        reducedMotion = Boolean(event.matches);
        applyUi();
      };
      if (typeof reducedQuery.addEventListener === "function") {
        reducedQuery.addEventListener("change", reducedHandler);
      } else if (typeof reducedQuery.addListener === "function") {
        reducedQuery.addListener(reducedHandler);
      }
    }

    if (!reducedMotion) {
      startLoop();
    }
  }

  function dispose() {
    stopLoop();
    document.removeEventListener("keydown", onKeydown, true);
    if (visibilityHandler) {
      document.removeEventListener("visibilitychange", visibilityHandler);
      visibilityHandler = null;
    }
    if (reducedQuery) {
      if (reducedHandler) {
        if (typeof reducedQuery.removeEventListener === "function") {
          reducedQuery.removeEventListener("change", reducedHandler);
        } else if (typeof reducedQuery.removeListener === "function") {
          reducedQuery.removeListener(reducedHandler);
        }
      }
      reducedQuery = null;
      reducedHandler = null;
    }
    if (offUi) { offUi(); offUi = null; }
    if (offPlayback) { offPlayback(); offPlayback = null; }
    if (vizMode) {
      vizMode = false;
      document.body.classList.remove("is-viz-mode");
      const toggle = dom.$("#viz-toggle");
      if (toggle) {
        toggle.setAttribute("aria-pressed", "false");
        toggle.title = "Режим визуализации (V)";
      }
    }
    MR.mini.dispose();
    if (MR.bg && MR.bg.dispose) MR.bg.dispose();
  }

  /** Принудительно применяет настройки (в т.ч. минималистичный режим). */
  function setPerfMode() {
    applyUi();
  }

  MR.visualizer = {
    init: init,
    dispose: dispose,
    setVizMode: setVizMode,
    setPerfMode: setPerfMode,
    isVizMode: function () { return vizMode; },
    get isPerfMode() { return perfMode; },
  };
})(window);
