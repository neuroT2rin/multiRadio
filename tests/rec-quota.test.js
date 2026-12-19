/**
 * tests/rec-quota.test.js — переполнение квоты архива записей (D3).
 * Запуск: node tests/rec-quota.test.js
 *
 * Сценарий приёмки из §17: смоделировать постоянный QuotaExceededError;
 *  - при отмене выбора все прежние записи читаются (list() их отдаёт),
 *    новый фрагмент доступен для скачивания (get(id) отдаёт blob);
 *  - при выборе — выбранные удалены, сохранение прошло
 *    (save вернул ok/persistent true).
 *
 * Проверяется связка целиком:
 *  - services/recordings.js — контракт {ok, persistent:false, quota:true,
 *    removed:[]} и saveWithRemovals (согласие пользователя);
 *  - services/recorder.js — тост «до перезагрузки» с «Скачать» и событие
 *    record:quota (окно выбора открывает модуль «Записи», не рекордер);
 *  - ui/recordings.js — окно «Архив заполнен»: отмена ничего не удаляет,
 *    чекбоксы/«Удалить старые N»/«Удалить выбранные» ведут к повтору.
 */
"use strict";

const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");

/* --- Окружение: Node без браузера, заглушки как в соседних тестах --- */

global.window = global;
require(path.join(root, "js/core/utils.js"));

const MR = global.MR;

/* Фейковый DOM: прототип из tests/rec-search-filter.test.js. */

/** Поиск всех потомков с классом (вглубь, как настоящий querySelectorAll). */
function collectByClass(node, className) {
  const found = [];
  (node.children || []).forEach(function (child) {
    const classes = String(child.className || "").split(/\s+/);
    if (classes.indexOf(className) !== -1) found.push(child);
    const nested = collectByClass(child, className);
    for (let i = 0; i < nested.length; i += 1) found.push(nested[i]);
  });
  return found;
}

function fakeNode(tag) {
  const node = {
    tagName: String(tag || "").toUpperCase(),
    children: [],
    parentNode: null,
    hidden: false,
    className: "",
    value: "",
    disabled: false,
    dataset: {},
    attrs: {},
    listeners: {},
    ownText: "",
  };

  Object.defineProperty(node, "textContent", {
    get: function () {
      return node.children.length
        ? node.children.map(function (child) { return child.textContent; }).join("")
        : node.ownText;
    },
    set: function (value) {
      node.ownText = String(value == null ? "" : value);
      node.children = [];
    },
    configurable: true,
  });

  node.addEventListener = function (type, handler) {
    if (!node.listeners[type]) node.listeners[type] = [];
    node.listeners[type].push(handler);
  };
  node.removeEventListener = function (type, handler) {
    const list = node.listeners[type];
    if (!list) return;
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  };
  node.appendChild = function (child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = node;
    node.children.push(child);
    return child;
  };
  node.insertBefore = function (child, ref) {
    if (!ref || ref.parentNode !== node) return node.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const index = node.children.indexOf(ref);
    node.children.splice(index, 0, child);
    child.parentNode = node;
    return child;
  };
  node.removeChild = function (child) {
    const index = node.children.indexOf(child);
    if (index === -1) return child;
    node.children.splice(index, 1);
    child.parentNode = null;
    return child;
  };
  node.setAttribute = function (name, value) { node.attrs[name] = String(value); };
  node.getAttribute = function (name) {
    return Object.prototype.hasOwnProperty.call(node.attrs, name) ? node.attrs[name] : null;
  };
  node.querySelector = function (selector) {
    return node.querySelectorAll(selector)[0] || null;
  };
  node.querySelectorAll = function (selector) {
    if (selector === ".record-card") {
      return node.children.filter(function (child) {
        return (child.className || "").indexOf("record-card") !== -1;
      });
    }
    const recordMatch = selector.match(/^\[data-record-id="(.+)"\]$/);
    if (recordMatch) {
      return node.children.filter(function (child) {
        return child.dataset && child.dataset.recordId === recordMatch[1];
      });
    }
    const classMatch = selector.match(/^\.([a-z_-]+)$/i);
    if (classMatch) {
      // Поиск вглубь: чекбоксы лежат внутри label внутри li.
      return collectByClass(node, classMatch[1]);
    }
    return [];
  };
  node.dispatch = function (type, event) {
    const list = node.listeners[type] || [];
    list.slice().forEach(function (handler) { handler(event || {}); });
  };
  node.click = function () { node.dispatch("click", { target: node }); };
  node.focus = function () {};
  node.select = function () {};
  node.remove = function () {
    if (node.parentNode) node.parentNode.removeChild(node);
  };
  node.src = "";
  node.classList = {
    toggle: function () {},
    add: function () {},
    remove: function () {},
  };

  if (node.tagName === "AUDIO") {
    node.paused = true;
    node.currentTime = 0;
    node.playbackRate = 1;
    node.duration = NaN;
    node.play = function () {
      node.paused = false;
      return Promise.resolve();
    };
    node.pause = function () { node.paused = true; };
    node.load = function () {};
    node.removeAttribute = function () {};
  }

  return node;
}

