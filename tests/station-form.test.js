/**
 * tests/station-form.test.js — проверка источника в форме станции без браузера.
 * Запуск: node tests/station-form.test.js
 *
 * DOM подменён минимальными узлами: проверяются кнопка «Проверить» в строке,
 * статус в .source-row__probe (aria-live), неизменность store и черновика,
 * гейт минималистичного режима, отмена и игнорирование устаревшего ответа.
 */
"use strict";

const path = require("path");
const assert = require("assert");

function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    clear: () => map.clear(),
    get size() { return map.size; },
  };
}

/* --------------------------------------------------------------------------
   Минимальный DOM: только то, что использует форма станции и её тест.
   -------------------------------------------------------------------------- */

function attrValue(node, name) {
  if (Object.prototype.hasOwnProperty.call(node.attributes, name)) {
    return node.attributes[name];
  }
  if (name.indexOf("data-") === 0) {
    const key = name.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
    if (Object.prototype.hasOwnProperty.call(node.dataset, key)) {
      return String(node.dataset[key]);
    }
  }
  return null;
}

function matchSimple(node, selector) {
  if (!selector || !node || !node.tagName) return false;
  if (selector.charAt(0) === "#") return node.id === selector.slice(1);
  if (selector.charAt(0) === ".") {
    return node.className.split(/\s+/).indexOf(selector.slice(1)) !== -1;
  }
  const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(selector);
  if (attr) {
    const value = attrValue(node, attr[1]);
    if (value === null) return false;
    return attr[2] === undefined ? true : value === attr[2];
  }
  return node.tagName === selector.toUpperCase();
}

function matchesSelector(node, selector) {
  return String(selector).split(",").some((part) => matchSimple(node, part.trim()));
}

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag || "").toUpperCase();
    this.id = "";
    this.className = "";
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this._text = "";
  }

  get textContent() {
    if (this._text) return this._text;
    return this.children.map((child) => child.textContent).join("");
  }

  set textContent(value) {
    this.children.forEach((child) => { child.parentNode = null; });
    this.children = [];
    this._text = value === undefined || value === null ? "" : String(value);
  }

  get innerHTML() {
    return "";
  }

  set innerHTML(value) {
    this.children.forEach((child) => { child.parentNode = null; });
    this.children = [];
    this._text = value ? String(value) : "";
  }

  appendChild(child) {
    if (!child) return child;
    if (child.parentNode) {
      const index = child.parentNode.children.indexOf(child);
      if (index !== -1) child.parentNode.children.splice(index, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index !== -1) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }

  setAttribute(name, value) {
    const text = String(value);
    this.attributes[name] = text;
    if (name === "id") this.id = text;
    if (name === "class") this.className = text;
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null;
  }

  removeAttribute(name) {
    delete this.attributes[name];
    if (name === "id") this.id = "";
    if (name === "class") this.className = "";
  }

  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }

  removeEventListener(type, handler) {
    const list = this.listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  }

  emit(type, extra) {
    const event = Object.assign({
      type: type,
      target: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this._stopped = true; },
    }, extra || {});

    let node = this;
    while (node) {
      event.currentTarget = node;
      (node.listeners[type] || []).slice().forEach((handler) => handler(event));
      if (event._stopped) break;
      node = node.parentNode;
    }
    return event;
  }

  click() {
    return this.emit("click");
  }

  focus() {}

  matches(selector) {
    return matchesSelector(this, selector);
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (matchesSelector(node, selector)) return node;
      node = node.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) {
    const result = [];
    const visit = (node) => {
      node.children.forEach((child) => {
        if (matchesSelector(child, selector)) result.push(child);
        visit(child);
      });
    };
    visit(this);
    return result;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }
}

