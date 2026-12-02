/**
 * ui/reorder.js — перетаскивание станций и групп.
 *
 * Плашка «поднимается» по удержанию (≈180 мс) и превращается в объёмную
 * карточку (станция) или папку (группа), которая следует за указателем.
 * Порядок меняется только там, где это разрешено: избранное, станции внутри
 * выбранной группы и список групп. В «Все станции» порядок задаётся группами,
 * поэтому drop запрещён — карточка появляется, но порядок не меняется.
 *
 * Своих постоянных rAF-циклов модуль не создаёт: тикер живёт только во время
 * активного жеста.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const utils = MR.utils;

  const HOLD_MS = 180;          // удержание до старта перетаскивания
  const MOVE_CANCEL = 10;       // движение до удержания отменяет подготовку
  const EDGE = 48;              // зона автопрокрутки у края контейнера
  const MAX_SCROLL_STEP = 16;   // пикселей за кадр на краю зоны
  const TILT_MAX = 11;          // максимальный наклон карточки, градусы
  const REFRESH_MS = 80;        // троттлинг пересчёта геометрии

  const KINDS = {
    station: { selector: ".station-row", idAttr: "stationId" },
    group: { selector: ".group-card", idAttr: "groupId" },
  };

  /* Кнопки и поля внутри плашки должны работать как обычно. */
  const IGNORE_SELECTOR = [
    "a",
    "input",
    "select",
    "textarea",
    "[contenteditable='true']",
    ".station-row__actions",
    ".group-card__actions",
    ".group-station__remove",
    "[data-command='station:favorite']",
    "[data-command='station:edit']",
  ].join(", ");

  const REJECT_MESSAGE =
    "Порядок в «Все станции» задаётся группами — перетащите внутри группы или в «Избранных».";

  let session = null;
  let dragging = false;
  let suppressClickHandler = null;

  function isDragging() {
    return dragging;
  }

  /** Жест готовится или уже идёт: списку нельзя перерисовываться. */
  function isBusy() {
    return Boolean(session);
  }

  function reducedMotion() {
    return utils.prefersReducedMotion();
  }

  function round(value) {
    return Math.round(value * 100) / 100;
  }

  function nodeId(node, config) {
    return node && node.dataset ? node.dataset[config.idAttr] || "" : "";
  }

  function resolveId(opts, node, config) {
    if (opts.resolve) {
      const value = opts.resolve(node);
      return value && value.id ? String(value.id) : "";
    }
    return nodeId(node, config);
  }

  function isGrid(container) {
    return Boolean(container && container.classList.contains("stations-list--grid"));
  }

  /* ------------------------------------------------------------------------
     Подавление клика после завершённого перетаскивания
     ------------------------------------------------------------------------ */

  function removeClickSuppressor() {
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
    // Если клика не будет (pointercancel, touch), снимаем флаг сами.
    setTimeout(removeClickSuppressor, 500);
  }

  /* ------------------------------------------------------------------------
     Подготовка жеста
     ------------------------------------------------------------------------ */

  function prepare(container, opts, event) {
    if (session) return;
    if (event.button !== undefined && event.button !== 0) return;
    if (event.isPrimary === false) return;

    const config = KINDS[opts.kind];
    const target = event.target;
    if (!target || !target.closest) return;

    const node = target.closest(config.selector);
    if (!node || node.parentElement !== container) return;
    if (target.closest(IGNORE_SELECTOR)) return;
    if (opts.canDrag && !opts.canDrag(node)) return;

    const id = resolveId(opts, node, config);
    if (!id) return;

    session = {
      container: container,
      opts: opts,
      config: config,
      node: node,
      id: id,
      pointerId: event.pointerId,
      pointerType: event.pointerType || "mouse",
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      active: false,
      holdTimer: null,
      rafId: null,
      ghost: null,
      gap: null,
      rect: null,
      grabX: 0,
      grabY: 0,
      siblings: [],
      sourcePos: 0,
      insertIndex: null,
      targetId: null,
      place: "before",
      dropAllowed: true,
      rejectShown: false,
      tiltX: 0,
      tiltY: 0,
      wantTiltX: 0,
      wantTiltY: 0,
      scrollers: [],
      needRefresh: false,
      lastRefresh: 0,
    };

    const s = session;
    s.holdTimer = setTimeout(function () { start(s); }, HOLD_MS);

    document.addEventListener("pointermove", handlePointerMove);
    document.addEventListener("pointerup", handlePointerUp);
    document.addEventListener("pointercancel", handlePointerCancel);
    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("scroll", handleScrollLike, true);
    document.addEventListener("touchmove", handleTouchMove, { passive: false });
    global.addEventListener("blur", handleWindowBlur);
    global.addEventListener("resize", handleScrollLike);
  }

  function cancelPreparation() {
    if (!session) return;
    const s = session;
    const opts = s.opts;
    teardown(s);
    dragging = false;
    if (opts && opts.onDragEnd) opts.onDragEnd(false);
  }

  /* ------------------------------------------------------------------------
     Старт перетаскивания
     ------------------------------------------------------------------------ */

  function start(s) {
    if (!s || session !== s || s.active) return;

    // Пока шло удержание, список мог перерисоваться: плашки уже нет.
    if (!s.node || !s.node.isConnected) {
      cancelPreparation();
      return;
    }

    s.active = true;
    s.holdTimer = null;
    s.rect = s.node.getBoundingClientRect();
    if (!s.rect.width || !s.rect.height) {
      cancelPreparation();
      return;
    }
    s.dropAllowed = s.opts.allowDrop ? Boolean(s.opts.allowDrop()) : true;

    buildGhost(s);

    // Плашку убираем из потока до замеров: её место уже заняла щель.
    s.node.classList.add("is-dragging");
    document.body.classList.add("is-reordering");
    s.container.classList.add("is-reordering");
    if (!s.dropAllowed) s.container.classList.add("is-reordering--denied");
    dragging = true;

    refreshScrollers(s);
    refreshSiblings(s);
    updateTarget(s);

    if (s.opts.onDragStart) s.opts.onDragStart(s.id);

    s.wantTiltX = 0;
    s.wantTiltY = 0;
    positionGhost(s);

    s.rafId = requestAnimationFrame(function frame(now) {
      if (!s.active || session !== s) return;
      tick(s, now);
      s.rafId = requestAnimationFrame(frame);
    });
  }

  function buildGhost(s) {
    const ghost = s.node.cloneNode(true);
    ghost.classList.add("reorder-ghost", "reorder-ghost--" + s.opts.kind);
    ghost.classList.remove("is-dragging", "is-active");
    if (!s.dropAllowed) ghost.classList.add("reorder-ghost--denied");
    ghost.setAttribute("aria-hidden", "true");
    ghost.removeAttribute("id");
    Array.prototype.forEach.call(ghost.querySelectorAll("[id]"), function (child) {
      child.removeAttribute("id");
    });
    Array.prototype.forEach.call(ghost.querySelectorAll("button, a, input, select, textarea"), function (child) {
      child.setAttribute("tabindex", "-1");
    });

    ghost.style.width = round(s.rect.width) + "px";
    ghost.style.transform = "translate3d(" + round(s.rect.left) + "px," + round(s.rect.top) + "px,0)";
    document.body.appendChild(ghost);

    s.grabX = s.startX - s.rect.left;
    s.grabY = s.startY - s.rect.top;
    s.ghost = ghost;

    if (s.dropAllowed) {
      const gap = document.createElement("div");
      gap.className = "reorder-gap" + (isGrid(s.container) ? " reorder-gap--grid" : "");
      gap.setAttribute("aria-hidden", "true");
      gap.style.height = round(s.rect.height) + "px";
      if (isGrid(s.container)) gap.style.width = round(s.rect.width) + "px";
      s.gap = gap;
      // Щель сразу занимает место исходной плашки: раскладка не «прыгает».
      s.node.parentNode.insertBefore(gap, s.node);
    }
  }

  function positionGhost(s) {
    if (!s.ghost) return;
    const left = s.x - s.grabX;
    const top = s.y - s.grabY;
    let transform = "translate3d(" + round(left) + "px," + round(top) + "px,0)";
    if (!reducedMotion()) {
      transform += " perspective(780px) rotateX(" + round(s.tiltX) + "deg)" +
        " rotateY(" + round(s.tiltY) + "deg) scale(1.03)";
    }
    s.ghost.style.transform = transform;
  }

  /* ------------------------------------------------------------------------
     Геометрия списка и плейсхолдер
     ------------------------------------------------------------------------ */

  function refreshSiblings(s) {
    const children = Array.prototype.slice.call(s.container.children);
    const siblings = [];
    let beforeNode = true;
    let sourcePos = 0;

    children.forEach(function (child) {
      if (child === s.gap) return;
      if (child === s.node) {
        beforeNode = false;
        return;
      }
      const id = resolveId(s.opts, child, s.config);
      if (!id) return;
      siblings.push({ el: child, id: id, rect: child.getBoundingClientRect() });
      if (beforeNode) sourcePos += 1;
    });

    s.siblings = siblings;
    s.sourcePos = sourcePos;
  }

  function refreshScrollers(s) {
    const scrollers = [];

    function push(el, rect) {
      if (!el) return;
      if (scrollers.some(function (item) { return item.el === el; })) return;
      scrollers.push({ el: el, rect: rect });
    }

    const listRect = s.container.getBoundingClientRect();
    if (s.container.scrollHeight > s.container.clientHeight + 1) {
      push(s.container, listRect);
    }

    const extra = s.opts.scrollContainer;
    if (extra && extra !== s.container && extra.scrollHeight > extra.clientHeight + 1) {
      push(extra, extra.getBoundingClientRect());
    }

    const doc = document.scrollingElement || document.documentElement;
    if (doc && doc.scrollHeight > doc.clientHeight + 1) {
      push(doc, { top: 0, bottom: global.innerHeight, left: 0, right: global.innerWidth });
    }

    s.scrollers = scrollers;
  }

  function computeInsertIndex(s) {
    const others = s.siblings;
    if (!others.length) return 0;

    if (isGrid(s.container)) {
      let best = 0;
      let bestDist = Infinity;
      others.forEach(function (item, index) {
        const cx = item.rect.left + item.rect.width / 2;
        const cy = item.rect.top + item.rect.height / 2;
        const dx = s.x - cx;
        const dy = s.y - cy;
        const dist = dx * dx + dy * dy;
        if (dist < bestDist) {
          bestDist = dist;
          best = index;
        }
      });
      const rect = others[best].rect;
      const horizontal = Math.abs(s.x - (rect.left + rect.width / 2)) >
        Math.abs(s.y - (rect.top + rect.height / 2));
      const after = horizontal
        ? s.x > rect.left + rect.width / 2
        : s.y > rect.top + rect.height / 2;
      return best + (after ? 1 : 0);
    }

    for (let index = 0; index < others.length; index += 1) {
      const rect = others[index].rect;
      if (s.y < rect.top + rect.height / 2) return index;
    }
    return others.length;
  }

  function updateTarget(s) {
    if (!s.active) return;
    if (!s.dropAllowed) {
      s.insertIndex = null;
      return;
    }

    const index = computeInsertIndex(s);
    if (index !== s.insertIndex) {
      s.insertIndex = index;
      placeGap(s, index);
      // После переноса щели соседи сдвинулись — обновляем кэш.
      refreshSiblings(s);
    }

    if (!s.siblings.length) {
      s.targetId = null;
      s.place = "after";
      return;
    }
    if (index >= s.siblings.length) {
      s.targetId = s.siblings[s.siblings.length - 1].id;
      s.place = "after";
    } else {
      s.targetId = s.siblings[index].id;
      s.place = "before";
    }
  }

  function placeGap(s, index) {
    const gap = s.gap;
    if (!gap) return;
    const reference = s.siblings[index] ? s.siblings[index].el : null;
    if (gap.nextSibling !== reference) {
      s.container.insertBefore(gap, reference);
    }
  }

  /* ------------------------------------------------------------------------
     Тикер активного жеста: наклон, автопрокрутка, пересчёт геометрии
     ------------------------------------------------------------------------ */

  function tick(s, now) {
    if (!reducedMotion()) {
      s.tiltX += (s.wantTiltX - s.tiltX) * 0.18;
      s.tiltY += (s.wantTiltY - s.tiltY) * 0.18;
      positionGhost(s);
    }

    autoScroll(s);

    if (s.needRefresh && now - s.lastRefresh > REFRESH_MS) {
      s.needRefresh = false;
      s.lastRefresh = now;
      refreshScrollers(s);
      refreshSiblings(s);
      updateTarget(s);
    }
  }

  function scrollStep(distance) {
    const ratio = Math.min(1, Math.max(0, distance / EDGE));
    return Math.ceil(MAX_SCROLL_STEP * ratio);
  }

  function autoScroll(s) {
    const scrollers = s.scrollers || [];
    scrollers.forEach(function (item) {
      const rect = item.rect;
      if (!rect) return;
      if (s.x < rect.left - EDGE || s.x > rect.right + EDGE) return;

      let step = 0;
      if (s.y < rect.top + EDGE) step = -scrollStep(rect.top + EDGE - s.y);
      else if (s.y > rect.bottom - EDGE) step = scrollStep(s.y - (rect.bottom - EDGE));
      if (!step) return;

      const max = item.el.scrollHeight - item.el.clientHeight;
      if (max <= 0) return;
      const before = item.el.scrollTop;
      item.el.scrollTop = utils.clamp(before + step, 0, max);
      if (item.el.scrollTop !== before) s.needRefresh = true;
    });
  }

  /* ------------------------------------------------------------------------
     Движение и завершение
     ------------------------------------------------------------------------ */

  function handleTouchMove(event) {
    const s = session;
    if (!s || !s.active) return;
    // До старта перетаскивания скролл страницы не блокируем.
    if (event.cancelable) event.preventDefault();
  }

  function handlePointerMove(event) {
    const s = session;
    if (!s || event.pointerId !== s.pointerId) return;

    s.lastX = s.x;
    s.lastY = s.y;
    s.x = event.clientX;
    s.y = event.clientY;

    if (!s.active) {
      const dx = s.x - s.startX;
      const dy = s.y - s.startY;
      if (Math.sqrt(dx * dx + dy * dy) > MOVE_CANCEL) cancelPreparation();
      return;
    }

    const vx = s.x - s.lastX;
    const vy = s.y - s.lastY;
    if (!reducedMotion()) {
      s.wantTiltY = utils.clamp(vx * 0.55, -TILT_MAX, TILT_MAX);
      s.wantTiltX = utils.clamp(-vy * 0.55, -TILT_MAX, TILT_MAX);
    }

    positionGhost(s);
    updateTarget(s);
  }

  function handlePointerUp(event) {
    const s = session;
    if (!s) return;
    if (event && event.pointerId !== undefined && event.pointerId !== s.pointerId) return;
    if (!s.active) {
      cancelPreparation();
      return;
    }
    finish(s, true);
  }

  function handlePointerCancel() {
    const s = session;
    if (!s) return;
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

  function handleKeyDown(event) {
    if (event.key !== "Escape" && event.key !== "Esc") return;
    if (!session || !session.active) return;
    event.preventDefault();
    event.stopPropagation();
    finish(session, false);
  }

  function handleScrollLike() {
    if (!session || !session.active) return;
    session.needRefresh = true;
  }

  /** Завершает жест: teardown визуала, затем drop или отказ. */
  function finish(s, commit) {
    const opts = s.opts;
    const allowed = s.dropAllowed;
    const sourceId = s.id;
    const targetId = s.targetId;
    const place = s.place;
    const changedPosition = s.insertIndex !== null && s.insertIndex !== s.sourcePos;
    let changed = false;

    suppressNextClick();
    teardown(s);

    if (commit) {
      if (!allowed) {
        if (opts.onReject && !s.rejectShown) {
          s.rejectShown = true;
          opts.onReject(REJECT_MESSAGE);
        }
      } else if (changedPosition && opts.onDrop) {
        try {
          changed = opts.onDrop(sourceId, targetId, place) !== false;
        } catch (error) {
          console.error("[MultiRadio] Ошибка перестановки:", error);
        }
      }
    }

    dragging = false;
    if (opts.onDragEnd) opts.onDragEnd(changed);
  }

  function teardown(s) {
    if (!s) return;
    if (s.holdTimer) {
      clearTimeout(s.holdTimer);
      s.holdTimer = null;
    }
    if (s.rafId) {
      cancelAnimationFrame(s.rafId);
      s.rafId = null;
    }

    document.removeEventListener("pointermove", handlePointerMove);
    document.removeEventListener("pointerup", handlePointerUp);
    document.removeEventListener("pointercancel", handlePointerCancel);
    document.removeEventListener("keydown", handleKeyDown, true);
    document.removeEventListener("scroll", handleScrollLike, true);
    document.removeEventListener("touchmove", handleTouchMove, { passive: false });
    global.removeEventListener("blur", handleWindowBlur);
    global.removeEventListener("resize", handleScrollLike);

    if (s.ghost && s.ghost.parentNode) s.ghost.parentNode.removeChild(s.ghost);
    if (s.gap && s.gap.parentNode) s.gap.parentNode.removeChild(s.gap);

    if (s.node) s.node.classList.remove("is-dragging");
    if (s.container) {
      s.container.classList.remove("is-reordering");
      s.container.classList.remove("is-reordering--denied");
    }
    document.body.classList.remove("is-reordering");

    s.active = false;
    s.ghost = null;
    s.gap = null;
    if (session === s) session = null;
  }

  /* ------------------------------------------------------------------------
     Клавиатура: Ctrl+↑/↓ двигает элемент на одну позицию
     ------------------------------------------------------------------------ */

  function keyboardMove(container, opts, event) {
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    if (dragging) return;

    const config = KINDS[opts.kind];
    const active = document.activeElement;
    if (!active || !active.closest) return;
    const node = active.closest(config.selector);
    if (!node || node.parentElement !== container) return;

    const id = resolveId(opts, node, config);
    if (!id) return;

    if (opts.allowDrop && !opts.allowDrop()) {
      event.preventDefault();
      MR.toast.info(REJECT_MESSAGE, { timeout: 4200 });
      return;
    }

    const children = Array.prototype.filter.call(container.children, function (child) {
      return Boolean(resolveId(opts, child, config));
    });
    const index = children.indexOf(node);
    const delta = event.key === "ArrowUp" ? -1 : 1;
    const nextIndex = index + delta;
    if (index === -1 || nextIndex < 0 || nextIndex >= children.length) return;

    event.preventDefault();
    const targetId = resolveId(opts, children[nextIndex], config);
    const ok = opts.onDrop ? opts.onDrop(id, targetId, delta < 0 ? "before" : "after") !== false : false;
    if (ok) {
      MR.toast.info(delta < 0 ? "Перемещено выше." : "Перемещено ниже.", { timeout: 1600 });
    }
  }

  /* ------------------------------------------------------------------------
     Публичный API
     ------------------------------------------------------------------------ */

  /**
   * Включает перетаскивание для контейнера со списком.
   * @param {HTMLElement} container
   * @param {{
   *   kind?: 'station'|'group',
   *   canDrag?: (node: HTMLElement) => boolean,
   *   allowDrop?: () => boolean,
   *   resolve?: (node: HTMLElement) => ({id: string}|null),
   *   onDrop?: (sourceId: string, targetId: string|null, place: 'before'|'after') => boolean|void,
   *   onReject?: (message: string) => void,
   *   onDragStart?: (id: string) => void,
   *   onDragEnd?: (changed: boolean) => void,
   *   scrollContainer?: HTMLElement|null
   * }} options
   * @returns {() => void} функция отключения
   */
  function attach(container, options) {
    if (!container || container.__mrReorder) return function () {};

    const opts = Object.assign({
      kind: "station",
      canDrag: null,
      allowDrop: null,
      resolve: null,
      onDrop: null,
      onReject: null,
      onDragStart: null,
      onDragEnd: null,
      scrollContainer: null,
    }, options || {});
    if (!KINDS[opts.kind]) opts.kind = "station";
    container.__mrReorder = opts;

    function onPointerDown(event) {
      prepare(container, opts, event);
    }

    function onKeyDown(event) {
      keyboardMove(container, opts, event);
    }

    container.addEventListener("pointerdown", onPointerDown);
    container.addEventListener("keydown", onKeyDown);

    return function detach() {
      container.removeEventListener("pointerdown", onPointerDown);
      container.removeEventListener("keydown", onKeyDown);
      delete container.__mrReorder;
    };
  }

  MR.reorder = {
    attach: attach,
    isDragging: isDragging,
    isBusy: isBusy,
    cancel: function () {
      if (session) finish(session, false);
    },
  };
})(window);
