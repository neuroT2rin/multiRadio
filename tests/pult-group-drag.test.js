/**
 * tests/pult-group-drag.test.js — перетаскивание групп в библиотеке «Пульта».
 *
 * Запуск: node tests/pult-group-drag.test.js
 *
 * Проверяется поведение на фейковом DOM из tests/_harness.js (реальные
 * `js/ui/pult/library.js`, `js/core/state.js` и таймеры):
 *   1. чистые функции порядка: слот по серединам строк (границы, пустой
 *      список), аргументы `store.moveGroup`, итоговый порядок;
 *   2. жест: удержание (260 мс), линия-указатель, отсутствие перестановки
 *      до drop, `moveGroup` ровно один раз с правильными аргументами,
 *      мгновенный итог без кадра отката;
 *   2a. линия — обычный индикатор места вставки: показывается и на текущей
 *      позиции группы (до/после себя, первая/последняя строка, единственная
 *      оставшаяся видимая строка), а drop на своём месте стор не трогает;
 *   3. отмена: движение до удержания (это скролл/клик), Esc, pointercancel;
 *   4. клик после drag не выбирает группу (и не доходит до ✎);
 *   5. клавиатура Ctrl/⌘ + ↑/↓, фокус и озвучивание через #reorder-live;
 *   6. автопрокрутка к краю живёт только во время жеста;
 *   7. CSS-гейт: линия объявлена только под html[data-layout="console"],
 *      в «Карточках» её нет.
 *   8. копия плашки (3.20.7): появляется после удержания, 1:1 по DOM/размеру/
 *      фону, без id/data-хуков и drag-эффектов, схвачена за точку pointerdown,
 *      следует за указателем, переживает перерисовку/скрытие строки и
 *      удаляется на drop/cancel/Esc/blur/dispose.
 *   9. исходная строка (3.20.8): до удержания видима, после — вне потока
 *      (`.is-drag-source`), копия независима; слоты/линия считаются без неё,
 *      drop/отмена/render возвращают строку, автопрокрутка берёт новый max.
 *   10. копия без правых элементов (3.20.9): в копии нет ✎ и счётчика, имя и
 *      иконка на месте, ширина/высота/позиция/anchor как у строки; сама
 *      строка списка сохраняет ✎ и число, копия удаляется на drop/Esc.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const harness = require("./_harness.js");

const ROOT = path.resolve(__dirname, "..");
const CONSOLE_CSS = fs.readFileSync(path.join(ROOT, "css", "layouts", "console.css"), "utf8");
const CARDS_CSS = fs.readFileSync(path.join(ROOT, "css", "layouts", "cards.css"), "utf8");
const COMPONENTS_CSS = fs.readFileSync(path.join(ROOT, "css", "components.css"), "utf8");
const REORDER_CSS = fs.readFileSync(path.join(ROOT, "css", "reorder.css"), "utf8");
const PULT_INDEX_JS = fs.readFileSync(path.join(ROOT, "js", "ui", "pult", "index.js"), "utf8");

const MODULES = [
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/core/lifecycle.js",
  "js/ui/pult/library.js",
];

const HOLD_MS = 260;
const HTML = [
  '<div id="pult-root">',
  '  <aside class="pult-sidebar" id="pult-sidebar">',
  '    <div class="pult-groups__list" id="pult-groups"></div>',
  "  </aside>",
  "</div>",
  '<div class="sr-only" id="reorder-live" role="status" aria-live="polite"></div>',
].join("\n");

/* --------------------------------------------------------------------------
   Мини-раннер
   -------------------------------------------------------------------------- */

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
  } catch (error) {
    failures.push({ name: name, error: error });
    console.log("  ✗ " + name + " — " + error.message);
    return;
  }
  passed += 1;
  console.log("  ✓ " + name);
}

/* --------------------------------------------------------------------------
   Стенд: настоящие стор и библиотека на фейковом DOM
   -------------------------------------------------------------------------- */

function setup(names) {
  const env = harness.installGlobals({ html: HTML, localStorage: harness.createStorage() });
  delete global.MR;
  harness.loadModules(MODULES, { fresh: true });
  const MR = global.MR;
  MR.store.init();

  const created = (names || []).map(function (name) {
    const result = MR.store.addGroup({ name: name, stationIds: [] });
    assert.ok(result.ok, "группа «" + name + "» не создана");
    return result.group;
  });

  const doc = env.document;
  const root = doc.querySelector("#pult-root");
  const host = doc.querySelector("#pult-groups");
  const calls = { selectGroup: [], selectCategory: [] };
  const state = { category: "all", groupId: null, query: "", workingOnly: false };
  const library = MR.pult.library;
  library.init({
    root: root,
    store: MR.store,
    utils: MR.utils,
    icons: null,
    state: state,
    actions: {
      selectCategory: function (id) { calls.selectCategory.push(id); },
      selectGroup: function (id) { calls.selectGroup.push(id); },
    },
  });

  return {
    env: env,
    MR: MR,
    store: MR.store,
    library: library,
    doc: doc,
    root: root,
    host: host,
    calls: calls,
    state: state,
    groups: created,
  };
}

/**
 * Раскладывает строки списка: top — верх контейнера, height — высота строки.
 * Геометрия вычисляется лениво: скрытая (3.20.8, `.is-drag-source`) строка
 * получает нулевой rect, остальные смыкаются — как display:none в браузере.
 */
function layout(app, top, height) {
  const rows = app.host.querySelectorAll(".pult-group");
  app.host.getBoundingClientRect = function () {
    return { top: top, left: 0, right: 320, bottom: top + 600, width: 320, height: 600 };
  };
  function isHidden(node) {
    return node.hidden || node.classList.contains("is-drag-source");
  }
  rows.forEach(function (row) {
    row.getBoundingClientRect = function () {
      if (isHidden(row)) {
        return { top: top, left: 0, right: 300, bottom: top, width: 300, height: 0 };
      }
      let index = 0;
      const nodes = app.host.querySelectorAll(".pult-group");
      for (let i = 0; i < nodes.length; i += 1) {
        if (nodes[i] === row) break;
        if (!isHidden(nodes[i])) index += 1;
      }
      return {
        top: top + index * height,
        left: 0,
        right: 300,
        bottom: top + (index + 1) * height,
        width: 300,
        height: height,
      };
    };
  });
  return rows;
}

function mainOf(app, groupId) {
  return app.host.querySelector('[data-pult-group="' + groupId + '"]');
}

function pointer(node, type, x, y, extra) {
  const event = Object.assign({
    type: type,
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    clientX: x,
    clientY: y,
    cancelable: true,
  }, extra || {});
  return node.dispatchEvent(event);
}

function docEvent(app, type, x, y, extra) {
  const event = Object.assign({
    type: type,
    pointerId: 1,
    clientX: x || 0,
    clientY: y || 0,
    cancelable: true,
  }, extra || {});
  return app.doc.dispatchEvent(event);
}

function storeOrder(app) {
  return app.store.state.groups.map(function (group) { return group.name; });
}

