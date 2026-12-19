/**
 * tests/rec-search-smoke.js — CDP-проверка поиска по архиву записей (F12).
 * Запуск: node tests/rec-search-smoke.js <url> <ws-endpoint> [outDir]
 *
 * Сценарий приёмки F12 в реальном браузере:
 *  - сохранить записи через MR.recordings.save (метаданные без blob в list());
 *  - ввод в #rec-search фильтрует карточки, счётчик «Найдено: N … · X МБ»;
 *  - во время фильтрации MR.recordings.get не вызывается (blob не читается);
 *  - звучащая запись не прерывается при вводе в поиск;
 *  - «Ничего не найдено» отличается от «Архив пока пуст»;
 *  - сортировка #rec-sort переставляет карточки.
 *
 * Скрипт не входит в tests/run-all.js (нужен Chrome с CDP).
 */
"use strict";

const fs = require("fs");
const path = require("path");

const pageUrl = process.argv[2];
const wsEndpoint = process.argv[3];
const shotsDir = process.argv[4] || path.join(__dirname, "screenshots");

fs.mkdirSync(shotsDir, { recursive: true });

const consoleErrors = [];
const exceptions = [];

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
        return;
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        consoleErrors.push(message.params.args.map((arg) => arg.value || arg.description || "").join(" "));
      }
      if (message.method === "Runtime.exceptionThrown") {
        exceptions.push(message.params.exceptionDetails.text);
      }
    });
  }

  send(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error("CDP timeout: " + method));
        }
      }, 15000);
    });
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Генерирует WAV data-URL (как в browser-smoke.js) — валидное аудио без сети. */
function makeWavDataUrl(seconds, sampleRate) {
  const total = Math.floor(seconds * sampleRate);
  const buffer = Buffer.alloc(44 + total * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + total * 2, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(total * 2, 40);
  for (let i = 0; i < total; i += 1) {
    const t = i / sampleRate;
    const sample = Math.sin(2 * Math.PI * 440 * t) * 0.2;
    buffer.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(sample * 32767))), 44 + i * 2);
  }
  return "data:audio/wav;base64," + buffer.toString("base64");
}

/** WAV-блоб заданной длительности для MR.recordings.save. */
function wavBlobSource(seconds) {
  return JSON.stringify(makeWavDataUrl(seconds, 8000));
}

