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
 *  5. buildRows: строки по общему верху слотов, порядок слотов и края;
 *  6. resolveZoneSpan: четверти ширины строки, сторона происхождения
 *     (4/6/8/обмен), брейкпоинты; resolvePlacement: строка, сосед, сторона
 *     вставки, «герой» выше первой строки и конец ниже последней;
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
 * 11. аудит жеста и автоупаковки (3.20.6): Esc во время подготовки, второй
 *     указатель (pointercancel/pointerup), потеря pointer capture, drop без
 *     изменений (ни события, ни объявления), скрытые панели в предпросмотре
 *     (итог = предпросмотр), ширины на планшете/телефоне не перезаписывают
 *     раскладку 12 колонок, resize во время drag, aria-live считает видимые
 *     панели, идемпотентность apply и отключение MutationObserver в dispose.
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

test("8. buildRows: панели с одинаковым верхом — одна строка, слоты слева направо", function () {
  const app = boot({ init: false });
  const cards = app.MR.cardsPanels;
  const slots = [
    { id: "quick", rect: rect(580, 220, 900, 520) },
    { id: "player", rect: rect(0, 0, 900, 200) },
    { id: "views", rect: rect(0, 220, 560, 700) },
    { id: "info", rect: rect(0, 720, 560, 900) },
  ];

  const rows = cards.buildRows(slots);
  assert.strictEqual(rows.length, 3, "строки не сгруппировались по верху");
  assert.deepStrictEqual(rows.map(function (row) {
    return row.slots.map(function (slot) { return slot.id; });
  }), [["player"], ["views", "quick"], ["info"]],
  "состав или порядок строк не совпал с раскладкой");
  assert.strictEqual(rows[1].bottom, 700,
    "низ строки должен считаться по самой высокой панели");
  assert.strictEqual(rows[1].right, 900,
    "правый край строки должен считаться по самой правой панели");
  assert.deepStrictEqual(cards.buildRows([]), [],
    "пустой набор слотов должен давать пустой список строк");
});

test("9. resolveZoneSpan: четверти по ширине строки и сторона происхождения", function () {
  const app = boot({ init: false });
  const cards = app.MR.cardsPanels;
  const desktop = cards.breakpointFor(1440);
  const tablet = cards.breakpointFor(900);
  const mobile = cards.breakpointFor(600);
  const right = { origin: "right" };
  const left = { origin: "left" };

  // Панель пришла справа: у правого края узкая, к левому краю шире, в
  // дальней (противоположной) четверти панели меняются местами.
  assert.deepStrictEqual(cards.resolveZoneSpan(0.1, desktop, right), { span: 8, swap: true },
    "справа: дальняя четверть должна давать обмен местами");
  assert.deepStrictEqual(cards.resolveZoneSpan(0.3, desktop, right), { span: 8, swap: false },
    "справа: ¼–½ должно давать 3/4 ширины");
  assert.deepStrictEqual(cards.resolveZoneSpan(0.6, desktop, right), { span: 6, swap: false },
    "справа: ½–¾ должно давать половину ширины");
  assert.deepStrictEqual(cards.resolveZoneSpan(0.9, desktop, right), { span: 4, swap: false },
    "справа: у своего края — минимальная ширина");

  // Панель пришла слева — зеркально.
  assert.deepStrictEqual(cards.resolveZoneSpan(0.1, desktop, left), { span: 4, swap: false },
    "слева: у своего края — минимальная ширина");
  assert.deepStrictEqual(cards.resolveZoneSpan(0.3, desktop, left), { span: 6, swap: false },
    "слева: ¼–½ должно давать половину ширины");
  assert.deepStrictEqual(cards.resolveZoneSpan(0.6, desktop, left), { span: 8, swap: false },
    "слева: ½–¾ должно давать 3/4 ширины");
  assert.deepStrictEqual(cards.resolveZoneSpan(0.9, desktop, left), { span: 8, swap: true },
    "слева: дальняя четверть должна давать обмен местами");

  assert.deepStrictEqual(cards.resolveZoneSpan(0.1, tablet, right), { span: 6, swap: true },
    "планшет справа: дальняя четверть — обмен");
  assert.deepStrictEqual(cards.resolveZoneSpan(0.9, tablet, right), { span: 3, swap: false },
    "планшет справа: у своего края — узкая половина");
  assert.deepStrictEqual(cards.resolveZoneSpan(0.1, tablet, left), { span: 3, swap: false },
    "планшет слева: у своего края — узкая половина");
  assert.deepStrictEqual(cards.resolveZoneSpan(0.6, tablet, left), { span: 6, swap: false },
    "планшет слева: центр — полная строка");

  assert.deepStrictEqual(cards.resolveZoneSpan(0.5, mobile, right), { span: 1, swap: false },
    "телефон — одна колонка");
});

test("9a. resolvePlacement: сторона происхождения, зоны и строки", function () {
  const app = boot({ init: false });
  const cards = app.MR.cardsPanels;
  const desktop = cards.breakpointFor(1440);
  const rows = cards.buildRows([
    { id: "a", rect: rect(0, 0, 440, 120) },
    { id: "b", rect: rect(460, 0, 900, 120) },
    { id: "c", rect: rect(0, 140, 520, 300) },
    { id: "d", rect: rect(540, 140, 900, 300) },
  ]);
  const order = ["a", "b", "c", "d"];
  const sides = { a: "left", b: "right", c: "left", d: "right" };

  function place(x, y, options) {
    const opts = Object.assign({
      bp: desktop,
      rowRect: rect(0, 0, 900, 400),
      availableOrder: order,
      ownIndex: 0,
      storedSpan: 6,
      originFor: function (id) { return sides[id]; },
    }, options || {});
    return cards.resolvePlacement(rows, x, y, opts);
  }

  // Сосед — панель под указателем, а не ближайшая по расстоянию.
  assert.strictEqual(place(700, 40).anchorId, "b",
    "указатель справа должен нацеливаться на правую панель строки");
  assert.strictEqual(place(200, 200).anchorId, "c",
    "указатель в нижней строке должен нацеливаться на её панель");

  // Сторона вставки — откуда панель пришла, а не половина соседа.
  assert.strictEqual(place(700, 40).index, 2,
    "панель справа от соседа должна вставляться после него");
  assert.strictEqual(place(700, 40).side, "after",
    "сторона вставки «после» не совпала");
  assert.strictEqual(place(100, 40).index, 0,
    "панель слева от соседа должна вставляться перед ним");

  // Ширина — по зоне указателя в строке (¼/½/¾), не по ширине соседа.
  assert.strictEqual(place(100, 40).span, 4, "у своего края — минимальная ширина");
  assert.strictEqual(place(700, 40).span, 4, "правая панель у своего края — 4");
  assert.strictEqual(place(300, 40, {
    originFor: function () { return "right"; },
  }).span, 8, "панель справа в ¼–½ строки должна получать 8");
  assert.strictEqual(place(540, 40).span, 6, "правая панель в ½–¾ строки — 6");

  // Дальняя четверть меняет местами (при сохранённой ширине).
  const swapped = place(100, 40, { originFor: function () { return "right"; } });
  assert.strictEqual(swapped.side, "before", "дальняя четверть не поменяла местами");
  assert.strictEqual(swapped.index, 0, "обмен местами не встал перед соседом");
  assert.strictEqual(swapped.span, 6, "обмен местами не сохранил ширину панели");
  assert.strictEqual(swapped.swap, true, "обмен местами не помечен");

  // Уровень: выше первой строки — «герой» в начало, ниже последней — в конец.
  const top = place(200, -10);
  assert.strictEqual(top.index, 0, "выше первой строки вставка не в начало");
  assert.strictEqual(top.span, 12, "верхний слот должен быть полноширинным");
  const bottom = place(200, 380);
  assert.strictEqual(bottom.index, order.length, "ниже последней строки — не конец");

  // Одна колонка: уровень и порядок — по вертикали.
  const mobile = cards.breakpointFor(600);
  const single = cards.buildRows([
    { id: "a", rect: rect(0, 0, 400, 100) },
    { id: "b", rect: rect(0, 120, 400, 220) },
  ]);
  const m1 = cards.resolvePlacement(single, 200, 40, {
    bp: mobile, rowRect: rect(0, 0, 400, 300), availableOrder: ["a", "b"], ownIndex: 0,
  });
  assert.strictEqual(m1.index, 0, "на одной колонке верх панели — вставка перед ней");
  const m2 = cards.resolvePlacement(single, 200, 200, {
    bp: mobile, rowRect: rect(0, 0, 400, 300), availableOrder: ["a", "b"], ownIndex: 0,
  });
  assert.strictEqual(m2.index, 2, "на одной колонке низ панели — вставка после неё");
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
  // Ширина строки для зон drop — реальная ширина сетки, а не 320 px
  // FakeNode по умолчанию: иначе зоны четвертей считаются от чужой ширины.
  const main = app.document.querySelector("#main");
  if (main) main.getBoundingClientRect = function () { return rect(0, 0, 900, 1000); };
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
  const gap = app.document.querySelector(".cards-panel-gap");
  assert.ok(gap, "щель не создана");
  assert.strictEqual(gap.style.gridRow, player.style.gridRow,
    "щель не заняла строку исходной панели (соседи прыгнут вверх)");
  assert.strictEqual(gap.style.gridColumn, player.style.gridColumn,
    "щель не заняла колонку исходной панели");
  assert.strictEqual(gap.style.minHeight, "200px",
    "щель не сохранила высоту панели — слоты под ней сместятся");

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
  assert.strictEqual(layout.spans.groups, 4,
    "обмен местами у своего края не сохранил ширину панели");
  assert.strictEqual(layout.spans.player, 8,
    "упаковщик не распределил ширину между панелями строки");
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

  // Отпускание ближе к правому краю «Быстрых действий» (зона ½–¾) ставит
  // плеер вторым: сторона вставки — откуда панель пришла (слева).
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 650, clientY: 280, timeStamp: 32,
  }));
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 650, clientY: 280, timeStamp: 48,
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

