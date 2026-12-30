/**
 * tests/bg-lighten.test.js — засветление фона в светлой теме (ui.bgLighten).
 * Запуск: node tests/bg-lighten.test.js
 *
 * Проверяется без браузера:
 *  - hydrate/serialize: явное false переживает reload, мусор и старые снимки → true;
 *  - setBgLighten: boolean-валидация, emit `ui` и запись только при изменении;
 *  - MR.wallpaper.apply(): атрибут data-bg-lighten на <html> в обоих
 *    состояниях и без выбранного фона (ранний return), обновление по `ui`;
 *  - CSS-контракт: у «Карточек» светлый скрим только при data-bg-lighten="on",
 *    off-правило «фон как есть»; у «Пульта» в светлой теме светлый скрим
 *    включён всегда (и при on, и при off, включая медиа ≤720), тёмная тема
 *    «Пульта» остаётся на прежнем тёмном скриме (каскад настоящими селекторами).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const harness = require("./_harness");

const env = harness.installGlobals({ html: '<div id="bg-wallpaper"></div>' });
// wallpaper.js создаёт <img> через new Image(): FakeNode даёт dataset/srcset.
global.Image = function () { return new harness.FakeNode("img"); };

harness.loadModules([
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/backgrounds.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/ui/wallpaper.js",
]);

const MR = global.MR;
const store = MR.store;
store.init();
MR.wallpaper.init();

const root = path.join(__dirname, "..");
const html = env.document.documentElement;
const CSS_SOURCE = fs.readFileSync(path.join(root, "css/wallpaper.css"), "utf8");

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

/** Сброс UI к дефолтам (снимок без полей) без фонов и без ожидания записи. */
function resetUi() {
  store.hydrate({});
  harness.flushTimers(400);
}

function lightenAttr() {
  return html.getAttribute("data-bg-lighten");
}

/* ------------------------------------------------------------------------ */
console.log("\nui.bgLighten: состояние и persist");

test("по умолчанию bgLighten = true (старый снимок и мусор — тоже true)", () => {
  resetUi();
  assert.strictEqual(store.state.ui.bgLighten, true, "дефолт не true");

  store.hydrate({ ui: { bgLighten: "мусор" } });
  assert.strictEqual(store.state.ui.bgLighten, true, "строка не → true");
  store.hydrate({ ui: { bgLighten: 0 } });
  assert.strictEqual(store.state.ui.bgLighten, true, "0 не → true");
  store.hydrate({ ui: { bgLighten: null } });
  assert.strictEqual(store.state.ui.bgLighten, true, "null не → true");
  store.hydrate({ ui: { bgLighten: false } });
  assert.strictEqual(store.state.ui.bgLighten, false, "явное false не сохранилось");
});

test("bgLighten:false переживает reload, serialize и exportData", () => {
  resetUi();
  store.setBgLighten(false);
  assert.strictEqual(store.state.ui.bgLighten, false);
  assert.strictEqual(store.serialize().ui.bgLighten, false, "serialize потерял поле");
  assert.strictEqual(store.exportData().ui.bgLighten, false, "exportData потерял поле");

  const saved = store.serialize();
  resetUi();
  assert.strictEqual(store.state.ui.bgLighten, true, "сброс не вернул дефолт");
  MR.wallpaper.apply();
  assert.strictEqual(lightenAttr(), "on", "apply после сброса не вернул on");

  store.hydrate(saved);
  assert.strictEqual(store.state.ui.bgLighten, false, "reload потерял false");
  MR.wallpaper.apply();
  assert.strictEqual(lightenAttr(), "off", "apply не отразил bgLighten:false");
});

test("setBgLighten: boolean-валидация, возврат фактического значения", () => {
  resetUi();
  assert.strictEqual(store.setBgLighten(false), false);
  assert.strictEqual(store.state.ui.bgLighten, false);
  assert.strictEqual(store.setBgLighten(0), false, "0 → false");
  assert.strictEqual(store.setBgLighten(""), false, "пустая строка → false");
  assert.strictEqual(store.setBgLighten(true), true);
  assert.strictEqual(store.state.ui.bgLighten, true);
  assert.strictEqual(store.setBgLighten(1), true, "1 → true");
  assert.strictEqual(store.setBgLighten("вкл"), true, "непустая строка → true");
});

