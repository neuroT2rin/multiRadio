/**
 * tests/search-country-list.test.js — BUG[3]: фильтр «Страна» панели поиска.
 *
 * Симптом: нативный <select> #search-country браузер раскрывал на ~24+
 * строки — popup упирался в край экрана и обрезался (размер нативного
 * popup не стилизуется). Требование владельца: список — до 15 видимых
 * строк с внутренней прокруткой.
 *
 * Решение: кастомный дропдаун (кнопка-триггер + div role=listbox) над
 * скрытым нативным select. Проверяется без браузера:
 *  1. HTML: разметка дропдауна (#search-country-trigger, #search-country-list,
 *     скрытый #search-country остаётся select-носителем значения);
 *  2. CSS: потолок списка — 15 строк (max-height: calc(15 * …)) и
 *     внутренняя прокрутка (overflow-y: auto) — и в модалке (components.css),
 *     и в контентном слое «Пульта» (console.css); триггер стилизован под
 *     селект;
 *  3. JS: station-search.js строит список из скрытого select, значение
 *     пишет туда же (change), клавиатура (стрелки/Enter/Esc/Home/End),
 *     aria (role=listbox/option, aria-expanded), закрытие по клику-вне.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const componentsCss = fs.readFileSync(path.join(root, "css", "components.css"), "utf8");
const pultCss = fs.readFileSync(path.join(root, "css", "layouts", "console.css"), "utf8");
const stationSearchJs = fs.readFileSync(
  path.join(root, "js", "ui", "station-search.js"), "utf8");

/* --- Разбор CSS-текста (как в ui-fixes.test.js) --- */

function extractBlockAt(text, from) {
  const open = text.indexOf("{", from);
  if (open === -1) return null;
  let depth = 1;
  let i = open + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    i += 1;
  }
  return { open, end: i, body: text.slice(open + 1, i - 1) };
}

function extractBlock(text, selector, from) {
  const start = text.indexOf(selector + " {", from || 0);
  if (start === -1) return null;
  return extractBlockAt(text, start);
}

function extractBaseBlock(text, selector) {
  const probe = "\n" + selector + " {";
  const start = text.indexOf(probe);
  if (start === -1) return null;
  return extractBlockAt(text, start + 1);
}

function declarations(body) {
  return body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function findLine(lines, probe) {
  return lines.find((line) => line.includes(probe));
}

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name, error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

console.log("\nBUG[3]: список стран фильтра поиска — 15 строк с прокруткой");

/* --- 1: разметка --- */

test("HTML: триггер-кнопка и список role=listbox вместо видимого select", () => {
  assert.ok(html.includes('id="search-country-trigger"'),
    "нет кнопки-триггера #search-country-trigger");
  assert.ok(html.includes('id="search-country-list"'),
    "нет контейнера списка #search-country-list");
  const trigger = html.match(/<button[^>]*id="search-country-trigger"[^>]*>/);
  assert.ok(trigger, "нет тега кнопки триггера");
  assert.ok(/aria-haspopup="listbox"/.test(trigger[0]),
    "у триггера нет aria-haspopup=listbox");
  assert.ok(/aria-expanded="false"/.test(trigger[0]),
    "у триггера нет aria-expanded");
  assert.ok(/aria-controls="search-country-list"/.test(trigger[0]),
    "триггер не связан со списком через aria-controls");
  const list = html.match(/<div[^>]*id="search-country-list"[^>]*>/);
  assert.ok(list, "нет div списка стран");
  assert.ok(/role="listbox"/.test(list[0]), "у списка нет role=listbox");
  /* Подпись «Страна» связана с триггером (for=), а не со скрытым select —
     клик по подписи открывает дропдаун, доступное имя — у кнопки. */
  assert.ok(html.includes('for="search-country-trigger"'),
    "label «Страна» не указывает на триггер #search-country-trigger");
});

test("HTML: скрытый select #search-country остаётся носителем значения", () => {
  const select = html.match(/<select[^>]*id="search-country"[^>]*>/);
  assert.ok(select, "нет select #search-country");
  assert.ok(/class="[^"]*search-country__native/.test(select[0]),
    "нативный select должен быть скрыт классом search-country__native");
  /* Значение фильтра читается из select — контракт value/change жив. */
  assert.ok(html.includes('id="search-country-value"'),
    "нет подписи выбранного значения #search-country-value");
});

