/**
 * ui/performance.js — минималистичный режим.
 *
 * Что делает режим:
 *  • остаётся плеер и только избранные станции (фильтр в store.getVisibleStations);
 *  • полностью останавливается цикл визуализации (ни мини-полосы, ни фона);
 *  • отключаются проверки станций, буфер эфира, запись и статистика;
 *  • прячется всё «тяжёлое» и второстепенное в интерфейсе (css/performance.css).
 *
 * Режим — настройка визуализации компоновки «Карточки». Доступность берётся
 * из `MR.layouts.capabilities().perfMode` (названия компоновок модуль не
 * знает): в «Пульте» флаг false, поэтому при входе режим выключается
 * автоматически (тихо), а переключатель/команда отвечают info-тостом.
 *
 * Режим хранится в state.ui.perfMode, поэтому переживает перезагрузку.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  let checkbox = null;
  let badge = null;

  const CONSOLE_NOTICE = "Минималистичный режим доступен только в компоновке «Карточки».";

  function isOn() {
    return Boolean(store.state.ui.perfMode);
  }

  /**
   * Доступен ли режим в активной компоновке. Решает адаптер через
   * capabilities (perfMode), а не литерал названия компоновки.
   */
  function isAvailable() {
    if (!MR.layouts || typeof MR.layouts.capabilities !== "function") return true;
    const caps = MR.layouts.capabilities();
    return !caps || caps.perfMode !== false;
  }

  /** Приводит DOM к текущему значению режима. */
  function apply() {
    // «Пульт»: режим не работает. Выключаем тихо; setPerfMode эмитит «ui»
    // и синхронно вызывает apply() заново — вложенный вызов применяет
    // «выключено», внешний сразу выходит (рекурсии нет).
    if (isOn() && !isAvailable()) {
      store.setPerfMode(false);
      return;
    }

    const on = isOn();

    document.body.classList.toggle("is-perf-mode", on);
    document.documentElement.dataset.perf = on ? "on" : "off";

    // Выходим из полноэкранной визуализации и снимаем буфер, если они были активны.
    if (on) {
      if (MR.visualizer && MR.visualizer.isVizMode && MR.visualizer.isVizMode()) {
        MR.visualizer.setVizMode(false);
      }
      if (MR.timemachine && MR.timemachine.isBufferPlaying && MR.timemachine.isBufferPlaying()) {
        MR.timemachine.returnLive();
      }
      if (MR.recorder && typeof MR.recorder.isRecording === "function" && MR.recorder.isRecording()) {
        MR.recorder.stop();
      }
      // Разделы «Эквалайзер», «Записи», «Статистика» и «Настройки пульта»
      // в режиме недоступны (B21: настройки/статистика — состояния навигации).
      // T04: навигация — в сторе; выход к станциям = nav «все» + view «stations».
      const nav = store.getNav();
      if (nav.scope === "equalizer" || nav.scope === "recordings" ||
          nav.scope === "settings" || nav.scope === "stats") {
        store.setNav({ scope: "all", groupId: null });
        store.setView("stations");
      }
    }

    if (MR.visualizer && typeof MR.visualizer.setPerfMode === "function") {
      MR.visualizer.setPerfMode(on);
    }

    if (checkbox) {
      const disabled = !isAvailable();
      checkbox.disabled = disabled;
      const row = typeof checkbox.closest === "function" ? checkbox.closest(".settings-row") : null;
      if (row && row.classList) row.classList.toggle("is-disabled", disabled);
      checkbox.checked = on;
    }
    if (badge) badge.setAttribute("aria-pressed", String(on));
  }

  function toggle() {
    if (!isAvailable()) {
      store.emit("notice", { level: "info", message: CONSOLE_NOTICE });
      return false;
    }
    const next = store.setPerfMode(!isOn());
    store.emit("notice", {
      level: "info",
      message: next
        ? "Минималистичный режим включён: только плеер и избранные станции."
        : "Минималистичный режим выключен: визуализация и проверки вернулись.",
    });
    return next;
  }

  function init() {
    checkbox = dom.$("#setting-perf-mode");
    badge = dom.$("#perf-badge");

    MR.commands.register("ui:perf-mode", toggle);

    if (checkbox) {
      checkbox.addEventListener("change", function () {
        if (!isAvailable()) {
          store.emit("notice", { level: "info", message: CONSOLE_NOTICE });
          checkbox.checked = isOn();
          return;
        }
        store.setPerfMode(checkbox.checked);
        store.emit("notice", {
          level: "info",
          message: checkbox.checked
            ? "Минималистичный режим включён: только плеер и избранные станции."
            : "Минималистичный режим выключен: визуализация и проверки вернулись.",
        });
      });
    }

    store.on("ui", apply);
    store.on("view", apply);
    apply();
  }

  MR.performance = {
    init: init,
    apply: apply,
    toggle: toggle,
    get isEnabled() { return isOn(); },
  };
})(window);
