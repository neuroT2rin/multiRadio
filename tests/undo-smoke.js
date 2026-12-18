/**
 * tests/undo-smoke.js — отмена удаления станции и группы в Chrome (CDP).
 * Запуск: node tests/undo-smoke.js <url> <ws-endpoint>
 *
 * Проверяет: после удаления станции тост предлагает «Вернуть», клик
 * возвращает станцию с тем же id, группой и ★; то же для удалённой группы.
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
    MR.store.clearFilters();
  })()`);
  await sleep(250);

  // Станция в группе и в избранном; удаляем через форму и подтверждение.
  results.stationBefore = await evaluate(`(() => {
    const added = MR.store.addStation({
      name: "Отменяемая",
      genre: "Test",
      emoji: "📻",
      sources: [{ url: "https://example.com/undo-station.mp3", bitrate: 128 }],
    });
    const station = added.station;
    const group = MR.store.addGroup({ name: "Группа для отмены", stationIds: [station.id] }).group;
    MR.store.toggleFavorite(station.id);
    MR.commands.run("station:edit", { dataset: { stationId: station.id } });
    window.__undoStationId = station.id;
    window.__undoGroupId = group.id;
    return { id: station.id, groupId: group.id, stations: MR.store.state.stations.length };
  })()`);
  await sleep(250);
  await evaluate(`document.querySelector("#station-delete").click()`);
  await sleep(250);
  results.confirmOpened = await evaluate(`!document.querySelector("#modal-confirm").hidden`);
  await evaluate(`document.querySelector("#confirm-ok").click()`);
  await sleep(450);

  results.stationDeleted = await evaluate(`(() => {
    const id = window.__undoStationId;
    const action = Array.from(document.querySelectorAll(".toast__action")).pop();
    const toast = action ? action.closest(".toast") : null;
    return {
      gone: !MR.store.findStation(id),
      favorites: MR.store.state.favorites.has(id),
      inGroup: MR.store.getGroup(window.__undoGroupId).stationIds.includes(id),
      actionText: action ? action.textContent.trim() : "",
      toastText: toast ? toast.textContent : "",
    };
  })()`);

  await evaluate(`(() => {
    const action = Array.from(document.querySelectorAll(".toast__action")).pop();
    if (action) action.click();
  })()`);
  await sleep(400);

  results.stationRestored = await evaluate(`(() => {
    const id = window.__undoStationId;
    const station = MR.store.findStation(id);
    return {
      found: Boolean(station),
      name: station ? station.name : null,
      url: station ? station.sources[0].url : null,
      favorites: MR.store.state.favorites.has(id),
      inGroup: MR.store.getGroup(window.__undoGroupId).stationIds.includes(id),
      stationCount: MR.store.state.stations.length,
      toast: (document.querySelector("#toast-region .toast:last-child") || {}).textContent || "",
    };
  })()`);

  // Теперь группа: удаляем и возвращаем.
  results.groupBefore = await evaluate(`(() => {
    const group = MR.store.getGroup(window.__undoGroupId);
    MR.commands.run("group:delete", { dataset: { groupId: group.id } });
    return { id: group.id, name: group.name, members: group.stationIds.slice() };
  })()`);
  await sleep(250);
  await evaluate(`document.querySelector("#confirm-ok").click()`);
  await sleep(400);

  results.groupDeleted = await evaluate(`(() => {
    const action = Array.from(document.querySelectorAll(".toast__action")).pop();
    return {
      gone: !MR.store.getGroup(window.__undoGroupId),
      actionText: action ? action.textContent.trim() : "",
      toast: action ? action.closest(".toast").textContent : "",
    };
  })()`);

  await evaluate(`(() => {
    const action = Array.from(document.querySelectorAll(".toast__action")).pop();
    if (action) action.click();
  })()`);
  await sleep(400);

  results.groupRestored = await evaluate(`(() => {
    const group = MR.store.getGroup(window.__undoGroupId);
    return {
      found: Boolean(group),
      name: group ? group.name : null,
      members: group ? group.stationIds : [],
      toast: (document.querySelector("#toast-region .toast:last-child") || {}).textContent || "",
    };
  })()`);

  await evaluate(`(() => {
    delete window.__undoStationId;
    delete window.__undoGroupId;
    MR.store.resetAll();
    MR.store.clearFilters();
    MR.modal.closeAll();
  })()`);

  results.consoleErrors = consoleErrors;
  results.exceptions = exceptions;

  const ok =
    results.stationBefore.stations === 9 &&
    results.confirmOpened === true &&
    results.stationDeleted.gone === true &&
    results.stationDeleted.favorites === false &&
    results.stationDeleted.inGroup === false &&
    results.stationDeleted.actionText === "Вернуть" &&
    /удалена/.test(results.stationDeleted.toastText) &&
    results.stationRestored.found === true &&
    results.stationRestored.name === "Отменяемая" &&
    results.stationRestored.url === "https://example.com/undo-station.mp3" &&
    results.stationRestored.favorites === true &&
    results.stationRestored.inGroup === true &&
    results.stationRestored.stationCount === 9 &&
    /возвращена/.test(results.stationRestored.toast) &&
    results.groupBefore.members.length === 1 &&
    results.groupDeleted.gone === true &&
    results.groupDeleted.actionText === "Вернуть" &&
    /удалена/.test(results.groupDeleted.toast) &&
    results.groupRestored.found === true &&
    results.groupRestored.name === "Группа для отмены" &&
    results.groupRestored.members.length === 1 &&
    /возвращена/.test(results.groupRestored.toast) &&
    consoleErrors.length === 0 &&
    exceptions.length === 0;

  console.log(JSON.stringify(Object.assign({ ok: ok }, results), null, 2));
  ws.close();
  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error("UNDO SMOKE FAILED:", error.stack || error);
  process.exit(1);
});