/* 3.20.5 → 3.20.10: оболочка призрака уменьшена ровно на 20 % по каждой
   стороне; пропорции сохранены, поэтому пары «базовая/текущая» держим рядом. */
const GHOST_BASE = {
  desktop: { width: 340, height: 132 },
  tablet: { width: 300, height: 120 },
  mobile: { width: 260, height: 108 },
};
const GHOST_SIZE = {
  desktop: { width: 272, height: 106 },
  tablet: { width: 240, height: 96 },
  mobile: { width: 208, height: 86 },
};

/** Вырезает CSS-блок по селектору (от него до парной закрывающей скобки). */
function cssBlock(css, selector) {
  const start = css.indexOf(selector);
  assert.ok(start !== -1, "в CSS нет селектора " + selector);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  assert.fail("не закрыт CSS-блок " + selector);
}

/** Вырезает тело media-блока (без вложенных @media). */
function cssMedia(css, width) {
  return cssBlock(css, "@media (max-width: " + width + "px)");
}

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
    assert.strictEqual(parts.ghost.style.width, "272px",
      selector + ": ширина призрака не 272px (исходная ширина " + box.width + ")");
    assert.strictEqual(parts.ghost.style.height, "106px",
      selector + ": высота призрака не 106px (исходная высота " + box.height + ")");
    assert.ok(parts.anchorX >= 10 && parts.anchorX <= 262,
      selector + ": anchorX вне клампа 10px");
    assert.ok(parts.anchorY >= 10 && parts.anchorY <= 96,
      selector + ": anchorY вне клампа 10px");
    // Призрак не вылезает за viewport 1440×900 (GHOST_MARGIN = 8).
    assert.ok(parts.left >= 8 && parts.left + 272 <= global.innerWidth - 8,
      selector + ": призрак вылез за viewport по X (" + parts.left + "…" +
      (parts.left + 272) + " из " + global.innerWidth + ")");
    assert.ok(parts.top >= 8 && parts.top + 106 <= global.innerHeight - 8,
      selector + ": призрак вылез за viewport по Y (" + parts.top + "…" +
      (parts.top + 106) + " из " + global.innerHeight + ")");
    assert.ok(app.document.getElementById("cards-panel-hidezone"),
      selector + ": eye-off-зона не создана");
    sizes.push(parts.ghost.style.width + "×" + parts.ghost.style.height);

    // Движение и пересчёт слота предпросмотра не меняют размер призрака
    // и не отрывают точку захвата от курсора.
    app.document.dispatchEvent(pointer("pointermove", app.document, {
      clientX: x + 12, clientY: y + 8, timeStamp: 32,
    }));
    const moved = assertAnchorUnderPointer(app, x + 12, y + 8, selector + " после движения");
    assert.strictEqual(moved.ghost.style.width, "272px",
      selector + ": ширина призрака изменилась при движении");
    assert.strictEqual(moved.ghost.style.height, "106px",
      selector + ": высота призрака изменилась при движении");

    cards.cancel();
    harness.flushTimers(220);
  });

  assert.deepStrictEqual(Array.from(new Set(sizes)), ["272px×106px"],
    "призраки панелей разной ширины получили разные размеры");

  const panelsCss = read("css/layouts/cards-panels.css");
  const hideZoneRule = /\.cards-panel-hidezone\s*\{[\s\S]*?z-index:\s*(\d+)/.exec(panelsCss);
  assert.ok(hideZoneRule && Number(hideZoneRule[1]) === 490,
    "eye-off-зона должна иметь z-index 490");

  const reorderCss = read("css/reorder.css");
  const ghostRule = /\.reorder-ghost\s*\{[\s\S]*?z-index:\s*(\d+)/.exec(reorderCss);
  assert.ok(ghostRule && Number(ghostRule[1]) === 480,
    "призрак должен жить на z-index 480");
  assert.ok(Number(hideZoneRule[1]) > Number(ghostRule[1]),
    "eye-off-зона должна быть выше призрака (490 > 480)");

  const nameRule = /\.reorder-ghost__name\s*\{[^}]*\}/.exec(reorderCss);
  assert.ok(nameRule && /overflow:\s*hidden/.test(nameRule[0]) &&
    /text-overflow:\s*ellipsis/.test(nameRule[0]) &&
    /white-space:\s*nowrap/.test(nameRule[0]),
  "длинное название призрака должно обрезаться многоточием, а не вылезать");

  const metaRule = /\.reorder-ghost__meta-text\s*\{[^}]*\}/.exec(reorderCss);
  assert.ok(metaRule && /overflow:\s*hidden/.test(metaRule[0]) &&
    /text-overflow:\s*ellipsis/.test(metaRule[0]) &&
    /white-space:\s*nowrap/.test(metaRule[0]),
  "мета ширины призрака должна обрезаться многоточием, а не вылезать");
});

