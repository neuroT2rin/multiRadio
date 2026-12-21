/**
 * tests/boot-t6.test.js — T6 «Восстанавливать управление после "Назад" в браузере»
 * без браузера, на заглушках. Запуск: node tests/boot-t6.test.js
 *
 * Что проверяется (§17 T6, согласовано с D10):
 *  - boot() выполняется ровно один раз за исполнение JS; повторный вызов
 *    не удваивает слушатели (модульные init вызываются по одному разу).
 *  - Два цикла «pagehide(persisted=true) → pageshow(persisted=true)» (уход в
 *    кеш страниц и возврат по «Назад»): cleanup (dispose-серия) НЕ выполняется,
 *    повторного boot нет, hotkeys не задвоены (N — ровно одно переключение,
 *    Ё/` (Backquote) — ровно одно открытие палитры).
 *  - Uptime-счётчик: при уходе в кеш снимается только интервал, при возврате
 *    возобновляется с прежней точки (startedAt не сбрасывается), интервал
 *    всегда ровно один — время не удваивается и не замирает.
 *  - pagehide с persisted=true не сохраняет состояние (saveNow не зовётся) —
 *    только лёгкая приостановка счётчика.
 *  - Окончательный уход (pagehide с persisted=false) — прежний cleanup ровно
 *    один раз; повторные события после него ничего не дублируют и не оживляют.
 *  - D10: beforeunload при активной записи не cleanup'ит страницу и просит
 *    штатное предупреждение браузера (preventDefault + returnValue).
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --------------------------------------------------------------------------
   Окружение: window/document-заглушки, ручные таймеры и часы.
   -------------------------------------------------------------------------- */

global.window = global;
global.localStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

/* Слушатели window: boot регистрирует beforeunload/pagehide/pageshow. */
const windowListeners = {};
global.addEventListener = function (type, handler) {
  (windowListeners[type] = windowListeners[type] || []).push(handler);
};
global.removeEventListener = function (type, handler) {
  const list = windowListeners[type] || [];
  const index = list.indexOf(handler);
  if (index !== -1) list.splice(index, 1);
};
global.dispatchWindowEvent = function (type, event) {
  (windowListeners[type] || []).slice().forEach(function (handler) { handler(event); });
};

/* Слушатели документа: модули вешают keydown на document. */
const documentListeners = {};

const uptimeLabel = { textContent: "" };
let liveUptimeLabel = uptimeLabel;
const fakeDocument = {
  readyState: "complete", // dom.ready вызовет boot синхронно при загрузке main.js
  addEventListener(type, handler) {
    (documentListeners[type] = documentListeners[type] || []).push(handler);
  },
  removeEventListener(type, handler) {
    const list = documentListeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  },
  dispatchDocumentEvent(type, event) {
    (documentListeners[type] || []).slice().forEach(function (handler) { handler(event); });
  },
  querySelector(selector) {
    if (selector === "#uptime") return liveUptimeLabel;
    return null;
  },
  querySelectorAll() { return []; },
};
global.document = fakeDocument;

/* Ручные таймеры: setInterval живёт, пока его не сняли clearInterval'ом. */
let timerSeq = 0;
const activeTimers = new Map();
global.setInterval = function (fn) {
  timerSeq += 1;
  activeTimers.set(timerSeq, fn);
  return timerSeq;
};
global.clearInterval = function (id) {
  activeTimers.delete(id);
};
global.setTimeout = function (fn) {
  timerSeq += 1;
  activeTimers.set(timerSeq, fn);
  return timerSeq;
};
global.clearTimeout = function (id) {
  activeTimers.delete(id);
};

function activeIntervalCount() {
  return activeTimers.size;
}

function runIntervals() {
  Array.from(activeTimers.values()).forEach(function (fn) { fn(); });
}

/* Управляемые часы: uptime должен считать от startedAt без сброса. */
let fakeNow = 1700000000000;
Date.now = function () { return fakeNow; };

/* --------------------------------------------------------------------------
   Каркас приложения: реальные core (utils, dom) и config, далее заглушки.
   -------------------------------------------------------------------------- */

const root = path.join(__dirname, "..");
["js/core/utils.js", "js/config/app.js", "js/core/dom.js"].forEach(function (file) {
  require(path.join(root, file));
});

const MR = global.MR;

