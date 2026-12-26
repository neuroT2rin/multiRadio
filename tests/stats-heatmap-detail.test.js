/**
 * tests/stats-heatmap-detail.test.js — №16: детали дня тепловой карты
 * справа от карты в «Пульте» и плашка «не выбрано» в той же колонке.
 * Запуск: node tests/stats-heatmap-detail.test.js
 *
 * Статический CSS/JS-контракт без браузера:
 *  1. В «Пульте» (контентный слой статистики, B05) панель .stats-panel —
 *     контейнер запроса (container-type: inline-size): раскладку решает
 *     фактическая ширина панели, а не вьюпорт (библиотека/настройки
 *     меняют ширину области).
 *  2. При достаточной ширине (@container min-width: 1024px) секция карты —
 *     grid из двух колонок: canvas слева (grid-area: map),
 *     #stats-heatmap-detail справа (grid-area: side, колонка СТАБИЛЬНОЙ
 *     ширины с фиксированными границами, BUG[5]: без max-content — иначе
 *     смена дня меняет ширину колонки и геометрию карты). Шапка/подсказка/
 *     легенда — на всю ширину. 3.19.x: порог 1024px — при нём высота
 *     карты в колонке 1fr ≈ высоте текста деталей; карта прижата влево,
 *     описание растянуто по своей колонке и получает высоту карты через
 *     onLayout() из ui/stats-heatmap.js. На очень широкой панели
 *     (@container min-width: 1268px) шкала упирается в CELL_MAX (932px),
 *     а описание забирает всё оставшееся место (minmax(300px, 1fr)).
 *  3. Места нет (узкая панель) — фолбэк: базовая раскладка секции не
 *     меняется (flex-колонка из components.css), деталь остаётся в потоке
 *     ПОД картой (никакого position: fixed/absolute у .stats-heat__detail).
 *  4. B23/B24: панель статистики в «Пульте» — flex-колонка с зазором,
 *     у сводки за период своя шапка и линия-разделитель, поэтому кнопки
 *     «7/30/всё время» не прилипают к полосам жанров; в строках жанров
 *     значение стоит сразу за названием, а не отдельной колонкой у
 *     правого края.
 *  5. Плашка «не выбрано» — состояние контейнера деталей, а не отдельный
 *     узел: stats.js рендерит подсказку в #stats-heatmap-detail, пока
 *     день не выбран и открыт слой «Пульта»; в «Карточках» поведение
 *     прежнее — детали прячутся целиком (hidden).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const componentsCss = fs.readFileSync(path.join(root, "css", "components.css"), "utf8");
const pultCss = fs.readFileSync(path.join(root, "css", "layouts", "console.css"), "utf8");
const statsJs = fs.readFileSync(path.join(root, "js", "ui", "stats.js"), "utf8");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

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

console.log("\n№16: детали дня справа от тепловой карты в «Пульте»");

/* --- 1. Контейнер запроса — перенесённая панель статистики --- */

test("№16: .stats-panel в слое «Пульта» — контейнер container-type: inline-size", () => {
  const probe = 'html[data-layout="console"] .pult-layer__body .stats-panel';
  const start = pultCss.indexOf(probe);
  assert.ok(start !== -1, "нет правила контейнера для .stats-panel в console.css");
  const block = extractBlockAt(pultCss, start);
  const lines = declarations(block.body);
  const line = findLine(lines, "container-type:");
  assert.ok(line, "нет container-type у .stats-panel");
  assert.ok(line.includes("inline-size"),
    "container-type должен быть inline-size: " + line);
});

/* --- 2. Раскладка «карта + колонка деталей» при достатке места --- */

function extractContainerBlock() {
  const start = pultCss.indexOf("@container (min-width: 1024px)");
  assert.ok(start !== -1, "нет @container (min-width: 1024px) в console.css");
  return extractBlockAt(pultCss, start);
}

