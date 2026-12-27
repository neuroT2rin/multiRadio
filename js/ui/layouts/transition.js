/**
 * ui/layouts/transition.js — пространственный переход при смене компоновки.
 *
 * Лёгкий «отъезд камеры»: рабочая поверхность текущей компоновки плавно
 * уменьшается (scale 1 → 0.95, opacity 1 → 0.9), в нижней точке менеджер
 * замирает на HOLD_MS, затем менеджер применяет новую компоновку
 * (deactivate → activate → data-layout), а новая поверхность возвращается
 * к scale(1)/opacity(1). Полный цикл 1400 мс (OUT_MS 420 + HOLD_MS 260 +
 * IN_MS 720) — спокойный, «маковский» темп: отъезд → заметная заморозка в
 * нижней точке → смена компоновки → приближение. Панель, из которой запустили переход, закрывается мгновенно
 * ещё до старта (см. ui/settings.js).
 *
 * Модуль не знает имён компоновок: поверхность помечена в разметке
 * `data-layout-surface="<id>"`, а активная выбирается по текущему
 * `document.documentElement.dataset.layout` (атрибут по-прежнему пишет
 * только manager.js). Поэтому новая компоновка подключается адаптером и
 * атрибутом на её контейнере, без правки этого файла.
 *
 * Почему не View Transitions API: существующая круговая волна темы уже
 * владеет снимком `::view-transition-new(root)` (clip-path из точки нажатия).
 * Второй `startViewTransition` на смене компоновки делал бы полный снимок
 * документа и конфликтовал с ней; кроме того, обмен должен происходить ровно
 * в нижней точке, а `data-layout` обязан оставаться за менеджером. Поэтому
 * выбран безопасный CSS/JS-вариант: transition только на контейнере.
 *
 * Гарантии:
 *  - анимируются только transform/opacity (GPU), без filter/blur;
 *  - transform-origin считается от центра видимой области, поэтому при
 *    прокрутке страница не «уезжает» вверх;
 *  - шапка/навигация/плеер вне поверхности не двигаются;
 *  - при prefers-reduced-motion, без CSS-поддержки, в скрытой вкладке и при
 *    ошибке — мгновенное переключение, классы/стили всегда снимаются;
 *  - частые клики перезапускают цикл с текущего состояния, а страховочный
 *    таймер и `cancel()` не оставляют scale(0.95);
 *  - звук не трогается: модуль работает только с классами и стилями.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  /** Длительности фаз, мс (out/in синхронизированы с css/layout-transition.css). */
  const OUT_MS = 420;
  const IN_MS = 720;
  /** Заморозка в нижней точке (scale 0.95): пауза перед сменой компоновки. */
  const HOLD_MS = 260;
  /** Пиковый масштаб/прозрачность «отъезда». */
  const SCALE = 0.95;
  const OPACITY = 0.9;
  /** Маркер рабочей поверхности в разметке (значение — id компоновки). */
  const SURFACE_ATTR = "data-layout-surface";
  const ROOT_CLASS = "is-layout-transition";
  const OUT_CLASS = "is-layout-zooming-out";
  const IN_CLASS = "is-layout-zooming-in";

  /** 'idle' | 'out' | 'in' */
  let phase = "idle";
  /** Поколение перехода: поздние таймеры старого цикла ничего не делают. */
  let token = 0;
  /** Поверхность, которую сейчас анимируем. */
  let target = null;
  /** id активного таймера. */
  let timer = null;
  /** Область ресурсов текущего цикла (MR.lifecycle). */
  let scope = null;
  /** Предыдущие значения aria-busy: восстанавливаем, а не просто снимаем. */
  const busyState = new WeakMap();
  /** Колбэки «дождаться конца перехода» (синхронизация контролов). */
  const idleCallbacks = [];

  /* ------------------------------------------------------------------------ */
  /* Служебное                                                                 */
  /* ------------------------------------------------------------------------ */

  function docElement() {
    return global.document ? global.document.documentElement : null;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function prefersReducedMotion() {
    const mm = global.matchMedia;
    if (typeof mm !== "function") return false;
    try {
      const query = mm("(prefers-reduced-motion: reduce)");
      return Boolean(query && query.matches);
    } catch (error) {
      return false;
    }
  }

  function setRootClass(on) {
    const root = docElement();
    if (!root || !root.classList) return;
    if (on) root.classList.add(ROOT_CLASS);
    else root.classList.remove(ROOT_CLASS);
  }

  /** CSS-переходы/transform вообще поддерживаются? Тесты FakeNode — нет. */
  function canAnimate() {
    const doc = global.document;
    const root = docElement();
    if (!doc || !root || doc.hidden) return false;
    if (prefersReducedMotion()) return false;
    if (typeof global.setTimeout !== "function") return false;
    if (global.CSS && typeof global.CSS.supports === "function") {
      try {
        return Boolean(
          global.CSS.supports("transform", "scale(1)") &&
          global.CSS.supports("transition", "transform 1s")
        );
      } catch (error) {
        return false;
      }
    }
    const style = root.style;
    return Boolean(style && ("transform" in style || "webkitTransform" in style));
  }

  function surfaces() {
    const doc = global.document;
    if (!doc || typeof doc.querySelectorAll !== "function") return [];
    try {
      return Array.prototype.slice.call(doc.querySelectorAll("[" + SURFACE_ATTR + "]"));
    } catch (error) {
      return [];
    }
  }

  function visible(node) {
    if (!node || typeof node.getBoundingClientRect !== "function") return false;
    let rect;
    try {
      rect = node.getBoundingClientRect();
    } catch (error) {
      return false;
    }
    return Boolean(rect && (rect.width || rect.height));
  }

  /**
   * Активная рабочая поверхность: совпадение по id компоновки (атрибут
   * читаем, но не пишем). Запасной путь — первая видимая поверхность.
   */
  function activeSurface() {
    const list = surfaces();
    if (!list.length) return null;
    const root = docElement();
    const layout = root && root.dataset ? root.dataset.layout : "";
    if (layout) {
      for (let i = 0; i < list.length; i += 1) {
        if (list[i].getAttribute(SURFACE_ATTR) === String(layout)) return list[i];
      }
    }
    for (let i = 0; i < list.length; i += 1) {
      if (visible(list[i])) return list[i];
    }
    return list[0];
  }

  /** Origin уже зафиксирован на время текущего цикла (важно при перехвате). */
  function hasOrigin(node) {
    if (!node || !node.style) return false;
    return Boolean(
      node.style.getPropertyValue("--mr-layout-origin-x") &&
      node.style.getPropertyValue("--mr-layout-origin-y")
    );
  }

  /**
   * Выставить origin по НЕтрансформированной геометрии: вызывать до
   * inline-transform (startIn) либо у поверхности в покое (startOut).
   * Если масштаб уже применён, getBoundingClientRect() вернёт сжатый rect,
   * и точка уедет от центра видимой области.
   */
  function setOrigin(node) {
    if (!node || !node.style) return;
    let rect;
    try {
      rect = node.getBoundingClientRect();
    } catch (error) {
      rect = null;
    }
    const width = Number(global.innerWidth) || 0;
    const height = Number(global.innerHeight) || 0;
    if (!rect || !rect.width || !rect.height || !width || !height) {
      node.style.removeProperty("--mr-layout-origin-x");
      node.style.removeProperty("--mr-layout-origin-y");
      return;
    }
    // Центр видимой области в координатах элемента: масштабирование вокруг
    // него не сдвигает то, что пользователь видит, даже при прокрутке.
    const x = clamp(width / 2 - rect.left, 0, rect.width);
    const y = clamp(height / 2 - rect.top, 0, rect.height);
    node.style.setProperty("--mr-layout-origin-x", Math.round(x) + "px");
    node.style.setProperty("--mr-layout-origin-y", Math.round(y) + "px");
  }

  function setBusy(node, busy) {
    if (!node || typeof node.getAttribute !== "function") return;
    if (busy) {
      if (!busyState.has(node)) {
        busyState.set(node, node.getAttribute("aria-busy"));
      }
      node.setAttribute("aria-busy", "true");
      return;
    }
    if (!busyState.has(node)) return;
    const previous = busyState.get(node);
    busyState.delete(node);
    if (previous) node.setAttribute("aria-busy", previous);
    else if (typeof node.removeAttribute === "function") node.removeAttribute("aria-busy");
  }

  /** Снять классы/переходные стили и вернуть поверхность к scale(1). */
  function resetSurface(node) {
    if (!node) return;
    if (node.classList) node.classList.remove(OUT_CLASS, IN_CLASS);
    if (node.style) {
      // transition: none — снимаем мгновенно, без обратной анимации.
      node.style.transition = "none";
      node.style.removeProperty("transform");
      node.style.removeProperty("opacity");
      node.style.removeProperty("--mr-layout-origin-x");
      node.style.removeProperty("--mr-layout-origin-y");
      // Прочитать layout, чтобы scale(1) применился до возврата transition.
      void node.offsetWidth;
      node.style.removeProperty("transition");
    }
    setBusy(node, false);
  }

  function resetAll() {
    surfaces().forEach(resetSurface);
    setRootClass(false);
  }

  /* ------------------------------------------------------------------------ */
  /* Таймеры и ожидание конца                                                  */
  /* ------------------------------------------------------------------------ */

  function clearTimer() {
    if (timer === null) return;
    if (typeof global.clearTimeout === "function") global.clearTimeout(timer);
    timer = null;
  }

  function disposeScope() {
    if (!scope) return;
    try {
      scope.dispose();
    } catch (error) {
      console.error("[MultiRadio] layoutTransition: dispose:", error);
    }
    scope = null;
  }

  function defer(fn, ms) {
    if (!scope && MR.lifecycle && typeof MR.lifecycle.createScope === "function") {
      scope = MR.lifecycle.createScope("layout-transition");
    }
    if (scope) return (timer = scope.timeout(fn, ms));
    timer = global.setTimeout(fn, ms);
    return timer;
  }

  function flushIdle() {
    const callbacks = idleCallbacks.splice(0);
    callbacks.forEach(function (callback) {
      try {
        callback();
      } catch (error) {
        console.error("[MultiRadio] layoutTransition: whenIdle:", error);
      }
    });
  }

  /** Выполнить колбэк после завершения текущего перехода (или сразу). */
  function whenIdle(callback) {
    if (typeof callback !== "function") return;
    if (phase === "idle") {
      callback();
      return;
    }
    idleCallbacks.push(callback);
  }

  function isAnimating() {
    return phase !== "idle";
  }

  /* ------------------------------------------------------------------------ */
  /* Фазы                                                                      */
  /* ------------------------------------------------------------------------ */

  /** Фаза «отъезда»: плавно к scale(0.95)/opacity(0.9). */
  function startOut(node) {
    if (!node || !node.classList) return;
    node.classList.remove(OUT_CLASS, IN_CLASS);
    if (node.style) {
      node.style.removeProperty("transform");
      node.style.removeProperty("opacity");
      // При перехвате фазы in поверхность уже уменьшена: origin сохраняем,
      // иначе rect сжатый и точка масштабирования сместится.
      if (!hasOrigin(node)) setOrigin(node);
    }
    setRootClass(true);
    setBusy(node, true);
    // Переход уже объявлен правилом html.is-layout-transition: фиксируем
    // исходное scale(1), затем меняем класс — иначе браузер может
    // применить оба изменения одним кадром без анимации.
    void node.offsetWidth;
    node.classList.add(OUT_CLASS);
  }

  /** Фаза «возврата» новой поверхности: с scale(0.95) к scale(1). */
  function startIn(node) {
    if (!node || !node.classList) return;
    resetSurface(node);
    setRootClass(true);
    if (node.style) {
      node.style.transition = "none";
      // Сначала origin по натуральному rect (surface сброшена resetSurface),
      // и только затем inline scale(0.95) — иначе точка считается по сжатому
      // rect и новая поверхность растёт не из центра видимой области.
      setOrigin(node);
      node.style.transform = "scale(" + SCALE + ")";
      node.style.opacity = String(OPACITY);
      // Стартовое состояние зафиксировано — дальше Transition до scale(1).
      void node.offsetWidth;
      node.style.removeProperty("transition");
      node.style.removeProperty("transform");
      node.style.removeProperty("opacity");
    }
    setBusy(node, true);
    node.classList.add(IN_CLASS);
  }

  function finish(my) {
    if (my !== token) return;
    clearTimer();
    resetAll();
    phase = "idle";
    target = null;
    disposeScope();
    flushIdle();
  }

  /** Нижняя точка: меняем компоновку и запускаем возврат. */
  function bottom(my, commit, from) {
    if (my !== token) return;
    clearTimer();

    let swapped = false;
    try {
      swapped = Boolean(commit());
    } catch (error) {
      // Менеджер сам обрабатывает ошибки активации; сюда попадает только
      // неожиданное — не оставляем сцену в масштабе.
      console.error("[MultiRadio] layoutTransition: переключение:", error);
      swapped = false;
    }
    if (my !== token) return; // во время commit начался новый переход
    target = null;

    const next = activeSurface();
    if (swapped && next && next !== from) {
      resetSurface(from); // старую поверхность мгновенно возвращаем в 1
      startIn(next);
      phase = "in";
      target = next;
    } else if (next) {
      // Переключение отменено (deactivate вернул false) или компоновка та же:
      // плавно возвращаем уже уменьшенную поверхность.
      startIn(next);
      phase = "in";
      target = next;
    } else {
      resetAll();
      phase = "idle";
      disposeScope();
      flushIdle();
      return;
    }

    defer(function () {
      finish(my);
    }, IN_MS + 30);
  }

  /**
   * Запустить переход вокруг commit(). commit обязан вернуть true, если
   * компоновка действительно сменилась (иначе поверхность плавно вернётся).
   * Возвращает результат commit() при мгновенном пути.
   */
  function run(commit) {
    if (typeof commit !== "function") return false;

    if (!canAnimate()) {
      // Мгновенный путь: снять возможные остатки прошлого цикла и применить.
      token += 1;
      clearTimer();
      resetAll();
      phase = "idle";
      target = null;
      disposeScope();
      let result;
      try {
        result = commit();
      } finally {
        flushIdle();
      }
      return result;
    }

    const from = activeSurface();
    if (!from) {
      token += 1;
      clearTimer();
      disposeScope();
      let result;
      try {
        result = commit();
      } finally {
        flushIdle();
      }
      return result;
    }

    token += 1;
    const my = token;
    clearTimer();
    disposeScope();

    const continuingOut = phase === "out" && target === from &&
      from.classList && from.classList.contains(OUT_CLASS);

    if (!continuingOut) {
      // Другая поверхность или фаза возврата: сбрасываем всё, кроме from,
      // и начинаем новый «отъезд» с текущего визуального состояния.
      surfaces().forEach(function (node) {
        if (node !== from) resetSurface(node);
      });
      startOut(from);
    } else {
      // Частый повторный клик в фазе «отъезда»: не перезапускаем анимацию,
      // только продлеваем таймер — масштаб не дёргается.
      setRootClass(true);
      setBusy(from, true);
    }

    phase = "out";
    target = from;

    // OUT_MS — отъезд до scale(0.95), HOLD_MS — заморозка в нижней точке;
    // только после неё commit применяет новую компоновку и стартует IN.
    defer(function () {
      bottom(my, commit, from);
    }, OUT_MS + HOLD_MS);
    return undefined;
  }

  /** Снять переход немедленно (dispose/_reset); безопасен в любом состоянии. */
  function cancel() {
    token += 1;
    clearTimer();
    resetAll();
    phase = "idle";
    target = null;
    disposeScope();
    flushIdle();
  }

  MR.layoutTransition = {
    run: run,
    cancel: cancel,
    whenIdle: whenIdle,
    isAnimating: isAnimating,
    /** Длительности/параметры фазы — для тестов и подсказок. */
    OUT_MS: OUT_MS,
    HOLD_MS: HOLD_MS,
    IN_MS: IN_MS,
    SCALE: SCALE,
    OPACITY: OPACITY,
  };
})(window);