function domOrder(app) {
  return app.host.querySelectorAll(".pult-group").map(function (row) {
    const main = row.querySelector(".pult-group__main");
    return main ? main.getAttribute("data-pult-group") : "";
  });
}

/** Строки, которые реально остаются в потоке (без `.is-drag-source`). */
function visibleRows(app) {
  return app.host.querySelectorAll(".pult-group").filter(function (row) {
    return !row.classList.contains("is-drag-source");
  });
}

function namesToIds(app, names) {
  return names.map(function (name) {
    const group = app.store.state.groups.filter(function (item) { return item.name === name; })[0];
    return group ? group.id : "";
  });
}

function dropLine(app) {
  return app.doc.querySelector(".pult-group-drop-line");
}

function dragCopy(app) {
  return app.doc.querySelector(".pult-group-drag-copy");
}

function startHold(app, x, y) {
  const ids = domOrder(app);
  pointer(mainOf(app, ids[1]), "pointerdown", x, y);
  harness.flushTimers(HOLD_MS);
  return ids;
}

/* --------------------------------------------------------------------------
   1. Чистые функции
   -------------------------------------------------------------------------- */

console.log("\nПеретаскивание групп «Пульта»");

test("computeSlot: середины строк, границы и пустой список", function () {
  const app = setup();
  const rows = [
    { top: 0, bottom: 27 },
    { top: 27, bottom: 54 },
    { top: 54, bottom: 81 },
  ];
  assert.strictEqual(app.library.computeSlot([], 100), 0, "пустой список → 0");
  assert.strictEqual(app.library.computeSlot(rows, -50), 0, "выше первой середины → 0");
  assert.strictEqual(app.library.computeSlot(rows, 13.4), 0, "до середины первой строки → 0");
  assert.strictEqual(app.library.computeSlot(rows, 13.5), 1, "ровно середина первой → 1");
  assert.strictEqual(app.library.computeSlot(rows, 40), 1, "между серединами → 1");
  assert.strictEqual(app.library.computeSlot(rows, 67.5), 3, "после последней середины → n");
  assert.strictEqual(app.library.computeSlot(rows, 500), 3, "ниже списка → n");
});

test("computeTarget: до/после соседа и drop на своё место", function () {
  const app = setup();
  const target = app.library.computeTarget;

  let result = target(["a", "b", "c"], "b", 0);
  assert.deepStrictEqual(
    { targetId: result.targetId, place: result.place, changed: result.changed },
    { targetId: "a", place: "before", changed: true }
  );

  result = target(["a", "b", "c"], "b", 1);
  assert.strictEqual(result.changed, false, "слот 1 для B — его же место");
  assert.strictEqual(result.targetId, null);

  result = target(["a", "b", "c"], "b", 2);
  assert.deepStrictEqual(
    { targetId: result.targetId, place: result.place, changed: result.changed },
    { targetId: "c", place: "after", changed: true }
  );

  result = target(["a", "b", "c"], "b", 99);
  assert.strictEqual(result.targetId, "c", "слот за пределами клампится в конец");
  assert.strictEqual(result.place, "after");

  result = target(["a", "b", "c"], "a", 1);
  assert.deepStrictEqual(
    { targetId: result.targetId, place: result.place },
    { targetId: "c", place: "before" },
    "A после B → перед C"
  );

  result = target(["a", "b", "c"], "c", 0);
  assert.deepStrictEqual(
    { targetId: result.targetId, place: result.place },
    { targetId: "a", place: "before" }
  );

  assert.strictEqual(target(["a", "b"], "b", 1).changed, false, "один сосед — некуда");
  assert.strictEqual(target(["a", "b", "c"], "a", 0).changed, false,
    "первая строка в своём начале — некуда");
  assert.strictEqual(target(["a", "b", "c"], "c", 2).changed, false,
    "последняя строка в своём конце — некуда");
  assert.strictEqual(target(["a"], "a", 0).changed, false, "единственная строка");
  assert.strictEqual(target([], "b", 0).changed, false, "пустой порядок");
  assert.strictEqual(target(["a", "b"], "ghost", 0).changed, false, "неизвестный id");
});

test("applySlot: итоговый порядок зеркалит store.moveGroup", function () {
  const app = setup();
  assert.deepStrictEqual(app.library.applySlot(["a", "b", "c"], "b", 0), ["b", "a", "c"]);
  assert.deepStrictEqual(app.library.applySlot(["a", "b", "c"], "b", 1), ["a", "b", "c"]);
  assert.deepStrictEqual(app.library.applySlot(["a", "b", "c"], "b", 2), ["a", "c", "b"]);
  assert.deepStrictEqual(app.library.applySlot(["a", "b", "c"], "a", 2), ["b", "c", "a"]);
  assert.deepStrictEqual(app.library.applySlot(["a", "b", "c"], "c", 0), ["c", "a", "b"]);
  assert.deepStrictEqual(app.library.applySlot(["a"], "a", 0), ["a"]);
  assert.deepStrictEqual(app.library.applySlot([], "a", 0), []);
});

/* --------------------------------------------------------------------------
   2. Жест: линия и drop
   -------------------------------------------------------------------------- */

test("жест: линия-указатель, плашки не двигаются, moveGroup на drop", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const before = app.host.querySelectorAll(".pult-group").slice();
  const move = harness.spy(app.store, "moveGroup");

  try {
    const main = mainOf(app, ids[1]);
    pointer(main, "pointerdown", 20, 140);

    // До удержания перетаскивания нет.
    assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 0,
      "линия появилась до удержания");
    harness.flushTimers(HOLD_MS - 1);
    assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 0,
      "линия появилась раньше HOLD_MS");
    harness.flushTimers(1);
    assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 1,
      "после удержания должна быть ровно одна линия");
    assert.ok(app.host.classList.contains("is-group-dragging"), "нет класса жеста");
    assert.strictEqual(move.count(), 0, "стор тронут до drop");

    // Ведём вниз: линия у нижней границы последней видимой строки (конец
    // списка). Исходная Beta скрыта, поэтому остались Alpha (0..27) и
    // Gamma (27..54): 54 − 2/2 = 53.
    docEvent(app, "pointermove", 20, 175);
    const line = app.doc.querySelector(".pult-group-drop-line");
    assert.strictEqual(line.style.top, "53px", "линия не на нижней границе (54 − 1)");
    assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 1,
      "линия должна оставаться одна");

    // Плашки до отпускания не переставляются и не пересоздаются.
    const during = app.host.querySelectorAll(".pult-group").slice();
    assert.deepStrictEqual(during, before, "строки пересозданы во время жеста");
    assert.deepStrictEqual(storeOrder(app), ["Alpha", "Beta", "Gamma"]);
    assert.strictEqual(move.count(), 0, "moveGroup вызван до drop");

    // Отпускание: один вызов с правильными аргументами и мгновенный итог.
    docEvent(app, "pointerup", 20, 175);
    assert.strictEqual(move.count(), 1, "ожидался ровно один moveGroup");
    assert.deepStrictEqual(move.calls[0], [ids[1], ids[2], "after"],
      "неверные аргументы moveGroup");
    assert.deepStrictEqual(storeOrder(app), ["Alpha", "Gamma", "Beta"]);
    assert.deepStrictEqual(domOrder(app), namesToIds(app, ["Alpha", "Gamma", "Beta"]),
      "DOM не совпал с новым порядком сразу после drop");
    assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 0,
      "линия осталась после drop");
    assert.strictEqual(app.host.classList.contains("is-group-dragging"), false,
      "класс жеста остался после drop");
  } finally {
    move.restore();
  }
});

