/**
 * ui/equalizer.js — 10 полос, предусиление (P0), пресеты и живые индикаторы
 * энергии. Индикаторы обновляет общий цикл визуализации (visualizer/index.js),
 * чтобы не запускать второй requestAnimationFrame.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const defaults = MR.defaults;

  let presetsBar = null;
  let controls = null;
  let hint = null;
  let saveRow = null;
  let nameInput = null;
  let saveError = null;
  let saveButton = null;
  let sliders = [];
  let meters = [];
  let valueLabels = [];
  let presetButtons = [];
  let presetsSignature = "";
  /** Ползунок предусиления (P0): #eq-preamp и его подпись значения. */
  let preampSlider = null;
  let preampValue = null;
  /** Кнопки сброса режима совместимости: шапка EQ и действия модалки «Пульта». */
  let compatResetButtons = [];
  /**
   * №18: станция, для которой уже показан тост о доступном эквалайзере
   * (compat включён, но не авто-CORS-фолбэком для этой станции). Повторные
   * события playing (буферизация → снова playing) не должны спамить тостом.
   */
  let eqOfferStationId = null;
  /** №18: подписка на событие playback (снимается в dispose). */
  let playbackOff = null;

  function appendPresetButton(key, label, custom) {
    const button = dom.el("button", {
      class: "eq-preset" + (custom ? " eq-preset--custom" : ""),
      type: "button",
      "data-preset": key,
      "aria-pressed": "false",
      text: label,
      title: custom ? "Мой пресет" : label,
      onClick: function () {
        store.applyEqPreset(key);
      },
    });
    presetButtons.push(button);

    if (!custom) {
      presetsBar.appendChild(button);
      return;
    }

    const remove = dom.el("button", {
      class: "eq-preset__remove",
      type: "button",
      text: "×",
      attrs: {
        "aria-label": "Удалить пресет «" + label + "»",
        title: "Удалить свой пресет",
      },
      onClick: function () {
        if (store.removeEqPreset(key)) {
          MR.toast.info("Пресет «" + label + "» удалён.");
        }
      },
    });
    presetsBar.appendChild(dom.el("span", { class: "eq-preset-wrap" }, button, remove));
  }

  function buildPresets() {
    if (!presetsBar) return;
    presetsBar.textContent = "";
    presetButtons = [];

    Object.keys(defaults.eqPresets).forEach(function (key) {
      const preset = defaults.eqPresets[key];
      appendPresetButton(key, preset.label, false);
    });

    store.state.eqCustomPresets.forEach(function (preset) {
      appendPresetButton(preset.id, preset.name, true);
    });
  }

  function presetsKey() {
    return store.state.eqCustomPresets.map(function (preset) {
      return preset.id + ":" + preset.name;
    }).join("|");
  }

  function buildControls() {
    controls.innerHTML = "";
    sliders = [];
    meters = [];
    valueLabels = [];

    defaults.eqBands.forEach(function (band, index) {
      const slider = dom.el("input", {
        type: "range",
        class: "eq-band__slider",
        min: "-20",
        max: "20",
        step: "1",
        value: "0",
        "aria-label": "Полоса " + band.label,
        "aria-valuetext": "0 дБ",
        "data-band": String(index),
        title: "Двойной клик — сбросить полосу в 0 дБ",
      });

      const meterFill = dom.el("span", { class: "eq-meter__fill" });
      const meter = dom.el("span", { class: "eq-meter", "aria-hidden": "true" }, meterFill);

      const value = dom.el("span", { class: "eq-band__value", text: "0" });

      const wrapper = dom.el("div", { class: "eq-band" },
        dom.el("span", { class: "eq-band__label", text: band.label }),
        dom.el("div", { class: "eq-band__control" }, slider, meter),
        value
      );

      slider.addEventListener("input", function (event) {
        store.setEqGain(index, Number(event.target.value));
      });

      // Двойной клик по полосе сбрасывает только её в 0 дБ.
      slider.addEventListener("dblclick", function () {
        if (slider.disabled) return;
        if ((store.state.eqGains[index] || 0) === 0) return;
        if (store.setEqGain(index, 0)) {
          MR.toast.info("Полоса «" + band.label + "» сброшена в 0 дБ.", { timeout: 2000 });
        }
      });

      controls.appendChild(wrapper);
      sliders.push(slider);
      meters.push(meterFill);
      valueLabels.push(value);
    });
  }

  function build() {
    buildPresets();
    presetsSignature = presetsKey();
    buildControls();
    update();
  }

  /** «−3.0 дБ» / «0.0 дБ»: типографский минус, один знак после запятой. */
  function formatPreamp(value) {
    const numeric = Number(value) || 0;
    const text = Math.abs(numeric).toFixed(1);
    return (numeric < 0 ? "−" : "") + text + " дБ";
  }

  /**
   * Ползунок предусиления (P0): применяется через store.setEqPreamp
   * тем же способом, что и полосы, — стор дедуплицирует повторные значения
   * и сохраняет снимок со встроенным debounce 300 мс.
   */
  function onPreampInput(event) {
    if (preampSlider && preampSlider.disabled) return;
    store.setEqPreamp(Number(event.target.value));
  }

  /** Двойной клик по предусилению возвращает 0 дБ. */
  function onPreampDblClick() {
    if (preampSlider.disabled) return;
    if ((Number(store.state.eqPreamp) || 0) === 0) return;
    if (store.setEqPreamp(0) === 0) {
      MR.toast.info("Предусиление сброшено в 0 дБ.", { timeout: 2000 });
    }
  }

  /* ---------------------------------------------------------------------- */
  /* №18: тост о доступном эквалайзере в режиме совместимости.               */
  /* ---------------------------------------------------------------------- */

  /**
   * Можно ли для играющей станции предложить включить поддержку Web Audio:
   * compat-режим включён, станция играет, но сама его не вызвала (её запуск
   * не падал по CORS — иначе предложение нечестно), граф ещё не собран и
   * не отказал навсегда. В производительном режиме EQ скрыт — не предлагаем.
   */
  function eqOfferEligible(playback) {
    if (!playback || playback.status !== "playing" || !playback.stationId) return false;
    if (store.isPerfModeActive()) return false;
    if (!store.state.ui.compatMode) return false;

    const audio = MR.audio;
    if (!audio) return false;
    if (!audio.isCompat) return false;
    if (audio.isGraphReady) return false;
    if (audio.isGraphFailed) return false;
    if (audio.autoCompatStationId === playback.stationId) return false;
    return true;
  }

  /**
   * Событие playback: станция зазвучала в compat-режиме — предлагаем
   * включить поддержку эквалайзера. Один тост на станцию (eqOfferStationId):
   * транзиентные buffering → playing не спамят, новая станция получает свой
   * тост. Смена станции/сброс compat сбрасывают флаг.
   */
  function onPlaybackForEqOffer(payload) {
    const playback = payload || store.state.playback;
    if (playback.status !== "playing" || !playback.stationId) return;
    if (eqOfferStationId === playback.stationId) return;
    if (!eqOfferEligible(playback)) return;

    eqOfferStationId = playback.stationId;
    MR.toast.info("Для этой станции доступен эквалайзер", {
      timeout: 9000,
      action: {
        label: "Включить поддержку",
        onClick: enableEqSupport,
      },
    });
  }

  /**
   * Действие «Включить поддержку» из тоста №18: тот же путь, что команда
   * `eq:compat-reset` (B21) — гейт compatMode и store.setCompatMode(false).
   * audio.js по событию ui пересобирает граф и перезапускает играющую
   * станцию тем же источником (applyCompatMode(false, {restart: true})),
   * поэтому звук не обрывается «в никуда», а на миг переподключается —
   * иначе граф Web Audio для элемента собрать нельзя.
   */
  function enableEqSupport() {
    if (!store.state.ui.compatMode) return;
    store.setCompatMode(false);
    MR.toast.info(
      "Совместимый режим выключен — Web Audio собирается заново, звук на миг переподключится."
    );
  }

  function updatePreamp() {
    if (!preampSlider) return;
    const value = Number(store.state.eqPreamp) || 0;
    const disabled = Boolean(store.state.ui.compatMode);
    const limits = defaults.eqPreamp;

    preampSlider.value = String(value);
    preampSlider.disabled = disabled;
    preampSlider.setAttribute("aria-valuetext", formatPreamp(value));
    // Заливка трека (как у ползунка громкости): −12 дБ → 0%, 0 дБ → 100%.
    const span = limits.max - limits.min;
    const percent = Math.round(((value - limits.min) / span) * 100);
    preampSlider.style.setProperty("--range-progress", percent + "%");
    if (preampValue) preampValue.textContent = formatPreamp(value);
  }

  function showSaveRow() {
    if (!saveRow || !nameInput) return;
    saveRow.hidden = false;
    if (saveError) saveError.textContent = "";
    nameInput.removeAttribute("aria-invalid");
    nameInput.value = "";
    nameInput.focus();
  }

  function hideSaveRow() {
    if (!saveRow) return;
    saveRow.hidden = true;
    if (saveError) saveError.textContent = "";
    if (nameInput) {
      nameInput.value = "";
      nameInput.removeAttribute("aria-invalid");
    }
  }

  function confirmSavePreset() {
    if (!nameInput) return;

    const result = store.saveEqPreset(nameInput.value);
    if (!result.ok) {
      const errors = result.errors || {};
      if (saveError) {
        saveError.textContent = errors.name || errors.general || "Не удалось сохранить пресет.";
      }
      nameInput.setAttribute("aria-invalid", "true");
      nameInput.focus();
      return;
    }

    const name = result.preset ? result.preset.name : nameInput.value;
    hideSaveRow();
    MR.toast.success(
      result.updated
        ? "Пресет «" + name + "» обновлён."
        : "Пресет «" + name + "» сохранён."
    );
    if (saveButton) saveButton.focus();
  }

  function update() {
    const gains = store.state.eqGains;
    const disabled = Boolean(store.state.ui.compatMode);

    if (compatResetButtons.length) {
      compatResetButtons.forEach(function (button) { button.hidden = !disabled; });
    }

    sliders.forEach(function (slider, index) {
      const gain = gains[index] || 0;
      slider.value = String(gain);
      slider.disabled = disabled;
      slider.setAttribute("aria-valuetext", gain + " дБ");
      if (valueLabels[index]) valueLabels[index].textContent = String(gain);
    });

    updatePreamp();

    const signature = presetsKey();
    if (signature !== presetsSignature) {
      presetsSignature = signature;
      buildPresets();
    }

    presetButtons.forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.dataset.preset === store.state.eqPreset));
    });

    controls.classList.toggle("is-disabled", disabled);

    if (hint) {
      hint.textContent = disabled
        ? "Режим совместимости: Web Audio отключён, полосы и спектр недоступны. Звук при этом работает."
        : "Двигайте ползунки или выберите пресет — значения сохраняются автоматически.";
    }
  }

  /** Вызывается визуализатором не чаще 30 раз в секунду. */
  function tick(analysis) {
    if (!analysis || store.state.view !== "equalizer") return;
    const disabled = Boolean(store.state.ui.compatMode);

    meters.forEach(function (meter, index) {
      const level = disabled || !analysis.active ? 0 : (analysis.eqBands[index] || 0);
      meter.style.height = Math.round(Math.min(1, level) * 100) + "%";
    });
  }

  function init() {
    presetsBar = dom.$("#eq-presets");
    controls = dom.$("#eq-controls");
    hint = dom.$("#eq-hint");
    saveRow = dom.$("#eq-save-row");
    nameInput = dom.$("#eq-preset-name");
    saveError = dom.$("#eq-preset-error");
    saveButton = dom.$("#eq-save-preset");
    preampSlider = dom.$("#eq-preamp");
    preampValue = dom.$("#eq-preamp-value");
    compatResetButtons = ["#eq-compat-reset", "#pult-eq-compat-reset"]
      .map(function (selector) { return dom.$(selector); })
      .filter(Boolean);
    if (!presetsBar || !controls) return;

    if (preampSlider) {
      preampSlider.addEventListener("input", onPreampInput);
      preampSlider.addEventListener("dblclick", onPreampDblClick);
    }

    MR.commands.registerMany({
      "eq:reset": function () {
        store.resetEq();
        hideSaveRow();
      },
      "eq:compat-reset": function () {
        if (!store.state.ui.compatMode) return;
        store.setCompatMode(false);
        MR.toast.info(
          "Режим совместимости сброшен — граф будет пересобран при следующем запуске."
        );
      },
      "eq:save-preset": showSaveRow,
      "eq:save-preset-confirm": confirmSavePreset,
      "eq:save-preset-cancel": function () {
        hideSaveRow();
        if (saveButton) saveButton.focus();
      },
    });

    if (nameInput) {
      nameInput.addEventListener("keydown", function (event) {
        if (event.key === "Enter") {
          event.preventDefault();
          confirmSavePreset();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          hideSaveRow();
          if (saveButton) saveButton.focus();
        }
      });
      nameInput.addEventListener("input", function () {
        if (saveError) saveError.textContent = "";
        nameInput.removeAttribute("aria-invalid");
      });
    }

    store.on("eq", update);
    store.on("ui", update);
    // №18: станция зазвучала в compat-режиме — предлагаем включить EQ.
    playbackOff = store.on("playback", onPlaybackForEqOffer);

    build();
  }

  /**
   * №18: снимает подписку на playback. Основной жизненный цикл eqUI живёт
   * до выгрузки страницы (main.js подписки eq/ui не снимает), но тесты и
   * повторный init не должны плодить слушателей.
   */
  function dispose() {
    if (typeof playbackOff === "function") {
      playbackOff();
      playbackOff = null;
    }
    eqOfferStationId = null;
  }

  MR.eqUI = {
    init: init,
    dispose: dispose,
    tick: tick,
    update: update,
  };
})(window);
