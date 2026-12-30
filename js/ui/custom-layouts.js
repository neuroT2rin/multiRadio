/**
 * ui/custom-layouts.js — панель «Свои компоновки» (Ф2).
 *
 * Один и тот же контент показывает любая встроенная поверхность:
 *  - плавающая панель поверх представления — `MR.layouts.route(
 *    "openFloatingPanel", spec)` (адаптер сам решает, есть ли у него такая
 *    панель; в «Пульте» это #pult-panel-modal поверх представления, обычный
 *    контентный слой закрывается, выбранная страница сохраняется);
 *  - контентный слой активного представления — `MR.layouts.route("openPanel",
 *    spec)` для поверхностей без плавающей панели;
 *  - общая модалка `#modal-custom-layouts` — если оба маршрута вернули false.
 *
 * Модуль не знает названий представлений и не обращается к «Пульту» напрямую.
 * Установка/активация/удаление — только `MR.layoutLoader`; состояние и
 * метаданные — `MR.store` (чтение через его API, запись — действиями стора).
 * Пользовательские строки попадают в DOM только через `textContent`/`dom.el`.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;

  const COMMAND = "layouts:custom-panel";
  const PANEL_ID = "custom-layouts";
  const MODAL_ID = "modal-custom-layouts";
  const CONTENT_ID = "custom-layouts-content";

  const state = {
    initialized: false,
    surface: null,
    root: null,
    host: null,
    scope: null,
    fileInput: null,
    attachButton: null,
    errorNode: null,
    usageNode: null,
    listNode: null,
    emptyNode: null,
    titleNode: null,
    copyButton: null,
    wishesNode: null,
    // Пожелания живут только в памяти модуля: закрытие/повторное открытие
    // панели в рамках сессии сохраняет текст; в стор/localStorage не пишем.
    wishes: "",
  };

  function loader() {
    return MR.layoutLoader || null;
  }

  function toast(kind, message) {
    if (!message || !MR.toast || typeof MR.toast[kind] !== "function") return;
    MR.toast[kind](String(message));
  }

  function formatBytes(value) {
    const bytes = Number(value);
    if (MR.utils && typeof MR.utils.formatBytes === "function") {
      return MR.utils.formatBytes(Number.isFinite(bytes) ? bytes : 0);
    }
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 Б";
    if (bytes < 1024) return bytes + " Б";
    if (bytes < 1048576) return Math.round(bytes / 1024) + " КБ";
    return (bytes / 1048576).toFixed(1) + " МБ";
  }

  function dateText(timestamp) {
    const value = Number(timestamp);
    if (!Number.isFinite(value) || value <= 0) return "дата неизвестна";
    if (MR.utils && typeof MR.utils.formatRelative === "function") {
      return MR.utils.formatRelative(value);
    }
    return new Date(value).toLocaleDateString("ru-RU");
  }

  function usage() {
    const api = loader();
    if (!api || typeof api.getUsage !== "function") {
      return { count: 0, bytes: 0, maxBytes: 0, maxCssBytes: 0, maxTotalBytes: 0 };
    }
    try {
      const value = api.getUsage();
      return value && typeof value === "object" ? value : {};
    } catch (error) {
      return {};
    }
  }

  function installed() {
    const api = loader();
    if (!api || typeof api.getInstalled !== "function") return [];
    try {
      const list = api.getInstalled();
      return Array.isArray(list) ? list : [];
    } catch (error) {
      return [];
    }
  }

  function setError(message) {
    const text = message == null ? "" : String(message);
    if (state.errorNode) {
      state.errorNode.textContent = text;
      state.errorNode.hidden = !text;
    }
    if (text) toast("error", text);
  }

  function clearError() {
    if (!state.errorNode) return;
    state.errorNode.textContent = "";
    state.errorNode.hidden = true;
  }

  function limitsText() {
    const value = usage();
    const parts = [];
    if (Number(value.maxBytes) > 0) parts.push("файл до " + formatBytes(value.maxBytes));
    if (Number(value.maxCssBytes) > 0) parts.push("CSS до " + formatBytes(value.maxCssBytes));
    if (Number(value.maxTotalBytes) > 0) parts.push("всего до " + formatBytes(value.maxTotalBytes));
    return parts.length ? "Лимиты: " + parts.join(" · ") + "." : "Лимиты задаёт приложение.";
  }

  function usageText(count) {
    const value = usage();
    return "Занято " + formatBytes(value.bytes) + " из " + formatBytes(value.maxTotalBytes) +
      " · компоновок " + count;
  }

  /* ------------------------------------------------------------------------ */
  /* Список                                                                     */
  /* ------------------------------------------------------------------------ */

  function actionButton(label, action, className, handler) {
    return dom.el("button", {
      type: "button",
      class: "btn " + className + " custom-layouts__action",
      text: label,
      dataset: { action: action },
      onClick: function (event) {
        event.preventDefault();
        handler();
      },
    });
  }

  function scheduleRefresh() {
    const transition = MR.layoutTransition;
    if (!transition || typeof transition.whenIdle !== "function") return;
    transition.whenIdle(function () {
      if (state.root) renderList();
    });
  }

  function activateItem(item) {
    const api = loader();
    clearError();
    if (!api || typeof api.activate !== "function") {
      setError("Загрузчик компоновок недоступен.");
      return;
    }
    const request = typeof api.confirmActivation === "function"
      ? api.confirmActivation(item.id)
      : Promise.resolve(true);
    request.then(function (confirmed) {
      if (!confirmed) return;
      const result = api.activate(item.id);
      if (!result || !result.ok) {
        setError(result && result.error ? result.error : "Не удалось включить компоновку.");
        return;
      }
      // Панель не должна висеть поверх смены компоновки: закрываем свою
      // поверхность сразу, как это делает #setting-layout в настройках.
      close();
      scheduleRefresh();
    }, function () {
      // Отказ/ошибка подтверждения оставляют панель открытой и ничего не включают.
    });
  }

  function removeItem(item) {
    const api = loader();
    clearError();
    if (!api || typeof api.remove !== "function") {
      setError("Загрузчик компоновок недоступен.");
      return Promise.resolve(false);
    }
    if (!MR.modal || typeof MR.modal.confirm !== "function") {
      setError("Подтверждение недоступно.");
      return Promise.resolve(false);
    }
    return MR.modal.confirm({
      title: "Удалить компоновку?",
      message: "Компоновка «" + item.label + "» будет удалена. " +
        (item.active ? "Приложение вернётся на основную компоновку. " : "") +
        "Файл можно прикрепить заново.",
      confirmLabel: "Удалить",
      cancelLabel: "Отмена",
      danger: true,
    }).then(function (confirmed) {
      if (!confirmed) return false;
      const result = api.remove(item.id);
      if (!result || !result.ok) {
        setError(result && result.error ? result.error : "Не удалось удалить компоновку.");
        return false;
      }
      toast("success", "Компоновка «" + item.label + "» удалена.");
      renderList();
      scheduleRefresh();
      return true;
    });
  }

  function renameItem(item, nameNode) {
    const api = loader();
    clearError();
    if (!api || typeof api.rename !== "function") {
      setError("Загрузчик компоновок недоступен.");
      return;
    }
    const input = dom.el("input", {
      type: "text",
      class: "input input--compact custom-layouts__rename",
      value: item.label,
      attrs: { "aria-label": "Новое имя компоновки", maxlength: "60" },
    });
    let settled = false;

    function finish(save) {
      if (settled) return;
      settled = true;
      const next = String(input.value || "").trim();
      if (!save || !next || next === item.label) {
        renderList();
        return;
      }
      const result = api.rename(item.id, next);
      if (!result || !result.ok) {
        setError(result && result.error ? result.error : "Не удалось переименовать компоновку.");
      } else {
        toast("success", "Компоновка переименована: «" + next + "».");
      }
      renderList();
    }

    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        finish(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("blur", function () {
      finish(true);
    });

    if (nameNode.parentNode) nameNode.parentNode.replaceChild(input, nameNode);
    else renderList();
    try {
      input.focus({ preventScroll: true });
    } catch (error) {
      input.focus();
    }
    if (typeof input.select === "function") input.select();
  }

  function buildItem(item) {
    const ready = item.ready !== false;
    const active = Boolean(item.active);
    const nameNode = dom.el("span", {
      class: "custom-layouts__name",
      text: item.label || item.id,
      dataset: { name: "label" },
    });
    const meta = dom.el("span", {
      class: "custom-layouts__meta",
      text: "вер. " + (item.version || "—") + " · " + formatBytes(item.size) +
        " · " + dateText(item.updatedAt),
    });
    const status = dom.el("span", {
      class: "custom-layouts__status" + (active ? " is-active" : "") + (ready ? "" : " is-missing"),
      text: active ? "Активна" : (ready ? "Не активна" : "Не загружена"),
    });

    const actions = dom.el("div", { class: "custom-layouts__actions" });
    if (ready) {
      const activate = actionButton("Включить", "activate", "btn-outline", function () {
        activateItem(item);
      });
      if (active) {
        activate.disabled = true;
        activate.setAttribute("aria-current", "true");
        activate.setAttribute("aria-disabled", "true");
      }
      actions.appendChild(activate);
      actions.appendChild(actionButton("Переименовать", "rename", "btn-ghost", function () {
        renameItem(item, nameNode);
      }));
    }
    actions.appendChild(actionButton("Удалить", "delete", "btn-danger btn-ghost", function () {
      removeItem(item);
    }));

    const row = dom.el("div", { class: "custom-layouts__row" },
      nameNode,
      dom.el("div", { class: "custom-layouts__details" }, meta, status),
      actions
    );

    const entry = dom.el("li", {
      class: "custom-layouts__item",
      dataset: { layoutId: item.id },
      attrs: { "aria-label": item.label || item.id },
    }, row);

    if (!ready) {
      entry.appendChild(dom.el("p", {
        class: "custom-layouts__missing",
        text: "Файл не найден — прикрепите заново.",
      }));
    }
    return entry;
  }

  function renderList() {
    if (!state.listNode) return;
    const list = installed();
    state.listNode.textContent = "";
    list.forEach(function (item) { state.listNode.appendChild(buildItem(item)); });
    if (state.emptyNode) state.emptyNode.hidden = list.length > 0;
    if (state.usageNode) state.usageNode.textContent = usageText(list.length);
  }

  /* ------------------------------------------------------------------------ */
  /* Установка                                                                  */
  /* ------------------------------------------------------------------------ */

  function confirmReplace(text, fileName, duplicate) {
    if (!MR.modal || typeof MR.modal.confirm !== "function") {
      setError(duplicate && duplicate.error ? duplicate.error : "Компоновка уже установлена.");
      return Promise.resolve(false);
    }
    return MR.modal.confirm({
      title: "Заменить компоновку?",
      message: "Компоновка с id «" + (duplicate.id || "") + "» уже установлена." +
        (fileName ? " Заменить её файлом «" + fileName + "»?" : " Заменить её?"),
      confirmLabel: "Заменить",
      cancelLabel: "Отмена",
      danger: false,
    }).then(function (confirmed) {
      if (!confirmed) return false;
      const api = loader();
      const next = api && typeof api.install === "function"
        ? api.install(text, { replace: true })
        : { ok: false, error: "Загрузчик компоновок недоступен." };
      if (next && next.ok) {
        toast("success", "Компоновка заменена.");
        renderList();
        if (next.pending) scheduleRefresh();
        return true;
      }
      setError(next && next.error ? next.error : "Не удалось заменить компоновку.");
      return false;
    });
  }

  function installText(text, fileName) {
    const api = loader();
    clearError();
    if (!api || typeof api.install !== "function") {
      setError("Загрузчик компоновок недоступен.");
      return Promise.resolve(false);
    }
    const result = api.install(text);
    if (result && result.ok) {
      toast("success", "Компоновка установлена.");
      renderList();
      if (result.pending) scheduleRefresh();
      return Promise.resolve(true);
    }
    if (result && result.duplicate) {
      return confirmReplace(text, fileName, result);
    }
    setError(result && result.error ? result.error : "Не удалось установить компоновку.");
    return Promise.resolve(false);
  }

  function attachFile(file) {
    const api = loader();
    clearError();
    if (!file) return Promise.resolve(false);
    if (!api || typeof api.readFile !== "function") {
      setError("Загрузчик компоновок недоступен.");
      return Promise.resolve(false);
    }
    return api.readFile(file).then(function (result) {
      if (!result || !result.ok) {
        setError(result && result.error ? result.error : "Не удалось прочитать файл.");
        return false;
      }
      return installText(result.text, file.name);
    }, function (error) {
      setError(error && error.message ? error.message : "Не удалось прочитать файл.");
      return false;
    });
  }

  function handleFiles(files) {
    const list = files ? Array.prototype.slice.call(files) : [];
    if (!list.length) return;
    if (list.length > 1) {
      setError("Можно прикрепить только один файл за раз.");
      return;
    }
    attachFile(list[0]);
  }

  function copyText(text) {
    if (MR.share && typeof MR.share.copy === "function") {
      try {
        return Promise.resolve(MR.share.copy(text));
      } catch (error) {
        return Promise.resolve(false);
      }
    }
    const navigator = global.navigator;
    if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return false; }
      );
    }
    return Promise.resolve(false);
  }

  /** Ф3: готовый промпт для нейросети — в буфер обмена, без сети. */
  function copyPrompt() {
    clearError();
    const api = MR.layoutPrompt;
    const wishes = state.wishesNode
      ? String(state.wishesNode.value || "")
      : state.wishes;
    state.wishes = wishes;
    let text = "";
    try {
      text = api && typeof api.build === "function"
        ? String(api.build({ wishes: wishes }) || "")
        : "";
    } catch (error) {
      setError("Не удалось собрать промпт: " + (error && error.message ? error.message : "ошибка"));
      return;
    }
    if (!text) {
      setError("Промпт недоступен: модуль MR.layoutPrompt не загружен.");
      return;
    }
    const button = state.copyButton;
    if (button) button.disabled = true;
    copyText(text).then(function (ok) {
      if (button) button.disabled = false;
      if (ok) toast("success", "Промпт скопирован в буфер обмена.");
      else setError("Не удалось скопировать промпт — буфер обмена недоступен.");
    }, function () {
      if (button) button.disabled = false;
      setError("Не удалось скопировать промпт — буфер обмена недоступен.");
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Контент                                                                    */
  /* ------------------------------------------------------------------------ */

  function focusContent() {
    const target = state.attachButton || state.titleNode || state.root;
    if (!target || typeof target.focus !== "function") return;
    try {
      target.focus({ preventScroll: true });
    } catch (error) {
      target.focus();
    }
  }

  function teardownContent() {
    if (state.scope && typeof state.scope.dispose === "function") {
      state.scope.dispose();
    }
    state.scope = null;
    if (state.root && state.root.parentNode) {
      state.root.parentNode.removeChild(state.root);
    }
    state.root = null;
    state.host = null;
    state.fileInput = null;
    state.attachButton = null;
    state.errorNode = null;
    state.usageNode = null;
    state.listNode = null;
    state.emptyNode = null;
    state.titleNode = null;
    state.copyButton = null;
    state.wishesNode = null;
  }

  function buildContent(host) {
    if (!host) return false;
    teardownContent();

    const root = dom.el("div", { class: "custom-layouts", id: CONTENT_ID });
    const title = dom.el("h3", {
      class: "custom-layouts__heading",
      text: "Файлы компоновок",
      attrs: { tabindex: "-1" },
    });
    const hint = dom.el("p", {
      class: "custom-layouts__hint",
      text: "Файл компоновки — JSON с полями format, api, id, label, version, " +
        "capabilities, styles и code. Количество компоновок не ограничено.",
    });
    const limits = dom.el("p", { class: "custom-layouts__limits", text: limitsText() });
    const wishesLabel = dom.el("label", {
      class: "custom-layouts__wishes-label",
      text: "Пожелания к компоновке (необязательно)",
      attrs: { for: "custom-layouts-wishes" },
    });
    const wishesInput = dom.el("textarea", {
      id: "custom-layouts-wishes",
      class: "custom-layouts__wishes",
      value: state.wishes,
      attrs: {
        rows: "3",
        maxlength: "4000",
        placeholder: "Например: тёмный минимализм, крупный плеер, сетка карточек, " +
          "минимум анимаций, акцент на избранном…",
      },
    });
    wishesInput.addEventListener("input", function () {
      state.wishes = String(wishesInput.value || "");
    });
    const copyButton = dom.el("button", {
      type: "button",
      id: "custom-layouts-copy-prompt",
      class: "btn btn-outline custom-layouts__copy",
      text: "Скопировать промпт",
      onClick: function (event) {
        event.preventDefault();
        copyPrompt();
      },
    });
    const promptHint = dom.el("p", {
      class: "custom-layouts__prompt-hint",
      text: "Промпт для нейросети: маршрут по репозиторию, эталоны «Пульт» и " +
        "«Карточки», API и рабочий пример. JSON ставится без правок ядра; " +
        "пожелания из поля выше добавляются в промпт. Буфер обмена, без сети.",
    });

    const fileInput = dom.el("input", {
      type: "file",
      id: "custom-layouts-file",
      class: "custom-layouts__file",
      accept: ".json,application/json",
      attrs: { hidden: "" },
    });
    const attachButton = dom.el("button", {
      type: "button",
      id: "custom-layouts-attach",
      class: "btn btn-outline custom-layouts__attach",
      text: "Прикрепить файл…",
      onClick: function (event) {
        event.preventDefault();
        fileInput.click();
      },
    });
    const drop = dom.el("div", {
      class: "custom-layouts-drop",
      id: "custom-layouts-drop",
      attrs: { role: "button", tabindex: "0", "aria-label": "Перетащите JSON-файл компоновки" },
      text: "Перетащите JSON-файл сюда или нажмите, чтобы выбрать",
    });
    const errorNode = dom.el("p", {
      class: "custom-layouts-error",
      id: "custom-layouts-error",
      attrs: { role: "alert" },
    });
    errorNode.hidden = true;

    fileInput.addEventListener("change", function () {
      const files = fileInput.files || [];
      handleFiles(files);
      fileInput.value = "";
    });
    drop.addEventListener("click", function () { fileInput.click(); });
    drop.addEventListener("keydown", function (event) {
      if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
      event.preventDefault();
      fileInput.click();
    });
    drop.addEventListener("dragover", function (event) {
      event.preventDefault();
      drop.classList.add("is-dragover");
    });
    drop.addEventListener("dragleave", function () {
      drop.classList.remove("is-dragover");
    });
    drop.addEventListener("drop", function (event) {
      event.preventDefault();
      drop.classList.remove("is-dragover");
      handleFiles(event.dataTransfer && event.dataTransfer.files);
    });

    const usageNode = dom.el("p", {
      class: "custom-layouts__usage",
      id: "custom-layouts-usage",
      attrs: { "aria-live": "polite" },
    });
    const listNode = dom.el("ul", {
      class: "custom-layouts__list",
      id: "custom-layouts-list",
      attrs: { "aria-label": "Установленные компоновки" },
    });
    const emptyNode = dom.el("p", {
      class: "custom-layouts__empty",
      id: "custom-layouts-empty",
      text: "Пока нет ни одной своей компоновки. Прикрепите JSON-файл — он появится в списке.",
    });

    const attachRow = dom.el("div", { class: "custom-layouts__attach-row" },
      fileInput,
      attachButton,
      drop
    );

    root.appendChild(title);
    root.appendChild(hint);
    root.appendChild(limits);
    root.appendChild(dom.el("div", { class: "custom-layouts__prompt" },
      wishesLabel,
      wishesInput,
      dom.el("div", { class: "custom-layouts__prompt-row" }, copyButton, promptHint)
    ));
    root.appendChild(attachRow);
    root.appendChild(errorNode);
    root.appendChild(usageNode);
    root.appendChild(listNode);
    root.appendChild(emptyNode);
    host.appendChild(root);

    state.root = root;
    state.host = host;
    state.titleNode = title;
    state.copyButton = copyButton;
    state.wishesNode = wishesInput;
    state.fileInput = fileInput;
    state.attachButton = attachButton;
    state.errorNode = errorNode;
    state.usageNode = usageNode;
    state.listNode = listNode;
    state.emptyNode = emptyNode;

    if (MR.lifecycle && typeof MR.lifecycle.createScope === "function") {
      state.scope = MR.lifecycle.createScope("custom-layouts-ui");
      if (state.scope && typeof state.scope.store === "function") {
        state.scope.store("ui", function () {
          if (state.root) renderList();
        });
      }
    }
    renderList();
    return true;
  }

  /* ------------------------------------------------------------------------ */
  /* Поверхности                                                                */
  /* ------------------------------------------------------------------------ */

  function panelSpec() {
    return {
      id: PANEL_ID,
      title: "Свои компоновки",
      subtitle: "Прикрепление, включение и удаление файлов компоновок",
      wide: true,
      // Фокус плавающей панели — на «Прикрепить файл…» (MR.modal сам
      // поставит его в следующем кадре, не отбирая у контентного слоя).
      initialFocus: "#custom-layouts-attach",
      mount: function (body) {
        buildContent(body);
      },
      onClose: function () {
        teardownContent();
        state.surface = null;
      },
    };
  }

  function openInPanel() {
    if (!MR.layouts || typeof MR.layouts.route !== "function") return false;
    const opened = MR.layouts.route("openPanel", panelSpec());
    if (!opened) return false;
    state.surface = "panel";
    focusContent();
    return true;
  }

  function openInFloatingPanel() {
    if (!MR.layouts || typeof MR.layouts.route !== "function") return false;
    const opened = MR.layouts.route("openFloatingPanel", panelSpec());
    if (!opened) return false;
    state.surface = "floating";
    focusContent();
    return true;
  }

  function openInModal() {
    if (!MR.modal || typeof MR.modal.open !== "function") return false;
    const modal = dom.$("#" + MODAL_ID);
    if (!modal) return false;
    const body = modal.querySelector(".modal__body");
    if (!body || !buildContent(body)) return false;
    state.surface = "modal";
    MR.modal.open(modal, {
      initialFocus: state.attachButton || state.titleNode,
      onClose: function () {
        teardownContent();
        state.surface = null;
      },
    });
    return true;
  }

  function open() {
    if (state.root) {
      focusContent();
      return true;
    }
    if (openInFloatingPanel()) return true;
    if (openInPanel()) return true;
    if (openInModal()) return true;
    setError("Не удалось открыть панель «Свои компоновки».");
    return false;
  }

  function close() {
    if (state.surface === "floating" && MR.layouts && typeof MR.layouts.route === "function") {
      MR.layouts.route("closeFloatingPanel");
    } else if (state.surface === "panel" && MR.layouts && typeof MR.layouts.route === "function") {
      MR.layouts.route("closePanel");
    } else if (state.surface === "modal") {
      const modal = dom.$("#" + MODAL_ID);
      if (modal && MR.modal && typeof MR.modal.isOpen === "function" &&
          MR.modal.isOpen(modal) && typeof MR.modal.close === "function") {
        MR.modal.close(modal, { reason: "custom-layouts" });
      }
    }
    teardownContent();
    state.surface = null;
  }

  function isOpen() {
    if (!state.root) return false;
    if (state.surface === "floating") {
      if (!MR.layouts || typeof MR.layouts.route !== "function") return false;
      return Boolean(MR.layouts.route("isFloatingPanelOpen", PANEL_ID));
    }
    if (state.surface !== "modal") return true;
    const modal = dom.$("#" + MODAL_ID);
    return Boolean(modal && MR.modal && typeof MR.modal.isOpen === "function" &&
      MR.modal.isOpen(modal));
  }

  function init() {
    if (state.initialized) return;
    state.initialized = true;
    if (MR.commands && typeof MR.commands.register === "function") {
      MR.commands.register(COMMAND, function () { open(); });
    }
  }

  function dispose() {
    close();
    state.wishes = "";
    if (MR.commands && typeof MR.commands.unregister === "function") {
      MR.commands.unregister(COMMAND);
    }
    state.initialized = false;
  }

  MR.customLayoutsUI = {
    COMMAND: COMMAND,
    PANEL_ID: PANEL_ID,
    MODAL_ID: MODAL_ID,
    CONTENT_ID: CONTENT_ID,
    init: init,
    open: open,
    close: close,
    isOpen: isOpen,
    render: renderList,
    dispose: dispose,
    _buildContent: buildContent,
    _teardown: teardownContent,
  };
})(window);
