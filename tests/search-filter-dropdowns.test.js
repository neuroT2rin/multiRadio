/**
 * tests/search-filter-dropdowns.test.js — BUG[3] + BUG[10]: фильтры
 * «Страна» и «Язык» панели поиска станций.
 *
 * Симптом: нативные <select> #search-country и #search-language браузер
 * раскрывал на ~24+ строки — popup упирался в край экрана и обрезался
 * (размер нативного popup не стилизуется). Требование владельца: список —
 * до 15 видимых строк с внутренней прокруткой.
 *
 * Решение: один кастомный компонент createSearchDropdown (кнопка-триггер +
 * div role=listbox) над скрытым нативным select каждого фильтра. Проверяется
 * без браузера:
 *  1. HTML: разметка обоих дропдаунов (#search-*-trigger, #search-*-list,
 *     скрытый select остаётся носителем значения), label for — на триггер;
 *  2. CSS: потолок списка — 15 строк (max-height: calc(15 * …)) и
 *     внутренняя прокрутка (overflow-y: auto) — и в модалке
 *     (components.css), и в контентном слое «Пульта» (console.css);
 *  3. JS: экземпляры для страны и языка, значение пишется в тот же
 *     скрытый select (change), клавиатура (стрелки/Enter/Esc/Home/End),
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

/* Оба фильтра используют один компонент .search-dropdown* и один набор id-
   префиксов; тесты прогоняются по каждому. */
const FILTERS = [
  {
    key: "country",
    prefix: "search-country",
    label: "Страна",
    empty: "Все страны",
  },
  {
    key: "language",
    prefix: "search-language",
    label: "Язык",
    empty: "Любой язык",
  },
];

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

console.log("\nBUG[3] + BUG[10]: списки фильтров «Страна» и «Язык» — 15 строк с прокруткой");

/* --- 1: разметка --- */

FILTERS.forEach((filter) => {
  const p = filter.prefix;

  test("HTML " + filter.key + ": триггер-кнопка и список role=listbox", () => {
    assert.ok(html.includes('id="' + p + '-trigger"'),
      "нет кнопки-триггера #" + p + "-trigger");
    assert.ok(html.includes('id="' + p + '-list"'),
      "нет контейнера списка #" + p + "-list");
    const trigger = html.match(new RegExp('<button[^>]*id="' + p + '-trigger"[^>]*>'));
    assert.ok(trigger, "нет тега кнопки триггера " + filter.key);
    assert.ok(/aria-haspopup="listbox"/.test(trigger[0]),
      "у триггера нет aria-haspopup=listbox (" + filter.key + ")");
    assert.ok(/aria-expanded="false"/.test(trigger[0]),
      "у триггера нет aria-expanded (" + filter.key + ")");
    assert.ok(new RegExp('aria-controls="' + p + '-list"').test(trigger[0]),
      "триггер не связан со списком через aria-controls (" + filter.key + ")");
    const list = html.match(new RegExp('<div[^>]*id="' + p + '-list"[^>]*>'));
    assert.ok(list, "нет div списка " + filter.key);
    assert.ok(/role="listbox"/.test(list[0]), "у списка нет role=listbox (" + filter.key + ")");
  });

  test("HTML " + filter.key + ": скрытый select остаётся носителем значения", () => {
    const select = html.match(new RegExp('<select[^>]*id="' + p + '"[^>]*>'));
    assert.ok(select, "нет select #" + p);
    assert.ok(/class="[^"]*search-dropdown__native/.test(select[0]),
      "нативный select должен быть скрыт классом search-dropdown__native (" + filter.key + ")");
    assert.ok(/tabindex="-1"/.test(select[0]),
      "скрытый select должен иметь tabindex=-1 (" + filter.key + ")");
    assert.ok(/aria-hidden="true"/.test(select[0]),
      "скрытый select должен быть aria-hidden (" + filter.key + ")");
    assert.ok(html.includes('id="' + p + '-value"'),
      "нет подписи выбранного значения #" + p + "-value");
  });

  test("HTML " + filter.key + ": подпись label указывает на триггер", () => {
    assert.ok(html.includes('for="' + p + '-trigger"'),
      "label «" + filter.label + "» не указывает на триггер #" + p + "-trigger");
  });
});

/* --- 2: CSS-контракт 15 строк --- */