test("жест: drop на своё место не трогает стор", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const move = harness.spy(app.store, "moveGroup");
  try {
    pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
    harness.flushTimers(HOLD_MS);
    // Указатель остаётся в пределах своей строки: слот = own position
    // (после скрытия Beta между Alpha и Gamma — середина Gamma на 40.5).
    docEvent(app, "pointermove", 20, 139);
    docEvent(app, "pointerup", 20, 139);
    assert.strictEqual(move.count(), 0, "moveGroup не должен вызываться");
    assert.deepStrictEqual(storeOrder(app), ["Alpha", "Beta", "Gamma"]);
  } finally {
    move.restore();
  }
});

test("линия: на своём месте видна, как и на реальном слоте", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const move = harness.spy(app.store, "moveGroup");
  try {
    // Указатель в пределах своей строки: слот 1 — это место Beta.
    // 3.20.14: линия стоит на ближайшей границе и на своём месте — между
    // Alpha и Gamma (27 − 2/2 = 26).
    pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
    harness.flushTimers(HOLD_MS);
    assert.ok(dropLine(app), "линия должна существовать во время жеста");
    assert.strictEqual(dropLine(app).style.display, "", "линия скрыта на собственном месте");
    assert.strictEqual(dropLine(app).style.top, "26px", "линия не на границе своего места");

    // Вниз, за середину Gamma: реальный перенос — линия на нижней границе.
    docEvent(app, "pointermove", 20, 175);
    assert.strictEqual(dropLine(app).style.display, "", "линия не показана при переносе");
    assert.strictEqual(dropLine(app).style.top, "53px", "линия не на границе конца списка");

    // Назад в свою строку: снова своё место — линия остаётся индикатором.
    docEvent(app, "pointermove", 20, 139);
    assert.strictEqual(dropLine(app).style.display, "",
      "линия исчезла на собственном месте");
    assert.strictEqual(dropLine(app).style.top, "26px",
      "линия не встала на границу своего места");

    // Вверх, выше середины Alpha: реальный перенос в начало.
    docEvent(app, "pointermove", 20, 110);
    assert.strictEqual(dropLine(app).style.display, "", "линия не вернулась при переносе");
    assert.strictEqual(dropLine(app).style.top, "-1px", "линия не на верхней границе");

    // Отпускание на своём месте ничего не пишет в стор.
    docEvent(app, "pointermove", 20, 139);
    assert.strictEqual(dropLine(app).style.display, "",
      "линия скрыта перед drop на своё место");
    docEvent(app, "pointerup", 20, 139);
    assert.strictEqual(move.count(), 0, "drop на своё место тронул стор");
    assert.deepStrictEqual(storeOrder(app), ["Alpha", "Beta", "Gamma"]);
  } finally {
    move.restore();
  }
});

test("линия: первая и последняя строка — на своём месте видна", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const move = harness.spy(app.store, "moveGroup");
  try {
    // Первая строка: слот 0 — своё место, линия на верхней границе (0 − 1).
    pointer(mainOf(app, ids[0]), "pointerdown", 20, 110);
    harness.flushTimers(HOLD_MS);
    assert.strictEqual(dropLine(app).style.display, "",
      "линия скрыта на месте первой строки");
    assert.strictEqual(dropLine(app).style.top, "-1px",
      "линия не на верхней границе своего места");
    // После скрытия Alpha остались Beta (0..27) и Gamma (27..54).
    // Слот 1 (между Beta и Gamma): середина границы 27 → top 26.
    docEvent(app, "pointermove", 20, 130);
    assert.strictEqual(dropLine(app).style.display, "", "линия не показана при переносе");
    assert.strictEqual(dropLine(app).style.top, "26px", "линия не на границе Beta/Gamma");
    // Слот 2 — конец списка, тоже перенос.
    docEvent(app, "pointermove", 20, 200);
    assert.strictEqual(dropLine(app).style.top, "53px", "линия не в конце списка");
    docEvent(app, "pointerup", 20, 200);
    assert.strictEqual(move.count(), 1, "перенос первой строки в конец не сработал");
    assert.deepStrictEqual(storeOrder(app), ["Beta", "Gamma", "Alpha"]);

    // Последняя строка (теперь Alpha): своё место — слот 2, линия в конце
    // списка (54 − 1).
    layout(app, 100, 27);
    pointer(mainOf(app, ids[0]), "pointerdown", 20, 170);
    harness.flushTimers(HOLD_MS);
    assert.strictEqual(dropLine(app).style.display, "",
      "линия скрыта на месте последней строки");
    assert.strictEqual(dropLine(app).style.top, "53px",
      "линия не на нижней границе своего места");
    // Слот 0 — реальный перенос в начало.
    docEvent(app, "pointermove", 20, 110);
    assert.strictEqual(dropLine(app).style.display, "", "линия не показана при переносе в начало");
    assert.strictEqual(dropLine(app).style.top, "-1px", "линия не на верхней границе");
    docEvent(app, "pointermove", 20, 170);
    assert.strictEqual(dropLine(app).style.display, "",
      "линия исчезла при возврате на своё место");
    assert.strictEqual(dropLine(app).style.top, "53px",
      "линия не встала на границу своего места");
    docEvent(app, "pointerup", 20, 170);
    assert.strictEqual(move.count(), 1, "drop на своё место после переноса тронул стор");
  } finally {
    move.restore();
  }
});

test("жест: перерисовка по событию groups не срывает линию", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const move = harness.spy(app.store, "moveGroup");
  try {
    pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
    harness.flushTimers(HOLD_MS);
    docEvent(app, "pointermove", 20, 175);
    assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 1);

    // Контроллер «Пульта» перерисовывает библиотеку по событию groups —
    // жест должен пережить пересборку строк с той же целью.
    app.library.render();
    assert.ok(app.host.classList.contains("is-group-dragging"), "класс жеста слетел");
    assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 1,
      "линия должна пересоздаться одна");
    // Новые строки в браузере получают настоящую геометрию сами; в фейковом
    // DOM раскладываем их заново и просим библиотеку перемерить геометрию.
    layout(app, 100, 27);
    global.dispatchEvent({ type: "resize" });
    assert.strictEqual(app.doc.querySelector(".pult-group-drop-line").style.top, "53px",
      "цель потерялась после перерисовки");

    docEvent(app, "pointerup", 20, 175);
    assert.strictEqual(move.count(), 1, "drop после перерисовки не сработал");
    assert.deepStrictEqual(storeOrder(app), ["Alpha", "Gamma", "Beta"]);
  } finally {
    move.restore();
  }
});

