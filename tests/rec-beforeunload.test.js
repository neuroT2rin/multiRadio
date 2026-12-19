/**
 * tests/rec-beforeunload.test.js — D10 «Защитить незавершённую запись при уходе»
 * без браузера, на заглушках. Запуск: node tests/rec-beforeunload.test.js
 *
 * Подход tests/boot-t6.test.js: ручные слушатели window, заглушки модулей,
 * но реальные core/state.js + services/recorder.js + ui/recorder.js + main.js
 * (в отличие от boot-t6, где recorder — заглушка).
 *
 * Сценарии приёмки (§17 D10):
 *  - при идущей записи beforeunload вызывает preventDefault + returnValue="";
 *    cleanup не выполняется — при отмене ухода запись продолжает писать
 *    чанки, REC-кнопка (record:toggle) работает;
 *  - во время асинхронного сохранения (stop уже был, промис save висит)
 *    предупреждение тоже запрашивается; повторный stop() безопасен;
 *  - после успешного сохранения beforeunload не предотвращает уход и
 *    выполняет обычный cleanup (контракт T6 без записи сохранён);
 *  - pagehide(persisted=true) (bfcache) не чистит запись и не ставит
 *    предупреждение (для bfcache beforeunload не срабатывает вовсе),
 *    pageshow(persisted=true) возвращает управление, запись живёт дальше;
 *  - pagehide(persisted=false) при идущей записи — реальный cleanup:
 *    dispose() рекордера снимает обработчики до последнего dataavailable,
 *    поздние чанки не сохраняются (асинхронную запись при закрытии
 *    не обещаем — «не рассчитывать на асинхронную запись при закрытии»).
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* Настоящий setTimeout нужен для ожидания промисов сохранения. */
const realSetTimeout = global.setTimeout;
function sleep(ms) {
  return new Promise(function (resolve) { realSetTimeout(resolve, ms); });
}

/* --------------------------------------------------------------------------
   Окружение: window/document-заглушки, ручные таймеры.
   -------------------------------------------------------------------------- */

global.window = global;

