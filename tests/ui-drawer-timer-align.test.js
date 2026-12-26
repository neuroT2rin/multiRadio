/**
 * tests/ui-drawer-timer-align.test.js — №30: CSS-контракт выравнивания
 * пункта «Таймер» (кнопка .timer-btn, #sleep-timer) в мобильном drawer
 * представления «Карточки» (media-блок max-width: 1080px в
 * css/layouts/base.css).
 * Запуск: node tests/ui-drawer-timer-align.test.js
 *
 * Проверяется текст css/layouts/base.css без браузера:
 *  1. в мобильном блоке 1080px у .timer-btn задано justify-content:
 *     flex-start (подпись «Таймер»/отсчёт не выбивается в центр drawer,
 *     где .nav-btn получает justify-content: space-between);
 *  2. шеврон кнопки таймера прижат к правому краю (margin-left: auto),
 *     как у соседних пунктов с двумя flex-детьми;
 *  3. правило .timer-btn внутри media-блока идёт ПОСЛЕ мобильного .nav-btn
 *     (одинаковая специфичность — иначе space-between победит);
 *  4. десктоп не затронут: вне media-блока 1080px у .nav-btn/ .timer-btn
 *     нет justify-content: space-between (десктопная шапка «Карточек»
 *     по-прежнему упаковывает содержимое слева);
 *  5. разметка не изменилась: кнопка таймера в index.html остаётся
 *     .nav-btn.timer-btn с тремя детьми (⏱, #sleep-timer-label, шеврон),
 *     а соседние группы меню — .nav-group[data-nav-group].
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const cssPath = path.join(__dirname, "..", "css", "layouts", "base.css");
const htmlPath = path.join(__dirname, "..", "index.html");
const css = fs.readFileSync(cssPath, "utf8");
const html = fs.readFileSync(htmlPath, "utf8");

/* --- Разбор CSS-текста (как в ui-drawer-css.test.js) --- */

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

console.log("\nUI drawer: выравнивание «Таймер» (№30)");

test("media 1080: .timer-btn выровнен flex-start (не по центру)", () => {
  const m = mediaStart("@media (max-width: 1080px)");
  const block = extractBlock(css, ".timer-btn", m);
  assert.notStrictEqual(block, null, "нет правила .timer-btn в media 1080px");
  const lines = declarations(block.body);
  const jc = lines.findIndex((line) => line.startsWith("justify-content:"));
  assert.ok(jc !== -1, "нет justify-content у .timer-btn в media 1080px");
  assert.ok(lines[jc].includes("flex-start"), "justify-content не flex-start: " + lines[jc]);
});

test("media 1080: шеврон таймера прижат вправо (margin-left: auto)", () => {
  const m = mediaStart("@media (max-width: 1080px)");
  const block = extractBlock(css, ".timer-btn .nav-btn__chev", m);
  assert.notStrictEqual(block, null, "нет правила .timer-btn .nav-btn__chev в media 1080px");
  const lines = declarations(block.body);
  const ml = lines.findIndex((line) => line.startsWith("margin-left:"));
  assert.ok(ml !== -1, "нет margin-left у шеврона таймера");
  assert.ok(lines[ml].includes("auto"), "margin-left не auto: " + lines[ml]);
});

test("media 1080: правило .timer-btn идёт после мобильного .nav-btn", () => {
  const m = mediaStart("@media (max-width: 1080px)");
  const navBtn = extractBlock(css, ".nav-btn", m);
  const timerBtn = extractBlock(css, ".timer-btn", m);
  assert.notStrictEqual(navBtn, null, "нет мобильного .nav-btn");
  assert.notStrictEqual(timerBtn, null, "нет мобильного .timer-btn");
  assert.ok(navBtn.open < timerBtn.open, ".timer-btn должен идти после .nav-btn (специфичность равная)");
});

test("мобильный .nav-btn сохраняет space-between (соседние пункты не сломаны)", () => {
  const m = mediaStart("@media (max-width: 1080px)");
  const block = extractBlock(css, ".nav-btn", m);
  assert.notStrictEqual(block, null, "нет мобильного .nav-btn");
  assert.ok(block.body.includes("justify-content: space-between"), "пропал space-between у .nav-btn");
});

test("десктоп не затронут: вне media 1080 у .nav-btn нет space-between", () => {
  const m = mediaStart("@media (max-width: 1080px)");
  /* Десктопное правило — первое .nav-btn в файле, до media-блока. */
  const before = css.slice(0, m);
  const lastNavBtn = before.lastIndexOf(".nav-btn {");
  assert.notStrictEqual(lastNavBtn, -1, "нет десктопного .nav-btn");
  const block = extractBlockAt(before, lastNavBtn);
  assert.ok(!block.body.includes("justify-content: space-between"),
    "десктопный .nav-btn получил space-between — десктопная шапка сломана");
  /* Десктопный .timer-btn (до media) не должен содержать justify-content —
     подпись остаётся прижатой к иконке, как раньше. */
  const lastTimer = before.lastIndexOf(".timer-btn {");
  if (lastTimer !== -1) {
    const tBlock = extractBlockAt(before, lastTimer);
    assert.ok(!tBlock.body.includes("justify-content:"),
      "десктопный .timer-btn не должен переопределять justify-content");
  }
});

test("index.html: структура кнопки таймера не изменилась", () => {
  const at = html.indexOf('id="sleep-timer"');
  assert.notStrictEqual(at, -1, "нет #sleep-timer в index.html");
  const btnOpen = html.lastIndexOf("<button", at);
  const btnClose = html.indexOf("</button>", at);
  const btn = html.slice(btnOpen, btnClose);
  assert.ok(btn.includes('class="nav-btn timer-btn"'), "потерян класс nav-btn timer-btn");
  assert.ok(btn.includes('id="sleep-timer-label"'), "потерян #sleep-timer-label");
  assert.ok(btn.includes('nav-btn__chev'), "потерян шеврон nav-btn__chev");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
