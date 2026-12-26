/**
 * ui/theme.js — светлая, тёмная и системная темы.
 *
 * Режим хранится в `ui.theme` (`dark` | `light` | `auto`), применяется
 * атрибутом `data-theme` на <html>. При `auto` фактическая тема берётся из
 * `matchMedia('(prefers-color-scheme: dark)')` (светлая — при отсутствии
 * API), а слушатель переключает тему на лету при смене системной схемы.
 * Кнопка в шапке переключает только два режима — тёмная ↔ светлая
 * (системная тема выбирается в настройках) — и показывает текущий режим
 * (иконка и подпись). Выбор сохраняется в localStorage.
 * Кнопка «Пульта» (#pult-theme) получает SVG-иконку фактической темы:
 * луна (moon) — тёмная, солнце (theme) — светлая (через MR.pultIcons).
 *
 * Переключение темы анимируется круговой волной от нажатой кнопки
 * (View Transitions API): новый снимок страницы раскрывается clip-path'ом
 * из точки нажатия. Источник жеста передаёт шина команд (`payload.source`),
 * поэтому волна стартует и из настроек (`setMode(mode, source)`), и из
 * кнопок панели. Без API или при `prefers-reduced-motion` тема меняется
 * мгновенно — поведение прежнее.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  /** Порядок цикла кнопки: тёмная → светлая (auto — только из настроек). */
  const ORDER = ["dark", "light"];

  /** Длительность круговой волны, мс (синхронизирована с base.css). */
  const REVEAL_MS = 560;

  /** Подписи и иконки текущего режима. */
  const LABELS = {
    dark: { icon: "☾", title: "Тёмная тема", next: "Светлая тема" },
    light: { icon: "☀", title: "Светлая тема", next: "Тёмная тема" },
    auto: { icon: "◐", title: "Как в системе", next: "Тёмная тема" },
  };

  /** Иконка «Пульта» для кнопки темы: тёмная — луна, светлая — солнце. */
  const PULT_ICONS = {
    dark: "moon",
    light: "theme",
  };

  let button = null;
  let icon = null;
  let pultButton = null;
  let media = null;
  let mediaListener = null;
  let offUi = null;
  /** Идёт волна View Transition: повторные toggle/setMode не запускают вторую. */
  let revealing = false;
  /** Страховочный таймер снятия блокировки, если `finished` не придёт. */
  let revealTimer = null;

  /** Точка старта волны по умолчанию: центр видимой кнопки темы или экрана. */
  function elementCenter(node) {
    if (!node || typeof node.getBoundingClientRect !== "function") return null;
    let rect;
    try {
      rect = node.getBoundingClientRect();
    } catch (error) {
      return null;
    }
    if (!rect || (!rect.width && !rect.height)) return null;
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  /**
   * Видимая кнопка темы текущей компоновки. Старый экран скрыт CSS, его
   * кнопка имеет нулевой прямоугольник — `elementCenter` её отбросит.
   */
  function fallbackButton() {
    const candidates = [pultButton, button];
    for (let i = 0; i < candidates.length; i += 1) {
      if (elementCenter(candidates[i])) return candidates[i];
    }
    return null;
  }

  /** Точка старта волны: от элемента-источника к кнопке и центру экрана. */
  function revealOrigin(source) {
    const point = elementCenter(source) || elementCenter(fallbackButton());
    if (point) return point;
    const w = Number(global.innerWidth) || 0;
    const h = Number(global.innerHeight) || 0;
    return { x: w / 2, y: h / 2 };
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

  function clearRevealVars() {
    const style = document.documentElement && document.documentElement.style;
    if (!style || typeof style.removeProperty !== "function") return;
    style.removeProperty("--theme-reveal-x");
    style.removeProperty("--theme-reveal-y");
    style.removeProperty("--theme-reveal-r");
  }

  /** Включает блокировку кнопок темы на время волны. */
  function lockReveal() {
    revealing = true;
    const root = document.documentElement;
    if (root && root.classList && typeof root.classList.add === "function") {
      root.classList.add("is-theme-revealing");
    }
    [button, pultButton].forEach(function (node) {
      if (node) node.setAttribute("aria-disabled", "true");
    });
  }

  /**
   * Снимает блокировку строго один раз: таймер, флаг, класс на <html> и
   * `aria-disabled` у обеих кнопок. Повторный вызов (поздний `finished`
   * после страховочного таймера) безопасен — он ничего не оставляет.
   */
  function cleanupReveal() {
    if (revealTimer !== null) {
      global.clearTimeout(revealTimer);
      revealTimer = null;
    }
    clearRevealVars();
    if (!revealing) return;
    revealing = false;
    const root = document.documentElement;
    if (root && root.classList && typeof root.classList.remove === "function") {
      root.classList.remove("is-theme-revealing");
    }
    [button, pultButton].forEach(function (node) {
      if (node) node.removeAttribute("aria-disabled");
    });
  }

  /**
   * Применяет изменение темы (мутацию стора), по возможности — волной
   * View Transitions из точки нажатия. Любая ошибка/отсутствие API даёт
   * мгновенное применение, поэтому тема меняется всегда.
   */
  function revealTheme(mutate, source) {
    if (revealing) return;
    const doc = global.document;
    if (!doc || typeof doc.startViewTransition !== "function" || prefersReducedMotion()) {
      mutate();
      return;
    }

    const origin = revealOrigin(source);
    const width = Number(global.innerWidth) || 0;
    const height = Number(global.innerHeight) || 0;
    const radius = Math.hypot(
      Math.max(origin.x, width - origin.x),
      Math.max(origin.y, height - origin.y)
    );
    const root = doc.documentElement;
    if (!root || !root.style || typeof root.style.setProperty !== "function") {
      mutate();
      return;
    }
    root.style.setProperty("--theme-reveal-x", origin.x + "px");
    root.style.setProperty("--theme-reveal-y", origin.y + "px");
    root.style.setProperty("--theme-reveal-r", Math.ceil(radius) + "px");

    // Блокируем кнопки до старта: во время волны повторное нажатие не должно
    // запускать второй переход. Класс не меняет внешний вид — только клики.
    lockReveal();
    let transition = null;
    try {
      transition = doc.startViewTransition(function () {
        mutate();
      });
    } catch (error) {
      cleanupReveal();
      mutate();
      return;
    }

    // Страховка на случай, если `finished` не разрешится (отмена перехода,
    // скрытие вкладки): блокировка не должна остаться навсегда.
    revealTimer = global.setTimeout(cleanupReveal, REVEAL_MS + 400);
    const finished = transition && transition.finished;
    if (finished && typeof finished.then === "function") {
      finished.then(cleanupReveal, cleanupReveal);
    }
  }

  /**
   * Фактическая тема по системной схеме. Светлая при отсутствии
   * `matchMedia` (старые браузеры/заглушки), тёмная — при `no-preference`.
   */
  function systemTheme() {
    const mm = global.matchMedia;
    if (typeof mm !== "function") return "light";
    let query;
    try {
      query = mm("(prefers-color-scheme: dark)");
    } catch (error) {
      return "light";
    }
    if (!query || typeof query.matches !== "boolean") return "light";
    return query.matches ? "dark" : "light";
  }

  /** Фактическая тема для текущего режима: auto → системная. */
  function effectiveTheme() {
    const mode = store.state.ui.theme;
    return mode === "auto" ? systemTheme() : mode;
  }

  function apply() {
    const mode = store.state.ui.theme;
    const theme = effectiveTheme();
    const isLight = theme === "light";

    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", isLight ? "#eef3f9" : "#060a14");

    const label = LABELS[mode] || LABELS.dark;

    if (button) {
      // Режим `auto` — не «нажатая» кнопка: это третий выбор, а не переключатель.
      button.setAttribute("aria-pressed", mode === "light" ? "true" : "false");
      button.setAttribute("aria-label", "Переключить тему (" + label.title + ")");
      button.title = label.title + " · далее: " + label.next;
      if (icon) icon.textContent = label.icon;
    }

    // Кнопка темы «Пульта» получает свою SVG-иконку и те же подписи.
    // Иконок две: луна (тёмная) и солнце (светлая); при авто показываем
    // фактическую тему (effectiveTheme), а не третий значок.
    if (pultButton) {
      pultButton.setAttribute("aria-pressed", mode === "light" ? "true" : "false");
      pultButton.setAttribute("aria-label", "Переключить тему (" + label.title + ")");
      pultButton.title = label.title + " · далее: " + label.next;
      if (MR.pultIcons && typeof MR.pultIcons.set === "function") {
        const iconName = PULT_ICONS[theme] || PULT_ICONS.dark;
        // pultIcons.set обновляет data-pult-icon — пропускаем лишнюю перерисовку.
        if (pultButton.querySelector("[data-pult-icon]") &&
            pultButton.querySelector("[data-pult-icon]").getAttribute("data-pult-icon") !== iconName) {
          MR.pultIcons.set(pultButton.querySelector("[data-pult-icon]"), iconName);
        }
      }
    }
  }

  function toggle(payload) {
    if (revealing) return false;
    const mode = store.state.ui.theme;
    const index = ORDER.indexOf(mode);
    const next = ORDER[(index + 1) % ORDER.length];
    revealTheme(function () { store.setTheme(next); }, payload && payload.source);
    return true;
  }

  /**
   * Смена режима из настроек: тот же путь, что у кнопки, — с волной от
   * нажатого контрола (source необязателен).
   */
  function setMode(mode, source) {
    if (mode !== "dark" && mode !== "light" && mode !== "auto") return false;
    if (revealing) return false;
    if (store.state.ui.theme === mode) return false;
    revealTheme(function () { store.setTheme(mode); }, source);
    return true;
  }

  /**
   * Смена системной схемы при режиме `auto` применяет новую тему на лету.
   * Событие `ui` стора здесь не приходит (режим не менялся), поэтому акценты
   * фона пересчитываем явно — иначе светлый режим остался бы с тёмными
   * акцентами до следующего перерисовывания.
   */
  function onSchemeChange() {
    apply();
    if (MR.wallpaper && typeof MR.wallpaper.apply === "function") {
      MR.wallpaper.apply();
    }
  }

  function watchSystemScheme() {
    unwatchSystemScheme();
    if (typeof global.matchMedia !== "function") return;
    try {
      media = global.matchMedia("(prefers-color-scheme: dark)");
    } catch (error) {
      media = null;
      return;
    }
    if (!media || typeof media.addEventListener !== "function") return;
    mediaListener = onSchemeChange;
    media.addEventListener("change", mediaListener);
  }

  function unwatchSystemScheme() {
    if (media && mediaListener) {
      if (typeof media.removeEventListener === "function") {
        media.removeEventListener("change", mediaListener);
      }
    }
    media = null;
    mediaListener = null;
  }

  function init() {
    button = dom.$("#theme-toggle");
    icon = dom.$("#theme-icon");
    pultButton = dom.$("#pult-theme");
    if (button) MR.commands.register("ui:theme", toggle);

    watchSystemScheme();

    offUi = store.on("ui", apply);
    apply();
  }

  /** Снимает подписки стора и matchMedia; повторный init не удваивает их. */
  function dispose() {
    cleanupReveal();
    if (offUi) {
      offUi();
      offUi = null;
    }
    unwatchSystemScheme();
    button = null;
    icon = null;
    pultButton = null;
  }

  MR.themeUI = {
    init: init,
    dispose: dispose,
    apply: apply,
    /** Смена режима из настроек с волной от контрола. */
    setMode: setMode,
    /** Прямое переключение dark ↔ light (та же логика, что у кнопки). */
    toggle: toggle,
    /** Длительность волны, мс (для тестов/подсказок). */
    REVEAL_MS: REVEAL_MS,
    /** Режим из state (dark | light | auto). */
    mode: function () { return store.state.ui.theme; },
    /** Фактическая тема после учёта `auto` (dark | light). */
    effectiveTheme: effectiveTheme,
    /** Фактическая тема по системной схеме (без учёта режима). */
    systemTheme: systemTheme,
    /** Идёт ли сейчас волна смены темы (кнопки заблокированы). */
    isRevealing: function () { return revealing; },
  };
})(window);
