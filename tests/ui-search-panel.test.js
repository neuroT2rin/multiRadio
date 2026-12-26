/**
 * tests/ui-search-panel.test.js — CSS-контракт №24: поиск станций в «Пульте»
 * раскрывается на всю панель, фильтры стоят эргономично, плитки считают
 * число колонок динамически по ширине контейнера.
 * Запуск: node tests/ui-search-panel.test.js
 *
 * Проверяется текст CSS без браузера:
 *  1. Панель поиска в контентном слое «Пульта» (.pult-layer__body
 *     .pult-search-panel) заполняет всю ширину слоя: width: 100%, без
 *     max-height (прокрутку держит .pult-layer__body). B09: сам слой
 *     открывается wide:true и снимает общее ограничение 912px — панель
 *     занимает всю ширину #pult-main.
 *  2. Корень слоя (3 класса, без префикса компоновки — T09: число
 *     префиксных правил не растёт) специфичнее модального ограничения
 *     html[data-layout="console"] .modal__panel--search { width: min(94vw, 760px) },
 *     иначе панель «застревает» на модальных 760px (баг №24).
 *  3. Фильтры (запрос/страна/жанр/язык) в слое раскладываются в один ряд
 *     пропорционально ширине (minmax-колонки), запрос шире селектов;
 *     узкие экраны складывают их media-блоками.
 *  4. Вид «плитками» (.search-results--grid) в обоих режимах задаёт колонки
 *     формулой auto-fill + minmax — количество карточек в ряду считает сам
 *     CSS по ширине контейнера, фиксированного repeat(N, …) нет.
 *  5. Модалка поиска «Карточек» (.modal__panel--search в components.css)
 *     не тронута: прежняя ширина min(96vw, 980px) и базовые правила фильтров
 *     с grid-раскладкой остаются.
 *  6. JS-контракт B10 жив: station-search.js по-прежнему переносит
 *     .modal__panel в слой (класс pult-search-panel, id "search").
 *  7. B09: внутренности панели оформлены «Пультом», а не «Карточками»:
 *     плоские 2px-радиусы, нейтральные карточки без карточной заливки,
 *     health-точка без свечения, кнопка меню групп без синего градиента,
 *     поповер групп залит цветом основного фона --pult-bg (фикс: плавающие
 *     панели — один цвет, без градиентов).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const pultCssPath = path.join(__dirname, "..", "css", "layouts", "console.css");
const componentsCssPath = path.join(__dirname, "..", "css", "components.css");
const stationSearchJsPath = path.join(__dirname, "..", "js", "ui", "station-search.js");

const pultCss = fs.readFileSync(pultCssPath, "utf8");
const componentsCss = fs.readFileSync(componentsCssPath, "utf8");
const stationSearchJs = fs.readFileSync(stationSearchJsPath, "utf8");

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

function declarations(body) {
  return body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function findLine(lines, probe) {
  return lines.find((line) => line.includes(probe));
}

/* B09: слой «Пульта» без префикса компоновки — он и так существует только
   в контентном слое #pult-panel-layer (#pult-root скрыт вне console).
   Корень панели — 3 класса: этого хватает, чтобы перебить модальное
   ограничение .modal__panel--search (0,2,1) и снять карточные стили. */
const LAYER_SCOPE = ".pult-layer__body .pult-search-panel";
const LAYER_PANEL = ".pult-layer__body--wide .pult-embedded-panel.pult-search-panel";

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

console.log("\n№24: поиск станций в «Пульте» — панель, эргономика, динамические плитки");

/* --- 1: панель на всю область слоя --- */

test("панель поиска в слое растягивается на всю ширину (width: 100%)", () => {
  const block = extractBlock(pultCss, LAYER_PANEL);
  assert.notStrictEqual(block, null, "нет правила " + LAYER_PANEL);
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "width: 100%"),
    "панель не растянута на ширину слоя — баг «урезанной» панели");
});

test("панель поиска в слое без модального max-height", () => {
  const block = extractBlock(pultCss, LAYER_PANEL);
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "max-height: none"),
    "прокрутку должен держать .pult-layer__body, а не сама панель");
});

test("3.18.15: фон панели поиска в слое — вторая заливка как у таблицы", () => {
  const block = extractBlock(pultCss, LAYER_PANEL);
  const lines = declarations(block.body);
  const background = findLine(lines, "background:");
  assert.ok(background, "у панели поиска в слое нет фона");
  assert.ok(/background:\s*var\(--pult-main\)\s*!important/.test(background),
    "3.18.15: фон панели поиска не повторяет вторую заливку --pult-main " +
    "таблицы «Все станции» (получится светлее/прозрачнее списка)");
  assert.ok(findLine(lines, "min-height: 100%"),
    "3.18.15: панель поиска не занимает всю высоту слоя — под ней будет полоса");
});

