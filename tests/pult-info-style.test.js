/**
 * tests/pult-info-style.test.js — CSS-контракт №3/B14: «Источники и сеть»
 * (#info-card) в плавающей модалке «Пульта» без стиля «Карточек».
 * Запуск: node tests/pult-info-style.test.js
 *
 * Проверяется текст CSS без браузера:
 *  1. В css/layouts/console.css есть переопределение стиля #info-card ПОД селектором
 *     модалки «Пульта» (html[data-layout="console"] .pult-panel__body #info-card):
 *     карточные скругления сняты (radius 0, не 24px), фон/кромка/тень/blur
 *     панелей сброшены — минималистичный плоский стиль «Пульта».
 *  2. Переопределение не глобальное: вне слоя (в «Карточках») #info-card
 *     остаётся общим .card со старым стилем (24px, панельная кромка) —
 *     правила обязаны начинаться с html[data-layout="console"] и
 *     .pult-panel__body, а не с голого #info-card.
 *  3. Внутренние элементы перекрашены в токены «Пульта» (--pult-*):
 *     сетка .info-grid (линия/углы), строки .info-row, источники
 *     .info-source (текущий/лучший — акцент «Пульта»), метка-пилюля
 *     .info-source__mark становится плоским бейджем «Пульта» (без 999px).
 *  4. #info-card остаётся общим узлом: в index.html он один, класс .card
 *     не снят (для «Карточек»), а перенос в модалку делает общий
 *     openPanelModal("info") в js/ui/pult/index.js (класс pult-embedded-panel).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const pultCssPath = path.join(__dirname, "..", "css", "layouts", "console.css");
const componentsCssPath = path.join(__dirname, "..", "css", "components.css");
const htmlPath = path.join(__dirname, "..", "index.html");
const pultIndexJsPath = path.join(__dirname, "..", "js", "ui", "pult", "index.js");

const pultCss = fs.readFileSync(pultCssPath, "utf8");
const componentsCss = fs.readFileSync(componentsCssPath, "utf8");
const html = fs.readFileSync(htmlPath, "utf8");
const pultIndexJs = fs.readFileSync(pultIndexJsPath, "utf8");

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

function extractSelectorBlock(text, selector) {
  const start = text.indexOf(selector);
  if (start === -1) return null;
  return extractBlockAt(text, start);
}

function declarations(body) {
  return body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function findLine(lines, probe) {
  return lines.find((line) => line.includes(probe));
}

/** Все блоки с данным селектором (селектор может встречаться несколько раз). */
function allBlocks(text, selector) {
  const blocks = [];
  let from = 0;
  for (;;) {
    const start = text.indexOf(selector, from);
    if (start === -1) break;
    const block = extractBlockAt(text, start);
    if (!block) break;
    blocks.push(block);
    from = block.end;
  }
  return blocks;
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

console.log("\n№3/B14: стиль #info-card в модалке «Пульта» (без стиля «Карточек»)");

const SCOPED = 'html[data-layout="console"] .pult-panel__body #info-card';

/* --- 1. Переопределение стиля «Карточек» под селектором слоя --- */

test("№3/B14: в console.css есть переопределение #info-card внутри модалки «Пульта»", () => {
  assert.ok(pultCss.includes(SCOPED),
    "нет правила " + SCOPED + " в css/layouts/console.css");
});

test("№3: карточные скругления сняты (radius 0, не 24px)", () => {
  const block = extractSelectorBlock(pultCss, SCOPED + " {");
  assert.notStrictEqual(block, null, "нет базового правила " + SCOPED);
  const lines = declarations(block.body);
  const radius = findLine(lines, "border-radius:");
  assert.ok(radius, "нет border-radius у #info-card в слое");
  assert.ok(radius.includes("0"), "скругление должно быть снято (0), а не карточным: " + radius);
  assert.ok(!radius.includes("24px"), "карточный радиус 24px остался: " + radius);
});

test("№3: фон, кромка, тень и blur карточной панели сброшены", () => {
  const block = extractSelectorBlock(pultCss, SCOPED + " {");
  assert.notStrictEqual(block, null, "нет базового правила " + SCOPED);
  const lines = declarations(block.body);
  const background = findLine(lines, "background:");
  assert.ok(background && background.includes("transparent"),
    "фон панели должен быть прозрачным (его держит слой): " + background);
  assert.ok(findLine(lines, "border: 0"), "карточная рамка не снята");
  assert.ok(findLine(lines, "box-shadow: none"), "карточная тень/блик не сняты");
  const blur = findLine(lines, "backdrop-filter:");
  assert.ok(blur && blur.includes("none"),
    "карточный backdrop-filter не снят: " + blur);
  assert.ok(findLine(lines, "text-shadow: none"),
    "text-shadow от прозрачных панелей «Карточек» не снят");
});

test("№3: цвет текста панели — токен «Пульта»", () => {
  const block = extractSelectorBlock(pultCss, SCOPED + " {");
  const lines = declarations(block.body);
  const color = findLine(lines, "color:");
  assert.ok(color && color.includes("var(--pult-"),
    "текст панели должен идти токенами «Пульта»: " + color);
});

test("№3: неоновая линия .card::before отключена в слое", () => {
  assert.ok(pultCss.includes(SCOPED + "::before"),
    "нет правила " + SCOPED + "::before");
  const block = extractSelectorBlock(pultCss, SCOPED + "::before");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "content: none"),
    "::before #info-card в слое должен быть отключён");
});

