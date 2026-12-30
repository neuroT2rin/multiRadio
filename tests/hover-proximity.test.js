/**
 * tests/hover-proximity.test.js — Hover Proximity компоновки «Карточки».
 * Запуск: node tests/hover-proximity.test.js
 *
 * Проверяется CSS-контракт без браузера:
 *  1. Эффект живёт только в css/layouts/cards.css и только под
 *     html[data-layout="cards"] — «Пульт» его не получает.
 *  2. Масштаб задаётся отдельным свойством `scale` (не `transform`) и
 *     дополняет существующие transition-списки: transform-анимации
 *     (active, reorder, модалки, меню) и focus-visible не трогаются.
 *  3. Сильные цели: .quick-action (кнопки «Быстрых действий»),
 *     .station-row (карточки станций), .group-card/.group-station
 *     (плитки и станции групп), .record-card, .search-card.
 *     Панели-контейнеры (.card, .view-panel, .modal__panel, .stats-panel,
 *     .stats-block, .settings-section) масштабироваться не должны.
 *  4. Остальные кнопки «Карточек» получают мягкий коэффициент
 *     --cards-hover-prox-button через :where(button:not(:disabled)…):hover;
 *     кнопки-владельцы масштабируемой карточки исключены (нет двойного scale).
 *  5. prefers-reduced-motion и reorder-жест отключают scale; списки с
 *     overflow-y:auto получают горизонтальный запас, чтобы увеличение не
 *     рождало полосу прокрутки, и вертикальный запас сверху, чтобы
 *     увеличенная первая строка/плитка не срезалась верхней кромкой
 *     прокручиваемого списка (overflow-y:auto обрезает по padding box).
 *  6. panels.css (подключается позже) не возвращает панелям scale.
 *  7. Разметка «Карточек»: 4 кнопки .quick-action и 5 секций .card.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const cssDir = path.join(root, "css");

function readCss(file) {
  return fs.readFileSync(path.join(cssDir, file), "utf8");
}

const cardsCss = readCss(path.join("layouts", "cards.css"));
const consoleCss = readCss(path.join("layouts", "console.css"));
const componentsCss = readCss("components.css");
const playerCss = readCss("player.css");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

/* --- Минимальный разбор CSS (как в css-isolation.test.js) --------------- */

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Список правил { selector, body, atRules }.
 * atRules — цепочка объемлющих @-блоков (например,
 * ["@media (prefers-reduced-motion: reduce)"]).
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
      prelude = "";
      i += 1;
      continue;
    }
    prelude += ch;
    i += 1;
  }
  return rules;
}

/** Объявления правила в карту (свойство → значение, пробелы схлопнуты). */
function declarations(body) {
  const map = Object.create(null);
  body.split(";").forEach(function (part) {
    const colon = part.indexOf(":");
    if (colon === -1) return;
    const name = part.slice(0, colon).trim().toLowerCase();
    if (!name) return;
    map[name] = part.slice(colon + 1).trim().replace(/\s+/g, " ");
  });
  return map;
}

function withDeclarations(rules) {
  return rules.map(function (rule) {
    return {
      selector: rule.selector,
      body: rule.body,
      atRules: rule.atRules,
      decls: declarations(rule.body),
    };
  });
}

function hasClass(selector, cls) {
  const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("\\." + escaped + "(?![\\w-])").test(selector);
}

function isReducedMotion(rule) {
  return rule.atRules.some(function (at) {
    return /prefers-reduced-motion\s*:\s*reduce/.test(at);
  });
}

function isReorder(rule) {
  return /body\.is-reordering\b/.test(rule.selector);
}

function scaleOf(rule) {
  return typeof rule.decls.scale === "string" ? rule.decls.scale.trim() : "";
}

const allRules = withDeclarations(parseRules(cardsCss, []));
const consoleRules = withDeclarations(parseRules(consoleCss, []));