const storageMap = new Map();
global.localStorage = {
  getItem: function (key) { return storageMap.has(key) ? storageMap.get(key) : null; },
  setItem: function (key, value) { storageMap.set(key, String(value)); },
  removeItem: function (key) { storageMap.delete(key); },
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

/* Минимальные элементы для ui/recorder.js (кнопка REC и чип) и uptime. */
function fakeElement() {
  return {
    hidden: false,
    textContent: "",
    title: "",
    classList: {
      set: Object.create(null),
      toggle: function (cls, force) {
        const want = force === undefined ? !this.set[cls] : Boolean(force);
        if (want) this.set[cls] = true; else delete this.set[cls];
        return want;
      },
      has: function (cls) { return Boolean(this.set[cls]); },
    },
    attributes: Object.create(null),
    setAttribute: function (attr, value) { this.attributes[attr] = String(value); },
    getAttribute: function (attr) {
      return Object.prototype.hasOwnProperty.call(this.attributes, attr) ? this.attributes[attr] : null;
    },
  };
}

const recordBtn = fakeElement();
const recordChip = fakeElement();
const uptimeLabel = { textContent: "" };

const documentListeners = {};
global.document = {
  readyState: "complete", // dom.ready вызовет boot синхронно при загрузке main.js
  addEventListener: function (type, handler) {
    (documentListeners[type] = documentListeners[type] || []).push(handler);
  },
  removeEventListener: function (type, handler) {
    const list = documentListeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  },
  querySelector: function (selector) {
    if (selector === "#record-btn") return recordBtn;
    if (selector === "#record-chip") return recordChip;
    if (selector === "#uptime") return uptimeLabel;
    return null;
  },
  querySelectorAll: function () { return []; },
};

/* Ручные таймеры: иначе интервалы REC/лимита держали бы процесс Node живым. */
let timerSeq = 0;
const activeTimers = new Map();
global.setInterval = function (fn) {
  timerSeq += 1;
  activeTimers.set(timerSeq, fn);
  return timerSeq;
};
global.clearInterval = function (id) { activeTimers.delete(id); };
global.setTimeout = function (fn) {
  timerSeq += 1;
  activeTimers.set(timerSeq, fn);
  return timerSeq;
};
global.clearTimeout = function (id) { activeTimers.delete(id); };

function activeTimerCount() {
  return activeTimers.size;
}

/* FakeMediaRecorder — как tests/recorder.test.js. */
class FakeMediaRecorder {
  constructor(stream, options) {
    this.stream = stream;
    this.mimeType = options && options.mimeType ? options.mimeType : "audio/webm";
    this.state = "inactive";
    this.handlers = {};
    FakeMediaRecorder.instances.push(this);
  }
  static isTypeSupported() { return true; }
  addEventListener(type, handler) {
    (this.handlers[type] = this.handlers[type] || []).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this.handlers[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  }
  emit(type, event) {
    (this.handlers[type] || []).slice().forEach(function (handler) {
      handler(event || { type: type });
    });
  }
  start() { this.state = "recording"; }
  stop() {
    if (this.state === "inactive") {
      const error = new Error("Recorder is inactive");
      error.name = "InvalidStateError";
      throw error;
    }
    this.state = "inactive";
  }
}
FakeMediaRecorder.instances = [];
global.MediaRecorder = FakeMediaRecorder;

/* --------------------------------------------------------------------------
   Каркас: реальные core + config, заглушки модулей, реальные recorder-модули.
   -------------------------------------------------------------------------- */

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
].forEach(function (file) { require(path.join(root, file)); });

const MR = global.MR;
const store = MR.store;

/* store.saveNow остаётся реальным, но считаем вызовы (cleanup зовёт его). */
let saveNowCalls = 0;
const realSaveNow = store.saveNow;
store.saveNow = function () {
  saveNowCalls += 1;
  return realSaveNow();
};

/* Заглушки модулей со счётчиками init/dispose (recorder и recorderUI — реальные). */
const initDispose = {};
function stubModule(name, extra) {
  const counter = { init: 0, dispose: 0 };
  initDispose[name] = counter;
  MR[name] = Object.assign(
    {
      init: function () { counter.init += 1; },
      dispose: function () { counter.dispose += 1; },
    },
    extra || {}
  );
}

const commandHandlers = new Map();
[
  ["toast", { warning: function () {}, success: function () {} }],
  ["modal"],
  ["commands", {
    register: function (name, handler) { commandHandlers.set(name, handler); },
    run: function (name, payload) {
      const handler = commandHandlers.get(name);
      if (!handler) return false;
      handler(payload || {});
      return true;
    },
    has: function (name) { return commandHandlers.has(name); },
  }],
  ["audio", { getCaptureStream: function () { return {}; } }],
  ["mediaSession"],
  ["network"],
  ["radioSearch"],
  ["nowPlaying"],
  ["stats"],
  ["views"],
  ["navUI"],
  ["headerUI"],
  ["playerUI"],
  ["recordingsUI"],
  ["timemachine"],
  ["timemachineUI"],
  ["stationsUI"],
  ["groupsUI"],
  ["eqUI"],
  ["stationForm"],
  ["stationSearch"],
  ["stationRepair"],
  ["settingsUI"],
  ["infoUI"],
  ["statsUI"],
  ["sleepTimer"],
  ["voiceSearch"],
  ["themeUI"],
  ["panelsUI"],
  ["wallpaper"],
  ["visualizer"],
  ["performance"],
  ["pip"],
  ["commandPalette"],
  ["shortcuts"],
  ["share", { processLocation: function () {} }],
  ["health"],
].forEach(function (item) { stubModule(item[0], item[1]); });

/* Заглушки, чей dispose вызывает финальный cleanup (кроме recorder/recorderUI). */
const CLEANUP_DISPOSE_STUBS = [
  "mediaSession", "nowPlaying", "commandPalette", "shortcuts", "audio", "health", "network",
  "stationSearch", "stats", "recordingsUI", "timemachine", "sleepTimer",
  "voiceSearch", "wallpaper", "pip", "visualizer", "infoUI",
];

/* Архив записей: управляемый промис save — разрешаем из тестов. */
const saveCalls = [];
const pendingSaves = [];
MR.recordings = {
  save: function (entry) {
    saveCalls.push(entry);
    return new Promise(function (resolve) { pendingSaves.push(resolve); });
  },
  fileName: function (entry) {
    return "multiradio-" + ((entry && entry.stationId) || "radio") + "-test.webm";
  },
};
function resolveSave(result) {
  const resolve = pendingSaves.shift();
  if (resolve) resolve(result);
}

const notices = [];
store.on("notice", function (notice) { notices.push(notice); });

/* Реальные сервис и UI записи, затем точка входа (boot выполнится сразу). */
require(path.join(root, "js/services/recorder.js"));
require(path.join(root, "js/ui/recorder.js"));
const recorder = MR.recorder;
const recorderUI = MR.recorderUI;
require(path.join(root, "js/main.js"));

/* -------------------------------------------------------------------------- */

function beforeUnloadEvent(persisted) {
  return {
    type: "beforeunload",
    persisted: Boolean(persisted),
    defaultPrevented: false,
    returnValue: undefined,
    preventDefault: function () { this.defaultPrevented = true; },
  };
}

function lastMedia() {
  return FakeMediaRecorder.instances[FakeMediaRecorder.instances.length - 1];
}

function startRecording() {
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
  assert.strictEqual(recorder.start(), true, "запись началась");
  return lastMedia();
}

function assertNoCleanup(message) {
  Object.keys(initDispose).forEach(function (name) {
    assert.strictEqual(initDispose[name].dispose, 0, message + ": dispose " + name);
  });
  assert.strictEqual(saveNowCalls, 0, message + ": saveNow не зовётся");
}

function assertCleanupDone(message) {
  assert.strictEqual(saveNowCalls, 1, message + ": состояние сохранено");
  CLEANUP_DISPOSE_STUBS.forEach(function (name) {
    assert.strictEqual(initDispose[name].dispose, 1, message + ": dispose " + name);
  });
}

/** Новая «страница»: повторная загрузка main.js — boot выполнится заново. */
function reboot() {
  const mainPath = path.join(root, "js/main.js");
  delete require.cache[require.resolve(mainPath)];
  Object.keys(initDispose).forEach(function (name) {
    initDispose[name].init = 0;
    initDispose[name].dispose = 0;
  });
  saveNowCalls = 0;
  require(mainPath);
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

(async function () {
  console.log("\nRec-beforeunload: D10 — незавершённая запись при уходе");

  await test("идущая запись: beforeunload просит предупреждение и не cleanup'ит страницу", async () => {
    const media = startRecording();
    media.emit("dataavailable", { data: new Blob([new Uint8Array(10)]) });
    assert.strictEqual(recorder.isRecording(), true);
    assert.strictEqual(recorder.isBusy(), true, "запись идёт — сервис занят");
    assert.strictEqual(recorderUI.isBusy(), true);
    assert.ok(recordBtn.classList.has("is-recording"), "REC-кнопка в состоянии записи");
    assert.strictEqual(recordBtn.getAttribute("aria-pressed"), "true");

    const event = beforeUnloadEvent();
    global.dispatchWindowEvent("beforeunload", event);
    assert.strictEqual(event.defaultPrevented, true, "штатное предупреждение запрошено (preventDefault)");
    assert.strictEqual(event.returnValue, "", "returnValue установлен для диалога браузера");
    assertNoCleanup("пока запись жива, cleanup запрещён");
    assert.strictEqual(recorder.isRecording(), true, "запись не остановлена");
    assert.strictEqual(media.state, "recording", "MediaRecorder продолжает писать");

    // Защитная ветка: beforeunload с persisted (bfcache-подобное событие)
    // предупреждение не ставит и приложение не трогает.
    const bfcacheLike = beforeUnloadEvent(true);
    global.dispatchWindowEvent("beforeunload", bfcacheLike);
    assert.strictEqual(bfcacheLike.defaultPrevented, false, "persisted — без предупреждения");
    assertNoCleanup("persisted-уход не чистит приложение");
  });

  await test("pagehide(persisted=true) (bfcache): запись не чистится, управление возвращается", async () => {
    assert.strictEqual(recorder.isRecording(), true, "запись из предыдущего сценария ещё идёт");
    const timersBefore = activeTimerCount();

    // Для bfcache beforeunload не срабатывает вовсе: pagehide(persisted=true)
    // не ставит предупреждение (не его задача) и не выполняет cleanup.
    global.dispatchWindowEvent("pagehide", { type: "pagehide", persisted: true });
    assertNoCleanup("уход в bfcache не cleanup'ит");
    assert.strictEqual(recorder.isRecording(), true, "запись не остановлена");
    assert.strictEqual(recorder.isBusy(), true, "сервис записи жив");
    assert.strictEqual(activeTimerCount(), timersBefore - 1, "снят только uptime-интервал");
    assert.ok(recordBtn.classList.has("is-recording"), "REC-кнопка не сброшена");

    global.dispatchWindowEvent("pageshow", { type: "pageshow", persisted: true });
    assertNoCleanup("возврат из bfcache без последствий");
    assert.strictEqual(activeTimerCount(), timersBefore, "uptime возобновлён");

    // После возврата запись продолжает писать чанки (пользователь отменил уход).
    const media = lastMedia();
    media.emit("dataavailable", { data: new Blob([new Uint8Array(15)]) });
    assert.strictEqual(recorder.isRecording(), true, "запись пишет и после возврата");
  });

  await test("после отмены ухода REC-кнопка работает: stop → запись со всеми чанками уходит в сохранение", async () => {
    assert.strictEqual(MR.commands.run("record:toggle"), true, "команда кнопки REC зарегистрирована");
    const media = lastMedia();
    assert.strictEqual(media.state, "inactive", "MediaRecorder остановлен");
    assert.strictEqual(recorder.isRecording(), true, "ждём событие stop (контракт рекордера)");

    media.emit("stop");
    await sleep(10);

    assert.strictEqual(recorder.isRecording(), false, "запись остановлена");
    assert.strictEqual(saveCalls.length, 1, "запись ушла в сохранение один раз");
    assert.strictEqual(saveCalls[0].blob.size, 25,
      "оба чанка (до и после отмены ухода) в записи");
    assert.strictEqual(saveCalls[0].stationId, "fip");
    assert.strictEqual(pendingSaves.length, 1, "асинхронное сохранение ещё не завершено");
    assert.strictEqual(recorder.isBusy(), true, "пока save висит — сервис занят (D10)");
    assert.strictEqual(recorderUI.isBusy(), true, "UI тоже считает запись занятой");
    assert.ok(!recordBtn.classList.has("is-recording"), "индикатор REC снят");
    assert.strictEqual(recordChip.hidden, true, "чип REC скрыт");
    assert.ok(notices.some(function (n) { return /началась/.test(n.message); }),
      "тост старта записи был");
  });

  await test("во время асинхронного сохранения предупреждение тоже есть; повторный stop безопасен", async () => {
    assert.strictEqual(recorder.stop(), false, "stop при висящем сохранении — safe no-op");
    const event = beforeUnloadEvent();
    global.dispatchWindowEvent("beforeunload", event);
    assert.strictEqual(event.defaultPrevented, true, "предупреждение при сохранении");
    assert.strictEqual(event.returnValue, "");
    assertNoCleanup("cleanup при висящем сохранении не выполняется");
    assert.strictEqual(recorder.isBusy(), true, "сохранение всё ещё идёт");
  });

  await test("после успешного сохранения предупреждение снято: уход не предотвращается, штатный cleanup", async () => {
    resolveSave({ ok: true, persistent: true, entry: saveCalls[0] });
    await sleep(10);
    assert.strictEqual(recorder.isBusy(), false, "сохранение завершено — сервис свободен");
    assert.strictEqual(saveCalls.length, 1, "повторного сохранения нет");
    assert.ok(notices.some(function (n) { return n.message === "Запись сохранена в архив"; }),
      "успешный тост показан");

    const event = beforeUnloadEvent();
    global.dispatchWindowEvent("beforeunload", event);
    assert.strictEqual(event.defaultPrevented, false, "уход не предотвращается");
    assert.strictEqual(event.returnValue, undefined, "returnValue не тронут");
    assertCleanupDone("обычный уход после сохранения");
    assert.strictEqual(recorder.isRecording(), false);
    assert.strictEqual(recorder.isBusy(), false, "dispose снял и сохранение-флаг");
    assert.strictEqual(activeTimerCount(), 0, "все интервалы остановлены");
  });

  await test("pagehide(persisted=false) при идущей записи: реальный cleanup, поздние чанки не сохраняются", async () => {
    reboot();

    const media = startRecording();
    media.emit("dataavailable", { data: new Blob([new Uint8Array(7)]) });
    assert.strictEqual(recorder.isRecording(), true);
    assert.strictEqual(recorderUI.isBusy(), true);

    // Фактический уход (пользователь подтвердил закрытие): pagehide без
    // persisted — cleanup обязан выполниться, запись уже не спасти.
    global.dispatchWindowEvent("pagehide", { type: "pagehide", persisted: false });

    assertCleanupDone("финальный уход с идущей записью");
    assert.strictEqual(media.state, "inactive", "рекордер остановлен dispose'ом");
    assert.strictEqual(recorder.isRecording(), false, "сервис записи свободен");

    // D10: асинхронную запись при закрытии не обещаем — dispose снимает
    // обработчики до последнего dataavailable, поздний чанк не сохраняется.
    const savesBefore = saveCalls.length;
    media.emit("dataavailable", { data: new Blob([new Uint8Array(99)]) });
    media.emit("stop");
    await sleep(10);
    assert.strictEqual(saveCalls.length, savesBefore, "поздний чанк не попал в сохранение");
    assert.strictEqual(recorder.isBusy(), false, "после выгрузки сервис не занят");
  });

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach(function (item) { console.error(item.error); });
    process.exitCode = 1;
  }
})();
