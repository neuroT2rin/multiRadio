/**
 * ui/pult/player-fullscreen.js — полноэкранный плеер «Пульта» (3.22.0).
 *
 * Жест: свайп вверх по нижней панели плеера (#pult-player) открывает
 * оверлей на весь viewport. Внутри — крупная «обложка» с SVG-иконкой радио
 * (вместо фото плейлиста), станция, жанр/meta, текущий трек и транспорт с
 * громкостью: те же data-command через общую шину, без второго Audio/RAF.
 *
 * Закрытие: свайп вниз по оверлею, Esc, кнопка закрытия, клик по фону.
 * Пока открыт: фон (топбар/библиотека/таблица/плеер/статус) получает inert и
 * aria-hidden по образцу ui/pult/sidebar.js, фокус уходит на кнопку закрытия
 * и возвращается в плеер. Смена компоновки и уход вкладки в фон закрывают
 * оверлей. В снимок состояния ничего не пишется, показ нигде не персистится.
 *
 * Ресурсы (подписки стора, слушатели, таймеры) живут в MR.lifecycle-области;
 * своего rAF-цикла и своего Audio здесь нет.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const Pult = (MR.pult = MR.pult || {});
  const dom = MR.dom;

  /** Порог вертикального свайпа, px (ТЗ: ~48). */
  const SWIPE_THRESHOLD = 48;
  /** Вертикаль преобладает, если |dy| > |dx| * SWIPE_DOMINANCE. */
  const SWIPE_DOMINANCE = 1.2;
  /**
   * Старт на интерактивных контролах жест не начинает: клики, фокус полосы и
   * тайм-машина важнее. `role="slider"` покрывает ручки фрагмента.
   */
  const INTERACTIVE_SELECTOR =
    'button, input, select, textarea, a, [role="slider"], .pult-wave__tm';
  /** Что уходит в фон, пока оверлей открыт (как в мобильной библиотеке). */
  const BACKGROUND_SELECTORS = [
    "#pult-topbar", "#pult-main", "#pult-player", "#pult-status", "#pult-sidebar",
  ];
  /** События стора, на которые перерисовывается оверлей. */
  const STORE_EVENTS = ["playback", "stations", "volume", "nowplaying", "record", "favorites"];
  /** Focusable-узлы внутри диалога — для Tab-ловушки. */
  const FOCUSABLE_SELECTOR =
    'button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
    'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  let ctx = null;
  let scope = null;
  let nodes = null;
  let isOpenFlag = false;
  let gesture = null;
  let lastFocus = null;
  let inerted = [];

  /* ------------------------------------------------------------------------ */
  /* Чистая геометрия жеста                                                    */
  /* ------------------------------------------------------------------------ */

  /**
   * Направление свайпа: "up" (открыть) / "down" (закрыть) / null.
   * Порог — по вертикали, движение должно быть преимущественно вертикальным:
   * горизонтальные жесты (ползунок громкости, скраб тайм-машины) не трогаем.
   * @param {number} dx
   * @param {number} dy
   * @param {number} [threshold]
   * @returns {"up"|"down"|null}
   */
  function swipeDirection(dx, dy, threshold) {
    const limit = Number.isFinite(threshold) ? Math.abs(threshold) : SWIPE_THRESHOLD;
    const shiftX = Math.abs(Number(dx) || 0);
    const shiftY = Math.abs(Number(dy) || 0);
    if (!(shiftY >= limit)) return null;
    if (!(shiftY > shiftX * SWIPE_DOMINANCE)) return null;
    return dy < 0 ? "up" : "down";
  }

  /* ------------------------------------------------------------------------ */
  /* Разметка оверлея (только dom.el; пользовательские строки — textContent)   */
  /* ------------------------------------------------------------------------ */

  function icon(name, size, extraClass) {
    return dom.el("span", {
      class: "pult-icon" + (extraClass ? " " + extraClass : ""),
      attrs: {
        "data-pult-icon": name,
        "data-pult-icon-size": String(size),
        "aria-hidden": "true",
      },
    });
  }

  function commandButton(command, label, title, iconName, size, extraClass) {
    return dom.el("button", {
      class: "pult-iconbtn pult-fs__btn" + (extraClass ? " " + extraClass : ""),
      attrs: {
        type: "button",
        "data-command": command,
        "aria-label": label,
        title: title,
      },
    }, icon(iconName, size));
  }

  function build() {
    const closeIcon = icon("close", 18);
    const close = dom.el("button", {
      class: "pult-iconbtn pult-fs__close",
      id: "pult-fs-close",
      attrs: {
        type: "button",
        "data-pult-fs-close": "",
        "aria-label": "Закрыть полноэкранный плеер",
        title: "Закрыть (Esc)",
      },
    }, closeIcon);

    const station = dom.el("div", { class: "pult-fs__station", id: "pult-fs-station" });
    const meta = dom.el("div", { class: "pult-fs__meta", id: "pult-fs-meta" });
    const status = dom.el("div", {
      class: "pult-fs__status",
      id: "pult-fs-status",
      attrs: { "data-state": "idle" },
    });
    const track = dom.el("div", { class: "pult-fs__track", id: "pult-fs-track", hidden: true });

    // 3.22.8: квадрат с иконкой радио вернулся (как в 3.22.0 вместо
    // «фотографии плейлиста»); размер — прежний, 240 px.
    const cover = dom.el("div", {
      class: "pult-fs__cover",
      attrs: { "aria-hidden": "true" },
    }, icon("radio", 96, "pult-fs__cover-icon"));

    const favoriteIcon = icon("star", 18);
    favoriteIcon.setAttribute("id", "pult-fs-favorite-icon");
    const favorite = dom.el("button", {
      class: "pult-iconbtn pult-fs__favorite",
      id: "pult-fs-favorite",
      attrs: {
        type: "button",
        "data-command": "player:favorite",
        "aria-label": "Добавить в избранное",
        "aria-pressed": "false",
        title: "Избранное (F)",
      },
    }, favoriteIcon);

    const playIcon = icon("play", 26, "pult-fs__play-icon");
    playIcon.setAttribute("id", "pult-fs-play-icon");
    const play = dom.el("button", {
      class: "pult-playbtn pult-fs__playbtn",
      id: "pult-fs-play",
      attrs: {
        type: "button",
        "data-command": "playback:toggle",
        "aria-label": "Воспроизвести",
        "aria-pressed": "false",
        title: "Воспроизвести / пауза (Space)",
      },
    }, playIcon);

    const recordIcon = icon("record", 20);
    recordIcon.setAttribute("id", "pult-fs-record-icon");
    const record = dom.el("button", {
      class: "pult-iconbtn pult-fs__btn pult-record-btn",
      id: "pult-fs-record",
      attrs: {
        type: "button",
        "data-command": "record:toggle",
        "aria-pressed": "false",
        "aria-label": "Записать эфир",
        title: "Записать эфир (R)",
      },
    }, recordIcon);

    const transport = dom.el("div", {
      class: "pult-fs__transport",
      attrs: { role: "group", "aria-label": "Управление воспроизведением" },
    },
      commandButton("playback:prev", "Предыдущая станция", "Предыдущая (P)", "prev", 22),
      play,
      commandButton("playback:stop", "Остановить", "Остановить (S)", "stop", 22),
      commandButton("playback:next", "Следующая станция", "Следующая (N)", "next", 22),
      record);

    const muteIcon = icon("volume", 20);
    muteIcon.setAttribute("id", "pult-fs-mute-icon");
    const mute = dom.el("button", {
      class: "pult-iconbtn pult-fs__btn",
      id: "pult-fs-mute",
      attrs: {
        type: "button",
        "data-command": "playback:mute",
        "aria-label": "Выключить звук",
        "aria-pressed": "false",
        title: "Звук (M)",
      },
    }, muteIcon);

    const volume = dom.el("input", {
      class: "pult-range pult-fs__range",
      id: "pult-fs-volume",
      attrs: {
        type: "range",
        min: "0",
        max: "100",
        step: "1",
        value: "80",
        "aria-label": "Громкость",
      },
    });
    const volumeValue = dom.el("span", { class: "pult-fs__vol", id: "pult-fs-volume-value" });

    const volumeRow = dom.el("div", {
      class: "pult-fs__volume",
      attrs: { role: "group", "aria-label": "Громкость" },
    }, mute, volume, volumeValue);

    const body = dom.el("div", { class: "pult-fs__body" },
      cover,
      dom.el("div", { class: "pult-fs__info" }, station, meta, track, status),
      transport,
      volumeRow,
      dom.el("p", {
        class: "pult-fs__hint",
        text: "Свайп вниз, Esc или кнопка — закрыть",
      }));

    // 3.22.4: дубль полосы потока внизу оверлея — тот же кадр единственного
    // rAF-цикла (MR.pult.player.drawWave), но крупнее нижней полосы.
    const waveCanvas = dom.el("canvas", {
      class: "pult-fs__wave-canvas",
      attrs: { id: "pult-fs-wave", "aria-hidden": "true" },
    });
    const wave = dom.el("div", {
      class: "pult-fs__wave",
      attrs: { "aria-hidden": "true" },
    }, waveCanvas);

    const panel = dom.el("div", { class: "pult-fs__panel" },
      close, favorite, body, wave);

    const backdrop = dom.el("div", {
      class: "pult-fs__backdrop",
      attrs: { "data-pult-fs-close": "", "aria-hidden": "true" },
    });

    const dialog = dom.el("div", {
      class: "pult-fs",
      id: "pult-fs-player",
      hidden: true,
      attrs: {
        role: "dialog",
        "aria-modal": "true",
        "aria-label": "Полноэкранный плеер",
      },
    }, backdrop, panel);

    return {
      dialog: dialog,
      panel: panel,
      close: close,
      favorite: favorite,
      favoriteIcon: favoriteIcon,
      cover: cover,
      station: station,
      meta: meta,
      status: status,
      track: track,
      play: play,
      playIcon: playIcon,
      mute: mute,
      muteIcon: muteIcon,
      volume: volume,
      volumeValue: volumeValue,
      record: record,
      waveCanvas: waveCanvas,
    };
  }

  /* ------------------------------------------------------------------------ */
  /* Рендер по событиям стора                                                  */
  /* ------------------------------------------------------------------------ */

  function renderStation() {
    const store = ctx.store;
    const station = typeof store.getCurrentStation === "function" ? store.getCurrentStation() : null;
    const playback = store.state.playback || {};
    const labels = (MR.config && MR.config.playbackLabels) || {};
    const status = playback.status || "idle";

    const label = station ? "Полноэкранный плеер: " + station.name : "Полноэкранный плеер";
    nodes.dialog.setAttribute("aria-label", label);

    if (!station) {
      nodes.station.textContent = "Выберите станцию";
      nodes.meta.textContent = "Список станций — в таблице";
      nodes.status.textContent = "";
      nodes.status.setAttribute("data-state", "idle");
      nodes.status.removeAttribute("title");
      nodes.track.hidden = true;
      return;
    }

    nodes.station.textContent = station.name;

    // Содержательная, но минималистичная строка: жанр · качество/источник.
    const bits = [];
    if (station.genre) bits.push(station.genre);
    const source = playback.sourceLabel ||
      (playback.bitrate ? playback.bitrate + " kbps" : "");
    if (source) bits.push(source);
    nodes.meta.textContent = bits.join(" · ") || "Без жанра";

    nodes.status.textContent = labels[status] || "Готов к запуску";
    nodes.status.setAttribute("data-state", status);
    if (status === "error" && playback.error) {
      nodes.status.setAttribute("title", playback.error);
    } else {
      nodes.status.removeAttribute("title");
    }

    const track = MR.nowPlaying && typeof MR.nowPlaying.get === "function"
      ? MR.nowPlaying.get()
      : null;
    if (track && track.stationId === station.id && (track.artist || track.title)) {
      nodes.track.textContent = [track.artist, track.title].filter(Boolean).join(" — ");
      nodes.track.hidden = false;
    } else {
      nodes.track.hidden = true;
    }
  }

  /** ★ текущей станции: та же команда player:favorite, состояние из стора. */
  function renderFavorite() {
    const store = ctx.store;
    const station = typeof store.getCurrentStation === "function" ? store.getCurrentStation() : null;
    const active = Boolean(station && store.state.favorites && store.state.favorites.has(station.id));

    nodes.favorite.disabled = !station;
    nodes.favorite.setAttribute("aria-pressed", String(active));
    nodes.favorite.setAttribute("aria-label", !station
      ? "Нет выбранной станции"
      : active ? "Убрать из избранного" : "Добавить в избранное");
    nodes.favorite.title = !station
      ? "Сначала выберите станцию"
      : active ? "Убрать из избранного (F)" : "Добавить в избранное (F)";

    if (ctx.icons) ctx.icons.set(nodes.favoriteIcon, active ? "starFill" : "star", 18);
  }

  function renderTransport() {
    const playback = ctx.store.state.playback || {};
    const active = Boolean(playback.isPlaying) ||
      playback.status === "connecting" || playback.status === "buffering";

    if (ctx.icons) {
      ctx.icons.set(nodes.playIcon, active ? "pause" : "play", 26);
      ctx.icons.set(nodes.muteIcon, ctx.store.state.muted ? "mute" : "volume", 20);
    }

    nodes.play.setAttribute("aria-label", active ? "Пауза" : "Воспроизвести");
    nodes.play.setAttribute("aria-pressed", String(active));
    nodes.play.title = active ? "Пауза (Space)" : "Воспроизвести (Space)";
    nodes.mute.setAttribute("aria-pressed", String(Boolean(ctx.store.state.muted)));
    nodes.mute.setAttribute("aria-label",
      ctx.store.state.muted ? "Включить звук" : "Выключить звук");
  }

  function renderVolume() {
    const value = Number(ctx.store.state.volume) || 0;
    const level = Math.max(0, Math.min(1, value));
    const percent = Math.round(level * 100);
    nodes.volume.value = String(percent);
    nodes.volume.style.setProperty("--range-progress", percent + "%");
    // 3.22.3: та же симметричная заливка, что и в нижнем плеере.
    nodes.volume.style.setProperty("--range-share", String(level));
    nodes.volumeValue.textContent = percent + "%";
  }

  function renderRecord() {
    const recording = Boolean(MR.recorder && typeof MR.recorder.isRecording === "function" &&
      MR.recorder.isRecording());
    nodes.record.classList.toggle("is-recording", recording);
    nodes.record.setAttribute("aria-pressed", String(recording));
    nodes.record.setAttribute("aria-label",
      recording ? "Остановить запись эфира" : "Записать эфир");
    nodes.record.title = recording
      ? "Остановить запись и сохранить в архив (R)"
      : "Записать эфир (R) — личная копия";
  }

  function render() {
    if (!ctx || !nodes || !isOpenFlag) return;
    renderStation();
    renderFavorite();
    renderTransport();
    renderVolume();
    renderRecord();
  }

  /* ------------------------------------------------------------------------ */
  /* Фон: inert/aria-hidden как в мобильной библиотеке «Пульта»                */
  /* ------------------------------------------------------------------------ */

  function setBackgroundInert(next) {
    const wanted = Boolean(next);
    if (wanted) {
      if (inerted.length || !ctx || !ctx.root) return;
      BACKGROUND_SELECTORS.forEach(function (selector) {
        const node = dom.$(selector, ctx.root);
        if (!node) return;
        inerted.push({
          node: node,
          inert: Boolean(node.inert),
          ariaHidden: node.getAttribute("aria-hidden"),
        });
        node.inert = true;
        node.setAttribute("aria-hidden", "true");
      });
      return;
    }

    inerted.forEach(function (entry) {
      entry.node.inert = entry.inert;
      if (entry.ariaHidden === null || entry.ariaHidden === undefined) {
        entry.node.removeAttribute("aria-hidden");
      } else {
        entry.node.setAttribute("aria-hidden", entry.ariaHidden);
      }
    });
    inerted = [];
  }

  /* ------------------------------------------------------------------------ */
  /* Фокус                                                                     */
  /* ------------------------------------------------------------------------ */

  function focusNode(node) {
    if (!node || typeof node.focus !== "function") return;
    try {
      node.focus({ preventScroll: true });
    } catch (error) {
      node.focus();
    }
  }

  function playerAnchor() {
    return dom.$("#pult-info", ctx && ctx.root) || dom.$("#pult-player", ctx && ctx.root);
  }

  function restoreFocusToPlayer() {
    // Возвращаемся туда, откуда открыли (если узел ещё в документе), иначе —
    // в плеер: обложка #pult-info живёт внутри #pult-player.
    const remembered = lastFocus && lastFocus !== global.document.body &&
      lastFocus.isConnected !== false && typeof lastFocus.focus === "function"
      ? lastFocus
      : null;
    lastFocus = null;
    focusNode(remembered || playerAnchor());
  }

  function dialogFocusables() {
    if (!nodes) return [];
    return Array.prototype.slice.call(
      nodes.dialog.querySelectorAll(FOCUSABLE_SELECTOR)
    ).filter(function (node) {
      return node.getClientRects && node.getClientRects().length > 0;
    });
  }

  function trapTab(event) {
    const items = dialogFocusables();
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const current = global.document.activeElement;

    if (event.shiftKey) {
      if (current === first || !nodes.dialog.contains(current)) {
        event.preventDefault();
        focusNode(last);
      }
    } else if (current === last || !nodes.dialog.contains(current)) {
      event.preventDefault();
      focusNode(first);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Открытие/закрытие                                                         */
  /* ------------------------------------------------------------------------ */

  /**
   * 3.22.4: полоса потока живёт в нижнем плеере; пока оверлей открыт, тот же
   * кадр рисуется в его виджет (#pult-fs-wave). Переключение поверхности —
   * в MR.pult.player.refreshWave(), своего rAF здесь нет.
   */
  function refreshWave() {
    const player = MR.pult && MR.pult.player;
    if (player && typeof player.refreshWave === "function") player.refreshWave();
  }

  function openFullscreen() {
    if (!nodes || isOpenFlag) return false;
    if (MR.modal && MR.modal.hasOpen) return false;
    if (global.document && global.document.hidden) return false;

    isOpenFlag = true;
    gesture = null;
    lastFocus = global.document ? global.document.activeElement : null;

    nodes.dialog.hidden = false;
    nodes.dialog.classList.add("is-open");
    setBackgroundInert(true);
    render();
    focusNode(nodes.close);
    refreshWave();
    return true;
  }

  function closeFullscreen(restoreFocus) {
    gesture = null;
    if (!nodes || !isOpenFlag) {
      setBackgroundInert(false);
      return false;
    }

    isOpenFlag = false;
    nodes.dialog.classList.remove("is-open");
    nodes.dialog.hidden = true;
    setBackgroundInert(false);
    if (restoreFocus !== false) refreshWave();
    if (restoreFocus !== false) restoreFocusToPlayer();
    else lastFocus = null;
    return true;
  }

  function toggle() {
    return isOpenFlag ? closeFullscreen(true) : openFullscreen();
  }

  /* ------------------------------------------------------------------------ */
  /* Жест (pointer events: мышь и touch)                                       */
  /* ------------------------------------------------------------------------ */

  function pointerIdOf(event) {
    const id = Number(event && event.pointerId);
    return Number.isFinite(id) ? id : 1;
  }

  function isInteractiveTarget(target) {
    if (!target || typeof target.closest !== "function") return false;
    return Boolean(target.closest(INTERACTIVE_SELECTOR));
  }

  function startGesture(event, host) {
    if (!nodes || !event) return;
    if (gesture) return; // второй указатель игнорируется
    if (event.isPrimary === false) return;
    // Правая/средняя кнопка мыши жест не начинает; touch всегда button 0.
    if (event.pointerType === "mouse" && Number(event.button) !== 0) return;
    if (isInteractiveTarget(event.target)) return;

    gesture = {
      id: pointerIdOf(event),
      x: Number(event.clientX) || 0,
      y: Number(event.clientY) || 0,
      host: host,
    };
  }

  function onPlayerPointerDown(event) {
    if (isOpenFlag) return;
    startGesture(event, "player");
  }

  function onDialogPointerDown(event) {
    if (!isOpenFlag) return;
    startGesture(event, "dialog");
  }

  function onWindowPointerMove(event) {
    if (!gesture) return;
    if (pointerIdOf(event) !== gesture.id) return;

    const dx = (Number(event.clientX) || 0) - gesture.x;
    const dy = (Number(event.clientY) || 0) - gesture.y;
    const direction = swipeDirection(dx, dy, SWIPE_THRESHOLD);
    if (!direction) return;

    const host = gesture.host;
    gesture = null;
    if (host === "player" && direction === "up") openFullscreen();
    else if (host === "dialog" && direction === "down") closeFullscreen(true);
  }

  /** pointerup/pointercancel/blur/visibilitychange — жест отменяется. */
  function cancelGesture() {
    gesture = null;
  }

  /* ------------------------------------------------------------------------ */
  /* Слушатели                                                                 */
  /* ------------------------------------------------------------------------ */

  function bindEvents() {
    scope.on(dom.$("#pult-player", ctx.root), "pointerdown", onPlayerPointerDown);
    scope.on(nodes.panel, "pointerdown", onDialogPointerDown);

    scope.on(global, "pointermove", onWindowPointerMove);
    scope.on(global, "pointerup", cancelGesture);
    scope.on(global, "pointercancel", cancelGesture);
    scope.on(global, "blur", cancelGesture);
    scope.on(global, "resize", refreshWave);

    scope.on(global.document, "keydown", onDocumentKeydown);
    scope.on(global.document, "visibilitychange", onVisibilityChange);

    scope.on(nodes.dialog, "click", function (event) {
      const closer = event.target && typeof event.target.closest === "function"
        ? event.target.closest("[data-pult-fs-close]")
        : null;
      if (!closer) return;
      event.preventDefault();
      closeFullscreen(true);
    });

    scope.on(nodes.volume, "input", function () {
      if (!ctx || !ctx.store) return;
      ctx.store.setVolume(Number(nodes.volume.value) / 100);
    });

    STORE_EVENTS.forEach(function (name) {
      scope.store(name, render);
    });

    if (MR.layouts && typeof MR.layouts.onChange === "function") {
      scope.add(MR.layouts.onChange(function () {
        closeFullscreen(false);
      }));
    }
  }

  function onDocumentKeydown(event) {
    if (!isOpenFlag || !event) return;
    if (event.defaultPrevented) return;

    if (event.key === "Escape") {
      // Модалка выше — Esc закрывает её, а не оверлей.
      if (MR.modal && MR.modal.hasOpen) return;
      event.preventDefault();
      closeFullscreen(true);
      return;
    }

    if (event.key === "Tab") trapTab(event);
  }

  function onVisibilityChange() {
    cancelGesture();
    if (global.document && global.document.hidden && isOpenFlag) closeFullscreen(false);
  }

  /* ------------------------------------------------------------------------ */
  /* Жизненный цикл                                                            */
  /* ------------------------------------------------------------------------ */

  function init(context) {
    if (scope || nodes) dispose();
    ctx = context || null;
    if (!ctx || !ctx.root || !dom) return;
    if (ctx.store && typeof ctx.store.on !== "function") return;

    nodes = build();
    ctx.root.appendChild(nodes.dialog);
    if (ctx.icons && typeof ctx.icons.apply === "function") ctx.icons.apply(nodes.dialog);

    scope = MR.lifecycle.createScope("pult-player-fullscreen");
    bindEvents();
  }

  function dispose() {
    closeFullscreen(false);
    if (scope) {
      scope.dispose();
      scope = null;
    }
    setBackgroundInert(false);
    if (nodes && nodes.dialog.parentNode) nodes.dialog.parentNode.removeChild(nodes.dialog);
    nodes = null;
    ctx = null;
    isOpenFlag = false;
    gesture = null;
    lastFocus = null;
  }

  Pult.playerFullscreen = {
    init: init,
    dispose: dispose,
    open: openFullscreen,
    close: closeFullscreen,
    toggle: toggle,
    isOpen: function () { return isOpenFlag; },
    // 3.22.4: canvas полосы потока для единственного rAF-цикла «Пульта».
    waveCanvas: function () { return nodes ? nodes.waveCanvas : null; },
    // Чистая геометрия жеста — для регрессионных тестов.
    swipeDirection: swipeDirection,
    SWIPE_THRESHOLD: SWIPE_THRESHOLD,
  };
})(window);
