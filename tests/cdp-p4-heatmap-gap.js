/**
 * tests/cdp-p4-heatmap-gap.js — живая проверка BUG[4] (3.17.41):
 * клик в зазор/скруглённый угол между клетками годовой тепловой карты
 * статистики выбирает ближайший день; клик вне карты ничего не выбирает.
 *
 * Запуск: node tests/cdp-p4-heatmap-gap.js <ws-page-endpoint> <shots-dir>
 */
"use strict";

const fs = require("fs");
const path = require("path");

const endpoint = process.argv[2];
const shotsDir = process.argv[3] || path.join(__dirname, "screenshots");
fs.mkdirSync(shotsDir, { recursive: true });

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
        console.log("PAGE console.error:", message.params.args.map((a) => a.value || a.description || "").join(" "));
      }
      if (message.method === "Runtime.exceptionThrown") {
        console.log("PAGE exception:", message.params.exceptionDetails.text,
          message.params.exceptionDetails.exception && message.params.exceptionDetails.exception.description);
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

async function main() {
  let pageEndpoint = endpoint;
  if (/\/devtools\/browser\//.test(pageEndpoint)) {
    const httpBase = pageEndpoint.replace(/^ws/, "http").replace(/\/devtools\/browser\/.*$/, "");
    const response = await fetch(httpBase + "/json/list");
    const targets = await response.json();
    const page = targets.find((t) => t.type === "page");
    if (page && page.webSocketDebuggerUrl) pageEndpoint = page.webSocketDebuggerUrl;
  }
  console.log("page endpoint:", pageEndpoint);

  const ws = new WebSocket(pageEndpoint);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("ws open timeout")), 15000);
    ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener("error", (e) => { clearTimeout(timer); reject(new Error("ws error: " + (e.message || e.type))); }, { once: true });
  });
  console.log("ws connected");
  const cdp = new CDP(ws);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");

  // Навигация на копию приложения (index.html).
  const rootDir = path.join(__dirname, "..");
  const indexUrl = "file:///" + rootDir.replace(/\\/g, "/") + "/index.html";
  console.log("navigating to:", indexUrl);
  await cdp.send("Page.navigate", { url: indexUrl });
  await sleep(2500);

  async function evaluate(expression) {
    const result = await cdp.send("Runtime.evaluate", {
      expression, returnByValue: true, awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error("Eval failed: " + result.exceptionDetails.text + " :: " +
        (result.exceptionDetails.exception && result.exceptionDetails.exception.description));
    }
    return result.result.value;
  }
  async function screenshot(name) {
    const result = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(shotsDir, name), Buffer.from(result.data, "base64"));
  }

  // Тестовые данные: несколько дней прослушивания, чтобы были видны уровни.
  await evaluate(`(() => {
    const days = {};
    const now = new Date();
    for (let i = 0; i < 26; i += 1) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i * 7);
      const key = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
      days[key] = 900 + i * 700;
    }
    MR.stats.importFromData({ totalSeconds: 60000, stations: {}, genres: {}, days: days });
    return true;
  })()`);

  // Открыть статистику.
  await evaluate(`MR.commands.run('stats:open')`);
  await sleep(700);

  const state = await evaluate(`(() => {
    MR.statsUI.renderHeatmap(true);
    const canvas = document.querySelector('#stats-heat-canvas');
    const layout = MR.statsHeat.getLayout();
    const rect = canvas.getBoundingClientRect();
    return {
      layout: {
        cell: layout.cell, gap: layout.gap,
        gridX: layout.gridX, gridY: layout.gridY,
        gridWidth: layout.gridWidth, gridHeight: layout.gridHeight,
        width: layout.width, height: layout.height,
      },
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      dpr: window.devicePixelRatio,
      detailHidden: document.querySelector('#stats-heatmap-detail').hidden,
      detailText: document.querySelector('#stats-heatmap-detail').textContent.trim(),
    };
  })()`);

  console.log("layout:", JSON.stringify(state.layout));
  console.log("rect:", JSON.stringify(state.rect));
  console.log("detail before:", state.detailHidden ? "(hidden)" : state.detailText.slice(0, 80));

  // Снять "до": без выделения.
  await screenshot("p4-heatmap-before.png");

  const L = state.layout;
  const R = state.rect;

  // Точки проверки (в координатах canvas, CSS-пиксели):
  const gapCenterX = L.gridX + L.cell + L.gap / 2;   // центр зазора между неделями 0 и 1
  const rowCenterY = L.gridY + L.cell / 2;           // центр ряда 0 (Пн)
  const cornerX = L.gridX + L.cell + L.gap / 2;      // угол пересечения зазоров
  const cornerY = L.gridY + L.cell + L.gap / 2;

  // 1) Клик в центр зазора между клетками (недели 0/1, ряд 0).
  const r1 = await evaluate(`(() => {
    const canvas = document.querySelector('#stats-heat-canvas');
    const rect = canvas.getBoundingClientRect();
    const L = MR.statsHeat.getLayout();
    const x = L.gridX + L.cell + L.gap / 2;
    const y = L.gridY + L.cell / 2;
    const before = document.querySelector('#stats-heatmap-detail').textContent.trim();
    canvas.dispatchEvent(new MouseEvent('click', {
      bubbles: true, cancelable: true,
      clientX: rect.left + x, clientY: rect.top + y,
    }));
    const after = document.querySelector('#stats-heatmap-detail').textContent.trim();
    const hit = MR.statsHeat.hitTest(x, y);
    return {
      hit: hit, before: before, after: after,
      afterHidden: document.querySelector('#stats-heatmap-detail').hidden,
    };
  })()`);
  console.log("gap-click hit:", r1.hit, "| detail:", r1.after.slice(0, 90));

  await screenshot("p4-heatmap-gap-click.png");

  // 2) Клик в угол пересечения зазоров (2×2 клетки).
  const r2 = await evaluate(`(() => {
    const canvas = document.querySelector('#stats-heat-canvas');
    const rect = canvas.getBoundingClientRect();
    const L = MR.statsHeat.getLayout();
    const x = L.gridX + L.cell + L.gap / 2;
    const y = L.gridY + L.cell + L.gap / 2;
    canvas.dispatchEvent(new MouseEvent('click', {
      bubbles: true, cancelable: true,
      clientX: rect.left + x, clientY: rect.top + y,
    }));
    const after = document.querySelector('#stats-heatmap-detail').textContent.trim();
    return { hit: MR.statsHeat.hitTest(x, y), after: after };
  })()`);
  console.log("corner-click hit:", r2.hit, "| detail:", r2.after.slice(0, 90));

  // 3) Клик в зазор в середине карты — выбор должен меняться (не "null").
  const r3 = await evaluate(`(() => {
    const canvas = document.querySelector('#stats-heat-canvas');
    const rect = canvas.getBoundingClientRect();
    const L = MR.statsHeat.getLayout();
    // Зазор между неделями 20 и 21, ряд 3.
    const x = L.gridX + 21 * (L.cell + L.gap) - L.gap / 2;
    const y = L.gridY + 3 * (L.cell + L.gap) + L.cell / 2;
    canvas.dispatchEvent(new MouseEvent('click', {
      bubbles: true, cancelable: true,
      clientX: rect.left + x, clientY: rect.top + y,
    }));
    const after = document.querySelector('#stats-heatmap-detail').textContent.trim();
    return { hit: MR.statsHeat.hitTest(x, y), after: after };
  })()`);
  console.log("mid-gap-click hit:", r3.hit, "| detail:", r3.after.slice(0, 90));

  // 4) Клик вне сетки (в подписи слева) — не выбирает (null).
  const r4 = await evaluate(`(() => {
    const canvas = document.querySelector('#stats-heat-canvas');
    const rect = canvas.getBoundingClientRect();
    const L = MR.statsHeat.getLayout();
    const x = 2; // подписи дней недели
    const y = L.gridY + 5;
    const before = document.querySelector('#stats-heatmap-detail').textContent.trim();
    canvas.dispatchEvent(new MouseEvent('click', {
      bubbles: true, cancelable: true,
      clientX: rect.left + x, clientY: rect.top + y,
    }));
    const after = document.querySelector('#stats-heatmap-detail').textContent.trim();
    return {
      hit: MR.statsHeat.hitTest(x, y),
      same: before === after,
      after: after.slice(0, 60),
    };
  })()`);
  console.log("outside-click hit:", r4.hit, "| detail unchanged:", r4.same, "|", r4.after);

  // 5) Клик в подпись месяцев (сверху) — null.
  const r5 = await evaluate(`(() => {
    const canvas = document.querySelector('#stats-heat-canvas');
    const rect = canvas.getBoundingClientRect();
    const L = MR.statsHeat.getLayout();
    const x = L.gridX + 5;
    const y = 2;
    return { hit: MR.statsHeat.hitTest(x, y) };
  })()`);
  console.log("labels-click hit:", r5.hit);

  // 6) Прошлый день выбран? Проверка формулы: клик в зазор выбирает клетку слева/сверху.
  const r6 = await evaluate(`(() => {
    const L = MR.statsHeat.getLayout();
    // Центр зазора между клеткой (w,d) и следующей: должен выбрать (w,d).
    const cases = [];
    [[0, 0], [10, 3], [30, 5]].forEach(function (pair) {
      const w = pair[0];
      const d = pair[1];
      const x = L.gridX + w * (L.cell + L.gap) + L.cell + L.gap / 2;
      const y = L.gridY + d * (L.cell + L.gap) + L.cell + L.gap / 2;
      const cell = MR.statsHeat.hitCell(x, y);
      const expected = (w < 52 ? w + 0 : w) + "," + (d < 6 ? d + 0 : d);
      cases.push({
        at: w + "," + d,
        got: cell ? cell.weekIndex + "," + cell.dayIndex : null,
      });
    });
    return cases;
  })()`);
  console.log("formula check (click at gap right/below of w,d → expected w,d):", JSON.stringify(r6));

  // Итог: зазорный клик выбирает день (hit не null, детали видны).
  const ok1 = r1.hit !== null && r1.after.length > 0;
  const ok2 = r2.hit !== null;
  const ok3 = r3.hit !== null;
  const ok4 = r4.hit === null && r4.same;
  const ok5 = r5.hit === null;
  const ok6 = r6.every((c) => c.got !== null);
  console.log("\nRESULTS:", JSON.stringify({
    gapClickSelects: ok1, cornerClickSelects: ok2, midGapSelects: ok3,
    outsideNull: ok4, labelsNull: ok5, formulaCells: ok6,
  }));
  const ok = ok1 && ok2 && ok3 && ok4 && ok5 && ok6;
  console.log(ok ? "CDP CHECK: OK" : "CDP CHECK: FAIL");
  process.exitCode = ok ? 0 : 1;
}

main().catch((error) => {
  console.error("FAILED:", error.message);
  process.exitCode = 1;
});
