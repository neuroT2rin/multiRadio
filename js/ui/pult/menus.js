/**
 * ui/pult/menus.js — собственные меню «Пульта»: верхняя полоса и меню строки.
 *
 * Это не старые .nav-menu: пункты строятся под представление «Пульт»,
 * отмечают состояние панелей/категорий и закрываются по клику вне, Esc
 * и выбору. Пункты-переключатели (menuitemcheckbox/aria-pressed) меню не
 * закрывают — как в ui/nav.js с 3.20.12. Команды вызываются через общую
 * шину MR.commands, данные — из общего MR.store.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const Pult = (MR.pult = MR.pult || {});
  const dom = MR.dom;

  let ctx = null;
  let menuEl = null;
  let state = {
    type: null,        // top | row | mobile
    name: "",
    anchor: null,
    rowPane: "main",
    rowStationId: "",
  };
  let listeners = [];
  /* T12: меню живут только в активном «Пульте»; deactivate снимает
     document/window-слушатели, activate возвращает их при открытии меню. */
  let active = true;

  function closeListeners() {
    listeners.forEach(function (off) {
      if (typeof off === "function") off();
    });
    listeners = [];
  }

  /**
   * T12: false — закрыть меню и снять глобальные слушатели; true — снова
   * разрешить открытие (слушатели вешаются при открытии, как и раньше).
   * Идемпотентно.
   */
  function setActive(next) {
    const value = Boolean(next);
    if (value === active) return;
    active = value;
    if (!value) closeAll({ restoreFocus: false, internal: true });
  }

  function addListener(target, type, handler, options) {
    target.addEventListener(type, handler, options);
    listeners.push(function () { target.removeEventListener(type, handler, options); });
  }

  function buttonLabel(text) {
    return dom.el("span", { class: "pult-menu__label", text: text });
  }

  function iconSpan(name) {
    return dom.el("span", { class: "pult-icon pult-menu__icon", "data-pult-icon": name, attrs: { "aria-hidden": "true" } });
  }

  /**
   * Пункт-переключатель, который не закрывает меню: чекбокс состояния
   * (`role="menuitemcheckbox"`) или кнопка с `aria-pressed`. Правило — по
   * ARIA-роли/атрибуту, а не по классам/порядку; обычные пункты и
   * радиопункты (`menuitemradio`) закрывают меню как раньше.
   */
  function isPersistentMenuItem(node) {
    if (!node || typeof node.getAttribute !== "function") return false;
    return node.getAttribute("role") === "menuitemcheckbox" ||
      node.getAttribute("aria-pressed") !== null;
  }

  function item(options) {
    const opts = options || {};
    const checkable = typeof opts.checked === "boolean";
    const button = dom.el("button", {
      type: "button",
      class: "pult-menu__item" + (opts.danger ? " pult-menu__item--danger" : ""),
      attrs: { type: "button", role: checkable ? "menuitemcheckbox" : "menuitem" },
      dataset: opts.command ? { command: opts.command } : undefined,
    });

    if (checkable) {
      const mark = dom.el("span", { class: "pult-icon pult-menu__icon", attrs: { "aria-hidden": "true" } });
      if (opts.checked) mark.setAttribute("data-pult-icon", "check");
      button.appendChild(mark);
      button.setAttribute("aria-checked", String(opts.checked));
    } else if (opts.icon) {
      button.appendChild(iconSpan(opts.icon));
    } else {
      button.appendChild(dom.el("span", { class: "pult-menu__icon", "aria-hidden": "true" }));
    }

    button.appendChild(buttonLabel(opts.label));
    if (opts.key) {
      button.appendChild(dom.el("span", { class: "pult-menu__key", text: opts.key }));
    }
    if (opts.submenu) {
      button.appendChild(dom.el("span", { class: "pult-icon pult-menu__arrow", "data-pult-icon": "chevronRight", attrs: { "aria-hidden": "true" } }));
    }

    button.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      if (opts.keepOpen) {
        if (typeof opts.onClick === "function") opts.onClick(event);
        renderMenuBody();
        return;
      }
      if (isPersistentMenuItem(button)) {
        // Пересобираем меню, чтобы обновить галочку/aria-checked, но оставляем
        // его открытым и возвращаем фокус на тот же по позиции пункт.
        const index = menuItems().indexOf(button);
        if (typeof opts.onClick === "function") opts.onClick(event);
        // Действие могло само закрыть меню (например, перенос в группу).
        if (!menuEl || menuEl.hidden) return;
        renderMenuBody(index);
        return;
      }
      closeAll({ restoreFocus: true });
      if (typeof opts.onClick === "function") opts.onClick(event);
    });

    return button;
  }

  function separator() {
    return dom.el("div", { class: "pult-menu__sep", role: "separator" });
  }

  function heading(text) {
    return dom.el("div", { class: "pult-menu__heading", role: "presentation", text: text });
  }

  function buildTopMenu(name) {
    const nodes = [];
    const ui = ctx.store.state.ui;

    if (name === "app") {
      nodes.push(item({
        label: "Настройки пульта…",
        icon: "settings",
        onClick: function () { ctx.actions.openSettings(); },
      }));
      nodes.push(item({
        label: "Общие настройки…",
        icon: "settings",
        onClick: function () { ctx.actions.openGeneralSettings(); },
      }));
      nodes.push(item({
        label: "Свои компоновки…",
        icon: "folder",
        command: "layouts:custom-panel",
        onClick: function () { MR.commands.run("layouts:custom-panel"); },
      }));
      nodes.push(separator());
      nodes.push(item({
        label: "Добавить станцию…",
        icon: "plus",
        onClick: function () { MR.commands.run("station:add"); },
      }));
      nodes.push(item({
        label: "Поиск станций по каталогам…",
        icon: "search",
        onClick: function () { MR.commands.run("search:open"); },
      }));
      nodes.push(item({
        label: "Проверить станции",
        icon: "status",
        onClick: function () { MR.commands.run("health:check"); },
      }));
      nodes.push(separator());
      nodes.push(item({
        label: "Экспорт плейлиста M3U",
        icon: "export",
        onClick: function () { MR.commands.run("playlist:export"); },
      }));
      nodes.push(item({
        label: "Экспорт плейлиста XSPF",
        icon: "export",
        onClick: function () { MR.commands.run("playlist:export-xspf"); },
      }));
      return nodes;
    }

    if (name === "view") {
      nodes.push(heading("Панели"));
      [
        ["sidebar", "Библиотека"],
        ["player", "Плеер"],
        ["wave", "Полоса потока"],
        ["status", "Строка состояния"],
        ["groups", "Группы"],
      ].forEach(function (entry) {
        const key = entry[0];
        nodes.push(item({
          label: entry[1],
          checked: ui.pult.panels[key] !== false,
          onClick: function () {
            ctx.store.setPultPrefs({ panels: { [key]: !(ui.pult.panels[key] !== false) } });
          },
        }));
      });
      nodes.push(separator());
      nodes.push(item({
        label: "Фон…",
        icon: "image",
        onClick: function () { ctx.actions.openSettings("background"); },
      }));
      if (MR.pip && MR.pip.supported) {
        nodes.push(item({
          label: "Плавающий мини-плеер",
          icon: "external",
          onClick: function () { MR.commands.run("ui:pip"); },
        }));
      }
      return nodes;
    }

    if (name === "playback") {
      const playback = ctx.store.state.playback || {};
      const active = Boolean(playback.isPlaying) || playback.status === "connecting" || playback.status === "buffering";
      nodes.push(item({
        label: active ? "Пауза" : "Воспроизвести",
        icon: active ? "pause" : "play",
        key: "Space",
        onClick: function () { MR.commands.run("playback:toggle"); },
      }));
      nodes.push(item({
        label: "Остановить",
        icon: "stop",
        key: "S",
        onClick: function () { MR.commands.run("playback:stop"); },
      }));
      nodes.push(item({
        label: "Следующая",
        icon: "next",
        key: "N",
        onClick: function () { MR.commands.run("playback:next"); },
      }));
      nodes.push(item({
        label: "Предыдущая",
        icon: "prev",
        key: "P",
        onClick: function () { MR.commands.run("playback:prev"); },
      }));
      nodes.push(separator());
      nodes.push(item({
        label: "Записать эфир",
        icon: "record",
        key: "R",
        onClick: function () { MR.commands.run("record:toggle"); },
      }));
      nodes.push(separator());
      nodes.push(heading("Таймер сна"));
      [["15 минут", 15], ["30 минут", 30], ["1 час", 60], ["2 часа", 120]].forEach(function (entry) {
        nodes.push(item({
          label: "Остановить через " + entry[0],
          icon: "timer",
          onClick: function () { MR.commands.run("timer:start", { dataset: { minutes: String(entry[1]) } }); },
        }));
      });
      nodes.push(item({
        label: "Отменить таймер",
        icon: "timerOff",
        onClick: function () { MR.commands.run("timer:cancel"); },
      }));
      return nodes;
    }

    if (name === "library") {
      const current = ctx.state.category;
      ["all", "favorites", "recent"].forEach(function (category) {
        const labels = { all: "Все станции", favorites: "Избранные", recent: "Недавние" };
        nodes.push(item({
          label: labels[category],
          checked: current === category,
          onClick: function () { ctx.actions.selectCategory(category); },
        }));
      });
      nodes.push(separator());
      nodes.push(item({
        label: "Создать группу…",
        icon: "plus",
        onClick: function () { MR.commands.run("group:create"); },
      }));
      nodes.push(item({
        label: "Поиск станций по каталогам…",
        icon: "globe",
        onClick: function () { MR.commands.run("search:open"); },
      }));
      nodes.push(item({
        label: "Проверить станции",
        icon: "status",
        onClick: function () { MR.commands.run("health:check"); },
      }));
      nodes.push(item({
        label: "Случайная станция",
        icon: "shuffle",
        onClick: function () { MR.commands.run("playback:random"); },
      }));
      return nodes;
    }

    if (name === "help") {
      nodes.push(item({
        label: "Горячие клавиши",
        icon: "help",
        key: "? / F1",
        onClick: function () { MR.commands.run("shortcuts:open"); },
      }));
      return nodes;
    }

    return nodes;
  }

  function buildMobileMenu() {
    const nodes = [];
    [
      ["app", "Пульт"],
      ["view", "Вид"],
      ["playback", "Плеер"],
      ["library", "Библиотека"],
      ["help", "Справка"],
    ].forEach(function (entry, index) {
      if (index > 0) nodes.push(separator());
      nodes.push(heading(entry[1]));
      Array.prototype.push.apply(nodes, buildTopMenu(entry[0]));
    });
    return nodes;
  }

  function buildRowMenu() {
    const store = ctx.store;
    const station = store.findStation(state.rowStationId);
    const nodes = [];
    if (!station) {
      nodes.push(item({ label: "Станция не найдена", onClick: function () {} }));
      return nodes;
    }

    if (state.rowPane === "groups") {
      nodes.push(item({
        label: "Назад",
        icon: "prev",
        keepOpen: true,
        onClick: function () {
          state.rowPane = "main";
        },
      }));
      nodes.push(separator());
      nodes.push(heading("Переместить в группу"));
      const currentGroup = store.getGroupOfStation(station.id);
      if (currentGroup) {
        nodes.push(item({
          label: "Без группы",
          icon: "close",
          onClick: function () { moveStation(station, null); },
        }));
      }
      if (!store.state.groups.length) {
        nodes.push(dom.el("p", { class: "pult-menu__empty", text: "Групп пока нет" }));
      } else {
        store.state.groups.forEach(function (group) {
          const current = Boolean(currentGroup && currentGroup.id === group.id);
          nodes.push(item({
            label: group.name,
            checked: current,
            onClick: function () { moveStation(station, group.id); },
          }));
        });
      }
      // B02: быстрый вход в редактор новой группы из меню строки.
      nodes.push(item({
        label: "Создать группу…",
        icon: "plus",
        onClick: function () { MR.commands.run("group:create"); },
      }));
      return nodes;
    }

    const playback = store.state.playback || {};
    const active = playback.stationId === station.id &&
      (playback.isPlaying || playback.status === "connecting" || playback.status === "buffering");
    const favorite = store.state.favorites.has(station.id);

    nodes.push(item({
      label: active ? "Пауза" : "Воспроизвести",
      icon: active ? "pause" : "play",
      onClick: function () { ctx.actions.playStation(station.id); },
    }));
    nodes.push(item({
      label: favorite ? "Убрать из избранного" : "В избранное",
      icon: favorite ? "starFill" : "star",
      onClick: function () { ctx.actions.toggleFavorite(station.id); },
    }));
    nodes.push(separator());
    nodes.push(item({
      label: "Редактировать…",
      icon: "edit",
      onClick: function () { MR.commands.run("station:edit", { dataset: { stationId: station.id } }); },
    }));
    nodes.push(item({
      label: "Ссылка…",
      icon: "link",
      onClick: function () { MR.commands.run("station:share", { dataset: { stationId: station.id } }); },
    }));
    nodes.push(item({
      label: "Радиокнопка 1–9…",
      icon: "radio",
      onClick: function () { MR.commands.run("station:assign-hotkey", { dataset: { stationId: station.id } }); },
    }));
    nodes.push(separator());
    nodes.push(item({
      label: "Переместить в группу",
      icon: "move",
      keepOpen: true,
      onClick: function () {
        state.rowPane = "groups";
      },
    }));
    return nodes;
  }

  function moveStation(station, groupId) {
    const store = ctx.store;
    const current = store.getGroupOfStation(station.id);
    if ((current && current.id === groupId) || (!current && !groupId)) {
      closeAll({ restoreFocus: true });
      MR.toast.info("Станция уже в этой группе.");
      return;
    }
    if (groupId && !store.getGroup(groupId)) {
      closeAll({ restoreFocus: true });
      MR.toast.error("Группа не найдена.");
      return;
    }
    if (current && current.id === groupId) {
      closeAll({ restoreFocus: true });
      return;
    }

    closeAll({ restoreFocus: true });
    const result = store.assignStationToGroup(station.id, groupId || null);
    if (!result) {
      MR.toast.error("Не удалось переместить станцию.");
      return;
    }
    if (groupId) {
      const group = store.getGroup(groupId);
      MR.toast.success("«" + station.name + "» перемещена в группу «" + (group ? group.name : groupId) + "».");
    } else {
      MR.toast.success("«" + station.name + "» убрана из группы.");
    }
  }

  function buildMenuBody() {
    if (!menuEl) return;
    let nodes = [];
    if (state.type === "row") nodes = buildRowMenu();
    else if (state.type === "mobile") nodes = buildMobileMenu();
    else nodes = buildTopMenu(state.name);
    menuEl.textContent = "";
    nodes.forEach(function (node) { menuEl.appendChild(node); });
    if (ctx.icons) ctx.icons.apply(menuEl);
  }

  /** Пересобирает меню; index — позиция пункта, который вернёт фокус. */
  function renderMenuBody(index) {
    buildMenuBody();
    if (typeof index === "number") {
      const items = menuItems();
      if (items.length) {
        items[Math.max(0, Math.min(index, items.length - 1))].focus();
      }
      return;
    }
    focusFirstItem();
  }

  function menuItems() {
    if (!menuEl) return [];
    return Array.prototype.slice.call(menuEl.querySelectorAll(".pult-menu__item:not([disabled])"));
  }

  function focusFirstItem() {
    const items = menuItems();
    if (items.length) items[0].focus();
  }

  function positionMenu(anchor) {
    if (!menuEl || !anchor) return;
    const margin = 8;
    const rect = anchor.getBoundingClientRect();
    const menuRect = menuEl.getBoundingClientRect();
    const viewportWidth = global.innerWidth || document.documentElement.clientWidth || 0;
    const viewportHeight = global.innerHeight || document.documentElement.clientHeight || 0;

    let left = state.type === "row" ? rect.right - menuRect.width : rect.left;
    if (left < margin) left = margin;
    if (viewportWidth && left + menuRect.width > viewportWidth - margin) {
      left = Math.max(margin, viewportWidth - margin - menuRect.width);
    }

    let top = rect.bottom + 2;
    if (viewportHeight && top + menuRect.height > viewportHeight - margin) {
      top = rect.top - menuRect.height - 2;
    }
    if (top < margin) top = margin;

    menuEl.style.left = Math.round(left) + "px";
    menuEl.style.top = Math.round(top) + "px";
  }

  function closeAll(options) {
    if (!menuEl || menuEl.hidden) {
      closeListeners();
      return;
    }
    const opts = options || {};
    const anchor = state.anchor;
    const type = state.type;
    menuEl.hidden = true;
    menuEl.textContent = "";
    closeListeners();

    if (state.anchor) state.anchor.setAttribute("aria-expanded", "false");
    if (type === "top") {
      Array.prototype.forEach.call(document.querySelectorAll("[data-pult-menu]"), function (button) {
        button.setAttribute("aria-expanded", "false");
      });
    }

    state.type = null;
    state.name = "";
    state.anchor = null;
    state.rowPane = "main";
    state.rowStationId = "";

    if (opts.restoreFocus && anchor && typeof anchor.focus === "function") {
      try { anchor.focus({ preventScroll: true }); } catch (error) { /* noop */ }
    }

    // Внешнее закрытие (не переключение на другое меню) сообщает контроллеру,
    // что пора дорисовать отложенный рендер таблицы (ui/pult/index.js).
    if (!opts.internal && ctx && ctx.actions &&
        typeof ctx.actions.menuClosed === "function") {
      ctx.actions.menuClosed();
    }
  }

  function openTop(name, anchor) {
    if (!active) return;
    if (state.type === "top" && state.name === name && state.anchor === anchor) {
      closeAll({ restoreFocus: false });
      return;
    }
    closeAll({ restoreFocus: false, internal: true });
    state.type = name === "mobile" ? "mobile" : "top";
    state.name = name;
    state.anchor = anchor;
    buildMenuBody();
    menuEl.hidden = false;
    menuEl.setAttribute("aria-label", name === "mobile" ? "Меню пульта" : "Меню «" + name + "»");
    if (anchor) anchor.setAttribute("aria-expanded", "true");
    positionMenu(anchor);
    listenForDismiss();
    focusFirstItem();
  }

  function openRow(anchor, stationId) {
    if (!active) return;
    if (state.type === "row" && state.rowStationId === stationId && state.anchor === anchor) {
      closeAll({ restoreFocus: false });
      return;
    }
    closeAll({ restoreFocus: false, internal: true });
    state.type = "row";
    state.name = "row";
    state.anchor = anchor;
    state.rowStationId = stationId;
    state.rowPane = "main";
    buildMenuBody();
    menuEl.hidden = false;
    menuEl.setAttribute("aria-label", "Действия со станцией");
    if (anchor) anchor.setAttribute("aria-expanded", "true");
    positionMenu(anchor);
    listenForDismiss();
    focusFirstItem();
  }

  function onDocumentPointerDown(event) {
    if (!menuEl || menuEl.hidden) return;
    const target = event.target;
    if (!target || !target.closest) return;
    if (menuEl.contains(target)) return;
    if (target.closest("#pult-menubar, #pult-menu-mobile, [data-pult-row-menu]")) return;
    closeAll({ restoreFocus: false });
  }

  // Прокрутка внутри самого меню (большой список групп и т.п.) не закрывает
  // его: улавливаем scroll в capture-фазе на document, но проверяем, что
  // прокручивается сам #pult-menu, а не страница/таблица.
  function onDocumentScroll(event) {
    if (!menuEl || menuEl.hidden) return;
    const target = event && event.target ? event.target : null;
    if (target && menuEl.contains(target)) return;
    closeAll({ restoreFocus: false });
  }

  function onDocumentKeydown(event) {
    if (!menuEl || menuEl.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAll({ restoreFocus: true });
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      closeAll({ restoreFocus: true });
    }
  }

  function onMenuKeydown(event) {
    if (!menuEl) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" &&
        event.key !== "Home" && event.key !== "End") return;
    const items = menuItems();
    if (!items.length) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement);
    if (event.key === "Home") {
      items[0].focus();
    } else if (event.key === "End") {
      items[items.length - 1].focus();
    } else if (event.key === "ArrowDown") {
      items[(current + 1 + items.length) % items.length].focus();
    } else {
      items[(current - 1 + items.length) % items.length].focus();
    }
  }

  function listenForDismiss() {
    closeListeners();
    addListener(document, "pointerdown", onDocumentPointerDown, true);
    addListener(global, "resize", function () { closeAll({ restoreFocus: false }); });
    addListener(document, "scroll", onDocumentScroll, true);
    // Клавиатура меню: стрелки — на самом списке, Esc/Tab — на документе.
    listenerOnMenu();
    addListener(document, "keydown", onDocumentKeydown);
  }

  function listenerOnMenu() {
    if (!menuEl) return;
    // Один обработчик на элемент меню; несколько открытий не дублируют его.
    menuEl.onkeydown = function (event) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp" ||
          event.key === "Home" || event.key === "End") {
        onMenuKeydown(event);
      }
    };
  }

  function isOpen() {
    return Boolean(menuEl && !menuEl.hidden);
  }

  function isRowOpen() {
    return Boolean(state.type === "row" && menuEl && !menuEl.hidden);
  }

  function init(context) {
    ctx = context;
    menuEl = dom.$("#pult-menu", ctx.root);
    if (!menuEl) return;
    menuEl.hidden = true;
  }

  Pult.menus = {
    init: init,
    setActive: setActive,
    openTop: openTop,
    openRow: openRow,
    openMobile: function (anchor) { openTop("mobile", anchor); },
    closeAll: closeAll,
    closeRow: function () {
      if (isRowOpen()) closeAll({ restoreFocus: false });
    },
    isOpen: isOpen,
    isRowOpen: isRowOpen,
  };

  // T12: «Пульт» активируется/деактивируется адаптером console.js, правки
  // которого вне этой задачи. Поэтому меню сами следят за MR.layouts.
  if (MR.layouts && typeof MR.layouts.onChange === "function") {
    MR.layouts.onChange(function (activeId) {
      setActive(activeId === "console");
    });
  }
})(window);
