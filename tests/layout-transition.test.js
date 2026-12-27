/**
 * tests/layout-transition.test.js — пространственный переход при смене
 * компоновки (zoom-out → заморозка в нижней точке → swap → zoom-in).
 *
 * Запуск: node tests/layout-transition.test.js
 *
 * Без браузера: tests/_harness.js поднимает FakeNode-страницу и настоящие
 * модули в порядке index.html. CSS-анимации в FakeNode не исполняются,
 * поэтому поддержка CSS включается подменой global.CSS.supports — это
 * ровно тот же признак, по которому transition.js решает, анимировать ли
 * реальный браузер. Проверяется поведение, а не картинка:
 *  1. анимация: out на текущей поверхности → заморозка HOLD_MS → swap в
 *     нижней точке → in;
 *  2. очистка классов/aria-busy/overflow-класса после завершения;
 *  3. частые клики (в фазе out и в фазе in) не оставляют scale(0.95);
 *  4. prefers-reduced-motion — мгновенное переключение без классов;
 *  5. ошибка activate() — откат менеджера и чистая сцена;
 *  6. whenIdle/isAnimating и мгновенный вызов при простое;
 *  7. статический контракт: CSS/HTML/скрипты, data-layout пишет только
 *     менеджер, второго rAF/View Transitions нет;
 *  8. origin считается по нетрансформированному rect (до inline scale(0.95)
 *     в фазе in) и сохраняется при перехвате фазы in фазой out;
 *  9. CSS-правило возврата (in) специфичнее общего: IN_MS и ease-out,
 *     а не длительность/ease-in-out из правила out; CSS-дубли совпадают
 *     с OUT_MS/IN_MS, а цикл длиннее прежнего (1400 мс).
 */
"use strict";

const path = require("path");
const fs = require("fs");
const assert = require("assert");
const harness = require("./_harness.js");

const ROOT = path.resolve(__dirname, "..");
const INDEX_HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const TRANSITION_CSS = fs.readFileSync(
  path.join(ROOT, "css", "layout-transition.css"), "utf8");
const TRANSITION_JS = fs.readFileSync(
  path.join(ROOT, "js", "ui", "layouts", "transition.js"), "utf8");
const MANAGER_JS = fs.readFileSync(
  path.join(ROOT, "js", "ui", "layouts", "manager.js"), "utf8");

/* --------------------------------------------------------------------------
   Мини-раннер
   -------------------------------------------------------------------------- */

function out(line) {
  process.stdout.write(line + "\n");
}

function brief(error) {
  const message = (error && (error.message || String(error))) || "ошибка";
  return String(message).split(/\r?\n/)[0];
}

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    out("  ✓ " + name);
  } catch (error) {
    failures.push({ name, error });
    out("  ✗ " + name + " — " + brief(error));
  }
}

/* --------------------------------------------------------------------------
   Окружение
   -------------------------------------------------------------------------- */

/** CSS-поддержка, как в браузере: только тогда transition.js анимирует. */
function enableCss() {
  global.CSS = {
    supports: function (prop) {
      return prop === "transform" || prop === "transition";
    },
  };
}

function disableCss() {
  delete global.CSS;
}

function boot() {
  const app = harness.mountRealPult({});
  app.MR.layouts.init();
  return app;
}

function surfaces(doc) {
  return Array.prototype.slice.call(doc.querySelectorAll("[data-layout-surface]"));
}

function pendingClasses(doc) {
  return surfaces(doc).filter(function (node) {
    return node.classList.contains("is-layout-zooming-out") ||
      node.classList.contains("is-layout-zooming-in");
  });
}

function rootTransition(doc) {
  return doc.documentElement.classList.contains("is-layout-transition");
}

function flush(ms) {
  harness.flushTimers(ms);
}

/* --------------------------------------------------------------------------
   1. Полный цикл: out → заморозка → swap → in
   -------------------------------------------------------------------------- */

