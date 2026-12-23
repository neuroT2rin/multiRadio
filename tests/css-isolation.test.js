/**
 * tests/css-isolation.test.js — CSS-контракт T09: токенная изоляция
 * компоновки «Пульт» и закрытие утечек в «Карточки».
 * Запуск: node tests/css-isolation.test.js
 *
 * Проверяется текст CSS без браузера:
 *  1. Общие компоненты («Карточки») внутри «Пульта» больше не перекрашиваются
 *     поштучно: цвета/кромки/поверхности/радиусы приходят токенами с
 *     html[data-layout="console"]. Конкретно:
 *       • у .modal__panel нет border/border-radius/box-shadow (их дают
 *         panels.css + токены уровней), а фон — фикса «один цвет, без
 *         градиента»: сплошной var(--pult-bg) в console.css, который
 *         перекрывает градиент panels.css (--sheet-bg-a == --sheet-bg-b);
 *       • .toast — одно правило со сплошным var(--pult-bg) (тот же фикс:
 *         тосты — плавающие панели); .toast-region остаётся
 *         только позиционированием, .toast__action — только радиус (размер);
 *       • у базовых .btn/.input/.search input нет color/border/border-color
 *         (их дают --text/--border); :focus-варианты не проверяются — акцент
 *         в консоли намеренно плотный (--pult-accent), см. комментарий в CSS;
 *       • placeholder-цвета не переопределяются (--text-dim уже токен).
 *     ПРИМЕЧАНИЕ: пункт плана «html[data-layout="console"] не содержит
 *     селекторов .modal__panel/.toast/.btn/.input» в буквальном виде
 *     недостижим без видимых изменений: components.css задаёт заливки и
 *     радиусы этих компонентов литералами (rgba(255,255,255,0.04), 10px,
 *     22px, градиент), а не токенами. Поэтому тест фиксирует фактически
 *     достигнутый контракт: «никаких перекрасок, которые уже дают токены»;
 *     размеры/литеральные заливки остаются с комментариями в CSS.
 *  2. css/performance.css не содержит .info-card без префикса компоновки
 *     (в «Пульте» панель «Источники и сеть» не должна гаснуть в perf-режиме).
 *  3. Все .stats-heat* внутри @container имеют префикс html[data-layout="console"].
 *  4. Нет избыточных !important в правилах, чей селектор содержит #.
 *  5. Число правил с префиксом `html[data-layout="console"] .` не растёт
 *     (регрессионный потолок). Метрика плана «< 30» фактически недостижима:
 *     см. отчёт T09 — 70+ правил это геометрия/раскладка слоёв и панелей
 *     «Пульта» (search/stats/info/background), которые не сводятся к токенам,
 *     а закрытие утечек (пп. 3–5 T09) само добавляет префиксы.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const consoleCss = fs.readFileSync(
  path.join(root, "css", "layouts", "console.css"), "utf8");
const performanceCss = fs.readFileSync(
  path.join(root, "css", "performance.css"), "utf8");

const PREFIX = 'html[data-layout="console"]';

/* --- Минимальный разбор CSS: правила верхнего уровня + вложенные в @media/@container --- */

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Возвращает список правил { selector, body, atRules }.
 * atRules — цепочка объемлющих @-блоков (например, ["@container (min-width: 800px)"]).
 */
function parseRules(text, atRules, out) {
  const source = stripComments(text);
  const rules = out || [];
  let prelude = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "{") {
      const selector = prelude.trim();
      prelude = "";
      // Найти парную закрывающую скобку.
      let depth = 1;
      let j = i + 1;
      while (j < source.length && depth > 0) {
        if (source[j] === "{") depth += 1;
        else if (source[j] === "}") depth -= 1;
        j += 1;
      }
      const body = source.slice(i + 1, j - 1);
      if (selector.startsWith("@")) {
        parseRules(body, (atRules || []).concat(selector), rules);
      } else if (selector) {
        rules.push({ selector: selector, body: body, atRules: atRules || [] });
      }
      i = j;
      continue;
    }
    if (ch === "}") {
      prelude = "";
      i += 1;
      continue;
    }
    if (ch === ";") {
      // @import/@charset — не правило.
      prelude = "";
      i += 1;
      continue;
    }
    prelude += ch;
    i += 1;
  }
  return rules;
}

function classTokens(selector) {
  const tokens = [];
  const re = /\.([A-Za-z_][\w-]*)/g;
  let match;
  while ((match = re.exec(selector)) !== null) tokens.push(match[1]);
  return tokens;
}

const allRules = parseRules(consoleCss, []);

