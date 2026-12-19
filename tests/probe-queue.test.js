/**
 * tests/probe-queue.test.js — очередь проб поиска станций (A12, A13).
 * Запуск: node tests/probe-queue.test.js
 *
 * A12 «Освобождать очередь проб после отмены поиска»:
 *  - отменённая ещё не запущенная проба снимается с очереди и не тратит слот;
 *  - первый освободившийся слот достаётся новому поиску, а не мёртвому URL;
 *  - если карточки из двух запросов ждут один URL, отмена первой не лишает
 *    вторую результата (общая проба остаётся в очереди и завершается).
 *
 * A13 «Изолировать пробы до и после перезапуска сервиса»:
 *  - после dispose → init пробы прошлой сессии не переиспользуются;
 *  - в кеше остаётся результат новой пробы, а не старой;
 *  - старая завершившаяся проба не удаляет новую активную запись из
 *    probePending (новый вызов делит активную пробу, а не плодит третью);
 *  - ожидающие в очереди получают отмену, идущие досчитывают до ответа.
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера (как в tests/probe.test.js) --- */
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

/* Проба «висит», пока тест не эмитит событие вручную — так контролируются
 * и задержанный успех, и порядок освобождения слотов пула. */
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
  return FakeAudio.instances.filter((item) => item.src === url);
}

function recordWith(url) {
  return { name: "Проба", sources: [{ url: url, bitrate: 128 }] };
}

/** Завершает все висящие пробы, чтобы не оставлять таймауты и хвосты. */
async function settleAll() {
  for (let round = 0; round < 3; round += 1) {
    const rest = FakeAudio.instances.slice();
    if (!rest.length) break;
    rest.forEach((audio) => audio.emit("error"));
    await sleep(10);
  }
}

/** Чистая сессия сервиса: гасим хвосты, переоткрываем, обнуляем журнал. */
async function freshService() {
  MR.radioSearch.dispose();
  await settleAll();
  MR.radioSearch.init();
  FakeAudio.instances = [];
}

