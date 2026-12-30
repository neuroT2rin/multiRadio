/**
 * tests/ui-fixes.test.js — CSS-контракт UX-фиксов B1–B5.
 * Запуск: node tests/ui-fixes.test.js
 *
 * Проверяется текст CSS без браузера:
 *  B1. `.health-progress` (css/layouts/base.css) закреплён fixed внизу экрана
 *      (position/bottom/left/right), z-index выше контента и ниже модалок,
 *      pointer-events: none, скрытие через visibility/transform (не height),
 *      а не через сдвиг layout; безопасный отступ снизу (safe-area).
 *  B2. Счётчик станций `#stations-count` (`.toolbar__count`,
 *      css/layouts/cards.css)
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
 *  B5. Бейдж радиокнопки 1–9 `.station-row__hotkey` удалён (B18,
 *      follow-up): цифра назначенной станции уже видна на кнопке ⌗
 *      («⌗N»), отдельная надпись в строке дублировала её. Проверяем,
 *      что ни JS, ни CSS больше не создают/не стилизуют бейдж.
 *      3.17.35: кнопка ⌗ и 🔗 «Ссылка» перенесены из плашки станции
 *      в редактор станции (#modal-station, кнопки #station-hotkey и
 *      #station-share) — проверяем, что в строке списка их больше нет
 *      (только ★, ✎ и точка здоровья), а форма несёт обе кнопки.
 *  B06. Меню «Вид» (компоновка «Карточки»): нижний ряд
 *      `.view-section--row` — две плитки-переключателя «Минималистичный
 *      режим» и «Плавающий мини-плеер». В строковом flex-ряду подписи
 *      обрезались (слово «Минималистичный» шире оставшихся ~82 px).
 *      Контракт: обе плитки — колонка «иконка над подписью», текст
 *      занимает всю ширину плитки и переносится по словам, галочка
 *      вынесена в угол absolute; фиксированных height/overflow/nowrap нет.
 *  B10. Сетка «Карточек» (`.stations-list--grid`): высота неявного ряда
 *      была auto и зависела от самой высокой карточки ряда — названия и
 *      меты разной длины переносились разным числом строк, и ряды
 *      получались разновысокими (последний видимый ряд короче верхних).
 *      Контракт: имя и мета стабилизированы двумя строками
 *      (min-height + line-clamp 2), у всех карточек ряда одинаковая
 *      высота контента; list-вид (.stations-list без --grid) не тронут.
 *
 * Часть проверок B4/B5 идёт с DOM-заглушками (как в ui-drawer-inert):
 * header.js ставит/снимает `is-checking` на body и пишет версию;
 * stations.js::createRow создаёт слот бейджа у любой станции.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const layoutPath = path.join(__dirname, "..", "css", "layouts", "base.css");
const playerPath = path.join(__dirname, "..", "css", "player.css");
const cardsPath = path.join(__dirname, "..", "css", "layouts", "cards.css");
const componentsPath = path.join(__dirname, "..", "css", "components.css");
const navViewPath = path.join(__dirname, "..", "css", "nav-view.css");
const performancePath = path.join(__dirname, "..", "css", "performance.css");
const htmlPath = path.join(__dirname, "..", "index.html");
const consolePath = path.join(__dirname, "..", "css", "layouts", "console.css");

const layoutCss = fs.readFileSync(layoutPath, "utf8");
const playerCss = fs.readFileSync(playerPath, "utf8");
const cardsCss = fs.readFileSync(cardsPath, "utf8");
const componentsCss = fs.readFileSync(componentsPath, "utf8");
const navViewCss = fs.readFileSync(navViewPath, "utf8");
const performanceCss = fs.readFileSync(performancePath, "utf8");
const html = fs.readFileSync(htmlPath, "utf8");
const consoleCss = fs.readFileSync(consolePath, "utf8");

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
    "нет скрытия полосы в минималистичном режиме");
});

/* --- B2: стабильная геометрия тулбара --- */