test("setBgLighten: emit ui и save только при реальном изменении", () => {
  resetUi();
  store.setBgLighten(true); // уже true — молчит

  const setSpy = harness.spy(MR.storage, "set");
  let events = 0;
  const off = store.on("ui", function () { events += 1; });

  assert.strictEqual(store.setBgLighten(true), true);
  assert.strictEqual(events, 0, "лишний emit ui без изменения");
  harness.flushTimers(400);
  assert.strictEqual(setSpy.count(), 0, "лишняя запись без изменения");

  assert.strictEqual(store.setBgLighten(false), false);
  assert.strictEqual(events, 1, "нет emit ui при изменении");
  harness.flushTimers(400);
  assert.strictEqual(setSpy.count(), 1, "изменение не записано");
  const raw = JSON.parse(global.localStorage.getItem(MR.config.storageKey));
  assert.strictEqual(raw.ui.bgLighten, false, "в снимке на диске не false");

  assert.strictEqual(store.setBgLighten(false), false);
  harness.flushTimers(400);
  assert.strictEqual(setSpy.count(), 1, "повторная запись без изменения");
  assert.strictEqual(events, 1, "повторный emit без изменения");

  off();
  setSpy.restore();
});

/* ------------------------------------------------------------------------ */
console.log("\nwallpaper.apply(): data-bg-lighten");

test("apply ставит on/off на <html> без выбранного фона (до раннего return)", () => {
  resetUi();
  assert.strictEqual(store.state.ui.wallpaper, "");
  MR.wallpaper.apply();
  assert.strictEqual(lightenAttr(), "on", "нет data-bg-lighten=on без фона");

  assert.strictEqual(store.setBgLighten(false), false);
  // Подписка на ui уже вызвала apply — дополнительный вызов не меняет итог.
  assert.strictEqual(lightenAttr(), "off", "ui-событие не обновило атрибут");
  MR.wallpaper.apply();
  assert.strictEqual(lightenAttr(), "off", "apply не поставил off без фона");
  assert.strictEqual(html.classList.contains("has-wallpaper"), false,
    "без фона остался has-wallpaper");
});

test("apply ставит on/off и при выбранном фоне", () => {
  resetUi();
  const added = store.addBackground({
    name: "Тест засветления",
    url: "https://example.com/bg-lighten.jpg",
    accent: "#112233",
  });
  assert.strictEqual(added.ok, true);
  store.setWallpaper(added.background.id);

  MR.wallpaper.apply();
  assert.strictEqual(lightenAttr(), "on", "on не поставлен с фоном");
  assert.strictEqual(html.classList.contains("has-wallpaper"), true, "фон не применён");

  store.setBgLighten(false);
  assert.strictEqual(lightenAttr(), "off", "off не поставлен с фоном");
  MR.wallpaper.apply();
  assert.strictEqual(lightenAttr(), "off", "повторный apply сбросил off");
});

/* ------------------------------------------------------------------------ */
console.log("\nНастройка в разметке и settings.js");

test("#setting-bg-lighten — строка .switch в секции «Фон»", () => {
  const markup = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(/<label class="settings-row" for="setting-bg-lighten">/.test(markup),
    "нет строки настроек для #setting-bg-lighten");
  assert.ok(/id="setting-bg-lighten"/.test(markup), "нет чекбокса #setting-bg-lighten");
  assert.ok(/Засветление в светлой теме/.test(markup), "нет заголовка настройки");
  assert.ok(/показывать изображение как есть/.test(markup), "нет подсказки настройки");
  assert.ok(/switch switch--inline/.test(markup), "нет тумблера .switch");

  const sectionStart = markup.indexOf('id="settings-wallpaper"');
  const rowIndex = markup.indexOf('for="setting-bg-lighten"');
  const panelStart = markup.indexOf('id="settings-panel-layout"');
  const panelEnd = markup.indexOf('data-settings-scope="general"', panelStart);
  assert.ok(sectionStart !== -1 && rowIndex > sectionStart, "строка не в секции «Фон»");
  assert.ok(panelStart !== -1 && rowIndex > panelStart, "строка не в области «Компоновка»");
  assert.ok(panelEnd === -1 || rowIndex < panelEnd, "строка вне области «Компоновка»");
});

test("settings.js: синхронизация syncControls и change → setBgLighten", () => {
  const source = fs.readFileSync(path.join(root, "js/ui/settings.js"), "utf8");
  assert.ok(source.includes('bgLightenCheckbox = dom.$("#setting-bg-lighten")'),
    "settings.js не находит #setting-bg-lighten");
  assert.ok(/bgLightenCheckbox\.checked = store\.state\.ui\.bgLighten !== false/.test(source),
    "syncControls не синхронизирует тумблер");
  assert.ok(/store\.setBgLighten\(bgLightenCheckbox\.checked\)/.test(source),
    "change-обработчик не пишет через стор");
});

