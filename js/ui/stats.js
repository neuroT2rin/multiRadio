/**
 * ui/stats.js — панель статистики прослушивания (станции и жанры)
 * в модальном окне #modal-stats.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;

  let totalLabel = null;
  let stationsList = null;
  let genresList = null;
  let emptyLabel = null;

  function formatMinutes(seconds) {
    const minutes = Math.round(seconds / 60);
    if (minutes < 1) return "< 1 мин";
    if (minutes < 60) return minutes + " мин";

    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return hours + " ч" + (rest ? " " + rest + " мин" : "");
  }

  function downloadFile(text, filename, type) {
    const blob = new Blob([text], { type: type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function statsFileName(extension) {
    const date = new Date().toISOString().slice(0, 10);
    return "multiradio-stats-" + date + "." + extension;
  }

  function isPerfMode() {
    return Boolean(store.state.ui && store.state.ui.perfMode);
  }

  function exportStats(format) {
    if (isPerfMode()) {
      MR.toast.info("В производительном режиме статистика заморожена — экспорт доступен после выхода из режима.");
      return;
    }

    const isJson = format === "json";
    try {
      const text = isJson ? MR.stats.toJson() : MR.stats.toCsv();
      downloadFile(
        text,
        statsFileName(isJson ? "json" : "csv"),
        isJson ? "application/json; charset=utf-8" : "text/csv; charset=utf-8"
      );
      MR.toast.success(isJson
        ? "Статистика экспортирована в JSON-файл."
        : "Статистика экспортирована в CSV-файл.");
    } catch (error) {
      MR.toast.error(isJson
        ? "Не удалось экспортировать статистику в JSON-файл."
        : "Не удалось экспортировать статистику в CSV-файл.");
    }
  }

  function exportJson() {
    exportStats("json");
  }

  function exportCsv() {
    exportStats("csv");
  }

  /** CSV «дата,секунды»: дневные итоги прослушивания. */
  function exportDailyCsv() {
    if (isPerfMode()) {
      MR.toast.info("В производительном режиме статистика заморожена — экспорт доступен после выхода из режима.");
      return;
    }
    try {
      downloadFile(
        MR.stats.toDailyCsv(),
        statsFileName("daily.csv"),
        "text/csv; charset=utf-8"
      );
      MR.toast.success("Дневная статистика экспортирована в CSV-файл.");
    } catch (error) {
      MR.toast.error("Не удалось экспортировать дневную статистику в CSV-файл.");
    }
  }

  /* ------------------------------------------------------------------------
     Импорт своей статистики (stats:import-stats): выбор JSON-файла,
     предпросмотр периода и явная замена только статистики.
     ------------------------------------------------------------------------ */

  let filePickerActive = false;

  /** «1 день / 2 дня / 5 дней» — локальная форма, в utils нет ключа «day». */
  function pluralDays(count) {
    const n = Math.abs(Number(count) || 0);
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return "день";
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "дня";
    return "дней";
  }

  function formatImportPeriod(info) {
    // Суммарное время за период дневных итогов; итоговые счётчики файла
    // могут быть больше — старые общие секунды без дней не распределяются.
    const seconds = info.daysSeconds > 0
      ? info.daysSeconds
      : info.stationsSeconds;
    return utils.formatDuration(seconds * 1000);
  }

  /** Предпросмотр: период, число дней и суммарное время из файла. */
  function buildImportPreview(info) {
    const days = info.dayCount;
    const message = "В файле: " + days + " " + pluralDays(days) +
      " с прослушиванием, суммарно " + formatImportPeriod(info) + ".";
    const detail = info.firstDay && info.lastDay
      ? " Период: " + info.firstDay + " — " + info.lastDay + "."
      : " Дневных итогов в файле нет — будут восстановлены только общие счётчики.";
    return message + detail +
      " Текущая статистика будет заменена целиком: станции, жанры и дни.";
  }

  function applyImportData(data) {
    const info = MR.stats.describeImportData(data);
    if (!info || !info.ok) {
      MR.toast.error("Это не похоже на файл статистики MultiRadio.");
      return;
    }

    MR.modal.confirm({
      title: "Восстановить статистику?",
      message: buildImportPreview(info),
      confirmLabel: "Заменить",
      cancelLabel: "Отмена",
      danger: true,
    }).then(function (confirmed) {
      if (!confirmed) return;
      const result = MR.stats.importFromData(data);
      if (result && result.ok) {
        MR.toast.success("Статистика прослушивания восстановлена из файла.");
        render();
      } else if (result && result.reason === "perf-mode") {
        MR.toast.info("В производительном режиме статистика заморожена — восстановление недоступно.");
      } else {
        MR.toast.error("Не удалось восстановить статистику из этого файла.");
      }
    });
  }

  /**
   * Выбор файла: index.html заморожен, поэтому <input type="file">
   * создаётся программно и удаляется после выбора (паттерн без правки
   * разметки). Двойной запуск игнорируется.
   */
  function pickImportFile() {
    if (isPerfMode()) {
      MR.toast.info("В производительном режиме статистика заморожена — восстановление доступно после выхода из режима.");
      return;
    }
    if (filePickerActive) return;
    if (typeof document.createElement !== "function") return;
    filePickerActive = true;

    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.style.display = "none";

    input.addEventListener("change", function () {
      const file = input.files && input.files[0];
      if (!file) {
        filePickerActive = false;
        if (input.parentNode) input.parentNode.removeChild(input);
        return;
      }
      const reader = new FileReader();
      reader.onload = function () {
        filePickerActive = false;
        if (input.parentNode) input.parentNode.removeChild(input);
        let data = null;
        try {
          data = JSON.parse(String(reader.result));
        } catch (error) {
          data = null;
        }
        if (!data || typeof data !== "object") {
          MR.toast.error("Не удалось прочитать файл: ожидается JSON статистики MultiRadio.");
          return;
        }
        applyImportData(data);
      };
      reader.onerror = function () {
        filePickerActive = false;
        if (input.parentNode) input.parentNode.removeChild(input);
        MR.toast.error("Не удалось прочитать выбранный файл.");
      };
      try {
        reader.readAsText(file);
      } catch (error) {
        filePickerActive = false;
        if (input.parentNode) input.parentNode.removeChild(input);
        MR.toast.error("Не удалось прочитать выбранный файл.");
      }
    });

    document.body.appendChild(input);
    input.click();
  }

  function render() {
    if (!totalLabel) return;

    const summary = MR.stats.getSummary();
    totalLabel.textContent = summary.totalSeconds > 0
      ? "Всего в эфире: " + utils.formatDuration(summary.totalSeconds * 1000)
      : "Пока нет данных";

    if (stationsList) {
      stationsList.textContent = "";
      summary.stations.forEach(function (item) {
        stationsList.appendChild(dom.el("li", { class: "stats-row" },
          dom.el("span", { class: "stats-row__name", text: item.emoji + " " + item.name }),
          dom.el("span", { class: "stats-row__value", text: formatMinutes(item.seconds) })
        ));
      });
    }

    if (genresList) {
      genresList.textContent = "";
      const max = summary.genres.length ? summary.genres[0].seconds : 0;

      summary.genres.forEach(function (item) {
        const percent = max > 0 ? Math.max(4, Math.round((item.seconds / max) * 100)) : 0;
        const bar = dom.el("span", { class: "stats-bar", "aria-hidden": "true" },
          dom.el("span", { class: "stats-bar__fill", style: { width: percent + "%" } })
        );
        genresList.appendChild(dom.el("li", { class: "stats-row stats-row--genre" },
          dom.el("span", { class: "stats-row__name", text: item.name }),
          dom.el("span", { class: "stats-row__value", text: formatMinutes(item.seconds) }),
          bar
        ));
      });
    }

    if (emptyLabel) {
      const isEmpty = summary.stations.length === 0;
      emptyLabel.hidden = !isEmpty;
      if (isEmpty) {
        emptyLabel.textContent = "Пока нет данных — включите радио, и время начнёт копиться.";
      }
    }
  }

  /** Открывает панель со свежими данными. */
  function open() {
    render();
    MR.modal.open("#modal-stats");
  }

  async function reset() {
    const confirmed = await MR.modal.confirm({
      title: "Сбросить статистику?",
      message: "Всё накопленное время прослушивания по станциям и жанрам будет удалено.",
      confirmLabel: "Сбросить",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!confirmed) return;
    MR.stats.reset();
    MR.toast.success("Статистика прослушивания сброшена.");
  }

  function init() {
    totalLabel = dom.$("#stats-total");
    stationsList = dom.$("#stats-stations");
    genresList = dom.$("#stats-genres");
    emptyLabel = dom.$("#stats-empty");
    if (!totalLabel) return;

    MR.commands.registerMany({
      "stats:open": open,
      "stats:reset": reset,
      "stats:export-json": exportJson,
      "stats:export-csv": exportCsv,
      "stats:export-daily-csv": exportDailyCsv,
      "stats:import-stats": pickImportFile,
    });

    store.on("stats", render);
    store.on("stations", render);

    render();
  }

  MR.statsUI = {
    init: init,
    open: open,
    render: render,
    exportJson: exportJson,
    exportCsv: exportCsv,
    exportDailyCsv: exportDailyCsv,
    importStats: pickImportFile,
  };
})(window);