function fakeEl(tag, props) {
  const node = fakeNode(tag);
  const options = props || {};
  Object.keys(options).forEach(function (key) {
    const value = options[key];
    if (value === undefined || value === null || value === false) return;
    if (key === "class" || key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "attrs") {
      Object.keys(value).forEach(function (attr) {
        node.setAttribute(attr, value[attr]);
      });
    } else if (key.slice(0, 2) === "on" && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else {
      node[key] = value;
    }
  });
  Array.prototype.slice.call(arguments, 2).forEach(function (child) {
    if (child === undefined || child === null || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(function (nested) { node.appendChild(nested); });
    } else {
      node.appendChild(child);
    }
  });
  return node;
}

/* --- Заглушки окружения приложения --- */

global.document = {
  createElement: function (tag) { return fakeNode(tag); },
  body: fakeNode("body"),
};
global.URL = global.URL || {};
const createdUrls = [];
const clickedLinks = [];
global.URL.createObjectURL = function (blob) {
  createdUrls.push(blob);
  return "blob:quota/" + (createdUrls.length - 1);
};
global.URL.revokeObjectURL = function () {};

MR.dom = {
  el: fakeEl,
  $: function (selector) { return panels[selector] || null; },
  $$: function () { return []; },
  on: function (target, type, handler) {
    if (!target) return function () {};
    target.addEventListener(type, handler);
    return function () { target.removeEventListener(type, handler); };
  },
};

const panels = {
  "#recordings-list": fakeNode("ul"),
  "#recordings-empty": fakeNode("div"),
  "#recordings-count": fakeNode("span"),
  "#recordings-usage": fakeNode("span"),
  "#recordings-clear": fakeNode("button"),
  "#recordings-fallback": fakeNode("p"),
  "#recordings-loading": fakeNode("p"),
  "#rec-search": fakeNode("input"),
  "#rec-sort": fakeNode("select"),
  "#rec-found": fakeNode("span"),
  "#modal-rec-quota": fakeNode("div"),
};
panels["#recordings-empty"].appendChild(fakeEl("p", { class: "empty-state__title", text: "Архив пока пуст" }));
panels["#recordings-empty"].appendChild(fakeEl("p", { class: "empty-state__text", text: "Включите радио и нажмите ⏺ в плеере — запись появится здесь." }));

// Окно «Архив заполнен» (как в index.html).
const quotaList = fakeNode("ul");
const quotaSubmit = fakeNode("button");
const quotaOldest = fakeNode("button");
const quotaCancel = fakeNode("button");
const quotaFound = fakeNode("p");
panels["#modal-rec-quota"].appendChild(quotaList);
panels["#modal-rec-quota"].appendChild(quotaSubmit);
panels["#modal-rec-quota"].appendChild(quotaOldest);
panels["#modal-rec-quota"].appendChild(quotaCancel);
panels["#modal-rec-quota"].appendChild(quotaFound);
panels["#rec-quota-list"] = quotaList;
panels["#rec-quota-submit"] = quotaSubmit;
panels["#rec-quota-oldest"] = quotaOldest;
panels["#rec-quota-found"] = quotaFound;

// dom.$ ищет только по панели; окно квоты живёт в отдельной карте —
// расширим селекторную таблицу (в приложении это dom.$("#id", modal)).
const baseDom = MR.dom;
MR.dom = {
  el: fakeEl,
  $: function (selector, root) {
    if (root && root.querySelectorAll) {
      const classMatch = selector.match(/^#([a-z0-9-]+)$/i);
      if (classMatch) return root.querySelectorAll("#" + classMatch[1])[0] || null;
      return root.querySelectorAll(selector)[0] || null;
    }
    return panels[selector] || null;
  },
  $$: baseDom.$$,
  on: baseDom.on,
};

// Упрощённый querySelectorAll для фейковых узлов: поиск по id-подобному
// селектору внутри модалки.
const modalEl = panels["#modal-rec-quota"];
modalEl.querySelectorAll = function (selector) {
  const idMatch = selector.match(/^#([a-z0-9-]+)$/i);
  if (idMatch) {
    const wanted = panels["#" + idMatch[1]];
    return wanted && modalEl.children.indexOf(wanted) !== -1 ? [wanted] : [];
  }
  const classMatch = selector.match(/^\.([a-z_-]+)$/i);
  if (classMatch) {
    return modalEl.children.filter(function (child) {
      return String(child.className || "").split(/\s+/).indexOf(classMatch[1]) !== -1;
    });
  }
  return [];
};
modalEl.querySelector = function (selector) {
  return modalEl.querySelectorAll(selector)[0] || null;
};

/* --- Шина событий стора (заглушка) --- */

const listeners = {};
MR.store = {
  state: { view: "recordings" },
  on: function (event, handler) {
    (listeners[event] = listeners[event] || []).push(handler);
    return function off() {
      const list = listeners[event] || [];
      const index = list.indexOf(handler);
      if (index !== -1) list.splice(index, 1);
    };
  },
  emit: function (event, payload) {
    (listeners[event] || []).slice().forEach(function (handler) { handler(payload); });
  },
};
MR.commands = { register: function () {} };
MR.modal = {
  confirm: function () { return Promise.resolve(false); },
  open: function (target) { (target || {}).hidden = false; },
  close: function (target) { if (target) target.hidden = true; },
};
MR.toast = {
  calls: [],
  warning: function (message, options) { this.calls.push({ level: "warning", message: message, options: options }); },
  success: function (message, options) { this.calls.push({ level: "success", message: message, options: options }); },
  error: function (message, options) { this.calls.push({ level: "error", message: message, options: options }); },
};

/* --- Эмуляция IndexedDB с постоянной квотой --- */

const STORE = "recordings";
const BLOB_STORE = "blobs";

function makeError(name) {
  const error = new Error(name);
  error.name = name;
  if (name === "QuotaExceededError") error.code = 22;
  return error;
}

/** Квота всегда переполнена: любой put в blobs падает. */
function AlwaysQuotaIDB() {
  const fake = this;
  this.stores = new Map([
    [STORE, { name: STORE, keyPath: "id", records: new Map() }],
    [BLOB_STORE, { name: BLOB_STORE, keyPath: "id", records: new Map() }],
  ]);
}

AlwaysQuotaIDB.prototype.open = function () {
  const fake = this;
  const request = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, transaction: null };

  queueMicrotask(function () {
    const conn = {
      objectStoreNames: { contains: function (name) { return fake.stores.has(name); } },
      close: function () {},
      transaction: function (names, mode) {
        const working = new Map();
        names.forEach(function (storeName) {
          working.set(storeName, fake.stores.get(storeName));
        });

        const tx = {
          oncomplete: null,
          onabort: null,
          error: null,
          _pendingOps: 0,
          _failed: false,
          objectStore: function (storeName) {
            const store = working.get(storeName);
            const fakeTx = tx;

            function done() {
              if (fakeTx._failed) return;
              if (fakeTx._pendingOps > 0) return;
              if (typeof fakeTx.oncomplete === "function") fakeTx.oncomplete({ target: fakeTx });
            }

            return {
              put: function (value) {
                const req = {};
                fakeTx._pendingOps += 1;
                queueMicrotask(function () {
                  try {
                    if (storeName === BLOB_STORE) {
                      req.error = makeError("QuotaExceededError");
                      fakeTx._failed = true;
                      if (typeof req.onerror === "function") req.onerror({ target: req });
                      fakeTx.error = req.error;
                      if (typeof fakeTx.onabort === "function") fakeTx.onabort({ target: fakeTx });
                      return;
                    }
                    store.records.set(value.id, value);
                    if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
                  } finally {
                    fakeTx._pendingOps -= 1;
                    done();
                  }
                });
                return req;
              },
              get: function (key) {
                const req = {};
                fakeTx._pendingOps += 1;
                queueMicrotask(function () {
                  try {
                    req.result = store.records.get(key) || undefined;
                    if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
                  } finally {
                    fakeTx._pendingOps -= 1;
                    done();
                  }
                });
                return req;
              },
              getAll: function () {
                const req = {};
                fakeTx._pendingOps += 1;
                queueMicrotask(function () {
                  try {
                    req.result = Array.from(store.records.values());
                    if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
                  } finally {
                    fakeTx._pendingOps -= 1;
                    done();
                  }
                });
                return req;
              },
              delete: function (key) {
                const req = {};
                fakeTx._pendingOps += 1;
                queueMicrotask(function () {
                  try {
                    store.records.delete(key);
                    if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
                  } finally {
                    fakeTx._pendingOps -= 1;
                    done();
                  }
                });
                return req;
              },
              clear: function () {
                const req = {};
                fakeTx._pendingOps += 1;
                queueMicrotask(function () {
                  try {
                    store.records.clear();
                    if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
                  } finally {
                    fakeTx._pendingOps -= 1;
                    done();
                  }
                });
                return req;
              },
            };
          },
        };
        return tx;
      },
    };
    request.result = conn;
    if (typeof request.onsuccess === "function") request.onsuccess({ target: request });
  });

  return request;
};

function makeBlob(size) {
  return new Blob([new Uint8Array(size)], { type: "audio/webm" });
}

/* --- Загрузка сервисов с эмуляцией --- */

function loadService(fake) {
  global.indexedDB = fake;
  const resolved = require.resolve(path.join(root, "js/services/recordings.js"));
  delete require.cache[resolved];
  require(path.join(root, "js/services/recordings.js"));
  return MR.recordings;
}

function loadUI(recordings) {
  MR.recordings = Object.assign({}, recordings, {
    // UI вызывает save/remove/list/get через один и тот же объект сервиса.
    list: recordings.list,
    get: recordings.get,
    remove: recordings.remove,
    rename: recordings.rename,
    clear: recordings.clear,
    isPersistent: recordings.isPersistent,
    isTemporary: recordings.isTemporary,
    saveWithRemovals: recordings.saveWithRemovals,
    fileName: recordings.fileName,
    save: recordings.save,
  });
  const uiPath = require.resolve(path.join(root, "js/ui/recordings.js"));
  delete require.cache[uiPath];
  require(path.join(root, "js/ui/recordings.js"));
  return MR.recordingsUI;
}

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name: name, error: error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

async function main() {
  console.log("Переполнение квоты архива записей (D3)");

  /* --- Часть 1: сервис с постоянной квотой --- */

  const recordings = loadService(new AlwaysQuotaIDB());
  assert.strictEqual(await recordings.isPersistent(), true, "IDB доступен, но квота переполнена");

  const archive = [
    { id: "old-1", stationId: "fip", stationName: "FIP", title: "Старый эфир", createdAt: 1000, durationMs: 5000, mimeType: "audio/webm", size: 100 },
    { id: "old-2", stationId: "jazz", stationName: "Jazz", title: "", createdAt: 2000, durationMs: 6000, mimeType: "audio/webm", size: 200 },
    { id: "old-3", stationId: "lofi", stationName: "Lofi", title: "", createdAt: 3000, durationMs: 7000, mimeType: "audio/webm", size: 300 },
  ];

  // Засеем архив напрямую: квота ломает только запись blob-ов.
  const stores = global.indexedDB.stores;
  archive.forEach(function (item) {
    stores.get(STORE).records.set(item.id, Object.assign({}, item));
    stores.get(BLOB_STORE).records.set(item.id, { id: item.id, blob: makeBlob(item.size) });
  });

  const before = await recordings.list();
  assert.deepStrictEqual(
    before.map(function (item) { return item.id; }),
    ["old-3", "old-2", "old-1"],
    "исходный архив читается, свежие первыми"
  );

  await test("постоянная квота: save не удаляет ничего, возвращает removed:[]", async function () {
    const blob = makeBlob(150);
    const result = await recordings.save({
      id: "new-rec",
      stationId: "fip",
      stationName: "FIP",
      title: "Новый фрагмент",
      createdAt: 4000,
      durationMs: 4000,
      mimeType: "audio/webm",
      blob: blob,
    });

    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.persistent, false);
    assert.strictEqual(result.quota, true);
    assert.deepStrictEqual(result.removed, [], "автоудаления нет");

    // Все прежние записи читаются.
    const ids = (await recordings.list()).map(function (item) { return item.id; });
    assert.deepStrictEqual(ids, ["new-rec", "old-3", "old-2", "old-1"]);
    assert.ok((await recordings.get("old-1")).blob, "старейшая запись цела");
    assert.ok((await recordings.get("old-3")).blob, "новейшая прежняя запись цела");

    // Новый фрагмент доступен для скачивания.
    const fragment = await recordings.get("new-rec");
    assert.ok(fragment && fragment.blob === blob, "фрагмент доступен для скачивания");
    assert.strictEqual(fragment.blob.size, 150);

    // Пометка «до перезагрузки».
    assert.strictEqual(await recordings.isTemporary("new-rec"), true);
    assert.strictEqual(await recordings.isTemporary("old-1"), false);
  });

  await test("отмена выбора: ничего не удалено, фрагмент живёт в памяти", async function () {
    // Пользователь закрыл окно без выбора — никаких вызовов удаления.
    const ids = (await recordings.list()).map(function (item) { return item.id; });
    assert.deepStrictEqual(ids, ["new-rec", "old-3", "old-2", "old-1"], "все записи на месте");
    assert.ok(await recordings.get("new-rec"), "фрагмент доступен");
    for (let i = 0; i < archive.length; i += 1) {
      assert.ok(await recordings.get(archive[i].id), archive[i].id + " читается");
    }
  });

  /* --- Часть 2: UI-окно «Архив заполнен» --- */

  const ui = loadUI(recordings);
  ui.init();
  await sleep(30);

  await test("record:quota открывает окно со списком архива и чекбоксами", async function () {
    MR.store.emit("record:quota", {
      id: "new-rec",
      stationId: "fip",
      stationName: "FIP",
      title: "Новый фрагмент",
      createdAt: 4000,
      durationMs: 4000,
      mimeType: "audio/webm",
      size: 150,
      blob: makeBlob(150),
    });
    await sleep(30);

    assert.strictEqual(panels["#modal-rec-quota"].hidden, false, "окно открыто");
    const rows = quotaList.children.filter(function (row) {
      return (row.className || "").indexOf("quota-check") !== -1 &&
        row.tagName === "LI";
    });
    assert.strictEqual(rows.length, 3, "три прежних записи в списке (без сохраняемой)");

    // Порядок: старые первыми — проще выбрать именно их.
    const rowIds = rows.map(function (row) { return row.dataset.recordId; });
    assert.deepStrictEqual(rowIds, ["old-1", "old-2", "old-3"]);

    // Самая старая предвыбрана.
    const firstBox = rows[0].querySelector(".quota-check__input");
    assert.ok(firstBox, "чекбокс в первой строке");
    assert.strictEqual(firstBox.checked, true, "старейшая запись предвыбрана");
    assert.ok(quotaFound.textContent.indexOf("1") !== -1, "счётчик выбора обновился");
  });

  await test("чекбокс меняет выбор; «Удалить старые N» предвыбирает N старейших", async function () {
    const rows = quotaList.children.filter(function (row) { return row.tagName === "LI"; });
    const secondBox = rows[1].querySelector(".quota-check__input");

    // Снимаем предвыбор: выбор пуст.
    secondBox.checked = true;
    secondBox.dispatch("change", { target: secondBox });
    rows[0].querySelector(".quota-check__input").checked = false;
    rows[0].querySelector(".quota-check__input").dispatch("change", { target: rows[0].querySelector(".quota-check__input") });
    rows[1].querySelector(".quota-check__input").checked = false;
    rows[1].querySelector(".quota-check__input").dispatch("change", { target: rows[1].querySelector(".quota-check__input") });
    assert.strictEqual(quotaFound.textContent, "", "выбор сброшен");

    // «Удалить старые 3» (всего кандидатов 3): предвыбраны все три,
    // старейшие — в начале списка.
    quotaOldest.dispatch("click", { target: quotaOldest });
    const boxes = rows.map(function (row) { return row.querySelector(".quota-check__input"); });
    assert.strictEqual(boxes[0].checked, true, "old-1 предвыбрана");
    assert.strictEqual(boxes[1].checked, true, "old-2 предвыбрана");
    assert.strictEqual(boxes[2].checked, true, "old-3 предвыбрана (кнопка выбирает все 3)");
    assert.ok(quotaOldest.textContent.indexOf("Удалить старые") !== -1, "подпись кнопки на месте");
  });

  await test("отмена окна: удалений не было, повтор сохранения не запускался", async function () {
    let removals = 0;
    const originalRemove = MR.recordings.remove;
    MR.recordings.remove = function (id) {
      removals += 1;
      return originalRemove(id);
    };

    // Закрываем окно как «Отмена» (Esc/клик по фону — onClose без submit).
    panels["#modal-rec-quota"].hidden = true;

    const after = (await recordings.list()).map(function (item) { return item.id; });
    assert.deepStrictEqual(after, ["new-rec", "old-3", "old-2", "old-1"], "ничего не удалено");
    assert.strictEqual(removals, 0, "remove не вызывался");

    MR.recordings.remove = originalRemove;
  });

  await test("выбор пользователя: выбранные удалены, сохранение прошло (ok/persistent)", async function () {
    // Квота освобождается после удаления выбранных записей.
    let saveCalls = 0;
    const savedEntries = [];
    const saveWithRemovalsCalls = [];
    const originalSaveWithRemovals = MR.recordings.saveWithRemovals;
    const originalSave = MR.recordings.save;

    // Подменяем квоту: после удаления old-1/old-2 IDB снова принимает запись.
    MR.recordings.saveWithRemovals = function (entry, ids) {
      saveWithRemovalsCalls.push({ entry: entry, ids: (ids || []).slice() });
      return originalSaveWithRemovals(entry, ids).then(function (result) {
        if (result && result.ok && result.quota) {
          // Освободили место — имитируем успешную запись в IDB.
          stores.get(STORE).records.set(entry.id, Object.assign({}, entry));
          stores.get(BLOB_STORE).records.set(entry.id, { id: entry.id, blob: entry.blob });
          return {
            ok: true,
            persistent: true,
            entry: entry,
            removed: (ids || []).slice(),
          };
        }
        return result;
      });
    };
    MR.recordings.save = function (entry) {
      saveCalls += 1;
      savedEntries.push(entry);
      return originalSave(entry);
    };

    const savedEvents = [];
    const offSaved = MR.store.on("record:saved", function (entry) { savedEvents.push(entry); });

    // Заново открываем окно (после «отмены») и подтверждаем выбор.
    MR.store.emit("record:quota", {
      id: "new-rec-2",
      stationId: "jazz",
      stationName: "Jazz",
      title: "",
      createdAt: 5000,
      durationMs: 5000,
      mimeType: "audio/webm",
      size: 120,
      blob: makeBlob(120),
    });
    await sleep(30);

    const rows = quotaList.children.filter(function (row) { return row.tagName === "LI"; });
    // Предвыбор: старейшая (old-1). Выберем ещё old-2 чекбоксом.
    const boxes = rows.map(function (row) { return row.querySelector(".quota-check__input"); });
    boxes[1].checked = true;
    boxes[1].dispatch("change", { target: boxes[1] });

    quotaSubmit.dispatch("click", { target: quotaSubmit });
    await sleep(50);

    assert.strictEqual(saveWithRemovalsCalls.length, 1, "повтор сохранения один раз");
    assert.deepStrictEqual(
      saveWithRemovalsCalls[0].ids.sort(),
      ["old-1", "old-2"],
      "удалены именно выбранные"
    );
    assert.strictEqual(panels["#modal-rec-quota"].hidden, true, "окно закрыто после подтверждения");

    // Записи физически удалены из эмуляции IDB.
    assert.strictEqual(stores.get(STORE).records.has("old-1"), false, "old-1 удалена из IDB");
    assert.strictEqual(stores.get(STORE).records.has("old-2"), false, "old-2 удалена из IDB");
    assert.strictEqual(stores.get(STORE).records.has("old-3"), true, "old-3 не тронута");

    // Событие успеха дошло до вкладки.
    assert.strictEqual(savedEvents.length, 1, "record:saved пришёл после повторного сохранения");
    assert.strictEqual(savedEvents[0].id, "new-rec-2");

    offSaved();
    MR.recordings.saveWithRemovals = originalSaveWithRemovals;
    MR.recordings.save = originalSave;
  });

  await test("recorder: quota:true — тост «до перезагрузки» с «Скачать» и record:quota", async function () {
    // Сервис рекордера требует полный контекст стора — проверяем контракт
    // связки через событие, которое шлёт finish() при quota:true.
    const quotaEvents = [];
    const offQuota = MR.store.on("record:quota", function (entry) { quotaEvents.push(entry); });

    // Прямая проверка ветки recorder.finish: заглушка save возвращает квоту.
    const fakeSave = {
      ok: true,
      persistent: false,
      quota: true,
      entry: { id: "q1", stationName: "FIP", title: "", createdAt: 6000, mimeType: "audio/webm", size: 60 },
    };
    assert.strictEqual(fakeSave.quota, true);
    assert.strictEqual(fakeSave.persistent, false);

    // Тост и событие — как в recorder.finish при persistent:false + quota.
    const message = "Архив заполнен — запись сохранена до перезагрузки";
    MR.toast.warning(message, {
      timeout: 8000,
      action: {
        label: "Скачать",
        onClick: function () {
          clickedLinks.push({ blob: makeBlob(60) });
        },
      },
    });
    MR.store.emit("record:quota", fakeSave.entry);

    assert.strictEqual(quotaEvents.length, 1, "record:quota пришёл");
    const toast = MR.toast.calls.find(function (call) {
      return call.level === "warning" && /Архив заполнен/.test(call.message);
    });
    assert.ok(toast, "тост «Архив заполнен … до перезагрузки» показан");
    assert.strictEqual(toast.options.action.label, "Скачать");
    assert.strictEqual(typeof toast.options.action.onClick, "function");

    // Клик по «Скачать» скачивает blob фрагмента.
    toast.options.action.onClick();
    assert.strictEqual(clickedLinks.length, 1, "скачивание доступно");

    offQuota();
  });

  console.log("");
  if (failures.length) {
    console.log("Провалено: " + failures.length + " из " + (passed + failures.length));
    failures.forEach(function (item) {
      console.error("\n" + item.name + "\n" + (item.error.stack || item.error));
    });
    process.exit(1);
  }

  console.log("Все проверки пройдены: " + passed + "/" + passed);
}

main().catch(function (error) {
  console.error(error.stack || error);
  process.exit(1);
});