test("B2: счётчик станций — стабильная ячейка (min-width + высота)", () => {
  const block = extractBaseBlock(cardsCss, ".toolbar__count");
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
  const list = extractBaseBlock(cardsCss, ".stations-list");
  const grid = extractBaseBlock(cardsCss, ".stations-list--grid");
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

/* --- B5/B18: бейдж радиокнопки удалён, цифра видна на кнопке ⌗ --- */

test("B5: бейджа .station-row__hotkey больше нет в stations.js", () => {
  const stations = fs.readFileSync(path.join(__dirname, "..", "js", "ui", "stations.js"), "utf8");
  assert.ok(!stations.includes("station-row__hotkey"),
    "stations.js всё ещё создаёт бейдж .station-row__hotkey");
  assert.ok(!stations.includes("hotkeyBadge"),
    "в createRow осталась переменная бейджа");
});

test("B5: цифра назначенной станции видна на кнопке ⌗ (в редакторе станции)", () => {
  const stationForm = fs.readFileSync(path.join(__dirname, "..", "js", "ui", "station-form.js"), "utf8");
  /* 3.17.35: кнопка ⌗ перенесена из строки списка в форму редактирования —
     «⌗ Радиокнопка N» при назначенной цифре, «⌗ Радиокнопка» без неё. */
  assert.ok(stationForm.includes('"⌗ Радиокнопка " + digit'),
    "кнопка ⌗ в форме не показывает назначенную цифру");
  assert.ok(stationForm.includes("hotkeyButton"),
    "кнопка ⌗ не попадает в форму станции");
  const htmlHasButton = html.indexOf('id="station-hotkey"') !== -1;
  assert.ok(htmlHasButton, "в #modal-station нет кнопки #station-hotkey");
});

test("B5 (3.17.35): в строке списка нет 🔗 и ⌗ — только ★, ✎ и здоровье", () => {
  const stations = fs.readFileSync(path.join(__dirname, "..", "js", "ui", "stations.js"), "utf8");
  assert.ok(!stations.includes("share-btn"),
    "в строке списка осталась кнопка 🔗 (.share-btn)");
  assert.ok(!stations.includes("hotkey-btn"),
    "в строке списка осталась кнопка ⌗ (.hotkey-btn)");
  assert.ok(!stations.includes('"station:share"'),
    "в stations.js осталась кнопка station:share из строки");
  assert.ok(stations.includes('"station:assign-hotkey"'),
    "команда station:assign-hotkey нужна меню строки «Пульта» и редактору");
});

test("B5: grid-вид не ломает строку (действия остаются flex)", () => {
  const start = cardsCss.indexOf(".stations-list--grid .station-row__actions");
  assert.ok(start !== -1, "нет правила действий в grid-виде");
  const block = extractBlockAt(cardsCss, start);
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "display: flex") || findLine(lines, "justify-content:"),
    "действия в grid-виде должны оставаться flex-контейнером");
});

/* --- B8: sticky-footer (подвал прижат к низу окна) --- */

/* Базовое правило body из layouts/base.css (с новой строки, без префиксов) —
   не путается с body.nav-open и body.modal-open из других файлов. */