test("25. на 390 призрак 208×86: anchor под курсором, размер не зависит от панели", function () {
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
    { width: 272, height: 106 }, "desktop-призрак не 272×106");
  assert.deepStrictEqual(cards.ghostSizeFor(cards.breakpointFor(900)),
    { width: 240, height: 96 }, "tablet-призрак не 240×96");
  assert.deepStrictEqual(cards.ghostSizeFor(cards.breakpointFor(390)),
    { width: 208, height: 86 }, "mobile-призрак не 208×86");

  // 3.20.10: оболочка заметно компактнее прежней, но не «иконка» — 18–25 %
  // по каждой стороне на всех брейкпоинтах.
  [["desktop", 1440], ["tablet", 900], ["mobile", 390]].forEach(function (pair) {
    const name = pair[0];
    const size = cards.ghostSizeFor(cards.breakpointFor(pair[1]));
    const base = GHOST_BASE[name];
    assert.deepStrictEqual(size, GHOST_SIZE[name],
      name + ": ghostSizeFor вернул не " + GHOST_SIZE[name].width + "×" + GHOST_SIZE[name].height);
    const shrinkW = 1 - size.width / base.width;
    const shrinkH = 1 - size.height / base.height;
    assert.ok(shrinkW >= 0.18 && shrinkW <= 0.25,
      name + ": ширина призрака уменьшена на " + Math.round(shrinkW * 100) + "%, ждали 18–25%");
    assert.ok(shrinkH >= 0.18 && shrinkH <= 0.25,
      name + ": высота призрака уменьшена на " + Math.round(shrinkH * 100) + "%, ждали 18–25%");
  });

  const player = panelNode(app, ".player-card");
  player.dispatchEvent(pointer("pointerdown", player, { clientX: 195, clientY: 95 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "мобильный жест не начался");
  let parts = assertAnchorUnderPointer(app, 195, 95, "мобильный плеер");
  assert.strictEqual(parts.ghost.style.width, "208px", "мобильная ширина призрака не 208px");
  assert.strictEqual(parts.ghost.style.height, "86px", "мобильная высота призрака не 86px");
  assert.ok(parts.anchorX >= 10 && parts.anchorX <= 198,
    "мобильный anchorX вне клампа 10px");
  assert.ok(parts.anchorY >= 10 && parts.anchorY <= 76,
    "мобильный anchorY вне клампа 10px");
  // На 390 призрак целиком помещается в viewport и не накрывает eye-off-зону.
  assert.ok(parts.left >= 8 && parts.left + 208 <= global.innerWidth - 8,
    "мобильный призрак вылез за viewport по X (" + parts.left + "…" +
    (parts.left + 208) + " из " + global.innerWidth + ")");
  assert.ok(parts.top >= 8 && parts.top + 86 <= global.innerHeight - 8,
    "мобильный призрак вылез за viewport по Y (" + parts.top + "…" +
    (parts.top + 86) + " из " + global.innerHeight + ")");
  cards.cancel();
  harness.flushTimers(220);

  // Другая по высоте/ширине панель на том же брейкпоинте — тот же размер.
  const views = panelNode(app, ".views-card");
  views.dispatchEvent(pointer("pointerdown", views, { clientX: 195, clientY: 344 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "мобильный жест views не начался");
  parts = assertAnchorUnderPointer(app, 195, 344, "мобильные станции");
  assert.strictEqual(parts.ghost.style.width, "208px",
    "views: мобильная ширина призрака не 208px");
  assert.strictEqual(parts.ghost.style.height, "86px",
    "views: мобильная высота призрака не 86px");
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
  assert.strictEqual(parts.ghost.style.width, "272px", "reduced-motion: ширина не 272px");
  assert.strictEqual(parts.ghost.style.height, "106px", "reduced-motion: высота не 106px");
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

test("26a. компактная карточка: внутренние размеры подогнаны под новую оболочку", function () {
  const panelsCss = read("css/layouts/cards-panels.css");

  const cardRule = cssBlock(panelsCss, ".reorder-ghost__card--panel");
  assert.ok(/gap:\s*12px/.test(cardRule) &&
    /padding:\s*14px 16px 14px 19px/.test(cardRule),
  "desktop: отступы карточки не подогнаны под 272×106: " + cardRule);

  const iconRule = cssBlock(panelsCss, ".reorder-ghost__card--panel .cards-panel-ghost__icon");
  assert.ok(/width:\s*40px/.test(iconRule) && /height:\s*40px/.test(iconRule),
    "desktop: иконка не уменьшена до 40×40: " + iconRule);

  const nameRule = cssBlock(panelsCss, ".reorder-ghost__card--panel .reorder-ghost__name");
  assert.ok(/font-size:\s*14px/.test(nameRule),
    "desktop: имя не подогнано под компактную карточку: " + nameRule);

  const tablet = cssMedia(panelsCss, 980);
  assert.ok(/padding:\s*12px 14px 12px 18px/.test(tablet),
    "планшет: отступы карточки не подогнаны под 240×96");
  assert.ok(/\.reorder-ghost__card--panel \.cards-panel-ghost__icon\s*\{[^}]*width:\s*36px/.test(tablet),
    "планшет: иконка не уменьшена до 36px");
  assert.ok(/font-size:\s*13\.5px/.test(tablet),
    "планшет: имя не подогнано под 240×96");

  const mobile = cssMedia(panelsCss, 720);
  assert.ok(/padding:\s*11px 12px 11px 16px/.test(mobile),
    "телефон: отступы карточки не подогнаны под 208×86");
  assert.ok(/\.reorder-ghost__card--panel \.cards-panel-ghost__icon\s*\{[^}]*width:\s*32px/.test(mobile),
    "телефон: иконка не уменьшена до 32px");
  assert.ok(/font-size:\s*13px/.test(mobile),
    "телефон: имя не подогнано под 208×86");
  assert.ok(/\.cards-panel-ghost__accent\s*\{[^}]*top:\s*8px/.test(mobile),
    "телефон: акцентная полоска не укорочена вместе с карточкой");
});

test("26b. viz-режим прячет сетку #main: скрытие сильнее display:grid", function () {
  const panelsCss = read("css/layouts/cards-panels.css");
  const baseCss = read("css/layouts/base.css");

  // Правило, гасящее сетку в полноэкранной визуализации, существует.
  const vizRule = cssBlock(panelsCss, 'html[data-layout="cards"] body.is-viz-mode #main');
  assert.ok(/display:\s*none/.test(vizRule),
    "правило viz-режима не прячет #main: " + vizRule);

  // Базовое скрытие .app-container в viz-режиме не удалено из base.css.
  const baseViz = cssBlock(baseCss, "body.is-viz-mode .app-container");
  assert.ok(/display:\s*none/.test(baseViz),
    "в css/layouts/base.css пропало скрытие .app-container в viz-режиме");

  // Специфичность (ids, classes+attr, types).
  function specificity(selector) {
    const ids = (selector.match(/#[\w-]+/g) || []).length;
    const classes = (selector.match(/\.[\w-]+/g) || []).length +
      (selector.match(/\[[^\]]+\]/g) || []).length;
    const types = (selector.match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) || []).length;
    return [ids, classes, types];
  }
  function beats(a, b) {
    for (let i = 0; i < 3; i += 1) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return false;
  }
  const vizSpec = specificity('html[data-layout="cards"] body.is-viz-mode #main');

  // viz-правило обязано быть сильнее селектора сетки (и его media-вариантов,
  // использующих тот же селектор html[data-layout="cards"] #main).
  const gridSpec = specificity('html[data-layout="cards"] #main');
  assert.ok(beats(vizSpec, gridSpec),
    "специфичность viz-правила (" + vizSpec + ") не бьёт сетку (" + gridSpec + ")");

  // В media-блоках не должно появиться #main-селектора сильнее viz-правила.
  [980, 720].forEach(function (width) {
    let media = "";
    try { media = cssMedia(panelsCss, width); } catch (e) { return; }
    const stripped = media.replace(/\/\*[\s\S]*?\*\//g, "");
    const ruleRe = /([^{}]+)\{[^{}]*\}/g;
    let match = ruleRe.exec(stripped);
    while (match) {
      match[1].split(",").forEach(function (part) {
        const sel = part.trim();
        if (sel && /#main\b/.test(sel)) {
          assert.ok(beats(vizSpec, specificity(sel)),
            "в media " + width + " селектор " + sel + " сильнее viz-правила — сетка перебьёт display:none");
        }
      });
      match = ruleRe.exec(stripped);
    }
  });
});

/* --------------------------------------------------------------------------
   11. Аудит жеста и автоупаковки (3.20.6)
   -------------------------------------------------------------------------- */

/**
 * Итоговая сетка: id + hidden + строки/колонки — для сверки предпросмотра.
 * Сортировка по id: во время drag DOM ещё не переставлен (визуальный порядок
 * задаёт сетка), поэтому сравниваем именно ячейки, а не порядок узлов.
 */
function gridSignature(app) {
  return Array.from(app.document.querySelectorAll("[data-cards-panel]"))
    .map(function (node) {
      return {
        id: node.getAttribute("data-cards-panel"),
        text: node.getAttribute("data-cards-panel") +
          (node.hidden ? "[hidden]" : "") +
          ":" + node.style.gridRow + ":" + node.style.gridColumn,
      };
    })
    .sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; })
    .map(function (item) { return item.text; })
    .join(" | ");
}

function escapeEvent() {
  return {
    type: "keydown", key: "Escape", ctrlKey: false, metaKey: false,
    preventDefault: function () {}, stopPropagation: function () {},
  };
}

/** pointerdown → удержание → pointermove → pointerup в заданные точки. */
function dragPanel(app, selector, start, end) {
  const node = panelNode(app, selector);
  node.dispatchEvent(pointer("pointerdown", node, { clientX: start[0], clientY: start[1] }));
  harness.flushTimers(450);
  assert.strictEqual(app.MR.cardsPanels.isDragging(), true, selector + ": жест не начался");
  if (end) {
    app.document.dispatchEvent(pointer("pointermove", app.document, {
      clientX: end[0], clientY: end[1], timeStamp: 32,
    }));
  }
}

test("27. Esc до удержания отменяет подготовку: панель не поднимается", function () {
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const player = panelNode(app, ".player-card");

  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  assert.strictEqual(cards.isBusy(), true, "жест не подготовился");

  app.document.dispatchEvent(escapeEvent());
  assert.strictEqual(cards.isBusy(), false, "Esc не снял подготовку жеста");
  harness.flushTimers(500);
  assert.strictEqual(cards.isDragging(), false, "после Esc панель всё-таки поднялась");
  assert.strictEqual(app.document.querySelector(".reorder-ghost--panel"), null,
    "после Esc появился призрак панели");
  assert.strictEqual(app.document.querySelector(".cards-panel-gap"), null,
    "после Esc появилась щель");
  assert.strictEqual(player.classList.contains("is-panel-dragging"), false,
    "после Esc исходная панель осталась скрытой");
  assert.deepStrictEqual(app.MR.store.getCardsPanels().order,
    ["player", "views", "quick", "info", "groups"], "подготовка жеста изменила раскладку");

  // Потеря фокуса окна во время активного жеста — отмена без записи в стор.
  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "повторный жест не начался");
  global.dispatchEvent({ type: "blur" });
  assert.strictEqual(cards.isBusy(), false, "blur окна не завершил жест");
  assert.deepStrictEqual(app.MR.store.getCardsPanels().order,
    ["player", "views", "quick", "info", "groups"], "blur окна изменил раскладку");
});

test("28. второй указатель (pointercancel/pointerup) не срывает активный жест", function () {
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const groups = panelNode(app, ".groups-card");

  groups.dispatchEvent(pointer("pointerdown", groups, { clientX: 700, clientY: 800 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест не начался");

  // Повторное нажатие вторым указателем не подменяет активный жест.
  const quick = panelNode(app, ".quick-card");
  quick.dispatchEvent(pointer("pointerdown", quick, { pointerId: 2, clientX: 740, clientY: 370 }));
  assert.strictEqual(cards.isDragging(), true, "второй pointerdown прервал жест");

  app.document.dispatchEvent(pointer("pointercancel", app.document, {
    pointerId: 2, clientX: 200, clientY: 200,
  }));
  assert.strictEqual(cards.isDragging(), true, "pointercancel второго пальца прервал жест");
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    pointerId: 2, clientX: 200, clientY: 200, timeStamp: 40,
  }));
  assert.strictEqual(cards.isDragging(), true, "pointerup второго пальца завершил жест");
  assert.ok(app.document.querySelector(".reorder-ghost--panel"), "призрак пропал после второго указателя");

  app.document.dispatchEvent(pointer("pointerup", app.document, {
    pointerId: 1, clientX: 200, clientY: 20, timeStamp: 48,
  }));
  assert.strictEqual(cards.isDragging(), false, "свой pointerup не завершил жест");
  assert.strictEqual(app.MR.store.getCardsPanels().order[0], "groups",
    "drop после второго указателя не сработал");
});

test("29. drop без изменений: ни записи в стор, ни live-объявления", function () {
  const app = boot();
  installRects(app);
  const store = app.MR.store;
  let events = 0;
  store.on("ui", function () { events += 1; });
  const before = store.getCardsPanels();
  const player = panelNode(app, ".player-card");

  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  harness.flushTimers(450);
  assert.strictEqual(app.MR.cardsPanels.isDragging(), true, "жест не начался");
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 200, clientY: 80, timeStamp: 48,
  }));
  harness.flushTimers(40);

  assert.deepStrictEqual(store.getCardsPanels(), before,
    "drop без изменений изменил раскладку");
  assert.strictEqual(events, 0, "drop без изменений опубликовал событие ui");
  const live = app.document.getElementById("cards-panels-live");
  assert.ok(live, "нет живой области #cards-panels-live");
  assert.strictEqual(live.textContent, "",
    "drop без изменений озвучил позицию: " + JSON.stringify(live.textContent));
});

