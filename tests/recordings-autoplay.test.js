/**
 * tests/recordings-autoplay.test.js — режимы прослушивания архива записей:
 * автопродолжение (next), автоповтор (repeat) и обычный off.
 *
 * Запуск: node tests/recordings-autoplay.test.js
 *
 * Проверяется:
 *  - ui.recordingsMode: дефолт, hydrate/мусор, serialize/export, reload;
 *  - setRecordingsMode: валидация, событие ui и запись только при изменении;
 *  - кнопки #recordings-autoplay/#recordings-repeat и команды
 *    recordings:autoplay / recordings:repeat (взаимоисключение, aria/title,
 *    синхронизация по событию ui);
 *  - pickNextEntry: видимый (отфильтрованный/отсортированный) список,
 *    последняя запись, отсутствующая текущая запись;
 *  - ended: repeat → та же карточка с начала через startPlayback; next →
 *    следующая видимая через ленивый get(id) → startPlayback; off и
 *    отсутствие следующей → сброс и stopPlayback без тоста.
 */
"use strict";

const path = require("path");
const assert = require("assert");
const harness = require("./_harness.js");

const ROOT = path.join(__dirname, "..");
const realSetImmediate = setImmediate;

global.URL.createObjectURL = function () { return "blob:fake"; };
global.URL.revokeObjectURL = function () {};

const PANEL_HTML = [
  '<div id="panel-recordings">',
  '<div class="recordings-head"><div>',
  '<h2 class="section-title">Записи эфира</h2>',
  '</div><div class="recordings-head__actions">',
  '<button class="icon-btn icon-btn--sm" type="button" id="recordings-autoplay" ',
  'data-command="recordings:autoplay" aria-pressed="false" ',
  'aria-label="Автопродолжение: выключено" title="Автопродолжение: выключено">⏭</button>',
  '<button class="icon-btn icon-btn--sm" type="button" id="recordings-repeat" ',
  'data-command="recordings:repeat" aria-pressed="false" ',
  'aria-label="Автоповтор: выключено" title="Автоповтор: выключено">↻</button>',
  '<span class="toolbar__count" id="recordings-usage" hidden></span>',
  '<span class="toolbar__count" id="recordings-count">0 записей</span>',
  '<button class="btn btn-outline btn-sm" type="button" id="recordings-clear" hidden>Очистить всё</button>',
  '</div></div>',
  '<p class="recordings-fallback" id="recordings-fallback" hidden></p>',
  '<p class="recordings-loading" id="recordings-loading" hidden></p>',
  '<div class="recordings-toolbar">',
  '<input type="search" id="rec-search" />',
  '<select id="rec-sort"><option value="date">date</option><option value="size">size</option></select>',
  '<span class="toolbar__count" id="rec-found" hidden></span>',
  '</div>',
  '<ul class="recordings-list" id="recordings-list"></ul>',
  '<div class="empty-state" id="recordings-empty" hidden>',
  '<p class="empty-state__title">Архив пока пуст</p>',
  '<p class="empty-state__text">Включите радио и нажмите ⏺ в плеере — запись появится здесь.</p>',
  '</div></div>',
].join("");

const CORE_MODULES = [
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/backgrounds.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/core/lifecycle.js",
];

const ARCHIVE = [
  { id: "r1", stationId: "fip", stationName: "FIP", title: "", createdAt: 3000, durationMs: 5000, mimeType: "audio/webm", size: 12 },
  { id: "r2", stationId: "jazz", stationName: "Jazz", title: "Вечерний эфир", createdAt: 2000, durationMs: 6000, mimeType: "audio/webm", size: 2048 },
  { id: "r3", stationId: "lofi", stationName: "Lofi", title: "", createdAt: 1000, durationMs: 7000, mimeType: "audio/webm", size: 512 },
];

const FAKE_BLOB = { size: 12 };

function settle() {
  return new Promise(function (resolve) { realSetImmediate(resolve); });
}

async function idle() {
  await settle();
  await settle();
}

