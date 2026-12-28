/**
 * tests/cards-panels.test.js — панели «Карточек»: раскладка и перетаскивание.
 * Запуск: node tests/cards-panels.test.js
 *
 * Проверяется без браузера (FakeNode-DOM из tests/_harness.js):
 *  1. дефолтная раскладка: порядок [player, views, quick, info, groups],
 *     ширины 12/8/4/8/4 (прежний вид: игрок во всю ширину, main 8 + side 4);
 *  2. hydrate/serialize: мусор и неизвестные id отбрасываются, недостающие
 *     панели дописываются, ширины валидируются; старый снимок без поля — дефолт;
 *  3. действия стора setCardsPanels/moveCardsPanel: порядок, ширина, отсутствие
 *     лишнего события, неизвестный id/мусорная ширина;
 *  4. автоупаковка planLayout: без внутренних дыр, ширины 12/8/6/4 на десктопе,
 *     6/3 на планшете, одна колонка на мобильном;
 *  5. computeInsertIndex: верх/низ/середина панели, гистерезис, одна колонка;
 *  6. resolveDropSpan: зоны указателя и верхний слот, брейкпоинты;
 *  7. init/apply: data-cards-panel, grid-row/grid-column, порядок узлов и
 *     отсутствие кнопок-ручек (Tab не упирается в панель); сохранение при
 *     перерисовке и при переносе #info-card через
 *     domHost (узел вне #main не ломает упаковку);
 *  8. жест: удержание поднимает призрак, Esc отменяет без записи в стор,
 *     drop пишет порядок/ширину одним действием;
 *  9. статический контракт: общий UI-модуль не содержит литералов компоновок,
 *     скрипт и CSS подключены в index.html в правильном порядке.
 * 10. видимость панелей (`ui.cardsPanels.hidden`): hydrate/serialize,
 *     setCardsPanelHidden, apply скрывает/возвращает и пересчитывает упаковку,
 *     команда `cards:panel-toggle` + aria-checked/disabled меню, drop на
 *     eye-off-зону, Esc над зоной, запрет скрытия последней панели.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const harness = require("./_harness");

const root = path.join(__dirname, "..");

function read(relative) {
  return fs.readFileSync(path.join(root, relative), "utf8");
}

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

/* --------------------------------------------------------------------------
   Стенд: настоящий стор + модуль панелей на разметке index.html
   -------------------------------------------------------------------------- */

const HTML = read("index.html");
const BODY_START = HTML.indexOf(">", HTML.indexOf("<body")) + 1;
const BODY_END = HTML.lastIndexOf("</body>");
const BODY = HTML.slice(BODY_START, BODY_END);

const MODULES = [
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/backgrounds.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/core/lifecycle.js",
  "js/ui/commands.js",
  "js/ui/shared/ghost-tilt.js",
  "js/ui/cards-panels.js",
];

function boot(options) {
  const opts = options || {};
  harness.installGlobals({ html: opts.html === undefined ? BODY : opts.html });
  delete global.MR;
  harness.loadModules(MODULES, { fresh: true });
  const MR = global.MR;
  MR.store.init();
  if (opts.init !== false) MR.cardsPanels.init();
  return { MR: MR, document: global.document, body: global.document.body };
}

function panelOrder(app) {
  return Array.from(app.document.querySelectorAll("[data-cards-panel]"))
    .map(function (node) { return node.getAttribute("data-cards-panel"); });
}

function panelNode(app, selector) {
  return app.document.querySelector(selector);
}

function rect(left, top, right, bottom) {
  return {
    left: left,
    top: top,
    right: right,
    bottom: bottom,
    width: right - left,
    height: bottom - top,
  };
}

function pointer(type, target, extra) {
  return Object.assign({
    type: type,
    target: target,
    button: 0,
    isPrimary: true,
    pointerId: 1,
    clientX: 100,
    clientY: 100,
    timeStamp: 0,
    cancelable: true,
    preventDefault: function () {},
    stopPropagation: function () {},
  }, extra || {});
}

/* --------------------------------------------------------------------------
   1. Дефолт
   -------------------------------------------------------------------------- */

test("1. дефолтная раскладка повторяет прежний вид (12 / 8+4 / 8+4)", function () {
  const app = boot({ init: false });
  const layout = app.MR.store.getCardsPanels();
  assert.deepStrictEqual(layout.order, ["player", "views", "quick", "info", "groups"],
    "порядок панелей по умолчанию не совпал");
  assert.deepStrictEqual(layout.spans, {
    player: 12, views: 8, quick: 4, info: 8, groups: 4,
  }, "ширины панелей по умолчанию не совпали");

  const plan = app.MR.cardsPanels.planLayout(layout, app.MR.cardsPanels.breakpointFor(1440));
  assert.deepStrictEqual(plan.rows, [
    [{ id: "player", span: 12 }],
    [{ id: "views", span: 8 }, { id: "quick", span: 4 }],
    [{ id: "info", span: 8 }, { id: "groups", span: 4 }],
  ], "дефолтная упаковка не даёт игрока на всю ширину и две колонки 8+4");
});

/* --------------------------------------------------------------------------
   2. Hydrate / serialize / валидация
   -------------------------------------------------------------------------- */

test("2. hydrate отбрасывает мусор и дописывает недостающие панели", function () {
  const app = boot({ init: false });
  app.MR.store.hydrate({
    ui: {
      cardsPanels: {
        order: ["groups", "unknown", "groups", null, 42],
        spans: { groups: 6, player: "12", views: 99, info: 3, nope: 12 },
      },
    },
  });

  const layout = app.MR.store.getCardsPanels();
  assert.strictEqual(layout.order[0], "groups", "явно указанная панель не стала первой");
  assert.strictEqual(layout.order.length, 5, "в порядке не ровно 5 панелей");
  assert.strictEqual(new Set(layout.order).size, 5, "в порядке остались дубли/мусор");
  ["player", "views", "quick", "info", "groups"].forEach(function (id) {
    assert.ok(layout.order.indexOf(id) !== -1, "потеряна панель " + id);
  });
  assert.strictEqual(layout.spans.groups, 6, "валидная ширина groups потерялась");
  assert.strictEqual(layout.spans.player, 12, "нечисловая ширина player не откатилась к дефолту");
  assert.strictEqual(layout.spans.views, 8, "недопустимая ширина views не откатилась к дефолту");
  assert.strictEqual(layout.spans.info, 3, "валидная ширина info (3) потерялась");
});

