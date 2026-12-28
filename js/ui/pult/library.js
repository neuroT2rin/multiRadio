/**
 * ui/pult/library.js — левая библиотека «Пульта»: категории и группы.
 *
 * Разметка статична (index.html), здесь только наполнение списка групп,
 * счётчики и активные состояния. Данные станций/групп выводятся через
 * textContent/dom.el; пользовательские строки не попадают в HTML.
 *
 * №19: при открытом контентном слое (контроллер pult/index.js) активна
 * только кнопка панели (data-pult-open): подсветка категории/группы
 * гаснет через refreshActive, а при закрытии возвращается тем же
 * refreshActive. Состояние фильтров (ctx.state) не меняется — гаснет
 * только визуальная подсветка.
 *
 * Перетаскивание групп (порядок `state.groups`, действие `store.moveGroup`):
 * жест стартует по удержанию 260 мс, до отпускания плашки не двигаются —
 * меняется только акцентная линия между строками. С 3.20.7 под курсором
 * едет точная копия плашки (cloneNode строки, 1:1 по DOM/размеру/шрифту/
 * фону) — без наклона, тени и масштаба; копия схвачена за ту же точку,
 * где был pointerdown. С 3.20.8 исходная строка на время активного жеста
 * уходит из потока (`.is-drag-source` → `display: none`), список смыкается,
 * а геометрия слотов/линии пересчитывается без неё. Геометрия строк
 * кешируется на старте жеста и при resize; в кадре нет чтения layout
 * (копия позиционируется по указателю). С 3.20.9 копия — чистая плашка:
 * кнопки ✎ и счётчика станций в ней нет, имя занимает всю ширину (flex),
 * а сама строка списка остаётся с ✎ и числом. Линия — только для реального
 * переноса: слот, на котором drop не изменит порядок (своё место),
 * индикатора не получает.
 * Своего rAF-цикла модуль не создаёт: автопрокрутка к краю — короткая
 * цепочка setTimeout, живущая только во время жеста.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const Pult = (MR.pult = MR.pult || {});
  const dom = MR.dom;

  let ctx = null;
  let groupsHost = null;
  let initScope = null;

  /* --- Перетаскивание групп: пороги и константы ------------------------- */
  // 260 мс — «зажать и повести». Клик по группе в «Пульте» — фильтр, а свайп
  // по библиотеке — прокрутка, поэтому мгновенный старт по движению
  // превращал бы скролл в перестановку. Смещение до удержания отменяет
  // подготовку (это прокрутка/клик), как в ui/reorder.js.
  const HOLD_MS = 260;
  const MOVE_CANCEL = 10;
  const EDGE = 36;              // зона автопрокрутки у края списка
  const SCROLL_STEP = 12;       // пикселей за тик автопрокрутки
  const SCROLL_MS = 16;         // период цепочки автопрокрутки
  const CLICK_GUARD_MS = 420;   // сколько гасим клик после drop
  const DRAG_CLASS = "is-group-dragging";
  const SOURCE_CLASS = "is-drag-source";
  const LINE_CLASS = "pult-group-drop-line";
  const COPY_CLASS = "pult-group-drag-copy";
  const LINE_THICKNESS = 2;
  // Выше списка/таблицы/плеера (4) и ниже меню (400) и модалок (500).
  // На мобильной ширине копия живёт внутри сайдбара (z-index 1100) — там
  // она поднимается вместе с ним над остальной поверхностью.
  const COPY_Z = 350;
  // Кнопка ✎ — часть полосы, но не ручка перетаскивания.
  const IGNORE_DRAG_SELECTOR = ".pult-group__edit";
  // 3.20.9: в копии для drag этих элементов нет — только иконка и имя.
  const COPY_CHROME_SELECTOR = ".pult-group__edit, .pult-group__count";

  let drag = null;
  let dropLine = null;
  let dragCopy = null;
  let clickSwallow = null;

  function setCount(selector, value) {
    const node = dom.$(selector);
    if (node) node.textContent = String(value);
  }

  /** Открытый контентный слой «Пульта» гасит подсветку категории/группы. */
  function contentLayerOpen() {
    if (Pult.panels && typeof Pult.panels.isOpen === "function") {
      try { return Pult.panels.isOpen(); } catch (error) { return false; }
    }
    return false;
  }

  function setActive(button, active) {
    if (!button) return;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }

  /* ------------------------------------------------------------------------
     Чистые функции порядка (тестируются без DOM)
     ------------------------------------------------------------------------ */

  /**
   * Слот вставки 0..rows.length по серединам строк: линия всегда встаёт на
   * ближайшую границу, поэтому она не «дёргается» между строками.
   * @param {Array<{top:number, bottom:number}>} rows
   * @param {number} y
   */
  function computeSlot(rows, y) {
    if (!rows || !rows.length) return 0;
    const value = Number(y);
    let slot = 0;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (!row) continue;
      const mid = (Number(row.top) + Number(row.bottom)) / 2;
      if (!(value >= mid)) break;
      slot = i + 1;
    }
    return slot;
  }

  /**
   * Аргументы `store.moveGroup` для слота в списке БЕЗ перетаскиваемой
   * строки. `changed:false` — drop на своё же место (стор не трогаем).
   * @param {string[]} order — id в текущем порядке
   * @param {string} dragId
   * @param {number} slot — 0..(order.length - 1)
   */
  function computeTarget(order, dragId, slot) {
    const list = Array.isArray(order) ? order.map(String) : [];
    const index = list.indexOf(String(dragId));
    if (index === -1) {
      return { targetId: null, place: "after", changed: false, index: -1, position: -1 };
    }
    const rest = list.slice(0, index).concat(list.slice(index + 1));
    if (!rest.length) {
      return { targetId: null, place: "after", changed: false, index: index, position: 0 };
    }
    let position = Number(slot);
    if (!(position >= 0)) position = 0;
    if (position > rest.length) position = rest.length;
    if (position === index) {
      return { targetId: null, place: "after", changed: false, index: index, position: position };
    }
    const after = position >= rest.length;
    return {
      targetId: after ? rest[rest.length - 1] : rest[position],
      place: after ? "after" : "before",
      changed: true,
      index: index,
      position: position,
    };
  }

  /**
   * Итоговый порядок после drop в слот (зеркало `store.moveGroup`).
   * @param {string[]} order
   * @param {string} dragId
   * @param {number} slot — позиция в списке без перетаскиваемой строки
   * @returns {string[]}
   */
  function applySlot(order, dragId, slot) {
    const list = Array.isArray(order) ? order.map(String) : [];
    const index = list.indexOf(String(dragId));
    if (index === -1) return list;
    const rest = list.slice(0, index).concat(list.slice(index + 1));
    let position = Number(slot);
    if (!(position >= 0)) position = 0;
    if (position > rest.length) position = rest.length;
    rest.splice(position, 0, list[index]);
    return rest;
  }

  function createGroupRow(group) {
    const count = group.stationIds.length;
    // №19: при открытом слое ни одна группа не подсвечена.
    const isActive = !contentLayerOpen() &&
      ctx.state.category === "group" && ctx.state.groupId === group.id;
    // B02: редактируемая группа выделяется в библиотеке.
    const isEditing = MR.pult && MR.pult.groupEdit && MR.pult.groupEdit.isOpen(group.id);

    const select = dom.el("button", {
      type: "button",
      class: "pult-group__main",
      dataset: { pultGroup: group.id },
      attrs: { title: "Показать станции группы «" + group.name + "»" },
    },
      dom.el("span", { class: "pult-icon pult-group__icon", "data-pult-icon": "folder", attrs: { "aria-hidden": "true" } }),
      dom.el("span", { class: "pult-group__name", text: group.name }),
      dom.el("span", { class: "pult-group__count", text: String(count) })
    );

    const edit = dom.el("button", {
      type: "button",
      class: "pult-iconbtn pult-iconbtn--tiny pult-group__edit",
      dataset: { command: "group:edit", groupId: group.id },
      attrs: { "aria-label": "Редактировать группу " + group.name, title: "Редактировать группу" },
    }, dom.el("span", { class: "pult-icon", "data-pult-icon": "edit", attrs: { "aria-hidden": "true" } }));

    if (isActive) select.setAttribute("aria-current", "page");
    else if (isEditing) select.setAttribute("aria-current", "true");

    return dom.el("div", {
      class: "pult-group" +
        (isActive ? " is-active" : "") +
        (isEditing ? " is-editing" : ""),
    }, select, edit);
  }

  /** Точечное обновление подсветки: категории и группы, без пересборки. */
  function applyCategoryActive() {
    if (!ctx) return;
    const layerOpen = contentLayerOpen();
    // B08: редактируемая группа заметна и при открытом слое — это не
    // выбранная категория, а состояние «сейчас правится».
    const editor = Pult.groupEdit;
    const editingGroupId = layerOpen && editor && typeof editor.editingGroupId === "function"
      ? editor.editingGroupId()
      : null;
    const categoryButtons = dom.$$("[data-pult-category]", ctx.root);
    Array.prototype.forEach.call(categoryButtons, function (button) {
      const category = button.getAttribute("data-pult-category");
      // №19: открытый слой гасит категорию — активна только кнопка панели.
      setActive(button, !layerOpen && ctx.state.category === category);
    });
    if (layerOpen) {
      // Группы: снимаем только .is-active (редактируемая остаётся is-editing).
      const groupNodes = groupsHost ? groupsHost.querySelectorAll(".pult-group") : [];
      Array.prototype.forEach.call(groupNodes, function (node) {
        const main = node.querySelector(".pult-group__main");
        const groupId = main ? main.getAttribute("data-pult-group") : null;
        const isEditing = Boolean(editingGroupId && groupId === editingGroupId);
        node.classList.toggle("is-active", false);
        node.classList.toggle("is-editing", isEditing);
        if (main) {
          if (isEditing) main.setAttribute("aria-current", "true");
          else main.removeAttribute("aria-current");
        }
      });
      return;
    }
    setActive(dom.$('[data-pult-category="all"]', ctx.root), ctx.state.category === "all");
    Array.prototype.forEach.call(
      groupsHost ? groupsHost.querySelectorAll(".pult-group") : [],
      function (node) {
        const main = node.querySelector(".pult-group__main");
        const groupId = main ? main.getAttribute("data-pult-group") : null;
        const active = ctx.state.category === "group" && groupId === ctx.state.groupId;
        const isEditing = Boolean(editor && typeof editor.isOpen === "function" &&
          editor.isOpen(groupId));
        node.classList.toggle("is-active", active);
        node.classList.toggle("is-editing", isEditing);
        if (main) {
          if (active) main.setAttribute("aria-current", "page");
          else if (isEditing) main.setAttribute("aria-current", "true");
          else main.removeAttribute("aria-current");
        }
      }
    );
  }

  /* ------------------------------------------------------------------------
     Перетаскивание групп: подготовка жеста
     ------------------------------------------------------------------------ */

  function groupRows() {
    if (!groupsHost) return [];
    return Array.prototype.slice.call(groupsHost.querySelectorAll(".pult-group"));
  }

  function groupIds() {
    return groupRows().map(function (row) {
      const main = row.querySelector(".pult-group__main");
      return main ? main.getAttribute("data-pult-group") || "" : "";
    }).filter(Boolean);
  }

  function groupMain(groupId) {
    const rows = groupRows();
    for (let i = 0; i < rows.length; i += 1) {
      const main = rows[i].querySelector(".pult-group__main");
      if (main && main.getAttribute("data-pult-group") === groupId) return main;
    }
    return null;
  }

  function groupName(groupId) {
    const group = ctx && ctx.store && typeof ctx.store.getGroup === "function"
      ? ctx.store.getGroup(groupId)
      : null;
    if (group && group.name) return String(group.name);
    const main = groupMain(groupId);
    const node = main ? main.querySelector(".pult-group__name") : null;
    const text = node ? String(node.textContent || "").replace(/\s+/g, " ").trim() : "";
    return text || "Группа";
  }

  /**
   * 3.20.8: исходная строка на время активного жеста вне потока. Класс, а не
   * inline display, — состояние снимается одной операцией (drop/отмена) и не
   * задевает чужие стили строки. Скрытая строка получает нулевой rect, поэтому
   * `measure()` сам исключает её из кеша слотов и линии.
   */
  function toggleSourceRow(d, hidden) {
    if (!groupsHost) return;
    groupRows().forEach(function (row) {
      const main = row.querySelector(".pult-group__main");
      const id = main ? main.getAttribute("data-pult-group") : "";
      const source = Boolean(d && d.id && id === d.id);
      row.classList.toggle(SOURCE_CLASS, Boolean(hidden) && source);
      if (source) d.row = row;
    });
  }

  function hideSourceRow(d) {
    if (!d) return;
    toggleSourceRow(d, true);
  }

  /** Возврат строки в список: drop, отмена, dispose и любая перерисовка. */
  function restoreSourceRow(d) {
    toggleSourceRow(d, false);
  }

  function logError(message, error) {
    if (global.console && typeof global.console.error === "function") {
      global.console.error("[MultiRadio] " + message, error);
    }
  }

  function later(d, fn, ms) {
    if (d && d.scope) return d.scope.timeout(fn, ms);
    return setTimeout(fn, ms);
  }

  /* ------------------------------------------------------------------------
     Копия плашки под курсором (3.20.7)
     ------------------------------------------------------------------------ */

  function clampWithin(value, size) {
    if (!(size > 0)) return 0;
    if (!(value > 0)) return 0;
    return value > size ? size : value;
  }

  /** Смещение указателя внутри строки в момент pointerdown. */
  function grabOffset(row, x, y) {
    let rect = null;
    try { rect = row.getBoundingClientRect(); } catch (error) { rect = null; }
    if (!rect) return { x: 0, y: 0 };
    return {
      x: clampWithin(x - Number(rect.left || 0), Number(rect.width) || 0),
      y: clampWithin(y - Number(rect.top || 0), Number(rect.height) || 0),
    };
  }

  /**
   * Копия живёт в сайдбаре: та же подложка и тот же слой, что у списка
   * (на мобильной ширине сайдбар — fixed/z-index 1100, и копия поднимается
   * вместе с ним). Вне сайдбара — body, чтобы жест не сломался.
   */
  function copyHost() {
    const doc = global.document;
    const sidebar = groupsHost && typeof groupsHost.closest === "function"
      ? groupsHost.closest(".pult-sidebar")
      : null;
    return sidebar || (doc && doc.body) || null;
  }

  /**
   * id и data-* — рабочие хуки строки (делегирование кликов/команд); копии
   * они не нужны и не должны срабатывать. aria-hidden остаётся у иконок,
   * сама копия получает aria-hidden/inert.
   */
  function stripCopyHooks(node) {
    if (!node || node.nodeType !== 1) return;
    const names = typeof node.getAttributeNames === "function"
      ? node.getAttributeNames()
      : Array.prototype.map.call(node.attributes || [], function (attr) {
        return attr.name;
      });
    names.forEach(function (name) {
      const lower = String(name).toLowerCase();
      if (lower === "id" || lower.slice(0, 5) === "data-") node.removeAttribute(name);
    });
    const children = node.children || [];
    Array.prototype.forEach.call(children, stripCopyHooks);
  }

  /** Inert есть не везде (старый Safari) — дублируем tabindex="-1". */
  function neutralizeCopyFocus(node) {
    if (!node || node.nodeType !== 1) return;
    const tag = String(node.tagName || "").toLowerCase();
    if (tag === "button" || tag === "a" || tag === "input" ||
        tag === "select" || tag === "textarea") {
      node.setAttribute("tabindex", "-1");
    }
    const children = node.children || [];
    Array.prototype.forEach.call(children, neutralizeCopyFocus);
  }

  function formatPx(value) {
    if (typeof value !== "number" || !isFinite(value)) return "0px";
    return (Math.round(value * 100) / 100) + "px";
  }

  function computedStyleOf(node) {
    if (!node || typeof global.getComputedStyle !== "function") return null;
    try { return global.getComputedStyle(node); } catch (error) { return null; }
  }

  /**
   * Копия повторяет текущее состояние строки (hover/active/editing) — фон,
   * цвет имени, видимость ✎ и сдвиг числа. В покое у строки прозрачный фон,
   * и копия получает ровно его, поэтому подложка сайдбара просвечивает так же.
   */
  function copyVisualState(source, copy) {
    const rootStyle = computedStyleOf(source);
    if (rootStyle && rootStyle.backgroundColor) {
      copy.style.backgroundColor = rootStyle.backgroundColor;
    }
    [
      [".pult-group__main", "color", "color"],
    ].forEach(function (entry) {
      const from = source.querySelector(entry[0]);
      const to = copy.querySelector(entry[0]);
      if (!from || !to) return;
      const style = computedStyleOf(from);
      const value = style ? style[entry[1]] : "";
      if (value) to.style[entry[2]] = value;
    });
  }

  /**
   * 3.20.9: копия — обычная плашка без правых элементов. Удаляем из клона
   * кнопку ✎ и счётчик станций (в текущей разметке обёрток нет: ✎ лежит
   * прямо в `.pult-group`, число — в `.pult-group__main`). Имя в копии уже
   * `flex: 1 1 auto`, поэтому занимает освободившееся место; сама строка
   * списка не меняется — ✎ и число остаются в ней.
   */
  function stripCopyChrome(copy) {
    if (!copy || typeof copy.querySelectorAll !== "function") return;
    const nodes = copy.querySelectorAll(COPY_CHROME_SELECTOR);
    Array.prototype.forEach.call(nodes, function (node) {
      if (node && node.parentNode) node.parentNode.removeChild(node);
    });
  }

  function placeCopy(d) {
    if (!dragCopy || !d) return;
    dragCopy.style.left = formatPx(Number(d.x) - Number(d.grabX));
    dragCopy.style.top = formatPx(Number(d.y) - Number(d.grabY));
  }

  /**
   * Точная копия строки: cloneNode(true), тот же DOM/классы/текст/размер.
   * Никаких drag-эффектов: ни наклона, ни масштаба, ни тени — только
   * position: fixed и смещение за указателем. Размер фиксируется по rect,
   * чтобы fixed не пересчитал ширину по содержимому.
   */
  function buildCopy(d) {
    removeCopy();
    if (!d || !d.row || typeof d.row.cloneNode !== "function") return;
    let rect = null;
    try { rect = d.row.getBoundingClientRect(); } catch (error) { rect = null; }
    const copy = d.row.cloneNode(true);
    if (!copy) return;
    stripCopyChrome(copy);
    stripCopyHooks(copy);
    neutralizeCopyFocus(copy);
    copy.classList.add(COPY_CLASS);
    copy.setAttribute("aria-hidden", "true");
    copy.setAttribute("inert", "");
    copy.style.position = "fixed";
    copy.style.left = "0px";
    copy.style.top = "0px";
    copy.style.margin = "0";
    copy.style.zIndex = String(COPY_Z);
    copy.style.pointerEvents = "none";
    copy.style.cursor = "grabbing";
    // Никакой drag-тени, включая inset-тень .is-editing: копия — плоская строка.
    copy.style.boxShadow = "none";
    if (rect && rect.width > 0) copy.style.width = rect.width + "px";
    if (rect && rect.height > 0) copy.style.height = rect.height + "px";
    copyVisualState(d.row, copy);
    dragCopy = copy;
    const host = copyHost();
    if (host) host.appendChild(copy);
    placeCopy(d);
  }

  function removeCopy() {
    if (dragCopy && dragCopy.parentNode) dragCopy.parentNode.removeChild(dragCopy);
    dragCopy = null;
  }

  function cancelDrag() {
    const d = drag;
    if (!d) return;
    teardownDrag(d);
  }

  function teardownDrag(d) {
    if (!d) return;
    if (drag === d) drag = null;
    (d.off || []).forEach(function (off) {
      try { off(); } catch (error) { logError("pult.library: снятие слушателя жеста:", error); }
    });
    d.off = [];
    if (d.scope) d.scope.dispose();
    d.scope = null;
    removeLine();
    removeCopy();
    restoreSourceRow(d);
    if (groupsHost) groupsHost.classList.remove(DRAG_CLASS);
  }

  function onPointerDown(event) {
    if (drag) return;
    if (event.button !== undefined && event.button !== 0) return;
    if (event.isPrimary === false) return;
    if (!groupsHost) return;
    // Переставлять нечего: пусть работает обычный клик/скролл.
    if (groupRows().length < 2) return;

    const target = event.target;
    if (!target || typeof target.closest !== "function") return;
    if (target.closest(IGNORE_DRAG_SELECTOR)) return;
    const row = target.closest(".pult-group");
    if (!row || !groupsHost.contains(row)) return;
    const main = row.querySelector(".pult-group__main");
    const id = main ? main.getAttribute("data-pult-group") : "";
    if (!id) return;

    const startX = Number(event.clientX) || 0;
    const startY = Number(event.clientY) || 0;
    // Точка захвата внутри строки: копия должна «взяться» ровно там, где
    // был pointerdown, и сохранять это смещение 1:1 на всём жесте.
    const grab = grabOffset(row, startX, startY);

    const d = {
      id: id,
      row: row,
      pointerId: event.pointerId,
      startX: startX,
      startY: startY,
      x: startX,
      y: startY,
      grabX: grab.x,
      grabY: grab.y,
      active: false,
      slot: 0,
      rows: [],
      box: null,
      scroller: null,
      scrollDir: 0,
      scrollTimer: false,
      scope: MR.lifecycle && typeof MR.lifecycle.createScope === "function"
        ? MR.lifecycle.createScope("pult-group-drag")
        : null,
      off: [],
    };
    drag = d;

    const listen = function (node, type, handler, options) {
      if (!node) return;
      node.addEventListener(type, handler, options);
      d.off.push(function () { node.removeEventListener(type, handler, options); });
    };
    listen(document, "pointermove", onPointerMove);
    listen(document, "pointerup", onPointerUp);
    listen(document, "pointercancel", onPointerCancel);
    listen(document, "keydown", onDragKeyDown, true);
    listen(global, "blur", onWindowBlur);
    listen(global, "resize", onWindowResize);
    // Прокрутка списка во время жеста (колесо/автопрокрутка) двигает строки,
    // но не указатель — копия остаётся под курсором, слот пересчитывается.
    listen(groupsHost, "scroll", onGroupsScroll);

    later(d, function () { startDrag(d); }, HOLD_MS);
  }

  /* ------------------------------------------------------------------------
     Перетаскивание групп: старт и геометрия
     ------------------------------------------------------------------------ */

  function startDrag(d) {
    if (!d || drag !== d || d.active) return;
    // Пока шло удержание, список мог перерисоваться: строки уже нет.
    if (!d.row || d.row.parentNode !== groupsHost) {
      cancelDrag();
      return;
    }
    measure(d);
    if (!d.rows.length || !d.box || !d.box.height) {
      cancelDrag();
      return;
    }

    d.active = true;
    groupsHost.classList.add(DRAG_CLASS);
    // Копия строится, пока строка ещё в потоке: её rect нужен для 1:1
    // размера и точки захвата. Затем оригинал уходит из списка, и геометрия
    // пересчитывается уже по сомкнувшимся строкам.
    buildCopy(d);
    hideSourceRow(d);
    measure(d);
    showLine();
    d.slot = currentSlot(d);
    updateLine(d);
    updateAutoScroll(d);
  }

  /**
   * Снимок геометрии: rect'ы строк переводятся в координаты содержимого
   * списка (top считается от начала прокрутки), поэтому прокрутка и
   * автопрокрутка не требуют повторного чтения layout.
   */
  function measure(d) {
    if (!groupsHost) return;
    const box = groupsHost.getBoundingClientRect();
    const scrollTop = Number(groupsHost.scrollTop) || 0;
    const rows = [];
    groupRows().forEach(function (row) {
      const main = row.querySelector(".pult-group__main");
      const id = main ? main.getAttribute("data-pult-group") : "";
      if (!id) return;
      const rect = row.getBoundingClientRect();
      if (!rect.height) return;
      rows.push({
        id: id,
        top: rect.top - box.top + scrollTop,
        bottom: rect.bottom - box.top + scrollTop,
      });
    });
    d.rows = rows;
    d.box = { top: box.top, bottom: box.bottom, height: box.height };
    d.scroller = {
      max: Math.max(0, (Number(groupsHost.scrollHeight) || 0) - (Number(groupsHost.clientHeight) || 0)),
    };
  }

  function restRows(d) {
    return (d.rows || []).filter(function (row) { return row.id !== d.id; });
  }

  /** Координата указателя в пространстве содержимого списка. */
  function contentY(d) {
    const scrollTop = Number(groupsHost.scrollTop) || 0;
    return d.y - d.box.top + scrollTop;
  }

  function currentSlot(d) {
    return computeSlot(restRows(d), contentY(d));
  }

  /**
   * Y линии между строками для слота. Верх первой строки — вставка в начало,
   * низ последней — в конец; иначе граница соседних строк.
   */
  function lineOffset(d) {
    const rest = restRows(d);
    if (!rest.length) return null;
    const slot = Math.max(0, Math.min(rest.length, d.slot));
    if (slot <= 0) return rest[0].top;
    if (slot >= rest.length) return rest[rest.length - 1].bottom;
    return (rest[slot - 1].bottom + rest[slot].top) / 2;
  }

  function showLine() {
    removeLine();
    if (!groupsHost) return;
    dropLine = dom.el("div", {
      class: LINE_CLASS,
      attrs: { "aria-hidden": "true" },
    });
    groupsHost.appendChild(dropLine);
  }

  function removeLine() {
    if (dropLine && dropLine.parentNode) dropLine.parentNode.removeChild(dropLine);
    dropLine = null;
  }

  /**
   * Drop в текущий слот реально изменит порядок? Своё место (слот между
   * соседями, где строка уже стоит) индикатора не получает.
   */
  function dropChangesOrder(d) {
    return computeTarget(groupIds(), d.id, d.slot).changed;
  }

  function updateLine(d) {
    if (!dropLine) return;
    if (!dropChangesOrder(d)) {
      dropLine.style.display = "none";
      return;
    }
    const offset = lineOffset(d);
    if (offset === null) {
      dropLine.style.display = "none";
      return;
    }
    dropLine.style.display = "";
    dropLine.style.top = (Math.round(offset) - LINE_THICKNESS / 2) + "px";
  }

  function updateSlot(d) {
    const slot = currentSlot(d);
    if (slot === d.slot) return;
    d.slot = slot;
    updateLine(d);
  }

  /**
   * Автопрокрутка: цепочка setTimeout только на время жеста и только пока
   * указатель в зоне края. Постоянного rAF-цикла у модуля нет.
   */
  function updateAutoScroll(d) {
    if (!d.scroller || !d.scroller.max) {
      d.scrollDir = 0;
      return;
    }
    if (d.y < d.box.top + EDGE) d.scrollDir = -1;
    else if (d.y > d.box.bottom - EDGE) d.scrollDir = 1;
    else d.scrollDir = 0;
    if (!d.scrollDir || d.scrollTimer) return;
    d.scrollTimer = true;
    later(d, function () { scrollTick(d); }, SCROLL_MS);
  }

  function scrollTick(d) {
    d.scrollTimer = false;
    if (drag !== d || !d.active || !d.scrollDir || !groupsHost) return;
    const current = Number(groupsHost.scrollTop) || 0;
    const next = Math.max(0, Math.min(d.scroller.max, current + d.scrollDir * SCROLL_STEP));
    if (next === current) {
      d.scrollDir = 0;
      return;
    }
    groupsHost.scrollTop = next;
    updateSlot(d);
    placeCopy(d);
    updateAutoScroll(d);
  }

  /* ------------------------------------------------------------------------
     Перетаскивание групп: движение, завершение, отмена
     ------------------------------------------------------------------------ */

  function isSamePointer(d, event) {
    return !event || event.pointerId === undefined || d.pointerId === undefined ||
      event.pointerId === d.pointerId;
  }

  function onPointerMove(event) {
    const d = drag;
    if (!d || !isSamePointer(d, event)) return;
    d.x = Number(event.clientX) || 0;
    d.y = Number(event.clientY) || 0;

    if (!d.active) {
      const dx = d.x - d.startX;
      const dy = d.y - d.startY;
      if (Math.sqrt(dx * dx + dy * dy) > MOVE_CANCEL) cancelDrag();
      return;
    }
    placeCopy(d);
    updateSlot(d);
    updateAutoScroll(d);
  }

  function onPointerUp(event) {
    const d = drag;
    if (!d || !isSamePointer(d, event)) return;
    if (!d.active) {
      cancelDrag();
      return;
    }
    finishDrag(d);
  }

  function onPointerCancel(event) {
    const d = drag;
    if (!d || !isSamePointer(d, event)) return;
    cancelDrag();
  }

  function onWindowBlur() {
    if (drag) cancelDrag();
  }

  function onDragKeyDown(event) {
    if (!drag) return;
    if (event.key !== "Escape" && event.key !== "Esc") return;
    event.preventDefault();
    event.stopPropagation();
    cancelDrag();
  }

  function onWindowResize() {
    const d = drag;
    if (!d || !d.active) return;
    measure(d);
    placeCopy(d);
    d.slot = currentSlot(d);
    updateLine(d);
    updateAutoScroll(d);
  }

  /** Колесо/автопрокрутка списка: строки уехали, копия осталась под курсором. */
  function onGroupsScroll() {
    const d = drag;
    if (!d || !d.active) return;
    placeCopy(d);
    updateSlot(d);
  }

  /** Store — единственный источник порядка; сразу после — синхронный рендер. */
  function commitMove(groupId, targetId, place) {
    if (!ctx || !ctx.store || typeof ctx.store.moveGroup !== "function") return false;
    let moved = false;
    try {
      moved = ctx.store.moveGroup(groupId, targetId, place) === true;
    } catch (error) {
      logError("pult.library: moveGroup:", error);
      return false;
    }
    // Событие groups у активного «Пульта» уже перерисовало библиотеку; здесь —
    // гарантия мгновенного итога без контроллера: кадра отката быть не может.
    renderGroups();
    return moved;
  }

  function focusGroup(groupId) {
    const main = groupMain(groupId);
    if (!main || typeof main.focus !== "function") return;
    try {
      main.focus({ preventScroll: true });
    } catch (error) {
      main.focus();
    }
  }

  /** Живая область переиспользуется: #reorder-live уже озвучивает порядок. */
  function announceGroup(groupId, position, total) {
    const region = document.getElementById("reorder-live");
    if (!region || !(position >= 0)) return;
    const message = groupName(groupId) + ": позиция " + (position + 1) + " из " + total + ".";
    region.textContent = "";
    const apply = function () { region.textContent = message; };
    if (initScope) initScope.timeout(apply, 20);
    else setTimeout(apply, 20);
  }

  function finishDrag(d) {
    const order = groupIds();
    const target = computeTarget(order, d.id, d.slot);
    // Клик, которым браузер завершит жест, не должен выбирать группу и не
    // должен доходить до командной шины (✎ внутри строки).
    suppressNextClick();
    teardownDrag(d);
    if (!target.changed || !target.targetId) return;
    if (!commitMove(d.id, target.targetId, target.place)) return;
    const next = applySlot(order, d.id, target.position);
    announceGroup(d.id, next.indexOf(d.id), next.length);
  }

  /**
   * Гасит ровно один следующий клик внутри списка: слушатель снимает событие
   * до обработчика библиотеки и до `data-command` на документе. Если клика не
   * будет (touch/pointercancel), флаг снимается таймером.
   */
  function suppressNextClick() {
    clearClickSwallow();
    if (!groupsHost) return;
    const host = groupsHost;
    const handler = function (event) {
      if (event.preventDefault) event.preventDefault();
      if (event.stopPropagation) event.stopPropagation();
      if (event.stopImmediatePropagation) event.stopImmediatePropagation();
      clearClickSwallow();
    };
    host.addEventListener("click", handler, true);
    clickSwallow = {
      node: host,
      handler: handler,
      timer: setTimeout(clearClickSwallow, CLICK_GUARD_MS),
    };
  }

  function clearClickSwallow() {
    if (!clickSwallow) return;
    clickSwallow.node.removeEventListener("click", clickSwallow.handler, true);
    clearTimeout(clickSwallow.timer);
    clickSwallow = null;
  }

  /* ------------------------------------------------------------------------
     Перетаскивание групп: клавиатура (Ctrl/⌘ + ↑/↓)
     ------------------------------------------------------------------------ */

  function onGroupKeyDown(event) {
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    if (drag) return;

    const active = document.activeElement;
    const row = active && typeof active.closest === "function"
      ? active.closest(".pult-group")
      : null;
    if (!row || !groupsHost || !groupsHost.contains(row)) return;

    const main = row.querySelector(".pult-group__main");
    const id = main ? main.getAttribute("data-pult-group") : "";
    const order = groupIds();
    const index = order.indexOf(id);
    if (index === -1) return;

    const delta = event.key === "ArrowUp" ? -1 : 1;
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= order.length) return;

    event.preventDefault();
    const place = delta < 0 ? "before" : "after";
    if (!commitMove(id, order[targetIndex], place)) return;
    const next = groupIds();
    focusGroup(id);
    announceGroup(id, next.indexOf(id), next.length);
  }

  /* ------------------------------------------------------------------------
     Перерисовка во время жеста
     ------------------------------------------------------------------------ */

  /**
   * Строки могли пересобраться по событию groups: геометрию надо обновить,
   * а если перетаскиваемой группы больше нет — жест отменяется.
   */
  function syncDragAfterRender() {
    const d = drag;
    if (!d) return;
    if (!d.active) {
      if (!d.row || d.row.parentNode !== groupsHost) cancelDrag();
      return;
    }
    if (groupIds().indexOf(d.id) === -1) {
      cancelDrag();
      return;
    }
    // Перерисовка создаёт новую строку без класса: прячем её заново до
    // замера, иначе список «воскресит» оригинал и геометрия будет со сдвигом.
    hideSourceRow(d);
    measure(d);
    d.slot = currentSlot(d);
    if (!dropLine || dropLine.parentNode !== groupsHost) showLine();
    updateLine(d);
  }

  function renderGroups() {
    if (!groupsHost) return;
    const groups = ctx.store.state.groups;

    groupsHost.textContent = "";
    if (!groups.length) {
      groupsHost.appendChild(dom.el("p", {
        class: "pult-groups__empty",
        text: "Групп нет",
      }));
      syncDragAfterRender();
      return;
    }

    const fragment = document.createDocumentFragment();
    groups.forEach(function (group) {
      fragment.appendChild(createGroupRow(group));
    });
    groupsHost.appendChild(fragment);
    if (ctx.icons) ctx.icons.apply(groupsHost);
    syncDragAfterRender();
  }

  function render() {
    if (!ctx) return;
    const state = ctx.store.state;

    // №19: при открытом контентном слое категория не подсвечена —
    // активна только кнопка панели (updateOpenPanelHighlight в index.js).
    applyCategoryActive();

    setCount("#pult-count-all", state.stations.length);
    setCount("#pult-count-favorites", state.favorites.size);
    setCount("#pult-count-recent", state.recent.length);

    // При поиске и фильтрах активная категория остаётся, но счётчик
    // «видимых» показывает фактическое число строк в таблице.
    const headingMeta = dom.$("#pult-heading-meta");
    if (headingMeta) {
      const visible = typeof ctx.store.getVisibleStations === "function"
        ? ctx.store.getVisibleStations().length
        : state.stations.length;
      headingMeta.textContent = visible === state.stations.length
        ? state.stations.length + " " + ctx.utils.pluralRu(state.stations.length, "station")
        : visible + " из " + state.stations.length + " " + ctx.utils.pluralRu(state.stations.length, "stationGen");
    }

    renderGroups();
  }

  /**
   * №19: подсветка категорий/групп обновляется при открытии и закрытии
   * контентного слоя — без пересборки списка (render) и без потери фокуса.
   */
  function refreshActive() {
    applyCategoryActive();
  }

  function onRootClick(event) {
    const categoryButton = event.target.closest
      ? event.target.closest("[data-pult-category]")
      : null;
    if (categoryButton && ctx.root.contains(categoryButton)) {
      ctx.actions.selectCategory(categoryButton.getAttribute("data-pult-category"));
      return;
    }

    const groupButton = event.target.closest
      ? event.target.closest("[data-pult-group]")
      : null;
    if (groupButton && ctx.root.contains(groupButton)) {
      ctx.actions.selectGroup(groupButton.getAttribute("data-pult-group"));
    }
  }

  function init(context) {
    if (initScope) initScope.dispose();
    ctx = context;
    groupsHost = dom.$("#pult-groups", ctx.root);
    initScope = MR.lifecycle && typeof MR.lifecycle.createScope === "function"
      ? MR.lifecycle.createScope("pult-library")
      : null;

    const listen = function (target, type, handler, options) {
      if (!target) return;
      if (initScope) initScope.on(target, type, handler, options);
      else target.addEventListener(type, handler, options);
    };

    listen(ctx.root, "click", onRootClick);
    listen(groupsHost, "pointerdown", onPointerDown);
    listen(groupsHost, "keydown", onGroupKeyDown);
    // Прокрутку на touch гасим только во время активного жеста: слушатель
    // стоит с загрузки (добавленный в pointerdown iOS не применит к текущему
    // касанию), но preventDefault зовёт лишь при drag.active.
    listen(document, "touchmove", onTouchMove, { passive: false });
    listen(document, "contextmenu", onContextMenu);

    render();
  }

  /** Постоянные слушатели: прокрутка/контекстное меню во время жеста. */
  function onTouchMove(event) {
    if (!drag || !drag.active) return;
    if (!event.cancelable) return;
    event.preventDefault();
  }

  function onContextMenu(event) {
    if (!drag || !drag.active) return;
    if (event.cancelable) event.preventDefault();
  }

  function dispose() {
    cancelDrag();
    clearClickSwallow();
    removeLine();
    removeCopy();
    if (initScope) {
      initScope.dispose();
      initScope = null;
    }
    ctx = null;
    groupsHost = null;
  }

  Pult.library = {
    init: init,
    render: render,
    refreshActive: refreshActive,
    dispose: dispose,
    // Чистые функции порядка — для юнит-тестов без DOM.
    computeSlot: computeSlot,
    computeTarget: computeTarget,
    applySlot: applySlot,
  };
})(window);
