/**
 * tests/rec-search-filter.test.js — поиск по архиву записей (F12).
 * Запуск: node tests/rec-search-filter.test.js
 *
 * Проверяется сценарий приёмки F12 на заглушках services/recordings
 * и минимальном фейковом DOM (как в tests/recordings.test.js, но с init()):
 *  - фильтрация по названию/станции идёт только по метаданным list()
 *    (get(id) для blob не вызывается);
 *  - ввод в поиск не пересоздаёт карточки и не прерывает звучащую запись;
 *  - пустой архив («Архив пока пуст») отличается от пустой выдачи
 *    («Ничего не найдено»);
 *  - сортировка по дате и размеру, счётчик «Найдено: N … · X МБ».
 */
"use strict";

const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");

/* --- Минимальное окружение браузера --- */
global.window = global;
require(path.join(root, "js/core/utils.js"));

const MR = global.MR;

/* blob URL: переопределяем безусловно — нативный URL.createObjectURL
   в Node требует настоящий Blob и падает на заглушке. */
global.URL.createObjectURL = function () { return "blob:fake"; };
global.URL.revokeObjectURL = function () {};

/* --- Фейковый DOM --- */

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
    // Одиночный классовый селектор: .empty-state__title и т.п.
    const classMatch = selector.match(/^\.([a-z_-]+)$/i);
    if (classMatch) {
      return node.children.filter(function (child) {
        return String(child.className || "").split(/\s+/).indexOf(classMatch[1]) !== -1;
      });
    }
    return [];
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
  node.src = "";
  node.classList = {
    toggle: function () {},
    add: function () {},
    remove: function () {},
  };

  // Медиа-элементы: минимальный <audio> для проверки «звучит и не прервался».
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
};

// Пустое состояние с заголовком и текстом (как в index.html).
panels["#recordings-empty"].appendChild(fakeEl("p", { class: "empty-state__title", text: "Архив пока пуст" }));
panels["#recordings-empty"].appendChild(fakeEl("p", { class: "empty-state__text", text: "Включите радио и нажмите ⏺ в плеере — запись появится здесь." }));

MR.dom = {
  el: fakeEl,
  $: function (selector) { return panels[selector] || null; },
  $$: function () { return []; },
};

MR.store = {
  state: { view: "recordings" },
  on: function () { return function off() {}; },
  emit: function () {},
};
MR.commands = { register: function () {} };
MR.modal = { confirm: function () { return Promise.resolve(false); } };
MR.toast = { success: function () {}, error: function () {} };

/* --- Заглушка services/recordings со счётчиком вызовов --- */

const fakeBlob = { size: 12 };
const INITIAL_ARCHIVE = [
  { id: "r1", stationId: "fip", stationName: "FIP", title: "", createdAt: 3000, durationMs: 5000, mimeType: "audio/webm", size: 12 },
  { id: "r2", stationId: "jazz", stationName: "Jazz", title: "Вечерний эфир", createdAt: 2000, durationMs: 6000, mimeType: "audio/webm", size: 2048 },
  { id: "r3", stationId: "lofi", stationName: "Lofi", title: "", createdAt: 1000, durationMs: 7000, mimeType: "audio/webm", size: 512 },
];
const archive = INITIAL_ARCHIVE.map(function (item) { return Object.assign({}, item); });

let listCalls = 0;
let getCalls = 0;

MR.recordings = {
  list: function () {
    listCalls += 1;
    return Promise.resolve(archive.slice());
  },
  get: function (id) {
    getCalls += 1;
    const found = archive.find(function (item) { return item.id === id; });
    return Promise.resolve(found ? Object.assign({}, found, { blob: fakeBlob }) : null);
  },
  rename: function () { return Promise.resolve({ ok: true }); },
  remove: function () { return Promise.resolve({ ok: true }); },
  clear: function () { return Promise.resolve({ ok: true }); },
  isPersistent: function () { return Promise.resolve(false); },
  getUsage: function () {
    return Promise.resolve({ supported: false, usedBytes: 0, quotaBytes: 0 });
  },
  fileName: function () { return "multiradio-x.webm"; },
};

require(path.join(root, "js/ui/recordings.js"));

const ui = MR.recordingsUI;
const listEl = panels["#recordings-list"];
const searchEl = panels["#rec-search"];
const sortEl = panels["#rec-sort"];
const foundEl = panels["#rec-found"];
const emptyEl = panels["#recordings-empty"];
const countEl = panels["#recordings-count"];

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

