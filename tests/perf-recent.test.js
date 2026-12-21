/**
 * tests/perf-recent.test.js — CSS-контракт №31: чип «🕘 Недавние» скрыт
 * в производительном режиме.
 * Запуск: node tests/perf-recent.test.js
 *
 * Проверяется текст CSS/HTML/JS без браузера (по образцу ui-fixes.test.js):
 *  1. `#filter-recent` и `#filter-recent-clear` (css/performance.css)
 *     скрыты под `body.is-perf-mode` через `display: none !important` —
 *     как соседние фильтры тулбара `#filter-working`/`#group-filter-chip`
 *     (§10.1 п.6: элементы скрытых фильтров не видны; display:none убирает
 *     кнопку и из таб-порядка, и из клика).
 *  2. Командная палитра не содержит `filter:recent`/`recent:clear` —
 *     скрытый CSS-ом чип не остаётся достижимым через палитру/команды
 *     (у «Недавних» нет и горячей клавиши).
 *  3. Вне perf-режима поведение не меняется: оба элемента остаются
 *     в index.html со своими data-command.
 *  4. Игнорирование `recentOnly` в perf (store.getVisibleStations) —
 *     контракт tests/recent.test.js; здесь только статика интерфейса.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const perfCssPath = path.join(__dirname, "..", "css", "performance.css");
const palettePath = path.join(__dirname, "..", "js", "ui", "command-palette.js");
const htmlPath = path.join(__dirname, "..", "index.html");

const perfCss = fs.readFileSync(perfCssPath, "utf8");
const paletteJs = fs.readFileSync(palettePath, "utf8");
const html = fs.readFileSync(htmlPath, "utf8");

/* --- Разбор CSS-текста (как в ui-fixes.test.js) --- */

/** Тело правила, селектор которого встречается в text с позиции selector. */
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

/** Селектор объявлен как самостоятельный (после него запятая или «{»),
 *  а не как префикс чужого имени (#filter-recent vs #filter-recent-clear). */
function selectorDeclared(css, selector) {
  let from = 0;
  for (;;) {
    const at = css.indexOf(selector, from);
    if (at === -1) return false;
    const rest = css.slice(at + selector.length, at + selector.length + 3);
    if (/^\s*[,{}]/.test(rest)) return true;
    from = at + selector.length;
  }
}

/** Правило для selector: тело блока, следующего за первым объявлением селектора. */
function extractRule(css, selector) {
  const at = css.indexOf(selector);
  if (at === -1) return null;
  return extractBlockAt(css, at);
}

function declarations(body) {
  return body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** Подстрочный поиск декларации (как findLine в ui-fixes.test.js). */
function hasDeclaration(lines, probe) {
  return lines.some((line) => line.includes(probe));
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

console.log("\nPerf: скрытие чипа «Недавние» (№31)");

/* --- №31: чип и «Очистить» скрыты в производительном режиме --- */

test("№31: чип #filter-recent скрыт в body.is-perf-mode", () => {
  assert.ok(selectorDeclared(perfCss, "body.is-perf-mode #filter-recent"),
    "в performance.css нет селектора body.is-perf-mode #filter-recent");
  const block = extractRule(perfCss, "body.is-perf-mode #filter-recent");
  assert.notStrictEqual(block, null, "не найдено правило для #filter-recent");
  const lines = declarations(block.body);
  assert.ok(hasDeclaration(lines, "display: none !important"),
    "правило должно прятать чип через display: none !important");
});

test("№31: кнопка «Очистить» #filter-recent-clear скрыта в perf-режиме", () => {
  assert.ok(selectorDeclared(perfCss, "body.is-perf-mode #filter-recent-clear"),
    "в performance.css нет селектора body.is-perf-mode #filter-recent-clear");
  const block = extractRule(perfCss, "body.is-perf-mode #filter-recent-clear");
  assert.notStrictEqual(block, null, "не найдено правило для #filter-recent-clear");
  const lines = declarations(block.body);
  assert.ok(hasDeclaration(lines, "display: none !important"),
    "правило должно прятать кнопку через display: none !important");
});

test("№31: соседние фильтры тулбара скрыты как раньше (регрессия)", () => {
  ["#filter-working", "#group-filter-chip"].forEach((id) => {
    const selector = "body.is-perf-mode " + id;
    assert.ok(selectorDeclared(perfCss, selector),
      "потеряно скрытие " + selector);
    const block = extractRule(perfCss, selector);
    const lines = declarations(block.body);
    assert.ok(hasDeclaration(lines, "display: none !important"),
      selector + " должен прятаться через display: none !important");
  });
});

/* --- №31: чип не остаётся достижимым через палитру/команды --- */

test("№31: командная палитра не даёт путь к «Недавним» в perf-режиме", () => {
  /* display:none убирает кнопку из таб-порядка и клика; палитра не
     должна содержать команды скрытых фильтров — иначе чип остаётся
     достижимым с клавиатуры. */
  assert.ok(!paletteJs.includes('"filter:recent"'),
    "палитра содержит filter:recent — скрытый чип достижим через палитру");
  assert.ok(!paletteJs.includes('"recent:clear"'),
    "палитра содержит recent:clear — скрытая кнопка достижима через палитру");
});

/* --- №31: вне perf-режима чипы остаются (поведение не меняется) --- */

test("№31: вне perf-режима чип «Недавние» и «Очистить» на месте", () => {
  const chipAt = html.indexOf('id="filter-recent"');
  assert.ok(chipAt !== -1, "в index.html нет чипа #filter-recent");
  const chipTag = html.slice(chipAt - 200, chipAt + 200);
  assert.ok(chipTag.includes('data-command="filter:recent"'),
    "чип «Недавние» потерял команду filter:recent");
  assert.ok(chipTag.includes('aria-pressed'),
    "у чипа «Недавние» нет aria-pressed");

  const clearAt = html.indexOf('id="filter-recent-clear"');
  assert.ok(clearAt !== -1, "в index.html нет кнопки #filter-recent-clear");
  const clearTag = html.slice(clearAt - 200, clearAt + 200);
  assert.ok(clearTag.includes('data-command="recent:clear"'),
    "кнопка «Очистить» потеряла команду recent:clear");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