test("CSS: список фильтра в модалке — потолок 15 строк и прокрутка", () => {
  const block = extractBaseBlock(componentsCss, ".search-dropdown__list");
  assert.notStrictEqual(block, null, "нет базового правила .search-dropdown__list");
  const lines = declarations(block.body);
  const maxHeight = findLine(lines, "max-height:");
  assert.ok(maxHeight, "нет max-height у списка фильтров");
  assert.ok(/max-height:\s*calc\(15\s*\*/.test(maxHeight),
    "потолок не выражен как 15 строк: " + maxHeight);
  assert.ok(findLine(lines, "overflow-y: auto"), "нет внутренней прокрутки у списка фильтров");
  /* 1em в формуле резолвится шрифтом списка: без явного font-size
     наследуется 15px модалки и потолок вырастает до ~17 строк (замер
     CDP: 558px при строке 32.8px = 17 видимых). Явный font-size =
     шрифту пункта держит 15 строк ровно. */
  const fontSize = findLine(lines, "font-size:");
  assert.ok(fontSize, "нет font-size у списка — 1em в формуле резолвится крупным шрифтом хоста");
  const optionBlock = extractBaseBlock(componentsCss, ".search-dropdown__option");
  const optionFont = findLine(declarations(optionBlock.body), "font-size:");
  assert.ok(fontSize.replace(/\s/g, "") === optionFont.replace(/\s/g, ""),
    "font-size списка (" + fontSize + ") должен совпадать со шрифтом пункта (" + optionFont + ")");
});

test("CSS: список фильтра в слое «Пульта» — тот же потолок 15 строк", () => {
  const block = extractBlock(pultCss,
    ".pult-layer__body .pult-search-panel .search-dropdown__list");
  assert.notStrictEqual(block, null,
    "нет правила списка фильтров для контентного слоя «Пульта»");
  const lines = declarations(block.body);
  const maxHeight = findLine(lines, "max-height:");
  assert.ok(maxHeight, "нет max-height у списка слоя");
  assert.ok(/max-height:\s*calc\(15\s*\*/.test(maxHeight),
    "потолок слоя не выражен как 15 строк: " + maxHeight);
  assert.ok(findLine(lines, "overflow-y: auto"), "нет внутренней прокрутки у списка слоя");
});

test("CSS: пункт списка — строка с line-height, а не растягивается", () => {
  const block = extractBaseBlock(componentsCss, ".search-dropdown__option");
  assert.notStrictEqual(block, null, "нет базового правила .search-dropdown__option");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "flex: 0 0 auto"),
    "пункт не должен расти по высоте (flex: 0 0 auto)");
  assert.ok(findLine(lines, "line-height:"),
    "у пункта должен быть явный line-height (высота строки предсказуема)");
});

test("CSS: триггер стилизован как поле фильтра (flex, cursor)", () => {
  const block = extractBaseBlock(componentsCss, ".search-dropdown__trigger");
  assert.notStrictEqual(block, null, "нет базового правила .search-dropdown__trigger");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "display: flex"), "триггер — flex-строка");
  assert.ok(findLine(lines, "cursor: pointer"), "триггер кликабелен");
  const hidden = extractBaseBlock(componentsCss, ".search-dropdown__native");
  assert.notStrictEqual(hidden, null, "нет правила скрытия нативного select");
  const hiddenLines = declarations(hidden.body);
  assert.ok(findLine(hiddenLines, "pointer-events: none") ||
    findLine(hiddenLines, "clip-path:"),
    "нативный select визуально скрыт, но остаётся в потоке для value");
});

test("CSS: выбранный пункт помечен цветом и галочкой", () => {
  const block = extractBaseBlock(componentsCss, ".search-dropdown__option.is-selected");
  assert.notStrictEqual(block, null, "нет правила .is-selected");
  assert.ok(findLine(declarations(block.body), "color: var(--accent)"),
    "выбранный пункт не выделен акцентом");
  assert.ok(componentsCss.includes(".search-dropdown__option.is-selected::before"),
    "нет галочки у выбранного пункта (::before)");
});

test("CSS: светлая тема перекрашивает список", () => {
  const block = extractBlock(componentsCss, 'html[data-theme="light"] .search-dropdown__list');
  assert.notStrictEqual(block, null, "нет светлой темы у списка фильтров");
  assert.ok(findLine(declarations(block.body), "background:"),
    "светлая тема не перекрашивает фон списка фильтров");
});

/* --- 3: JS-контракт поведения --- */

test("JS: один компонент createSearchDropdown на оба фильтра", () => {
  assert.ok(stationSearchJs.includes("function createSearchDropdown"),
    "нет компонента createSearchDropdown");
  FILTERS.forEach((filter) => {
    assert.ok(stationSearchJs.includes('prefix: "' + filter.prefix + '"'),
      "компонент не создаётся для фильтра " + filter.key);
  });
  assert.ok(stationSearchJs.includes('emptyLabel: "Все страны"'),
    "нет подписи пустого значения страны");
  assert.ok(stationSearchJs.includes('emptyLabel: "Любой язык"'),
    "нет подписи пустого значения языка");
});