test("1. переход: out текущей поверхности → заморозка в нижней точке → swap → in новой, затем чистая сцена", function () {
  const app = boot();
  const MR = app.MR;
  const doc = app.document;
  enableCss();

  assert.strictEqual(MR.layouts.activeId(), "console", "предусловие: активен «Пульт»");
  const pultRoot = doc.querySelector("#pult-root");
  const cardsMain = doc.querySelector("#main");
  assert.ok(pultRoot && cardsMain, "нет рабочих поверхностей #pult-root/#main");

  MR.store.setLayout("cards");

  // Верхняя точка: ящик ещё «Пульт», уходящая поверхность уменьшается.
  assert.strictEqual(MR.store.state.ui.layout, "cards", "ui.layout должен меняться сразу");
  assert.strictEqual(doc.documentElement.dataset.layout, "console",
    "data-layout обязан остаться прежним до нижней точки");
  assert.strictEqual(MR.layouts.activeId(), "console", "адаптер сменился до нижней точки");
  assert.strictEqual(rootTransition(doc), true, "нет класса is-layout-transition на <html>");
  assert.ok(pultRoot.classList.contains("is-layout-zooming-out"),
    "уходящая поверхность не получила is-layout-zooming-out");
  assert.strictEqual(pultRoot.getAttribute("aria-busy"), "true",
    "на время перехода нет aria-busy");
  assert.ok(/px$/.test(pultRoot.style.getPropertyValue("--mr-layout-origin-x")),
    "transform-origin не посчитан от видимой области");
  assert.ok(/px$/.test(pultRoot.style.getPropertyValue("--mr-layout-origin-y")),
    "transform-origin Y не посчитан");
  assert.deepStrictEqual(pendingClasses(doc), [pultRoot],
    "на сцене должна быть ровно одна анимируемая поверхность");

  flush(MR.layoutTransition.OUT_MS);
  // Заморозка в нижней точке: поверхность уже уменьшена (класс out ещё на ней),
  // но компоновка ещё не сменилась — пауза перед swap, чтобы глаз успел
  // зафиксировать состояние scale(0.95).
  assert.ok(MR.layoutTransition.HOLD_MS > 0, "нет паузы-заморозки HOLD_MS");
  assert.strictEqual(doc.documentElement.dataset.layout, "console",
    "swap произошёл до конца заморозки (пауза не выдержана)");
  assert.strictEqual(MR.layouts.activeId(), "console", "адаптер сменился до конца заморозки");
  assert.ok(pultRoot.classList.contains("is-layout-zooming-out"),
    "класс out снят до конца заморозки");
  assert.strictEqual(pultRoot.getAttribute("aria-busy"), "true",
    "aria-busy снят до конца заморозки");

  flush(MR.layoutTransition.HOLD_MS);

  // Нижняя точка: компоновка применена, новая поверхность возвращается.
  assert.strictEqual(doc.documentElement.dataset.layout, "cards", "data-layout не сменился");
  assert.strictEqual(MR.layouts.activeId(), "cards", "«Карточки» не активировались");
  assert.strictEqual(pultRoot.classList.contains("is-layout-zooming-out"), false,
    "класс out остался на скрытой поверхности");
  assert.strictEqual(pultRoot.getAttribute("aria-busy"), null,
    "aria-busy остался на скрытой поверхности");
  assert.ok(cardsMain.classList.contains("is-layout-zooming-in"),
    "новая поверхность не получила is-layout-zooming-in");
  assert.strictEqual(cardsMain.getAttribute("aria-busy"), "true",
    "новая поверхность не помечена aria-busy");
  assert.ok(/px$/.test(cardsMain.style.getPropertyValue("--mr-layout-origin-x")),
    "transform-origin новой поверхности не посчитан");

  flush(MR.layoutTransition.IN_MS + 30);

  assert.strictEqual(rootTransition(doc), false,
    "класс is-layout-transition остался на <html>");
  assert.deepStrictEqual(pendingClasses(doc), [], "остались transition-классы");
  surfaces(doc).forEach(function (node) {
    assert.strictEqual(node.getAttribute("aria-busy"), null,
      "aria-busy не снят у " + (node.id || node.className));
    assert.strictEqual(node.style.getPropertyValue("--mr-layout-origin-x"), "",
      "origin X не снят у " + (node.id || node.className));
  });
  assert.strictEqual(MR.layoutTransition.isAnimating(), false,
    "переход не завершился");
  disableCss();
});