/** Минимальное окружение core/* без DOM-лейаута (как в store-тестах). */
function bootCore(options) {
  const opts = options || {};
  harness.installGlobals(opts.html ? { html: opts.html } : undefined);
  delete global.MR;
  harness.loadModules(CORE_MODULES, { fresh: true });
  const MR = global.MR;
  MR.store.init();
  return { MR: MR, store: MR.store };
}

function createCommands() {
  const map = new Map();
  return {
    register: function (name, fn) { map.set(name, fn); },
    run: function (name, arg) {
      const fn = map.get(name);
      return fn ? fn(arg || {}) : undefined;
    },
    has: function (name) { return map.has(name); },
  };
}

/** Заглушка A1-арбитража: служба сама запускает/останавливает <audio>. */
function createRecorder() {
  const rec = {
    playback: null,
    starts: [],
    stops: 0,
    startPlayback: function (audio) {
      if (rec.playback && rec.playback !== audio) {
        rec.playback.pause();
      }
      rec.playback = audio;
      rec.starts.push(audio);
      const started = audio.play();
      if (started && typeof started.catch === "function") {
        started.catch(function () {});
      }
      return true;
    },
    stopPlayback: function () {
      rec.stops += 1;
      if (rec.playback) {
        rec.playback.pause();
        rec.playback = null;
      }
    },
    isPlaybackActive: function () {
      return Boolean(rec.playback && !rec.playback.paused);
    },
    getPlaybackAudio: function () { return rec.playback; },
  };
  return rec;
}

function patchAudio(audio) {
  if (audio._autoplayPatched) return audio;
  audio._autoplayPatched = true;
  audio.paused = true;
  audio.currentTime = 0;
  audio.duration = NaN;
  audio.playbackRate = 1;
  audio.play = function () {
    audio.paused = false;
    audio.dispatchEvent({ type: "play" });
    return Promise.resolve();
  };
  audio.pause = function () {
    if (audio.paused) return;
    audio.paused = true;
    audio.dispatchEvent({ type: "pause" });
  };
  audio.load = function () {};
  return audio;
}

async function bootUI(options) {
  const opts = options || {};
  const app = bootCore({ html: PANEL_HTML });
  const MR = app.MR;
  const store = app.store;

  app.commands = createCommands();
  MR.commands = app.commands;
  MR.toast = { info: function () {}, success: function () {}, warning: function () {}, error: function () {} };
  MR.modal = { confirm: function () { return Promise.resolve(false); }, open: function () {}, close: function () {} };

  const archive = (opts.archive || ARCHIVE).map(function (entry) { return Object.assign({}, entry); });
  app.archive = archive;
  app.getCalls = [];
  app.listCalls = 0;
  MR.recordings = {
    list: function () {
      app.listCalls += 1;
      return Promise.resolve(archive.map(function (entry) { return Object.assign({}, entry); }));
    },
    get: function (id) {
      app.getCalls.push(id);
      const found = archive.find(function (entry) { return entry.id === id; });
      return Promise.resolve(found ? Object.assign({}, found, { blob: FAKE_BLOB }) : null);
    },
    rename: function () { return Promise.resolve({ ok: true }); },
    remove: function () { return Promise.resolve({ ok: true }); },
    clear: function () { return Promise.resolve({ ok: true }); },
    isPersistent: function () { return Promise.resolve(true); },
    getUsage: function () { return Promise.resolve({ supported: false, usedBytes: 0, quotaBytes: 0 }); },
    fileName: function () { return "multiradio-x.webm"; },
  };

  app.rec = createRecorder();
  MR.recorder = app.rec;
  store.setView("recordings");

  harness.loadModules(["js/ui/recordings.js"], { fresh: true });
  app.ui = MR.recordingsUI;
  app.ui.init();
  await idle();

  app.allCards = function () {
    return Array.from(document.querySelectorAll(".record-card"));
  };
  app.cards = function () {
    return app.allCards().filter(function (card) { return card.parentNode && !card.hidden; });
  };
  app.allCards().forEach(function (card) {
    patchAudio(card.querySelector("audio"));
  });
  return app;
}