function extractBaseBodyBlock() {
  const block = extractBaseBlock(layoutCss, "body");
  assert.notStrictEqual(block, null, "нет базового правила body в layouts/base.css");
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

/* --- B18: у радиокнопки не остаётся дублирующей надписи --- */

test("B18: стилей бейджа .station-row__hotkey нет в player.css/cards.css", () => {
  assert.ok(!playerCss.includes(".station-row__hotkey") &&
    !cardsCss.includes(".station-row__hotkey"),
    "в player.css/cards.css остались стили бейджа .station-row__hotkey");
});

test("B18: stations.js не показывает отдельную надпись «#N»", () => {
  const stations = fs.readFileSync(path.join(__dirname, "..", "js", "ui", "stations.js"), "utf8");
  assert.ok(!stations.includes('"#" + hotkeyDigit'),
    "stations.js всё ещё рисует надпись «#N»");
  assert.ok(!stations.includes("hotkeyBadge.title ="),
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

/* --- B06: тексты переключателей меню «Вид» не обрезаются --- */

/* Правило с составным селектором (две плитки в одном блоке): ищем точное
   начало и разбираем тело до парной скобки. */
function extractRuleAt(text, selector) {
  const start = text.indexOf(selector);
  assert.notStrictEqual(start, -1, "нет правила " + selector);
  return extractBlockAt(text, start);
}

test("B06: нижний ряд меню «Вид» — сетка 2 колонки в одну строку", () => {
  const block = extractRuleAt(navViewCss, ".nav-menu--view .view-section--row {");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "display: grid"), "ряд должен быть grid-контейнером");
  assert.ok(findLine(lines, "repeat(2, minmax(0, 1fr))"),
    "ряд должен оставаться в 2 колонки (обе плитки в одной строке)");
  assert.ok(findLine(lines, "align-items: stretch"),
    "плитки должны выравниваться по высоте друг друга");
});

test("B06: плитки-переключатели — колонка «иконка над подписью», без обрезки", () => {
  const block = extractRuleAt(navViewCss,
    ".nav-menu--view .view-pip-toggle,\n.nav-menu--view .view-perf-toggle {");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "display: flex"), "плитки должны оставаться flex-кнопками");
  assert.ok(findLine(lines, "flex-direction: column"),
    "подпись должна получать всю ширину плитки (колонка, не строка)");
  assert.ok(findLine(lines, "align-items: center"), "содержимое плитки по центру");
  assert.ok(findLine(lines, "text-align: center"), "подпись по центру");
  ["white-space: nowrap", "overflow: hidden", "text-overflow: ellipsis",
    "height:", "max-height:"].forEach((probe) => {
    const found = lines.find((line) => line === probe ||
      (probe.endsWith(":") && line.startsWith(probe)));
    assert.ok(!found,
      "плитка не должна обрезать текст/фиксировать высоту: " + probe);
  });
});

test("B06: подпись занимает ширину плитки и переносится по словам", () => {
  const block = extractRuleAt(navViewCss,
    ".nav-menu--view .view-pip-toggle__text,\n.nav-menu--view .view-perf-toggle__text {");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "width: 100%"), "подпись не растянута на ширину плитки");
  assert.ok(findLine(lines, "min-width: 0"), "нет min-width: 0 — слово не сожмётся");
  assert.ok(findLine(lines, "overflow-wrap: break-word"),
    "длинное слово должно переноситься, а не вылезать за плитку");
  assert.ok(!findLine(lines, "white-space: nowrap"), "подпись не должна быть nowrap");
});

test("B06: галочка в углу плитки, обе темы без переопределений обрезки", () => {
  const block = extractRuleAt(navViewCss,
    ".nav-menu--view .view-pip-toggle__check,\n.nav-menu--view .view-perf-toggle__check {");
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "position: absolute"), "галочка должна быть вне потока");
  assert.ok(findLine(lines, "top: 7px") && findLine(lines, "right: 7px"),
    "галочка должна стоять в правом верхнем углу");
  assert.ok(findLine(lines, "opacity: 1"),
    "пустой бокс галочки должен быть виден у обеих плиток (симметрия)");
  /* performance.css не должен возвращать светлой теме собственные цвета
     и снова делать плитки разными. */
  assert.ok(!performanceCss.includes('html[data-theme="light"] .view-perf-toggle'),
    "performance.css переопределяет светлую тему .view-perf-toggle");
  const perfBlock = extractBaseBlock(performanceCss, ".view-perf-toggle");
  const perfLines = declarations(perfBlock.body);
  ["white-space: nowrap", "overflow: hidden", "text-overflow: ellipsis",
    "height:", "max-height:"].forEach((probe) => {
    const found = perfLines.find((line) => line === probe ||
      (probe.endsWith(":") && line.startsWith(probe)));
    assert.ok(!found,
      "performance.css фиксирует/обрезает плитку: " + probe);
  });
});

