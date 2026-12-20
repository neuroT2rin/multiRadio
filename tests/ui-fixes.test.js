/**
 * tests/ui-fixes.test.js — CSS-контракт UX-фиксов B1–B5.
 * Запуск: node tests/ui-fixes.test.js
 *
 * Проверяется текст CSS без браузера:
 *  B1. `.health-progress` (css/layout.css) закреплён fixed внизу экрана
 *      (position/bottom/left/right), z-index выше контента и ниже модалок,
 *      pointer-events: none, скрытие через visibility/transform (не height),
 *      а не через сдвиг layout; безопасный отступ снизу (safe-area).
 *  B2. Счётчик станций `#stations-count` (`.toolbar__count`, css/player.css)
 *      занимает стабильную ячейку: min-width + высота строки, текст не меняет
 *      геометрию тулбара (кнопки и чипы не двигаются).
 *  B3. Активная кнопка периода статистики
 *      `.stats-summary__period[aria-pressed="true"]` (css/components.css)
 *      имеет фон var(--accent) и цвет var(--accent-ink) — читаемо в обеих
 *      темах (раньше фон не был задан и текст выглядел чёрным/белым).
 *  B4. Подвал не перекрывается полосой проверки: `body.is-checking
 *      .app-footer` получает нижний отступ с запасом на высоту полосы
 *      (+ safe-area), класс ставит `ui/header.js` по `health:progress`;
 *      версия приложения видна в `.footer-meta` (`#footer-version`), HTML
 *      содержит слот, а header.js подписывает его из `MR.config.version`.
 *  B5. Бейдж радиокнопки 1–9 `.station-row__hotkey` (css/player.css) —
 *      фиксированная ячейка строки: слот рисуется всегда (stations.js
 *      создаёт его и без цифры), min-width/width заданы, появление цифры
 *      не меняет ширину слота; светлая пара рамки есть.
 *
 * Часть проверок B4/B5 идёт с DOM-заглушками (как в ui-drawer-inert):
 * header.js ставит/снимает `is-checking` на body и пишет версию;
 * stations.js::createRow создаёт слот бейджа у любой станции.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const layoutPath = path.join(__dirname, "..", "css", "layout.css");
const playerPath = path.join(__dirname, "..", "css", "player.css");
const componentsPath = path.join(__dirname, "..", "css", "components.css");
const htmlPath = path.join(__dirname, "..", "index.html");

const layoutCss = fs.readFileSync(layoutPath, "utf8");
const playerCss = fs.readFileSync(playerPath, "utf8");
const componentsCss = fs.readFileSync(componentsPath, "utf8");
const html = fs.readFileSync(htmlPath, "utf8");

/* --- Разбор CSS-текста (как в ui-drawer-css.test.js) --- */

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

function extractBlock(text, selector, from) {
  const start = text.indexOf(selector + " {", from || 0);
  if (start === -1) return null;
  return extractBlockAt(text, start);
}

/* Базовое правило вида "\n.selector {" — с новой строки, без префиксов
   (media/тема/состояние). Так ".health-progress" не путается с
   "body.is-viz-mode .app-header .health-progress". */
function extractBaseBlock(text, selector) {
  const probe = "\n" + selector + " {";
  const start = text.indexOf(probe);
  if (start === -1) return null;
  return extractBlockAt(text, start + 1);
}

function declarations(body) {
  return body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function findLine(lines, probe) {
  return lines.find((line) => line.includes(probe));
}

function numValue(line, prop) {
  return Number(line.replace(prop + ":", "").replace("px", "").replace(";", "").trim());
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

console.log("\nUI fixes (B1–B5)");

/* --- B1: fixed-полоса прогресса проверки --- */

test("B1: .health-progress закреплена fixed внизу экрана", () => {
  const block = extractBaseBlock(layoutCss, ".health-progress");
  assert.notStrictEqual(block, null, "нет базового правила .health-progress");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "position: fixed"), "нет position: fixed");
  assert.ok(findLine(lines, "bottom: 0"), "нет bottom: 0");
  assert.ok(findLine(lines, "left: 0"), "нет left: 0");
  assert.ok(findLine(lines, "right: 0"), "нет right: 0");
});

