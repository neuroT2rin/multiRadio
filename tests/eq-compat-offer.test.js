/**
 * tests/eq-compat-offer.test.js — №18: тост о доступном эквалайзере (без браузера).
 * Запуск: node tests/eq-compat-offer.test.js
 *
 * Проверяется: в режиме совместимости при включении станции, для которой
 * эквалайзер потенциально доступен (compat не был включён авто-фолбэком
 * по CORS именно для этой станции), появляется info-тост
 * «Для этой станции доступен эквалайзер» с кнопкой «Включить поддержку».
 * Кнопка сбрасывает compat тем же путём, что и B21 (store.setCompatMode(false)),
 * после чего services/audio.js пересобирает граф Web Audio и перезапускает
 * играющую станцию (applyCompatMode(false, {restart:true}) → playStation).
 *
 * Дополнительно: один тост на станцию (повторные playing не спамят),
 * смена станции даёт новый тост, авто-CORS-фолбэк предложения не даёт,
 * в perfMode тоста нет.
 *
 * Путь: настоящие store и services/audio.js (FakeAudio + FakeContext),
 * ui/equalizer.js на FakeNode-DOM, MR.toast перехватывает action.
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

/* --- Окружение браузера --- */
const windowListeners = {};

global.window = global;
global.localStorage = createStorage();
global.addEventListener = function (type, handler) {
  (windowListeners[type] = windowListeners[type] || []).push(handler);
};
global.removeEventListener = function (type, handler) {
  const list = windowListeners[type] || [];
  const index = list.indexOf(handler);
  if (index !== -1) list.splice(index, 1);
};
Object.defineProperty(global, "navigator", {
  value: { onLine: true },
  configurable: true,
  writable: true,
});

/* --- Заглушка <audio> (как tests/audio.test.js) --- */
class FakeAudio {
  constructor() {
    this.handlers = {};
    this._src = "";
    this.currentSrc = "";
    this.volume = 1;
    this.preload = "";
    this.error = null;
    this.playCount = 0;
    this.crossOrigin = null;
    FakeAudio.instances.push(this);
  }

  addEventListener(type, handler) {
    (this.handlers[type] = this.handlers[type] || []).push(handler);
  }

  emit(type) {
    (this.handlers[type] || []).slice().forEach((handler) => handler({ type: type }));
  }

  play() {
    this.playCount += 1;
    return Promise.resolve();
  }
  pause() { this.pauseCount = (this.pauseCount || 0) + 1; }
  load() {}

  removeAttribute(name) {
    if (name === "src") {
      this._src = "";
      this.currentSrc = "";
    }
  }

  get src() { return this._src; }
  set src(value) {
    this._src = value;
    this.currentSrc = value;
  }
}
FakeAudio.instances = [];

global.Audio = FakeAudio;

/* --- Фейковый AudioContext: граф собирается без ошибок --- */
let audioContexts = 0;

function createFakeAudioContext() {
  audioContexts += 1;
  return {
    sampleRate: 44100,
    currentTime: 0,
    state: "running",
    destination: {},
    close: () => Promise.resolve(),
    resume: () => Promise.resolve(),
    createGain: () => ({
      gain: { value: 1, setTargetAtTime() {} },
      connect() {},
      disconnect() {},
    }),
    createMediaElementSource: () => ({
      connect() {},
      disconnect() {},
    }),
    createAnalyser: () => ({
      fftSize: 2048,
      frequencyBinCount: 1024,
      smoothingTimeConstant: 0.82,
      connect() {},
      disconnect() {},
    }),
    createBiquadFilter: () => ({
      type: "",
      frequency: { value: 0 },
      Q: { value: 0 },
      gain: { value: 0, setTargetAtTime() {} },
      connect() {},
      disconnect() {},
    }),
  };
}

global.AudioContext = function FakeAudioContextCtor() {
  return createFakeAudioContext();
};

/* --- FakeNode DOM (как tests/eq-compat-reset.test.js) --- */
class FakeNode {
  constructor(tag) {
    this.tagName = String(tag || "").toUpperCase();
    this.id = "";
    this.className = "";
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.style = { setProperty() {} };
    this.classList = { add() {}, remove() {}, toggle() {} };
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

  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }

  removeEventListener(type, handler) {
    const list = this.listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "id") this.id = String(value);
    if (name === "class") this.className = String(value);
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null;
  }
}

function fakeEl(tag, props) {
  const node = new FakeNode(tag);
  const options = props || {};
  Object.keys(options).forEach(function (key) {
    const value = options[key];
    if (value === undefined || value === null || value === false) return;
    if (key === "class" || key === "className") {
      node.className = value;
    } else if (key === "text") {
      node.textContent = value;
    } else if (key === "dataset") {
      Object.assign(node.dataset, value);
    } else if (key === "attrs") {
      Object.keys(value).forEach(function (attr) {
        node.setAttribute(attr, String(value[attr]));
      });
    } else if (key.slice(0, 2) === "on" && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key in node) {
      node[key] = value;
    } else {
      node.setAttribute(key, String(value));
    }
  });
  for (let i = 2; i < arguments.length; i += 1) {
    const child = arguments[i];
    if (child === undefined || child === null || child === false) continue;
    if (child instanceof FakeNode) node.appendChild(child);
    else node.appendChild(document.createTextNode(String(child)));
  }
  return node;
}