test("3. снимок без поля cardsPanels получает дефолт, serialize сохраняет раскладку", function () {
  const app = boot({ init: false });
  app.MR.store.hydrate({ ui: { layout: "cards" } });
  assert.deepStrictEqual(app.MR.store.getCardsPanels().order,
    ["player", "views", "quick", "info", "groups"],
    "старый снимок без cardsPanels не получил дефолт");

  app.MR.store.moveCardsPanel("groups", 0, 6);
  const snapshot = app.MR.store.serialize();
  assert.deepStrictEqual(snapshot.ui.cardsPanels.order,
    ["groups", "player", "views", "quick", "info"],
    "serialize не сохранил новый порядок");
  assert.strictEqual(snapshot.ui.cardsPanels.spans.groups, 6, "serialize не сохранил ширину");

  const reloaded = boot({ init: false });
  reloaded.MR.store.hydrate(JSON.parse(JSON.stringify(snapshot)));
  assert.deepStrictEqual(reloaded.MR.store.getCardsPanels().order,
    snapshot.ui.cardsPanels.order,
    "hydrate не восстановил порядок из снимка");
  assert.strictEqual(reloaded.MR.store.getCardsPanels().spans.groups, 6,
    "hydrate не восстановил ширину из снимка");
});

/* --------------------------------------------------------------------------
   3. Действия стора
   -------------------------------------------------------------------------- */

test("4. setCardsPanels: частичный патч, валидация и отсутствие лишнего события", function () {
  const app = boot({ init: false });
  let events = 0;
  app.MR.store.on("ui", function () { events += 1; });

  const layout = app.MR.store.setCardsPanels({
    order: ["views", "player"],
    spans: { views: 6, quick: 99 },
  });
  assert.deepStrictEqual(layout.order, ["views", "player", "quick", "info", "groups"],
    "недостающие панели не дописаны в конец");
  assert.strictEqual(layout.spans.views, 6, "валидная ширина не применилась");
  assert.strictEqual(layout.spans.quick, 4, "мусорная ширина изменила панель");
  assert.strictEqual(events, 1, "изменение раскладки не опубликовало ровно одно событие ui");

  app.MR.store.setCardsPanels({ order: layout.order, spans: layout.spans });
  assert.strictEqual(events, 1, "повторная запись той же раскладки дала лишнее событие ui");
});

test("5. moveCardsPanel: index — позиция в списке без перемещаемой панели", function () {
  const app = boot({ init: false });
  const store = app.MR.store;

  assert.deepStrictEqual(store.moveCardsPanel("groups", 0).order,
    ["groups", "player", "views", "quick", "info"], "перенос в начало не сработал");
  assert.deepStrictEqual(store.moveCardsPanel("groups", 4).order,
    ["player", "views", "quick", "info", "groups"], "перенос в конец не сработал");
  assert.strictEqual(store.moveCardsPanel("groups", 0, 12).spans.groups, 12,
    "ширина при переносе не применилась");
  assert.strictEqual(store.moveCardsPanel("nope", 0), null, "неизвестный id не отклонён");
  assert.strictEqual(store.moveCardsPanel("player", 99).order[4], "player",
    "индекс за границей не прижат к концу");

  const before = store.getCardsPanels();
  store.moveCardsPanel("groups", 3, 7);
  const after = store.getCardsPanels();
  assert.strictEqual(after.spans.groups, before.spans.groups,
    "недопустимая ширина 7 изменила панель");
});

/* --------------------------------------------------------------------------
   4. Автоупаковка и брейкпоинты
   -------------------------------------------------------------------------- */

function assertNoInternalHoles(plan, cols, label) {
  plan.rows.forEach(function (row, index) {
    const sum = row.reduce(function (total, item) { return total + item.span; }, 0);
    assert.ok(sum <= cols, label + ": строка " + index + " шире сетки");
    if (index < plan.rows.length - 1) {
      assert.strictEqual(sum, cols, label + ": внутренняя дыра в строке " + index);
    }
  });
}

test("6. planLayout не оставляет внутренних дыр на любом порядке", function () {
  const app = boot({ init: false });
  const cards = app.MR.cardsPanels;
  const orders = [
    ["player", "views", "quick", "info", "groups"],
    ["player", "info", "views", "quick", "groups"],
    ["views", "player", "groups", "quick", "info"],
    ["quick", "groups", "player", "views", "info"],
  ];

  orders.forEach(function (order) {
    const layout = {
      order: order,
      spans: { player: 12, views: 8, quick: 4, info: 8, groups: 4 },
    };
    const plan = cards.planLayout(layout, cards.breakpointFor(1440));
    assertNoInternalHoles(plan, 12, "desktop " + order.join(">"));
    plan.positions.forEach(function (position) {
      assert.ok([12, 8, 6, 4].indexOf(position.span) !== -1,
        "desktop: недопустимая ширина " + position.span);
      assert.ok(position.col + position.span <= 12, "desktop: панель выходит за сетку");
    });
    assert.strictEqual(plan.positions.length, 5, "desktop: потеряна панель");
  });
});

test("7. брейкпоинты: планшет 6 колонок, мобильный — одна", function () {
  const app = boot({ init: false });
  const cards = app.MR.cardsPanels;
  const layout = app.MR.store.getCardsPanels();

  const tablet = cards.planLayout(layout, cards.breakpointFor(900));
  assertNoInternalHoles(tablet, 6, "tablet");
  tablet.positions.forEach(function (position) {
    assert.ok(position.span === 6 || position.span === 3,
      "tablet: ширина вне набора 6/3 — " + position.span);
  });

  const mobile = cards.planLayout(layout, cards.breakpointFor(600));
  assert.strictEqual(mobile.positions.length, 5, "mobile: потеряна панель");
  mobile.positions.forEach(function (position) {
    assert.strictEqual(position.span, 1, "mobile: панель не на всю ширину");
  });
  assert.strictEqual(mobile.rows.length, 5, "mobile: панели не перестроились в 5 строк");
});

/* --------------------------------------------------------------------------
   5–6. Чистые расчёты drop
   -------------------------------------------------------------------------- */

test("8. computeInsertIndex: четверти панели, гистерезис и одна колонка", function () {
  const app = boot({ init: false });
  const cards = app.MR.cardsPanels;
  const slots = [
    { id: "a", rect: rect(0, 0, 500, 100) },
    { id: "b", rect: rect(0, 120, 500, 220) },
  ];

  assert.strictEqual(cards.computeInsertIndex(slots, 250, 10), 0,
    "верх первой панели должен вставлять перед ней");
  assert.strictEqual(cards.computeInsertIndex(slots, 250, 90), 1,
    "низ первой панели должен вставлять после неё");
  assert.strictEqual(cards.computeInsertIndex(slots, 120, 50), 0,
    "середина слева должна вставлять перед панелью");
  assert.strictEqual(cards.computeInsertIndex(slots, 400, 50), 1,
    "середина справа должна вставлять после панели");
  assert.strictEqual(cards.computeInsertIndex(slots, 250, 130), 1,
    "верх второй панели должен вставлять перед ней");
  assert.strictEqual(cards.computeInsertIndex(slots, 250, 300), 2,
    "ниже последней панели — вставка в конец");
  assert.strictEqual(cards.computeInsertIndex(slots, 250, 179, { currentIndex: 1, margin: 10 }), 1,
    "гистерезис не удержал текущий слот");
  assert.strictEqual(cards.computeInsertIndex(slots, 400, 40, { singleColumn: true }), 0,
    "на одной колонке верх панели должен вставлять перед ней");
  assert.strictEqual(cards.computeInsertIndex(slots, 400, 80, { singleColumn: true }), 1,
    "на одной колонке низ панели должен вставлять после неё");
});