/* --------------------------------------------------------------------------
   2. Частые клики
   -------------------------------------------------------------------------- */

test("2. быстрый возврат в фазе out не запускает вторую анимацию и не застревает", function () {
  const app = boot();
  const MR = app.MR;
  const doc = app.document;
  enableCss();

  const pultRoot = doc.querySelector("#pult-root");
  MR.store.setLayout("cards");
  flush(50);
  assert.ok(pultRoot.classList.contains("is-layout-zooming-out"),
    "предусловие: идёт фаза out");

  // Пользователь вернул прежнюю компоновку до нижней точки.
  MR.store.setLayout("console");
  assert.strictEqual(doc.documentElement.dataset.layout, "console",
    "data-layout не должен меняться в фазе out");
  assert.ok(pultRoot.classList.contains("is-layout-zooming-out"),
    "класс out снялся/перезапустился посреди фазы");

  flush(MR.layoutTransition.OUT_MS + MR.layoutTransition.HOLD_MS);
  // swap не нужен: console уже активен, поверхность плавно возвращается.
  assert.strictEqual(MR.layouts.activeId(), "console", "активный адаптер сменился");
  assert.strictEqual(doc.documentElement.dataset.layout, "console", "data-layout сменился");
  assert.ok(pultRoot.classList.contains("is-layout-zooming-in"),
    "возврат прежней поверхности не анимируется");

  flush(MR.layoutTransition.IN_MS + 30);
  assert.deepStrictEqual(pendingClasses(doc), [], "остались transition-классы");
  assert.strictEqual(rootTransition(doc), false, "остался класс is-layout-transition");
  disableCss();
});

test("3. прерывание фазы in новым переключением не оставляет scale(0.95)", function () {
  const app = boot();
  const MR = app.MR;
  const doc = app.document;
  enableCss();

  MR.store.setLayout("cards");
  flush(MR.layoutTransition.OUT_MS + MR.layoutTransition.HOLD_MS);
  const cardsMain = doc.querySelector("#main");
  const pultRoot = doc.querySelector("#pult-root");
  assert.ok(cardsMain.classList.contains("is-layout-zooming-in"),
    "предусловие: идёт фаза in");

  // Новый клик в фазе возврата: «Карточки» должны уехать обратно.
  MR.store.setLayout("console");
  assert.strictEqual(cardsMain.classList.contains("is-layout-zooming-in"), false,
    "класс in не снят при прерывании");
  assert.ok(cardsMain.classList.contains("is-layout-zooming-out"),
    "прерванная поверхность не начала out");

  flush(MR.layoutTransition.OUT_MS + MR.layoutTransition.HOLD_MS);
  assert.strictEqual(doc.documentElement.dataset.layout, "console",
    "data-layout не вернулся к «Пульту»");
  assert.strictEqual(MR.layouts.activeId(), "console", "активен не «Пульт»");
  assert.ok(pultRoot.classList.contains("is-layout-zooming-in"),
    "новая-старая поверхность не возвращается");

  flush(MR.layoutTransition.IN_MS + 30);
  assert.deepStrictEqual(pendingClasses(doc), [], "после прерывания остались классы");
  assert.strictEqual(rootTransition(doc), false, "после прерывания остался класс на <html>");
  surfaces(doc).forEach(function (node) {
    assert.strictEqual(node.style.getPropertyValue("transform"), "",
      "на поверхности остался inline transform (риск scale(0.95))");
  });
  disableCss();
});

