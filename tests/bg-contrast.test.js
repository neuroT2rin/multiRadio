/**
 * tests/bg-contrast.test.js — читаемость текста в панелях «Карточек» при
 * выключенном засветлении фона (html[data-theme="light"][data-bg-lighten="off"]).
 * Запуск: node tests/bg-contrast.test.js
 *
 * Проверяется без браузера:
 *  - чистая композиция слоя панели (solid/soft/glass) поверх чистого чёрного
 *    и чистого белого — худший фон для светлой темы с bgLighten=off:
 *    обычный текст/ссылки >= 4.5:1, приглушённый текст >= 3:1 (WCAG 2.1);
 *  - светлая тема с bgLighten=on и тёмная тема сохраняют прежние уровни
 *    прозрачности и чернила (регрессия значений panels.css);
 *  - контракт data-bg-tone: значение ставится wallpaper.apply() для пресета
 *    и своего URL, unknown — при отсутствии палитры, атрибут снимается без фона;
 *  - CSS-скоуп: новые правила только под html[data-layout="cards"], только
 *    для bgLighten=off, нет голых .card и правок console.css.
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
const CSS_PANELS = fs.readFileSync(path.join(root, "css/panels.css"), "utf8");
const CSS_CARDS = fs.readFileSync(path.join(root, "css/layouts/cards.css"), "utf8");
const CSS_WALLPAPER = fs.readFileSync(path.join(root, "css/wallpaper.css"), "utf8");
const CSS_CONSOLE = fs.readFileSync(path.join(root, "css/layouts/console.css"), "utf8");
const CSS_CONSOLE_PLAYER = fs.readFileSync(
  path.join(root, "css/layouts/console-player.css"), "utf8");

function cssVar(name) {
  return String(html.style.getPropertyValue(name) || "").trim();
}

/* Акценты «Карточек» считаются из палитры выбранного фона: берём пресет,
   чтобы в тесте были реальные H/S, и читаем inline-переменные модуля. */
const INK_PRESET = MR.backgroundPresets[0];
store.setWallpaper(INK_PRESET.id);
MR.wallpaper.apply();
const CARDS_INK = {
  accent: cssVar("--cards-ink-accent"),
  accent2: cssVar("--cards-ink-accent-2"),
  accent3: cssVar("--cards-ink-accent-3"),
  ink: cssVar("--cards-ink-accent-ink"),
};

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

/* ------------------------------------------------------------------------ */
console.log("\nКомпозиция панели: худший фон (чёрный/белый)");

function parseRgba(value) {
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/.exec(value);
  if (!match) throw new Error("не rgba: " + value);
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a: match[4] === undefined ? 1 : Number(match[4]),
  };
}

function composite(top, bottom) {
  const alpha = top.a;
  return {
    r: top.r * alpha + bottom.r * (1 - alpha),
    g: top.g * alpha + bottom.g * (1 - alpha),
    b: top.b * alpha + bottom.b * (1 - alpha),
  };
}

function contrast(a, b) {
  const first = MR.utils.relativeLuminance(a);
  const second = MR.utils.relativeLuminance(b);
  const light = Math.max(first, second);
  const dark = Math.min(first, second);
  return (light + 0.05) / (dark + 0.05);
}

const BLACK = { r: 0, g: 0, b: 0 };
const WHITE = { r: 255, g: 255, b: 255 };

/* Прежние уровни panels.css (регрессия: on-тема и тёмная не меняются). */
const LEVELS = {
  dark: {
    solid: ["rgba(17, 27, 45, 0.985)", "rgba(10, 17, 30, 0.995)"],
    soft: ["rgba(255, 255, 255, 0.06)", "rgba(0, 0, 0, 0.14)"],
    glass: ["rgba(255, 255, 255, 0.025)", "rgba(0, 0, 0, 0.075)"],
  },
  light: {
    solid: ["rgba(255, 255, 255, 0.96)", "rgba(250, 253, 255, 0.98)"],
    soft: ["rgba(255, 255, 255, 0.38)", "rgba(255, 255, 255, 0.16)"],
    glass: ["rgba(255, 255, 255, 0.2)", "rgba(255, 255, 255, 0.1)"],
  },
};

/* Значения из нового блока cards.css (обязаны совпадать с CSS). */
const OFF_PANEL = {
  base: ["rgba(252, 254, 255, 0.94)", "rgba(240, 246, 253, 0.94)"],
  dark: ["rgba(252, 254, 255, 0.97)", "rgba(240, 246, 253, 0.97)"],
  unknown: ["rgba(252, 254, 255, 0.97)", "rgba(240, 246, 253, 0.97)"],
  light: ["rgba(252, 254, 255, 0.92)", "rgba(240, 246, 253, 0.92)"],
};