test("B1: z-index полосы выше контента, но ниже модалок и тостов", () => {
  const block = extractBaseBlock(layoutCss, ".health-progress");
  const lines = declarations(block.body);
  const z = findLine(lines, "z-index:");
  assert.ok(z, "нет z-index у полосы");
  const value = numValue(z, "z-index");
  assert.ok(value > 100, "z-index должен быть выше шапки (100)");
  assert.ok(value < 500, "z-index должен быть ниже модалок (500)");
});

test("B1: полоса не перехватывает клики (pointer-events: none)", () => {
  const block = extractBaseBlock(layoutCss, ".health-progress");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "pointer-events: none"), "нет pointer-events: none");
  /* Ни у полосы, ни у её частей не должно быть pointer-events: auto. */
  const active = extractBaseBlock(layoutCss, ".health-progress.is-active");
  const activeLines = declarations(active.body);
  assert.ok(!findLine(activeLines, "pointer-events: auto"),
    "активная полоса не должна включать перехват кликов");
});

test("B1: появление/скрытие не анимирует height (нет сдвига layout)", () => {
  const base = extractBaseBlock(layoutCss, ".health-progress");
  const active = extractBaseBlock(layoutCss, ".health-progress.is-active");
  const baseLines = declarations(base.body);
  const activeLines = declarations(active.body);
  assert.ok(!findLine(baseLines, "height: 0"), "высота больше не зануляется");
  /* Скрытие — через visibility/transform, а не через высоту. */
  assert.ok(findLine(baseLines, "visibility: hidden"), "нет visibility: hidden");
  assert.ok(findLine(baseLines, "transform: translateY(100%)"),
    "нет ухода полосы вниз (transform)");
  assert.ok(findLine(activeLines, "visibility: visible"), "нет visibility: visible");
  assert.ok(findLine(activeLines, "transform: translateY(0)"), "нет возврата transform");
  /* Прежняя анимация высоты удалена из transition базового правила. */
  const transition = findLine(baseLines, "transition:");
  assert.ok(transition && !transition.includes("height"),
    "transition не должен анимировать height: " + transition);
});

test("B1: безопасный отступ снизу (safe-area-inset-bottom)", () => {
  const block = extractBaseBlock(layoutCss, ".health-progress");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "env(safe-area-inset-bottom"),
    "нет env(safe-area-inset-bottom) у полосы");
});

test("B1: разметка — полоса вне шапки, с ролью status", () => {
  /* Полоса перенесена из <header> в конец body: шапка не растёт от неё. */
  const headerStart = html.indexOf("<header");
  const headerEnd = html.indexOf("</header>");
  const bar = html.indexOf('id="health-progress"');
  assert.ok(headerStart !== -1 && headerEnd !== -1 && bar !== -1, "нет разметки полосы");
  assert.ok(bar < headerStart || bar > headerEnd,
    "полоса всё ещё внутри <header> — перенесите её из шапки");
  const barTag = html.slice(bar - 200, bar + 200);
  assert.ok(barTag.includes('role="status"'), "нет role=status");
  assert.ok(barTag.includes("aria-live"), "нет aria-live");
});

test("B1: режим визуализации и perf-режим по-прежнему скрывают полосу", () => {
  assert.ok(layoutCss.includes("body.is-viz-mode .health-progress"),
    "нет скрытия полосы в режиме визуализации");
  const perf = fs.readFileSync(
    path.join(__dirname, "..", "css", "performance.css"), "utf8");
  assert.ok(perf.includes("body.is-perf-mode .health-progress"),
    "нет скрытия полосы в производительном режиме");
});