test("29a. подъём без движения: ширина из стора, стор/DOM/live не трогаются", function () {
  // P1 (3.20.16): подъём панели раньше сразу выбирал ширину по точке нажатия
  // (preview → resolveDropSpan), упаковщик сжимал соседа, а drop писал
  // views:4/info:4 и объявлял позицию. Теперь до первого реального движения
  // предпросмотра нет, а в своём слоте ширина берётся сохранённая.
  [
    { selector: ".views-card", id: "views" },
    { selector: ".groups-card", id: "groups" },
  ].forEach(function (scenario) {
    const app = boot();
    installRects(app);
    const store = app.MR.store;
    const cards = app.MR.cardsPanels;
    const before = store.getCardsPanels();
    const signature = gridSignature(app);
    let events = 0;
    store.on("ui", function () { events += 1; });
    // Реальная ширина сетки: ratio указателя считается от rect #main, иначе
    // дефолтные 320 px FakeNode-DOM дают другую треть.
    app.document.querySelector("#main").getBoundingClientRect = function () {
      return rect(0, 0, 900, 1000);
    };

    const node = panelNode(app, scenario.selector);
    const box = node.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;

    node.dispatchEvent(pointer("pointerdown", node, { clientX: x, clientY: y }));
    harness.flushTimers(450);
    assert.strictEqual(cards.isDragging(), true, scenario.id + ": жест не начался");
    assert.strictEqual(gridSignature(app), signature,
      scenario.id + ": подъём панели переупаковал сетку до движения");
    assert.strictEqual(store.getCardsPanels().spans[scenario.id], before.spans[scenario.id],
      scenario.id + ": подъём изменил сохранённую ширину");

    app.document.dispatchEvent(pointer("pointerup", app.document, {
      clientX: x, clientY: y, timeStamp: 48,
    }));
    harness.flushTimers(40);

    assert.deepStrictEqual(store.getCardsPanels(), before,
      scenario.id + ": отпускание без движения изменило раскладку");
    assert.strictEqual(events, 0,
      scenario.id + ": отпускание без движения опубликовало событие ui");
    assert.strictEqual(store.getCardsPanels().spans[scenario.id], before.spans[scenario.id],
      scenario.id + ": ширина панели перезаписана зональной");
    assert.strictEqual(gridSignature(app), signature,
      scenario.id + ": DOM изменился после отпускания без движения");
    const live = app.document.getElementById("cards-panels-live");
    assert.ok(live, scenario.id + ": нет живой области #cards-panels-live");
    assert.strictEqual(live.textContent, "",
      scenario.id + ": отпускание без движения озвучило позицию: " + JSON.stringify(live.textContent));
  });

  // Одна видимая панель (её ширина 12): тоже ни записи, ни объявления.
  const app = boot();
  installRects(app);
  const store = app.MR.store;
  ["views", "quick", "info", "groups"].forEach(function (id) {
    store.setCardsPanelHidden(id, true);
  });
  const before = store.getCardsPanels();
  assert.strictEqual(before.spans.player, 12, "подготовка: у единственной панели не ширина 12");
  let events = 0;
  store.on("ui", function () { events += 1; });
  const player = panelNode(app, ".player-card");

  player.dispatchEvent(pointer("pointerdown", player, { clientX: 450, clientY: 100 }));
  harness.flushTimers(450);
  assert.strictEqual(app.MR.cardsPanels.isDragging(), true, "единственная панель не поднялась");
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 450, clientY: 100, timeStamp: 48,
  }));
  harness.flushTimers(40);

  assert.deepStrictEqual(store.getCardsPanels(), before,
    "единственная видимая панель: отпускание изменило раскладку");
  assert.strictEqual(events, 0, "единственная видимая панель: лишнее событие ui");
  const live = app.document.getElementById("cards-panels-live");
  assert.ok(live && live.textContent === "",
    "единственная видимая панель: живая область заговорила: " + (live && live.textContent));
});

test("30. скрытая панель: предпросмотр совпадает с итогом, её ширина не меняется", function () {
  const app = boot();
  installRects(app);
  const store = app.MR.store;
  const cards = app.MR.cardsPanels;
  store.setCardsPanelHidden("views", true);
  const hiddenSpan = store.getCardsPanels().spans.views;
  assert.strictEqual(hiddenSpan, 8, "скрытая панель потеряла ширину до жеста");

  const player = panelNode(app, ".player-card");
  player.dispatchEvent(pointer("pointerdown", player, { clientX: 450, clientY: 80 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест не начался");
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 720, clientY: 640, timeStamp: 32,
  }));
  const preview = gridSignature(app);
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 720, clientY: 640, timeStamp: 48,
  }));

  assert.strictEqual(gridSignature(app), preview,
    "при скрытой панели итог после drop не совпал с предпросмотром");
  assert.strictEqual(store.getCardsPanels().spans.views, hiddenSpan,
    "drop изменил ширину скрытой панели (" +
    store.getCardsPanels().spans.views + " вместо " + hiddenSpan + ")");
  const visible = store.getCardsPanels().order.filter(function (id) {
    return store.getCardsPanels().hidden.indexOf(id) === -1;
  });
  visible.forEach(function (id) {
    const node = {
      player: ".player-card", quick: ".quick-card", info: "#info-card", groups: ".groups-card",
    }[id];
    assert.notStrictEqual(panelNode(app, node).style.gridRow, "",
      "видимая панель " + id + " осталась без строки сетки");
  });
});

test("31. drop на планшете/телефоне не перезаписывает ширины 12-колоночной сетки", function () {
  const tablet = boot();
  installRects(tablet);
  global.innerWidth = 900;
  global.innerHeight = 800;
  const tabletBefore = tablet.MR.store.getCardsPanels();
  // Левая четверть строки — обмен местами с первой панелью (панель пришла
  // справа), поэтому groups встаёт в начало, не переписывая ширины.
  dragPanel(tablet, ".groups-card", [700, 800], [200, 10]);
  tablet.document.dispatchEvent(pointer("pointerup", tablet.document, {
    clientX: 200, clientY: 10, timeStamp: 48,
  }));
  const tabletAfter = tablet.MR.store.getCardsPanels();
  assert.deepStrictEqual(tabletAfter.order, ["groups", "player", "views", "quick", "info"],
    "планшет: drop не переставил панель в начало");
  assert.deepStrictEqual(tabletAfter.spans, tabletBefore.spans,
    "планшет: drop перезаписал десктопные ширины (" +
    JSON.stringify(tabletAfter.spans) + ")");

  const mobile = boot();
  installRects(mobile);
  global.innerWidth = 390;
  global.innerHeight = 844;
  mobile.MR.store.setCardsPanels({ spans: { views: 6, quick: 6, info: 6, groups: 6 } });
  const mobileBefore = mobile.MR.store.getCardsPanels().spans;
  dragPanel(mobile, ".groups-card", [700, 800], [300, 10]);
  mobile.document.dispatchEvent(pointer("pointerup", mobile.document, {
    clientX: 300, clientY: 10, timeStamp: 48,
  }));
  const mobileAfter = mobile.MR.store.getCardsPanels();
  assert.deepStrictEqual(mobileAfter.order, ["groups", "player", "views", "quick", "info"],
    "телефон: drop не переставил панель в начало");
  assert.deepStrictEqual(mobileAfter.spans, mobileBefore,
    "телефон: drop откатил сохранённые ширины (" +
    JSON.stringify(mobileAfter.spans) + ")");
});