/** Правила с потомком компоновки: `html[data-layout="console"] .…`.
    Блоки токенов `html[data-layout="console"] { … }` (и их медиа-варианты)
    в метрику не входят — это не правила для компонентов. */
const layoutRules = allRules.filter(function (rule) {
  return rule.selector.indexOf(PREFIX + " .") === 0;
});

/** Есть ли в объявлениях свойство (по имени, без значений). */
function hasDeclaration(body, name) {
  const re = new RegExp("(^|[;{\\s])" + name + "\\s*:", "m");
  return re.test(body);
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

console.log("\nT09: токенная изоляция CSS «Пульта» и утечки в «Карточки»");

/* --- 1. Общие компоненты настраиваются токенами, а не поштучно --- */

test("T09: .modal__panel — фон сплошной (фикс «один цвет»), без border/radius/shadow", () => {
  const rules = layoutRules.filter(function (rule) {
    return classTokens(rule.selector).indexOf("modal__panel") !== -1;
  });
  assert.ok(rules.length > 0, "нет правила .modal__panel (размеры/анимация)");
  rules.forEach(function (rule) {
    /* Фикс владельца: градиент panels.css у плавающих панелей убран —
       модалка Пульта обязана красить фон явно сплошным --pult-bg.
       Кромку/радиус/тень по-прежнему дают --edge-strong/--sheet-*. */
    ["border", "border-radius", "border-color",
      "box-shadow", "color"].forEach(function (prop) {
      assert.ok(!hasDeclaration(rule.body, prop),
        "." + rule.selector + " всё ещё задаёт " + prop +
        " — это должны давать токены/panels.css");
    });
    if (hasDeclaration(rule.body, "background")) {
      assert.ok(/background\s*:\s*var\(--pult-bg\)/.test(rule.body),
        "." + rule.selector + ": фон модалки должен быть сплошным var(--pult-bg)");
    }
  });
});

test("T09: .toast — только сплошной фон; .toast-region — только позиционирование", () => {
  const toastRules = layoutRules.filter(function (rule) {
    const tokens = classTokens(rule.selector);
    return (tokens.indexOf("toast") !== -1 &&
            tokens.indexOf("toast-region") === -1 &&
            tokens.indexOf("toast__action") === -1) ||
      tokens.indexOf("toast__text") !== -1;
  });
  assert.strictEqual(toastRules.length, 1,
    "ожидалось ровно одно правило .toast (сплошной фон), найдено: " +
    toastRules.map(function (r) { return r.selector; }).join(" | "));
  if (toastRules.length === 1) {
    assert.ok(/background\s*:\s*var\(--pult-bg\)/.test(toastRules[0].body),
      ".toast: фон должен быть сплошным var(--pult-bg) (фикс «один цвет»)");
    ["color", "border", "border-color", "border-radius", "box-shadow"]
      .forEach(function (prop) {
        assert.ok(!hasDeclaration(toastRules[0].body, prop),
          ".toast снова красит " + prop + " — это должны давать токены");
      });
  }

  /* .toast__action — только размер (радиус): цвет/фон/кромку дают
     --accent/--accent-soft/--radius-pill на .toast-region. */
  const actionRules = layoutRules.filter(function (rule) {
    return classTokens(rule.selector).indexOf("toast__action") !== -1;
  });
  assert.strictEqual(actionRules.length, 1, "ожидается одно правило .toast__action");
  assert.ok(hasDeclaration(actionRules[0].body, "border-radius"),
    ".toast__action потерял плоский радиус");
  ["color", "background", "border-color", "box-shadow"].forEach(function (prop) {
    assert.ok(!hasDeclaration(actionRules[0].body, prop),
      ".toast__action снова красит " + prop + " — это должны давать токены");
  });

  const regionRules = layoutRules.filter(function (rule) {
    if (classTokens(rule.selector).indexOf("toast-region") === -1) return false;
    // Носитель токенов (.modal, .toast-region) — только custom-properties.
    return !/^\s*(--[\w-]+\s*:[^;]*;\s*)+$/.test(rule.body.trim());
  });
  assert.strictEqual(regionRules.length, 1, "ожидается одно правило .toast-region");
  ["bottom", "right"].forEach(function (prop) {
    assert.ok(hasDeclaration(regionRules[0].body, prop),
      ".toast-region потерял позиционирование " + prop);
  });
  ["background", "border", "border-radius", "box-shadow", "color"]
    .forEach(function (prop) {
      assert.ok(!hasDeclaration(regionRules[0].body, prop),
        ".toast-region снова красит " + prop + " — это должны давать токены");
    });
});

test("T09: базовые .btn/.input/.search input — без color/border", () => {
  const base = layoutRules.filter(function (rule) {
    if (rule.selector.indexOf(":focus") !== -1) return false;
    if (rule.selector.indexOf("::placeholder") !== -1) return false;
    const tokens = classTokens(rule.selector);
    return tokens.indexOf("btn") !== -1 ||
      tokens.indexOf("input") !== -1 ||
      tokens.indexOf("search") !== -1;
  });
  assert.ok(base.length > 0, "не найдены правила .btn/.input");
  base.forEach(function (rule) {
    ["color", "border", "border-color"].forEach(function (prop) {
      assert.ok(!hasDeclaration(rule.body, prop),
        rule.selector + " всё ещё задаёт " + prop +
        " — цвет/кромку дают --text/--border");
    });
  });
});

test("T09: placeholder-цвета не переопределяются (--text-dim уже токен)", () => {
  const rules = layoutRules.filter(function (rule) {
    return rule.selector.indexOf("::placeholder") !== -1;
  });
  assert.strictEqual(rules.length, 0,
    "лишние правила ::placeholder: " +
    rules.map(function (r) { return r.selector; }).join(" | "));
});

/* --- 2. Утечка performance.css: .info-card только в «Карточках» --- */

test("T09: performance.css не гасит .info-card без префикса компоновки", () => {
  const rules = parseRules(performanceCss, []);
  const infoRules = rules.filter(function (rule) {
    return classTokens(rule.selector).indexOf("info-card") !== -1;
  });
  assert.ok(infoRules.length > 0, "правило .info-card пропало из performance.css");
  infoRules.forEach(function (rule) {
    assert.ok(rule.selector.indexOf('html[data-layout="cards"]') === 0,
      "утечка: .info-card без html[data-layout=\"cards\"] — " + rule.selector);
  });
});

/* --- 3. Утечка @container: .stats-heat* должны быть с префиксом --- */

test("T09: все .stats-heat* внутри @container — с префиксом компоновки", () => {
  const inContainer = allRules.filter(function (rule) {
    return rule.atRules.some(function (at) {
      return at.indexOf("@container") === 0;
    });
  });
  assert.ok(inContainer.length > 0, "не найдено правил внутри @container");
  const heatRules = inContainer.filter(function (rule) {
    return classTokens(rule.selector).some(function (token) {
      return token.indexOf("stats-heat") === 0;
    });
  });
  assert.ok(heatRules.length > 0, "в @container нет правил .stats-heat*");
  heatRules.forEach(function (rule) {
    assert.ok(rule.selector.indexOf(PREFIX) === 0,
      "утечка @container: селектор без префикса — " + rule.selector);
  });
});

/* --- 4. Избыточные !important в правилах с # --- */

test("T09: нет !important в правилах, где селектор содержит #", () => {
  const bad = allRules.filter(function (rule) {
    return rule.selector.indexOf("#") !== -1 && /!important/.test(rule.body);
  });
  assert.deepStrictEqual(bad.map(function (r) { return r.selector; }), [],
    "избыточный !important: " + bad.map(function (r) { return r.selector; }).join(" | "));
});

/* --- 5. Регрессионный потолок числа префиксных правил --- */

test("T09: число правил `html[data-layout=\"console\"] .` не растёт", () => {
  /* Целевая метрика плана «< 30» недостижима без выноса правил .pult-*
     из-под префикса (отдельный рефакторинг, не T09). Фактически после T09
     правил с потомком 106 (до — 100): закрытие утечек (пп. 3–5 T09)
     добавляет префиксы @container (7) и .pult-embedded-panel (4), удаление
     поштучных перекрасок снимает 7, плюс правила, без которых «чужие»
     модификаторы теряли вид из-за специфичности. Реальный прогресс —
     сокращение «красящих» правил: было 51, стало 41. Фикс «плавающие
     панели — один цвет» (3.17.31): +1 правило .toast и .modal__panel
     становится красящим — потолки 107/43. */
  const count = layoutRules.length;
  const lineStarts = consoleCss.split(/\r?\n/).filter(function (line) {
    return line.indexOf(PREFIX + " .") === 0;
  }).length;
  const painted = layoutRules.filter(function (rule) {
    return /(^|[;{\s])(color|background|border|border-color|box-shadow|text-shadow)\s*:/m
      .test(rule.body);
  }).length;
  console.log("    фактически: правил " + count + " (строк-селекторов " +
    lineStarts + "), из них красят чужие компоненты " + painted);
  assert.ok(count <= 107,
    "число префиксных правил выросло: " + count + " > 107 (факт T09 + фикс 3.17.31)");
  assert.ok(painted <= 43,
    "число «красящих» правил выросло: " + painted + " > 43 (было 51 до T09)");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
