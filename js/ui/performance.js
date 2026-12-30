/**
 * ui/performance.js — минималистичный режим.
 *
 * Что делает режим:
 *  • остаётся плеер и только избранные станции (фильтр в store.getVisibleStations);
 *  • полностью останавливается цикл визуализации (ни мини-полосы, ни фона);
 *  • отключаются проверки станций, буфер эфира, запись и статистика;
 *  • прячется всё «тяжёлое» и второстепенное в интерфейсе (css/performance.css).
 *
 * Режим — свойство компоновки «Карточки»: доступность берётся из
 * `MR.layouts.capabilities().perfMode` (названия компоновок модуль не знает).
 * Активность — производное состояние: `store.isPerfModeActive()` =
 * пользовательское предпочтение `ui.perfMode` И поддержка активной
 * компоновкой. В «Пульте» предпочтение сохраняется, но режим не применяется
 * и в стор при переключении компоновки ничего не пишется; сам «Пульт» не
 * содержит ни переключателя режима, ни его disabled-заглушки.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  let checkbox = null;
  let badge = null;
  /** Последнее применённое состояние — чтобы сообщить сервисам о смене. */
  let activeApplied = null;

  function isOn() {
    return Boolean(store.state.ui.perfMode);
  }

  /**
   * Доступен ли режим в активной компоновке. Решает адаптер через
   * capabilities (perfMode), а не литерал названия компоновки.
   */
  function isAvailable() {
    return store.isPerfModeAvailable();
  }

  /** Приводит DOM к производному значению режима (без записи в стор). */
  function apply() {
    const on = store.isPerfModeActive();
    const changed = activeApplied !== null && activeApplied !== on;
    activeApplied = on;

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
      MR.visualizer.setPerfMode();
    }

    if (checkbox) {
      const row = typeof checkbox.closest === "function" ? checkbox.closest(".settings-row") : null;
      // В «Пульте» строки режима нет: это конфигурация «Карточек».
      if (row) row.hidden = !isAvailable();
      checkbox.checked = on;
    }
    if (badge) badge.setAttribute("aria-pressed", String(on));

    // Смена компоновки не эмитит `ui` после завершения перехода; сервисы
    // (статистика, планировщик проверок, буфер, визуализация) должны узнать
    // о фактической смене режима. `ui` уже разослан до commit, поэтому
    // сообщаем один раз, когда производное состояние действительно изменилось.
    if (changed) store.emit("ui");
  }

  function toggle() {
    if (!isAvailable()) {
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
          checkbox.checked = store.isPerfModeActive();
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
    if (MR.layouts && typeof MR.layouts.onChange === "function") {
      MR.layouts.onChange(apply);
    }
    // Сервисы инициализируются до `layouts.init()` и до первого применения
    // видят только сохранённое предпочтение. Если активная компоновка режим
    // не поддерживает, первый `apply()` должен сообщить им фактическое
    // состояние — иначе «Пульт» стартовал бы с заглушёнными сервисами.
    activeApplied = isOn();
    apply();
  }

  MR.performance = {
    init: init,
    apply: apply,
    toggle: toggle,
    get isEnabled() { return store.isPerfModeActive(); },
  };
})(window);