test("32. планшет: предпросмотр совпадает с итогом, выбранная ширина 3 сохраняется", function () {
  const app = boot();
  installRects(app);
  global.innerWidth = 900;
  global.innerHeight = 800;
  const cards = app.MR.cardsPanels;
  const store = app.MR.store;
  const views = panelNode(app, ".views-card");

  views.dispatchEvent(pointer("pointerdown", views, { clientX: 280, clientY: 460 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "планшетный жест не начался");
  // Панель пришла слева (views стояла до info), указатель — в левой четверти
  // строки «Источников и сети»: вставка перед info, узкая ширина 3.
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 200, clientY: 730, timeStamp: 32,
  }));
  const meta = app.document.querySelector(".reorder-ghost__meta-text");
  assert.ok(meta && /Ширина 3 из 6/.test(meta.textContent),
    "планшет: призрак не показал узкую ширину 3: " + (meta && meta.textContent));
  const preview = gridSignature(app);
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 200, clientY: 730, timeStamp: 48,
  }));
  const layout = store.getCardsPanels();
  assert.strictEqual(layout.spans.views, 3,
    "планшет: выбранная ширина 3 не сохранилась (" + layout.spans.views + ")");
  assert.strictEqual(layout.spans.player, 12,
    "планшет: drop перезаписал ширину соседа player");
  assert.strictEqual(layout.spans.quick, 4,
    "планшет: drop перезаписал ширину соседа quick");
  assert.strictEqual(layout.spans.info, 3,
    "планшет: упаковка без дыр не подстроила info под ряд views 3 + info 3");
  assert.strictEqual(gridSignature(app), preview,
    "планшет: итог после drop не совпал с предпросмотром");
});

test("33. resize во время drag: брейкпоинт, призрак и предпросмотр обновляются", function () {
  const app = boot();
  installRects(app);
  global.innerWidth = 1440;
  global.innerHeight = 900;
  const cards = app.MR.cardsPanels;
  const store = app.MR.store;
  const groups = panelNode(app, ".groups-card");

  groups.dispatchEvent(pointer("pointerdown", groups, { clientX: 700, clientY: 800 }));
  harness.flushTimers(450);
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 880, clientY: 300, timeStamp: 32,
  }));
  const desktopGhost = assertAnchorUnderPointer(app, 880, 300, "resize: десктоп");
  assert.strictEqual(desktopGhost.ghost.style.width, "272px", "десктоп: призрак не 272px");
  assert.strictEqual(desktopGhost.ghost.style.height, "106px", "десктоп: призрак не 106px");

  global.innerWidth = 390;
  global.innerHeight = 844;
  global.dispatchEvent({ type: "resize" });
  harness.flushTimers(220);

  assert.strictEqual(cards.isDragging(), true, "resize прервал жест");
  assert.strictEqual(app.document.querySelectorAll(".reorder-ghost--panel").length, 1,
    "после resize остался лишний призрак");
  const mobileGhost = app.document.querySelector(".reorder-ghost--panel");
  assert.strictEqual(mobileGhost.style.width, "208px",
    "после resize призрак не перестроился на 208px");
  assert.strictEqual(mobileGhost.style.height, "86px",
    "после resize призрак не перестроился на 86px");
  const rebuiltTranslate = /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(mobileGhost.style.transform);
  assert.ok(rebuiltTranslate && Number(rebuiltTranslate[1]) > -9000,
    "пересобранный призрак остался за экраном (кеш позиции не сброшен): " +
    mobileGhost.style.transform);
  const meta = app.document.querySelector(".reorder-ghost__meta-text");
  assert.ok(meta && /из 1$/.test(meta.textContent),
    "после resize метка ширины не перешла на одну колонку: " + (meta && meta.textContent));
  Array.from(app.document.querySelectorAll("[data-cards-panel]")).forEach(function (node) {
    if (node.hidden) return;
    assert.ok(/span 1$/.test(node.style.gridColumn),
      "панель не перестроилась в одну колонку: " + node.style.gridColumn);
  });
  // Указатель переезжает в мобильный viewport — точка захвата остаётся под ним.
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 195, clientY: 300, timeStamp: 40,
  }));
  assertAnchorUnderPointer(app, 195, 300, "resize: телефон");

  const spansBefore = store.getCardsPanels().spans;
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 195, clientY: 300, timeStamp: 48,
  }));
  assert.deepStrictEqual(store.getCardsPanels().spans, spansBefore,
    "drop после resize на телефоне перезаписал ширины");
});

test("34. aria-live: позиция считается по видимым панелям", function () {
  const app = boot();
  installRects(app);
  const store = app.MR.store;
  store.setCardsPanelHidden("quick", true);
  store.setCardsPanelHidden("info", true);

  dragPanel(app, ".groups-card", [700, 800], [200, 10]);
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 200, clientY: 10, timeStamp: 48,
  }));
  harness.flushTimers(40);
  const live = app.document.getElementById("cards-panels-live");
  assert.ok(live && /Группы станций: позиция 1 из 3\./.test(live.textContent),
    "живая область считает скрытые панели: " + (live && live.textContent));
});

test("35. pointer capture: захват на старте, release в teardown, потеря отменяет жест", function () {
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const store = app.MR.store;
  const main = app.document.querySelector("#main");
  const calls = [];
  let captured = null;
  main.setPointerCapture = function (id) { captured = id; calls.push("capture:" + id); };
  main.hasPointerCapture = function (id) { return captured === id; };
  main.releasePointerCapture = function (id) {
    if (captured === id) captured = null;
    calls.push("release:" + id);
  };

  const player = panelNode(app, ".player-card");
  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  assert.deepStrictEqual(calls, [],
    "захват на простом нажатии перенацелит click на #main: " + JSON.stringify(calls));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест не начался");
  assert.ok(calls.indexOf("capture:1") !== -1,
    "нет захвата указателя при подъёме панели: " + JSON.stringify(calls));

  // Потеря захвата (браузер/система) отменяет жест, но не пишет в стор.
  const before = store.getCardsPanels();
  captured = null;
  main.dispatchEvent({ type: "lostpointercapture", pointerId: 1, bubbles: true, cancelable: true });
  harness.flushTimers(20);
  assert.strictEqual(cards.isBusy(), false, "потеря pointer capture не завершила жест");
  assert.deepStrictEqual(store.getCardsPanels(), before,
    "потеря pointer capture изменила раскладку");
  harness.flushTimers(220); // призрак гаснет ~150 мс
  assert.ok(!app.document.querySelector(".reorder-ghost--panel"),
    "после потери capture остался призрак");

  // Чужой pointerId в lostpointercapture жест не трогает.
  const second = boot();
  installRects(second);
  const main2 = second.document.querySelector("#main");
  let captured2 = null;
  main2.setPointerCapture = function (id) { captured2 = id; calls.push("capture:" + id); };
  main2.hasPointerCapture = function (id) { return captured2 === id; };
  main2.releasePointerCapture = function (id) {
    if (captured2 === id) captured2 = null;
    calls.push("release:" + id);
  };
  const groups = panelNode(second, ".groups-card");
  groups.dispatchEvent(pointer("pointerdown", groups, { clientX: 700, clientY: 800 }));
  harness.flushTimers(450);
  main2.dispatchEvent({ type: "lostpointercapture", pointerId: 2, bubbles: true });
  harness.flushTimers(20);
  assert.strictEqual(second.MR.cardsPanels.isDragging(), true,
    "чужой lostpointercapture прервал жест");
  second.document.dispatchEvent(pointer("pointerup", second.document, {
    clientX: 200, clientY: 20, timeStamp: 48,
  }));
  assert.ok(calls.indexOf("release:1") !== -1,
    "захват не снят после drop: " + JSON.stringify(calls));
  assert.strictEqual(second.MR.cardsPanels.isBusy(), false, "жест не завершился");
});

test("36. apply идемпотентен, MutationObserver отключается в dispose", function () {
  const observers = [];
  global.MutationObserver = class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.observed = null;
      this.disconnected = false;
      observers.push(this);
    }
    observe(node, options) { this.observed = { node: node, options: options }; }
    disconnect() { this.disconnected = true; }
    takeRecords() { return []; }
  };
  try {
    const app = boot();
    assert.strictEqual(observers.length, 1, "init не создал MutationObserver");
    assert.ok(observers[0].observed && observers[0].observed.options.subtree === true,
      "MutationObserver не наблюдает поддерево #main");

    const main = app.document.querySelector("#main");
    const append = harness.spy(main, "appendChild");
    app.MR.store.setCardsPanels({ order: ["groups", "player", "views", "quick", "info"] });
    const moved = append.calls.length;
    assert.ok(moved >= 1, "смена порядка не переставила узлы");
    app.MR.cardsPanels.apply();
    assert.strictEqual(append.calls.length, moved,
      "повторный apply снова переставил узлы (риск цикла MutationObserver)");
    append.restore();

    app.MR.cardsPanels.dispose();
    assert.strictEqual(observers[0].disconnected, true,
      "dispose не отключил MutationObserver");
  } finally {
    delete global.MutationObserver;
  }
});

