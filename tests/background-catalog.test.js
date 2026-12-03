/**
 * tests/background-catalog.test.js — проверки каталога фонов без браузера.
 * Запуск: node tests/background-catalog.test.js
 *
 * Сеть не нужна: тест проверяет только структуру данных и контрасты палитры.
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера --- */
global.window = global;
require(path.join(__dirname, "..", "js", "config", "backgrounds.js"));

const presets = global.MR.backgroundPresets;
const PANEL = "#101a2c"; // тёмная поверхность интерфейса
const ALLOWED_HOST = /^https:\/\/(upload\.wikimedia\.org|images-assets\.nasa\.gov)\//;
const COLOR = /^#[0-9a-f]{6}$/;
const ID = /^[a-z0-9-]+$/;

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

/* --- WCAG 2.x: относительная яркость и контраст --- */
function hexToRgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((value) =>
    value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

function each(fn) {
  presets.forEach((item, index) => {
    try {
      fn(item, index);
    } catch (error) {
      error.message = (item && item.id ? item.id : "#" + index) + ": " + error.message;
      throw error;
    }
  });
}

console.log("\nКаталог");
test("MR.backgroundPresets — массив из 14 фонов", () => {
  assert.ok(Array.isArray(presets), "backgroundPresets должен быть массивом");
  assert.strictEqual(presets.length, 14, "ожидается 14 фонов");
});

test("у каждого фона есть все обязательные поля", () => {
  const fields = ["id", "name", "url", "thumb", "tile", "srcset", "accent", "accent2", "accent3", "ink", "credit"];
  each((item) => {
    fields.forEach((field) => {
      assert.strictEqual(typeof item[field], "string", "поле " + field + " должно быть строкой");
      assert.ok(item[field].trim().length > 0, "поле " + field + " не должно быть пустым");
    });
  });
});

console.log("\nИдентификаторы и названия");
test("id уникальны и соответствуют /^[a-z0-9-]+$/", () => {
  const seen = new Set();
  each((item) => {
    assert.ok(ID.test(item.id), "недопустимый id: " + item.id);
    assert.ok(!seen.has(item.id), "повторяющийся id: " + item.id);
    seen.add(item.id);
  });
});

test("названия непустые, без пробелов по краям и не длиннее 22 символов", () => {
  each((item) => {
    assert.ok(item.name.trim().length > 0, "пустое название");
    assert.strictEqual(item.name, item.name.trim(), "название с пробелами по краям");
    const length = Array.from(item.name).length;
    assert.ok(length <= 22, "название длиннее 22 символов: " + length);
  });
});

console.log("\nСсылки");
test("url, thumb, tile — абсолютные https-ссылки Wikimedia или NASA", () => {
  each((item) => {
    ["url", "thumb", "tile"].forEach((field) => {
      assert.ok(ALLOWED_HOST.test(item[field]), field + " должен вести на Wikimedia/NASA: " + item[field]);
      assert.ok(!/\s/.test(item[field]), field + " содержит пробелы");
      assert.ok(item[field].length > 40, field + " слишком короткий");
    });
    assert.notStrictEqual(item.url, item.thumb, "url и thumb не должны совпадать");
    assert.notStrictEqual(item.url, item.tile, "url и tile не должны совпадать");
  });
});

test("url — 3840 px, thumb — 960 px, tile — 500 px", () => {
  each((item) => {
    assert.ok(/\/3840px-/.test(item.url), "url не 3840 px: " + item.url);
    assert.ok(/\/960px-/.test(item.thumb), "thumb не 960 px: " + item.thumb);
    assert.ok(/\/500px-/.test(item.tile), "tile не 500 px: " + item.tile);
  });
});

test("srcset — 960/1280/1920/3840 с дескрипторами w и без tile", () => {
  const WIDTHS = [960, 1280, 1920, 3840];
  each((item) => {
    const parts = item.srcset.split(",").map((part) => part.trim().split(/\s+/));
    assert.strictEqual(parts.length, WIDTHS.length, "кандидатов: " + parts.length);
    parts.forEach((part, index) => {
      assert.strictEqual(part.length, 2, "кандидат без дескриптора: " + item.srcset);
      assert.ok(ALLOWED_HOST.test(part[0]), "чужой хост в srcset: " + part[0]);
      assert.strictEqual(part[1], WIDTHS[index] + "w", "дескриптор #" + index + ": " + part[1]);
      assert.ok(part[0].indexOf("/" + WIDTHS[index] + "px-") !== -1,
        "ширина #" + index + " не совпадает с адресом: " + part[0]);
    });
    assert.ok(item.srcset.indexOf(item.thumb) !== -1, "srcset не содержит thumb");
    assert.ok(item.srcset.indexOf(item.url) !== -1, "srcset не содержит url");
    assert.strictEqual(item.srcset.indexOf(item.tile), -1, "в srcset не должно быть 500 px");
  });
});

test("все ссылки уникальны", () => {
  const seen = new Set();
  each((item) => {
    ["url", "thumb", "tile"].forEach((field) => {
      assert.ok(!seen.has(item[field]), "повторяющаяся ссылка: " + item[field]);
      seen.add(item[field]);
    });
  });
});

console.log("\nПалитра");
test("все цвета палитры в формате #rrggbb в нижнем регистре", () => {
  each((item) => {
    ["accent", "accent2", "accent3", "ink"].forEach((field) => {
      assert.ok(COLOR.test(item[field]), field + " = " + item[field] + " не соответствует #rrggbb");
    });
  });
});

test("accent читается на фоне #101a2c (контраст >= 3:1)", () => {
  each((item) => {
    const ratio = contrast(item.accent, PANEL);
    assert.ok(ratio >= 3, "accent " + item.accent + " даёт " + ratio.toFixed(2) + ":1");
  });
});

test("ink читается на accent (контраст >= 4.5:1)", () => {
  each((item) => {
    const ratio = contrast(item.accent, item.ink);
    assert.ok(ratio >= 4.5, "ink " + item.ink + " на accent " + item.accent + " даёт " + ratio.toFixed(2) + ":1");
  });
});

test("accent2 и accent3 читаются на фоне #101a2c (контраст >= 2.5:1)", () => {
  each((item) => {
    ["accent2", "accent3"].forEach((field) => {
      const ratio = contrast(item[field], PANEL);
      assert.ok(ratio >= 2.5, field + " " + item[field] + " даёт " + ratio.toFixed(2) + ":1");
    });
  });
});

console.log("\nИсточник");
test("credit заполнен у каждого фона", () => {
  each((item) => {
    assert.ok(item.credit.trim().length > 0, "пустой credit");
  });
});

console.log("\n" + passed + " passed" + (failures.length ? ", " + failures.length + " failed" : ""));

if (failures.length > 0) {
  failures.forEach((failure) => {
    console.error("\n" + failure.name);
    console.error(failure.error.stack);
  });
  process.exitCode = 1;
}