/* --- B13: активный сегмент «Степень проверки» --- */

function selectorSpecificity(selector) {
  let ids = 0;
  let classes = 0;
  let elements = 0;
  let text = selector.trim();
  text = text.replace(/::[\w-]+/g, () => { elements += 1; return " "; });
  text = text.replace(/\[[^\]]+\]/g, () => { classes += 1; return " "; });
  text = text.replace(/:[\w-]+(?:\([^)]*\))?/g, () => { classes += 1; return " "; });
  text = text.replace(/#[\w-]+/g, () => { ids += 1; return " "; });
  text = text.replace(/\.[\w-]+/g, () => { classes += 1; return " "; });
  text = text.replace(/[>+~]/g, " ").replace(/\*/g, " ");
  text.split(/\s+/).forEach((part) => {
    if (/^[a-zA-Z][\w-]*$/.test(part)) elements += 1;
  });
  return [ids, classes, elements];
}

function specificityGreater(left, right) {
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i];
  }
  return false;
}

test("B13: активный сегмент степени проверки — акцент и контрастный текст", () => {
  const selector = '.settings-segments .settings-segments__btn[aria-pressed="true"]';
  const start = componentsCss.indexOf(selector);
  assert.ok(start !== -1, "нет правила активного сегмента степени проверки");
  const block = extractBlockAt(componentsCss, start);
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "background: var(--accent)"),
    "нет background: var(--accent) — выделение сегмента не видно");
  assert.ok(findLine(lines, "color: var(--accent-ink"),
    "нет color: var(--accent-ink) — текст должен быть контрастен заливке");
  assert.ok(findLine(lines, "border-color: var(--accent)"), "нет border-color: var(--accent)");
});

test("B13: hover активного сегмента не сбрасывает акцентную заливку", () => {
  const selector = '.settings-segments .settings-segments__btn[aria-pressed="true"]:hover';
  const start = componentsCss.indexOf(selector);
  assert.ok(start !== -1, "нет hover-правила активного сегмента");
  const block = extractBlockAt(componentsCss, start);
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "background: var(--accent)"),
    "hover сбрасывает акцентную заливку активного сегмента");
  assert.ok(findLine(lines, "color: var(--accent-ink"),
    "hover меняет контрастный текст активного сегмента");
});

test("B13: активный сегмент сильнее .btn «Пульта» и светлой темы", () => {
  const own = selectorSpecificity('.settings-segments .settings-segments__btn[aria-pressed="true"]');
  const ownHover = selectorSpecificity('.settings-segments .settings-segments__btn[aria-pressed="true"]:hover');
  [
    'html[data-layout="console"] .btn',
    'html[data-layout="console"] .btn-outline',
    'html[data-theme="light"] .btn',
  ].forEach((rival) => {
    assert.ok(specificityGreater(own, selectorSpecificity(rival)),
      "активный сегмент проигрывает " + rival);
  });
  [
    'html[data-layout="console"] .btn:hover',
    'html[data-theme="light"] .btn:hover',
  ].forEach((rival) => {
    assert.ok(specificityGreater(ownHover, selectorSpecificity(rival)),
      "hover активного сегмента проигрывает " + rival);
  });
});

/* --- B19 (общие настройки): тумблеры — капсулы и в «Пульте» --- */

test("B19-settings: .switch__track — капсула без зависимости от --radius-pill", () => {
  const block = extractBaseBlock(componentsCss, ".switch__track");
  assert.notStrictEqual(block, null, "нет базового правила .switch__track");
  const lines = declarations(block.body);
  const radius = findLine(lines, "border-radius:");
  assert.ok(radius, "у .switch__track нет border-radius");
  assert.ok(!radius.includes("var("),
    "радиус трека снова берётся из переменной (в «Пультах» --radius-pill = 2px): " + radius);
  const raw = radius.replace("border-radius:", "").replace(";", "").trim();
  const px = /^([\d.]+)px$/.exec(raw);
  const isPill = raw === "50%" || (px && Number(px[1]) >= 12);
  assert.ok(isPill, "трек должен быть капсулой высотой 24px (радиус ≥ 12px): " + raw);
});