/* Стор — заглушка: cleanup зовёт saveNow, boot читает state для консоли. */
let saveNowCalls = 0;
let storeInitCalls = 0;
MR.store = {
  init() { storeInitCalls += 1; },
  saveNow() { saveNowCalls += 1; },
  state: { stations: [], groups: [] },
};

/* Заглушки модулей со счётчиками init/dispose.
   boot() вызывает init не у всех: сервис recorder init не имеет.
   cleanup() вызывает dispose только у модулей, у которых он есть. */
const initDispose = {};
function stubModule(name) {
  const counter = { init: 0, dispose: 0 };
  initDispose[name] = counter;
  MR[name] = {
    init() { counter.init += 1; },
    dispose() { counter.dispose += 1; },
  };
}

[
  "toast", "modal", "commands",
  "audio", "mediaSession", "network", "radioSearch", "nowPlaying", "stats",
  "views", "navUI", "headerUI", "playerUI", "recorderUI", "recordingsUI",
  "timemachine", "timemachineUI", "stationsUI", "groupsUI", "eqUI",
  "stationForm", "stationSearch", "stationRepair", "settingsUI", "infoUI",
  "statsUI", "sleepTimer", "voiceSearch", "themeUI", "panelsUI",
  "wallpaper", "visualizer", "performance", "pip", "commandPalette",
  "shortcuts", "share", "health", "recorder",
].forEach(stubModule);

/* Модули, которые boot инициализирует (все, кроме recorder без init). */
const BOOT_INITS = Object.keys(initDispose).filter(function (name) { return name !== "recorder"; });
/* Модули, чей dispose вызывает финальный cleanup. */
const CLEANUP_DISPOSES = [
  "mediaSession", "nowPlaying", "commandPalette", "shortcuts", "audio", "health", "network",
  "stationSearch", "stats", "recorder", "recorderUI", "recordingsUI",
  "timemachine", "sleepTimer", "voiceSearch", "wallpaper", "themeUI",
  "pip", "visualizer", "infoUI",
];

/* Ожидание: карта имя → число; отсутствующее имя означает 0. */
function expectedCount(map, name) {
  return Object.prototype.hasOwnProperty.call(map, name) ? map[name] : 0;
}

function assertInits(expected, message) {
  Object.keys(initDispose).forEach(function (name) {
    assert.strictEqual(initDispose[name].init, expectedCount(expected, name),
      (message || "") + ": init " + name + " = " + initDispose[name].init);
  });
}

function assertDisposes(expected, message) {
  Object.keys(initDispose).forEach(function (name) {
    assert.strictEqual(initDispose[name].dispose, expectedCount(expected, name),
      (message || "") + ": dispose " + name + " = " + initDispose[name].dispose);
  });
}

MR.share.processLocation = function () {}; // вызывается в boot, dispose нет

/* «Запись»: состояние проверяется в момент beforeunload (D10). */
const recorderState = { recording: false };
MR.recorder.isRecording = function () { return recorderState.recording; };
MR.recorderUI.isBusy = function () { return recorderState.recording; };

/* Горячие клавиши: как в приложении — слушатель keydown на document.
   N переключает станцию (один вызов next), Ё/` (Backquote) открывает палитру. */
let nextCalls = 0;
let paletteOpens = 0;
MR.shortcuts.handleKeydown = function (event) {
  if (event.code === "KeyN" && !event.ctrlKey && !event.metaKey && !event.altKey) {
    nextCalls += 1;
  }
};
MR.commandPalette.handleKeydown = function (event) {
  if (event.code === "Backquote" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    paletteOpens += 1;
  }
};
/* init заглушек регистрирует keydown-обработчики, как это делают реальные модули. */
const realShortcutsInit = MR.shortcuts.init;
MR.shortcuts.init = function () {
  realShortcutsInit.call(MR.shortcuts);
  fakeDocument.addEventListener("keydown", MR.shortcuts.handleKeydown);
};
const realPaletteInit = MR.commandPalette.init;
MR.commandPalette.init = function () {
  realPaletteInit.call(MR.commandPalette);
  fakeDocument.addEventListener("keydown", MR.commandPalette.handleKeydown);
};

/* Загрузка точки входа: readyState "complete" — boot выполнится сразу. */
require(path.join(root, "js/main.js"));

function keydownCount() {
  return (documentListeners.keydown || []).length;
}

function dispatchKeydown(extra) {
  fakeDocument.dispatchDocumentEvent("keydown", Object.assign({
    type: "keydown",
    code: "",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
  }, extra || {}));
}