function buttons() {
  return {
    autoplay: document.getElementById("recordings-autoplay"),
    repeat: document.getElementById("recordings-repeat"),
  };
}

function cardFor(id) {
  const list = document.getElementById("recordings-list");
  const card = list.querySelector('[data-record-id="' + id + '"]');
  assert.ok(card, "карточка " + id + " есть в списке");
  return card;
}

function audioOf(card) { return card.querySelector("audio"); }
function toggleOf(card) { return card.querySelector(".record-card__toggle"); }
function searchOf(card) { return card.querySelector(".record-card__seek"); }
function timeOf(card) { return card.querySelector(".record-card__time"); }

function visibleIds(app) {
  return app.cards().map(function (card) { return card.dataset.recordId; });
}

async function press(card) {
  toggleOf(card).dispatchEvent({ type: "click" });
  await idle();
}

function endAudio(audio) {
  audio.paused = true;
  audio.dispatchEvent({ type: "pause" });
  audio.dispatchEvent({ type: "ended" });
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

async function main() {
  console.log("Режимы прослушивания архива записей");

  await test("ui.recordingsMode: дефолт off, hydrate/мусор, serialize/export/reload", function () {
    const app = bootCore();
    const store = app.store;

    assert.strictEqual(store.state.ui.recordingsMode, "off", "дефолт — off");

    store.hydrate({ ui: { recordingsMode: "next" } });
    assert.strictEqual(store.state.ui.recordingsMode, "next");
    assert.strictEqual(store.serialize().ui.recordingsMode, "next");
    assert.strictEqual(store.exportData().ui.recordingsMode, "next");

    store.hydrate({ ui: { recordingsMode: "repeat" } });
    assert.strictEqual(store.state.ui.recordingsMode, "repeat");

    store.hydrate({ ui: { recordingsMode: "мусор" } });
    assert.strictEqual(store.state.ui.recordingsMode, "off", "мусор → off");

    store.hydrate({ ui: { recordingsMode: 42 } });
    assert.strictEqual(store.state.ui.recordingsMode, "off", "не строка → off");

    store.hydrate({ ui: {} });
    assert.strictEqual(store.state.ui.recordingsMode, "off", "старый снимок → off");

    store.hydrate({ ui: { recordingsMode: "next" } });
    const snapshot = store.serialize();
    const reloaded = bootCore();
    reloaded.store.hydrate(snapshot);
    assert.strictEqual(reloaded.store.state.ui.recordingsMode, "next", "reload из снимка");
  });

  await test("setRecordingsMode: валидирует, эмитит ui и сохраняет только при изменении", function () {
    const app = bootCore();
    const store = app.store;
    const events = [];
    const off = store.on("ui", function () { events.push(store.state.ui.recordingsMode); });

    assert.strictEqual(store.setRecordingsMode("next"), "next");
    assert.strictEqual(store.state.ui.recordingsMode, "next");
    assert.deepStrictEqual(events, ["next"], "одно событие ui при изменении");

    assert.strictEqual(store.setRecordingsMode("next"), "next");
    assert.deepStrictEqual(events, ["next"], "то же значение — без события ui");
    assert.strictEqual(store.setRecordingsMode("bogus"), "next", "мусор возвращает текущий");
    assert.strictEqual(store.state.ui.recordingsMode, "next");
    assert.deepStrictEqual(events, ["next"], "мусор — без события ui");

    assert.strictEqual(store.setRecordingsMode("repeat"), "repeat");
    assert.deepStrictEqual(events, ["next", "repeat"]);
    assert.strictEqual(store.serialize().ui.recordingsMode, "repeat");
    off();

    // save: без изменения режима debounce-запись не планируется, изменение —
    // попадает в localStorage после debounce.
    const key = app.MR.config.storageKey;
    harness.flushTimers(400);
    global.localStorage.removeItem(key);
    store.setRecordingsMode("repeat");
    harness.flushTimers(400);
    assert.strictEqual(global.localStorage.getItem(key), null, "без изменения — без записи");

    store.setRecordingsMode("off");
    harness.flushTimers(400);
    const saved = JSON.parse(global.localStorage.getItem(key));
    assert.strictEqual(saved.ui.recordingsMode, "off", "изменение сохраняется в снимок");
  });

  await test("кнопки режима: init, aria/title, команды и взаимоисключение", async function () {
    const app = await bootUI();
    const btns = buttons();

    assert.strictEqual(btns.autoplay.getAttribute("type"), "button");
    assert.strictEqual(btns.repeat.getAttribute("type"), "button");
    assert.strictEqual(btns.autoplay.getAttribute("data-command"), "recordings:autoplay");
    assert.strictEqual(btns.repeat.getAttribute("data-command"), "recordings:repeat");
    assert.ok(String(btns.autoplay.className).indexOf("icon-btn--sm") !== -1);
    assert.ok(String(btns.repeat.className).indexOf("icon-btn--sm") !== -1);
    assert.strictEqual(app.store.state.ui.recordingsMode, "off");
    assert.strictEqual(btns.autoplay.getAttribute("aria-pressed"), "false");
    assert.strictEqual(btns.repeat.getAttribute("aria-pressed"), "false");
    assert.strictEqual(btns.autoplay.getAttribute("aria-label"), "Автопродолжение: выключено");
    assert.strictEqual(btns.autoplay.getAttribute("title"), "Автопродолжение: выключено");
    assert.strictEqual(btns.repeat.getAttribute("aria-label"), "Автоповтор: выключено");
    assert.strictEqual(btns.repeat.getAttribute("title"), "Автоповтор: выключено");
    assert.ok(app.commands.has("recordings:autoplay"));
    assert.ok(app.commands.has("recordings:repeat"));

    app.commands.run("recordings:autoplay");
    assert.strictEqual(app.store.state.ui.recordingsMode, "next");
    assert.strictEqual(btns.autoplay.getAttribute("aria-pressed"), "true");
    assert.strictEqual(btns.autoplay.getAttribute("aria-label"), "Автопродолжение: включено");
    assert.strictEqual(btns.autoplay.getAttribute("title"), "Автопродолжение: включено");
    assert.strictEqual(btns.repeat.getAttribute("aria-pressed"), "false");

    app.commands.run("recordings:repeat");
    assert.strictEqual(app.store.state.ui.recordingsMode, "repeat");
    assert.strictEqual(btns.repeat.getAttribute("aria-pressed"), "true");
    assert.strictEqual(btns.repeat.getAttribute("aria-label"), "Автоповтор: включено");
    assert.strictEqual(btns.repeat.getAttribute("title"), "Автоповтор: включено");
    assert.strictEqual(btns.autoplay.getAttribute("aria-pressed"), "false", "режимы взаимоисключающие");
    assert.strictEqual(btns.autoplay.getAttribute("aria-label"), "Автопродолжение: выключено");

    app.commands.run("recordings:repeat");
    assert.strictEqual(app.store.state.ui.recordingsMode, "off");
    assert.strictEqual(btns.repeat.getAttribute("aria-pressed"), "false");
    assert.strictEqual(btns.repeat.getAttribute("aria-label"), "Автоповтор: выключено");

    app.store.setRecordingsMode("repeat");
    assert.strictEqual(btns.repeat.getAttribute("aria-pressed"), "true", "синхронизация по ui");
    app.commands.run("recordings:autoplay");
    assert.strictEqual(app.store.state.ui.recordingsMode, "next");
    assert.strictEqual(btns.autoplay.getAttribute("aria-pressed"), "true");
    assert.strictEqual(btns.repeat.getAttribute("aria-pressed"), "false", "repeat снят");
  });

  await test("pickNextEntry: видимый порядок, последняя → null, отсутствующая → первая", async function () {
    const app = await bootUI();
    const ui = app.ui;
    const ids = function (list) { return list.map(function (entry) { return entry.id; }); };

    const byDate = ui.sortEntries(ui.filterEntries(ARCHIVE, ""), "date");
    assert.deepStrictEqual(ids(byDate), ["r1", "r2", "r3"]);
    assert.strictEqual(ui.pickNextEntry(byDate, "r1").id, "r2");
    assert.strictEqual(ui.pickNextEntry(byDate, "r3"), null, "последняя → null");
    assert.strictEqual(ui.pickNextEntry(byDate, "нет-такой").id, "r1", "текущей нет → первая");

    const bySize = ui.sortEntries(ui.filterEntries(ARCHIVE, ""), "size");
    assert.deepStrictEqual(ids(bySize), ["r2", "r3", "r1"], "размер меняет видимый порядок");
    assert.strictEqual(ui.pickNextEntry(bySize, "r2").id, "r3");
    assert.strictEqual(ui.pickNextEntry(bySize, "r1"), null);
    assert.strictEqual(ui.pickNextEntry(bySize, "r1"), null);

    const filtered = ui.filterEntries(ARCHIVE, "jazz");
    assert.deepStrictEqual(ids(filtered), ["r2"]);
    assert.strictEqual(ui.pickNextEntry(filtered, "r2"), null);
    assert.strictEqual(ui.pickNextEntry(filtered, "r1").id, "r2", "скрытая текущая → первая видимая");
    assert.strictEqual(ui.pickNextEntry([], "r1"), null, "пустая выдача → null");
  });

  await test("ended: repeat перезапускает ту же запись с начала через startPlayback", async function () {
    const app = await bootUI();
    app.store.setRecordingsMode("repeat");
    const card = cardFor("r1");
    const audio = audioOf(card);
    const toggle = toggleOf(card);
    const seek = searchOf(card);

    await press(card);
    assert.strictEqual(app.rec.starts.length, 1);
    assert.strictEqual(app.rec.starts[0], audio, "запуск через общий путь startPlayback");
    assert.strictEqual(toggle.getAttribute("aria-pressed"), "true");

    audio.currentTime = 5;
    audio.dispatchEvent({ type: "timeupdate" });
    assert.strictEqual(timeOf(card).textContent, "00:05 / 00:05");

    endAudio(audio);
    assert.strictEqual(audio.currentTime, 0, "repeat — та же запись с начала");
    assert.strictEqual(seek.value, "0", "ползунок сброшен");
    assert.strictEqual(timeOf(card).textContent, "00:00 / 00:05", "подпись сброшена");
    assert.strictEqual(app.rec.starts.length, 2, "startPlayback вызван повторно");
    assert.strictEqual(app.rec.starts[1], audio, "тот же Audio, второй не создан");
    assert.strictEqual(app.rec.stops, 0, "stopPlayback при repeat не вызывается");
    assert.strictEqual(toggle.getAttribute("aria-pressed"), "true", "play вернул кнопку в «пауза»");
  });

  await test("ended: next запускает следующую видимую запись с ленивой догрузкой blob", async function () {
    const app = await bootUI();
    app.store.setRecordingsMode("next");
    const sortEl = document.getElementById("rec-sort");
    sortEl.value = "size";
    sortEl.dispatchEvent({ type: "change" });
    assert.deepStrictEqual(visibleIds(app), ["r2", "r3", "r1"], "сортировка по размеру");

    const currentCard = cardFor("r2");
    const nextCard = cardFor("r3");
    const currentAudio = audioOf(currentCard);
    const nextAudio = audioOf(nextCard);

    await press(currentCard);
    assert.strictEqual(app.rec.starts[0], currentAudio);
    assert.deepStrictEqual(app.getCalls, ["r2"], "текущий blob догружен по клику");

    currentAudio.currentTime = 6;
    currentAudio.dispatchEvent({ type: "timeupdate" });
    endAudio(currentAudio);
    await idle();

    assert.deepStrictEqual(app.getCalls, ["r2", "r3"], "следующий blob догружен лениво ensureBlob");
    assert.strictEqual(app.rec.starts.length, 2, "startPlayback следующей записи");
    assert.strictEqual(app.rec.starts[1], nextAudio, "запущена именно следующая видимая запись");
    assert.strictEqual(app.rec.stops, 0, "stopPlayback при переходе не вызывается");
    assert.strictEqual(currentAudio.currentTime, 0, "прошлая карточка сброшена в начало");
    assert.strictEqual(toggleOf(currentCard).getAttribute("aria-pressed"), "false", "прошлая карточка — пауза");
    assert.strictEqual(toggleOf(nextCard).getAttribute("aria-pressed"), "true", "следующая карточка играет");
    assert.strictEqual(app.cards().length, 3, "список не пересоздавался");
    assert.strictEqual(cardFor("r2"), currentCard, "узел прошлой карточки тот же");
  });

  await test("ended: next без следующей (последняя/пустая выдача) — штатный off-сброс без тоста", async function () {
    const app = await bootUI();
    app.store.setRecordingsMode("next");
    const sortEl = document.getElementById("rec-sort");
    sortEl.value = "size";
    sortEl.dispatchEvent({ type: "change" });

    const notices = [];
    app.store.on("notice", function (notice) { notices.push(notice); });

    const lastCard = cardFor("r1");
    const lastAudio = audioOf(lastCard);
    await press(lastCard);
    lastAudio.currentTime = 5;
    lastAudio.dispatchEvent({ type: "timeupdate" });
    endAudio(lastAudio);
    await idle();

    assert.strictEqual(app.rec.starts.length, 1, "следующая не запускается");
    assert.strictEqual(app.rec.stops, 1, "штатный stopPlayback");
    assert.strictEqual(lastAudio.currentTime, 0, "позиция сброшена");
    assert.strictEqual(searchOf(lastCard).value, "0", "seek сброшен");
    assert.strictEqual(toggleOf(lastCard).getAttribute("aria-pressed"), "false");
    assert.strictEqual(notices.length, 0, "без тоста");
  });

  await test("ended: off сбрасывает и останавливает; next при скрытой текущей берёт первую видимую", async function () {
    const app = await bootUI();
    const offCard = cardFor("r1");
    const offAudio = audioOf(offCard);
    await press(offCard);
    offAudio.currentTime = 5;
    offAudio.dispatchEvent({ type: "timeupdate" });
    endAudio(offAudio);
    assert.strictEqual(offAudio.currentTime, 0, "off — позиция 0");
    assert.strictEqual(searchOf(offCard).value, "0", "off — seek 0");
    assert.strictEqual(app.rec.starts.length, 1, "off не перезапускает");
    assert.strictEqual(app.rec.stops, 1, "off — stopPlayback");
    assert.strictEqual(toggleOf(offCard).getAttribute("aria-pressed"), "false");

    // Текущая запись скрыта поиском: next должен взять первую видимую.
    const app2 = await bootUI();
    app2.store.setRecordingsMode("next");
    const currentCard = cardFor("r1");
    const currentAudio = audioOf(currentCard);
    await press(currentCard);
    const searchEl = document.getElementById("rec-search");
    searchEl.value = "jazz";
    searchEl.dispatchEvent({ type: "input" });
    harness.flushTimers(200);
    assert.deepStrictEqual(visibleIds(app2), ["r2"], "поиск скрыл текущую запись");

    endAudio(currentAudio);
    await idle();
    assert.strictEqual(app2.rec.starts.length, 2);
    assert.strictEqual(app2.rec.starts[1], audioOf(cardFor("r2")), "первая видимая запись");
    assert.deepStrictEqual(app2.getCalls, ["r1", "r2"], "blob следующей догружен");
  });

  console.log("");
  if (failures.length) {
    console.log("Провалено: " + failures.length + " из " + (passed + failures.length));
    failures.forEach(function (item) {
      console.log("\n" + item.name + "\n" + (item.error.stack || item.error));
    });
    process.exit(1);
  }
  console.log("Все проверки пройдены: " + passed + "/" + passed);
}

main().catch(function (error) {
  console.error(error.stack || error);
  process.exit(1);
});
