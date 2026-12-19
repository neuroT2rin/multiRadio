/**
 * tests/playback-search-preview.test.js — предпрослушивание в поиске (A1/A3)
 * без браузера: DOM подменён минимальными узлами, Audio — стабом.
 *
 * Проверяется: один Audio на панель; активное превью переживает перерисовку
 * при догрузке каталога (кнопка перепривязывается по ключу результата и URL);
 * новый запрос и закрытие панели гасят звук; после ручного стопа эфира панель
 * не возобновляет его; арбитраж с эфиром через MR.audio.beginAudibleSession.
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
    this.title = "";
    this._text = "";
  }

  get classList() {
    const node = this;
    return {
      add(...names) {
        names.forEach((name) => {
          if (node.className.split(/\s+/).indexOf(name) === -1) {
            node.className = (node.className + " " + name).trim();
          }
        });
      },
      remove(...names) {
        const rest = node.className.split(/\s+/).filter((name) => names.indexOf(name) === -1);
        node.className = rest.join(" ");
      },
      toggle(name, force) {
        const has = node.className.split(/\s+/).indexOf(name) !== -1;
        const next = force === undefined ? !has : Boolean(force);
        if (next) this.add(name); else this.remove(name);
        return next;
      },
      contains(name) {
        return node.className.split(/\s+/).indexOf(name) !== -1;
      },
    };
  }

  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node === global.document.body;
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

  get innerHTML() { return ""; }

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

  click() { return this.emit("click"); }

  focus() {}

  matches(selector) { return matchesSelector(this, selector); }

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

/* --- Окружение --- */

const uiBody = new FakeNode("body");
const uiModal = el("div", { id: "modal-search", class: "modal", hidden: true });
const uiModalBody = el("div", { class: "modal__body" });
const uiQuery = el("input", { id: "search-query" });
const uiCountry = el("select", { id: "search-country" });
const uiGenre = el("input", { id: "search-genre" });
const uiLanguage = el("select", { id: "search-language" });
const uiResults = el("ul", { id: "search-results", class: "search-results" });
const uiEmpty = el("div", { id: "search-empty", hidden: true },
  el("p", { class: "empty-state__title" }),
  el("p", { class: "empty-state__text" }));
const uiCount = el("span", { id: "search-count", text: "0 станций" });
const uiStatus = el("span", { id: "search-status", hidden: true });
const uiError = el("p", { id: "search-error", hidden: true });
const uiClear = el("button", { id: "search-clear", type: "button", text: "Сбросить" });
const uiRecheck = el("button", {
  id: "search-recheck",
  class: "btn btn-ghost btn-sm search-recheck",
  type: "button",
  hidden: true,
},
  el("span", { class: "search-recheck__icon", "aria-hidden": "true", text: "↻" }),
  el("span", { class: "search-recheck__label", text: "Проверить видимые" }));
const uiViewList = el("button", { type: "button", dataset: { searchView: "list" } });
const uiViewGrid = el("button", { type: "button", dataset: { searchView: "grid" } });

[
  uiViewList, uiViewGrid, uiCount, uiStatus, uiRecheck, uiClear, uiError,
  uiResults, uiEmpty, uiQuery, uiCountry, uiGenre, uiLanguage,
].forEach((node) => uiModalBody.appendChild(node));
uiModal.appendChild(uiModalBody);
uiBody.appendChild(uiModal);

const windowListeners = {};
global.window = global;
global.Node = FakeNode;
global.Element = FakeNode;
global.document = {
  body: uiBody,
  createElement: (tag) => new FakeNode(tag),
  createDocumentFragment: () => new FakeNode("#fragment"),
  createTextNode: (text) => {
    const node = new FakeNode("#text");
    node.textContent = String(text);
    return node;
  },
  querySelector: (selector) => uiBody.querySelector(selector),
  querySelectorAll: (selector) => uiBody.querySelectorAll(selector),
  addEventListener() {},
  removeEventListener() {},
};
global.addEventListener = function (type, handler) {
  (windowListeners[type] = windowListeners[type] || []).push(handler);
};
global.removeEventListener = function (type, handler) {
  const list = windowListeners[type] || [];
  const index = list.indexOf(handler);
  if (index !== -1) list.splice(index, 1);
};
global.localStorage = createStorage();

