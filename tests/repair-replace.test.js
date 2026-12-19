/**
 * tests/repair-replace.test.js — замена сломанного потока при заполненной
 * станции (F11) без браузера. Запуск: node tests/repair-replace.test.js
 *
 * DOM подменён минимальными узлами (как tests/station-form.test.js): станция
 * с 6/6 источниками открывает режим замены в окне «Корректировка станции»,
 * пользователь выбирает строку и найденный поток; проверяются:
 *  - замена ровно одного источника черновика без перестановки остальных;
 *  - отмена окна сохраняет прежний URL (черновик не меняется);
 *  - сохранение формы (updateStation с полным sources) заменяет один URL,
 *    порядок остальных не меняется, health не подставляется;
 *  - незаполненная станция работает как раньше (appendSources, без replace).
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
   Минимальный DOM (как tests/station-form.test.js)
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
  if (selector.indexOf(" ") !== -1) {
    // Составной селектор «класс тег»: .repair-item input — потомок с классом.
    const compound = /^(\.[\w-]+)\s+([\w-]+)$/.exec(selector);
    if (compound) {
      const parentClass = compound[1];
      const childTag = compound[2];
      if (node.tagName !== childTag.toUpperCase()) return false;
      let node2 = node.parentNode;
      while (node2) {
        if (matchSimple(node2, parentClass)) return true;
        node2 = node2.parentNode;
      }
    }
    return false;
  }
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
    this.type = "";
    this.checked = false;
    this.name = "";
    this._text = "";
  }

  get classList() {
    const self = this;
    return {
      add(...names) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        names.forEach((name) => set.add(name));
        self.className = Array.from(set).join(" ");
      },
      remove(...names) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        names.forEach((name) => set.delete(name));
        self.className = Array.from(set).join(" ");
      },
      toggle(name, force) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        const target = force === undefined ? !set.has(name) : Boolean(force);
        if (target) set.add(name);
        else set.delete(name);
        self.className = Array.from(set).join(" ");
        return target;
      },
      contains(name) {
        return self.className.split(/\s+/).indexOf(name) !== -1;
      },
    };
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
    if (name === "type") this.type = text;
    if (name === "name") this.name = text;
    // data-* атрибуты отражаются в dataset, как в реальном DOM.
    if (name.indexOf("data-") === 0) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
      this.dataset[key] = text;
    }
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
    if (name.indexOf("data-") === 0) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, char) => char.toUpperCase());
      delete this.dataset[key];
    }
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
    } else if (key.slice(0, 5) === "data-") {
      // data-* ключи идут через setAttribute, чтобы попадать в dataset.
      node.setAttribute(key, String(value));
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

/* --- Форма станции и окно корректировки --- */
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
  submitButton,
].forEach((node) => form.appendChild(node));
modal.appendChild(title);
modal.appendChild(subtitle);
modal.appendChild(form);
body.appendChild(modal);

/* --- Окно «Корректировка станции» --- */
const repairModal = el("div", { id: "modal-repair", class: "modal", hidden: true });
const repairTitle = el("h2", { id: "repair-modal-title" });
const repairSubtitle = el("p", { id: "repair-modal-subtitle" });
const repairHint = el("p", { id: "repair-hint" });
const repairReplace = el("div", { id: "repair-replace", class: "repair-replace", hidden: true });
const repairReplaceLabel = el("p", { id: "repair-replace-label", text: "Заменить источник" });
const repairOld = el("div", { id: "repair-old", class: "repair-old", attrs: { role: "group" } });
repairReplace.appendChild(repairReplaceLabel);
repairReplace.appendChild(repairOld);
const repairStatus = el("p", { id: "repair-status", attrs: { role: "status" }, hidden: true });
const repairList = el("div", { id: "repair-list", class: "checklist repair-list", attrs: { role: "group" } });
const repairSubmit = el("button", { id: "repair-submit", type: "button", text: "Добавить выбранные" });

repairModal.appendChild(repairTitle);
repairModal.appendChild(repairSubtitle);
repairModal.appendChild(repairHint);
repairModal.appendChild(repairReplace);
repairModal.appendChild(repairStatus);
repairModal.appendChild(repairList);
repairModal.appendChild(repairSubmit);
body.appendChild(repairModal);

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

const searchCalls = [];
const probeCalls = [];
const toasts = [];

