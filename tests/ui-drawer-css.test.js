/**
 * tests/ui-drawer-css.test.js — CSS-контракт мобильного drawer и safe-area.
 * Запуск: node tests/ui-drawer-css.test.js
 *
 * Проверяется текст css/layouts/base.css без браузера:
 *  1. брейкпоинты 1080/720/520 не удалены (980 — раскладка «Карточек»,
 *     вынесена в css/layouts/cards.css);
 *  2. высота drawer: строка с dvh идёт ПОСЛЕ vh-фолбэка в том же правиле;
 *  3. каждое 100vh в файле имеет dvh-пару ниже в том же правиле;
 *  4. env(safe-area-inset-*) есть в шапке, drawer и футере, причём
 *     строка с env() идёт после обычного фолбэка (старые браузеры без
 *     поддержки env() не теряют прежние отступы);
 *  5. десктопные значения (высота шапки, отступы шапки/футера) сохранены;
 *  6. drawer в мобильном режиме остаётся absolute внутри header (§13).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const cssPath = path.join(__dirname, "..", "css", "layouts", "base.css");
const css = fs.readFileSync(cssPath, "utf8");
/* Сетка «Карточек» (.content-grid/.content-side) живёт в своём файле
   представления; её брейкпоинт 980 проверяется там. */
const cardsCss = fs.readFileSync(
  path.join(__dirname, "..", "css", "layouts", "cards.css"), "utf8");

/* --- Разбор CSS-текста --- */

/* Блок правила, начиная с позиции `from`: селектор + сбалансированные скобки. */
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

/* Первое правило с данным селектором не раньше `from`. */
function extractBlock(text, selector, from) {
  const start = text.indexOf(selector + " {", from || 0);
  if (start === -1) return null;
  return extractBlockAt(text, start);
}

function mediaStart(query) {
  const at = css.indexOf(query);
  assert.notStrictEqual(at, -1, "нет media-блока " + query);
  return at;
}