function el(tag, props) {
  const node = new FakeNode(tag);
  const options = props || {};

  Object.keys(options).forEach((key) => {
    const value = options[key];
    if (value === undefined || value === null || value === false) return;
    if (key === "class" || key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
    else if (key === "attrs") {
      Object.keys(value).forEach((attr) => node.setAttribute(attr, String(value[attr])));
    } else if (key.slice(0, 2) === "on" && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else {
      node[key] = value;
    }
  });

  const appendChild = (child) => {
    if (child === undefined || child === null || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(appendChild);
      return;
    }
    if (child instanceof FakeNode) {
      node.appendChild(child);
      return;
    }
    const text = new FakeNode("#text");
    text.textContent = String(child);
    node.appendChild(text);
  };
  Array.prototype.slice.call(arguments, 2).forEach(appendChild);

  return node;
}

const body = new FakeNode("body");
const document = {
  body: body,
  createElement: (tag) => new FakeNode(tag),
  createTextNode: (text) => {
    const node = new FakeNode("#text");
    node.textContent = String(text);
    return node;
  },
  querySelector: (selector) => body.querySelector(selector),
  querySelectorAll: (selector) => body.querySelectorAll(selector),
};

global.window = global;
global.localStorage = createStorage();
global.document = document;

/* --- Форма станции и окружение --- */
const modal = el("div", { id: "modal-station", class: "modal", hidden: true });
const title = el("h2", { id: "station-modal-title" });
const subtitle = el("p", { id: "station-modal-subtitle" });
const form = el("form", { id: "station-form" });
const nameInput = el("input", { id: "st-name", value: "" });
const emojiInput = el("input", { id: "st-emoji", value: "📻" });
const genreInput = el("input", { id: "st-genre", value: "" });
const groupSelect = el("select", { id: "st-group" });
const sourcesList = el("div", { id: "st-sources", class: "sources-list" });
const summary = el("p", { id: "station-form-error", hidden: true });
const submitButton = el("button", { id: "station-submit", type: "submit", text: "Добавить" });
const deleteButton = el("button", { id: "station-delete", type: "button", text: "Удалить", hidden: true });
const shareButton = el("button", { id: "station-share", type: "button", text: "Ссылка", hidden: true });
const hotkeyButton = el("button", { id: "station-hotkey", type: "button", text: "⌗ Радиокнопка", hidden: true });
const addSourceButton = el("button", { id: "st-add-source", type: "button", text: "+ Добавить источник" });
const repairButton = el("button", { id: "st-repair", type: "button", text: "Найти потоки", hidden: true });

[
  nameInput,
  el("p", { attrs: { "data-error-for": "name" } }),
  emojiInput,
  genreInput,
  el("p", { attrs: { "data-error-for": "genre" } }),
  sourcesList,
  el("p", { attrs: { "data-error-for": "sources" } }),
  addSourceButton,
  repairButton,
  groupSelect,
  el("p", { attrs: { "data-error-for": "groupId" } }),
  summary,
  deleteButton,
  shareButton,
  hotkeyButton,
  submitButton,
].forEach((node) => form.appendChild(node));
modal.appendChild(title);
modal.appendChild(subtitle);
modal.appendChild(form);
body.appendChild(modal);

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/search-providers.js",
  "js/core/storage.js",
  "js/core/state.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;

MR.dom = {
  $: (selector, scope) => (scope || document).querySelector(selector),
  $$: (selector, scope) => (scope || document).querySelectorAll(selector),
  el: el,
};

const probeCalls = [];
const toasts = [];
let modalOptions = null;

MR.radioSearch = {
  probeSource(url, options) {
    const opts = options || {};
    const entry = { url: url, options: opts, signal: opts.signal };
    probeCalls.push(entry);
    return new Promise((resolve, reject) => {
      entry.resolve = resolve;
      entry.reject = reject;
    });
  },
};

MR.commands = {
  handlers: {},
  register(name, handler) { this.handlers[name] = handler; },
};

MR.toast = {
  success(message) { toasts.push({ type: "success", message }); },
  error(message) { toasts.push({ type: "error", message }); },
  info(message) { toasts.push({ type: "info", message }); },
};

MR.audio = {
  stop() {},
  playStation() {},
};

MR.modal = {
  open(target, options) {
    modalOptions = options || {};
    target.hidden = false;
    target.__closeHandler = modalOptions.onClose || null;
  },
  close(target) {
    if (!target || target.hidden) return;
    target.hidden = true;
    const handler = target.__closeHandler;
    target.__closeHandler = null;
    if (typeof handler === "function") handler("manual");
  },
  isOpen(target) {
    return Boolean(target && !target.hidden);
  },
  confirm() {
    return Promise.resolve(false);
  },
};

store.init();
require(path.join(root, "js/ui/station-form.js"));
MR.stationForm.init();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function openForm() {
  if (MR.modal.isOpen(modal)) MR.modal.close(modal);
  if (store.state.ui.perfMode) store.setPerfMode(false);
  MR.stationForm.open({ mode: "edit", stationId: "fip" });
  return sourcesList.querySelectorAll(".source-row");
}

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name, error });
    console.log("  ✗ " + name + " — " + error.message);
  } finally {
    if (MR.modal.isOpen(modal)) MR.modal.close(modal);
    store.setPerfMode(false);
    probeCalls.length = 0;
  }
}