/* --- Стаб Audio: считает создания, помнит src и paused --- */
const createdAudios = [];
class PreviewAudioStub {
  constructor() {
    this.src = "";
    this.currentSrc = "";
    this.paused = true;
    this.preload = "none";
    this.playCount = 0;
    this.pauseCount = 0;
    this.handlers = {};
    createdAudios.push(this);
  }
  addEventListener(type, handler) {
    (this.handlers[type] = this.handlers[type] || []).push(handler);
  }
  removeEventListener() {}
  emit(type) {
    (this.handlers[type] || []).slice().forEach((handler) => handler({ type: type }));
  }
  play() {
    this.playCount += 1;
    this.paused = false;
    return { catch() {} };
  }
  pause() {
    this.pauseCount += 1;
    this.paused = true;
  }
  load() {}
  removeAttribute(name) {
    if (name === "src") {
      this.src = "";
      this.currentSrc = "";
    }
  }
  getAttribute(name) {
    return name === "src" && this.src ? this.src : null;
  }
  setAttribute(name, value) {
    if (name === "src") this.src = String(value);
  }
}

global.Audio = PreviewAudioStub;

/* --- Модули приложения --- */
const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/search-providers.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/services/analyser.js",
  "js/services/audio.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();
MR.audio.init();

MR.dom = {
  $: (selector, scope) => (scope || global.document).querySelector(selector),
  $$: (selector, scope) => Array.prototype.slice.call((scope || global.document).querySelectorAll(selector)),
  el: (MR.utils && MR.utils.el) || el,
  on(target, type, handler) {
    if (!target) return function () {};
    target.addEventListener(type, handler);
    return function off() { target.removeEventListener(type, handler); };
  },
};

/* --- Заглушки каталогов и уведомлений --- */
let searchQueue = [];
const probeCalls = [];
let probePending = [];

MR.radioSearch = {
  search(filters, handlers) {
    const opts = handlers || {};
    const first = searchQueue.length ? searchQueue[0] : null;
    const list = first || [];
    const last = searchQueue.length > 1 ? searchQueue[searchQueue.length - 1] : list;
    if (searchQueue.length) opts.onBatch({ results: list, provider: null, fallback: true });
    if (searchQueue.length > 1) {
      // Догрузка каталога: promise резолвится после late-порции (как в
      // реальном radio-search — после onDone со всеми результатами).
      return new Promise(function (resolve) {
        setTimeout(function () {
          opts.onBatch({ results: searchQueue[1], provider: "late", fallback: true });
          opts.onDone({ results: last, errors: [], aborted: false });
          resolve({ results: last, errors: [], aborted: false });
        }, 0);
      });
    }
    opts.onDone({ results: list, errors: [], aborted: false });
    return Promise.resolve({ results: list, errors: [], aborted: false });
  },
  probeStation(record, options) {
    const entry = { record: record, options: options || {} };
    probeCalls.push(entry);
    probePending.push(entry);
    return new Promise((resolve) => { entry.resolve = resolve; });
  },
  findStationByRecord() { return null; },
};

const notices = [];
store.on("notice", (notice) => notices.push(notice || {}));

MR.commands = {
  handlers: {},
  register(name, handler) { this.handlers[name] = handler; },
  registerMany(map) { Object.keys(map).forEach((key) => { this.handlers[key] = map[key]; }); },
  run(name) {
    const handler = this.handlers[name];
    if (typeof handler === "function") handler({ dataset: {} });
  },
};

MR.modal = {
  open(target, options) {
    target.hidden = false;
    target.__onClose = (options || {}).onClose || null;
  },
  close(target) {
    if (!target || target.hidden) return;
    target.hidden = true;
    const handler = target.__onClose;
    target.__onClose = null;
    if (typeof handler === "function") handler("manual");
  },
  isOpen(target) {
    return Boolean(target && !target.hidden);
  },
  confirm() { return Promise.resolve(false); },
};

MR.toast = {
  success() {}, error() {}, info() {}, warning() {},
};