test("подсветка активной/редактируемой группы сохраняется после drop", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  app.state.category = "group";
  app.state.groupId = ids[1];
  app.library.render();
  assert.ok(mainOf(app, ids[1]).parentNode.classList.contains("is-active"),
    "исходная подсветка не выставлена");

  pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
  harness.flushTimers(HOLD_MS);
  docEvent(app, "pointermove", 20, 175);
  docEvent(app, "pointerup", 20, 175);

  const row = mainOf(app, ids[1]).parentNode;
  assert.ok(row.classList.contains("is-active"),
    "активная группа потеряла подсветку после drop");
  assert.strictEqual(mainOf(app, ids[1]).getAttribute("aria-current"), "page",
    "aria-current не сохранился после drop");
});

/* --------------------------------------------------------------------------
   3. Отмена
   -------------------------------------------------------------------------- */

test("отмена: движение до удержания — это клик, а не drag", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);

  pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
  // Смещение больше порога до удержания — подготовка снимается (скролл).
  docEvent(app, "pointermove", 20, 160);
  harness.flushTimers(600);
  assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 0,
    "жест не должен был начаться");
  assert.deepStrictEqual(storeOrder(app), ["Alpha", "Beta", "Gamma"]);

  // Следующий клик работает как обычно — выбирает группу.
  pointer(mainOf(app, ids[1]), "click", 20, 140);
  assert.deepStrictEqual(app.calls.selectGroup, [ids[1]], "клик по группе сломан");
});

test("отмена: Esc во время жеста не меняет порядок", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const move = harness.spy(app.store, "moveGroup");
  try {
    pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
    harness.flushTimers(HOLD_MS);
    docEvent(app, "pointermove", 20, 175);
    assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 1);

    docEvent(app, "keydown", 0, 0, { key: "Escape" });
    assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 0,
      "линия не снята по Esc");
    assert.strictEqual(move.count(), 0, "Esc не должен менять порядок");
    assert.strictEqual(mainOf(app, ids[1]).parentNode.classList.contains("is-drag-source"), false,
      "Esc оставил исходную строку скрытой");
    assert.strictEqual(visibleRows(app).length, 3,
      "после Esc список не вернул строку в поток");
    assert.deepStrictEqual(storeOrder(app), ["Alpha", "Beta", "Gamma"]);
    harness.flushTimers(200);
    assert.deepStrictEqual(storeOrder(app), ["Alpha", "Beta", "Gamma"]);
  } finally {
    move.restore();
  }
});

test("отмена: pointercancel не меняет порядок и не глотает клик", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const move = harness.spy(app.store, "moveGroup");
  try {
    pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
    harness.flushTimers(HOLD_MS);
    docEvent(app, "pointermove", 20, 175);
    docEvent(app, "pointercancel");
    assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 0);
    assert.strictEqual(move.count(), 0);
    harness.flushTimers(600);

    // Отмена не ставит подавление клика.
    pointer(mainOf(app, ids[1]), "click", 20, 140);
    assert.deepStrictEqual(app.calls.selectGroup, [ids[1]],
      "после pointercancel клик должен работать");
  } finally {
    move.restore();
  }
});

/* --------------------------------------------------------------------------
   4. Клик после drag
   -------------------------------------------------------------------------- */

test("клик после drop не выбирает группу и не открывает ✎", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);

  pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
  harness.flushTimers(HOLD_MS);
  docEvent(app, "pointermove", 20, 175);
  docEvent(app, "pointerup", 20, 175);

  // Браузер присылает click уже по новой строке — он должен быть проглочен.
  const movedMain = mainOf(app, ids[1]);
  pointer(movedMain, "click", 20, 175);
  assert.deepStrictEqual(app.calls.selectGroup, [],
    "клик после drag выбрал группу");

  // Редактор (data-command="group:edit") — проверим, что событие не дошло
  // до слушателя на документе (в браузере это шина команд).
  let commandClicks = 0;
  app.doc.addEventListener("click", function () { commandClicks += 1; });
  pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
  harness.flushTimers(HOLD_MS);
  docEvent(app, "pointermove", 20, 140);
  docEvent(app, "pointerup", 20, 140);
  const edit = app.host.querySelector(".pult-group__edit");
  pointer(edit, "click", 20, 140);
  assert.strictEqual(commandClicks, 0, "клик по ✎ после drag дошёл до шины команд");

  // Следующий настоящий клик снова работает.
  pointer(mainOf(app, ids[1]), "click", 20, 141);
  assert.deepStrictEqual(app.calls.selectGroup, [ids[1]],
    "подавление клика не снялось");
});

/* --------------------------------------------------------------------------
   5. Клавиатура
   -------------------------------------------------------------------------- */

test("клавиатура: Ctrl/⌘ + ↑/↓ переставляет, фокус и озвучивание", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  const move = harness.spy(app.store, "moveGroup");
  try {
    const main = mainOf(app, ids[0]);
    main.focus();
    // Без модификатора — не перестановка.
    app.host.dispatchEvent({ type: "keydown", key: "ArrowDown", ctrlKey: false, cancelable: true });
    assert.strictEqual(move.count(), 0, "стрелка без Ctrl переставила группу");

    app.host.dispatchEvent({ type: "keydown", key: "ArrowDown", ctrlKey: true, cancelable: true });
    assert.strictEqual(move.count(), 1, "Ctrl+↓ не переставил группу");
    assert.deepStrictEqual(move.calls[0], [ids[0], ids[1], "after"],
      "неверные аргументы клавиатурной перестановки");
    assert.deepStrictEqual(domOrder(app), namesToIds(app, ["Beta", "Alpha", "Gamma"]));
    assert.strictEqual(app.doc.activeElement, mainOf(app, ids[0]),
      "фокус не вернулся на переставленную группу");

    harness.flushTimers(20);
    const live = app.doc.getElementById("reorder-live");
    assert.strictEqual(live.textContent, "Alpha: позиция 2 из 3.",
      "позиция не озвучена в #reorder-live");

    // На краю списка — без изменений (и без исключения).
    const first = mainOf(app, ids[1]);
    first.focus();
    app.host.dispatchEvent({ type: "keydown", key: "ArrowUp", metaKey: true, cancelable: true });
    assert.strictEqual(move.count(), 1, "↑ на первой строке сдвинул порядок");
    assert.deepStrictEqual(storeOrder(app), ["Beta", "Alpha", "Gamma"]);
  } finally {
    move.restore();
  }
});

/* --------------------------------------------------------------------------
   6. Автопрокрутка
   -------------------------------------------------------------------------- */

