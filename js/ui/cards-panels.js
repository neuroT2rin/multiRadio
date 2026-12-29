/**
 * ui/cards-panels.js — перетаскивание и автоупаковка панелей «Карточек».
 *
 * Панели (.player-card, .views-card, #info-card, .quick-card, .groups-card)
 * живут в одной 12-колоночной сетке: #main становится grid, а обёртки
 * .content-grid/.content-main/.content-side — display: contents (DOM и id
 * сохраняются). Порядок и ширины хранятся в state.ui.cardsPanels; любое
 * изменение — только действиями стора (setCardsPanels/moveCardsPanel).
 *
 * Упаковщик (planLayout) идёт по порядку панелей и подбирает ширины из
 * набора 12/8/6/4 (3 — на планшете) так, чтобы в каждой строке не оставалось
 * внутренних дыр. Ширина при drop выбирается по горизонтальной зоне указателя
 * от ширины СТРОКИ (а не соседа): панель, пришедшая справа, у правого края
 * узкая (4), в центре — 6, ближе к левому краю — 8, а в дальней четверти
 * панели меняются местами; пришедшая слева — зеркально. Вставка «до/после»
 * соседа тоже определяется тем, откуда панель пришла, поэтому место не
 * зависит от размеров панелей. Уровень (строка) меняется, когда указатель
 * уходит за верхнюю/нижнюю границу соседней строки. Пока указатель внутри
 * собственной панели, предпросмотра нет и ширина сохраняется. Выше первой
 * строки — полноширинный «герой» (12), планшет — 6/3, телефон — 1.
 * `planLayout({pin, affinity})` не откатывает выбранную ширину и держит
 * панель в строке соседа (ширина строки делится между ними), drop коммитит
 * показанный предпросмотр одним действием стора.
 *
 * Жест: удержание 400 мс с допуском 7 px поднимает панель; вместо неё
 * показывается компактная карточка-призрак одного размера (название + иконка +
 * акцентная полоска) — 272×106 / 240×96 / 208×86 на десктопе / планшете /
 * телефоне; размер не зависит от размеров исходной панели. Призрак неотрывно
 * следует за указателем и получает тот же пружинный 3D-наклон, что призраки
 * станций/групп (ui/shared/ghost-tilt.js, классы css/reorder.css). На месте
 * панели — акцентная щель; остальные панели перетекают FLIP-анимацией 180 мс.
 * Drop пишет итог одним действием стора, Esc/pointercancel возвращают раскладку.
 * Указатель захватывается на #main (pointer capture): pointerup доставляется,
 * даже если курсор ушёл за окно, а внешняя потеря захвата корректно завершает
 * жест. Esc отменяет и активный жест, и подготовку (до срабатывания удержания);
 * события второго указателя (multi-touch) жест не трогают.
 *
 * #info-card иногда временно переносится MR.domHost в «Пульт»: модуль ищет
 * панели только внутри #main, поэтому отсутствие узла не ломает упаковку, а
 * MutationObserver переприменяет раскладку, когда узел вернулся.
 *
 * Видимость панелей — `ui.cardsPanels.hidden` (id известных панелей):
 * скрытая панель получает `hidden`, не участвует в упаковке и не становится
 * источником drag. Скрыть/показать можно из меню
 * «Вид → Интерфейс» (команда `cards:panel-toggle`) или бросив панель на
 * зону `#cards-panel-hidezone` с перечёркнутым глазом внизу экрана.
 * Минимум одна панель обязана остаться видимой — это правило UI: команда
 * и drop последней панели не скрывают её (info-тост/зона не появляется),
 * а стор принимает любую комбинацию (снимок/импорт остаётся совместимым).
 *
 * Ширины хранятся в шкале 12-колоночной сетки. Предпросмотр и drop считают
 * ширину для текущего брейкпоинта, но коммитят базовую (десктопную), если
 * показанная ширина — лишь проекция сохранённой (8→6 на планшете, любая→1 на
 * телефоне): иначе drop на узком экране перезаписывал бы раскладку 12 колонок.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const utils = MR.utils;

  /* --- Жест ------------------------------------------------------------- */
  const HOLD_MS = 400;          // удержание до подъёма панели (350–450 мс)
  const MOVE_CANCEL = 7;        // допуск смещения до старта (6–8 px)
  const GEOMETRY_MS = 80;       // троттлинг пересчёта слотов при scroll/resize
  const GHOST_MARGIN = 8;
  const ANCHOR_INSET = 10;
  /* Призрак панели — один компактный размер для всех панелей на брейкпоинте.
     3.20.10: оболочка уменьшена ровно на 20 % по каждой стороне относительно
     прежних 340×132 / 300×120 / 260×108 (пропорции сохранены), внутренние
     отступы/иконка/шрифт подобраны в css/layouts/cards-panels.css. Не считаем
     размер от rect исходной панели: иначе призрак плеера/станций «прыгает» по
     размеру и закрывает eye-off-зону. */
  const GHOST_SIZES = {
    desktop: { width: 272, height: 106 },
    tablet: { width: 240, height: 96 },
    mobile: { width: 208, height: 86 },
  };
  const FLIP_MS = 180;          // перетекание соседних панелей
  const LIFT_MS = 130;
  const LIFT_FROM = 0.94;
  const EXIT_MS = 150;
  const HIDE_ZONE_W = 132;      // зона скрытия: фиксированная геометрия,
  const HIDE_ZONE_H = 78;       //   по ней же считается hit-test во время drag
  const HIDE_ZONE_BOTTOM = 24;  //   отступ от низа; ширина клампится к
                                //   width−24, формулы ширины и центрирования
                                //   продублированы в css/layouts/cards-panels.css
                                //   — менять только парами (JS+CSS)
  const HIDE_ZONE_OUT_MS = 160;
  const HIDE_ZONE_CLASS = "cards-panel-hidezone";
  /* Базовый класс призрака (вариант панели — модификатор `--panel`):
     используется и при сборке, и при зачистке в dispose(). */
  const GHOST_CLASS = "reorder-ghost";
  const GHOST_PANEL_CLASS = GHOST_CLASS + " reorder-ghost--panel";

  /* Клампы наклона призрака панели: общий объект, чтобы не создавать его
     заново в каждом кадре rAF (MR.ghostTilt.step не аллоцирует под него). */
  const GHOST_TILT = { max: 30, zMax: 9 };

  /* --- Панели ----------------------------------------------------------- */
  const PANEL_SPECS = [
    { id: "player", selector: ".player-card", label: "Плеер", icon: "▶" },
    { id: "views", selector: ".views-card", label: "Станции и разделы", icon: "▤" },
    { id: "quick", selector: ".quick-card", label: "Быстрые действия", icon: "⚡" },
    { id: "info", selector: "#info-card", label: "Источники и сеть", icon: "◎" },
    { id: "groups", selector: ".groups-card", label: "Группы станций", icon: "▦" },
  ];

  const SPEC_BY_ID = {};
  PANEL_SPECS.forEach(function (spec) { SPEC_BY_ID[spec.id] = spec; });

  const PANEL_SELECTOR = PANEL_SPECS.map(function (spec) { return spec.selector; }).join(", ");
  const PANEL_CLASS = "cards-panel";
  const GAP_CLASS = "cards-panel-gap";
  const LIVE_ID = "cards-panels-live";

  /**
   * Внутри этих узлов жест не начинается: кнопки, поля, ссылки, списки и
   * прокручиваемые области должны работать как обычно.
   */
  const IGNORE_SELECTOR = [
    "a",
    "button",
    "input",
    "select",
    "textarea",
    "label",
    "[contenteditable='true']",
    "[data-command]",
    ".view-tabs",
    ".toolbar",
    ".stations-list",
    ".groups-list",
    ".recordings-list",
    ".quick-actions",
    ".eq-controls",
    ".source-row",
    ".mini-visualizer",
    ".info-sources",
  ].join(", ");

  let scope = null;
  let root = null;
  let live = null;
  let session = null;
  let suppressClickHandler = null;
  let suppressTimer = null;
  let announceTimer = null;
  let resizeTimer = null;
  let applyScheduled = false;
  let mutationObserver = null;
  let hideZoneExitTimer = null;

  /* ------------------------------------------------------------------------
     Чистые функции раскладки (экспортируются для тестов)
     ------------------------------------------------------------------------ */

  function configIds() {
    const spec = (MR.config && MR.config.cardsPanels) || {};
    return Array.isArray(spec.ids) && spec.ids.length
      ? spec.ids.slice()
      : PANEL_SPECS.map(function (item) { return item.id; });
  }

  function defaultSpan(id) {
    const spec = (MR.config && MR.config.cardsPanels) || {};
    const spans = spec.spans || {};
    const allowed = Array.isArray(spec.spansAllowed) && spec.spansAllowed.length
      ? spec.spansAllowed
      : [12, 8, 6, 4, 3];
    const value = Number(spans[id]);
    return allowed.indexOf(value) !== -1 ? value : allowed[0];
  }

  /**
   * Нормализация раскладки: известные id без дублей, недостающие — в
   * дефолтном порядке, ширины — из допустимого набора.
   *
   * ЗЕРКАЛО `js/core/state.js::normalizeCardsPanels`: модуль обязан работать
   * без стора (FakeNode-тесты), поэтому логика здесь своя; правила меняй
   * синхронно в обоих местах.
   */
  function normalizeLayout(raw) {
    const ids = configIds();
    const known = new Set(ids);
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const order = [];

    (Array.isArray(source.order) ? source.order : []).forEach(function (value) {
      const id = typeof value === "string" ? value : "";
      if (!known.has(id) || order.indexOf(id) !== -1) return;
      order.push(id);
    });
    ids.forEach(function (id) {
      if (order.indexOf(id) === -1) order.push(id);
    });

    const allowed = ((MR.config && MR.config.cardsPanels && MR.config.cardsPanels.spansAllowed) || [12, 8, 6, 4, 3]);
    const spansRaw = source.spans && typeof source.spans === "object" && !Array.isArray(source.spans)
      ? source.spans
      : {};
    const spans = {};
    ids.forEach(function (id) {
      const value = Number(spansRaw[id]);
      spans[id] = allowed.indexOf(value) !== -1 ? value : defaultSpan(id);
    });

    const hidden = [];
    (Array.isArray(source.hidden) ? source.hidden : []).forEach(function (value) {
      const id = typeof value === "string" ? value : "";
      if (!known.has(id) || hidden.indexOf(id) !== -1) return;
      hidden.push(id);
    });

    return { order: order, spans: spans, hidden: hidden };
  }

  /**
   * Брейкпоинт сетки:
   *  • desktop (>980) — 12 колонок, ширины 12/8/6/4;
   *  • tablet (≤980) — 6 колонок, ширины 6/3;
   *  • mobile (≤720) — одна колонка.
   */
  function breakpointFor(width) {
    const numeric = Number(width);
    const value = Number.isFinite(numeric) && numeric > 0 ? numeric : 1280;
    if (value <= 720) return { name: "mobile", cols: 1, allowed: [1] };
    if (value <= 980) return { name: "tablet", cols: 6, allowed: [6, 3] };
    return { name: "desktop", cols: 12, allowed: [12, 8, 6, 4] };
  }

  /** Фиксированный размер призрака панели для брейкпоинта. */
  function ghostSizeFor(bp) {
    const spec = bp && bp.name ? bp : breakpointFor(1280);
    return GHOST_SIZES[spec.name] || GHOST_SIZES.desktop;
  }

  /** Ближайшая допустимая ширина для брейкпоинта. */
  function toAllowedSpan(span, bp) {
    if (bp.cols === 1) return 1;
    // На планшете дефолтные 8/4 становятся полной строкой (6), а явно
    // выбранная узкая ширина 3 остаётся парной.
    if (bp.name === "tablet") return Number(span) >= 4 ? 6 : 3;
    const value = Number(span);
    const allowed = bp.allowed;
    let best = allowed[0];
    let bestDiff = Infinity;
    allowed.forEach(function (candidate) {
      const diff = Math.abs(candidate - value);
      if (diff < bestDiff || (diff === bestDiff && candidate > best)) {
        best = candidate;
        bestDiff = diff;
      }
    });
    return best;
  }

  /**
   * Автоупаковка: идём по порядку панелей, для каждой выбираем ширину из
   * допустимых (с приоритетом желаемой) так, чтобы строки заполнялись без
   * внутренних дыр. Небольшой DFS: 5 панелей — перебор мгновенный.
   *
   * @param {object} [options] `{pin}` — id панели, чью ширину сохранять
   *   приоритетно (соседи подстраиваются, внутренние дыры по-прежнему запрещены)
   * @returns {{rows: Array<Array<{id,span}>>, positions: Array<{id,row,col,span}>}}
   */
  function planLayout(layout, bp, options) {
    const normalized = normalizeLayout(layout);
    const spec = bp && bp.cols ? bp : breakpointFor(1280);
    const cols = spec.cols;
    const hidden = hiddenIds(normalized);
    const opts = options && typeof options === "object" ? options : {};
    // Панель, ширину которой выбрал пользователь при drop: упаковщик может
    // подстроить соседей, но не должен молча возвращать ей другую ширину
    // (иначе зоны указателя читаются наоборот). Дыры по-прежнему важнее:
    // вес дыры на колонку заведомо больше максимального веса «пина».
    const pinId = typeof opts.pin === "string" ? opts.pin : null;
    const HOLE_WEIGHT = 100000;
    const PIN_WEIGHT = 100;
    // Соседство при drop: перемещаемая панель должна остаться в строке
    // соседа, рядом с которым её отпустили (ширина строки делится между
    // ними, а не переносится на новую строку). Вес ниже дыры, но выше
    // тяги к сохранённой ширине.
    const AFFINITY_WEIGHT = 50000;
    const affinity = opts.affinity && typeof opts.affinity === "object" &&
      typeof opts.affinity.id === "string" && typeof opts.affinity.with === "string"
      ? opts.affinity
      : null;
    const items = normalized.order.filter(function (id) {
      return hidden.indexOf(id) === -1;
    }).map(function (id) {
      return {
        id: id,
        desired: toAllowedSpan(normalized.spans[id], spec),
        pinned: id === pinId,
      };
    });

    let best = null;

    function score(rows) {
      let holes = 0;
      let deviation = 0;
      let value = 0;
      rows.forEach(function (row, index) {
        let used = 0;
        row.forEach(function (item) {
          used += item.span;
          deviation += Math.abs(item.span - item.desired) * (item.pinned ? PIN_WEIGHT : 1);
        });
        // Хвост последней строки — нормальная незаполненность, а не дыра.
        if (index < rows.length - 1) holes += cols - used;
      });
      if (affinity) {
        const rowOf = function (id) {
          for (let i = 0; i < rows.length; i += 1) {
            for (let j = 0; j < rows[i].length; j += 1) {
              if (rows[i][j].id === id) return i;
            }
          }
          return -1;
        };
        if (rowOf(affinity.id) !== rowOf(affinity.with)) value += AFFINITY_WEIGHT;
      }
      return value + holes * HOLE_WEIGHT + deviation * 120 + rows.length;
    }

    function walk(index, rows) {
      if (index >= items.length) {
        const value = score(rows);
        if (!best || value < best.value) {
          best = {
            value: value,
            rows: rows.map(function (row) { return row.slice(); }),
          };
        }
        return;
      }

      const item = items[index];
      const current = rows[rows.length - 1];
      let used = 0;
      current.forEach(function (entry) { used += entry.span; });

      // Сначала пробуем ширину, ближайшую к желаемой.
      const candidates = spec.allowed.slice().sort(function (a, b) {
        const diff = Math.abs(a - item.desired) - Math.abs(b - item.desired);
        if (diff) return diff;
        return b - a;
      });

      let placed = false;
      candidates.forEach(function (span) {
        if (used + span > cols) return;
        current.push({ id: item.id, span: span, desired: item.desired, pinned: item.pinned });
        walk(index + 1, rows);
        current.pop();
        placed = true;
      });

      // Либо переносим панель в новую строку (если текущая не пуста).
      if (used > 0) {
        rows.push([]);
        walk(index, rows);
        rows.pop();
      } else if (!placed) {
        // Невозможная комбинация (ширина больше колонок) — минимальная.
        current.push({ id: item.id, span: cols, desired: item.desired, pinned: item.pinned });
        walk(index + 1, rows);
        current.pop();
      }
    }

    walk(0, [[]]);

    const rows = best ? best.rows : [];
    const positions = [];
    rows.forEach(function (row, rowIndex) {
      let col = 0;
      row.forEach(function (item) {
        positions.push({ id: item.id, row: rowIndex, col: col, span: item.span });
        col += item.span;
      });
    });

    return {
      rows: rows.map(function (row) {
        return row.map(function (item) {
          return { id: item.id, span: item.span };
        });
      }),
      positions: positions,
    };
  }

  function distanceToRect(rect, x, y) {
    const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
    const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
    return dx * dx + dy * dy;
  }

  function pointInExpanded(rect, x, y, margin) {
    if (!rect) return false;
    return x >= rect.left - margin && x <= rect.right + margin &&
      y >= rect.top - margin && y <= rect.bottom + margin;
  }

  /**
   * Строки базовой раскладки: слоты с одинаковым верхом — одна строка.
   * Геометрия «замораживается» на старте жеста (и на scroll/resize): от неё
   * зависит и целевая строка, и порядок вставки, поэтому размеры панелей не
   * должны влиять на выбор места — только точка отпускания.
   *
   * @param {Array<{id:string, rect:Object}>} slots
   * @returns {Array<{top:number,bottom:number,left:number,right:number,slots:Array}>}
   */
  function buildRows(slots) {
    const rows = [];
    (slots || []).forEach(function (slot) {
      if (!slot || !slot.rect || !slot.rect.width || !slot.rect.height) return;
      const top = slot.rect.top;
      let row = null;
      for (let i = 0; i < rows.length; i += 1) {
        if (Math.abs(rows[i].top - top) <= 2) {
          row = rows[i];
          break;
        }
      }
      if (!row) {
        row = { top: top, bottom: slot.rect.bottom, left: slot.rect.left, right: slot.rect.right, slots: [] };
        rows.push(row);
      }
      row.slots.push(slot);
      row.bottom = Math.max(row.bottom, slot.rect.bottom);
      row.left = Math.min(row.left, slot.rect.left);
      row.right = Math.max(row.right, slot.rect.right);
    });

    rows.sort(function (a, b) { return a.top - b.top; });
    rows.forEach(function (row) {
      row.slots.sort(function (a, b) { return a.rect.left - b.rect.left; });
    });
    return rows;
  }

  /**
   * Ширина панели по горизонтальной зоне указателя.
   *
   * Зона считается по ширине строки (сетки) и не зависит от ширины соседей:
   *   • панель пришла справа (origin: "right"): 0–¼ — обмен местами,
   *     ¼–½ — 8, ½–¾ — 6, ¾–1 — 4;
   *   • панель пришла слева (origin: "left") — зеркально: 0–¼ — 4,
   *     ¼–½ — 6, ½–¾ — 8, ¾–1 — обмен местами.
   * У края, где панель уже стояла, она узкая; к противоположному краю растёт,
   * а в дальней четверти панели меняются местами.
   * Планшет — 6/3, телефон — одна колонка.
   *
   * @param {number} fraction позиция указателя по ширине строки (0..1)
   * @param {{cols:number,name:string,allowed:number[]}} bp брейкпоинт
   * @param {{origin?: "left"|"right"}} [options] сторона, откуда пришла панель
   * @returns {{span:number, swap:boolean}}
   */
  function resolveZoneSpan(fraction, bp, options) {
    const spec = bp && bp.cols ? bp : breakpointFor(1280);
    const opts = options && typeof options === "object" ? options : {};
    if (spec.cols === 1) return { span: 1, swap: false };

    const value = utils.clamp(Number(fraction) || 0, 0, 1);
    const zone = value < 0.25 ? 0 : value < 0.5 ? 1 : value < 0.75 ? 2 : 3;
    const left = opts.origin === "left";

    if (spec.cols === 6) {
      if (left) {
        if (zone === 3) return { span: 6, swap: true };
        return { span: zone === 0 ? 3 : 6, swap: false };
      }
      if (zone === 0) return { span: 6, swap: true };
      return { span: zone === 3 ? 3 : 6, swap: false };
    }

    if (left) {
      if (zone === 3) return { span: 8, swap: true };
      return { span: zone === 0 ? 4 : zone === 1 ? 6 : 8, swap: false };
    }
    if (zone === 0) return { span: 8, swap: true };
    return { span: zone === 1 ? 8 : zone === 2 ? 6 : 4, swap: false };
  }

  /**
   * Целевая строка, место вставки и ширина по точке отпускания.
   *
   * Строка выбирается по вертикали (перенос на уровень выше/ниже — когда
   * указатель уходит за верхнюю/нижнюю границу соседней строки), место в
   * строке — по горизонтали: слот под указателем задаёт соседа, а сторона
   * («до»/«после») — с какой стороны от него панель уже стояла. Ширина —
   * resolveZoneSpan по ширине строки.
   *
   * @param {Array} rows результат buildRows
   * @param {number} x
   * @param {number} y
   * @param {object} options
   *   `bp` — брейкпоинт; `rowRect` — rect сетки (ширина строки);
   *   `availableOrder` — ids панелей в порядке вставки (без перемещаемой);
   *   `ownIndex` — позиция перемещаемой панели в этом списке;
   *   `storedSpan` — сохранённая ширина (для обмена местами);
   *   `originFor(id)` → "left"|"right"|null — с какой стороны от соседа
   *   панель стояла до жеста.
   * @returns {{index:number, side:"before"|"after", span:number,
   *   swap:boolean, origin:string|null, zone:number, anchorId:string|null}}
   */
  function resolvePlacement(rows, x, y, options) {
    const opts = options && typeof options === "object" ? options : {};
    const bp = opts.bp && opts.bp.cols ? opts.bp : breakpointFor(1280);
    const stored = Number.isFinite(opts.storedSpan) ? opts.storedSpan : bp.cols;
    const order = Array.isArray(opts.availableOrder) ? opts.availableOrder : [];
    const ownIndex = Number.isInteger(opts.ownIndex) ? opts.ownIndex : 0;
    const list = (Array.isArray(rows) ? rows : []).filter(function (row) {
      return row && row.slots && row.slots.length;
    });
    const fallback = {
      index: ownIndex, side: "after", span: stored, swap: false, origin: null,
      zone: -1, anchorId: null, inside: false,
    };
    if (!list.length) return fallback;

    const rowRect = opts.rowRect && opts.rowRect.width ? opts.rowRect : null;
    const left = rowRect ? rowRect.left : list[0].left;
    const width = rowRect ? rowRect.width : Math.max(1, list[0].right - list[0].left);
    const fractionOf = function (px) {
      return utils.clamp((px - left) / width, 0, 1);
    };

    // Одна колонка (телефон): строка = панель, место — по вертикали.
    if (bp.cols === 1) {
      let best = null;
      let bestDistance = Infinity;
      list.forEach(function (row) {
        row.slots.forEach(function (slot) {
          const distance = distanceToRect(slot.rect, x, y);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = slot;
          }
        });
      });
      if (!best) return fallback;
      const before = y < best.rect.top + best.rect.height / 2;
      const anchorIndex = order.indexOf(best.id);
      return {
        index: (anchorIndex < 0 ? ownIndex : anchorIndex) + (before ? 0 : 1),
        side: before ? "before" : "after",
        span: 1,
        swap: false,
        origin: null,
        zone: -1,
        anchorId: best.id,
        inside: true,
      };
    }

    // Выше первой строки — полноширинный «герой» в начало.
    if (y < list[0].top) {
      return {
        index: 0, side: "before", span: bp.cols, swap: false,
        origin: null, zone: -1, anchorId: null, inside: false,
      };
    }

    let row = list[list.length - 1];
    let bestDistance = Infinity;
    list.forEach(function (candidate) {
      const distance = y < candidate.top ? candidate.top - y
        : y > candidate.bottom ? y - candidate.bottom : 0;
      if (distance < bestDistance) {
        bestDistance = distance;
        row = candidate;
      }
    });

    let anchor = row.slots[0];
    let anchorDistance = Infinity;
    row.slots.forEach(function (slot) {
      const rect = slot.rect;
      const distance = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
      if (distance < anchorDistance) {
        anchorDistance = distance;
        anchor = slot;
      }
    });

    const fraction = fractionOf(x);
    let origin = typeof opts.originFor === "function" ? opts.originFor(anchor.id) : null;
    if (origin !== "left" && origin !== "right") origin = fraction < 0.5 ? "left" : "right";
    const zone = fraction < 0.25 ? 0 : fraction < 0.5 ? 1 : fraction < 0.75 ? 2 : 3;
    const target = resolveZoneSpan(fraction, bp, { origin: origin });

    let side = origin === "left" ? "before" : "after";
    if (target.swap) side = side === "before" ? "after" : "before";

    // Ниже последней строки — в конец (ширина всё равно по зоне указателя).
    const below = y > list[list.length - 1].bottom;
    const anchorIndex = order.indexOf(anchor.id);
    const index = below
      ? order.length
      : (anchorIndex < 0 ? ownIndex : anchorIndex) + (side === "after" ? 1 : 0);

    return {
      index: index,
      side: side,
      span: target.swap ? stored : target.span,
      swap: target.swap,
      origin: origin,
      zone: zone,
      anchorId: anchor.id,
      inside: !below,
    };
  }

  /** Новый порядок: id переносится на index в списке БЕЗ него. */
  function moveOrder(order, id, index) {
    const next = order.filter(function (item) { return item !== id; });
    const numeric = Number(index);
    const target = Number.isFinite(numeric)
      ? utils.clamp(Math.round(numeric), 0, next.length)
      : next.length;
    next.splice(target, 0, id);
    return next;
  }

  /**
   * Полный порядок (включая скрытые панели) для drop: `index` считается по
   * видимым слотам, поэтому вставляем перед следующим видимым соседом, а не
   * по «сырому» индексу — скрытые панели не должны уезжать в конец списка.
   * `layout.hidden` — полный набор невидимых: пользовательский `hidden` и
   * отсутствующие в `#main` узлы (см. `finish`), иначе индекс считается по
   * большему числу слотов, чем реально показывает сетка.
   */
  function orderAfterMove(layout, id, index) {
    const source = layout && Array.isArray(layout.order) ? layout.order : [];
    const hidden = hiddenIds(layout || {});
    const next = source.filter(function (item) { return item !== id; });
    const visible = next.filter(function (item) { return hidden.indexOf(item) === -1; });
    const numeric = Number(index);
    const target = Number.isFinite(numeric)
      ? utils.clamp(Math.round(numeric), 0, visible.length)
      : visible.length;
    if (target >= visible.length) {
      next.push(id);
      return next;
    }
    const at = next.indexOf(visible[target]);
    next.splice(at === -1 ? next.length : at, 0, id);
    return next;
  }

  /* ------------------------------------------------------------------------
     DOM
     ------------------------------------------------------------------------ */

  function panelNodes() {
    const map = {};
    if (!root) return map;
    PANEL_SPECS.forEach(function (spec) {
      const node = root.querySelector(spec.selector);
      if (node && root.contains(node)) map[spec.id] = node;
    });
    return map;
  }

  function panelOrderInTree(nodes) {
    const order = [];
    if (!root) return order;
    const found = root.querySelectorAll(PANEL_SELECTOR);
    for (let i = 0; i < found.length; i += 1) {
      const node = found[i];
      Object.keys(nodes).forEach(function (id) {
        if (nodes[id] === node && order.indexOf(id) === -1) order.push(id);
      });
    }
    return order;
  }

  function writePanelStyle(node, position) {
    if (!node || !position) return;
    node.style.gridRow = String(position.row + 1);
    node.style.gridColumn = (position.col + 1) + " / span " + position.span;
    node.style.setProperty("--cards-panel-span", String(position.span));
  }

  function ensureLive() {
    if (live && live.parentNode) return live;
    const existing = document.getElementById(LIVE_ID);
    if (existing) {
      live = existing;
      return live;
    }
    live = document.createElement("p");
    live.id = LIVE_ID;
    live.className = "sr-only";
    live.setAttribute("role", "status");
    live.setAttribute("aria-live", "polite");
    if (document.body) document.body.appendChild(live);
    return live;
  }

  function announce(message) {
    const region = ensureLive();
    if (!region) return;
    if (announceTimer) {
      clearTimeout(announceTimer);
      announceTimer = null;
    }
    region.textContent = "";
    announceTimer = setTimeout(function () {
      announceTimer = null;
      if (region) region.textContent = message;
    }, 20);
  }

  function panelLabel(id) {
    return SPEC_BY_ID[id] ? SPEC_BY_ID[id].label : "Панель";
  }

  function hiddenIds(layout) {
    return layout && Array.isArray(layout.hidden) ? layout.hidden : [];
  }

  /**
   * Отпечаток раскладки для «drop без изменений»: порядок, видимость и ширины
   * в сравнимом виде (JSON раскладки содержит ещё и hidden, поэтому простое
   * сравнение объектов давало ложное «изменилось» и лишнее объявление).
   */
  function layoutSignature(layout) {
    const source = layout && typeof layout === "object" ? layout : {};
    const spans = source.spans && typeof source.spans === "object" ? source.spans : {};
    const spanText = Object.keys(spans).sort().map(function (id) {
      return id + ":" + spans[id];
    }).join(",");
    return (Array.isArray(source.order) ? source.order : []).join(">") + "|" +
      (Array.isArray(source.hidden) ? source.hidden : []).join(">") + "|" + spanText;
  }

  /**
   * Видимые панели в порядке раскладки, которые реально есть в #main.
   * Используется упаковкой, drag-источниками и счётчиком для правила
   * «минимум одна видимая».
   */
  function visiblePanelIds(layout, nodes) {
    const hidden = hiddenIds(layout);
    return layout.order.filter(function (id) {
      return Boolean(nodes[id]) && hidden.indexOf(id) === -1;
    });
  }

  /** Можно ли скрыть панель, не оставив #main без единой панели. */
  function canHidePanel(layout, id) {
    if (!layout || !SPEC_BY_ID[id]) return false;
    const hidden = hiddenIds(layout);
    if (hidden.indexOf(id) !== -1) return false;
    const total = Array.isArray(layout.order) ? layout.order.length : 0;
    return total - hidden.length > 1;
  }

  /** Переключатели панелей в меню «Вид → Интерфейс». */
  function menuPanelToggles() {
    return document.querySelectorAll('[data-command="cards:panel-toggle"]');
  }

  /**
   * Синхронизация галочек/disabled меню с текущим `hidden`. nav.js делает
   * то же при открытии меню и событии `ui`; здесь — чтобы состояние было
   * верным и без nav (тесты/повторная инициализация).
   */
  function syncMenuToggles() {
    const toggles = menuPanelToggles();
    if (!toggles.length) return;
    const layout = MR.store && typeof MR.store.getCardsPanels === "function"
      ? MR.store.getCardsPanels()
      : normalizeLayout(null);
    const hidden = hiddenIds(layout);
    const total = toggles.length;
    Array.prototype.forEach.call(toggles, function (item) {
      const id = item.getAttribute("data-panel-id");
      const isHidden = hidden.indexOf(id) !== -1;
      const disabled = !isHidden && hidden.length >= total - 1;
      item.setAttribute("aria-checked", String(!isHidden));
      item.disabled = disabled;
      item.setAttribute("aria-disabled", String(disabled));
    });
  }

  /**
   * Переставляет узлы в плоский порядок #main. Пока порядок совпадает,
   * DOM не трогаем: иначе MutationObserver зациклился бы на собственных
   * перемещениях.
   */
  function ensureFlatOrder(nodes, order) {
    if (!root) return;
    const current = panelOrderInTree(nodes).filter(function (id) {
      return order.indexOf(id) !== -1;
    });
    if (current.join("|") === order.join("|")) return;
    order.forEach(function (id) {
      if (nodes[id]) root.appendChild(nodes[id]);
    });
  }

  /* ------------------------------------------------------------------------
     Применение состояния к DOM
     ------------------------------------------------------------------------ */

  function apply() {
    if (!root || session) return;
    const nodes = panelNodes();
    const store = MR.store;
    const layout = store && typeof store.getCardsPanels === "function"
      ? store.getCardsPanels()
      : normalizeLayout(store && store.state ? store.state.ui.cardsPanels : null);
    const present = layout.order.filter(function (id) { return Boolean(nodes[id]); });
    if (!present.length) return;
    const hidden = hiddenIds(layout);
    const visible = visiblePanelIds(layout, nodes);

    const bp = breakpointFor(global.innerWidth);
    // Упаковка считает только видимые панели: скрытая не оставляет дыру.
    // Панель, которой сейчас нет в #main (например, #info-card уехала в
    // «Пульт» через MR.domHost), пакуется как скрытая — иначе её ячейка
    // осталась бы пустым местом, пока узла нет.
    const packingHidden = hidden.concat(layout.order.filter(function (id) {
      return !nodes[id];
    }));
    const plan = visible.length
      ? planLayout({ order: layout.order, spans: layout.spans, hidden: packingHidden }, bp)
      : { rows: [], positions: [] };
    const byId = {};
    plan.positions.forEach(function (position) { byId[position.id] = position; });

    present.forEach(function (id) {
      const node = nodes[id];
      if (!node) return;
      node.classList.add(PANEL_CLASS);
      node.setAttribute("data-cards-panel", id);
      if (hidden.indexOf(id) !== -1) {
        // Скрытая панель: без сеточных координат и не источник drag.
        node.hidden = true;
        node.style.gridRow = "";
        node.style.gridColumn = "";
        node.style.removeProperty("--cards-panel-span");
        return;
      }
      node.hidden = false;
      writePanelStyle(node, byId[id]);
    });

    ensureFlatOrder(nodes, visible);
    root.classList.add("cards-panels-host");
    syncMenuToggles();
  }

  function scheduleApply() {
    if (!root || session || applyScheduled) return;
    applyScheduled = true;
    const run = function () {
      applyScheduled = false;
      apply();
    };
    if (typeof global.queueMicrotask === "function") global.queueMicrotask(run);
    else global.setTimeout(run, 0);
  }

  function onResize() {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      resizeTimer = null;
      apply();
      if (session && session.active) refreshGeometry(session);
    }, 120);
  }

  /* ------------------------------------------------------------------------
     Зона скрытия (eye-off) внизу экрана
     ------------------------------------------------------------------------ */

  /**
   * Лейаутные размеры viewport (documentElement.clientWidth/clientHeight) —
   * для геометрии eye-off-зоны. У position: fixed проценты считаются от
   * initial containing block, который НЕ включает классический вертикальный
   * скроллбар, а window.innerWidth — включает (~17px на Windows): hit-test
   * по innerWidth расходился с видимой коробкой на 8–9px у правого края.
   * Fallback на innerWidth/innerHeight — FakeNode-тесты (clientWidth не
   * задан) и старые движки без documentElement.
   */
  function hideZoneViewport() {
    const docEl = document.documentElement;
    const width = docEl && Number(docEl.clientWidth) > 0 ? docEl.clientWidth : global.innerWidth;
    const height = docEl && Number(docEl.clientHeight) > 0 ? docEl.clientHeight : global.innerHeight;
    return { width: width, height: height };
  }

  /**
   * Геометрия зоны по viewport. Чистая функция: та же формула, что в
   * css/layouts/cards-panels.css (`width/height/bottom`), поэтому hit-test
   * не зависит от реального узла и работает в FakeNode-тестах. На вход
   * передаём лейаутные размеры (hideZoneViewport → clientWidth), а не
   * innerWidth — см. комментарий там.
   */
  function hideZoneRect(viewportWidth, viewportHeight) {
    const width = Number(viewportWidth) > 0 ? Number(viewportWidth) : 1280;
    const height = Number(viewportHeight) > 0 ? Number(viewportHeight) : 800;
    const zoneWidth = Math.min(HIDE_ZONE_W, Math.max(0, width - 24));
    const left = (width - zoneWidth) / 2;
    const bottom = height - HIDE_ZONE_BOTTOM;
    return {
      left: left,
      right: left + zoneWidth,
      top: bottom - HIDE_ZONE_H,
      bottom: bottom,
      width: zoneWidth,
      height: HIDE_ZONE_H,
    };
  }

  function isPointInHideZone(rect, x, y) {
    if (!rect) return false;
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  function buildEyeOffIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "30");
    svg.setAttribute("height", "30");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    [
      "M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94",
      "M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19",
      "M14.12 14.12a3 3 0 1 1-4.24-4.24",
      "M1 1l22 22",
    ].forEach(function (d) {
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", d);
      svg.appendChild(path);
    });
    return svg;
  }

  function clearHideZoneExit() {
    if (hideZoneExitTimer) {
      clearTimeout(hideZoneExitTimer);
      hideZoneExitTimer = null;
    }
    const stale = document.querySelector("." + HIDE_ZONE_CLASS + ".is-leaving");
    if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
  }

  function buildHideZone(s) {
    clearHideZoneExit();
    const zone = document.createElement("div");
    zone.id = "cards-panel-hidezone";
    zone.className = HIDE_ZONE_CLASS;
    zone.setAttribute("aria-hidden", "true");

    const icon = document.createElement("span");
    icon.className = "cards-panel-hidezone__icon";
    icon.setAttribute("aria-hidden", "true");
    icon.appendChild(buildEyeOffIcon());

    const label = document.createElement("span");
    label.className = "cards-panel-hidezone__label";
    label.textContent = "Скрыть панель";

    zone.appendChild(icon);
    zone.appendChild(label);
    document.body.appendChild(zone);

    s.hideZone = zone;
    // Геометрия — по лейаутному viewport (clientWidth, без скроллбара):
    // см. hideZoneViewport — иначе центр hit-test'а уезжает от CSS-коробки.
    const viewport = hideZoneViewport();
    s.hideRect = hideZoneRect(viewport.width, viewport.height);
    s.overHide = false;
    // Класс is-visible добавляем следующим тиком: CSS-переход должен
    // увидеть стартовое состояние (opacity 0 / scale 0.92).
    s.zoneTimer = setTimeout(function () {
      s.zoneTimer = null;
      if (s.hideZone === zone) zone.classList.add("is-visible");
    }, 20);
  }

  function setHideZoneHot(s, hot) {
    if (!s || !s.hideZone) return;
    if (s.overHide === hot) return;
    s.overHide = hot;
    s.hideZone.classList.toggle("is-hot", hot);
  }

  function removeHideZone(s) {
    if (s.zoneTimer) {
      clearTimeout(s.zoneTimer);
      s.zoneTimer = null;
    }
    const zone = s.hideZone;
    s.hideZone = null;
    s.overHide = false;
    if (!zone) return;
    if (s.reduced) {
      if (zone.parentNode) zone.parentNode.removeChild(zone);
      return;
    }
    clearHideZoneExit();
    zone.classList.remove("is-visible");
    zone.classList.add("is-leaving");
    hideZoneExitTimer = setTimeout(function () {
      hideZoneExitTimer = null;
      if (zone.parentNode) zone.parentNode.removeChild(zone);
    }, HIDE_ZONE_OUT_MS);
  }

  /* ------------------------------------------------------------------------
     Призрак и щель
     ------------------------------------------------------------------------ */

  function buildGhost(s) {
    const wrapper = document.createElement("div");
    wrapper.className = GHOST_PANEL_CLASS;
    wrapper.setAttribute("aria-hidden", "true");
    wrapper.style.transform = "translate3d(-9999px,-9999px,0)";

    const shadow = document.createElement("span");
    shadow.className = "reorder-ghost__shadow";
    shadow.setAttribute("aria-hidden", "true");

    const float = document.createElement("div");
    float.className = "reorder-ghost__float";

    const card = document.createElement("div");
    card.className = "reorder-ghost__card reorder-ghost__card--panel";

    const accent = document.createElement("span");
    accent.className = "cards-panel-ghost__accent";
    accent.setAttribute("aria-hidden", "true");

    const icon = document.createElement("span");
    icon.className = "reorder-ghost__emoji cards-panel-ghost__icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = (SPEC_BY_ID[s.id] && SPEC_BY_ID[s.id].icon) || "▢";

    const body = document.createElement("span");
    body.className = "reorder-ghost__body";

    const name = document.createElement("span");
    name.className = "reorder-ghost__name";
    name.textContent = panelLabel(s.id);

    const meta = document.createElement("span");
    meta.className = "reorder-ghost__meta";
    const metaText = document.createElement("span");
    metaText.className = "reorder-ghost__meta-text cards-panel-ghost__meta";
    metaText.textContent = "Ширина " + s.span + " из " + s.bp.cols;
    meta.appendChild(metaText);

    body.appendChild(name);
    body.appendChild(meta);
    card.appendChild(accent);
    card.appendChild(icon);
    card.appendChild(body);
    float.appendChild(card);
    wrapper.appendChild(shadow);
    wrapper.appendChild(float);
    document.body.appendChild(wrapper);

    const size = ghostSizeFor(s.bp);
    const width = size.width;
    const height = size.height;
    wrapper.style.width = width + "px";
    wrapper.style.height = height + "px";

    s.ghost = wrapper;
    s.ghostFloat = float;
    s.ghostMeta = metaText;
    // Новый узел стартует за экраном: сбрасываем кеш последней позиции,
    // иначе paintGhostPosition посчитает её уже нарисованной и не тронет
    // transform (после rebuildGhost при resize).
    s.paintedX = null;
    s.paintedY = null;
    // Размеры фиксированы и заданы выше: не читаем offsetWidth/offsetHeight,
    // чтобы anchor не зависел от измерений FakeNode/момента вставки в DOM.
    s.ghostW = width;
    s.ghostH = height;

    const insetX = Math.min(ANCHOR_INSET, Math.max(0, s.ghostW / 2 - 1));
    const insetY = Math.min(ANCHOR_INSET, Math.max(0, s.ghostH / 2 - 1));
    s.anchorX = utils.clamp(s.grabNx * s.ghostW, insetX, s.ghostW - insetX);
    s.anchorY = utils.clamp(s.grabNy * s.ghostH, insetY, s.ghostH - insetY);
    float.style.transformOrigin = Math.round(s.anchorX) + "px " + Math.round(s.anchorY) + "px";
  }

  /**
   * Пересборка призрака под новый брейкпоинт (resize во время жеста):
   * размеры, точка захвата и transform-origin считаются от GHOST_SIZES,
   * поэтому меняются вместе с сеткой.
   */
  function rebuildGhost(s) {
    if (!s || !s.ghost) return;
    const ghost = s.ghost;
    if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
    s.ghost = null;
    s.ghostFloat = null;
    s.ghostMeta = null;
    buildGhost(s);
    paintGhost(s);
  }

  function updateTargetPoint(s) {
    const maxX = Math.max(GHOST_MARGIN, global.innerWidth - s.ghostW - GHOST_MARGIN);
    const maxY = Math.max(GHOST_MARGIN, global.innerHeight - s.ghostH - GHOST_MARGIN);
    s.targetX = utils.clamp(s.x - s.anchorX, GHOST_MARGIN, maxX);
    s.targetY = utils.clamp(s.y - s.anchorY, GHOST_MARGIN, maxY);
  }

  function paintGhost(s) {
    paintGhostPosition(s);
    paintGhostTilt(s);
  }

  /**
   * Позиция призрака — жёсткая, пишется сразу в pointermove/pointerup.
   * Если позиция не изменилась (кадр без движения), стиль не трогаем.
   */
  function paintGhostPosition(s) {
    if (!s.ghost) return;
    const x = Math.round(s.px);
    const y = Math.round(s.py);
    if (s.paintedX === x && s.paintedY === y) return;
    s.paintedX = x;
    s.paintedY = y;
    s.ghost.style.transform = "translate3d(" + x + "px," + y + "px,0)";
  }

  /** Наклон и масштаб — только из кадра: одна запись transform за кадр. */
  function paintGhostTilt(s) {
    if (!s.ghostFloat) return;
    const tiltX = s.reduced ? 0 : s.tiltX;
    const tiltY = s.reduced ? 0 : s.tiltY;
    const tiltZ = s.reduced ? 0 : s.tiltZ;
    s.ghostFloat.style.transform =
      "translateZ(0) rotateZ(" + Math.round(tiltZ * 100) / 100 + "deg)" +
      " rotateX(" + Math.round(tiltX * 100) / 100 + "deg)" +
      " rotateY(" + Math.round(tiltY * 100) / 100 + "deg)" +
      " scale(" + Math.round(s.scale * 1000) / 1000 + ")";
  }

  /**
   * Щель занимает ровно тот слот, где панель была: те же grid-row/column и
   * высоту. Иначе на время жеста строка без панели схлопывается до
   * min-height 84 px, соседи прыгают вверх, а кеш слотов (`refreshGeometry`
   * читает rect'ы сразу после подъёма) смещается — drop начинает вставлять
   * панель не туда, куда указывает курсор.
   */
  function buildGap(s) {
    const gap = document.createElement("div");
    gap.className = "reorder-gap " + GAP_CLASS;
    gap.setAttribute("aria-hidden", "true");
    if (s.node) {
      if (s.node.style.gridRow) gap.style.gridRow = s.node.style.gridRow;
      if (s.node.style.gridColumn) gap.style.gridColumn = s.node.style.gridColumn;
    }
    if (s.rect && s.rect.height) gap.style.minHeight = Math.round(s.rect.height) + "px";
    if (s.node && s.node.parentNode) s.node.parentNode.insertBefore(gap, s.node);
    s.gap = gap;
  }

  function tick(s, dt) {
    if (s.reduced) {
      updateTargetPoint(s);
      s.px = s.targetX;
      s.py = s.targetY;
      s.tiltX = 0;
      s.tiltY = 0;
      s.tiltZ = 0;
      s.scale = 1;
    } else {
      updateTargetPoint(s);
      s.px = s.targetX;
      s.py = s.targetY;
      MR.ghostTilt.step(s, dt, GHOST_TILT);
      if (s.scaleT < 1) {
        s.scaleT = Math.min(1, s.scaleT + dt / (LIFT_MS / 1000));
        const t = s.scaleT;
        const eased = 1 - (1 - t) * (1 - t) * (1 - t);
        s.scale = LIFT_FROM + (1 - LIFT_FROM) * eased;
      }
    }
    paintGhost(s);
  }

  function onFrame(now) {
    const s = session;
    if (!s || !s.active) return;
    if (!s.lastFrame) s.lastFrame = now - 16;
    let dt = (now - s.lastFrame) / 1000;
    s.lastFrame = now;
    if (!(dt > 0)) dt = 1 / 60;
    if (dt > 0.05) dt = 0.05;
    tick(s, dt);
    if (session === s && s.active) s.rafId = requestAnimationFrame(onFrame);
  }

  /* ------------------------------------------------------------------------
     Предпросмотр раскладки и FLIP
     ------------------------------------------------------------------------ */

  /**
   * Снимает FLIP-перетекания соседей. Кроме узлов текущей анимации чистим
   * любой оставшийся inline-translate у панелей: он мог остаться от
   * прерванного кадра, а getBoundingClientRect учитывает transform — иначе
   * замеры слотов уезжают на величину сдвига (см. refreshGeometry).
   */
  function clearFlip(s) {
    if (s.flipTimer) {
      clearTimeout(s.flipTimer);
      s.flipTimer = null;
    }
    if (s.flipRaf) {
      cancelAnimationFrame(s.flipRaf);
      s.flipRaf = null;
    }
    const nodes = (s.flipMoved || []).slice();
    if (s.nodes) {
      Object.keys(s.nodes).forEach(function (id) {
        const node = s.nodes[id];
        if (!node || !node.style || nodes.indexOf(node) !== -1) return;
        if (/^\s*translate/.test(node.style.transform || "")) nodes.push(node);
      });
    }
    nodes.forEach(function (node) {
      if (!node || !node.style) return;
      node.style.transition = "";
      node.style.transform = "";
      node.style.willChange = "";
    });
    s.flipMoved = [];
  }

  function flipTo(s, nodes, before) {
    const moved = [];
    nodes.forEach(function (node) {
      if (!node || !node.style || !before.has(node)) return;
      const after = node.getBoundingClientRect();
      const old = before.get(node);
      const dx = old.left - after.left;
      const dy = old.top - after.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
      node.style.transition = "none";
      node.style.transform = "translate(" + Math.round(dx) + "px," + Math.round(dy) + "px)";
      moved.push(node);
    });
    if (!moved.length) return;
    s.flipMoved = moved;

    s.flipTimer = setTimeout(function () {
      s.flipTimer = null;
      s.flipRaf = requestAnimationFrame(function () {
        s.flipRaf = null;
        moved.forEach(function (node) {
          node.style.transition = "transform " + FLIP_MS + "ms cubic-bezier(0.22, 1, 0.36, 1)";
          node.style.transform = "translate(0px,0px)";
        });
      });
      s.flipTimer = setTimeout(function () {
        s.flipTimer = null;
        clearFlip(s);
      }, FLIP_MS + 50);
    }, 0);
  }

  function applyPreview(s, plan, beforeRects) {
    const byId = {};
    plan.positions.forEach(function (position) { byId[position.id] = position; });

    const visible = [];
    s.available.forEach(function (id) {
      const node = s.nodes[id];
      if (node) visible.push(node);
    });

    if (!s.reduced) clearFlip(s);
    // «До»-rect'ы для FLIP: вызывающий (refreshGeometry) может передать уже
    // снятые слоты — тогда второй проход замеров не нужен.
    let before = beforeRects || null;
    if (!s.reduced && !before) {
      before = new Map();
      visible.forEach(function (node) {
        before.set(node, node.getBoundingClientRect());
      });
    }

    visible.forEach(function (node) {
      const id = node.getAttribute("data-cards-panel");
      writePanelStyle(node, byId[id]);
    });
    if (s.gap) writePanelStyle(s.gap, byId[s.id]);
    if (s.node) writePanelStyle(s.node, byId[s.id]);

    if (!s.reduced) flipTo(s, visible, before);
  }

  function preview(s, beforeRects) {
    if (!s.active) return;
    // Подъём панели сам по себе — не изменение раскладки: до первого
    // реального движения указателя (> допуска) щель уже стоит в её слоте,
    // а предпросмотр не должен ничего переупаковывать и объявлять.
    if (!s.moved) return;
    const bp = s.bp;
    const stored = toAllowedSpan(s.layout.spans[s.id], bp);
    // Указатель всё ещё над собственной панелью: место и ширина не меняются.
    // Иначе первое же движение внутри карточки переупаковывало сетку.
    const overOwn = !s.needsPreview && s.rect && pointInExpanded(s.rect, s.x, s.y, 0);
    let index;
    let span;
    let affinity = null;
    if (overOwn) {
      index = s.sourceIndex;
      span = stored;
    } else {
      const placement = resolvePlacement(s.rows, s.x, s.y, {
        bp: bp,
        rowRect: s.rootRect,
        availableOrder: s.available,
        ownIndex: s.sourceIndex,
        storedSpan: stored,
        originFor: function (id) {
          const source = s.originalOrder.indexOf(s.id);
          const target = s.originalOrder.indexOf(id);
          if (source === -1 || target === -1 || source === target) return null;
          return source < target ? "left" : "right";
        },
      });
      index = utils.clamp(placement.index, 0, s.available.length);
      span = placement.span;
      // Соседство включаем только для вставки «рядом с соседом», а не для
      // обмена местами в дальней четверти: обмен — это перенос на уровень,
      // там ширины соседа никто не перераспределяет.
      if (placement.inside && !placement.swap && placement.anchorId) {
        affinity = { id: s.id, with: placement.anchorId };
      }
    }

    // Ранний выход: порядок и ширина не изменились — новые копии
    // order/spans/plan не нужны.
    if (index === s.insertIndex && span === s.span && !s.needsPreview) return;
    s.insertIndex = index;
    s.span = span;
    s.needsPreview = false;

    const order = moveOrder(s.available, s.id, index);
    const spans = Object.assign({}, s.layout.spans);
    spans[s.id] = span;
    // Скрытые панели не участвуют в упаковке — ровно как в apply(): иначе
    // предпросмотр считал бы их соседями, и после drop раскладка «прыгала».
    const plan = planLayout({ order: order, spans: spans, hidden: s.hidden }, bp, {
      pin: s.id,
      affinity: affinity,
    });
    const byId = {};
    plan.positions.forEach(function (position) { byId[position.id] = position; });
    const actual = byId[s.id] ? byId[s.id].span : span;
    s.previewSpans = Object.assign({}, s.layout.spans);
    plan.positions.forEach(function (position) {
      if (s.hidden.indexOf(position.id) !== -1) return;
      // Ширина, совпавшая с проекцией сохранённой на текущий брейкпоинт, —
      // не выбор пользователя, а следствие сетки (8→6 на планшете, любая→1
      // на телефоне). Коммитим базовую: drop на узком экране не должен
      // перезаписывать раскладку 12 колонок.
      const base = s.layout.spans[position.id];
      s.previewSpans[position.id] = toAllowedSpan(base, bp) === position.span
        ? base
        : position.span;
    });
    if (s.ghostMeta) s.ghostMeta.textContent = "Ширина " + actual + " из " + bp.cols;
    applyPreview(s, plan, beforeRects);
  }

  function refreshGeometry(s) {
    if (!s || !s.active || session !== s) return;
    // FLIP-трансформации соседей — временные inline-transform: мерить сквозь
    // них нельзя, getBoundingClientRect вернёт уже сдвинутые слоты (как
    // baseSlots в ui/reorder.js). Снимаем до замеров.
    clearFlip(s);
    const rootRect = root.getBoundingClientRect();
    // Прокрутка/сдвиг сетки: «свой» rect панели (проверка overOwn) живёт в
    // координатах viewport, поэтому едет вместе с корнем.
    if (s.rootRect && s.rect) {
      const dx = rootRect.left - s.rootRect.left;
      const dy = rootRect.top - s.rootRect.top;
      if (dx || dy) {
        s.rect = {
          left: s.rect.left + dx,
          top: s.rect.top + dy,
          right: s.rect.right + dx,
          bottom: s.rect.bottom + dy,
          width: s.rect.width,
          height: s.rect.height,
        };
      }
    }
    s.rootRect = rootRect;
    // Зона скрытия пересчитывается по лейаутному viewport (clientWidth) —
    // как и проценты position:fixed в CSS (см. hideZoneViewport).
    const viewport = hideZoneViewport();
    s.hideRect = hideZoneRect(viewport.width, viewport.height);
    // Resize мог сменить брейкпоинт: зоны ширины, призрак и метка должны
    // соответствовать новой сетке (span 12 на одной колонке — overflow).
    const bp = breakpointFor(global.innerWidth);
    if (!s.bp || bp.name !== s.bp.name) {
      s.bp = bp;
      rebuildGhost(s);
    }
    // Один проход замеров: эти же rect'ы — «до»-состояние для FLIP.
    const beforeRects = s.reduced ? null : new Map();
    s.slots = s.available.map(function (id) {
      const node = s.nodes[id];
      if (!node) {
        return { id: id, rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } };
      }
      const rect = node.getBoundingClientRect();
      if (beforeRects) beforeRects.set(node, rect);
      return { id: id, rect: rect };
    });
    // Строки базовой раскладки: по ним выбирается уровень (выше/ниже соседа)
    // и сосед в строке; ширина зоны считается по ширине сетки, поэтому сами
    // размеры панелей на выбор места не влияют.
    s.rows = buildRows(s.slots);
    if (s.geometryTimer) {
      clearTimeout(s.geometryTimer);
      s.geometryTimer = null;
    }
    s.needsPreview = true;
    preview(s, beforeRects);
  }

  function scheduleGeometry(s) {
    if (!s || !s.active || s.geometryTimer) return;
    s.geometryTimer = setTimeout(function () {
      if (!s) return;
      s.geometryTimer = null;
      refreshGeometry(s);
    }, GEOMETRY_MS);
  }

  /* ------------------------------------------------------------------------
     Жест
     ------------------------------------------------------------------------ */

  function clampNumber(value, min, max) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }

  /**
   * Захват указателя на #main. Панель-источник при подъёме получает
   * display:none, а #main остаётся в потоке, поэтому pointerup/pointercancel
   * доставляются даже при уходе курсора за окно — жест не залипает.
   */
  function capturePointer(s) {
    if (!root || !s || typeof root.setPointerCapture !== "function") return;
    if (s.pointerId === undefined || s.pointerId === null) return;
    try {
      root.setPointerCapture(s.pointerId);
      s.captured = true;
    } catch (error) {
      s.captured = false;
    }
  }

  function releasePointer(s) {
    if (!root || !s || !s.captured) return;
    s.captured = false;
    try {
      if (typeof root.hasPointerCapture === "function" && !root.hasPointerCapture(s.pointerId)) return;
      root.releasePointerCapture(s.pointerId);
    } catch (error) {
      // Указатель уже отпущен — освобождать нечего.
    }
  }

  function prepare(event) {
    if (session || !root) return;
    if (event.button !== undefined && event.button !== 0) return;
    if (event.isPrimary === false) return;

    const target = event.target;
    if (!target || !target.closest) return;
    const node = target.closest(PANEL_SELECTOR);
    if (!node || !root.contains(node)) return;
    if (node.hidden) return;
    if (target.closest(IGNORE_SELECTOR)) return;

    const id = node.getAttribute("data-cards-panel");
    if (!id || !SPEC_BY_ID[id]) return;

    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const localX = clampNumber(event.clientX - rect.left, 0, rect.width);
    const localY = clampNumber(event.clientY - rect.top, 0, rect.height);

    session = {
      node: node,
      id: id,
      pointerId: event.pointerId,
      // Кнопки в момент нажатия: в start() сверим, что палец/кнопка ещё
      // нажаты — иначе pointerup, потерянный за окном, поднимет панель.
      buttons: event.buttons === undefined ? 1 : event.buttons,
      // Точка возврата фокуса — до возможного блюра от нажатия: к finish()
      // фокус уже может быть на body.
      focusBefore: document.activeElement,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      lastMoveTime: event.timeStamp || 0,
      grabNx: localX / rect.width,
      grabNy: localY / rect.height,
      rect: rect,
      rootRect: null,
      nodes: {},
      available: [],
      originalOrder: [],
      slots: [],
      rows: [],
      layout: null,
      bp: null,
      insertIndex: 0,
      sourceIndex: 0,
      span: 12,
      previewSpans: null,
      moved: false,
      active: false,
      holdTimer: null,
      geometryTimer: null,
      flipTimer: null,
      flipRaf: null,
      flipMoved: [],
      rafId: null,
      lastFrame: 0,
      ghost: null,
      ghostFloat: null,
      ghostMeta: null,
      ghostW: 0,
      ghostH: 0,
      anchorX: 0,
      anchorY: 0,
      gap: null,
      px: event.clientX,
      py: event.clientY,
      paintedX: null,
      paintedY: null,
      targetX: event.clientX,
      targetY: event.clientY,
      velX: 0,
      velY: 0,
      tiltX: 0,
      tiltY: 0,
      tiltZ: 0,
      tiltVX: 0,
      tiltVY: 0,
      tiltVZ: 0,
      wantTiltX: 0,
      wantTiltY: 0,
      wantTiltZ: 0,
      scale: LIFT_FROM,
      scaleT: 0,
      reduced: utils.prefersReducedMotion(),
      needsPreview: true,
      hideZone: null,
      hideRect: null,
      overHide: false,
      canHide: false,
      zoneTimer: null,
      hidden: [],
      captured: false,
    };

    const s = session;
    s.holdTimer = setTimeout(function () { start(s); }, HOLD_MS);

    document.addEventListener("pointermove", handlePointerMove);
    document.addEventListener("pointerup", handlePointerUp);
    document.addEventListener("pointercancel", handlePointerCancel);
    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("scroll", handleScrollLike, true);
    global.addEventListener("blur", handleWindowBlur);
    document.addEventListener("lostpointercapture", handleLostPointerCapture);
  }

  function cancelPreparation() {
    if (!session) return;
    teardown(session, false);
  }

  /** Указатель реально сдвинулся с точки нажатия больше допуска? */
  function hasMoved(s) {
    const dx = s.x - s.startX;
    const dy = s.y - s.startY;
    return dx * dx + dy * dy > MOVE_CANCEL * MOVE_CANCEL;
  }

  function start(s) {
    if (!s || session !== s || s.active) return;
    // Кнопка отпущена раньше удержания (pointerup мог потеряться за окном):
    // поднимать панель нельзя — иначе призрак «всплывает» сам по себе.
    if (s.buttons === 0) {
      cancelPreparation();
      return;
    }
    if (!s.node || !s.node.parentNode || !root || !root.contains(s.node)) {
      cancelPreparation();
      return;
    }

    const rect = s.node.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      cancelPreparation();
      return;
    }

    s.active = true;
    s.holdTimer = null;
    s.rect = rect;
    s.rootRect = root.getBoundingClientRect();
    s.bp = breakpointFor(global.innerWidth);
    s.layout = MR.store && typeof MR.store.getCardsPanels === "function"
      ? MR.store.getCardsPanels()
      : normalizeLayout(null);
    s.nodes = panelNodes();
    s.hidden = hiddenIds(s.layout).concat(s.layout.order.filter(function (id) {
      return !s.nodes[id];
    }));
    const visibleOrder = visiblePanelIds(s.layout, s.nodes);
    s.available = visibleOrder.filter(function (id) { return id !== s.id; });
    // Исходный порядок: по нему определяется, с какой стороны от соседа
    // панель стояла (это задаёт направление зон ширины).
    s.originalOrder = visibleOrder.slice();
    s.insertIndex = Math.max(0, Math.min(s.available.length, visibleOrder.indexOf(s.id)));
    // Слот, в котором панель стоит сейчас: пока вставка туда же, ширина
    // берётся сохранённая (см. preview).
    s.sourceIndex = s.insertIndex;
    s.span = toAllowedSpan(s.layout.spans[s.id], s.bp);
    // Минимум одна видимая панель: последнюю не скрываем ни drop'ом, ни
    // меню; зона скрытия в этом случае не появляется.
    s.canHide = visibleOrder.length > 1 && canHidePanel(s.layout, s.id);

    buildGhost(s);
    buildGap(s);
    if (s.canHide) buildHideZone(s);
    s.node.classList.add("is-panel-dragging");
    // Захват указателя — только на поднятой панели: обычный клик по панели
    // не должен перенацеливать свой click на #main.
    capturePointer(s);
    document.body.classList.add("is-reordering");

    refreshGeometry(s);
    updateTargetPoint(s);
    s.px = s.targetX;
    s.py = s.targetY;
    paintGhost(s);

    s.lastFrame = 0;
    s.rafId = requestAnimationFrame(onFrame);
  }

  function handlePointerMove(event) {
    const s = session;
    if (!s || event.pointerId !== s.pointerId) return;
    // Свежее состояние кнопок: по нему start() решает, поднимать ли панель.
    if (event.buttons !== undefined) s.buttons = event.buttons;

    const x = event.clientX;
    const y = event.clientY;

    if (s.active) {
      const stamp = event.timeStamp || (global.performance ? global.performance.now() : Date.now());
      let delta = s.lastMoveTime ? stamp - s.lastMoveTime : 16;
      if (!(delta > 0)) delta = 16;
      if (delta > 64) delta = 64;
      s.lastMoveTime = stamp;
      s.velX = s.velX * 0.25 + ((x - s.x) / delta) * 0.75;
      s.velY = s.velY * 0.25 + ((y - s.y) / delta) * 0.75;
    }

    s.x = x;
    s.y = y;

    if (!s.active) {
      if (hasMoved(s)) cancelPreparation();
      return;
    }

    if (!s.moved && hasMoved(s)) s.moved = true;
    updateTargetPoint(s);
    s.px = s.targetX;
    s.py = s.targetY;
    // Только позиция: наклон пишется в кадре (одна запись transform за кадр).
    paintGhostPosition(s);
    if (s.hideZone) {
      setHideZoneHot(s, isPointInHideZone(s.hideRect, x, y));
      // Над зоной скрытия раскладка не пересобирается: drop здесь скроет
      // панель, а не переставит её.
      if (s.overHide) return;
    }
    preview(s);
  }

  function handlePointerUp(event) {
    const s = session;
    if (!s) return;
    if (event && event.pointerId !== undefined && event.pointerId !== s.pointerId) return;
    if (!s.active) {
      cancelPreparation();
      return;
    }
    if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      // Точка отпускания — последняя точка предпросмотра: иначе drop отставал
      // бы от курсора на последний pointermove (и на eye-off-зону тоже).
      s.x = event.clientX;
      s.y = event.clientY;
      if (!s.moved && hasMoved(s)) s.moved = true;
      updateTargetPoint(s);
      s.px = s.targetX;
      s.py = s.targetY;
      paintGhostPosition(s);
      if (s.hideZone) {
        setHideZoneHot(s, isPointInHideZone(s.hideRect, s.x, s.y));
        if (s.overHide) {
          finish(s, true);
          return;
        }
      }
      preview(s);
    }
    finish(s, true);
  }

  function handlePointerCancel(event) {
    const s = session;
    if (!s) return;
    if (event && event.pointerId !== undefined && event.pointerId !== s.pointerId) return;
    if (!s.active) {
      cancelPreparation();
      return;
    }
    finish(s, false);
  }

  function handleWindowBlur() {
    const s = session;
    if (!s) return;
    if (!s.active) {
      cancelPreparation();
      return;
    }
    finish(s, false);
  }

  /**
   * Вкладка ушла в фон: pointerup и blur могут не дойти, а таймер удержания
   * продолжает тикать и поднял бы панель «сама». Гасим и подготовку, и
   * активный жест (без записи в стор — отмена, а не drop).
   */
  function handleVisibilityChange() {
    const s = session;
    if (!s || !document.hidden) return;
    if (!s.active) {
      cancelPreparation();
      return;
    }
    finish(s, false);
  }

  /**
   * Браузер снял захват не по нашей воле (жест отобрали, узел пересоздан):
   * жест надо корректно завершить. Проверка отложена на тик: при обычном
   * pointerup захват снимается ПОСЛЕ pointerup, и отменять уже нечего.
   */
  function handleLostPointerCapture(event) {
    const s = session;
    if (!s) return;
    if (event && event.pointerId !== undefined && event.pointerId !== s.pointerId) return;
    if (event && event.target && root && event.target !== root) return;
    s.captured = false;
    if (!s.active) {
      cancelPreparation();
      return;
    }
    setTimeout(function () {
      if (session === s && s.active) finish(s, false);
    }, 0);
  }

  function handleKeyDown(event) {
    if (event.key !== "Escape" && event.key !== "Esc") return;
    if (!session) return;
    if (!session.active) {
      // Esc до удержания: снимаем подготовку, иначе таймер удержания
      // поднимет панель уже после отмены.
      event.preventDefault();
      cancelPreparation();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    finish(session, false);
  }

  function handleScrollLike() {
    const s = session;
    if (!s || !s.active) return;
    scheduleGeometry(s);
  }

  function removeClickSuppressor() {
    if (suppressTimer) {
      clearTimeout(suppressTimer);
      suppressTimer = null;
    }
    if (!suppressClickHandler) return;
    document.removeEventListener("click", suppressClickHandler, true);
    suppressClickHandler = null;
  }

  function suppressNextClick() {
    removeClickSuppressor();
    suppressClickHandler = function (event) {
      event.preventDefault();
      event.stopPropagation();
      if (event.stopImmediatePropagation) event.stopImmediatePropagation();
      removeClickSuppressor();
    };
    document.addEventListener("click", suppressClickHandler, true);
    suppressTimer = setTimeout(function () {
      suppressTimer = null;
      removeClickSuppressor();
    }, 500);
  }

  /**
   * Узел, на котором был фокус до перестановки, остаётся в документе —
   * возвращаем фокус после apply(): DOM-перестановка не должна «терять»
   * клавиатурную цель.
   */
  function restoreFocus(node) {
    if (!node || node === document.body) return;
    if (typeof document.contains === "function" && !document.contains(node)) return;
    if (typeof node.closest === "function" && node.closest("[hidden]")) return;
    if (document.activeElement === node || typeof node.focus !== "function") return;
    try {
      node.focus({ preventScroll: true });
    } catch (error) {
      node.focus();
    }
  }

  function leaveGhost(s) {
    const ghost = s.ghost;
    const float = s.ghostFloat;
    if (!ghost) return;
    const drop = function () {
      s.ghostTimer = null;
      if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
    };
    if (s.reduced) {
      drop();
      return;
    }
    ghost.style.transition = "opacity " + EXIT_MS + "ms ease-out";
    ghost.style.opacity = "0";
    if (float) {
      float.style.transition = "transform " + EXIT_MS + "ms ease-out";
      float.style.transform = "translateZ(0) scale(0.94)";
    }
    s.ghostTimer = setTimeout(drop, EXIT_MS + 30);
  }

  function teardown(s, applyFinal) {
    if (!s) return;
    if (s.holdTimer) {
      clearTimeout(s.holdTimer);
      s.holdTimer = null;
    }
    if (s.ghostTimer) {
      clearTimeout(s.ghostTimer);
      s.ghostTimer = null;
    }
    if (s.geometryTimer) {
      clearTimeout(s.geometryTimer);
      s.geometryTimer = null;
    }
    if (s.rafId) {
      cancelAnimationFrame(s.rafId);
      s.rafId = null;
    }
    clearFlip(s);
    removeHideZone(s);

    document.removeEventListener("pointermove", handlePointerMove);
    document.removeEventListener("pointerup", handlePointerUp);
    document.removeEventListener("pointercancel", handlePointerCancel);
    document.removeEventListener("keydown", handleKeyDown, true);
    document.removeEventListener("scroll", handleScrollLike, true);
    global.removeEventListener("blur", handleWindowBlur);
    document.removeEventListener("lostpointercapture", handleLostPointerCapture);
    releasePointer(s);

    if (s.gap && s.gap.parentNode) s.gap.parentNode.removeChild(s.gap);
    if (s.node) s.node.classList.remove("is-panel-dragging");
    if (document.body) document.body.classList.remove("is-reordering");

    if (s.ghost) leaveGhost(s);

    s.active = false;
    s.ghost = null;
    s.ghostFloat = null;
    s.ghostMeta = null;
    s.gap = null;
    s.nodes = {};
    s.available = [];
    s.slots = [];
    s.hidden = [];

    if (session === s) session = null;
    if (applyFinal) apply();
  }

  function finish(s, commit) {
    if (!s) return;
    if (!s.active) {
      cancelPreparation();
      return;
    }

    if (!commit) {
      teardown(s, true);
      return;
    }

    suppressNextClick();
    const focusBefore = s.focusBefore;

    // Drop на зону eye-off: панель скрывается без перестановки.
    if (s.overHide && s.canHide) {
      const id = s.id;
      const hideResult = MR.store && typeof MR.store.setCardsPanelHidden === "function"
        ? MR.store.setCardsPanelHidden(id, true)
        : null;
      teardown(s, true);
      restoreFocus(focusBefore);
      if (hideResult && hiddenIds(hideResult).indexOf(id) !== -1) {
        announce("Панель «" + panelLabel(id) + "» скрыта. Вернуть — Вид → Интерфейс.");
      }
      return;
    }

    // Пока шёл жест, раскладку мог изменить другой модуль или импорт. Сверяем
    // свежий стор со снимком start(): order/hidden/spans извне — отменяем
    // жест, чтобы не затереть чужие изменения; иначе считаем по свежим данным.
    const fresh = MR.store && typeof MR.store.getCardsPanels === "function"
      ? MR.store.getCardsPanels()
      : normalizeLayout(s.layout);
    const before = s.layout ? s.layout : normalizeLayout(null);
    if (layoutSignature(fresh) !== layoutSignature(before)) {
      teardown(s, true);
      restoreFocus(focusBefore);
      return;
    }

    // Невидимые для drop — это и пользовательский hidden, и отсутствующие в
    // #main узлы (например, #info-card в «Пульте»): индекс должен считаться
    // по тем же слотам, по которым строился предпросмотр.
    const nodesNow = panelNodes();
    const hiddenForDrop = hiddenIds(fresh).concat(fresh.order.filter(function (id) {
      return !nodesNow[id];
    }));

    // Коммитим ровно то, что показал предпросмотр: выбранную ширину панели и
    // подстроенные упаковщиком ширины соседей. Иначе apply()/reload заново
    // паковали бы раскладку и могли вернуть «зеркальную» ширину.
    let applied = null;
    // Подъём/отпускание без перестановки предпросмотра не даёт (previewSpans
    // null) — и стор трогать нечего. Если же итог совпал с исходным по
    // order+hidden+spans, запись тоже не нужна: drop без изменений молчит.
    if (s.previewSpans && MR.store) {
      const nextOrder = orderAfterMove(
        { order: fresh.order, hidden: hiddenForDrop }, s.id, s.insertIndex);
      const changed = layoutSignature({
        order: nextOrder,
        spans: s.previewSpans,
        hidden: hiddenIds(fresh),
      }) !== layoutSignature(fresh);
      if (changed) {
        if (typeof MR.store.setCardsPanels === "function") {
          applied = MR.store.setCardsPanels({ order: nextOrder, spans: s.previewSpans });
        } else if (typeof MR.store.moveCardsPanel === "function") {
          // moveCardsPanel ждёт индекс по полному order (со скрытыми), а
          // s.insertIndex посчитан по видимым слотам.
          applied = MR.store.moveCardsPanel(s.id, nextOrder.indexOf(s.id), s.span);
        }
      }
    }

    teardown(s, true);
    restoreFocus(focusBefore);

    if (applied && layoutSignature(applied) !== layoutSignature(fresh)) {
      // Позиция — среди реально присутствующих видимых панелей: ни hidden,
      // ни уехавший в «Пульт» узел в счёте «из M» не участвуют.
      const visibleTotal = visiblePanelIds(applied, panelNodes()).length;
      announce(panelLabel(s.id) + ": позиция " + (s.insertIndex + 1) + " из " + visibleTotal + ".");
    }
  }

  function onTouchMove(event) {
    if (!session || !session.active) return;
    if (!event.cancelable) return;
    event.preventDefault();
  }

  function onContextMenu(event) {
    if (!session || !session.active) return;
    if (event.cancelable) event.preventDefault();
  }

  function onPointerDown(event) {
    prepare(event);
  }

  /**
   * Команда `cards:panel-toggle` из меню «Вид → Интерфейс»: скрывает или
   * показывает панель по `data-panel-id`. Последнюю видимую панель не
   * скрывает — info-тост, состояние меню не меняется.
   */
  function togglePanelFromMenu(payload) {
    const source = payload && payload.source;
    const id = source && typeof source.getAttribute === "function"
      ? source.getAttribute("data-panel-id")
      : (payload && payload.dataset ? payload.dataset.panelId : "");
    if (!id || !SPEC_BY_ID[id] || !MR.store) return false;

    const layout = typeof MR.store.getCardsPanels === "function"
      ? MR.store.getCardsPanels()
      : normalizeLayout(null);
    const hidden = hiddenIds(layout);
    const isHidden = hidden.indexOf(id) !== -1;

    if (!isHidden && !canHidePanel(layout, id)) {
      MR.store.emit("notice", {
        level: "info",
        message: "Нельзя скрыть последнюю видимую панель.",
      });
      syncMenuToggles();
      return false;
    }

    const next = typeof MR.store.setCardsPanelHidden === "function"
      ? MR.store.setCardsPanelHidden(id, !isHidden)
      : null;
    if (!next) return false;

    const nowHidden = hiddenIds(next).indexOf(id) !== -1;
    syncMenuToggles();
    announce(nowHidden
      ? "Панель «" + panelLabel(id) + "» скрыта. Вернуть — Вид → Интерфейс."
      : "Панель «" + panelLabel(id) + "» показана.");
    return true;
  }

  /* ------------------------------------------------------------------------
     Публичный API
     ------------------------------------------------------------------------ */

  function init() {
    if (scope) return;
    root = document.getElementById("main") || document.querySelector(".app-container");
    if (!root) return;

    scope = MR.lifecycle.createScope("cardsPanels");
    scope.on(root, "pointerdown", onPointerDown);
    scope.store("ui", apply);
    scope.on(document, "touchmove", onTouchMove, { passive: false });
    scope.on(document, "contextmenu", onContextMenu);
    scope.on(document, "visibilitychange", handleVisibilityChange);
    scope.on(global, "resize", onResize);

    if (MR.commands && typeof MR.commands.register === "function") {
      MR.commands.register("cards:panel-toggle", togglePanelFromMenu);
    }

    if (typeof global.MutationObserver === "function") {
      mutationObserver = new global.MutationObserver(scheduleApply);
      mutationObserver.observe(root, { childList: true, subtree: true });
      scope.add(function () {
        mutationObserver.disconnect();
        mutationObserver = null;
      });
    }

    ensureLive();
    apply();
  }

  function dispose() {
    const active = session;
    if (active) teardown(active, false);
    // Жест разобран, но leaveGhost мог оставить fade-таймер и узел призрака:
    // после dispose() живых узлов жеста быть не должно.
    if (active && active.ghostTimer) {
      clearTimeout(active.ghostTimer);
      active.ghostTimer = null;
    }
    Array.prototype.forEach.call(
      document.querySelectorAll("." + GHOST_CLASS + "--panel"),
      function (ghost) {
        if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
      }
    );
    if (resizeTimer) {
      clearTimeout(resizeTimer);
      resizeTimer = null;
    }
    if (announceTimer) {
      clearTimeout(announceTimer);
      announceTimer = null;
    }
    removeClickSuppressor();
    clearHideZoneExit();
    Array.prototype.forEach.call(document.querySelectorAll("." + HIDE_ZONE_CLASS),
      function (zone) {
        if (zone.parentNode) zone.parentNode.removeChild(zone);
      });
    if (live && live.parentNode) live.parentNode.removeChild(live);
    live = null;
    if (scope) {
      scope.dispose();
      scope = null;
    }
    if (root) root.classList.remove("cards-panels-host");
    root = null;
    session = null;
  }

  function cancel() {
    if (!session) return false;
    if (!session.active) {
      cancelPreparation();
      return true;
    }
    finish(session, false);
    return true;
  }

  MR.cardsPanels = {
    init: init,
    dispose: dispose,
    apply: apply,
    cancel: cancel,
    isDragging: function () { return Boolean(session && session.active); },
    isBusy: function () { return Boolean(session); },
    // Чистые функции — для тестов и переиспользования.
    PANEL_SPECS: PANEL_SPECS,
    normalizeLayout: normalizeLayout,
    breakpointFor: breakpointFor,
    ghostSizeFor: ghostSizeFor,
    planLayout: planLayout,
    buildRows: buildRows,
    resolveZoneSpan: resolveZoneSpan,
    resolvePlacement: resolvePlacement,
    moveOrder: moveOrder,
    // Видимость панелей и зона скрытия — для тестов/переиспользования.
    visiblePanelIds: visiblePanelIds,
    canHidePanel: canHidePanel,
    hideZoneRect: hideZoneRect,
    hideZoneViewport: hideZoneViewport,
    isPointInHideZone: isPointInHideZone,
  };
})(window);
