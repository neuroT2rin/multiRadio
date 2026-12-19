/**
 * tests/t3-worklet.test.js — современный захват PCM (T3 из §17) без браузера.
 * Запуск: node tests/t3-worklet.test.js
 *
 * Загружает services/audio.js и services/timemachine.js целиком с
 * FakeContext-стабом, у которого audioWorklet.addModule либо разрешается
 * (модуль «загружен», процессор эмулируется), либо отвергается
 * (SecurityError синхронно/в Promise, зависание до тайм-аута), либо
 * отсутствует вовсе.
 *
 * Проверяется:
 *  • worklet доступен → тап использует worklet-узел: addModule(Blob-URL)
 *    вызван, создаётся AudioWorkletNode("mr-pcm-tap"), port.onmessage
 *    подписан; данные Float32Array из worklet-потока (transfer) попадают
 *    в буфер тайм-машины и не искажаются;
 *  • worklet недоступен/SecurityError/тайм-аут → fallback на
 *    ScriptProcessorNode: тот же блок 4096×1×1, onaudioprocess, данные
 *    идут как раньше;
 *  • dispose → URL.revokeObjectURL вызван, узлы отключены;
 *  • второго AudioContext не создаётся (счётчик конструктора);
 *  • длительность WAV на известном сигнале (синус 440 Гц) совпадает с
 *    ожидаемой — как в tests/timemachine.test.js, и одинакова в обеих
 *    ветках тапа;
 *  • ensureTap: одиночный отложенный повтор 800 мс при неготовном графе,
 *    выключение буфера и dispose снимают таймер.
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера (как в tests/audio.test.js) --- */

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

/* --- Заглушка <audio> --- */