/* --- B2: стабильная геометрия тулбара --- */

test("B2: счётчик станций — стабильная ячейка (min-width + высота)", () => {
  const block = extractBaseBlock(playerCss, ".toolbar__count");
  assert.notStrictEqual(block, null, "нет правила .toolbar__count");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "min-width:"), "нет min-width у счётчика");
  const min = findLine(lines, "min-width:");
  const value = numValue(min, "min-width");
  assert.ok(value >= 90, "min-width слишком мал для «N из M станций»: " + min);
  assert.ok(findLine(lines, "height:"), "нет фиксации высоты счётчика");
  assert.ok(findLine(lines, "line-height:"), "нет фиксации line-height");
  /* Текст выравнивается вправо: рост числа не двигает левые кнопки. */
  assert.ok(findLine(lines, "text-align: right"), "нет text-align: right");
});

test("B2: у списка станций есть запас под fixed-полосу прогресса", () => {
  const list = extractBaseBlock(playerCss, ".stations-list");
  const grid = extractBaseBlock(playerCss, ".stations-list--grid");
  [list, grid].forEach((block, i) => {
    assert.notStrictEqual(block, null, "не найден блок списка №" + i);
    const lines = declarations(block.body);
    assert.ok(findLine(lines, "padding-bottom:"), "нет padding-bottom у списка");
  });
});

test("B2: счётчики архива не наследуют чужой min-width", () => {
  const rec = extractBlock(playerCss, ".recordings-toolbar .toolbar__count");
  assert.notStrictEqual(rec, null, "нет правила счётчика архива");
  const lines = declarations(rec.body);
  assert.ok(findLine(lines, "min-width: 0"),
    "счётчик архива должен быть без фиксированной ячейки (свой формат текста)");
});

/* --- B3: активная кнопка периода статистики --- */

test("B3: активная кнопка периода имеет фон и контрастный текст", () => {
  const selector = '.stats-summary__switch .stats-summary__period[aria-pressed="true"]';
  const start = componentsCss.indexOf(selector);
  assert.ok(start !== -1, "нет правила активной кнопки периода");
  const block = extractBlockAt(componentsCss, start);
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "background: var(--accent)"),
    "нет background: var(--accent) — кнопка выглядит чёрной/белой без фона");
  assert.ok(findLine(lines, "color: var(--accent-ink"),
    "нет color: var(--accent-ink) — текст должен быть контрастным фону");
  assert.ok(findLine(lines, "border-color: var(--accent)"), "нет border-color: var(--accent)");
});

test("B3: hover активной кнопки не сбрасывает фон", () => {
  const selector = '.stats-summary__switch .stats-summary__period[aria-pressed="true"]:hover';
  const start = componentsCss.indexOf(selector);
  assert.ok(start !== -1, "нет hover-правила активной кнопки периода");
  const block = extractBlockAt(componentsCss, start);
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "background: var(--accent)"),
    "hover сбрасывает фон активной кнопки");
});

/* --- B4: подвал под полосой проверки + версия в футере --- */

test("B4: класс body.is-checking даёт футеру запас под fixed-полосу", () => {
  const start = layoutCss.indexOf("body.is-checking .app-footer");
  assert.ok(start !== -1, "нет правила body.is-checking .app-footer");
  const block = extractBlockAt(layoutCss, start);
  const lines = declarations(block.body);
  const pad = findLine(lines, "padding-bottom:");
  assert.ok(pad, "нет padding-bottom у футера при проверке");
  /* Отступ обязан учитывать safe-area и высоту полосы (36px + запас). */
  assert.ok(pad.includes("calc("), "отступ должен быть calc(): " + pad);
  assert.ok(pad.includes("env(safe-area-inset-bottom"),
    "нет env(safe-area-inset-bottom) в отступе футера");
  /* Запас = последнее «+ Npx» в calc (после базового отступа и safe-area). */
  const extras = (pad.match(/\+\s*(\d+)px/g) || [])
    .map((chunk) => Number(chunk.replace(/\+|px/g, "").trim()));
  assert.ok(extras.some((value) => value >= 40),
    "запас меньше высоты полосы 36px: " + pad);
});