test("9. resolveDropSpan: верхний слот, трети и зеркальные стороны", function () {
  const app = boot({ init: false });
  const cards = app.MR.cardsPanels;
  const desktop = cards.breakpointFor(1440);
  const tablet = cards.breakpointFor(900);
  const mobile = cards.breakpointFor(600);
  const after = { side: "after" };
  const before = { side: "before" };

  assert.strictEqual(cards.resolveDropSpan(0, desktop, 0.9, after), 12,
    "верхний слот должен становиться полноширинным");
  assert.strictEqual(cards.resolveDropSpan(0, desktop, 0.1, before), 12,
    "верхний слот не зависит от стороны вставки");

  // Панель справа от соседа: ближе к соседу (левее) — уже, дальше (правее) — шире.
  assert.strictEqual(cards.resolveDropSpan(2, desktop, 0.1, after), 4,
    "панель справа от соседа: левая треть должна давать 4");
  assert.strictEqual(cards.resolveDropSpan(2, desktop, 0.5, after), 6,
    "центр должен давать 6/6");
  assert.strictEqual(cards.resolveDropSpan(2, desktop, 0.9, after), 8,
    "панель справа от соседа: правая треть должна давать 8");

  // Панель слева от соседа — зеркально: ближе к соседу (правее) — уже.
  assert.strictEqual(cards.resolveDropSpan(2, desktop, 0.1, before), 8,
    "панель слева от соседа: дальний левый край должен давать 8");
  assert.strictEqual(cards.resolveDropSpan(2, desktop, 0.5, before), 6,
    "центр слева от соседа тоже должен давать 6/6");
  assert.strictEqual(cards.resolveDropSpan(2, desktop, 0.9, before), 4,
    "панель слева от соседа: ближняя правая треть должна давать 4");

  // Границы третей остаются в центральной зоне, без «провала» в узкую.
  assert.strictEqual(cards.resolveDropSpan(1, desktop, 1 / 3, after), 6,
    "граница левой трети не должна давать 4");
  assert.strictEqual(cards.resolveDropSpan(1, desktop, 2 / 3, after), 6,
    "граница правой трети не должна давать 8");

  assert.strictEqual(cards.resolveDropSpan(1, tablet, 0.1, after), 3,
    "планшет: у соседа слева — узкая половина");
  assert.strictEqual(cards.resolveDropSpan(1, tablet, 0.5, after), 6,
    "планшет: центр — полная строка");
  assert.strictEqual(cards.resolveDropSpan(1, tablet, 0.9, after), 6,
    "планшет: дальний край — полная строка");
  assert.strictEqual(cards.resolveDropSpan(1, tablet, 0.1, before), 6,
    "планшет слева от соседа: дальний край — полная строка");
  assert.strictEqual(cards.resolveDropSpan(1, tablet, 0.9, before), 3,
    "планшет слева от соседа: у соседа справа — узкая половина");
  assert.strictEqual(cards.resolveDropSpan(1, mobile, 0.5, after), 1,
    "мобильный — одна колонка");
  assert.strictEqual(cards.resolveDropSpan(1, mobile, 0.9, before), 1,
    "мобильный не зависит от стороны вставки");
});

test("9a. resolveInsertion: сторона вставки и сценарии «справа/слева от соседа»", function () {
  const app = boot({ init: false });
  const cards = app.MR.cardsPanels;
  const desktop = cards.breakpointFor(1440);
  const slots = [
    { id: "a", rect: rect(0, 0, 500, 100) },
    { id: "b", rect: rect(0, 120, 500, 220) },
  ];

  assert.deepStrictEqual(cards.resolveInsertion(slots, 120, 50),
    { index: 0, side: "before" }, "левая половина панели — вставка перед ней");
  assert.deepStrictEqual(cards.resolveInsertion(slots, 400, 50),
    { index: 1, side: "after" }, "правая половина панели — вставка после неё");
  assert.deepStrictEqual(cards.resolveInsertion(slots, 250, 10),
    { index: 0, side: "before" }, "верхняя четверть — вставка перед панелью");
  assert.deepStrictEqual(cards.resolveInsertion(slots, 250, 90),
    { index: 1, side: "after" }, "нижняя четверть — вставка после панели");
  assert.deepStrictEqual(cards.resolveInsertion(slots, 250, 300),
    { index: 2, side: "after" }, "ниже последней панели — в конец");
  assert.deepStrictEqual(cards.resolveInsertion(slots, 250, 130, { currentIndex: 1, margin: 10 }),
    { index: 1, side: "before" }, "гистерезис удерживает сторону и индекс");

  // Панель справа от соседа: сторона after, ширина растёт вправо.
  const pair = [
    { id: "left", rect: rect(0, 0, 420, 120) },
    { id: "right", rect: rect(460, 0, 900, 120) },
  ];
  const rightOfLeft = cards.resolveInsertion(pair, 430, 60);
  assert.deepStrictEqual(rightOfLeft, { index: 1, side: "after" },
    "панель между соседями определяется справа от левого");
  assert.strictEqual(cards.resolveDropSpan(rightOfLeft.index, desktop, 0.1,
    { side: rightOfLeft.side }), 4,
    "справа от соседа: ближе к нему — уже");
  assert.strictEqual(cards.resolveDropSpan(rightOfLeft.index, desktop, 0.9,
    { side: rightOfLeft.side }), 8,
    "справа от соседа: дальше — шире");

  // Панель слева от соседа: сторона before, ширина растёт влево.
  const leftOfRight = cards.resolveInsertion(pair, 450, 60);
  assert.deepStrictEqual(leftOfRight, { index: 1, side: "before" },
    "панель перед правым соседом определяется слева от него");
  assert.strictEqual(cards.resolveDropSpan(leftOfRight.index, desktop, 0.1,
    { side: leftOfRight.side }), 8,
    "слева от соседа: дальше влево — шире");
  assert.strictEqual(cards.resolveDropSpan(leftOfRight.index, desktop, 0.9,
    { side: leftOfRight.side }), 4,
    "слева от соседа: ближе к нему — уже");
});

