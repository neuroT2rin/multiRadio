/**
 * ui/pult/index.js — контроллер «Пульта» (T11): только координация.
 * Слой и мобильная библиотека вынесены в Pult.panels/Pult.sidebar;
 * здесь — активация, навигация, зоны рендера, подписки и публичные точки
 * входа Pult.* (T17: без переходного фасада).
 */
(function (global) {
  "use strict";
  const MR = (global.MR = global.MR || {});
  const Pult = (MR.pult = MR.pult || {});
  const dom = MR.dom;
  const store = MR.store;
  const SEARCH_DEBOUNCE = 150;
  const ALL_ZONES = ["prefs", "heading", "toolbar", "library", "table", "player", "settings"];
  const panels = { equalizer: { node: "#panel-equalizer", title: "Эквалайзер", subtitle: "10 полос и предусиление" }, recordings: { node: "#panel-recordings", title: "Записи эфира", subtitle: "Личные копии фрагментов" }, info: { node: "#info-card", title: "Источники и сеть", subtitle: "Как приложение выбрало текущий поток" }, };
  /**
   * B21: «Настройки пульта», «Статистика» и «Записи» — состояния навигации
   * (scope), а не одноразовые панели. Слой #pult-panel-layer показывает их
   * контент, но открытием/закрытием владеет state.nav. У настроек и
   * статистики «Назад» нет (их закрывает другая категория или Esc);
   * у страницы записей кнопка «Назад» есть — как у редактора группы.
   */
  const PAGE_SCOPES = ["settings", "stats", "recordings"];
  let root = null, ctx = null, initialized = false, active = false, activating = false;
  let offs = [], panelHandle = null, panelKind = null, panelModal = null, documentKeydownHandler = null;
  /** Плавающая панель общего назначения (не из набора panels): id + spec. */
  let floatId = null, floatSpec = null;
  let tableRenderPending = false, healthRenderQueued = false, searchSeq = 0, uiSnapshot = null;
  let pageReturn = null, settingsTab = null;
  /** Последняя открытая «страница»: нужна, чтобы вернуть view после «Записей». */
  let lastPageScope = null;
  function nav() { return store.getNav(); }
  function isPageScope(scope) { return PAGE_SCOPES.indexOf(String(scope || "")) !== -1; }
  function pageLayerOpen() {
    if (!Pult.panels) return false;
    return PAGE_SCOPES.some(function (scope) { return Pult.panels.isOpen(scope); });
  }
  /**
   * 3.21.1: активный слой сейчас — именно «страница» (settings/stats/
   * recordings), а не поиск/редактор поверх неё. Нужен Esc: scope ещё может
   * быть страничным, пока верхний слой — обычный (например, поиск каталогов).
   */
  function activePageLayer() {
    if (!Pult.panels || !Pult.panels.isOpen()) return false;
    return PAGE_SCOPES.some(function (scope) { return Pult.panels.isOpen(scope); });
  }
  function rememberPageReturn(current) {
    if (!current || isPageScope(current.scope)) return;
    if (["all", "favorites", "recent", "group"].indexOf(current.scope) === -1) return;
    pageReturn = { scope: current.scope, groupId: current.groupId, query: current.query, workingOnly: current.workingOnly };
  }
  function defaultReturnNav() {
    return { scope: "all", groupId: null, query: "", workingOnly: false };
  }
  /**
   * B21: если слой страницы закрыли напрямую (не через навигацию/смену слоя),
   * возвращаем state.nav в прежнюю категорию. Отложенно — чтобы внутренняя
   * смена слоя (settings → stats) успела открыть новый слой, а deactivate
   * компоновки (active=false) сохранил точку навигации как есть.
   */
  function schedulePageExit() {
    // 3.18.13: смена контентного слоя (страница → другая панель, например
    // редактор группы) закрывает слой страницы «изнутри переключения» —
    // это не выход из страницы, nav не трогаем.
    if (Pult.panels && typeof Pult.panels.isSwitching === "function" &&
        Pult.panels.isSwitching()) return;
    const run = function () {
      if (!active || !isPageScope(nav().scope)) return;
      if (Pult.panels && Pult.panels.isOpen()) return;
      returnFromPage();
    };
    if (typeof queueMicrotask === "function") queueMicrotask(run);
    else global.setTimeout(run, 0);
  }
  /** Возврат из «страницы» (настройки/статистика) в прежнюю категорию. */
  function returnFromPage() {
    const target = pageReturn || defaultReturnNav();
    // Сначала закрываем слой с возвратом фокуса (source — кнопка библиотеки),
    // затем state.nav возвращает прежнюю категорию.
    if (Pult.panels && pageLayerOpen()) {
      Pult.panels.close(true);
    }
    syncFilters({
      scope: target.scope,
      groupId: target.groupId,
      query: target.query,
      workingOnly: target.workingOnly,
    });
    return target;
  }
  const navView = { get category() { return nav().scope; }, get groupId() { return nav().groupId; }, get query() { return nav().query; }, get workingOnly() { return nav().workingOnly; }, };
  function syncFilters(patch) { return store.setNav(patch || {}); }
  /**
   * B21: точка навигации «Пульта» в ui.nav.console обновляется и при обычной
   * смене категории/страницы, а не только при уходе в другую компоновку —
   * иначе reload не восстановит текущее состояние (settings/stats).
   */
  function persistNavMemory() {
    if (!active || typeof store.setNavMemory !== "function") return;
    try { store.setNavMemory("console", store.getNav()); }
    catch (error) { if (global.console && typeof global.console.warn === "function") global.console.warn("[MultiRadio] pult: nav memory:", error); }
  }
  function selectCategory(category) {
    if (["all", "favorites", "recent"].indexOf(category) === -1) return;
    if (Pult.groupEdit && Pult.groupEdit.isOpen()) { Pult.groupEdit.requestClose("navigate").then(function (closed) { if (closed) applyCategory(category); }); return; }
    applyCategory(category); }
  function applyCategory(category) { if (Pult.panels.isOpen()) Pult.panels.close(false); closePanelModal(); Pult.sidebar.close(true); syncFilters({ scope: category, groupId: null }); }
  function selectGroup(groupId) {
    if (!store.getGroup(groupId)) { MR.toast.error("Группа не найдена."); return; }
    if (Pult.groupEdit && Pult.groupEdit.isOpen()) { Pult.groupEdit.requestClose("navigate").then(function (closed) { if (closed) applyGroup(groupId); }); return; }
    applyGroup(groupId); }
  function applyGroup(groupId) { if (Pult.panels.isOpen()) Pult.panels.close(false); closePanelModal(); Pult.sidebar.close(true); syncFilters({ scope: "group", groupId: groupId }); }
  function sortBy(key) {
    const requested = String(key || "");
    if (MR.config.pult.sorts.indexOf(requested) === -1) return;
    const current = store.state.ui.pult.sort;
    const dir = current.key === requested ? (current.dir === "asc" ? "desc" : "asc") : "asc";
    store.setPultPrefs({ sort: { key: requested, dir: dir } }); }
  function toggleFavorite(stationId) { if (stationId) store.toggleFavorite(stationId); }
  function playStation(stationId) {
    if (!stationId) return;
    if (store.state.playback.stationId === stationId) { if (MR.audio && typeof MR.audio.toggle === "function") MR.audio.toggle(); return; }
    if (MR.audio && typeof MR.audio.playStation === "function") MR.audio.playStation(stationId); }
  function openView(name) {
    switch (String(name || "")) {
      case "stations": selectCategory("all"); return true;
      case "favorites": selectCategory("favorites"); return true;
      case "recent": selectCategory("recent"); return true;
      case "equalizer":
        // B21: поверх «страницы» (настройки/статистика) панель открывается
        // как плавающая модалка — состояние навигации не сбрасывается.
        if (!isPageScope(nav().scope) && Pult.panels.isOpen()) Pult.panels.close(false);
        openPanel(name);
        return true;
      case "recordings":
        // B21: «Записи» — страница главной панели (scope "recordings"), а не
        // плавающая модалка. Слой недоступен — прежняя модалка-фолбэк.
        if (openRecordingsPage()) return true;
        if (!isPageScope(nav().scope) && Pult.panels.isOpen()) Pult.panels.close(false);
        openPanelModal("recordings");
        return true;
      case "stats": return openStatsPage();
      case "settings": return openSettings();
      default: return false; } }
  function focusSearch() {
    if (!active || !root) return;
    if (isPageScope(nav().scope)) returnFromPage();
    if (Pult.sidebar.isOpen()) Pult.sidebar.close(false);
    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false });
    const search = dom.$("#pult-search", root);
    if (!search) return;
    search.focus();
    if (typeof search.select === "function") search.select(); }
  function showAllStations() { selectCategory("all"); }
  /**
   * B28 («случайная станция»): прокрутить таблицу к строке выбранной станции.
   * Случай А — таблица реально показана и строка в ней есть: один
   * scrollIntoView ({block:"nearest", inline:"nearest"}) в следующем кадре
   * (перерисовки зон отложены/коалесятся) с докруткой под липкую шапку thead.
   * Случай Б — таблица скрыта («страница» настроек/статистики или контентный
   * слой вроде поиска каталогов — оба дают .pult-main--layered), редактор
   * группы перекрывает таблицу либо строка спрятана фильтрами (поиск,
   * «Только рабочие», группа/категория): закрываем слой/библиотеку штатными
   * API, сбрасываем навигацию к «Все станции» и прокручиваем уже его.
   * Горизонталь не трогаем.
   */
  function scrollToStation(stationId) {
    if (!active || !root || !stationId) return false;

    // Редактор группы — плавающая модалка поверх таблицы: закрываем штатным
    // подтверждением (несохранённый состав не теряем), скролл продолжится
    // после ответа пользователя.
    if (Pult.groupEdit && typeof Pult.groupEdit.isOpen === "function" &&
        Pult.groupEdit.isOpen()) {
      const closing = Pult.groupEdit.requestClose("navigate");
      if (closing && typeof closing.then === "function") {
        closing.then(function (closed) {
          if (closed) scrollToStation(stationId);
        }, function (error) {
          if (global.console && typeof global.console.warn === "function") {
            global.console.warn("[MultiRadio] pult: groupEdit.requestClose:", error);
          }
        });
      } else {
        scrollToStation(stationId);
      }
      return true;
    }

    const scope = nav().scope;
    // Таблицу реально прячут «страницы» (settings/stats) и контентные слои:
    // оба ставят #pult-main класс .pult-main--layered → display:none у
    // .pult-tablewrap, скролл невидимой строки уходит в никуда.
    const layered = tableHiddenByLayer();
    const row = !isPageScope(scope) && !layered ? findStationRow(stationId) : null;
    if (row) {
      // Мобильная библиотека перекрывает таблицу — закрываем, чтобы
      // прокрутка была видна (тот же паттерн, что у applyCategory).
      if (Pult.sidebar && Pult.sidebar.isOpen()) Pult.sidebar.close(false);
      scrollRowIntoView(row);
      return true;
    }
    // Случай Б: уходим со «страницы»/контентного слоя и открываем
    // «Все станции» без фильтров.
    if (isPageScope(scope)) {
      if (Pult.panels && pageLayerOpen()) Pult.panels.close(true);
      pageReturn = null;
    } else if (layered && Pult.panels && typeof Pult.panels.isOpen === "function" &&
        Pult.panels.isOpen()) {
      Pult.panels.close(false);
    }
    if (Pult.sidebar && Pult.sidebar.isOpen()) Pult.sidebar.close(false);
    syncFilters({ scope: "all", groupId: null, query: "", workingOnly: false });
    if (typeof global.requestAnimationFrame === "function") {
      global.requestAnimationFrame(function () {
        scrollRowIntoView(findStationRow(stationId));
      });
    } else {
      scrollRowIntoView(findStationRow(stationId));
    }
    return true;
  }
  function findStationRow(stationId) {
    const tbody = dom.$("#pult-stations", root);
    if (!tbody || !tbody.querySelectorAll) return null;
    const rows = tbody.querySelectorAll('[data-station-id="' + stationId + '"]');
    return rows.length ? rows[0] : null;
  }
  /** Таблица скрыта слоем: #pult-main в режиме .pult-main--layered. */
  function tableHiddenByLayer() {
    const main = dom.$("#pult-main", root);
    return Boolean(main && main.classList && main.classList.contains("pult-main--layered"));
  }
  function scrollRowIntoView(row) {
    if (!row || typeof row.scrollIntoView !== "function") return;
    try { row.scrollIntoView({ block: "nearest", inline: "nearest" }); }
    catch (error) {
      // Старые браузеры без options — прокрутка по умолчанию.
      try { row.scrollIntoView(); } catch (inner) { /* прокрутка не критична */ }
    }
    adjustRowBelowStickyHeader(row);
  }
  /**
   * 3.17.33, дефект 1: scrollIntoView({block:"nearest"}) при прокрутке вверх
   * ставит строку вплотную к верху #pult-tablewrap — под липкую шапку thead
   * (position:sticky, top:0). Докручиваем контейнер на высоту шапки + зазор,
   * чтобы строка оставалась видна целиком. Прокрутка вниз не корректируется:
   * там шапки нет.
   */
  function adjustRowBelowStickyHeader(row) {
    const wrap = row && row.closest ? row.closest(".pult-tablewrap") : null;
    if (!wrap || typeof row.getBoundingClientRect !== "function" ||
        typeof wrap.getBoundingClientRect !== "function") return;
    const headerHeight = stickyHeaderHeight(wrap);
    if (!headerHeight) return;
    const GAP = 4;
    const rowTop = row.getBoundingClientRect().top;
    const stickyBottom = wrap.getBoundingClientRect().top + headerHeight + GAP;
    if (rowTop < stickyBottom) {
      wrap.scrollTop += rowTop - stickyBottom;
    }
  }
  /** Высота липкой шапки таблицы (0 — шапки нет или она не видна). */
  function stickyHeaderHeight(wrap) {
    const th = wrap && wrap.querySelector
      ? wrap.querySelector(".pult-table thead th")
      : null;
    if (!th || typeof th.getBoundingClientRect !== "function") return 0;
    const rect = th.getBoundingClientRect();
    const height = rect ? Number(rect.height) : 0;
    return Number.isFinite(height) && height > 0 ? height : 0;
  }
  function clearSearch() {
    searchSeq += 1;
    const search = dom.$("#pult-search", root);
    if (search) search.value = "";
    updateSearchClear("");
    const current = nav();
    if (current.query !== "" || current.workingOnly) syncFilters({ query: "", workingOnly: false });
    updateToolbar(); }
  function openSettings(tab) {
    Pult.sidebar.close(false);
    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false });
    if (!Pult.settings || typeof Pult.settings.buildDom !== "function") {
      if (Pult.settings) Pult.settings.open(tab);
      return false;
    }
    if (tab) settingsTab = tab;
    const current = nav();
    if (current.scope !== "settings") {
      rememberPageReturn(current);
      syncFilters({ scope: "settings", groupId: null });
    }
    if (syncPageLayer()) return true;
    // Слой недоступен (нет #pult-main или контента): состояние навигации
    // откатываем и открываем прежнюю модалку-фолбэк #pult-settings-modal.
    if (isPageScope(nav().scope)) {
      const back = pageReturn || defaultReturnNav();
      syncFilters({
        scope: back.scope,
        groupId: back.groupId,
        query: back.query,
        workingOnly: back.workingOnly,
      });
    }
    if (Pult.settings) Pult.settings.open(tab || settingsTab);
    return false;
  }
  function openSettingsLayer(tab) {
    if (!Pult.settings || typeof Pult.settings.buildDom !== "function") return false;
    if (Pult.panels.isOpen("settings")) { Pult.settings.selectTab(tab); return true; }
    // 3.21.1: страница лежит в стеке возврата под поиском/редактором —
    // её контент вернёт закрытие верхнего слоя, заново открывать не нужно.
    if (typeof Pult.panels.has === "function" && Pult.panels.has("settings")) return true;
    // Любой другой контентный слой уступает странице (как смена категории):
    // закрываем без возврата к источнику.
    if (Pult.panels.isOpen()) Pult.panels.close(false);
    return Pult.panels.open({
      id: "settings",
      title: "Настройки пульта",
      subtitle: "Представление, панели, таблица, фон и акцент",
      // B07/B21: полноширинный слой, как статистика и редактор группы.
      wide: true,
      // 3.21.1: страница возобновляема — поиск/редактор возвращают её из стека.
      resumable: true,
      // B21: это состояние навигации, а не разовая панель — «Назад» в шапке
      // не нужен; выход — другая категория библиотеки или Esc.
      closable: false,
      mount: function (body) {
        const built = Pult.settings.buildDom(tab);
        if (!built || !body) return;
        Pult.settings.mountInto(body); },
      onClose: function () {
        if (Pult.settings) Pult.settings.close();
        schedulePageExit();
      }, }); }
  /**
   * B21: слой статистики строится контроллером (владельцем навигации),
   * а контент готовит statsUI.mountPanel (перенос .stats-panel через domHost).
   */
  function openStatsLayer() {
    if (Pult.panels.isOpen("stats")) {
      if (MR.statsUI && typeof MR.statsUI.refreshPanel === "function") MR.statsUI.refreshPanel();
      return true;
    }
    if (!MR.statsUI || typeof MR.statsUI.mountPanel !== "function") return false;
    if (typeof Pult.panels.has === "function" && Pult.panels.has("stats")) return true;
    if (Pult.panels.isOpen()) Pult.panels.close(false);
    return Pult.panels.open({
      id: "stats",
      title: "Статистика",
      subtitle: "Время прослушивания по станциям и жанрам",
      wide: true,
      resumable: true,
      closable: false,
      mount: function (body) { MR.statsUI.mountPanel(body); },
      onClose: function () {
        if (MR.statsUI && typeof MR.statsUI.unmountPanel === "function") MR.statsUI.unmountPanel();
        schedulePageExit();
      },
    });
  }
  /** B21: открыть статистику как состояние навигации. */
  function openStatsPage() {
    if (!MR.statsUI || typeof MR.statsUI.mountPanel !== "function") return false;
    const current = nav();
    if (current.scope !== "stats") {
      rememberPageReturn(current);
      syncFilters({ scope: "stats", groupId: null });
    }
    if (syncPageLayer()) return true;
    // Слой недоступен — возвращаем прежнюю категорию, вызывающий откроет модалку.
    if (isPageScope(nav().scope)) {
      const back = pageReturn || defaultReturnNav();
      syncFilters({
        scope: back.scope,
        groupId: back.groupId,
        query: back.query,
        workingOnly: back.workingOnly,
      });
    }
    return false;
  }
  /**
   * B21: слой «Записей» — тот же контентный слой #pult-panel-layer, что у
   * настроек/статистики, но с кнопкой «Назад» (closable): выход ведёт в
   * прежнюю категорию/группу (pageReturn) или Esc. Контент — общий узел
   * #panel-recordings, переносится через MR.domHost; при закрытии узел
   * возвращается в панель «Карточек», поэтому сценарий вкладки не меняется.
   */
  function openRecordingsLayer() {
    if (!MR.recordingsUI || typeof MR.recordingsUI.load !== "function") return false;
    if (Pult.panels.isOpen("recordings")) {
      MR.recordingsUI.load();
      return true;
    }
    if (typeof Pult.panels.has === "function" && Pult.panels.has("recordings")) return true;
    if (Pult.panels.isOpen()) Pult.panels.close(false);
    const source = dom.$("#panel-recordings");
    if (!source) return false;
    return Pult.panels.open({
      id: "recordings",
      title: "Записи эфира",
      subtitle: "Личные копии фрагментов эфира",
      // Как настройки/статистика: страница занимает всю ширину #pult-main.
      wide: true,
      resumable: true,
      // B21: в отличие от настроек/статистики, у страницы записей есть
      // «Назад» в шапке слоя — она возвращает в прежнюю панель/категорию.
      closable: true,
      mount: function (body) {
        if (body && MR.domHost) {
          MR.domHost.mount({
            id: "panel-recordings",
            nodeOrFactory: source,
            host: body,
            className: "pult-embedded-panel pult-recordings-panel",
          });
        }
        // Архив читается при каждом открытии: узел мог быть скрыт, а
        // записи — появиться/удалиться в другой поверхности.
        if (MR.recordingsUI && typeof MR.recordingsUI.load === "function") {
          MR.recordingsUI.load();
        }
      },
      onClose: function () {
        if (MR.domHost) MR.domHost.unmount("panel-recordings");
        schedulePageExit();
      },
    });
  }
  /** B21: открыть «Записи» как состояние навигации (scope "recordings"). */
  function openRecordingsPage() {
    if (!MR.recordingsUI || typeof MR.recordingsUI.load !== "function") return false;
    // Плавающая панель «Записей» — прежний путь; если она открыта, закрываем,
    // чтобы один и тот же узел не оказался в двух хостах одновременно.
    if (panelKind === "recordings") closePanelModal();
    const current = nav();
    if (current.scope !== "recordings") {
      rememberPageReturn(current);
      syncFilters({ scope: "recordings", groupId: null });
    }
    if (syncPageLayer()) return true;
    // Слой недоступен — возвращаем прежнюю категорию, вызывающий откроет модалку.
    if (isPageScope(nav().scope)) {
      const back = pageReturn || defaultReturnNav();
      syncFilters({
        scope: back.scope,
        groupId: back.groupId,
        query: back.query,
        workingOnly: back.workingOnly,
      });
    }
    return false;
  }
  /**
   * B21: единственная синхронизация state.nav.scope ↔ контентный слой.
   * Вызывается на filters, при активации и после смены «страницы». Слой
   * settings/stats живёт, пока scope равен соответствующему значению:
   * плавающие панели (эквалайзер/записи/источники/группа) его не закрывают.
   */
  function syncPageLayer() {
    if (!active || !Pult.panels) return false;
    const scope = nav().scope;
    if (isPageScope(scope)) {
      lastPageScope = scope;
      if (scope === "settings") return openSettingsLayer(settingsTab);
      if (scope === "stats") return openStatsLayer();
      return openRecordingsLayer();
    }
    if (pageLayerOpen()) Pult.panels.close(false);
    // B21: «Записи» — единственная страница «Пульта», проецируемая во вкладку
    // «Карточек» (deriveView). После выхода из неё возвращаем view текущей
    // навигации, иначе при следующем входе в «Карточки» осталась бы открыта
    // вкладка «Записи» (setNav сам view при выходе из recordings не эмитит).
    if (lastPageScope === "recordings") {
      lastPageScope = null;
      if (store.state.view === "recordings" && typeof store.setView === "function") {
        store.setView(store.deriveView(nav()));
      }
    }
    return false;
  }
  function openLegacySettings() {
    if (isPageScope(nav().scope)) returnFromPage();
    if (Pult.panels.isOpen("settings")) Pult.panels.close(false);
    if (Pult.settings) Pult.settings.close();
    Pult.sidebar.close(false);
    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false });
    MR.commands.run("settings:open-legacy"); }
  /**
   * 3.18.8: «Общие настройки…» — плавающая панель «Пульта» (не модалка
   * «Карточек»). Переносим в неё только #settings-panel-general через
   * MR.domHost; при закрытии/деактивации узел вернётся в #modal-settings.
   */
  function openGeneralSettings() {
    if (panelKind === "general" && MR.modal.isOpen(panelModal)) return;
    if (floatId) closeFloatingPanel();
    const general = dom.$("#settings-panel-general");
    if (!general) { MR.toast.warning("Общие настройки недоступны."); return false; }
    const body = dom.$("#pult-panel-body", root);
    if (!panelModal || !body || !MR.domHost) return false;
    // B21: страницы настроек/статистики плавающая панель не закрывает;
    // обычный контентный слой и прежнюю плавающую панель — закрываем.
    if (Pult.panels.isOpen() && !isPageScope(nav().scope)) Pult.panels.close(false);
    if (panelHandle) { if (MR.modal.isOpen(panelModal)) MR.modal.close(panelModal, { reason: "switch-panel" }); else restorePanel(); }
    if (Pult.settings && !isPageScope(nav().scope)) Pult.settings.close();
    const legacySettings = dom.$("#modal-settings");
    if (legacySettings && MR.modal.isOpen(legacySettings)) MR.modal.close(legacySettings, { reason: "pult-general" });
    const title = dom.$("#pult-panel-title", root);
    const subtitle = dom.$("#pult-panel-subtitle", root);
    const actions = dom.$("#pult-panel-actions", root);
    if (title) title.textContent = "Общие настройки";
    if (subtitle) subtitle.textContent = "Параметры приложения, не зависящие от компоновки";
    if (actions) actions.hidden = true;
    // hidden не передаём: domHost сам снимет hidden на время показа и вернёт
    // прежнее значение при unmount (descriptor.hidden === false отключает показ).
    panelHandle = MR.domHost.mount({
      id: "settings-general",
      nodeOrFactory: general,
      host: body,
      className: "pult-embedded-panel",
    });
    if (!panelHandle) { MR.toast.warning("Не удалось открыть общие настройки."); return false; }
    panelKind = "general";
    if (panelModal && panelModal.dataset) panelModal.dataset.pultPanel = "general";
    MR.modal.open(panelModal, { onClose: restorePanel });
    return true;
  }
  function openRowMenu(button, stationId) { if (Pult.menus) Pult.menus.openRow(button, stationId); }
  function closePultModals() { if (Pult.settings) Pult.settings.close(); closePanelModal(); }
  function openPanel(kind) {
    Pult.sidebar.close(false);
    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false });
    if (Pult.groupEdit && Pult.groupEdit.isOpen()) { Pult.groupEdit.requestClose("navigate").then(function (closed) { if (closed) openPanelNow(kind); }); return; }
    openPanelNow(kind); }
  function openPanelNow(kind) {
    if (kind === "settings") { openSettings(); return; }
    if (kind === "stats") {
      if (openStatsPage()) return;
      MR.commands.run("stats:open");
      return;
    }
    if (kind === "recordings") {
      // B21: пункт библиотеки/команда view:recordings ведут в состояние
      // навигации; модалка — только фолбэк при недоступном слое.
      if (openRecordingsPage()) return;
      openPanelModal(kind);
      return;
    }
    if (!panels[kind]) return;
    openPanelModal(kind);
  }
  /**
   * B14: «Карточки» при старте в «Пульте» замораживают свои модули
   * (cards.js::setModulesActive), включая infoUI. Пока открыта плавающая
   * панель «Источники и сеть», модуль должен быть активен — иначе список
   * источников и ручная проверка показывают устаревшие данные. При закрытии
   * возвращаем исходное состояние компоновки.
   */
  function setInfoActive(on) {
    if (!MR.infoUI || typeof MR.infoUI.setActive !== "function") return;
    try { MR.infoUI.setActive(Boolean(on)); }
    catch (error) { if (global.console && typeof global.console.warn === "function") global.console.warn("[MultiRadio] pult: infoUI.setActive:", error); } }
  function openPanelModal(kind) {
    const spec = panels[kind];
    const source = spec ? dom.$(spec.node) : null;
    if (!spec || !panelModal) return;
    if (!source) { MR.toast.error("Панель «" + spec.title + "» недоступна."); return; }
    // Повторный клик по уже открытой панели не пересобирает модалку:
    // узел остаётся на месте, обработчики и фокус не теряются.
    if (panelKind === kind && MR.modal.isOpen(panelModal)) return;
    if (floatId) closeFloatingPanel();
    // B21: «Настройки»/«Статистика» — состояния навигации. Плавающая панель
    // открывается поверх них и не закрывает их слой.
    if (Pult.panels.isOpen() && !isPageScope(nav().scope)) Pult.panels.close(false);
    if (panelHandle) { if (MR.modal.isOpen(panelModal)) MR.modal.close(panelModal, { reason: "switch-panel" }); else restorePanel(); }
    if (Pult.settings && !isPageScope(nav().scope)) Pult.settings.close();
    const body = dom.$("#pult-panel-body", root);
    const title = dom.$("#pult-panel-title", root);
    const subtitle = dom.$("#pult-panel-subtitle", root);
    const actions = dom.$("#pult-panel-actions", root);
    if (!body) return;
    if (title) title.textContent = spec.title;
    if (subtitle) subtitle.textContent = spec.subtitle;
    if (actions) actions.hidden = kind !== "equalizer";
    if (!MR.domHost) return;
    panelHandle = MR.domHost.mount({ id: "panel-" + kind, nodeOrFactory: source, host: body, className: "pult-embedded-panel", });
    if (!panelHandle) return;
    panelKind = kind;
    // 3.18.10: панель помечается атрибутом — по нему CSS даёт +30% ширины
    // всем плавающим панелям, кроме эквалайзера (он сохраняет прежнюю).
    if (panelModal && panelModal.dataset) panelModal.dataset.pultPanel = kind;
    if (kind === "info") setInfoActive(true);
    if (kind === "recordings" && MR.recordingsUI &&
    typeof MR.recordingsUI.load === "function") MR.recordingsUI.load();
    MR.modal.open(panelModal, { onClose: restorePanel }); }
  function restorePanel() {
    const handle = panelHandle;
    if (!handle) return;
    const wasKind = panelKind;
    panelHandle = null;
    panelKind = null;
    if (panelModal && panelModal.dataset) delete panelModal.dataset.pultPanel;
    const body = dom.$("#pult-panel-body", root);
    MR.domHost.unmount(handle.id);
    if (body) body.textContent = "";
    const actions = dom.$("#pult-panel-actions", root);
    if (actions) actions.hidden = true;
    // B14: в «Пульте» infoUI снова замораживается (как в cards.js при
    // старте не в «Карточках»); в «Карточках» остаётся активным.
    if (wasKind === "info") setInfoActive(store.state.ui.layout === "cards"); }
  function closePanelModal() { if (!panelModal) return; if (MR.modal.isOpen(panelModal)) MR.modal.close(panelModal, { reason: "pult" }); else restorePanel(); }
  /** Очистить тело/действия плавающей панели и вызвать её onClose один раз. */
  function finishFloatingPanel() {
    const spec = floatSpec;
    floatSpec = null;
    floatId = null;
    const body = dom.$("#pult-panel-body", root);
    if (body) body.textContent = "";
    const actions = dom.$("#pult-panel-actions", root);
    if (actions) actions.hidden = true;
    if (panelModal && panelModal.dataset) delete panelModal.dataset.pultPanel;
    if (spec && typeof spec.onClose === "function") {
      try { spec.onClose(); }
      catch (error) {
        if (global.console && typeof global.console.warn === "function") {
          global.console.warn("[MultiRadio] pult: floating onClose:", error);
        }
      }
    }
  }
  /**
   * Плавающая панель произвольного контента поверх «Пульта»: тот же
   * #pult-panel-modal и MR.modal, что у эквалайзера/«Источников и сети»,
   * но контент строит mount(body). Навигация и «страницы» (settings/stats/
   * recordings) не трогаются — панель лишь выше них; обычный контентный
   * слой (не страница) закрывается, как у других плавающих панелей.
   */
  function openFloatingPanel(spec) {
    if (!spec || !panelModal || !root) return false;
    const id = String(spec.id || "");
    if (!id) return false;
    if (floatId === id && MR.modal.isOpen(panelModal)) return true;
    const body = dom.$("#pult-panel-body", root);
    if (!body) return false;
    // Прежняя плавающая панель закрывается штатно — её onClose вызывается
    // ровно один раз и снимает собственные обработчики.
    if (floatId) closeFloatingPanel();
    if (Pult.panels.isOpen() && !isPageScope(nav().scope)) Pult.panels.close(false);
    if (panelHandle) {
      if (MR.modal.isOpen(panelModal)) MR.modal.close(panelModal, { reason: "switch-panel" });
      else restorePanel();
    }
    if (Pult.settings && !isPageScope(nav().scope)) Pult.settings.close();
    const title = dom.$("#pult-panel-title", root);
    const subtitle = dom.$("#pult-panel-subtitle", root);
    const actions = dom.$("#pult-panel-actions", root);
    if (title) title.textContent = spec.title || "";
    if (subtitle) subtitle.textContent = spec.subtitle || "";
    if (actions) actions.hidden = true;
    body.textContent = "";
    try {
      if (typeof spec.mount === "function") spec.mount(body);
    } catch (error) {
      body.textContent = "";
      if (global.console && typeof global.console.warn === "function") {
        global.console.warn("[MultiRadio] pult: floating mount:", error);
      }
      if (MR.toast && typeof MR.toast.error === "function") {
        MR.toast.error("Не удалось открыть панель.");
      }
      return false;
    }
    floatSpec = spec;
    floatId = id;
    if (panelModal.dataset) panelModal.dataset.pultPanel = id;
    MR.modal.open(panelModal, {
      onClose: finishFloatingPanel,
      initialFocus: spec.initialFocus,
    });
    return true;
  }
  /** Закрыть плавающую панель; false — она не была открыта. */
  function closeFloatingPanel() {
    if (!floatId) return false;
    if (MR.modal.isOpen(panelModal)) MR.modal.close(panelModal, { reason: "pult-floating" });
    else finishFloatingPanel();
    return true;
  }
  /** Открыта ли плавающая панель (опционально — именно с этим id). */
  function isFloatingPanelOpen(id) {
    if (!floatId || !panelModal) return false;
    if (id != null && String(id) !== floatId) return false;
    return MR.modal.isOpen(panelModal);
  }
  /**
   * 3.21.1: источник для стека возврата слоёв Pult.panels. Запоминаем
   * навигацию (категория/группа/query/«только рабочие») и, если открыта
   * плавающая панель #pult-panel-modal (эквалайзер/«Источники и сеть»/
   * «Общие настройки»), закрываем её — новый слой должен быть видим, а
   * restorePanelSource откроет её заново после возврата.
   */
  function snapshotNavForReturn() {
    const current = nav();
    return {
      scope: current.scope,
      groupId: current.groupId || null,
      query: current.query || "",
      workingOnly: Boolean(current.workingOnly),
    };
  }
  function sameNav(a, b) {
    return Boolean(a && b) && a.scope === b.scope &&
      (a.groupId || null) === (b.groupId || null) &&
      String(a.query || "") === String(b.query || "") &&
      Boolean(a.workingOnly) === Boolean(b.workingOnly);
  }
  function capturePanelSource() {
    const token = { nav: snapshotNavForReturn() };
    if (panelKind) {
      token.modalKind = panelKind;
      closePanelModal();
    }
    return token;
  }
  /**
   * Возврат источника, сохранённого capturePanelSource: прежняя навигация
   * (если её успели изменить) и плавающая панель поверх восстановленного слоя.
   */
  function restorePanelSource(token) {
    if (!token) return;
    if (token.nav && !sameNav(token.nav, nav())) syncFilters(token.nav);
    if (!token.modalKind) return;
    if (token.modalKind === "general") openGeneralSettings();
    else openPanelModal(token.modalKind);
  }
  function applyPlayerColor() {
    const html = document.documentElement;
    const style = html.style;
    const supportsVars = style && typeof style.setProperty === "function" &&
    typeof style.removeProperty === "function";
    if (!root || !html.classList || !html.dataset) return;
    const accentMode = store.state.ui.pult.playerColor !== "bg";
    if (html.dataset.pultPlayerColor !== (accentMode ? "accent" : "bg")) { html.dataset.pultPlayerColor = accentMode ? "accent" : "bg"; }
    // BUG[13]: постоянное свечение границы плеера гейтится атрибутом
    // data-pult-player-edge-glow (off). Плеер скрыт (pult--no-player) —
    // свечение гаснет CSS-ом отдельно, атрибут не меняется.
    const edgeGlowOff = store.state.ui.pult.playerEdgeGlow === false;
    if (html.dataset.pultPlayerEdgeGlow !== (edgeGlowOff ? "off" : "on")) {
      html.dataset.pultPlayerEdgeGlow = edgeGlowOff ? "off" : "on";
    }
    if (!supportsVars) return;
    style.removeProperty("--pult-player-accent");
    style.removeProperty("--pult-player-accent-ink");
    if (!accentMode) return;
    const derived = MR.utils.deriveAccentSurface(resolvePultAccentHex(html), { light: isLightPultTheme() });
    if (!derived) return;
    style.setProperty("--pult-player-accent", derived.hex);
    style.setProperty("--pult-player-accent-ink", derived.ink); }
  function resolvePultAccentHex(html) {
    const prefs = store.state.ui.pult;
    const map = { warm: { dark: "#d2a05e", light: "#9c6a2e" }, graphite: { dark: "#c8cbd1", light: "#4b525c" }, green: { dark: "#8fb58f", light: "#416e46" }, };
    const light = isLightPultTheme();
    if (prefs.accent === "warm" || prefs.accent === "graphite" || prefs.accent === "green") { const palette = map[prefs.accent]; if (palette) return light ? palette.light : palette.dark; }
    if (typeof getComputedStyle === "function") {
      const computed = getComputedStyle(html);
      const wallpaper = computed.getPropertyValue("--wallpaper-accent");
      if (wallpaper && String(wallpaper).trim().charAt(0) === "#") return String(wallpaper).trim();
      const accent = computed.getPropertyValue("--accent");
      if (accent && String(accent).trim().charAt(0) === "#") return String(accent).trim(); }
    return light ? "#9c6a2e" : "#d2a05e"; }
  function isLightPultTheme() {
    const theme = store.state.ui.theme;
    if (theme === "auto") { if (MR.themeUI && typeof MR.themeUI.effectiveTheme === "function") { return MR.themeUI.effectiveTheme() === "light"; } return Boolean(global.matchMedia && global.matchMedia("(prefers-color-scheme: light)").matches); }
    return theme === "light"; }
  function applyPrefs() {
    if (!root) return;
    const ui = store.state.ui;
    const prefs = ui.pult;
    const html = document.documentElement;
    if (html && html.dataset) { html.dataset.pultAccent = prefs.accent || "auto"; applyPlayerColor(); }
    root.classList.toggle("pult--no-sidebar", prefs.panels.sidebar === false);
    root.classList.toggle("pult--no-player", prefs.panels.player === false);
    root.classList.toggle("pult--no-wave", prefs.panels.wave === false);
    root.classList.toggle("pult--no-status", prefs.panels.status === false);
    root.classList.toggle("pult--no-groups", prefs.panels.groups === false);
    const sidebarToggle = dom.$("#pult-sidebar-toggle", root);
    if (sidebarToggle) sidebarToggle.hidden = prefs.panels.sidebar === false;
    if (prefs.panels.sidebar === false && Pult.sidebar.isOpen()) Pult.sidebar.close(false); }
  function updateHeading() {
    const heading = dom.$("#pult-heading", root);
    if (!heading) return;
    const current = nav();
    let label = "Все станции";
    if (current.scope === "favorites") label = "Избранные";
    else if (current.scope === "recent") label = "Недавние";
    else if (current.scope === "group") { const group = store.getGroup(current.groupId); label = group ? group.name : "Группа"; }
    else if (current.scope === "settings") label = "Настройки";
    else if (current.scope === "stats") label = "Статистика";
    else if (current.scope === "recordings") label = "Записи";
    heading.textContent = label; }
  function updateToolbar() {
    const search = dom.$("#pult-search", root);
    const clear = dom.$("#pult-search-clear", root);
    const working = dom.$("#pult-working", root);
    const current = nav();
    if (search && search.value !== current.query) search.value = current.query;
    if (clear) clear.hidden = !String(current.query || "");
    if (working) working.setAttribute("aria-pressed", String(Boolean(current.workingOnly))); }
  function updateSearchClear(value) { const clear = dom.$("#pult-search-clear", root); if (clear) clear.hidden = !String(value == null ? "" : value); }
  function clearQuery() { searchSeq += 1; const search = dom.$("#pult-search", root); if (search) search.value = ""; updateSearchClear(""); if (nav().query !== "") syncFilters({ query: "" }); updateToolbar(); }
  function flushDeferredTableRender() { if (!tableRenderPending) return; tableRenderPending = false; if (active) renderZones(["table"]); }
  function renderTableZone() {
    if (!Pult.table || typeof Pult.table.render !== "function") return;
    if (Pult.menus && typeof Pult.menus.isRowOpen === "function" && Pult.menus.isRowOpen()) { tableRenderPending = true; return; }
    tableRenderPending = false;
    Pult.table.render(); }
  function applyZone(zone) {
    if (zone === "prefs") { applyPrefs(); return; }
    if (zone === "heading") { updateHeading(); return; }
    if (zone === "toolbar") { updateToolbar(); return; }
    if (zone === "library") { if (Pult.library && typeof Pult.library.render === "function") Pult.library.render(); return; }
    if (zone === "table") { renderTableZone(); return; }
    if (zone === "player") { if (Pult.player && typeof Pult.player.render === "function") Pult.player.render(); return; }
    if (zone === "settings") {
      if (Pult.settings && typeof Pult.settings.sync === "function") Pult.settings.sync(); } }
  function renderZones(zones) {
    if (!active || !ctx) return [];
    const requested = zones === undefined || zones === null ? ALL_ZONES.slice()
    : (Array.isArray(zones) ? zones : [zones]);
    const wanted = [];
    requested.forEach(function (zone) {
      const name = String(zone == null ? "" : zone);
      if (!name || wanted.indexOf(name) !== -1) return;
      if (ALL_ZONES.indexOf(name) === -1) { if (global.console && typeof global.console.warn === "function") { global.console.warn("[MultiRadio] Pult.render: неизвестная зона «" + name + "»"); } return; }
      wanted.push(name); });
    ALL_ZONES.forEach(function (zone) { if (wanted.indexOf(zone) !== -1) applyZone(zone); });
    return wanted; }
  function renderAll() { return renderZones(ALL_ZONES); }
  function refreshTableRows() {
    if (!Pult.table || typeof Pult.table.updateRowStates !== "function") return;
    if (Pult.menus && typeof Pult.menus.isRowOpen === "function" && Pult.menus.isRowOpen()) { tableRenderPending = true; return; }
    const pointwise = Pult.table.updateRowStates();
    if (pointwise === false && Pult.library && typeof Pult.library.render === "function") Pult.library.render(); }
  function queueHealthRows() {
    if (healthRenderQueued) return;
    if (!Pult.table || typeof Pult.table.updateRowStates !== "function") return;
    healthRenderQueued = true;
    const flush = function () { healthRenderQueued = false; if (!active || !ctx) return; refreshTableRows(); };
    if (typeof global.requestAnimationFrame === "function") global.requestAnimationFrame(flush);
    else flush(); }
  const ZONES_BY_EVENT = {
    stations: ["heading", "library", "table"],
    favorites: ["heading", "library", "table"],
    groups: ["heading", "library", "table"],
    recent: ["heading", "library", "table"],
    filters: ["heading", "toolbar", "library", "table"],
    view: ["heading", "library"],
    network: ["player"], };
  function uiStateSnapshot() {
    const ui = store.state.ui;
    const prefs = ui.pult || {};
    return {
      theme: String(ui.theme || ""), layout: String(ui.layout || ""),
      columns: JSON.stringify(prefs.columns || {}), sort: JSON.stringify(prefs.sort || {}),
      panels: JSON.stringify(prefs.panels || {}), accent: String(prefs.accent || ""),
      waveMode: String(prefs.waveMode || ""), playerColor: String(prefs.playerColor || ""), }; }
  function bindStoreEvents() {
    uiSnapshot = uiStateSnapshot();
    offs.push(store.on("ui", onUiPrefsChanged));
    // B21: state.nav.scope — источник истины для «страниц» настроек/статистики.
    offs.push(store.on("filters", function () {
      if (!active || activating) return;
      syncPageLayer();
      persistNavMemory();
    }));
    Object.keys(ZONES_BY_EVENT).forEach(function (name) {
      const zones = ZONES_BY_EVENT[name];
      offs.push(store.on(name, function () {
        if (!active || activating) return;
        renderZones(zones); })); });
    offs.push(store.on("playback", function () { if (!active || activating) return; refreshTableRows(); if (Pult.player && typeof Pult.player.render === "function") Pult.player.render(); }));
    offs.push(store.on("health", function () { if (!active || activating) return; queueHealthRows(); }));
    ["nowplaying", "record", "volume"].forEach(function (name) {
      offs.push(store.on(name, function () {
        if (active && Pult.player) Pult.player.render(); })); }); }
  function onDocumentKeydown(event) {
    if (event.defaultPrevented) return;
    if (Pult.menus && Pult.menus.isOpen && Pult.menus.isOpen()) return;
    if (MR.modal && MR.modal.hasOpen) return;
    if (event.key === "Escape") {
      // B21: мобильная библиотека — верхний оверлей. Если открыта «страница»
      // (настройки/статистика), Esc закрывает drawer, а не фоновый слой.
      if (isPageScope(nav().scope) && Pult.sidebar.isOpen()) {
        event.preventDefault();
        Pult.sidebar.close(true);
        return;
      }
      if (Pult.panels.isOpen()) {
        event.preventDefault();
        // №22: редактор группы в слое закрываем штатным подтверждением
        // (несохранённый состав не теряется молчаливым закрытием слоя).
        if (Pult.panels.isOpen("group-edit") && Pult.groupEdit &&
            typeof Pult.groupEdit.requestClose === "function") {
          Pult.groupEdit.requestClose("escape").catch(function (error) {
            if (global.console && typeof global.console.warn === "function") {
              global.console.warn("[MultiRadio] pult: groupEdit.requestClose:", error);
            }
          });
          return;
        }
        // B21: «страницы» закрываются возвратом в прежнюю категорию (слой
        // гаснет по state.nav), обычные контентные слои — как раньше.
        // 3.21.1: страница — только если она САМА сейчас сверху; поиск
        // каталогов поверх неё закрывается возвратом к странице (стек).
        if (isPageScope(nav().scope) && activePageLayer()) returnFromPage();
        else Pult.panels.close(true);
        return;
      }
      if (Pult.sidebar.isOpen()) { event.preventDefault(); Pult.sidebar.close(true); }
      return;
    }
    if (event.key === "Tab" && Pult.sidebar.isOpen()) Pult.sidebar.trapTab(event); }
  function activate() { if (active) return; active = true; activating = true; try { activateNow(); } finally { activating = false; } }
  function activateNow() {
    if (MR.visualizer && typeof MR.visualizer.isVizMode === "function" &&
    MR.visualizer.isVizMode() && typeof MR.visualizer.setVizMode === "function") { MR.visualizer.setVizMode(false); }
    const memory = store.getNavMemory("console") || { scope: "all", groupId: null };
    syncFilters({ scope: memory.scope, groupId: memory.groupId, query: "", workingOnly: false });
    const legacySettings = dom.$("#modal-settings");
    if (legacySettings && MR.modal.isOpen(legacySettings)) { MR.modal.close(legacySettings, { reason: "layout" }); }
    if (Pult.player) Pult.player.start();
    applyPrefs();
    syncPageLayer();
    persistNavMemory();
    renderAll();
    uiSnapshot = uiStateSnapshot(); }
  function deactivate() {
    if (!active) return;
    active = false;
    searchSeq += 1;
    healthRenderQueued = false;
    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false, internal: true });
    if (Pult.groupEdit) Pult.groupEdit.close();
    if (Pult.table && typeof Pult.table.dispose === "function") Pult.table.dispose();
    if (Pult.player) Pult.player.stop();
    if (Pult.playerFullscreen) Pult.playerFullscreen.close(false);
    if (Pult.panels.isOpen()) Pult.panels.close(false);
    // Страница «Записей» закрыта вместе с «Пультом» — флаг выхода не тащим
    // в следующую активацию (иначе сбросили бы вкладку «Карточек» зря).
    lastPageScope = null;
    Pult.sidebar.close(false);
    closePultModals();
    if (MR.domHost) MR.domHost.returnAll();
    const current = store.getNav();
    if (typeof store.setNavMemory === "function") store.setNavMemory("console", current);
    // B21: «Записи» — страница «Пульта»; вошедшие «Карточки» берут свою
    // вкладку из памяти навигации, а не из console-страницы (иначе после
    // переключения осталась бы открыта вкладка «Записи»).
    const incoming = current.scope === "recordings" && typeof store.getNavMemory === "function"
      ? (store.getNavMemory("cards") || { scope: "all" })
      : current;
    store.setView(store.deriveView(incoming));
    if (typeof store.setNav === "function") {
      // Страница «Записей» не проецируется в общую навигацию «Карточек»:
      // setNav({scope:"recordings"}) снова эмитит view «recordings», и вкладка
      // «Карточек» осталась бы чужой. Передаём точку «Карточек».
      const project = current.scope === "recordings"
        ? { scope: incoming.scope, groupId: incoming.groupId }
        : { scope: current.scope, groupId: current.groupId };
      store.setNav({ scope: project.scope, groupId: project.groupId, query: "", workingOnly: false });
    }
    const oldSearch = dom.$("#stations-search");
    if (oldSearch) oldSearch.value = ""; }
  function applyLayout() {
    if (MR.layouts && typeof MR.layouts.apply === "function") { MR.layouts.apply(); return; }
    const consoleLayout = store.state.ui.layout === "console";
    if (consoleLayout && !active) activate();
    else if (!consoleLayout && active) deactivate();
    else if (consoleLayout) { applyPrefs(); renderAll(); } }
  function onUiPrefsChanged() {
    if (!active || activating) return;
    if (store.state.ui.layout !== "console") return;
    const next = uiStateSnapshot();
    const previous = uiSnapshot;
    uiSnapshot = next;
    if (!previous || previous.layout !== next.layout) { renderZones(ALL_ZONES); return; }
    const zones = ["prefs", "settings"];
    if (previous.sort !== next.sort || previous.columns !== next.columns) zones.push("table");
    if (previous.theme !== next.theme || previous.accent !== next.accent ||
    previous.waveMode !== next.waveMode || previous.playerColor !== next.playerColor ||
    previous.panels !== next.panels) zones.push("player");
    renderZones(zones); }
  function bindDomEvents() {
    const menubar = dom.$("#pult-menubar", root);
    if (menubar) {
      menubar.addEventListener("click", function (event) {
        const button = event.target.closest ? event.target.closest("[data-pult-menu]") : null;
        if (!button) return;
        if (Pult.menus) Pult.menus.openTop(button.getAttribute("data-pult-menu"), button); }); }
    const mobileMenu = dom.$("#pult-menu-mobile", root);
    if (mobileMenu) {
      mobileMenu.addEventListener("click", function () {
        if (Pult.menus) Pult.menus.openMobile(mobileMenu); }); }
    const search = dom.$("#pult-search", root);
    if (search) {
      const applySearch = MR.utils.debounce(function (value, token) { if (token !== searchSeq) return; if (!active) return; if (nav().query === value) return; syncFilters({ query: value }); }, SEARCH_DEBOUNCE);
      search.addEventListener("input", function () { searchSeq += 1; updateSearchClear(search.value); applySearch(search.value, searchSeq); });
      search.addEventListener("keydown", function (event) {
        if (event.key !== "Escape") return;
        event.preventDefault();
        clearQuery(); }); }
    const clear = dom.$("#pult-search-clear", root);
    if (clear) {
      clear.addEventListener("click", function () {
        clearQuery();
        if (search) search.focus(); }); }
    const working = dom.$("#pult-working", root);
    if (working) {
      working.addEventListener("click", function () {
        syncFilters({ workingOnly: !nav().workingOnly });
        updateToolbar(); }); }
    root.addEventListener("click", function (event) { const button = event.target.closest ? event.target.closest("[data-pult-open]") : null; if (!button || !root.contains(button)) return; openPanel(button.getAttribute("data-pult-open")); });
    documentKeydownHandler = onDocumentKeydown;
    document.addEventListener("keydown", documentKeydownHandler); }
  function init() {
    if (initialized) return;
    root = dom.$("#pult-root");
    if (!root) return;
    initialized = true;
    if (MR.pultIcons) MR.pultIcons.apply(root);
    panelModal = dom.$("#pult-panel-modal", root);
    ctx = {
      root: root, store: store, utils: MR.utils, icons: MR.pultIcons, state: navView,
      pultTable: Pult.table,
      isActive: function () { return active; },
      actions: {
        selectCategory: selectCategory, selectGroup: selectGroup, syncFilters: syncFilters,
        sortBy: sortBy, toggleFavorite: toggleFavorite, playStation: playStation,
        openRowMenu: openRowMenu, openSettings: openSettings, openLegacySettings: openLegacySettings,
        openGeneralSettings: openGeneralSettings,
        openPanel: openPanel,
        capturePanelSource: capturePanelSource,
        restorePanelSource: restorePanelSource,
        closeSidebar: function (restoreFocus) { return Pult.sidebar.close(restoreFocus); },
        menuClosed: flushDeferredTableRender,
        onGroupEditorOpen: function () {
          // B08: редактируемая группа выделяется в левой библиотеке сразу,
          // не дожидаясь следующего полного рендера.
          if (active && Pult.library && typeof Pult.library.refreshActive === "function") {
            Pult.library.refreshActive();
          }
        },
        onGroupEditorClose: function () { if (active) renderZones(ALL_ZONES); }, }, };
    if (Pult.panels) Pult.panels.init(ctx);
    if (Pult.sidebar) Pult.sidebar.init(ctx);
    // Полноэкранный плеер: init до bindDomEvents — его Esc-обработчик должен
    // стоять раньше общего обработчика «Пульта» и гасить событие.
    if (Pult.playerFullscreen) Pult.playerFullscreen.init(ctx);
    bindDomEvents();
    MR.commands.registerMany({ "pult:show-all": showAllStations, "pult:clear-search": clearSearch });
    MR.commands.register("pult:player-fullscreen", function () {
      if (Pult.playerFullscreen) Pult.playerFullscreen.toggle();
    });
    if (Pult.menus) Pult.menus.init(ctx);
    if (Pult.library) Pult.library.init(ctx);
    if (Pult.table) Pult.table.init(ctx);
    if (Pult.player) Pult.player.init(ctx);
    if (Pult.settings) Pult.settings.init(ctx);
    if (Pult.groupEdit) Pult.groupEdit.init(ctx);
    if (!MR.layouts || typeof MR.layouts.init !== "function") applyLayout();
    bindStoreEvents(); }
  function dispose() {
    if (!initialized) return;
    initialized = false;
    offs.forEach(function (off) { if (typeof off === "function") off(); });
    offs = [];
    if (documentKeydownHandler) { document.removeEventListener("keydown", documentKeydownHandler); documentKeydownHandler = null; }
    if (Pult.menus) Pult.menus.closeAll({ restoreFocus: false, internal: true });
    if (Pult.table && typeof Pult.table.dispose === "function") Pult.table.dispose();
    if (Pult.groupEdit) Pult.groupEdit.dispose();
    if (Pult.library && typeof Pult.library.dispose === "function") Pult.library.dispose();
    if (Pult.player) { Pult.player.stop(); Pult.player.dispose(); }
    if (Pult.panels) Pult.panels.dispose();
    if (Pult.sidebar) Pult.sidebar.dispose();
    if (Pult.playerFullscreen) Pult.playerFullscreen.dispose();
    closePultModals();
    if (MR.domHost) MR.domHost.returnAll();
    tableRenderPending = false;
    healthRenderQueued = false;
    searchSeq += 1;
    lastPageScope = null;
    uiSnapshot = null;
    active = false; }
  /**
   * B17: оверлеем считается только то, что реально видно. Флаги слоя/меню/
   * сайдбара могут на мгновение пережить закрытие (или остаться от прежней
   * компоновки), и тогда скрытый узел навсегда блокировал глобальные
   * клавиши, в том числе Backquote в «Пульте».
   * B21: «страницы» (settings/stats) — состояние state.nav, не оверлей:
   * Ё/Backquote открывает палитру и на них; контентные слои — оверлеи.
   */
  function nodeVisible(node) {
    if (!node || node.hidden) return false;
    if (typeof node.getClientRects === "function") return node.getClientRects().length > 0;
    return true;
  }
  function isOverlayOpen() {
    if (Pult.groupEdit && typeof Pult.groupEdit.isOpen === "function" &&
        Pult.groupEdit.isOpen()) return true;
    if (Pult.panels.isOpen() && !pageLayerOpen() &&
        nodeVisible(dom.$("#pult-panel-layer", root))) return true;
    if (Pult.sidebar && Pult.sidebar.isOpen() && root &&
        root.classList.contains("pult--sidebar-open")) return true;
    return Boolean(Pult.menus && typeof Pult.menus.isOpen === "function" &&
      Pult.menus.isOpen() && nodeVisible(dom.$("#pult-menu", root)));
  }
  Pult.init = init;
  Pult.dispose = dispose;
  Pult.activate = activate;
  Pult.deactivate = deactivate;
  Pult.render = renderZones;
  Pult.openView = openView;
  Pult.openSettings = openSettings;
  Pult.openGeneralSettings = openGeneralSettings;
  Pult.openLegacySettings = openLegacySettings;
  Pult.selectCategory = selectCategory;
  /** B28: прокрутка таблицы к строке станции (маршрут layouts/console.js). */
  Pult.scrollToStation = scrollToStation;
  Pult.focusSearch = focusSearch;
  Pult.isOverlayOpen = isOverlayOpen;
  /** B21: открыт ли слой «страницы» (настройки/статистика). */
  Pult.isPageLayerOpen = pageLayerOpen;
  /**
   * 3.18.13: повторная синхронизация слоя с state.nav — редактор группы
   * закрывается напрямую (не через навигацию), и открытая под ним
   * «страница» (settings/stats) должна вернуть свой контент на место.
   */
  Pult.syncPageLayer = syncPageLayer;
  /** Закрывает плавающую панель (эквалайзер/записи) и возвращает её узел. */
  Pult.closePanelModal = closePanelModal;
  /** Плавающая панель общего назначения поверх «Пульта» (маршрут layouts). */
  Pult.openFloatingPanel = openFloatingPanel;
  Pult.closeFloatingPanel = closeFloatingPanel;
  Pult.isFloatingPanelOpen = isFloatingPanelOpen;
  })(window);
