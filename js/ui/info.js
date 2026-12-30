/**
 * ui/info.js — карточка «Источники и сеть» и кнопка ручной проверки.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;
  const config = MR.config;

  const NETWORK_LABELS = {
    checking: "проверка…",
    online: "онлайн",
    restricted: "ограничена (возможен VPN или фильтр)",
    offline: "офлайн",
  };

  let timer = null;
  let sourcesBox = null;
  /* T12: подписки, таймер и признак активности. */
  let offs = [];
  let active = true;
  let disposed = false;

  function renderNetwork() {
    const network = store.state.network;
    const type = network.effectiveType ? network.effectiveType.toUpperCase() : "неизвестно";
    const downlink = typeof network.downlink === "number" ? " · ≈" + network.downlink + " Мбит/с" : "";

    dom.setText("#info-connection", type + downlink);
    dom.setText("#info-connection-state", NETWORK_LABELS[network.status] || "—");
  }

  /** Список источников текущей станции: битрейт, URL и состояние проверки. */
  function renderSources() {
    if (!sourcesBox) return;

    const station = store.getCurrentStation();
    sourcesBox.innerHTML = "";
    if (!station) {
      sourcesBox.hidden = true;
      return;
    }

    const sources = store.getStationSources(station);
    if (!sources.length) {
      sourcesBox.hidden = true;
      return;
    }

    const health = store.getHealth(station.id);
    const probes = health && Array.isArray(health.sources) ? health.sources : [];
    const order = store.getPlaybackOrder(station);
    const quality = store.state.ui.quality;
    const plan = store.getQualityPlan ? store.getQualityPlan(station) : null;
    const playback = store.state.playback;
    const currentIndex = playback.stationId === station.id && playback.url
      ? sources.findIndex(function (source) { return source.url === playback.url; })
      : -1;

    sourcesBox.hidden = false;
    sourcesBox.appendChild(dom.el("p", {
      class: "info-sources__title",
      text: "Источники станции",
    }));

    const list = dom.el("ul", { class: "info-sources__list" });

    order.forEach(function (index) {
      const source = sources[index];
      const probe = probes[index];
      const isBest = index === order[0];
      const isCurrent = index === currentIndex;
      const overLimit = quality.mode === "limit" && quality.limitKbps > 0 &&
        (source.bitrate || 0) > quality.limitKbps;
      const healthState = !probe ? "unknown" : (probe.ok ? "online" : "offline");
      const healthTitle = !probe
        ? "Ещё не проверялся"
        : (probe.ok ? "Источник отвечает" : "Источник не отвечает");
      const titleParts = [];
      if (quality.mode === "manual" && isBest && quality.manualUrl === source.url) {
        titleParts.push("Выбранный вручную источник.");
      } else if (isBest && quality.mode === "auto") {
        titleParts.push("Лучший по битрейту.");
      } else if (isBest && quality.mode === "limit" && !overLimit) {
        titleParts.push("Лучший в пределах лимита.");
      }
      if (overLimit) {
        titleParts.push("Выше лимита " + quality.limitKbps + " kbps — крайний резерв.");
      }
      titleParts.push(source.url);

      const item = dom.el("li", {
        class: "info-source" + (isBest ? " is-best" : "") + (isCurrent ? " is-current" : "") +
          (overLimit ? " is-over-limit" : ""),
        title: titleParts.join(" "),
      },
        dom.el("span", { class: "info-source__bitrate", text: utils.formatBitrate(source.bitrate) }),
        dom.el("span", { class: "info-source__url mono", text: source.url }),
        isBest && plan && plan.mode === "limit"
          ? dom.el("span", {
              class: "info-source__mark",
              text: overLimit ? "выше лимита" : "лимит",
              title: overLimit
                ? "Источников в пределах лимита нет — источник выше лимита"
                : "В пределах лимита " + quality.limitKbps + " kbps",
            })
          : null,
        dom.el("span", {
          class: "health-dot",
          "data-health": healthState,
          role: "img",
          title: healthTitle,
          "aria-label": healthTitle,
        })
      );

      list.appendChild(item);
    });

    sourcesBox.appendChild(list);
  }

  /**
   * Индикатор режима качества и текущего выбора (F2) в карточке
   * «Источники и сеть». Показывает режим, лимит или выбранный источник
   * и предупреждение, когда станции придётся выйти за лимит.
   */
  function renderQuality() {
    const node = dom.$("#info-quality");
    if (!node) return;

    const quality = store.state.ui.quality;
    const station = store.getCurrentStation();

    if (quality.mode === "auto") {
      node.textContent = "Лучшее (без ограничений)";
      node.title = "Источники пробуются по убыванию битрейта.";
      return;
    }

    if (quality.mode === "limit") {
      let text = "Лимит " + quality.limitKbps + " kbps";
      if (station) {
        const plan = store.getQualityPlan ? store.getQualityPlan(station) : null;
        if (plan && plan.mode === "limit") {
          if (plan.overLimitOnly) {
            const best = plan.overLimit.length
              ? Math.min.apply(null, plan.overLimit.map(function (source) { return source.bitrate || 0; }))
              : 0;
            text = "Лимит " + quality.limitKbps + " kbps · выше лимита (" + (best ? best + " kbps" : "нет данных") + ")";
            node.title = "У станции нет источников в пределах лимита — при запуске прозвучит предупреждение, поток будет выше лимита.";
          } else if (plan.inLimit.length) {
            text = "Лимит " + quality.limitKbps + " kbps";
            node.title = "В пределах лимита доступно источников: " + plan.inLimit.length + ".";
          }
        }
      }
      node.textContent = text;
      return;
    }

    // Ручной режим.
    if (!station) {
      node.textContent = "Ручной (станция не выбрана)";
      node.title = "Включите станцию — её источник можно закрепить в настройках «Качество».";
      return;
    }
    if (!quality.manualUrl) {
      node.textContent = "Ручной (источник не выбран)";
      node.title = "Выберите источник станции в настройках «Качество».";
      return;
    }
    const sources = store.getStationSources(station);
    const known = sources.some(function (source) { return source.url === quality.manualUrl; });
    if (!known) {
      node.textContent = "Ручной (источник сброшен)";
      node.title = "Выбранный источник больше не принадлежит станции — действует обычный порядок.";
      return;
    }
    const source = sources.find(function (item) { return item.url === quality.manualUrl; });
    const bitrate = utils.formatBitrate(source.bitrate);
    node.textContent = "Ручной · " + bitrate;
    node.title = "Воспроизведение идёт с выбранного источника, пока он доступен: " + quality.manualUrl;
  }

  function renderPlayback() {
    const playback = store.state.playback;
    const station = store.getCurrentStation();
    const labels = config.playbackLabels;

    dom.setText("#info-source", playback.url || "—");
    const sourceNode = dom.$("#info-source");
    if (sourceNode) sourceNode.title = playback.url || "";

    const bitrateNode = dom.$("#info-bitrate");
    if (bitrateNode) {
      if (!station) {
        bitrateNode.textContent = "—";
        bitrateNode.title = "";
      } else {
        const isCurrent = playback.stationId === station.id &&
          Boolean(playback.url) && playback.status !== "idle";
        bitrateNode.textContent = utils.formatBitrate(
          isCurrent ? playback.bitrate : store.getStationBitrate(station)
        );
        bitrateNode.title = isCurrent
          ? "Битрейт текущего источника"
          : "Максимальный битрейт среди источников станции";
      }
    }

    const status = labels[playback.status] || playback.status;
    const sourceNote = playback.sourceLabel ? " · " + playback.sourceLabel : "";
    const errorNote = playback.error ? " · " + playback.error : "";
    dom.setText("#info-playback", status + sourceNote + errorNote);

    renderQuality();
    renderSources();
  }

  function renderHealth() {
    const summary = store.getHealthSummary();
    const progress = store.state.healthProgress;

    if (progress.running) {
      dom.setText(
        "#info-health",
        "проверка: " + progress.stationsDone + " из " + progress.stationsTotal + " " +
        utils.pluralRu(progress.stationsTotal, "stationGen")
      );
      return;
    }

    if (summary.checked === 0) {
      dom.setText("#info-health", "ещё не проверялись");
      return;
    }

    const parts = [
      summary.online + " онлайн",
      summary.fallbackOnly + " только резерв",
      summary.offline + " недоступно",
    ];

    dom.setText(
      "#info-health",
      parts.join(" · ") + " · " + utils.formatRelative(progress.finishedAt || Date.now())
    );
  }

  function renderBusy() {
    const station = store.getCurrentStation();
    const running = Boolean(
      station &&
      MR.health &&
      typeof MR.health.isStationCheckRunning === "function" &&
      MR.health.isStationCheckRunning(station.id)
    );
    const button = dom.$("#recheck-btn");
    if (button) {
      button.setAttribute("aria-busy", String(running));
      // Без текущей станции проверять нечего; во время своей проверки кнопка
      // не должна запускать второй прогон.
      button.disabled = !station || running;
    }
    dom.setText("#recheck-label", running ? "Проверка…" : "Проверить сейчас");
  }

  function renderAll() {
    renderNetwork();
    renderPlayback();
    renderHealth();
    renderBusy();
  }

  function init() {
    sourcesBox = dom.$("#info-sources");

    MR.commands.register("health:check", function () {
      MR.health.run({ manual: true });
    });

    // Кнопка панели «Источники и сеть»: проверяем все источники ТЕКУЩЕЙ
    // станции (включая резервы), а не всю коллекцию. Пункт меню остаётся
    // на health:check (все станции).
    MR.commands.register("health:check-station", function () {
      const station = store.getCurrentStation();
      if (!station) {
        MR.toast.info("Нет станции для проверки.");
        return;
      }
      MR.health.checkStationNow(station.id);
    });

    subscribeStore();

    renderAll();

    // Обновляем «5 мин назад», пока вкладка открыта; в минималистичном
    // режиме панель скрыта — таймер останавливаем.
    syncTimer();
  }

  function subscribeStore() {
    if (offs.length) return;
    offs.push(store.on("network", renderNetwork));
    offs.push(store.on("playback", function () {
      renderPlayback();
      renderBusy();
    }));
    offs.push(store.on("stations", function () {
      renderPlayback();
      renderBusy();
    }));
    offs.push(store.on("ui", function () {
      renderPlayback();
      renderBusy();
      syncTimer();
    }));
    offs.push(store.on("health", function () {
      renderHealth();
      renderSources();
    }));
    offs.push(store.on("health:progress", function () {
      renderHealth();
    }));
    offs.push(store.on("health:station-check", function () {
      renderBusy();
    }));
  }

  function unsubscribeStore() {
    offs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    offs = [];
  }

  /**
   * T12: false — снять подписки и остановить 60-секундный таймер;
   * true — вернуть подписки, отрисовать один раз и перезапустить таймер.
   */
  function setActive(next) {
    const value = Boolean(next);
    if (disposed || value === active) return;
    active = value;
    if (!value) {
      unsubscribeStore();
      if (timer) clearInterval(timer);
      timer = null;
      return;
    }
    subscribeStore();
    renderAll();
    syncTimer();
  }

  function syncTimer() {
    if (!active) {
      if (timer) clearInterval(timer);
      timer = null;
      return;
    }
    const perf = Boolean(store && typeof store.isPerfModeActive === "function" &&
      store.isPerfModeActive());
    if (perf) {
      if (timer) clearInterval(timer);
      timer = null;
      return;
    }
    if (timer) return;
    timer = setInterval(function () {
      if (document.visibilityState === "visible") renderHealth();
    }, 60000);
  }

  function dispose() {
    disposed = true;
    unsubscribeStore();
    if (timer) clearInterval(timer);
    timer = null;
  }

  MR.infoUI = {
    init: init,
    render: renderAll,
    dispose: dispose,
    setActive: setActive,
  };
})(window);
