/**
 * ui/pult/library.js — левая библиотека «Пульта»: категории и группы.
 *
 * Разметка статична (index.html), здесь только наполнение списка групп,
 * счётчики и активные состояния. Данные станций/групп выводятся через
 * textContent/dom.el; пользовательские строки не попадают в HTML.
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

  function setActive(button, active) {
    if (!button) return;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }

  function createGroupRow(group) {
    const count = group.stationIds.length;
    const isActive = ctx.state.category === "group" && ctx.state.groupId === group.id;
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

    return dom.el("div", {
      class: "pult-group" +
        (isActive ? " is-active" : "") +
        (isEditing ? " is-editing" : ""),
    }, select, edit);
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

    const categoryButtons = dom.$$("[data-pult-category]", ctx.root);
    Array.prototype.forEach.call(categoryButtons, function (button) {
      const category = button.getAttribute("data-pult-category");
      setActive(button, ctx.state.category === category);
    });

    setCount("#pult-count-all", state.stations.length);
    setCount("#pult-count-favorites", state.favorites.size);
    setCount("#pult-count-recent", state.recent.length);

    setActive(dom.$('[data-pult-category="all"]', ctx.root), ctx.state.category === "all");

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
  };
})(window);
