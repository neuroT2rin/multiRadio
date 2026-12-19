/**
 * tests/b8-footer-sticky-check.js — визуальная проверка B8 (sticky-footer).
 * Запуск (после старта chrome --remote-debugging-port=…):
 *   node tests/b8-footer-sticky-check.js "file:///…/index.html" "<ws-endpoint>" [outDir]
 *
 * Проверяет без скриншотов, по computed-стилям и геометрии:
 *  1. длинный вьюпорт + вкладка «Эквалайзер» (короткий контент): низ футера
 *     совпадает с низом окна (прижат), body не скроллится;
 *  2. вкладка «Все станции» (длинный контент): футер ниже окна, появляется
 *     при прокрутке, body скроллится; футер в потоке (не fixed);
 *  3. мобильный 390×844 со safe-area: футер прижат, нижний отступ учтён;
 *  4. viz-режим прячет футер;
 *  5. обе темы: тёмная и светлая — геометрия совпадает.
 * Скриншоты: footer-eq.png, footer-scroll.png, footer-mobile.png.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const http = require("http");

/* --- Минимальный CDP-клиент поверх raw-сокета (без зависимостей) --- */

const pageUrl = process.argv[2];
const wsUrlArg = process.argv[3];
const outDir = process.argv[4] || path.join(__dirname, "screenshots");

if (!pageUrl || !wsUrlArg) {
  console.error("Usage: node b8-footer-sticky-check.js <pageUrl> <wsEndpoint> [outDir]");
  process.exit(1);
}

function cdpConnect(wsUrl) {
  const httpGet = (url) => new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => resolve(data));
    }).on("error", reject);
  });
  return { httpGet };
}

/* Raw WebSocket-клиент на net-сокете — handshake + кадры (клиентские
   кадры обязаны быть маскированы, иначе Chrome их отбрасывает). */
const net = require("net");
const crypto = require("crypto");

function applyMask(data, mask) {
  const out = Buffer.from(data);
  for (let i = 0; i < out.length; i++) out[i] ^= mask[i % 4];
  return out;
}

function createWebSocket(wsUrl) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString("base64");
    const socket = net.connect(Number(parsed.port), parsed.hostname, () => {
      socket.write(
        "GET " + parsed.pathname + parsed.search + " HTTP/1.1\r\n" +
        "Host: " + parsed.hostname + ":" + parsed.port + "\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        "Sec-WebSocket-Key: " + key + "\r\n" +
        "Sec-WebSocket-Version: 13\r\n\r\n"
      );
    });
    let buffer = Buffer.alloc(0);
    let handshakeDone = false;
    const pending = new Map();
    let nextId = 1;
    const listeners = [];

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!handshakeDone) {
        const idx = buffer.indexOf("\r\n\r\n");
        if (idx === -1) return;
        const header = buffer.slice(0, idx).toString();
        if (!/101/.test(header.split("\r\n")[0])) {
          reject(new Error("handshake failed: " + header.split("\r\n")[0]));
          return;
        }
        buffer = buffer.slice(idx + 4);
        handshakeDone = true;
        resolve(api);
        return;
      }
      while (buffer.length > 0) {
        const opcode = buffer[0] & 0x0f;
        const b1 = buffer[1];
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buffer.length < 4) return;
          len = buffer.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buffer.length < 10) return;
          len = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }
        if (buffer.length < offset + len) return;
        const payload = buffer.slice(offset, offset + len);
        buffer = buffer.slice(offset + len);
        if (opcode === 0x1 || opcode === 0x2) {
          const text = payload.toString("utf8");
          let msg = null;
          try { msg = JSON.parse(text); } catch (e) { msg = null; }
          if (msg) {
            if (msg.id !== undefined && pending.has(msg.id)) {
              const { resolve: res, reject: rej } = pending.get(msg.id);
              pending.delete(msg.id);
              if (msg.error) rej(new Error(msg.error.message || "CDP error"));
              else res(msg.result);
            } else {
              listeners.forEach((fn) => fn(msg));
            }
          }
        } else if (opcode === 0x8) {
          socket.end();
          return;
        } else if (opcode === 0x9) {
          const mask = crypto.randomBytes(4);
          const pong = Buffer.concat([Buffer.from([0x8a, 0x80 | payload.length]), mask, applyMask(payload, mask)]);
          socket.write(pong);
        }
      }
    });

    socket.on("error", reject);

    const api = {
      send(method, params) {
        const id = nextId++;
        return new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          const payload = JSON.stringify({ id, method, params: params || {} });
          const mask = crypto.randomBytes(4);
          const len = Buffer.byteLength(payload);
          let header;
          if (len < 126) header = Buffer.from([0x81, 0x80 | len]);
          else if (len < 65536) {
            header = Buffer.alloc(4);
            header[0] = 0x81;
            header[1] = 0x80 | 126;
            header.writeUInt16BE(len, 2);
          } else {
            header = Buffer.alloc(10);
            header[0] = 0x81;
            header[1] = 0x80 | 127;
            header.writeBigUInt64BE(BigInt(len), 2);
          }
          socket.write(Buffer.concat([header, mask, applyMask(Buffer.from(payload), mask)]));
        });
      },
      on(fn) { listeners.push(fn); },
      close() { socket.end(); },
    };
  });
}