test("3b. постороннее событие ui во время перехода не запускает второй цикл", function () {
  const app = boot();
  const MR = app.MR;
  const doc = app.document;
  enableCss();

  MR.store.setLayout("cards");
  flush(50);
  // Тема тоже эмитит «ui»; менеджер обязан не продлевать/дублировать переход.
  MR.store.setTheme("light");
  assert.strictEqual(MR.layoutTransition.isAnimating(), true,
    "переход пропал после постороннего ui");
  assert.strictEqual(doc.documentElement.dataset.layout, "console",
    "постороннее ui преждевременно сменило компоновку");

  // Таймер не должен сдвинуться на 50 мс вперёд: swap ровно на OUT_MS + HOLD_MS.
  flush(MR.layoutTransition.OUT_MS + MR.layoutTransition.HOLD_MS);
  assert.strictEqual(doc.documentElement.dataset.layout, "cards",
    "постороннее ui сдвинуло нижнюю точку перехода");
  assert.strictEqual(MR.layouts.activeId(), "cards", "«Карточки» не активировались");

  flush(MR.layoutTransition.IN_MS + 30);
  assert.deepStrictEqual(pendingClasses(doc), [], "остались классы перехода");
  disableCss();
});

/* --------------------------------------------------------------------------
   3. prefers-reduced-motion
   -------------------------------------------------------------------------- */

test("4. prefers-reduced-motion: переключение мгновенное, без классов", function () {
  const app = boot();
  const MR = app.MR;
  const doc = app.document;
  enableCss();

  const original = global.matchMedia;
  global.matchMedia = function (query) {
    if (query === "(prefers-reduced-motion: reduce)") {
      return { matches: true, addEventListener: function () {}, removeEventListener: function () {} };
    }
    return original(query);
  };
  try {
    MR.store.setLayout("cards");
    assert.strictEqual(doc.documentElement.dataset.layout, "cards",
      "reduced-motion не переключил компоновку сразу");
    assert.strictEqual(MR.layouts.activeId(), "cards", "адаптер не активировался");
    assert.strictEqual(rootTransition(doc), false,
      "reduced-motion оставил класс is-layout-transition");
    assert.deepStrictEqual(pendingClasses(doc), [],
      "reduced-motion запустил CSS-классы перехода");
    assert.strictEqual(MR.layoutTransition.isAnimating(), false,
      "reduced-motion оставил переход активным");
  } finally {
    global.matchMedia = original;
    disableCss();
  }
});

/* --------------------------------------------------------------------------
   4. Ошибка activate(): откат и чистая сцена
   -------------------------------------------------------------------------- */

test("5. ошибка activate() откатывает компоновку и снимает переход", function () {
  const app = boot();
  const MR = app.MR;
  const doc = app.document;
  enableCss();

  const cards = MR.layouts.get("cards");
  cards.activate = function () {
    throw new Error("тест: сбой активации «Карточек»");
  };

  const logged = [];
  const originalError = console.error;
  console.error = function () { logged.push(Array.prototype.join.call(arguments, " ")); };
  try {
    MR.store.setLayout("cards");
    flush(MR.layoutTransition.OUT_MS + MR.layoutTransition.HOLD_MS);
    flush(MR.layoutTransition.IN_MS + 30);
  } finally {
    console.error = originalError;
  }

  assert.strictEqual(doc.documentElement.dataset.layout, "console",
    "data-layout не откатился к «Пульту»");
  assert.strictEqual(MR.layouts.activeId(), "console", "активен не прежний адаптер");
  assert.strictEqual(MR.store.state.ui.layout, "console", "ui.layout не откатился");
  assert.deepStrictEqual(pendingClasses(doc), [], "после ошибки остались классы перехода");
  assert.strictEqual(rootTransition(doc), false, "после ошибки остался класс на <html>");
  surfaces(doc).forEach(function (node) {
    assert.strictEqual(node.getAttribute("aria-busy"), null,
      "после ошибки остался aria-busy");
  });
  assert.ok(logged.length >= 1, "ошибка activate() не залогирована");
  disableCss();
});