class FakeAudio {
  constructor() {
    this.handlers = {};
    this._src = "";
    this.currentSrc = "";
    this.volume = 1;
    this.preload = "";
    this.error = null;
    this.playCount = 0;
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

/* --- Blob/URL: настоящие объекты Node + счётчики create/revoke --- */

/* Node отдаёт конструктор URL (нужен utils.isHttpUrl); createObjectURL в
   Node нет — добавляем, fake совместим с настоящим классом URL. */
const RealURL = global.URL;
const blobContents = [];
const revokedUrls = [];

RealURL.createObjectURL = function (blob) {
  return "blob:fake-" + blobContents.indexOf(blob);
};
RealURL.revokeObjectURL = function (url) {
  revokedUrls.push(url);
};
global.URL = RealURL;

global.Blob = class FakeBlob {
  constructor(parts, options) {
    this.parts = parts;
    this.type = options && options.type;
    this.text = "";
    (parts || []).forEach((part) => { this.text += String(part); });
    blobContents.push(this);
  }
};

/* --- Управляемые таймеры (как в tests/timemachine.test.js) --- */

let pendingTimers = [];
let timerSeq = 0;
let nowMs = 1000000;

/** Настоящий setTimeout — для промисов внутри тестов (sleep). */
const realSetTimeout = global.setTimeout;

global.setTimeout = function (fn, delay) {
  timerSeq += 1;
  const id = timerSeq;
  pendingTimers.push({ id: id, fn: fn, at: nowMs + (delay || 0), delay: delay || 0 });
  return id;
};

global.clearTimeout = function (id) {
  pendingTimers = pendingTimers.filter(function (timer) { return timer.id !== id; });
};

function advanceTimers(ms) {
  nowMs += ms;
  const due = pendingTimers
    .filter(function (timer) { return timer.at <= nowMs; })
    .sort(function (a, b) { return a.at - b.at; });
  due.forEach(function (timer) {
    pendingTimers = pendingTimers.filter(function (item) { return item.id !== timer.id; });
    timer.fn();
  });
}

/** Число живых таймеров повтора тапа (800 мс) — store.save тоже ставит таймеры. */
function tapRetryTimerCount() {
  return pendingTimers.filter(function (timer) { return timer.delay === 800; }).length;
}

/* --- FakeContext: Web Audio-контекст с audioWorklet.addModule --- */

const SAMPLE_RATE = 16000;

let audioContexts = 0;
let addModuleCalls = [];
let createdScriptProcessors = [];
let workletNodes = [];
let workletDisconnects = 0;

/**
 * addModuleMode:
 *   "ok"         — Promise.resolve(), модуль «загружен»;
 *   "security"   — Promise.reject(SecurityError);
 *   "sync-throw" — синхронный throw;
 *   "timeout"    — зависший Promise (снимается тайм-аутом 3 с);
 *   "none"       — контекст без audioWorklet.
 */
let addModuleMode = "ok";

/** Эмуляция AudioWorkletGlobalScope: исполняет исходник модуля из Blob. */
function evaluateWorkletModule(sourceText) {
  const registered = {};

  global.AudioWorkletProcessor = class {
    constructor() {
      const entry = workletRuntime.processors[workletRuntime.processors.length - 1];
      this.port = {
        postMessage: function (data, transferList) {
          if (transferList && transferList.length) {
            assert.strictEqual(transferList[0], data.buffer, "transfer-список — буфер данных");
          }
          if (entry && entry.onMainMessage) entry.onMainMessage({ data: data });
        },
      };
    }
  };
  global.registerProcessor = function (name, ctor) { registered[name] = ctor; };

  new Function(sourceText)();

  delete global.registerProcessor;
  delete global.AudioWorkletProcessor;

  const Processor = registered["mr-pcm-tap"];
  assert.ok(Processor, "модуль регистрирует процессор 'mr-pcm-tap'");
  return Processor;
}

/** Рантайм worklet-потока: инстансы процессоров + канал в main-поток. */
const workletRuntime = { processors: [] };

function createFakeAudioContext() {
  audioContexts += 1;

  const context = {
    sampleRate: SAMPLE_RATE,
    currentTime: 0,
    state: "running",
    destination: {},
    close: function () { return Promise.resolve(); },
    resume: function () { return Promise.resolve(); },

    createGain: function () {
      return {
        gain: { value: 1, setTargetAtTime: function () {} },
        connect: function () {},
        disconnect: function () {},
      };
    },

    createMediaElementSource: function () {
      return {
        connect: function () {},
        disconnect: function () {},
      };
    },

    createAnalyser: function () {
      return {
        fftSize: 2048,
        smoothingTimeConstant: 0.82,
        connect: function () {},
        disconnect: function () {},
      };
    },

    createBiquadFilter: function () {
      return {
        type: "",
        frequency: { value: 0 },
        Q: { value: 0 },
        gain: { value: 0, setTargetAtTime: function () {} },
        connect: function () {},
        disconnect: function () {},
      };
    },

    createScriptProcessor: function (bufferSize, inCh, outCh) {
      const processor = {
        kind: "script-processor",
        bufferSize: bufferSize,
        numberOfInputChannels: inCh,
        numberOfOutputChannels: outCh,
        onaudioprocess: null,
        connect: function () {},
        disconnect: function () {},
        /** Тест подаёт блок сэмплов вручную (как эфир в ScriptProcessor). */
        emit: function (samples) {
          if (!processor.onaudioprocess) return;
          const inputBuffer = {
            numberOfChannels: 1,
            getChannelData: function () { return samples; },
          };
          processor.onaudioprocess({ inputBuffer: inputBuffer });
        },
      };
      createdScriptProcessors.push(processor);
      return processor;
    },
  };

  if (addModuleMode !== "none") {
    context.audioWorklet = {
      addModule: function (url) {
        addModuleCalls.push(url);
        if (addModuleMode === "ok") {
          const blob = blobContents[blobContents.length - 1];
          context.__workletProcessor = evaluateWorkletModule(blob.text);
          return Promise.resolve();
        }
        if (addModuleMode === "security") {
          const error = new Error("Worklet module blocked");
          error.name = "SecurityError";
          return Promise.reject(error);
        }
        if (addModuleMode === "sync-throw") {
          throw new Error("addModule blocked synchronously");
        }
        return new Promise(function () {});
      },
    };
  }

  return context;
}

/* AudioWorkletNode: main-сторона узла с port. */
global.AudioWorkletNode = function FakeAudioWorkletNode(context, name) {
  assert.strictEqual(name, "mr-pcm-tap", "узел создаётся для 'mr-pcm-tap'");
  assert.ok(context.__workletProcessor, "модуль загружен до создания узла");

  const entry = { onMainMessage: null, disconnected: false };
  workletRuntime.processors.push(entry);

  const node = {
    kind: "worklet",
    port: { onmessage: null },
    connect: function () {},
    disconnect: function () {
      workletDisconnects += 1;
      entry.disconnected = true;
    },
    /** Процессор worklet-потока (для подачи данных тестом). */
    __processor: context.__workletProcessor,
    __entry: entry,
  };

  entry.onMainMessage = function (event) {
    if (node.port.onmessage) node.port.onmessage(event);
  };

  workletNodes.push(node);
  return node;
};

global.AudioContext = function FakeAudioContextCtor() {
  return createFakeAudioContext();
};

/* --- Загрузка приложения --- */

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/services/analyser.js",
  "js/services/audio.js",
  "js/services/timemachine.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;

store.init();
MR.audio.init();
MR.timemachine.init();

/* --- Помощники --- */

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
  return new Promise((resolve) => realSetTimeout(resolve, ms));
}

const SINE_FREQ = 440;

function sineSample(index) {
  return Math.sin((2 * Math.PI * SINE_FREQ * index) / SAMPLE_RATE);
}

function readAscii(view, offset, length) {
  let text = "";
  for (let i = 0; i < length; i += 1) {
    text += String.fromCharCode(view.getUint8(offset + i));
  }
  return text;
}

function assertWavHeader(buffer, sampleCount) {
  const view = new DataView(buffer);
  assert.strictEqual(readAscii(view, 0, 4), "RIFF");
  assert.strictEqual(view.getUint32(4, true), 36 + sampleCount * 2);
  assert.strictEqual(readAscii(view, 8, 4), "WAVE");
  assert.strictEqual(readAscii(view, 12, 4), "fmt ");
  assert.strictEqual(view.getUint32(16, true), 16);
  assert.strictEqual(view.getUint16(20, true), 1, "PCM");
  assert.strictEqual(view.getUint16(22, true), 1, "моно");
  assert.strictEqual(view.getUint32(24, true), 16000);
  assert.strictEqual(view.getUint32(28, true), 16000 * 2);
  assert.strictEqual(view.getUint16(32, true), 2);
  assert.strictEqual(view.getUint16(34, true), 16);
  assert.strictEqual(readAscii(view, 36, 4), "data");
  assert.strictEqual(view.getUint32(40, true), sampleCount * 2);
}

function toPcm16(value) {
  const clamped = Math.max(-1, Math.min(1, value));
  return clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
}

let stationSeq = 0;

function addTestStation() {
  stationSeq += 1;
  const result = store.addStation({
    name: "Тест T3-" + stationSeq,
    genre: "Test",
    emoji: "📻",
    sources: [{ url: "https://example.com/t3-" + stationSeq + ".mp3", bitrate: 128 }],
  });
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  return result.station;
}

/**
 * Запускает «эфир»: playStation + событие playing. Тайм-машина по событию
 * playback сама зовёт ensureTap → createPCMTap (реальный код).
 */
function startPlaying() {
  const station = addTestStation();
  MR.audio.playStation(station.id);
  const audio = FakeAudio.instances[FakeAudio.instances.length - 1];
  audio.emit("playing");
  assert.strictEqual(store.state.playback.status, "playing");
  return station;
}

/** Последний созданный worklet-узел. */
function lastWorkletNode() {
  return workletNodes.length ? workletNodes[workletNodes.length - 1] : null;
}

/**
 * Подать count сэмплов синуса через worklet-процессор (по 128 — как
 * render-квантум): process(inputs) → port.postMessage(transfer) →
 * port.onmessage → handleSamples тайм-машины (тот же путь, что вживую).
 */
function feedWorklet(node, count, startIndex, blockSize) {
  const instance = new node.__processor();
  let fed = 0;
  while (fed < count) {
    const size = Math.min(blockSize, count - fed);
    const samples = new Float32Array(size);
    for (let i = 0; i < size; i += 1) {
      samples[i] = sineSample(startIndex + fed + i);
    }
    instance.process([[samples]]);
    fed += size;
  }
}

/**
 * Чистый граф для нового сценария: переключение compat сносит контекст
 * (teardownGraph сбрасывает состояние worklet-модуля и отзывает Blob-URL),
 * повторное включение снова разрешает ensureGraph — следующий playStation
 * создаст свежий AudioContext. Подписки audio.js при этом не дублируются.
 */
function resetCounts() {
  addModuleCalls = [];
  createdScriptProcessors = [];
  workletNodes = [];
  store.setCompatMode(true);
  store.setCompatMode(false);
  assert.strictEqual(MR.audio.isCompat, false, "compat выключен после resetCounts");
}

async function main() {
  console.log("T3: AudioWorklet-захват PCM (createPCMTap)");

  /* --- 1. Worklet доступен --- */

  await test("worklet доступен: addModule(Blob-URL) вызван, создан AudioWorkletNode с port.onmessage", async function () {
    resetCounts();
    blobContents.length = 0;
    revokedUrls.length = 0;
    addModuleMode = "ok";

    startPlaying();
    await sleep(0);

    assert.strictEqual(addModuleCalls.length, 1, "addModule вызван один раз");
    assert.ok(/^blob:fake-/.test(addModuleCalls[0]), "модуль грузится Blob-URL: " + addModuleCalls[0]);
    assert.strictEqual(blobContents.length, 1, "Blob создан");
    assert.strictEqual(blobContents[0].type, "application/javascript");
    assert.strictEqual(workletNodes.length, 1, "AudioWorkletNode создан");
    assert.strictEqual(typeof workletNodes[0].port.onmessage, "function", "port.onmessage подписан");
    assert.strictEqual(createdScriptProcessors.length, 0, "ScriptProcessor не создавался");

    MR.audio.stop();
  });

  await test("port.onmessage: данные из worklet попадают в буфер тайм-машины (1 с синуса)", async function () {
    resetCounts();
    blobContents.length = 0;
    addModuleMode = "ok";

    startPlaying();
    await sleep(0);

    const node = lastWorkletNode();
    assert.ok(node, "worklet-узел создан");

    // Одна секунда синуса блоками по 128: тот же путь, что вживую.
    feedWorklet(node, SAMPLE_RATE, 0, 128);

    assert.strictEqual(MR.timemachine.availableSeconds(), 1, "в буфере ровно 1 секунда");

    MR.audio.stop();
  });

  await test("transfer не ломает данные: значения синуса совпадают после пересылки", async function () {
    resetCounts();
    blobContents.length = 0;
    addModuleMode = "ok";

    startPlaying();
    await sleep(0);

    const node = lastWorkletNode();
    assert.ok(node);

    // Ловим сырой блок в port.onmessage (путь worklet → main).
    const received = [];
    const savedOnmessage = node.port.onmessage;
    node.port.onmessage = function (event) {
      const data = event.data;
      assert.ok(data instanceof Float32Array, "пересланные данные — Float32Array");
      const copy = new Float32Array(data.length);
      copy.set(data);
      received.push(copy);
      savedOnmessage(event);
    };

    const samples = new Float32Array(128);
    for (let i = 0; i < 128; i += 1) samples[i] = sineSample(i);
    new node.__processor().process([[samples]]);

    node.port.onmessage = savedOnmessage;
    assert.strictEqual(received.length, 1, "один блок доставлен");
    assert.strictEqual(received[0].length, 128, "размер сохранён");
    for (let i = 0; i < 128; i += 1) {
      assert.strictEqual(received[0][i], samples[i], "сэмпл " + i + " не искажён transfer-ом");
    }

    MR.audio.stop();
  });

  /* --- 2. Fallback --- */

  await test("SecurityError в addModule → fallback на ScriptProcessorNode (4096×1×1)", async function () {
    resetCounts();
    blobContents.length = 0;
    addModuleMode = "security";

    startPlaying();
    await sleep(0);

    assert.strictEqual(addModuleCalls.length, 1, "addModule пробовался");
    assert.strictEqual(workletNodes.length, 0, "worklet-узел не создавался");
    assert.strictEqual(createdScriptProcessors.length, 1, "создан ScriptProcessorNode");
    const sp = createdScriptProcessors[0];
    assert.strictEqual(sp.bufferSize, 4096, "прежний размер блока");
    assert.strictEqual(sp.numberOfInputChannels, 1);
    assert.strictEqual(sp.numberOfOutputChannels, 1);

    MR.audio.stop();
  });

  await test("fallback: данные идут как раньше — 1 с синуса через onaudioprocess", async function () {
    resetCounts();
    blobContents.length = 0;
    addModuleMode = "security";

    startPlaying();
    await sleep(0);
    assert.strictEqual(createdScriptProcessors.length, 1);

    // Одна секунда блоками 4096, как их отдаёт ScriptProcessorNode.
    let base = 0;
    while (base < SAMPLE_RATE) {
      const size = Math.min(4096, SAMPLE_RATE - base);
      const block = new Float32Array(size);
      for (let i = 0; i < size; i += 1) block[i] = sineSample(base + i);
      createdScriptProcessors[0].emit(block);
      base += size;
    }

    assert.strictEqual(MR.timemachine.availableSeconds(), 1, "данные попадают в буфер как раньше");

    MR.audio.stop();
  });

  await test("синхронный SecurityError addModule → тот же fallback", async function () {
    resetCounts();
    addModuleMode = "sync-throw";

    startPlaying();
    await sleep(0);

    assert.strictEqual(addModuleCalls.length, 1);
    assert.strictEqual(createdScriptProcessors.length, 1, "fallback сработал");
    assert.strictEqual(workletNodes.length, 0);

    MR.audio.stop();
  });

  await test("тайм-аут addModule (зависший Promise) → fallback на ScriptProcessorNode", async function () {
    resetCounts();
    addModuleMode = "timeout";

    startPlaying();
    // Тап ждёт модуль; до тайм-аута — ни worklet, ни fallback.
    await sleep(0);
    assert.strictEqual(createdScriptProcessors.length, 0, "до тайм-аута fallback нет");

    advanceTimers(3000);
    await sleep(0);
    assert.strictEqual(createdScriptProcessors.length, 1, "после тайм-аута — ScriptProcessorNode");

    MR.audio.stop();
  });

  await test("ctx.audioWorklet отсутствует → сразу ScriptProcessorNode, addModule не звался", async function () {
    resetCounts();
    addModuleMode = "none";

    startPlaying();
    await sleep(0);

    assert.strictEqual(addModuleCalls.length, 0, "addModule не вызывался");
    assert.strictEqual(createdScriptProcessors.length, 1, "сразу ScriptProcessorNode");
    assert.strictEqual(workletNodes.length, 0);

    MR.audio.stop();
  });

  /* --- 3. dispose --- */

  await test("dispose: revokeObjectURL вызван, worklet-узел отключён", async function () {
    resetCounts();
    blobContents.length = 0;
    revokedUrls.length = 0;
    workletDisconnects = 0;
    addModuleMode = "ok";

    startPlaying();
    await sleep(0);
    const node = lastWorkletNode();
    assert.ok(node, "worklet-узел создан");
    assert.strictEqual(revokedUrls.length, 0, "до dispose Blob-URL жив");
    assert.strictEqual(workletDisconnects, 0, "до dispose узел подключён");

    MR.audio.stop();      // playback idle → тайм-машина снимает тап (disconnect).
    MR.audio.dispose();   // teardownGraph → revokeObjectURL.

    assert.ok(workletDisconnects >= 1, "узел отключён при остановке захвата");
    assert.ok(revokedUrls.length >= 1, "revokeObjectURL вызван при dispose");
    assert.ok(revokedUrls.every((url) => /^blob:fake-/.test(url)), "отозван Blob-URL");
  });

  await test("dispose при fallback: Blob-URL попытки тоже отзывается", async function () {
    resetCounts();
    blobContents.length = 0;
    revokedUrls.length = 0;
    addModuleMode = "security";

    startPlaying();
    await sleep(0);
    assert.strictEqual(createdScriptProcessors.length, 1);

    MR.audio.stop();
    MR.audio.dispose();
    assert.ok(revokedUrls.length >= 1, "Blob-URL отозван и при отказе addModule");
  });

  /* --- 4. Второй AudioContext --- */

  await test("второй AudioContext не создаётся: тап и шина буфера на одном контексте", async function () {
    resetCounts();
    addModuleMode = "ok";

    startPlaying();
    await sleep(0);
    const before = audioContexts;

    const bus = MR.audio.getBufferBus();
    assert.ok(bus, "шина буфера доступна");
    assert.strictEqual(bus.context.sampleRate, SAMPLE_RATE);
    assert.strictEqual(workletNodes.length, 1, "тап использует worklet-узел");
    assert.strictEqual(audioContexts, before, "новых AudioContext нет: " + (audioContexts - before));

    MR.audio.stop();
    MR.audio.dispose();
  });

  /* --- 5. Длительность WAV на известном сигнале --- */

  await test("WAV на синусе 440 Гц через worklet: ровно 2 с, значения совпадают", async function () {
    resetCounts();
    blobContents.length = 0;
    addModuleMode = "ok";

    startPlaying();
    await sleep(0);
    const node = lastWorkletNode();
    assert.ok(node);

    feedWorklet(node, 2 * SAMPLE_RATE, 0, 128);

    const result = MR.timemachine.exportClip();
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.seconds, 2, "длительность — ровно 2 с");
    assertWavHeader(result.buffer, 2 * SAMPLE_RATE);

    // Выходной сэмпл k — источник k (шаг децимации 1 при 16→16 кГц):
    // интерполяция вырождается в точное значение.
    const view = new DataView(result.buffer);
    for (let k = 0; k < 2 * SAMPLE_RATE; k += 1) {
      const expected = toPcm16(sineSample(k));
      const actual = view.getInt16(44 + k * 2, true);
      if (actual !== expected) {
        assert.strictEqual(actual, expected, "сэмпл " + k);
      }
    }

    MR.audio.stop();
  });