test("автопрокрутка: тикает только во время жеста", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  app.host.scrollTop = 0;
  app.host.scrollHeight = 200;
  app.host.clientHeight = 100;
  const move = harness.spy(app.store, "moveGroup");
  try {
    pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
    harness.flushTimers(HOLD_MS);
    // Указатель у нижнего края (box.bottom = 700, EDGE = 36).
    docEvent(app, "pointermove", 20, 680);
    harness.flushTimers(16);
    assert.strictEqual(app.host.scrollTop, 12, "автопрокрутка не сдвинула список");

    docEvent(app, "pointerup", 20, 680);
    assert.strictEqual(move.count(), 1, "drop после автопрокрутки не сработал");
    const after = app.host.scrollTop;
    harness.flushTimers(200);
    assert.strictEqual(app.host.scrollTop, after, "прокрутка продолжилась после drop");
  } finally {
    move.restore();
  }
});

/* --------------------------------------------------------------------------
   7. Границы и изоляция
   -------------------------------------------------------------------------- */

test("одна группа: жест не стартует, клик работает", function () {
  const app = setup(["Alpha"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  pointer(mainOf(app, ids[0]), "pointerdown", 20, 110);
  harness.flushTimers(600);
  assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 0,
    "для одной группы линия не нужна");
  assert.strictEqual(mainOf(app, ids[0]).parentNode.classList.contains("is-drag-source"), false,
    "единственная группа не должна скрываться");
  pointer(mainOf(app, ids[0]), "click", 20, 110);
  assert.deepStrictEqual(app.calls.selectGroup, [ids[0]]);
});

test("пустой список: рендер и pointerdown без исключений", function () {
  const app = setup();
  assert.ok(app.host.querySelector(".pult-groups__empty"), "нет пустого состояния");
  assert.doesNotThrow(function () {
    pointer(app.host, "pointerdown", 20, 110);
    harness.flushTimers(300);
    docEvent(app, "pointerup", 20, 110);
  });
  assert.strictEqual(app.host.querySelectorAll(".pult-group").length, 0);
});

test("dispose снимает жест и слушатели", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const move = harness.spy(app.store, "moveGroup");
  try {
    app.library.dispose();
    pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
    harness.flushTimers(600);
    assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 0,
      "после dispose жест всё ещё стартует");
    assert.strictEqual(move.count(), 0);
  } finally {
    move.restore();
  }
});

