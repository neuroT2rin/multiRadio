/**
 * tests/rec-pult-live.test.js — №12: запись появляется в архиве Пульта сразу.
 * Запуск: node tests/rec-pult-live.test.js
 *
 * Панель «Записи» (#panel-recordings) в «Пульте» физически переносится в
 * модалку #pult-panel-modal — state.view остаётся "stations", событие "view"
 * не приходит. Проверяется (по образцу FakeNode-тестов pult.test.js /
 * rec-search-filter.test.js):
 *  - при скрытой панели record:saved не трогает DOM (как раньше);
 *  - при открытой в «Пульте» панели record:saved перечитывает список и
 *    добавляет карточку без переоткрытия (№12);
 *  - закрытие панели (возврат в «Карточки», hidden) снова прячет обновления;
 *  - dispose → init не плодит двойных подписок (один list() на событие);
 *  - контракт: ui/pult/index.js перечитывает архив при открытии панели,
 *    isVisible() в ui/recordings.js учитывает фактическую видимость панели.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");

global.window = global;
require(path.join(root, "js/core/utils.js"));
require(path.join(root, "js/config/app.js"));

const MR = global.MR;

global.URL.createObjectURL = function () { return "blob:fake"; };
global.URL.revokeObjectURL = function () {};

/* --- Фейковый DOM (прототип tests/rec-search-filter.test.js + closest) --- */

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
      return node.children.filter(function (child) {
        return String(child.className || "").split(/\s+/).indexOf(classMatch[1]) !== -1;
      });
    }
    return [];
  };

  // №12: isVisible() в ui/recordings.js ищет панель через closest("#panel-recordings").
  node.closest = function (selector) {
    const idMatch = selector.match(/^#([A-Za-z0-9_-]+)$/);
    const classMatch = selector.match(/^\.([A-Za-z0-9_-]+)$/);
    let current = node;
    while (current) {
      if (idMatch && current.getAttribute &&
          current.getAttribute("id") === idMatch[1]) return current;
      if (classMatch && current.classList &&
          String(current.className || "").split(/\s+/).indexOf(classMatch[1]) !== -1) {
        return current;
      }
      current = current.parentNode;
    }
    return null;
  };

  node.dispatch = function (type, event) {
    const list = node.listeners[type] || [];
    list.slice().forEach(function (handler) { handler(event || {}); });
  };

  node.focus = function () {};
  node.select = function () {};
  node.remove = function () {
    if (node.parentNode) node.parentNode.removeChild(node);
  };
  node.classList = {
    toggle: function () {},
    add: function () {},
    remove: function () {},
    contains: function () { return false; },
  };

  // Медиа-элемент: минимальный <audio> для карточек записей.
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

/** Упрощённый utils.el для фейкового DOM. */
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

/* --- Панель «Записи»: #panel-recordings внутри «Карточек» --- */

const panel = fakeEl("div", { class: "view-panel" });
panel.setAttribute("id", "panel-recordings");
panel.hidden = true; // в «Карточках» при view=stations панель скрыта

const listEl = fakeEl("ul");
listEl.setAttribute("id", "recordings-list");
panel.appendChild(listEl);

const emptyEl = fakeEl("div");
emptyEl.setAttribute("id", "recordings-empty");
emptyEl.appendChild(fakeEl("p", { class: "empty-state__title", text: "Архив пока пуст" }));
emptyEl.appendChild(fakeEl("p", { class: "empty-state__text", text: "Включите радио и нажмите ⏺ в плеере — запись появится здесь." }));
panel.appendChild(emptyEl);

const panels = {
  "#recordings-list": listEl,
  "#recordings-empty": emptyEl,
  "#recordings-count": fakeEl("span"),
  "#recordings-usage": fakeEl("span"),
  "#recordings-clear": fakeEl("button"),
  "#recordings-fallback": fakeEl("p"),
  "#recordings-loading": fakeEl("p"),
  "#rec-search": fakeEl("input"),
  "#rec-sort": fakeEl("select"),
  "#rec-found": fakeEl("span"),
};

const viewsCard = fakeEl("div", { class: "views-card" });
viewsCard.appendChild(panel);

/* Модалка «Пульта»: тело #pult-panel-body, куда openPanelModal переносит панель. */
const pultModalBody = fakeEl("div");
pultModalBody.setAttribute("id", "pult-panel-body");

MR.dom = {
  el: fakeEl,
  $: function (selector) { return panels[selector] || null; },
  $$: function () { return []; },
};

/* --- Шина событий стора (заглушка, как в tests/rec-quota.test.js) --- */

const listeners = {};
MR.store = {
  // «Пульт» активен: вкладки «Карточек» скрыты, state.view не "recordings".
  state: { view: "stations" },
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
MR.modal = { confirm: function () { return Promise.resolve(false); } };
MR.toast = {
  success: function () {},
  error: function () {},
  warning: function () {},
  info: function () {},
};

/* --- Заглушка services/recordings: архив управляется из теста --- */

const archive = [];
let listCalls = 0;

MR.recordings = {
  list: function () {
    listCalls += 1;
    return Promise.resolve(archive.slice());
  },
  get: function () { return Promise.resolve(null); },
  rename: function () { return Promise.resolve({ ok: false }); },
  remove: function () { return Promise.resolve({ ok: true }); },
  clear: function () { return Promise.resolve({ ok: true }); },
  isPersistent: function () { return Promise.resolve(true); },
  isTemporary: function () { return false; },
  getUsage: function () {
    return Promise.resolve({ supported: false, usedBytes: 0, quotaBytes: 0 });
  },
  fileName: function () { return "multiradio-x.webm"; },
  saveWithRemovals: function () { return Promise.resolve({ ok: true }); },
};

require(path.join(root, "js/ui/recordings.js"));

const ui = MR.recordingsUI;

/** Перенос панели в «Пульт» — как openPanelModal в ui/pult/index.js. */
function attachToPult() {
  if (panel.parentNode) panel.parentNode.removeChild(panel);
  pultModalBody.appendChild(panel);
  panel.hidden = false; // source.hidden = false
}

/** Возврат панели на место — как restorePanel при закрытии модалки. */
function restoreFromPult() {
  if (panel.parentNode) panel.parentNode.removeChild(panel);
  viewsCard.appendChild(panel);
  panel.hidden = true; // source.hidden = state.hidden
}

/** id карточек в списке (в порядке DOM). */
function cardIds() {
  return listEl.children
    .filter(function (card) { return (card.className || "").indexOf("record-card") !== -1; })
    .map(function (card) { return card.dataset.recordId; });
}

function makeEntry(id, name, createdAt) {
  return {
    id: id,
    stationId: "fip",
    stationName: name,
    title: "",
    createdAt: createdAt,
    durationMs: 4000,
    mimeType: "audio/webm",
    size: 12,
  };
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
  console.log("№12: запись появляется в архиве Пульта сразу");

  archive.push(makeEntry("rec-1", "FIP", 1000));

  ui.init();
  await sleep(20);

  // init при скрытой панели (Пульт, view=stations): load не вызывается.
  if (listCalls !== 0) {
    throw new Error("преусловие: init не должен грузить скрытую панель (listCalls=" + listCalls + ")");
  }
  if (cardIds().length !== 0) {
    throw new Error("преусловие: список пуст до открытия панели");
  }

  await test("панель скрыта в «Пульте»: record:saved не трогает DOM", async function () {
    const calls = listCalls;
    MR.store.emit("record:saved", makeEntry("rec-2", "Новая", 2000));
    await sleep(20);
    assert.strictEqual(listCalls, calls, "onSaved ушёл без загрузки (панель не видна)");
    assert.strictEqual(cardIds().length, 0, "список не изменился");
  });

  await test("панель открыта в «Пульте»: ui.load() строит карточки архива", async function () {
    attachToPult();
    assert.strictEqual(typeof ui.load, "function", "MR.recordingsUI.load экспортирован");
    await ui.load();
    await sleep(20);
    assert.deepStrictEqual(cardIds(), ["rec-1"], "карточки архива построены");
  });

  await test("№12: record:saved при открытой в «Пульте» панели добавляет карточку сразу", async function () {
    const entry = makeEntry("rec-2", "Новая", 2000);
    archive.push(entry); // сервис уже сохранил — list() видит запись
    const calls = listCalls;

    MR.store.emit("record:saved", entry);
    await sleep(30);

    assert.strictEqual(listCalls, calls + 1, "onSaved перечитал список (list())");
    assert.deepStrictEqual(cardIds(), ["rec-2", "rec-1"],
      "свежая карточка первой — без переоткрытия панели");
  });

  await test("закрытая панель (возврат в «Карточки»): record:saved не обновляет DOM", async function () {
    restoreFromPult();
    const before = cardIds().join(",");
    const calls = listCalls;
    const entry = makeEntry("rec-3", "Тихая", 3000);
    archive.push(entry);

    MR.store.emit("record:saved", entry);
    await sleep(20);

    assert.strictEqual(listCalls, calls, "скрытая панель не перезагружается");
    assert.strictEqual(cardIds().join(","), before, "DOM не изменился");
  });

  await test("dispose → init: подписка одна, двойной list() на событие нет", async function () {
    attachToPult();
    ui.dispose();
    ui.init();
    await sleep(30); // init → isVisible → load()

    const calls = listCalls;
    const cardsBefore = cardIds().length;
    const entry = makeEntry("rec-4", "Четвёртая", 4000);
    archive.push(entry);

    MR.store.emit("record:saved", entry);
    await sleep(30);

    assert.strictEqual(listCalls, calls + 1,
      "ровно один list() на событие — двойных подписок нет");
    assert.strictEqual(cardIds().length, cardsBefore + 1,
      "карточка добавлена однократно");
  });

  await test("контракт: «Пульт» перечитывает архив при открытии, isVisible видит панель", function () {
    const pultIndex = fs.readFileSync(path.join(root, "js/ui/pult/index.js"), "utf8");
    assert.ok(pultIndex.indexOf("MR.recordingsUI") !== -1,
      "контроллер «Пульта» знает о панели записей");
    assert.ok(/kind === "recordings"[\s\S]{0,300}MR\.recordingsUI[\s\S]{0,80}\.load/.test(pultIndex),
      "openPanelModal перечитывает список записей при переносе панели");

    const uiSource = fs.readFileSync(path.join(root, "js/ui/recordings.js"), "utf8");
    assert.ok(uiSource.indexOf('closest("#panel-recordings")') !== -1,
      "isVisible учитывает фактическую видимость панели (Пульт)");
    assert.ok(/load: load/.test(uiSource), "load экспортирован из MR.recordingsUI");
  });

  ui.dispose();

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
