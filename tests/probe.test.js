/**
 * tests/probe.test.js — проверка потоков в поиске станций без браузера.
 * Запуск: node tests/probe.test.js
 *
 * Проверяется: перебор всех источников до первого живого; отмена одного
 * вызывающего не отдаёт «отменено» другому, ожидающему тот же URL; dispose
 * разрешает очередь проб и не ломает идущие; refresh идёт мимо кеша проб,
 * параллельные refresh-вызовы делят одну пробу (без гонки); кнопка
 * «↻ Проверить видимые» в панели поиска: refresh: true, запрет параллельных
 * прогонов, гейт производительного режима, отмена новым поиском
 * (DOM подменён минимальными узлами, как в tests/station-form.test.js).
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

global.window = global;
global.localStorage = createStorage();

class FakeAudio {
  constructor() {
    this.handlers = {};
    this._src = "";
    this.volume = 1;
    this.preload = "";
    this.muted = false;
    this.error = null;
    FakeAudio.instances.push(this);
  }
  addEventListener(type, handler) {
    (this.handlers[type] = this.handlers[type] || []).push(handler);
  }
  emit(type) {
    (this.handlers[type] || []).slice().forEach((handler) => handler({ type: type }));
  }
  pause() {}
  load() {}
  removeAttribute(name) {
    if (name === "src") this._src = "";
  }
  get src() { return this._src; }
  set src(value) { this._src = value; }
}
FakeAudio.instances = [];
global.Audio = FakeAudio;

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/search-providers.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/services/radio-search.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();
MR.radioSearch.init();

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
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function audioFor(url) {
  return FakeAudio.instances.find((item) => item.src === url);
}

function recordWith(sources) {
  return { name: "Проба", sources: sources };
}

(async () => {
  console.log("\nSearch probe");

  await test("проверка перебирает все источники до первого живого", async () => {
    FakeAudio.instances = [];
    const urls = [
      "https://example.com/p1.mp3",
      "https://example.com/p2.mp3",
      "https://example.com/p3.mp3",
    ];
    const record = recordWith([
      { url: urls[0], bitrate: 320 },
      { url: urls[1], bitrate: 128 },
      { url: urls[2], bitrate: 64 },
    ]);
    const promise = MR.radioSearch.probeStation(record);
    await sleep(5);
    // Первым проверяется самый битрейтный, затем остальные по порядку.
    assert.strictEqual(FakeAudio.instances.length, 1);
    audioFor(urls[0]).emit("error");
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 2, "второй источник тоже проверен");
    audioFor(urls[1]).emit("error");
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 3, "дошли до третьего источника");
    audioFor(urls[2]).emit("loadedmetadata");
    const result = await promise;
    assert.strictEqual(result.state, "fallback", JSON.stringify(result));
  });

  await test("отмена одного поиска не отдаёт «отменено» другому ожидающему тот же URL", async () => {
    FakeAudio.instances = [];
    const url = "https://example.com/shared-probe.mp3";
    const record = recordWith([{ url: url, bitrate: 128 }]);

    const firstController = new AbortController();
    const firstPromise = MR.radioSearch.probeStation(record, { signal: firstController.signal });
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 1);
    const audio = audioFor(url);

    // Первый поиск отменён (закрыли панель), второй ждёт тот же поток.
    firstController.abort();
    const secondPromise = MR.radioSearch.probeStation(record);
    const first = await firstPromise;
    assert.strictEqual(first.aborted, true);

    audio.emit("loadedmetadata");
    const second = await secondPromise;
    assert.strictEqual(second.state, "online", JSON.stringify(second));
    assert.strictEqual(second.aborted, undefined);
    assert.strictEqual(FakeAudio.instances.length, 1, "общая проба не дублируется");
  });

  await test("probeSource проверяет один URL; невалидный адрес не создаёт Audio", async () => {
    FakeAudio.instances = [];
    const url = "https://example.com/single-online.mp3";
    const promise = MR.radioSearch.probeSource(url);
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 1, "проба одного URL");
    assert.strictEqual(FakeAudio.instances[0].src, url);
    FakeAudio.instances[0].emit("loadedmetadata");
    const online = await promise;
    assert.strictEqual(online.state, "online", JSON.stringify(online));
    assert.strictEqual(online.ok, true);

    FakeAudio.instances = [];
    const offlineUrl = "https://example.com/single-offline.mp3";
    const offlinePromise = MR.radioSearch.probeSource(offlineUrl);
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 1);
    FakeAudio.instances[0].emit("error");
    const offline = await offlinePromise;
    assert.strictEqual(offline.state, "offline", JSON.stringify(offline));
    assert.strictEqual(offline.ok, false);

    FakeAudio.instances = [];
    const invalid = await MR.radioSearch.probeSource("ftp://example.com/bad.mp3");
    assert.strictEqual(invalid.state, "unknown");
    assert.strictEqual(invalid.ok, false);
    assert.strictEqual(invalid.title, "Некорректный адрес потока");
    assert.strictEqual(FakeAudio.instances.length, 0, "невалидный URL не проверяется");

    const empty = await MR.radioSearch.probeSource("   ");
    assert.strictEqual(empty.state, "unknown");
    assert.strictEqual(FakeAudio.instances.length, 0);
  });

  await test("probeSource: отмена вызывающего не портит общую пробу; кеш и refresh", async () => {
    FakeAudio.instances = [];
    const url = "https://example.com/single-cache.mp3";
    const controller = new AbortController();
    const first = MR.radioSearch.probeSource(url, { signal: controller.signal });
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 1);
    const audio = FakeAudio.instances[0];

    controller.abort();
    const cancelled = await first;
    assert.strictEqual(cancelled.aborted, true, "отменённый вызывающий получил «отменено»");

    // Общая проба продолжает работу и кешируется — отмена одного вызывающего
    // не должна валить проверку для формы/поиска.
    audio.emit("loadedmetadata");
    await sleep(5);

    const cached = await MR.radioSearch.probeSource(url);
    assert.strictEqual(cached.state, "online", JSON.stringify(cached));
    assert.strictEqual(FakeAudio.instances.length, 1, "повторный вызов берёт кеш");

    const freshPromise = MR.radioSearch.probeSource(url, { refresh: true });
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 2, "refresh не берёт кеш");
    FakeAudio.instances[1].emit("error");
    const fresh = await freshPromise;
    assert.strictEqual(fresh.state, "offline", JSON.stringify(fresh));
  });

  await test("dispose разрешает ожидающие пробы и не ломает идущие", async () => {
    FakeAudio.instances = [];
    const records = [];
    for (let i = 0; i < 6; i += 1) {
      records.push(recordWith([{ url: "https://example.com/q" + i + ".mp3", bitrate: 128 }]));
    }
    const promises = records.map((record) => MR.radioSearch.probeStation(record));
    await sleep(5);
    // Пул ≤4: четыре пробы идут, две ждут в очереди.
    assert.strictEqual(FakeAudio.instances.length, 4);

    const settled = Promise.all(promises);
    MR.radioSearch.dispose();
    // Идущие пробы завершаются штатно.
    FakeAudio.instances.slice().forEach((audio) => audio.emit("loadedmetadata"));

    const results = await Promise.race([
      settled,
      sleep(200).then(() => { throw new Error("пробы не разрешились после dispose"); }),
    ]);
    const abortedCount = results.filter((item) => item.aborted === true).length;
    const onlineCount = results.filter((item) => item.state === "online").length;
    assert.strictEqual(abortedCount, 2, "две ожидающие пробы отменены");
    assert.strictEqual(onlineCount, 4, "четыре идущие завершились");
  });

  await test("probeStation с refresh: true идёт мимо кеша проб", async () => {
    MR.radioSearch.init(); // после dispose-теста сервис снова активен
    FakeAudio.instances = [];
    const url = "https://example.com/station-refresh.mp3";
    const record = recordWith([{ url: url, bitrate: 128 }]);

    const first = MR.radioSearch.probeStation(record);
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 1);
    audioFor(url).emit("loadedmetadata");
    const online = await first;
    assert.strictEqual(online.state, "online", JSON.stringify(online));

    // Повторный вызов без refresh взял бы кеш; с refresh — новая проба.
    const second = MR.radioSearch.probeStation(record, { refresh: true });
    await sleep(5);
    assert.strictEqual(
      FakeAudio.instances.length, 2,
      "refresh: true не берёт кеш — создаётся новая проба"
    );
    FakeAudio.instances[1].emit("error");
    const offline = await second;
    assert.strictEqual(offline.state, "offline", JSON.stringify(offline));

    // А без refresh кеш refreshed-пробы работает как обычно.
    FakeAudio.instances = [];
    const cached = await MR.radioSearch.probeStation(record);
    assert.strictEqual(cached.state, "offline", JSON.stringify(cached));
    assert.strictEqual(FakeAudio.instances.length, 0, "кеш после refresh-пробы используется");
  });

  await test("параллельные refresh-пробы одного URL делят одну общую пробу без гонки", async () => {
    MR.radioSearch.init(); // после dispose-теста сервис снова активен
    FakeAudio.instances = [];
    const url = "https://example.com/recheck-race.mp3";
    const record = recordWith([{ url: url, bitrate: 128 }]);

    const first = MR.radioSearch.probeStation(record, { refresh: true });
    const second = MR.radioSearch.probeStation(record, { refresh: true });
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 1, "одна общая проба на URL");

    FakeAudio.instances[0].emit("loadedmetadata");
    const [a, b] = await Promise.all([first, second]);
    assert.strictEqual(a.state, "online", JSON.stringify(a));
    assert.strictEqual(b.state, "online", JSON.stringify(b));
    assert.strictEqual(FakeAudio.instances.length, 1, "дублирующая проба не создана");
  });

  await test("фоновая проверка MR.health не вмешивается в пробы поиска (изолированные подсистемы)", async () => {
    // Планировщик автопроверки (H1) держит свою очередь и дедупликацию:
    // его проба не попадает в кеш проб поиска и наоборот.
    require(path.join(root, "js/services/health.js"));
    const url = "https://example.com/health-vs-search.mp3";
    const added = store.addStation({
      name: "Изолированная",
      genre: "test",
      emoji: "🧪",
      sources: [{ url: url, bitrate: 128 }],
    });
    assert.strictEqual(added.ok, true);

    FakeAudio.instances = [];
    const healthStarted = MR.health.enqueuePrimary([added.station.id], "test");
    assert.strictEqual(healthStarted, 1, "планировщик поставил URL в очередь");
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 1, "фоновая проба health стартовала");

    // Тот же URL через панель поиска — отдельная проба со своим кешем.
    const searchPromise = MR.radioSearch.probeSource(url);
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 2,
      "проба поиска не делится с фоновой очередью health");

    // Обе завершаются независимо: health пишет store.state.health,
    // поиск возвращает своё состояние.
    const healthAudio = FakeAudio.instances.find((item) => item !== undefined);
    healthAudio.emit("error");
    await sleep(5);
    assert.strictEqual(store.state.health[added.station.id].sources[0].ok, false,
      "health записал свой результат");
    FakeAudio.instances[1].emit("loadedmetadata");
    const searchResult = await searchPromise;
    assert.strictEqual(searchResult.state, "online", JSON.stringify(searchResult));

    MR.health.dispose();
    store.removeStation(added.station.id);
  });

  /* ------------------------------------------------------------------
     UI-уровень: кнопка «↻ Проверить видимые» (минимальный DOM)
     ------------------------------------------------------------------ */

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
      this.type = "";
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

  // Разметка панели поиска: только узлы, которые использует модуль.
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
  global.addEventListener = function () {};
  global.removeEventListener = function () {};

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

  const recheckProbeCalls = [];
  let recheckPending = [];
  let searchQueue = [];

  MR.radioSearch.probeStation = function (record, options) {
    const opts = options || {};
    const entry = {
      record: record,
      options: opts,
      signal: opts.signal || null,
      refresh: Boolean(opts.refresh),
    };
    recheckProbeCalls.push(entry);
    recheckPending.push(entry);
    return new Promise((resolve) => { entry.resolve = resolve; });
  };

  MR.radioSearch.search = function (filters, handlers) {
    const opts = handlers || {};
    const results = searchQueue.shift() || [];
    const payload = { results: results, errors: [], aborted: false };
    if (typeof opts.onBatch === "function") {
      opts.onBatch({ results: results, provider: null, fallback: true });
    }
    if (typeof opts.onDone === "function") opts.onDone(payload);
    return Promise.resolve(payload);
  };

  MR.commands = {
    handlers: {},
    register(name, handler) { this.handlers[name] = handler; },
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
    confirm() {
      return Promise.resolve(false);
    },
  };

  require(path.join(root, "js/ui/station-search.js"));
  MR.stationSearch.init();

  function fakeRecord(name, url) {
    return {
      name: name,
      country: "",
      countryCode: "",
      language: "",
      codec: "",
      genre: "Тест",
      homepage: "",
      primaryUrl: url,
      bitrates: [128],
      providers: [{ id: "catalog", label: "Каталог" }],
      sources: [{ url: url, bitrate: 128, codec: "", provider: "catalog", providerLabel: "Каталог" }],
      tags: [],
    };
  }

  function openSearchPanel(results) {
    if (MR.modal.isOpen(uiModal)) MR.modal.close(uiModal);
    if (store.state.ui.perfMode) store.setPerfMode(false);
    recheckProbeCalls.length = 0;
    recheckPending = [];
    searchQueue = [results];
    MR.stationSearch.open();
    return searchQueue;
  }

  function refreshCalls() {
    return recheckProbeCalls.filter((entry) => entry.refresh);
  }

  function resolveAll(entries, result) {
    const pending = recheckPending;
    recheckPending = [];
    pending.forEach((entry) => entry.resolve(result));
    return pending;
  }

  function recheckLabel() {
    const label = uiRecheck.querySelector(".search-recheck__label");
    return label ? label.textContent : "";
  }

  await test("кнопка «Проверить видимые»: refresh: true, disabled на время прогона, без параллельных запусков", async () => {
    const records = [
      fakeRecord("А", "https://example.com/ui-a.mp3"),
      fakeRecord("Б", "https://example.com/ui-b.mp3"),
      fakeRecord("В", "https://example.com/ui-c.mp3"),
    ];
    openSearchPanel(records);

    // Автопроба видимых карточек (fallback без IntersectionObserver).
    let auto = recheckPending.slice();
    assert.strictEqual(auto.length, 3, "видимые карточки проверены автоматически");
    assert.strictEqual(auto.every((entry) => !entry.refresh), true, "автопроба может брать кеш");
    resolveAll(auto, { state: "online", title: "Поток отвечает" });
    await sleep(5);

    assert.strictEqual(uiRecheck.hidden, false, "кнопка видна при результатах");
    assert.strictEqual(uiRecheck.disabled, false);
    assert.strictEqual(recheckLabel(), "Проверить видимые");

    uiRecheck.click();
    let fresh = refreshCalls();
    assert.strictEqual(fresh.length, 3, "перепроверены все видимые карточки");
    assert.strictEqual(fresh.every((entry) => entry.refresh), true, "пробы идут с refresh: true");
    assert.strictEqual(fresh.every((entry) => entry.signal && !entry.signal.aborted), true);
    assert.strictEqual(uiRecheck.disabled, true, "кнопка заблокирована на время прогона");
    assert.strictEqual(uiRecheck.classList.contains("is-busy"), true, "спиннер-состояние");
    assert.strictEqual(recheckLabel(), "Проверка…");
    const dots = uiResults.querySelectorAll(".health-dot");
    assert.strictEqual(dots.length, 3);
    assert.strictEqual(dots.every((dot) => dot.dataset.health === "checking"), true, "точки в состоянии «Проверяется…»");

    uiRecheck.click();
    assert.strictEqual(refreshCalls().length, 3, "повторный клик не плодит параллельных прогонов");

    // Результаты обновляют существующие health-точки карточек.
    fresh = refreshCalls();
    fresh[0].resolve({ state: "online", title: "Поток отвечает" });
    fresh[1].resolve({ state: "offline", title: "Потоки не отвечают" });
    fresh[2].resolve({ state: "fallback", title: "Основной поток не отвечает, доступен резервный" });
    await sleep(5);

    const states = uiResults.querySelectorAll(".health-dot").map((dot) => dot.dataset.health);
    assert.deepStrictEqual(states, ["online", "offline", "fallback"], "точки обновлены результатами");
    assert.strictEqual(uiRecheck.disabled, false, "кнопка разблокирована после прогона");
    assert.strictEqual(uiRecheck.classList.contains("is-busy"), false);
    assert.strictEqual(recheckLabel(), "Проверить видимые");

    MR.modal.close(uiModal);
  });

  await test("производительный режим: кнопка скрыта, клик даёт тост и не запускает пробы", async () => {
    const records = [fakeRecord("Г", "https://example.com/ui-d.mp3")];
    openSearchPanel(records);
    resolveAll(recheckPending.slice(), { state: "online", title: "Поток отвечает" });
    await sleep(5);
    assert.strictEqual(uiRecheck.hidden, false);

    const notices = [];
    const offNotice = store.on("notice", (detail) => {
      notices.push(detail || { level: "", message: "" });
    });

    store.setPerfMode(true);
    assert.strictEqual(uiRecheck.hidden, true, "в perfMode кнопка скрыта");

    uiRecheck.click();
    assert.strictEqual(refreshCalls().length, 0, "в perfMode пробы не запускаются");
    assert.strictEqual(
      notices.some((item) => item.level === "info" && /производительном режиме/.test(item.message)),
      true,
      "клик в perfMode показывает info-тост"
    );

    store.setPerfMode(false);
    assert.strictEqual(uiRecheck.hidden, false, "после выхода из perfMode кнопка возвращается");

    offNotice();
    MR.modal.close(uiModal);
  });

  await test("новый поиск отменяет идущую перепроверку", async () => {
    const records = [
      fakeRecord("Д", "https://example.com/ui-e.mp3"),
      fakeRecord("Е", "https://example.com/ui-f.mp3"),
    ];
    openSearchPanel(records);
    resolveAll(recheckPending.slice(), { state: "online", title: "Поток отвечает" });
    await sleep(5);

    uiRecheck.click();
    assert.strictEqual(refreshCalls().length, 2);
    assert.strictEqual(uiRecheck.disabled, true);

    // Смена страны запускает новый поиск — старая перепроверка отменяется.
    uiCountry.emit("change");
    const fresh = refreshCalls();
    assert.strictEqual(fresh.every((entry) => entry.signal && entry.signal.aborted), true, "пробы отменены");
    assert.strictEqual(uiRecheck.disabled, false, "кнопка разблокирована сразу");
    assert.strictEqual(recheckLabel(), "Проверить видимые");

    resolveAll(refreshCalls().slice(), { state: "online", title: "Поток отвечает" });
    await sleep(5);
    MR.modal.close(uiModal);
  });

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