test("№16: @container (min-width: 1024px) раскладывает секцию в две колонки", () => {
  const block = extractContainerBlock();
  const heat = block.body.indexOf(".stats-heatmap {");
  assert.ok(heat !== -1, "в @container нет правила .stats-heatmap");
  const heatBlock = extractBlockAt(block.body, heat);
  const lines = declarations(heatBlock.body);
  assert.ok(findLine(lines, "display: grid"), "секция не grid в широкой панели");
  const columns = findLine(lines, "grid-template-columns:");
  assert.ok(columns, "нет grid-template-columns");
  /* BUG[5]: колонка деталей — стабильная ширина с фиксированными
     границами (одинаковыми min и max), НЕ max-content: контентно-зависимая
     колонка «дышала» при смене дня и ездила карта слева. */
  const detailTrack = /minmax\(\d+px,\s*\d+px\)/.exec(columns);
  assert.ok(detailTrack,
    "BUG[5]: колонка деталей должна иметь фиксированные границы minmax(a,b): " + columns);
  assert.ok(!columns.includes("max-content"),
    "BUG[5]: max-content в колонке деталей делает ширину контентно-зависимой: " + columns);
  assert.ok(!columns.includes("236px"),
    "B22: узкая фиксированная колонка 236px больше не используется: " + columns);
  assert.ok(columns.includes("minmax(0, 1fr)"),
    "карта должна забирать остаток ширины: " + columns);
});

test("№16: очень широкая панель — шкала ≤932px слева, описание забирает остаток", () => {
  const start = pultCss.indexOf("@container (min-width: 1268px)");
  assert.ok(start !== -1, "нет @container (min-width: 1268px) в console.css");
  const block = extractBlockAt(pultCss, start);
  const heat = block.body.indexOf(".stats-heatmap {");
  assert.ok(heat !== -1, "в @container(1268px) нет правила .stats-heatmap");
  const columns = findLine(declarations(extractBlockAt(block.body, heat).body), "grid-template-columns:");
  assert.ok(columns, "нет grid-template-columns в широком контейнере");
  /* Шкала прижата влево и не растягивается выше CELL_MAX (932px), а
     описание получает всё оставшееся место — прежняя фиксированная
     колонка 300–320px оставляла справа от карты пустую полосу. */
  assert.ok(/minmax\(0,\s*932px\)/.test(columns),
    "шкала должна упираться в 932px (CELL_MAX): " + columns);
  assert.ok(/minmax\(300px,\s*1fr\)/.test(columns),
    "описание должно забирать остаток ширины: " + columns);
  assert.ok(!/max-content|min-content|fit-content/.test(columns),
    "BUG[5]: ширина колонок не зависит от содержимого: " + columns);
});

test("№16: карта — grid-area: map, детали — grid-area: side (справа)", () => {
  const block = extractContainerBlock();
  const body = block.body;
  /* Строки областей: map слева, side справа в общем ряду (areas может
     быть многострочной декларацией — сверяем по нормализованному тексту). */
  const normalized = body.replace(/\s+/g, " ");
  assert.ok(/"map side"/.test(normalized),
    'нет ряда «map side» (карта слева, детали справа): ' + normalized.slice(
      normalized.indexOf("grid-template-areas"), normalized.indexOf("grid-template-areas") + 120));

  const detail = body.indexOf(".stats-heat__detail {");
  assert.ok(detail !== -1, "в @container нет правила .stats-heat__detail");
  const detailBlock = extractBlockAt(body, detail);
  const detailLines = declarations(detailBlock.body);
  assert.ok(findLine(detailLines, "grid-area: side"),
    "детали не закреплены в правой колонке (grid-area: side)");
});

test("№16: шапка/подсказка/легенда на всю ширину, заглушка — под картой", () => {
  const block = extractContainerBlock();
  ["head", "hint", "map", "side", "empty", "legend"].forEach((area) => {
    assert.ok(
      block.body.includes("grid-area: " + area),
      "нет области " + area
    );
  });
});

/* --- 3. Фолбэк: узкая панель — прежняя колонка, деталь в потоке --- */