/* --- Реальный station-search + заглушки зависимых UI --- */
MR.stationRepair = { init() {}, open() {}, isOpen() { return false; } };
MR.groupsUI = { openEditor() {} };
MR.stationForm = {
  open() {}, getDraft() { return {}; }, appendSources() {},
};

require(path.join(root, "js/ui/station-search.js"));
MR.stationSearch.init();

/* --- Хелперы --- */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fakeRecord(name, url, bitrate) {
  return {
    name: name,
    country: "",
    countryCode: "",
    language: "",
    codec: "",
    genre: "Тест",
    homepage: "",
    primaryUrl: url,
    bitrates: [bitrate || 128],
    providers: [{ id: "catalog", label: "Каталог" }],
    sources: [{ url: url, bitrate: bitrate || 128, codec: "", provider: "catalog", providerLabel: "Каталог" }],
    tags: [],
  };
}

function openPanel(batches) {
  if (MR.modal.isOpen(uiModal)) MR.modal.close(uiModal);
  searchQueue = batches.slice();
  MR.stationSearch.open();
  return searchQueue;
}

/**
 * createdAudios[0] — внутренний <audio> плеера (создан в MR.audio.init до
 * превью); превью создаётся лениво и переиспользуется, поэтому «новый Audio»
 * отслеживаем по числу созданных после инициализации.
 */
function liveAudio() {
  return createdAudios[0];
}

function previewAudioEl() {
  return createdAudios[createdAudios.length - 1];
}

function previewCreated() {
  return createdAudios.length - 1;
}

function previewButtonOf(card) {
  return card.querySelector(".search-card__preview");
}

function cards() {
  return uiResults.querySelectorAll(".search-card")
    .filter((node) => !node.classList.contains("search-card--skeleton"));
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
    if (MR.modal.isOpen(uiModal)) MR.modal.close(uiModal);
    probeCalls.length = 0;
    probePending = [];
  }
}