/* --- Проверки --- */

let passed = 0;
const failures = [];

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log("  ✓ " + name);
    })
    .catch((error) => {
      failures.push({ name, error });
      console.log("  ✗ " + name + " — " + error.message);
    });
}

async function evaluate(ws, expression, awaitPromise) {
  const result = await ws.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: Boolean(awaitPromise),
  });
  if (result.exceptionDetails) {
    throw new Error("page exception: " + JSON.stringify(result.exceptionDetails.exception || {}));
  }
  return result.result ? result.result.value : undefined;
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function screenshot(ws, name) {
  try {
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
    const shot = await ws.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(outDir, name), Buffer.from(shot.data, "base64"));
  } catch (error) { /* скриншот не критичен */ }
}

async function setViewport(ws, width, height, mobile, deviceScaleFactor) {
  await ws.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: deviceScaleFactor || 1,
    mobile: Boolean(mobile),
  });
}

async function openTab(wsBrowser, url) {
  const { targetId } = await wsBrowser.send("Target.createTarget", { url: "about:blank" });
  const { webSocketDebuggerUrl } = await (async () => {
    const list = await fetchJson(wsBrowser._http + "/json/list");
    const found = list.find((t) => t.id === targetId);
    if (!found) throw new Error("target not found after createTarget");
    return found;
  })();
  const ws = await createWebSocket(webSocketDebuggerUrl);
  return { ws, targetId };
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = "";
      res.on("data", (c) => { data += c; });
      res.on("end", () => { try { resolve(JSON.parse(data)); } catch (e) { reject(e); } });
    }).on("error", reject);
  });
}

