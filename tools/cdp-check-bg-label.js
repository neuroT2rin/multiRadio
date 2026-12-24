"use strict";
/**
 * tools/cdp-check-bg-label.js — живая проверка BUG[2] через CDP (порт 9348).
 * 1) Пульт → настройки → вкладка «Фон»: первая плитка «Без фона».
 * 2) Карточки → старая модалка настроек: подпись «Визуализация».
 * Скриншоты складываются в .chrome/screenshots/.
 */
const path = require("path");
const fs = require("fs");

const PORT = 9348;
const SHOT_DIR = path.join(__dirname, "..", ".chrome", "screenshots");
fs.mkdirSync(SHOT_DIR, { recursive: true });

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
      }, 20000);
    });
  }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function log(...args) { console.log(...args); }

async function main() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  const targets = await res.json();
  const page = targets.find((t) => t.type === "page" && t.url.includes("index.html"));
  if (!page) throw new Error("page not found: " + JSON.stringify(targets.map((t) => t.url)));

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  const cdp = new CDP(ws);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");

  const evaluate = async (expression) => {
    const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error("eval failed: " + JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const shot = async (name) => {
    const r = await cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true });
    fs.writeFileSync(path.join(SHOT_DIR, name), Buffer.from(r.data, "base64"));
    log("screenshot:", name);
  };

  // Сброс: чистое состояние + компоновка «Пульт», затем перезагрузка.
  await evaluate("MR.store.resetAll()");
  await cdp.send("Page.reload");
  await sleep(2500);
  log("page reloaded, layout:", await evaluate("document.documentElement.getAttribute('data-layout')"));

  // 1) Пульт: настройки → вкладка «Фон»
  await evaluate("MR.commands.run('settings:open')");
  await sleep(700);
  await evaluate(`(() => {
    const tab = document.querySelector('[data-pult-settings-tab="background"]');
    if (tab) tab.click();
  })()`);
  await sleep(800);

  const pultInfo = await evaluate(`(() => {
    const tile = document.querySelector('.pult-background .bg-gallery .bg-tile--default');
    if (!tile) return null;
    const name = tile.querySelector('.bg-tile__name');
    const select = tile.querySelector('.bg-tile__select');
    return {
      layout: document.documentElement.getAttribute('data-layout'),
      name: name ? name.textContent : null,
      ariaLabel: select ? select.getAttribute('aria-label') : null,
      title: select ? select.title : null,
    };
  })()`);
  log("PULT tile:", JSON.stringify(pultInfo));
  await shot("pult-bg-tab.png");

  // Закрыть настройки «Пульта» (Esc).
  await evaluate(`(() => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  })()`);
  await sleep(700);
  log("after Esc, layer open:", await evaluate(`(() => {
    const el = document.querySelector('#pult-panel-layer');
    return el ? !el.hidden : false;
  })()`));

  // 2) Карточки: старая модалка настроек.
  await evaluate("MR.store.setLayout('cards')");
  await sleep(1000);
  log("layout2:", await evaluate("document.documentElement.getAttribute('data-layout')"));
  await evaluate("MR.commands.run('settings:open-legacy')");
  await sleep(900);
  log("legacy modal hidden:", await evaluate(`(() => {
    const m = document.querySelector('#modal-settings');
    return m ? m.hidden : null;
  })()`));
  await evaluate(`(() => {
    const heading = document.querySelector('#settings-wallpaper');
    if (heading && heading.scrollIntoView) heading.scrollIntoView({ block: 'center' });
  })()`);
  await sleep(600);

  const cardsInfo = await evaluate(`(() => {
    const tile = document.querySelector('#modal-settings .bg-gallery .bg-tile--default');
    if (!tile) return null;
    const name = tile.querySelector('.bg-tile__name');
    const select = tile.querySelector('.bg-tile__select');
    return {
      layout: document.documentElement.getAttribute('data-layout'),
      name: name ? name.textContent : null,
      ariaLabel: select ? select.getAttribute('aria-label') : null,
      title: select ? select.title : null,
    };
  })()`);
  log("CARDS tile:", JSON.stringify(cardsInfo));
  await shot("cards-settings-bg.png");

  const okPult = pultInfo && pultInfo.name === "Без фона" && pultInfo.layout === "console" &&
    pultInfo.ariaLabel === "Без фона: однотонный основной фон" && pultInfo.title === "Без фона";
  const okCards = cardsInfo && cardsInfo.name === "Визуализация" && cardsInfo.layout === "cards" &&
    cardsInfo.ariaLabel === "Без фона: визуализация" && cardsInfo.title === "Визуализация";
  log("RESULT:", okPult && okCards ? "PASS" : "FAIL");

  ws.close();
  process.exitCode = okPult && okCards ? 0 : 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
