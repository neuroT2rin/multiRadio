/**
 * tests/recorder.test.js — запись эфира без браузера.
 * Запуск: node tests/recorder.test.js
 *
 * Проверяется: повторный stop() до события stop не теряет чанки и не бросает;
 * dispose() не сохраняет запись в архив после себя; сценарий D9 — при
 * persistent:false (архив недоступен, memory-fallback) показывается
 * warning-тост «до перезагрузки» с действием «Скачать» (клик скачивает blob),
 * при persistent:true — прежний тост «Запись сохранена в архив».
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
global.Audio = function () {};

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
    (this.handlers[type] || []).slice().forEach((handler) => handler(event || { type: type }));
  }
  start() { this.state = "recording"; }
  stop() {
    if (this.state === "inactive") {
      const error = new Error("Recorder is inactive");
      error.name = "InvalidStateError";
      throw error;
    }
    this.state = "inactive";
    this.stopCalled = (this.stopCalled || 0) + 1;
  }
}
FakeMediaRecorder.instances = [];
global.MediaRecorder = FakeMediaRecorder;

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();

const saved = [];
const notices = [];
const recordSavedEvents = [];

// Результат save() настраивается из тестов: persistent:true / persistent:false.
let saveResult = { ok: true };
MR.recordings = {
  save(entry) {
    saved.push(entry);
    const result = Object.assign({ entry: entry }, saveResult || { ok: true });
    return Promise.resolve(result);
  },
  // Имя файла для скачивания — чистая функция (в приложении из services/recordings.js).
  fileName(entry) {
    return "multiradio-" + ((entry && entry.stationId) || "radio") + "-test.webm";
  },
};
MR.audio = {
  getCaptureStream() { return {}; },
};
store.on("notice", (notice) => notices.push(notice));
store.on("record:saved", (entry) => recordSavedEvents.push(entry));

// Заглушка тостов: warning с действием «Скачать» идёт через прямой вызов
// MR.toast.warning (шина notice не передаёт action).
const toastCalls = [];
MR.toast = {
  warning(message, options) {
    toastCalls.push({ level: "warning", message: message, options: options || {} });
  },
  success(message, options) {
    toastCalls.push({ level: "success", message: message, options: options || {} });
  },
};

// Минимальные document/URL для downloadBlob (механизм ui/timemachine.js).
const clickedLinks = [];
const createdObjectUrls = [];
const revokedObjectUrls = [];
// Клик-делегат команд (js/ui/commands.js) слушает document:
// запоминаем обработчик, чтобы тест мог «нажать» кнопку Пульта.
const documentClickHandlers = [];
global.document = {
  createElement(tag) {
    return {
      tag: tag,
      href: "",
      download: "",
      click() { clickedLinks.push(this); },
    };
  },
  body: {
    appendChild() {},
    removeChild() {},
  },
  addEventListener(type, handler) {
    if (type === "click") documentClickHandlers.push(handler);
  },
  removeEventListener() {},
};
// делегат проверяет event.target instanceof Element — нужен класс.
global.Element = class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.dataset = {};
    this.disabled = false;
    this.type = "button";
  }
  closest(selector) {
    return selector === "[data-command]" && this.dataset.command ? this : null;
  }
};
try {
  let urlSeq = 0;
  global.URL.createObjectURL = function (blob) {
    createdObjectUrls.push(blob);
    urlSeq += 1;
    return "blob:test/" + urlSeq;
  };
  global.URL.revokeObjectURL = function (url) { revokedObjectUrls.push(url); };
} catch (error) {
  /* очень старый Node — проверка object URL будет пропущена */
}

require(path.join(root, "js/services/recorder.js"));
const recorder = MR.recorder;

/* --------------------------------------------------------------------------
   B20: запись из «Пульта» — общий сценарий для шины команд.
   js/ui/commands.js (клик-делегат) и js/ui/recorder.js (владелец record:toggle)
   грузятся с DOM-стабами: кнопка Пульта #pult-record живёт в отдельном
   представлении, старого #record-btn в разметке может не быть.
   -------------------------------------------------------------------------- */

// DOM-стаб «Пульта»: только элементы, которые спрашивает ui/recorder.js
// и тест. MR.dom.$ перекрываем ДО загрузки модуля (он захватит MR.dom).
function makeStubButton(id) {
  const node = new global.Element("button");
  node.id = id;
  node.dataset.command = "record:toggle";
  node.classList = {
    classes: new Set(),
    toggle(name, force) {
      const on = force === undefined ? !this.classes.has(name) : Boolean(force);
      if (on) this.classes.add(name); else this.classes.delete(name);
    },
  };
  node.setAttribute = function (name, value) { node[name] = String(value); };
  node.hidden = false;
  node.title = "";
  node.textContent = "";
  return node;
}

