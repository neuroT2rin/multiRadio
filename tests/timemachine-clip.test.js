/**
 * tests/timemachine-clip.test.js — выбор фрагмента из отмотки (F3) без браузера.
 * Запуск: node tests/timemachine-clip.test.js
 *
 * Проверяется тонкий слой ui/timemachine.js поверх services/timemachine.js:
 *  - включение режима «✂ Фрагмент» задаёт границы, клампленные в доступное
 *    окно (availableSeconds), с минимальной длиной 1 с;
 *  - длительность и подпись «Фрагмент: −1:20 … −0:45 (35 с)» считаются
 *    от отступов начала/конца от живого края;
 *  - если начало уже вытеснено буфером (окно сузилось), экспорт отказывает
 *    warning-тостом «доступно с −N с» и НЕ скачивает другой кусок;
 *  - «⤓ WAV» в режиме фрагмента вызывает exportClip(secondsBack, durationSeconds)
 *    с правильными аргументами и не меняет позицию прослушивания
 *    (playFrom/seek/returnLive не вызываются);
 *  - повторный клик «✂» и Esc сбрасывают режим.
 *  - BUG[8]: класс-модификатор .is-buffer-live на виджете .mini-visualizer
 *    ставится только при isBufferPlaying() (LIVE видна вне фокус-режима №26),
 *    клик по LIVE (returnLive) и выключенный буфер его снимают.
 */
"use strict";

const path = require("path");
const assert = require("assert");

global.window = global;

const root = path.join(__dirname, "..");
require(path.join(root, "js/core/utils.js"));
require(path.join(root, "js/config/app.js"));

const MR = global.MR;

/* --- Заглушки окружения: store, audio, timemachine-сервис, DOM --- */

const storeListeners = {};
const storeUi = {
  perfMode: false,
  bufferEnabled: true,
  bufferMinutes: 3,
  compatMode: false,
};
const storePlayback = {
  isPlaying: true,
  stationId: "test-station",
  status: "playing",
};

MR.store = {
  state: {
    ui: storeUi,
    playback: storePlayback,
    volume: 1,
    muted: false,
  },
  on: function (event, fn) {
    (storeListeners[event] = storeListeners[event] || []).push(fn);
    return function off() {
      const list = storeListeners[event] || [];
      const index = list.indexOf(fn);
      if (index !== -1) list.splice(index, 1);
    };
  },
  emit: function () {},
};

MR.audio = {
  createPCMTap: function () { return null; },
  getBufferBus: function () { return null; },
  setBufferSilent: function () {},
  getFadeFactor: function () { return 1; },
};

/* Заглушка сервисного слоя: только то, что читает ui/timemachine.js. */
let availableSeconds = 0;
let bufferPlaying = false;
const tmCalls = {
  playFrom: 0,
  seek: 0,
  returnLive: 0,
  exportClip: 0,
};
let lastExportArgs = null;
let exportResult = null;

MR.timemachine = {
  isEnabled: function () { return !storeUi.perfMode && storeUi.bufferEnabled !== false; },
  availableSeconds: function () { return availableSeconds; },
  isBuffered: function () { return false; },
  isBufferPlaying: function () { return bufferPlaying; },
  getRewind: function () { return 0; },
  maxSeconds: function () { return 180; },
  playFrom: function () { tmCalls.playFrom += 1; return true; },
  seek: function () { tmCalls.seek += 1; return true; },
  returnLive: function () { tmCalls.returnLive += 1; return true; },
  exportClip: function (secondsBack, durationSeconds) {
    tmCalls.exportClip += 1;
    lastExportArgs = { secondsBack: secondsBack, durationSeconds: durationSeconds };
    if (exportResult) return exportResult;
    return {
      ok: true,
      buffer: new ArrayBuffer(44),
      filename: "multiradio-clip-test.wav",
      seconds: 30,
      sampleRate: 16000,
      channels: 1,
    };
  },
};

/* --- Тосты и скачивание: шпионы --- */