(async () => {
  console.log("\nA12: освобождение очереди после отмены поиска");

  await test("после отмены поиска A первый свободный слот достаётся поиску B", async () => {
    await freshService();
    const acA = new AbortController();
    const urlsA = [];
    for (let i = 0; i < 6; i += 1) urlsA.push("https://example.com/a12-a" + i + ".mp3");
    const callsA = urlsA.map((url) =>
      MR.radioSearch.probeStation(recordWith(url), { signal: acA.signal }));
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 4, "поиск A занял весь пул, хвост в очереди");

    acA.abort();
    const settledA = await Promise.all(callsA);
    assert.strictEqual(settledA.every((item) => item.aborted === true), true,
      "все вызовы A получили отмену");
    assert.strictEqual(FakeAudio.instances.length, 4, "идущие пробы A не обрываются");

    // B стартует, пока слоты ещё заняты брошенными пробами A.
    const urlsB = [
      "https://example.com/a12-b0.mp3",
      "https://example.com/a12-b1.mp3",
      "https://example.com/a12-b2.mp3",
    ];
    const callsB = urlsB.map((url) => MR.radioSearch.probeStation(recordWith(url)));
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 4, "B ждёт свободный слот");
    assert.strictEqual(audioFor(urlsA[4]).length + audioFor(urlsA[5]).length, 0,
      "хвост очереди A снят с очереди после отмены");

    // Первый освободившийся слот — первому URL поиска B.
    FakeAudio.instances[0].emit("loadedmetadata");
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 5, "слот отдан B, а не мёртвому URL из A");
    assert.strictEqual(audioFor(urlsB[0]).length, 1);

    FakeAudio.instances[1].emit("loadedmetadata");
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 6);
    assert.strictEqual(audioFor(urlsB[1]).length, 1);

    FakeAudio.instances[2].emit("loadedmetadata");
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 7);
    assert.strictEqual(audioFor(urlsB[2]).length, 1);

    FakeAudio.instances.slice(4).forEach((audio) => audio.emit("loadedmetadata"));
    const settledB = await Promise.all(callsB);
    assert.strictEqual(settledB.every((item) => item.state === "online"), true,
      JSON.stringify(settledB));
  });

  await test("общая проба в очереди переживает отмену первой карточки", async () => {
    await freshService();
    for (let i = 0; i < 4; i += 1) {
      MR.radioSearch.probeSource("https://example.com/a12-blk" + i + ".mp3");
    }
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 4, "пул занят висящими пробами");

    const shared = "https://example.com/a12-shared.mp3";
    const acA = new AbortController();
    const acB = new AbortController();
    const callA = MR.radioSearch.probeStation(recordWith(shared), { signal: acA.signal });
    const callB = MR.radioSearch.probeStation(recordWith(shared), { signal: acB.signal });
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 4, "общий URL ждёт в очереди, дубля нет");

    acA.abort();
    const ra = await callA;
    assert.strictEqual(ra.aborted, true, "первая карточка получила отмену");
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 4, "общая проба осталась в очереди");

    FakeAudio.instances[0].emit("loadedmetadata");
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 5, "общая проба стартовала в свободном слоте");
    const sharedAudios = audioFor(shared);
    assert.strictEqual(sharedAudios.length, 1, "одна общая проба на URL");
    sharedAudios[0].emit("loadedmetadata");
    const rb = await callB;
    assert.strictEqual(rb.state, "online", JSON.stringify(rb));
    assert.strictEqual(rb.aborted, undefined, "вторая карточка получила результат, не отмену");
  });

  await test("не запущенная проба без подписчиков не тратит слот", async () => {
    await freshService();
    for (let i = 0; i < 4; i += 1) {
      MR.radioSearch.probeSource("https://example.com/a12-blk2-" + i + ".mp3");
    }
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 4, "пул занят");

    const dead = "https://example.com/a12-dead.mp3";
    const ac = new AbortController();
    const call = MR.radioSearch.probeSource(dead, { signal: ac.signal });
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 4, "мёртвый URL ждёт в очереди");

    ac.abort();
    const r = await call;
    assert.strictEqual(r.aborted, true);

    FakeAudio.instances[0].emit("loadedmetadata");
    await sleep(5);
    assert.strictEqual(audioFor(dead).length, 0, "мёртвый URL не стартовал в свободный слот");
    assert.strictEqual(FakeAudio.instances.length, 4, "слот не потрачен");
  });

  console.log("\nA13: изоляция проб при перезапуске сервиса");

  await test("после dispose→init старая проба не удаляет новую активную", async () => {
    await freshService();
    const url = "https://example.com/a13-restart.mp3";
    const callX = MR.radioSearch.probeSource(url);
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 1);
    const oldAudio = FakeAudio.instances[0];

    MR.radioSearch.dispose();
    MR.radioSearch.init();

    const callY = MR.radioSearch.probeSource(url);
    await sleep(5);
    assert.strictEqual(audioFor(url).length, 2, "новая проба того же URL создана заново");
    const newAudio = audioFor(url).filter((audio) => audio !== oldAudio)[0];

    // Старая проба завершается, пока новая ещё идёт.
    oldAudio.emit("loadedmetadata");
    const rx = await callX;
    assert.strictEqual(rx.state, "online", JSON.stringify(rx) + " — досчитавшая проба отдала ответ");

    // Старый обработчик не удалил новую активную пробу: новый вызов делит её.
    const callZ = MR.radioSearch.probeSource(url);
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 2, "третьей пробы нет — активная переиспользована");
    assert.strictEqual(audioFor(url).length, 1, "активная проба одна — новая, старая уже очищена");

    newAudio.emit("error");
    const settled = await Promise.all([callY, callZ]);
    assert.strictEqual(settled[0].state, "offline", JSON.stringify(settled[0]));
    assert.strictEqual(settled[1].state, "offline", JSON.stringify(settled[1]));

    // В кеше остался результат новой пробы (offline), а не старой (online).
    const cached = await MR.radioSearch.probeSource(url);
    assert.strictEqual(cached.state, "offline", JSON.stringify(cached));
    assert.strictEqual(FakeAudio.instances.length, 2, "кеш новой сессии работает без новой пробы");  });

  await test("кеш прошлой сессии не переживает dispose→init", async () => {
    await freshService();
    const blkUrls = [0, 1, 2].map((i) => "https://example.com/a13-blk" + i + ".mp3");
    blkUrls.forEach((url) => MR.radioSearch.probeSource(url));
    const url = "https://example.com/a13-cache.mp3";
    const queuedUrl = "https://example.com/a13-queued.mp3";
    const callRunning = MR.radioSearch.probeSource(url);
    const callQueued = MR.radioSearch.probeSource(queuedUrl);
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 4, "три блокера и одна идущая проба");
    assert.strictEqual(audioFor(queuedUrl).length, 0, "пятая проба ждёт в очереди");

    MR.radioSearch.dispose();
    const rq = await callQueued;
    assert.strictEqual(rq.aborted, true, "ожидающая в очереди проба отменена");
    MR.radioSearch.init();
    assert.strictEqual(audioFor(queuedUrl).length, 0, "отменённая проба не стартует после init");

    // Старые пробы досчитывают: их результаты не должны попасть в кеш новой сессии.
    FakeAudio.instances.slice().forEach((audio) => audio.emit("loadedmetadata"));
    const rr = await callRunning;
    assert.strictEqual(rr.state, "online", "идущая до перезапуска проба досчитала до ответа");
    await sleep(5);

    // Новая проба того же URL не берёт «online» из кеша прошлой сессии.
    const fresh = MR.radioSearch.probeSource(url);
    await sleep(5);
    assert.strictEqual(FakeAudio.instances.length, 5, "кеш прошлой сессии изолирован — запущена новая проба");
    audioFor(url)[0].emit("error");
    const rf = await fresh;
    assert.strictEqual(rf.state, "offline", JSON.stringify(rf));

    const cached = await MR.radioSearch.probeSource(url);
    assert.strictEqual(cached.state, "offline", "в кеше остался результат новой пробы");
    assert.strictEqual(FakeAudio.instances.length, 5, "повторный вызов берёт кеш, без новой пробы");
  });

  await settleAll();

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
