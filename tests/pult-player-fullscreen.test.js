/**
 * tests/pult-player-fullscreen.test.js — полноэкранный плеер «Пульта» (3.22.0).
 * Запуск: node tests/pult-player-fullscreen.test.js
 *
 * 1. Статические контракты:
 *    • файлы `js/ui/pult/player-fullscreen.js` и
 *      `css/layouts/console-player.css` существуют;
 *    • в index.html новый CSS подключён ПОСЛЕ console.css и ДО
 *      layout-transition.css, скрипт — после pult/sidebar.js и до pult/index.js,
 *      каждая ссылка одна;
 *    • бюджет css/layouts/console.css не вырос: оверлея (`pult-fs`) там нет,
 *      строк < 3950;
 *    • все селекторы console-player.css заскоплены под
 *      `html[data-layout="console"]`;
 *    • в модуле нет ES-модулей, второго rAF/AudioContext/Audio, console.log,
 *      innerHTML, alert/confirm/prompt, записи `dataset.layout`.
 * 2. Чистая геометрия жеста `swipeDirection`: порог 48 px, вертикальное
 *    преобладание, «up»/«down»/null.
 * 3. Поведение на настоящей разметке (tests/_harness.js): открытие свайпом
 *    вверх, второй указатель и интерактивные контролы игнорируются,
 *    pointercancel/blur отменяют жест, закрытие свайпом вниз/Esc/кнопкой/
 *    фоном, inert + aria-hidden фона, фокус на кнопке закрытия и возврат в
 *    плеер, перерисовка по событиям стора, `dispose()` убирает узел.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const harness = require("./_harness.js");

const ROOT = path.resolve(__dirname, "..");
const read = function (file) { return fs.readFileSync(path.join(ROOT, file), "utf8"); };

const INDEX = read("index.html");
const MODULE_JS = read("js/ui/pult/player-fullscreen.js");
const MODULE_CSS = read("css/layouts/console-player.css");
const CONSOLE_CSS = read("css/layouts/console.css");
const PULT_INDEX = read("js/ui/pult/index.js");

const SCOPED = 'html[data-layout="console"]';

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

console.log("\nv3.22.0: полноэкранный плеер «Пульта» по свайпу\n");

/* --- 1. Файлы и подключение ---------------------------------------------- */

test("файлы модуля, CSS и теста существуют", () => {
  ["js/ui/pult/player-fullscreen.js", "css/layouts/console-player.css",
    "tests/pult-player-fullscreen.test.js"].forEach(function (file) {
    assert.ok(fs.existsSync(path.join(ROOT, file)), "нет файла " + file);
  });
});

test("index: console.css → console-player.css → layout-transition.css", () => {
  const consoleLink = INDEX.indexOf('href="css/layouts/console.css"');
  const playerLink = INDEX.indexOf('href="css/layouts/console-player.css"');
  const transitionLink = INDEX.indexOf('href="css/layout-transition.css"');
  assert.ok(consoleLink !== -1, "нет ссылки на console.css");
  assert.ok(playerLink !== -1, "нет ссылки на css/layouts/console-player.css");
  assert.ok(transitionLink !== -1, "нет ссылки на layout-transition.css");
  assert.ok(consoleLink < playerLink,
    "console-player.css должен идти после console.css");
  assert.ok(playerLink < transitionLink,
    "console-player.css должен идти до layout-transition.css");
  assert.strictEqual(INDEX.split('href="css/layouts/console-player.css"').length, 2,
    "ссылка на console-player.css должна быть ровно одна");
});

test("index: скрипт после pult/sidebar.js и до pult/index.js", () => {
  const script = 'src="js/ui/pult/player-fullscreen.js"';
  const sidebar = INDEX.indexOf('src="js/ui/pult/sidebar.js"');
  const index = INDEX.indexOf('src="js/ui/pult/index.js"');
  const own = INDEX.indexOf(script);
  assert.ok(own !== -1, "нет <script src=\"" + script + "\">");
  assert.ok(sidebar < own, "модуль должен идти после pult/sidebar.js");
  assert.ok(own < index, "модуль должен идти до pult/index.js");
  assert.strictEqual(INDEX.split(script).length, 2, "скрипт подключён дважды");
});

test("бюджет console.css: оверлея там нет, строк < 3950", () => {
  assert.ok(CONSOLE_CSS.indexOf("pult-fs") === -1,
    "правила полноэкранного плеера попали в css/layouts/console.css");
  const lineCount = CONSOLE_CSS.trimEnd().split(/\r?\n/).length;
  assert.ok(lineCount < 3950,
    "console.css разросся: " + lineCount + " строк, потолок — 3950");
});