test("B4: без полосы (класса нет) у футера прежний отступ", () => {
  /* Базовое правило .app-footer не должно содержать класс-модификатор
     отступа — запас появляется только с body.is-checking. */
  const base = extractBaseBlock(layoutCss, ".app-footer");
  assert.notStrictEqual(base, null, "нет базового правила .app-footer");
  const lines = declarations(base.body);
  lines.forEach((line) => {
    if (line.startsWith("padding-bottom:")) {
      assert.ok(!line.includes("+ 46px"),
        "базовый отступ не должен содержать запас полосы: " + line);
    }
  });
});

test("B4: мобильный отступ тоже учтён (media ≤720px)", () => {
  const mediaStart = layoutCss.indexOf("@media (max-width: 720px)");
  assert.ok(mediaStart !== -1, "нет media-блока 720px");
  const next = layoutCss.indexOf("@media (max-width: 520px)", mediaStart);
  const scope = layoutCss.slice(mediaStart, next === -1 ? undefined : next);
  const idx = scope.indexOf("body.is-checking .app-footer");
  assert.ok(idx !== -1, "нет мобильного правила body.is-checking .app-footer");
  const block = extractBlockAt(scope, idx);
  const lines = declarations(block.body);
  const pad = findLine(lines, "padding-bottom:");
  assert.ok(pad && pad.includes("calc(") && pad.includes("env(safe-area-inset-bottom"),
    "мобильный отступ должен быть calc() с safe-area: " + pad);
});

test("B4: в футере есть слот версии #footer-version рядом с контентом", () => {
  const meta = html.indexOf('class="footer-meta"');
  assert.ok(meta !== -1, "нет .footer-meta в разметке");
  const version = html.indexOf('id="footer-version"');
  assert.ok(version !== -1, "нет #footer-version в разметке");
  /* Слот живёт внутри .footer-meta (рядом с подписью и ссылкой GitHub),
     до закрывающего </div> секции. */
  const metaEnd = html.indexOf("</div>", meta);
  assert.ok(version > meta && version < metaEnd,
    "#footer-version должен быть внутри .footer-meta");
  const tag = html.slice(version - 120, version + 160);
  assert.ok(tag.includes('class="footer-version"'),
    "у #footer-version нет класса footer-version");
});

test("B4: класс is-checking ставится и снимается по health:progress", () => {
  const header = fs.readFileSync(path.join(__dirname, "..", "js", "ui", "header.js"), "utf8");
  /* Механика: renderProgress ставит класс при running=true и снимает
     при скрытии полосы (после финиша). */
  assert.ok(header.includes('store.on("health:progress", renderProgress)'),
    "renderProgress не подписан на health:progress");
  assert.ok(header.includes('"is-checking"'),
    "header.js не переключает класс is-checking");
  assert.ok(/classList\.toggle\(\s*"is-checking"/.test(header),
    "класс должен переключаться через classList.toggle");
  /* Класс снимается вместе со скрытием полосы (тот же таймаут). */
  assert.ok(/setBodyChecking\(false\)/.test(header),
    "класс не снимается при скрытии полосы");
  assert.ok(/setBodyChecking\(true\)/.test(header),
    "класс не ставится при старте прогона");
});

test("B4: версия в футере подписывается из MR.config.version", () => {
  const header = fs.readFileSync(path.join(__dirname, "..", "js", "ui", "header.js"), "utf8");
  assert.ok(header.includes("#footer-version"),
    "header.js не знает про #footer-version");
  assert.ok(header.includes("MR.config.version"),
    "версия должна браться из MR.config.version");
  const appConfig = fs.readFileSync(path.join(__dirname, "..", "js", "config", "app.js"), "utf8");
  const match = appConfig.match(/version:\s*"([^"]+)"/);
  assert.ok(match, "нет MR.config.version в config/app.js");
  const htmlDefault = html.match(/id="footer-version"[^>]*>v([0-9.]+)/);
  assert.ok(htmlDefault, "в #footer-version нет стартового текста v…");
  assert.strictEqual(htmlDefault[1], match[1],
    "стартовый текст версии не совпадает с MR.config.version: " +
    htmlDefault[1] + " ≠ " + match[1]);
});