const OFF_INK = {
  text: "#101d33",
  muted: "#3f5068",
  dim: "#4d6079",
};

function checkContrast(label, foregroundHex, backgroundRgb, min) {
  const foreground = MR.utils.hexToRgb(foregroundHex);
  const ratio = contrast(foreground, backgroundRgb);
  assert.ok(ratio >= min,
    label + ": " + ratio.toFixed(2) + ":1 < " + min + ":1 (фон " +
    [Math.round(backgroundRgb.r), Math.round(backgroundRgb.g), Math.round(backgroundRgb.b)].join(",") + ")");
}

function hueOf(hex) {
  return MR.utils.rgbToHsl(MR.utils.hexToRgb(hex)).h;
}

function hueDistance(a, b) {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

test("акценты «Карточек»: H сохранён (±2°), контраст >= 4.5:1 на худшей подложке", () => {
  const worst = composite(parseRgba("rgba(240, 246, 253, 0.92)"), BLACK);
  [["accent", INK_PRESET.accent], ["accent2", INK_PRESET.accent2],
    ["accent3", INK_PRESET.accent3]].forEach(function (pair) {
    const key = pair[0];
    const source = pair[1];
    const value = CARDS_INK[key];
    assert.ok(/^#[0-9a-f]{6}$/i.test(value), "нет --cards-ink-" + key + ": " + value);
    assert.ok(hueDistance(hueOf(value), hueOf(source)) <= 2,
      key + ": оттенок " + hueOf(value).toFixed(2) + "° != " + hueOf(source).toFixed(2) + "°");
    const ratio = contrast(MR.utils.hexToRgb(value), worst);
    assert.ok(ratio >= 4.5, key + ": контраст " + ratio.toFixed(2) + ":1 < 4.5:1");
  });
});

Object.keys(OFF_PANEL).forEach(function (tone) {
  test("light + off, тон " + tone + ": solid/soft/glass проходят пороги на чёрном и белом", () => {
    ["solid", "soft", "glass"].forEach(function (level) {
      OFF_PANEL[tone].forEach(function (stop, index) {
        [BLACK, WHITE].forEach(function (worst) {
          const backdrop = composite(parseRgba(stop), worst);
          const where = tone + "/" + level + "/stop" + index +
            (worst === BLACK ? " на чёрном" : " на белом");
          checkContrast("текст " + where, OFF_INK.text, backdrop, 4.5);
          checkContrast("ссылка " + where, CARDS_INK.accent, backdrop, 4.5);
          checkContrast("accent-2 " + where, CARDS_INK.accent2, backdrop, 4.5);
          checkContrast("accent-3 " + where, CARDS_INK.accent3, backdrop, 4.5);
          checkContrast("muted " + where, OFF_INK.muted, backdrop, 3);
          checkContrast("dim " + where, OFF_INK.dim, backdrop, 3);
        });
      });
    });
  });
});

test("light + off: чернила на акцентной плашке читаются (accent-ink)", () => {
  const ink = MR.utils.hexToRgb(CARDS_INK.ink);
  [CARDS_INK.accent, CARDS_INK.accent2, CARDS_INK.accent3].forEach(function (hex) {
    const ratio = contrast(ink, MR.utils.hexToRgb(hex));
    assert.ok(ratio >= 4.5, "accent-ink на " + hex + ": " + ratio.toFixed(2) + ":1");
  });
});

test("light + on и тёмная тема: прежние уровни panels.css не переписаны", () => {
  ["dark", "light"].forEach(function (theme) {
    Object.keys(LEVELS[theme]).forEach(function (level) {
      LEVELS[theme][level].forEach(function (stop) {
        assert.ok(CSS_PANELS.indexOf(stop) !== -1,
          "panels.css потерял прежний уровень " + theme + "/" + level + ": " + stop);
      });
    });
  });
  assert.ok(CSS_PANELS.indexOf("--lvl-soft-panel-a: rgba(255, 255, 255, 0.38)") !== -1,
    "light soft больше не 0.38");
  assert.ok(CSS_PANELS.indexOf("--lvl-glass-panel-a: rgba(255, 255, 255, 0.2)") !== -1,
    "light glass больше не 0.2");
});

/* ------------------------------------------------------------------------ */
console.log("\nwallpaper.apply(): контракт data-bg-tone");

function resetUi() {
  store.hydrate({});
  harness.flushTimers(400);
}

function toneAttr() {
  return html.getAttribute("data-bg-tone");
}

test("без фона data-bg-tone снимается", () => {
  resetUi();
  assert.strictEqual(store.state.ui.wallpaper, "");
  MR.wallpaper.apply();
  assert.strictEqual(toneAttr(), null, "без фона остался data-bg-tone: " + toneAttr());
  ["--cards-ink-accent", "--cards-ink-accent-2", "--cards-ink-accent-3",
    "--cards-ink-accent-ink"].forEach(function (name) {
    assert.strictEqual(cssVar(name), "", "без фона остался " + name);
  });
});

test("пресет: apply ставит dark|light|unknown", () => {
  resetUi();
  const presets = Array.isArray(MR.backgroundPresets) ? MR.backgroundPresets : [];
  assert.ok(presets.length > 0, "нет каталога фонов");
  store.setWallpaper(presets[0].id);
  MR.wallpaper.apply();
  assert.ok(["dark", "light", "unknown"].indexOf(toneAttr()) !== -1,
    "некорректный data-bg-tone у пресета: " + toneAttr());
});

test("свой URL с палитрой: apply ставит dark|light|unknown", () => {
  resetUi();
  const added = store.addBackground({
    name: "Свой тон",
    url: "https://example.com/bg-tone.jpg",
    accent: "#65d1ec",
  });
  assert.strictEqual(added.ok, true);
  store.setWallpaper(added.background.id);
  MR.wallpaper.apply();
  assert.ok(["dark", "light", "unknown"].indexOf(toneAttr()) !== -1,
    "некорректный data-bg-tone у своего URL: " + toneAttr());
});

test("свой URL без палитры: безопасный unknown до разбора картинки", () => {
  resetUi();
  const added = store.addBackground({
    name: "Без палитры",
    url: "https://example.com/no-palette.jpg",
  });
  assert.strictEqual(added.ok, true);
  store.setWallpaper(added.background.id);
  MR.wallpaper.apply();
  assert.strictEqual(toneAttr(), "unknown", "ожидался unknown: " + toneAttr());
});

test("unknown/CORS: контрастные акценты считаются от дефолтных акцентов темы", () => {
  resetUi();
  const added = store.addBackground({
    name: "Без палитры",
    url: "https://example.com/fallback-ink.jpg",
  });
  store.setWallpaper(added.background.id);
  MR.wallpaper.apply();

  const worst = composite(parseRgba("rgba(240, 246, 253, 0.92)"), BLACK);
  [["--cards-ink-accent", "#0b78a8"], ["--cards-ink-accent-2", "#6d4fd8"],
    ["--cards-ink-accent-3", "#0e93a6"]].forEach(function (pair) {
    const value = cssVar(pair[0]);
    assert.ok(/^#[0-9a-f]{6}$/i.test(value), "нет " + pair[0] + ": " + value);
    assert.ok(hueDistance(hueOf(value), hueOf(pair[1])) <= 2,
      pair[0] + ": оттенок " + hueOf(value).toFixed(2) + "° != " + hueOf(pair[1]).toFixed(2) + "°");
    const ratio = contrast(MR.utils.hexToRgb(value), worst);
    assert.ok(ratio >= 4.5, pair[0] + ": контраст " + ratio.toFixed(2) + ":1 < 4.5:1");
  });
});

test("смена фона обновляет тон, удаление фона снимает атрибут", () => {
  resetUi();
  const added = store.addBackground({
    name: "Смена",
    url: "https://example.com/switch-tone.jpg",
    accent: "#112233",
  });
  store.setWallpaper(added.background.id);
  MR.wallpaper.apply();
  const first = toneAttr();
  assert.ok(first === "dark" || first === "light", "тон не поставлен: " + first);

  store.setWallpaper("");
  MR.wallpaper.apply();
  assert.strictEqual(toneAttr(), null, "атрибут не снят после удаления фона");
  assert.strictEqual(cssVar("--cards-ink-accent"), "", "акценты «Карточек» не сняты");
});

/* ------------------------------------------------------------------------ */
console.log("\nCSS-скоуп: только «Карточки» и только off");

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function parseRules(css) {
  const source = stripComments(css);
  const rules = [];
  let prelude = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "{") {
      let depth = 1;
      let j = i + 1;
      while (j < source.length && depth > 0) {
        if (source[j] === "{") depth += 1;
        else if (source[j] === "}") depth -= 1;
        j += 1;
      }
      const selector = prelude.trim();
      if (selector && selector.charAt(0) !== "@") {
        rules.push({ selector: selector, body: source.slice(i + 1, j - 1) });
      }
      prelude = "";
      i = j;
      continue;
    }
    if (ch === "}") { prelude = ""; i += 1; continue; }
    if (ch === ";") { prelude = ""; i += 1; continue; }
    prelude += ch;
    i += 1;
  }
  return rules;
}

const cardsRules = parseRules(CSS_CARDS);
const contrastRules = cardsRules.filter(function (rule) {
  return rule.selector.indexOf("[data-bg-tone") !== -1;
});

test("новые правила существуют и все заскоплены html[data-layout=\"cards\"]", () => {
  assert.ok(contrastRules.length >= 3, "правил контраста меньше трёх: " + contrastRules.length);
  contrastRules.forEach(function (rule) {
    rule.selector.split(",").forEach(function (part) {
      const selector = part.trim();
      assert.ok(selector.indexOf('html[data-layout="cards"]') === 0,
        "правило без скоупа «Карточек»: " + selector);
      assert.ok(selector.indexOf('[data-theme="light"]') !== -1,
        "правило без светлой темы: " + selector);
      assert.ok(selector.indexOf('[data-bg-lighten="off"]') !== -1,
        "правило без off-гейта: " + selector);
      assert.ok(selector.indexOf("console") === -1,
        "правило задевает «Пульт»: " + selector);
      assert.notStrictEqual(selector, ".card", "голый .card в новом правиле");
      assert.ok(/\.card$/.test(selector), "правило не про .card: " + selector);
    });
  });
});

test("значения блока совпадают с тестом (альфы 0.92/0.94/0.97)", () => {
  const body = contrastRules.map(function (rule) { return rule.body; }).join("\n");
  ["rgba(252, 254, 255, 0.94)", "rgba(240, 246, 253, 0.94)",
    "rgba(252, 254, 255, 0.97)", "rgba(240, 246, 253, 0.97)",
    "rgba(252, 254, 255, 0.92)", "rgba(240, 246, 253, 0.92)"]
    .forEach(function (value) {
      assert.ok(body.indexOf(value) !== -1, "в CSS нет " + value);
    });
  ["--text: #101d33", "--text-muted: #3f5068", "--text-dim: #4d6079",
    "--accent: var(--cards-panel-accent)",
    "--accent-2: var(--cards-panel-accent-2)",
    "--accent-3: var(--cards-panel-accent-3)",
    "--accent-ink: var(--cards-panel-accent-ink)"]
    .forEach(function (value) {
      assert.ok(body.indexOf(value) !== -1, "в CSS нет " + value);
    });
});

test("CSS использует --cards-ink-* с fallback на обычные --accent*", () => {
  const bridge = cardsRules.filter(function (rule) {
    return rule.selector.trim() === 'html[data-layout="cards"]' &&
      rule.body.indexOf("--cards-panel-accent") !== -1;
  });
  assert.strictEqual(bridge.length, 1, "нет моста html[data-layout=\"cards\"]");
  [
    "--cards-panel-accent: var(--cards-ink-accent, var(--accent))",
    "--cards-panel-accent-2: var(--cards-ink-accent-2, var(--accent-2))",
    "--cards-panel-accent-3: var(--cards-ink-accent-3, var(--accent-3))",
    "--cards-panel-accent-ink: var(--cards-ink-accent-ink, var(--accent-ink))",
  ].forEach(function (value) {
    assert.ok(bridge[0].body.indexOf(value) !== -1, "в мосте нет " + value);
  });

  const body = contrastRules.map(function (rule) { return rule.body; }).join("\n");
  ["#0b5f86", "#4b3a9e", "#0a6b78"].forEach(function (color) {
    assert.strictEqual(body.toLowerCase().indexOf(color), -1,
      "жёсткий акцент " + color + " остался в правилах light+off");
  });
});

test("светлая+on и тёмная тема новыми правилами не матчатся", () => {
  const onRules = cardsRules.filter(function (rule) {
    return rule.selector.indexOf("[data-bg-tone") !== -1 &&
      rule.selector.indexOf('[data-bg-lighten="on"]') !== -1;
  });
  assert.strictEqual(onRules.length, 0, "есть правило для bgLighten=on");
  const darkRules = cardsRules.filter(function (rule) {
    return rule.selector.indexOf("[data-bg-tone") !== -1 &&
      rule.selector.indexOf('[data-theme="dark"]') !== -1;
  });
  assert.strictEqual(darkRules.length, 0, "есть правило для тёмной темы");
});

test("console.css / console-player.css не содержат data-bg-tone", () => {
  assert.strictEqual(CSS_CONSOLE.indexOf("data-bg-tone"), -1,
    "console.css изменён под контраст «Карточек»");
  assert.strictEqual(CSS_CONSOLE_PLAYER.indexOf("data-bg-tone"), -1,
    "console-player.css изменён под контраст «Карточек»");
});

test("wallpaper.css не задаёт панельную подложку (остаётся в cards.css)", () => {
  assert.strictEqual(CSS_WALLPAPER.indexOf("--panel-bg-a"), -1,
    "panel-bg-a появился в wallpaper.css");
  assert.strictEqual(CSS_WALLPAPER.indexOf("data-bg-tone"), -1,
    "правила data-bg-tone появились в wallpaper.css");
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