const toastCalls = [];
MR.toast = {
  success: function (message) { toastCalls.push({ level: "success", message: message }); },
  error: function (message) { toastCalls.push({ level: "error", message: message }); },
  warning: function (message) { toastCalls.push({ level: "warning", message: message }); },
  info: function (message) { toastCalls.push({ level: "info", message: message }); },
};

const downloads = [];
const createdUrls = [];
global.document = {
  listeners: {},
  createElement: function (tag) {
    return {
      tag: tag,
      href: "",
      download: "",
      click: function () { downloads.push({ name: this.download, url: this.href }); },
    };
  },
  body: {
    appendChild: function () {},
    removeChild: function () {},
  },
  addEventListener: function (type, handler) {
    this.listeners[type] = (this.listeners[type] || []).concat(handler);
  },
  removeEventListener: function (type, handler) {
    const list = this.listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  },
};
global.URL.createObjectURL = function () {
  createdUrls.push(true);
  return "blob:test/" + createdUrls.length;
};
global.URL.revokeObjectURL = function () {};

function dispatchDocumentKeydown(event) {
  const doc = global.document;
  const list = (doc.listeners && doc.listeners.keydown) || [];
  list.slice().forEach(function (handler) { handler(event); });
}

/* --- Фейковые DOM-узлы шкалы и ручек --- */

class FakeElement {
  constructor(tag) {
    this.tagName = String(tag || "span").toUpperCase();
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.title = "";
    this.value = "1";
    this.max = "1";
    this.min = "0";
    this.rect = { left: 100, width: 200, top: 0, height: 14 };
  }

  get textContent() { return this._text; }
  set textContent(value) { this._text = value === undefined || value === null ? "" : String(value); }

  get classList() {
    const self = this;
    if (!self._classes) self._classes = new Set();
    return {
      add: function (name) { self._classes.add(name); },
      remove: function (name) { self._classes.delete(name); },
      toggle: function (name, force) {
        const next = force === undefined ? !self._classes.has(name) : Boolean(force);
        if (next) self._classes.add(name); else self._classes.delete(name);
        return next;
      },
      contains: function (name) { return self._classes.has(name); },
    };
  }

  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }

  removeEventListener(type, handler) {
    const list = this.listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  }

  dispatch(type, event) {
    const full = Object.assign({
      type: type,
      target: this,
      pointerId: 1,
      button: 0,
      pointerType: "mouse",
      defaultPrevented: false,
      preventDefault: function () { this.defaultPrevented = true; },
    }, event || {});
    (this.listeners[type] || []).slice().forEach(function (handler) { handler(full); });
    return full;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === "id") this.id = String(value);
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null;
  }

  removeAttribute(name) { delete this.attributes[name]; }

  getBoundingClientRect() { return this.rect; }

  setPointerCapture() {}
}

const nodes = {
  widget: new FakeElement("div"),
  pultWidget: new FakeElement("div"),
  slider: new FakeElement("input"),
  pultSlider: new FakeElement("input"),
  live: new FakeElement("button"),
  pultLive: new FakeElement("button"),
  lag: new FakeElement("span"),
  pultLag: new FakeElement("span"),
  exportBtn: new FakeElement("button"),
  pultExportBtn: new FakeElement("button"),
  clipBtn: new FakeElement("button"),
  pultClipBtn: new FakeElement("button"),
  layer: new FakeElement("div"),
  pultLayer: new FakeElement("div"),
  range: new FakeElement("span"),
  pultRange: new FakeElement("span"),
  startHandle: new FakeElement("span"),
  pultStartHandle: new FakeElement("span"),
  endHandle: new FakeElement("span"),
  pultEndHandle: new FakeElement("span"),
  label: new FakeElement("p"),
  pultLabel: new FakeElement("p"),
};
const selectors = {
  ".mini-visualizer": nodes.widget,
  "#pult-wave-wrap": nodes.pultWidget,
  "#timemachine": nodes.slider,
  "#pult-timemachine": nodes.pultSlider,
  "#timemachine-live": nodes.live,
  "#pult-timemachine-live": nodes.pultLive,
  "#timemachine-lag": nodes.lag,
  "#pult-timemachine-lag": nodes.pultLag,
  "#timemachine-export": nodes.exportBtn,
  "#pult-timemachine-export": nodes.pultExportBtn,
  "#timemachine-clip": nodes.clipBtn,
  "#pult-timemachine-clip": nodes.pultClipBtn,
  "#timemachine-clip-layer": nodes.layer,
  "#pult-timemachine-clip-layer": nodes.pultLayer,
  "#timemachine-clip-range": nodes.range,
  "#pult-timemachine-clip-range": nodes.pultRange,
  "#timemachine-clip-start": nodes.startHandle,
  "#pult-timemachine-clip-start": nodes.pultStartHandle,
  "#timemachine-clip-end": nodes.endHandle,
  "#pult-timemachine-clip-end": nodes.pultEndHandle,
  "#timemachine-clip-label": nodes.label,
  "#pult-timemachine-clip-label": nodes.pultLabel,
};

