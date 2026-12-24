/**
 * tools/cdp-filter-dropdowns.js — живая проверка BUG[3] + BUG[10] через CDP
 * (порт 9349).
 *
 * Сценарий для «Пульта» (контентный слой) и «Карточек» (модалка):
 * раскрыть дропдауны фильтров «Страна» и «Язык», замерить высоту списка
 * (≈15 строк), прокрутку, выбор фильтра (значение в скрытом select + поиск
 * применён), клавиатуру (End → последний пункт), закрытие по Esc/клику-вне,
 * сброс. Скриншоты — в tools/shots/.
 *
 * Запуск: node tools/cdp-filter-dropdowns.js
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

/** Фильтры: id-префиксы и значения для живого выбора. */
const FILTERS = [
  { key: "country", prefix: "search-country", pick: "DE", pickLabel: "Германия", emptyLabel: "Все страны" },
  { key: "language", prefix: "search-language", pick: "ru", pickLabel: "Русский", emptyLabel: "Любой язык" },
];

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

  /** Раскрывает дропдаун фильтра и снимает метрики: высота, строки, прокрутка. */
  async function measureDropdown(prefix) {
    return evaluate(`(() => {
      const trigger = document.querySelector("#${prefix}-trigger");
      trigger.click();
      const list = document.querySelector("#${prefix}-list");
      const options = Array.from(list.querySelectorAll('[role="option"]'));
      const style = getComputedStyle(list);
      const first = options[0];
      const firstRect = first ? first.getBoundingClientRect() : null;
      const listRect = list.getBoundingClientRect();
      // Число строк, влезающих по высоте (окно может урезать сам список).
      const rowH = firstRect ? firstRect.height : 0;
      const visible = rowH ? Math.round(list.clientHeight / rowH * 10) / 10 : 0;
      // Полная высота контента (все пункты) против окна списка.
      const scrollable = list.scrollHeight > list.clientHeight;
      return {
        open: !list.hidden,
        expanded: trigger.getAttribute("aria-expanded"),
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
  report.baseline = await evaluate(`document.querySelector("#search-count").textContent`);

  for (const host of ["pult", "cards"]) {
    await evaluate(`MR.store.setLayout(${JSON.stringify(host === "pult" ? "console" : "cards")})`);
    await sleep(400);
    await evaluate(`MR.commands.run("search:open")`);
    await sleep(600);

    const hostReport = {};
    hostReport.open = await evaluate(`(() => ({
      panelMode: MR.stationSearch.isPanelMode,
      open: MR.stationSearch.isOpen,
    }))()`);

    for (const filter of FILTERS) {
      const p = filter.prefix;
      const one = {};

      // 1. Раскрытие и метрики высоты/прокрутки.
      one.dropdown = await measureDropdown(p);
      await screenshot("dropdown-" + filter.key + "-" + host + ".png");

      // 2. Клавиатура: End → последний пункт (фокус + доскролл).
      one.keyboard = await evaluate(`(() => {
        const list = document.querySelector("#${p}-list");
        const options = Array.from(list.querySelectorAll('[role="option"]'));
        options[0].focus();
        options[0].dispatchEvent(new KeyboardEvent("keydown", {
          key: "End", bubbles: true, cancelable: true,
        }));
        return {
          lastFocused: document.activeElement === options[options.length - 1],
          scrolledToEnd: list.scrollTop + list.clientHeight >= list.scrollHeight - 4,
          activeIsOption: Boolean(document.activeElement.matches('[role="option"]')),
          activeValue: document.activeElement.dataset.value,
        };
      })()`);

      // 3. Выбор пункта: значение в скрытом select, подпись, фокус, закрытие.
      one.select = await evaluate(`(() => {
        const list = document.querySelector("#${p}-list");
        const options = Array.from(list.querySelectorAll('[role="option"]'));
        const target = options.find((o) => o.dataset.value === ${JSON.stringify(filter.pick)});
        target.click();
        const select = document.querySelector("#${p}");
        const trigger = document.querySelector("#${p}-trigger");
        const label = document.querySelector("#${p}-value");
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

      // 4. Поиск после change: ждём, пока живые каталоги отвалятся по таймауту
      //    и встроенный каталог даст ответ (замер: ответ приходит к ~1.2 с).
      await sleep(2200);
      one.filtered = await evaluate(`(() => ({
        count: document.querySelector("#search-count").textContent,
        cards: document.querySelectorAll("#search-results .search-card:not(.search-card--skeleton)").length,
        statusHidden: document.querySelector("#search-status").hidden,
      }))()`);

      // 5. Esc — список закрывается, панель/модалка жива.
      await evaluate(`document.querySelector("#${p}-trigger").click()`);
      await sleep(200);
      one.esc = await evaluate(`(() => {
        const list = document.querySelector("#${p}-list");
        const trigger = document.querySelector("#${p}-trigger");
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", {
          key: "Escape", bubbles: true, cancelable: true,
        }));
        return { closed: list.hidden, searchStillOpen: MR.stationSearch.isOpen };
      })()`);

      // 6. Клик-вне — список закрывается.
      await evaluate(`document.querySelector("#${p}-trigger").click()`);
      await sleep(200);
      one.outsideClick = await evaluate(`(() => {
        const list = document.querySelector("#${p}-list");
        document.querySelector("#search-query").dispatchEvent(new MouseEvent("click", {
          bubbles: true, cancelable: true,
        }));
        return { closed: list.hidden, searchStillOpen: MR.stationSearch.isOpen };
      })()`);

      hostReport[filter.key] = one;
    }

    // 7. Одновременно открыт только один список фильтров.
    hostReport.oneAtATime = await evaluate(`(() => {
      document.querySelector("#search-country-trigger").click();
      document.querySelector("#search-language-trigger").click();
      const countryOpen = !document.querySelector("#search-country-list").hidden;
      const languageOpen = !document.querySelector("#search-language-list").hidden;
      document.querySelector("#search-language-trigger").click();
      return { countryOpen, languageOpen };
    })()`);

    // 8. Сброс: обе подписи возвращаются к пустым значениям, фильтры очищены.
    hostReport.reset = await evaluate(`(() => {
      document.querySelector("#search-clear").click();
      return {
        countryValue: document.querySelector("#search-country").value,
        languageValue: document.querySelector("#search-language").value,
        countryLabel: document.querySelector("#search-country-value").textContent,
        languageLabel: document.querySelector("#search-language-value").textContent,
      };
    })()`);
    await sleep(2200);
    hostReport.afterResetCount = await evaluate(`document.querySelector("#search-count").textContent`);

    // Закрыть поиск перед следующей компоновкой.
    await evaluate(`MR.stationSearch.close()`);
    await sleep(400);

    report[host] = hostReport;
  }

  // ===== Светлая тема: список языка на светлой поверхности =====
  await evaluate(`MR.store.setTheme("light")`);
  await sleep(300);
  await evaluate(`MR.store.setLayout("cards")`);
  await sleep(300);
  await evaluate(`MR.commands.run("search:open")`);
  await sleep(500);
  await evaluate(`document.querySelector("#search-language-trigger").click()`);
  await sleep(200);
  report.lightTheme = await evaluate(`(() => {
    const list = document.querySelector("#search-language-list");
    const style = getComputedStyle(list);
    return { backgroundImage: style.backgroundImage, open: !list.hidden };
  })()`);
  await screenshot("dropdown-language-light.png");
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