/** Видимые карточки (не hidden) в текущем порядке DOM. */
function visibleCards() {
  return listEl.children.filter(function (card) {
    return !card.hidden && (card.className || "").indexOf("record-card") !== -1;
  });
}

function cardIds() {
  return visibleCards().map(function (card) { return card.dataset.recordId; });
}

function findCard(id) {
  const card = listEl.querySelector('[data-record-id="' + id + '"]');
  assert.ok(card, "карточка " + id + " есть в списке");
  return card;
}

/** Кнопка ▶ карточки (первый ребёнок .record-card__player). */
function toggleOf(card) {
  return card.children[1].children[0];
}

/** Аудио-элемент карточки (третий ребёнок li). */
function audioOf(card) {
  return card.children[2];
}

function typeSearch(value) {
  searchEl.value = value;
  searchEl.dispatch("input", { target: searchEl });
}

async function main() {
  console.log("Поиск по архиву записей (F12)");

  await test("фильтрация по названию и станции: только подходящие записи", function () {
    const filtered = ui.filterEntries(archive, "вечерний");
    assert.deepStrictEqual(filtered.map(function (e) { return e.id; }), ["r2"]);

    const byStation = ui.filterEntries(archive, "lofi");
    assert.deepStrictEqual(byStation.map(function (e) { return e.id; }), ["r3"]);
  });

  await test("все слова запроса должны встретиться; ё считается е", function () {
    const strict = ui.filterEntries(archive, "вечерний fip");
    assert.strictEqual(strict.length, 0, "слово из другой записи не подходит");

    const withYo = [
      { id: "x1", stationName: "Лётное", title: "" },
      { id: "x2", stationName: "Обычное", title: "" },
    ];
    const found = ui.filterEntries(withYo, "летное");
    assert.deepStrictEqual(found.map(function (e) { return e.id; }), ["x1"]);
  });

  await test("пустой запрос пропускает всё, мусор не роняет фильтр", function () {
    assert.strictEqual(ui.filterEntries(archive, "").length, 3);
    assert.strictEqual(ui.filterEntries(archive, "   ").length, 3);
    const withNull = ui.filterEntries([null, archive[0]], "fip");
    assert.strictEqual(withNull.length, 1);
  });

  await test("сортировка: date — свежие первыми, size — крупные первыми", function () {
    const byDate = ui.sortEntries(archive, "date");
    assert.deepStrictEqual(byDate.map(function (e) { return e.id; }), ["r1", "r2", "r3"]);

    const bySize = ui.sortEntries(archive, "size");
    assert.deepStrictEqual(bySize.map(function (e) { return e.id; }), ["r2", "r3", "r1"]);

    const unknown = ui.sortEntries(archive, "неизвестно");
    assert.deepStrictEqual(unknown.map(function (e) { return e.id; }), ["r1", "r2", "r3"]);
  });

  await test("formatFound: «Найдено: 2 записи · 2.5 КБ»", function () {
    assert.strictEqual(ui.formatFound(1, 512), "Найдено: 1 запись · 512 Б");
    assert.strictEqual(ui.formatFound(2, 2560), "Найдено: 2 записи · 2.5 КБ");
    assert.strictEqual(ui.formatFound(5, 3 * 1024 * 1024), "Найдено: 5 записей · 3.00 МБ");
    assert.strictEqual(ui.formatFound(0, 0), "Найдено: 0 записей · 0 Б");
  });

  /** Сброс панели к исходному архиву и перезагрузка вкладки. */
  async function resetArchive(items) {
    archive.length = 0;
    items.forEach(function (item) { archive.push(Object.assign({}, item)); });
    ui.dispose();
    listCalls = 0;
    getCalls = 0;
    typeSearch("");
    ui.init();
    await sleep(20);
    await sleep(200);
  }

  await test("сценарий: загрузка, ввод поиска — blob не читается, счётчик найденного", async function () {
    ui.init();
    await sleep(20);

    assert.strictEqual(listCalls, 1, "list() вызван при открытии вкладки");
    assert.deepStrictEqual(cardIds(), ["r1", "r2", "r3"], "по умолчанию свежие первыми");
    assert.strictEqual(countEl.textContent, "3 записи");
    assert.ok(emptyEl.hidden, "архив не пуст — пустое состояние скрыто");
    assert.ok(foundEl.hidden, "без запроса счётчик найденного скрыт");

    const getBefore = getCalls;
    typeSearch("jazz");
    await sleep(200);

    assert.strictEqual(getCalls, getBefore, "фильтрация не читает blob (get не вызван)");
    assert.deepStrictEqual(cardIds(), ["r2"], "осталась только запись Jazz");
    assert.strictEqual(foundEl.textContent, "Найдено: 1 запись · 2.0 КБ");
    assert.ok(!foundEl.hidden, "счётчик найденного виден при активном поиске");
    assert.strictEqual(countEl.textContent, "3 записи", "общий счётчик архива не меняется");

    typeSearch("");
    await sleep(200);
    assert.deepStrictEqual(cardIds(), ["r1", "r2", "r3"], "очистка поиска возвращает все записи");
    assert.ok(foundEl.hidden, "счётчик найденного снова скрыт");
  });

  await test("пустая выдача отличается от пустого архива", async function () {
    typeSearch("такого нет");
    await sleep(200);

    assert.strictEqual(cardIds().length, 0);
    assert.ok(!emptyEl.hidden, "пустое состояние показано");
    const title = emptyEl.querySelector(".empty-state__title");
    const text = emptyEl.querySelector(".empty-state__text");
    assert.strictEqual(title.textContent, "Ничего не найдено");
    assert.strictEqual(text.textContent, "Измените запрос или очистите поиск.");

    // Пустой архив: то же состояние, но текст про пустой архив.
    await resetArchive([]);
    assert.strictEqual(listCalls, 1);
    assert.strictEqual(cardIds().length, 0);
    assert.ok(!emptyEl.hidden);
    assert.strictEqual(
      emptyEl.querySelector(".empty-state__title").textContent,
      "Архив пока пуст"
    );
    assert.strictEqual(countEl.textContent, "0 записей");
  });

  await test("ввод в поиск не прерывает звучащую запись", async function () {
    await resetArchive(INITIAL_ARCHIVE);

    // Запускаем запись r2 — blob догружается лениво через get(id).
    const cardBefore = findCard("r2");
    const audioBefore = audioOf(cardBefore);
    toggleOf(cardBefore).dispatch("click");
    await sleep(20);

    assert.strictEqual(getCalls, 1, "blob загружен лениво одним get(id) по клику ▶");
    assert.strictEqual(audioBefore.paused, false, "запись звучит");
    assert.strictEqual(audioBefore.src, "blob:fake", "blob URL присвоен");

    // Ввод в поиск: звучащая карточка не пересоздаётся и не прерывается.
    const getBefore = getCalls;
    typeSearch("lofi");
    await sleep(200);

    assert.strictEqual(getCalls, getBefore, "поиск не тянет blob звучащей записи");
    assert.deepStrictEqual(cardIds(), ["r3"], "видна только подошедшая запись");
    assert.ok(findCard("r2").hidden, "звучащая карточка скрыта, но осталась в DOM");

    const cardAfter = findCard("r2");
    assert.strictEqual(cardAfter, cardBefore, "DOM-узел звучащей карточки не пересоздан");
    assert.strictEqual(audioOf(cardAfter), audioBefore, "аудио-элемент тот же");
    assert.strictEqual(audioBefore.paused, false, "звук не прервался");
  });

  await test("сортировка select переставляет карточки без перерисовки", async function () {
    await resetArchive(INITIAL_ARCHIVE);

    const cardsBefore = listEl.children.slice();

    sortEl.value = "size";
    sortEl.dispatch("change", { target: sortEl });

    assert.deepStrictEqual(cardIds(), ["r2", "r3", "r1"], "крупные записи первыми");
    // Перестановка: те же узлы, в другом порядке — карточки не пересозданы.
    assert.strictEqual(listEl.children.length, cardsBefore.length);
    cardsBefore.forEach(function (card) {
      assert.strictEqual(card.parentNode, listEl, "карточка осталась в списке");
      assert.notStrictEqual(listEl.children.indexOf(card), -1, "карточка не пересоздана");
    });

    sortEl.value = "date";
    sortEl.dispatch("change", { target: sortEl });
    assert.deepStrictEqual(cardIds(), ["r1", "r2", "r3"], "обратно к дате");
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