async function main() {
  let endpoint = wsEndpoint;
  if (/\/devtools\/browser\//.test(endpoint)) {
    const httpBase = endpoint.replace(/^ws/, "http").replace(/\/devtools\/browser\/.*$/, "");
    const response = await fetch(httpBase + "/json/list");
    const targets = await response.json();
    const page = targets.find((t) => t.type === "page" && t.url === "about:blank") || targets.find((t) => t.type === "page");
    if (!page) throw new Error("Нет открытой страницы");
    endpoint = page.webSocketDebuggerUrl;
  }

  // Node 24: глобальный WebSocket (как в browser-smoke.js), без пакета ws.
  const ws = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  const cdp = new CDP(ws);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Page.navigate", { url: pageUrl });
  await sleep(1500);

  /** Выполнить выражение в контексте страницы и вернуть JSON-результат. */
  async function evaluate(expression) {
    const result = await cdp.send("Runtime.evaluate", {
      expression: expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error("Ошибка в странице: " + JSON.stringify(result.exceptionDetails));
    }
    return result.result.value;
  }

  const results = {};

  // Чистим архив и кладём три записи с разными названиями/станциями/размерами.
  results.seeded = await evaluate(`(async () => {
    await MR.recordings.clear();
    const makeBlob = (dataUrl) => {
      const base64 = dataUrl.split(",")[1];
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new Blob([bytes], { type: "audio/wav" });
    };
    const small = makeBlob(${wavBlobSource(0.5)});
    const medium = makeBlob(${wavBlobSource(1)});
    const large = makeBlob(${wavBlobSource(2)});
    // Уходим с вкладки: save не эмитит record:saved (это делает рекордер),
    // поэтому список перезагружаем возвращением на вкладку «Записи».
    MR.commands.run("view:stations");
    await MR.recordings.save({ stationName: "Alpha", title: "", createdAt: 3000, durationMs: 500, mimeType: "audio/wav", blob: small });
    await MR.recordings.save({ stationName: "Beta", title: "Вечерний эфир", createdAt: 2000, durationMs: 1000, mimeType: "audio/wav", blob: medium });
    await MR.recordings.save({ stationName: "Lofi", title: "", createdAt: 1000, durationMs: 2000, mimeType: "audio/wav", blob: large });
    document.querySelector("#rec-search").value = "";
    MR.commands.run("view:recordings");
    await new Promise((r) => setTimeout(r, 500));
    return {
      stored: (await MR.recordings.list()).length,
      cards: document.querySelectorAll(".record-card").length,
      view: MR.store.state.view,
    };
  })()`);

  // Счётчик вызовов get(id): фильтрация не должна читать blob.
  await evaluate(`window.__getCalls = 0; const origGet = MR.recordings.get;
    MR.recordings.get = function (id) { window.__getCalls += 1; return origGet.apply(MR.recordings, arguments); };`);

  // Ввод в поиск: остаются только подходящие записи, счётчик найденного.
  results.filtered = await evaluate(`(async () => {
    const input = document.querySelector("#rec-search");
    input.value = "alpha";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 400));
    const cards = Array.from(document.querySelectorAll(".record-card"));
    const visible = cards.filter((c) => !c.hidden);
    return {
      total: cards.length,
      visibleIds: visible.map((c) => c.dataset.recordId),
      found: document.querySelector("#rec-found").textContent,
      foundHidden: document.querySelector("#rec-found").hidden,
      emptyHidden: document.querySelector("#recordings-empty").hidden,
      getCalls: window.__getCalls,
    };
  })()`);

  // Пустая выдача: «Ничего не найдено» вместо «Архив пока пуст».
  results.nothingFound = await evaluate(`(async () => {
    const input = document.querySelector("#rec-search");
    input.value = "несуществующая";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 400));
    return {
      emptyHidden: document.querySelector("#recordings-empty").hidden,
      title: document.querySelector("#recordings-empty .empty-state__title").textContent,
      text: document.querySelector("#recordings-empty .empty-state__text").textContent,
      found: document.querySelector("#rec-found").textContent,
    };
  })()`);

  // Пустой архив: «Архив пока пуст» (после clear + перезагрузки списка).
  results.emptyArchive = await evaluate(`(async () => {
    const input = document.querySelector("#rec-search");
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await MR.recordings.clear();
    MR.recordingsUI.init === MR.recordingsUI.init;
    // Перезагружаем вкладку: выходим и возвращаемся.
    MR.commands.run("view:stations");
    MR.commands.run("view:recordings");
    await new Promise((r) => setTimeout(r, 400));
    return {
      emptyHidden: document.querySelector("#recordings-empty").hidden,
      title: document.querySelector("#recordings-empty .empty-state__title").textContent,
      count: document.querySelector("#recordings-count").textContent,
      foundHidden: document.querySelector("#rec-found").hidden,
    };
  })()`);

  // Заново наполняем архив и проверяем звучащую запись при поиске.
  results.playing = await evaluate(`(async () => {
    await MR.recordings.clear();
    const makeBlob = (dataUrl) => {
      const base64 = dataUrl.split(",")[1];
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new Blob([bytes], { type: "audio/wav" });
    };
    const small = makeBlob(${wavBlobSource(2)});
    const medium = makeBlob(${wavBlobSource(1)});
    const a = await MR.recordings.save({ stationName: "Alpha", title: "", createdAt: 3000, durationMs: 2000, mimeType: "audio/wav", blob: small });
    await MR.recordings.save({ stationName: "Beta", title: "Вечерний эфир", createdAt: 2000, durationMs: 1000, mimeType: "audio/wav", blob: medium });
    // Перезагружаем список: save сам не эмитит record:saved (это делает рекордер).
    MR.commands.run("view:stations");
    document.querySelector("#rec-search").value = "";
    MR.commands.run("view:recordings");
    await new Promise((r) => setTimeout(r, 500));

    window.__getCalls = 0;
    const card = document.querySelector('[data-record-id="' + a.entry.id + '"]');
    card.querySelector(".record-card__toggle").click();
    await new Promise((r) => setTimeout(r, 500));
    const audio = card.querySelector("audio");
    const before = { paused: audio.paused, hasSrc: Boolean(audio.src), calls: window.__getCalls };

    const input = document.querySelector("#rec-search");
    input.value = "beta";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 400));

    const cardAfter = document.querySelector('[data-record-id="' + a.entry.id + '"]');
    return {
      before,
      after: {
        paused: audio.paused,
        sameNode: cardAfter === card,
        sameAudio: cardAfter.querySelector("audio") === audio,
        hidden: cardAfter.hidden,
        calls: window.__getCalls,
      },
    };
  })()`);

  // Сортировка: карточки переставляются без пересоздания узлов.
  results.sort = await evaluate(`(async () => {
    await MR.recordings.clear();
    const makeBlob = (dataUrl) => {
      const base64 = dataUrl.split(",")[1];
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new Blob([bytes], { type: "audio/wav" });
    };
    // Свежая запись маленькая, старая — крупная: порядок даты и размера различается.
    const small = makeBlob(${wavBlobSource(0.5)});
    const large = makeBlob(${wavBlobSource(2)});
    await MR.recordings.save({ stationName: "Alpha", title: "", createdAt: 3000, durationMs: 500, mimeType: "audio/wav", blob: small });
    await MR.recordings.save({ stationName: "Beta", title: "", createdAt: 1000, durationMs: 2000, mimeType: "audio/wav", blob: large });
    MR.commands.run("view:stations");
    // Чистим поиск от прошлого этапа, иначе фильтр скроет Alpha.
    document.querySelector("#rec-search").value = "";
    MR.commands.run("view:recordings");
    await new Promise((r) => setTimeout(r, 500));

    const before = Array.from(document.querySelectorAll(".record-card")).map((c) => c.dataset.recordId);
    const nodes = Array.from(document.querySelectorAll(".record-card"));
    const sizes = {};
    (await MR.recordings.list()).forEach((item) => { sizes[item.id] = item.size; });

    const select = document.querySelector("#rec-sort");
    select.value = "size";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 100));
    const afterNodes = Array.from(document.querySelectorAll(".record-card"));
    return {
      before,
      after: afterNodes.map((c) => c.dataset.recordId),
      sizes,
      sameSet: afterNodes.length === nodes.length && afterNodes.every((n) => nodes.indexOf(n) !== -1),
    };
  })()`);

  // Визуальная проверка: панель поиска помещается в мобильную ширину
  // и в светлой теме без горизонтального скролла.
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });
  results.layoutMobile = await evaluate(`(async () => {
    MR.store.setTheme("light");
    await new Promise((r) => setTimeout(r, 300));
    const bar = document.querySelector(".recordings-toolbar");
    const input = document.querySelector("#rec-search");
    const select = document.querySelector("#rec-sort");
    const rect = bar.getBoundingClientRect();
    return {
      theme: document.documentElement.getAttribute("data-theme"),
      noOverflow: rect.width <= document.documentElement.clientWidth,
      inputWidth: Math.round(input.getBoundingClientRect().width),
      selectWidth: Math.round(select.getBoundingClientRect().width),
      selectVisible: select.getBoundingClientRect().width > 0,
      noHorizontalScroll: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    };
  })()`);

  await cdp.send("Page.screenshot", {
    format: "png",
    saveToFileName: path.join(shotsDir, "rec-search.png"),
  }).catch(() => {});
  results.consoleErrors = consoleErrors;
  results.exceptions = exceptions;

  const summary = {
    seeded: results.seeded && results.seeded.stored === 3 && results.seeded.cards === 3,
    filtered: results.filtered && results.filtered.getCalls === 0 && results.filtered.visibleIds.length === 1,
    nothingFound: results.nothingFound && results.nothingFound.title === "Ничего не найдено",
    emptyArchive: results.emptyArchive && results.emptyArchive.title === "Архив пока пуст",
    playingNotInterrupted: results.playing &&
      results.playing.before.paused === false &&
      results.playing.after.paused === false &&
      results.playing.after.sameNode === true,
    sortReorders: results.sort && results.sort.sameSet === true && results.sort.after.join() !== results.sort.before.join(),
    layoutOk: results.layoutMobile &&
      results.layoutMobile.noOverflow === true &&
      results.layoutMobile.noHorizontalScroll === true &&
      results.layoutMobile.selectVisible === true,
    noConsoleErrors: consoleErrors.length === 0,
    noExceptions: exceptions.length === 0,
  };
  results.summary = summary;

  console.log(JSON.stringify(results, null, 2));

  ws.close();
  const failed = Object.keys(summary).filter((key) => !summary[key]);
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exit(1);
});