test("B09: слой поиска wide снимает общее ограничение 912px", () => {
  const block = extractBlock(pultCss, ".pult-main .pult-layer__body.pult-layer__body--wide");
  assert.notStrictEqual(block, null, "нет правила .pult-layer__body--wide");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "max-width: none"),
    "широкий слой не снимает ограничение --pult-layer-width (912px)");
  assert.ok(findLine(lines, "width: 100%"),
    "широкий слой не растягивается на ширину #pult-main");
});

test("селекторы слоя специфичнее модального ограничения 760px", () => {
  /* Модальное правило: html[data-layout="console"] .modal__panel--search
     (специфичность 0,2,1). Корень слоя — .pult-layer__body--wide
     .pult-embedded-panel.pult-search-panel (0,3,0) — перебивает его, хотя
     и не несёт префикса компоновки (T09: число префиксных правил не растёт). */
  assert.ok(pultCss.includes(LAYER_PANEL + " {"),
    "нет корневого правила .pult-search-panel в широком слое");
  /* Само модальное ограничение остаётся (фолбэк-модалка поиска в «Пульте»). */
  const modalRule = extractBlock(pultCss, "html[data-layout=\"console\"] .modal__panel--search");
  assert.notStrictEqual(modalRule, null, "нет модального правила ширины поиска");
  const modalLines = declarations(modalRule.body);
  assert.ok(findLine(modalLines, "width: min(94vw, 760px)"),
    "модальное правило .modal__panel--search изменено — фолбэк сломан");
  /* Слой перебивает модалку по числу классов в селекторе. */
  const layerClasses = (LAYER_PANEL.match(/\./g) || []).length;
  const modalClasses = ("html[data-layout=\"console\"] .modal__panel--search".match(/\./g) || []).length;
  assert.ok(layerClasses > modalClasses,
    "селектор слоя не специфичнее модального ограничения");
});

test("шапка перенесённой панели скрыта, body без ограничения", () => {
  const header = extractBlock(pultCss, LAYER_SCOPE + " .modal__header");
  assert.notStrictEqual(header, null, "нет правила скрытия .modal__header в слое");
  const headerLines = declarations(header.body);
  assert.ok(findLine(headerLines, "display: none"),
    "заголовок дублирует шапку слоя — должен быть скрыт");
  const body = extractBlock(pultCss, LAYER_SCOPE + " .modal__body");
  assert.notStrictEqual(body, null, "нет правила .modal__body в слое");
  const bodyLines = declarations(body.body);
  assert.ok(findLine(bodyLines, "max-height: none"),
    ".modal__body в слое не должен ограничивать высоту");
});

test("результаты в слое не скроллятся сами (прокрутка — у слоя)", () => {
  const block = extractBlock(pultCss, LAYER_SCOPE + " .search-results");
  assert.notStrictEqual(block, null, "нет правила .search-results в слое");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "max-height: none"),
    ".search-results в слое не должен иметь собственного max-height");
  assert.ok(findLine(lines, "overflow: visible"),
    "прокрутку держит .pult-layer__body");
});

/* --- 2: эргономика фильтров --- */