test("9b. planLayout: выбранная при drop ширина не откатывается упаковщиком", function () {
  const app = boot({ init: false });
  const cards = app.MR.cardsPanels;
  const desktop = cards.breakpointFor(1440);
  const base = { player: 12, views: 8, quick: 4, info: 8, groups: 4 };
  const order = ["player", "views", "quick", "info", "groups"];

  function spanOf(plan, id) {
    const found = plan.positions.filter(function (position) { return position.id === id; })[0];
    return found ? found.span : null;
  }

  const quick8 = cards.planLayout({
    order: order,
    spans: Object.assign({}, base, { quick: 8 }),
  }, desktop, { pin: "quick" });
  assert.strictEqual(spanOf(quick8, "quick"), 8,
    "упаковщик вернул drag-панели ширину 4 вместо выбранных 8");
  assertNoInternalHoles(quick8, 12, "pin quick 8");

  const info6 = cards.planLayout({
    order: ["player", "views", "info", "quick", "groups"],
    spans: Object.assign({}, base, { info: 6 }),
  }, desktop, { pin: "info" });
  assert.strictEqual(spanOf(info6, "info"), 6,
    "упаковщик вернул drag-панели ширину 4 вместо выбранных 6");
  assertNoInternalHoles(info6, 12, "pin info 6");

  const groups8 = cards.planLayout({
    order: ["player", "views", "quick", "groups", "info"],
    spans: Object.assign({}, base, { groups: 8 }),
  }, desktop, { pin: "groups" });
  assert.strictEqual(spanOf(groups8, "groups"), 8,
    "упаковщик вернул drag-панели ширину 4 вместо выбранных 8");
  assertNoInternalHoles(groups8, 12, "pin groups 8");
});

/* --------------------------------------------------------------------------
   7. DOM: применение, перерисовка, перенос #info-card
   -------------------------------------------------------------------------- */

test("10. init/apply: data-атрибуты, сеточные позиции и отсутствие ручек", function () {
  const app = boot();
  const nodes = app.document.querySelectorAll("[data-cards-panel]");
  assert.strictEqual(nodes.length, 5, "не все панели получили data-cards-panel");
  assert.deepStrictEqual(panelOrder(app), ["player", "views", "quick", "info", "groups"],
    "порядок узлов в DOM не совпал с раскладкой");

  nodes.forEach(function (node) {
    assert.ok(node.classList.contains("cards-panel"), "панель без класса cards-panel");
    assert.notStrictEqual(node.style.gridRow, "", "grid-row не должен быть пустым");
    assert.ok(node.style.gridColumn.indexOf("span") !== -1, "нет grid-column span");
    assert.strictEqual(node.querySelector(".cards-panel__handle"), null,
      "у панели появилась кнопка-ручка");
    assert.strictEqual(node.querySelector(".cards-panel__grip"), null,
      "у панели появилась иконка-грип ручки");
  });
  assert.strictEqual(app.document.querySelectorAll(".cards-panel__handle").length, 0,
    "в Tab-порядке осталась несуществующая цель перетаскивания");

  const player = panelNode(app, ".player-card");
  assert.strictEqual(player.style.gridRow, "1", "плеер не в первой строке");
  assert.strictEqual(player.style.gridColumn, "1 / span 12", "плеер не на всю ширину");
  const quick = panelNode(app, ".quick-card");
  assert.strictEqual(quick.style.gridColumn, "9 / span 4", "quick не в боковой колонке");
});

test("11. перерисовка и перенос #info-card не ломают раскладку", function () {
  const app = boot();
  const root = app.document.querySelector("#main");
  const info = panelNode(app, "#info-card");

  app.MR.store.setCardsPanels({ order: ["groups", "player", "views", "quick", "info"] });
  assert.deepStrictEqual(panelOrder(app), ["groups", "player", "views", "quick", "info"],
    "порядок узлов не обновился по событию ui");

  info.remove();
  app.body.appendChild(info);
  assert.doesNotThrow(function () { app.MR.cardsPanels.apply(); },
    "apply упал при отсутствии #info-card");
  assert.deepStrictEqual(Array.from(root.querySelectorAll("[data-cards-panel]"))
    .map(function (node) { return node.getAttribute("data-cards-panel"); }),
  ["groups", "player", "views", "quick"],
    "отсутствующая панель не исключена из упаковки");

  root.appendChild(info);
  app.MR.cardsPanels.apply();
  assert.deepStrictEqual(panelOrder(app), ["groups", "player", "views", "quick", "info"],
    "вернувшаяся панель не встала на своё место");
  assert.strictEqual(panelNode(app, "#info-card").style.gridRow, "3",
    "вернувшаяся панель получила неверную строку");
});

/* --------------------------------------------------------------------------
   8. Жест
   -------------------------------------------------------------------------- */

function installRects(app) {
  const map = {
    ".player-card": rect(0, 0, 900, 200),
    ".views-card": rect(0, 220, 560, 700),
    ".quick-card": rect(580, 220, 900, 520),
    "#info-card": rect(0, 720, 560, 900),
    ".groups-card": rect(580, 720, 900, 900),
  };
  Object.keys(map).forEach(function (selector) {
    panelNode(app, selector).getBoundingClientRect = function () { return map[selector]; };
  });
}

/** Разбирает translate3d оболочки и transform-origin 3D-слоя призрака. */
function ghostAnchor(app) {
  const ghost = app.document.querySelector(".reorder-ghost--panel");
  assert.ok(ghost, "призрак панели не найден");
  const float = ghost.querySelector(".reorder-ghost__float");
  assert.ok(float, "у призрака нет 3D-слоя .reorder-ghost__float");
  const translate = /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(ghost.style.transform);
  const origin = /(-?[\d.]+)px\s+(-?[\d.]+)px/.exec(float.style.transformOrigin);
  assert.ok(translate, "у призрака нет translate3d: " + ghost.style.transform);
  assert.ok(origin, "не разобрали transform-origin: " + float.style.transformOrigin);
  return {
    ghost: ghost,
    float: float,
    left: Number(translate[1]),
    top: Number(translate[2]),
    anchorX: Number(origin[1]),
    anchorY: Number(origin[2]),
  };
}

function assertAnchorUnderPointer(app, x, y, label) {
  const parts = ghostAnchor(app);
  assert.ok(Math.abs(parts.left + parts.anchorX - x) <= 1.01,
    label + ": anchor оторван от курсора по X (" + (parts.left + parts.anchorX) + " ≠ " + x + ")");
  assert.ok(Math.abs(parts.top + parts.anchorY - y) <= 1.01,
    label + ": anchor оторван от курсора по Y (" + (parts.top + parts.anchorY) + " ≠ " + y + ")");
  return parts;
}

test("12. удержание поднимает призрак, Esc отменяет без записи в стор", function () {
  const app = boot();
  installRects(app);
  const player = panelNode(app, ".player-card");
  const layoutBefore = app.MR.store.getCardsPanels();

  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  assert.strictEqual(app.MR.cardsPanels.isBusy(), true, "жест не подготовился");
  harness.flushTimers(450);
  assert.strictEqual(app.MR.cardsPanels.isDragging(), true, "удержание не подняло панель");
  assert.ok(app.document.querySelector(".reorder-ghost--panel"), "призрак панели не создан");
  assert.ok(player.classList.contains("is-panel-dragging"), "исходная панель не скрыта");
  assert.ok(app.document.querySelector(".cards-panel-gap"), "щель не создана");

  app.document.dispatchEvent({
    type: "keydown", key: "Escape", ctrlKey: false, metaKey: false,
    preventDefault: function () {}, stopPropagation: function () {},
  });
  assert.strictEqual(app.MR.cardsPanels.isBusy(), false, "Esc не завершил жест");
  assert.deepStrictEqual(app.MR.store.getCardsPanels(), layoutBefore,
    "отмена жеста изменила раскладку");
  assert.strictEqual(panelNode(app, ".player-card").classList.contains("is-panel-dragging"), false,
    "исходная панель осталась скрытой после отмены");
});