test("37. повторный init/dispose снимает слушатели, классы и временные узлы", function () {
  const app = boot({ init: false });
  const cards = app.MR.cardsPanels;
  const doc = app.document;
  cards.init();
  assert.ok(doc.querySelector("#main").classList.contains("cards-panels-host"),
    "init не включил сетку панелей");
  assert.ok(doc.getElementById("cards-panels-live"), "init не создал живую область");

  cards.dispose();
  assert.strictEqual(doc.querySelector(".cards-panels-host"), null,
    "dispose оставил класс сетки панелей");
  assert.strictEqual(doc.getElementById("cards-panels-live"), null,
    "dispose оставил живую область");
  ["pointermove", "pointerup", "pointercancel", "lostpointercapture"].forEach(function (type) {
    assert.strictEqual((doc._listeners[type] || []).length, 0,
      "dispose оставил слушатель " + type);
  });
  assert.strictEqual((global._listeners.blur || []).length, 0,
    "dispose оставил слушатель blur");

  cards.init();
  assert.strictEqual(doc.querySelectorAll("[data-cards-panel]").length, 5,
    "повторный init не собрал панели");
  assert.ok(doc.getElementById("cards-panels-live"), "повторный init не вернул живую область");
  cards.dispose();
});

test("38. #info-card вне #main: остальные пакуются без дыры и встают на место", function () {
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const main = app.document.querySelector("#main");
  const info = panelNode(app, "#info-card");
  const layout = app.MR.store.getCardsPanels();

  info.remove();
  app.body.appendChild(info);
  cards.apply();

  const withoutInfo = cards.planLayout(
    { order: layout.order, spans: layout.spans, hidden: ["info"] },
    cards.breakpointFor(global.innerWidth)
  );
  assertNoInternalHoles(withoutInfo, 12, "без #info-card");
  withoutInfo.positions.forEach(function (position) {
    const selector = {
      player: ".player-card", views: ".views-card", quick: ".quick-card", groups: ".groups-card",
    }[position.id];
    const node = panelNode(app, selector);
    assert.strictEqual(node.style.gridRow, String(position.row + 1),
      position.id + ": строка не пересчитана без отсутствующей панели");
    assert.strictEqual(node.style.gridColumn, (position.col + 1) + " / span " + position.span,
      position.id + ": колонка не пересчитана без отсутствующей панели");
  });

  main.appendChild(info);
  cards.apply();
  const withInfo = cards.planLayout(
    { order: layout.order, spans: layout.spans, hidden: [] },
    cards.breakpointFor(global.innerWidth)
  );
  withInfo.positions.forEach(function (position) {
    const selector = {
      player: ".player-card", views: ".views-card", info: "#info-card",
      quick: ".quick-card", groups: ".groups-card",
    }[position.id];
    const node = panelNode(app, selector);
    assert.strictEqual(node.style.gridRow, String(position.row + 1),
      position.id + ": после возврата панели строка не пересчитана");
    assert.strictEqual(node.style.gridColumn, (position.col + 1) + " / span " + position.span,
      position.id + ": после возврата панели колонка не пересчитана");
  });
  assert.deepStrictEqual(panelOrder(app), layout.order,
    "после возврата панели порядок узлов не совпал с раскладкой");

  // 3.20.17 (P2): отсутствующий в #main #info-card — такой же невидимый
  // слот, как hidden. Drop «Плеера» в конец должен совпасть с предпросмотром,
  // а live-счётчик — считать реально присутствующие панели.
  info.remove();
  app.body.appendChild(info);
  cards.apply();
  const mainRect = main.getBoundingClientRect;
  main.getBoundingClientRect = function () { return rect(0, 0, 900, 1000); };
  let events = 0;
  app.MR.store.on("ui", function () { events += 1; });
  const player = panelNode(app, ".player-card");

  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "P2: жест не начался");
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 700, clientY: 850, timeStamp: 32,
  }));
  const preview = gridSignature(app);
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 700, clientY: 850, timeStamp: 48,
  }));

  assert.strictEqual(events, 1, "P2: drop должен записать раскладку одним действием");
  assert.strictEqual(gridSignature(app), preview,
    "P2: итог drop при отсутствующем #info-card не совпал с предпросмотром");
  assert.deepStrictEqual(app.MR.store.getCardsPanels().order,
    ["views", "quick", "info", "groups", "player"],
    "P2: «Плеер» не встал в конец полного order");
  harness.flushTimers(40);
  const live = app.document.getElementById("cards-panels-live");
  assert.ok(live && /Плеер: позиция 4 из 4\./.test(live.textContent),
    "P2: живая область считает отсутствующую панель: " + (live && live.textContent));
  main.getBoundingClientRect = mainRect;
});

test("39. eye-off при двух видимых панелях; у последней зоны нет", function () {
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const store = app.MR.store;
  ["views", "quick", "info"].forEach(function (id) { store.setCardsPanelHidden(id, true); });
  assert.deepStrictEqual(store.getCardsPanels().hidden, ["views", "quick", "info"],
    "подготовка сценария: скрыты не те панели");

  dragPanel(app, ".player-card", [200, 80], null);
  const zone = app.document.getElementById("cards-panel-hidezone");
  assert.ok(zone, "при двух видимых панелях зона скрытия не создана");
  const bounds = cards.hideZoneRect(global.innerWidth, global.innerHeight);
  const centerX = (bounds.left + bounds.right) / 2;
  const centerY = (bounds.top + bounds.bottom) / 2;
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: centerX, clientY: centerY, timeStamp: 32,
  }));
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: centerX, clientY: centerY, timeStamp: 48,
  }));
  assert.deepStrictEqual(store.getCardsPanels().hidden, ["views", "quick", "info", "player"],
    "drop на зону не скрыл панель при двух видимых");

  // Осталась одна видимая панель: зона не создаётся, drop её не скрывает.
  dragPanel(app, ".groups-card", [700, 800], null);
  assert.strictEqual(app.document.getElementById("cards-panel-hidezone"), null,
    "зона скрытия появилась для последней видимой панели");
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: centerX, clientY: centerY, timeStamp: 48,
  }));
  assert.strictEqual(panelNode(app, ".groups-card").hidden, false,
    "drop последней панели её скрыл");
  assert.strictEqual(store.getCardsPanels().hidden.length, 4,
    "набор скрытых панелей изменился после drop последней");
});

test("40. уровень задаётся строкой: над соседом — перед ним, ниже последней — в конец", function () {
  const app = boot({ init: false });
  const cards = app.MR.cardsPanels;
  const desktop = cards.breakpointFor(1440);
  const rows = cards.buildRows([
    { id: "a", rect: rect(0, 0, 900, 200) },
    { id: "b", rect: rect(0, 220, 560, 520) },
    { id: "c", rect: rect(580, 220, 900, 520) },
  ]);
  const order = ["a", "b", "c"];
  const base = {
    bp: desktop,
    rowRect: rect(0, 0, 900, 600),
    availableOrder: order,
    ownIndex: 3,
    storedSpan: 4,
    originFor: function () { return "left"; },
  };

  // Указатель над панелью второй строки вставляет перед ней (b), а не в конец.
  const above = cards.resolvePlacement(rows, 100, 240, base);
  assert.strictEqual(above.anchorId, "b", "целевая панель строки не b");
  assert.strictEqual(above.index, 1, "вставка перед b не дала индекс 1");

  // Ниже последней строки — только конец, независимо от x.
  const below = cards.resolvePlacement(rows, 100, 700, base);
  assert.strictEqual(below.index, 3, "ниже последней строки вставка не в конец");

  // Панель из конца, пришедшая справа, у своего края остаётся после соседа.
  const own = cards.resolvePlacement(rows, 880, 240, Object.assign({}, base, {
    originFor: function () { return "right"; },
  }));
  assert.strictEqual(own.anchorId, "c", "правая панель строки не c");
  assert.strictEqual(own.index, 3, "панель справа должна вставляться после c");
  assert.strictEqual(own.span, 4, "у своего края ширина должна остаться минимальной");
});

/* --------------------------------------------------------------------------
   12. 3.20.16: кеш слотов при FLIP и горячий путь pointermove
   -------------------------------------------------------------------------- */

test("41. FLIP соседей не попадает в кеш слотов при scroll во время drag", function () {
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const doc = app.document;

  // Стаб геометрии: базовый rect + translate из inline style.transform — ровно
  // то, что оставляют FLIP-перетекания соседей. В FakeNode-DOM rect панели не
  // зависит от grid-стилей, поэтому сдвиг эмулируем transform'ом.
  const bases = new Map();
  Array.from(doc.querySelectorAll("[data-cards-panel]")).forEach(function (node) {
    const base = node.getBoundingClientRect();
    bases.set(node, base);
    node.getBoundingClientRect = function () {
      const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(node.style.transform || "");
      const dx = match ? Number(match[1]) : 0;
      const dy = match ? Number(match[2]) : 0;
      return rect(base.left + dx, base.top + dy, base.right + dx, base.bottom + dy);
    };
  });

  dragPanel(app, ".groups-card", [700, 800], [200, 300]);
  const gap = doc.querySelector(".cards-panel-gap");
  assert.ok(gap, "щель не создана");
  const signature = gridSignature(app);
  const gapCell = gap.style.gridRow + ":" + gap.style.gridColumn;

  // Соседи получили FLIP-translate после смены индекса вставки.
  const neighbours = [".player-card", ".views-card", ".quick-card", "#info-card"];
  neighbours.forEach(function (selector) {
    panelNode(app, selector).style.transform = "translate(0px, 900px)";
  });

  doc.dispatchEvent({ type: "scroll", cancelable: true });
  harness.flushTimers(120);

  assert.strictEqual(cards.isDragging(), true, "scroll прервал жест");
  assert.strictEqual(gridSignature(app), signature,
    "scroll во время FLIP сдвинул кеш слотов и вставку");
  assert.strictEqual(gap.style.gridRow + ":" + gap.style.gridColumn, gapCell,
    "щель уехала после scroll во время FLIP");
  neighbours.forEach(function (selector) {
    assert.strictEqual(panelNode(app, selector).style.transform, "",
      selector + ": FLIP-transform не снят перед замерами слотов");
  });
  cards.cancel();
});