test("B19-settings → 3.19.x: .switch в «Пульте» — квадратный чекбокс только под console-скоупом", () => {
  const consoleCss = fs.readFileSync(
    path.join(__dirname, "..", "css", "layouts", "console.css"), "utf8");
  assert.ok(consoleCss.includes("--radius-pill: 2px"),
    "ожидаемый плоский токен «Пульта» пропал из .modal");
  const consoleCode = consoleCss.replace(/\/\*[\s\S]*?\*\//g, "");
  // 3.19.x: в настройках «Пульта» тумблеры заменены квадратными чекбоксами.
  // Каждое правило .switch__track обязано быть ограничено console-скоупом,
  // иначе «Карточки» потеряют свои капсульные тумблеры.
  const trackLines = consoleCode.split(/\r?\n/)
    .filter(function (line) { return line.includes("switch__track"); });
  assert.ok(trackLines.length > 0,
    "консольный стиль чекбоксов .switch пропал из console.css");
  trackLines.forEach(function (line) {
    assert.ok(line.includes('html[data-layout="console"]'),
      "console.css трогает .switch__track вне скоупа «Пульта»: " + line.trim());
  });
  assert.ok(!/(^|\n)\.switch\s*\{/.test(consoleCode),
    "console.css меняет .switch без data-layout=console — заденет «Карточки»");
  assert.ok(/html\[data-layout="console"\] \.switch__track\s*\{[^}]*border-radius:\s*2px/.test(consoleCode),
    "трек .switch в «Пульте» должен стать квадратной рамкой");
  assert.ok(/html\[data-layout="console"\] \.switch input:checked \+ \.switch__track::after\s*\{/
    .test(consoleCode), "у включённого чекбокса «Пульта» должна быть галочка");
});

test("B19-settings: включённое состояние и фокус тумблера читаемы", () => {
  const checked = extractBlock(componentsCss, ".switch input:checked + .switch__track");
  assert.notStrictEqual(checked, null, "нет правила включённого трека");
  const checkedLines = declarations(checked.body);
  assert.ok(findLine(checkedLines, "background: var(--accent)"),
    "включённый трек не красится акцентом");
  assert.ok(findLine(checkedLines, "border-color: var(--accent)"),
    "нет акцентной кромки включённого трека");
  const knob = extractBlock(componentsCss, ".switch input:checked + .switch__track .switch__knob");
  assert.notStrictEqual(knob, null, "нет правила включённого бегунка");
  const knobLines = declarations(knob.body);
  assert.ok(findLine(knobLines, "background: var(--accent-ink)"),
    "бегунок не контрастен акцентному треку");
  assert.ok(findLine(knobLines, "translateX(18px)"),
    "бегунок не переезжает во включённое положение");
  const focus = extractBlock(componentsCss, ".switch input:focus-visible + .switch__track");
  assert.notStrictEqual(focus, null, "нет видимой обводки фокуса тумблера");
  assert.ok(findLine(declarations(focus.body), "outline:"),
    "фокус тумблера без outline");
});

/* --- B10: равная высота рядов сетки «Карточек» --- */

test("B10: имя в grid-виде — резерв двух строк и clamp 2", () => {
  const block = extractRuleAt(cardsCss,
    ".stations-list--grid .station-row__name {");
  const lines = declarations(block.body);
  const min = findLine(lines, "min-height:");
  assert.ok(min, "нет min-height у имени — строки разной длины дают разные карточки");
  const em = /^min-height:\s*([\d.]+)em;?$/.exec(min);
  assert.ok(em, "min-height должен быть в em (масштабируется со шрифтом): " + min);
  assert.ok(Number(em[1]) >= 3, "резерв меньше двух строк (2 × 1.55 = 3.1em): " + min);
  assert.ok(findLine(lines, "line-height:"), "нет фиксации line-height у имени");
  /* Clamp на внутреннем span: группа (.station-row__group) не усекается. */
  const span = extractRuleAt(cardsCss,
    ".stations-list--grid .station-row__name > span:not(.station-row__group) {");
  const spanLines = declarations(span.body);
  assert.ok(findLine(spanLines, "display: -webkit-box"),
    "нет display: -webkit-box у span имени (clamp не работает)");
  assert.ok(findLine(spanLines, "-webkit-line-clamp: 2"),
    "нет -webkit-line-clamp: 2 — имя длиннее двух строк растягивает ряд");
});

test("B10: мета в grid-виде — те же две строки (box + clamp 2)", () => {
  const block = extractRuleAt(cardsCss,
    ".stations-list--grid .station-row__meta {");
  const lines = declarations(block.body);
  /* Мета inline по умолчанию — min-height не действует без display. */
  assert.ok(findLine(lines, "display: -webkit-box"),
    "мета должна стать box-элементом (inline игнорирует min-height)");
  const min = findLine(lines, "min-height:");
  assert.ok(min, "нет min-height у меты");
  const em = /^min-height:\s*([\d.]+)em;?$/.exec(min);
  assert.ok(em && Number(em[1]) >= 3,
    "резерв меты меньше двух строк (3.1em): " + min);
  assert.ok(findLine(lines, "-webkit-line-clamp: 2"),
    "нет -webkit-line-clamp: 2 у меты");
  assert.ok(findLine(lines, "line-height:"), "нет фиксации line-height у меты");
});

test("B10: list-вид не наследует стабилизаторы grid-вида", () => {
  /* Базовые правила .station-row__name/__meta (без префикса --grid)
     остаются компактными строками: nowrap + ellipsis, без min-height. */
  ["__name", "__meta"].forEach((part) => {
    const block = extractBaseBlock(cardsCss, ".station-row" + part);
    assert.notStrictEqual(block, null, "нет базового правила .station-row" + part);
    const lines = declarations(block.body);
    assert.ok(!lines.some((line) => line.startsWith("min-height:")),
      "list-вид не должен получать min-height: ." + part);
    assert.ok(findLine(lines, "white-space: nowrap"),
      "list-вид должен оставаться однострочным (nowrap): ." + part);
  });
});

/* --- T08: объём CSS «Пульта» после удаления дубля --- */

test("T08: css/layouts/console.css меньше 3950 строк", () => {
  /* План T08 писан по v3.13.0 и ждал < 3400 строк (3619 − ~280 дубля).
     В v3.14.3 файл вырос (3 744 строки); после удаления дубля — 3 460,
     потолок 3 500 держим с небольшим запасом на текущий объём.
     B09 (v3.17.9): полноширинный поиск станций получил собственную
     «пультовую» оболочку (фильтры/тулбар/строки-карточки/меню групп) —
     +305 строк. Потолок поднят до 3 850 с тем же небольшим запасом;
     это осознанный рост объёма одной компоновки, а не отключение метрики.
     BUG[3] (3.17.41): фильтр «Страна» переведён на кастомный дропдаун
     (нельзя ограничить нативный popup select) — слой «Пульта» получил
     «пультовое» оформление триггера/списка (+~60 строк). Потолок 3 950. */
  const consoleCss = fs.readFileSync(
    path.join(__dirname, "..", "css", "layouts", "console.css"), "utf8");
  const lineCount = consoleCss.trimEnd().split(/\r?\n/).length;
  assert.ok(lineCount < 3950,
    "console.css разросся: " + lineCount + " строк, потолок — 3950");
});

/* --- 3.20.22: точечные ширины модалок «Пульта»/«Карточек» (+15%) --- */

function modalWidthAt(text, selector) {
  const block = extractBlock(text, selector);
  assert.notStrictEqual(block, null, "нет правила " + selector);
  const line = declarations(block.body).find((item) => item.startsWith("width:"));
  assert.ok(line, "у правила " + selector + " нет width");
  return line;
}

test("3.20.22: «Горячие клавиши» в «Пульте» — min(92vw, 644px), база 560px не тронута", () => {
  const selector = 'html[data-layout="console"] #modal-shortcuts .modal__panel';
  const width = modalWidthAt(componentsCss, selector);
  const match = /^width:\s*min\((\d+)vw,\s*644px\);?$/.exec(width);
  assert.ok(match, "ширина должна быть min(…vw, 644px) — 560 × 1.15: " + width);
  assert.ok(Number(match[1]) * 390 / 100 < 644,
    "на 390px кламп vw должен оставаться меньше 644px");
  assert.ok(specificityGreater(selectorSpecificity(selector),
    selectorSpecificity('html[data-layout="console"] .modal__panel')),
    "правило не перебьёт общее console-правило .modal__panel");
  // Базовая ширина и «Карточки» не изменились: без console-скоупа — 560px.
  const baseWidth = modalWidthAt(componentsCss, ".modal__panel");
  assert.ok(/^width: min\(92vw, 560px\);?$/.test(baseWidth),
    "базовая ширина .modal__panel должна остаться min(92vw, 560px)");
  assert.ok(!/html\[data-layout="cards"\][^{]*#modal-shortcuts\b[^{]*\{[^}]*\bwidth\s*:/
    .test(componentsCss + cardsCss + consoleCss),
    "в «Карточках» окно горячих клавиш тоже расширено");
});

test("3.20.22: «Статистика» в «Карточках» — min(94vw, 828px), база 720px не тронута", () => {
  const selector = 'html[data-layout="cards"] #modal-stats .modal__panel--wide';
  const width = modalWidthAt(componentsCss, selector);
  const match = /^width:\s*min\((\d+)vw,\s*828px\);?$/.exec(width);
  assert.ok(match, "ширина должна быть min(…vw, 828px) — 720 × 1.15: " + width);
  assert.ok(Number(match[1]) * 390 / 100 < 828,
    "на 390px кламп vw должен оставаться меньше 828px");
  assert.ok(specificityGreater(selectorSpecificity(selector),
    selectorSpecificity(".modal__panel--wide")),
    "правило не перебьёт базовое .modal__panel--wide");
  const baseWidth = modalWidthAt(componentsCss, ".modal__panel--wide");
  assert.ok(/^width: min\(94vw, 720px\);?$/.test(baseWidth),
    "базовая ширина .modal__panel--wide должна остаться min(94vw, 720px)");
  // В «Пульте» статистика — контентный слой, модального расширения нет.
  assert.ok(!/html\[data-layout="console"\][^{]*#modal-stats\b[^{]*\{[^}]*\bwidth\s*:/
    .test(componentsCss + consoleCss),
    "в «Пульте» у статистики появилась модальная ширина");
});

/* --- 3.21.x: прокрутка «Карточек» не двигает каркас --- */

test("3.21.x: «Карточки» не «пружинят» документ — overscroll снят только под cards", () => {
  const block = extractRuleAt(cardsCss, 'html[data-layout="cards"] {');
  const lines = declarations(block.body);
  assert.ok(findLine(lines, "overscroll-behavior-y: none"),
    "у корневого скроллера «Карточек» должен быть overscroll-behavior-y: none");

  const bodyBlock = extractRuleAt(cardsCss, 'html[data-layout="cards"] body {');
  assert.ok(findLine(declarations(bodyBlock.body), "overscroll-behavior-y: none"),
    "body «Карточек» тоже не должен участвовать в цепочке отскока");

  const baseCss = fs.readFileSync(path.join(__dirname, "..", "css", "base.css"), "utf8");
  assert.ok(!/overscroll-behavior-y:\s*none/.test(baseCss + consoleCss),
    "запрет отскока не должен быть общим или попадать в «Пульт» (там только contain у скролл-контейнеров)");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