test("13. drop пишет порядок и ширину одним действием", function () {
  const app = boot();
  installRects(app);
  const groups = panelNode(app, ".groups-card");
  let events = 0;
  app.MR.store.on("ui", function () { events += 1; });

  groups.dispatchEvent(pointer("pointerdown", groups, { clientX: 700, clientY: 800 }));
  harness.flushTimers(450);
  assert.strictEqual(app.MR.cardsPanels.isDragging(), true, "жест не начался");

  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 200, clientY: 20, timeStamp: 32,
  }));
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 200, clientY: 20, timeStamp: 48,
  }));

  const layout = app.MR.store.getCardsPanels();
  assert.strictEqual(layout.order[0], "groups", "drop не перенёс панель в начало");
  assert.strictEqual(layout.spans.groups, 12, "drop в верхний слот не дал ширину 12");
  assert.strictEqual(events, 1, "drop должен писать в стор ровно одним действием");
  assert.deepStrictEqual(panelOrder(app), layout.order, "DOM не совпал с новым порядком");
});

test("13a. drop справа от соседа: предпросмотр, ширина и reload совпадают", function () {
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const store = app.MR.store;
  app.document.querySelector("#main").getBoundingClientRect = function () {
    return rect(0, 0, 900, 1000);
  };

  const groups = panelNode(app, ".groups-card");
  let events = 0;
  store.on("ui", function () { events += 1; });

  groups.dispatchEvent(pointer("pointerdown", groups, { clientX: 700, clientY: 800 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест не начался");

  // 520 из 900 — центр сетки; панель встаёт справа от views.
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 520, clientY: 300, timeStamp: 32,
  }));
  const meta = app.document.querySelector(".reorder-ghost__meta-text");
  assert.ok(meta && /Ширина 6 из 12/.test(meta.textContent),
    "призрак не показал ширину центра: " + (meta && meta.textContent));
  assert.ok(/span 6$/.test(groups.style.gridColumn),
    "предпросмотр не поставил ширину 6: " + groups.style.gridColumn);

  const layoutBeforeDrop = store.getCardsPanels();
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 520, clientY: 300, timeStamp: 48,
  }));
  const layout = store.getCardsPanels();
  assert.strictEqual(events, 1, "drop должен писать в стор ровно одним действием");
  assert.strictEqual(layout.spans.groups, 6, "drop не сохранил выбранную ширину 6");
  assert.ok(/span 6$/.test(panelNode(app, ".groups-card").style.gridColumn),
    "итоговая ширина панели не совпала с предпросмотром");
  assert.ok(layoutBeforeDrop.spans.groups !== 6, "сценарий не изменил ширину groups");

  // Повторное применение (как после reload) не должно «перепаковать» обратно.
  cards.apply();
  assert.ok(/span 6$/.test(panelNode(app, ".groups-card").style.gridColumn),
    "apply() вернул панели другую ширину после drop");
});

/* --------------------------------------------------------------------------
   9. Статический контракт
   -------------------------------------------------------------------------- */

test("14. общий UI-модуль не знает названий компоновок", function () {
  const source = read("js/ui/cards-panels.js");
  const forbidden = /MR\.pult\.|["']console["']|["']cards["']|dataset\.layout/;
  assert.strictEqual(forbidden.test(source), false,
    "js/ui/cards-panels.js содержит литерал/признак компоновки");
});

test("15. index.html подключает CSS и скрипты в правильном порядке", function () {
  const html = read("index.html");
  const cardsCss = html.indexOf('href="css/layouts/cards.css"');
  const panelsCss = html.indexOf('href="css/layouts/cards-panels.css"');
  const reorderCss = html.indexOf('href="css/reorder.css"');
  assert.ok(cardsCss !== -1 && reorderCss !== -1 && panelsCss !== -1, "нет ссылок на CSS панелей");
  assert.ok(panelsCss > reorderCss, "cards-panels.css должен идти после reorder.css");
  assert.ok(panelsCss < html.indexOf('href="css/layouts/console.css"'),
    "cards-panels.css должен идти до console.css");

  const tilt = html.indexOf('src="js/ui/shared/ghost-tilt.js"');
  const reorder = html.indexOf('src="js/ui/reorder.js"');
  const panels = html.indexOf('src="js/ui/cards-panels.js"');
  assert.ok(tilt !== -1 && reorder !== -1 && panels !== -1, "нет скриптов панелей");
  assert.ok(tilt < reorder, "ghost-tilt.js должен идти до reorder.js");
  assert.ok(reorder < panels, "cards-panels.js должен идти после reorder.js");
});

test("16. общая пружина наклона: скорость доворачивает, остановка возвращает", function () {
  const app = boot({ init: false });
  const tilt = app.MR.ghostTilt;
  assert.ok(tilt && typeof tilt.step === "function", "MR.ghostTilt.step не экспортирован");

  const state = {
    velX: 1, velY: 0.5,
    tiltX: 0, tiltY: 0, tiltZ: 0,
    tiltVX: 0, tiltVY: 0, tiltVZ: 0,
    wantTiltX: 0, wantTiltY: 0, wantTiltZ: 0,
  };
  for (let i = 0; i < 30; i += 1) tilt.step(state, 1 / 60, { max: 40, zMax: 12 });
  assert.ok(state.tiltY > 3, "движение вправо не дало наклона по Y");
  assert.ok(state.tiltZ > 1, "движение вправо не развернуло стороны (rotateZ)");
  assert.ok(state.tiltX < -1, "движение вниз не дало наклона по X");

  state.velX = 0;
  state.velY = 0;
  for (let i = 0; i < 240; i += 1) tilt.step(state, 1 / 60, { max: 40, zMax: 12 });
  assert.ok(Math.abs(state.tiltX) < 0.5 && Math.abs(state.tiltY) < 0.5 && Math.abs(state.tiltZ) < 0.5,
    "после остановки пружина не вернула наклон в нейтраль");

  const reorder = read("js/ui/reorder.js");
  assert.ok(/MR\.ghostTilt\.step\(/.test(reorder), "reorder.js не использует общую пружину");
});

test("17. drop озвучивает позицию и не оставляет ручек и потерянного фокуса", function () {
  const app = boot();
  installRects(app);
  const player = panelNode(app, ".player-card");
  const focusTarget = app.document.querySelector('[data-command="stations:view"]');
  assert.ok(focusTarget, "в «Станциях и разделах» нет кнопки для проверки фокуса");
  focusTarget.focus();
  assert.strictEqual(app.document.activeElement, focusTarget, "кнопка не получила фокус");

  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  harness.flushTimers(450);
  assert.strictEqual(app.MR.cardsPanels.isDragging(), true, "жест не начался");

  // Отпускание в верхней части «Быстрых действий» ставит плеер вторым.
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 700, clientY: 280, timeStamp: 32,
  }));
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 700, clientY: 280, timeStamp: 48,
  }));

  const layout = app.MR.store.getCardsPanels();
  assert.deepStrictEqual(layout.order, ["views", "player", "quick", "info", "groups"],
    "drop не переставил панель на одну позицию вниз");
  assert.deepStrictEqual(panelOrder(app), layout.order, "DOM не совпал с новым порядком");
  assert.strictEqual(app.document.querySelector(".cards-panel__handle"), null,
    "после drop появилась кнопка-ручка");
  assert.strictEqual(app.document.activeElement, focusTarget,
    "фокус после drop потерялся");

  harness.flushTimers(40);
  const live = app.document.getElementById("cards-panels-live");
  assert.ok(live, "нет живой области #cards-panels-live");
  assert.ok(/Плеер: позиция 2 из 5/.test(live.textContent),
    "живая область не озвучила позицию: " + live.textContent);
});