function hideFromBfcache() {
  global.dispatchWindowEvent("pagehide", { type: "pagehide", persisted: true });
}

function showFromBfcache() {
  global.dispatchWindowEvent("pageshow", { type: "pageshow", persisted: true });
}

function beforeUnloadEvent() {
  return {
    type: "beforeunload",
    persisted: false,
    defaultPrevented: false,
    returnValue: undefined,
    preventDefault() { this.defaultPrevented = true; },
  };
}

/* -------------------------------------------------------------------------- */

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name, error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

console.log("\nBoot: bfcache-уход/возврат без дублей и без потери управления (T6)");

test("T6: boot выполнен один раз — каждый модуль инициализирован ровно один раз", () => {
  assert.strictEqual(storeInitCalls, 1, "store.init вызван один раз");
  const expected = {};
  BOOT_INITS.forEach(function (name) { expected[name] = 1; });
  expected.recorder = 0; // у сервиса recorder нет init — он не инициализируется
  assertInits(expected, "после boot");
  assertDisposes({}, "после boot ещё ничего не dispose");
  assert.strictEqual(keydownCount(), 2, "keydown-слушателей двое: shortcuts и палитра");
});

test("T6: до ухода N переключает один раз, Ё/` (Backquote) открывает палитру один раз", () => {
  nextCalls = 0;
  paletteOpens = 0;
  dispatchKeydown({ code: "KeyN" });
  dispatchKeydown({ code: "Backquote", key: "ё" });
  dispatchKeydown({ code: "Backquote", key: "`" });
  assert.strictEqual(nextCalls, 1);
  assert.strictEqual(paletteOpens, 2, "Ё и ` — по одному открытию каждое (одна и та же физическая клавиша)");
});

test("T6: pagehide(persisted=true) — cleanup не выполняется, saveNow не зовётся", () => {
  hideFromBfcache();
  assertDisposes({}, "уход в кеш не должен ничего dispose");
  assert.strictEqual(saveNowCalls, 0, "состояние при уходе в кеш не сохраняется");
  assert.strictEqual(activeIntervalCount(), 0, "uptime-интервал приостановлен");
  assert.strictEqual(keydownCount(), 2, "слушатели живы — bfcache сохраняет JS-состояние");
});

test("T6: pageshow(persisted=true) — boot не повторяется, uptime возобновляется", () => {
  showFromBfcache();
  const expected = {};
  BOOT_INITS.forEach(function (name) { expected[name] = 1; });
  expected.recorder = 0;
  assertInits(expected, "после возврата из кеша повторных init нет");
  assert.strictEqual(storeInitCalls, 1);
  assert.strictEqual(keydownCount(), 2, "новых keydown-обработчиков не добавлено");
  assert.strictEqual(activeIntervalCount(), 1, "uptime-интервал возобновлён ровно один");
});

test("T6: uptime продолжает тикать с прежней точки — время не сбрасывается и не удваивается", () => {
  fakeNow += 5000;
  runIntervals();
  assert.strictEqual(uptimeLabel.textContent, "Время работы: 00:00:05",
    "до циклов: 5 с с момента старта, получили " + uptimeLabel.textContent);

  hideFromBfcache();
  fakeNow += 60000; // минута в кеше страниц — счётчик её просто переживает
  showFromBfcache();
  runIntervals();
  assert.strictEqual(uptimeLabel.textContent, "Время работы: 00:01:05",
    "после возврата отсчёт продолжается с прежней точки, получили " + uptimeLabel.textContent);
  assert.strictEqual(activeIntervalCount(), 1, "интервал не задвоен");

  // Второй цикл ухода/возврата — интервал по-прежнему один, время идёт дальше.
  hideFromBfcache();
  showFromBfcache();
  fakeNow += 2000;
  runIntervals();
  assert.strictEqual(uptimeLabel.textContent, "Время работы: 00:01:07",
    "после второго цикла время продолжается, получили " + uptimeLabel.textContent);
  assert.strictEqual(activeIntervalCount(), 1, "после второго цикла интервал один");
});