test("CSS-гейт: линия только в console.css и вне «Карточек»", function () {
  assert.ok(CONSOLE_CSS.indexOf(".pult-group-drop-line") !== -1,
    "нет стиля линии в css/layouts/console.css");
  const lineRules = CONSOLE_CSS.split(/\r?\n/).filter(function (line) {
    return line.indexOf(".pult-group-drop-line") !== -1 && line.indexOf("{") !== -1;
  });
  assert.ok(lineRules.length > 0);
  lineRules.forEach(function (line) {
    const selector = line.split("{")[0].trim();
    assert.ok(selector.indexOf('html[data-layout="console"]') === 0,
      "правило линии без гейта компоновки: " + selector);
  });
  assert.ok(/var\(--pult-accent[^;]*var\(--accent\)/.test(CONSOLE_CSS),
    "линия должна брать акцент (--pult-accent с fallback --accent)");
  assert.ok(CONSOLE_CSS.indexOf("is-group-dragging") !== -1,
    "нет класса жеста в console.css");

  // 3.20.7: копия плашки — только console и только в своём слое.
  assert.ok(CONSOLE_CSS.indexOf(".pult-group-drag-copy") !== -1,
    "нет стиля копии плашки в css/layouts/console.css");
  const copyRules = CONSOLE_CSS.split(/\r?\n/).filter(function (line) {
    return line.indexOf(".pult-group-drag-copy") !== -1 && line.indexOf("{") !== -1;
  });
  assert.ok(copyRules.length > 0, "правила копии не найдены");
  copyRules.forEach(function (line) {
    const selector = line.split("{")[0].trim();
    assert.ok(selector.indexOf('html[data-layout="console"]') === 0,
      "правило копии без гейта компоновки: " + selector);
    if (line.indexOf("transform:") !== -1) {
      assert.ok(/transform:\s*none/.test(line), "у копии есть наклон/масштаб: " + line);
    }
    if (line.indexOf("box-shadow:") !== -1) {
      assert.ok(/box-shadow:\s*none/.test(line), "у копии есть тень: " + line);
    }
    assert.strictEqual(line.indexOf("scale("), -1, "у копии есть масштабирование: " + line);
  });
  assert.ok(/\.pult-group-drag-copy[^{]*\{[^}]*z-index:\s*350/.test(CONSOLE_CSS),
    "копия должна быть выше списка и ниже меню/модалок (z-index 350)");

  // 3.20.8: исходная строка — только console-скоуп и только display:none.
  assert.ok(CONSOLE_CSS.indexOf("is-drag-source") !== -1,
    "нет класса скрытой исходной строки в css/layouts/console.css");
  assert.ok(/html\[data-layout="console"\] \.pult-group\.is-drag-source\s*\{[^}]*display:\s*none/.test(CONSOLE_CSS),
    "исходная строка должна скрываться только под console-скоупом");

  [["cards.css", CARDS_CSS], ["components.css", COMPONENTS_CSS], ["reorder.css", REORDER_CSS]]
    .forEach(function (entry) {
      assert.strictEqual(entry[1].indexOf("pult-group-drop-line"), -1,
        entry[0] + " не должен знать о линии «Пульта»");
      assert.strictEqual(entry[1].indexOf("is-group-dragging"), -1,
        entry[0] + " не должен знать о классе жеста групп");
      assert.strictEqual(entry[1].indexOf("pult-group-drag-copy"), -1,
        entry[0] + " не должен знать о копии группы «Пульта»");
      assert.strictEqual(entry[1].indexOf("is-drag-source"), -1,
        entry[0] + " не должен знать о скрытии исходной строки «Пульта»");
    });
});

test("статика: Pult.dispose освобождает библиотеку", function () {
  assert.ok(/Pult\.library[\s\S]{0,80}dispose/.test(PULT_INDEX_JS),
    "Pult.dispose не вызывает MR.pult.library.dispose()");
  assert.ok(/MR\.lifecycle\.createScope/.test(
    fs.readFileSync(path.join(ROOT, "js", "ui", "pult", "library.js"), "utf8")
  ), "жест должен жить в области MR.lifecycle");
  assert.ok(!/console\.log/.test(
    fs.readFileSync(path.join(ROOT, "js", "ui", "pult", "library.js"), "utf8")
  ), "console.log в библиотеке");
});

/* --------------------------------------------------------------------------
   8. Копия плашки (3.20.7)
   -------------------------------------------------------------------------- */

test("копия: появляется после удержания, 1:1 по размеру/фону, без правых элементов", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const row = mainOf(app, ids[1]).parentNode;

  pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
  harness.flushTimers(HOLD_MS - 1);
  assert.strictEqual(dragCopy(app), null, "копия появилась до удержания");
  harness.flushTimers(1);

  const copy = dragCopy(app);
  assert.ok(copy, "после удержания нет копии плашки");
  assert.strictEqual(app.doc.querySelectorAll(".pult-group-drag-copy").length, 1,
    "копия должна быть одна");
  assert.ok(copy.classList.contains("pult-group"), "копия не унаследовала .pult-group");
  assert.strictEqual(copy.querySelector(".pult-group__name").textContent,
    row.querySelector(".pult-group__name").textContent, "имя в копии другое");
  assert.strictEqual(copy.querySelector(".pult-group__main").className,
    row.querySelector(".pult-group__main").className, "класс кнопки в копии другой");

  // Размер зафиксирован по строке, а не пересчитан fixed-позиционированием.
  assert.strictEqual(copy.style.width, "300px", "ширина копии не как у строки");
  assert.strictEqual(copy.style.height, "27px", "высота копии не как у строки");

  // Копия вне списка, в сайдбаре — та же подложка и слой; хуки не работают.
  assert.strictEqual(copy.parentNode, app.doc.querySelector("#pult-sidebar"),
    "копия должна жить в сайдбаре (та же подложка и слой)");
  assert.strictEqual(app.host.contains(copy), false, "копия попала в список групп");
  assert.strictEqual(copy.getAttribute("id"), null, "у копии остался id");
  assert.strictEqual(copy.querySelectorAll("[data-pult-group]").length, 0,
    "в копии остался data-pult-group");
  assert.strictEqual(copy.querySelectorAll("[data-command]").length, 0,
    "в копии остался data-command");
  assert.strictEqual(copy.querySelectorAll("[data-pult-icon]").length, 0,
    "в копии остались data-хуки иконок");
  assert.strictEqual(copy.querySelector(".pult-group__main").getAttribute("tabindex"), "-1",
    "кнопка копии осталась в Tab-порядке");

  // Скринридер и фокус: копия декоративна.
  assert.strictEqual(copy.getAttribute("aria-hidden"), "true", "нет aria-hidden");
  assert.strictEqual(copy.getAttribute("inert"), "", "нет inert");

  // Никаких drag-эффектов: ни наклона, ни масштаба, ни тени, ни прозрачности.
  ["transform", "scale", "filter", "opacity", "transition"].forEach(function (prop) {
    assert.strictEqual(copy.style[prop], "", "у копии задан эффект " + prop);
  });
  assert.strictEqual(copy.style.boxShadow, "none", "у копии осталась тень");
  assert.strictEqual(copy.style.position, "fixed", "копия не fixed");
  assert.strictEqual(copy.style.pointerEvents, "none", "копия перехватывает указатель");
  assert.strictEqual(copy.style.zIndex, "350", "неверный слой копии");
});

test("копия 3.20.9: без ✎ и счётчика, имя/иконка на месте, геометрия 1:1", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const row = mainOf(app, ids[1]).parentNode;
  const name = row.querySelector(".pult-group__name").textContent;
  const count = row.querySelector(".pult-group__count").textContent;
  // Геометрия строки до жеста: после старта она скрыта и rect нулевой.
  const rect = row.getBoundingClientRect();

  pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
  harness.flushTimers(HOLD_MS);
  const copy = dragCopy(app);
  assert.ok(copy, "нет копии после удержания");

  // 3.20.9: правых элементов в копии нет — ни ✎, ни числа станций.
  assert.strictEqual(copy.querySelector(".pult-group__edit"), null, "в копии осталась ✎");
  assert.strictEqual(copy.querySelector(".pult-group__count"), null,
    "в копии остался счётчик станций");
  assert.strictEqual(copy.querySelectorAll(".pult-group__edit, .pult-group__count").length, 0,
    "в копии остались правые элементы");
  assert.ok(copy.querySelector(".pult-group__name"), "в копии нет имени");
  assert.ok(copy.querySelector(".pult-group__icon"), "в копии нет иконки папки");
  assert.strictEqual(copy.querySelector(".pult-group__name").textContent, name,
    "имя в копии другое");
  assert.strictEqual(copy.querySelector(".pult-group__icon").className,
    row.querySelector(".pult-group__icon").className, "класс иконки в копии другой");
  assert.strictEqual(copy.textContent, name, "в копии лишний текст (например, число)");

  // Имя занимает освободившееся место: явное flex-правило для копии.
  assert.ok(CONSOLE_CSS.indexOf(".pult-group-drag-copy .pult-group__name") !== -1,
    "в console.css нет правила «имя копии занимает ширину»");

  // 1:1 по размеру/фону и та же точка захвата; курсор — grabbing.
  assert.strictEqual(copy.style.width, rect.width + "px", "ширина копии не как у строки");
  assert.strictEqual(copy.style.height, rect.height + "px", "высота копии не как у строки");
  assert.strictEqual(copy.style.left, "0px", "копия не схвачена за X pointerdown");
  assert.strictEqual(copy.style.top, "127px", "копия не схвачена за Y pointerdown");
  assert.strictEqual(copy.style.cursor, "grabbing", "у копии не grabbing");
  assert.strictEqual(copy.querySelector(".pult-group__main").style.color,
    global.getComputedStyle(row.querySelector(".pult-group__main")).color,
    "цвет кнопки в копии не 1:1");

  // Сама строка списка не меняется: ✎ и число остаются на время жеста.
  assert.ok(row.querySelector(".pult-group__edit"), "✎ пропала из строки списка");
  assert.strictEqual(row.querySelector(".pult-group__count").textContent, count,
    "число станций пропало из строки списка");
  assert.ok(row.classList.contains("is-drag-source"), "исходная строка не скрыта");

  // Drop удаляет копию, строка возвращается с ✎ и числом.
  docEvent(app, "pointerup", 20, 140);
  assert.strictEqual(dragCopy(app), null, "drop не удалил копию");
  assert.ok(row.querySelector(".pult-group__edit"), "после drop ✎ пропала из строки");
  assert.strictEqual(row.querySelector(".pult-group__count").textContent, count,
    "после drop число станций пропало из строки");
  assert.strictEqual(row.classList.contains("is-drag-source"), false,
    "после drop строка осталась скрытой");

  // Esc: копия удаляется тем же путём, строка не теряет правые элементы.
  const app2 = setup(["Alpha", "Beta", "Gamma"]);
  const ids2 = domOrder(app2);
  layout(app2, 100, 27);
  pointer(mainOf(app2, ids2[1]), "pointerdown", 20, 140);
  harness.flushTimers(HOLD_MS);
  assert.ok(dragCopy(app2), "нет копии перед Esc");
  docEvent(app2, "keydown", 0, 0, { key: "Escape" });
  assert.strictEqual(dragCopy(app2), null, "Esc не удалил копию");
  assert.ok(mainOf(app2, ids2[1]).parentNode.querySelector(".pult-group__edit"),
    "после Esc ✎ пропала из строки");
});