test("№16: фолбэк — базовая секция карты остаётся вертикальной (компоненты)", () => {
  const base = extractBaseBlock(componentsCss, ".stats-heatmap");
  assert.notStrictEqual(base, null, "нет базового правила .stats-heatmap");
  const lines = declarations(base.body);
  assert.ok(findLine(lines, "flex-direction: column"),
    "базовая секция должна оставаться колонкой — детали под картой");
});

test("№16: деталь не вырвана из потока (без fixed/absolute)", () => {
  const base = extractBaseBlock(componentsCss, ".stats-heat__detail");
  assert.notStrictEqual(base, null, "нет базового правила .stats-heat__detail");
  const lines = declarations(base.body);
  const position = findLine(lines, "position:");
  assert.ok(!position || (!position.includes("fixed") && !position.includes("absolute")),
    "фолбэк-деталь должна оставаться в потоке под картой: " + position);
  /* В @container-блоке тоже нет фиксированного позиционирования. */
  const block = extractContainerBlock();
  const detail = block.body.indexOf(".stats-heat__detail {");
  const detailBlock = extractBlockAt(block.body, detail);
  const detailLines = declarations(detailBlock.body);
  const pos = findLine(detailLines, "position:");
  assert.ok(!pos || (!pos.includes("fixed") && !pos.includes("absolute")),
    "правая колонка тоже не fixed/absolute: " + pos);
});

test("BUG[5]: колонка деталей — стабильная ширина, не по содержимому", () => {
  const block = extractContainerBlock();
  const detail = block.body.indexOf(".stats-heat__detail {");
  assert.ok(detail !== -1, "в @container нет правила .stats-heat__detail");
  const lines = declarations(extractBlockAt(block.body, detail).body);
  /* BUG[5]: ширина следует за grid-колонкой (стабильные границы),
     а не за содержимым: смена текста деталей не меняет ширину колонки,
     карта не пересчитывает геометрию. */
  assert.ok(findLine(lines, "width: 100%"),
    "BUG[5]: деталь должна заполнять стабильную grid-колонку (width: 100%)");
  ["max-content", "min-content", "fit-content"].forEach((keyword) => {
    assert.ok(!lines.some((line) => line.includes(keyword)),
      "BUG[5]: контентно-зависимая ширина (" + keyword + ") возвращает «дыхание» колонки");
  });
});