function declarations(body) {
  return body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function indexOfIn(lines, probe) {
  const at = lines.findIndex((line) => line.includes(probe));
  return at;
}

/* Блоки, которые проверяем */
const headerBase = extractBlock(css, ".header-inner");
const footerBase = extractBlock(css, ".app-footer");
const drawer = extractBlock(css, ".main-nav", mediaStart("@media (max-width: 1080px)"));
const header720 = extractBlock(css, ".header-inner", mediaStart("@media (max-width: 720px)"));
const footer720 = extractBlock(css, ".app-footer", mediaStart("@media (max-width: 720px)"));
const header520 = extractBlock(css, ".header-inner", mediaStart("@media (max-width: 520px)"));

[headerBase, footerBase, drawer, header720, footer720, header520].forEach((block, i) => {
  assert.notStrictEqual(block, null, "не найден блок правила №" + i);
});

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

console.log("\nUI drawer CSS");

test("брейкпоинты 1080/720/520 (каркас) и 980 (Карточки) не удалены", () => {
  [
    "@media (max-width: 1080px)",
    "@media (max-width: 720px)",
    "@media (max-width: 520px)",
  ].forEach((query) => {
    assert.ok(css.includes(query), "нет " + query);
  });
  assert.ok(cardsCss.includes("@media (max-width: 980px)"),
    "нет @media (max-width: 980px) в css/layouts/cards.css");
  /* Светлая тема drawer не потеряна (блок не переносили между файлами). */
  assert.ok(css.includes('html[data-theme="light"] .main-nav'), "нет светлой темы drawer");
});

test("drawer: dvh-строка идёт после vh-фолбэка в том же правиле", () => {
  const heights = declarations(drawer.body).filter((line) => line.startsWith("height:"));
  const vhPlain = indexOfIn(heights, "100vh") !== -1 && heights[indexOfIn(heights, "100vh")].includes("env(") === false
    ? indexOfIn(heights, "100vh")
    : -1;
  const vhEnv = heights.findIndex((line) => line.includes("100vh") && line.includes("env("));
  const dvh = heights.findIndex((line) => line.includes("100dvh"));

  assert.ok(vhPlain !== -1, "нет vh-фолбэка высоты drawer");
  assert.ok(vhEnv !== -1, "нет vh+env промежуточной высоты drawer");
  assert.ok(dvh !== -1, "нет dvh-высоты drawer");
  assert.ok(vhPlain < vhEnv, "vh-фолбэк должен идти раньше vh+env");
  assert.ok(vhEnv < dvh, "dvh-строка должна идти последней (переопределяет vh)");

  /* Drawer висит под шапкой, поэтому safe-area-top вычитается из остатка. */
  assert.ok(heights[dvh].includes("safe-area-inset-top"), "в dvh-высоте нет учёта safe-area-inset-top");
  assert.ok(heights[dvh].includes("- var(--header-height)"), "dvh-высота не учитывает высоту шапки");
});

test("каждое 100vh в файле имеет dvh-пару ниже в том же правиле", () => {
  let occurrences = 0;
  for (let at = css.indexOf("100vh"); at !== -1; at = css.indexOf("100vh", at + 1)) {
    occurrences += 1;
    const block = extractBlockAt(css, at);
    assert.notStrictEqual(block, null, "100vh вне правила");
    const dvhAfter = css.slice(at, block.end).indexOf("100dvh");
    assert.ok(dvhAfter !== -1, "100vh без dvh-пары в том же правиле (позиция " + at + ")");
  }
  assert.ok(occurrences >= 1, "ожидалась хотя бы одна vh-высота drawer");
});

test("drawer остаётся absolute внутри header (контракт §13)", () => {
  assert.ok(drawer.body.includes("position: absolute"), "drawer больше не absolute");
  assert.ok(drawer.body.includes("top: 100%"), "drawer отходит от низа шапки");
  assert.ok(drawer.body.includes("overflow-y: auto"), "потеряна прокрутка drawer");
});

test("шапка: safe-area с фолбэком, десктопные значения сохранены", () => {
  const lines = declarations(headerBase.body);

  const fallbackHeight = indexOfIn(lines, "height: var(--header-height)");
  const envHeight = indexOfIn(lines, "env(safe-area-inset-top");
  assert.ok(fallbackHeight !== -1, "нет прежней высоты шапки");
  assert.ok(envHeight !== -1, "нет safe-area-top в высоте шапки");
  assert.ok(fallbackHeight < envHeight, "env-высота шапки должна идти после фолбэка");

  const fallbackPadding = indexOfIn(lines, "padding: 0 24px");
  const envPadding = lines.findIndex((line) => line.startsWith("padding:") && line.includes("env("));
  assert.ok(fallbackPadding !== -1, "нет прежних отступов шапки 24px");
  assert.ok(envPadding !== -1, "нет safe-area в отступах шапки");
  assert.ok(fallbackPadding < envPadding, "env-отступы шапки должны идти после фолбэка");
  assert.ok(lines[envPadding].includes("safe-area-inset-right"), "нет правой safe-area шапки");
  assert.ok(lines[envPadding].includes("safe-area-inset-left"), "нет левой safe-area шапки");
});

test("drawer: safe-area по бокам и снизу с фолбэком", () => {
  const lines = declarations(drawer.body);
  const fallbackPadding = indexOfIn(lines, "padding: 14px 18px 48px");
  const envPadding = lines.findIndex((line) => line.startsWith("padding:") && line.includes("env("));
  assert.ok(fallbackPadding !== -1, "нет прежних отступов drawer");
  assert.ok(envPadding !== -1, "нет safe-area в отступах drawer");
  assert.ok(fallbackPadding < envPadding, "env-отступы drawer должны идти после фолбэка");
  assert.ok(lines[envPadding].includes("safe-area-inset-right"), "нет правой safe-area drawer");
  assert.ok(lines[envPadding].includes("safe-area-inset-bottom"), "нет нижней safe-area drawer");
  assert.ok(lines[envPadding].includes("safe-area-inset-left"), "нет левой safe-area drawer");
  /* Верхний inset в отступах drawer не дублируется: он уже учтён в высоте
     (шапка под чёлкой выше), двойная компенсация съедала бы контент. */
  assert.ok(!lines[envPadding].includes("safe-area-inset-top"), "safe-area-top не должен дублироваться в отступах drawer");
});

test("футер: safe-area снизу и по бокам с фолбэком", () => {
  const lines = declarations(footerBase.body);
  const fallbackPadding = indexOfIn(lines, "padding: 18px 24px 26px");
  const envPadding = lines.findIndex((line) => line.startsWith("padding:") && line.includes("env("));
  assert.ok(fallbackPadding !== -1, "нет прежних отступов футера");
  assert.ok(envPadding !== -1, "нет safe-area в отступах футера");
  assert.ok(fallbackPadding < envPadding, "env-отступы футера должны идти после фолбэка");
  assert.ok(lines[envPadding].includes("safe-area-inset-bottom"), "нет нижней safe-area футера");
  assert.ok(lines[envPadding].includes("safe-area-inset-right"), "нет правой safe-area футера");
  assert.ok(lines[envPadding].includes("safe-area-inset-left"), "нет левой safe-area футера");
});

test("мобильные переопределения 720/520 не теряют safe-area и фолбэки", () => {
  /* Компактная шапка 720px. */
  const lines720 = declarations(header720.body);
  const h720fallback = indexOfIn(lines720, "height: 62px");
  const h720env = indexOfIn(lines720, "env(safe-area-inset-top");
  assert.ok(h720fallback !== -1 && h720env !== -1, "нет пары фолбэк/env высоты шапки 720");
  assert.ok(h720fallback < h720env, "env-высота шапки 720 должна идти после 62px");
  const p720fallback = indexOfIn(lines720, "padding: 0 16px");
  const p720env = lines720.findIndex((line) => line.startsWith("padding:") && line.includes("env("));
  assert.ok(p720fallback !== -1 && p720env !== -1, "нет пары фолбэк/env отступов шапки 720");
  assert.ok(p720fallback < p720env, "env-отступы шапки 720 должны идти после фолбэка");

  /* Компактный футер 720px. */
  const fLines = declarations(footer720.body);
  const fFallback = indexOfIn(fLines, "padding: 16px");
  const fEnv = fLines.findIndex((line) => line.startsWith("padding:") && line.includes("env("));
  assert.ok(fFallback !== -1 && fEnv !== -1, "нет пары фолбэк/env отступов футера 720");
  assert.ok(fFallback < fEnv, "env-отступы футера 720 должны идти после фолбэка");
  assert.ok(fLines[fEnv].includes("safe-area-inset-bottom"), "нет нижней safe-area футера 720");

  /* Узкая шапка 520px. */
  const lines520 = declarations(header520.body);
  const p520fallback = indexOfIn(lines520, "padding: 0 12px");
  const p520env = lines520.findIndex((line) => line.startsWith("padding:") && line.includes("env("));
  assert.ok(p520fallback !== -1 && p520env !== -1, "нет пары фолбэк/env отступов шапки 520");
  assert.ok(p520fallback < p520env, "env-отступы шапки 520 должны идти после фолбэка");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
