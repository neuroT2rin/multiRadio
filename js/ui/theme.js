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
  /** Идёт волна View Transition (новую поверх неё не запускаем). */
  let revealing = false;
  /** Номер волны: поздние `finished`/таймер прошлой волны игнорируются. */
  let revealSeq = 0;
  /** Страховочный таймер снятия блокировки, если `finished` не придёт. */
  let revealTimer = null;
  /**
   * Режим, выбранный повторными нажатиями во время волны. Не теряется:
   * применяется сразу после завершения текущей волны (очередь из последнего
   * выбора — быстрые toggle/setMode не блокируются и не мигают).
   */
  let pendingMode = null;
  let pendingSource = null;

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

  /**
   * Помечает идущую волну. Кнопки темы остаются активными (повторные
   * нажатия ставятся в очередь `pendingMode`); класс на <html> нужен CSS:
   * `css/newyear.css` ставит на паузу мерцание гирлянды и падение снега,
   * чтобы снимки «до» и «после» волны совпадали по фазе и декорации не
   * прыгали/не двоились на границе кругового клипа.
   */
  function lockReveal() {
    revealing = true;
    const root = document.documentElement;
    if (root && root.classList && typeof root.classList.add === "function") {
      root.classList.add("is-theme-revealing");
    }
  }

  /**
   * Завершает волну `token` (без аргумента — текущую принудительно, напр.
   * из dispose): снимает таймер, переменные и класс с <html>. Поздний
   * `finished`/таймер прошлой волны игнорируется по номеру — он не может
   * оборвать следующую волну. После освобождения применяется отложенный
   * пользовательский выбор (`flushPending`).
   */
  function cleanupReveal(token) {
    if (token !== undefined && token !== revealSeq) return;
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
    flushPending();
  }

  /**
   * Применяет последний выбор, сделанный во время волны: если он ещё не
   * совпадает с режимом в сторе — запускает следующую волну от того же
   * источника. Если пользователь вернулся к исходному режиму — ничего не
   * делает (лишнего перехода нет).
   */
  function flushPending() {
    if (revealing || pendingMode === null) return;
    const target = pendingMode;
    const source = pendingSource;
    pendingMode = null;
    pendingSource = null;
    if (store.state.ui.theme === target) return;
    revealTheme(function () { store.setTheme(target); }, source);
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
    // запускать параллельный переход. Класс не меняет внешний вид — только
    // ставит декор на паузу (см. lockReveal).
    lockReveal();
    const token = ++revealSeq;
    let transition = null;
    try {
      transition = doc.startViewTransition(function () {
        mutate();
      });
    } catch (error) {
      pendingMode = null;
      pendingSource = null;
      cleanupReveal(token);
      mutate();
      return;
    }

    // Страховка на случай, если `finished` не разрешится (отмена перехода,
    // скрытие вкладки): волна не должна остаться навсегда.
    revealTimer = global.setTimeout(function () { cleanupReveal(token); }, REVEAL_MS + 400);
    const finished = transition && transition.finished;
    if (finished && typeof finished.then === "function") {
      finished.then(function () { cleanupReveal(token); }, function () { cleanupReveal(token); });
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

  /**
   * Единая точка запроса режима. Если сейчас идёт волна, запрос не
   * отбрасывается: он запоминается как `pendingMode` (последний выбор
   * побеждает) и применяется после завершения текущей волны.
   * @returns {boolean} принят ли запрос (false — режим уже выбран/выбран ранее)
   */
  function requestMode(mode, source) {
    const target = pendingMode !== null ? pendingMode : store.state.ui.theme;
    if (target === mode) return false;
    if (revealing) {
      pendingMode = mode;
      pendingSource = source || null;
      return true;
    }
    revealTheme(function () { store.setTheme(mode); }, source);
    return true;
  }

  function toggle(payload) {
    // Быстрые повторные нажатия считаются от уже выбранного (отложенного)
    // режима: два клика подряд всегда возвращают исходную тему.
    const target = pendingMode !== null ? pendingMode : store.state.ui.theme;
    const index = ORDER.indexOf(target);
    const next = ORDER[(index + 1) % ORDER.length];
    return requestMode(next, payload && payload.source);
  }

  /**
   * Смена режима из настроек: тот же путь, что у кнопки, — с волной от
   * нажатого контрола (source необязателен). Во время волны выбор ставится
   * в очередь, а не игнорируется.
   */
  function setMode(mode, source) {
    if (mode !== "dark" && mode !== "light" && mode !== "auto") return false;
    return requestMode(mode, source);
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
    pendingMode = null;
    pendingSource = null;
    // Отложенные finished/таймеры прошлой волны больше не должны срабатывать.
    revealSeq += 1;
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