/* --------------------------------------------------------------------------
   5. whenIdle / isAnimating
   -------------------------------------------------------------------------- */

test("6. whenIdle в простое вызывается сразу, в переходе — после его конца", function () {
  const app = boot();
  const MR = app.MR;
  const doc = app.document;
  enableCss();

  let idleCalls = 0;
  MR.layoutTransition.whenIdle(function () { idleCalls += 1; });
  assert.strictEqual(idleCalls, 1, "whenIdle в простое не вызван сразу");

  MR.store.setLayout("cards");
  assert.strictEqual(MR.layoutTransition.isAnimating(), true,
    "переход не считается активным");
  MR.layoutTransition.whenIdle(function () {
    idleCalls += 1;
    assert.strictEqual(doc.documentElement.dataset.layout, "cards",
      "whenIdle вызван до применения компоновки");
  });
  assert.strictEqual(idleCalls, 1, "whenIdle сработал до конца перехода");

  flush(MR.layoutTransition.OUT_MS + MR.layoutTransition.HOLD_MS + MR.layoutTransition.IN_MS + 30);
  assert.strictEqual(idleCalls, 2, "whenIdle не сработал после конца перехода");
  assert.strictEqual(MR.layoutTransition.isAnimating(), false,
    "переход не завершился");
  disableCss();
});

/* --------------------------------------------------------------------------
   5b. origin по нетрансформированной геометрии и его сохранение при перехвате
   -------------------------------------------------------------------------- */

/** Приближённая геометрия #main в «Карточках» (1280×800 из _harness.js). */
function fakeCardsRect(options) {
  const natural = { left: 95, top: 69, width: 1240, height: 1323 };
  return function () {
    const inline = String(this.style.transform || "");
    const match = /scale\(([\d.]+)\)/.exec(inline);
    let scale = match ? Number(match[1]) : 1;
    if (!match && options.midIn) scale = 0.95; // имитация mid-in (класс in уже снят startOut)
    const width = natural.width * scale;
    const height = natural.height * scale;
    const left = natural.left + (natural.width - width) / 2; // масштаб вокруг центра
    const top = natural.top + (natural.height - height) / 2;
    return { x: left, y: top, left: left, top: top, width: width, height: height,
      right: left + width, bottom: top + height };
  };
}

test("origin фазы in считается до inline scale(0.95): центр видимой области, а не сжатый rect", function () {
  const app = boot();
  const MR = app.MR;
  const doc = app.document;
  enableCss();
  try {
    const cardsMain = doc.querySelector("#main");
    const options = { midIn: false };
    cardsMain.getBoundingClientRect = fakeCardsRect(options);

    MR.store.setLayout("cards");
    flush(MR.layoutTransition.OUT_MS + MR.layoutTransition.HOLD_MS);

    // 1280/2 - 95 = 545; 800/2 - 69 = 331. Старый расчёт по сжатому rect
    // (scale 0.95 вокруг центра) дал бы 514px / 298px.
    assert.strictEqual(cardsMain.style.getPropertyValue("--mr-layout-origin-x"), "545px",
      "origin X посчитан по уже сжатому rect (или не от центра вьюпорта)");
    assert.strictEqual(cardsMain.style.getPropertyValue("--mr-layout-origin-y"), "331px",
      "origin Y посчитан по уже сжатому rect (или не от центра вьюпорта)");
    assert.ok(cardsMain.classList.contains("is-layout-zooming-in"), "предусловие: идёт фаза in");
    assert.strictEqual(cardsMain.style.transform, "", "inline transform не снят после старта in");

    // Перехват фазы in новым переключением: origin не пересчитывается по сжатому rect.
    options.midIn = true;
    MR.store.setLayout("console");
    assert.ok(cardsMain.classList.contains("is-layout-zooming-out"),
      "прерванная поверхность не начала out");
    assert.strictEqual(cardsMain.style.getPropertyValue("--mr-layout-origin-x"), "545px",
      "origin X пересчитан по сжатому rect при перехвате фазы in");
    assert.strictEqual(cardsMain.style.getPropertyValue("--mr-layout-origin-y"), "331px",
      "origin Y пересчитан по сжатому rect при перехвате фазы in");
    assert.strictEqual(cardsMain.style.transform, "", "inline transform остался на поверхности");

    flush(MR.layoutTransition.OUT_MS + MR.layoutTransition.HOLD_MS);
    flush(MR.layoutTransition.IN_MS + 30);
    assert.strictEqual(MR.layoutTransition.isAnimating(), false, "переход не завершился");
    assert.deepStrictEqual(pendingClasses(doc), [], "остались transition-классы");
  } finally {
    disableCss();
  }
});

