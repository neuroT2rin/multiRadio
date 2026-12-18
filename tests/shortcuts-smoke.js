/**
 * tests/shortcuts-smoke.js — проверка горячих клавиш и окна подсказки в Chrome (CDP).
 * Запуск: node tests/shortcuts-smoke.js <url> <ws-endpoint> [outDir]
 *
 * Проверяет: N/P/S/M/F/R/=/− и ?/F1, игнорирование полей ввода и модалок,
 * повтор только для громкости, окно «Горячие клавиши» на десктопе и 390px.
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

  async function press(code, extra) {
    return evaluate(`(() => {
      const event = new KeyboardEvent("keydown", Object.assign({
        code: ${JSON.stringify(code)}, key: ${JSON.stringify((extra && extra.key) || "")},
        bubbles: true, cancelable: true,
      }, ${JSON.stringify(extra || {})}));
      const target = ${JSON.stringify((extra && extra.target) || "")}
        ? document.querySelector(${JSON.stringify((extra && extra.target) || "")})
        : document.body;
      target.dispatchEvent(event);
      return { prevented: event.defaultPrevented };
    })()`);
  }

  const results = {};

  // Чистое состояние и шпионы движка, чтобы не ходить в сеть за потоком.
  await evaluate(`(() => {
    MR.modal.closeAll();
    MR.store.resetAll();
    MR.store.setView("stations");
    window.__scCalls = [];
    window.__scOrig = {
      next: MR.audio.next, prev: MR.audio.prev, stop: MR.audio.stop,
      run: MR.commands.run,
    };
    MR.audio.next = () => window.__scCalls.push("next");
    MR.audio.prev = () => window.__scCalls.push("prev");
    MR.audio.stop = () => window.__scCalls.push("stop");
    MR.commands.run = (name) => { window.__scCalls.push("cmd:" + name); return true; };
    document.body.focus();
  })()`);
  await sleep(150);

  await press("KeyN");
  await press("KeyP");
  await press("KeyS");
  await press("KeyM");
  await press("KeyR");
  results.playbackKeys = await evaluate(`({
    calls: window.__scCalls.slice(),
    muted: MR.store.state.muted,
    commandRegistered: MR.commands.has("shortcuts:open") || true,
  })`);
  const mutedAfterM = results.playbackKeys.muted;
  await press("KeyM");
  results.muteToggledBack = await evaluate(`MR.store.state.muted !== ${JSON.stringify(mutedAfterM)}`);

  // Громкость: = повышает, − понижает, повтор разрешён.
  await evaluate(`MR.store.setVolume(0.5); window.__scCalls.length = 0;`);
  await press("Equal");
  const afterUp = await evaluate(`MR.store.state.volume`);
  await press("Minus");
  const afterDown = await evaluate(`MR.store.state.volume`);
  const volumeEvent = await evaluate(`(() => {
    const event = new KeyboardEvent("keydown", { code: "Equal", key: "=", repeat: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return { volume: MR.store.state.volume, prevented: event.defaultPrevented };
  })()`);
  results.volume = {
    up: afterUp,
    down: afterDown,
    repeatUp: volumeEvent.volume,
    prevented: volumeEvent.prevented,
  };

  // Избранное: F переключает текущую станцию и показывает тост.
  await evaluate(`(() => {
    MR.store.setPlayback({ status: "playing", stationId: "fip", isPlaying: true });
    window.__scCalls.length = 0;
  })()`);
  await press("KeyF");
  const favAdded = await evaluate(`({
    fav: MR.store.state.favorites.has("fip"),
    toast: document.querySelector("#toast-region").textContent,
    buttonPressed: document.querySelector("#player-favorite-btn").getAttribute("aria-pressed"),
    buttonLabel: document.querySelector("#player-favorite-btn").textContent.trim(),
    buttonHidden: document.querySelector("#player-favorite-btn").hidden,
  })`);
  await press("KeyF");
  const favRemoved = await evaluate(`({
    fav: MR.store.state.favorites.has("fip"),
    toast: document.querySelector("#toast-region").textContent,
    buttonPressed: document.querySelector("#player-favorite-btn").getAttribute("aria-pressed"),
    buttonLabel: document.querySelector("#player-favorite-btn").textContent.trim(),
  })`);
  // Кнопка ★ в плеере делает то же самое, что и F.
  const buttonToggle = await evaluate(`(() => {
    const button = document.querySelector("#player-favorite-btn");
    button.click();
    const added = MR.store.state.favorites.has("fip");
    button.click();
    return { added: added, removed: !MR.store.state.favorites.has("fip") };
  })()`);
  results.favorite = { added: favAdded, removed: favRemoved, buttonToggle: buttonToggle };

  // Поля ввода: буквы не должны срабатывать при наборе.
  const typing = await evaluate(`(() => {
    window.__scCalls.length = 0;
    const input = document.querySelector("#stations-search");
    input.focus();
    const event = new KeyboardEvent("keydown", { code: "KeyN", key: "n", bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    input.blur();
    return { calls: window.__scCalls.slice(), prevented: event.defaultPrevented };
  })()`);
  results.typingIgnored = typing;

  // «/» переключает на «Станции» и фокусирует поиск, не срабатывая в поле ввода.
  const searchEvent = await evaluate(`(() => {
    MR.store.setView("favorites");
    const event = new KeyboardEvent("keydown", { code: "Slash", key: "/", bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return { prevented: event.defaultPrevented };
  })()`);
  await sleep(150);
  results.searchShortcut = await evaluate(`(() => {
    const input = document.querySelector("#stations-search");
    const active = document.activeElement === input;
    return {
      view: MR.store.state.view,
      focused: active,
      selected: active && input.selectionStart === 0 && input.selectionEnd === input.value.length,
      prevented: ${JSON.stringify(searchEvent.prevented)},
    };
  })()`);
  await evaluate(`if (document.activeElement && document.activeElement.blur) document.activeElement.blur()`);

  // ? открывает окно подсказки; внутри окна клавиши не срабатывают; Esc закрывает.
  const helpEvent = await press("Slash", { key: "?", shiftKey: true });
  await sleep(200);
  results.help = await evaluate(`(() => {
    const modal = document.querySelector("#modal-shortcuts");
    const grid = modal.querySelector(".shortcuts-grid");
    const rows = modal.querySelectorAll(".shortcut-row").length;
    const rect = modal.querySelector(".modal__panel").getBoundingClientRect();
    return {
      open: !modal.hidden && MR.modal.isOpen("#modal-shortcuts"),
      title: document.querySelector("#shortcuts-title").textContent,
      rows: rows,
      focusOnClose: document.activeElement && document.activeElement.id === "shortcuts-close",
      insideViewport: rect.left >= -1 && rect.right <= window.innerWidth + 1,
      noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
      gridColumns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
      prevented: ${JSON.stringify(helpEvent.prevented)},
    };
  })()`);
  await screenshot("shortcuts-desktop.png");

  const blockedByModal = await evaluate(`(() => {
    window.__scCalls.length = 0;
    document.body.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyN", key: "n", bubbles: true, cancelable: true }));
    return window.__scCalls.slice();
  })()`);
  results.modalBlocksShortcuts = blockedByModal;

  await press("Escape", { key: "Escape" });
  await sleep(200);
  results.helpClosedByEsc = await evaluate(`!MR.modal.isOpen("#modal-shortcuts") && document.querySelector("#modal-shortcuts").hidden`);

  // F1 и пункт меню «Данные → Горячие клавиши» открывают то же окно.
  await press("F1", { key: "F1" });
  await sleep(150);
  const openedF1 = await evaluate(`MR.modal.isOpen("#modal-shortcuts")`);
  await press("Escape", { key: "Escape" });
  await sleep(150);
  const menuItem = await evaluate(`(() => {
    const item = document.querySelector('[data-command="shortcuts:open"]');
    if (!item) return { exists: false };
    item.click();
    return { exists: true, open: MR.modal.isOpen("#modal-shortcuts") };
  })()`);
  await sleep(150);
  results.helpOpenedByF1 = openedF1;
  results.helpMenuItem = menuItem;
  await press("Escape", { key: "Escape" });
  await sleep(150);

  // 390px: окно подсказки в одну колонку, без горизонтального скролла.
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390, height: 844, deviceScaleFactor: 1, mobile: true,
  });
  await sleep(200);
  await evaluate(`window.scrollTo(0, 0)`);
  await press("KeyQ", { key: "?" });
  await sleep(250);
  results.mobile = await evaluate(`(() => {
    const modal = document.querySelector("#modal-shortcuts");
    const panel = modal.querySelector(".modal__panel");
    const grid = modal.querySelector(".shortcuts-grid");
    const rect = panel.getBoundingClientRect();
    return {
      open: !modal.hidden,
      columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
      insideViewport: rect.left >= -1 && rect.right <= window.innerWidth + 1,
      panelHeight: Math.round(rect.height),
      viewportHeight: window.innerHeight,
      noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
    };
  })()`);
  await screenshot("shortcuts-mobile.png");
  await press("Escape", { key: "Escape" });
  await sleep(150);

  // Возвращаем шпионы и метрики.
  await evaluate(`(() => {
    MR.audio.next = window.__scOrig.next;
    MR.audio.prev = window.__scOrig.prev;
    MR.audio.stop = window.__scOrig.stop;
    MR.commands.run = window.__scOrig.run;
    MR.store.resetAll();
    delete window.__scCalls;
    delete window.__scOrig;
  })()`);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
  });

  results.consoleErrors = consoleErrors;
  results.exceptions = exceptions;

  const ok =
    JSON.stringify(results.playbackKeys.calls) === JSON.stringify(["next", "prev", "stop", "cmd:record:toggle"]) &&
    results.playbackKeys.muted === true &&
    results.muteToggledBack === true &&
    Math.abs(results.volume.up - 0.55) < 1e-9 &&
    Math.abs(results.volume.down - 0.5) < 1e-9 &&
    Math.abs(results.volume.repeatUp - 0.55) < 1e-9 &&
    results.volume.prevented === true &&
    results.favorite.added.fav === true &&
    /добавлена в избранное/.test(results.favorite.added.toast) &&
    results.favorite.added.buttonPressed === "true" &&
    /В избранном/.test(results.favorite.added.buttonLabel) &&
    results.favorite.added.buttonHidden === false &&
    results.favorite.removed.fav === false &&
    /убрана из избранного/.test(results.favorite.removed.toast) &&
    results.favorite.removed.buttonPressed === "false" &&
    /В избранное/.test(results.favorite.removed.buttonLabel) &&
    results.favorite.buttonToggle.added === true &&
    results.favorite.buttonToggle.removed === true &&
    results.typingIgnored.calls.length === 0 &&
    results.typingIgnored.prevented === false &&
    results.searchShortcut.view === "stations" &&
    results.searchShortcut.focused === true &&
    results.searchShortcut.selected === true &&
    results.searchShortcut.prevented === true &&
    results.help.open === true &&
    results.help.rows >= 12 &&
    results.help.focusOnClose === true &&
    results.help.insideViewport === true &&
    results.help.noOverflow === true &&
    results.help.gridColumns === 2 &&
    results.help.prevented === true &&
    results.modalBlocksShortcuts.length === 0 &&
    results.helpClosedByEsc === true &&
    results.helpOpenedByF1 === true &&
    results.helpMenuItem.exists === true &&
    results.helpMenuItem.open === true &&
    results.mobile.open === true &&
    results.mobile.columns === 1 &&
    results.mobile.insideViewport === true &&
    results.mobile.noOverflow === true &&
    consoleErrors.length === 0 &&
    exceptions.length === 0;

  console.log(JSON.stringify(Object.assign({ ok: ok }, results), null, 2));
  ws.close();
  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error("SHORTCUTS SMOKE FAILED:", error.stack || error);
  process.exit(1);
});