  await test("та же длительность WAV в fallback-ветке (сравнение путей)", async function () {
    resetCounts();
    blobContents.length = 0;
    addModuleMode = "security";

    startPlaying();
    await sleep(0);
    assert.strictEqual(createdScriptProcessors.length, 1);

    let base = 0;
    while (base < 2 * SAMPLE_RATE) {
      const size = Math.min(4096, 2 * SAMPLE_RATE - base);
      const block = new Float32Array(size);
      for (let i = 0; i < size; i += 1) block[i] = sineSample(base + i);
      createdScriptProcessors[0].emit(block);
      base += size;
    }

    const result = MR.timemachine.exportClip();
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.seconds, 2, "fallback: та же длительность 2 с");
    assertWavHeader(result.buffer, 2 * SAMPLE_RATE);

    MR.audio.stop();
  });

  /* --- 6. ensureTap: одиночный отложенный повтор --- */

  await test("граф не готов → один отложенный повтор 800 мс, события не плодят таймеры", async function () {
    MR.audio.stop();
    MR.timemachine.dispose();
    pendingTimers = [];
    MR.timemachine.init();
    resetCounts();

    // Эфир играет, но граф снесён (dispose): createPCMTap вернёт null.
    startPlaying();
    MR.audio.dispose();
    assert.strictEqual(MR.audio.isGraphReady, false, "граф снесён");
    // Stop сбрасывает playback в idle: тайм-машина снимает мёртвый тап.
    MR.audio.stop();

    // Событие playback заново запускает ensureTap при играющем статусе.
    store.setPlayback({ status: "playing", isPlaying: true });
    assert.strictEqual(tapRetryTimerCount(), 1, "один таймер повтора 800 мс");

    // Повторные события playback не добавляют таймеров.
    store.setPlayback({ status: "buffering", isPlaying: true });
    store.setPlayback({ status: "playing", isPlaying: true });
    assert.strictEqual(tapRetryTimerCount(), 1, "второй таймер не добавлен");

    // Таймер сработал — снова одна попытка, снова один таймер.
    advanceTimers(800);
    assert.strictEqual(tapRetryTimerCount(), 1, "повтор перевзведён одним таймером");

    MR.audio.stop();
    MR.timemachine.dispose();
    assert.strictEqual(tapRetryTimerCount(), 0, "dispose снял таймер");
  });

  await test("выключение буфера снимает повтор, захват не запускается", async function () {
    MR.audio.stop();
    MR.timemachine.dispose();
    pendingTimers = [];
    MR.timemachine.init();
    resetCounts();

    startPlaying();
    MR.audio.dispose();
    MR.audio.stop();
    store.setPlayback({ status: "playing", isPlaying: true });
    assert.strictEqual(tapRetryTimerCount(), 1, "таймер повтора запланирован");

    store.setBufferEnabled(false);
    assert.strictEqual(tapRetryTimerCount(), 0, "выключение буфера сняло таймер");

    advanceTimers(5000);
    assert.strictEqual(tapRetryTimerCount(), 0, "за 5 с ни одного нового повтора");
    assert.strictEqual(workletNodes.length, 0, "захват не запускался");
    assert.strictEqual(createdScriptProcessors.length, 0);

    MR.audio.stop();
    MR.timemachine.dispose();
    store.setBufferEnabled(true);
  });

  /* --- 7. Структура worklet-модуля (file://-путь через Blob) --- */

  await test("исходник модуля: Blob содержит mr-pcm-tap, transfer и копию input[0][0]", async function () {
    MR.timemachine.init();   // после dispose в предыдущем сценарии
    resetCounts();
    blobContents.length = 0;
    addModuleMode = "ok";

    startPlaying();
    await sleep(0);

    assert.strictEqual(blobContents.length, 1);
    const source = blobContents[0].text;
    assert.ok(source.indexOf("mr-pcm-tap") !== -1, "имя процессора в исходнике");
    assert.ok(source.indexOf("postMessage(data,[data.buffer])") !== -1, "transfer-вызов");
    assert.ok(source.indexOf("new Float32Array") !== -1, "копия входных данных");
    assert.ok(source.indexOf("inputs[0][0]") !== -1, "чтение input[0][0]");
    assert.ok(source.indexOf("registerProcessor") !== -1, "регистрация процессора");

    MR.audio.stop();
    MR.audio.dispose();
  });

  MR.timemachine.dispose();
  MR.audio.dispose();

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