/* --- B5: фиксированный слот бейджа радиокнопки 1–9 --- */

test("B5: бейдж .station-row__hotkey — фиксированная ячейка (min-width)", () => {
  const block = extractBaseBlock(playerCss, ".station-row__hotkey");
  assert.notStrictEqual(block, null, "нет правила .station-row__hotkey");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "min-width: 20px"),
    "нет min-width у бейджа — слот не фиксирован");
  const width = findLine(lines, "width: 20px");
  assert.ok(width, "нет ширины слота бейджа");
  assert.ok(findLine(lines, "height: 20px"), "нет высоты слота бейджа");
  /* Слот не влияет на поток строки при пустом состоянии: flex: 0 0 auto. */
  assert.ok(findLine(lines, "flex: 0 0 auto"), "слот должен быть flex: 0 0 auto");
});

test("B5: бейдж не прыгает при появлении цифры (is-assigned меняет только вид)", () => {
  const block = extractBaseBlock(playerCss, ".station-row__hotkey.is-assigned");
  assert.notStrictEqual(block, null, "нет правила .station-row__hotkey.is-assigned");
  const lines = declarations(block.body);
  lines.forEach((line) => {
    ["width:", "min-width:", "height:", "margin", "padding:"].forEach((prop) => {
      assert.ok(!line.startsWith(prop),
        "is-assigned не должен менять геометрию слота: " + line);
    });
  });
  assert.ok(findLine(lines, "background:"), "у назначенного бейджа нет фона");
});

test("B5: слот бейджа рисуется у любой станции (не только с цифрой)", () => {
  const stations = fs.readFileSync(path.join(__dirname, "..", "js", "ui", "stations.js"), "utf8");
  /* createRow обязан создавать .station-row__hotkey безусловно: раньше
     элемент добавлялся только при hotkeyDigit (троичный оператор). */
  assert.ok(!/\?\s*dom\.el\(\s*["']span["']\s*,\s*\{\s*class:\s*["'][^"']*station-row__hotkey/.test(stations),
    "бейдж всё ещё создаётся только при назначенной цифре");
  const badgeStart = stations.indexOf('class: "station-row__hotkey"');
  assert.ok(badgeStart !== -1, "createRow не создаёт .station-row__hotkey");
  /* Слот попадает в .station-row__actions безусловно — без «? :» между
     созданием бейджа и сборкой строки. */
  const rowStart = stations.indexOf('"data-station-id": station.id', badgeStart);
  assert.ok(rowStart !== -1, "после бейджа нет сборки строки");
  const tail = stations.slice(badgeStart, rowStart);
  assert.ok(!/\?\s*dom\.el/.test(tail) && !/dom\.el\([^)]*\)\s*:\s*null/.test(tail),
    "бейдж не должен быть условным элементом строки");
  /* Сам элемент передаётся в сборку строки последним ребёнком. */
  const build = stations.slice(rowStart, rowStart + 500);
  assert.ok(build.includes("hotkeyBadge"),
    "слот бейджа не попадает в .station-row__actions");
  assert.ok(!/hotkeyDigit\s*\?\s*dom\.el/.test(build),
    "бейдж добавляется в строку по условию");
});

test("B5: назначенный бейдж сохраняет контракт доступности", () => {
  const stations = fs.readFileSync(path.join(__dirname, "..", "js", "ui", "stations.js"), "utf8");
  assert.ok(stations.includes('"aria-hidden": "true"'),
    "пустой слот должен быть aria-hidden");
  assert.ok(stations.includes('"Радиокнопка " + hotkeyDigit'),
    "у назначенного бейджа нет подписи радиокнопки");
  assert.ok(stations.includes("classList.add(") || stations.includes("classList.toggle("),
    "назначение бейджа не помечается классом");
});

test("B5: светлая пара бейджа есть (рамка читается на белом)", () => {
  const start = playerCss.indexOf('html[data-theme="light"] .station-row__hotkey.is-assigned');
  assert.ok(start !== -1, "нет светлой пары .station-row__hotkey.is-assigned");
  const block = extractBlockAt(playerCss, start);
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "border-color:"),
    "у светлой пары бейджа нет рамки");
});