/* --------------------------------------------------------------------------
   10. Видимость панелей: hidden, команда и eye-off-зона
   -------------------------------------------------------------------------- */

test("18. hidden: hydrate/serialize, мусор и старый снимок без поля", function () {
  const app = boot({ init: false });
  app.MR.store.hydrate({
    ui: { cardsPanels: { hidden: ["groups", "nope", 42, "groups", null] } },
  });
  assert.deepStrictEqual(app.MR.store.getCardsPanels().hidden, ["groups"],
    "hidden не отбросил мусор/дубли/неизвестные id");

  app.MR.store.hydrate({ ui: {} });
  assert.deepStrictEqual(app.MR.store.getCardsPanels().hidden, [],
    "старый снимок без hidden не получил пустой массив");

  app.MR.store.hydrate({ ui: { cardsPanels: { hidden: ["views"] } } });
  app.MR.store.setCardsPanels({ order: app.MR.store.getCardsPanels().order });
  assert.deepStrictEqual(app.MR.store.getCardsPanels().hidden, ["views"],
    "частичный патч без hidden сбросил скрытые панели");

  app.MR.store.setCardsPanelHidden("quick", true);
  const snapshot = app.MR.store.serialize();
  assert.deepStrictEqual(snapshot.ui.cardsPanels.hidden, ["views", "quick"],
    "serialize не сохранил hidden");

  const reloaded = boot({ init: false });
  reloaded.MR.store.hydrate(JSON.parse(JSON.stringify(snapshot)));
  assert.deepStrictEqual(reloaded.MR.store.getCardsPanels().hidden, ["views", "quick"],
    "hydrate не восстановил hidden из снимка");

  reloaded.MR.store.hydrate({ ui: { cardsPanels: { hidden: "views" } } });
  assert.deepStrictEqual(reloaded.MR.store.getCardsPanels().hidden, [],
    "невалидный hidden (строка) не откатился к пустому массиву");
});

test("19. setCardsPanelHidden: валидация id и событие только при изменении", function () {
  const app = boot({ init: false });
  const store = app.MR.store;
  let events = 0;
  store.on("ui", function () { events += 1; });

  const hidden = store.setCardsPanelHidden("groups", true);
  assert.deepStrictEqual(hidden.hidden, ["groups"], "панель не скрылась");
  assert.strictEqual(events, 1, "скрытие не опубликовало ровно одно событие ui");

  store.setCardsPanelHidden("groups", true);
  assert.strictEqual(events, 1, "повторное скрытие дало лишнее событие");

  assert.strictEqual(store.setCardsPanelHidden("nope", true), null,
    "неизвестный id не отклонён");
  assert.strictEqual(events, 1, "неизвестный id изменил состояние");

  const shown = store.setCardsPanelHidden("groups", false);
  assert.deepStrictEqual(shown.hidden, [], "панель не вернулась");
  assert.strictEqual(events, 2, "возврат панели не опубликовал событие ui");
});

test("20. apply скрывает/возвращает панель и пересчитывает упаковку", function () {
  const app = boot();
  const store = app.MR.store;
  const cards = app.MR.cardsPanels;
  const quick = panelNode(app, ".quick-card");

  store.setCardsPanelHidden("quick", true);
  assert.strictEqual(quick.hidden, true, "скрытая панель не получила hidden");
  assert.strictEqual(quick.style.gridRow, "", "у скрытой панели остался grid-row");
  assert.strictEqual(quick.style.gridColumn, "", "у скрытой панели остался grid-column");
  assert.strictEqual(quick.querySelector(".cards-panel__handle"), null,
    "у скрытой панели появилась кнопка-ручка");

  const layout = store.getCardsPanels();
  const plan = cards.planLayout({ order: layout.order, spans: layout.spans, hidden: layout.hidden },
    cards.breakpointFor(1280));
  plan.positions.forEach(function (position) {
    const selector = {
      player: ".player-card", views: ".views-card", info: "#info-card", groups: ".groups-card",
    }[position.id];
    const node = panelNode(app, selector);
    assert.strictEqual(node.style.gridRow, String(position.row + 1),
      "упаковка не пересчиталась для " + position.id);
  });

  store.setCardsPanelHidden("quick", false);
  assert.strictEqual(quick.hidden, false, "панель не вернулась");
  assert.strictEqual(quick.querySelector(".cards-panel__handle"), null,
    "вернувшейся панели добавили кнопку-ручку");
  assert.notStrictEqual(quick.style.gridRow, "", "вернувшейся панели не дали grid-row");

  // Снимок/импорт может содержать все панели скрытыми — apply не падает.
  assert.doesNotThrow(function () {
    store.setCardsPanels({ hidden: ["player", "views", "quick", "info", "groups"] });
    cards.apply();
  }, "apply упал при всех скрытых панелях");
  [".player-card", ".views-card", ".quick-card", "#info-card", ".groups-card"].forEach(function (selector) {
    assert.strictEqual(panelNode(app, selector).hidden, true,
      "панель " + selector + " не скрылась при пустом #main");
  });
  store.setCardsPanels({ hidden: [] });
  assert.strictEqual(panelNode(app, ".player-card").hidden, false,
    "панели не вернулись после пустого hidden");
});