MR.radioSearch = {
  search(filters, options) {
    const opts = options || {};
    const call = { filters: filters, signal: opts.signal };
    searchCalls.push(call);
    return new Promise((resolve) => {
      call.resolve = resolve;
    });
  },
  probeStation(record, options) {
    const opts = options || {};
    const entry = { record: record, options: opts, signal: opts.signal };
    probeCalls.push(entry);
    return new Promise((resolve) => {
      entry.resolve = resolve;
    });
  },
  probeSource() {
    return Promise.resolve({ state: "online", title: "Поток отвечает", ok: true });
  },
  normalizeName(value) {
    return String(value === undefined || value === null ? "" : value)
      .toLowerCase()
      .replace(/ё/g, "е")
      .replace(/[^a-zа-я0-9]+/g, " ")
      .trim();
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
  warning(message) { toasts.push({ type: "warning", message }); },
};

MR.audio = {
  stop() {},
  playStation() {},
};

MR.modal = {
  open(target, options) {
    const opts = options || {};
    target.hidden = false;
    target.__closeHandler = opts.onClose || null;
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

/* --- Тестовая станция: 6 из 6 источников, часть сломана --- */
const FULL_SOURCES = [
  { url: "https://radio.example/full-1.mp3", bitrate: 320 },
  { url: "https://radio.example/full-2.mp3", bitrate: 256 },
  { url: "https://radio.example/full-3.mp3", bitrate: 192 },
  { url: "https://radio.example/full-4.mp3", bitrate: 128 },
  { url: "https://radio.example/full-5.mp3", bitrate: 96 },
  { url: "https://radio.example/full-6.mp3", bitrate: 64 },
];
const stationId = store.addStation({
  name: "Full Station",
  genre: "Test",
  sources: FULL_SOURCES.slice(),
  groupId: "",
}).station.id;

// Health: сломан 4-й источник (index 3, bitrate 128).
store.setHealth(stationId, {
  sources: [
    { ok: true, reason: null },
    { ok: true, reason: null },
    { ok: true, reason: null },
    { ok: false, reason: "timeout" },
    { ok: true, reason: null },
    { ok: true, reason: null },
  ],
});

/* --- Найденные каталогом потоки той же станции --- */
const SEARCH_RESULT = {
  results: [{
    name: "Full Station",
    providers: [{ id: "rb", label: "Radio Browser" }],
    sources: [
      { url: "https://cdn.example/full-hi.mp3", bitrate: 320 },
      { url: "https://cdn.example/full-mid.mp3", bitrate: 128 },
      // Этот URL уже занят текущей станцией — не предлагается ни в добавлении,
      // ни в режиме замены (замена на тот же адрес — дубль).
      { url: "https://radio.example/full-1.mp3", bitrate: 320 },
    ],
  }],
  errors: [],
};

require(path.join(root, "js/ui/station-form.js"));
require(path.join(root, "js/ui/station-repair.js"));
MR.stationForm.init();
MR.stationRepair.init();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function openForm(id) {
  if (MR.modal.isOpen(modal)) MR.modal.close(modal);
  MR.stationForm.open({ mode: "edit", stationId: id });
  return sourcesList.querySelectorAll(".source-row");
}

function rowUrl(row) {
  const input = row.querySelector('[data-field="url"]');
  return input ? input.value.trim() : "";
}

function rowBitrate(row) {
  const input = row.querySelector('[data-field="bitrate"]');
  return input ? input.value : "";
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
    if (MR.modal.isOpen(repairModal)) MR.modal.close(repairModal);
    if (MR.modal.isOpen(modal)) MR.modal.close(modal);
    searchCalls.length = 0;
    probeCalls.length = 0;
    toasts.length = 0;
  }
}

/** Открывает форму станции и запускает корректировку (поиск уже «отвечен»). */
async function runRepairFor(id) {
  openForm(id);
  searchCalls.length = 0;
  const promise = MR.stationRepair.open();
  await sleep(0);
  searchCalls[0].resolve(SEARCH_RESULT);
  await promise;
  await sleep(0);
}

(async () => {
  console.log("\nRepair replace (F11)");

  await test("заполненная станция (6/6) открывает режим замены, а не отказ", async () => {
    await runRepairFor(stationId);
    assert.ok(MR.modal.isOpen(repairModal), "окно корректировки открыто");
    assert.strictEqual(repairReplace.hidden, false, "секция замены видна");
    assert.strictEqual(repairTitle.textContent, "Замена потока станции «Full Station»");

    const oldItems = repairOld.querySelectorAll(".repair-old__item");
    assert.strictEqual(oldItems.length, 6, "все 6 источников перечислены");
    assert.strictEqual(
      oldItems[0].querySelector(".repair-old__url").textContent,
      "radio.example"
    );
    assert.strictEqual(
      oldItems[0].querySelector(".repair-old__bitrate").textContent,
      "320 kbps"
    );
    // Битрейт 0 показывается как «не указан».
    assert.strictEqual(repairSubmit.textContent, "Заменить выбранный поток");
  });

  await test("сломанный источник по health предвыбран для замены", async () => {
    await runRepairFor(stationId);
    const radios = repairOld.querySelectorAll(".repair-old__input");
    assert.strictEqual(radios.length, 6);
    assert.strictEqual(radios[3].checked, true, "выбран 4-й (сломанный) источник");
    assert.strictEqual(radios[0].checked, false);
    assert.ok(
      repairOld.querySelectorAll(".repair-old__item")[3].classList.contains("is-selected"),
      "строка подсвечена"
    );
  });

  await test("отмена окна сохраняет прежний URL: черновик не меняется", async () => {
    const before = JSON.stringify(store.findStation(stationId).sources);

    await runRepairFor(stationId);

    // Выбираем строку и поток, но отменяем окно.
    const radios = repairOld.querySelectorAll(".repair-old__input");
    radios[0].checked = true;
    radios[0].emit("change");
    await sleep(0);

    const checkboxes = repairList.querySelectorAll(".repair-item input");
    checkboxes[0].checked = true;
    checkboxes[0].emit("change");
    await sleep(0);

    MR.modal.close(repairModal);
    await sleep(0);

    const rows = sourcesList.querySelectorAll(".source-row");
    assert.strictEqual(rows.length, 6);
    assert.strictEqual(rowUrl(rows[0]), FULL_SOURCES[0].url, "URL не изменился");
    assert.strictEqual(JSON.stringify(store.findStation(stationId).sources), before, "store не тронут");
  });

  await test("замена меняет ровно один источник черновика, порядок остальных сохраняется", async () => {
    await runRepairFor(stationId);

    // Сброс health-предвыбора: явно выберем строку 0 (320 kbps).
    const radios = repairOld.querySelectorAll(".repair-old__input");
    radios[0].checked = true;
    radios[0].emit("change");
    await sleep(0);

    // Отмечаем найденный поток 128 kbps (full-mid).
    const checkboxes = repairList.querySelectorAll(".repair-item input");
    checkboxes[1].checked = true;
    checkboxes[1].emit("change");
    await sleep(0);

    repairSubmit.click();
    await sleep(0);

    const rows = sourcesList.querySelectorAll(".source-row");
    assert.strictEqual(rows.length, 6, "число строк не изменилось");
    assert.strictEqual(rowUrl(rows[0]), "https://cdn.example/full-mid.mp3", "строка 0 заменена");
    assert.strictEqual(rowBitrate(rows[0]), "128", "битрейт строки 0 заменён");
    for (let i = 1; i < 6; i += 1) {
      assert.strictEqual(rowUrl(rows[i]), FULL_SOURCES[i].url, "строка " + i + " на месте");
      assert.strictEqual(rowBitrate(rows[i]), String(FULL_SOURCES[i].bitrate), "битрейт " + i + " на месте");
    }
    assert.strictEqual(MR.modal.isOpen(repairModal), false, "окно корректировки закрыто");
    assert.ok(toasts.some((t) => t.type === "success"), "тост об успехе");
  });

  await test("в replace-режиме можно выбрать только один найденный поток", async () => {
    await runRepairFor(stationId);

    const checkboxes = repairList.querySelectorAll(".repair-item input");
    checkboxes[0].checked = true;
    checkboxes[0].emit("change");
    await sleep(0);
    checkboxes[1].checked = true;
    checkboxes[1].emit("change");
    await sleep(0);

    assert.strictEqual(checkboxes[0].checked, false, "первый поток снят");
    assert.strictEqual(checkboxes[1].checked, true, "второй поток выбран");

    MR.modal.close(repairModal);
  });

  await test("замена через сохранение формы: updateStation получает полный sources, порядок сохраняется", async () => {
    // Черновик уже заменён предыдущим тестом... переоткроем и заменим строку 1.
    const before = store.findStation(stationId).sources;
    assert.strictEqual(before.length, 6);

    await runRepairFor(stationId);
    const radios = repairOld.querySelectorAll(".repair-old__input");
    radios[1].checked = true;
    radios[1].emit("change");
    await sleep(0);

    const checkboxes = repairList.querySelectorAll(".repair-item input");
    checkboxes[0].checked = true; // full-hi 320
    checkboxes[0].emit("change");
    await sleep(0);

    repairSubmit.click();
    await sleep(0);

    // Отправка формы — как пользователь нажимает «Сохранить».
    const result = store.updateStation(stationId, {
      name: "Full Station",
      genre: "Test",
      emoji: "📻",
      groupId: "",
      sources: MR.stationForm.getDraft().sources.map((source) => ({
        url: source.url,
        bitrate: source.bitrate,
      })),
    });

    assert.ok(result.ok, "updateStation прошёл");
    const saved = store.findStation(stationId).sources;
    assert.strictEqual(saved.length, 6);
    assert.strictEqual(saved[1].url, "https://cdn.example/full-hi.mp3", "строка 1 заменена");
    assert.strictEqual(saved[1].bitrate, 320);
    assert.strictEqual(saved[0].url, before[0].url, "строка 0 не переставлена");
    for (let i = 2; i < 6; i += 1) {
      assert.strictEqual(saved[i].url, before[i].url, "строка " + i + " не переставлена");
    }

    // Health по старому URL не подставляется: station.sources[3] (сломанный)
    // был ok:false; после замены строки 1 health.sources[1] остаётся прежним
    // (сверка подписи в health.js отменяет запись; тут только store).
    assert.strictEqual(store.getHealth(stationId).sources[3].ok, false, "health не подменён");
    assert.ok(result.streamChanged, "streamChanged: URL изменился");
  });

  await test("незаполненная станция работает как раньше: appendSources, секция замены скрыта", async () => {
    const halfId = store.addStation({
      name: "Half Station",
      genre: "Test",
      sources: [{ url: "https://half.example/one.mp3", bitrate: 128 }],
      groupId: "",
    }).station.id;

    openForm(halfId);
    searchCalls.length = 0;
    const promise = MR.stationRepair.open();
    await sleep(0);
    searchCalls[0].resolve({
      results: [{
        name: "Half Station",
        providers: [{ id: "rb", label: "Radio Browser" }],
        sources: [{ url: "https://cdn.example/half-new.mp3", bitrate: 192 }],
      }],
      errors: [],
    });
    await promise;
    await sleep(0);

    assert.ok(MR.modal.isOpen(repairModal), "окно открыто");
    assert.strictEqual(repairReplace.hidden, true, "секция замены скрыта");
    assert.strictEqual(repairSubmit.textContent, "Добавить выбранные");
    assert.strictEqual(repairTitle.textContent, "Дополнительные потоки станции «Half Station»");

    // Кандидат по умолчанию выбран (не replace-режим).
    const checkboxes = repairList.querySelectorAll(".repair-item input");
    assert.strictEqual(checkboxes.length, 1);
    assert.strictEqual(checkboxes[0].checked, true, "поток отмечен по умолчанию");

    repairSubmit.click();
    await sleep(0);

    const rows = sourcesList.querySelectorAll(".source-row");
    assert.strictEqual(rows.length, 2, "источник добавлен строкой");
    assert.strictEqual(rowUrl(rows[1]), "https://cdn.example/half-new.mp3");
    assert.strictEqual(MR.modal.isOpen(repairModal), false);
  });

  await test("replaceSource не принимает мусорный URL и неверный индекс", async () => {
    openForm(stationId);
    const before = sourcesList.querySelectorAll(".source-row");

    assert.strictEqual(MR.stationForm.replaceSource(0, { url: "not-a-url", bitrate: 320 }), false);
    assert.strictEqual(MR.stationForm.replaceSource(99, { url: "https://ok.example/a.mp3", bitrate: 320 }), false);
    assert.strictEqual(MR.stationForm.replaceSource(-1, { url: "https://ok.example/a.mp3", bitrate: 320 }), false);
    assert.strictEqual(MR.stationForm.replaceSource(1.5, { url: "https://ok.example/a.mp3", bitrate: 320 }), false);

    const after = sourcesList.querySelectorAll(".source-row");
    assert.strictEqual(after.length, before.length, "число строк не изменилось");
    assert.strictEqual(rowUrl(after[0]), rowUrl(before[0]), "URL не изменился");
  });

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
