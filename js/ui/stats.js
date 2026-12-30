/**
 * ui/stats.js — панель статистики прослушивания (станции и жанры)
 * в модальном окне #modal-stats, плюс календарная тепловая карта
 * прослушивания (S2): столбец — неделя с понедельника, строка — день,
 * подписи месяцев над колонками, детали дня по клику/Enter.
 *
 * Сводка за период (S3): сегмент «7 дней / 30 дней / всё время» —
 * общее время, активные дни, среднее за активный день, сравнение с
 * предыдущим равным периодом (только при полной базе) и доли жанров
 * (только за «всё время»: жанры нельзя разбить по дням). Рейтинг
 * станций периода включает живую станцию кликом; удалённые учитываются
 * в итоге, но без ссылки.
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

  /**
   * Контентная панель «Пульта» доступна? T13: только capability panelHost
   * плюс живой активный адаптер, умеющий openPanel.
   */
  function pultPanelApi() {
    const layouts = MR.layouts;
    if (!layouts || typeof layouts.capabilities !== "function" ||
        !layouts.capabilities().panelHost || typeof layouts.active !== "function") return null;
    const adapter = layouts.active();
    return adapter && typeof adapter.openPanel === "function" ? adapter : null;
  }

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
    return Boolean(store && typeof store.isPerfModeActive === "function" &&
      store.isPerfModeActive());
  }

  function exportStats(format) {
    if (isPerfMode()) {
      MR.toast.info("В минималистичном режиме статистика заморожена — экспорт доступен после выхода из режима.");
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
      MR.toast.info("В минималистичном режиме статистика заморожена — экспорт доступен после выхода из режима.");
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
        MR.toast.info("В минималистичном режиме статистика заморожена — восстановление недоступно.");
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
      MR.toast.info("В минималистичном режиме статистика заморожена — восстановление доступно после выхода из режима.");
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

    // Календарная карта сама решает, нужна ли пересборка: при закрытой
    // панели тяжёлая работа пропускается (данные читает renderHeatmap).
    renderHeatmap();

    // Сводка за период (S3): лёгкие подписи — обновляем всегда,
    // тяжёлой пересборки DOM рейтинга здесь нет (список маленький).
    renderSummary();
  }

  /**
   * B21: «Статистика» в «Пульте» — состояние навигации (scope "stats"), как
   * категории библиотеки. Слой показывает её контент, но открытием владеет
   * контроллер «Пульта»; здесь только маршрут к активному представлению.
   */
  function openStatsPanel() {
    const pult = pultPanelApi();
    if (!pult || !MR.layouts || typeof MR.layouts.route !== "function") return false;
    // Уже открытый слой статистики — только обновляем данные.
    if (typeof pult.isPanelOpen === "function" && pult.isPanelOpen("stats")) {
      refreshPanel();
      return true;
    }
    return Boolean(MR.layouts.route("openView", "stats"));
  }

  /**
   * B21: контент слоя статистики (вызывает контроллер «Пульта» при открытии
   * scope "stats"): тело модалки .modal__body.stats-panel физически
   * переносится в .pult-layer__body через MR.domHost. Canvas тепловой карты
   * не пересоздаётся: ResizeObserver в stats-heatmap.js наблюдает контейнер
   * #stats-heat-canvas-wrap и перемеряет его в новом контейнере сам.
   */
  function mountPanel(body) {
    const source = dom.$(".stats-panel");
    if (!body || !source || !MR.domHost) return false;
    const handle = MR.domHost.mount({
      id: "stats",
      nodeOrFactory: source,
      host: body,
      className: "pult-embedded-panel",
    });
    if (!handle) return false;
    // Свежие данные и принудительная пересборка карты: canvas меряет
    // контейнер уже видимым внутри слоя.
    render();
    renderHeatmap(true);
    return true;
  }

  /** B21: вернуть .stats-panel на место (T10: hidden тоже восстанавливается). */
  function unmountPanel() {
    hideHeatTooltip();
    if (MR.domHost) MR.domHost.unmount("stats");
  }

  /** B21: обновить уже открытый слой статистики без повторного mount. */
  function refreshPanel() {
    render();
    renderHeatmap(true);
  }

  /**
   * Скрыть hover-подсказку тепловой карты: панель закрывается/закрыта.
   * Подсказка живёт в body, поэтому сама собой с закрытием модалки или
   * возвратом .stats-panel из слоя «Пульта» не исчезает.
   */
  function hideHeatTooltip() {
    if (MR.statsHeat && typeof MR.statsHeat.hideTooltip === "function") {
      MR.statsHeat.hideTooltip();
    }
  }

  /** Открывает панель со свежими данными. */
  function open() {
    // «Пульт» (B05): статистика выводится контентным слоем основной панели
    // с подсветкой активной вкладки библиотеки, а не модалкой.
    if (openStatsPanel()) return;

    render();
    // Модалка ещё закрыта — открываем окно и пересобираем календарь
    // принудительно (canvas меряет контейнер уже видимым).
    MR.modal.open("#modal-stats", { onClose: hideHeatTooltip });
    renderHeatmap(true);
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

  /* ------------------------------------------------------------------------
     S2: календарная тепловая карта прослушивания.
     Данные — дневные итоги days из services/stats.js (локальная дата
     YYYY-MM-DD → секунды). Старые общие счётчики задним числом не
     распределяются: дней без итогов карта не выдумывает.
     ------------------------------------------------------------------------ */

  const HEAT_MONTHS_SHORT = ["янв", "фев", "мар", "апр", "май", "июн",
    "июл", "авг", "сен", "окт", "ноя", "дек"];
  const HEAT_MONTHS_FULL = ["января", "февраля", "марта", "апреля", "мая", "июня",
    "июля", "августа", "сентября", "октября", "ноября", "декабря"];
  const HEAT_WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
  /**
   * Полное окно карты — 53 недели (год), как в GitHub: решётка выводится
   * целиком независимо от того, есть ли данные и когда начат учёт. Дни
   * старше окна не показываются (как в GitHub), будущие дни текущей
   * недели и дни до начала учёта выводятся едва залитыми клетками.
   */
  const HEAT_WINDOW_WEEKS = 53;
  /**
   * Минимальная ширина контейнера «Пульта», при которой карта и описание
   * дня стоят рядом (совпадает с @container в css/layouts/console.css).
   * Уже — описание переносится под карту и оба блока занимают всю ширину:
   * при 1024px карта в соседней колонке имеет высоту ~109px — ровно
   * комфортную высоту текста деталей; ниже этого карта стала бы ниже
   * описания, и равенство высот потребовало бы увеличивать один из блоков.
   */
  const HEAT_SPLIT_MIN_WIDTH = 1024;

  /** Подписи уровней легенды (пороги — в heatLevelOf). */
  const HEAT_LEVELS = [
    { level: 0, label: "0" },
    { level: 1, label: "до 15 мин" },
    { level: 2, label: "15–59 мин" },
    { level: 3, label: "1–3 ч" },
    { level: 4, label: "от 3 ч" },
  ];

  const HEAT_ARROW_STEPS = {
    ArrowLeft: -7,
    ArrowRight: 7,
    ArrowUp: -1,
    ArrowDown: 1,
  };

  /**
   * №16: текст плашки «день не выбран». В «Пульте» колонка деталей
   * (#stats-heatmap-detail) не исчезает, пока день не выбран: она занята
   * подсказкой — справа от карты при достатке места, под картой на узкой
   * панели (раскладку решает CSS). В «Карточках» детали, как раньше,
   * скрываются полностью.
   */
  const HEAT_EMPTY_HINT = "Выберите день на карте — здесь появятся детали дня.";

  let heatWrap = null;
  let heatEmpty = null;
  let heatLegend = null;
  let heatDetail = null;
  /** Выбранный день карты (dateKey) или null. */
  let heatSelectedKey = null;
  /** Подпись дневных итогов: не менялась — сетку не трогаем. */
  let heatDaysSignature = "";
  /** Последний снимок экспорта статистики (дни, станции, жанры). */
  let heatSnapshot = { days: {}, stations: {}, genres: {} };
  /** Модель текущей сборки карты (для hit-test и подписей). */
  let heatModel = null;

  /* --- Чистая модель (без DOM): недели, ячейки, метки месяцев --- */

  function heatPad2(value) {
    return String(value).padStart(2, "0");
  }

  function heatStartOfDay(ms) {
    const date = new Date(ms);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  }

  /** «YYYY-MM-DD» по локальной дате. */
  function heatDateKey(ms) {
    const date = new Date(ms);
    return date.getFullYear() + "-" + heatPad2(date.getMonth() + 1) + "-" + heatPad2(date.getDate());
  }

  /** «YYYY-MM-DD» → полночь локальной даты; кривая дата даёт null. */
  function heatParseKey(key) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
    const year = Number(key.slice(0, 4));
    const month = Number(key.slice(5, 7));
    const day = Number(key.slice(8, 10));
    const date = new Date(year, month - 1, day);
    // Проверка по календарю: «2025-02-30» не существует.
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 ||
        date.getDate() !== day) return null;
    return date.getTime();
  }

  /** Локальная дата через N дней (переполнение и 29 февраля решает Date). */
  function heatAddDays(ms, count) {
    const date = new Date(ms);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count).getTime();
  }

  /** Понедельник недели, к которой относится момент. */
  function heatMondayOf(ms) {
    const date = new Date(ms);
    const shift = (date.getDay() + 6) % 7;
    return heatAddDays(ms, -shift);
  }

  /**
   * Уровень ячейки по секундам дня: 0 / до 15 мин / 15–59 мин / 1–3 ч /
   * от 3 ч. Пороги согласованы с подписями HEAT_LEVELS.
   */
  function heatLevelOf(seconds) {
    const value = Number(seconds) || 0;
    if (value <= 0) return 0;
    if (value < 900) return 1;
    if (value < 3600) return 2;
    if (value < 10800) return 3;
    return 4;
  }

  /**
   * Вид дня: «future» — после сегодняшнего (данных быть не может),
   * «before» — раньше первого дня учёта (или учёта нет совсем),
   * «tracked» — обычный день внутри периода учёта (в том числе нулевой).
   */
  function heatKindOf(dayMs, firstDayMs, todayMs) {
    if (dayMs > todayMs) return "future";
    // Нет ни одного дневного итога — учёта ещё не было: вся решётка
    // до сегодня «до начала учёта», как пустой год в GitHub.
    if (firstDayMs === null) return "before";
    if (dayMs < firstDayMs) return "before";
    return "tracked";
  }

  /**
   * Модель карты из дневных итогов. Решётка выводится полностью, как в
   * GitHub: всегда 53 недели (год) до текущей включительно — даже когда
   * данных нет или учёт начался недавно. Дни моложе первого итога
   * помечаются «before» (до начала учёта), будущие — «future», дни без
   * прослушивания внутри периода учёта — честные нули. Старые дневные
   * итоги моложе окна не показываются (за пределами года, как в GitHub).
   */
  function buildHeatmapModel(days, todayMs) {
    const source = days && typeof days === "object" ? days : {};
    const keys = Object.keys(source).filter(function (key) {
      return heatParseKey(key) !== null;
    }).sort();

    const firstDay = keys.length ? heatParseKey(keys[0]) : null;
    const today = heatStartOfDay(todayMs);
    const todayKey = heatDateKey(today);
    const lastMonday = heatMondayOf(today);
    const firstMonday = heatAddDays(lastMonday, -7 * (HEAT_WINDOW_WEEKS - 1));

    const weeks = [];
    for (let index = 0; index < HEAT_WINDOW_WEEKS; index += 1) {
      const monday = heatAddDays(firstMonday, index * 7);
      const cells = [];
      for (let dayIndex = 0; dayIndex < 7; dayIndex += 1) {
        const ms = heatAddDays(monday, dayIndex);
        const key = heatDateKey(ms);
        const kind = heatKindOf(ms, firstDay, today);
        // Секунды — только у учтённых дней: будущее и «до начала учёта»
        // остаются пустыми и не смешиваются с настоящими нулями.
        const seconds = kind === "tracked" ? (Number(source[key]) || 0) : 0;
        cells.push({
          ms: ms,
          key: key,
          seconds: seconds,
          level: heatLevelOf(seconds),
          kind: kind,
          isToday: key === todayKey,
        });
      }
      weeks.push({ index: index, monday: monday, cells: cells });
    }

    // Метка месяца встаёт на колонку, содержащую 1-е число месяца
    // (две «1-ы» в одной неделе невозможны: между ними минимум 28 дней).
    const months = [];
    weeks.forEach(function (week) {
      let mark = null;
      week.cells.forEach(function (cell) {
        if (mark) return;
        const date = new Date(cell.ms);
        if (date.getDate() === 1) {
          mark = { month: date.getMonth(), year: date.getFullYear(), weekIndex: week.index };
        }
      });
      if (mark) months.push(mark);
    });
    months.forEach(function (mark, markIndex) {
      const next = months[markIndex + 1];
      mark.span = next ? next.weekIndex - mark.weekIndex : weeks.length - mark.weekIndex;
      if (mark.span < 1) mark.span = 1;
      // Год показываем у января и у первой метки — так виден период.
      mark.label = HEAT_MONTHS_SHORT[mark.month] +
        (mark.month === 0 || markIndex === 0 ? " " + mark.year : "");
    });

    return {
      empty: false,
      hasDays: keys.length > 0,
      weeks: weeks,
      months: months,
      firstDay: firstDay,
      today: today,
      todayKey: todayKey,
    };
  }

  /* --- Подписи и детали дня --- */

  /** Заголовок дня: «12 марта», «сегодня», «ещё не наступил», «до начала учёта». */
  function heatDayTitle(dayMs, todayMs, firstDayMs) {
    const date = new Date(dayMs);
    const today = new Date(todayMs);
    let text = date.getDate() + " " + HEAT_MONTHS_FULL[date.getMonth()];
    if (date.getFullYear() !== today.getFullYear()) text += " " + date.getFullYear();
    if (dayMs === todayMs) return text + " · сегодня";
    if (dayMs > todayMs) return text + " · ещё не наступил";
    if (firstDayMs === null || dayMs < firstDayMs) {
      return text + " · до начала учёта";
    }
    return text;
  }

  /** Подпись ячейки: дата и длительность текстом, без цвета и hover. */
  function heatCellLabel(cell, model) {
    const title = heatDayTitle(cell.ms, model.today, model.firstDay);
    if (cell.kind !== "tracked") return title;
    return title + (cell.seconds > 0
      ? ": " + formatMinutes(cell.seconds)
      : ": нет прослушивания");
  }

  /** Первый день учёта по текущему снимку дней. */
  function heatFirstDayMs() {
    const keys = Object.keys(heatSnapshot.days).sort();
    if (!keys.length) return null;
    return heatParseKey(keys[0]);
  }

  /**
   * Станции дня: честно по lastAt — станция включалась в этот день,
   * если её последний заход попал в локальную дату дня. Поминутной
   * истории нет, поэтому дни без совпадений дают пустой список.
   */
  function heatDayStations(dateKey) {
    const stations = heatSnapshot.stations || {};
    const result = [];
    Object.keys(stations).forEach(function (id) {
      const entry = stations[id];
      if (!entry || typeof entry !== "object") return;
      const lastAt = Number(entry.lastAt) || 0;
      if (!lastAt) return;
      if (heatDateKey(lastAt) !== dateKey) return;
      result.push({
        id: id,
        name: entry.name || "Неизвестная станция",
        emoji: entry.emoji || "",
        seconds: Number(entry.seconds) || 0,
        genre: entry.genre || "",
      });
    });
    result.sort(function (a, b) { return b.seconds - a.seconds; });
    return result;
  }

  /** Жанры дня — жанры станций, включавшихся в этот день. */
  function heatDayGenres(stations) {
    const seen = Object.create(null);
    stations.forEach(function (station) {
      const head = station.genre ? station.genre.split("/")[0].trim() : "";
      seen[head || "Без жанра"] = true;
    });
    return Object.keys(seen).sort(function (a, b) {
      return a.localeCompare(b, "ru");
    });
  }

  /* --- Canvas: отрисовка карты через MR.statsHeat --- */

  /** Свежий снимок days/stations/genres из экспорта статистики. */
  function readStatsSnapshot() {
    try {
      const parsed = JSON.parse(MR.stats.toJson());
      heatSnapshot = parsed && typeof parsed === "object"
        ? {
          days: parsed.days && typeof parsed.days === "object" ? parsed.days : {},
          stations: parsed.stations && typeof parsed.stations === "object" ? parsed.stations : {},
          genres: parsed.genres && typeof parsed.genres === "object" ? parsed.genres : {},
        }
        : { days: {}, stations: {}, genres: {} };
    } catch (error) {
      heatSnapshot = { days: {}, stations: {}, genres: {} };
    }
  }

  /** Опции отрисовки карты (колбэки для canvas-модуля). */
  function heatRenderOptions() {
    return {
      selected: heatSelectedKey,
      onSelect: selectHeatmapDay,
      onEscape: clearHeatSelection,
      // «Пульт»: высота панели описания всегда равна высоте карты.
      onLayout: syncHeatDetailHeight,
    };
  }

  /**
   * Выравнивает высоту панели деталей по высоте карты. Работает только в
   * широкой раскладке «Пульта» (>= HEAT_SPLIT_MIN_WIDTH): карта считается
   * от ширины контейнера, поэтому её высота не зависит от выбранного дня
   * (BUG[5] — смена дня не двигает геометрию), а описание получает ту же
   * высоту. Если карта/описание не помещаются рядом, section возвращается
   * к колонке (описание под картой на всю ширину), инлайновая высота
   * снимается — блок снова растёт по содержимому.
   */
  function syncHeatDetailHeight(layout) {
    if (!heatDetail || !heatDetail.parentElement) return;
    const section = heatDetail.parentElement;
    const sectionWidth = section.getBoundingClientRect
      ? Number(section.getBoundingClientRect().width) || 0
      : Number(section.clientWidth) || 0;
    const split = sectionWidth >= HEAT_SPLIT_MIN_WIDTH && Boolean(layout);
    section.classList.toggle("stats-heatmap--split", split);
    if (!split) {
      heatDetail.style.height = "";
      return;
    }
    heatDetail.style.height = Math.round(Number(layout.height) || 0) + "px";
  }

  function buildHeatLegend() {
    if (!heatLegend) return;
    heatLegend.textContent = "";
    HEAT_LEVELS.forEach(function (item) {
      heatLegend.appendChild(dom.el("li", { class: "stats-heat__legend-item" },
        dom.el("span", {
          class: "stats-heat__legend-swatch stats-heat__legend-swatch--l" + item.level,
          attrs: { "aria-hidden": "true" },
        }),
        dom.el("span", { class: "stats-heat__legend-text", text: item.label })
      ));
    });
    // Пустые клетки: дней до начала учёта и будущего не существует.
    heatLegend.appendChild(dom.el("li", { class: "stats-heat__legend-item" },
      dom.el("span", {
        class: "stats-heat__legend-swatch stats-heat__legend-swatch--off",
        attrs: { "aria-hidden": "true" },
      }),
      dom.el("span", { class: "stats-heat__legend-text", text: "до учёта / будущее" })
    ));
  }

  function renderHeatMonths(model) {
    // Подписи месяцев рисует canvas (MR.statsHeat.drawLabels).
  }

  function renderHeatWeeks(model) {
    // Клетки рисует canvas (MR.statsHeat.draw).
  }

  /** Стартовая клетка роуминга: выбранный день, сегодня или последняя. */
  function heatStartKey() {
    return heatSelectedKey || heatDateKey(Date.now());
  }

  function applyHeatSelection(dateKey) {
    // Выделение рисует canvas при следующем render.
    if (!MR.statsHeat) return;
    MR.statsHeat.render(heatModel, heatRenderOptions());
  }

  function renderHeatmapDetail(dateKey) {
    if (!heatDetail) return;
    const dayMs = heatParseKey(dateKey);
    if (dayMs === null) return;

    const todayMs = heatStartOfDay(Date.now());
    const firstDayMs = heatFirstDayMs();
    const seconds = Number(heatSnapshot.days[dateKey]) || 0;
    const stations = heatDayStations(dateKey);
    const genres = heatDayGenres(stations);

    heatDetail.textContent = "";
    heatDetail.hidden = false;

    heatDetail.appendChild(dom.el("p", {
      class: "stats-heat__detail-title",
      text: heatDayTitle(dayMs, todayMs, firstDayMs),
    }));

    const rows = [];
    if (dayMs > todayMs) {
      rows.push(["Время", "День ещё не наступил."]);
    } else if (firstDayMs === null || dayMs < firstDayMs) {
      rows.push(["Время", "День до начала учёта прослушивания."]);
    } else {
      rows.push(["Время", seconds > 0 ? formatMinutes(seconds) : "Нет прослушивания."]);
      rows.push(["Станции", stations.length
        ? stations.map(function (item) {
          return (item.emoji ? item.emoji + " " : "") + item.name;
        }).join(", ")
        : "Станции дня неизвестны."]);
      rows.push(["Жанры", genres.length ? genres.join(", ") : "—"]);
    }

    rows.forEach(function (row) {
      heatDetail.appendChild(dom.el("p", { class: "stats-heat__detail-row" },
        dom.el("span", { class: "stats-heat__detail-label", text: row[0] }),
        dom.el("span", { class: "stats-heat__detail-value", text: row[1] })
      ));
    });
  }

  /** «Пульт» активен (контентный слой статистики открыт)? */
  function isPultStatsLayer() {
    return Boolean(MR.layouts && typeof MR.layouts.route === "function" &&
      MR.layouts.route("isPanelOpen", "stats"));
  }

  /**
   * №16: контейнер деталей при отсутствии выбора дня. В «Пульте» он не
   * пропадает: колонка деталей справа от карты (или под ней на узкой
   * панели) занята плашкой «Выберите день…», поэтому колонка не
   * схлопывается и раскладка не прыгает при выборе дня. В «Карточках»
   * детали, как раньше, скрываются полностью (модалка, деталь внизу).
   */
  function renderHeatDetailEmpty() {
    if (!heatDetail) return;
    heatDetail.textContent = "";
    heatDetail.hidden = false;
    heatDetail.appendChild(dom.el("p", {
      class: "stats-heat__detail-hint",
      text: HEAT_EMPTY_HINT,
    }));
  }

  /** Показ деталей: при выбранном дне — детали, иначе плашка (Пульт). */
  function showHeatDetail() {
    if (heatSelectedKey && heatParseKey(heatSelectedKey) !== null) {
      renderHeatmapDetail(heatSelectedKey);
      return;
    }
    if (isPultStatsLayer()) {
      renderHeatDetailEmpty();
    } else if (heatDetail) {
      heatDetail.hidden = true;
    }
  }

  /**
   * Пересборка карты: модель + отрисовка на canvas через MR.statsHeat.
   * Клетки, подписи и выделение рисует canvas; при закрытой панели
   * тяжёлая работа пропускается (данные читает readStatsSnapshot),
   * open() вызывает с force.
   */
  function renderHeatmap(force) {
    if (!heatWrap) return;
    // Панель видима, если открыта модалка (Карточки) или контентный слой
    // статистики в «Пульте» (B05); иначе тяжёлую работу пропускаем.
    const pultLayerOpen = Boolean(MR.layouts && typeof MR.layouts.route === "function" &&
      MR.layouts.route("isPanelOpen", "stats"));
    const modalOpen = MR.modal && typeof MR.modal.isOpen === "function" &&
      MR.modal.isOpen("#modal-stats");
    if (!force && !modalOpen && !pultLayerOpen) return;

    readStatsSnapshot();
    const signature = JSON.stringify(heatSnapshot.days);
    if (!force && signature === heatDaysSignature) return;
    heatDaysSignature = signature;

    heatModel = buildHeatmapModel(heatSnapshot.days, Date.now());
    // Решётка выводится полностью даже без данных (как в GitHub): меняется
    // только подпись о том, что дневных итогов пока нет.
    if (heatEmpty) {
      heatEmpty.textContent = heatModel.hasDays
        ? ""
        : "Дневных итогов пока нет: включите радио, и календарь начнёт заполняться.";
      heatEmpty.hidden = heatModel.hasDays;
    }
    if (heatLegend) heatLegend.hidden = false;

    if (MR.statsHeat) {
      MR.statsHeat.render(heatModel, heatRenderOptions());
    }

    // №16: «Пульт» — колонка деталей занята даже без выбора дня
    // (плашка «Выберите день…»); «Карточки» — детали скрыты, как раньше.
    showHeatDetail();
  }

  /** Клик или Enter по дню: детали + выделение клетки. */
  function selectHeatmapDay(dateKey) {
    if (!heatModel) return;
    let exists = false;
    heatModel.weeks.forEach(function (week) {
      week.cells.forEach(function (cell) {
        if (cell.key === dateKey) exists = true;
      });
    });
    if (!exists) return;
    heatSelectedKey = dateKey;
    applyHeatSelection(dateKey);
    renderHeatmapDetail(dateKey);
  }

  /** Esc: снять выделение и показать плашку «не выбрано» (Пульт). */
  function clearHeatSelection() {
    heatSelectedKey = null;
    // №16: в «Пульте» колонка деталей остаётся с плашкой; в «Карточках»
    // детали, как раньше, скрываются.
    if (isPultStatsLayer()) {
      renderHeatDetailEmpty();
    } else if (heatDetail) {
      heatDetail.hidden = true;
    }
    if (MR.statsHeat) {
      MR.statsHeat.render(heatModel, heatRenderOptions());
    }
  }

  /** Роуминг стрелками: ← → — неделя, ↑ ↓ — день. */
  function moveHeatFocus(step, from) {
    const startKey = heatStartKey();
    if (!startKey) return;
    const fromMs = heatParseKey(startKey);
    if (fromMs === null) return;
    const targetKey = heatDateKey(heatAddDays(fromMs, step));
    let exists = false;
    if (heatModel) {
      heatModel.weeks.forEach(function (week) {
        week.cells.forEach(function (cell) {
          if (cell.key === targetKey) exists = true;
        });
      });
    }
    if (!exists) return; // за краем сетки — остаёмся на месте
    selectHeatmapDay(targetKey);
  }

  function onHeatKeydown(event) {
    if (!event || event.defaultPrevented) return;

    const step = HEAT_ARROW_STEPS[event.key];
    if (step) {
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      moveHeatFocus(step, event.target);
      return;
    }

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const key = heatStartKey();
      if (key) selectHeatmapDay(key);
    }

    if (event.key === "Escape") {
      event.preventDefault();
      clearHeatSelection();
    }
  }

  /* ------------------------------------------------------------------------
     S3: сводка за период — 7 / 30 дней или всё время.
     Данные: getPeriodSummary / getPeriodStationRating из services/stats.js.
     Жанры честно только за «всё время»: поминутной разбивки жанров по дням
     нет, для 7/30 дней показываем вразумительную подпись, а не выдумку.
     ------------------------------------------------------------------------ */

  /** Подписи периодов для текстов и подписи ячеек. */
  const SUMMARY_PERIODS = [
    { key: 7, label: "7 дней", genLabel: "последние 7 дней" },
    { key: 30, label: "30 дней", genLabel: "последние 30 дней" },
    { key: "all", label: "Всё время", genLabel: "всё время" },
  ];

  /** Порядок period-ключей для сопоставления кнопок и данных. */
  function periodOfKey(key) {
    if (key === "all") return "all";
    const value = Number(key);
    return value === 7 ? 7 : (value === 30 ? 30 : "all");
  }

  let summarySection = null;
  let summaryMetrics = null;
  let summaryCompare = null;
  let summaryCoverage = null;
  let summaryGenres = null;
  let summaryGenresEmpty = null;
  let summaryStations = null;
  let summaryStationsEmpty = null;
  /** Кнопки периодов: key → кнопка. */
  let summaryPeriodButtons = new Map();
  /** Выбранный период: 7, 30 или "all". */
  let summaryPeriod = 7;

  /** «1 день / 2 дня / 5 дней» — локальная форма. */
  function summaryPluralDays(count) {
    return pluralDays(count);
  }

  /** Подпись «на 12% больше / на 5% меньше / как раньше». */
  function formatDelta(percent) {
    if (percent === null || percent === undefined) return "";
    if (percent === 0) return "как в предыдущем периоде";
    if (percent > 0) return "на " + percent + "% больше";
    return "на " + Math.abs(percent) + "% меньше";
  }

  /**
   * Клик по строке рейтинга: живая станция включается эфиром (toggle для
   * текущей — как клик по строке списка), удалённая станции не даёт
   * битую ссылку — строки просто нет среди кликабельных.
   */
  function playPeriodStation(stationId) {
    const station = store.findStation(stationId);
    if (!station) return; // станция удалена — без битой ссылки
    const playback = store.state.playback;
    if (playback.stationId === stationId) {
      MR.audio.toggle();
    } else {
      MR.audio.playStation(stationId);
    }
  }

  /** Рейтинг станций периода: кликабельные живые, удалённые — текстом. */
  function renderSummaryStations(rating) {
    if (!summaryStations) return;
    summaryStations.textContent = "";
    rating.forEach(function (item) {
      const station = item.station;
      const rowClass = station
        ? "stats-summary__station"
        : "stats-summary__station stats-summary__station--deleted";
      const row = dom.el("li", { class: rowClass });
      if (station) {
        const button = dom.el("button", {
          type: "button",
          class: "stats-summary__station-btn",
          attrs: {
            "data-station-id": station.id,
            "title": "Включить «" + station.name + "»",
            "aria-label": "Включить «" + station.name + "»",
          },
          onClick: function () { playPeriodStation(station.id); },
        },
          dom.el("span", { class: "stats-summary__station-name", text: (station.emoji ? station.emoji + " " : "") + station.name })
        );
        row.appendChild(button);
      } else {
        row.appendChild(dom.el("span", {
          class: "stats-summary__station-name stats-summary__station-name--deleted",
          text: "Удалённая станция",
        }));
      }
      row.appendChild(dom.el("span", {
        class: "stats-summary__station-value",
        text: formatMinutes(item.seconds),
      }));
      summaryStations.appendChild(row);
    });
    if (summaryStationsEmpty) {
      summaryStationsEmpty.hidden = rating.length > 0;
    }
  }

  /** Доли жанров (только «всё время»): полоса и процент. */
  function renderSummaryGenres(genres) {
    if (!summaryGenres || !summaryGenresEmpty) return;
    summaryGenres.textContent = "";
    genres.forEach(function (item) {
      const percent = Math.max(4, Math.min(100, item.percent));
      const bar = dom.el("span", { class: "stats-bar", "aria-hidden": "true" },
        dom.el("span", { class: "stats-bar__fill", style: { width: percent + "%" } })
      );
      summaryGenres.appendChild(dom.el("li", { class: "stats-row stats-row--genre" },
        dom.el("span", { class: "stats-row__name", text: item.name }),
        dom.el("span", { class: "stats-row__value", text: formatMinutes(item.seconds) + " · " + item.percent + "%" }),
        bar
      ));
    });
    summaryGenresEmpty.hidden = genres.length > 0;
    summaryGenresEmpty.textContent = "Данные по жанрам за период не сохранились: жанры считаются только за всё время.";
  }

  /** Показатели: время, активные дни, среднее за активный день. */
  function renderSummaryMetrics(info, period) {
    if (!summaryMetrics) return;
    summaryMetrics.textContent = "";

    const metrics = [
      ["Время", info.seconds > 0 ? formatMinutes(info.seconds) : "Нет прослушивания"],
    ];
    if (period === "all") {
      metrics.push(["Активные дни", info.activeDays
        ? info.activeDays + " " + summaryPluralDays(info.activeDays)
        : "Нет дней"]);
      metrics.push(["Среднее за день", info.activeDays > 0
        ? formatMinutes(info.seconds / info.activeDays)
        : "—"]);
    } else {
      metrics.push(["Активные дни", info.activeDays
        ? info.activeDays + " " + summaryPluralDays(info.activeDays) +
          " из " + info.windowDays
        : "0 из " + info.windowDays]);
      metrics.push(["Среднее за активный день", info.activeDays > 0
        ? formatMinutes(info.averageSecondsPerActiveDay)
        : "—"]);
    }

    metrics.forEach(function (pair) {
      summaryMetrics.appendChild(dom.el("li", { class: "stats-summary__metric" },
        dom.el("span", { class: "stats-summary__metric-label", text: pair[0] }),
        dom.el("span", { class: "stats-summary__metric-value", text: pair[1] })
      ));
    });
  }

  /** Сравнение с предыдущим периодом — только при полной базе. */
  function renderSummaryCompare(info, period) {
    if (!summaryCompare) return;
    if (period === "all" || !info.hasBase || info.deltaPercent === null) {
      summaryCompare.hidden = true;
      summaryCompare.textContent = "";
      return;
    }
    summaryCompare.hidden = false;
    summaryCompare.textContent = "К предыдущим " + (period === 7 ? 7 : 30) + " дням: " +
      formatDelta(info.deltaPercent) + " (" +
      formatMinutes(info.seconds) + " против " + formatMinutes(info.previousSeconds) + ").";
  }

  /** Неполный охват: период ещё не закончился, дни ещё будут. */
  function renderSummaryCoverage(info, period) {
    if (!summaryCoverage) return;
    if (period === "all" || info.complete) {
      summaryCoverage.hidden = true;
      summaryCoverage.textContent = "";
      return;
    }
    summaryCoverage.hidden = false;
    summaryCoverage.textContent = "Неполный охват: статистика покрывает " +
      info.coveredDays + " " + summaryPluralDays(info.coveredDays) +
      " из " + info.windowDays + " — период ещё не закончился, дни ещё будут.";
  }

  /** Перерисовка сводки по выбранному периоду. */
  function renderSummary() {
    if (!summarySection) return;
    const period = summaryPeriod;
    const info = MR.stats.getPeriodSummary(period, Date.now());
    const rating = MR.stats.getPeriodStationRating(period, Date.now());

    renderSummaryMetrics(info, period);
    renderSummaryCompare(info, period);
    renderSummaryCoverage(info, period);
    renderSummaryGenres(period === "all" ? info.genres : []);
    renderSummaryStations(rating);
  }

  /** Переключение периода: обновляем кнопки и сводку. */
  function setSummaryPeriod(next) {
    summaryPeriod = periodOfKey(next);
    summaryPeriodButtons.forEach(function (button, key) {
      button.setAttribute("aria-pressed", String(periodOfKey(key) === summaryPeriod));
    });
    renderSummary();
  }

  /** Инициализация DOM сводки: кнопки периодов и контейнеры. */
  function initSummary() {
    summarySection = dom.$("#stats-summary");
    summaryMetrics = dom.$("#stats-summary-metrics");
    summaryCompare = dom.$("#stats-summary-compare");
    summaryCoverage = dom.$("#stats-summary-coverage");
    summaryGenres = dom.$("#stats-summary-genres");
    summaryGenresEmpty = dom.$("#stats-summary-genres-empty");
    summaryStations = dom.$("#stats-summary-stations");
    summaryStationsEmpty = dom.$("#stats-summary-stations-empty");
    if (!summarySection || !summaryMetrics) return;

    summaryPeriodButtons = new Map();
    SUMMARY_PERIODS.forEach(function (item) {
      const button = dom.$("#stats-period-" + (item.key === "all" ? "all" : item.key));
      if (!button) return;
      summaryPeriodButtons.set(String(item.key), button);
      button.addEventListener("click", function () {
        setSummaryPeriod(item.key);
      });
    });

    setSummaryPeriod(summaryPeriod);
  }


  function init() {
    totalLabel = dom.$("#stats-total");
    stationsList = dom.$("#stats-stations");
    genresList = dom.$("#stats-genres");
    emptyLabel = dom.$("#stats-empty");
    if (!totalLabel) return;

    heatWrap = dom.$("#stats-heat-canvas-wrap");
    heatEmpty = dom.$("#stats-heatmap-empty");
    heatLegend = dom.$("#stats-heatmap-legend");
    heatDetail = dom.$("#stats-heatmap-detail");
    if (heatWrap && heatLegend) {
      buildHeatLegend();
      // Клавиатура карты живёт на canvas (MR.statsHeat), своя точка
      // Tab — tabindex="0" в разметке.
      if (MR.statsHeat && typeof MR.statsHeat.init === "function") {
        MR.statsHeat.init();
      }
    }

    // Сводка за период (S3): кнопки и первичная отрисовка.
    initSummary();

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
    mountPanel: mountPanel,
    unmountPanel: unmountPanel,
    refreshPanel: refreshPanel,
    render: render,
    exportJson: exportJson,
    exportCsv: exportCsv,
    exportDailyCsv: exportDailyCsv,
    importStats: pickImportFile,
    // Тепловая карта (S2) — для тестов и точечного обновления.
    buildHeatmapModel: buildHeatmapModel,
    heatLevelOf: heatLevelOf,
    renderHeatmap: renderHeatmap,
    selectHeatmapDay: selectHeatmapDay,
    // Сводка за период (S3) — для тестов и точечного обновления.
    renderSummary: renderSummary,
    setSummaryPeriod: setSummaryPeriod,
    getSummaryPeriod: function () { return summaryPeriod; },
    playPeriodStation: playPeriodStation,
  };
})(window);
