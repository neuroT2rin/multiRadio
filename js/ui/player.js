/**
 * ui/player.js — карточка плеера: информация о станции, управление, громкость.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;

  // Колесо мыши над блоком громкости: шаг, нормализация дельты, троттлинг.
  const WHEEL_STEP = 0.05;
  const WHEEL_NOTCH_PX = 120;
  const WHEEL_LINE_PX = 16;
  const WHEEL_PAGE_PX = 400;
  const WHEEL_THROTTLE_MS = 40;
  const WHEEL_HINT_MS = 850;
  const WHEEL_ACC_LIMIT = WHEEL_NOTCH_PX * 2;

  let card = null;
  let playIcon = null;
  let volumeInput = null;
  let volumeValue = null;
  let muteButton = null;
  let favoriteButton = null;
  let favoriteIcon = null;
  let favoriteLabel = null;
  let miniHint = null;
  let volumeControl = null;
  let wheelHint = null;
  let wheelAccumulator = 0;
  let wheelLastStepAt = 0;
  let wheelHintTimer = 0;
  let trackLine = null;
  /* T12: подписки карточки плеера, снимаемые при заморозке. */
  let offs = [];
  let active = true;

  function bitrateText(station) {
    if (!station) return "— kbps";

    const playback = store.state.playback;
    const isCurrent = Boolean(
      station && playback.stationId === station.id && playback.url && playback.status !== "idle"
    );
    if (isCurrent) return utils.formatBitrate(playback.bitrate);

    const values = store.getStationSources(station)
      .map(function (source) { return source.bitrate; })
      .filter(Boolean);
    if (!values.length) return "— kbps";

    const max = Math.max.apply(null, values);
    const unique = Array.from(new Set(values));
    return unique.length > 1 ? "до " + max + " kbps" : max + " kbps";
  }

  /**
   * F1: строка «Исполнитель — Трек» под названием станции. Данные —
   * services/now-playing.js; подпись показывается только для той же
   * станции, что сейчас в плеере. Пустая строка скрывается (`hidden`).
   */
  function renderTrack() {
    if (!trackLine) return;

    const signature = MR.nowPlaying ? MR.nowPlaying.get() : null;
    const station = store.getCurrentStation();
    const stationId = station ? station.id : null;

    const matchesStation = Boolean(
      signature && stationId && signature.stationId === stationId &&
      (signature.artist || signature.title)
    );

    if (!matchesStation) {
      trackLine.hidden = true;
      trackLine.textContent = "";
      return;
    }

    const text = [signature.artist, signature.title]
      .filter(Boolean)
      .join(" — ");
    trackLine.textContent = text;
    trackLine.hidden = false;
    trackLine.title = text;
  }

  function renderStation() {
    const station = store.getCurrentStation();
    const playback = store.state.playback;

    dom.setText("#station-name", station ? station.name : "Выберите станцию");
    dom.setText("#station-genre", station ? station.genre : "Список станций — ниже");
    dom.setText("#player-art-emoji", station ? station.emoji : "📻");

    const bitrateChip = dom.$("#station-bitrate-chip");
    if (bitrateChip) {
      bitrateChip.textContent = bitrateText(station);
      const active = Boolean(
        station && playback.stationId === station.id && playback.url && playback.status !== "idle"
      );
      bitrateChip.title = active
        ? "Битрейт текущего источника"
        : "Максимальный битрейт среди источников станции";
    }

    const sourceChip = dom.$("#station-source-chip");
    if (sourceChip) {
      const label = playback.sourceLabel || "источник: —";
      sourceChip.textContent = station ? (playback.sourceLabel || "источник: —") : "источник: —";
      sourceChip.title = station && playback.url ? playback.url : label;
    }

    card.classList.toggle("is-playing", Boolean(playback.isPlaying));
    renderTrack();
    renderFavorite();
  }

  /** Кнопка ★ в карточке плеера: избранное для текущей станции. */
  function renderFavorite() {
    if (!favoriteButton) return;

    const station = store.getCurrentStation();
    const isFavorite = Boolean(station && store.state.favorites.has(station.id));

    favoriteButton.hidden = !station;
    favoriteButton.setAttribute("aria-pressed", String(isFavorite));
    favoriteButton.title = isFavorite
      ? "Убрать станцию из избранного (F)"
      : "Добавить станцию в избранное (F)";
    favoriteButton.setAttribute("aria-label", isFavorite
      ? "Убрать станцию из избранного"
      : "Добавить станцию в избранное");
    if (favoriteIcon) favoriteIcon.textContent = isFavorite ? "★" : "☆";
    if (favoriteLabel) favoriteLabel.textContent = isFavorite ? "В избранном" : "В избранное";
  }

  function toggleCurrentFavorite() {
    const station = store.getCurrentStation();
    if (!station) {
      MR.toast.info("Сначала включите станцию — тогда её можно добавить в избранное.");
      return;
    }
    const added = store.toggleFavorite(station.id);
    MR.toast.success(added
      ? "Станция «" + station.name + "» добавлена в избранное."
      : "Станция «" + station.name + "» убрана из избранного.");
  }

  function renderControls() {
    const playback = store.state.playback;
    const active = playback.isPlaying || playback.status === "connecting" || playback.status === "buffering";

    if (playIcon) playIcon.textContent = active ? "⏸" : "▶";
    const button = dom.$("#play-pause-btn");
    if (button) {
      button.setAttribute("aria-label", active ? "Пауза" : "Воспроизвести");
      button.classList.toggle("is-active", Boolean(playback.isPlaying));
    }
  }

  function renderVolume() {
    const percent = Math.round(store.state.volume * 100);
    const muted = store.state.muted;

    if (volumeInput) {
      volumeInput.value = String(percent);
      volumeInput.style.setProperty("--range-progress", percent + "%");
      volumeInput.setAttribute("aria-valuetext", percent + "%");
    }
    if (volumeValue) volumeValue.textContent = percent + "%";
    if (wheelHint) wheelHint.textContent = percent + "%";

    if (muteButton) {
      muteButton.setAttribute("aria-pressed", String(muted));
      muteButton.setAttribute("aria-label", muted ? "Включить звук" : "Выключить звук");
      dom.setText("#mute-icon", muted || percent === 0 ? "🔇" : (percent < 45 ? "🔈" : "🔊"));
    }
  }

  /**
   * Нормализует deltaY колеса в пиксели: pixels · lines ×16 · pages ×400.
   * Возвращает 0 для горизонтальной прокрутки и непригодных значений.
   */
  function normalizeWheelDelta(event) {
    const delta = Number(event.deltaY);
    if (!Number.isFinite(delta) || delta === 0) return 0;

    if (event.deltaMode === 1) return delta * WHEEL_LINE_PX;
    if (event.deltaMode === 2) return (delta > 0 ? 1 : -1) * WHEEL_PAGE_PX;
    return delta;
  }

  function ensureWheelHint() {
    if (wheelHint && wheelHint.parentNode === volumeControl) return wheelHint;

    wheelHint = dom.el("span", {
      class: "volume-wheel-hint",
      attrs: { "aria-hidden": "true" },
      text: Math.round(store.state.volume * 100) + "%",
    });
    volumeControl.appendChild(wheelHint);
    return wheelHint;
  }

  function hideWheelFeedback() {
    wheelHintTimer = 0;
    wheelAccumulator = 0; // жест закончился — не копим дельту между прокрутками
    if (volumeControl) volumeControl.classList.remove("is-wheeling");
    if (wheelHint) wheelHint.classList.remove("is-visible");
  }

  function showWheelFeedback() {
    if (!volumeControl) return;

    const hint = ensureWheelHint();
    hint.textContent = Math.round(store.state.volume * 100) + "%";
    hint.classList.add("is-visible");
    volumeControl.classList.add("is-wheeling");

    if (wheelHintTimer) clearTimeout(wheelHintTimer);
    wheelHintTimer = setTimeout(hideWheelFeedback, WHEEL_HINT_MS);
  }

  /** Колесо над блоком громкости: 5% за деление, мелкие дельты копятся. */
  function onVolumeWheel(event) {
    if (!volumeControl) return;

    const delta = normalizeWheelDelta(event);
    if (!delta) return;
    if (event.ctrlKey) return; // Ctrl+колесо — масштаб браузера

    // Курсор над блоком громкости — прокрутку страницы забираем себе.
    event.preventDefault();

    wheelAccumulator = utils.clamp(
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

    const next = utils.clamp(store.state.volume - sign * WHEEL_STEP, 0, 1);
    if (next === store.state.volume) return;

    if (store.state.muted) {
      store.toggleMute();
      MR.toast.success("Звук включён", { timeout: 1800 });
    }
    store.setVolume(next);
  }

  function renderCompatHint() {
    if (!miniHint) return;
    if (store.state.ui.compatMode) {
      miniHint.textContent = "режим совместимости · без спектра";
    } else {
      miniHint.textContent = "визуализация потока";
    }
  }

  /**
   * Интерактивный элемент: пробел на нём — часть его собственного поведения
   * (кнопка нажимается, в поле печатается), плееру перехватывать не нужно.
   */
  function isInteractiveTarget(target) {
    if (!target) return false;
    const tag = target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ||
        tag === "BUTTON" || tag === "A") return true;
    if (target.isContentEditable) return true;
    return typeof target.getAttribute === "function" &&
      target.getAttribute("role") === "button";
  }

  function init() {
    card = dom.$(".player-card");
    playIcon = dom.$("#play-pause-icon");
    volumeInput = dom.$("#volume");
    volumeValue = dom.$("#volume-value");
    muteButton = dom.$("#mute-btn");
    favoriteButton = dom.$("#player-favorite-btn");
    favoriteIcon = dom.$("#player-favorite-icon");
    favoriteLabel = dom.$("#player-favorite-label");
    miniHint = dom.$("#mini-hint");
    if (!card) return;
    trackLine = dom.$("#station-track");
    volumeControl = dom.$(".volume-control", card);

    MR.commands.registerMany({
      "playback:toggle": function () { MR.audio.toggle(); },
      "playback:stop": function () { MR.audio.stop(); },
      "playback:next": function () { MR.audio.next(); },
      "playback:prev": function () { MR.audio.prev(); },
      "playback:random": function () {
        // B28: станцию выбирает MR.audio.random() из пула активной панели
        // (пул не меняем). Здесь после смены — прокрутка списка к выбранной
        // строке через маршрут активного представления; названия компоновок
        // общему модулю неизвестны.
        const before = store.state.playback.stationId;
        MR.audio.random();
        const stationId = store.state.playback.stationId;
        if (!stationId || stationId === before) return;
        if (MR.layouts && typeof MR.layouts.route === "function") {
          MR.layouts.route("scrollToStation", stationId);
        }
      },
      "playback:mute": function () { store.toggleMute(); },
      "player:favorite": function () { toggleCurrentFavorite(); },
    });

    if (volumeInput) {
      volumeInput.title = "Громкость: колесо мыши при наведении, клавиши = / + и −";
      volumeInput.addEventListener("input", function (event) {
        store.setVolume(Number(event.target.value) / 100);
      });
    }

    if (volumeControl) {
      volumeControl.addEventListener("wheel", onVolumeWheel, { passive: false });
    }

    document.addEventListener("keydown", function (event) {
      // Одиночный Space без модификаторов переключает эфир. Согласовано с
      // ui/shortcuts.js: он тоже не знает Space, а модификаторы (Ctrl/Alt/Meta)
      // там не перехватываются — и здесь не перехватываем.
      if (event.code !== "Space") return;
      if (event.ctrlKey || event.altKey || event.metaKey) return; // системное сочетание
      if (event.isComposing || event.keyCode === 229) return;     // ввод через IME
      if (event.defaultPrevented) return;                         // уже обработано (пробелы в UI)
      if (event.repeat) return;                                   // удержание — один раз

      if (isInteractiveTarget(event.target)) return;
      if (MR.modal.hasOpen) return;

      event.preventDefault();
      MR.audio.toggle();
    });

    subscribeStore();

    renderStation();
    renderControls();
    renderVolume();
    renderCompatHint();
    renderTrack();
  }

  function subscribeStore() {
    if (offs.length) return;
    offs.push(store.on("playback", function () {
      renderStation();
      renderControls();
    }));
    offs.push(store.on("stations", function () {
      renderStation();
      renderControls();
    }));
    offs.push(store.on("favorites", renderFavorite));
    offs.push(store.on("playback", renderFavorite));
    offs.push(store.on("volume", renderVolume));
    offs.push(store.on("ui", renderCompatHint));
    if (MR.nowPlaying) offs.push(store.on("nowplaying", renderTrack));
  }

  function unsubscribeStore() {
    offs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    offs = [];
  }

  /**
   * T12: false — снять подписки скрытой карточки; true — вернуть и один раз
   * отрисовать. Глобальная клавиша Space остаётся: она общая для компоновок.
   */
  function setActive(next) {
    const value = Boolean(next);
    if (value === active) return;
    active = value;
    if (!value) {
      unsubscribeStore();
      return;
    }
    subscribeStore();
    renderStation();
    renderControls();
    renderVolume();
    renderCompatHint();
    renderTrack();
  }

  MR.playerUI = {
    init: init,
    setActive: setActive,
    render: function () {
      renderStation();
      renderControls();
      renderVolume();
      renderCompatHint();
      renderTrack();
    },
  };
})(window);