(async () => {
  console.log("\nSearch preview (A1/A3)");

  await test("A3: активное превью переживает перерисовку при догрузке каталога", async () => {
    const first = fakeRecord("Первая", "https://example.com/first.mp3");
    const before = previewCreated();
    openPanel([[first], [first, fakeRecord("Вторая", "https://example.com/second.mp3")]]);

    const card = cards()[0];
    const button = previewButtonOf(card);
    button.click();

    assert.strictEqual(previewCreated(), before + 1, "создан один Audio превью");
    const preview = previewAudioEl();
    assert.strictEqual(preview.paused, false, "превью играет");
    assert.strictEqual(button.getAttribute("aria-pressed"), "true", "кнопка активна");

    // Догрузка каталога: тот же результат + новая карточка — перерисовка.
    await sleep(5);
    assert.strictEqual(cards().length, 2, "карточек стало две");

    const newButton = previewButtonOf(cards()[0]);
    assert.notStrictEqual(newButton, button, "кнопка пересоздана перерисовкой");
    assert.strictEqual(
      newButton.getAttribute("aria-pressed"),
      "true",
      "активная кнопка сохранена после перерисовки"
    );
    assert.strictEqual(previewCreated(), before + 1, "второй Audio не создан");
    assert.strictEqual(preview.playCount, 1, "поток не стартовал заново");
    assert.strictEqual(preview.paused, false, "звук не обрывался");

    // Повторный клик по (новой) активной кнопке останавливает превью.
    newButton.click();
    assert.strictEqual(preview.paused, true, "повторный клик останавливает");
    assert.strictEqual(previewButtonOf(cards()[0]).getAttribute("aria-pressed"), "false");
  });

  await test("A3: смена вида список↔плитка не обрывает превью", async () => {
    const record = fakeRecord("Джаз", "https://example.com/jazz.mp3");
    openPanel([[record]]);

    previewButtonOf(cards()[0]).click();
    const preview = previewAudioEl();
    assert.strictEqual(preview.paused, false);
    const playsBefore = preview.playCount;

    uiViewGrid.click(); // render() через кнопку вида
    await sleep(5);
    assert.strictEqual(previewAudioEl(), preview, "Audio тот же — новый не создавался");
    assert.strictEqual(preview.playCount, playsBefore, "поток не стартовал заново");
    assert.strictEqual(preview.paused, false, "звук играет");
    assert.strictEqual(
      previewButtonOf(cards()[0]).getAttribute("aria-pressed"),
      "true",
      "кнопка плитки активна"
    );
  });

  await test("A3: другой результат и другой URL — прежний звук гаснет", async () => {
    const a = fakeRecord("А", "https://example.com/a.mp3");
    const b = fakeRecord("Б", "https://example.com/b.mp3");
    openPanel([[a, b]]);

    previewButtonOf(cards()[0]).click();
    const preview = createdAudios.find((item) => item.src === "https://example.com/a.mp3");
    assert.ok(preview, "первое превью играет с src A");
    const pausesBefore = preview.pauseCount || 0;

    previewButtonOf(cards()[1]).click();
    assert.ok(
      (preview.pauseCount || 0) > pausesBefore,
      "первое превью остановлено (pause вызван)"
    );
    assert.strictEqual(previewAudioEl(), preview, "Audio на панель один");
    assert.strictEqual(previewAudioEl().src, "https://example.com/b.mp3", "src подменён");
    assert.strictEqual(previewAudioEl().paused, false, "второе превью играет");

    // Кнопка первой карточки вернулась в ▶.
    assert.strictEqual(previewButtonOf(cards()[0]).getAttribute("aria-pressed"), "false");
  });

  await test("A1/A3: новый запрос и закрытие панели гасят звук", async () => {
    const record = fakeRecord("Ночь", "https://example.com/night.mp3");
    openPanel([[record]]);

    previewButtonOf(cards()[0]).click();
    const preview = previewAudioEl();
    assert.strictEqual(preview.paused, false);

    // Новый запрос: сброс фильтров запускает поиск сразу.
    uiClear.click();
    await sleep(5);
    assert.strictEqual(preview.paused, true, "новый запрос остановил превью");
    assert.strictEqual(previewButtonOf(cards()[0]).getAttribute("aria-pressed"), "false");

    // Снова включаем и закрываем панель.
    previewButtonOf(cards()[0]).click();
    assert.strictEqual(preview.paused, false);
    MR.modal.close(uiModal);
    assert.strictEqual(preview.paused, true, "закрытие панели остановило превью");
    assert.strictEqual(preview.src, "", "src снят");
  });

  await test("A1: превью глушит эфир; после ручного стопа панель не возобновляет эфир", async () => {
    store.resetAll();
    const result = store.addStation({
      name: "Эфирная",
      genre: "Test",
      emoji: "📻",
      sources: [{ url: "https://example.com/live.mp3", bitrate: 128 }],
    });
    assert.strictEqual(result.ok, true);

    const record = fakeRecord("Превью", "https://example.com/preview.mp3");
    openPanel([[record]]);

    // Эфир играет. Элементы ищем по src: без AudioContext в Node плеер
    // уходит в compat и пересоздаёт <audio>, поэтому индексы не надёжны.
    MR.audio.playStation(result.station.id);
    const live = createdAudios.find((item) => item.src === "https://example.com/live.mp3");
    assert.ok(live, "элемент эфира с src станции");
    live.emit("playing");
    assert.strictEqual(store.state.playback.status, "playing");

    // Превью заявляет себя — эфир ставится на паузу.
    previewButtonOf(cards()[0]).click();
    const preview = createdAudios.find((item) => item.src === "https://example.com/preview.mp3");
    assert.ok(preview, "элемент превью с src результата");
    assert.strictEqual(store.state.playback.status, "paused", "эфир заглушён превью");

    // Эфир снова включают (N / клик): превью умолкает.
    MR.audio.playStation(result.station.id);
    assert.strictEqual(preview.paused, true, "эфир вытеснил превью");
    live.emit("playing");
    assert.strictEqual(store.state.playback.status, "playing");

    // Ручной стоп эфира: тишина по воле пользователя.
    MR.audio.stop();
    assert.strictEqual(store.state.playback.status, "idle");

    // Закрытие панели после ручного стопа не возобновляет эфир.
    MR.modal.close(uiModal);
    assert.strictEqual(store.state.playback.status, "idle", "эфир не возобновился");
    assert.strictEqual(store.state.playback.isPlaying, false);
  });

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