/** Все правила приложения (css/*.css и css/layouts/*.css) для проверки утечек. */
const everyCssRule = [];
["."].concat(["layouts"]).forEach(function (folder) {
  const dir = folder === "." ? cssDir : path.join(cssDir, folder);
  fs.readdirSync(dir).forEach(function (name) {
    if (!name.endsWith(".css")) return;
    const file = folder === "." ? name : path.join(folder, name);
    const rules = withDeclarations(parseRules(readCss(file), []));
    rules.forEach(function (rule) { everyCssRule.push({ file: file, rule: rule }); });
  });
});

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name: name, error: error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

console.log("\nHover Proximity («Карточки»): CSS-контракт");

/* --- 1. Переменные и область действия -------------------------------- */

const scopeRule = allRules.filter(function (rule) {
  return rule.selector.trim() === 'html[data-layout="cards"]' &&
    typeof rule.decls["--cards-hover-prox-quick"] === "string";
})[0];

const PROX_VARS = [
  "--cards-hover-prox-duration",
  "--cards-hover-prox-ease",
  "--cards-hover-prox-record",
  "--cards-hover-prox-search",
  "--cards-hover-prox-station",
  "--cards-hover-prox-group",
  "--cards-hover-prox-quick",
  "--cards-hover-prox-group-station",
  "--cards-hover-prox-button",
];

test("Переменные --cards-hover-prox-* объявлены на html[data-layout=\"cards\"]", () => {
  assert.ok(scopeRule, "нет блока html[data-layout=\"cards\"] с переменными эффекта");
  PROX_VARS.forEach(function (name) {
    assert.ok(typeof scopeRule.decls[name] === "string" && scopeRule.decls[name],
      "не объявлена " + name);
  });
  assert.ok(/^-?\d+(\.\d+)?ms$/.test(scopeRule.decls["--cards-hover-prox-duration"]),
    "длительность должна быть в мс: " + scopeRule.decls["--cards-hover-prox-duration"]);
  assert.ok(scopeRule.decls["--cards-hover-prox-ease"].includes("--ease-out"),
    "плавность должна браться из --ease-out: " + scopeRule.decls["--cards-hover-prox-ease"]);
});

test("Все коэффициенты — небольшое увеличение (1 < k < 1.05)", () => {
  PROX_VARS.filter(function (name) { return name !== "--cards-hover-prox-duration" && name !== "--cards-hover-prox-ease"; })
    .forEach(function (name) {
      const value = parseFloat(scopeRule.decls[name]);
      assert.ok(Number.isFinite(value), name + " не число: " + scopeRule.decls[name]);
      assert.ok(value > 1 && value < 1.05, name + " вне диапазона «слегка»: " + value);
    });
});

test("Эффект только в «Карточках»: scale-правила не выходят за html[data-layout=\"cards\"]", () => {
  const scaleRules = everyCssRule.filter(function (entry) {
    return typeof entry.rule.decls.scale === "string";
  });
  assert.ok(scaleRules.length > 0, "во всём CSS не найдено ни одного scale-правила");
  scaleRules.forEach(function (entry) {
    assert.strictEqual(entry.file, path.join("layouts", "cards.css"),
      "scale-правило вне cards.css: " + entry.file + " :: " + entry.rule.selector);
    assert.ok(entry.rule.selector.trim().indexOf('html[data-layout="cards"]') === 0,
      "scale-правило не ограничено «Карточками»: " + entry.rule.selector);
  });
  assert.ok(consoleCss.indexOf("--cards-hover-prox") === -1,
    "переменные эффекта упомянуты в console.css");
  const consoleScale = consoleRules.filter(function (rule) {
    return typeof rule.decls.scale === "string";
  });
  assert.strictEqual(consoleScale.length, 0,
    "в console.css появился scale: " + consoleScale.map(function (r) { return r.selector; }).join(" | "));
});

test("Масштаб идёт через свойство scale, а не transform", () => {
  allRules.filter(function (rule) {
    return typeof rule.decls.scale === "string";
  }).forEach(function (rule) {
    assert.strictEqual(rule.decls.transform, undefined,
      "scale-правило перебивает transform: " + rule.selector);
  });
});

/* --- 2. Сильные цели --------------------------------------------------- */

