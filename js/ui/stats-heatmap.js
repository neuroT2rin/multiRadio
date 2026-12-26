/**
 * ui/stats-heatmap.js — календарная тепловая карта прослушивания на Canvas.
 *
 * Рисует ту же годовую решётку, что строит buildHeatmapModel() из
 * ui/stats.js (53 недели × 7 дней, столбец — неделя с понедельника):
 * клетки — скруглённые квадраты с уровнями акцента, off-дни (до начала
 * учёта и будущее) — тонкая рамка. Подписи месяцев сверху и дней недели
 * слева (Пн/Ср/Пт) рисуются в самом canvas.
 *
 * Геометрия без скролла: клетка считается от ширины контейнера
 * ((width − подписи) / 53 недели, минимум ~7px, максимум ~14px), высота
 * canvas вычисляется — вся карта видна целиком. Пересчёт по resize
 * (ResizeObserver с fallback на window resize).
 *
 * Интерактивность: клик по клетке выбирает день (колбэк в stats.js);
 * клетка владеет всей ячейкой шага сетки (cell + gap) — клик в зазор
 * или скруглённый угол между клетками выбирает клетку слева/сверху
 * (BUG[4]: раньше зазор давал null и клик «пропадал»), клик в поле
 * рамки за правым/нижним краем сетки прижимается к крайней клетке.
 * Подписи слева/сверху и точки за краем canvas — не выбираются. Canvas —
 * единственная точка Tab (tabindex="0", role="grid"), стрелки двигают
 * выделение, Enter — детали, Esc — снять выбор. Выбранная клетка
 * рисуется с рамкой.
 *
 * Hover Proximity Effect (3.18.15, только «Карточки»): при наведении на
 * клетку она плавно увеличивается (HOVER_SCALE) вокруг центра. Анимация —
 * короткий tween (HOVER_MS) на requestAnimationFrame, который сам
 * останавливается по завершении; постоянного rAF-цикла нет. Координаты
 * hit-test/выделения/клавиатуры не меняются: увеличенная клетка — только
 * отрисовка, выбор по-прежнему идёт по исходной сетке. Включает эффект
 * адаптер компоновки через setHoverProximity(), поэтому общий модуль не
 * знает названий компоновок.
 *
 * Подсказка при наведении: `pointermove`/`mousemove` (по поддержке
 * PointerEvent) находит клетку тем же hit-test'ом и показывает отдельный
 * DOM-элемент #stats-heat-tooltip (class .stats-heat__tooltip) в body —
 * fixed-портал, поэтому overflow панели/модалки её не режет. Текст —
 * только длительность дня либо «Нет прослушивания». Подсказка появляется
 * сразу (без таймера/rAF), центрируется над клеткой по горизонтали,
 * прижимается к краям вьюпорта (при нехватке места сверху — под клеткой).
 * Скрывается при уходе курсора, scroll, resize, blur, любом pointerdown/
 * keydown, перерисовке и dispose; touch-события подсказку не открывают.
 *
 * Рисование по событию (render/resize/selection), без постоянного rAF-цикла.
 * DPR ≤2, setTransform после изменения размеров.
 *
 * Связь с панелью деталей: после каждого measure() вызывается
 * options.onLayout(layout) (если передан). ui/stats.js использует его,
 * чтобы выровнять высоту блока описания дня по высоте карты (3.19.x,
 * «Пульт»): сама карта о панели ничего не знает и её геометрия от
 * содержимого деталей не зависит (BUG[5]).
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const utils = MR.utils;

  /** Число недель в окне карты (год, как в GitHub). */
  const WEEKS = 53;
  /** Дней в колонке-неделе. */
  const DAYS = 7;
  /** Дни недели для подписей слева: Пн, Ср, Пт. */
  const WEEKDAY_LABELS = { 0: "Пн", 2: "Ср", 4: "Пт" };
  /** Отступ слева под подписи дней недели. */
  const LEFT_LABEL = 22;
  /** Отступ сверху под подписи месяцев. */
  const TOP_LABEL = 16;
  /** Зазор между подписями и сеткой. */
  const LABEL_GAP = 4;
  /** Зазор между клетками в долях клетки (совпадает с CSS --heat-gap). */
  const GAP_RATIO = 0.22;
  /**
   * Минимальный/максимальный размер клетки: год обязан влезать целиком.
   * На узкой мобильной панели (≈336px) 53 недели помещаются только в
   * клетку ~4.8px — прежний минимум 7px делал canvas шире контейнера,
   * и глобальный canvas{max-width:100%} сжимал его по горизонтали
   * (клетки 5×7px, подписи месяцев наезжали друг на друга).
   */
  const CELL_MIN = 3;
  const CELL_MAX = 14;
  /**
   * Запас справа и снизу под рамки выделения и «сегодня». Сплошная рамка
   * выделения рисуется со смещением 2px от клетки и lineWidth 2 — её
   * внешний край выступает на 3px (2 + половина толщины), пунктирная
   * рамка «сегодня» — на 2px (1.5 + 0.5). Раньше запас был только справа
   * (2px) и отсутствовал снизу: у клеток нижнего ряда (например, «8 ноября»)
   * нижняя часть акцентной рамки срезалась краем canvas. Слева и сверху
   * запас уже дают подписи (LEFT_LABEL/TOP_LABEL + LABEL_GAP).
   */
  const RING_PAD = 3;
  /** Минимальный зазор между подписями месяцев, px. */
  const MONTH_LABEL_GAP = 5;
  /** Радиус скругления клетки в долях клетки (3–4px при клетке 11–13px). */
  const RADIUS_RATIO = 0.28;
  /** Уровни акцента: альфа заливки var(--accent-3) по уровню дня. */
  const LEVEL_ALPHA = [0.06, 0.38, 0.58, 0.8, 1];
  /** Тонкая рамка off-дня. */
  const OFF_BORDER_ALPHA_DARK = 0.16;
  /** Светлая тема: рамка заметнее, иначе off-клетки тонут на белом фоне. */
  const OFF_BORDER_ALPHA_LIGHT = 0.3;
  /** Прозрачность фона нулевой клетки. */
  const EMPTY_FILL_DARK = "rgba(255, 255, 255, 0.06)";
  /** Светлая тема: заливка контрастнее белого фона (QA-fix2). */
  const EMPTY_FILL_LIGHT = "rgba(20, 40, 70, 0.14)";
  /** Hover Proximity: прибавка к размеру клетки (16% — заметно, но аккуратно). */
  const HOVER_SCALE = 0.16;
  /** Длительность увеличения/уменьшения клетки, мс. */
  const HOVER_MS = 130;

  /* --- Подсказка при наведении --- */
  /** id/класс подсказки (элемент живёт в body, вне overflow-предков canvas). */
  const TOOLTIP_ID = "stats-heat-tooltip";
  const TOOLTIP_CLASS = "stats-heat__tooltip";
  /** Текст дня без прослушивания (ровно эта фраза — см. задачу). */
  const TOOLTIP_EMPTY = "Нет прослушивания";
  /** Отступ подсказки от края вьюпорта и от клетки, CSS-пиксели. */
  const TOOLTIP_EDGE = 8;
  const TOOLTIP_OFFSET = 6;
  /** После touch mousemove-эмуляция не открывает подсказку, мс. */
  const TOUCH_GRACE_MS = 800;

  let container = null;
  let canvas = null;
  let ctx = null;
  let resizeObserver = null;
  let resizeHandler = null;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let layout = null;
  let model = null;
  let options = null;
  let disposed = true;
  /** Hover Proximity включён активной компоновкой (setHoverProximity). */
  let hoverEnabled = false;
  /** Клетка под указателем (dateKey); null — наведения нет. */
  let hoverKey = null;
  /** Текущая анимационная доля увеличения 0..1. */
  let hoverProgress = 0;
  /** Начало и границы текущего tween. */
  let hoverFrom = 0;
  let hoverTo = 0;
  let hoverStart = 0;
  /** Единственный запланированный кадр tween (не постоянный цикл). */
  let hoverFrame = null;
  let tooltip = null;
  /** Показанная клетка {weekIndex, dayIndex} или null. */
  let tooltipCell = null;
  let hoverPointerEvents = false;
  let lastTouchAt = 0;
  let dismissBound = false;

  /* --- Утилиты --- */

  function clamp(value, min, max) {
    return utils && typeof utils.clamp === "function"
      ? utils.clamp(value, min, max)
      : Math.min(max, Math.max(min, value));
  }

  function isLightTheme() {
    const doc = global.document;
    if (!doc || !doc.documentElement) return false;
    return doc.documentElement.getAttribute("data-theme") === "light";
  }

  /**
   * Читает токены темы через getComputedStyle: --accent-3, --accent
   * (рамка выделения) и --text-dim (подписи). Возвращается к базовым
   * значениям, если CSS недоступен (тесты, ранний запуск).
   */
  function readThemeColors() {
    const light = isLightTheme();
    const fallback = light
      ? { accent3: "#0e93a6", accent: "#0b78a8", textDim: "#6b7c94" }
      : { accent3: "#22d3ee", accent: "#38bdf8", textDim: "#6b7f9e" };
    try {
      const doc = global.document;
      if (!doc || !doc.defaultView || !doc.documentElement) return fallback;
      const computed = doc.defaultView.getComputedStyle(doc.documentElement);
      if (!computed || typeof computed.getPropertyValue !== "function") {
        return fallback;
      }
      const accent3 = computed.getPropertyValue("--accent-3").trim();
      const accent = computed.getPropertyValue("--accent").trim();
      const textDim = computed.getPropertyValue("--text-dim").trim();
      return {
        accent3: accent3 || fallback.accent3,
        accent: accent || fallback.accent,
        textDim: textDim || fallback.textDim,
      };
    } catch (error) {
      return fallback;
    }
  }

  /** Разбирает «#rgb»/«#rrggbb» в [r, g, b]; кривой цвет — null. */
  function parseHexColor(hex) {
    if (typeof hex !== "string") return null;
    const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
    if (!match) return null;
    let body = match[1];
    if (body.length === 3) {
      body = body[0] + body[0] + body[1] + body[1] + body[2] + body[2];
    }
    return [
      parseInt(body.slice(0, 2), 16),
      parseInt(body.slice(2, 4), 16),
      parseInt(body.slice(4, 6), 16),
    ];
  }

  /** Цвет с альфой: parseHexColor → rgba(). */
  function withAlpha(hex, alpha) {
    const rgb = parseHexColor(hex);
    if (!rgb) return "rgba(56, 189, 248, " + alpha + ")";
    return "rgba(" + rgb[0] + ", " + rgb[1] + ", " + rgb[2] + ", " + alpha + ")";
  }

  /* --- Геометрия --- */

  /**
   * Вычисляет раскладку по ширине контейнера: клетка, зазор, высота.
   * Чистая функция — тестируется напрямую (без DOM).
   *
   * @param {number} availableWidth ширина под сетку (контейнер минус подписи)
   * @returns {{cell:number, gap:number, gridWidth:number, gridHeight:number,
   *            width:number, height:number, radius:number,
   *            gridX:number, gridY:number}}
   */
  function computeLayout(availableWidth) {
    const inner = Math.max(1, Number(availableWidth) || 0);
    // Клетка и зазор: зазор фиксирован в долях клетки, 53 колонки.
    const raw = inner / (WEEKS + (WEEKS - 1) * GAP_RATIO);
    const cell = clamp(raw, CELL_MIN, CELL_MAX);
    const gap = cell * GAP_RATIO;
    const radius = Math.max(1, cell * RADIUS_RATIO);
    const gridWidth = WEEKS * cell + (WEEKS - 1) * gap;
    const gridHeight = DAYS * cell + (DAYS - 1) * gap;
    return {
      cell: cell,
      gap: gap,
      radius: radius,
      gridWidth: gridWidth,
      gridHeight: gridHeight,
      gridX: LEFT_LABEL + LABEL_GAP,
      gridY: TOP_LABEL + LABEL_GAP,
      width: Math.ceil(LEFT_LABEL + LABEL_GAP + gridWidth + RING_PAD),
      height: Math.ceil(TOP_LABEL + LABEL_GAP + gridHeight + RING_PAD),
    };
  }

  /** Актуальная раскладка (после measure). */
  function getLayout() {
    return layout;
  }

  /**
   * Сообщает панели статистики актуальную раскладку карты. Колбэк
   * необязательный: без него модуль работает как раньше. Ошибка панели
   * не должна ломать отрисовку/хит-тест карты.
   */
  function notifyLayout() {
    if (!layout) return;
    const handler = options && typeof options.onLayout === "function"
      ? options.onLayout
      : null;
    if (!handler) return;
    try {
      handler(layout);
    } catch (error) {
      console.error("[MultiRadio] statsHeat: onLayout:", error);
    }
  }

  /** Пересчитывает размеры canvas по контейнеру; true при изменении. */
  function measure() {
    if (!canvas || !container) return false;
    // clientWidth — ЛЕЙАУТНАЯ ширина, без transform. getBoundingClientRect
    // возвращает масштабированный размер: при открытии модалки статистики
    // («Карточки») идёт анимация scale, и первый measure() во время неё
    // запоминал уменьшенную ширину. До следующего render (клик по дню)
    // карта оставалась уже, а в момент выбора «прыгала» вправо/шире —
    // ровно баг «шкала сдвигается при выборе дня». Fallback на rect —
    // для тестовых/урезанных DOM без clientWidth.
    const layoutWidth = Number(container.clientWidth);
    const boxWidth = layoutWidth > 0
      ? layoutWidth
      : container.getBoundingClientRect().width;
    const available = Math.max(1, Math.round(boxWidth)) - LEFT_LABEL - LABEL_GAP - RING_PAD;
    const nextLayout = computeLayout(available);
    const nextWidth = nextLayout.width;
    const nextHeight = nextLayout.height;
    const nextDpr = Math.min(global.devicePixelRatio || 1, 2);

    if (nextWidth === width && nextHeight === height && nextDpr === dpr && layout) {
      return false;
    }

    width = nextWidth;
    height = nextHeight;
    dpr = nextDpr;
    layout = nextLayout;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    if (canvas.style) {
      canvas.style.width = width + "px";
      canvas.style.height = height + "px";
    }
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  }

  /**
   * Хит-тест: координаты внутри canvas (CSS-пиксели от левого верхнего
   * угла) → дата выбранной клетки, null — мимо сетки.
   */
  function hitTest(x, y) {
    if (!layout || !model) return null;
    const grid = hitCell(x, y);
    if (!grid) return null;
    return cellDateKey(grid.weekIndex, grid.dayIndex);
  }

  /**
   * Координаты → {weekIndex, dayIndex}. Клетка владеет всей ячейкой шага
   * сетки (cell + gap): клик в зазор между клетками (и в скруглённый
   * угол) относится к клетке слева/сверху — любая точка поля сетки
   * выбирает какую-то клетку. Клик в запас рамки выделения за правым/
   * нижним краем сетки (RING_PAD, внутри canvas) прижимается к крайней
   * клетке. null — вне карты: подписи слева/сверху и точки за краем
   * canvas.
   */
  function hitCell(x, y) {
    if (!layout) return null;
    // Строго внутри canvas карты — за краем клик не выбирает ничего.
    if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) return null;
    const innerX = x - layout.gridX;
    const innerY = y - layout.gridY;
    // Подписи дней недели (слева) и месяцев (сверху) — не карта.
    if (innerX < 0 || innerY < 0) return null;
    const stepX = layout.cell + layout.gap;
    const stepY = layout.cell + layout.gap;
    // Индекс поля шага: floor без проверки «строго внутри клетки» — зазор
    // относится к клетке слева/сверху; кламп прижимает клики в поле рамки
    // за правым/нижним краем сетки к крайней клетке.
    const weekIndex = Math.floor(innerX / stepX);
    const dayIndex = Math.floor(innerY / stepY);
    return {
      weekIndex: clamp(weekIndex, 0, WEEKS - 1),
      dayIndex: clamp(dayIndex, 0, DAYS - 1),
    };
  }

  /** Клетка решётки по индексам (границы проверяет модель). */
  function cellAt(weekIndex, dayIndex) {
    if (!model) return null;
    const week = model.weeks && model.weeks[weekIndex];
    if (!week) return null;
    return week.cells && week.cells[dayIndex] ? week.cells[dayIndex] : null;
  }

  function cellDateKey(weekIndex, dayIndex) {
    const cell = cellAt(weekIndex, dayIndex);
    return cell ? cell.key : null;
  }

  /** Центр клетки в CSS-пикселях (для hover/подсказки). */
  function cellCenter(weekIndex, dayIndex) {
    if (!layout) return null;
    const stepX = layout.cell + layout.gap;
    const stepY = layout.cell + layout.gap;
    return {
      x: layout.gridX + weekIndex * stepX + layout.cell / 2,
      y: layout.gridY + dayIndex * stepY + layout.cell / 2,
    };
  }

  /* --- Hover Proximity (только при включении адаптером компоновки) --- */

  /**
   * Включает/выключает увеличение клетки при наведении. Вызывает адаптер
   * активной компоновки (в «Карточках» — true, в «Пульте» — false); сам
   * stats-heatmap.js названий компоновок не знает.
   */
  function setHoverProximity(enabled) {
    const next = Boolean(enabled);
    if (next === hoverEnabled) return;
    hoverEnabled = next;
    if (!next) {
      cancelHoverFrame();
      hoverKey = null;
      hoverProgress = 0;
      hoverFrom = 0;
      hoverTo = 0;
      draw();
    }
  }

  function hoverState() {
    return { enabled: hoverEnabled, key: hoverKey, progress: hoverProgress, target: hoverTo };
  }

  function nowMs() {
    const perf = global.performance;
    if (perf && typeof perf.now === "function") return perf.now();
    return Date.now();
  }

  function cancelHoverFrame() {
    if (hoverFrame !== null && typeof global.cancelAnimationFrame === "function") {
      global.cancelAnimationFrame(hoverFrame);
    }
    hoverFrame = null;
  }

  /** Один кадр tween: перерисовка и самопланирование только до конца. */
  function hoverStep(timestamp) {
    hoverFrame = null;
    const stamp = Number.isFinite(Number(timestamp)) ? Number(timestamp) : nowMs();
    const elapsed = Math.max(0, stamp - hoverStart);
    const t = HOVER_MS > 0 ? clamp(elapsed / HOVER_MS, 0, 1) : 1;
    const eased = 1 - Math.pow(1 - t, 3);
    hoverProgress = hoverFrom + (hoverTo - hoverFrom) * eased;
    if (t >= 1) {
      hoverProgress = hoverTo;
      if (hoverTo === 0) hoverKey = null;
    }
    draw();
    if (t < 1 && typeof global.requestAnimationFrame === "function") {
      hoverFrame = global.requestAnimationFrame(hoverStep);
    }
  }

  /**
   * Плавно ведёт hoverProgress к target. reduced-motion/без rAF — сразу
   * конечное состояние без анимации. Цикл не постоянный: кадр планируется
   * только пока t < 1.
   */
  function animateHoverTo(target) {
    const reduced = utils && typeof utils.prefersReducedMotion === "function" &&
      utils.prefersReducedMotion();
    hoverFrom = hoverProgress;
    hoverTo = target;
    if (reduced || typeof global.requestAnimationFrame !== "function") {
      cancelHoverFrame();
      hoverProgress = target;
      if (target === 0) hoverKey = null;
      draw();
      return;
    }
    hoverStart = nowMs();
    if (hoverFrame === null) hoverFrame = global.requestAnimationFrame(hoverStep);
  }

  function clearHover() {
    if (!hoverKey && hoverTo === 0) return;
    animateHoverTo(0);
  }

  /** Снять подсветку сразу (без tween) — тач/выключение эффекта. */
  function resetHover() {
    cancelHoverFrame();
    hoverKey = null;
    hoverProgress = 0;
    hoverFrom = 0;
    hoverTo = 0;
    draw();
  }

  /* --- Подсказка при наведении --- */

  /**
   * Секунды → человеческая длительность в том же виде, что formatMinutes
   * в ui/stats.js: «< 1 мин» / «45 мин» / «2 ч» / «2 ч 15 мин».
   */
  function formatTipDuration(seconds) {
    const minutes = Math.round(Math.max(0, Number(seconds) || 0) / 60);
    if (minutes < 1) return "< 1 мин";
    if (minutes < 60) return minutes + " мин";
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return hours + " ч" + (rest ? " " + rest + " мин" : "");
  }

  /**
   * Текст подсказки: ТОЛЬКО длительность прослушивания дня либо фраза
   * об отсутствии. Даты/станции/жанры сюда не попадают (они — в деталях
   * дня по клику). Будущее и дни до начала учёта прослушивания не имеют.
   */
  function tipTextForCell(cell) {
    if (!cell || cell.kind !== "tracked") return TOOLTIP_EMPTY;
    const seconds = Number(cell.seconds) || 0;
    if (seconds <= 0) return TOOLTIP_EMPTY;
    return formatTipDuration(seconds);
  }

  /**
   * Создаёт (лениво) и возвращает подсказку. Она всегда — прямой ребёнок
   * body: fixed-позиционирование считает viewport, а не плавающую панель,
   * поэтому её не обрезает overflow: hidden у .stats-heat__wrap/модалки.
   */
  function ensureTooltip() {
    const doc = global.document;
    if (!doc || !doc.body || typeof doc.createElement !== "function") return null;
    if (!tooltip) {
      tooltip = doc.createElement("div");
      tooltip.id = TOOLTIP_ID;
      tooltip.className = TOOLTIP_CLASS;
      tooltip.setAttribute("role", "tooltip");
      tooltip.setAttribute("aria-hidden", "true");
      tooltip.hidden = true;
    }
    if (tooltip.parentNode !== doc.body) doc.body.appendChild(tooltip);
    return tooltip;
  }

  /** Убирает узел подсказки из body (с запасом для урезанных DOM-стабов). */
  function removeTooltipNode() {
    if (!tooltip) return;
    const parent = tooltip.parentNode;
    if (parent && typeof parent.removeChild === "function") {
      parent.removeChild(tooltip);
    } else if (parent && Array.isArray(parent.children)) {
      const index = parent.children.indexOf(tooltip);
      if (index !== -1) parent.children.splice(index, 1);
      tooltip.parentNode = null;
    }
    tooltip = null;
  }

  /** Прямоугольник клетки в координатах viewport (для позиции подсказки). */
  function cellViewportRect(weekIndex, dayIndex) {
    if (!canvas || !layout) return null;
    const rect = canvas.getBoundingClientRect();
    const stepX = layout.cell + layout.gap;
    const stepY = layout.cell + layout.gap;
    const left = rect.left + layout.gridX + weekIndex * stepX;
    const top = rect.top + layout.gridY + dayIndex * stepY;
    return {
      left: left,
      top: top,
      right: left + layout.cell,
      bottom: top + layout.cell,
      width: layout.cell,
      height: layout.cell,
    };
  }

  /** Фактический размер подсказки (offset* или getBoundingClientRect). */
  function tooltipSizeOrZero(node) {
    if (!node) return { width: 0, height: 0 };
    let boxWidth = 0;
    let boxHeight = 0;
    if (typeof node.getBoundingClientRect === "function") {
      const rect = node.getBoundingClientRect();
      boxWidth = rect && Number(rect.width) ? rect.width : 0;
      boxHeight = rect && Number(rect.height) ? rect.height : 0;
    }
    return {
      width: Number(node.offsetWidth) || boxWidth || 0,
      height: Number(node.offsetHeight) || boxHeight || 0,
    };
  }

  /**
   * Ставит подсказку ровно над клеткой по центру (горизонтальный центр
   * клетки = центр подсказки) и прижимает к краям viewport с отступом
   * TOOLTIP_EDGE. Если сверху места нет — раскрывает под клеткой; если
   * подсказка не влезает по высоте — клампит в viewport.
   */
  function positionTooltip(cellRect) {
    if (!tooltip || !cellRect) return null;
    const doc = global.document;
    const root = doc && doc.documentElement ? doc.documentElement : null;
    const viewportWidth = Number(global.innerWidth) ||
      (root && Number(root.clientWidth)) || 0;
    const viewportHeight = Number(global.innerHeight) ||
      (root && Number(root.clientHeight)) || 0;
    const size = tooltipSizeOrZero(tooltip);
    const centerX = cellRect.left + cellRect.width / 2;

    let left = centerX - size.width / 2;
    if (viewportWidth > 0) {
      left = clamp(left, TOOLTIP_EDGE,
        Math.max(TOOLTIP_EDGE, viewportWidth - TOOLTIP_EDGE - size.width));
    }
    let top = cellRect.top - size.height - TOOLTIP_OFFSET;
    if (top < TOOLTIP_EDGE) top = cellRect.bottom + TOOLTIP_OFFSET;
    if (viewportHeight > 0) {
      top = clamp(top, TOOLTIP_EDGE,
        Math.max(TOOLTIP_EDGE, viewportHeight - TOOLTIP_EDGE - size.height));
    }

    const leftPx = Math.round(left);
    const topPx = Math.round(top);
    if (tooltip.style) {
      tooltip.style.left = leftPx + "px";
      tooltip.style.top = topPx + "px";
    }
    return { left: leftPx, top: topPx, width: size.width, height: size.height };
  }

  /**
   * Показать подсказку для клетки. Возвращает true, если она показана.
   * Без таймеров/rAF — синхронно, сразу после наведения.
   */
  function showTooltip(weekIndex, dayIndex) {
    if (disposed || !canvas || !layout || !model) return false;
    const cell = cellAt(weekIndex, dayIndex);
    if (!cell) return false;
    const node = ensureTooltip();
    if (!node) return false;
    // Только textContent: содержимое — доверенный текст, без innerHTML.
    node.textContent = tipTextForCell(cell);
    node.hidden = false;
    node.setAttribute("aria-hidden", "false");
    tooltipCell = { weekIndex: weekIndex, dayIndex: dayIndex };
    positionTooltip(cellViewportRect(weekIndex, dayIndex));
    return true;
  }

  /** Скрыть подсказку. Повторный вызов безопасен. */
  function hideTooltip() {
    tooltipCell = null;
    if (!tooltip) return;
    tooltip.hidden = true;
    tooltip.setAttribute("aria-hidden", "true");
  }

  /** Подсказка видима прямо сейчас? */
  function isTooltipVisible() {
    return Boolean(tooltip && !tooltip.hidden);
  }

  /** Наведение: тот же hit-test, что и у клика; мимо клетки — скрыть. */
  function onHoverMove(event) {
    if (!event || !canvas || !layout || !model) return;
    // Touch/pen hover не существует — подсказку не открываем.
    if (event.pointerType && event.pointerType !== "mouse") {
      hideTooltip();
      return;
    }
    // Старые браузеры без PointerEvent: после tap mousemove-эмуляция
    // не должна оставлять подсказку на тач-устройстве.
    if (lastTouchAt && Date.now() - lastTouchAt < TOUCH_GRACE_MS) {
      hideTooltip();
      return;
    }
    // Перетаскивание (зажата кнопка мыши) — не hover.
    if (event.buttons && event.buttons !== 0) {
      hideTooltip();
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const grid = hitCell(event.clientX - rect.left, event.clientY - rect.top);
    if (!grid) {
      hideTooltip();
      return;
    }
    if (tooltipCell && tooltipCell.weekIndex === grid.weekIndex &&
        tooltipCell.dayIndex === grid.dayIndex) return;
    showTooltip(grid.weekIndex, grid.dayIndex);
  }

  function onHoverLeave() {
    hideTooltip();
  }

  function onTouchStart() {
    lastTouchAt = Date.now();
    hideTooltip();
  }

  function onDismiss() {
    hideTooltip();
  }

  function bindTooltipEvents() {
    if (!canvas) return;
    hoverPointerEvents = typeof global.PointerEvent === "function" ||
      "onpointermove" in canvas;
    if (hoverPointerEvents) {
      canvas.addEventListener("pointermove", onHoverMove);
      canvas.addEventListener("pointerleave", onHoverLeave);
    } else {
      canvas.addEventListener("mousemove", onHoverMove);
      canvas.addEventListener("mouseleave", onHoverLeave);
    }
    canvas.addEventListener("touchstart", onTouchStart, { passive: true });
  }

  function unbindTooltipEvents() {
    if (!canvas) return;
    if (hoverPointerEvents) {
      canvas.removeEventListener("pointermove", onHoverMove);
      canvas.removeEventListener("pointerleave", onHoverLeave);
    } else {
      canvas.removeEventListener("mousemove", onHoverMove);
      canvas.removeEventListener("mouseleave", onHoverLeave);
    }
    canvas.removeEventListener("touchstart", onTouchStart);
  }

  /**
   * Глобальные причины закрыть подсказку: scroll любого контейнера
   * (capture), resize/blur окна, pointerdown/keydown в документе (кнопка
   * закрытия модалки/слоя), а также явный hideTooltip из stats.js при
   * закрытии панели.
   */
  function bindTooltipDismiss() {
    if (dismissBound) return;
    const doc = global.document;
    if (doc && typeof doc.addEventListener === "function") {
      doc.addEventListener("scroll", onDismiss, true);
      doc.addEventListener("pointerdown", onDismiss, true);
      doc.addEventListener("keydown", onDismiss, true);
    }
    if (typeof global.addEventListener === "function") {
      global.addEventListener("resize", onDismiss);
      global.addEventListener("blur", onDismiss);
    }
    dismissBound = true;
  }

  function unbindTooltipDismiss() {
    if (!dismissBound) return;
    const doc = global.document;
    if (doc && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("scroll", onDismiss, true);
      doc.removeEventListener("pointerdown", onDismiss, true);
      doc.removeEventListener("keydown", onDismiss, true);
    }
    if (typeof global.removeEventListener === "function") {
      global.removeEventListener("resize", onDismiss);
      global.removeEventListener("blur", onDismiss);
    }
    dismissBound = false;
  }

  /* --- Отрисовка --- */

  function roundRect(c, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + radius, y);
    c.lineTo(x + w - radius, y);
    c.quadraticCurveTo(x + w, y, x + w, y + radius);
    c.lineTo(x + w, y + h - radius);
    c.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    c.lineTo(x + radius, y + h);
    c.quadraticCurveTo(x, y + h, x, y + h - radius);
    c.lineTo(x, y + radius);
    c.quadraticCurveTo(x, y, x + radius, y);
    c.closePath();
  }

  /** Заливка клетки по уровню и виду дня. */
  function cellFill(cell, colors) {
    if (cell.kind !== "tracked") return "transparent";
    if (cell.level <= 0) {
      return isLightTheme() ? EMPTY_FILL_LIGHT : EMPTY_FILL_DARK;
    }
    return withAlpha(colors.accent3, LEVEL_ALPHA[clamp(cell.level, 1, 4)]);
  }

  /** Отрисовка подписей: месяцы сверху, дни недели слева. */
  function drawLabels(c, colors) {
    c.fillStyle = colors.textDim;

    // Дни недели слева (Пн/Ср/Пт на своих строках сетки).
    c.font = "9px " + fontStack();
    c.textAlign = "right";
    c.textBaseline = "middle";
    Object.keys(WEEKDAY_LABELS).forEach(function (dayIndex) {
      const index = Number(dayIndex);
      const y = layout.gridY + index * (layout.cell + layout.gap) + layout.cell / 2;
      c.fillText(WEEKDAY_LABELS[index], LEFT_LABEL - 4, y);
    });

    // Месяцы сверху: метка на колонке, содержащей 1-е число (span уже
    // посчитан моделью), текст прижат к левому краю колонки. На узкой
    // панели соседние метки не помещаются — метку, которая наехала бы на
    // предыдущую (или вышла за правый край), пропускаем.
    c.textAlign = "left";
    c.textBaseline = "alphabetic";
    c.font = "9px " + fontStack();
    const canMeasure = typeof c.measureText === "function";
    let prevRight = -Infinity;
    (model && model.months ? model.months : []).forEach(function (mark) {
      if (!mark || typeof mark.weekIndex !== "number") return;
      const x = layout.gridX + mark.weekIndex * (layout.cell + layout.gap);
      if (!mark.label) return;
      let labelWidth = mark.label.length * 5.6;
      if (canMeasure) {
        const measured = c.measureText(mark.label);
        if (measured && Number.isFinite(measured.width)) labelWidth = measured.width;
      }
      if (x < prevRight + MONTH_LABEL_GAP) return;
      if (x + labelWidth > layout.width - RING_PAD) return;
      c.fillText(mark.label, x, TOP_LABEL - 4);
      prevRight = x + labelWidth;
    });
  }

  function fontStack() {
    return '"Inter", "Segoe UI", system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif';
  }

  /** Рисует одну клетку с заданным размером/радиусом (норма или hover). */
  function paintCell(cell, x, y, size, radius, colors) {
    if (cell.kind !== "tracked") {
      // off-день: тонкая рамка без заливки.
      ctx.strokeStyle = withAlpha(colors.accent3, isLightTheme()
        ? OFF_BORDER_ALPHA_LIGHT
        : OFF_BORDER_ALPHA_DARK);
      ctx.lineWidth = 1;
      roundRect(ctx, x + 0.5, y + 0.5, size - 1, size - 1, radius);
      ctx.stroke();
      return;
    }

    ctx.fillStyle = cellFill(cell, colors);
    roundRect(ctx, x, y, size, size, radius);
    ctx.fill();
  }

  /** Рисует карту: клетки, подписи, выделение, сегодня. */
  function draw() {
    if (!ctx || !layout || !model) return;
    const colors = readThemeColors();
    const selectedKey = options && options.selected ? options.selected : null;
    const todayKey = model.todayKey || null;
    const stepX = layout.cell + layout.gap;
    const stepY = layout.cell + layout.gap;
    const hoverActive = Boolean(hoverKey) && hoverProgress > 0;
    const hoverScale = 1 + HOVER_SCALE * clamp(hoverProgress, 0, 1);
    let hovered = null;

    ctx.clearRect(0, 0, width, height);

    // Клетки. Увеличиваемая клетка рисуется последней и в масштабе —
    // исходная позиция/размер сетки при этом не меняются.
    model.weeks.forEach(function (week) {
      week.cells.forEach(function (cell) {
        const x = layout.gridX + week.index * stepX;
        const y = layout.gridY + cellRow(cell) * stepY;
        if (hoverActive && cell.key === hoverKey) {
          hovered = { cell: cell, x: x, y: y };
          return;
        }
        paintCell(cell, x, y, layout.cell, layout.radius, colors);
      });
    });

    if (hovered) {
      const size = layout.cell * hoverScale;
      const offset = (size - layout.cell) / 2;
      paintCell(hovered.cell, hovered.x - offset, hovered.y - offset,
        size, layout.radius * hoverScale, colors);
    }

    // Сегодня: пунктирная рамка поверх клетки.
    if (todayKey) {
      const todayCell = findCellByKey(todayKey);
      if (todayCell) {
        ctx.strokeStyle = colors.textDim;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        roundRect(ctx, todayCell.x - 1.5, todayCell.y - 1.5,
          layout.cell + 3, layout.cell + 3, layout.radius);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Выбранный день: сплошная рамка акцента.
    if (selectedKey) {
      const selected = findCellByKey(selectedKey);
      if (selected) {
        ctx.strokeStyle = colors.accent;
        ctx.lineWidth = 2;
        roundRect(ctx, selected.x - 2, selected.y - 2,
          layout.cell + 4, layout.cell + 4, layout.radius);
        ctx.stroke();
      }
    }

    drawLabels(ctx, colors);
  }

  /** Строка клетки: индекс дня в неделе (0 = Пн). */
  function cellRow(cell) {
    const date = new Date(cell.ms);
    return (date.getDay() + 6) % 7;
  }

  /** Позиция клетки по dateKey (для выделения). */
  function findCellByKey(dateKey) {
    if (!layout || !model) return null;
    let found = null;
    model.weeks.forEach(function (week) {
      if (found) return;
      week.cells.forEach(function (cell) {
        if (found) return;
        if (cell.key === dateKey) {
          found = {
            x: layout.gridX + week.index * (layout.cell + layout.gap),
            y: layout.gridY + cellRow(cell) * (layout.cell + layout.gap),
            weekIndex: week.index,
            dayIndex: cellRow(cell),
          };
        }
      });
    });
    return found;
  }

  /* --- Взаимодействие --- */

  /** Данные для отрисовки: {model, selected, onSelect}. */
  function render(nextModel, opts) {
    // Новая модель/раскладка — старая подсказка уже не про эту клетку.
    hideTooltip();
    model = nextModel || null;
    options = opts || {};
    // Новая модель могла не содержать прежнюю клетку под указателем.
    if (hoverKey && !findCellByKey(hoverKey)) {
      cancelHoverFrame();
      hoverKey = null;
      hoverProgress = 0;
      hoverFrom = 0;
      hoverTo = 0;
    }
    if (!canvas) return;
    measure();
    draw();
    // Панель деталей равна по высоте карте (раскладка «Пульт»): отдаём
    // ей готовую геометрию. Карта при этом ничего не читает из деталей.
    notifyLayout();
  }

  function onSelect(dateKey) {
    const handler = options && typeof options.onSelect === "function"
      ? options.onSelect
      : null;
    if (handler) handler(dateKey);
  }

  /** События мыши/клавиатуры: клик и стрелки работают через canvas. */
  function onPointer(event) {
    if (!event || event.type !== "click") return;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const dateKey = hitTest(x, y);
    if (dateKey) onSelect(dateKey);
  }

  /**
   * Наведение: hit-test остаётся прежним (координаты клетки не меняются),
   * меняется только отрисовка. pointerType touch не подсвечиваем — на
   * сенсорном экране hover «залипал» бы после тапа.
   */
  function onPointerMove(event) {
    if (!hoverEnabled || !event || !canvas || !layout || !model) return;
    if (event.pointerType === "touch") {
      resetHover();
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const grid = hitCell(event.clientX - rect.left, event.clientY - rect.top);
    const cell = grid ? cellAt(grid.weekIndex, grid.dayIndex) : null;
    const dateKey = cell ? cell.key : null;

    if (!dateKey) {
      clearHover();
      return;
    }
    if (dateKey === hoverKey) {
      // Указатель вернулся на ту же клетку во время уменьшения — растим снова.
      if (hoverTo !== 1) animateHoverTo(1);
      return;
    }

    hoverKey = dateKey;
    hoverProgress = 0;
    animateHoverTo(1);
  }

  function onPointerLeave() {
    clearHover();
  }

  /** Стартовая клетка роуминга: выбранный день, сегодня или последняя. */
  function startCell() {
    if (!model) return null;
    const selected = options && options.selected ? options.selected : null;
    if (selected) {
      const found = findCellByKey(selected);
      if (found) return found;
    }
    if (model.todayKey) {
      const found = findCellByKey(model.todayKey);
      if (found) return found;
    }
    const lastWeek = model.weeks[model.weeks.length - 1];
    if (lastWeek) return { weekIndex: lastWeek.index, dayIndex: 6 };
    return null;
  }

  function onKeydown(event) {
    if (!event || event.defaultPrevented) return;
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;

    const arrow = ARROW_STEPS[event.key];
    if (arrow) {
      event.preventDefault();
      moveSelection(arrow);
      return;
    }

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const cell = startCell();
      if (cell) {
        const dateKey = cellDateKey(cell.weekIndex, cell.dayIndex);
        if (dateKey) onSelect(dateKey);
      }
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      if (options && typeof options.onEscape === "function") options.onEscape();
    }
  }

  const ARROW_STEPS = {
    ArrowLeft: -7,
    ArrowRight: 7,
    ArrowUp: -1,
    ArrowDown: 1,
  };

  /** Роуминг стрелками: двигаем выделение, клик края — остаёмся. */
  function moveSelection(step) {
    const from = startCell();
    if (!from || !model) return;
    const fromCell = cellAt(from.weekIndex, from.dayIndex);
    if (!fromCell) return;
    const targetMs = fromCell.ms + step * 86400000;
    let target = null;
    model.weeks.forEach(function (week) {
      if (target) return;
      week.cells.forEach(function (cell) {
        if (target) return;
        if (cell.ms === targetMs) target = cell;
      });
    });
    if (!target) return; // за краем сетки — остаёмся
    onSelect(target.key);
  }

  /* --- Жизненный цикл --- */

  function attachResize() {
    detachResize();
    if (container && typeof global.ResizeObserver === "function") {
      resizeObserver = new global.ResizeObserver(function () {
        hideTooltip();
        if (measure()) draw();
        notifyLayout();
      });
      resizeObserver.observe(container);
      return;
    }
    resizeHandler = function () {
      hideTooltip();
      if (measure()) draw();
      notifyLayout();
    };
    global.addEventListener("resize", resizeHandler);
  }

  function detachResize() {
    if (resizeObserver) {
      if (typeof resizeObserver.disconnect === "function") resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (resizeHandler) {
      global.removeEventListener("resize", resizeHandler);
      resizeHandler = null;
    }
  }

  function init() {
    // main.js зовёт statsHeat.init() до statsUI.init(), а тот — ещё раз:
    // повторный init не должен плодить слушатели/подсказку.
    if (!disposed && canvas && container) return;
    const doc = global.document;
    if (!doc || typeof doc.querySelector !== "function") return;
    container = doc.querySelector("#stats-heat-canvas-wrap");
    canvas = doc.querySelector("#stats-heat-canvas");
    if (!container || !canvas) return;
    ctx = canvas.getContext && canvas.getContext("2d") ? canvas.getContext("2d") : null;
    if (!ctx) {
      container = null;
      canvas = null;
      return;
    }

    canvas.setAttribute("tabindex", "0");
    canvas.setAttribute("role", "grid");
    canvas.setAttribute("aria-label", "Календарь прослушивания за год по неделям");

    canvas.addEventListener("click", onPointer);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerleave", onPointerLeave);
    canvas.addEventListener("keydown", onKeydown);
    ensureTooltip();
    bindTooltipEvents();
    bindTooltipDismiss();

    attachResize();
    disposed = false;
    measure();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    hideTooltip();
    if (canvas) {
      canvas.removeEventListener("click", onPointer);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("keydown", onKeydown);
    }
    unbindTooltipEvents();
    unbindTooltipDismiss();
    removeTooltipNode();
    detachResize();
    cancelHoverFrame();
    container = null;
    canvas = null;
    ctx = null;
    layout = null;
    model = null;
    options = null;
    hoverEnabled = false;
    hoverKey = null;
    hoverProgress = 0;
    hoverFrom = 0;
    hoverTo = 0;
    width = 0;
    height = 0;
    dpr = 1;
  }

  MR.statsHeat = {
    init: init,
    dispose: dispose,
    render: render,
    computeLayout: computeLayout,
    getLayout: getLayout,
    hitTest: hitTest,
    hitCell: hitCell,
    cellCenter: cellCenter,
    cellDateKey: cellDateKey,
    findCellByKey: findCellByKey,
    showTooltip: showTooltip,
    hideTooltip: hideTooltip,
    isTooltipVisible: isTooltipVisible,
    tipTextForCell: tipTextForCell,
    formatTipDuration: formatTipDuration,
    moveSelection: moveSelection,
    onKeydown: onKeydown,
    onPointer: onPointer,
    onPointerMove: onPointerMove,
    onPointerLeave: onPointerLeave,
    setHoverProximity: setHoverProximity,
    hoverState: hoverState,
    readThemeColors: readThemeColors,
    isLightTheme: isLightTheme,
    WEEKS: WEEKS,
    DAYS: DAYS,
    CELL_MIN: CELL_MIN,
    CELL_MAX: CELL_MAX,
    HOVER_SCALE: HOVER_SCALE,
    HOVER_MS: HOVER_MS,
    TOOLTIP_ID: TOOLTIP_ID,
    TOOLTIP_CLASS: TOOLTIP_CLASS,
    TOOLTIP_EMPTY: TOOLTIP_EMPTY,
  };
})(window);
