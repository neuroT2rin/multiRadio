/**
 * ui/pult/library.js — левая библиотека «Пульта»: категории и группы.
 *
 * Разметка статична (index.html), здесь только наполнение списка групп,
 * счётчики и активные состояния. Данные станций/групп выводятся через
 * textContent/dom.el; пользовательские строки не попадают в HTML.
 *
 * №19: при открытом контентном слое (контроллер pult/index.js) активна
 * только кнопка панели (data-pult-open): подсветка категории/группы
 * гаснет через refreshActive, а при закрытии возвращается тем же
 * refreshActive. Состояние фильтров (ctx.state) не меняется — гаснет
 * только визуальная подсветка.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const Pult = (MR.pult = MR.pult || {});
  const dom = MR.dom;

  let ctx = null;
  let groupsHost = null;

  function setCount(selector, value) {
    const node = dom.$(selector);
    if (node) node.textContent = String(value);
  }

  /** Открытый контентный слой «Пульта» гасит подсветку категории/группы. */
  function contentLayerOpen() {
    if (Pult.panels && typeof Pult.panels.isOpen === "function") {
      try { return Pult.panels.isOpen(); } catch (error) { return false; }
    }
    return false;
  }

  function setActive(button, active) {
    if (!button) return;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }

  function createGroupRow(group) {
    const count = group.stationIds.length;
    // №19: при открытом слое ни одна группа не подсвечена.
    const isActive = !contentLayerOpen() &&
      ctx.state.category === "group" && ctx.state.groupId === group.id;
    // B02: редактируемая группа выделяется в библиотеке.
    const isEditing = MR.pult && MR.pult.groupEdit && MR.pult.groupEdit.isOpen(group.id);

    const select = dom.el("button", {
      type: "button",
      class: "pult-group__main",
      dataset: { pultGroup: group.id },
      attrs: { title: "Показать станции группы «" + group.name + "»" },
    },
      dom.el("span", { class: "pult-icon pult-group__icon", "data-pult-icon": "folder", attrs: { "aria-hidden": "true" } }),
      dom.el("span", { class: "pult-group__name", text: group.name }),
      dom.el("span", { class: "pult-group__count", text: String(count) })
    );

    const edit = dom.el("button", {
      type: "button",
      class: "pult-iconbtn pult-iconbtn--tiny pult-group__edit",
      dataset: { command: "group:edit", groupId: group.id },
      attrs: { "aria-label": "Редактировать группу " + group.name, title: "Редактировать группу" },
    }, dom.el("span", { class: "pult-icon", "data-pult-icon": "edit", attrs: { "aria-hidden": "true" } }));

    if (isActive) select.setAttribute("aria-current", "page");
    else if (isEditing) select.setAttribute("aria-current", "true");

    return dom.el("div", {
      class: "pult-group" +
        (isActive ? " is-active" : "") +
        (isEditing ? " is-editing" : ""),
    }, select, edit);
  }

  /** Точечное обновление подсветки: категории и группы, без пересборки. */
  function applyCategoryActive() {
    if (!ctx) return;
    const layerOpen = contentLayerOpen();
    // B08: редактируемая группа заметна и при открытом слое — это не
    // выбранная категория, а состояние «сейчас правится».
    const editor = Pult.groupEdit;
    const editingGroupId = layerOpen && editor && typeof editor.editingGroupId === "function"
      ? editor.editingGroupId()
      : null;
    const categoryButtons = dom.$$("[data-pult-category]", ctx.root);
    Array.prototype.forEach.call(categoryButtons, function (button) {
      const category = button.getAttribute("data-pult-category");
      // №19: открытый слой гасит категорию — активна только кнопка панели.
      setActive(button, !layerOpen && ctx.state.category === category);
    });
    if (layerOpen) {
      // Группы: снимаем только .is-active (редактируемая остаётся is-editing).
      const groupNodes = groupsHost ? groupsHost.querySelectorAll(".pult-group") : [];
      Array.prototype.forEach.call(groupNodes, function (node) {
        const main = node.querySelector(".pult-group__main");
        const groupId = main ? main.getAttribute("data-pult-group") : null;
        const isEditing = Boolean(editingGroupId && groupId === editingGroupId);
        node.classList.toggle("is-active", false);
        node.classList.toggle("is-editing", isEditing);
        if (main) {
          if (isEditing) main.setAttribute("aria-current", "true");
          else main.removeAttribute("aria-current");
        }
      });
      return;
    }
    setActive(dom.$('[data-pult-category="all"]', ctx.root), ctx.state.category === "all");
    Array.prototype.forEach.call(
      groupsHost ? groupsHost.querySelectorAll(".pult-group") : [],
      function (node) {
        const main = node.querySelector(".pult-group__main");
        const groupId = main ? main.getAttribute("data-pult-group") : null;
        const active = ctx.state.category === "group" && groupId === ctx.state.groupId;
        const isEditing = Boolean(editor && typeof editor.isOpen === "function" &&
          editor.isOpen(groupId));
        node.classList.toggle("is-active", active);
        node.classList.toggle("is-editing", isEditing);
        if (main) {
          if (active) main.setAttribute("aria-current", "page");
          else if (isEditing) main.setAttribute("aria-current", "true");
          else main.removeAttribute("aria-current");
        }
      }
    );
  }

  function renderGroups() {
    if (!groupsHost) return;
    const groups = ctx.store.state.groups;

    groupsHost.textContent = "";
    if (!groups.length) {
      groupsHost.appendChild(dom.el("p", {
        class: "pult-groups__empty",
        text: "Групп нет",
      }));
      return;
    }

    const fragment = document.createDocumentFragment();
    groups.forEach(function (group) {
      fragment.appendChild(createGroupRow(group));
    });
    groupsHost.appendChild(fragment);
    if (ctx.icons) ctx.icons.apply(groupsHost);
  }

  function render() {
    if (!ctx) return;
    const state = ctx.store.state;

    // №19: при открытом контентном слое категория не подсвечена —
    // активна только кнопка панели (updateOpenPanelHighlight в index.js).
    applyCategoryActive();

    setCount("#pult-count-all", state.stations.length);
    setCount("#pult-count-favorites", state.favorites.size);
    setCount("#pult-count-recent", state.recent.length);

    // При поиске и фильтрах активная категория остаётся, но счётчик
    // «видимых» показывает фактическое число строк в таблице.
    const headingMeta = dom.$("#pult-heading-meta");
    if (headingMeta) {
      const visible = typeof ctx.store.getVisibleStations === "function"
        ? ctx.store.getVisibleStations().length
        : state.stations.length;
      headingMeta.textContent = visible === state.stations.length
        ? state.stations.length + " " + ctx.utils.pluralRu(state.stations.length, "station")
        : visible + " из " + state.stations.length + " " + ctx.utils.pluralRu(state.stations.length, "stationGen");
    }

    renderGroups();
  }

  /**
   * №19: подсветка категорий/групп обновляется при открытии и закрытии
   * контентного слоя — без пересборки списка (render) и без потери фокуса.
   */
  function refreshActive() {
    applyCategoryActive();
  }

  function init(context) {
    ctx = context;
    groupsHost = dom.$("#pult-groups", ctx.root);

    ctx.root.addEventListener("click", function (event) {
      const categoryButton = event.target.closest
        ? event.target.closest("[data-pult-category]")
        : null;
      if (categoryButton && ctx.root.contains(categoryButton)) {
        ctx.actions.selectCategory(categoryButton.getAttribute("data-pult-category"));
        return;
      }

      const groupButton = event.target.closest
        ? event.target.closest("[data-pult-group]")
        : null;
      if (groupButton && ctx.root.contains(groupButton)) {
        ctx.actions.selectGroup(groupButton.getAttribute("data-pult-group"));
      }
    });

    render();
  }

  Pult.library = {
    init: init,
    render: render,
    refreshActive: refreshActive,
  };
})(window);