test("42. pointermove: не больше двух проходов замеров, ранний выход вне смены зоны", function () {
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const nodes = Array.from(app.document.querySelectorAll("[data-cards-panel]"));
  let reads = 0;
  nodes.forEach(function (node) {
    const original = node.getBoundingClientRect;
    node.getBoundingClientRect = function () {
      reads += 1;
      return original.call(node);
    };
  });

  const groups = panelNode(app, ".groups-card");
  groups.dispatchEvent(pointer("pointerdown", groups, { clientX: 700, clientY: 800 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест не начался");

  // Слотов-соседей N−1 (источник поднят): «до» для FLIP + «после» = не больше
  // 2·(N−1) чтений getBoundingClientRect за одно движение.
  const involved = nodes.length - 1;
  reads = 0;
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 200, clientY: 300, timeStamp: 32,
  }));
  assert.ok(reads > 0, "замеры слотов при движении вообще не выполнялись");
  assert.ok(reads <= 2 * involved,
    "за один pointermove " + reads + " замеров (лимит " + (2 * involved) + ")");

  // Повторный pointermove внутри той же зоны: index и span не изменились —
  // раскладка не переупаковывается и геометрия не читается.
  reads = 0;
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 205, clientY: 300, timeStamp: 48,
  }));
  assert.strictEqual(reads, 0,
    "движение внутри той же зоны переупаковало раскладку: " + reads + " замеров");
  cards.cancel();
});

/* --------------------------------------------------------------------------
   13. 3.20.17: источник истины drop, фокус из prepare, чистка мёртвого кода
   -------------------------------------------------------------------------- */

test("43. внешнее изменение порядка во время жеста отменяет drop без записи", function () {
  const app = boot();
  installRects(app);
  const store = app.MR.store;
  const cards = app.MR.cardsPanels;
  const player = panelNode(app, ".player-card");
  const external = ["groups", "player", "views", "quick", "info"];
  let events = 0;
  store.on("ui", function () { events += 1; });

  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест не начался");
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 700, clientY: 280, timeStamp: 32,
  }));
  // Другой модуль/импорт переставил панели, пока указатель ещё держит панель.
  store.setCardsPanels({ order: external });
  assert.deepStrictEqual(store.getCardsPanels().order, external,
    "подготовка: внешний порядок не применился");
  const externalEvents = events;

  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 700, clientY: 280, timeStamp: 48,
  }));
  assert.strictEqual(cards.isBusy(), false, "жест не завершился");
  assert.deepStrictEqual(store.getCardsPanels().order, external,
    "drop затёр внешнее изменение порядка");
  assert.strictEqual(events, externalEvents,
    "отменённый drop опубликовал лишнее событие ui");
  assert.deepStrictEqual(panelOrder(app), external,
    "DOM не показал актуальный внешний порядок после отмены");
  harness.flushTimers(40);
  const live = app.document.getElementById("cards-panels-live");
  assert.ok(live && live.textContent === "",
    "отменённый drop объявил позицию: " + (live && live.textContent));
});

test("44. фокус для возврата снимается в prepare до блюра, а не в finish", function () {
  const app = boot();
  installRects(app);
  const focusTarget = app.document.querySelector('[data-command="stations:view"]');
  assert.ok(focusTarget, "в «Станциях и разделах» нет кнопки для проверки фокуса");
  focusTarget.focus();
  assert.strictEqual(app.document.activeElement, focusTarget, "кнопка не получила фокус");
  const player = panelNode(app, ".player-card");

  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  // Реальный браузер снимает фокус с кнопки при нажатии; FakeNode этого не
  // делает — эмулируем блюр после prepare, до удержания и finish.
  focusTarget.blur();
  assert.strictEqual(app.document.activeElement, app.document.body,
    "подготовка: фокус не потерян до удержания");
  harness.flushTimers(450);
  assert.strictEqual(app.MR.cardsPanels.isDragging(), true, "жест не начался");
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 650, clientY: 280, timeStamp: 32,
  }));
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 650, clientY: 280, timeStamp: 48,
  }));

  assert.deepStrictEqual(app.MR.store.getCardsPanels().order,
    ["views", "player", "quick", "info", "groups"],
    "подготовка: drop не переставил панель");
  assert.ok(app.document.activeElement === focusTarget,
    "после drop фокус вернулся не к элементу, снятому в prepare");
});

test("45. статический аудит: мёртвые поля и классы жеста панелей удалены", function () {
  const source = read("js/ui/cards-panels.js");
  ["previewOrder", "is-cards-panels-over-hide", "is-cards-panels-dragging"].forEach(function (name) {
    assert.strictEqual(source.indexOf(name), -1, "осталось мёртвое имя " + name);
  });
  assert.ok(!/\bpointerType\b/.test(source),
    "s.pointerType всё ещё записывается без использования");
  ["is-panel-dragging", "is-reordering", "cards-panels-host"].forEach(function (name) {
    assert.ok(source.indexOf(name) !== -1, "потерян нужный класс " + name);
  });
  const css = read("css/layouts/cards-panels.css") + read("css/reorder.css");
  assert.ok(css.indexOf("is-cards-panels-over-hide") === -1 &&
    css.indexOf("is-cards-panels-dragging") === -1,
    "в CSS есть правила удалённых классов — верни классы в JS или убери CSS");
});

test("46. fallback moveCardsPanel получает индекс полного order при скрытой панели", function () {
  const app = boot();
  installRects(app);
  const store = app.MR.store;
  const cards = app.MR.cardsPanels;
  store.setCardsPanelHidden("views", true);
  // Имитируем стор без setCardsPanels (старый API): drop идёт fallback'ом.
  store.setCardsPanels = undefined;
  const player = panelNode(app, ".player-card");
  let events = 0;
  store.on("ui", function () { events += 1; });

  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест не начался");
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 700, clientY: 850, timeStamp: 32,
  }));
  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 700, clientY: 850, timeStamp: 48,
  }));

  assert.deepStrictEqual(store.getCardsPanels().order,
    ["views", "quick", "info", "groups", "player"],
    "fallback вставил панель не в конец полного order (передан индекс видимых слотов?)");
  assert.strictEqual(events, 1, "fallback должен записать раскладку одним действием");
});

test("47. отпущенная кнопка до удержания не поднимает панель (buttons=0)", function () {
  // P5 (3.20.19): pointerup мог потеряться за окном — таймер удержания
  // поднимал панель «сама». start() сверяет buttons, снятые последним
  // pointermove.
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const node = panelNode(app, ".views-card");
  const box = node.getBoundingClientRect();

  node.dispatchEvent(pointer("pointerdown", node, {
    clientX: box.left + box.width / 2,
    clientY: box.top + box.height / 2,
    buttons: 1,
  }));
  // Кнопку отпустили за пределами окна: pointerup не пришёл, но pointermove
  // с buttons=0 доставлен.
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: box.left + box.width / 2 + 3,
    clientY: box.top + box.height / 2,
    buttons: 0,
    timeStamp: 16,
  }));
  harness.flushTimers(450);

  assert.strictEqual(cards.isDragging(), false,
    "панель поднялась после отпускания кнопки (buttons=0)");
  assert.strictEqual(app.document.querySelector(".reorder-ghost--panel"), null,
    "призрак появился после отпускания кнопки");
  assert.strictEqual(app.document.getElementById("cards-panel-hidezone"), null,
    "зона скрытия появилась после отпускания кнопки");
  assert.strictEqual(cards.isBusy(), false, "сессия жеста не снята");
});