test("CSS-правило in специфичнее общего: IN_MS и ease-out не перебиваются правилом out", function () {
  const css = stripCssComments(TRANSITION_CSS);
  const generic = /html\.is-layout-transition\s+\[data-layout-surface\]\s*\{([^}]*)\}/.exec(css);
  const inRule = /html\.is-layout-transition\s+\[data-layout-surface\]\.is-layout-zooming-in\s*\{([^}]*)\}/.exec(css);
  assert.ok(generic, "нет общего правила transition для поверхностей");
  assert.ok(inRule, "нет правила in с селектором html.is-layout-transition [data-layout-surface].is-layout-zooming-in " +
    "(его специфичность (0,3,1) должна превышать общее (0,2,1))");
  // CSS-дубли должны совпадать с константами transition.js: out 240 мс, in 360 мс.
  const outConst = /const OUT_MS = (\d+);/.exec(TRANSITION_JS);
  const inConst = /const IN_MS = (\d+);/.exec(TRANSITION_JS);
  const holdConst = /const HOLD_MS = (\d+);/.exec(TRANSITION_JS);
  assert.ok(outConst && inConst && holdConst, "в transition.js не найдены OUT_MS/HOLD_MS/IN_MS");
  assert.ok(Number(holdConst[1]) >= 260, "пауза-заморозка HOLD_MS в нижней точке короче 260 мс");
  assert.ok(Number(outConst[1]) >= 420 && Number(inConst[1]) >= 720,
    "переход должен быть ещё длиннее (ожидается OUT_MS ≥ 420, HOLD_MS ≥ 260, IN_MS ≥ 720 = 1400 мс), сейчас " +
    outConst[1] + " + " + holdConst[1] + " + " + inConst[1]);
  assert.ok(new RegExp("transition-duration:\\s*var\\(--mr-layout-out-ms,\\s*" + Number(outConst[1]) + "ms\\)").test(generic[1]),
    "CSS-дубль out-длительности не совпадает с OUT_MS = " + outConst[1]);
  assert.ok(new RegExp("transition-duration:\\s*var\\(--mr-layout-in-ms,\\s*" + Number(inConst[1]) + "ms\\)").test(inRule[1]),
    "in-правило не задаёт transition-duration IN_MS = " + inConst[1]);
  assert.ok(/transition-timing-function:\s*cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)/.test(inRule[1]),
    "in-правило не задаёт ease-out кривую cubic-bezier(0.22, 1, 0.36, 1)");
  assert.ok(/transition-property:\s*transform,\s*opacity/.test(generic[1]),
    "общее правило не объявляет transition-property: transform, opacity");
  assert.ok(!/is-layout-zooming-in/.test(generic[1]),
    "общее правило не должно переопределять in-фазу");
  // Вне html.is-layout-transition правило in не задаёт длительность/кривую.
  const loose = /(?:^|\})\s*\[data-layout-surface\]\.is-layout-zooming-in\s*\{([^}]*)\}/.exec(css);
  if (loose) {
    assert.ok(!/transition-duration|transition-timing-function/.test(loose[1]),
      "запасное правило in без html не должно дублировать длительность/кривую");
  }
});

/* --------------------------------------------------------------------------
   6. Статический контракт
   -------------------------------------------------------------------------- */

