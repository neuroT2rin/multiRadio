/**
 * tests/playlist-smoke.js — импорт плейлистов через drag&drop в Chrome (CDP).
 * Запуск: node tests/playlist-smoke.js <url> <ws-endpoint>
 *
 * Проверяет: M3U и PLS добавляют станции без модалки импорта, повторный
 * drop не плодит дубли, плейлист без http(s)-ссылок даёт ошибку, JSON
 * по-прежнему открывает выбор режима импорта.
 */
"use strict";

const pageUrl = process.argv[2];
const wsEndpoint = process.argv[3];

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
        exceptions.push(
          message.params.exceptionDetails.text + " " +
          (message.params.exceptionDetails.exception &&
            message.params.exceptionDetails.exception.description || "")
        );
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

async function main() {
  let endpoint = wsEndpoint;
  if (/\/devtools\/browser\//.test(endpoint)) {
    const httpBase = endpoint.replace(/^ws/, "http").replace(/\/devtools\/browser\/.*$/, "");
    const response = await fetch(httpBase + "/json/list");
    const targets = await response.json();
    const page = targets.find((target) => target.type === "page");
    if (page && page.webSocketDebuggerUrl) endpoint = page.webSocketDebuggerUrl;
  }

  const ws = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  const cdp = new CDP(ws);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
  });

  await cdp.send("Page.navigate", { url: pageUrl });
  await sleep(2500);

  async function evaluate(expression) {
    const result = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        "Eval failed: " + result.exceptionDetails.text + " :: " +
        (result.exceptionDetails.exception && result.exceptionDetails.exception.description)
      );
    }
    return result.result.value;
  }

  const results = {};

  await evaluate(`(() => {
    MR.modal.closeAll();
    MR.store.resetAll();
  })()`);
  await sleep(200);

  results.initial = await evaluate(`MR.store.state.stations.length`);

  // M3U: две станции, у второй то же имя — должно стать уникальным.
  await evaluate(`(() => {
    const content = [
      "#EXTM3U",
      "#EXTINF:-1 tvg-name=\\"Jazz, FM\\",Плейлист-рана",
      "https://example.com/playlist-one.mp3",
      "#EXTINF:-1,Плейлист-рана",
      "https://example.com/playlist-two.mp3",
    ].join("\\n");
    const dt = new DataTransfer();
    dt.items.add(new File([content], "radio.m3u", { type: "audio/x-mpegurl" }));
    document.body.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  })()`);
  await sleep(500);

  results.m3u = await evaluate(`(() => {
    const added = MR.store.state.stations.filter((station) => station.genre === "Плейлист");
    const toast = document.querySelector("#toast-region .toast:last-child");
    return {
      count: added.length,
      names: added.map((station) => station.name),
      urls: added.map((station) => station.sources[0].url),
      bitrate: added.map((station) => station.sources[0].bitrate),
      emoji: added.map((station) => station.emoji),
      total: MR.store.state.stations.length,
      importModalHidden: document.querySelector("#modal-import").hidden,
      toast: toast ? toast.textContent : "",
    };
  })()`);

  // Повторный drop того же M3U: новых станций нет, тост про коллекцию.
  await evaluate(`(() => {
    const content = "#EXTM3U\\nhttps://example.com/playlist-one.mp3\\nhttps://example.com/playlist-two.mp3\\n";
    const dt = new DataTransfer();
    dt.items.add(new File([content], "radio.m3u", { type: "audio/x-mpegurl" }));
    document.body.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  })()`);
  await sleep(450);

  results.duplicate = await evaluate(`({
    total: MR.store.state.stations.length,
    toast: (document.querySelector("#toast-region .toast:last-child") || {}).textContent || "",
  })`);

  // PLS: одна станция с названием из Title1.
  await evaluate(`(() => {
    const content = "[playlist]\\nFile1=https://example.com/pls-stream.mp3\\nTitle1=PLS станция\\nNumberOfEntries=1\\n";
    const dt = new DataTransfer();
    dt.items.add(new File([content], "radio.pls", { type: "audio/x-scpls" }));
    document.body.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  })()`);
  await sleep(450);

  results.pls = await evaluate(`(() => {
    const station = MR.store.state.stations.find((item) => item.name === "PLS станция");
    return {
      found: Boolean(station),
      url: station ? station.sources[0].url : null,
      total: MR.store.state.stations.length,
      toast: (document.querySelector("#toast-region .toast:last-child") || {}).textContent || "",
    };
  })()`);

  // Плейлист без http(s)-ссылок: ошибка, коллекция не меняется.
  await evaluate(`(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["#EXTM3U\\n#EXTINF:-1,Без ссылки\\n"], "empty.m3u", { type: "audio/x-mpegurl" }));
    document.body.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  })()`);
  await sleep(450);

  results.invalid = await evaluate(`({
    total: MR.store.state.stations.length,
    toast: (document.querySelector("#toast-region .toast:last-child") || {}).textContent || "",
  })`);

  // JSON по-прежнему открывает выбор режима импорта.
  await evaluate(`(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([JSON.stringify({ version: 2, stations: [], groups: [], favorites: [] })],
      "settings.json", { type: "application/json" }));
    document.body.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  })()`);
  await sleep(450);

  results.jsonStillWorks = await evaluate(`(() => {
    const modal = document.querySelector("#modal-import");
    const open = !modal.hidden;
    document.querySelector("#import-cancel").click();
    return { open: open, closed: modal.hidden };
  })()`);

  // Экспорт M3U: кнопки в меню и настройках, команда и содержимое списка.
  results.exportM3u = await evaluate(`(() => {
    const text = MR.playlist.toM3u(MR.store.state.stations);
    return {
      buttons: document.querySelectorAll('[data-command="playlist:export"]').length,
      menu: Boolean(document.querySelector('.nav-item[data-command="playlist:export"]')),
      registered: MR.commands.has("playlist:export"),
      header: text.startsWith("#EXTM3U\\n"),
      entries: (text.match(/#EXTINF/g) || []).length,
      stations: MR.store.state.stations.length,
    };
  })()`);

  await evaluate(`MR.store.resetAll(); MR.store.saveNow();`);

  results.consoleErrors = consoleErrors;
  results.exceptions = exceptions;

  const ok =
    results.initial === 8 &&
    results.m3u.count === 2 &&
    JSON.stringify(results.m3u.names) === JSON.stringify(["Плейлист-рана", "Плейлист-рана 2"]) &&
    JSON.stringify(results.m3u.urls) === JSON.stringify([
      "https://example.com/playlist-one.mp3",
      "https://example.com/playlist-two.mp3",
    ]) &&
    results.m3u.bitrate.every((value) => value === 0) &&
    results.m3u.emoji.every((value) => value === "🎧") &&
    results.m3u.total === 10 &&
    results.m3u.importModalHidden === true &&
    /добавлено 2/.test(results.m3u.toast) &&
    results.duplicate.total === 10 &&
    /уже есть в коллекции/.test(results.duplicate.toast) &&
    results.pls.found === true &&
    results.pls.url === "https://example.com/pls-stream.mp3" &&
    results.pls.total === 11 &&
    results.invalid.total === 11 &&
    /http\(s\)/.test(results.invalid.toast) &&
    results.jsonStillWorks.open === true &&
    results.jsonStillWorks.closed === true &&
    results.exportM3u.buttons >= 2 &&
    results.exportM3u.menu === true &&
    results.exportM3u.registered === true &&
    results.exportM3u.header === true &&
    results.exportM3u.entries === results.exportM3u.stations &&
    results.exportM3u.stations === 11 &&
    consoleErrors.length === 0 &&
    exceptions.length === 0;

  console.log(JSON.stringify(Object.assign({ ok: ok }, results), null, 2));
  ws.close();
  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error("PLAYLIST SMOKE FAILED:", error.stack || error);
  process.exit(1);
});
