/**
 * tests/favicon.test.js — контракт favicon (№11).
 * Запуск: node tests/favicon.test.js
 *
 * Проверяется статика без браузера:
 *  1. index.html подключает SVG-favicon относительной ссылкой:
 *     `<link rel="icon" type="image/svg+xml" href="favicon.svg">` —
 *     относительный путь работает и при `file://` (двойной клик по
 *     index.html), и при отдаче с любого статического сервера из любого
 *     подкаталога (нет ведущего `/`).
 *  2. Прежний эмодзи-data-URL (📻) больше не подключается.
 *  3. Файл `favicon.svg` существует в корне проекта, это валидный SVG
 *     (начинается с `<svg` или `<?xml`), закрывается `</svg>`.
 *  4. Иконка держит палитру проекта: тёмный фон «Пульта» и тёплый акцент.
 *  5. Это ресурс приложения, а не фон: единственный файл-изображение в
 *     корне, правило «фоны — только URL» (§2) не нарушается.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const htmlPath = path.join(root, "index.html");
const svgPath = path.join(root, "favicon.svg");

const html = fs.readFileSync(htmlPath, "utf8");
const svg = fs.readFileSync(svgPath, "utf8");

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

console.log("\nfavicon (№11)");

test("index.html подключает SVG-favicon с type и относительным путём", () => {
  const linkRe = /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="favicon\.svg"(?:\s*\/)?>/;
  assert.ok(linkRe.test(html),
    'нет <link rel="icon" type="image/svg+xml" href="favicon.svg"> в <head>');
});

test("favicon подключён в <head> до таблиц стилей", () => {
  const linkIndex = html.indexOf('href="favicon.svg"');
  const headIndex = html.indexOf("<head>");
  const headEnd = html.indexOf("</head>");
  const firstCss = html.indexOf('rel="stylesheet"');
  assert.ok(linkIndex !== -1, "нет ссылки favicon.svg");
  assert.ok(linkIndex > headIndex && linkIndex < headEnd,
    "favicon должен быть внутри <head>");
  assert.ok(firstCss === -1 || linkIndex < firstCss,
    "favicon должен идти до подключения css (как обычный favicon)");
});

test("путь favicon относительный — file:// и любой подкаталог сервера", () => {
  const href = html.match(/href="(favicon\.svg)"/);
  assert.ok(href, "нет href с favicon.svg");
  assert.ok(!href[1].startsWith("/"),
    "путь не должен быть абсолютным от корня сервера (ломает file:// и подкаталоги)");
  assert.ok(!/^[a-z]+:/i.test(href[1]),
    "путь не должен быть протокольным URL");
});

test("эмодзи-favicon (data:URL с 📻) больше не используется", () => {
  assert.ok(!html.includes("data:image/svg+xml,%3Csvg"),
    "в index.html остался прежний data:URL с эмодзи-фавиконом");
});

test("файл favicon.svg существует в корне проекта", () => {
  assert.ok(fs.existsSync(svgPath) && fs.statSync(svgPath).isFile(),
    "favicon.svg не найден в корне проекта");
});

test("favicon.svg — валидный SVG (начало <svg или <?xml, конец </svg>)", () => {
  const trimmed = svg.replace(/^\uFEFF/, "").trim();
  assert.ok(/^<(\?xml|svg)/.test(trimmed),
    "файл должен начинаться с <svg или <?xml");
  assert.ok(trimmed.endsWith("</svg>"), "файл должен заканчиваться </svg>");
  assert.ok(trimmed.includes('xmlns="http://www.w3.org/2000/svg"'),
    "у корневого <svg> нет xmlns — браузеры не отрисуют файл");
  assert.ok(trimmed.includes('viewBox="0 0 64 64"'),
    "у SVG нет квадратного viewBox (иконка растянется)");
});

test("иконка в палитре проекта: фон «Пульта» и тёплый акцент", () => {
  assert.ok(svg.includes("#0e1013"),
    "нет тёмного фона «Пульта» (#0e1013)");
  assert.ok(svg.includes("#d2a05e"),
    "нет тёплого акцента «Пульта» (#d2a05e)");
});

test("favicon — ресурс приложения, а не фон (правило «фоны — только URL»)", () => {
  /* В корне проекта не должно появляться файлов-изображений кроме favicon:
     один маленький значок вкладки — допустимый ресурс приложения. */
  const imageFiles = fs.readdirSync(root)
    .filter((name) => /\.(png|jpe?g|gif|webp|ico)$/i.test(name));
  assert.deepStrictEqual(imageFiles, [],
    "в корне не должно быть растровых файлов-изображений: " + imageFiles.join(", "));
  /* SVG со встроенными цветами (не внешние картинки) — это значок. */
  assert.ok(!/<image\b/.test(svg), "favicon не должен встраивать растровые <image>");
  assert.ok(svg.length < 8192, "favicon должен быть маленьким (<8 КБ)");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
