/**
 * tests/recorder.test.js — запись эфира без браузера.
 * Запуск: node tests/recorder.test.js
 *
 * Проверяется: повторный stop() до события stop не теряет чанки и не бросает;
 * dispose() не сохраняет запись в архив после себя.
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
MR.recordings = {
  save(entry) {
    saved.push(entry);
    return Promise.resolve({ ok: true, entry: entry });
  },
};
MR.audio = {
  getCaptureStream() { return {}; },
};
store.on("notice", (notice) => notices.push(notice));

require(path.join(root, "js/services/recorder.js"));
const recorder = MR.recorder;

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

(async () => {
  console.log("\nRecorder");

  await test("повторный stop до события stop не теряет запись и не бросает", async () => {
    saved.length = 0;
    notices.length = 0;
    FakeMediaRecorder.instances = [];
    store.resetAll();
    store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });

    assert.strictEqual(recorder.start(), true);
    const media = FakeMediaRecorder.instances[0];
    media.emit("dataavailable", { data: new Blob([new Uint8Array(10)]) });
    await sleep(10);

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

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