/* ------------------------------------------------------------------------ */
console.log("\nCSS-контракт: каскад светлого скрима");

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function matchBrace(source, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "\"" || ch === "'") {
      quote = ch;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return source.length;
}

/** Разбор CSS в плоский список правил с порядком источника и @media. */
function parseCss(css) {
  const rules = [];
  let order = 0;

  function parseBlock(source, media) {
    let i = 0;
    while (i < source.length) {
      while (i < source.length && /\s/.test(source[i])) i += 1;
      if (i >= source.length) break;

      const open = source.indexOf("{", i);
      if (open === -1) break;
      const close = matchBrace(source, open);
      const prelude = source.slice(i, open).trim();

      if (prelude.charAt(0) === "@") {
        if (/^@media\b/.test(prelude)) {
          parseBlock(source.slice(open + 1, close), prelude);
        }
      } else {
        const body = source.slice(open + 1, close);
        prelude.split(",").forEach(function (selector) {
          rules.push({ selector: selector.trim(), media: media, body: body, order: order });
          order += 1;
        });
      }
      i = close + 1;
    }
  }

  parseBlock(stripComments(css), null);
  return rules;
}

function backgroundValue(body) {
  const match = /(?:^|;)\s*background\s*:\s*([^;]+)/i.exec(body);
  return match ? match[1].replace(/\s+/g, " ").trim() : null;
}