const document = {
  createElement: (tag) => new FakeNode(tag),
  createTextNode: (text) => {
    const node = new FakeNode("#text");
    node.textContent = String(text);
    return node;
  },
};
global.document = document;

/* --- Загрузка приложения --- */
const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/services/analyser.js",
  "js/services/audio.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();
store.resetAll();
MR.audio.init();

/* --- DOM equalizer.js --- */
const nodes = {
  "#eq-presets": new FakeNode("div"),
  "#eq-controls": new FakeNode("div"),
  "#eq-hint": new FakeNode("p"),
  "#eq-save-row": new FakeNode("div"),
  "#eq-preset-name": new FakeNode("input"),
  "#eq-preset-error": new FakeNode("p"),
  "#eq-save-preset": new FakeNode("button"),
  "#eq-preamp": new FakeNode("input"),
  "#eq-preamp-value": new FakeNode("output"),
  "#eq-compat-reset": new FakeNode("button"),
  "#pult-eq-compat-reset": new FakeNode("button"),
};

MR.dom = {
  $: (selector) => nodes[selector] || null,
  $$: () => [],
  el: fakeEl,
  setText() {},
  setHidden() {},
  toggleClass() {},
};

MR.commands = {
  handlers: {},
  register(name, handler) { this.handlers[name] = handler; },
  registerMany(map) {
    Object.keys(map).forEach((name) => { this.handlers[name] = map[name]; });
  },
  run(name, payload) {
    if (typeof this.handlers[name] !== "function") return false;
    this.handlers[name](payload || {});
    return true;
  },
};

/* --- Перехват тостов: сохраняем action, чтобы «нажать» кнопку --- */
let toasts = [];
MR.toast = {
  info: (message, options) => { toasts.push(Object.assign({ type: "info", message: message }, options || {})); },
  success: () => {},
  error: () => {},
  warning: () => {},
};

require(path.join(root, "js/ui/equalizer.js"));
MR.eqUI.init();

/* --- Помощники --- */
let passed = 0;
const failures = [];

/** Action «Включить поддержку» из тоста №18 (для проверки кнопки). */
let offerAction = null;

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

function lastAudio() {
  return FakeAudio.instances[FakeAudio.instances.length - 1];
}

/** Суммарное число play() по всем созданным элементам (compat пересоздаёт <audio>). */
function totalPlayCount() {
  return FakeAudio.instances.reduce((sum, audio) => sum + (audio.playCount || 0), 0);
}