test("B5: grid-вид не ломает слот (действия остаются flex)", () => {
  const start = playerCss.indexOf(".stations-list--grid .station-row__actions");
  assert.ok(start !== -1, "нет правила действий в grid-виде");
  const block = extractBlockAt(playerCss, start);
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "display: flex") || findLine(lines, "justify-content:"),
    "действия в grid-виде должны оставаться flex-контейнером");
});

/* --- B8: sticky-footer (подвал прижат к низу окна) --- */

/* Базовое правило body из layout.css (с новой строки, без префиксов) —
   не путается с body.nav-open и body.modal-open из других файлов. */
function extractBaseBodyBlock() {
  const block = extractBaseBlock(layoutCss, "body");
  assert.notStrictEqual(block, null, "нет базового правила body в layout.css");
  return block;
}

test("B8: body — flex-колонка не ниже окна (vh + dvh-фолбэк)", () => {
  const lines = declarations(extractBaseBodyBlock().body);
  assert.ok(findLine(lines, "display: flex"), "нет display: flex у body");
  assert.ok(findLine(lines, "flex-direction: column"),
    "нет flex-direction: column у body");
  /* vh идёт первым (старые браузеры), dvh переопределяет в новых. */
  const vh = lines.findIndex((line) => line.includes("min-height: 100vh"));
  const dvh = lines.findIndex((line) => line.includes("min-height: 100dvh"));
  assert.ok(vh !== -1, "нет min-height: 100vh (фолбэк старых браузеров)");
  assert.ok(dvh !== -1, "нет min-height: 100dvh (адресная строка мобильных)");
  assert.ok(vh < dvh, "dvh-строка должна идти после vh-фолбэка");
});

test("B8: контент растёт на свободную высоту (.app-container flex: 1)", () => {
  const block = extractBaseBlock(layoutCss, ".app-container");
  assert.notStrictEqual(block, null, "нет базового правила .app-container");
  const lines = declarations(block.body);
  const flex = findLine(lines, "flex: 1 0 auto");
  assert.ok(flex, "нет flex: 1 0 auto у .app-container — короткий контент не прижмёт подвал");
});

test("B8: подвал в потоке, не сжимается и не fixed", () => {
  const block = extractBaseBlock(layoutCss, ".app-footer");
  assert.notStrictEqual(block, null, "нет базового правила .app-footer");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "flex: none"), "нет flex: none у .app-footer");
  const position = findLine(lines, "position:");
  assert.ok(position && position.includes("relative"),
    "подвал не должен быть fixed/absolute — иначе длинный контент прячет его");
  /* Safe-area подвала не тронута B8. */
  assert.ok(findLine(lines, "env(safe-area-inset-bottom"),
    "потерян env(safe-area-inset-bottom) у подвала");
});

