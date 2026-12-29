/**
 * tests/recordings-usage-align.test.js — выравнивание строки действий
 * страницы «Записи» в компоновке «Пульт».
 * Запуск: node tests/recordings-usage-align.test.js
 *
 * Задача владельца: в «Пульте» строка «Занято: … из …» (#recordings-usage)
 * была прижата к правому блоку действий (счётчик/«Очистить всё»), теперь она
 * первая слева, а счётчик и «Очистить всё» — справа. Разметка и id не
 * меняются: положение задаёт только CSS, поэтому «Карточки» должны выглядеть
 * как раньше.
 *
 * Проверяется не наличие подстрок, а каскад: тест разбирает css/base.css,
 * css/components.css, css/player.css и css/layouts/console.css, строит
 * дерево элементов страницы в обеих компоновках, матчит селекторы
 * (tag/.class/#id/[attr="v"], потомки) и выбирает победителя по
 * (!important → специфичность → порядок). Так проверяется именно то, что
 * увидит браузер:
 *  1. console-скоуп: .recordings-head__actions — width:100%, margin-left:0;
 *     #recordings-usage — order:-1, text-align:left;
 *     #recordings-count — margin-left:auto (счётчик и «Очистить всё» справа).
 *  2. Скрытое состояние: #recordings-usage[hidden] остаётся display:none
 *     (!important из base.css/console.css), счётчик всё равно справа,
 *     кнопки режимов — слева; ни одно новое правило не задаёт display.
 *  3. «Карточки» не тронуты: те же элементы получают прежние значения
 *     (actions margin-left:auto, count margin-left:0, без order/width).
 *  4. Нет нескоупленных правил, которые сдвинули бы «Карточки».
 *  5. B21: #panel-recordings остаётся role="tabpanel", #recordings-usage —
 *     внутри него, порядок узлов в разметке прежний (двигает только CSS),
 *     ui/recordings.js по-прежнему находит узел по id.
 *  6. ≤720: у строки действий остаётся flex-wrap:wrap (перенос не ломается).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

/* --- Минимальный разбор CSS -------------------------------------------------
   Собираются только правила верхнего уровня; содержимое @media/@keyframes
   пропускается (каскад проверяется для десктопа, медиа-перенос — отдельным
   контрактом в п.6). */

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function readBlockEnd(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

function parseDeclarations(body) {
  const declarations = [];
  body.split(";").forEach((piece) => {
    const colon = piece.indexOf(":");
    if (colon === -1) return;
    const property = piece.slice(0, colon).trim().toLowerCase();
    if (!property) return;
    let value = piece.slice(colon + 1).trim();
    let important = false;
    if (/!important\s*$/i.test(value)) {
      important = true;
      value = value.replace(/!important\s*$/i, "").trim();
    }
    declarations.push({ property: property, value: value, important: important });
  });
  return declarations;
}

function parseRules(css) {
  const text = stripComments(css);
  const rules = [];
  let order = 0;

  function walk(start, end, insideAtRule) {
    let i = start;
    while (i < end) {
      const open = text.indexOf("{", i);
      if (open === -1 || open >= end) break;
      const prelude = text.slice(i, open).trim();
      const blockEnd = readBlockEnd(text, open);
      if (prelude.startsWith("@")) {
        walk(open + 1, blockEnd - 1, true);
      } else if (!insideAtRule) {
        rules.push({
          selector: prelude.replace(/\s+/g, " "),
          declarations: parseDeclarations(text.slice(open + 1, blockEnd - 1)),
          order: order++,
        });
      }
      i = blockEnd;
    }
  }

  walk(0, text.length, false);
  return rules;
}

/* --- Селекторы: tag, .class, #id, [attr="value"], только потомки ---------- */

function parseCompound(token) {
  const compound = { tag: null, id: null, classes: [], attrs: [] };
  let rest = token;
  while (rest) {
    let match;
    if ((match = /^([a-zA-Z][\w-]*)/.exec(rest))) {
      compound.tag = match[1].toLowerCase();
    } else if ((match = /^#([\w-]+)/.exec(rest))) {
      compound.id = match[1];
    } else if ((match = /^\.([\w-]+)/.exec(rest))) {
      compound.classes.push(match[1]);
    } else if ((match = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest))) {
      compound.attrs.push({ name: match[1], value: match[2] });
    } else {
      return null; // псевдоклассы, >, +, ~ и т. п. в этом контракте не нужны
    }
    rest = rest.slice(match[0].length);
  }
  return compound;
}

function parseSelector(selector) {
  const tokens = selector.trim().split(/\s+/);
  const compounds = tokens.map(parseCompound);
  if (compounds.some((compound) => compound === null)) return null;
  return compounds;
}

function matchCompound(compound, element) {
  if (compound.tag && element.tag !== compound.tag) return false;
  if (compound.id && element.id !== compound.id) return false;
  for (let i = 0; i < compound.classes.length; i += 1) {
    if (!element.classes.has(compound.classes[i])) return false;
  }
  for (let i = 0; i < compound.attrs.length; i += 1) {
    const attr = compound.attrs[i];
    if (!element.attrs.has(attr.name)) return false;
    if (attr.value != null && element.attrs.get(attr.name) !== attr.value) return false;
  }
  return true;
}

/** Правый компаунд — сам элемент, остальные — предки по порядку. */
function matchesSelector(compounds, element) {
  if (!matchCompound(compounds[compounds.length - 1], element)) return false;
  let index = compounds.length - 2;
  let current = element.parent;
  while (index >= 0) {
    let found = false;
    while (current) {
      if (matchCompound(compounds[index], current)) {
        found = true;
        current = current.parent;
        break;
      }
      current = current.parent;
    }
    if (!found) return false;
    index -= 1;
  }
  return true;
}

function specificity(compounds) {
  let ids = 0;
  let classes = 0;
  let tags = 0;
  compounds.forEach((compound) => {
    if (compound.id) ids += 1;
    classes += compound.classes.length + compound.attrs.length;
    if (compound.tag) tags += 1;
  });
  return ids * 10000 + classes * 100 + tags;
}

function loadRules() {
  // Порядок как в index.html: чем позже подключён файл, тем сильнее при
  // равной специфичности.
  return []
    .concat(
      parseRules(read("css/base.css")),
      parseRules(read("css/components.css")),
      parseRules(read("css/player.css")),
      parseRules(read("css/layouts/console.css")),
    )
    .map((rule, index) => ({ rule: rule, order: index }));
}

/* --- Дерево страницы записей в двух компоновках --------------------------- */

function element(tag, options) {
  const opts = options || {};
  return {
    tag: tag,
    id: opts.id || null,
    classes: new Set(opts.classes || []),
    attrs: new Map(Object.entries(opts.attrs || {})),
    parent: opts.parent || null,
  };
}

function buildTree(layout, usageHidden) {
  const html = element("html", {
    attrs: { "data-layout": layout, "data-theme": "dark" },
  });
  const body = element("body", { parent: html });
  let chain;

  if (layout === "console") {
    const pultRoot = element("div", {
      id: "pult-root",
      classes: ["pult"],
      parent: body,
    });
    const main = element("main", {
      id: "pult-main",
      classes: ["pult-main", "pult-main--layered"],
      parent: pultRoot,
    });
    const layer = element("div", {
      id: "pult-panel-layer",
      classes: ["pult-panel-layer"],
      parent: main,
    });
    const layerBody = element("div", {
      classes: ["pult-layer__body", "pult-layer__body--wide"],
      parent: layer,
    });
    chain = layerBody;
  } else {
    const main = element("main", { id: "main", parent: body });
    chain = main;
  }

  const panel = element("div", {
    id: "panel-recordings",
    classes: layout === "console"
      ? ["pult-embedded-panel", "pult-recordings-panel", "view-panel"]
      : ["view-panel"],
    attrs: { role: "tabpanel", "aria-labelledby": "tab-recordings" },
    parent: chain,
  });
  const head = element("div", { classes: ["recordings-head"], parent: panel });
  const title = element("div", { parent: head });
  const actions = element("div", {
    classes: ["recordings-head__actions"],
    parent: head,
  });
  const autoplay = element("button", { id: "recordings-autoplay", parent: actions });
  const repeat = element("button", { id: "recordings-repeat", parent: actions });
  const usage = element("span", {
    id: "recordings-usage",
    classes: ["toolbar__count"],
    parent: actions,
    attrs: usageHidden ? { hidden: "" } : {},
  });
  const count = element("span", {
    id: "recordings-count",
    classes: ["toolbar__count"],
    parent: actions,
  });
  const clear = element("button", {
    id: "recordings-clear",
    classes: ["btn", "btn-outline", "btn-sm"],
    parent: actions,
  });

  return { panel, head, title, actions, autoplay, repeat, usage, count, clear };
}

const allRules = loadRules();

function computed(element, property) {
  let winner = null;
  allRules.forEach((entry) => {
    const rule = entry.rule;
    const declarations = rule.declarations.filter((declaration) => declaration.property === property);
    if (!declarations.length) return;
    const selectors = rule.selector.split(",");
    selectors.forEach((rawSelector) => {
      const compounds = parseSelector(rawSelector);
      if (!compounds) return;
      if (!matchesSelector(compounds, element)) return;
      declarations.forEach((declaration) => {
        const candidate = {
          value: declaration.value,
          important: declaration.important,
          spec: specificity(compounds),
          order: entry.order,
        };
        if (!winner) {
          winner = candidate;
          return;
        }
        if (candidate.important !== winner.important) {
          if (candidate.important) winner = candidate;
          return;
        }
        if (candidate.spec !== winner.spec) {
          if (candidate.spec > winner.spec) winner = candidate;
          return;
        }
        if (candidate.order >= winner.order) winner = candidate;
      });
    });
  });
  return winner ? winner.value : undefined;
}

/* --- Тесты ---------------------------------------------------------------- */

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

console.log("\n«Занято» в записях «Пульта»: слева, счётчик и «Очистить всё» — справа");

const consoleTree = buildTree("console", true);
const consoleTreeVisible = buildTree("console", false);
const cardsTree = buildTree("cards", true);
const cardsTreeVisible = buildTree("cards", false);

test("каскад «Пульта»: действия на всю ширину, без margin-left:auto", () => {
  assert.strictEqual(computed(consoleTree.actions, "width"), "100%",
    "строка действий не растянута на всю ширину (width: 100%)");
  assert.strictEqual(computed(consoleTree.actions, "margin-left"), "0",
    "у строки действий остался margin-left:auto — блок прижат вправо");
});

test("каскад «Пульта»: #recordings-usage первым (order:-1) и text-align:left", () => {
  assert.strictEqual(computed(consoleTreeVisible.usage, "order"), "-1",
    "«Занято» не переносится в начало строки (order: -1)");
  assert.strictEqual(computed(consoleTreeVisible.usage, "text-align"), "left",
    "текст «Занято» не выровнен по левому краю");
});

test("каскад «Пульта»: #recordings-count прижат вправо (margin-left:auto)", () => {
  assert.strictEqual(computed(consoleTree.count, "margin-left"), "auto",
    "счётчик не прижат вправо — «Очистить всё» не уедет к правому краю");
  assert.strictEqual(computed(consoleTree.clear, "margin-left"), undefined,
    "у «Очистить всё» появился собственный margin-left — счётчик и кнопка разъедутся");
});

test("скрытое #recordings-usage[hidden] остаётся display:none, счётчик справа", () => {
  assert.strictEqual(computed(consoleTree.usage, "display"), "none",
    "скрытое «Занято» снова занимает место в строке (display перебит)");
  assert.strictEqual(computed(consoleTree.count, "margin-left"), "auto",
    "при скрытом «Занято» счётчик перестал прижиматься вправо");
  assert.strictEqual(computed(consoleTreeVisible.usage, "display"), undefined,
    "видимое «Занято» получило принудительный display — hidden перестанет работать");
  assert.strictEqual(computed(consoleTree.autoplay, "order"), undefined,
    "у кнопок режимов появился order — они должны оставаться слева в потоке");
});

test("«Карточки» не тронуты: прежние margin-left, без order/width", () => {
  assert.strictEqual(computed(cardsTree.actions, "margin-left"), "auto",
    "в «Карточках» строка действий больше не прижата вправо (margin-left:auto)");
  assert.notStrictEqual(computed(cardsTree.actions, "width"), "100%",
    "в «Карточках» строка действий растянулась на всю ширину — вид изменился");
  assert.notStrictEqual(computed(cardsTreeVisible.usage, "order"), "-1",
    "order:-1 протёк в «Карточки» — «Занято» прыгнет в начало строки");
  assert.notStrictEqual(computed(cardsTreeVisible.usage, "text-align"), "left",
    "text-align:left протёк в «Карточки»");
  assert.strictEqual(computed(cardsTree.count, "margin-left"), "0",
    "в «Карточках» счётчик сдвинулся (margin-left не 0)");
  assert.strictEqual(computed(cardsTree.usage, "display"), "none",
    "скрытое «Занято» в «Карточках» перестало скрываться");
});

test("нет нескоупленных правил, которые сдвинули бы «Карточки»", () => {
  const components = parseRules(read("css/components.css"));
  const targets = ["#recordings-usage", "#recordings-count", ".recordings-head__actions"];
  let found = 0;
  components.forEach((rule) => {
    const mentions = targets.some((target) => rule.selector.includes(target));
    if (!mentions) return;
    found += 1;
    assert.ok(rule.selector.includes('html[data-layout="console"]'),
      "правило выравнивания не заскоплено на «Пульт»: " + rule.selector);
    assert.ok(rule.selector.includes(".pult-layer__body"),
      "правило выравнивания не заскоплено на тело слоя: " + rule.selector);
    assert.ok(rule.selector.includes(".pult-recordings-panel"),
      "правило выравнивания не заскоплено на страницу записей: " + rule.selector);
    rule.declarations.forEach((declaration) => {
      assert.notStrictEqual(declaration.property, "display",
        "правило выравнивания задаёт display — сломает [hidden]: " + rule.selector);
    });
  });
  assert.ok(found >= 3,
    "в components.css меньше трёх правил выравнивания строки действий: " + found);
});

test("B21: #panel-recordings — tabpanel, #recordings-usage внутри, порядок узлов прежний", () => {
  const html = read("index.html");
  const panelStart = html.indexOf('id="panel-recordings"');
  assert.notStrictEqual(panelStart, -1, "в index.html нет #panel-recordings");
  const openTagStart = html.lastIndexOf("<", panelStart);
  const openTagEnd = html.indexOf(">", panelStart);
  const openTag = html.slice(openTagStart, openTagEnd + 1);
  assert.ok(openTag.includes('role="tabpanel"'),
    "#panel-recordings потерял role=\"tabpanel\" (B21 и aria-controls вкладки)");
  assert.ok(openTag.includes('aria-labelledby="tab-recordings"'),
    "#panel-recordings потерял aria-labelledby вкладки «Записи»");

  const usageAt = html.indexOf('id="recordings-usage"');
  const fallbackAt = html.indexOf('id="recordings-fallback"');
  assert.ok(usageAt > panelStart && usageAt < fallbackAt,
    "#recordings-usage больше не внутри #panel-recordings");
  const usageTagStart = html.lastIndexOf("<", usageAt);
  const usageTagEnd = html.indexOf(">", usageAt);
  assert.ok(html.slice(usageTagStart, usageTagEnd).includes('class="toolbar__count"'),
    "у #recordings-usage изменился класс toolbar__count");

  const headAt = html.indexOf('class="recordings-head__actions"');
  const order = ["recordings-autoplay", "recordings-repeat", "recordings-usage",
    "recordings-count", "recordings-clear"];
  const positions = order.map((id) => html.indexOf('id="' + id + '"', headAt));
  positions.forEach((position, index) => {
    assert.ok(position > headAt, "в .recordings-head__actions нет #" + order[index]);
    if (index > 0) {
      assert.ok(position > positions[index - 1],
        "разметка переставлена: #" + order[index] + " идёт раньше #" + order[index - 1]);
    }
  });

  const recordingsJs = read("js/ui/recordings.js");
  assert.ok(/dom\.\$\("#recordings-usage"\)/.test(recordingsJs),
    "ui/recordings.js больше не находит #recordings-usage по id");
});

test("≤720: перенос строки действий сохранён (flex-wrap:wrap)", () => {
  const playerCss = read("css/player.css");
  assert.ok(/\.recordings-head__actions\s*\{[^}]*flex-wrap:\s*wrap/.test(playerCss),
    "у строки действий пропал flex-wrap:wrap на узких экранах");
  assert.ok(/@media \(max-width: 720px\)[\s\S]*?\.recordings-head__actions\s*\{[^}]*margin-left:\s*0/.test(playerCss),
    "медиа ≤720 больше не снимает margin-left у строки действий");
  const components = parseRules(read("css/components.css"));
  components.forEach((rule) => {
    if (!rule.selector.includes(".recordings-head__actions")) return;
    rule.declarations.forEach((declaration) => {
      assert.notStrictEqual(declaration.property, "flex-wrap",
        "новое правило фиксирует flex-wrap — перенос на ≤720 сломается: " + rule.selector);
    });
  });
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