test("48. visibilitychange отменяет подготовку и активный жест", function () {
  // P5 (3.20.19): в фоновой вкладке blur/pointerup могут не прийти — жест
  // обязан сниматься сам, без записи в стор.
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const store = app.MR.store;
  const doc = app.document;
  const before = store.getCardsPanels();
  let events = 0;
  store.on("ui", function () { events += 1; });

  // document.hidden в настоящем DOM — только геттер; подменяем конфигурируемым
  // свойством и восстанавливаем, чтобы стенд не зависел от FakeNode.
  const hadOwnHidden = Object.prototype.hasOwnProperty.call(doc, "hidden");
  const originalHidden = doc.hidden;
  function setHidden(value) {
    Object.defineProperty(doc, "hidden", {
      configurable: true,
      writable: true,
      value: value,
    });
  }
  function restoreHidden() {
    Object.defineProperty(doc, "hidden", {
      configurable: true,
      writable: true,
      value: hadOwnHidden ? originalHidden : false,
    });
  }

  // 1. Подготовка (до 400 мс): после ухода вкладки подъёма быть не должно.
  const views = panelNode(app, ".views-card");
  const box = views.getBoundingClientRect();
  views.dispatchEvent(pointer("pointerdown", views, {
    clientX: box.left + box.width / 2,
    clientY: box.top + box.height / 2,
    buttons: 1,
  }));
  setHidden(true);
  doc.dispatchEvent({ type: "visibilitychange" });
  restoreHidden();
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), false, "подготовка пережила уход вкладки в фон");
  assert.strictEqual(cards.isBusy(), false, "сессия подготовки не снята");

  // 2. Активный жест: отмена без записи и без объявления.
  views.dispatchEvent(pointer("pointerdown", views, {
    clientX: box.left + box.width / 2,
    clientY: box.top + box.height / 2,
    buttons: 1,
  }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест не начался");
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: box.left + 20, clientY: 850, timeStamp: 32, buttons: 1,
  }));
  setHidden(true);
  doc.dispatchEvent({ type: "visibilitychange" });
  restoreHidden();
  harness.flushTimers(400);

  assert.strictEqual(cards.isDragging(), false, "активный жест пережил уход вкладки в фон");
  assert.strictEqual(app.document.querySelector(".reorder-ghost--panel"), null,
    "призрак остался после отмены по visibilitychange");
  assert.strictEqual(app.document.getElementById("cards-panel-hidezone"), null,
    "зона скрытия осталась после отмены по visibilitychange");
  assert.deepStrictEqual(store.getCardsPanels(), before,
    "отмена по visibilitychange записала раскладку в стор");
  assert.strictEqual(events, 0,
    "отмена по visibilitychange опубликовала событие ui");
  const live = app.document.getElementById("cards-panels-live");
  assert.strictEqual(live.textContent, "",
    "отмена по visibilitychange озвучила позицию: " + JSON.stringify(live.textContent));
});

test("49. dispose во время жеста не оставляет узлов и таймеров", function () {
  // P7 (3.20.19): таймеры announce/leaveGhost/click-suppressor переживали
  // dispose(), а призрак удалялся асинхронно.
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const doc = app.document;
  const node = panelNode(app, ".views-card");
  const box = node.getBoundingClientRect();

  node.dispatchEvent(pointer("pointerdown", node, {
    clientX: box.left + box.width / 2,
    clientY: box.top + box.height / 2,
    buttons: 1,
  }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест не начался");
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: box.left + 40, clientY: 850, timeStamp: 32, buttons: 1,
  }));

  cards.dispose();
  assert.strictEqual(doc.querySelector(".reorder-ghost--panel"), null,
    "dispose оставил призрак панели (удаляется асинхронно)");
  assert.strictEqual(doc.getElementById("cards-panel-hidezone"), null,
    "dispose оставил зону скрытия");
  assert.strictEqual(doc.getElementById("cards-panels-live"), null,
    "dispose оставил живую область");
  assert.strictEqual(cards.isBusy(), false, "dispose не снял сессию жеста");

  // Созревшие таймеры прошлого жеста не должны ничего писать/падать.
  harness.flushTimers(700);
  assert.strictEqual(doc.querySelector(".reorder-ghost--panel"), null,
    "отложенное удаление призрака после dispose оставило узел");
  assert.strictEqual(doc.getElementById("cards-panels-live"), null,
    "announce-таймер воскресил живую область после dispose");

  // Повторный dispose безопасен.
  cards.dispose();
});

/* --------------------------------------------------------------------------
   14. 3.20.22: модель drop как на рабочем столе Android
   -------------------------------------------------------------------------- */

test("50. две панели на всю ширину, друг над другом: drag в бок делит строку", function () {
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const store = app.MR.store;
  // Оставляем две панели, обе на всю ширину и друг над другом.
  ["quick", "info", "groups"].forEach(function (id) { store.setCardsPanelHidden(id, true); });
  store.setCardsPanels({ spans: { player: 12, views: 12 } });
  panelNode(app, ".views-card").getBoundingClientRect = function () {
    return rect(0, 220, 900, 700);
  };

  const views = panelNode(app, ".views-card");
  views.dispatchEvent(pointer("pointerdown", views, { clientX: 280, clientY: 460 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест не начался");

  // Указатель в правой четверти строки плеера (панель пришла снизу-справа):
  // views должна стать узкой, а player — занять остаток строки.
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 700, clientY: 100, timeStamp: 32,
  }));
  const meta = app.document.querySelector(".reorder-ghost__meta-text");
  assert.ok(meta && /Ширина 4 из 12/.test(meta.textContent),
    "призрак не показал узкую ширину у своего края: " + (meta && meta.textContent));
  assert.ok(/span 4$/.test(views.style.gridColumn),
    "предпросмотр не сузил views до 4: " + views.style.gridColumn);
  assert.ok(/span 8$/.test(panelNode(app, ".player-card").style.gridColumn),
    "player не занял остаток строки (8): " + panelNode(app, ".player-card").style.gridColumn);

  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 700, clientY: 100, timeStamp: 48,
  }));
  const layout = store.getCardsPanels();
  const visibleOrder = layout.order.filter(function (id) {
    return layout.hidden.indexOf(id) === -1;
  });
  assert.deepStrictEqual(visibleOrder, ["player", "views"],
    "drop поменял порядок, хотя ширина должна просто разделиться");
  assert.strictEqual(layout.spans.views, 4,
    "drop не сохранил узкую ширину views: " + layout.spans.views);
  assert.strictEqual(layout.spans.player, 8,
    "drop не распределил ширину player: " + layout.spans.player);
});

test("51. ширина зоны не зависит от ширины соседа и его размеров", function () {
  const app = boot({ init: false });
  const cards = app.MR.cardsPanels;
  const desktop = cards.breakpointFor(1440);
  const options = {
    bp: desktop,
    rowRect: rect(0, 0, 900, 400),
    availableOrder: ["a", "b"],
    ownIndex: 0,
    storedSpan: 6,
    originFor: function () { return "right"; },
  };

  const narrow = cards.buildRows([{ id: "b", rect: rect(0, 0, 400, 120) }]);
  const wide = cards.buildRows([{ id: "b", rect: rect(0, 0, 800, 120) }]);
  const first = cards.resolvePlacement(narrow, 700, 40, options);
  const second = cards.resolvePlacement(wide, 700, 40, options);
  assert.strictEqual(first.span, second.span,
    "ширина зоны зависит от ширины соседа: " + first.span + " ≠ " + second.span);
  assert.strictEqual(first.span, 4, "правая четверть строки должна давать 4");
  assert.strictEqual(first.index, second.index,
    "место вставки зависит от ширины соседа");
});

test("52. движение внутри своей панели не переупаковывает сетку; уход и возврат — своё место", function () {
  const app = boot();
  installRects(app);
  const cards = app.MR.cardsPanels;
  const store = app.MR.store;
  const before = store.getCardsPanels();
  const player = panelNode(app, ".player-card");

  player.dispatchEvent(pointer("pointerdown", player, { clientX: 200, clientY: 80 }));
  harness.flushTimers(450);
  assert.strictEqual(cards.isDragging(), true, "жест не начался");

  const signature = gridSignature(app);
  // Движение внутри собственной карточки: ширина и порядок не меняются.
  [ [220, 90], [300, 150], [700, 180] ].forEach(function (point) {
    app.document.dispatchEvent(pointer("pointermove", app.document, {
      clientX: point[0], clientY: point[1], timeStamp: 32,
    }));
  });
  assert.strictEqual(gridSignature(app), signature,
    "движение внутри своей панели переупаковало сетку");
  assert.strictEqual(store.getCardsPanels().spans.player, before.spans.player,
    "движение внутри своей панели изменило ширину");

  // Уход на соседнюю панель — предпросмотр меняется.
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 650, clientY: 280, timeStamp: 40,
  }));
  assert.notStrictEqual(gridSignature(app), signature,
    "уход на соседнюю панель не дал предпросмотра");

  // Возврат на своё место — раскладка возвращается к исходной.
  app.document.dispatchEvent(pointer("pointermove", app.document, {
    clientX: 200, clientY: 80, timeStamp: 48,
  }));
  assert.strictEqual(gridSignature(app), signature,
    "возврат в свою панель не вернул исходную раскладку");

  app.document.dispatchEvent(pointer("pointerup", app.document, {
    clientX: 200, clientY: 80, timeStamp: 56,
  }));
  harness.flushTimers(40);
  assert.deepStrictEqual(store.getCardsPanels(), before,
    "drop в своё место изменил раскладку");
  const live = app.document.getElementById("cards-panels-live");
  assert.ok(live && live.textContent === "",
    "drop в своё место объявил позицию: " + (live && live.textContent));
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