test("21. команда cards:panel-toggle и состояние чекбоксов меню", function () {
  const app = boot();
  const store = app.MR.store;
  const button = app.document.querySelector(
    '[data-command="cards:panel-toggle"][data-panel-id="quick"]'
  );
  assert.ok(button, "в меню нет переключателя панели quick");
  assert.ok(button.closest(".view-submenu__panel"),
    "переключатель панели не лежит в подменю «Интерфейс»");
  assert.ok(button.closest(".view-submenu").querySelector(".view-submenu__toggle"),
    "у подменю «Интерфейс» нет пункта-меню");
  assert.strictEqual(app.MR.commands.has("cards:panel-toggle"), true,
    "команда cards:panel-toggle не зарегистрирована");
  assert.strictEqual(button.getAttribute("aria-checked"), "true",
    "видимая панель не отмечена галочкой");

  app.MR.commands.run("cards:panel-toggle", { source: button, dataset: button.dataset });
  assert.ok(store.getCardsPanels().hidden.indexOf("quick") !== -1,
    "команда не скрыла панель");
  assert.strictEqual(button.getAttribute("aria-checked"), "false",
    "галочка меню не снялась после скрытия");
  assert.strictEqual(panelNode(app, ".quick-card").hidden, true,
    "DOM не скрыл панель по команде");

  app.MR.commands.run("cards:panel-toggle", { source: button, dataset: button.dataset });
  assert.strictEqual(store.getCardsPanels().hidden.indexOf("quick"), -1,
    "команда не вернула панель");
  assert.strictEqual(button.getAttribute("aria-checked"), "true",
    "галочка меню не вернулась");

  // Оставляем одну видимую панель: её чекбокс disabled, команда даёт info.
  ["player", "views", "info", "groups"].forEach(function (id) {
    store.setCardsPanelHidden(id, true);
  });
  assert.strictEqual(button.disabled, true,
    "чекбокс последней видимой панели не заблокирован");
  assert.strictEqual(button.getAttribute("aria-disabled"), "true",
    "нет aria-disabled у последней видимой панели");

  let notice = null;
  store.on("notice", function (payload) { notice = payload; });
  app.MR.commands.run("cards:panel-toggle", { source: button, dataset: button.dataset });
  assert.strictEqual(store.getCardsPanels().hidden.indexOf("quick"), -1,
    "последняя видимая панель всё-таки скрылась");
  assert.ok(notice && /последнюю видимую/.test(notice.message),
    "нет info-тоста о запрете скрытия последней панели");
});

test("22. drop на eye-off-зону скрывает панель без перестановки", function () {
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const store = app.MR.store;
  const player = panelNode(app, ".player-card");
  const orderBefore = store.getCardsPanels().order.slice();

  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест не начался");

  const zone = app.document.getElementById("cards-panel-hidezone");
  assert.ok(zone, "зона скрытия не создана при перетаскивании");
  harness.flushTimers(40);
  assert.ok(zone.classList.contains("is-visible"), "зона скрытия не проявилась");

  const bounds = cards.hideZoneRect(1280, 800);
  const centerX = (bounds.left + bounds.right) / 2;
  const centerY = (bounds.top + bounds.bottom) / 2;
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: centerX, clientY: centerY, timeStamp: 40,
  }));
  assert.ok(zone.classList.contains("is-hot"), "зона не подсветилась под указателем");

  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: centerX, clientY: centerY, timeStamp: 48,
  }));

  const layout = store.getCardsPanels();
  assert.ok(layout.hidden.indexOf("player") !== -1, "drop на зону не скрыл панель");
  assert.deepStrictEqual(layout.order, orderBefore,
    "drop на зону изменил порядок панелей");
  assert.strictEqual(panelNode(app, ".player-card").hidden, true,
    "DOM не скрыл панель после drop на зону");

  harness.flushTimers(40);
  const live = app.document.getElementById("cards-panels-live");
  assert.ok(live && /Панель «Плеер» скрыта\. Вернуть — Вид → Интерфейс/.test(live.textContent),
    "живая область не озвучила скрытие: " + (live && live.textContent));

  harness.flushTimers(220);
  assert.strictEqual(app.document.getElementById("cards-panel-hidezone"), null,
    "зона скрытия не убралась после drop");
});

test("23. Esc над зоной не скрывает панель; последняя панель — без зоны", function () {
  const app = boot();
  installRects(app);
  const store = app.MR.store;
  const cards = app.MR.cardsPanels;
  const groups = panelNode(app, ".groups-card");
  const orderBefore = store.getCardsPanels().order.slice();

  groups.dispatchEvent(pointer("pointerdown", groups, { clientX: 700, clientY: 800 }));
  harness.flushTimers(450);
  const bounds = cards.hideZoneRect(1280, 800);
  const centerX = (bounds.left + bounds.right) / 2;
  const centerY = (bounds.top + bounds.bottom) / 2;
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: centerX, clientY: centerY, timeStamp: 40,
  }));
  assert.strictEqual(cards.isDragging(), true, "жест прервался над зоной");

  app.document.dispatchEvent({
    type: "keydown", key: "Escape", ctrlKey: false, metaKey: false,
    preventDefault: function () {}, stopPropagation: function () {},
  });
  assert.deepStrictEqual(store.getCardsPanels().hidden, [],
    "Esc над зоной скрыл панель");
  assert.deepStrictEqual(store.getCardsPanels().order, orderBefore,
    "Esc над зоной изменил порядок");
  harness.flushTimers(220); // зона скрытия гаснет 160 мс

  // Минимум одна видимая: у последней панели зоны нет, drop её не скрывает.
  ["views", "quick", "info", "groups"].forEach(function (id) {
    store.setCardsPanelHidden(id, true);
  });
  const player = panelNode(app, ".player-card");
  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест последней панели не начался");
  assert.strictEqual(app.document.getElementById("cards-panel-hidezone"), null,
    "зона скрытия появилась для последней видимой панели");

  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 640, clientY: 720, timeStamp: 48,
  }));
  assert.strictEqual(panelNode(app, ".player-card").hidden, false,
    "drop последней панели её скрыл");
  assert.strictEqual(store.getCardsPanels().hidden.length, 4,
    "набор скрытых панелей изменился");
});

