/**
 * tests/probe.test.js — проверка потоков в поиске станций без браузера.
 * Запуск: node tests/probe.test.js
 *
 * Проверяется: перебор всех источников до первого живого; отмена одного
 * вызывающего не отдаёт «отменено» другому, ожидающему тот же URL; dispose
 * разрешает очередь проб и не ломает идущие.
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

class FakeAudio {
  constructor() {
    this.handlers = {};
    this._src = "";
    this.volume = 1;
    this.preload = "";
    this.muted = false;
    this.error = null;
    FakeAudio.instances.push(this);
  }
  addEventListener(type, handler) {
    (this.handlers[type] = this.handlers[type] || []).push(handler);
  }
  emit(type) {
    (this.handlers[type] || []).slice().forEach((handler) => handler({ type: type }));
  }
  pause() {}
  load() {}
  removeAttribute(name) {
    if (name === "src") this._src = "";
  }
  get src() { return this._src; }
  set src(value) { this._src = value; }
}
FakeAudio.instances = [];
global.Audio = FakeAudio;

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/search-providers.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/services/radio-search.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();
MR.radioSearch.init();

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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function audioFor(url) {
  return FakeAudio.instances.find((item) => item.src === url);
}

function recordWith(sources) {
  return { name: "Проба", sources: sources };
}

(async () => {
  console.log("\nSearch probe");

  await test("проверка перебирает все источники до первого живого", async () => {
    FakeAudio.instances = [];
    const urls = [
      "https://example.com/p1.mp3",
      "https://example.com/p2.mp3",
      "https://example.com/p3.mp3",
    ];
    const record = recordWith([
      { url: urls[0], bitrate: 320 },
      { url: urls[1], bitrate: 128 },
      { url: urls[2], bitrate: 64 },
    ]);
    const promise = MR.radioSearch.probeStation(record);
    await sleep(5);
    // Первым проверяется самый битрейтный, затем остальные по порядку.
    assert.strictEqual(FakeAudio.instances.length, 1);
    audioFor(urls[0]).emit("error");
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 2, "второй источник тоже проверен");
    audioFor(urls[1]).emit("error");
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 3, "дошли до третьего источника");
    audioFor(urls[2]).emit("loadedmetadata");
    const result = await promise;
    assert.strictEqual(result.state, "fallback", JSON.stringify(result));
  });

  await test("отмена одного поиска не отдаёт «отменено» другому ожидающему тот же URL", async () => {
    FakeAudio.instances = [];
    const url = "https://example.com/shared-probe.mp3";
    const record = recordWith([{ url: url, bitrate: 128 }]);

    const firstController = new AbortController();
    const firstPromise = MR.radioSearch.probeStation(record, { signal: firstController.signal });
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 1);
    const audio = audioFor(url);

    // Первый поиск отменён (закрыли панель), второй ждёт тот же поток.
    firstController.abort();
    const secondPromise = MR.radioSearch.probeStation(record);
    const first = await firstPromise;
    assert.strictEqual(first.aborted, true);

    audio.emit("loadedmetadata");
    const second = await secondPromise;
    assert.strictEqual(second.state, "online", JSON.stringify(second));
    assert.strictEqual(second.aborted, undefined);
    assert.strictEqual(FakeAudio.instances.length, 1, "общая проба не дублируется");
  });

  await test("probeSource проверяет один URL; невалидный адрес не создаёт Audio", async () => {
    FakeAudio.instances = [];
    const url = "https://example.com/single-online.mp3";
    const promise = MR.radioSearch.probeSource(url);
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 1, "проба одного URL");
    assert.strictEqual(FakeAudio.instances[0].src, url);
    FakeAudio.instances[0].emit("loadedmetadata");
    const online = await promise;
    assert.strictEqual(online.state, "online", JSON.stringify(online));
    assert.strictEqual(online.ok, true);

    FakeAudio.instances = [];
    const offlineUrl = "https://example.com/single-offline.mp3";
    const offlinePromise = MR.radioSearch.probeSource(offlineUrl);
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 1);
    FakeAudio.instances[0].emit("error");
    const offline = await offlinePromise;
    assert.strictEqual(offline.state, "offline", JSON.stringify(offline));
    assert.strictEqual(offline.ok, false);

    FakeAudio.instances = [];
    const invalid = await MR.radioSearch.probeSource("ftp://example.com/bad.mp3");
    assert.strictEqual(invalid.state, "unknown");
    assert.strictEqual(invalid.ok, false);
    assert.strictEqual(invalid.title, "Некорректный адрес потока");
    assert.strictEqual(FakeAudio.instances.length, 0, "невалидный URL не проверяется");

    const empty = await MR.radioSearch.probeSource("   ");
    assert.strictEqual(empty.state, "unknown");
    assert.strictEqual(FakeAudio.instances.length, 0);
  });

  await test("probeSource: отмена вызывающего не портит общую пробу; кеш и refresh", async () => {
    FakeAudio.instances = [];
    const url = "https://example.com/single-cache.mp3";
    const controller = new AbortController();
    const first = MR.radioSearch.probeSource(url, { signal: controller.signal });
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 1);
    const audio = FakeAudio.instances[0];

    controller.abort();
    const cancelled = await first;
    assert.strictEqual(cancelled.aborted, true, "отменённый вызывающий получил «отменено»");

    // Общая проба продолжает работу и кешируется — отмена одного вызывающего
    // не должна валить проверку для формы/поиска.
    audio.emit("loadedmetadata");
    await sleep(5);

    const cached = await MR.radioSearch.probeSource(url);
    assert.strictEqual(cached.state, "online", JSON.stringify(cached));
    assert.strictEqual(FakeAudio.instances.length, 1, "повторный вызов берёт кеш");

    const freshPromise = MR.radioSearch.probeSource(url, { refresh: true });
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 2, "refresh не берёт кеш");
    FakeAudio.instances[1].emit("error");
    const fresh = await freshPromise;
    assert.strictEqual(fresh.state, "offline", JSON.stringify(fresh));
  });

  await test("dispose разрешает ожидающие пробы и не ломает идущие", async () => {
    FakeAudio.instances = [];
    const records = [];
    for (let i = 0; i < 6; i += 1) {
      records.push(recordWith([{ url: "https://example.com/q" + i + ".mp3", bitrate: 128 }]));
    }
    const promises = records.map((record) => MR.radioSearch.probeStation(record));
    await sleep(5);
    // Пул ≤4: четыре пробы идут, две ждут в очереди.
    assert.strictEqual(FakeAudio.instances.length, 4);

    const settled = Promise.all(promises);
    MR.radioSearch.dispose();
    // Идущие пробы завершаются штатно.
    FakeAudio.instances.slice().forEach((audio) => audio.emit("loadedmetadata"));

    const results = await Promise.race([
      settled,
      sleep(200).then(() => { throw new Error("пробы не разрешились после dispose"); }),
    ]);
    const abortedCount = results.filter((item) => item.aborted === true).length;
    const onlineCount = results.filter((item) => item.state === "online").length;
    assert.strictEqual(abortedCount, 2, "две ожидающие пробы отменены");
    assert.strictEqual(onlineCount, 4, "четыре идущие завершились");
  });

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