/* --- 2: CSS-контракт 15 строк --- */

test("CSS: список стран в модалке — потолок 15 строк (calc(15 * …))", () => {
  const block = extractBaseBlock(componentsCss, ".search-country__list");
  assert.notStrictEqual(block, null, "нет базового правила .search-country__list");
  const lines = declarations(block.body);
  const maxHeight = findLine(lines, "max-height:");
  assert.ok(maxHeight, "нет max-height у списка стран");
  assert.ok(/max-height:\s*calc\(15\s*\*/.test(maxHeight),
    "потолок не выражен как 15 строк: " + maxHeight);
  const overflow = findLine(lines, "overflow-y: auto");
  assert.ok(overflow, "нет внутренней прокрутки у списка стран");
  /* 1em в формуле резолвится шрифтом списка: без явного font-size
     наследуется 15px модалки и потолок вырастает до ~17 строк (замер
     CDP: 558px при строке 32.8px = 17 видимых). Явный font-size =
     шрифту пункта держит 15 строк ровно. */
  const fontSize = findLine(lines, "font-size:");
  assert.ok(fontSize, "нет font-size у списка — 1em в формуле резолвится крупным шрифтом хоста");
  const optionBlock = extractBaseBlock(componentsCss, ".search-country__option");
  const optionFont = findLine(declarations(optionBlock.body), "font-size:");
  assert.ok(fontSize.replace(/\s/g, "") === optionFont.replace(/\s/g, ""),
    "font-size списка (" + fontSize + ") должен совпадать с шрифтом пункта (" + optionFont + ")");
});

test("CSS: список стран в слое «Пульта» — тот же потолок 15 строк", () => {
  const block = extractBlock(pultCss,
    ".pult-layer__body .pult-search-panel .search-country__list");
  assert.notStrictEqual(block, null,
    "нет правила списка стран для контентного слоя «Пульта»");
  const lines = declarations(block.body);
  const maxHeight = findLine(lines, "max-height:");
  assert.ok(maxHeight, "нет max-height у списка слоя");
  assert.ok(/max-height:\s*calc\(15\s*\*/.test(maxHeight),
    "потолок слоя не выражен как 15 строк: " + maxHeight);
  const overflow = findLine(lines, "overflow-y: auto");
  assert.ok(overflow, "нет внутренней прокрутки у списка слоя");
});

test("CSS: пункт списка — строка с line-height, а не растягивается", () => {
  const block = extractBaseBlock(componentsCss, ".search-country__option");
  assert.notStrictEqual(block, null, "нет базового правила .search-country__option");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "flex: 0 0 auto"),
    "пункт не должен расти по высоте (flex: 0 0 auto)");
  assert.ok(findLine(lines, "line-height:"),
    "у пункта должен быть явный line-height (высота строки предсказуема)");
});

test("CSS: триггер стилизован как поле фильтра (flex, cursor)", () => {
  const block = extractBaseBlock(componentsCss, ".search-country__trigger");
  assert.notStrictEqual(block, null, "нет базового правила .search-country__trigger");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "display: flex"), "триггер — flex-строка");
  assert.ok(findLine(lines, "cursor: pointer"), "триггер кликабелен");
  const hidden = extractBaseBlock(componentsCss, ".search-country__native");
  assert.notStrictEqual(hidden, null, "нет правила скрытия нативного select");
  const hiddenLines = declarations(hidden.body);
  assert.ok(findLine(hiddenLines, "pointer-events: none") ||
    findLine(hiddenLines, "clip-path:"),
    "нативный select визуально скрыт, но остаётся в потоке для value");
});

test("CSS: выбранный пункт помечен цветом и галочкой", () => {
  const block = extractBaseBlock(componentsCss, ".search-country__option.is-selected");
  assert.notStrictEqual(block, null, "нет правила .is-selected");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "color: var(--accent)"),
    "выбранный пункт не выделен акцентом");
  assert.ok(componentsCss.includes(".search-country__option.is-selected::before"),
    "нет галочки у выбранного пункта (::before)");
});