test("№25: тик пишет в текущий узел #uptime — пересозданный подвал не замерзает", () => {
  // Подвал — общий узел страницы; если #uptime пересоздан (DOM-перемещения
  // общих панелей), тик обязан находить живой узел заново, а не писать
  // в ссылку, снятую при старте (иначе плашка замирает на «00:00:00»).
  const detached = liveUptimeLabel;
  liveUptimeLabel = { textContent: "" };
  fakeNow += 1000;
  runIntervals();
  assert.strictEqual(liveUptimeLabel.textContent, "Время работы: 00:01:08",
    "тик обновил новый узел #uptime, получили " + liveUptimeLabel.textContent);
  assert.strictEqual(detached.textContent, "Время работы: 00:01:07",
    "в снятый с DOM узел больше не пишем");
  // Возвращаем узел, чтобы следующие проверки видели прежний объект.
  liveUptimeLabel = detached;
});

test("T6: два полных bfcache-цикла — управление не задвоено (N и палитра работают по разу)", () => {
  // (в предыдущем тесте уже было два цикла — здесь проверяем итоговое поведение)
  nextCalls = 0;
  paletteOpens = 0;
  dispatchKeydown({ code: "KeyN" });
  dispatchKeydown({ code: "Backquote", key: "ё" });
  assert.strictEqual(nextCalls, 1, "N переключает ровно один раз после возвратов");
  assert.strictEqual(paletteOpens, 1, "Ё/` (Backquote) открывает палитру ровно один раз");
  const expected = {};
  BOOT_INITS.forEach(function (name) { expected[name] = 1; });
  expected.recorder = 0;
  assertInits(expected, "после двух циклов");
  assertDisposes({}, "после двух циклов dispose всё ещё не звался");
});

test("T6: D10 — beforeunload при активной записи не cleanup'ит и просит предупреждение", () => {
  recorderState.recording = true;
  const event = beforeUnloadEvent();
  global.dispatchWindowEvent("beforeunload", event);
  assert.strictEqual(event.defaultPrevented, true, "запрошено штатное предупреждение браузера");
  assert.strictEqual(event.returnValue, "", "returnValue установлен для диалога");
  assertDisposes({}, "запись не должна теряться: cleanup не звался");
  assert.strictEqual(saveNowCalls, 0, "cleanup при активной записи не выполнялся");
  assert.strictEqual(activeIntervalCount(), 1, "страница продолжает жить");
  // Пользователь передумал уходить: запись остановлена, приложение живо —
  // предупреждение больше не нужно (проверяется в momentе следующего ухода).
  recorderState.recording = false;
});

test("T6: окончательный уход (pagehide, persisted=false) — прежний cleanup ровно один раз", () => {
  global.dispatchWindowEvent("pagehide", { type: "pagehide", persisted: false });
  const expected = {};
  CLEANUP_DISPOSES.forEach(function (name) { expected[name] = 1; });
  assertDisposes(expected, "после окончательного ухода");
  assert.strictEqual(saveNowCalls, 1, "состояние сохранено перед настоящим уходом");
  assert.strictEqual(activeIntervalCount(), 0, "uptime-интервал остановлен");
  assert.strictEqual(keydownCount(), 2, "pagehide не снимает keydown-слушатели документа");
});

test("T6: повторные события после cleanup не дублируют dispose и не оживляют uptime", () => {
  global.dispatchWindowEvent("pagehide", { type: "pagehide", persisted: false });
  const lateUnload = beforeUnloadEvent();
  global.dispatchWindowEvent("beforeunload", lateUnload);
  assert.strictEqual(lateUnload.defaultPrevented, false,
    "после cleanup предупреждение о записи не запрашивается");
  showFromBfcache(); // возврат после финального ухода невозможен — страница выгружена
  const expected = {};
  CLEANUP_DISPOSES.forEach(function (name) { expected[name] = 1; });
  assertDisposes(expected, "после повторных событий");
  assert.strictEqual(saveNowCalls, 1, "saveNow не задвоен");
  assert.strictEqual(activeIntervalCount(), 0, "uptime после финального ухода не возобновляется");
});

test("T6: pageshow без persisted (обычная загрузка) ничего не меняет", () => {
  global.dispatchWindowEvent("pageshow", { type: "pageshow", persisted: false });
  const expected = {};
  BOOT_INITS.forEach(function (name) { expected[name] = 1; });
  expected.recorder = 0;
  assertInits(expected, "после обычного pageshow");
  const disposed = {};
  CLEANUP_DISPOSES.forEach(function (name) { disposed[name] = 1; });
  assertDisposes(disposed, "после обычного pageshow");
  assert.strictEqual(activeIntervalCount(), 0);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach(function (item) { console.error(item.error); });
  process.exitCode = 1;
}