function stripCssComments(text) {
  return String(text).replace(/\/\*[\s\S]*?\*\//g, "");
}

test("7. CSS: только transform/opacity, reduced-motion, overflow-x: clip не на body", function () {
  const css = stripCssComments(TRANSITION_CSS);
  assert.ok(/scale\(0\.95\)/.test(css), "пик уменьшения не scale(0.95)");
  assert.ok(/opacity:\s*0\.9/.test(css), "нет лёгкой просадки прозрачности");
  assert.ok(/transform-origin:\s*var\(--mr-layout-origin-x/.test(css),
    "transform-origin не следует за видимой областью");
  assert.ok(/cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)/.test(css),
    "нет плавной ease-out кривой");
  assert.ok(/@media\s*\(prefers-reduced-motion:\s*reduce\)/.test(css),
    "нет @media (prefers-reduced-motion: reduce)");
  assert.ok(/overflow-x:\s*clip/.test(css), "нет overflow-x: clip");
  assert.ok(!/(^|[\s,{])body[\s,{]/.test(css),
    "overflow/transform не должны вешаться на body");
  assert.ok(!/filter\s*:/.test(css), "лишний filter — анимируем только transform/opacity");
});

test("8. HTML/скрипты: поверхности помечены, transition.css/js подключены до менеджера", function () {
  assert.ok(/<main class="app-container" id="main" data-layout-surface="cards">/.test(INDEX_HTML),
    "у .app-container нет data-layout-surface=\"cards\"");
  assert.ok(/<div class="pult" id="pult-root" data-layout-surface="console">/.test(INDEX_HTML),
    "у #pult-root нет data-layout-surface=\"console\" — весь «Пульт» должен отъезжать целиком");
  assert.ok(!/<main class="pult-main" id="pult-main"[^>]*data-layout-surface/.test(INDEX_HTML),
    "data-layout-surface не должен висеть только на #pult-main: топбар/плеер/статус останутся на месте");
  assert.ok(INDEX_HTML.indexOf('href="css/layout-transition.css"') !== -1,
    "index.html не подключает css/layout-transition.css");

  const transitionAt = INDEX_HTML.indexOf('src="js/ui/layouts/transition.js"');
  const managerAt = INDEX_HTML.indexOf('src="js/ui/layouts/manager.js"');
  assert.ok(transitionAt !== -1, "index.html не подключает transition.js");
  assert.ok(managerAt !== -1, "index.html не подключает manager.js");
  assert.ok(transitionAt < managerAt, "transition.js должен грузиться до manager.js");
});

test("9. data-layout пишет только менеджер; transition без VT/второго rAF/innerHTML", function () {
  const managerCode = MANAGER_JS.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const transitionCode = TRANSITION_JS.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

  const managerWrites = (managerCode.match(/\.dataset\.layout\s*=/g) || []).length;
  assert.strictEqual(managerWrites, 1,
    "в manager.js ожидается ровно одна запись data-layout, найдено " + managerWrites);
  assert.ok(!/\.dataset\.layout\s*=/.test(transitionCode),
    "transition.js пишет data-layout (нарушает контракт менеджера)");
  assert.ok(!/setAttribute\(\s*["']data-layout["']/.test(transitionCode),
    "transition.js пишет data-layout через setAttribute");
  assert.ok(!/startViewTransition/.test(transitionCode),
    "View Transitions конфликтуют с круговой волной темы — API не используется");
  assert.ok(!/requestAnimationFrame/.test(transitionCode),
    "второй rAF запрещён (единственный цикл — visualizer/index.js)");
  assert.ok(!/innerHTML/.test(transitionCode), "innerHTML в transition.js");
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

out("");
if (failures.length) {
  out("Провалено: " + failures.length);
  failures.forEach(function (failure) {
    out("  ✗ " + failure.name + " — " + brief(failure.error));
  });
  process.exitCode = 1;
} else {
  out("OK: " + passed + " проверок");
}