test("копия: схвачена за точку pointerdown и идёт за указателем 1:1", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const row = mainOf(app, ids[1]).parentNode;

  // Строка 1: top 127, left 0; pointerdown в (20,140) → смещение (20,13).
  pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
  harness.flushTimers(HOLD_MS);
  const copy = dragCopy(app);
  assert.ok(copy, "нет копии после удержания");
  assert.strictEqual(copy.style.left, "0px", "копия не схвачена за X pointerdown");
  assert.strictEqual(copy.style.top, "127px", "копия не схвачена за Y pointerdown");

  // Ведём вниз-вправо: позиция = указатель − смещение (без пропорций/масштаба).
  docEvent(app, "pointermove", 40, 175);
  assert.strictEqual(copy.style.left, "20px", "копия не идёт за указателем по X");
  assert.strictEqual(copy.style.top, "162px", "копия не идёт за указателем по Y");

  // Обратно вверх: смещение сохраняется, размер не меняется.
  docEvent(app, "pointermove", 20, 110);
  assert.strictEqual(copy.style.left, "0px", "смещение X сбилось");
  assert.strictEqual(copy.style.top, "97px", "смещение Y сбилось");
  assert.strictEqual(copy.style.width, "300px", "размер копии изменился в жесте");
  assert.strictEqual(copy.style.height, "27px", "высота копии изменилась в жесте");

  // 3.20.8: исходная строка скрыта из потока, но остаётся в DOM — вернуть её
  // на drop/отмене можно без перерисовки. Копия живёт отдельно и видима.
  assert.strictEqual(mainOf(app, ids[1]).parentNode, row,
    "исходная строка неожиданно исчезла из DOM во время жеста");
  assert.ok(row.classList.contains("is-drag-source"),
    "исходная строка не скрыта на время жеста");
  assert.strictEqual(app.host.querySelectorAll(".pult-group").length, 3,
    "список потерял строку из DOM во время жеста");
  assert.strictEqual(visibleRows(app).length, 2,
    "в потоке остались все строки, список не сомкнулся");
  assert.strictEqual(copy.closest(".is-drag-source"), null,
    "копия оказалась потомком скрытой строки");
  assert.strictEqual(copy.style.display, "",
    "копия скрыта вместе с оригиналом");
});

test("копия: переживает перерисовку/скрытие строки, scroll и resize", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  app.host.scrollTop = 0;
  // Скроллер должен быть «длиннее» окна ещё до старта: max кешируется.
  app.host.scrollHeight = 400;
  app.host.clientHeight = 100;

  pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
  harness.flushTimers(HOLD_MS);
  const copy = dragCopy(app);
  assert.ok(copy, "нет копии после удержания");
  docEvent(app, "pointermove", 20, 175);

  // Строку прячем и пересобираем: копия — независимый клон, а не ссылка.
  mainOf(app, ids[1]).parentNode.hidden = true;
  app.library.render();
  assert.strictEqual(dragCopy(app), copy, "перерисовка пересоздала копию");
  assert.ok(copy.parentNode, "копия выпала из DOM при перерисовке");

  // Курсор не двигался — копия остаётся схваченной за ту же точку.
  docEvent(app, "pointermove", 20, 180);
  assert.strictEqual(copy.style.top, "167px", "копия потеряла точку захвата после render");
  assert.strictEqual(copy.style.left, "0px", "копия потеряла точку захвата по X");

  // Прокрутка списка/окна не срывает копию с указателя.
  app.host.scrollTop = 30;
  app.host.dispatchEvent({ type: "scroll" });
  assert.strictEqual(dragCopy(app), copy, "scroll удалил копию");
  assert.strictEqual(copy.style.top, "167px", "scroll сдвинул копию с указателя");
  global.dispatchEvent({ type: "resize" });
  assert.strictEqual(dragCopy(app), copy, "resize удалил копию");
  assert.strictEqual(copy.style.top, "167px", "resize сдвинул копию с указателя");

  // Автопрокрутка: указатель не двигался — копия на месте.
  docEvent(app, "pointermove", 20, 680);
  harness.flushTimers(16);
  assert.ok(app.host.scrollTop > 30, "автопрокрутка не сработала: " + app.host.scrollTop);
  assert.strictEqual(copy.style.top, "667px", "автопрокрутка сдвинула копию с указателя");

  docEvent(app, "pointerup", 20, 680);
  assert.strictEqual(dragCopy(app), null, "drop оставил копию");
});

test("копия: удаляется на drop, Esc, pointercancel, blur и dispose", function () {
  function start(app) {
    const ids = domOrder(app);
    layout(app, 100, 27);
    pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
    harness.flushTimers(HOLD_MS);
    assert.ok(dragCopy(app), "копия не создалась для сценария удаления");
    assert.ok(mainOf(app, ids[1]).parentNode.classList.contains("is-drag-source"),
      "исходная строка не скрыта на время жеста");
    return ids;
  }

  let app = setup(["Alpha", "Beta", "Gamma"]);
  let ids = start(app);
  docEvent(app, "pointerup", 20, 140);
  assert.strictEqual(dragCopy(app), null, "drop не удалил копию");
  assert.strictEqual(mainOf(app, ids[1]).parentNode.classList.contains("is-drag-source"), false,
    "drop не вернул исходную строку в список");

  app = setup(["Alpha", "Beta", "Gamma"]);
  ids = start(app);
  docEvent(app, "keydown", 0, 0, { key: "Escape" });
  assert.strictEqual(dragCopy(app), null, "Esc не удалил копию");
  assert.strictEqual(mainOf(app, ids[1]).parentNode.classList.contains("is-drag-source"), false,
    "Esc не вернул исходную строку в список");

  app = setup(["Alpha", "Beta", "Gamma"]);
  ids = start(app);
  docEvent(app, "pointercancel");
  assert.strictEqual(dragCopy(app), null, "pointercancel не удалил копию");
  assert.strictEqual(mainOf(app, ids[1]).parentNode.classList.contains("is-drag-source"), false,
    "pointercancel не вернул исходную строку в список");

  app = setup(["Alpha", "Beta", "Gamma"]);
  ids = start(app);
  global.dispatchEvent({ type: "blur" });
  assert.strictEqual(dragCopy(app), null, "blur не удалил копию");
  assert.strictEqual(mainOf(app, ids[1]).parentNode.classList.contains("is-drag-source"), false,
    "blur не вернул исходную строку в список");

  app = setup(["Alpha", "Beta", "Gamma"]);
  ids = start(app);
  app.library.dispose();
  assert.strictEqual(dragCopy(app), null, "dispose не удалил копию");
  assert.strictEqual(app.doc.querySelectorAll(".pult-group-drop-line").length, 0,
    "dispose оставил линию");
  assert.strictEqual(mainOf(app, ids[1]).parentNode.classList.contains("is-drag-source"), false,
    "dispose не вернул исходную строку в список");
});

/* --------------------------------------------------------------------------
   9. Исходная строка вне потока (3.20.8)
   -------------------------------------------------------------------------- */