(async () => {
  console.log("\nStation form probe");

  await test("кнопка «Проверить» проверяет только URL своей строки и не меняет store/черновик", async () => {
    const rows = openForm();
    assert.strictEqual(rows.length, 2, "у fip два источника");

    const row = rows[0];
    const other = rows[1];
    const button = row.querySelector(".source-row__check");
    const status = row.querySelector(".source-row__probe");
    assert.ok(button, "кнопка проверки в строке");
    assert.strictEqual(button.textContent, "Проверить");
    assert.strictEqual(button.type, "button");
    assert.strictEqual(button.hidden, false);
    assert.ok(status, "статус проверки в строке");
    assert.strictEqual(status.getAttribute("role"), "status");
    assert.strictEqual(status.getAttribute("aria-live"), "polite");

    const urlInput = row.querySelector('[data-field="url"]');
    const url = urlInput.value;
    const stationBefore = JSON.stringify(store.findStation("fip").sources);
    const draftBefore = JSON.stringify(MR.stationForm.getDraft());

    button.click();
    assert.strictEqual(probeCalls.length, 1, "проверяется один URL");
    assert.strictEqual(probeCalls[0].url, url);
    assert.strictEqual(probeCalls[0].options.refresh, true);
    assert.strictEqual(status.textContent, "Проверяется…");
    assert.strictEqual(status.dataset.state, "checking");

    probeCalls[0].resolve({ state: "online", title: "Поток отвечает", ok: true });
    await sleep(0);
    assert.strictEqual(status.textContent, "Поток доступен.");
    assert.strictEqual(status.dataset.state, "online");
    assert.strictEqual(JSON.stringify(store.findStation("fip").sources), stationBefore, "store не изменён");
    assert.strictEqual(JSON.stringify(MR.stationForm.getDraft()), draftBefore, "черновик не изменён");
    assert.strictEqual(
      other.querySelector(".source-row__probe").textContent,
      "",
      "статус чужой строки не тронут"
    );
  });

  await test("недоступный поток показывает причину в aria-live", async () => {
    const rows = openForm();
    const row = rows[0];
    row.querySelector(".source-row__check").click();
    assert.strictEqual(probeCalls.length, 1);

    probeCalls[0].resolve({ state: "offline", title: "Таймаут проверки", ok: false });
    await sleep(0);
    const status = row.querySelector(".source-row__probe");
    assert.strictEqual(status.textContent, "Поток не отвечает: таймаут проверки.");
    assert.strictEqual(status.dataset.state, "offline");

    row.querySelector(".source-row__check").click();
    assert.strictEqual(probeCalls.length, 2);
    probeCalls[1].resolve({ state: "unknown", title: "Некорректный адрес потока", ok: false });
    await sleep(0);
    assert.strictEqual(status.textContent, "Не удалось проверить поток: некорректный адрес потока.");
    assert.strictEqual(status.dataset.state, "unknown");
  });

  await test("повторный клик отменяет прошлую проверку, устаревший ответ не перезаписывает новый", async () => {
    const rows = openForm();
    const row = rows[0];
    const button = row.querySelector(".source-row__check");
    const status = row.querySelector(".source-row__probe");

    button.click();
    button.click();
    assert.strictEqual(probeCalls.length, 2);
    assert.strictEqual(probeCalls[0].signal.aborted, true, "первая проба отменена");
    assert.strictEqual(probeCalls[1].signal.aborted, false);
    assert.strictEqual(status.textContent, "Проверяется…");

    probeCalls[0].resolve({ state: "online", title: "Поток отвечает", ok: true });
    await sleep(0);
    assert.strictEqual(status.textContent, "Проверяется…", "старый ответ проигнорирован");
    assert.strictEqual(status.dataset.state, "checking");

    probeCalls[1].resolve({ state: "offline", title: "Поток не открылся", ok: false });
    await sleep(0);
    assert.strictEqual(status.textContent, "Поток не отвечает: поток не открылся.");
    assert.strictEqual(status.dataset.state, "offline");
  });

  await test("смена URL и закрытие формы отменяют проверку, запоздавший ответ игнорируется", async () => {
    const rows = openForm();
    const row = rows[0];
    const status = row.querySelector(".source-row__probe");
    const urlInput = row.querySelector('[data-field="url"]');

    row.querySelector(".source-row__check").click();
    assert.strictEqual(probeCalls.length, 1);
    assert.strictEqual(probeCalls[0].signal.aborted, false);

    urlInput.value = "https://example.com/changed.mp3";
    urlInput.emit("input");
    assert.strictEqual(probeCalls[0].signal.aborted, true, "смена URL отменяет пробу");
    assert.strictEqual(status.textContent, "", "статус очищен");
    probeCalls[0].resolve({ state: "online", title: "Поток отвечает", ok: true });
    await sleep(0);
    assert.strictEqual(status.textContent, "", "запоздавший ответ не вернул статус");

    row.querySelector(".source-row__check").click();
    assert.strictEqual(probeCalls.length, 2);
    assert.strictEqual(probeCalls[1].url, "https://example.com/changed.mp3");

    MR.modal.close(modal);
    assert.strictEqual(probeCalls[1].signal.aborted, true, "закрытие формы отменяет пробу");
    assert.strictEqual(status.textContent, "");
    probeCalls[1].resolve({ state: "offline", title: "Таймаут проверки", ok: false });
    await sleep(0);
    assert.strictEqual(status.textContent, "", "ответ после закрытия не показан");
  });

  await test("минималистичный режим скрывает кнопку, отменяет проверку и не запускает новую", async () => {
    const rows = openForm();
    const row = rows[0];
    const button = row.querySelector(".source-row__check");
    const status = row.querySelector(".source-row__probe");

    button.click();
    assert.strictEqual(probeCalls.length, 1);
    assert.strictEqual(probeCalls[0].signal.aborted, false);

    store.setPerfMode(true);
    assert.strictEqual(button.hidden, true, "кнопка скрыта");
    assert.strictEqual(probeCalls[0].signal.aborted, true, "проверка отменена");
    assert.strictEqual(status.textContent, "");
    button.click();
    assert.strictEqual(probeCalls.length, 1, "в perfMode новая проверка не запускается");

    store.setPerfMode(false);
    assert.strictEqual(button.hidden, false, "кнопка снова видна");
    button.click();
    assert.strictEqual(probeCalls.length, 2);
    assert.strictEqual(probeCalls[1].signal.aborted, false);

    probeCalls[1].resolve({ state: "online", title: "Поток отвечает", ok: true });
    await sleep(0);
    assert.strictEqual(status.textContent, "Поток доступен.");
  });

  await test("пустой URL не запускает проверку, удаление строки отменяет её", async () => {
    let rows = openForm();
    let row = rows[0];
    let urlInput = row.querySelector('[data-field="url"]');

    urlInput.value = "   ";
    urlInput.emit("input");
    row.querySelector(".source-row__check").click();
    assert.strictEqual(probeCalls.length, 0);
    let status = row.querySelector(".source-row__probe");
    assert.strictEqual(status.textContent, "Не указан адрес потока.");
    assert.strictEqual(status.dataset.state, "unknown");

    row.querySelector(".source-row__check").click();
    // Пустой URL всё ещё не запускает Audio; вернём адрес и проверим отмену при удалении.
    urlInput.value = "https://example.com/removed.mp3";
    urlInput.emit("input");
    row.querySelector(".source-row__check").click();
    assert.strictEqual(probeCalls.length, 1);
    assert.strictEqual(probeCalls[0].signal.aborted, false);

    row.querySelector(".source-row__remove").click();
    assert.strictEqual(probeCalls[0].signal.aborted, true, "удаление строки отменяет пробу");
    assert.strictEqual(sourcesList.querySelectorAll(".source-row").length, 1);
  });

  await test("кнопка ⌗ «Радиокнопка» в форме: видна в правке, скрыта при добавлении, показывает цифру", async () => {
    // Правка существующей станции: кнопка видна и несёт data-station-id.
    openForm();
    assert.strictEqual(hotkeyButton.hidden, false, "в режиме правки кнопка ⌗ видна");
    assert.strictEqual(hotkeyButton.dataset.stationId, "fip", "кнопка привязана к станции");
    assert.strictEqual(hotkeyButton.textContent, "⌗ Радиокнопка", "без назначения — нейтральная подпись");

    // Назначение цифры меняет подпись без переоткрытия формы.
    store.setStationHotkey("4", "fip");
    assert.strictEqual(hotkeyButton.textContent, "⌗ Радиокнопка 4", "назначенная цифра видна на кнопке");

    // Снятие цифры возвращает нейтральную подпись.
    store.setStationHotkey("4", null);
    assert.strictEqual(hotkeyButton.textContent, "⌗ Радиокнопка", "после снятия цифры подпись нейтральная");

    // Новая станция: назначать нечего — кнопка скрыта. Назначенная перед
    // этим цифра не протекает в подпись скрытой кнопки (3.17.36): open(add)
    // сбрасывает textContent/title/aria-label.
    store.setStationHotkey("4", "fip");
    MR.stationForm.open({ mode: "add" });
    assert.strictEqual(hotkeyButton.hidden, true, "в режиме добавления кнопка ⌗ скрыта");
    assert.ok(!hotkeyButton.dataset.stationId, "в режиме добавления кнопка без станции");
    assert.strictEqual(hotkeyButton.textContent, "⌗ Радиокнопка",
      "в режиме добавления подпись сброшена к нейтральной");
    assert.strictEqual(hotkeyButton.getAttribute("title"), null,
      "в режиме добавления tooltip кнопки снят");
    store.setStationHotkey("4", null);
  });

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