const PRIMARY_TARGETS = [
  [".quick-action", "кнопки «Быстрых действий»"],
  [".station-row", "карточки станций"],
  [".group-card", "плитки групп"],
  [".group-station", "станции внутри плитки группы"],
  [".record-card", "карточки записей"],
  [".search-card", "карточки результатов поиска"],
];

/* Панели-контейнеры: эффект на них не распространяется. */
const PANEL_CLASSES = [
  [".card", "секции-карточки"],
  [".view-panel", "панели вкладок («Станции», «Записи», …)"],
  [".modal__panel", "панели модальных окон (поиск, статистика, настройки)"],
  [".stats-panel", "панель статистики"],
  [".stats-block", "секции статистики"],
  [".settings-section", "секции настроек"],
];

function hoverScaleRule(cls) {
  return allRules.filter(function (rule) {
    return !isReducedMotion(rule) && !isReorder(rule) &&
      hasClass(rule.selector, cls) && /:hover\b/.test(rule.selector) &&
      typeof rule.decls.scale === "string" && rule.decls.scale.indexOf("var(--cards-hover-prox-") !== -1;
  })[0];
}

test("Сильные цели получают hover-scale через свою переменную", () => {
  PRIMARY_TARGETS.forEach(function (pair) {
    const rule = hoverScaleRule(pair[0].slice(1));
    assert.ok(rule, "нет hover-scale для " + pair[0] + " (" + pair[1] + ")");
    assert.ok(rule.decls.scale.indexOf("var(--cards-hover-prox-") === 0,
      pair[0] + ": scale должен брать коэффициент из переменной: " + rule.decls.scale);
  });
});

test("Сильные цели заметнее мягкой шкалы остальных кнопок", () => {
  const soft = parseFloat(scopeRule.decls["--cards-hover-prox-button"]);
  ["--cards-hover-prox-quick", "--cards-hover-prox-group",
    "--cards-hover-prox-station", "--cards-hover-prox-group-station"].forEach(function (name) {
    assert.ok(parseFloat(scopeRule.decls[name]) > soft,
      name + " должен быть сильнее --cards-hover-prox-button");
  });
  assert.ok(parseFloat(scopeRule.decls["--cards-hover-prox-quick"]) >
    parseFloat(scopeRule.decls["--cards-hover-prox-group"]),
    "кнопки «Быстрых действий» — самая заметная цель");
});

/* --- 3. Остальные кнопки — мягче -------------------------------------- */

const softRule = allRules.filter(function (rule) {
  return !isReducedMotion(rule) && !isReorder(rule) &&
    rule.selector.indexOf(":where(button:not(:disabled)") !== -1 &&
    /:hover\b/.test(rule.selector) &&
    rule.decls.scale === "var(--cards-hover-prox-button)";
})[0];

test("Остальные кнопки «Карточек» получают мягкий scale через :hover", () => {
  assert.ok(softRule, "нет общего hover-scale для остальных кнопок");
  assert.ok(softRule.selector.indexOf('html[data-layout="cards"]') === 0,
    "мягкая шкала не ограничена «Карточками»: " + softRule.selector);
  assert.ok(softRule.selector.indexOf(":where(") !== -1,
    "общий селектор должен быть в :where() с нулевой специфичностью");
});

test("Общий селектор кнопок не масштабирует владельцев карточек второй раз", () => {
  [".quick-action", ".station-row__main", ".group-card__toggle"].forEach(function (cls) {
    assert.ok(softRule.selector.indexOf(":not(" + cls + ")") !== -1,
      "в :not() общего селектора нет " + cls + " (двойной scale)");
  });
  assert.ok(softRule.selector.indexOf(":not(:disabled)") !== -1,
    "disabled-кнопки не должны реагировать на hover");
});

test("Кнопки без собственного transition получают плавный scale через :where()", () => {
  const fallback = allRules.filter(function (rule) {
    return rule.selector.indexOf(":where(html[data-layout=\"cards\"] button)") !== -1 &&
      typeof rule.decls.transition === "string" &&
      rule.decls.transition.indexOf("scale") !== -1;
  })[0];
  assert.ok(fallback, "нет :where(html[data-layout=\"cards\"] button) с transition: scale");
});

/* --- 4. Плавность и сохранение чужих анимаций ------------------------- */