/* --- 2. Стиль «Карточек» не тронут (общий узел) --- */

test("№3: в «Карточках» .card сохраняет карточный радиус 24px", () => {
  /* .card в components.css (или через --radius-xl/--panel-radius) —
     базовый стиль сайдбара «Карточек» остаётся прежним. */
  const card = extractSelectorBlock(componentsCss, "\n.card {");
  assert.notStrictEqual(card, null, "нет базового правила .card в components.css");
  const lines = declarations(card.body);
  const radius = findLine(lines, "border-radius:");
  assert.ok(radius, "нет border-radius у .card");
  assert.ok(radius.includes("var(--radius-xl)") || radius.includes("24px"),
    ".card потерял карточный радиус: " + radius);
});

test("№3/B14: переопределения #info-card только под селектором модалки", () => {
  /* Голых (незаскопленных) правил #info-card в console.css быть не должно:
     #info-card вне слоя — обычная карточка «Карточек». Проверяем строки-
     селекторы (с { или запятой), упоминания в комментариях не считаются. */
  pultCss.split(/\r?\n/).forEach((rawLine) => {
    const line = rawLine.trim();
    if (!line.includes("#info-card")) return;
    if (line.startsWith("/*") || line.startsWith("*")) return;
    if (!line.includes("{") && !line.endsWith(",")) return;
    const selector = line.replace(/\{[\s\S]*$/, "").replace(/,$/, "").trim();
    assert.ok(selector.startsWith('html[data-layout="console"]'),
      "правило #info-card вне селектора слоя «Пульта»: " + selector);
  });
});

test("№3: в index.html #info-card один и остаётся .card", () => {
  /* Считаем сам тег секции (упоминание id="info-card" в HTML-комментарии
     над ней не считается). */
  const matches = html.match(/<section[^>]*id="info-card"[^>]*>/g) || [];
  assert.strictEqual(matches.length, 1,
    "узел #info-card должен быть один, найдено: " + matches.length);
  assert.ok(matches[0].includes('class="card'),
    "класс .card у #info-card снят — а он нужен сайдбару «Карточек»: " + matches[0]);
});

test("№3/B14: info открывается общим путём openPanelModal (плавающая модалка)", () => {
  assert.ok(pultIndexJs.includes('info: { node: "#info-card"'),
    "в реестре panels нет записи info → #info-card");
  assert.ok(pultIndexJs.includes('title: "Источники и сеть"'),
    "у info нет заголовка для шапки модалки");
  // Окно поиска расширено: в openPanelNow добавлена ветка страницы «Записи»
  // (scope "recordings"), общий путь info — по-прежнему openPanelModal(kind).
  assert.ok(/function openPanelNow[\s\S]{0,700}openPanelModal\(kind\)/.test(pultIndexJs),
    "openPanelNow не ведёт info в общий openPanelModal");
  assert.ok(pultIndexJs.includes("pult-embedded-panel"),
    "нет класса pult-embedded-panel при переносе");
  assert.ok(!pultIndexJs.includes("openInfoLayer"),
    "остался отдельный контентный слой info (openInfoLayer)");
});

/* --- 3. Внутренние элементы — токены «Пульта» --- */

test("№3: сетка .info-grid — линия и углы «Пульта» (не карточные 12px)", () => {
  const block = extractSelectorBlock(pultCss, SCOPED + " .info-grid");
  assert.notStrictEqual(block, null, "нет правила .info-grid в слое");
  const lines = declarations(block.body);
  const radius = findLine(lines, "border-radius:");
  assert.ok(radius, "нет border-radius у .info-grid");
  assert.ok(!radius.includes("12px"), "карточный радиус 12px у .info-grid остался: " + radius);
  const border = findLine(lines, "border-color:");
  assert.ok(border && border.includes("var(--pult-line"),
    "линия сетки должна быть токеном «Пульта»: " + border);
});

test("№3: строки .info-row — цвет и разделители «Пульта»", () => {
  const row = extractSelectorBlock(pultCss, SCOPED + " .info-row");
  assert.notStrictEqual(row, null, "нет правила .info-row в слое");
  const lines = declarations(row.body);
  const border = findLine(lines, "border-bottom-color:");
  assert.ok(border && border.includes("var(--pult-line"),
    "разделитель строк должен быть токеном «Пульта»: " + border);

  const dt = extractSelectorBlock(pultCss, SCOPED + " .info-row dt");
  assert.notStrictEqual(dt, null, "нет правила .info-row dt в слое");
  const dtLines = declarations(dt.body);
  const color = findLine(dtLines, "color:");
  assert.ok(color && color.includes("var(--pult-"),
    "подписи строк должны идти токенами «Пульта»: " + color);
});

test("№3: источники .info-source — акцент и цвета «Пульта»", () => {
  const current = extractSelectorBlock(pultCss, SCOPED + " .info-source.is-current");
  assert.notStrictEqual(current, null, "нет правила .info-source.is-current в слое");
  const lines = declarations(current.body);
  const background = findLine(lines, "background:");
  assert.ok(background && background.includes("var(--pult-accent"),
    "фон текущего источника должен быть акцентом «Пульта»: " + background);
  const border = findLine(lines, "border-left-color:");
  assert.ok(border && border.includes("var(--pult-accent"),
    "кромка текущего источника должна быть акцентом «Пульта»: " + border);

  const best = extractSelectorBlock(pultCss,
    SCOPED + " .info-source.is-best .info-source__bitrate");
  assert.notStrictEqual(best, null, "нет правила .info-source.is-best в слое");
  const bestLines = declarations(best.body);
  const color = findLine(bestLines, "color:");
  assert.ok(color && color.includes("var(--pult-accent"),
    "битрейт лучшего источника должен быть акцентом «Пульта»: " + color);
});

test("№3: пилюля .info-source__mark — плоский бейдж «Пульта» (без 999px)", () => {
  const block = extractSelectorBlock(pultCss, SCOPED + " .info-source__mark");
  assert.notStrictEqual(block, null, "нет правила .info-source__mark в слое");
  const lines = declarations(block.body);
  const radius = findLine(lines, "border-radius:");
  assert.ok(radius, "нет border-radius у .info-source__mark");
  assert.ok(!radius.includes("999px"), "карточная пилюля 999px осталась: " + radius);
  const background = findLine(lines, "background:");
  assert.ok(background && background.includes("var(--pult-"),
    "фон метки должен быть поверхностью «Пульта»: " + background);
});

/* --- 4. Общие панели в модалке #pult-panel-modal не задеты --- */

test("№3: общие панели в модалке «Пульта» по-прежнему .pult-embedded-panel", () => {
  assert.ok(pultCss.includes(".pult-embedded-panel"),
    "потеряны общие правила .pult-embedded-panel для модалки «Пульта»");
  /* T09: правила .pult-embedded-panel ограничены компоновкой «Пульт»
     (класс вешает только JS «Пульта»), поэтому селектор с префиксом. */
  const block = extractSelectorBlock(pultCss,
    "\nhtml[data-layout=\"console\"] .pult-embedded-panel {");
  assert.notStrictEqual(block, null, "нет базового правила .pult-embedded-panel");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "background: transparent"),
    ".pult-embedded-panel должен снимать фон карточек в модалке");
  assert.ok(findLine(lines, "box-shadow: none"),
    ".pult-embedded-panel должен снимать тень карточек в модалке");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