test("JS: список строится из скрытого select (один источник истины)", () => {
  assert.ok(stationSearchJs.includes("function build()"),
    "нет функции построения списка");
  assert.ok(stationSearchJs.includes('select.querySelectorAll("option")'),
    "пункты берутся из option скрытого select");
  assert.ok(/role:\s*"option"/.test(stationSearchJs),
    "пункты создаются с role=option");
  assert.ok(stationSearchJs.includes('class: "search-dropdown__option"'),
    "пункты не используют общий класс search-dropdown__option");
});

test("JS: выбор пишет значение в скрытый select и запускает change", () => {
  assert.ok(stationSearchJs.includes("function choose(code)"),
    "нет функции выбора пункта");
  const idx = stationSearchJs.indexOf("function choose(code)");
  const body = stationSearchJs.slice(idx, idx + 700);
  assert.ok(body.includes("select.value = code"),
    "значение не пишется в скрытый select");
  assert.ok(body.includes('dispatchEvent(new global.Event("change"))'),
    "выбор не диспатчит change (поиск не запускается)");
});

test("JS: клавиатура списка — стрелки, Home/End, Enter/Space", () => {
  assert.ok(stationSearchJs.includes("function onListKeydown"),
    "нет обработчика клавиатуры списка");
  const idx = stationSearchJs.indexOf("function onListKeydown");
  const body = stationSearchJs.slice(idx, idx + 900);
  ["ArrowDown", "ArrowUp", "Home", "End", "Enter"].forEach((key) => {
    assert.ok(body.includes('"' + key + '"'), "нет клавиши " + key);
  });
});

test("JS: Esc закрывает список, не закрывая панель поиска", () => {
  assert.ok(stationSearchJs.includes("function onSearchDropdownKeydown"),
    "нет обработчика Esc у дропдаунов");
  const idx = stationSearchJs.indexOf("function onSearchDropdownKeydown");
  const body = stationSearchJs.slice(idx, idx + 500);
  assert.ok(body.includes("stopImmediatePropagation"),
    "Esc должен перехватываться раньше модалки/слоя");
  assert.ok(body.includes("close({ refocus: true })"),
    "Esc не закрывает список");
});

test("JS: клик-вне, прокрутка и resize закрывают список", () => {
  assert.ok(stationSearchJs.includes("function onSearchDropdownDocumentClick"),
    "нет обработчика клика-вне");
  assert.ok(stationSearchJs.includes("function onSearchDropdownPanelScroll"),
    "нет обработчика прокрутки (список липнет к полю при скролле панели)");
  assert.ok(stationSearchJs.includes("function onSearchDropdownViewportChange"),
    "нет обработчика resize");
});

test("JS: дропдауны инициализируются и синхронизируются со значением", () => {
  assert.ok(stationSearchJs.includes("function setupSearchDropdowns"),
    "нет инициализации дропдаунов");
  assert.ok(stationSearchJs.includes("function syncSearchDropdowns"),
    "нет синхронизации подписей триггеров со значением select");
  const resetIdx = stationSearchJs.indexOf("function resetFilters");
  const resetBody = stationSearchJs.slice(resetIdx, resetIdx + 400);
  assert.ok(resetBody.includes("syncSearchDropdowns"),
    "сброс фильтров не обновляет подписи триггеров");
});

test("JS: контракты прежних select живы (value читается как раньше)", () => {
  assert.ok(stationSearchJs.includes("countryCode: countrySelect ? countrySelect.value"),
    "collectFilters больше не читает value скрытого select страны");
  assert.ok(stationSearchJs.includes("language: languageSelect ? languageSelect.value"),
    "collectFilters больше не читает value скрытого select языка");
  assert.ok(stationSearchJs.includes('countrySelect.addEventListener("change", runSearch)'),
    "change скрытого select страны больше не запускает поиск");
  assert.ok(stationSearchJs.includes('languageSelect.addEventListener("change", runSearch)'),
    "change скрытого select языка больше не запускает поиск");
});

test("JS: одновременно открыт только один список фильтров", () => {
  const idx = stationSearchJs.indexOf("function openList()");
  assert.ok(idx !== -1, "нет openList()");
  const body = stationSearchJs.slice(idx, idx + 500);
  assert.ok(body.includes("other.isOpen()") && body.includes("other.close("),
    "открытие второго дропдауна не закрывает первый");
});

test("JS: уборка закрывает/снимает оба дропдауна", () => {
  const cleanupIdx = stationSearchJs.indexOf("function cleanupSearch");
  assert.ok(stationSearchJs.slice(cleanupIdx, cleanupIdx + 500).includes("closeSearchDropdowns"),
    "cleanupSearch не закрывает списки фильтров");
  const disposeIdx = stationSearchJs.indexOf("function dispose");
  assert.ok(stationSearchJs.slice(disposeIdx, disposeIdx + 700).includes("teardownSearchDropdowns"),
    "dispose не снимает дропдауны фильтров");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