MR.dom = {
  $: function (selector) { return selectors[selector] || null; },
  $$: function () { return []; },
  el: MR.utils.el,
  on: function (target, type, handler) {
    if (!target) return function () {};
    target.addEventListener(type, handler);
    return function off() { target.removeEventListener(type, handler); };
  },
};

const registeredCommands = {};
MR.commands = {
  register: function (name, handler) { registeredCommands[name] = handler; },
  registerMany: function () {},
  run: function (name) {
    if (registeredCommands[name]) registeredCommands[name]();
    return Boolean(registeredCommands[name]);
  },
};

require(path.join(root, "js/ui/timemachine.js"));

const ui = MR.timemachineUI;

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name: name, error: error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

function resetSpies() {
  toastCalls.length = 0;
  downloads.length = 0;
  createdUrls.length = 0;
  tmCalls.playFrom = 0;
  tmCalls.seek = 0;
  tmCalls.returnLive = 0;
  tmCalls.exportClip = 0;
  lastExportArgs = null;
  exportResult = null;
}

/** Эмит события стора, как делает сервис services/timemachine.js. */
function emitStore(event) {
  (storeListeners[event] || []).slice().forEach(function (fn) { fn(); });
}

/** Клавиша Esc как KeyboardEvent. */
function escEvent(target) {
  return {
    key: "Escape",
    target: target || { tagName: "BODY" },
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
}

console.log("\nТайм-машина: выбор фрагмента (F3)");

/* init регистрирует команду и слушателей, render рисует пустой буфер. */
ui.init();
assert.strictEqual(typeof registeredCommands["timemachine:export"], "function");
assert.strictEqual(typeof registeredCommands["timemachine:clip"], "function");

test("пустой буфер: кнопка «✂» скрыта, режим не включается", function () {
  availableSeconds = 0;
  ui.render();
  assert.strictEqual(nodes.clipBtn.hidden, true);
  assert.strictEqual(nodes.clipBtn.disabled, true);

  resetSpies();
  assert.strictEqual(ui.toggleClipMode(true), false, "режим не включился");
  assert.strictEqual(ui.isClipMode(), false);
  assert.ok(toastCalls.some(function (call) {
    return call.level === "warning" && /не из чего вырезать/.test(call.message);
  }));
});

test("включение режима: границы клампятся в доступное окно, минимум 1 с", function () {
  availableSeconds = 20;
  ui.render();
  assert.strictEqual(nodes.clipBtn.hidden, false);

  resetSpies();
  assert.strictEqual(ui.toggleClipMode(true), true);
  assert.strictEqual(ui.isClipMode(), true);

  // По умолчанию: последние 30 с, но окно всего 20 → начало клампится к 20.
  const bounds = ui.getClipBounds();
  assert.strictEqual(bounds.start, 20, "начало клампится к доступному окну");
  assert.strictEqual(bounds.end, 0);
  assert.strictEqual(bounds.duration, 20);
  assert.strictEqual(nodes.clipBtn.getAttribute("aria-pressed"), "true");
  assert.strictEqual(nodes.range.hidden, false, "подсветка диапазона видна");
  assert.strictEqual(nodes.startHandle.hidden, false, "ручка начала видна");
  assert.strictEqual(nodes.endHandle.hidden, false, "ручка конца видна");
  assert.strictEqual(nodes.label.hidden, false, "подпись видна");

  ui.toggleClipMode(false);
});

test("setClipBounds: клампинг и подпись длительности", function () {
  availableSeconds = 180;
  ui.render();
  resetSpies();

  ui.setClipBounds(80, 45);
  const bounds = ui.getClipBounds();
  assert.strictEqual(bounds.start, 80);
  assert.strictEqual(bounds.end, 45);
  assert.strictEqual(bounds.duration, 35);

  // Подпись: «Фрагмент: −1:20 … −0:45 (35 с)» — границы всегда m:ss.
  assert.ok(/Фрагмент:\s*−1:20\s*…\s*−0:45\s*\(35 с\)/.test(nodes.label.textContent),
    "подпись диапазона: " + nodes.label.textContent);

  // Начало за окном — клампится в него.
  ui.setClipBounds(500, 100);
  assert.strictEqual(ui.getClipBounds().start, 180, "начало клампится к окну");

  // Конец дальше начала — подтягивается под минимальную длину.
  ui.setClipBounds(10, 40);
  const flipped = ui.getClipBounds();
  assert.strictEqual(flipped.start, 10);
  assert.strictEqual(flipped.end, 9, "конец не дальше начала");
  assert.strictEqual(flipped.duration, 1, "минимальная длина — 1 с");

  // Одинаковые границы — тоже минимум 1 с.
  ui.setClipBounds(10, 10);
  assert.strictEqual(ui.getClipBounds().duration, 1, "нулевая длина запрещена");

  ui.toggleClipMode(false);
});

test("вытесненное начало → отказ с тостом, скачивания нет", function () {
  availableSeconds = 180;
  ui.render();
  resetSpies();

  ui.setClipBounds(120, 60);
  // Окно резко сузилось: начало (−120 с) уже вытеснено, доступно с −40 с.
  availableSeconds = 40;

  assert.strictEqual(ui.clipStartDisplaced(), true, "начало за пределами окна");

  // render() по событию не сужает границы молча — только помечает в подписи.
  ui.render();
  assert.strictEqual(ui.getClipBounds().start, 120, "границы не сузились молча");
  assert.ok(/вытеснено/.test(nodes.label.textContent), "подпись предупреждает: " + nodes.label.textContent);

  resetSpies();
  ui.exportClipRange();

  assert.strictEqual(tmCalls.exportClip, 0, "exportClip не вызывается — молча качать другой кусок нельзя");
  assert.strictEqual(downloads.length, 0, "скачивания нет");
  const warning = toastCalls.find(function (call) { return call.level === "warning"; });
  assert.ok(warning, "показан warning-тост");
  assert.ok(/вытеснено из буфера/.test(warning.message), "текст: " + warning.message);
  assert.ok(/доступно с −40 с/.test(warning.message), "тост называет доступную границу: " + warning.message);

  ui.toggleClipMode(false);
  availableSeconds = 180;
});

test("«⤓ WAV» в режиме фрагмента вызывает exportClip(clipEnd, duration) и не трогает позицию", function () {
  availableSeconds = 180;
  ui.render();
  resetSpies();

  ui.setClipBounds(80, 45);
  exportResult = {
    ok: true,
    buffer: new ArrayBuffer(44),
    filename: "multiradio-clip-test.wav",
    seconds: 35,
    sampleRate: 16000,
    channels: 1,
  };
  ui.exportClipRange();

  assert.strictEqual(tmCalls.exportClip, 1, "exportClip вызван один раз");
  // Параметры сервиса — от живого края: secondsBack = clipEnd (новая граница),
  // duration = clipStart − clipEnd (длина в прошлое).
  assert.deepStrictEqual(lastExportArgs, { secondsBack: 45, durationSeconds: 35 },
    "позиция от «сейчас назад»: secondsBack = 45, duration = 35");
  assert.strictEqual(downloads.length, 1, "файл скачивается");
  assert.strictEqual(downloads[0].name, "multiradio-clip-test.wav");
  assert.strictEqual(tmCalls.playFrom, 0, "позиция прослушивания не меняется (playFrom)");
  assert.strictEqual(tmCalls.seek, 0, "позиция прослушивания не меняется (seek)");
  assert.strictEqual(tmCalls.returnLive, 0, "возврат в эфир не происходит");
  assert.strictEqual(ui.isClipMode(), true, "режим остаётся включённым после экспорта");
  assert.ok(toastCalls.some(function (call) {
    return call.level === "success" && /Фрагмент вырезан/.test(call.message);
  }), "тост об успехе");

  ui.toggleClipMode(false);
});

test("«⤓ WAV» вне режима — прежние 30 с от живого края, позиция не меняется", function () {
  availableSeconds = 180;
  ui.render();
  resetSpies();

  ui.exportClip();
  assert.strictEqual(tmCalls.exportClip, 1);
  assert.deepStrictEqual(lastExportArgs, { secondsBack: 0, durationSeconds: 30 });
  assert.strictEqual(downloads.length, 1);
  assert.strictEqual(tmCalls.playFrom, 0);
  assert.strictEqual(tmCalls.seek, 0);
  assert.strictEqual(tmCalls.returnLive, 0);
});

test("ошибка exportClip в режиме фрагмента → error-тост, без скачивания", function () {
  availableSeconds = 180;
  ui.render();
  resetSpies();
  exportResult = { ok: false, error: "empty" };

  ui.setClipBounds(60, 30);
  ui.exportClipRange();

  assert.strictEqual(downloads.length, 0);
  const error = toastCalls.find(function (call) { return call.level === "error"; });
  assert.ok(error, "показан error-тост");
  assert.ok(/нечего экспортировать/.test(error.message));

  ui.toggleClipMode(false);
});

test("отмена: повторный клик «✂» и Esc сбрасывают режим", function () {
  availableSeconds = 180;
  ui.render();
  resetSpies();

  ui.setClipBounds(80, 45);
  assert.strictEqual(ui.isClipMode(), true);
  assert.strictEqual(nodes.range.hidden, false);
  assert.strictEqual(nodes.startHandle.hidden, false);

  // Повторный «клик» по кнопке — режим выключается.
  MR.commands.run("timemachine:clip");
  assert.strictEqual(ui.isClipMode(), false);
  assert.strictEqual(nodes.layer.hidden, true, "слой выбора скрыт");
  assert.strictEqual(nodes.range.hidden, true, "подсветка скрыта");
  assert.strictEqual(nodes.startHandle.hidden, true, "ручки скрыты");
  assert.strictEqual(nodes.label.hidden, true, "подпись скрыта");
  assert.strictEqual(nodes.clipBtn.getAttribute("aria-pressed"), "false");
  assert.strictEqual(nodes.slider.classList.contains("timemachine--clipping"), false);

  // Esc тоже снимает режим.
  ui.setClipBounds(80, 45);
  assert.strictEqual(ui.isClipMode(), true);
  const event = escEvent();
  dispatchDocumentKeydown(event);
  assert.strictEqual(event.defaultPrevented, true, "Esc поглощён режимом фрагмента");
  assert.strictEqual(ui.isClipMode(), false);

  // Esc вне режима ничего не перехватывает.
  const idleEvent = escEvent();
  dispatchDocumentKeydown(idleEvent);
  assert.strictEqual(idleEvent.defaultPrevented, false);
});

test("клик по шкале задаёт границы: два последовательных клика", function () {
  availableSeconds = 100;
  ui.render();
  resetSpies();

  ui.toggleClipMode(true);

  // Шкала: rect.left=100, width=200. x=150 → доля 0.25 → 25 с назад.
  nodes.slider.dispatch("pointerdown", { clientX: 150 });
  let bounds = ui.getClipBounds();
  assert.strictEqual(bounds.start, 25, "первый клик задал начало −25 с");
  assert.strictEqual(bounds.end, 0, "конец у эфира");

  // Второй клик ближе к эфиру (доля меньше): конец фрагмента.
  // x=110 → доля 0.05 → 5 с назад — конец.
  nodes.slider.dispatch("pointerdown", { clientX: 110 });
  bounds = ui.getClipBounds();
  assert.strictEqual(bounds.start, 25, "начало не изменилось");
  assert.strictEqual(bounds.end, 5, "второй клик задал конец −5 с");
  assert.strictEqual(bounds.duration, 20);

  // Новый первый клик после завершённой пары: серия начинается заново.
  // x=240 → доля 0.7 → 70 с назад.
  nodes.slider.dispatch("pointerdown", { clientX: 240 });
  bounds = ui.getClipBounds();
  assert.strictEqual(bounds.start, 70, "новая серия: клик задаёт начало");
  assert.strictEqual(bounds.end, 0, "конец сброшен к эфиру");

  // Клик старее текущего начала в ожидании конца — начало переносится.
  // x=290 → доля 0.95 → 95 с назад.
  nodes.slider.dispatch("pointerdown", { clientX: 290 });
  bounds = ui.getClipBounds();
  assert.strictEqual(bounds.start, 95, "клик глубже в прошлое задаёт новое начало");

  ui.toggleClipMode(false);
});

test("выключение буфера сбрасывает режим", function () {
  availableSeconds = 180;
  ui.render();
  resetSpies();

  ui.setClipBounds(80, 45);
  assert.strictEqual(ui.isClipMode(), true);

  storeUi.bufferEnabled = false;
  ui.render();
  assert.strictEqual(ui.isClipMode(), false, "режим снят при выключенном буфере");
  assert.strictEqual(nodes.range.hidden, true);
  assert.strictEqual(nodes.clipBtn.hidden, true, "кнопка «✂» скрыта");

  storeUi.bufferEnabled = true;
  availableSeconds = 180;
});

test("клавиатура: стрелки двигают ручки, Esc отменяет из ручки", function () {
  availableSeconds = 100;
  ui.render();
  resetSpies();

  ui.setClipBounds(50, 20);

  // Стрелка влево на ручке начала — фрагмент уходит глубже в прошлое.
  nodes.startHandle.dispatch("keydown", { key: "ArrowLeft" });
  assert.strictEqual(ui.getClipBounds().start, 51);

  // Shift+влево — крупный шаг.
  nodes.startHandle.dispatch("keydown", { key: "ArrowLeft", shiftKey: true });
  assert.strictEqual(ui.getClipBounds().start, 61);

  // Стрелка вправо — ближе к эфиру.
  nodes.startHandle.dispatch("keydown", { key: "ArrowRight" });
  assert.strictEqual(ui.getClipBounds().start, 60);

  // Ручка конца: вправо приближает конец к эфиру.
  nodes.endHandle.dispatch("keydown", { key: "ArrowRight" });
  assert.strictEqual(ui.getClipBounds().end, 19);

  // Ручка конца не может подобраться к началу ближе 1 с.
  ui.setClipBounds(40, 20);
  nodes.endHandle.dispatch("keydown", { key: "ArrowLeft", shiftKey: true });
  assert.strictEqual(ui.getClipBounds().end, 30, "конец упёрся в минимум длины");
  assert.strictEqual(ui.getClipBounds().duration, 10);

  // Esc из ручки отменяет режим.
  const event = nodes.startHandle.dispatch("keydown", { key: "Escape" });
  assert.strictEqual(event.defaultPrevented, true);
  assert.strictEqual(ui.isClipMode(), false);
});

test("перетаскивание ручки: границы следуют за указателем", function () {
  availableSeconds = 100;
  ui.render();
  resetSpies();

  ui.setClipBounds(50, 20);

  // Тянем ручку начала влево (глубже в прошлое): доля 0.8 → 80 с.
  const down = nodes.startHandle.dispatch("pointerdown", { clientX: 260 });
  assert.strictEqual(down.defaultPrevented, true, "жест захвата поглощён");
  dispatchDocumentEvent("pointermove", { clientX: 260 });
  assert.strictEqual(ui.getClipBounds().start, 80, "начало переехало за указателем");
  dispatchDocumentEvent("pointerup", {});

  // Тянем ручку конца вправо к эфиру: доля 0.05 → 5 с.
  nodes.endHandle.dispatch("pointerdown", { clientX: 110 });
  dispatchDocumentEvent("pointermove", { clientX: 110 });
  assert.strictEqual(ui.getClipBounds().end, 5, "конец переехал к эфиру");
  dispatchDocumentEvent("pointerup", {});

  // Ручка конца не заезжает за начало с запасом минималки.
  nodes.endHandle.dispatch("pointerdown", { clientX: 296 });
  dispatchDocumentEvent("pointermove", { clientX: 296 });
  assert.strictEqual(ui.getClipBounds().end, 79, "конец упёрся в минимальную длину");
  dispatchDocumentEvent("pointerup", {});

  ui.toggleClipMode(false);
});

test("BUG[8]: класс .is-buffer-live на виджете ставится только при звучании буфера", function () {
  availableSeconds = 180;
  bufferPlaying = true;
  ui.render();
  assert.strictEqual(nodes.widget.classList.contains("is-buffer-live"), true,
    "класс-модификатор не поставлен при isBufferPlaying()");

  // Пауза буфера — LIVE-исключение снимается: кнопка снова только в фокусе №26.
  bufferPlaying = false;
  ui.render();
  assert.strictEqual(nodes.widget.classList.contains("is-buffer-live"), false,
    "класс-модификатор не снят, когда буфер молчит");
});

test("BUG[8]: клик по LIVE возвращает в эфир, класс снимается по событию стора", function () {
  availableSeconds = 180;
  bufferPlaying = true;
  ui.render();
  assert.ok(nodes.widget.classList.contains("is-buffer-live"), "преусловие: класс стоит");

  resetSpies();
  nodes.live.dispatch("click", {});
  assert.strictEqual(tmCalls.returnLive, 1, "клик по LIVE не вызвал returnLive");

  // Сервис сбросил буфер и эмитил событие `timemachine` — render снял класс.
  bufferPlaying = false;
  emitStore("timemachine");
  assert.strictEqual(nodes.widget.classList.contains("is-buffer-live"), false,
    "класс-модификатор не снят после returnLive");
  assert.strictEqual(nodes.live.hidden, true,
    "LIVE снова спрятана атрибутом hidden");
});

test("BUG[8]: выключенный буфер не держит класс-модификатор", function () {
  availableSeconds = 180;
  bufferPlaying = true;
  storeUi.bufferEnabled = false;
  ui.render();
  assert.strictEqual(nodes.widget.classList.contains("is-buffer-live"), false,
    "выключенный буфер не должен держать .is-buffer-live");
  storeUi.bufferEnabled = true;
  bufferPlaying = false;
});

/* --- Вторая поверхность «Пульта»: те же данные и действия ----------------- */

test("«Пульт»: вторая поверхность рисует то же состояние (границы, подпись, кнопки)", function () {
  availableSeconds = 20;
  storeUi.bufferEnabled = true;
  storeUi.compatMode = false;
  ui.toggleClipMode(false);
  ui.render();

  assert.strictEqual(nodes.pultSlider.hidden, false, "ползунок «Пульта» не показан");
  assert.strictEqual(nodes.pultClipBtn.hidden, false, "кнопка «Фрагмент» «Пульта» не показана");
  assert.strictEqual(nodes.pultExportBtn.hidden, false, "кнопка WAV «Пульта» не показана");

  resetSpies();
  ui.setClipBounds(12, 4);
  assert.strictEqual(ui.isClipMode(), true);
  assert.strictEqual(nodes.pultClipBtn.getAttribute("aria-pressed"), "true",
    "режим фрагмента не отражён на кнопке «Пульта»");
  assert.strictEqual(nodes.pultLayer.hidden, false, "слой выбора «Пульта» скрыт");
  assert.strictEqual(nodes.pultRange.hidden, false, "подсветка диапазона «Пульта» скрыта");
  assert.ok(/Фрагмент:\s*−0:12\s*…\s*−0:04\s*\(8 с\)/.test(nodes.pultLabel.textContent),
    "подпись «Пульта»: " + nodes.pultLabel.textContent);

  ui.toggleClipMode(false);
  assert.strictEqual(nodes.pultLayer.hidden, true, "слой выбора «Пульта» не скрылся");
  assert.strictEqual(nodes.pultClipBtn.getAttribute("aria-pressed"), "false");
});

test("«Пульт»: выключенный буфер и compat скрывают инструменты (как у «Карточек»)", function () {
  availableSeconds = 180;
  ui.toggleClipMode(false);

  storeUi.bufferEnabled = false;
  ui.render();
  assert.strictEqual(nodes.pultSlider.hidden, true, "ползунок «Пульта» виден без буфера");
  assert.strictEqual(nodes.pultExportBtn.hidden, true, "WAV «Пульта» виден без буфера");
  assert.strictEqual(nodes.pultClipBtn.disabled, true, "«Фрагмент» «Пульта» активен без буфера");
  assert.strictEqual(nodes.pultLive.hidden, true, "LIVE «Пульта» видна без буфера");
  storeUi.bufferEnabled = true;

  storeUi.compatMode = true;
  ui.render();
  assert.strictEqual(nodes.pultSlider.hidden, true, "ползунок «Пульта» виден в compat");
  assert.strictEqual(nodes.pultClipBtn.hidden, true, "«Фрагмент» «Пульта» виден в compat");
  storeUi.compatMode = false;
  ui.render();
  assert.strictEqual(nodes.pultSlider.hidden, false, "ползунок «Пульта» не вернулся");
});

test("«Пульт»: LIVE возвращает в эфир, ползунок применяет перемотку", function () {
  availableSeconds = 180;
  bufferPlaying = true;
  ui.render();
  assert.strictEqual(nodes.pultWidget.classList.contains("is-buffer-live"), true,
    "LIVE-исключение «Пульта» не поставлено");

  resetSpies();
  nodes.pultLive.dispatch("click", {});
  assert.strictEqual(tmCalls.returnLive, 1, "клик по LIVE «Пульта» не вернул в эфир");

  bufferPlaying = false;
  ui.render();
  assert.strictEqual(nodes.pultWidget.classList.contains("is-buffer-live"), false,
    "LIVE-исключение «Пульта» не снято");

  resetSpies();
  nodes.pultSlider.value = "170";
  nodes.pultSlider.dispatch("change", {});
  assert.strictEqual(tmCalls.playFrom, 1, "перемотка «Пульта» не применилась");
  assert.strictEqual(tmCalls.seek, 0);
});

function dispatchDocumentEvent(type, extra) {
  const event = Object.assign({
    type: type,
    target: nodes.slider,
    pointerId: 1,
    button: 0,
    pointerType: "mouse",
    defaultPrevented: false,
    preventDefault: function () { this.defaultPrevented = true; },
  }, extra || {});
  const list = (global.document.listeners && global.document.listeners[type]) || [];
  list.slice().forEach(function (handler) { handler(event); });
  return event;
}

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach(function (item) { console.error("\n" + item.name + "\n" + (item.error.stack || item.error)); });
  process.exitCode = 1;
}
