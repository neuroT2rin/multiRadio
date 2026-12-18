/**
 * ui/reorder.js — перетаскивание станций и групп.
 *
 * Плашка «поднимается» по удержанию (≈180 мс) и превращается в компактную
 * 3D-карточку (станция) или «папку» (группа), которая летит за указателем.
 * Точка захвата — жёсткая: призрак позиционируется так, чтобы под указателем
 * осталась именно та точка плашки, за которую взялись (пропорционально
 * масштабируется на меньший размер карточки), и трансформация наклона/масштаба
 * идёт вокруг этой точки (transform-origin), поэтому карточка не «догоняет»
 * курсор и не отрывается от него даже на быстром движении.
 *
 * Пружина осталась только у наклона (TILT_OMEGA): при быстром движении карточка
 * доворачивается, при остановке — по инерции возвращается в нейтраль.
 *
 * Порядок меняется только там, где это разрешено: избранное, станции внутри
 * выбранной группы и список групп. В «Все станции» порядок задаётся группами,
 * поэтому drop в порядке запрещён — карточка появляется, но порядок не меняется.
 * Станцию при этом можно бросить на карточку группы (allowGroupDrop/onGroupDrop).
 *
 * Цель перестановки — слот исходной раскладки под указателем. Базовая
 * геометрия слотов снимается один раз (и на scroll/resize), когда щель
 * временно стоит в исходном слоте; она не зависит от текущего положения
 * щели. Поэтому соседние карточки не «прыгают» туда-обратно: щель двигается
 * только при смене слота, а у границы есть гистерезис (HYSTERESIS). Store
 * обновляется до снятия щели, а список дорисовывается в том же задании —
 * после отпускания карточка сразу встаёт на новое место без кадра отката.
 *
 * Своих постоянных rAF-циклов модуль не создаёт: тикер живёт только во время
 * активного жеста. В кадре нет ни одного чтения layout — геометрия соседей,
 * групп и контейнеров кэшируется и пересчитывается по scroll/resize вне кадра.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const utils = MR.utils;

  /* --- Жест ------------------------------------------------------------- */
  const HOLD_MS = 180;          // удержание до старта перетаскивания
  const MOVE_CANCEL = 10;       // движение до удержания отменяет подготовку
  const EDGE = 48;              // зона автопрокрутки у края контейнера
  const MAX_SCROLL_STEP = 16;   // пикселей за кадр на краю зоны
  const GEOMETRY_MS = 80;       // троттлинг пересчёта геометрии
  const HYSTERESIS = 10;        // px: запас внутри текущего слота до смены цели
  const GHOST_MARGIN = 8;       // отступ призрака от края вьюпорта
  const ANCHOR_INSET = 10;      // кламп точки захвата внутри призрака
  const TILE_SCALE = 0.85;      // призрак в плитке — 85% плитки

  /* --- Физика ----------------------------------------------------------- */
  const TILT_OMEGA = 18;        // ω угловой пружины, с⁻¹: быстрый отклик
  const TILT_ZETA = 0.75;       // ζ: живой доворот без длинной «резинки»
  const VELOCITY_TAU = 0.25;    // с, затухание скорости/инерции
  const TILT_GAIN = 28;         // градусы на px/мс (rotateX/rotateY)
  const TILT_MAX = 40;          // кламп наклона карточки станции, градусы
  const TILT_MAX_GROUP = 32;    // кламп наклона «папки», градусы
  const TILT_Z_GAIN = 10;       // градусы на px/мс (rotateZ — поворот сторон)
  const TILT_Z_MAX = 12;        // кламп поворота вокруг Z, градусы
  const TILT_Z_MAX_GROUP = 10;  // то же для «папки»
  // Инверсия наклона по горизонтали (право ↔ лево): знак вклада X-скорости
  // в rotateY/rotateZ. +1 — зеркальный наклон (движение вправо доворачивает
  // карточку как раньше доворачивало влево), −1 — прежнее направление.
  const TILT_X_SIGN = 1;
  const LIFT_MS = 120;          // подъём 0.94 → 1.0, мс
  const LIFT_FROM = 0.94;
  const PHYS_STEP = 1 / 120;    // подшаг интегратора, с
  const PHYS_MAX_STEPS = 8;
  const EXIT_MS = 150;          // анимация исчезновения призрака, мс

  const GROUP_TARGET_SELECTOR = ".group-card[data-group-id]";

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

  function roundScale(value) {
    return Math.round(value * 1000) / 1000;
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

  function notify(message, level) {
    const toast = MR.toast;
    if (!toast || !message) return;
    if (level === "success" && toast.success) {
      toast.success(message, { timeout: 2600 });
      return;
    }
    if (toast.info) toast.info(message, { timeout: 2600 });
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

    // Точка захвата внутри исходной плашки: локальные координаты и нормированные.
    const rect = node.getBoundingClientRect();
    const srcW = rect.width || 1;
    const srcH = rect.height || 1;
    const localX = utils.clamp(event.clientX - rect.left, 0, srcW);
    const localY = utils.clamp(event.clientY - rect.top, 0, srcH);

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
      lastMoveTime: event.timeStamp || 0,
      grabLocalX: localX,
      grabLocalY: localY,
      grabNx: localX / srcW,
      grabNy: localY / srcH,
      srcW: srcW,
      srcH: srcH,
      active: false,
      holdTimer: null,
      geometryTimer: null,
      rafId: null,
      lastFrame: 0,
      ghost: null,
      ghostFloat: null,
      ghostTarget: null,
      ghostW: 0,
      ghostH: 0,
      anchorX: 0,
      anchorY: 0,
      gap: null,
      rect: null,
      siblings: [],
      baseSlots: [],
      sourcePos: 0,
      insertIndex: null,
      targetId: null,
      place: "before",
      dropAllowed: true,
      scrollers: [],
      groupTargets: [],
      overGroupId: "",
      overGroupNode: null,
      overGroupAllowed: false,
      overGroupCurrent: false,
      // Пружины: наклон и скорость указателя. Позиция жёсткая — без пружины.
      px: event.clientX,
      py: event.clientY,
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
      tiltMax: opts.kind === "group" ? TILT_MAX_GROUP : TILT_MAX,
      tiltZMax: opts.kind === "group" ? TILT_Z_MAX_GROUP : TILT_Z_MAX,
      // Флаг снимается один раз на жест: matchMedia в кадре не дёргаем.
      reduced: reducedMotion(),
    };

    const s = session;
    s.holdTimer = setTimeout(function () { start(s); }, HOLD_MS);

    document.addEventListener("pointermove", handlePointerMove);
    document.addEventListener("pointerup", handlePointerUp);
    document.addEventListener("pointercancel", handlePointerCancel);
    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("scroll", handleScrollLike, true);
    global.addEventListener("blur", handleWindowBlur);
    global.addEventListener("resize", handleScrollLike);
  }

  function cancelPreparation() {
    if (!session) return;
    const s = session;
    const opts = s.opts;
    teardown(s);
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

    const rect = s.node.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      cancelPreparation();
      return;
    }
    s.rect = rect;
    s.dropAllowed = s.opts.allowDrop ? Boolean(s.opts.allowDrop()) : true;

    buildGhost(s);

    // Плашку убираем из потока: её место уже заняла щель.
    s.node.classList.add("is-dragging");
    document.body.classList.add("is-reordering");
    s.container.classList.add("is-reordering");
    if (!s.dropAllowed) s.container.classList.add("is-reordering--denied");
    dragging = true;

    s.lastMoveTime = 0;
    refreshGeometry(s);

    if (s.opts.onDragStart) s.opts.onDragStart(s.id);

    // Старт «из-под пальца»: позиция сразу в цели, масштаб 0.94 → 1.0.
    s.scaleT = 0;
    s.scale = s.reduced ? 1 : LIFT_FROM;
    updateTargetPoint(s);
    s.px = s.targetX;
    s.py = s.targetY;
    paint(s);

    s.lastFrame = 0;
    s.rafId = requestAnimationFrame(onFrame);
  }

  /* ------------------------------------------------------------------------
     Призрак: компактная карточка станции или «папка» группы
     ------------------------------------------------------------------------ */

  function ghostEmoji(text) {
    const node = document.createElement("span");
    node.className = "reorder-ghost__emoji";
    node.setAttribute("aria-hidden", "true");
    node.textContent = text;
    return node;
  }

  function ghostName(text) {
    const node = document.createElement("span");
    node.className = "reorder-ghost__name";
    node.textContent = text;
    return node;
  }

  function ghostMetaRow() {
    const node = document.createElement("span");
    node.className = "reorder-ghost__meta";
    return node;
  }

  function ghostMetaText(text) {
    const node = document.createElement("span");
    node.className = "reorder-ghost__meta-text";
    node.textContent = text;
    return node;
  }

  function ghostChip(text, extraClass) {
    const node = document.createElement("span");
    node.className = "reorder-ghost__chip" + (extraClass ? " " + extraClass : "");
    node.textContent = text;
    return node;
  }

  /**
   * Тело карточки станции: строка 1 — имя + чип битрейта,
   * строка 2 — health-dot + «жанр · группа».
   */
  function stationGhostBody(s, data) {
    const body = document.createElement("span");
    body.className = "reorder-ghost__body";

    const head = document.createElement("span");
    head.className = "reorder-ghost__head";
    head.appendChild(ghostName(data.name));
    head.appendChild(ghostChip(data.chip, ""));
    body.appendChild(head);

    const meta = ghostMetaRow();
    const dot = document.createElement("span");
    dot.className = "reorder-ghost__dot health-dot";
    dot.setAttribute("data-health", data.health);
    dot.setAttribute("aria-hidden", "true");
    meta.appendChild(dot);
    meta.appendChild(ghostMetaText(data.meta));
    body.appendChild(meta);

    // Вторая строка на время «над группой»: заменяет мету, высота не меняется.
    const target = document.createElement("span");
    target.className = "reorder-ghost__target";
    target.setAttribute("aria-hidden", "true");
    body.appendChild(target);
    s.ghostTarget = target;

    return body;
  }

  /** Тело «папки»: имя и пилюля со счётчиком станций. */
  function groupGhostBody(data) {
    const body = document.createElement("span");
    body.className = "reorder-ghost__body";
    body.appendChild(ghostName(data.name));

    const meta = ghostMetaRow();
    meta.appendChild(ghostChip(data.meta, "reorder-ghost__chip--group"));
    body.appendChild(meta);
    return body;
  }

  function textFrom(node, selector) {
    const found = node && node.querySelector ? node.querySelector(selector) : null;
    return found ? String(found.textContent || "").trim() : "";
  }

  function stationHealthState(stationId) {
    const store = MR.store;
    if (!store || !store.getHealth) return "unknown";

    const health = store.getHealth(stationId);
    if (!health) {
      const progress = store.state && store.state.healthProgress;
      return progress && progress.running ? "checking" : "unknown";
    }

    const probes = Array.isArray(health.sources) ? health.sources : [];
    if (!probes.length) return "unknown";

    const station = store.findStation ? store.findStation(stationId) : null;
    const order = station && store.getPlaybackOrder ? store.getPlaybackOrder(station) : [];
    const best = probes[order[0]];
    if (best && best.ok) return "online";

    const fallbackOk = order.some(function (index) {
      return probes[index] && probes[index].ok;
    });
    return fallbackOk ? "fallback" : "offline";
  }

  function stationGhostData(s) {
    const store = MR.store;
    const station = store && store.findStation ? store.findStation(s.id) : null;

    if (station) {
      const bitrate = store.getStationBitrate ? store.getStationBitrate(station) : 0;
      const group = store.getGroupOfStation ? store.getGroupOfStation(station.id) : null;
      const genre = station.genre || "Жанр не указан";
      return {
        emoji: station.emoji || "📻",
        name: station.name,
        meta: group ? genre + " · " + group.name : genre,
        health: stationHealthState(station.id),
        chip: utils.formatBitrate(bitrate),
      };
    }

    // Запасной вариант: данных стора нет — берём подписи из самой плашки.
    return {
      emoji: textFrom(s.node, ".station-row__emoji") || "📻",
      name: textFrom(s.node, ".station-row__name") || "Станция",
      meta: textFrom(s.node, ".station-row__meta") || "",
      health: "unknown",
      chip: "— kbps",
    };
  }

  function groupGhostData(s) {
    const store = MR.store;
    const group = store && store.getGroup ? store.getGroup(s.id) : null;

    if (group) {
      const count = group.stationIds.length;
      return {
        emoji: "📁",
        name: group.name,
        meta: count + " " + utils.pluralRu(count, "station"),
      };
    }

    return {
      emoji: "📁",
      name: textFrom(s.node, ".group-card__name") || "Группа",
      meta: textFrom(s.node, ".group-card__count"),
    };
  }

  function buildGhost(s) {
    const wrapper = document.createElement("div");
    wrapper.className = "reorder-ghost reorder-ghost--" + s.opts.kind;
    if (isGrid(s.container)) wrapper.classList.add("reorder-ghost--tile");
    if (!s.dropAllowed) wrapper.classList.add("reorder-ghost--denied");
    wrapper.setAttribute("aria-hidden", "true");
    // До первого paint карточка не должна мигнуть в левом верхнем углу.
    wrapper.style.transform = "translate3d(-9999px,-9999px,0)";

    // Тень-подложка живёт в обёртке и не вращается вместе с карточкой.
    const shadow = document.createElement("span");
    shadow.className = "reorder-ghost__shadow";
    shadow.setAttribute("aria-hidden", "true");

    const float = document.createElement("div");
    float.className = "reorder-ghost__float";

    const card = document.createElement("div");
    card.className = "reorder-ghost__card";

    if (s.opts.kind === "group") {
      const data = groupGhostData(s);
      card.appendChild(ghostEmoji(data.emoji));
      card.appendChild(groupGhostBody(data));
    } else {
      const data = stationGhostData(s);
      card.appendChild(ghostEmoji(data.emoji));
      card.appendChild(stationGhostBody(s, data));
    }

    float.appendChild(card);
    wrapper.appendChild(shadow);
    wrapper.appendChild(float);
    document.body.appendChild(wrapper);

    // В плиточном виде призрак — 85% плитки, а не вся плитка.
    if (isGrid(s.container)) {
      const width = Math.max(120, Math.round(s.rect.width * TILE_SCALE));
      const height = Math.max(84, Math.round(s.rect.height * TILE_SCALE));
      wrapper.style.width = width + "px";
      wrapper.style.height = height + "px";
    }

    s.ghost = wrapper;
    s.ghostFloat = float;
    s.ghostW = wrapper.offsetWidth;
    s.ghostH = wrapper.offsetHeight;

    // Точка захвата пропорционально переносится на меньший призрак.
    const insetX = Math.min(ANCHOR_INSET, Math.max(0, s.ghostW / 2 - 1));
    const insetY = Math.min(ANCHOR_INSET, Math.max(0, s.ghostH / 2 - 1));
    s.anchorX = utils.clamp(s.grabNx * s.ghostW, insetX, s.ghostW - insetX);
    s.anchorY = utils.clamp(s.grabNy * s.ghostH, insetY, s.ghostH - insetY);

    // Наклон и масштаб крутятся вокруг точки захвата: даже при повороте она
    // остаётся ровно под курсором (иначе край карточки уезжает на несколько px).
    if (s.ghostFloat) {
      s.ghostFloat.style.transformOrigin = round(s.anchorX) + "px " + round(s.anchorY) + "px";
    }

    if (s.dropAllowed) {
      const gap = document.createElement("div");
      gap.className = "reorder-gap" + (isGrid(s.container) ? " reorder-gap--grid" : "");
      gap.setAttribute("aria-hidden", "true");
      gap.style.height = round(s.rect.height) + "px";
      if (isGrid(s.container)) gap.style.width = round(s.rect.width) + "px";
      s.gap = gap;
      // Щель сразу занимает место исходной плашки: раскладка не «прыгает».
      if (s.node.parentNode) s.node.parentNode.insertBefore(gap, s.node);
    }
  }

  /* ------------------------------------------------------------------------
     Позиционирование и отрисовка
     ------------------------------------------------------------------------ */

  /** Целевая точка призрака = указатель − точка захвата (с клампом во вьюпорт). */
  function updateTargetPoint(s) {
    const maxX = Math.max(GHOST_MARGIN, global.innerWidth - s.ghostW - GHOST_MARGIN);
    const maxY = Math.max(GHOST_MARGIN, global.innerHeight - s.ghostH - GHOST_MARGIN);
    s.targetX = utils.clamp(s.x - s.anchorX, GHOST_MARGIN, maxX);
    s.targetY = utils.clamp(s.y - s.anchorY, GHOST_MARGIN, maxY);
  }

  function paint(s) {
    if (!s.ghost) return;
    s.ghost.style.transform =
      "translate3d(" + round(s.px) + "px," + round(s.py) + "px,0)";
    if (!s.ghostFloat) return;
    const tiltX = s.reduced ? 0 : s.tiltX;
    const tiltY = s.reduced ? 0 : s.tiltY;
    const tiltZ = s.reduced ? 0 : s.tiltZ;
    s.ghostFloat.style.transform =
      "translateZ(0) rotateZ(" + round(tiltZ) + "deg)" +
      " rotateX(" + round(tiltX) + "deg) rotateY(" + round(tiltY) + "deg)" +
      " scale(" + roundScale(s.scale) + ")";
  }

  /**
   * Тикер живёт только на время жеста.
   * Читает layout только косвенно (scrollTop при автопрокрутке), пишет transform.
   */
  function onFrame(now) {
    const s = session;
    if (!s || !s.active) return;

    if (!s.lastFrame) s.lastFrame = now - 16;
    let dt = (now - s.lastFrame) / 1000;
    s.lastFrame = now;
    if (!(dt > 0)) dt = 1 / 60;
    if (dt > 0.05) dt = 0.05;

    tick(s, dt);

    if (s.active && session === s) s.rafId = requestAnimationFrame(onFrame);
  }

  function tick(s, dt) {
    if (s.reduced) {
      // Без наклона и лага: позиция сразу по цели, масштаб 1.
      updateTargetPoint(s);
      s.px = s.targetX;
      s.py = s.targetY;
      s.tiltX = 0;
      s.tiltY = 0;
      s.tiltZ = 0;
      s.scale = 1;
    } else {
      // Скорость указателя затухает — наклон сам возвращается к нулю,
      // когда рука останавливается.
      const decay = Math.exp(-dt / VELOCITY_TAU);
      s.velX *= decay;
      s.velY *= decay;

      s.wantTiltX = utils.clamp(-s.velY * TILT_GAIN, -s.tiltMax, s.tiltMax);
      s.wantTiltY = utils.clamp(TILT_X_SIGN * s.velX * TILT_GAIN, -s.tiltMax, s.tiltMax);
      // Поворот вокруг Z: «стороны карточки разворачиваются» на скорости.
      s.wantTiltZ = utils.clamp(TILT_X_SIGN * s.velX * TILT_Z_GAIN, -s.tiltZMax, s.tiltZMax);

      updateTargetPoint(s);

      // Позиция — жёстко по точке захвата: никакого позиционного лага,
      // иначе курсор «отрывается» от места нажатия на быстром движении.
      s.px = s.targetX;
      s.py = s.targetY;

      let steps = Math.ceil(dt / PHYS_STEP);
      if (steps < 1) steps = 1;
      if (steps > PHYS_MAX_STEPS) steps = PHYS_MAX_STEPS;
      const h = dt / steps;

      const kTilt = TILT_OMEGA * TILT_OMEGA;
      const cTilt = 2 * TILT_ZETA * TILT_OMEGA;

      for (let i = 0; i < steps; i += 1) {
        s.tiltVX += (kTilt * (s.wantTiltX - s.tiltX) - cTilt * s.tiltVX) * h;
        s.tiltX += s.tiltVX * h;
        s.tiltVY += (kTilt * (s.wantTiltY - s.tiltY) - cTilt * s.tiltVY) * h;
        s.tiltY += s.tiltVY * h;
        s.tiltVZ += (kTilt * (s.wantTiltZ - s.tiltZ) - cTilt * s.tiltVZ) * h;
        s.tiltZ += s.tiltVZ * h;
      }

      // Жёсткий кламп угла: наклон не выходит за ±tiltMax даже на овершуте.
      s.tiltX = utils.clamp(s.tiltX, -s.tiltMax, s.tiltMax);
      s.tiltY = utils.clamp(s.tiltY, -s.tiltMax, s.tiltMax);
      s.tiltZ = utils.clamp(s.tiltZ, -s.tiltZMax, s.tiltZMax);

      if (s.scaleT < 1) {
        s.scaleT = Math.min(1, s.scaleT + dt / (LIFT_MS / 1000));
        const t = s.scaleT;
        const eased = 1 - (1 - t) * (1 - t) * (1 - t);
        s.scale = LIFT_FROM + (1 - LIFT_FROM) * eased;
      }
    }

    paint(s);
    autoScroll(s);
    updateGroupHover(s);
  }

  /* ------------------------------------------------------------------------
     Геометрия: соседи, скроллеры, карточки групп
     ------------------------------------------------------------------------ */

  /**
   * Пересчёт всей геометрии. Вызывается только вне кадра (старт, scroll/resize,
   * таймер троттлинга), поэтому layout здесь читать можно.
   */
  function refreshGeometry(s) {
    if (!s || !s.active) return;
    if (s.geometryTimer) {
      clearTimeout(s.geometryTimer);
      s.geometryTimer = null;
    }
    refreshScrollers(s);
    refreshSiblings(s);
    refreshGroupTargets(s);
    updateTarget(s);
    updateGroupHover(s);
  }

  function scheduleGeometry(s) {
    if (!s || !s.active || s.geometryTimer) return;
    s.geometryTimer = setTimeout(function () {
      s.geometryTimer = null;
      refreshGeometry(s);
    }, GEOMETRY_MS);
  }

  /**
   * Базовая геометрия слотов: исходный порядок, когда щель временно стоит
   * на месте исходной плашки. Сумма высот при этом не меняется, поэтому
   * раскладка совпадает с раскладкой до начала жеста. Rect'ы не зависят от
   * того, куда передвинута щель, — цель перестановки считается по ним и не
   * может «дёргаться» от собственного перемещения щели.
   */
  function refreshSiblings(s) {
    const children = s.container.children;
    const gap = s.gap;
    const siblings = s.siblings || (s.siblings = []);
    const slots = s.baseSlots || (s.baseSlots = []);
    siblings.length = 0;
    slots.length = 0;

    // Временно возвращаем щель в исходный слот и меряем исходную раскладку.
    if (gap && gap.parentNode === s.container && gap.nextSibling !== s.node) {
      s.container.insertBefore(gap, s.node);
    }

    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child === s.node) continue;
      if (child === gap) {
        slots.push({ id: s.id, el: null, rect: gap.getBoundingClientRect() });
        continue;
      }
      const id = resolveId(s.opts, child, s.config);
      if (!id) continue;
      const rect = child.getBoundingClientRect();
      slots.push({ id: id, el: child, rect: rect });
      siblings.push({ el: child, id: id, rect: rect });
    }

    let sourcePos = 0;
    for (let i = 0; i < slots.length; i += 1) {
      if (slots[i].id === s.id) {
        sourcePos = i;
        break;
      }
    }
    s.sourcePos = sourcePos;

    // Возвращаем щель на текущую цель в том же JS-задании, без кадра.
    if (gap && s.insertIndex !== null) placeGap(s, s.insertIndex);
  }

  function refreshScrollers(s) {
    const scrollers = s.scrollers || (s.scrollers = []);
    scrollers.length = 0;

    function push(el, rect) {
      if (!el) return;
      for (let i = 0; i < scrollers.length; i += 1) {
        if (scrollers[i].el === el) return;
      }
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 0) return;
      scrollers.push({ el: el, rect: rect, max: max });
    }

    push(s.container, s.container.getBoundingClientRect());

    const extra = s.opts.scrollContainer;
    if (extra && extra !== s.container) {
      push(extra, extra.getBoundingClientRect());
    }

    const doc = document.scrollingElement || document.documentElement;
    if (doc && doc.scrollHeight > doc.clientHeight + 1) {
      push(doc, { top: 0, bottom: global.innerHeight, left: 0, right: global.innerWidth });
    }
  }

  /** Кэш карточек групп: они могут быть в другом контейнере (сайдбар). */
  function refreshGroupTargets(s) {
    const targets = s.groupTargets || (s.groupTargets = []);
    targets.length = 0;
    if (s.opts.kind !== "station" || typeof s.opts.allowGroupDrop !== "function") return;

    const nodes = document.querySelectorAll(GROUP_TARGET_SELECTOR);
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      if (!el.isConnected || el === s.node) continue;
      const id = el.getAttribute("data-group-id");
      if (!id) continue;
      const nameNode = el.querySelector(".group-card__name");
      targets.push({
        el: el,
        id: id,
        name: nameNode ? String(nameNode.textContent || "").trim() : id,
        rect: el.getBoundingClientRect(),
      });
    }
  }

  function pointInExpandedSlot(rect, x, y, margin, grid) {
    if (!rect) return false;
    const inY = y >= rect.top - margin && y <= rect.bottom + margin;
    if (!grid) return inY;
    return inY && x >= rect.left - margin && x <= rect.right + margin;
  }

  function pointToRectDistance(rect, x, y) {
    const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
    const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
    return dx * dx + dy * dy;
  }

  /**
   * Цель — слот исходной раскладки под указателем (0..slots.length-1):
   * карточка встанет ровно на место, куда указывает курсор, а остальные
   * сдвинутся на одну позицию. Базовая геометрия не зависит от положения
   * щели, поэтому цель не осциллирует. Пока указатель внутри текущего слота
   * с запасом HYSTERESIS, цель не меняется: дрожание на границе не
   * переставляет соседей туда-обратно.
   */
  function computeInsertIndex(s) {
    const slots = s.baseSlots;
    if (!slots || !slots.length) return 0;

    const grid = isGrid(s.container);
    const last = slots.length - 1;
    const current = s.insertIndex === null
      ? s.sourcePos
      : utils.clamp(s.insertIndex, 0, last);

    if (slots[current] &&
        pointInExpandedSlot(slots[current].rect, s.x, s.y, HYSTERESIS, grid)) {
      return current;
    }

    let best = current;
    let bestEdge = Infinity;
    let bestCenter = Infinity;
    for (let i = 0; i < slots.length; i += 1) {
      const rect = slots[i].rect;
      if (!rect || !rect.width || !rect.height) continue;
      const edge = pointToRectDistance(rect, s.x, s.y);
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const center = (s.x - cx) * (s.x - cx) + (s.y - cy) * (s.y - cy);
      if (edge < bestEdge || (edge === bestEdge && center < bestCenter)) {
        bestEdge = edge;
        bestCenter = center;
        best = i;
      }
    }
    return best;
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
      // Базовая геометрия слотов не зависит от положения щели,
      // поэтому пересчёт по таймеру здесь не нужен.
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
     Автопрокрутка
     ------------------------------------------------------------------------ */

  function scrollStep(distance) {
    const ratio = Math.min(1, Math.max(0, distance / EDGE));
    return Math.ceil(MAX_SCROLL_STEP * ratio);
  }

  function autoScroll(s) {
    const scrollers = s.scrollers;
    if (!scrollers || !scrollers.length) return;

    for (let i = 0; i < scrollers.length; i += 1) {
      const item = scrollers[i];
      const rect = item.rect;
      if (!rect) continue;
      if (s.x < rect.left - EDGE || s.x > rect.right + EDGE) continue;

      let step = 0;
      if (s.y < rect.top + EDGE) step = -scrollStep(rect.top + EDGE - s.y);
      else if (s.y > rect.bottom - EDGE) step = scrollStep(s.y - (rect.bottom - EDGE));
      if (!step || item.max <= 0) continue;

      const before = item.el.scrollTop;
      const next = utils.clamp(before + step, 0, item.max);
      if (next === before) continue;
      item.el.scrollTop = next;
      scheduleGeometry(s);
    }
  }

  /* ------------------------------------------------------------------------
     Drop станции на карточку группы
     ------------------------------------------------------------------------ */

  function isStationInGroup(stationId, groupId) {
    const store = MR.store;
    if (!store || typeof store.getGroupOfStation !== "function") return false;
    const group = store.getGroupOfStation(stationId);
    return Boolean(group && group.id === groupId);
  }

  function clearGroupHover(s) {
    if (s.overGroupNode) {
      s.overGroupNode.classList.remove("is-reorder-target", "is-reorder-target--current");
      s.overGroupNode = null;
    }
    s.overGroupId = "";
    s.overGroupAllowed = false;
    s.overGroupCurrent = false;

    if (s.ghost) {
      s.ghost.classList.remove("reorder-ghost--over-group");
      if (!s.dropAllowed) s.ghost.classList.add("reorder-ghost--denied");
    }
    if (s.ghostTarget) {
      s.ghostTarget.textContent = "";
      s.ghostTarget.classList.remove("is-current");
    }
    document.body.classList.remove("is-reordering--over-group");
    if (s.container) s.container.classList.remove("is-reordering--over-group");
  }

  function applyGroupHover(s, target) {
    let next = null;
    if (target && typeof s.opts.allowGroupDrop === "function") {
      let allowed = false;
      try {
        allowed = Boolean(s.opts.allowGroupDrop(s.id, target.id));
      } catch (error) {
        allowed = false;
        console.error("[MultiRadio] allowGroupDrop:", error);
      }
      if (allowed) next = target;
    }

    const sameTarget = next
      ? next.id === s.overGroupId && next.el === s.overGroupNode
      : !s.overGroupId && !s.overGroupNode;
    if (sameTarget) return;

    clearGroupHover(s);
    if (!next) return;

    const current = isStationInGroup(s.id, next.id);
    next.el.classList.add("is-reorder-target");
    if (current) next.el.classList.add("is-reorder-target--current");

    s.overGroupNode = next.el;
    s.overGroupId = next.id;
    s.overGroupAllowed = true;
    s.overGroupCurrent = current;

    document.body.classList.add("is-reordering--over-group");
    if (s.container) s.container.classList.add("is-reordering--over-group");

    if (s.ghost) {
      s.ghost.classList.add("reorder-ghost--over-group");
      // Над разрешённой группой «запрещённый drop» больше не актуален.
      s.ghost.classList.remove("reorder-ghost--denied");
    }
    if (s.ghostTarget) {
      s.ghostTarget.textContent = current
        ? "Уже в «" + next.name + "»"
        : "→ " + next.name;
      s.ghostTarget.classList.toggle("is-current", current);
    }
  }

  /** Ищем группу под указателем по кэшу rect'ов — без чтения layout. */
  function updateGroupHover(s) {
    if (!s.active) return;
    if (s.opts.kind !== "station" || typeof s.opts.allowGroupDrop !== "function") return;

    const targets = s.groupTargets;
    let hit = null;
    if (targets) {
      for (let i = 0; i < targets.length; i += 1) {
        const item = targets[i];
        const rect = item.rect;
        if (!rect) continue;
        if (!item.el.isConnected) continue;
        if (s.x >= rect.left && s.x <= rect.right && s.y >= rect.top && s.y <= rect.bottom) {
          hit = item;
          break;
        }
      }
    }
    applyGroupHover(s, hit);
  }

  function assignStationToGroup(sourceId, groupId) {
    const store = MR.store;
    if (!store || typeof store.assignStationToGroup !== "function") return false;

    const group = typeof store.getGroup === "function" ? store.getGroup(groupId) : null;
    if (!group) return false;
    if (typeof store.findStation !== "function" || !store.findStation(sourceId)) return false;

    if (!store.assignStationToGroup(sourceId, groupId)) return false;

    const station = store.findStation(sourceId);
    notify("«" + (station ? station.name : "Станция") + "» → «" + group.name + "».", "success");
    return true;
  }

  function runGroupDrop(opts, sourceId, groupId) {
    if (typeof opts.onGroupDrop === "function") {
      try {
        return opts.onGroupDrop(sourceId, groupId) !== false;
      } catch (error) {
        console.error("[MultiRadio] Ошибка переноса в группу:", error);
        return false;
      }
    }
    return assignStationToGroup(sourceId, groupId);
  }

  /* ------------------------------------------------------------------------
     Движение и завершение
     ------------------------------------------------------------------------ */

  /**
   * Блокировка прокрутки во время активного жеста.
   *
   * Слушатель висит на `document` постоянно и не является пассивным: если
   * добавить его только в `pointerdown`, iOS Safari и часть мобильных
   * браузеров успевают начать прокрутку раньше (touch-action: pan-y разрешает
   * её композитору), а `preventDefault` в уже начавшемся скролле игнорируется —
   * страница «едет» вместе с перетаскиваемой карточкой. Постоянный непассивный
   * слушатель заставляет браузер дождаться решения JS на первом touchmove.
   * До старта перетаскивания (удержание ещё не сработало) скролл не трогаем.
   */
  function handleTouchMove(event) {
    const s = session;
    if (!s || !s.active) return;
    if (!event.cancelable) return;
    event.preventDefault();
  }

  /** Долгое нажатие на Android не должно открывать контекстное меню поверх жеста. */
  function handleContextMenu(event) {
    const s = session;
    if (!s || !s.active) return;
    if (event.cancelable) event.preventDefault();
  }

  function handlePointerMove(event) {
    const s = session;
    if (!s || event.pointerId !== s.pointerId) return;

    const x = event.clientX;
    const y = event.clientY;

    if (s.active) {
      const stamp = event.timeStamp || (global.performance ? global.performance.now() : Date.now());
      let delta = s.lastMoveTime ? stamp - s.lastMoveTime : 16;
      if (!(delta > 0)) delta = 16;
      if (delta > 64) delta = 64;
      s.lastMoveTime = stamp;

      // Скорость указателя, px/мс: быстрая атака, затухание — в тикере.
      s.velX = s.velX * 0.25 + ((x - s.x) / delta) * 0.75;
      s.velY = s.velY * 0.25 + ((y - s.y) / delta) * 0.75;
    }

    s.x = x;
    s.y = y;

    if (!s.active) {
      const dx = x - s.startX;
      const dy = y - s.startY;
      if (Math.sqrt(dx * dx + dy * dy) > MOVE_CANCEL) cancelPreparation();
      return;
    }

    // Карточка следует за курсором без задержки: позиция обновляется прямо
    // в обработчике, не дожидаясь кадра. Наклон доводит тикер.
    updateTargetPoint(s);
    s.px = s.targetX;
    s.py = s.targetY;
    paint(s);

    updateTarget(s);
    updateGroupHover(s);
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
    const s = session;
    if (!s || !s.active) return;
    scheduleGeometry(s);
  }

  /**
   * Завершает жест. Store обновляется, пока сессия ещё занята: списки
   * откладывают рендер и не разрушают DOM под щелью. Затем щель снимается,
   * а onDragEnd дорисовывает итоговый порядок синхронно в том же задании —
   * кадра с откатом к старому порядку нет.
   */
  function finish(s, commit) {
    const opts = s.opts;
    const sourceId = s.id;
    const orderAllowed = s.dropAllowed;
    const groupId = s.overGroupId;
    const groupAllowed = s.overGroupAllowed;
    const groupCurrent = s.overGroupCurrent;
    const targetId = s.targetId;
    const place = s.place;
    const moved = s.insertIndex !== null && s.insertIndex !== s.sourcePos;
    let changed = false;

    if (!commit) {
      teardown(s);
      // Отмена (Esc, blur, pointercancel) не должна глотать следующий клик.
      if (opts.onDragEnd) opts.onDragEnd(false);
      return;
    }

    suppressNextClick();

    if (groupId && groupAllowed) {
      // Release над разрешённой группой: порядок (щель) не применяется.
      if (groupCurrent) {
        notify("Станция уже в этой группе.", "info");
      } else {
        changed = runGroupDrop(opts, sourceId, groupId);
      }
    } else if (!orderAllowed) {
      if (opts.onReject) opts.onReject(REJECT_MESSAGE);
    } else if (moved && opts.onDrop) {
      try {
        changed = opts.onDrop(sourceId, targetId, place) !== false;
      } catch (error) {
        console.error("[MultiRadio] Ошибка перестановки:", error);
      }
    }

    teardown(s);
    if (opts.onDragEnd) opts.onDragEnd(changed);
  }

  /** Короткое исчезновение: узлы уходят из DOM по таймеру, жеста уже нет. */
  function leaveGhost(s) {
    const ghost = s.ghost;
    const float = s.ghostFloat;
    if (!ghost) return;

    const remove = function () {
      if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
    };

    if (s.reduced) {
      remove();
      return;
    }

    ghost.style.transition = "opacity " + EXIT_MS + "ms ease-out";
    ghost.style.opacity = "0";
    if (float) {
      float.style.transition = "transform " + EXIT_MS + "ms ease-out";
      float.style.transform = "translateZ(0) scale(0.94)";
    }
    setTimeout(remove, EXIT_MS + 30);
  }

  function teardown(s) {
    if (!s) return;

    if (s.holdTimer) {
      clearTimeout(s.holdTimer);
      s.holdTimer = null;
    }
    if (s.geometryTimer) {
      clearTimeout(s.geometryTimer);
      s.geometryTimer = null;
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
    global.removeEventListener("blur", handleWindowBlur);
    global.removeEventListener("resize", handleScrollLike);

    // Подсветка группы и состояние «над группой» снимаются сразу.
    clearGroupHover(s);

    if (s.gap && s.gap.parentNode) s.gap.parentNode.removeChild(s.gap);
    if (s.node) s.node.classList.remove("is-dragging");

    if (s.container) {
      s.container.classList.remove("is-reordering");
      s.container.classList.remove("is-reordering--denied");
      s.container.classList.remove("is-reordering--over-group");
    }
    document.body.classList.remove("is-reordering");
    document.body.classList.remove("is-reordering--over-group");

    if (s.ghost) leaveGhost(s);

    s.active = false;
    s.ghost = null;
    s.ghostFloat = null;
    s.ghostTarget = null;
    s.gap = null;
    s.siblings = [];
    s.baseSlots = [];
    s.scrollers = [];
    s.groupTargets = [];

    dragging = false;
    if (session === s) session = null;
  }

  /* ------------------------------------------------------------------------
     Клавиатура: Ctrl+↑/↓ двигает элемент на одну позицию
     ------------------------------------------------------------------------ */

  /** Озвучивает новую позицию для скринридеров (живая область `#reorder-live`). */
  function announce(message, container) {
    const region = document.getElementById("reorder-live") ||
      (container && container.querySelector ? container.querySelector("#reorder-live") : null);
    if (!region) return;
    region.textContent = "";
    setTimeout(function () { region.textContent = message; }, 20);
  }

  /** Название строки для озвучивания: имя станции/группы без метаданных. */
  function itemLabel(opts, node) {
    const nameNode = node.querySelector(".station-row__name, .group-card__name");
    if (nameNode) {
      const first = nameNode.firstChild;
      const text = (first ? first.textContent : nameNode.textContent) || "";
      const clean = text.replace(/\s+/g, " ").trim();
      if (clean) return clean;
    }
    return opts.kind === "group" ? "Группа" : "Станция";
  }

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
    if (opts.onDragStart) opts.onDragStart(id);
    const ok = opts.onDrop ? opts.onDrop(id, targetId, delta < 0 ? "before" : "after") !== false : false;
    if (opts.onDragEnd) opts.onDragEnd(Boolean(ok));
    if (ok) {
      const label = itemLabel(opts, node);
      announce(label + ": позиция " + (nextIndex + 1) + " из " + children.length + ".", container);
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
   *   allowGroupDrop?: (sourceId: string, groupId: string) => boolean,
   *   onGroupDrop?: (sourceId: string, groupId: string) => boolean|void,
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
      allowGroupDrop: null,
      onGroupDrop: null,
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

  /* Постоянный (непассивный) слушатель: должен существовать ещё до первого
     touchmove, иначе браузер может начать прокрутку раньше нашего решения. */
  document.addEventListener("touchmove", handleTouchMove, { passive: false });
  document.addEventListener("contextmenu", handleContextMenu);

  MR.reorder = {
    attach: attach,
    isDragging: isDragging,
    isBusy: isBusy,
    cancel: function () {
      if (!session) return;
      if (!session.active) {
        cancelPreparation();
        return;
      }
      finish(session, false);
    },
  };
})(window);

