/**
 * tools/tunnel-check.js — ручная проверка туннеля BUG[7] через CDP.
 * Запуск: node tools/tunnel-check.js <url> <ws-endpoint> <shots-dir>
 *
 * Проверяет: плавность цвета (дымка/кольца меняются без скачков), плотность
 * дальнего плана (viz-mode плотнее панелей), плавное появление новых колец
 * (birth-фаза, экран не «мигает» новыми кривыми), консоль без ошибок.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const pageUrl = process.argv[2];
const wsEndpoint = process.argv[3];
const shotsDir = process.argv[4] || path.join(__dirname, "..", "tests", "screenshots");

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
        const entry = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
        else entry.resolve(message.result);
        return;
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        consoleErrors.push(message.params.args.map((arg) => arg.value || arg.description || "").join(" "));
      }
      if (message.method === "Runtime.exceptionThrown") {
        exceptions.push(message.params.exceptionDetails.text + " " +
          (message.params.exceptionDetails.exception && message.params.exceptionDetails.exception.description || ""));
      }
    });
  }

  send(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve, reject: reject });
      this.ws.send(JSON.stringify({ id: id, method: method, params: params || {} }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error("CDP timeout: " + method));
        }
      }, 20000);
    });
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  let endpoint = wsEndpoint;
  if (/\/devtools\/browser\//.test(endpoint)) {
    try {
      const httpBase = endpoint.replace(/^ws/, "http").replace(/\/devtools\/browser\/.*$/, "");
      const response = await fetch(httpBase + "/json/list");
      const targets = await response.json();
      const page = targets.find((target) => target.type === "page");
      if (page && page.webSocketDebuggerUrl) endpoint = page.webSocketDebuggerUrl;
    } catch (error) {
      console.error("Не удалось получить страницу из /json/list:", error.message);
    }
  }

  const ws = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  const cdp = new CDP(ws);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
  });

  await cdp.send("Page.navigate", { url: pageUrl });
  await sleep(3000);

  async function evaluate(expression) {
    const result = await cdp.send("Runtime.evaluate", {
      expression: expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error("Eval failed: " + result.exceptionDetails.text +
        " :: " + (result.exceptionDetails.exception && result.exceptionDetails.exception.description));
    }
    return result.result.value;
  }

  async function screenshot(name) {
    const result = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(shotsDir, name), Buffer.from(result.data, "base64"));
  }

  const results = {};

  // Чистое состояние: «Карточки» (там фоновый туннель), режим tunnel.
  await evaluate(`(() => {
    MR.store.setLayout("cards");
    MR.store.setVisualizerMode("tunnel");
    localStorage.removeItem("multiradio");
    return true;
  })()`);
  await sleep(600);

  // Панели видны (обычный фон): плотность — 0.7 от базы.
  results.panels = await evaluate(`(() => ({
    vizMode: false,
    bodyClass: document.body.classList.contains("is-viz-mode"),
    bgMode: MR.bg.mode,
  }))()`);

  // Серия кадров с интервалом: смотрим, что пиксели меняются плавно.
  // Замер яркости центра экрана через getImageData.
  const frames = await evaluate(`(async () => {
    const canvas = document.querySelector('#bg-canvas');
    const ctx2 = canvas.getContext('2d');
    const samples = [];
    const farCounts = [];
    const fake = {
      active: true, silent: false, level: 0.5, bass: 0.4, mid: 0.3, treble: 0.35, beat: false,
      spectrum: Array.from({ length: 64 }, (_, i) => 0.3 + 0.4 * Math.abs(Math.sin(i * 0.3))),
      wave: new Uint8Array(1024).fill(128),
    };
    const t0 = performance.now();
    for (let i = 0; i < 30; i += 1) {
      MR.bg.draw(fake, 33, t0 + i * 33);
      // Средняя яркость центральной полосы.
      const data = ctx2.getImageData(
        Math.floor(canvas.width / 2) - 50,
        Math.floor(canvas.height / 2) - 50,
        100, 100
      ).data;
      let lum = 0;
      let far = 0;
      for (let j = 0; j < data.length; j += 4) {
        lum += data[j] + data[j + 1] + data[j + 2];
        if (data[j + 3] > 0) far += 1;
      }
      samples.push(Math.round(lum / (data.length / 4) / 3));
      farCounts.push(far);
      await new Promise((resolve) => setTimeout(resolve, 33));
    }
    // Скачки: |a-b| > 12 между соседними замерами.
    let jumps = 0;
    for (let i = 1; i < samples.length; i += 1) {
      if (Math.abs(samples[i] - samples[i - 1]) > 12) jumps += 1;
    }
    return { samples: samples, farCounts: farCounts, jumps: jumps };
  })()`);
  results.panelsFrames = frames;
  await screenshot("tunnel-panels.png");

  // Полноэкранный режим: включаем viz-mode.
  await evaluate(`MR.commands.run('ui:viz-mode')`);
  await sleep(600);

  results.vizMode = await evaluate(`(() => ({
    bodyClass: document.body.classList.contains("is-viz-mode"),
    canvasVisible: (() => { const c = document.querySelector('#bg-canvas'); const r = c.getBoundingClientRect(); return r.width > 0 && r.height > 0; })(),
  }))()`);

  // Кадры в viz-mode: плотнее дальний план, нет «поп-апов».
  const vizFrames = await evaluate(`(async () => {
    const canvas = document.querySelector('#bg-canvas');
    const ctx2 = canvas.getContext('2d');
    const samples = [];
    const farCounts = [];
    const fake = {
      active: true, silent: false, level: 0.5, bass: 0.4, mid: 0.3, treble: 0.35, beat: false,
      spectrum: Array.from({ length: 64 }, (_, i) => 0.3 + 0.4 * Math.abs(Math.sin(i * 0.3))),
      wave: new Uint8Array(1024).fill(128),
    };
    const t0 = performance.now();
    const frameTimes = [];
    for (let i = 0; i < 30; i += 1) {
      const started = performance.now();
      MR.bg.draw(fake, 33, t0 + i * 33);
      frameTimes.push(performance.now() - started);
      const data = ctx2.getImageData(
        Math.floor(canvas.width / 2) - 50,
        Math.floor(canvas.height / 2) - 50,
        100, 100
      ).data;
      let lum = 0;
      let far = 0;
      for (let j = 0; j < data.length; j += 4) {
        lum += data[j] + data[j + 1] + data[j + 2];
        if (data[j + 3] > 0) far += 1;
      }
      samples.push(Math.round(lum / (data.length / 4) / 3));
      farCounts.push(far);
      await new Promise((resolve) => setTimeout(resolve, 33));
    }
    let jumps = 0;
    for (let i = 1; i < samples.length; i += 1) {
      if (Math.abs(samples[i] - samples[i - 1]) > 12) jumps += 1;
    }
    return {
      samples: samples,
      farCounts: farCounts,
      jumps: jumps,
      avgFrameMs: Math.round((frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length) * 100) / 100,
    };
  })()`);
  results.vizModeFrames = vizFrames;
  await screenshot("tunnel-vizmode.png");

  // Ещё снимок через 1.5 с — фазы рождения прошли, полный дальний план.
  await sleep(1500);
  await screenshot("tunnel-vizmode-late.png");

  results.consoleErrors = consoleErrors;
  results.exceptions = exceptions;

  console.log(JSON.stringify(results, null, 2));

  ws.close();
}

main().catch((error) => {
  console.error("FAIL:", error);
  process.exitCode = 1;
});