function specificity(selector) {
  const ids = (selector.match(/#[\w-]+/g) || []).length;
  const classes = (selector.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) || []).length;
  const tags = (selector.match(/(^|[\s>+])[a-zA-Z][\w-]*/g) || []).length;
  return [ids, classes, tags];
}

function compareSpecificity(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function mediaMatches(media, width) {
  if (!media) return true;
  const match = /\(max-width:\s*(\d+)px\)/.exec(media);
  return !match || width <= Number(match[1]);
}

function makeLayer(theme, layout, lighten) {
  const rootNode = new harness.FakeNode("html");
  rootNode.setAttribute("data-theme", theme);
  rootNode.setAttribute("data-layout", layout);
  rootNode.setAttribute("data-bg-lighten", lighten);
  const body = new harness.FakeNode("body");
  rootNode.appendChild(body);
  const layerNode = new harness.FakeNode("div");
  layerNode.className = "bg-wallpaper";
  body.appendChild(layerNode);
  return layerNode;
}

/** Победившее значение `background` у .bg-wallpaper::after для сценария. */
function winningBackground(theme, layout, lighten, width) {
  const layerNode = makeLayer(theme, layout, lighten);
  const rules = parseCss(CSS_SOURCE);
  let winner = null;

  rules.forEach(function (rule) {
    if (rule.selector.indexOf(".bg-wallpaper::after") === -1) return;
    if (!mediaMatches(rule.media, width)) return;
    const selector = rule.selector.replace(/::after/g, "");
    if (!harness.matchesSelector(layerNode, selector)) return;
    const value = backgroundValue(rule.body);
    if (value === null) return;

    if (!winner) {
      winner = { value: value, spec: specificity(selector), order: rule.order };
      return;
    }
    const diff = compareSpecificity(specificity(selector), winner.spec);
    // Равная специфичность — побеждает правило ниже по источнику.
    if (diff > 0 || (diff === 0 && rule.order > winner.order)) {
      winner = { value: value, spec: specificity(selector), order: rule.order };
    }
  });
  return winner ? winner.value : "";
}

function isLight(value) {
  return value.indexOf("rgba(238, 243, 249") !== -1;
}

function isDark(value) {
  return value.indexOf("rgba(5, 8, 15") !== -1;
}

test("«Карточки», светлая тема: on — светлый скрим, off — фон как есть", () => {
  const on = winningBackground("light", "cards", "on", 1280);
  assert.ok(isLight(on), "светлая тема с on не светлеет: " + on);
  assert.ok(on.indexOf("0.38") !== -1, "изменился десктопный светлый скрим: " + on);

  const off = winningBackground("light", "cards", "off", 1280);
  assert.strictEqual(off, "none", "off не «фон как есть»: " + off);
});

test("«Карточки», тёмная тема: засветление не участвует, скрим прежний", () => {
  ["on", "off"].forEach(function (lighten) {
    const value = winningBackground("dark", "cards", lighten, 1280);
    assert.ok(isDark(value), "тёмная тема изменилась (" + lighten + "): " + value);
  });
});

test("«Пульт»: в светлой теме светлый скрим всегда, в тёмной — прежний тёмный", () => {
  ["on", "off"].forEach(function (lighten) {
    const value = winningBackground("light", "console", lighten, 1280);
    assert.ok(isLight(value), "«Пульт» не светлеет в светлой теме (" + lighten + "): " + value);
    ["0.38", "0.66", "0.84"].forEach(function (stop) {
      assert.ok(value.indexOf(stop) !== -1,
        "десктопный стоп " + stop + " не применился (" + lighten + "): " + value);
    });
  });

  ["on", "off"].forEach(function (lighten) {
    const value = winningBackground("dark", "console", lighten, 1280);
    assert.ok(isDark(value), "тёмная тема «Пульта» изменилась (" + lighten + "): " + value);
    assert.ok(!isLight(value), "тёмная тема «Пульта» получила белый скрим (" + lighten + "): " + value);
  });
});

test("медиа ≤720: «Карточки» гейтированы, «Пульт» светлый всегда", () => {
  const on = winningBackground("light", "cards", "on", 720);
  assert.ok(isLight(on), "медиа-правило не светлеет: " + on);
  assert.ok(on.indexOf("0.55") !== -1, "медиа-скрим не применился: " + on);

  const off = winningBackground("light", "cards", "off", 720);
  assert.strictEqual(off, "none", "медиа-off не «фон как есть»: " + off);

  ["on", "off"].forEach(function (lighten) {
    const value = winningBackground("light", "console", lighten, 720);
    assert.ok(isLight(value), "«Пульт» на ≤720 не светлеет (" + lighten + "): " + value);
    ["0.55", "0.74", "0.9"].forEach(function (stop) {
      assert.ok(value.indexOf(stop) !== -1,
        "медиа-стоп " + stop + " не применился у «Пульта» (" + lighten + "): " + value);
    });
  });

  const consoleDark = winningBackground("dark", "console", "on", 720);
  assert.ok(isDark(consoleDark) && !isLight(consoleDark),
    "тёмная тема «Пульта» на ≤720 изменилась: " + consoleDark);
});

test("статика CSS: светлые правила скоуплены компоновкой, «Пульт» без lighten-гейта", () => {
  const lightRules = parseCss(CSS_SOURCE).filter(function (rule) {
    return rule.selector.indexOf(".bg-wallpaper::after") !== -1 &&
      rule.selector.indexOf('data-theme="light"') !== -1;
  });

  const cardsRules = lightRules.filter(function (rule) {
    return rule.selector.indexOf('[data-layout="cards"]') !== -1;
  });
  const consoleRules = lightRules.filter(function (rule) {
    return rule.selector.indexOf('[data-layout="console"]') !== -1;
  });

  assert.strictEqual(lightRules.length, 6, "ожидалось 6 светлых правил: " + lightRules.length);
  assert.strictEqual(cardsRules.length, 4, "у «Карточек» не 4 светлых правила: " + cardsRules.length);
  assert.strictEqual(consoleRules.length, 2,
    "у «Пульта» не 2 светлых правила (десктоп + медиа): " + consoleRules.length);

  lightRules.forEach(function (rule) {
    assert.ok(rule.selector.indexOf('[data-layout="cards"]') !== -1 ||
      rule.selector.indexOf('[data-layout="console"]') !== -1,
      "светлое правило без гейта компоновки: " + rule.selector);
  });

  cardsRules.forEach(function (rule) {
    assert.ok(/\[data-bg-lighten="(on|off)"\]/.test(rule.selector),
      "светлое правило «Карточек» без гейта засветления: " + rule.selector);
  });

  consoleRules.forEach(function (rule) {
    assert.ok(rule.selector.indexOf('[data-theme="light"]') !== -1,
      "светлое правило «Пульта» без data-theme: " + rule.selector);
    assert.strictEqual(rule.selector.indexOf("[data-bg-lighten"), -1,
      "у светлого правила «Пульта» появился гейт засветления: " + rule.selector);
  });

  assert.ok(cardsRules.some(function (rule) {
    return /\[data-bg-lighten="off"\]/.test(rule.selector) &&
      backgroundValue(rule.body) === "none";
  }), "нет off-правила «фон как есть»");
});

/* ------------------------------------------------------------------------ */
console.log("");
if (failures.length) {
  console.log("Провалено: " + failures.length + " из " + (passed + failures.length));
  failures.forEach(function (item) {
    console.log("  ✗ " + item.name + " — " + item.error.stack);
  });
  process.exitCode = 1;
} else {
  console.log(passed + " passed");
}