const ANIMATED_CLASSES = [
  ".quick-action", ".station-row", ".group-card", ".group-station",
  ".record-card", ".search-card", ".btn", ".icon-btn", ".chip--action",
  ".nav-btn", ".nav-item", ".view-tab", ".view-switch__btn",
  ".settings-scope__tab", ".perf-badge", ".btn-play", ".toast__action",
  ".eq-preset", ".eq-preset__remove", ".timemachine-clip", ".timemachine-export",
];

test("Каждый hover-цель/кнопка «Карточек» плавно переходит по scale", () => {
  ANIMATED_CLASSES.forEach(function (cls) {
    const rule = allRules.filter(function (item) {
      return !isReducedMotion(item) && !isReorder(item) &&
        hasClass(item.selector, cls.slice(1)) &&
        typeof item.decls.transition === "string" &&
        /(?:^|[\s,])scale(?:[\s,]|$)/.test(item.decls.transition);
    })[0];
    assert.ok(rule, "нет transition со scale для " + cls);
    assert.ok(rule.decls.transition.indexOf("var(--cards-hover-prox-duration)") !== -1,
      cls + ": переход не использует --cards-hover-prox-duration");
  });
});

test("Дополняя transition, правила сохраняют исходные анимируемые свойства", () => {
  const btn = allRules.filter(function (rule) {
    return !isReducedMotion(rule) && rule.selector.trim() === 'html[data-layout="cards"] .btn';
  })[0];
  assert.ok(btn, "нет scoped-правила html[data-layout=\"cards\"] .btn");
  ["background", "border-color", "transform", "filter"].forEach(function (property) {
    assert.ok(btn.decls.transition.indexOf(property) !== -1,
      "transition .btn потерял " + property + ": " + btn.decls.transition);
  });

  const row = allRules.filter(function (rule) {
    return !isReducedMotion(rule) && rule.selector.trim() === 'html[data-layout="cards"] .station-row';
  })[0];
  assert.ok(row, "нет scoped-правила .station-row");
  ["border-color", "background", "box-shadow"].forEach(function (property) {
    assert.ok(row.decls.transition.indexOf(property) !== -1,
      "transition .station-row потерял " + property + ": " + row.decls.transition);
  });
});

test("Панели-контейнеры не получают hover-scale", () => {
  PANEL_CLASSES.forEach(function (pair) {
    assert.strictEqual(hoverScaleRule(pair[0].slice(1)), undefined,
      pair[0] + " (" + pair[1] + ") не должен масштабироваться при hover");
  });
  assert.strictEqual(scopeRule.decls["--cards-hover-prox-section"], undefined,
    "лишняя переменная --cards-hover-prox-section: панели больше не цель эффекта");

  const panelGuard = allRules.filter(function (rule) {
    return !isReducedMotion(rule) && !isReorder(rule) &&
      rule.selector.indexOf('html[data-layout="cards"]') === 0 &&
      /:hover\b/.test(rule.selector) && scaleOf(rule) === "none" &&
      PANEL_CLASSES.every(function (pair) { return hasClass(rule.selector, pair[0].slice(1)); });
  })[0];
  assert.ok(panelGuard,
    "нет явного scale: none для панелей — каскад panels.css может вернуть масштаб");
});

test("panels.css не возвращает панелям scale и их transition", () => {
  const panelsCss = readCss("panels.css");
  const panelsRules = withDeclarations(parseRules(panelsCss, []));
  const panelScale = panelsRules.filter(function (rule) {
    return typeof rule.decls.scale === "string";
  });
  assert.strictEqual(panelScale.length, 0,
    "в panels.css появился scale: " + panelScale.map(function (r) { return r.selector; }).join(" | "));

  const panelCard = panelsRules.filter(function (rule) {
    return rule.selector.trim() === "html[data-panels] .card";
  })[0];
  assert.ok(panelCard, "нет правила html[data-panels] .card в panels.css");
  ["background", "border-color", "box-shadow"].forEach(function (property) {
    assert.ok(panelCard.decls.transition.indexOf(property) !== -1,
      "panels.css .card потерял transition " + property + ": " + panelCard.decls.transition);
  });
  assert.strictEqual(panelCard.decls.transition.indexOf("scale"), -1,
    "panels.css .card не должен анимировать scale: " + panelCard.decls.transition);
});