test("строка: до удержания видима, после — скрыта, копия независима", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const row = mainOf(app, ids[1]).parentNode;

  assert.strictEqual(row.classList.contains("is-drag-source"), false,
    "строка скрыта до старта жеста");
  assert.strictEqual(visibleRows(app).length, 3, "список неполный до жеста");

  pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
  harness.flushTimers(HOLD_MS - 1);
  assert.strictEqual(row.classList.contains("is-drag-source"), false,
    "строка скрыта раньше удержания");
  assert.strictEqual(visibleRows(app).length, 3, "строка пропала до удержания");
  assert.strictEqual(dragCopy(app), null, "копия появилась до удержания");

  harness.flushTimers(1);
  assert.ok(row.classList.contains("is-drag-source"),
    "после удержания исходная строка не скрыта");
  assert.strictEqual(visibleRows(app).length, 2, "строки не сомкнулись");
  assert.ok(row.parentNode, "строка удалена из DOM вместо скрытия");

  const copy = dragCopy(app);
  assert.ok(copy, "копия исчезла вместе с оригиналом");
  assert.strictEqual(copy.closest(".is-drag-source"), null,
    "копия — потомок скрываемой строки");
  assert.strictEqual(copy.style.display, "", "копия получила display: none");
  assert.strictEqual(app.host.contains(copy), false, "копия попала внутрь списка");

  // Drop меняет порядок и немедленно возвращает строку в поток.
  docEvent(app, "pointermove", 20, 175);
  docEvent(app, "pointerup", 20, 175);
  assert.strictEqual(row.classList.contains("is-drag-source"), false,
    "drop не вернул исходную строку");
  assert.strictEqual(visibleRows(app).length, 3, "после drop список неполный");
  assert.deepStrictEqual(storeOrder(app), ["Alpha", "Gamma", "Beta"]);
  assert.deepStrictEqual(domOrder(app), namesToIds(app, ["Alpha", "Gamma", "Beta"]));
});

test("строка: две группы — слоты без скрытой строки, drop на конец", function () {
  const app = setup(["Alpha", "Beta"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const move = harness.spy(app.store, "moveGroup");
  try {
    pointer(mainOf(app, ids[0]), "pointerdown", 20, 110);
    harness.flushTimers(HOLD_MS);
    assert.ok(mainOf(app, ids[0]).parentNode.classList.contains("is-drag-source"),
      "первая из двух групп не скрыта");
    assert.strictEqual(visibleRows(app).length, 1, "должна остаться одна строка");
    // 3.20.14: единственная оставшаяся видимая строка — слот 0, своё место;
    // линия на её верхней границе (0 − 1).
    assert.strictEqual(dropLine(app).style.display, "",
      "линия скрыта на своём месте (слот 0)");
    assert.strictEqual(dropLine(app).style.top, "-1px",
      "линия не на верхней границе единственной строки");

    // Скрытая Alpha: осталась Beta 0..27; слот 1 — её нижняя граница.
    docEvent(app, "pointermove", 20, 170);
    assert.strictEqual(dropLine(app).style.display, "", "линия не показана для переноса");
    assert.strictEqual(dropLine(app).style.top, "26px", "линия не на границе единственной строки");

    docEvent(app, "pointerup", 20, 170);
    assert.strictEqual(move.count(), 1, "drop не вызвал moveGroup");
    assert.deepStrictEqual(move.calls[0], [ids[0], ids[1], "after"],
      "неверные аргументы переноса в конец");
    assert.deepStrictEqual(storeOrder(app), ["Beta", "Alpha"]);
    assert.strictEqual(mainOf(app, ids[0]).parentNode.classList.contains("is-drag-source"), false,
      "строка не вернулась после drop");
    assert.strictEqual(visibleRows(app).length, 2, "после drop не обе строки");
  } finally {
    move.restore();
  }
});

test("строка: перерисовка groups во время жеста не воскрешает оригинал", function () {
  const app = setup(["Alpha", "Beta", "Gamma"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const move = harness.spy(app.store, "moveGroup");
  try {
    pointer(mainOf(app, ids[1]), "pointerdown", 20, 140);
    harness.flushTimers(HOLD_MS);
    const copy = dragCopy(app);
    assert.ok(copy, "копия не создалась");

    app.library.render();
    assert.strictEqual(app.host.querySelectorAll(".is-drag-source").length, 1,
      "после перерисовки скрыта не ровно одна строка");
    assert.ok(mainOf(app, ids[1]).parentNode.classList.contains("is-drag-source"),
      "перерисовка воскресила исходную строку в списке");
    assert.strictEqual(visibleRows(app).length, 2, "список после перерисовки не сомкнулся");
    assert.strictEqual(dragCopy(app), copy, "перерисовка пересоздала копию");
    assert.strictEqual(copy.parentNode, app.doc.querySelector("#pult-sidebar"),
      "копия перестала быть независимой от списка");

    layout(app, 100, 27);
    global.dispatchEvent({ type: "resize" });
    docEvent(app, "pointermove", 20, 175);
    assert.strictEqual(dropLine(app).style.top, "53px",
      "линия после перерисовки посчитана со скрытой строкой");

    docEvent(app, "pointerup", 20, 175);
    assert.strictEqual(move.count(), 1, "drop после перерисовки не сработал");
    assert.deepStrictEqual(storeOrder(app), ["Alpha", "Gamma", "Beta"]);
    assert.strictEqual(mainOf(app, ids[1]).parentNode.classList.contains("is-drag-source"), false,
      "после drop строка осталась скрытой");
  } finally {
    move.restore();
  }
});

test("строка: автопрокрутка пересчитывает max без скрытой строки", function () {
  const app = setup(["Alpha", "Beta", "Gamma", "Delta", "Epsilon"]);
  const ids = domOrder(app);
  layout(app, 100, 27);
  const host = app.host;
  host.clientHeight = 100;
  Object.defineProperty(host, "scrollHeight", {
    configurable: true,
    get: function () { return visibleRows(app).length * 27; },
  });
  const move = harness.spy(app.store, "moveGroup");
  try {
    // До жеста: 5 строк = 135, запас 35. После скрытия исходной — 108, запас 8.
    assert.strictEqual(host.scrollHeight - host.clientHeight, 35, "неверный стартовый max");
    pointer(mainOf(app, ids[2]), "pointerdown", 20, 140);
    harness.flushTimers(HOLD_MS);
    assert.strictEqual(host.scrollHeight - host.clientHeight, 8,
      "max не пересчитан без скрытой строки");

    docEvent(app, "pointermove", 20, 680);
    harness.flushTimers(400);
    assert.strictEqual(host.scrollTop, 8,
      "автопрокрутка ушла за пересчитанный max (залипание/прыжок)");

    docEvent(app, "pointerup", 20, 680);
    const after = host.scrollTop;
    harness.flushTimers(300);
    assert.strictEqual(host.scrollTop, after, "прокрутка продолжилась после drop");
    assert.strictEqual(mainOf(app, ids[2]).parentNode.classList.contains("is-drag-source"), false,
      "drop не вернул строку в поток");
  } finally {
    move.restore();
  }
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach(function (item) { console.error(item.error); });
  process.exitCode = 1;
}