test("3.19.x: описание дня получает высоту карты (равные высоты) в «Пульте»", () => {
  /* Карта отдаёт раскладку через onLayout, stats.js выставляет высоту
     панели деталей. Карта при этом остаётся источником геометрии:
     смена дня не меняет её ширину/высоту (BUG[5]). */
  assert.ok(statsJs.includes("function syncHeatDetailHeight"),
    "stats.js: нет syncHeatDetailHeight");
  assert.ok(statsJs.includes("onLayout: syncHeatDetailHeight"),
    "stats.js: render карты не получает onLayout");
  assert.ok(/heatDetail\.style\.height\s*=\s*Math\.round\(Number\(layout\.height\)/.test(statsJs),
    "stats.js: высота деталей не берётся из layout.height");
  assert.ok(/HEAT_SPLIT_MIN_WIDTH\s*=\s*1024/.test(statsJs),
    "порог соседней раскладки должен совпадать с @container (1024px)");
  assert.ok(statsJs.includes('stats-heatmap--split'),
    "нет класса состояния соседней раскладки");
  assert.ok(/if \(!split\) \{\s*heatDetail\.style\.height = "";/.test(statsJs),
    "при переносе под карту инлайновая высота должна сниматься");

  /* CSS: в соседней раскладке деталь прокручивается внутри, не растягивая
     строку grid и не меняя высоту карты. */
  const block = extractContainerBlock();
  const detail = block.body.indexOf(".stats-heat__detail {");
  const detailLines = declarations(extractBlockAt(block.body, detail).body);
  assert.ok(findLine(detailLines, "overflow-y: auto"),
    "деталь должна прокручиваться внутри своей высоты");
  assert.ok(findLine(detailLines, "min-height: 0"),
    "min-height: 0 нужен, чтобы grid-строка не раздувалась от текста");

  /* Модуль карты уведомляет панель после measure/ResizeObserver. */
  const heatJs = fs.readFileSync(path.join(root, "js", "ui", "stats-heatmap.js"), "utf8");
  assert.ok(/function notifyLayout\(\)/.test(heatJs), "stats-heatmap.js: нет notifyLayout");
  assert.ok(/notifyLayout\(\);/.test(heatJs), "notifyLayout не вызывается");
  assert.ok(/options\.onLayout/.test(heatJs), "stats-heatmap.js не читает onLayout");
});

test("3.19.x: фолбэк ниже 1024px — описание под картой, без фиксированной высоты", () => {
  const block = extractContainerBlock();
  assert.ok(block.body.includes('"map  side"'),
    "широкая раскладка должна оставаться двумя колонками");
  /* Ниже порога @container не применяется — базовая flex-колонка
     components.css: карта и описание на всю ширину, высота деталей auto. */
  const base = extractBaseBlock(componentsCss, ".stats-heatmap");
  assert.ok(findLine(declarations(base.body), "flex-direction: column"),
    "фолбэк остаётся колонкой");
});

test("B22: строки деталей — пара «подпись — значение» в двух колонках", () => {
  const row = extractBaseBlock(componentsCss, ".stats-heat__detail-row");
  assert.notStrictEqual(row, null, "нет базового правила .stats-heat__detail-row");
  const rowLines = declarations(row.body);
  assert.ok(findLine(rowLines, "display: grid"),
    "B22: строка деталей должна быть grid, а не flex-wrap");
  assert.ok(findLine(rowLines, "grid-template-columns: max-content minmax(0, 1fr)"),
    "B22: подпись — по содержимому, значение — остаток строки");

  const value = extractBaseBlock(componentsCss, ".stats-heat__detail-value");
  assert.notStrictEqual(value, null, "нет правила .stats-heat__detail-value");
  const valueLines = declarations(value.body);
  assert.ok(findLine(valueLines, "overflow-wrap: normal") &&
    findLine(valueLines, "word-break: normal"),
    "B22: фразы не должны ломаться посередине слова");
});

test("B23: панель статистики в «Пульте» — flex-колонка с зазором 16px", () => {
  const probe = 'html[data-layout="console"] .pult-layer__body .stats-panel';
  const start = pultCss.indexOf(probe);
  assert.ok(start !== -1, "нет правила панели статистики в console.css");
  const lines = declarations(extractBlockAt(pultCss, start).body);
  assert.ok(findLine(lines, "display: flex"),
    "B23: .pult-embedded-panel display:block ломал зазор секций панели");
  assert.ok(findLine(lines, "flex-direction: column"),
    "B23: секции панели должны идти колонкой");
  assert.ok(findLine(lines, "gap: 16px"),
    "B23: между жанрами и сводкой нужен зазор");
});

test("B23: сводка за период отделена от списка жанров линией и отступом", () => {
  const summary = extractBaseBlock(componentsCss, ".stats-summary");
  assert.notStrictEqual(summary, null, "нет базового правила .stats-summary");
  const lines = declarations(summary.body);
  assert.ok(findLine(lines, "padding-top: 12px"),
    "B23: у сводки должен быть собственный верхний отступ");
  assert.ok(findLine(lines, "border-top: 1px solid var(--border-soft)"),
    "B23: сводка отделяется линией от блока жанров");

  const head = extractBaseBlock(componentsCss, ".stats-summary__head");
  assert.notStrictEqual(head, null, "нет правила .stats-summary__head");
  assert.ok(findLine(declarations(head.body), "flex-wrap: wrap"),
    "B23: шапка сводки переносит переключатель периода на свою строку");

  const switchBlock = extractBaseBlock(componentsCss, ".stats-summary__switch");
  assert.notStrictEqual(switchBlock, null, "нет правила .stats-summary__switch");
  const switchLines = declarations(switchBlock.body);
  assert.ok(findLine(switchLines, "flex-wrap: wrap"),
    "B23: кнопки периода переносятся, а не наезжают на соседний блок");
  assert.ok(findLine(switchLines, "margin-left: auto"),
    "B23: переключатель прижат к правому краю своей шапки");
});

test("B24: в строках жанров значение стоит сразу за названием", () => {
  const name = extractBaseBlock(componentsCss, ".stats-row--genre .stats-row__name");
  assert.notStrictEqual(name, null, "нет правила .stats-row--genre .stats-row__name");
  assert.ok(findLine(declarations(name.body), "flex: 0 1 auto"),
    "B24: название не должно растягиваться и отрывать значение от себя");

  const value = extractBaseBlock(componentsCss, ".stats-row--genre .stats-row__value");
  assert.notStrictEqual(value, null, "нет правила .stats-row--genre .stats-row__value");
  assert.ok(findLine(declarations(value.body), "flex: 0 0 auto"),
    "B24: значение остаётся рядом с названием, полоса — под ними");
});

/* --- 4. Плашка «не выбрано» — состояние контейнера деталей --- */

test("№16: стиль плашки .stats-heat__detail-hint есть в components.css", () => {
  const block = extractBaseBlock(componentsCss, ".stats-heat__detail-hint");
  assert.notStrictEqual(block, null, "нет правила .stats-heat__detail-hint");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "margin: 0"), "плашка должна быть подписью без отступов");
});