test("Hover-scale не трогает focus-visible, outline, cursor и pointer-events", () => {
  allRules.filter(function (rule) {
    return typeof rule.decls.scale === "string" && rule.decls.scale !== "none";
  }).forEach(function (rule) {
    assert.ok(!/:focus/.test(rule.selector), "scale привязан к focus: " + rule.selector);
    ["outline", "cursor", "pointer-events"].forEach(function (property) {
      assert.strictEqual(rule.decls[property], undefined,
        rule.selector + " задаёт " + property + " — меняет кликабельность/focus");
    });
  });
});

/* --- 5. Отключения и защита раскладки --------------------------------- */

const reducedRule = allRules.filter(function (rule) {
  return isReducedMotion(rule) && scaleOf(rule) === "none" &&
    rule.selector.indexOf(".quick-action") !== -1 && rule.selector.indexOf("button") !== -1;
})[0];

test("prefers-reduced-motion отключает scale у всех целей «Карточек»", () => {
  assert.ok(reducedRule, "нет @media (prefers-reduced-motion: reduce) с scale: none");
  [".quick-action", ".station-row", ".group-card", ".group-station",
    ".record-card", ".search-card"].forEach(function (cls) {
    assert.ok(hasClass(reducedRule.selector, cls.slice(1)),
      "reduced-motion не отключает " + cls);
  });
  assert.ok(reducedRule.selector.indexOf("button") !== -1,
    "reduced-motion не отключает обычные кнопки");
});

test("Во время reorder-жеста scale выключен (призрак и цель не плывут)", () => {
  const reorderRule = allRules.filter(function (rule) {
    return isReorder(rule) && scaleOf(rule) === "none";
  })[0];
  assert.ok(reorderRule, "нет правила body.is-reordering с scale: none");
  [".quick-action", ".station-row", ".group-card", ".group-station"].forEach(function (cls) {
    assert.ok(hasClass(reorderRule.selector, cls.slice(1)),
      "reorder-правило не отключает " + cls);
  });
});

test("Списки с overflow-y:auto получили горизонтальный запас под scale", () => {
  const LIST_GUTTERS = {
    ".stations-list": "10px",
    ".groups-list": "6px",
    ".recordings-list": "8px",
    ".search-results": "8px",
  };
  Object.keys(LIST_GUTTERS).forEach(function (cls) {
    const rule = allRules.filter(function (item) {
      return hasClass(item.selector, cls.slice(1)) &&
        typeof item.decls["padding-inline"] === "string" &&
        typeof item.decls["margin-inline"] === "string";
    })[0];
    assert.ok(rule, cls + ": нет padding-inline/margin-inline для hover-scale");
    assert.strictEqual(rule.decls["padding-inline"], LIST_GUTTERS[cls],
      cls + ": неожиданный padding-inline " + rule.decls["padding-inline"]);
    assert.strictEqual(rule.decls["margin-inline"],
      "-" + LIST_GUTTERS[cls],
      cls + ": отрицательное поле должно компенсировать padding");
  });
});

/* Вертикальный запас: первая цель при hover растёт вокруг центра и выходит
   за верхнюю кромку списка. `overflow-y: auto` обрезает содержимое по
   padding box, поэтому рамка и скруглённые углы верхней строки/плитки
   срезались (замер в Chrome 1440×1000: ряд +0,47 px, плитка +1,35 px).
   Лечится отступом сверху, а не отключением прокрутки и не слоем списка. */

const VERTICAL_GUTTER = "6px";

function baseRule(text, selector) {
  return withDeclarations(parseRules(text, [])).filter(function (rule) {
    return rule.selector.trim() === selector;
  })[0];
}

