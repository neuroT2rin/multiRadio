/**
 * tests/recent-smoke.js — проверка «Недавних» в Chrome (CDP).
 * Запуск: node tests/recent-smoke.js <url> <ws-endpoint> [outDir]
 *
 * Проверяет: фильтр «Недавние», порядок по времени прослушивания, счётчик,
 * очистку истории, сочетание с группой, производительный режим, reload,
 * сохранение в localStorage и отсутствие горизонтального скролла на 390px.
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

  async function screenshot(name) {
    const result = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(shotsDir, name), Buffer.from(result.data, "base64"));
  }

  async function rows() {
    return evaluate(`Array.from(document.querySelectorAll("#stations-list .station-row"))
      .map((row) => row.dataset.stationId)`);
  }

  const results = {};

  // Чистое состояние: стандартные станции, без групп и фильтров.
  await evaluate(`(() => {
    MR.modal.closeAll();
    MR.store.resetAll();
    MR.store.setView("stations");
    MR.store.clearFilters();
  })()`);
  await sleep(250);

  results.initial = await evaluate(`(() => {
    const chip = document.querySelector("#filter-recent");
    const clear = document.querySelector("#filter-recent-clear");
    return {
      chip: Boolean(chip),
      pressed: chip && chip.getAttribute("aria-pressed"),
      clearHidden: !clear || clear.hidden,
      rows: document.querySelectorAll("#stations-list .station-row").length,
    };
  })()`);

  // Три станции были включены: FIP → DFM → Groove Salad.
  await evaluate(`(() => {
    MR.store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    MR.store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
    MR.store.setPlayback({ status: "playing", stationId: "groove-salad", isPlaying: true });
    MR.store.setPlayback({ status: "paused", stationId: "groove-salad", isPlaying: false });
    document.querySelector("#filter-recent").click();
  })()`);
  await sleep(300);

  results.filter = {
    pressed: await evaluate(`document.querySelector("#filter-recent").getAttribute("aria-pressed")`),
    rows: await rows(),
    count: await evaluate(`document.querySelector("#stations-count").textContent`),
    clearHidden: await evaluate(`document.querySelector("#filter-recent-clear").hidden`),
    recent: await evaluate(`MR.store.getRecentStations().map((s) => s.id)`),
  };
  await screenshot("recent-desktop.png");

  results.stored = await evaluate(`(() => {
    MR.store.saveNow();
    const saved = JSON.parse(localStorage.getItem(MR.config.storageKey) || "{}");
    return Array.isArray(saved.recent) ? saved.recent.map((entry) => entry.id) : null;
  })()`);

  // Повторное включение FIP поднимает её в начало «Недавних».
  await evaluate(`MR.store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true })`);
  await sleep(300);
  results.reordered = await rows();

  // «Недавние» + группа: только станции группы, но в порядке недавних.
  const groupResult = await evaluate(`(() => {
    const created = MR.store.addGroup({ name: "Тест недавних", stationIds: ["fip", "dfm"] });
    if (!created.ok) return { ok: false };
    MR.store.setFilters({ groupId: created.group.id });
    return { ok: true, groupId: created.group.id };
  })()`);
  await sleep(300);
  results.group = {
    created: groupResult.ok,
    rows: await rows(),
    count: await evaluate(`document.querySelector("#stations-count").textContent`),
  };
  await evaluate(`MR.store.setFilters({ groupId: null })`);
  await sleep(200);

  // Очистка истории: список пуст, подсказка про недавние, чип остаётся нажатым.
  await evaluate(`document.querySelector("#filter-recent-clear").click()`);
  await sleep(300);
  results.cleared = await evaluate(`(() => ({
    recent: MR.store.state.recent.length,
    rows: document.querySelectorAll("#stations-list .station-row").length,
    clearHidden: document.querySelector("#filter-recent-clear").hidden,
    pressed: document.querySelector("#filter-recent").getAttribute("aria-pressed"),
    emptyTitle: document.querySelector("#stations-empty").hidden
      ? null : document.querySelector("#stations-empty .empty-state__title").textContent,
    emptyText: document.querySelector("#stations-empty").hidden
      ? null : document.querySelector("#stations-empty .empty-state__text").textContent,
  }))()`);

  // Выключаем фильтр — снова все 8 станций.
  await evaluate(`document.querySelector("#filter-recent").click()`);
  await sleep(250);
  results.filterOff = {
    rows: (await rows()).length,
    pressed: await evaluate(`document.querySelector("#filter-recent").getAttribute("aria-pressed")`),
  };

  // Производительный режим: фильтр «Недавние» не мешает избранному.
  await evaluate(`(() => {
    MR.store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    MR.store.setPlayback({ status: "playing", stationId: "dfm", isPlaying: true });
    MR.store.toggleFavorite("groove-salad");
    MR.store.setFilters({ recentOnly: true });
    MR.store.setPerfMode(true);
  })()`);
  await sleep(300);
  results.perfMode = {
    rows: await rows(),
    favoritesOnly: await evaluate(`MR.store.state.ui.perfMode`),
  };
  await evaluate(`MR.store.setPerfMode(false); MR.store.clearFilters();`);
  await sleep(200);

  // Сохранение после reload: история восстанавливается, фильтр сбрасывается.
  await evaluate(`MR.store.saveNow()`);
  await cdp.send("Page.reload");
  await sleep(2500);
  results.reloaded = await evaluate(`({
    recent: MR.store.getRecentStations().map((s) => s.id),
    currentStationId: MR.store.getCurrentStation() ? MR.store.getCurrentStation().id : null,
    stationName: document.querySelector("#station-name").textContent,
    expectedName: (MR.store.findStation("dfm") || {}).name,
    status: MR.store.state.playback.status,
    isPlaying: MR.store.state.playback.isPlaying,
    pressed: document.querySelector("#filter-recent").getAttribute("aria-pressed"),
    rows: document.querySelectorAll("#stations-list .station-row").length,
  })`);

  // 390px: активный фильтр с кнопкой очистки не даёт горизонтального скролла.
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390, height: 844, deviceScaleFactor: 1, mobile: true,
  });
  await sleep(200);
  await evaluate(`document.querySelector("#filter-recent").click()`);
  await sleep(300);
  results.mobile = await evaluate(`(() => ({
    open: document.querySelector("#filter-recent").getAttribute("aria-pressed") === "true",
    rows: document.querySelectorAll("#stations-list .station-row").length,
    clearVisible: !document.querySelector("#filter-recent-clear").hidden,
    noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
  }))()`);
  await screenshot("recent-mobile.png");

  // Возвращаем чистоту после теста.
  await evaluate(`(() => {
    MR.store.setPerfMode(false);
    MR.store.clearFilters();
    MR.store.clearRecent();
    MR.store.resetAll();
  })()`);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
  });

  results.consoleErrors = consoleErrors;
  results.exceptions = exceptions;

  const ok =
    results.initial.chip === true &&
    results.initial.pressed === "false" &&
    results.initial.clearHidden === true &&
    results.initial.rows === 8 &&
    results.filter.pressed === "true" &&
    JSON.stringify(results.filter.rows) === JSON.stringify(["groove-salad", "dfm", "fip"]) &&
    /3 из 8/.test(results.filter.count) &&
    results.filter.clearHidden === false &&
    results.filter.recent.length === 3 &&
    JSON.stringify(results.stored) === JSON.stringify(["groove-salad", "dfm", "fip"]) &&
    JSON.stringify(results.reordered) === JSON.stringify(["fip", "groove-salad", "dfm"]) &&
    results.group.created === true &&
    JSON.stringify(results.group.rows) === JSON.stringify(["fip", "dfm"]) &&
    results.cleared.recent === 0 &&
    results.cleared.rows === 0 &&
    results.cleared.clearHidden === true &&
    results.cleared.pressed === "true" &&
    results.cleared.emptyTitle === "Недавних станций пока нет" &&
    results.filterOff.rows === 8 &&
    results.filterOff.pressed === "false" &&
    JSON.stringify(results.perfMode.rows) === JSON.stringify(["groove-salad"]) &&
    results.perfMode.favoritesOnly === true &&
    JSON.stringify(results.reloaded.recent) === JSON.stringify(["dfm", "fip"]) &&
    results.reloaded.currentStationId === "dfm" &&
    results.reloaded.stationName === results.reloaded.expectedName &&
    results.reloaded.status === "idle" &&
    results.reloaded.isPlaying === false &&
    results.reloaded.pressed === "false" &&
    results.reloaded.rows === 8 &&
    results.mobile.open === true &&
    results.mobile.rows === 2 &&
    results.mobile.clearVisible === true &&
    results.mobile.noOverflow === true &&
    consoleErrors.length === 0 &&
    exceptions.length === 0;

  console.log(JSON.stringify(Object.assign({ ok: ok }, results), null, 2));
  ws.close();
  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error("RECENT SMOKE FAILED:", error.stack || error);
  process.exit(1);
});