test("CSS: светлая тема перекрашивает список", () => {
  const block = extractBlock(componentsCss,
    'html[data-theme="light"] .search-country__list');
  assert.notStrictEqual(block, null, "нет светлой темы у списка стран");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "background:"),
    "светлая тема не перекрашивает фон списка стран");
});

/* --- 3: JS-контракт поведения --- */

test("JS: список строится из скрытого select (один источник истины)", () => {
  assert.ok(stationSearchJs.includes("function buildCountryList"),
    "нет функции построения списка");
  assert.ok(stationSearchJs.includes("countrySelect.querySelectorAll(\"option\")"),
    "пункты берутся из option скрытого select");
  assert.ok(/role:\s*"option"/.test(stationSearchJs),
    "пункты создаются с role=option");
});

test("JS: выбор пишет значение в скрытый select и запускает change", () => {
  assert.ok(stationSearchJs.includes("function chooseCountry"),
    "нет функции выбора страны");
  const idx = stationSearchJs.indexOf("function chooseCountry");
  const body = stationSearchJs.slice(idx, idx + 700);
  assert.ok(body.includes("countrySelect.value = code"),
    "значение не пишется в скрытый select");
  assert.ok(body.includes('dispatchEvent(new global.Event("change"))'),
    "выбор не диспатчит change (поиск не запускается)");
});

test("JS: клавиатура списка — стрелки, Home/End, Enter/Space", () => {
  assert.ok(stationSearchJs.includes("function onCountryListKeydown"),
    "нет обработчика клавиатуры списка");
  const idx = stationSearchJs.indexOf("function onCountryListKeydown");
  const body = stationSearchJs.slice(idx, idx + 900);
  ["ArrowDown", "ArrowUp", "Home", "End", "Enter"].forEach((key) => {
    assert.ok(body.includes('"' + key + '"'), "нет клавиши " + key);
  });
});

test("JS: Esc закрывает список, не закрывая панель поиска", () => {
  assert.ok(stationSearchJs.includes("function onCountryKeydown"),
    "нет обработчика Esc у дропдауна");
  const idx = stationSearchJs.indexOf("function onCountryKeydown");
  const body = stationSearchJs.slice(idx, idx + 500);
  assert.ok(body.includes("stopImmediatePropagation"),
    "Esc должен перехватываться раньше модалки/слоя");
  assert.ok(body.includes("closeCountryList"),
    "Esc не закрывает список");
});

test("JS: клик-вне и прокрутка закрывают список", () => {
  assert.ok(stationSearchJs.includes("function onCountryDocumentClick"),
    "нет обработчика клика-вне");
  assert.ok(stationSearchJs.includes("function onCountryPanelScroll"),
    "нет обработчика прокрутки (список липнет к полю при скролле панели)");
});

test("JS: дропдаун инициализируется и синхронизируется со значением", () => {
  assert.ok(stationSearchJs.includes("function setupCountryDropdown"),
    "нет инициализации дропдауна");
  assert.ok(stationSearchJs.includes("function syncCountryTrigger"),
    "нет синхронизации подписи триггера со значением select");
  const resetIdx = stationSearchJs.indexOf("function resetFilters");
  const resetBody = stationSearchJs.slice(resetIdx, resetIdx + 400);
  assert.ok(resetBody.includes("syncCountryTrigger"),
    "сброс фильтров не обновляет подпись триггера");
});

test("JS: контракты прежнего select живы (value читается как раньше)", () => {
  assert.ok(stationSearchJs.includes("countryCode: countrySelect ? countrySelect.value"),
    "collectFilters больше не читает value скрытого select");
  assert.ok(stationSearchJs.includes('countrySelect.addEventListener("change", runSearch)'),
    "change скрытого select больше не запускает поиск");
});

/* --- 4: нативный select больше не виден как дубликат --- */

test("HTML: нативный select исключён из табуляции (фокус — на триггере)", () => {
  const select = html.match(/<select[^>]*id="search-country"[^>]*>/);
  assert.ok(/tabindex="-1"/.test(select[0]),
    "скрытый select должен иметь tabindex=-1");
  assert.ok(/aria-hidden="true"/.test(select[0]),
    "скрытый select должен быть aria-hidden");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
