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
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  /** Порядок цикла кнопки: тёмная → светлая (auto — только из настроек). */
  const ORDER = ["dark", "light"];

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

  function toggle() {
    const mode = store.state.ui.theme;
    const index = ORDER.indexOf(mode);
    const next = ORDER[(index + 1) % ORDER.length];
    store.setTheme(next);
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
    /** Режим из state (dark | light | auto). */
    mode: function () { return store.state.ui.theme; },
    /** Фактическая тема после учёта `auto` (dark | light). */
    effectiveTheme: effectiveTheme,
    /** Фактическая тема по системной схеме (без учёта режима). */
    systemTheme: systemTheme,
  };
})(window);
