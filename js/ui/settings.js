/**
 * ui/settings.js — настройки вида, раздел «Фон», импорт/экспорт и сброс данных.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const config = MR.config;
  const utils = MR.utils;

  let modal = null;
  let bgCheckbox = null;
  let bgLightenCheckbox = null;
  let modeSelect = null;
  let miniModeSelect = null;
  let layoutSelect = null;
  let themeSelect = null;
  let panelOpacitySelect = null;
  let compatCheckbox = null;
  let bufferCheckbox = null;
  let bufferMinutesSelect = null;
  let autoHealthCheckbox = null;
  // B22: степень периодической проверки и интервал (сек).
  let autocheckModeBox = null;
  let autocheckIntervalInput = null;
  let fileInput = null;
  let restoreBackupBtn = null;
  let versionLabel = null;
  let storageLabel = null;
  let importModal = null;
  let importWarning = null;
  let importResolve = null;
  let dropZone = null;
  let dragDepth = 0;

  // Раздел «Качество» (F2): режим, лимит и ручной выбор источника.
  let qualityModeSelect = null;
  let qualityLimitRow = null;
  let qualityLimitSelect = null;
  let qualityManualBox = null;
  let qualityManualList = null;
  let qualityManualEmpty = null;

  // Область общей модалки «Настройки»: "general" | "layout". Выбор живёт
  // только в модуле (не в state и не в снимке); при открытии — «Общие».
  let activeScope = "general";

  // Раздел «Фон»: галерея пресетов и своих фонов.
  let bgGallery = null;
  let bgUrl = null;
  let bgName = null;
  let bgHint = null;

  const JSON_WARNING = "Нужен JSON-файл настроек или плейлист M3U/PLS/XSPF.";
  const BG_EMPTY_TEXT = "Свои фоны появятся здесь: вставьте ссылку ниже.";
  const BG_DEFAULT_LABEL = "Визуализация";
  const BG_DEFAULT_LABEL_PLAIN = "Без фона";

  function hasFiles(event) {
    const types = event.dataTransfer && event.dataTransfer.types;
    if (!types) return false;
    for (let i = 0; i < types.length; i += 1) {
      if (types[i] === "Files") return true;
    }
    return false;
  }

  function isJsonFile(file) {
    if (!file) return false;
    return /\.json$/i.test(file.name || "") || file.type === "application/json";
  }

  function isPlaylistFile(file) {
    if (!file) return false;
    const type = String(file.type || "").toLowerCase().split(";")[0].trim();
    return /\.(m3u8?|pls|xspf)$/i.test(file.name || "") ||
      type === "audio/x-mpegurl" || type === "audio/mpegurl" ||
      type === "application/vnd.apple.mpegurl" || type === "audio/x-scpls" ||
      type === "application/xspf+xml";
  }

  function pickSupportedFile(files) {
    if (!files || !files.length) return null;
    for (let i = 0; i < files.length; i += 1) {
      if (isJsonFile(files[i]) || isPlaylistFile(files[i])) return files[i];
    }
    return null;
  }

  /** Подсветка зоны импорта, пока файл ведут над открытыми настройками. */
  function updateDropHint(target) {
    if (!dropZone) return;
    const overModal = Boolean(modal && MR.modal.isOpen(modal) && target && modal.contains(target));
    dropZone.classList.toggle("is-dragover", overModal);
  }

  function clearDropHint() {
    if (dropZone) dropZone.classList.remove("is-dragover");
  }

  /** Сброс переноса: счётчик глубины и подсветка зоны импорта. */
  function resetDrag() {
    dragDepth = 0;
    clearDropHint();
  }

  function onDragEnter(event) {
    if (!hasFiles(event)) return;
    event.preventDefault();

    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    dragDepth += 1;
  }

  function onDragOver(event) {
    if (!hasFiles(event)) return;
    event.preventDefault();

    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    // Если dragenter потерялся при быстром движении — считаем, что файл уже над окном.
    if (dragDepth === 0) dragDepth = 1;
    updateDropHint(event.target);
  }

  function onDragLeave(event) {
    // relatedTarget === null — курсор ушёл за пределы окна.
    if (!event.relatedTarget) {
      resetDrag();
      return;
    }

    if (dragDepth === 0) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) clearDropHint();
  }

  function onDrop(event) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    resetDrag();

    // Пока открыт выбор режима импорта, новые файлы игнорируем.
    if (importModal && MR.modal.isOpen(importModal)) return;

    const file = pickSupportedFile(event.dataTransfer && event.dataTransfer.files);
    if (!file) {
      MR.toast.warning(JSON_WARNING);
      return;
    }

    handleFile(file);
  }

  function renderStorage() {
    if (!storageLabel) return;
    const bytes = MR.storage.size(config.storageKey);
    const status = MR.storage.status();
    let text;
    if (MR.storage.isAvailable()) {
      text = bytes > 0 ? utils.formatBytes(bytes) + " · localStorage" : "пусто · localStorage";
    } else {
      text = "в памяти · localStorage недоступен";
    }
    if (status.memoryKeys > 0) text += " · в памяти: " + status.memoryKeys;
    storageLabel.textContent = text;
  }

  function notifyMemoryFallback() {
    const notice = MR.storage.takeMemoryNotice();
    if (notice) MR.toast.info(notice);
  }

  function syncControls() {
    if (bgCheckbox) bgCheckbox.checked = Boolean(store.state.ui.bgEnabled);
    if (bgLightenCheckbox) bgLightenCheckbox.checked = store.state.ui.bgLighten !== false;
    if (modeSelect) modeSelect.value = store.state.ui.mode;
    if (miniModeSelect) miniModeSelect.value = store.state.ui.miniMode;
    if (layoutSelect) layoutSelect.value = store.state.ui.layout;
    if (themeSelect) themeSelect.value = store.state.ui.theme;
    if (panelOpacitySelect) panelOpacitySelect.value = store.state.ui.panelOpacity;
    if (compatCheckbox) compatCheckbox.checked = Boolean(store.state.ui.compatMode);

    const bufferEnabled = store.state.ui.bufferEnabled !== false;
    if (bufferCheckbox) bufferCheckbox.checked = bufferEnabled;
    if (bufferMinutesSelect) {
      bufferMinutesSelect.value = String(store.state.ui.bufferMinutes);
      bufferMinutesSelect.disabled = !bufferEnabled;
    }
    if (autoHealthCheckbox) autoHealthCheckbox.checked = store.state.ui.autoHealthCheck !== false;
    syncAutocheckControls();

    renderStorage();
  }

  /** B22: сегменты степени и поле интервала из store. */
  function syncAutocheckControls() {
    if (autocheckModeBox) {
      Array.prototype.forEach.call(
        autocheckModeBox.querySelectorAll("[data-autocheck-mode]"),
        function (button) {
          button.setAttribute(
            "aria-pressed",
            String(button.getAttribute("data-autocheck-mode") === store.state.ui.autocheckMode)
          );
        }
      );
    }
    if (autocheckIntervalInput) {
      autocheckIntervalInput.value = String(store.state.ui.autocheckIntervalSec);
      autocheckIntervalInput.disabled = store.state.ui.autocheckMode === "off";
    }
  }

  /* ------------------------------------------------------------------ */
  /* Области общей модалки: «Общие» и «Компоновка» (табы)               */
  /* ------------------------------------------------------------------ */

  function scopeTabs() {
    if (!modal) return [];
    return Array.prototype.slice.call(modal.querySelectorAll("[data-settings-scope-tab]"));
  }

  /** Показывает выбранную область: hidden у панелей, aria-selected у табов. */
  function applyScope(scope) {
    activeScope = scope === "layout" ? "layout" : "general";
    if (!modal) return;
    Array.prototype.forEach.call(scopeTabs(), function (tab) {
      const selected = tab.getAttribute("data-settings-scope-tab") === activeScope;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      tab.classList.toggle("is-active", selected);
    });
    Array.prototype.forEach.call(modal.querySelectorAll("[data-settings-scope]"), function (panel) {
      panel.hidden = panel.getAttribute("data-settings-scope") !== activeScope;
    });
  }

  function onScopeClick(event) {
    if (!modal || !event.target || typeof event.target.closest !== "function") return;
    const tab = event.target.closest("[data-settings-scope-tab]");
    if (!tab || !modal.contains(tab)) return;
    applyScope(tab.getAttribute("data-settings-scope-tab"));
  }

  function onScopeKeydown(event) {
    if (!modal || !event.target || typeof event.target.closest !== "function") return;
    const tab = event.target.closest("[data-settings-scope-tab]");
    if (!tab || !modal.contains(tab)) return;
    const tabs = scopeTabs();
    const index = tabs.indexOf(tab);
    if (index === -1) return;
    let next = -1;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;
    if (event.preventDefault) event.preventDefault();
    applyScope(tabs[next].getAttribute("data-settings-scope-tab"));
    if (typeof tabs[next].focus === "function") tabs[next].focus();
  }

  /* ------------------------------------------------------------------ */
  /* Раздел «Фон»: готовые фоны, свои ссылки и выбор                     */
  /* ------------------------------------------------------------------ */

  /** Подсказка под полями ввода — единственное место для ошибок раздела. */
  function setHint(text, isError) {
    if (!bgHint) return;
    bgHint.textContent = text == null ? "" : String(text);
    bgHint.classList.toggle("is-error", Boolean(isError) && Boolean(text));
  }

  /** Фоны в порядке показа: сначала пресеты, затем свои. */
  function listBackgrounds() {
    return typeof store.listBackgrounds === "function" ? store.listBackgrounds() : [];
  }

  /** Фон по id; null, если раздела «Фон» в сторе ещё нет. */
  function findBackground(id) {
    if (!id || typeof store.findBackground !== "function") return null;
    return store.findBackground(id) || null;
  }

  /** Подпись плитки: имя и, если известен, источник изображения. */
  function tileTitle(id, fallbackName) {
    const item = findBackground(id);
    const name = (item && item.name ? String(item.name) : "") || fallbackName || "Фон";
    const credit = item && item.credit ? String(item.credit) : "";
    return credit ? name + " · " + credit : name;
  }

  /**
   * §9: в компоновках без фоновой визуализации (capabilities().backgroundVisualizer
   * === false, «Пульт») дефолтная плитка — это однотонный основной фон, а не
   * живая визуализация, поэтому и подпись у неё нейтральная. Названия
   * компоновок не спрашиваем — только capabilities().
   */
  function backgroundVisualizerOff() {
    const layouts = MR.layouts;
    if (!layouts || typeof layouts.capabilities !== "function") return false;
    return layouts.capabilities().backgroundVisualizer === false;
  }

  /** Подпись дефолтной плитки для текущей компоновки. */
  function bgDefaultLabel() {
    return backgroundVisualizerOff() ? BG_DEFAULT_LABEL_PLAIN : BG_DEFAULT_LABEL;
  }

  /**
   * BUG[2]: при смене компоновки (store «ui» → layouts.apply) пересобираем
   * галерею, чтобы дефолтная плитка сменила подпись «Визуализация» ↔
   * «Без фона» без переоткрытия настроек.
   */
  function onUiLayoutChanged() {
    renderGallery();
    syncLayoutOptions();
  }

  /**
   * Ф2 «Свои компоновки»: список вариантов — из единого реестра
   * (`config.layouts`), а не из статической разметки. Подписи — из
   * `config.layoutLabels`; выбранное значение сохраняется при обновлении.
   * Статические «Пульт»/«Карточки» остаются в index.html для первого кадра.
   */
  function syncLayoutOptions() {
    if (!layoutSelect) return;
    const ids = Array.isArray(config.layouts) ? config.layouts.slice() : [];
    if (!ids.length) return;
    const labels = config.layoutLabels || {};
    const nodes = layoutSelect.querySelectorAll("option");
    const current = layoutSelect.value;
    const existing = Array.prototype.map.call(nodes, function (option) {
      return option.value;
    });
    if (existing.join("|") !== ids.join("|")) {
      layoutSelect.textContent = "";
      ids.forEach(function (id) {
        layoutSelect.appendChild(dom.el("option", {
          value: id,
          text: labels[id] || id,
        }));
      });
    } else {
      nodes.forEach(function (option) {
        if (labels[option.value]) option.textContent = labels[option.value];
      });
    }
    const active = store.state.ui.layout;
    const next = ids.indexOf(active) !== -1
      ? active
      : (ids.indexOf(current) !== -1 ? current : ids[0]);
    if (next) layoutSelect.value = next;
  }

  /**
   * Компоновка для секции новогодних настроек — из стора (общий модуль не
   * спрашивает активный адаптер и не знает названий компоновок). Секция
   * создаётся при открытии общей модалки, когда ui.layout уже актуален.
   */
  function currentLayoutId() {
    return store.state.ui.layout || "";
  }

  /**
   * Новогоднее оформление (сезон 1 декабря – 15 января): отдельная глава в
   * конце области «Компоновка» — только пока сезон активен. Секцию создаёт
   * MR.newyear; вне сезона он возвращает null, а прежнюю секцию снимает сам.
   * Секция редактирует только профиль своей компоновки
   * (state.ui.newyear.layouts[layoutId]): мастер + снег/гирлянда/плеер.
   */
  function ensureNewyearSettings() {
    if (!MR.newyear || typeof MR.newyear.createSettings !== "function") return;
    if (typeof MR.newyear.isActive === "function" && !MR.newyear.isActive()) return;
    const host = dom.$("#settings-panel-layout");
    if (!host) return;
    const layoutId = currentLayoutId();
    const existing = dom.$("#setting-newyear-settings");
    if (existing && existing.getAttribute("data-newyear-layout") === layoutId) return;
    const section = MR.newyear.createSettings({
      idPrefix: "setting-newyear",
      layoutId: layoutId,
      hint: "Праздничное оформление «Карточек»: снег, гирлянда под шапкой и украшение плеера. Доступно только с 1 декабря по 15 января.",
    });
    if (section) host.appendChild(section);
  }

  /** Обновляет выделение плиток без пересборки DOM (событие ui). */
  function syncSelection() {
    if (!bgGallery) return;
    const wallpaper = (store.state.ui && store.state.ui.wallpaper) || "";

    Array.prototype.forEach.call(bgGallery.querySelectorAll(".bg-tile__select"), function (select) {
      const id = select.dataset.backgroundId || "";
      const tile = select.closest(".bg-tile");
      const active = id === wallpaper;

      if (tile) tile.classList.toggle("is-active", active);
      select.setAttribute("aria-pressed", active ? "true" : "false");

      const nameNode = select.querySelector(".bg-tile__name");
      const fallback = nameNode ? nameNode.textContent : "";
      const title = id ? tileTitle(id, fallback) : bgDefaultLabel();

      select.title = title;
      select.setAttribute(
        "aria-label",
        id ? title : (backgroundVisualizerOff()
          ? "Без фона: однотонный основной фон"
          : "Без фона: визуализация")
      );
    });
  }

  /** Плитка «Без фона»: визуализация в «Карточках», однотонный фон в «Пульте». */
  function createDefaultTile() {
    const label = bgDefaultLabel();
    const select = dom.el("button", {
      type: "button",
      class: "bg-tile__select",
      dataset: { command: "background:select", backgroundId: "" },
      attrs: { "aria-pressed": "false" },
    },
      dom.el("span", { class: "bg-tile__preview" },
        dom.el("span", { class: "bg-tile__icon", text: "🌌", attrs: { "aria-hidden": "true" } })
      ),
      dom.el("span", { class: "bg-tile__name", text: label })
    );

    return dom.el("div", { class: "bg-tile bg-tile--default", role: "listitem" },
      select,
      dom.el("span", { class: "bg-tile__badge", text: "Выбран" })
    );
  }

  /** Плитка фона: превью, имя, бейдж выбора и действия для своих фонов. */
  function createGalleryTile(item) {
    const preview = dom.el("span", { class: "bg-tile__preview" });
    // tile — лёгкое превью 500 px; у своих фонов его нет, берём thumb/url.
    const src = item.tile || item.thumb || item.url || "";

    if (src) {
      preview.appendChild(dom.el("img", {
        src: src,
        alt: "",
        loading: "lazy",
        decoding: "async",
        attrs: { draggable: "false" },
      }));
    }

    const select = dom.el("button", {
      type: "button",
      class: "bg-tile__select",
      dataset: { command: "background:select", backgroundId: item.id },
      attrs: { "aria-pressed": "false" },
    },
      preview,
      dom.el("span", { class: "bg-tile__name", text: item.name || "Фон" })
    );

    const tile = dom.el("div", { class: "bg-tile", role: "listitem" },
      select,
      dom.el("span", { class: "bg-tile__badge", text: "Выбран" })
    );

    // Ссылкой можно поделиться любым фоном; удалить — только свой.
    const actions = dom.el("div", { class: "bg-tile__actions" },
      dom.el("button", {
        type: "button",
        class: "icon-btn icon-btn--sm bg-tile__share",
        text: "🔗",
        title: "Ссылка на фон",
        attrs: { "aria-label": "Ссылка на фон" },
        dataset: { command: "background:share", backgroundId: item.id },
      })
    );

    if (item.builtin === false) {
      actions.appendChild(dom.el("button", {
        type: "button",
        class: "icon-btn icon-btn--sm bg-tile__remove",
        text: "✕",
        title: "Удалить фон",
        attrs: { "aria-label": "Удалить фон" },
        dataset: { command: "background:remove", backgroundId: item.id },
      }));
    }

    tile.appendChild(actions);

    return tile;
  }

  /** Полная перерисовка галереи: пресеты, свои фоны, пустое состояние. */
  function renderGallery() {
    if (!bgGallery) return;

    // Пользовательские данные собираются через dom.el — без innerHTML.
    bgGallery.textContent = "";
    bgGallery.appendChild(createDefaultTile());

    let customCount = 0;
    listBackgrounds().forEach(function (item) {
      if (!item || !item.id) return;
      if (item.builtin === false) customCount += 1;
      bgGallery.appendChild(createGalleryTile(item));
    });

    if (customCount === 0) {
      bgGallery.appendChild(dom.el("div", { class: "bg-gallery__empty", text: BG_EMPTY_TEXT }));
    }

    syncSelection();
  }

  function selectBackground(payload) {
    const dataset = (payload && payload.dataset) || {};
    const id = dataset.backgroundId == null ? "" : dataset.backgroundId;
    if (typeof store.setWallpaper !== "function") return;
    store.setWallpaper(id);
  }

  function clearBackground() {
    if (typeof store.setWallpaper !== "function") return;
    store.setWallpaper("");
  }

  function addBackgroundFromInput() {
    if (!bgUrl || !bgName) return;

    const url = bgUrl.value.trim();
    const name = bgName.value.trim();

    if (!url) {
      setHint("Вставьте прямую ссылку на изображение.", true);
      bgUrl.focus();
      return;
    }

    if (typeof store.addBackground !== "function") {
      setHint("Раздел «Фон» пока недоступен.", true);
      return;
    }

    const result = store.addBackground({ url: url, name: name });

    if (!result || !result.ok) {
      const errors = (result && result.errors) || {};
      const firstError = errors.url || errors.name || errors.general || "Не удалось добавить фон.";
      setHint(firstError, true);
      MR.toast.error(firstError);
      return;
    }

    if (result.duplicate) {
      if (typeof store.setWallpaper === "function") store.setWallpaper(result.background.id);
      MR.toast.info("Этот фон уже есть в коллекции.");
      return;
    }

    bgUrl.value = "";
    bgName.value = "";
    setHint("");
    if (typeof store.setWallpaper === "function") store.setWallpaper(result.background.id);
    MR.toast.success("Фон добавлен.");
  }

  async function removeBackground(payload) {
    const dataset = (payload && payload.dataset) || {};
    const id = dataset.backgroundId || "";
    if (!id || typeof store.removeBackground !== "function") return;

    const item = findBackground(id);
    const name = item && item.name ? String(item.name) : "";
    const subject = name ? "Фон «" + name + "»" : "Фон";

    const confirmed = await MR.modal.confirm({
      title: "Удалить фон?",
      message: subject + " исчезнет из коллекции. Ссылка на изображение останется в интернете.",
      confirmLabel: "Удалить",
      cancelLabel: "Отмена",
      danger: true,
    });

    if (!confirmed) return;

    const result = store.removeBackground(id);
    if (result && result.ok) {
      MR.toast.success("Фон удалён.");
    } else {
      MR.toast.error("Не удалось удалить фон.");
    }
  }

  /** Enter в полях ссылки/названия добавляет фон, не отправляя форму. */
  function onBackgroundInputKeydown(event) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    MR.commands.run("background:add-url");
  }

  /**
   * Инициализация раздела «Фон».
   * Если галереи в разметке нет — тихо выходим, остальные настройки работают.
   */
  function initBackgrounds() {
    if (!bgGallery) return;

    MR.commands.registerMany({
      "background:select": selectBackground,
      "background:clear": clearBackground,
      "background:add-url": addBackgroundFromInput,
      "background:remove": removeBackground,
    });

    if (bgUrl) bgUrl.addEventListener("keydown", onBackgroundInputKeydown);
    if (bgName) bgName.addEventListener("keydown", onBackgroundInputKeydown);

    store.on("backgrounds", renderGallery);
    store.on("ui", onUiLayoutChanged);
    renderGallery();
  }

  function open() {
    // 3.18.8: общая панель могла быть открыта плавающей панелью «Пульта»
    // (MR.domHost, id settings-general); общей модалке она нужна на месте.
    if (MR.domHost && MR.domHost.isMounted("settings-general")) {
      MR.domHost.unmount("settings-general");
    }
    applyScope("general");
    syncControls();
    syncBackupButton();
    renderGallery();
    ensureNewyearSettings();
    syncQualityControls();
    notifyMemoryFallback();
    MR.modal.open(modal);
  }

  function downloadFile(text, filename, type) {
    const blob = new Blob([text], { type: type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const date = new Date().toISOString().slice(0, 10);

    link.href = url;
    link.download = filename.replace("{date}", date);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function downloadJson(data) {
    downloadFile(
      JSON.stringify(data, null, 2),
      "multiradio-settings-{date}.json",
      "application/json"
    );
  }

  function exportSettings() {
    const data = store.exportData();
    data.exportedAt = new Date().toISOString();
    downloadJson(data);
    renderStorage();
    MR.toast.success("Настройки экспортированы в JSON-файл.");
  }

  function exportPlaylist() {
    if (!MR.playlist) return;

    const stations = store.getPanelStations().filter(function (station) {
      return store.getPlaybackSources(station).length > 0;
    });
    if (!stations.length) {
      MR.toast.info("Нет станций с источниками для экспорта.");
      return;
    }

    downloadFile(
      MR.playlist.toM3u(stations),
      "multiradio-playlist-{date}.m3u",
      "audio/x-mpegurl;charset=utf-8"
    );
    MR.toast.success(
      "Плейлист M3U экспортирован: " + stations.length + " " +
      utils.pluralRu(stations.length, "station") + "."
    );
  }

  function exportXspf() {
    if (!MR.playlist || typeof MR.playlist.toXspf !== "function") return;

    const stations = store.getPanelStations().filter(function (station) {
      return store.getPlaybackSources(station).length > 0;
    });
    if (!stations.length) {
      MR.toast.info("Нет станций с источниками для экспорта.");
      return;
    }

    downloadFile(
      MR.playlist.toXspf(stations),
      "multiradio-playlist-{date}.xspf",
      "application/xspf+xml"
    );
    MR.toast.success(
      "Плейлист XSPF экспортирован: " + stations.length + " " +
      utils.pluralRu(stations.length, "station") + "."
    );
  }

  function askImportMode(preview) {
    return new Promise(function (resolve) {
      importResolve = resolve;

      if (importWarning) {
        const stations = preview.stations;
        const groups = preview.groups;
        let text =
          "В файле: " + stations.total + " " + utils.pluralRu(stations.total, "station") +
          " и " + groups.total + " " + utils.pluralRu(groups.total, "group") + ". " +
          "Сейчас сохранено: " + preview.current.stations + " " +
          utils.pluralRu(preview.current.stations, "station") + " и " +
          preview.current.groups + " " + utils.pluralRu(preview.current.groups, "group") + ".\n" +
          "При объединении добавится станций: " + stations.added +
          (stations.duplicates ? ", совпадут с текущими: " + stations.duplicates : "") +
          (stations.invalid ? ", без имени/потока: " + stations.invalid : "") +
          (stations.limited ? ", не влезут в лимит: " + stations.limited : "") +
          "; групп новых: " + groups.added + ", сольются: " + groups.merged + ".";
        const extras = [];
        if (preview.favorites) extras.push("избранных: " + preview.favorites);
        if (preview.recent) extras.push("недавних: " + preview.recent);
        if (preview.customPresets) extras.push("своих пресетов: " + preview.customPresets);
        if (preview.backgrounds) extras.push("фонов: " + preview.backgrounds);
        if (extras.length) text += "\nВ файле также " + extras.join(", ") + ".";
        text += "\n«Заменить» применит файл целиком вместо текущих данных; перед заменой сохраняется резервная копия — её можно вернуть в настройках.";
        importWarning.textContent = text;
      }

      MR.modal.open(importModal);
    });
  }

  function settleImport(mode) {
    const resolve = importResolve;
    importResolve = null;

    if (importModal) MR.modal.close(importModal);
    if (resolve) resolve(mode);
  }

  /**
   * Операция отменена: резервную копию не удалось записать на диск.
   * Вместо тихого провала объясняем причину и предлагаем скачать текущий JSON.
   */
  function notifyBackupUnpersisted() {
    syncBackupButton();
    MR.toast.show(
      "Операция отменена: резервную копию не удалось записать на диск " +
      "(localStorage недоступен или переполнен), поэтому данные не тронуты. " +
      "Скачайте текущий JSON, чтобы сохранить их вручную.",
      {
        type: "warning",
        timeout: 12000,
        action: {
          label: "Скачать текущий JSON",
          onClick: function () { exportSettings(); },
        },
      }
    );
  }

  /**
   * Импорт применён, но основной ключ остался в памяти: правки переживут
   * только текущую сессию. Предлагаем скачать итоговый JSON (после импорта).
   */
  function notifyImportInMemory(result) {
    const summary = result.mode === "merge"
      ? "Объединено: +" + result.counts.stations + " " +
        utils.pluralRu(result.counts.stations, "station") +
        ", групп: " + result.counts.groups + "."
      : "Заменено: " + result.counts.stations + " " +
        utils.pluralRu(result.counts.stations, "station") +
        ", " + result.counts.groups + " " + utils.pluralRu(result.counts.groups, "group") + ".";
    MR.toast.show(
      summary + " Записать результат на диск не удалось (localStorage недоступен или " +
      "переполнен): правки живут только до перезагрузки страницы.",
      {
        type: "warning",
        timeout: 12000,
        action: {
          label: "Скачать итоговый JSON",
          onClick: function () { exportSettings(); },
        },
      }
    );
  }

  /* ---- T2: конфликт двух вкладок ---- */

  /**
   * Конфликт данных двух вкладок: другая вкладка изменила коллекцию, и эта
   * тоже. Приходит событием `notice` с флагом tabConflict из store. Тост с
   * кнопкой («Перечитать») — как у «Вернуть» после удаления. Закрытие без
   * выбора лишь подавляет спам до новой ревизии диска, состояние не меняется;
   * любой выбор — ровно одна запись, без циклов сохранений.
   */
  function notifyTabConflict(notice) {
    MR.toast.show(
      notice.message,
      {
        type: "warning",
        // Пока выбор не сделан, тост не исчезает сам: данные на кону.
        timeout: 0,
        action: {
          label: "Перечитать",
          onClick: function () {
            const result = store.resolveTabConflictChoice("reload");
            if (result.ok) {
              renderGallery();
              syncBackupButton();
              renderStorage();
              MR.toast.success("Коллекция перечитана с диска.");
            } else {
              MR.toast.error("Конфликт уже разрешён.");
            }
          },
        },
      }
    );
    // Контракт MR.toast — одна action-кнопка на тост, поэтому экспорт
    // предлагается соседним info-тостом.
    MR.toast.show(
      "Или скачайте мою копию коллекции, чтобы не потерять локальные изменения.",
      {
        type: "info",
        timeout: 0,
        action: {
          label: "Скачать мою копию JSON",
          onClick: function () {
            store.resolveTabConflictChoice("export");
            exportSettings();
          },
        },
      }
    );
  }

  function initTabConflictListener() {
    store.on("notice", function (notice) {
      if (!notice || !notice.tabConflict) return;
      notifyTabConflict(notice);
    });
  }

  function importJsonData(data) {
    const version = Number(data && data.version);
    if (version !== 1 && version !== 2) {
      MR.toast.error("Неподдерживаемая версия файла: " + ((data && data.version) || "—"));
      return Promise.resolve();
    }

    const preview = store.previewImport(data);
    if (!preview.ok) {
      MR.toast.error(preview.error || "Файл не похож на настройки.");
      return Promise.resolve();
    }

    return askImportMode(preview).then(function (mode) {
      if (!mode) return;

      const result = store.importData(data, { mode });
      if (!result.ok) {
        if (result.reason === "backup-unpersisted") {
          notifyBackupUnpersisted();
          return;
        }
        MR.toast.error("Импорт не выполнен: " + result.error);
        return;
      }

      renderStorage();
      syncBackupButton();

      // Запись прошла, но только в память: не притворяемся, что всё сохранено.
      if (result.persisted === false) {
        notifyImportInMemory(result);
        return;
      }

      if (mode === "merge") {
        MR.toast.success(
          "Объединено: +" + result.counts.stations + " " +
          utils.pluralRu(result.counts.stations, "station") + ", групп: " +
          result.counts.groups + "."
        );
      } else {
        MR.toast.success(
          "Заменено: " + result.counts.stations + " " +
          utils.pluralRu(result.counts.stations, "station") + ", " +
          result.counts.groups + " " + utils.pluralRu(result.counts.groups, "group") + "."
        );
      }
    });
  }

  function finishPlaylistImport(result) {
    renderStorage();
    const skippedTotal = result.skipped + result.failed;

    if (result.added > 0) {
      let message = "Из плейлиста добавлено " + result.added + " " +
        utils.pluralRu(result.added, "station") + ".";
      if (skippedTotal > 0) message += " Пропущено: " + skippedTotal + ".";
      MR.toast.success(message);
      return;
    }

    if (result.failed > 0) {
      MR.toast.warning("Станции из плейлиста не добавлены: проверьте названия и лимит коллекции.");
      return;
    }

    MR.toast.info("Все станции из плейлиста уже есть в коллекции.");
  }

  function addParsedPlaylist(parsed) {
    const counts = MR.playlist.importEntries(parsed.entries);
    finishPlaylistImport({
      added: counts.added,
      skipped: counts.skipped + (parsed.skipped || 0),
      failed: counts.failed,
    });
  }

  function handlePlaylistText(text, filename) {
    if (!MR.playlist) {
      MR.toast.error("Импорт плейлистов недоступен.");
      return;
    }

    const parsed = MR.playlist.parse(text, filename);
    if (!parsed.ok) {
      MR.toast.error(parsed.error || "Не удалось разобрать плейлист.");
      return;
    }
    addParsedPlaylist(parsed);
  }

  function handleJsonText(text) {
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (error) {
      // Файл без расширения .json, но с содержимым плейлиста, тоже принимаем.
      if (MR.playlist) {
        const parsed = MR.playlist.parse(text, "");
        if (parsed.ok) {
          addParsedPlaylist(parsed);
          return;
        }
      }
      MR.toast.error("Файл не похож на JSON или плейлист: " + error.message);
      return;
    }

    return importJsonData(data);
  }

  function handleFile(file) {
    if (!file) return;

    const reader = new FileReader();

    reader.onload = function (event) {
      const text = String(event.target.result);
      if (isPlaylistFile(file)) {
        handlePlaylistText(text, file.name || "");
        return;
      }
      handleJsonText(text);
    };

    reader.onerror = function () {
      MR.toast.error("Не удалось прочитать файл.");
    };

    reader.readAsText(file);
  }

  function syncBackupButton() {
    if (!restoreBackupBtn) return;
    const info = typeof store.getBackupInfo === "function" ? store.getBackupInfo() : null;
    restoreBackupBtn.disabled = !info;
    if (info) {
      let when = "";
      try {
        when = new Date(info.savedAt).toLocaleString("ru-RU");
      } catch (error) {
        when = String(info.savedAt);
      }
      restoreBackupBtn.title = "Копия от " + when + " · станций: " + info.stationCount +
        " · групп: " + info.groupCount;
      restoreBackupBtn.setAttribute("aria-label", "Восстановить резервную копию от " + when);
    } else {
      restoreBackupBtn.title = "Копия появится после сброса, замены импортом или возврата стандартных станций";
      restoreBackupBtn.setAttribute("aria-label", "Восстановить резервную копию (пока нет)");
    }
  }

  async function restoreBackup() {
    if (!store.hasBackup || !store.hasBackup()) {
      MR.toast.info("Резервной копии пока нет.");
      return;
    }
    const confirmed = await MR.modal.confirm({
      title: "Восстановить резервную копию?",
      message: "Текущие станции, группы, избранное и настройки будут заменены сохранённой копией.",
      confirmLabel: "Восстановить",
      cancelLabel: "Отмена",
      danger: true,
    });
    if (!confirmed) return;

    if (store.state.playback.stationId) MR.audio.stop();
    const result = store.restoreBackup();
    if (!result || !result.ok) {
      MR.toast.error((result && result.error) || "Не удалось восстановить резервную копию.");
      return;
    }
    syncControls();
    renderStorage();
    syncBackupButton();
    MR.toast.success("Резервная копия восстановлена.");
  }

  async function resetAll() {
    const confirmed = await MR.modal.confirm({
      title: "Сбросить всё?",
      message: "Будут удалены добавленные станции, группы, избранное и настройки звука. Вернутся восемь стандартных станций. Перед сбросом сохраняется резервная копия — её можно вернуть.",
      confirmLabel: "Сбросить",
      cancelLabel: "Отмена",
      danger: true,
    });

    if (!confirmed) return;

    const result = store.resetAll();
    if (!result || !result.ok) {
      notifyBackupUnpersisted();
      return;
    }
    syncControls();
    syncBackupButton();
    MR.toast.success("Настройки сброшены к стандартным.");
  }

  async function restoreStations() {
    const confirmed = await MR.modal.confirm({
      title: "Вернуть стандартные станции?",
      message: "Список станций будет заменён восемью встроенными. Свои станции будут удалены, группы и избранное сохранятся, если их станции остались. Перед заменой сохраняется резервная копия.",
      confirmLabel: "Вернуть станции",
      cancelLabel: "Отмена",
      danger: false,
    });

    if (!confirmed) return;

    const result = store.restoreDefaultStations();
    if (!result || !result.ok) {
      notifyBackupUnpersisted();
      return;
    }
    renderStorage();
    syncBackupButton();
    MR.toast.success("Стандартный список восстановлен.");
  }

  /* ------------------------------------------------------------------------
     Качество и экономия трафика (F2)
     ------------------------------------------------------------------------ */

  /**
   * Синхронизирует контролы раздела «Качество» со state: режим, лимит
   * и список источников текущей станции для ручного выбора.
   */
  function syncQualityControls() {
    if (!qualityModeSelect) return;
    const quality = store.state.ui.quality;

    qualityModeSelect.value = quality.mode;

    if (qualityLimitRow) {
      qualityLimitRow.hidden = quality.mode !== "limit";
    }
    if (qualityLimitSelect) {
      const shown = quality.limitKbps || 128;
      qualityLimitSelect.value = String(shown);
      if (quality.mode === "limit" && quality.limitKbps > 0) {
        // Нестандартный лимит (из импорта) добавляется в список на лету.
        const known = Array.prototype.some.call(qualityLimitSelect.options, function (option) {
          return Number(option.value) === quality.limitKbps;
        });
        if (!known) {
          const option = document.createElement("option");
          option.value = String(quality.limitKbps);
          option.textContent = quality.limitKbps + " kbps";
          qualityLimitSelect.appendChild(option);
        }
        qualityLimitSelect.value = String(quality.limitKbps);
      }
    }

    if (qualityManualBox) {
      qualityManualBox.hidden = quality.mode !== "manual";
      if (quality.mode === "manual") renderQualityManual();
    }
  }

  /** Список источников текущей станции с радио-кнопками для ручного выбора. */
  function renderQualityManual() {
    if (!qualityManualList || !qualityManualEmpty) return;
    const station = store.getCurrentStation();
    const quality = store.state.ui.quality;

    qualityManualList.textContent = "";
    if (!station) {
      qualityManualList.hidden = true;
      qualityManualEmpty.hidden = false;
      return;
    }

    const sources = store.getStationSources(station);
    if (!sources.length) {
      qualityManualList.hidden = true;
      qualityManualEmpty.hidden = false;
      return;
    }

    qualityManualList.hidden = false;
    qualityManualEmpty.hidden = true;

    const health = store.getHealth(station.id);
    const probes = health && Array.isArray(health.sources) ? health.sources : [];

    sources.forEach(function (source, index) {
      const probe = probes[index];
      const checked = quality.manualUrl === source.url;
      const bitrate = utils.formatBitrate(source.bitrate);
      const healthState = !probe ? "unknown" : (probe.ok ? "online" : "offline");

      const label = dom.el("label", {
        class: "quality-source" + (checked ? " is-selected" : ""),
      },
        dom.el("input", {
          type: "radio",
          name: "quality-manual-source",
          value: source.url,
          checked: checked || null,
        }),
        dom.el("span", { class: "quality-source__bitrate", text: bitrate }),
        dom.el("span", { class: "quality-source__url mono", text: source.url }),
        dom.el("span", {
          class: "health-dot",
          "data-health": healthState,
          role: "img",
          title: !probe ? "Ещё не проверялся" : (probe.ok ? "Источник отвечает" : "Источник не отвечает"),
          "aria-label": !probe ? "Ещё не проверялся" : (probe.ok ? "Источник отвечает" : "Источник не отвечает"),
        })
      );

      const input = label.querySelector("input");
      if (input) {
        input.addEventListener("change", function () {
          if (!input.checked) return;
          const applied = store.setQuality({ mode: "manual", manualUrl: source.url });
          if (!applied.manualUrl) {
            MR.toast.error("Не удалось выбрать источник: адрес больше не принадлежит станции.");
            syncQualityControls();
            return;
          }
          syncQualityControls();
          MR.toast.info("Ручной источник выбран: " + bitrate + ".");
        });
      }

      qualityManualList.appendChild(label);
    });
  }

  function init() {
    modal = dom.$("#modal-settings");
    bgCheckbox = dom.$("#setting-bg");
    bgLightenCheckbox = dom.$("#setting-bg-lighten");
    modeSelect = dom.$("#setting-mode");
    miniModeSelect = dom.$("#setting-mini-mode");
    layoutSelect = dom.$("#setting-layout");
    themeSelect = dom.$("#setting-theme");
    panelOpacitySelect = dom.$("#setting-panel-opacity");
    compatCheckbox = dom.$("#setting-compat");
    bufferCheckbox = dom.$("#setting-buffer");
    bufferMinutesSelect = dom.$("#setting-buffer-minutes");
    autoHealthCheckbox = dom.$("#setting-auto-health");
    autocheckModeBox = dom.$("#setting-autocheck-mode");
    autocheckIntervalInput = dom.$("#setting-autocheck-interval");
    qualityModeSelect = dom.$("#setting-quality-mode");
    qualityLimitRow = dom.$("#setting-quality-limit-row");
    qualityLimitSelect = dom.$("#setting-quality-limit");
    qualityManualBox = dom.$("#setting-quality-manual");
    qualityManualList = dom.$("#setting-quality-manual-list");
    qualityManualEmpty = dom.$("#setting-quality-manual-empty");
    fileInput = dom.$("#import-file");
    restoreBackupBtn = dom.$("#restore-backup");
    versionLabel = dom.$("#settings-version");
    storageLabel = dom.$("#settings-storage");
    importModal = dom.$("#modal-import");
    importWarning = dom.$("#import-warning");
    dropZone = dom.$("#import-drop");
    bgGallery = dom.$("#bg-gallery");
    bgUrl = dom.$("#bg-url");
    bgName = dom.$("#bg-name");
    bgHint = dom.$("#bg-hint");
    if (!modal) return;

    modal.addEventListener("click", onScopeClick);
    modal.addEventListener("keydown", onScopeKeydown);

    // Единый глобальный путь: JSON можно бросить в любое место окна.
    document.addEventListener("dragenter", onDragEnter);
    document.addEventListener("dragover", onDragOver);
    document.addEventListener("dragleave", onDragLeave);
    document.addEventListener("drop", onDrop);

    if (importModal) {
      const cancel = dom.$("#import-cancel");
      const merge = dom.$("#import-merge");
      const replace = dom.$("#import-replace");
      const backdrop = importModal.querySelector(".modal__backdrop");

      if (cancel) cancel.addEventListener("click", function () { settleImport(null); });
      if (merge) merge.addEventListener("click", function () { settleImport("merge"); });
      if (replace) replace.addEventListener("click", function () { settleImport("replace"); });
      if (backdrop) backdrop.addEventListener("click", function () { settleImport(null); });
      importModal.addEventListener("keydown", function (event) {
        if (event.key === "Escape") settleImport(null);
      });
    }

    MR.commands.registerMany({
      // В «Пультах» общая команда открывает собственные настройки представления.
      // Старое окно «Карточек» остаётся доступно как расширенные настройки.
      // T13: поверхность выбирает маршрут активного адаптера.
      "settings:open": function () {
        if (MR.layouts && typeof MR.layouts.route === "function" &&
            MR.layouts.route("openSettings")) return;
        open();
      },
      "settings:open-legacy": open,
      "settings:export": exportSettings,
      "playlist:export": exportPlaylist,
      "playlist:export-xspf": exportXspf,
      "settings:import": function () {
        if (fileInput) fileInput.click();
      },
      "settings:reset": resetAll,
      "settings:restore-stations": restoreStations,
      "settings:restore-backup": restoreBackup,
    });

    if (versionLabel) versionLabel.textContent = config.version;

    if (bgCheckbox) {
      bgCheckbox.addEventListener("change", function () {
        store.setBgEnabled(bgCheckbox.checked);
      });
    }

    if (bgLightenCheckbox) {
      bgLightenCheckbox.addEventListener("change", function () {
        store.setBgLighten(bgLightenCheckbox.checked);
      });
    }

    if (modeSelect) {
      modeSelect.addEventListener("change", function () {
        store.setVisualizerMode(modeSelect.value);
      });
    }

    // Визуализация потока (мини-визуализатор «Карточек», ui.miniMode, B13).
    if (miniModeSelect) {
      miniModeSelect.addEventListener("change", function () {
        store.setMiniMode(miniModeSelect.value);
      });
    }

    if (layoutSelect) {
      // Ф2: варианты и подписи — из единого реестра (config.layouts/labels),
      // включая установленные пользовательские компоновки.
      syncLayoutOptions();
      const applyLayoutChoice = function (requested) {
        // Панель, из которой переключили компоновку, гаснет МГНОВЕННО — до
        // старта пространственного перехода: иначе модалка/плавающая панель
        // висит поверх уменьшающейся поверхности и затемняет эффект. Это
        // либо общая модалка настроек, либо плавающая панель «Общие
        // настройки» «Пульта» (сюда переносится #settings-panel-general):
        // берём ближайший открытый .modal, не завязываясь на его id.
        const host = layoutSelect.closest ? layoutSelect.closest(".modal") : null;
        if (host && MR.modal && typeof MR.modal.isOpen === "function" &&
            MR.modal.isOpen(host)) {
          MR.modal.close(host, { reason: "layout-switch" });
        }
        const applied = store.setLayout(requested);
        const loader = MR.layoutLoader;
        const custom = Boolean(loader && typeof loader.isCustomLayout === "function" &&
          loader.isCustomLayout(requested));
        if (custom && typeof loader.announceActivation === "function") {
          loader.announceActivation(requested);
        }
        // T14: адаптер может отменить переключение (например, редактор группы
        // не дал себя закрыть). Silent-откат не эмитит «ui», поэтому сам
        // контрол возвращаем к фактической компоновке вручную. Переход
        // компоновки идёт 1400 мс (отъезд → пауза → смена → приближение) и
        // применяет адаптер в нижней точке, поэтому проверяем/тостим после
        // его завершения (whenIdle) — иначе отмена
        // редактором группы успела бы показать ложный тост.
        const report = function () {
          if (store.state.ui.layout !== requested) {
            layoutSelect.value = store.state.ui.layout;
            return;
          }
          if (applied && config.layoutLabels[applied]) {
            // Для своей компоновки тост показывает загрузчик (после перехода и
            // только если активация не откатилась) — второй не нужен.
            if (custom) return;
            MR.toast.info("Компоновка: «" + config.layoutLabels[applied] + "».");
          }
        };
        if (MR.layoutTransition && typeof MR.layoutTransition.whenIdle === "function") {
          MR.layoutTransition.whenIdle(report);
        } else {
          report();
        }
      };
      layoutSelect.addEventListener("change", function () {
        const requested = layoutSelect.value;
        const loader = MR.layoutLoader;
        // 3.23.2: перед переходом на импортированную компоновку спрашиваем
        // подтверждение. Отмена возвращает контрол к фактической компоновке,
        // панель остаётся открытой, ничего не активируется.
        if (loader && typeof loader.isCustomLayout === "function" &&
            typeof loader.confirmActivation === "function" &&
            loader.isCustomLayout(requested)) {
          Promise.resolve(loader.confirmActivation(requested)).then(function (confirmed) {
            if (!confirmed) {
              layoutSelect.value = store.state.ui.layout;
              return;
            }
            applyLayoutChoice(requested);
          }, function () {
            layoutSelect.value = store.state.ui.layout;
          });
          return;
        }
        applyLayoutChoice(requested);
      });
    }

    // Тема — общая настройка (ui.theme): та же точка входа, что у кнопки
    // шапки, поэтому сохраняется круговая волна переключения.
    if (themeSelect) {
      themeSelect.addEventListener("change", function () {
        if (MR.themeUI && typeof MR.themeUI.setMode === "function") {
          MR.themeUI.setMode(themeSelect.value, themeSelect);
        } else {
          store.setTheme(themeSelect.value);
        }
      });
    }

    if (panelOpacitySelect) {
      // Подписи — из единого места (config.panelOpacityLabels).
      Array.prototype.forEach.call(panelOpacitySelect.options, function (option) {
        if (config.panelOpacityLabels[option.value]) {
          option.textContent = config.panelOpacityLabels[option.value];
        }
      });
      panelOpacitySelect.addEventListener("change", function () {
        store.setPanelOpacity(panelOpacitySelect.value);
      });
    }

    if (compatCheckbox) {
      compatCheckbox.addEventListener("change", function () {
        store.setCompatMode(compatCheckbox.checked);
        MR.toast.info(
          compatCheckbox.checked
            ? "Режим совместимости включён: звук без Web Audio."
            : "Режим совместимости выключен: эквалайзер и спектр вернутся при следующем запуске потока."
        );
      });
    }

    if (bufferCheckbox) {
      bufferCheckbox.addEventListener("change", function () {
        const enabled = store.setBufferEnabled(bufferCheckbox.checked);
        if (bufferMinutesSelect) bufferMinutesSelect.disabled = !enabled;
        MR.toast.info(
          enabled
            ? "Буфер эфира включён: храним последние " + store.state.ui.bufferMinutes + " мин."
            : "Буфер эфира выключен: память освобождена."
        );
      });
    }

    if (bufferMinutesSelect) {
      bufferMinutesSelect.addEventListener("change", function () {
        store.setBufferMinutes(Number(bufferMinutesSelect.value));
      });
    }

    if (autoHealthCheckbox) {
      autoHealthCheckbox.addEventListener("change", function () {
        const enabled = store.setAutoHealthCheck(autoHealthCheckbox.checked);
        if (!enabled) {
          MR.toast.info("Автопроверка в фоне выключена: новая станция всё равно проверяется при добавлении.");
        } else {
          MR.toast.info("Автопроверка в фоне включена: непроверенные станции проверяются при старте, возврате на вкладку и восстановлении сети.");
        }
      });
    }

    if (autocheckModeBox) {
      // B22: сегментированный выбор степени периодической проверки.
      autocheckModeBox.addEventListener("click", function (event) {
        const button = event.target.closest
          ? event.target.closest("[data-autocheck-mode]")
          : null;
        if (!button || !autocheckModeBox.contains(button)) return;
        const applied = store.setAutocheckMode(button.getAttribute("data-autocheck-mode"));
        if (applied !== button.getAttribute("data-autocheck-mode")) return;
        if (applied === "off") {
          MR.toast.info("Периодическая проверка отключена: непроверенные видимые станции проверяются сразу.");
        } else if (applied === "all") {
          MR.toast.info("Абсолютная проверка: все станции проверяются каждые " + store.state.ui.autocheckIntervalSec + " сек.");
        } else {
          MR.toast.info("Относительная проверка: видимые станции проверяются каждые " + store.state.ui.autocheckIntervalSec + " сек.");
        }
      });
    }

    if (autocheckIntervalInput) {
      // B22: интервал периодической проверки, сек (10..600, шаг 5).
      const applyInterval = function () {
        const applied = store.setAutocheckIntervalSec(autocheckIntervalInput.value);
        if (String(applied) !== autocheckIntervalInput.value) {
          autocheckIntervalInput.value = String(applied);
        }
      };
      autocheckIntervalInput.addEventListener("change", applyInterval);
      // input — живое обновление поля, запись — по change (и Enter).
      autocheckIntervalInput.addEventListener("input", function () {
        if (autocheckIntervalInput.value === "") return;
        const numeric = Number(autocheckIntervalInput.value);
        if (!Number.isFinite(numeric)) return;
      });
      autocheckIntervalInput.addEventListener("blur", applyInterval);
    }

    if (qualityModeSelect) {
      qualityModeSelect.addEventListener("change", function () {
        const mode = qualityModeSelect.value;
        const patch = { mode: mode };
        // Первый вход в «Лимит»: если лимита ещё нет — берём текущий выбор
        // select (по умолчанию 128), чтобы режим не был «пустым».
        if (mode === "limit" && !store.state.ui.quality.limitKbps && qualityLimitSelect) {
          patch.limitKbps = Number(qualityLimitSelect.value) || 128;
        }
        const applied = store.setQuality(patch);
        syncQualityControls();
        if (applied.mode === "auto") {
          MR.toast.info("Качество: «Лучшее» — источники пробуются по убыванию битрейта, как раньше.");
        } else if (applied.mode === "limit") {
          MR.toast.info(
            "Качество: лимит " + applied.limitKbps + " kbps — источники выше лимита идут последними."
          );
        } else {
          MR.toast.info("Качество: ручной выбор источника — он будет включаться первым, пока доступен.");
        }
      });
    }

    if (qualityLimitSelect) {
      qualityLimitSelect.addEventListener("change", function () {
        const applied = store.setQuality({ mode: "limit", limitKbps: Number(qualityLimitSelect.value) });
        syncQualityControls();
        MR.toast.info("Лимит качества: " + applied.limitKbps + " kbps.");
      });
    }

    if (fileInput) {
      fileInput.addEventListener("change", function (event) {
        const file = event.target.files && event.target.files[0];
        handleFile(file);
        fileInput.value = "";
      });
    }

    store.on("ui", function () {
      if (bgCheckbox) bgCheckbox.checked = Boolean(store.state.ui.bgEnabled);
      if (modeSelect) modeSelect.value = store.state.ui.mode;
      if (miniModeSelect) miniModeSelect.value = store.state.ui.miniMode;
      if (layoutSelect) layoutSelect.value = store.state.ui.layout;
      if (themeSelect) themeSelect.value = store.state.ui.theme;
      if (panelOpacitySelect) panelOpacitySelect.value = store.state.ui.panelOpacity;
      if (compatCheckbox) compatCheckbox.checked = Boolean(store.state.ui.compatMode);
      if (bufferCheckbox) bufferCheckbox.checked = store.state.ui.bufferEnabled !== false;
      if (bufferMinutesSelect) {
        bufferMinutesSelect.value = String(store.state.ui.bufferMinutes);
        bufferMinutesSelect.disabled = store.state.ui.bufferEnabled === false;
      }
      if (autoHealthCheckbox) autoHealthCheckbox.checked = store.state.ui.autoHealthCheck !== false;
      syncAutocheckControls();
      syncQualityControls();
      syncSelection();
    });

    // Ручной выбор источника (F2): список живёт текущей станцией — обновляем
    // при её смене и при изменении health (точки).
    if (qualityManualList) {
      store.on("playback", function () {
        if (store.state.ui.quality.mode === "manual") renderQualityManual();
      });
      store.on("stations", function () {
        if (store.state.ui.quality.mode === "manual") renderQualityManual();
      });
      store.on("health", function () {
        if (store.state.ui.quality.mode === "manual") renderQualityManual();
      });
    }

    initBackgrounds();
    initTabConflictListener();
    syncControls();
    applyScope(activeScope);
    syncQualityControls();
    notifyMemoryFallback();
  }

  MR.settingsUI = {
    init: init,
    open: open,
    // BUG[2]: пересборка галереи при входе/выходе вкладки «Фон» «Пульта»
    // (перенос #bg-gallery) — подпись дефолтной плитки меняется по
    // capabilities().backgroundVisualizer без переоткрытия настроек.
    syncBackgrounds: renderGallery,
  };
})(window);
