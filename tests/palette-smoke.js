/**
 * tests/palette-smoke.js — проверка командной палитры в Chrome (CDP).
 * Запуск: node tests/palette-smoke.js <url> <ws-endpoint> [outDir]
 *
 * Проверяет: Ё/` (Backquote), фокус на поле, фильтр, Enter/Esc, пункт меню,
 * игнорирование в поле ввода, perfMode, 390px и светлую тему.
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
    const options = Object.assign({}, extra || {});
    const target = options.target || "";
    delete options.target;
    return evaluate(`(() => {
      const event = new KeyboardEvent("keydown", Object.assign({
        code: ${JSON.stringify(code)}, key: ${JSON.stringify(options.key || "")},
        bubbles: true, cancelable: true,
      }, ${JSON.stringify(options)}));
      const target = ${target ? `document.querySelector(${JSON.stringify(target)})` : "document.body"};
      if (!target) return { missing: true, prevented: false };
      target.dispatchEvent(event);
      return { prevented: event.defaultPrevented };
    })()`);
  }

  const results = {};

  await evaluate(`(() => {
    MR.modal.closeAll();
    MR.store.resetAll();
    MR.store.setView("stations");
    MR.store.setTheme("dark");
    document.body.focus();
    return Boolean(MR.commandPalette && MR.commands.has("ui:command-palette"));
  })()`);
  await sleep(200);

  results.ready = await evaluate(`Boolean(
    MR.commandPalette &&
    MR.commandPalette.open &&
    MR.commands.has("ui:command-palette") &&
    document.querySelector("#modal-palette")
  )`);

  const openEvent = await press("Backquote", { key: "ё" });
  await sleep(250);
  results.desktop = await evaluate(`(() => {
    const modal = document.querySelector("#modal-palette");
    const panel = modal.querySelector(".modal__panel");
    const input = document.querySelector("#palette-input");
    const list = document.querySelector("#palette-list");
    const rect = panel.getBoundingClientRect();
    const first = list.querySelector(".palette-item__button");
    return {
      open: !modal.hidden && MR.modal.isOpen("#modal-palette"),
      prevented: ${JSON.stringify(openEvent.prevented)},
      focusOnInput: document.activeElement === input,
      activeDescendant: input.getAttribute("aria-activedescendant"),
      count: list.querySelectorAll(".palette-item").length,
      firstId: first ? first.dataset.paletteId : "",
      insideViewport: rect.left >= -1 && rect.right <= window.innerWidth + 1,
      noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
      listHeight: Math.round(list.getBoundingClientRect().height),
      shortcutRow: Array.from(document.querySelectorAll("#modal-shortcuts .shortcut-row"))
        .some((row) => /командную палитру/i.test(row.textContent)),
    };
  })()`);
  await screenshot("palette-desktop.png");

  results.filter = await evaluate(`(() => {
    const input = document.querySelector("#palette-input");
    input.value = "эквалайзер";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const list = document.querySelector("#palette-list");
    const first = list.querySelector(".palette-item__button");
    return {
      count: list.querySelectorAll(".palette-item").length,
      firstId: first ? first.dataset.paletteId : "",
      title: first ? first.querySelector(".palette-item__title").textContent : "",
      hidden: list.hidden,
    };
  })()`);

  await press("Enter", { key: "Enter", target: "#palette-input" });
  await sleep(150);
  results.executed = await evaluate(`({
    open: MR.modal.isOpen("#modal-palette"),
    view: MR.store.state.view,
  })`);

  const menu = await evaluate(`(() => {
    const item = document.querySelector('[data-command="ui:command-palette"]');
    if (!item) return { exists: false, open: false };
    const icon = item.querySelector(".nav-item__ico");
    const clone = item.cloneNode(true);
    const cloneIcon = clone.querySelector(".nav-item__ico");
    if (cloneIcon) cloneIcon.remove();
    item.click();
    return {
      exists: true,
      open: MR.modal.isOpen("#modal-palette"),
      label: clone.textContent.trim(),
      icon: icon ? icon.textContent : "",
      iconHidden: icon ? icon.getAttribute("aria-hidden") : null,
    };
  })()`);
  await sleep(200);
  results.menu = Object.assign({}, menu, {
    openAfterFrame: await evaluate(`MR.modal.isOpen("#modal-palette")`),
  });

  await press("Escape", { key: "Escape", target: "#palette-input" });
  await sleep(150);
  results.closedByEsc = await evaluate(`(() => {
    const modal = document.querySelector("#modal-palette");
    return modal.hidden && !MR.modal.isOpen("#modal-palette");
  })()`);

  results.typingIgnored = await evaluate(`(() => {
    MR.store.setView("stations");
    const input = document.querySelector("#stations-search");
    input.focus();
    const event = new KeyboardEvent("keydown", {
      code: "Backquote", key: "ё", bubbles: true, cancelable: true,
    });
    input.dispatchEvent(event);
    const open = MR.modal.isOpen("#modal-palette");
    input.blur();
    return { open: open, prevented: event.defaultPrevented };
  })()`);

  results.perfMode = await evaluate(`(() => {
    MR.store.resetAll();
    MR.store.toggleFavorite("fip");
    MR.store.setPerfMode(true);
    const ids = MR.commandPalette.buildItems()
      .filter((item) => item.kind === "Станция")
      .map((item) => item.id);
    MR.store.setPerfMode(false);
    MR.store.resetAll();
    return { ids: ids };
  })()`);

  await evaluate(`(() => {
    MR.store.setTheme("light");
    document.body.focus();
    return true;
  })()`);
  await sleep(120);
  await press("Backquote", { key: "ё" });
  await sleep(250);
  results.light = await evaluate(`(() => {
    const modal = document.querySelector("#modal-palette");
    const panel = modal.querySelector(".modal__panel");
    const title = modal.querySelector(".palette-item__title");
    return {
      open: !modal.hidden && MR.modal.isOpen("#modal-palette"),
      theme: document.documentElement.dataset.theme,
      panelVisible: panel.getBoundingClientRect().height > 0,
      titleColor: title ? getComputedStyle(title).color : "",
    };
  })()`);
  await screenshot("palette-light.png");
  await press("Escape", { key: "Escape", target: "#palette-input" });
  await sleep(150);

  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390, height: 844, deviceScaleFactor: 1, mobile: true,
  });
  await sleep(300);
  await evaluate(`(() => {
    window.scrollTo(0, 0);
    MR.store.setTheme("dark");
    document.body.focus();
    return true;
  })()`);
  await press("Backquote", { key: "ё" });
  await sleep(250);
  results.mobile = await evaluate(`(() => {
    const modal = document.querySelector("#modal-palette");
    const panel = modal.querySelector(".modal__panel");
    const input = document.querySelector("#palette-input");
    const list = document.querySelector("#palette-list");
    const kind = modal.querySelector(".palette-item__kind");
    const rect = panel.getBoundingClientRect();
    return {
      open: !modal.hidden && MR.modal.isOpen("#modal-palette"),
      insideViewport: rect.left >= -1 && rect.right <= window.innerWidth + 1,
      noOverflow: document.documentElement.scrollWidth <= window.innerWidth,
      listVisible: list.getBoundingClientRect().height > 0,
      inputWidth: Math.round(input.getBoundingClientRect().width),
      kindHidden: kind ? getComputedStyle(kind).display === "none" : null,
      panelHeight: Math.round(rect.height),
      viewportHeight: window.innerHeight,
    };
  })()`);
  await screenshot("palette-mobile.png");
  await press("Escape", { key: "Escape", target: "#palette-input" });
  await sleep(150);

  await evaluate(`(() => {
    MR.modal.closeAll();
    MR.store.setTheme("dark");
    MR.store.resetAll();
    MR.store.setView("stations");
    return true;
  })()`);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
  });

  results.consoleErrors = consoleErrors;
  results.exceptions = exceptions;

  const ok =
    results.ready === true &&
    results.desktop.open === true &&
    results.desktop.prevented === true &&
    results.desktop.focusOnInput === true &&
    results.desktop.activeDescendant === "palette-option-0" &&
    results.desktop.count > 0 &&
    results.desktop.firstId === "view:stations" &&
    results.desktop.insideViewport === true &&
    results.desktop.noOverflow === true &&
    results.desktop.listHeight > 0 &&
    results.desktop.shortcutRow === true &&
    results.filter.count === 1 &&
    results.filter.firstId === "view:equalizer" &&
    results.filter.hidden === false &&
    results.executed.open === false &&
    results.executed.view === "equalizer" &&
    results.menu.exists === true &&
    results.menu.open === true &&
    results.menu.label === "Командная палитра" &&
    results.menu.icon === "⌘" &&
    results.menu.iconHidden === "true" &&
    results.menu.openAfterFrame === true &&
    results.closedByEsc === true &&
    results.typingIgnored.open === false &&
    results.typingIgnored.prevented === false &&
    results.perfMode.ids.length === 1 &&
    results.perfMode.ids[0] === "station:fip" &&
    results.light.open === true &&
    results.light.theme === "light" &&
    results.light.panelVisible === true &&
    results.mobile.open === true &&
    results.mobile.insideViewport === true &&
    results.mobile.noOverflow === true &&
    results.mobile.listVisible === true &&
    results.mobile.kindHidden === true &&
    consoleErrors.length === 0 &&
    exceptions.length === 0;

  console.log(JSON.stringify(Object.assign({ ok: ok }, results), null, 2));
  ws.close();
  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error("PALETTE SMOKE FAILED:", error.stack || error);
  process.exit(1);
});