test("фильтры в слое — пропорциональная раскладка из 4 колонок", () => {
  const block = extractBlock(pultCss, LAYER_SCOPE + " .search-filters");
  assert.notStrictEqual(block, null, "нет правила .search-filters в слое");
  const lines = declarations(block.body);
  const columns = findLine(lines, "grid-template-columns:");
  assert.ok(columns, "нет grid-template-columns у фильтров слоя");
  /* Четыре minmax-колонки: запрос (2.4fr) шире селектов (по 1fr) — поля
     растягиваются пропорционально ширине слоя, а не сжимаются в столбец. */
  const minmaxCount = (columns.match(/minmax\(/g) || []).length;
  assert.strictEqual(minmaxCount, 4,
    "фильтры не занимают один ряд из 4 полей: " + columns);
  assert.ok(columns.includes("2.4fr"), "поле запроса не шире остальных: " + columns);
  const frCount = (columns.match(/1fr/g) || []).length;
  assert.ok(frCount >= 3, "селекты без 1fr: " + columns);
});

test("фильтры в слое складываются на узких экранах (≤760px и ≤430px)", () => {
  [760, 430].forEach((width) => {
    const mediaStart = pultCss.indexOf("@media (max-width: " + width + "px)");
    assert.ok(mediaStart !== -1, "нет media-блока " + width + "px");
    /* Ищем правило фильтров внутри блока. */
    const scoped = pultCss.slice(mediaStart);
    const rule = extractBlock(scoped, LAYER_SCOPE + " .search-filters");
    assert.notStrictEqual(rule, null, "нет правила фильтров в media " + width + "px");
  });
});

/* --- 3: динамические плитки --- */

test("плитки в слое — auto-fill + minmax (динамический подсчёт колонок)", () => {
  const block = extractBlock(pultCss, LAYER_SCOPE + " .search-results--grid");
  assert.notStrictEqual(block, null, "нет правила .search-results--grid в слое");
  const lines = declarations(block.body);
  const columns = findLine(lines, "grid-template-columns:");
  assert.ok(columns, "нет grid-template-columns у плиток слоя");
  assert.ok(columns.includes("auto-fill"), "плитки без auto-fill: " + columns);
  assert.ok(columns.includes("minmax("), "плитки без minmax: " + columns);
  assert.ok(columns.includes("240px, 1fr"), "плитка слоя должна быть компактнее модальной (240px): " + columns);
});

test("плитки базовой модалки — тоже auto-fill + minmax", () => {
  const block = extractBlock(componentsCss, ".search-results--grid");
  assert.notStrictEqual(block, null, "нет базового правила .search-results--grid");
  const lines = declarations(block.body);
  const columns = findLine(lines, "grid-template-columns:");
  assert.ok(columns, "нет grid-template-columns у базовых плиток");
  assert.ok(columns.includes("auto-fill") && columns.includes("minmax("),
    "базовые плитки должны считать колонки динамически: " + columns);
  /* Мобильное переопределение — одна колонка, тоже без фикс. числа. */
  const mediaStart = componentsCss.indexOf("@media (max-width: 430px)");
  const scoped = componentsCss.slice(mediaStart);
  const mobile = extractBlock(scoped, ".search-results--grid");
  assert.notStrictEqual(mobile, null, "нет мобильного правила плиток");
  const mobileLines = declarations(mobile.body);
  const mobileColumns = findLine(mobileLines, "grid-template-columns:");
  assert.ok(mobileColumns && !/repeat\(\s*\d+\s*,/.test(mobileColumns),
    "мобильные плитки не должны иметь фиксированное repeat(N, …): " + mobileColumns);
});

test("ни в одном правиле плиток нет фиксированного repeat(N, …)", () => {
  /* Проверяем только правила вида … .search-results--grid { … } — у фильтров
     repeat(2, …) в media-блоках легитимен (это не плитки). */
  [pultCss, componentsCss].forEach((css, index) => {
    let cursor = css.indexOf(".search-results--grid");
    while (cursor !== -1) {
      const block = extractBlockAt(css, cursor);
      const lines = declarations(block.body);
      const columns = findLine(lines, "grid-template-columns:");
      if (columns) {
        assert.ok(!/repeat\(\s*\d+\s*,/.test(columns),
          "правило плиток №" + index + " содержит фиксированное число колонок: " + columns);
      }
      cursor = css.indexOf(".search-results--grid", block.end);
    }
  });
});

/* --- 4: B09 — оформление «Пульта», а не «Карточек» --- */

test("B09: строки-карточки поиска — плоские 2px, без карточной заливки", () => {
  const block = extractBlock(pultCss, LAYER_SCOPE + " .search-card");
  assert.notStrictEqual(block, null, "нет правила карточек в слое");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "border-radius: 2px"),
    "карточка поиска осталась с радиусом «Карточек» (12px)");
  assert.ok(findLine(lines, "background: transparent"),
    "карточка поиска осталась с заливкой «Карточек»");
});

test("B09: health-точка поиска — без свечения, как .pult-row__health", () => {
  const block = extractBlock(pultCss, LAYER_SCOPE + " .health-dot");
  assert.notStrictEqual(block, null, "нет правила health-точки в слое");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "box-shadow: none"),
    "health-точка сохранила карточное свечение");
  assert.ok(findLine(lines, "width: 6px"), "health-точка не компактная (6px)");
});