test("Прокручиваемые списки оставляют вертикальный запас под рост hover-цели", () => {
  const LISTS = [
    [".stations-list", "список станций (строки и плитки)"],
    [".groups-list", "прокручиваемый список групп"],
    [".recordings-list", "список записей"],
    [".search-results", "результаты поиска"],
  ];
  LISTS.forEach(function (pair) {
    const rule = allRules.filter(function (item) {
      return !isReducedMotion(item) && !isReorder(item) &&
        item.selector.indexOf('html[data-layout="cards"]') === 0 &&
        hasClass(item.selector, pair[0].slice(1)) &&
        typeof item.decls["padding-block-start"] === "string";
    })[0];
    assert.ok(rule, pair[0] + " (" + pair[1] + "): нет вертикального запаса сверху");
    assert.strictEqual(rule.decls["padding-block-start"], VERTICAL_GUTTER,
      pair[0] + ": неожиданный padding-block-start " + rule.decls["padding-block-start"]);
    assert.strictEqual(rule.decls["padding-top"], undefined,
      pair[0] + ": физическое padding-top вместо логического padding-block-start");
    /* Запас не заменяет прокрутку слоем/трансформом у всего списка. */
    ["scale", "transform", "position", "z-index", "overflow", "overflow-y"].forEach(function (property) {
      assert.strictEqual(rule.decls[property], undefined,
        pair[0] + ": вертикальный запас не должен задавать " + property);
    });
  });

  /* Плитки групп вне прокрутки не клипятся — запас только у .is-scrollable. */
  const groupsRule = allRules.filter(function (item) {
    return item.selector.indexOf('html[data-layout="cards"]') === 0 &&
      hasClass(item.selector, "groups-list") &&
      typeof item.decls["padding-block-start"] === "string";
  })[0];
  assert.ok(groupsRule.selector.indexOf(".is-scrollable") !== -1,
    "запас групп должен быть только у прокручиваемого .groups-list.is-scrollable");
});

test("Вертикальный запас перекрывает рост цели вплоть до 300 px высоты", () => {
  const gutter = parseFloat(VERTICAL_GUTTER);
  [["--cards-hover-prox-station", ".station-row"],
    ["--cards-hover-prox-group", ".group-card"]].forEach(function (pair) {
    const k = parseFloat(scopeRule.decls[pair[0]]);
    /* Переполнение с каждой стороны = H * (k - 1) / 2; требуем, чтобы
       запас покрывал плашку высотой не меньше 300 px. */
    const coveredHeight = (2 * gutter) / (k - 1);
    assert.ok(coveredHeight >= 300,
      pair[1] + ": запас " + gutter + "px покрывает только " +
      coveredHeight.toFixed(0) + "px высоты при k=" + k);
  });
});

test("Вертикальный запас не отменяет прокрутку списков", () => {
  const SCROLL_LISTS = [
    [cardsCss, ".stations-list"],
    [componentsCss, ".groups-list.is-scrollable"],
    [playerCss, ".recordings-list"],
    [componentsCss, ".search-results"],
  ];
  SCROLL_LISTS.forEach(function (pair) {
    const rule = baseRule(pair[0], pair[1]);
    assert.ok(rule, "нет базового правила " + pair[1]);
    assert.strictEqual(rule.decls["overflow-y"], "auto",
      pair[1] + ": прокрутка должна сохраниться (overflow-y: auto)");
  });
});

/* --- 6. Разметка ------------------------------------------------------- */

test("index.html: 4 кнопки .quick-action и 5 секций .card на месте", () => {
  const quick = html.match(/<button[^>]*class="quick-action"[^>]*>/g) || [];
  assert.strictEqual(quick.length, 4, "ожидалось 4 кнопки «Быстрых действий», найдено " + quick.length);
  quick.forEach(function (tag) {
    assert.ok(tag.indexOf('type="button"') !== -1, "кнопка «Быстрых действий» без type=button: " + tag);
  });

  const cards = html.match(/class="card(?: |")/g) || [];
  assert.strictEqual(cards.length, 5, "ожидалось 5 секций .card, найдено " + cards.length);
  assert.ok(html.indexOf('id="groups-list"') !== -1, "нет #groups-list для плиток групп");
  assert.ok(html.indexOf('id="stations-list"') !== -1, "нет #stations-list");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach(function (item) { console.error(item.error); });
  process.exitCode = 1;
}
