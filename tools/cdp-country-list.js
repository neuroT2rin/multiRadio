/**
 * tools/cdp-country-list.js — живая проверка BUG[3] через CDP (порт 9349).
 *
 * Сценарий: открыть поиск (MR.commands.run("search:open")) в «Пульте»
 * (контентный слой) и в «Карточках» (модалка), раскрыть дропдаун страны,
 * замерить высоту списка (≈15 строк), прокрутку, выбор страны (фильтр
 * применён), закрытие по Esc и клику-вне. Скриншоты — в tools/shots/.
 *
 * Запуск: node tools/cdp-country-list.js
 */
"use strict";

const fs = require("fs");
const path = require("path");

const CDP_PORT = 9349;
const root = path.join(__dirname, "..");
const shotsDir = path.join(__dirname, "shots");
fs.mkdirSync(shotsDir, { recursive: true });

const pageUrl = "file:///" + path.join(root, "index.html").replace(/\\/g, "/");

const consoleErrors = [];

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
  // WebSocket страницы из /json/list.
  const response = await fetch("http://127.0.0.1:" + CDP_PORT + "/json/list");
  const targets = await response.json();
  const page = targets.find((target) => target.type === "page");
  if (!page || !page.webSocketDebuggerUrl) throw new Error("нет page-цели на порту " + CDP_PORT);

  const ws = new WebSocket(page.webSocketDebuggerUrl);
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

  // Чистое состояние: прошлые прогоны оставляют query/фильтры в localStorage.
  await evaluate(`(() => {
    MR.modal.closeAll();
    MR.store.resetAll();
    MR.store.setView("stations");
  })()`);
  await sleep(400);

  async function evaluate(expression) {
    const result = await cdp.send("Runtime.evaluate", {
      expression, returnByValue: true, awaitPromise: true,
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

  /** Раскрывает дропдаун и снимает метрики: высота, строки, прокрутка. */
  async function measureDropdown(host) {
    return evaluate(`(() => {
      const trigger = document.querySelector("#search-country-trigger");
      trigger.click();
      const list = document.querySelector("#search-country-list");
      const options = Array.from(list.querySelectorAll('[role="option"]'));
      const style = getComputedStyle(list);
      const first = options[0];
      const firstRect = first ? first.getBoundingClientRect() : null;
      const listRect = list.getBoundingClientRect();
      // Число строк, влезающих по высоте (окно может урезать сам список).
      const rowH = firstRect ? firstRect.height : 0;
      const visible = rowH ? Math.round(list.clientHeight / rowH * 10) / 10 : 0;
      // Полная высота контента (все ~90 стран) против окна списка.
      const scrollable = list.scrollHeight > list.clientHeight;
      // Аria-контракт.
      const triggerExpanded = trigger.getAttribute("aria-expanded");
      return {
        host: ${JSON.stringify(host)},
        open: !list.hidden,
        expanded: triggerExpanded,
        optionCount: options.length,
        listClientHeight: list.clientHeight,
        listRectHeight: Math.round(listRect.height * 10) / 10,
        rowHeight: Math.round(rowH * 10) / 10,
        visibleRows: visible,
        scrollHeight: list.scrollHeight,
        scrollable: scrollable,
        maxHeight: style.maxHeight,
        overflowY: style.overflowY,
        fitsViewport: listRect.bottom <= window.innerHeight,
        selectedCount: options.filter((o) => o.classList.contains("is-selected")).length,
      };
    })()`);
  }

  const report = {};

  // ===== 1. «Пульт» — контентный слой =====
  await evaluate(`MR.store.setLayout("console")`);
  await sleep(400);
  await evaluate(`MR.commands.run("search:open")`);
  await sleep(600);
  report.pultOpen = await evaluate(`(() => ({
    panelMode: MR.stationSearch.isPanelMode,
    open: MR.stationSearch.isOpen,
  }))()`);
  report.pultDropdown = await measureDropdown("pult");
  await screenshot("country-list-pult.png");

  // Клавиатура: End должен доскроллить и сфокусировать последний пункт.
  // Проверяем на первом пункте списка (список уже открыт).
  report.pultKeyboard = await evaluate(`(() => {
    const list = document.querySelector("#search-country-list");
    const options = Array.from(list.querySelectorAll('[role="option"]'));
    options[0].focus();
    const ev = (key) => options[0].dispatchEvent(new KeyboardEvent("keydown", {
      key: key, bubbles: true, cancelable: true,
    }));
    ev("End");
    const lastFocused = document.activeElement === options[options.length - 1];
    const scrolledToEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
    return {
      lastFocused,
      scrolledToEnd,
      activeIsOption: Boolean(document.activeElement.matches('[role="option"]')),
      activeValue: document.activeElement.dataset.value,
    };
  })()`);
  await screenshot("country-list-pult-end.png");

  // Выбор страны: фильтр применён, список закрыт, фокус на триггере.
  report.pultSelect = await evaluate(`(() => {
    const list = document.querySelector("#search-country-list");
    const options = Array.from(list.querySelectorAll('[role="option"]'));
    const germany = options.find((o) => o.dataset.value === "DE");
    germany.click();
    const select = document.querySelector("#search-country");
    const trigger = document.querySelector("#search-country-trigger");
    const label = document.querySelector("#search-country-value");
    return {
      closed: list.hidden,
      expandedAfter: trigger.getAttribute("aria-expanded"),
      selectValue: select.value,
      triggerLabel: label.textContent,
      focusReturned: document.activeElement === trigger,
      selectedMarked: Array.from(list.querySelectorAll('[role="option"]'))
        .filter((o) => o.classList.contains("is-selected")).length,
    };
  })()`);
  // Дождаться отработки поиска после change: живые каталоги в headless
  // file:// таймаутят, локальный каталог отвечает позже 900ms (замер:
  // +1200ms — «40 станций»), поэтому ждём 2000ms.
  await sleep(2000);
  report.pultFiltered = await evaluate(`(() => ({
    count: document.querySelector("#search-count").textContent,
    status: document.querySelector("#search-status").hidden ? null :
      document.querySelector("#search-status").textContent,
    cards: document.querySelectorAll("#search-results .search-card:not(.search-card--skeleton)").length,
  }))()`);

  // Esc: закрыть список, панель остаётся открытой.
  await evaluate(`document.querySelector("#search-country-trigger").click()`);
  await sleep(200);
  report.pultEsc = await evaluate(`(() => {
    const list = document.querySelector("#search-country-list");
    const trigger = document.querySelector("#search-country-trigger");
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape", bubbles: true, cancelable: true,
    }));
    return {
      closed: list.hidden,
      searchStillOpen: MR.stationSearch.isOpen,
      panelMode: MR.stationSearch.isPanelMode,
    };
  })()`);

  // Клик-вне: список закрывается, панель остаётся.
  await evaluate(`document.querySelector("#search-country-trigger").click()`);
  await sleep(200);
  report.pultOutsideClick = await evaluate(`(() => {
    const list = document.querySelector("#search-country-list");
    document.querySelector("#search-query").dispatchEvent(new MouseEvent("click", {
      bubbles: true, cancelable: true,
    }));
    return {
      closed: list.hidden,
      searchStillOpen: MR.stationSearch.isOpen,
    };
  })()`);

  // Закрыть поиск слоя.
  await evaluate(`MR.stationSearch.close()`);
  await sleep(400);

  // ===== 2. «Карточки» — модалка =====
  await evaluate(`MR.store.setLayout("cards")`);
  await sleep(400);
  await evaluate(`MR.commands.run("search:open")`);
  await sleep(600);
  report.cardsOpen = await evaluate(`(() => ({
    panelMode: MR.stationSearch.isPanelMode,
    open: MR.stationSearch.isOpen,
  }))()`);
  report.cardsDropdown = await measureDropdown("cards");
  await screenshot("country-list-cards.png");

  // Сброс через «Сбросить» возвращает «Все страны».
  report.cardsReset = await evaluate(`(() => {
    const before = document.querySelector("#search-country").value;
    document.querySelector("#search-clear").click();
    const select = document.querySelector("#search-country");
    const label = document.querySelector("#search-country-value");
    return {
      before: before,
      after: select.value,
      label: label.textContent,
    };
  })()`);
  await sleep(2000);
  report.cardsAfterReset = await evaluate(`document.querySelector("#search-count").textContent`);

  // Esc в модалке со списком: список закрылся, модалка нет.
  await evaluate(`document.querySelector("#search-country-trigger").click()`);
  await sleep(200);
  report.cardsEsc = await evaluate(`(() => {
    const list = document.querySelector("#search-country-list");
    const trigger = document.querySelector("#search-country-trigger");
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape", bubbles: true, cancelable: true,
    }));
    return {
      closed: list.hidden,
      modalOpen: MR.stationSearch.isOpen,
    };
  })()`);

  await evaluate(`MR.stationSearch.close()`);
  await sleep(300);

  // ===== 3. Светлая тема (модалка) =====
  await evaluate(`MR.store.setTheme("light")`);
  await sleep(300);
  await evaluate(`MR.commands.run("search:open")`);
  await sleep(500);
  await evaluate(`document.querySelector("#search-country-trigger").click()`);
  await sleep(200);
  report.lightTheme = await evaluate(`(() => {
    const list = document.querySelector("#search-country-list");
    const style = getComputedStyle(list);
    return {
      backgroundImage: style.backgroundImage,
      open: !list.hidden,
    };
  })()`);
  await screenshot("country-list-light.png");
  await evaluate(`MR.stationSearch.close()`);
  await evaluate(`MR.store.setTheme("dark")`);

  report.consoleErrors = consoleErrors;

  console.log(JSON.stringify(report, null, 2));
  ws.close();
}

main().catch((error) => {
  console.error("FAILED:", error.stack || error);
  process.exitCode = 1;
});