const pultRecordButton = makeStubButton("pult-record");
const pultRecIndicator = { hidden: true, textContent: "" };
const domStubs = {
  "#pult-record": pultRecordButton,
  "#pult-rec": pultRecIndicator,
};
MR.dom = Object.assign({}, MR.dom, {
  $: (selector) => domStubs[selector] || null,
});

// «Пульт» активен — как MR.pultUI.isActive() в браузере.
MR.pultUI = {
  isActive: () => true,
  isOverlayOpen: () => false,
};

require(path.join(root, "js/ui/commands.js"));
require(path.join(root, "js/ui/recorder.js"));
const recorderUI = MR.recorderUI;
const commands = MR.commands;

commands.init();
// main.js в тесте не грузится: инициализируем UI записи вручную, как boot().
recorderUI.init();

/** Синтетический клик по кнопке Пульта через делегат команд. */
function clickPultRecord() {
  documentClickHandlers.forEach((handler) => {
    handler({
      target: pultRecordButton,
      preventDefault() {},
    });
  });
}

function resetRecordingUIState() {
  pultRecordButton.classList.classes.clear();
  pultRecordButton["aria-pressed"] = "false";
  pultRecIndicator.hidden = true;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  }
}

/** Начинает запись и накапливает один чанк; stop-событие эмитит сам тест. */
async function recordOnce(chunkSize) {
  FakeMediaRecorder.instances = [];
  store.resetAll();
  store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });

  assert.strictEqual(recorder.start(), true);
  const media = FakeMediaRecorder.instances[0];
  media.emit("dataavailable", { data: new Blob([new Uint8Array(chunkSize)]) });
  await sleep(10);
  return media;
}

