/**
 * ui/layouts/manager.js — реестр представлений интерфейса (T03).
 *
 * Единственный владелец переключения компоновок: хранит адаптеры, сверяет
 * `store.state.ui.layout` с активным, вызывает `deactivate()`/`activate()`
 * и пишет `data-layout` на <html> (шаг 7 §11.2 — других писателей нет).
 * Сам реестр ничего не рендерит и новых событий стора не вводит: он слушает
 * существующее `ui`, как раньше делал pult/index.js.
 *
 * Адаптер — объект §11.2:
 *   { id, label, capabilities, init(ctx), activate(), deactivate(),
 *     [dispose], [openView], [openSettings], [focusSearch], [isOverlayOpen] }
 * Адаптеры регистрируются при загрузке (manager.js грузится первым) и
 * получают `init(ctx)` ровно один раз при `MR.layouts.init()`.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const store = MR.store;

  /* Базовые возможности: всё выключено, поверх — поля активного адаптера. */
  const EMPTY_CAPS = Object.freeze({
    backgroundVisualizer: false,
    fullscreenVisualizer: false,
    streamWave: false,
    rowReorder: false,
    timeMachine: false,
    voiceSearch: false,
    panelHost: false,
    inlineHealthProgress: false,
    perfMode: false,
    settingsSurface: "console",
    iconSet: "svg",
  });

  const adapters = new Map();
  const initializedAdapters = new Set();
  const changeHandlers = new Set();
  let currentId = null;
  let currentAdapter = null;
  let offUi = null;
  let initialized = false;
  let ctx = null;
  /**
   * Компоновка, к которой уже едет переход. Событие `ui` приходит и от
   * других настроек (тема, прозрачность): без этого флага любой такой
   * сигнал во время перехода запускал бы лишний цикл.
   */
  let pendingId = null;

  /* ------------------------------------------------------------------------ */
  /* Служебное                                                                  */
  /* ------------------------------------------------------------------------ */

  function htmlElement() {
    const doc = global.document;
    return doc ? doc.documentElement : null;
  }

  /** Записать data-layout — единственное место записи атрибута (§11.2 шаг 7). */
  function writeLayoutAttr(id) {
    const html = htmlElement();
    if (!html || !html.dataset) return;
    if (id) html.dataset.layout = String(id);
  }

  /**
   * Наблюдаемые строки для планировщика health (T05).
   * API ещё не влит — вызов только через guard, без прямой зависимости.
   */
  function setObservableOwner(id) {
    const health = MR.health;
    if (!health || typeof health.setObservableOwner !== "function") return;
    try {
      health.setObservableOwner(id || null);
    } catch (error) {
      console.error("[MultiRadio] layouts: health.setObservableOwner:", error);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Навигация (T04): вызовы только через guard                                  */
  /* ------------------------------------------------------------------------ */

  /**
   * Память навигации — только через API стора T04 (§11.4): шаги 3 и 5
   * §11.2 (saveNav/restoreNav) активны, если `getNav/setNav/getNavMemory/
   * setNavMemory` загружены. Реестр не мутирует state.ui сам.
   */
  function navSupported() {
    return Boolean(store &&
      typeof store.getNav === "function" &&
      typeof store.setNav === "function" &&
      typeof store.getNavMemory === "function" &&
      typeof store.setNavMemory === "function");
  }

  function saveNav(id) {
    if (!id || !navSupported() || typeof store.setNavMemory !== "function") return;
    try {
      // §11.2 шаг 3 через API T04 (§11.4): точка навигации уходящего вида.
      store.setNavMemory(id, store.getNav());
    } catch (error) {
      console.warn("[MultiRadio] layouts: не удалось сохранить навигацию «" + id + "»:", error);
    }
  }

  function restoreNav(id) {
    if (!id || !navSupported()) return;
    let nav = null;
    try {
      nav = typeof store.getNavMemory === "function" ? store.getNavMemory(id) : null;
    } catch (error) {
      console.warn("[MultiRadio] layouts: не удалось прочитать навигацию «" + id + "»:", error);
      return;
    }
    if (!nav) return;
    try {
      store.setNav(nav);
    } catch (error) {
      console.warn("[MultiRadio] layouts: не удалось восстановить навигацию «" + id + "»:", error);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Реестр                                                                     */
  /* ------------------------------------------------------------------------ */

  /**
   * @param {object} adapter
   * @returns {boolean} false при дубле или невалидном адаптере.
   */
  function register(adapter) {
    if (!adapter || typeof adapter !== "object") return false;
    const id = typeof adapter.id === "string" ? adapter.id.trim() : "";
    if (!id) return false;
    if (typeof adapter.init !== "function" ||
        typeof adapter.activate !== "function" ||
        typeof adapter.deactivate !== "function") return false;
    if (adapters.has(id)) return false;

    adapters.set(id, adapter);
    // Поздняя регистрация (после init) не должна оставлять адаптер без ctx.
    if (initialized && ctx && !initializedAdapters.has(id)) {
      initializedAdapters.add(id);
      try {
        adapter.init(ctx);
      } catch (error) {
        console.error("[MultiRadio] layouts: init «" + id + "»:", error);
      }
    }
    return true;
  }

  function get(id) {
    return adapters.get(String(id)) || null;
  }

  /** Зарегистрирован ли адаптер с таким id (без учёта активного). */
  function has(id) {
    return adapters.has(String(id));
  }

  /** Порядок — как в config.layouts (DoD: ["console", "cards"]), чужие id в конце. */
  function list() {
    const order = MR.config && Array.isArray(MR.config.layouts) ? MR.config.layouts : [];
    return Array.from(adapters.keys()).sort(function (a, b) {
      const ai = order.indexOf(a);
      const bi = order.indexOf(b);
      const av = ai === -1 ? order.length : ai;
      const bv = bi === -1 ? order.length : bi;
      return av - bv;
    });
  }

  function active() {
    return currentAdapter;
  }

  function activeId() {
    return currentId;
  }

  function isActive(id) {
    return Boolean(currentId) && currentId === String(id);
  }

  function capabilities() {
    if (!currentAdapter) return EMPTY_CAPS;
    return Object.freeze(Object.assign({}, EMPTY_CAPS, currentAdapter.capabilities || {}));
  }

  /**
   * Маршрутизация команды активному адаптеру. false — метода нет, активного
   * нет или метод бросил: вызывающий код идёт веткой «Карточек».
   */
  function route(method) {
    if (!currentAdapter || typeof currentAdapter[method] !== "function") return false;
    const args = Array.prototype.slice.call(arguments, 1);
    try {
      return Boolean(currentAdapter[method].apply(currentAdapter, args));
    } catch (error) {
      console.error("[MultiRadio] layouts: route «" + method + "»:", error);
      return false;
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Подписки для тестов (локальные, не store)                                  */
  /* ------------------------------------------------------------------------ */

  function onChange(handler) {
    if (typeof handler !== "function") return function () {};
    changeHandlers.add(handler);
    return function off() { changeHandlers.delete(handler); };
  }

  function notify() {
    changeHandlers.forEach(function (handler) {
      try {
        handler(currentId);
      } catch (error) {
        console.error("[MultiRadio] layouts: обработчик onChange:", error);
      }
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Переключение (§11.2 порядок 1–7, откат по §8.11)                           */
  /* ------------------------------------------------------------------------ */

  /** Шаг 1: допустимое значение ui.layout; неизвестное — config.layouts[0]. */
  function resolveNext() {
    const order = MR.config && Array.isArray(MR.config.layouts) ? MR.config.layouts : [];
    const wanted = store && store.state && store.state.ui ? store.state.ui.layout : null;
    if (order.indexOf(wanted) !== -1 && adapters.has(wanted)) return wanted;
    const index = order.findIndex(function (id) { return adapters.has(id); });
    return index === -1 ? null : order[index];
  }

  /**
   * Вернуть фокус на контрол, с которого началось переключение. Не трогаем
   * фокус, пока открыт диалог подтверждения (иначе отнимем его у модалки).
   */
  function restoreFocus(node) {
    if (!node || typeof node.focus !== "function") return;
    if (MR.modal && MR.modal.hasOpen) return;
    const doc = global.document;
    const root = doc && doc.documentElement;
    if (root && typeof root.contains === "function" && !root.contains(node)) return;
    try {
      node.focus({ preventScroll: true });
    } catch (error) {
      try { node.focus(); } catch (ignore) { /* фокус не критичен */ }
    }
  }

  /**
   * Откат §8.11: activate() бросил — деактивировать несостоявшийся адаптер
   * (в try/catch), вернуть прежний ui.layout без события (silent), снова
   * активировать прежнее представление, вернуть владельца/атрибут и
   * сообщить тостом.
   */
  function rollback(previous, failedId, error) {
    const failed = adapters.get(failedId) || currentAdapter;
    if (failed && typeof failed.deactivate === "function") {
      try {
        failed.deactivate();
      } catch (deactivateError) {
        console.error("[MultiRadio] layouts: deactivate «" + failedId + "» при откате:", deactivateError);
      }
    }

    currentId = previous.id;
    currentAdapter = previous.adapter;

    if (previous.id && store && typeof store.setLayout === "function") {
      try {
        // silent: не эмитим «ui» — иначе повторный apply и рекурсия.
        store.setLayout(previous.id, { silent: true });
      } catch (rollbackError) {
        console.error("[MultiRadio] layouts: откат ui.layout:", rollbackError);
      }
    }

    // Владелец набора строк возвращается до activate(): адаптер при отрисовке
    // сразу пишет свой набор, и запись должна быть принята (T05, §12.4).
    setObservableOwner(previous.id);

    if (previous.adapter) {
      try {
        previous.adapter.activate();
      } catch (restoreError) {
        console.error("[MultiRadio] layouts: восстановление «" + previous.id + "»:", restoreError);
      }
    }

    writeLayoutAttr(previous.id);
    if (MR.toast && typeof MR.toast.error === "function") {
      // Своя компоновка (Ф1) кладёт в ошибку человекочитаемую причину.
      const message = error && typeof error.layoutMessage === "string" && error.layoutMessage
        ? error.layoutMessage
        : "Не удалось открыть представление. Осталось прежнее.";
      MR.toast.error(message);
    }
    console.error("[MultiRadio] layouts: activate «" + failedId + "»:", error);
    notify();
  }

  /**
   * Само переключение (§11.2 шаги 1–7). Возвращает true, только если
   * компоновка действительно сменилась: по этому признаку
   * ui/layouts/transition.js решает, анимировать ли возврат новой
   * поверхности или плавно вернуть прежнюю (deactivate вернул false).
   */
  function performSwap() {
    const nextId = resolveNext();
    // Шаг 2: адаптер уже активен — он сам слушает свои изменения.
    if (!nextId || nextId === currentId) return false;

    const previous = { id: currentId, adapter: currentAdapter };
    const focusBefore = global.document && global.document.activeElement
      ? global.document.activeElement
      : null;

    // Шаг 3: сохранить навигацию уходящего представления (T04, guard).
    saveNav(currentId);

    // Шаг 4: деактивировать прежнее; его ошибка не блокирует переключение.
    if (currentAdapter) {
      try {
        const result = currentAdapter.deactivate();
        // T14: адаптер может отменить переключение (false), например если
        // пользователь не разрешил закрыть редактор группы. Прежний адаптер
        // остаётся активным, ui.layout возвращается без события (silent).
        if (result === false) {
          if (previous.id && store && typeof store.setLayout === "function") {
            try {
              store.setLayout(previous.id, { silent: true });
            } catch (restoreError) {
              console.error("[MultiRadio] layouts: отмена переключения:", restoreError);
            }
          }
          setObservableOwner(previous.id);
          writeLayoutAttr(previous.id);
          restoreFocus(focusBefore);
          return false;
        }
      } catch (error) {
        console.error("[MultiRadio] layouts: deactivate «" + currentId + "»:", error);
      }
    }

    currentId = nextId;
    currentAdapter = adapters.get(nextId) || null;

    // Владелец набора видимых строк — до activate(): адаптер при отрисовке
    // сразу пишет набор, и запись должна быть принята (T05, §12.4).
    setObservableOwner(currentAdapter ? nextId : null);

    // Шаг 5: восстановить навигацию целевого представления (T04, guard).
    restoreNav(nextId);

    // Шаг 6: активировать; ошибка — откат по §8.11.
    if (currentAdapter) {
      try {
        currentAdapter.activate();
      } catch (error) {
        rollback(previous, nextId, error);
        return false;
      }
    }

    // Шаг 7: атрибут компоновки ставит только реестр.
    writeLayoutAttr(nextId);
    notify();
    return true;
  }

  /**
   * Точка входа §11.2: переход делает ui/layouts/transition.js (если он
   * загружен), а само переключение остаётся здесь. `{instant:true}` —
   * первичная активация: страница ещё не показана, анимировать нечего.
   * Без transition-модуля (старые тесты/сборки) поведение прежнее —
   * синхронное.
   */
  function apply(options) {
    const instant = Boolean(options && options.instant);
    const nextId = resolveNext();
    // Нечего переключать — прежнее поведение: apply() молча выходит.
    if (!nextId || nextId === currentId) return;

    // Этот переход уже запланирован (повторное/чужое событие «ui»).
    if (!instant && pendingId === nextId) return;

    const commit = function () {
      try {
        return performSwap();
      } finally {
        pendingId = null;
      }
    };
    const transition = MR.layoutTransition;
    if (!instant && transition && typeof transition.run === "function") {
      pendingId = nextId;
      try {
        transition.run(commit);
        return;
      } catch (error) {
        pendingId = null;
        console.error("[MultiRadio] layouts: переход компоновки:", error);
        if (typeof transition.cancel === "function") {
          try {
            transition.cancel();
          } catch (cancelError) {
            console.error("[MultiRadio] layouts: отмена перехода:", cancelError);
          }
        }
      }
    }
    commit();
  }

  /* ------------------------------------------------------------------------ */
  /* Инициализация                                                              */
  /* ------------------------------------------------------------------------ */

  function buildContext() {
    return {
      store: store,
      config: MR.config,
      layouts: MR.layouts,
    };
  }

  function init() {
    if (!initialized) {
      initialized = true;
      ctx = buildContext();
      adapters.forEach(function (adapter, id) {
        if (initializedAdapters.has(id)) return;
        initializedAdapters.add(id);
        try {
          adapter.init(ctx);
        } catch (error) {
          console.error("[MultiRadio] layouts: init «" + id + "»:", error);
        }
      });
      if (store && typeof store.on === "function") {
        offUi = store.on("ui", function () { apply(); });
      }
    }
    // Первичная активация — без анимации: это загрузка страницы.
    apply({ instant: true });
  }

  /**
   * Удалить неактивный адаптер из реестра (Ф0 «Свои компоновки»).
   * Отказ: менеджер ещё не инициализирован, id активен или неизвестен.
   * `dispose()` вызывается в try/catch и не мешает удалению.
   * @returns {boolean}
   */
  function unregister(id) {
    if (!initialized) return false;
    const key = String(id == null ? "" : id);
    if (!key || key === currentId) return false;
    const adapter = adapters.get(key);
    if (!adapter) return false;

    adapters.delete(key);
    initializedAdapters.delete(key);
    if (typeof adapter.dispose === "function") {
      try {
        adapter.dispose();
      } catch (error) {
        console.error("[MultiRadio] layouts: dispose «" + key + "»:", error);
      }
    }
    return true;
  }

  /** Только для тестов: снять подписку, сбросить активный и адаптеры. */
  function _reset() {
    pendingId = null;
    if (MR.layoutTransition && typeof MR.layoutTransition.cancel === "function") {
      try {
        MR.layoutTransition.cancel();
      } catch (error) {
        console.error("[MultiRadio] layouts: cancel перехода:", error);
      }
    }
    if (typeof offUi === "function") offUi();
    offUi = null;
    if (currentAdapter) {
      try {
        currentAdapter.deactivate();
      } catch (error) {
        console.error("[MultiRadio] layouts: _reset deactivate:", error);
      }
    }
    adapters.clear();
    initializedAdapters.clear();
    currentId = null;
    currentAdapter = null;
    initialized = false;
    ctx = null;
    setObservableOwner(null);
    notify();
  }

  MR.layouts = {
    register: register,
    get: get,
    has: has,
    list: list,
    unregister: unregister,
    active: active,
    activeId: activeId,
    isActive: isActive,
    capabilities: capabilities,
    route: route,
    init: init,
    apply: apply,
    onChange: onChange,
    _reset: _reset,
  };
})(window);