test("CSS: все селекторы заскоплены под html[data-layout=\"console\"]", () => {
  let text = MODULE_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
  // @keyframes не содержит селекторов раскладки: вырезаем блок целиком,
  // иначе его шаги («from»/«to») выглядят как незаскопленные правила.
  text = text.replace(/@keyframes[^{]*\{([\s\S]*?)\n\}/g, "");
  const selectors = [];
  const re = /(^|[}])\s*([^{}@]+?)\s*\{/g;
  let match;
  while ((match = re.exec(text))) {
    const selector = match[2].trim();
    if (!selector) continue;
    selectors.push(selector);
  }
  assert.ok(selectors.length > 0, "в console-player.css нет правил");
  const bad = selectors.filter(function (selector) {
    return selector.split(",").some(function (part) {
      return part.trim().indexOf(SCOPED) !== 0;
    });
  });
  assert.deepStrictEqual(bad, [],
    "незаскопленные селекторы: " + bad.join(" | "));
  assert.ok(/@media \(prefers-reduced-motion: reduce\)/.test(text),
    "нет reduced-motion-гейта для анимации появления");
});

test("CSS: иконка радио занимает обложку, а не 16 px контейнера", () => {
  // `.pult-icon` в «Пульте» всегда 16×16, а SVG — 100% его ширины. Обложка
  // 240 px, поэтому без растягивания контейнера глиф остаётся 7 px
  // (проверено CDP-замером) — «фото плейлиста» не читается.
  const coverIcon = MODULE_CSS.match(
    /\.pult-fs__cover\s+\.pult-icon\s*\{([\s\S]*?)\}/);
  assert.ok(coverIcon, "нет правила .pult-fs__cover .pult-icon");
  assert.ok(/width:\s*100%/.test(coverIcon[1]),
    "контейнер иконки обложки должен растягиваться на 100% ширины");
  assert.ok(/height:\s*100%/.test(coverIcon[1]),
    "контейнер иконки обложки должен растягиваться на 100% высоты обложки");
  const svgRule = MODULE_CSS.match(/\.pult-fs__cover\s+\.pult-svg\s*\{([\s\S]*?)\}/);
  assert.ok(svgRule, "нет правила .pult-fs__cover .pult-svg");
  const width = svgRule[1].match(/width:\s*(\d+)%/);
  assert.ok(width && Number(width[1]) >= 40,
    "глиф обложки должен занимать не меньше 40% её ширины");
});

test("CSS: панель занимает весь экран, виджеты не масштабируются", () => {
  const panel = MODULE_CSS.match(/\.pult-fs__panel\s*\{([\s\S]*?)\}/);
  assert.ok(panel, "нет правила .pult-fs__panel");
  assert.ok(/width:\s*100%/.test(panel[1]), "панель должна занимать всю ширину");
  assert.ok(/height:\s*100%/.test(panel[1]), "панель должна занимать всю высоту");
  assert.ok(/max-height:\s*none/.test(panel[1]),
    "у полноэкранной панели не должно быть потолка высоты карточки");
  assert.ok(/border-radius:\s*0/.test(panel[1]),
    "у поверхности на весь экран не должно быть скруглений карточки");
  assert.ok(!/min\(520px/.test(panel[1]),
    "панель не должна оставаться карточкой 520 px");
  // «Размеры виджетов не менять»: обложка сохраняет прежний размер.
  const cover = MODULE_CSS.match(/\.pult-fs__cover\s*\{([\s\S]*?)\}/);
  assert.ok(cover, "нет правила .pult-fs__cover");
  assert.ok(/min\(240px,\s*38vh,\s*100%\)/.test(cover[1]),
    "обложка при переходе на весь экран не должна менять размер");
});

test("JS: публичный API MR.pult.playerFullscreen", () => {
  const api = MODULE_JS.slice(MODULE_JS.indexOf("Pult.playerFullscreen ="));
  ["init", "dispose", "open", "close", "toggle", "isOpen"].forEach(function (name) {
    assert.ok(new RegExp("\\b" + name + ":\\s*([A-Za-z_$][\\w$]*|function)").test(api),
      "в API нет метода " + name);
  });
  assert.ok(MODULE_JS.indexOf("MR.lifecycle.createScope") !== -1,
    "ресурсы модуля должны жить в MR.lifecycle.createScope");
  assert.ok(MODULE_JS.indexOf("SWIPE_THRESHOLD = 48") !== -1,
    "порог свайпа должен быть 48 px");
  assert.ok(MODULE_JS.indexOf("MR.layouts.onChange") !== -1,
    "смена компоновки должна закрывать оверлей");
  ["playback", "stations", "volume", "nowplaying", "record"].forEach(function (event) {
    assert.ok(MODULE_JS.indexOf('"' + event + '"') !== -1,
      "нет подписки на событие стора " + event);
  });
});

test("JS: никаких запрещённых приёмов", () => {
  const banned = [
    [/\brequestAnimationFrame\b/, "свой rAF"],
    [/\bnew\s+Audio\b/, "второй Audio"],
    [/AudioContext/, "второй AudioContext"],
    [/\bconsole\.log\b/, "console.log"],
    [/\.innerHTML\b/, "innerHTML"],
    [/\balert\s*\(/, "alert"],
    [/\bconfirm\s*\(/, "confirm"],
    [/\bprompt\s*\(/, "prompt"],
    [/\bdocument\.documentElement\.dataset\.layout\b/, "запись dataset.layout"],
    [/^\s*import\s/m, "ES-модуль import"],
    [/^\s*export\s/m, "ES-модуль export"],
    [/\.dataset\.layout\s*=/, "запись dataset.layout"],
  ];
  banned.forEach(function (entry) {
    assert.ok(!entry[0].test(MODULE_JS), "в модуле есть " + entry[1]);
  });
});

test("JS: разметка строится через MR.dom.el, подписи — из SVG-иконок", () => {
  assert.ok(/dom\.el\(/.test(MODULE_JS), "разметка должна строиться через dom.el");
  assert.ok(MODULE_JS.indexOf('"radio"') !== -1,
    "обложка должна использовать иконку radio из MR.pultIcons");
  ["playback:prev", "playback:toggle", "playback:stop", "playback:next",
    "record:toggle", "playback:mute"].forEach(function (command) {
    assert.ok(MODULE_JS.indexOf('"' + command + '"') !== -1,
      "нет кнопки с командой " + command);
  });
  assert.ok(/setAttribute\(\s*"aria-label",\s*label\s*\)/.test(MODULE_JS),
    "aria-label диалога должен собираться из имени станции");
});

test("index.js: init/dispose полноэкранного плеера", () => {
  assert.ok(PULT_INDEX.indexOf("Pult.playerFullscreen.init(ctx)") !== -1,
    "Pult.playerFullscreen.init(ctx) не вызывается из pult/index.js");
  assert.ok(PULT_INDEX.indexOf("Pult.playerFullscreen.dispose()") !== -1,
    "Pult.playerFullscreen.dispose() не вызывается из pult/index.js");
  assert.ok(PULT_INDEX.indexOf("pult:player-fullscreen") !== -1,
    "нет команды pult:player-fullscreen");
});

/* --- 2. Чистая геометрия жеста -------------------------------------------- */

const app = harness.mountRealPult();
const MR = app.MR;
const doc = app.document;
const api = MR.pult.playerFullscreen;

test("модуль инициализирован: MR.pult.playerFullscreen с API", () => {
  assert.ok(api, "MR.pult.playerFullscreen не создан");
  ["init", "dispose", "open", "close", "toggle", "isOpen"].forEach(function (name) {
    assert.strictEqual(typeof api[name], "function", "нет метода " + name);
  });
  assert.strictEqual(api.SWIPE_THRESHOLD, 48, "порог жеста должен быть 48 px");
});

test("swipeDirection: порог, вертикальное преобладание, направления", () => {
  assert.strictEqual(api.swipeDirection(0, -48), "up", "свайп вверх на пороге");
  assert.strictEqual(api.swipeDirection(4, 60), "down", "свайп вниз");
  assert.strictEqual(api.swipeDirection(0, -47), null, "ниже порога — не жест");
  assert.strictEqual(api.swipeDirection(0, 47), null, "ниже порога — не жест");
  assert.strictEqual(api.swipeDirection(90, -60), null,
    "горизонтальный жест не должен открывать оверлей");
  assert.strictEqual(api.swipeDirection(-50, 50), null,
    "диагональ без преобладания вертикали игнорируется");
  assert.strictEqual(api.swipeDirection(0, 0), null, "нулевое смещение");
});

/* --- 3. Разметка оверлея --------------------------------------------------- */

const dialog = doc.querySelector("#pult-fs-player");

test("оверлей: dialog с aria-modal и скрыт до жеста", () => {
  assert.ok(dialog, "нет #pult-fs-player");
  assert.strictEqual(dialog.getAttribute("role"), "dialog");
  assert.strictEqual(dialog.getAttribute("aria-modal"), "true");
  assert.ok(/Полноэкранный плеер/.test(dialog.getAttribute("aria-label") || ""),
    "нет aria-label у диалога");
  assert.strictEqual(dialog.hidden, true, "оверлей не должен быть виден сразу");
  assert.ok(dialog.querySelector(".pult-fs__cover [data-pult-icon]"),
    "нет крупной SVG-иконки радио на обложке");
  assert.ok(dialog.querySelector("#pult-fs-station"), "нет названия станции");
  assert.ok(dialog.querySelector("#pult-fs-meta"), "нет жанра/meta");
  assert.ok(dialog.querySelector("#pult-fs-track"), "нет строки трека");
  assert.ok(dialog.querySelector("#pult-fs-volume"), "нет ползунка громкости");
  assert.ok(dialog.querySelector("#pult-fs-close"), "нет кнопки закрытия");
});

test("транспорт оверлея — те же data-command через шину", () => {
  const commands = Array.prototype.map.call(
    dialog.querySelectorAll("[data-command]"),
    function (node) { return node.getAttribute("data-command"); }
  );
  ["playback:prev", "playback:toggle", "playback:stop", "playback:next",
    "record:toggle", "playback:mute"].forEach(function (command) {
    assert.ok(commands.indexOf(command) !== -1, "нет кнопки " + command);
  });
  assert.ok(commands.length >= 6, "транспорт неполный");
});

/* --- 4. Жест и открытие/закрытие ------------------------------------------ */

const player = doc.querySelector("#pult-player");
const panel = dialog.querySelector(".pult-fs__panel");

function pointerEvent(type, x, y, extra) {
  return Object.assign({
    type: type,
    pointerId: 7,
    pointerType: "touch",
    isPrimary: true,
    button: 0,
    clientX: x,
    clientY: y,
  }, extra || {});
}

function swipe(target, from, to, extra) {
  target.dispatchEvent(pointerEvent("pointerdown", from[0], from[1], extra));
  global.dispatchEvent(pointerEvent("pointermove", to[0], to[1], extra));
}

test("свайп вверх по плееру открывает оверлей", () => {
  swipe(player, [20, 300], [24, 200]);
  assert.strictEqual(api.isOpen(), true, "жест не открыл оверлей");
  assert.strictEqual(dialog.hidden, false, "оверлей остался скрытым");
});

test("открытый оверлей: фон inert + aria-hidden, фокус на закрытии", () => {
  assert.strictEqual(player.inert, true, "#pult-player не получил inert");
  assert.strictEqual(player.getAttribute("aria-hidden"), "true",
    "#pult-player не получил aria-hidden");
  assert.strictEqual(doc.querySelector("#pult-main").inert, true,
    "#pult-main не получил inert");
  assert.strictEqual(doc.activeElement, dialog.querySelector("#pult-fs-close"),
    "фокус не ушёл на кнопку закрытия");
});

test("второй указатель во время жеста игнорируется", () => {
  api.close();
  player.dispatchEvent(pointerEvent("pointerdown", 20, 320));
  player.dispatchEvent(pointerEvent("pointerdown", 30, 320, { pointerId: 9 }));
  assert.strictEqual(api.isOpen(), false, "жест открылся до движения");
  global.dispatchEvent(pointerEvent("pointermove", 30, 200, { pointerId: 9 }));
  assert.strictEqual(api.isOpen(), false, "второй указатель открыл оверлей");
  global.dispatchEvent(pointerEvent("pointermove", 20, 200));
  assert.strictEqual(api.isOpen(), true, "основной указатель не довёл жест");
});

test("старт на кнопке/ползунке/тайм-машине жест не открывает", () => {
  api.close();
  const button = doc.querySelector("#pult-play");
  swipe(button, [20, 320], [20, 200]);
  assert.strictEqual(api.isOpen(), false, "жест начался на кнопке");

  const volume = doc.querySelector("#pult-volume");
  swipe(volume, [20, 320], [20, 200]);
  assert.strictEqual(api.isOpen(), false, "жест начался на ползунке громкости");

  const timeMachine = doc.querySelector("#pult-wave-tm");
  swipe(timeMachine, [20, 320], [20, 200]);
  assert.strictEqual(api.isOpen(), false, "жест начался на тайм-машине");
});

test("горизонтальный жест и жест ниже порога не открывают", () => {
  api.close();
  swipe(player, [20, 320], [120, 300]);
  assert.strictEqual(api.isOpen(), false, "горизонтальный жест открыл оверлей");
  swipe(player, [20, 320], [22, 300]);
  assert.strictEqual(api.isOpen(), false, "жест ниже порога открыл оверлей");
});

test("pointercancel и blur отменяют жест", () => {
  api.close();
  player.dispatchEvent(pointerEvent("pointerdown", 20, 320));
  global.dispatchEvent(pointerEvent("pointercancel", 20, 200));
  global.dispatchEvent(pointerEvent("pointermove", 20, 200));
  assert.strictEqual(api.isOpen(), false, "pointercancel не отменил жест");

  player.dispatchEvent(pointerEvent("pointerdown", 20, 320));
  global.dispatchEvent({ type: "blur" });
  global.dispatchEvent(pointerEvent("pointermove", 20, 200));
  assert.strictEqual(api.isOpen(), false, "blur не отменил жест");
});

test("свайп вниз по оверлею закрывает и возвращает фокус в плеер", () => {
  swipe(player, [20, 320], [20, 200]);
  assert.strictEqual(api.isOpen(), true);
  panel.dispatchEvent(pointerEvent("pointerdown", 100, 100, { pointerId: 11 }));
  global.dispatchEvent(pointerEvent("pointermove", 100, 240, { pointerId: 11 }));
  assert.strictEqual(api.isOpen(), false, "свайп вниз не закрыл оверлей");
  assert.strictEqual(player.inert, false, "inert не снят с плеера");
  assert.strictEqual(player.getAttribute("aria-hidden"), null,
    "aria-hidden не снят с плеера");
  assert.ok(doc.activeElement === doc.querySelector("#pult-info") ||
    doc.activeElement === player, "фокус не вернулся в плеер");
});

test("Esc закрывает оверлей, клик по фону и кнопка — тоже", () => {
  api.open();
  doc.dispatchEvent({ type: "keydown", key: "Escape", defaultPrevented: false });
  assert.strictEqual(api.isOpen(), false, "Esc не закрыл оверлей");

  api.open();
  dialog.querySelector(".pult-fs__backdrop").dispatchEvent({ type: "click" });
  assert.strictEqual(api.isOpen(), false, "клик по затемнённому фону не закрыл оверлей");

  api.open();
  dialog.querySelector("#pult-fs-close").dispatchEvent({ type: "click" });
  assert.strictEqual(api.isOpen(), false, "кнопка закрытия не закрыла оверлей");
});

test("видимость вкладки: уход в фон закрывает оверлей", () => {
  api.open();
  doc.hidden = true;
  doc.dispatchEvent({ type: "visibilitychange" });
  assert.strictEqual(api.isOpen(), false, "уход в фон не закрыл оверлей");
  doc.hidden = false;
});

test("перерисовка по событиям стора: станция, трек, громкость, запись", () => {
  api.open();
  const station = MR.store.state.stations[0];
  MR.store.state.playback.stationId = station.id;
  MR.store.setVolume(0.35);
  assert.strictEqual(dialog.querySelector("#pult-fs-station").textContent, station.name,
    "имя станции не обновилось");
  assert.strictEqual(dialog.querySelector("#pult-fs-meta").textContent,
    station.genre || "Без жанра", "жанр не обновился");
  assert.strictEqual(dialog.querySelector("#pult-fs-volume-value").textContent, "35%",
    "громкость не обновилась по событию volume");
  assert.ok(/Полноэкранный плеер: /.test(dialog.getAttribute("aria-label")),
    "aria-label не содержит станцию");
  api.close();
});

test("close() идемпотентен, toggle() переключает", () => {
  api.close();
  api.close();
  assert.strictEqual(api.isOpen(), false);
  api.toggle();
  assert.strictEqual(api.isOpen(), true, "toggle не открыл оверлей");
  api.toggle();
  assert.strictEqual(api.isOpen(), false, "toggle не закрыл оверлей");
});

test("dispose(): убирает узел, снимает inert, сбрасывает состояние", () => {
  api.open();
  api.dispose();
  assert.strictEqual(api.isOpen(), false, "после dispose оверлей «открыт»");
  assert.strictEqual(doc.querySelector("#pult-fs-player"), null,
    "узел оверлея остался в документе");
  assert.strictEqual(player.inert, false, "inert не снят при dispose");
  assert.strictEqual(player.getAttribute("aria-hidden"), null,
    "aria-hidden не снят при dispose");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((entry) => console.error(entry.error));
  process.exitCode = 1;
}