test("24. призрак панели фиксированного размера одинаков для панелей разной ширины, anchor под курсором", function () {
  const app = boot();
  installRects(app);
  global.innerWidth = 1440;
  global.innerHeight = 900;
  const cards = app.MR.cardsPanels;
  const selectors = [".player-card", ".views-card", ".quick-card", "#info-card", ".groups-card"];
  const sizes = [];

  selectors.forEach(function (selector) {
    const node = panelNode(app, selector);
    const box = node.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;

    node.dispatchEvent(pointer("pointerdown", node, { clientX: x, clientY: y }));
    harness.flushTimers(450);
    assert.strictEqual(cards.isDragging(), true, selector + ": жест не начался");

    const parts = assertAnchorUnderPointer(app, x, y, selector);
    assert.strictEqual(parts.ghost.style.width, "340px",
      selector + ": ширина призрака не 340px (исходная ширина " + box.width + ")");
    assert.strictEqual(parts.ghost.style.height, "132px",
      selector + ": высота призрака не 132px (исходная высота " + box.height + ")");
    assert.ok(parts.anchorX >= 10 && parts.anchorX <= 330,
      selector + ": anchorX вне клампа 10px");
    assert.ok(parts.anchorY >= 10 && parts.anchorY <= 122,
      selector + ": anchorY вне клампа 10px");
    assert.ok(app.document.getElementById("cards-panel-hidezone"),
      selector + ": eye-off-зона не создана");
    sizes.push(parts.ghost.style.width + "×" + parts.ghost.style.height);

    // Движение и пересчёт слота предпросмотра не меняют размер призрака
    // и не отрывают точку захвата от курсора.
    app.document.dispatchEvent(pointer("pointermove", app.document, {
      clientX: x + 12, clientY: y + 8, timeStamp: 32,
    }));
    const moved = assertAnchorUnderPointer(app, x + 12, y + 8, selector + " после движения");
    assert.strictEqual(moved.ghost.style.width, "340px",
      selector + ": ширина призрака изменилась при движении");
    assert.strictEqual(moved.ghost.style.height, "132px",
      selector + ": высота призрака изменилась при движении");

    cards.cancel();
    harness.flushTimers(220);
  });

  assert.deepStrictEqual(Array.from(new Set(sizes)), ["340px×132px"],
    "призраки панелей разной ширины получили разные размеры");

  const panelsCss = read("css/layouts/cards-panels.css");
  const hideZoneRule = /\.cards-panel-hidezone\s*\{[\s\S]*?z-index:\s*(\d+)/.exec(panelsCss);
  assert.ok(hideZoneRule && Number(hideZoneRule[1]) > 480,
    "eye-off-зона должна быть выше призрака (z-index > 480)");

  const reorderCss = read("css/reorder.css");
  const nameRule = /\.reorder-ghost__name\s*\{[^}]*\}/.exec(reorderCss);
  assert.ok(nameRule && /overflow:\s*hidden/.test(nameRule[0]) &&
    /text-overflow:\s*ellipsis/.test(nameRule[0]) &&
    /white-space:\s*nowrap/.test(nameRule[0]),
  "длинное название призрака должно обрезаться многоточием, а не вылезать");
});

test("25. на 390 призрак 260×108: anchor под курсором, размер не зависит от панели", function () {
  const app = boot();
  global.innerWidth = 390;
  global.innerHeight = 844;
  const cards = app.MR.cardsPanels;
  const mobile = {
    ".player-card": rect(16, 0, 374, 190),
    ".views-card": rect(16, 214, 374, 474),
    ".quick-card": rect(16, 498, 374, 690),
    "#info-card": rect(16, 714, 374, 900),
    ".groups-card": rect(16, 924, 374, 1100),
  };
  Object.keys(mobile).forEach(function (selector) {
    panelNode(app, selector).getBoundingClientRect = function () { return mobile[selector]; };
  });

  assert.deepStrictEqual(cards.ghostSizeFor(cards.breakpointFor(1440)),
    { width: 340, height: 132 }, "desktop-призрак не 340×132");
  assert.deepStrictEqual(cards.ghostSizeFor(cards.breakpointFor(900)),
    { width: 300, height: 120 }, "tablet-призрак не 300×120");
  assert.deepStrictEqual(cards.ghostSizeFor(cards.breakpointFor(390)),
    { width: 260, height: 108 }, "mobile-призрак не 260×108");

  const player = panelNode(app, ".player-card");
  player.dispatchEvent(pointer("pointerdown", player, { clientX: 195, clientY: 95 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "мобильный жест не начался");
  let parts = assertAnchorUnderPointer(app, 195, 95, "мобильный плеер");
  assert.strictEqual(parts.ghost.style.width, "260px", "мобильная ширина призрака не 260px");
  assert.strictEqual(parts.ghost.style.height, "108px", "мобильная высота призрака не 108px");
  assert.ok(parts.anchorX >= 10 && parts.anchorX <= 250,
    "мобильный anchorX вне клампа 10px");
  assert.ok(parts.anchorY >= 10 && parts.anchorY <= 98,
    "мобильный anchorY вне клампа 10px");
  cards.cancel();
  harness.flushTimers(220);

  // Другая по высоте/ширине панель на том же брейкпоинте — тот же размер.
  const views = panelNode(app, ".views-card");
  views.dispatchEvent(pointer("pointerdown", views, { clientX: 195, clientY: 344 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "мобильный жест views не начался");
  parts = assertAnchorUnderPointer(app, 195, 344, "мобильные станции");
  assert.strictEqual(parts.ghost.style.width, "260px",
    "views: мобильная ширина призрака не 260px");
  assert.strictEqual(parts.ghost.style.height, "108px",
    "views: мобильная высота призрака не 108px");
  cards.cancel();
  harness.flushTimers(220);
});

test("26. reduced-motion: призрак фиксированного размера без наклона, anchor под курсором", function () {
  const app = boot();
  installRects(app);
  global.innerWidth = 1440;
  global.innerHeight = 900;
  global.matchMedia = function (query) {
    return {
      matches: query.indexOf("prefers-reduced-motion") !== -1,
      media: query,
      addEventListener: function () {},
      removeEventListener: function () {},
      addListener: function () {},
      removeListener: function () {},
    };
  };
  const cards = app.MR.cardsPanels;
  const player = panelNode(app, ".player-card");

  player.dispatchEvent(pointer("pointerdown", player, { clientX: 450, clientY: 100 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест с reduced-motion не начался");
  let parts = assertAnchorUnderPointer(app, 450, 100, "reduced-motion");
  assert.strictEqual(parts.ghost.style.width, "340px", "reduced-motion: ширина не 340px");
  assert.strictEqual(parts.ghost.style.height, "132px", "reduced-motion: высота не 132px");
  assert.ok(/rotateX\(0deg\)/.test(parts.float.style.transform),
    "reduced-motion: rotateX не обнулён: " + parts.float.style.transform);
  assert.ok(/rotateY\(0deg\)/.test(parts.float.style.transform),
    "reduced-motion: rotateY не обнулён: " + parts.float.style.transform);
  assert.ok(/rotateZ\(0deg\)/.test(parts.float.style.transform),
    "reduced-motion: rotateZ не обнулён: " + parts.float.style.transform);
  assert.ok(/scale\(1\)/.test(parts.float.style.transform),
    "reduced-motion: масштаб не 1: " + parts.float.style.transform);

  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 480, clientY: 115, timeStamp: 32,
  }));
  parts = assertAnchorUnderPointer(app, 480, 115, "reduced-motion после движения");
  assert.ok(/rotateX\(0deg\)/.test(parts.float.style.transform) &&
    /rotateY\(0deg\)/.test(parts.float.style.transform),
  "reduced-motion: наклон появился после движения");

  cards.cancel();
  assert.strictEqual(app.document.querySelector(".reorder-ghost--panel"), null,
    "reduced-motion: призрак не удалён сразу после отмены");
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

console.log("\ncards-panels: " + passed + " passed, " + failures.length + " failed");
if (failures.length) {
  failures.forEach(function (failure) {
    console.error("\n✗ " + failure.name);
    console.error(failure.error.stack || failure.error.message);
  });
  process.exit(1);
}
