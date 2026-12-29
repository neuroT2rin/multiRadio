/**
 * ui/shared/ghost-tilt.js — общая физика «колоса» для призраков перетаскивания.
 *
 * Один и тот же пружинный наклон используют ui/reorder.js (станции и группы)
 * и ui/cards-panels.js (панели «Карточек»): скорость указателя затухает,
 * наклон доворачивается по X/Y и вокруг Z, после остановки пружина
 * возвращается в нейтраль. Позиция призрака остаётся жёсткой — этот модуль
 * считает только углы; перспективу, тень и масштаб задаёт CSS/вызывающий.
 *
 * Константы подобраны под perspective: 220px (css/reorder.css): при большей
 * перспективе наклон читается хуже (см. AI_PROMPT §13).
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const utils = MR.utils;

  const DEFAULTS = {
    omega: 18,        // ω угловой пружины, с⁻¹
    zeta: 0.75,       // ζ: живой доворот без длинной «резинки»
    velocityTau: 0.25, // с, затухание скорости/инерции
    gain: 28,         // градусы на px/мс (rotateX/rotateY)
    max: 40,          // кламп наклона, градусы
    zGain: 10,        // градусы на px/мс (rotateZ)
    zMax: 12,         // кламп поворота вокруг Z
    xSign: 1,         // зеркальность горизонтального наклона
    physStep: 1 / 120,
    physMaxSteps: 8,
  };

  function clamp(value, min, max) {
    if (utils && typeof utils.clamp === "function") return utils.clamp(value, min, max);
    return Math.min(max, Math.max(min, value));
  }

  /* Общий объект опций шага: переиспользуется между кадрами, чтобы не
     аллоцировать копию DEFAULTS на каждый rAF (горячий путь жеста).
     Поведение то же: сначала значения по умолчанию, затем переопределения. */
  const STEP_OPTIONS = {};

  function resolveOptions(options) {
    let key;
    for (key in DEFAULTS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULTS, key)) STEP_OPTIONS[key] = DEFAULTS[key];
    }
    if (options && typeof options === "object") {
      for (key in options) {
        if (Object.prototype.hasOwnProperty.call(options, key)) STEP_OPTIONS[key] = options[key];
      }
    }
    return STEP_OPTIONS;
  }

  /**
   * Один шаг физики. Мутирует поля состояния:
   * velX/velY, wantTiltX/Y/Z, tiltX/Y/Z, tiltVX/VY/VZ.
   * Вызывающий сам обновляет позицию (px/py) и масштаб.
   *
   * @param {Object} state — поля сессии перетаскивания
   * @param {number} dt — секунды
   * @param {{max?: number, zMax?: number}} [options] — клампы конкретного вида
   */
  function step(state, dt, options) {
    const opts = resolveOptions(options);
    const delta = dt > 0 ? dt : 1 / 60;

    // Скорость указателя затухает — наклон сам возвращается к нулю,
    // когда рука останавливается.
    const decay = Math.exp(-delta / opts.velocityTau);
    state.velX *= decay;
    state.velY *= decay;

    state.wantTiltX = clamp(-state.velY * opts.gain, -opts.max, opts.max);
    state.wantTiltY = clamp(opts.xSign * state.velX * opts.gain, -opts.max, opts.max);
    // Поворот вокруг Z: «стороны карточки разворачиваются» на скорости.
    state.wantTiltZ = clamp(opts.xSign * state.velX * opts.zGain, -opts.zMax, opts.zMax);

    let steps = Math.ceil(delta / opts.physStep);
    if (steps < 1) steps = 1;
    if (steps > opts.physMaxSteps) steps = opts.physMaxSteps;
    const h = delta / steps;

    const kTilt = opts.omega * opts.omega;
    const cTilt = 2 * opts.zeta * opts.omega;

    for (let i = 0; i < steps; i += 1) {
      state.tiltVX += (kTilt * (state.wantTiltX - state.tiltX) - cTilt * state.tiltVX) * h;
      state.tiltX += state.tiltVX * h;
      state.tiltVY += (kTilt * (state.wantTiltY - state.tiltY) - cTilt * state.tiltVY) * h;
      state.tiltY += state.tiltVY * h;
      state.tiltVZ += (kTilt * (state.wantTiltZ - state.tiltZ) - cTilt * state.tiltVZ) * h;
      state.tiltZ += state.tiltVZ * h;
    }

    // Жёсткий кламп угла: наклон не выходит за ±max даже на овершуте.
    state.tiltX = clamp(state.tiltX, -opts.max, opts.max);
    state.tiltY = clamp(state.tiltY, -opts.max, opts.max);
    state.tiltZ = clamp(state.tiltZ, -opts.zMax, opts.zMax);
  }

  MR.ghostTilt = {
    DEFAULTS: DEFAULTS,
    step: step,
  };
})(window);