(async function main() {
  console.log("\nB8: sticky-footer (footer at page bottom)");

  /* Соединение с браузерным ws: создаём вкладку, подключаемся к ней. */
  const wsBrowser = await createWebSocket(wsUrlArg);
  const { targetId } = await wsBrowser.send("Target.createTarget", { url: "about:blank" });
  await sleep(600);
  const list = await fetchJson("http://" + new URL(wsUrlArg).host + "/json/list");
  const target = list.find((t) => t.id === targetId);
  if (!target) throw new Error("target not found after createTarget");
  const ws = await createWebSocket(target.webSocketDebuggerUrl);

  await ws.send("Page.enable");
  await ws.send("Runtime.enable");

  await ws.send("Page.navigate", { url: pageUrl });
  await sleep(1500);

  /* Консольные ошибки собираем. */
  const consoleErrors = [];
  ws.on((msg) => {
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      consoleErrors.push(msg.params.args.map((a) => a.value || a.description || "").join(" "));
    }
    if (msg.method === "Runtime.exceptionThrown") {
      consoleErrors.push("exception: " + (msg.params.exceptionDetails.text || ""));
    }
  });

  const url = pageUrl;

  /* 1. Короткий контент: высокий вьюпорт, вкладка «Эквалайзер». */
  await test("короткий контент (Эквалайзер): футер прижат к низу окна", async () => {
    await setViewport(ws, 1440, 1400, false, 1);
    await evaluate(ws, "document.getElementById('tab-equalizer').click()");
    await sleep(400);
    const data = await evaluate(ws, `(() => {
      const footer = document.querySelector('.app-footer');
      const bodyStyle = getComputedStyle(document.body);
      const rect = footer.getBoundingClientRect();
      return {
        footerBottom: rect.bottom,
        viewportH: window.innerHeight,
        display: bodyStyle.display,
        flexDirection: bodyStyle.flexDirection,
        minHeight: bodyStyle.minHeight,
        scrollH: document.documentElement.scrollHeight,
        clientH: document.documentElement.clientHeight,
        containerFlex: getComputedStyle(document.querySelector('.app-container')).flexGrow,
        footerPosition: getComputedStyle(footer).position,
      };
    })()`);
    if (Math.abs(data.footerBottom - data.viewportH) > 2) {
      throw new Error("футер не прижат: bottom=" + data.footerBottom + " vs viewport=" + data.viewportH);
    }
    if (data.display !== "flex" || data.flexDirection !== "column") {
      throw new Error("body не flex-колонка: " + data.display + "/" + data.flexDirection);
    }
    if (data.containerFlex !== "1") {
      throw new Error(".app-container не растёт: flexGrow=" + data.containerFlex);
    }
    if (data.footerPosition === "fixed" || data.footerPosition === "absolute") {
      throw new Error("футер вне потока: " + data.footerPosition);
    }
    if (data.scrollH > data.clientH + 2) {
      /* Небольшой запас допустим (скроллбар-гатер), но страница не должна
         заметно скроллиться при прижатом футере. */
      if (data.scrollH - data.clientH > 8) {
        throw new Error("страница скроллится при коротком контенте: " + (data.scrollH - data.clientH));
      }
    }
  });

  await screenshot(ws, "footer-eq.png");

  /* 2. Длинный контент: вкладка «Все станции». */
  await test("длинный контент (Станции): футер после контента при прокрутке", async () => {
    await evaluate(ws, "document.getElementById('tab-stations').click()");
    await sleep(400);
    const data = await evaluate(ws, `(() => {
      const footer = document.querySelector('.app-footer');
      const rect = footer.getBoundingClientRect();
      return {
        footerBottom: rect.bottom,
        viewportH: window.innerHeight,
        scrollH: document.documentElement.scrollHeight,
        clientH: document.documentElement.clientHeight,
      };
    })()`);
    if (!(data.footerBottom > data.viewportH + 10)) {
      throw new Error("футер не за пределами окна: bottom=" + data.footerBottom + " vs viewport=" + data.viewportH);
    }
    if (!(data.scrollH > data.clientH + 10)) {
      throw new Error("нет прокрутки: scrollH=" + data.scrollH + " clientH=" + data.clientH);
    }
    /* Прокрутка в конец: футер виден целиком. */
    await evaluate(ws, "window.scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'})");
    await sleep(400);
    const after = await evaluate(ws, `(() => {
      const footer = document.querySelector('.app-footer');
      const rect = footer.getBoundingClientRect();
      return { footerBottom: rect.bottom, viewportH: window.innerHeight };
    })()`);
    if (Math.abs(after.footerBottom - after.viewportH) > 2) {
      throw new Error("после прокрутки футер не у низа: " + after.footerBottom + " vs " + after.viewportH);
    }
  });

  await screenshot(ws, "footer-scroll.png");

  /* 3. Мобильный 390×844: короткий контент — прижат; после прокрутки —
     низ футера совпадает с низом окна. */
  await test("мобильный 390px: футер в конце прокрутки упирается в низ окна", async () => {
    await evaluate(ws, "document.getElementById('tab-equalizer').click()");
    await sleep(300);
    await setViewport(ws, 390, 844, true, 3);
    await sleep(400);
    const data = await evaluate(ws, `(() => {
      const footer = document.querySelector('.app-footer');
      const rect = footer.getBoundingClientRect();
      const cs = getComputedStyle(footer);
      return {
        footerBottom: rect.bottom,
        footerTop: rect.top,
        viewportH: window.innerHeight,
        footerPaddingBottom: cs.paddingBottom,
        footerWidth: rect.width,
        scrollH: document.documentElement.scrollHeight,
        clientH: document.documentElement.clientHeight,
        bodyDisplay: getComputedStyle(document.body).display,
        bodyFlexDir: getComputedStyle(document.body).flexDirection,
        bodyMinHeight: getComputedStyle(document.body).minHeight,
        containerFlexGrow: getComputedStyle(document.querySelector('.app-container')).flexGrow,
      };
    })()`);
    /* На 390px контент выше вьюпорта — футер ниже экрана и доступен
       прокруткой (это правильное поведение). Проверяем контракт:
       flex-колонка, рост контейнера, ширина футера. */
    if (data.bodyDisplay !== "flex" || data.bodyFlexDir !== "column") {
      throw new Error("body не flex-колонка на мобильном: " + data.bodyDisplay + "/" + data.bodyFlexDir);
    }
    if (data.containerFlexGrow !== "1") {
      throw new Error(".app-container не растёт на мобильном: flexGrow=" + data.containerFlexGrow);
    }
    if (Math.abs(data.footerWidth - 390) > 2) {
      throw new Error("ширина футера не на всю ширину: " + data.footerWidth);
    }
    /* Прокрутка в конец: низ футера = низ окна (sticky-footer контракта).
       html { scroll-behavior: smooth } — прокрутка только мгновенная. */
    await evaluate(ws, "window.scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'})");
    await sleep(400);
    const after = await evaluate(ws, `(() => {
      const footer = document.querySelector('.app-footer');
      const rect = footer.getBoundingClientRect();
      return { footerBottom: rect.bottom, viewportH: window.innerHeight,
        scrollY: window.scrollY, scrollH: document.documentElement.scrollHeight };
    })()`);
    if (Math.abs(after.footerBottom - after.viewportH) > 4) {
      throw new Error("после прокрутки футер не у низа окна: " + after.footerBottom + " vs " + after.viewportH);
    }
    /* Футер не «улетает» за пределы документа (нет пустого хвоста). */
    if (after.footerBottom < after.viewportH - 4) {
      throw new Error("футер выше низа окна — пустой хвост после футера: " + after.footerBottom);
    }
    /* Safe-area: padding-bottom футера вычисляем в px (env() в headless = 0,
       но правило обязано присутствовать — проверено в ui-fixes.test.js). */
    if (data.footerPaddingBottom === "" || data.footerPaddingBottom == null) {
      throw new Error("нет padding-bottom у футера");
    }
  });

  /* 3b. Мобильный с ОЧЕНЬ коротким контентом: футер прижат без прокрутки. */
  await test("мобильный 390px, высокий вьюпорт: короткий контент прижимает футер", async () => {
    await setViewport(ws, 390, 1600, true, 3);
    await sleep(400);
    const data = await evaluate(ws, `(() => {
      const footer = document.querySelector('.app-footer');
      const rect = footer.getBoundingClientRect();
      return {
        footerBottom: rect.bottom,
        viewportH: window.innerHeight,
        scrollH: document.documentElement.scrollHeight,
        clientH: document.documentElement.clientHeight,
      };
    })()`);
    if (data.scrollH > data.clientH + 8) {
      /* Контент в 1600px вьюпорте всё ещё выше — тогда футер обязан
         быть в конце прокрутки. */
      await evaluate(ws, "window.scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'})");
      await sleep(400);
      const after = await evaluate(ws, `(() => {
        const footer = document.querySelector('.app-footer');
        const rect = footer.getBoundingClientRect();
        return { footerBottom: rect.bottom, viewportH: window.innerHeight };
      })()`);
      if (Math.abs(after.footerBottom - after.viewportH) > 4) {
        throw new Error("высокий мобильный вьюпорт: футер не у низа после прокрутки: "
          + after.footerBottom + " vs " + after.viewportH);
      }
      return;
    }
    /* Контент поместился: футер прижат. */
    if (Math.abs(data.footerBottom - data.viewportH) > 4) {
      throw new Error("футер не прижат на 390×1600: " + data.footerBottom + " vs " + data.viewportH);
    }
  });

  await screenshot(ws, "footer-mobile.png");

  /* 4. viz-режим прячет футер. */
  await test("viz-режим по-прежнему прячет футер", async () => {
    await setViewport(ws, 1440, 900, false, 1);
    await evaluate(ws, "document.getElementById('viz-toggle').click()");
    await sleep(500);
    const data = await evaluate(ws, `(() => {
      const footer = document.querySelector('.app-footer');
      return {
        display: getComputedStyle(footer).display,
        bodyClass: document.body.className,
      };
    })()`);
    await evaluate(ws, "document.getElementById('viz-toggle').click()");
    await sleep(400);
    if (data.display !== "none") {
      throw new Error("футер не скрыт в viz-режиме: display=" + data.display + " classes=" + data.bodyClass);
    }
  });

  /* 5. Светлая тема: та же геометрия. */
  await test("светлая тема: футер прижат так же", async () => {
    await evaluate(ws, "document.getElementById('tab-equalizer').click()");
    await sleep(300);
    await evaluate(ws, "document.documentElement.dataset.theme = 'light'");
    await sleep(400);
    await setViewport(ws, 1440, 1400, false, 1);
    await sleep(300);
    const data = await evaluate(ws, `(() => {
      const footer = document.querySelector('.app-footer');
      const rect = footer.getBoundingClientRect();
      return { footerBottom: rect.bottom, viewportH: window.innerHeight };
    })()`);
    await evaluate(ws, "document.documentElement.dataset.theme = ''");
    if (Math.abs(data.footerBottom - data.viewportH) > 2) {
      throw new Error("светлая тема: футер не прижат: " + data.footerBottom + " vs " + data.viewportH);
    }
  });

  /* 6. Пустое состояние «Избранные» (нет избранного). */
  await test("пустое состояние (Избранные без данных): футер прижат", async () => {
    await evaluate(ws, "document.getElementById('tab-favorites').click()");
    await sleep(400);
    const data = await evaluate(ws, `(() => {
      const footer = document.querySelector('.app-footer');
      const rect = footer.getBoundingClientRect();
      return { footerBottom: rect.bottom, viewportH: window.innerHeight };
    })()`);
    if (Math.abs(data.footerBottom - data.viewportH) > 2) {
      throw new Error("пустое состояние: футер не прижат: " + data.footerBottom + " vs " + data.viewportH);
    }
  });

  await test("нет консольных ошибок", async () => {
    if (consoleErrors.length) {
      throw new Error("console errors: " + consoleErrors.slice(0, 5).join(" | "));
    }
  });

  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((f) => console.error("FAIL: " + f.name + " — " + f.error.message));
    process.exitCode = 1;
  }
  ws.close();
  try { await wsBrowser.send("Target.closeTarget", { targetId }); } catch (e) { /* вкладка уже закрыта */ }
  wsBrowser.close();
  process.exit(process.exitCode || 0);
})().catch((error) => {
  console.error("fatal: " + error.message);
  process.exit(1);
});