(async () => {
  console.log("\nRecorder");

  await test("повторный stop до события stop не теряет запись и не бросает", async () => {
    saved.length = 0;
    notices.length = 0;
    recordSavedEvents.length = 0;
    toastCalls.length = 0;
    saveResult = { ok: true };

    await recordOnce(10);

    const media = FakeMediaRecorder.instances[0];
    assert.strictEqual(recorder.stop(), true);
    assert.strictEqual(recorder.stop(), true, "повторный stop безопасен");
    assert.strictEqual(recorder.isRecording(), true, "ждём событие stop");

    media.emit("dataavailable", { data: new Blob([new Uint8Array(15)]) });
    media.emit("stop");
    await sleep(5);

    assert.strictEqual(saved.length, 1, "запись сохранена один раз");
    assert.strictEqual(saved[0].blob.size, 25, "сохранены оба чанка");
    assert.ok(saved[0].durationMs >= 5, "длительность не обнулена: " + saved[0].durationMs);
    assert.strictEqual(saved[0].stationId, "fip");
    assert.ok(notices.some((notice) => /Запись сохранена/.test(notice.message)));
    assert.strictEqual(recorder.isRecording(), false);
  });

  await test("dispose снимает обработчики и не сохраняет запись после себя", async () => {
    saved.length = 0;
    notices.length = 0;
    recordSavedEvents.length = 0;
    toastCalls.length = 0;
    saveResult = { ok: true };
    FakeMediaRecorder.instances = [];
    store.resetAll();
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });

    assert.strictEqual(recorder.start(), true);
    const media = FakeMediaRecorder.instances[0];
    media.emit("dataavailable", { data: { size: 10 } });
    await sleep(5);

    recorder.dispose();
    assert.strictEqual(media.state, "inactive", "запись остановлена");
    media.emit("dataavailable", { data: { size: 99 } });
    media.emit("stop");
    await sleep(5);

    assert.strictEqual(saved.length, 0, "после dispose ничего не сохраняется");
    assert.ok(!notices.some((notice) => /Запись сохранена/.test(notice.message)));
    assert.strictEqual(recorder.isRecording(), false);
  });

  await test("D9: persistent:false — warning «до перезагрузки» и «Скачать» качает blob", async () => {
    saved.length = 0;
    notices.length = 0;
    recordSavedEvents.length = 0;
    toastCalls.length = 0;
    clickedLinks.length = 0;
    createdObjectUrls.length = 0;
    revokedObjectUrls.length = 0;
    saveResult = { ok: true, persistent: false };

    const media = await recordOnce(12);
    media.emit("stop");
    await sleep(10);

    // В архиве (памяти) одна карточка, и вкладка узнаёт о ней.
    assert.strictEqual(saved.length, 1, "запись сохранена один раз");
    assert.strictEqual(recordSavedEvents.length, 1, "record:saved пришёл один раз");

    // Вместо прежнего success — warning-тост с действием «Скачать».
    const warning = toastCalls.find((call) => call.level === "warning" &&
      /до перезагрузки/.test(call.message));
    assert.ok(warning, "warning-тост «Запись сохранена до перезагрузки» показан");
    assert.ok(warning.options.action, "у тоста есть действие");
    assert.strictEqual(warning.options.action.label, "Скачать", "подпись действия — «Скачать»");
    assert.strictEqual(typeof warning.options.action.onClick, "function");
    assert.ok(!notices.some((notice) => notice.level === "success" && /архив/.test(notice.message)),
      "прежний success-тост при persistent:false не показывается");

    // Клик по действию скачивает текущий blob стандартным механизмом.
    warning.options.action.onClick();
    assert.strictEqual(clickedLinks.length, 1, "скачивание через <a download> выполнено");
    const link = clickedLinks[0];
    assert.strictEqual(link.download, MR.recordings.fileName(saved[0]),
      "имя файла из MR.recordings.fileName");
    assert.strictEqual(createdObjectUrls.length, 1, "blob превращён в object URL");
    assert.strictEqual(createdObjectUrls[0].size, 12, "скачивается именно записанный blob");

    await sleep(1100);
    assert.ok(revokedObjectUrls.indexOf(link.href) !== -1, "object URL освобождён");
  });

  await test("D9: persistent:true — прежний тост «Запись сохранена в архив»", async () => {
    saved.length = 0;
    notices.length = 0;
    recordSavedEvents.length = 0;
    toastCalls.length = 0;
    clickedLinks.length = 0;
    saveResult = { ok: true, persistent: true };

    const media = await recordOnce(8);
    media.emit("stop");
    await sleep(10);

    assert.strictEqual(saved.length, 1, "запись сохранена один раз");
    const okNotice = notices.find((notice) => notice.level === "success" &&
      notice.message === "Запись сохранена в архив");
    assert.ok(okNotice, "прежний success-тост сохранён");
    assert.strictEqual(toastCalls.length, 0, "прямой warning-тост не вызывается");
    assert.strictEqual(recordSavedEvents.length, 1, "record:saved пришёл один раз");
    assert.strictEqual(clickedLinks.length, 0, "автоматическое скачивание не запускается");
  });

  await test("D10: isBusy — во время записи и висящего сохранения true, после сохранения false", async () => {
    saved.length = 0;
    notices.length = 0;
    recordSavedEvents.length = 0;
    toastCalls.length = 0;
    saveResult = { ok: true, persistent: true };

    // Отложенный save: промис разрешаем вручную — окно «асинхронного сохранения».
    let release = null;
    const realSave = MR.recordings.save;
    MR.recordings.save = function (entry) {
      saved.push(entry);
      return new Promise(function (resolve) { release = resolve; });
    };

    try {
      const media = await recordOnce(6);
      assert.strictEqual(recorder.isRecording(), true, "запись идёт");
      assert.strictEqual(recorder.isBusy(), true, "запись идёт — сервис занят");

      media.emit("stop");
      await sleep(5);
      assert.strictEqual(recorder.isRecording(), false, "запись остановлена");
      assert.strictEqual(recorder.isBusy(), true, "пока save висит — сервис занят (D10)");
      assert.strictEqual(recorder.stop(), false, "повторный stop при сохранении — безопасный no-op");

      release({ ok: true, persistent: true, entry: saved[0] });
      await sleep(5);
      assert.strictEqual(recorder.isBusy(), false, "сохранение завершено — сервис свободен");
      assert.strictEqual(saved.length, 1, "сохранение выполнено один раз");
      assert.strictEqual(recordSavedEvents.length, 1, "record:saved пришёл");
    } finally {
      MR.recordings.save = realSave;
    }
  });

  await test("B20: клик #pult-record в «Пульте» запускает запись без ошибки", async () => {
    saved.length = 0;
    notices.length = 0;
    recordSavedEvents.length = 0;
    toastCalls.length = 0;
    saveResult = { ok: true, persistent: true };
    FakeMediaRecorder.instances = [];
    resetRecordingUIState();

    // Команда зарегистрирована, даже если старого #record-btn в DOM нет:
    // assert фиксирует регрессию, когда init() выходил раньше регистрации.
    assert.strictEqual(commands.has("record:toggle"), true,
      "команда record:toggle зарегистрирована без кнопки «Карточек»");

    store.resetAll();
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });

    // Клик по кнопке Пульта — как из реального представления (layout=console).
    clickPultRecord();
    assert.strictEqual(recorder.isRecording(), true,
      "запись началась по клику #pult-record");
    assert.ok(notices.some((notice) => notice.level === "success" &&
      /Запись эфира началась/.test(notice.message)),
      "пришёл тост об успешном старте");
    assert.ok(!notices.some((notice) => notice.level === "error"),
      "ошибок записи нет при валидном стабе getCaptureStream");

    const media = FakeMediaRecorder.instances[0];
    assert.ok(media, "MediaRecorder создан");
    media.emit("dataavailable", { data: new Blob([new Uint8Array(4)]) });

    // Повторный клик — стоп: toggle работает из Пульта в обе стороны.
    clickPultRecord();
    media.emit("stop");
    await sleep(10);
    assert.strictEqual(recorder.isRecording(), false, "повторный клик остановил запись");
    assert.strictEqual(saved.length, 1, "запись сохранена в архив");
  });

  await test("B20: запись из Пульта без #record-btn — команда и событие record живут", async () => {
    saved.length = 0;
    notices.length = 0;
    recordSavedEvents.length = 0;
    toastCalls.length = 0;
    saveResult = { ok: true, persistent: true };
    FakeMediaRecorder.instances = [];
    resetRecordingUIState();

    // «Пульт» без старого плеера: MR.dom.$ не находит #record-btn/#record-chip
    // (их нет в стабах) — команда всё равно обязана работать.
    store.resetAll();
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });

    const recordEvents = [];
    const off = store.on("record", () => recordEvents.push(Date.now()));
    try {
      clickPultRecord();
      assert.strictEqual(recorder.isRecording(), true, "запись идёт");
      assert.ok(recordEvents.length >= 1, "событие «record» пришло (для #pult-rec и #pult-record)");

      const media = FakeMediaRecorder.instances[0];
      media.emit("stop");
      await sleep(10);
      assert.strictEqual(recorder.isRecording(), false);
    } finally {
      off();
    }
  });

  await test("B20: perfMode отказывает штатно (§10.1 п.4) и без кнопки «Карточек»", async () => {
    saved.length = 0;
    notices.length = 0;
    FakeMediaRecorder.instances = [];
    resetRecordingUIState();

    store.resetAll();
    store.setPerfMode(true);
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });

    clickPultRecord();
    assert.strictEqual(recorder.isRecording(), false, "в perfMode запись не начинается");
    assert.ok(notices.some((notice) => notice.level === "info" &&
      /производительном режиме запись отключена/.test(notice.message)),
      "штатный info-тост об отключённой записи");

    store.setPerfMode(false);
  });

  await test("№17: отказ записи в compat-режиме — тост с действием сброса", async () => {
    saved.length = 0;
    notices.length = 0;
    recordSavedEvents.length = 0;
    toastCalls.length = 0;
    FakeMediaRecorder.instances = [];
    resetRecordingUIState();

    store.resetAll();
    store.setCompatMode(true);
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    const realGetCaptureStream = MR.audio.getCaptureStream;
    MR.audio.getCaptureStream = () => null;

    try {
      assert.strictEqual(recorder.start(), false, "запись не начинается без захвата");
      assert.strictEqual(recorder.isRecording(), false);

      const warning = toastCalls.find((call) => call.level === "warning" &&
        /Запись недоступна/.test(call.message));
      assert.ok(warning, "показан warning-тост о невозможности записи");
      assert.ok(warning.options.action, "у тоста есть действие");
      assert.strictEqual(warning.options.action.label, "Выключить совместимый режим");
      assert.strictEqual(typeof warning.options.action.onClick, "function");
      assert.ok(!notices.some((notice) => notice.level === "error" &&
        /Запись недоступна/.test(notice.message)),
        "дубль через шину notice не отправляется");
    } finally {
      MR.audio.getCaptureStream = realGetCaptureStream;
    }
  });

  await test("№17: клик по действию сбрасывает compat и повторяет запись", async () => {
    saved.length = 0;
    notices.length = 0;
    recordSavedEvents.length = 0;
    toastCalls.length = 0;
    FakeMediaRecorder.instances = [];
    resetRecordingUIState();
    saveResult = { ok: true, persistent: true };

    store.resetAll();
    store.setCompatMode(true);
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });

    const realGetCaptureStream = MR.audio.getCaptureStream;
    MR.audio.getCaptureStream = () => null;
    let action = null;
    try {
      recorder.start();
      const warning = toastCalls.find((call) => call.level === "warning" &&
        /Запись недоступна/.test(call.message));
      assert.ok(warning, "тост с действием показан");
      action = warning.options.action;
    } finally {
      MR.audio.getCaptureStream = realGetCaptureStream;
    }

    // Клик по кнопке тоста: сброс compat тем же вызовом, что и B21 в EQ.
    const compatCalls = [];
    const realSetCompatMode = store.setCompatMode;
    store.setCompatMode = function (enabled) {
      compatCalls.push(Boolean(enabled));
      return realSetCompatMode.call(store, enabled);
    };
    try {
      action.onClick();
      assert.deepStrictEqual(compatCalls, [false],
        "store.setCompatMode(false) вызван ровно один раз");
      assert.strictEqual(store.state.ui.compatMode, false, "compat-режим сброшен");
      assert.strictEqual(recorder.isRecording(), false,
        "запись не начинается мгновенно: эфир перезапускается (connecting)");
    } finally {
      store.setCompatMode = realSetCompatMode;
    }

    // Эфир вернулся (playStation после пересборки графа) — запись стартует сама.
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    assert.strictEqual(recorder.isRecording(), true, "запись началась по возврату эфира");
    assert.ok(notices.some((notice) => notice.level === "success" &&
      /Запись эфира началась/.test(notice.message)),
      "штатный тост об успешном старте записи");

    // Прибраться за тестом, чтобы запись не влияла на следующие.
    recorder.stop();
    const media = FakeMediaRecorder.instances[0];
    media.emit("stop");
    await sleep(10);
  });

  await test("№17: эфир вернулся, но захват всё ещё недоступен — штатный отказ", async () => {
    saved.length = 0;
    notices.length = 0;
    recordSavedEvents.length = 0;
    toastCalls.length = 0;
    FakeMediaRecorder.instances = [];
    resetRecordingUIState();

    store.resetAll();
    store.setCompatMode(true);
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });

    const realGetCaptureStream = MR.audio.getCaptureStream;
    MR.audio.getCaptureStream = () => null;
    try {
      recorder.start();
      const action = toastCalls.find((call) => call.level === "warning" &&
        /Запись недоступна/.test(call.message)).options.action;
      action.onClick();
      assert.strictEqual(store.state.ui.compatMode, false, "сброс выполнен");

      // Поток снова упал в compat (CORS) — audio.js включил бы режим сам.
      store.setCompatMode(true);

      // Эфир снова играет (в compat) — повтор идёт штатным путём start().
      store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
      assert.strictEqual(recorder.isRecording(), false, "запись не началась");
      const warnings = toastCalls.filter((call) => call.level === "warning" &&
        /Запись недоступна/.test(call.message));
      assert.strictEqual(warnings.length, 2, "штатный отказ — тот же тост с действием");
      assert.ok(warnings[1].options.action, "у повтора отказа есть действие");

      // Дальше автоповторов нет: новые playback-события не плодят тосты.
      store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
      assert.strictEqual(
        toastCalls.filter((call) => /Запись недоступна/.test(call.message)).length, 2,
        "повтор только по клику пользователя, без цикла");
    } finally {
      MR.audio.getCaptureStream = realGetCaptureStream;
      store.setCompatMode(false);
    }
  });

  await test("№17: dispose снимает отложенный повтор записи", async () => {
    saved.length = 0;
    notices.length = 0;
    recordSavedEvents.length = 0;
    toastCalls.length = 0;
    FakeMediaRecorder.instances = [];
    resetRecordingUIState();

    store.resetAll();
    store.setCompatMode(true);
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });

    const realGetCaptureStream = MR.audio.getCaptureStream;
    MR.audio.getCaptureStream = () => null;
    try {
      recorder.start();
      const action = toastCalls.find((call) => call.level === "warning" &&
        /Запись недоступна/.test(call.message)).options.action;
      action.onClick();
      assert.strictEqual(store.state.ui.compatMode, false);

      recorder.dispose();
      // После dispose отложенный повтор не должен сработать.
      store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
      assert.strictEqual(recorder.isRecording(), false, "повтор не стартует запись");
      assert.ok(!notices.some((notice) => /Запись эфира началась/.test(notice.message)),
        "тост старта не приходит после dispose");
    } finally {
      MR.audio.getCaptureStream = realGetCaptureStream;
      store.setCompatMode(false);
    }
  });

  // №17: снимаем возможный висящий таймер повтора, чтобы процесс не ждал его.
  recorder.dispose();

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
