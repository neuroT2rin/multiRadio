/**
 * ui/header.js — статус сети, статус плеера и полоса проверки станций.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;

  const NETWORK_STATES = {
    checking: { text: "Сеть: проверка…", state: "pending" },
    online: { text: "Сеть: онлайн", state: "online" },
    restricted: { text: "Сеть: ограничена", state: "restricted" },
    offline: { text: "Сеть: офлайн", state: "offline" },
  };

  const PLAYBACK_STATES = {
    idle: "Готов к запуску",
    connecting: "Подключение…",
    buffering: "Буферизация…",
    playing: "Играет",
    paused: "Пауза",
    error: "Ошибка потока",
    blocked: "Нужен клик",
  };

  const BASE_TITLE = "MultiRadio — многофункциональное интернет-радио";
  let hideTimer = null;
  /* T12: полные подписки «Карточек» и лёгкая подписка на заголовок вкладки. */
  let offs = [];
  let titleOffs = [];
  let active = true;

  /**
   * №1: в компоновке «Пульт» fixed-полоса проверки не показывается —
   * вместо неё индикатор в строке состояния #pult-status
   * (js/ui/pult/player.js, renderCheck). T13: признак — capability
   * inlineHealthProgress активного адаптера (false у «Пульта»).
   * Без активного адаптера (ранняя загрузка) полоса остаётся доступной.
   */
  function inlineHealthProgress() {
    const layouts = MR.layouts;
    if (!layouts || typeof layouts.capabilities !== "function" ||
        typeof layouts.active !== "function" || !layouts.active()) return true;
    return layouts.capabilities().inlineHealthProgress !== false;
  }

  /**
   * B4: версия приложения в подвале (#footer-version). Достаточно один раз
   * при загрузке — версия в рамках сессии не меняется.
   */
  function renderFooterVersion() {
    dom.setText("#footer-version", "v" + MR.config.version);
  }

  /**
   * B4: активная fixed-полоса проверки (B1) перекрывает подвал при
   * прокрутке в самый низ. Класс body.is-checking добавляет футеру нижний
   * отступ (css/layouts/base.css), чтобы контент оставался читаем; полоса при
   * этом по-прежнему не перехватывает клики (pointer-events: none).
   */
  function setBodyChecking(active) {
    const body = global.document && global.document.body;
    if (!body || !body.classList) return;
    body.classList.toggle("is-checking", Boolean(active));
  }

  function renderNetwork(network) {
    const badge = dom.$("#network-badge");
    if (!badge) return;

    const current = network || store.state.network || {};
    const state = NETWORK_STATES[current.status] || NETWORK_STATES.checking;
    dom.setText("#network-badge-text", state.text);
    badge.dataset.state = state.state;

    const details = [];
    if (current.effectiveType) details.push("тип: " + current.effectiveType.toUpperCase());
    if (typeof current.downlink === "number") details.push("≈" + current.downlink + " Мбит/с");
    if (current.status === "restricted") details.push("возможен VPN или фильтр");
    badge.title = details.length ? details.join(" · ") : "Состояние сети";
  }

  function updateTitle(playback) {
    const station = store.getCurrentStation();
    if (station && (playback.status === "playing" || playback.status === "buffering" || playback.status === "paused")) {
      const icon = playback.status === "paused" ? "⏸" : "▶";
      document.title = icon + " " + station.name + " — MultiRadio";
    } else {
      document.title = BASE_TITLE;
    }
  }

  function renderPlayback(playback) {
    const badge = dom.$("#stream-status");
    if (!badge) return;

    const current = playback || store.state.playback;
    const label = PLAYBACK_STATES[current.status] || PLAYBACK_STATES.idle;
    badge.textContent = label;
    badge.dataset.state = current.status;
    badge.title = current.error ? "Ошибка: " + current.error : label;

    updateTitle(current);
  }

  function renderProgress(progress) {
    const container = dom.$("#health-progress");
    const fill = dom.$("#health-progress-fill");
    const label = dom.$("#health-progress-label");
    if (!container || !fill || !label) return;

    // emitAll() приходит без payload — берём текущий прогресс из стора.
    progress = progress || store.state.healthProgress;

    // №1: «Пульт» показывает собственный индикатор в #pult-status
    // (js/ui/pult/player.js). Полоса здесь не активируется: гоним её в
    // закрытое состояние и уходим — классы/timer не трогаем, чтобы возврат
    // в «Карточки» восстановил полосу по следующему событию health:progress.
    if (!inlineHealthProgress()) {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
      container.classList.remove("is-active");
      container.hidden = true;
      setBodyChecking(false);
      return;
    }

    const total = progress.total || 0;
    const done = utils.clamp(progress.done || 0, 0, total || 0);
    const percent = total > 0 ? Math.round((done / total) * 100) : 0;

    if (progress.running) {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }

      setBodyChecking(true);

      if (container.hidden) {
        container.hidden = false;
        requestAnimationFrame(function () { container.classList.add("is-active"); });
      } else {
        container.classList.add("is-active");
      }

      fill.style.width = percent + "%";

      const stationsDone = progress.stationsDone || 0;
      const stationsTotal = progress.stationsTotal || 0;
      // Роль status + aria-live: живая область объявляет и прогресс,
      // и итог проверки. Подпись компактная — на 390px треку остаётся место.
      const text = "Проверка станций · " + stationsDone + "/" + stationsTotal;
      label.textContent = text;
      return;
    }

    if (!progress.finishedAt) return;

    fill.style.width = "100%";

    const summary = store.getHealthSummary();
    const text = "Проверено " + progress.stationsTotal + " " +
      utils.pluralRu(progress.stationsTotal, "station") + " · " +
      summary.online + " онлайн";
    label.textContent = text;

    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(function () {
      hideTimer = null;
      if (store.state.healthProgress.running) return;
      container.classList.remove("is-active");
      // Полоса уходит — подвал больше не нуждается в запасе снизу (B4).
      setBodyChecking(false);
      setTimeout(function () {
        if (!store.state.healthProgress.running) container.hidden = true;
      }, 320);
    }, 1500);
  }

  function init() {
    subscribeFull();

    renderNetwork(store.state.network);
    renderPlayback(store.state.playback);
    renderProgress(store.state.healthProgress);
    renderFooterVersion();
  }

  function subscribeFull() {
    if (offs.length) return;
    offs.push(store.on("network", renderNetwork));
    offs.push(store.on("playback", renderPlayback));
    offs.push(store.on("stations", function () { updateTitle(store.state.playback); }));
    offs.push(store.on("health:progress", renderProgress));
    // №1: компоновка может смениться посреди прогона — полоса обязана
    // уйти (или вернуться) сразу, не дожидаясь следующего шага проверки.
    offs.push(store.on("ui", function () {
      if (store.state.healthProgress.running) renderProgress(store.state.healthProgress);
    }));
  }

  function unsubscribeFull() {
    offs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    offs = [];
  }

  /** В фоне остаётся только заголовок вкладки: он общий для обеих компоновок. */
  function subscribeTitle() {
    if (titleOffs.length) return;
    titleOffs.push(store.on("playback", function (playback) {
      updateTitle(playback || store.state.playback);
    }));
    titleOffs.push(store.on("stations", function () { updateTitle(store.state.playback); }));
  }

  function unsubscribeTitle() {
    titleOffs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    titleOffs = [];
  }

  /**
   * T12: false — снять подписки скрытой шапки (заголовок вкладки остаётся);
   * true — вернуть подписки и один раз отрисовать шапку.
   */
  function setActive(next) {
    const value = Boolean(next);
    if (value === active) return;
    active = value;
    if (!value) {
      unsubscribeFull();
      subscribeTitle();
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
      return;
    }
    unsubscribeTitle();
    subscribeFull();
    renderNetwork(store.state.network);
    renderPlayback(store.state.playback);
    renderProgress(store.state.healthProgress);
    renderFooterVersion();
  }

  MR.headerUI = {
    init: init,
    setActive: setActive,
  };
})(window);