test("№16: stats.js рендерит плашку в #stats-heatmap-detail (не отдельный узел)", () => {
  [
    "HEAT_EMPTY_HINT",
    "Выберите день на карте",
    "function renderHeatDetailEmpty",
    "stats-heat__detail-hint",
    "function showHeatDetail",
  ].forEach((needle) => {
    assert.ok(statsJs.includes(needle), "stats.js: нет " + needle);
  });
  /* Плашка — состояние контейнера, деталь один и тот же узел. */
  assert.ok(statsJs.includes("function isPultStatsLayer"),
    "нет проверки активного слоя «Пульта»");
  assert.ok(statsJs.includes('isPanelOpen("stats")'),
    "плашка должна включаться только для слоя статистики");
});

test("№16: «Карточки» не меняются — без слоя детали прячутся целиком", () => {
  /* Ветвь скрытия (hidden) остаётся для модалки «Карточек». */
  assert.ok(/heatDetail\.hidden = true/.test(statsJs),
    "потеряно скрытие деталей в «Карточках» (hidden)");
  /* Раскладка справа ограничена слоем «Пульта»: без
     html[data-layout="console"] .pult-layer__body контейнер не создаётся. */
  assert.ok(
    pultCss.indexOf('html[data-layout="console"] .pult-layer__body .stats-panel {') !== -1,
    "контейнер должен создаваться только в слое «Пульта»"
  );
});

test("№16: разметка не менялась — деталь в той же секции карты", () => {
  /* #stats-heatmap-detail остаётся ребёнком #stats-heatmap (после легенды). */
  const detailAt = html.indexOf('id="stats-heatmap-detail"');
  const legendAt = html.indexOf('id="stats-heatmap-legend"');
  const sectionAt = html.indexOf('id="stats-heatmap"');
  assert.ok(detailAt !== -1 && legendAt !== -1 && sectionAt !== -1,
    "узлы тепловой карты не найдены");
  assert.ok(sectionAt < legendAt && legendAt < detailAt,
    "деталь должна оставаться в секции карты после легенды");
  /* Новый узел-плашка в разметку не добавлялся: рядом с деталью нет
     дополнительного элемента с подсказкой. */
  const tag = html.slice(detailAt - 60, detailAt + 200);
  assert.ok(!/Выберите день/.test(tag),
    "плашка не должна жить отдельным узлом разметки");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