test("B09: меню групп — плоский поповер «Пульта», без синего градиента", () => {
  const toggle = extractBlock(pultCss, LAYER_SCOPE + " .search-card__add-toggle");
  assert.notStrictEqual(toggle, null, "нет правила кнопки меню групп в слое");
  const toggleLines = declarations(toggle.body);
  assert.ok(findLine(toggleLines, "background: var(--pult-accent)"),
    "кнопка меню групп не перекрашена акцентом «Пульта»");
  assert.ok(findLine(toggleLines, "box-shadow: none"),
    "у кнопки меню групп осталось карточное свечение");
  const menu = extractBlock(pultCss, LAYER_SCOPE + " .search-add-menu");
  assert.notStrictEqual(menu, null, "нет правила меню групп в слое");
  const menuLines = declarations(menu.body);
  assert.ok(findLine(menuLines, "background: var(--pult-bg)"),
    "меню групп не на цвете основного фона «Пульта» (--pult-bg)");
  assert.ok(findLine(menuLines, "border-radius: 2px"),
    "у меню групп остался карточный радиус");
});

test("B09: тумблер вида — сегментированный контрол «Пульта»", () => {
  const block = extractBlock(pultCss, LAYER_SCOPE + " .view-switch__btn[aria-pressed=\"true\"]");
  assert.notStrictEqual(block, null, "нет правила активной кнопки вида");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "background: var(--pult-accent)"),
    "активный вид не использует акцент «Пульта»");
});

/* --- 4: модалка «Карточек» не тронута --- */

test("модалка поиска «Карточек» сохранила прежнюю геометрию", () => {
  const block = extractBlock(componentsCss, ".modal__panel--search");
  assert.notStrictEqual(block, null, "нет базового правила .modal__panel--search");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "width: min(96vw, 980px)"),
    "ширина модалки поиска изменена — «Карточки» сломаны");
  assert.ok(findLine(lines, "max-height: min(90vh, 940px)"),
    "высота модалки поиска изменена");
});

test("базовые фильтры модалки — прежняя сетка 4 колонок", () => {
  const block = extractBlock(componentsCss, ".search-filters");
  assert.notStrictEqual(block, null, "нет базового правила .search-filters");
  const lines = declarations(block.body);
  const columns = findLine(lines, "grid-template-columns:");
  assert.ok(columns && columns.includes("repeat(4, minmax(0, 1fr))"),
    "базовая раскладка фильтров изменена: " + columns);
  const query = extractBlock(componentsCss, ".search-filters__query");
  assert.notStrictEqual(query, null, "нет базового правила .search-filters__query");
  const queryLines = declarations(query.body);
  assert.ok(findLine(queryLines, "grid-column: span 2"),
    "запрос в модалке должен занимать 2 колонки");
});

/* --- 5: JS-контракт B10 жив --- */

test("station-search.js по-прежнему открывает поиск слоем «Пульта»", () => {
  assert.ok(stationSearchJs.includes('classList.add("pult-search-panel")'),
    "класс pult-search-panel больше не ставится на панель");
  assert.ok(/id:\s*"search"/.test(stationSearchJs),
    "слой поиска больше не открывается с id \"search\"");
  assert.ok(stationSearchJs.includes("function openPanelLayer"),
    "нет функции переноса панели в слой");
  assert.ok(/wide:\s*true/.test(stationSearchJs),
    "слой поиска не запрашивает wide:true — панель останется колонкой 912px");
});

/* --- 6: корневая причина №24 — баланс скобок CSS --- */

test("все CSS-файлы сбалансированы по скобкам (незакрытый @media глотает правила)", () => {
  /* Первопричина бага №24: в css/layouts/console.css не закрывался
     @media (max-width: 900px) — все B10-правила поиска в конце файла
     оказывались вложены в него и не применялись на десктопе: панель
     получала модальную геометрию (760×90vh), как в «Карточках». */
  const cssDir = path.join(__dirname, "..", "css");
  fs.readdirSync(cssDir)
    .filter((name) => name.endsWith(".css"))
    .forEach((name) => {
      const text = fs.readFileSync(path.join(cssDir, name), "utf8");
      let depth = 0;
      let inComment = false;
      for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        const next = text[i + 1];
        if (inComment) {
          if (ch === "*" && next === "/") { inComment = false; i += 1; }
          continue;
        }
        if (ch === "/" && next === "*") { inComment = true; i += 1; continue; }
        if (ch === "{") depth += 1;
        else if (ch === "}") depth -= 1;
        assert.ok(depth >= 0, name + ": лишняя закрывающая скобка (позиция " + i + ")");
      }
      assert.strictEqual(depth, 0,
        name + ": " + depth + " незакрытых блоков — правила после них не применяются");
    });
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