test("B8: подвал — последний видимый flex-ребёнок body после контейнера", () => {
  /* В разметке footer идёт после main (контейнера) и не обёрнут. */
  const mainStart = html.indexOf('<main class="app-container"');
  const footerStart = html.indexOf('<footer class="app-footer">');
  assert.ok(mainStart !== -1 && footerStart !== -1, "нет разметки main/footer");
  assert.ok(mainStart < footerStart, "footer должен идти после .app-container");
  /* Модалки, тосты и полоса прогресса живут в body после футера, но
     скрыты/вне потока (hidden, fixed) — раскладку не меняют. */
  const barStart = html.indexOf('id="health-progress"');
  assert.ok(barStart > footerStart, "полоса прогресса должна идти после футера");
});

test("B8: viz-режим по-прежнему скрывает подвал и контейнер", () => {
  assert.ok(layoutCss.includes("body.is-viz-mode .app-footer"),
    "нет скрытия подвала в режиме визуализации");
  assert.ok(layoutCss.includes("body.is-viz-mode .app-container"),
    "нет скрытия контейнера в режиме визуализации");
});

/* --- B18: бейдж радиокнопки — только «#N» нейтрального цвета --- */

test("B18: бейдж .station-row__hotkey без --danger и акцентной заливки", () => {
  const base = extractBaseBlock(playerCss, ".station-row__hotkey");
  assert.notStrictEqual(base, null, "нет правила .station-row__hotkey");
  const assigned = extractBaseBlock(playerCss, ".station-row__hotkey.is-assigned");
  assert.notStrictEqual(assigned, null, "нет правила .station-row__hotkey.is-assigned");

  [base, assigned].forEach((block) => {
    declarations(block.body).forEach((line) => {
      assert.ok(!line.includes("var(--danger"),
        "бейдж радиокнопки не должен использовать --danger: " + line);
      assert.ok(!line.includes("var(--accent"),
        "бейдж радиокнопки должен быть нейтральным (без --accent): " + line);
    });
  });

  /* Светлая пара бейджа — тоже без danger/accent. */
  const lightStart = playerCss.indexOf('html[data-theme="light"] .station-row__hotkey.is-assigned');
  assert.ok(lightStart !== -1, "нет светлой пары бейджа");
  declarations(extractBlockAt(playerCss, lightStart).body).forEach((line) => {
    assert.ok(!line.includes("var(--danger"),
      "светлая пара бейджа не должна использовать --danger: " + line);
    assert.ok(!line.includes("var(--accent"),
      "светлая пара бейджа должна быть нейтральной: " + line);
  });
});

test("B18: stations.js рисует «#N» и не оставляет подпись-tooltip", () => {
  const stations = fs.readFileSync(path.join(__dirname, "..", "js", "ui", "stations.js"), "utf8");
  assert.ok(stations.includes('"#" + hotkeyDigit'),
    "бейдж не показывает «#N»");
  assert.ok(!stations.includes('hotkeyBadge.title ='),
    "у бейджа не должно быть tooltip-подписи");
});

/* --- B19: кнопка Плавающего мини-плеера в меню «Вид» --- */

test("B19: index.html содержит #view-pip-toggle с командой ui:pip", () => {
  const buttonStart = html.indexOf('id="view-pip-toggle"');
  assert.ok(buttonStart !== -1, "нет кнопки #view-pip-toggle в меню «Вид»");
  const tag = html.slice(buttonStart - 200, buttonStart + 300);
  assert.ok(tag.includes('data-command="ui:pip"'),
    "кнопка PiP не вызывает команду ui:pip");
  assert.ok(tag.includes('class="nav-item view-pip-toggle"'),
    "кнопка PiP не использует класс .view-pip-toggle");
});

test("B19: nav-view.css стилизует .view-pip-toggle", () => {
  const navViewCss = fs.readFileSync(path.join(__dirname, "..", "css", "nav-view.css"), "utf8");
  assert.ok(navViewCss.includes(".view-pip-toggle"),
    "нет стилей .view-pip-toggle в nav-view.css");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