function addStation(name, url) {
  const result = store.addStation({
    name: name,
    genre: "Test",
    emoji: "📻",
    sources: [{ url: url, bitrate: 128 }],
  });
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  return result.station;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* Ускоряем отложенные таймеры audio.js, чтобы тест не ждал секунды. */
function fastAudioTimers() {
  MR.config.audio.connectTimeoutMs = 400;
  MR.config.audio.retryDelayMs = 40;
  MR.config.audio.livenessGraceMs = 40;
  MR.config.audio.stallTimeoutMs = 400;
}

async function runTests() {
  console.log("\nEQ compat offer (№18)");
  fastAudioTimers();

  await test("compat + playStation → info-тост с кнопкой «Включить поддержку»", async () => {
    toasts = [];
    store.setCompatMode(true);
    const station = addStation("Прямая", "https://example.com/direct.mp3");

    MR.audio.playStation(station.id);
    const audio = lastAudio();
    audio.emit("playing");
    await sleep(30);

    assert.strictEqual(store.state.playback.status, "playing");
    assert.strictEqual(toasts.length, 1, "ровно один тост");
    assert.strictEqual(toasts[0].type, "info");
    assert.ok(/доступен эквалайзер/i.test(toasts[0].message), "текст: " + toasts[0].message);
    assert.ok(toasts[0].action && toasts[0].action.label === "Включить поддержку",
      "кнопка действия есть");
    assert.strictEqual(typeof toasts[0].action.onClick, "function");
    offerAction = toasts[0].action.onClick;
  });

  await test("кнопка «Включить поддержку» сбрасывает compat и перезапускает станцию", async () => {
    toasts = [];
    const station = store.findStation(store.state.playback.stationId);
    assert.ok(station, "станция ещё играет");

    // Берём action из тоста первого теста (там же подписка на playback).
    const offer = offerAction;
    assert.ok(offer, "action «Включить поддержку» из тоста №18 доступен");
    const onClick = offer;

    const playsBefore = totalPlayCount();
    const contextsBefore = audioContexts;

    // «Нажимаем» кнопку действия тоста №18.
    onClick();
    await sleep(40);

    assert.strictEqual(store.state.ui.compatMode, false, "compat выключен");
    assert.strictEqual(MR.audio.isCompat, false);
    assert.strictEqual(MR.audio.autoCompatStationId, null, "авто-фолбэк-маркер сброшен");
    assert.ok(audioContexts > contextsBefore, "граф Web Audio пересобран (новый AudioContext)");
    assert.strictEqual(MR.audio.isGraphReady, true, "граф готов");
    // Перезапуск станции: суммарный play() вырос и URL тот же.
    assert.ok(totalPlayCount() > playsBefore, "playStation вызван повторно");
    assert.strictEqual(store.state.playback.stationId, station.id);
    assert.strictEqual(store.state.playback.url, station.sources[0].url);
    // Тост-подтверждение после сброса.
    assert.ok(toasts.some((t) => /Совместимый режим выключен/.test(t.message)),
      "есть тост о выключении compat");

    // После сброса повторные playing не дают нового предложения.
    lastAudio().emit("playing");
    await sleep(20);
    const offers = toasts.filter((t) => /доступен эквалайзер/i.test(t.message));
    assert.strictEqual(offers.length, 0, "после выхода из compat предложения нет");
  });

  await test("один тост на станцию: повторные playing не спамят, новая станция — снова тост", async () => {
    // Возвращаем compat вручную (как пользователь включил настройку).
    toasts = [];
    store.setCompatMode(true);
    await sleep(20);
    const first = addStation("Первая", "https://example.com/first.mp3");

    MR.audio.playStation(first.id);
    lastAudio().emit("playing");
    await sleep(20);
    assert.strictEqual(toasts.filter((t) => /доступен эквалайзер/i.test(t.message)).length, 1);

    // Транзиентный buffering → playing той же станции — без нового тоста.
    lastAudio().emit("waiting");
    lastAudio().emit("playing");
    await sleep(20);
    assert.strictEqual(toasts.filter((t) => /доступен эквалайзер/i.test(t.message)).length, 1,
      "повторный playing той же станции не даёт второй тост");

    // Другая станция — снова предложение.
    const second = addStation("Вторая", "https://example.com/second.mp3");
    MR.audio.playStation(second.id);
    lastAudio().emit("playing");
    await sleep(20);
    assert.strictEqual(toasts.filter((t) => /доступен эквалайзер/i.test(t.message)).length, 2,
      "новая станция получает свой тост");
  });

  await test("авто-CORS-фолбэк станции не даёт предложения (нечестно перезапускать)", async () => {
    toasts = [];
    store.setCompatMode(false);
    await sleep(20);

    // Станция с двумя источниками: оба падают по error, Web Audio включён,
    // tryNext включает compat автоматически (CORS-путь).
    const station = addStation("Корс", "https://example.com/cors-a.mp3");
    const result = store.updateStation(station.id, {
      name: "Корс",
      sources: [
        { url: "https://example.com/cors-a.mp3", bitrate: 128 },
        { url: "https://example.com/cors-b.mp3", bitrate: 96 },
      ],
    });
    assert.strictEqual(result.ok, true, JSON.stringify(result.errors));

    MR.audio.playStation(station.id);
    let audio = lastAudio();
    // Оба источника падают: error → tryNext → резерв → error → compat.
    audio.emit("error");
    await sleep(80); // retryDelayMs 40 → второй источник
    audio = lastAudio();
    audio.emit("error");
    await sleep(80); // 250 мс compat-перезапуск — сжат таймерами? нет: 250 реальный

    assert.strictEqual(store.state.ui.compatMode, true, "compat включён автоматически");
    assert.strictEqual(MR.audio.autoCompatStationId, station.id, "маркер авто-фолбэка");

    // Перезапуск в compat: станция звучит — предложения быть не должно.
    audio = lastAudio();
    audio.emit("playing");
    await sleep(20);
    assert.strictEqual(
      toasts.filter((t) => /доступен эквалайзер/i.test(t.message)).length, 0,
      "для станции с авто-CORS-фолбэком тоста нет");
  });

  await test("perfMode скрывает EQ — предложения нет", async () => {
    toasts = [];
    store.setPerfMode(true);
    const station = addStation("Перф", "https://example.com/perf.mp3");

    MR.audio.playStation(station.id);
    lastAudio().emit("playing");
    await sleep(20);

    assert.strictEqual(
      toasts.filter((t) => /доступен эквалайзер/i.test(t.message)).length, 0,
      "в perfMode тоста нет");
    store.setPerfMode(false);
  });

  await test("вне compat-режима предложения нет", async () => {
    toasts = [];
    store.setCompatMode(false);
    await sleep(20);
    const station = addStation("Обычная", "https://example.com/plain.mp3");

    MR.audio.playStation(station.id);
    lastAudio().emit("playing");
    await sleep(20);

    assert.strictEqual(
      toasts.filter((t) => /доступен эквалайзер/i.test(t.message)).length, 0);
  });

  await test("dispose снимает подписку на playback", async () => {
    toasts = [];
    store.setCompatMode(true);
    await sleep(20);
    const station = addStation("После", "https://example.com/after.mp3");

    MR.eqUI.dispose();
    MR.audio.playStation(station.id);
    lastAudio().emit("playing");
    await sleep(20);

    assert.strictEqual(
      toasts.filter((t) => /доступен эквалайзер/i.test(t.message)).length, 0,
      "после dispose слушатель не работает");
  });
}

runTests().then(function () {
  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
});
