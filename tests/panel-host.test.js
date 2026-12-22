/**
 * tests/panel-host.test.js — T07: контракт MR.domHost (§11.3).
 * Запуск: node tests/panel-host.test.js
 *
 * 14 кейсов п.21 ТЗ: перенос/восстановление, позиция между соседями,
 * исчезнувший nextSibling, идемпотентность, один слот на хост, hidden,
 * className (включая SVG-подобный узел), aria-hidden, возврат фокуса,
 * unmount несуществующего, фабрика, null-узел, returnAll при двух хостах,
 * отсутствие утечки якорей.
 */
"use strict";

const path = require("path");
const assert = require("assert");
const harness = require("./_harness.js");

let passed = 0;
const failures = [];

function out(line) {
  process.stdout.write(line + "\n");
}

function brief(error) {
  const message = (error && (error.message || String(error))) || "ошибка";
  return String(message).split(/\r?\n/)[0];
}

function test(name, fn) {
  try {
    fn();
    passed += 1;
    out("  ✓ " + name);
  } catch (error) {
    failures.push({ name: name, error: error });
    out("  ✗ " + name + " — " + brief(error));
  }
}

/* --------------------------------------------------------------------------
   Окружение: страница с «полкой» панелей и приёмником (хостом) переноса.
   -------------------------------------------------------------------------- */

function setup() {
  harness.installGlobals();
  delete global.MR;
  harness.loadModules(["js/ui/shared/dom-host.js"], { fresh: true });

  const MR = global.MR;
  const doc = global.document;

  const board = harness.createNode("div", { id: "board" });
  const before = harness.createNode("div", { id: "before" });
  const panel = harness.createNode("section", { id: "panel", class: "card" });
  const after = harness.createNode("div", { id: "after" });
  board.appendChild(before);
  board.appendChild(panel);
  board.appendChild(after);
  doc.body.appendChild(board);

  const host = harness.createNode("div", { id: "host" });
  doc.body.appendChild(host);

  return {
    MR: MR,
    domHost: MR.domHost,
    doc: doc,
    board: board,
    before: before,
    panel: panel,
    after: after,
    host: host,
  };
}

/** Дочерние узлы в виде читаемых меток: id элемента или "#comment:data". */
function childLabels(node) {
  return Array.from(node.children || []).map(function (child) {
    if (child.nodeType === 8) return "#comment:" + child.data;
    if (child.nodeType === 3) return "#text:" + child.textContent;
    return child.id || child.localName;
  });
}

function commentsIn(node) {
  const found = [];
  (function walk(current) {
    (current.children || []).forEach(function (child) {
      if (child.nodeType === 8) found.push(child);
      if (Array.isArray(child.children)) walk(child);
    });
  })(node);
  return found;
}

/* -------------------------------------------------------------------------- */
/* 1. Монтирование и восстановление                                           */
/* -------------------------------------------------------------------------- */

test("1. mount переносит узел в хост, restore возвращает его на место", function () {
  const app = setup();
  const host = app.domHost;

  const handle = host.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });
  assert.ok(handle, "mount вернул null");
  assert.strictEqual(handle.id, "stats");
  assert.strictEqual(typeof handle.restore, "function");
  assert.strictEqual(typeof handle.isMounted, "function");
  assert.strictEqual(handle.isMounted(), true);
  assert.strictEqual(app.panel.parentNode, app.host, "узел не перенесён в хост");
  assert.strictEqual(app.board.contains(app.panel), false, "узел остался в прежнем родителе");
  assert.strictEqual(host.isMounted("stats"), true);
  assert.strictEqual(host.mountedId(), "stats");

  assert.strictEqual(handle.restore(), true, "restore вернул не true");
  assert.strictEqual(app.panel.parentNode, app.board, "узел не вернулся в прежний родитель");
  assert.deepStrictEqual(childLabels(app.board), ["before", "panel", "after"],
    "порядок после восстановления не совпал");
  assert.strictEqual(handle.isMounted(), false);
  assert.strictEqual(host.isMounted("stats"), false);
  assert.strictEqual(host.mountedId(), null);
});

/* -------------------------------------------------------------------------- */
/* 2. Позиция между соседями                                                  */
/* -------------------------------------------------------------------------- */

test("2. позиция восстанавливается ровно между соседями", function () {
  const app = setup();
  app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });

  assert.deepStrictEqual(childLabels(app.board), ["before", "#comment:domhost:stats", "after"],
    "на месте узла не появился якорь");

  assert.strictEqual(app.domHost.unmount("stats"), true);
  const children = app.board.children;
  assert.strictEqual(children[0], app.before, "перед узлом не тот сосед");
  assert.strictEqual(children[1], app.panel, "узел не между соседями");
  assert.strictEqual(children[2], app.after, "после узла не тот сосед");
  assert.strictEqual(children.length, 3);
});

/* -------------------------------------------------------------------------- */
/* 3. Исчезнувший nextSibling (и даже якорь): узел не теряется                 */
/* -------------------------------------------------------------------------- */

test("3. при удалённом nextSibling узел возвращается в конец, но не теряется", function () {
  const app = setup();
  app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });

  // Сосед исчез, пока панель гостила в хосте; якорь тоже пропал (внешняя чистка).
  app.board.removeChild(app.after);
  commentsIn(app.board).forEach(function (comment) { app.board.removeChild(comment); });
  assert.strictEqual(commentsIn(app.board).length, 0, "якорь не удалился из теста");

  assert.strictEqual(app.domHost.unmount("stats"), true);
  assert.strictEqual(app.panel.parentNode, app.board, "узел потерян при восстановлении");
  assert.strictEqual(app.board.children[app.board.children.length - 1], app.panel,
    "узел не встал в конец родителя");
  assert.deepStrictEqual(childLabels(app.board), ["before", "panel"]);
  assert.strictEqual(commentsIn(app.board).length, 0, "после unmount остался якорь");
});

/* -------------------------------------------------------------------------- */
/* 4. Идемпотентность                                                         */
/* -------------------------------------------------------------------------- */

test("4. повторный mount того же id в тот же хост идемпотентен", function () {
  const app = setup();
  const first = app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });
  const second = app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });

  assert.strictEqual(second, first, "повторный mount вернул другой handle");
  assert.strictEqual(app.host.children.length, 1, "узел продублирован в хосте");
  assert.strictEqual(app.panel.parentNode, app.host);
  assert.strictEqual(commentsIn(app.board).length, 1, "появился лишний якорь");

  second.restore();
  assert.deepStrictEqual(childLabels(app.board), ["before", "panel", "after"]);
});

/* -------------------------------------------------------------------------- */
/* 5. Один активный слот на хост                                              */
/* -------------------------------------------------------------------------- */

test("5. mount другого id в тот же хост возвращает первый узел", function () {
  const app = setup();
  const secondPanel = harness.createNode("section", { id: "second", class: "card" });
  app.board.appendChild(secondPanel);

  app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });
  const handle = app.domHost.mount({ id: "info", nodeOrFactory: secondPanel, host: app.host });

  assert.ok(handle, "второй mount вернул null");
  assert.strictEqual(app.domHost.isMounted("stats"), false, "первый слот не освобождён");
  assert.strictEqual(app.panel.parentNode, app.board, "первый узел не вернулся домой");
  assert.strictEqual(secondPanel.parentNode, app.host, "второй узел не в хосте");
  assert.strictEqual(app.domHost.mountedId(), "info");
  assert.deepStrictEqual(commentsIn(app.board).map(function (comment) { return comment.data; }),
    ["domhost:info"], "остался якорь первого слота или пропал якорь второго");

  app.domHost.unmount("info");
  assert.deepStrictEqual(childLabels(app.board), ["before", "panel", "after", "second"]);
});

/* -------------------------------------------------------------------------- */
/* 6. hidden                                                                  */
/* -------------------------------------------------------------------------- */

test("6. mount показывает узел, unmount возвращает прежний hidden", function () {
  const app = setup();
  app.panel.hidden = true;

  app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });
  assert.strictEqual(app.panel.hidden, false, "hidden не снят при монтировании");

  app.domHost.unmount("stats");
  assert.strictEqual(app.panel.hidden, true, "hidden не восстановлен");
});

/* -------------------------------------------------------------------------- */
/* 7. className, в том числе SVG-подобный узел                                */
/* -------------------------------------------------------------------------- */

test("7. className добавляется на время и восстанавливается через атрибут class", function () {
  const app = setup();
  app.panel.setAttribute("class", "card wide");

  app.domHost.mount({
    id: "stats",
    nodeOrFactory: app.panel,
    host: app.host,
    className: "pult-embedded-panel",
  });
  const during = String(app.panel.getAttribute("class")).split(/\s+/).sort();
  assert.deepStrictEqual(during, ["card", "pult-embedded-panel", "wide"],
    "класс не добавлен или затёр чужие");

  app.domHost.unmount("stats");
  assert.strictEqual(app.panel.getAttribute("class"), "card wide",
    "className не восстановлен точно");

  // SVG: className — объект (SVGAnimatedString), трогать его нельзя.
  const svg = app.doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  Object.defineProperty(svg, "className", {
    configurable: true,
    get: function () { return { baseVal: "icon", animVal: "icon" }; },
  });
  app.board.appendChild(svg);

  const svgHandle = app.domHost.mount({
    id: "svg-panel",
    nodeOrFactory: svg,
    host: app.host,
    className: "is-embedded",
  });
  assert.ok(svgHandle, "SVG-узел не смонтирован");
  assert.strictEqual(svg.getAttribute("class"), "icon is-embedded");

  assert.strictEqual(app.domHost.unmount("svg-panel"), true);
  assert.strictEqual(svg.getAttribute("class"), "icon", "SVG-класс не восстановлен");
});

/* -------------------------------------------------------------------------- */
/* 8. aria-hidden                                                             */
/* -------------------------------------------------------------------------- */

test("8. aria-hidden сохраняется и восстанавливается", function () {
  const app = setup();
  app.panel.setAttribute("aria-hidden", "true");

  app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });
  assert.strictEqual(app.panel.getAttribute("aria-hidden"), "true",
    "mount изменил aria-hidden");

  app.domHost.unmount("stats");
  assert.strictEqual(app.panel.getAttribute("aria-hidden"), "true",
    "aria-hidden не восстановлен");

  // Отсутствовавший атрибут не должен появиться после unmount.
  const blank = harness.createNode("section", { id: "blank" });
  app.board.appendChild(blank);
  app.domHost.mount({ id: "blank", nodeOrFactory: blank, host: app.host });
  app.domHost.unmount("blank");
  assert.strictEqual(blank.getAttribute("aria-hidden"), null,
    "появился лишний aria-hidden");
});

/* -------------------------------------------------------------------------- */
/* 9. Возврат фокуса                                                          */
/* -------------------------------------------------------------------------- */

test("9. фокус внутри узла возвращается после unmount", function () {
  const app = setup();
  const input = harness.createNode("input", { id: "field" });
  app.panel.appendChild(input);
  input.focus();
  assert.strictEqual(app.doc.activeElement, input, "фокус не установился в тесте");

  app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });
  input.blur();
  const elsewhere = harness.createNode("button", { id: "elsewhere" });
  app.doc.body.appendChild(elsewhere);
  elsewhere.focus();

  app.domHost.unmount("stats");
  assert.strictEqual(app.doc.activeElement, input, "фокус не возвращён");

  // focusReturn: false — фокус остаётся там, где пользователь его оставил.
  app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host, focusReturn: false });
  elsewhere.focus();
  app.domHost.unmount("stats");
  assert.strictEqual(app.doc.activeElement, elsewhere, "focusReturn:false перехватил фокус");
});

/* -------------------------------------------------------------------------- */
/* 10. unmount несуществующего                                                */
/* -------------------------------------------------------------------------- */

test("10. unmount несуществующего id → false (идемпотентно)", function () {
  const app = setup();
  assert.strictEqual(app.domHost.unmount("nope"), false);
  assert.strictEqual(app.domHost.unmount(""), false);
  assert.strictEqual(app.domHost.unmount(null), false);

  app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });
  assert.strictEqual(app.domHost.unmount("stats"), true);
  assert.strictEqual(app.domHost.unmount("stats"), false, "повторный unmount вернул true");
  assert.deepStrictEqual(childLabels(app.board), ["before", "panel", "after"]);
});

/* -------------------------------------------------------------------------- */
/* 11. Фабрика                                                                */
/* -------------------------------------------------------------------------- */

test("11. nodeOrFactory вызывается и его узел монтируется", function () {
  const app = setup();
  let calls = 0;
  const handle = app.domHost.mount({
    id: "lazy",
    nodeOrFactory: function () {
      calls += 1;
      return app.panel;
    },
    host: app.host,
  });

  assert.strictEqual(calls, 1, "фабрика вызвана не ровно один раз");
  assert.ok(handle, "mount с фабрикой вернул null");
  assert.strictEqual(app.panel.parentNode, app.host);
  assert.strictEqual(app.domHost.unmount("lazy"), true);
  assert.strictEqual(calls, 1, "unmount повторно вызвал фабрику");
  assert.deepStrictEqual(childLabels(app.board), ["before", "panel", "after"]);
});

/* -------------------------------------------------------------------------- */
/* 12. null-узел                                                              */
/* -------------------------------------------------------------------------- */

test("12. mount с null узлом возвращает null и ничего не меняет", function () {
  const app = setup();
  assert.strictEqual(app.domHost.mount({ id: "empty", nodeOrFactory: null, host: app.host }), null);
  assert.strictEqual(app.domHost.mount({
    id: "empty2",
    nodeOrFactory: function () { return null; },
    host: app.host,
  }), null);
  assert.strictEqual(app.domHost.isMounted("empty"), false);
  assert.strictEqual(app.domHost.mountedId(), null);
  assert.deepStrictEqual(childLabels(app.board), ["before", "panel", "after"]);
  assert.strictEqual(commentsIn(app.board).length, 0, "на пустом mount появился якорь");
});

/* -------------------------------------------------------------------------- */
/* 13. returnAll при двух хостах, в обратном порядке                          */
/* -------------------------------------------------------------------------- */

test("13. returnAll возвращает оба хоста в порядке, обратном монтированию", function () {
  const app = setup();

  const boardB = harness.createNode("div", { id: "board-b" });
  const panelB = harness.createNode("section", { id: "panel-b", class: "card" });
  boardB.appendChild(panelB);
  app.doc.body.appendChild(boardB);
  const hostB = harness.createNode("div", { id: "host-b" });
  app.doc.body.appendChild(hostB);

  const restoreOrder = [];
  let trackReads = false;
  function trackHidden(node, id) {
    let value = node.hidden;
    Object.defineProperty(node, "hidden", {
      configurable: true,
      get: function () { return value; },
      set: function (next) {
        value = next;
        // mount снимает hidden (false), unmount восстанавливает снимок (true).
        if (trackReads && next === true) restoreOrder.push(id);
      },
    });
    node.hidden = true;
    value = true;
  }
  trackHidden(app.panel, "stats");
  trackHidden(panelB, "info");
  trackReads = true;

  app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });
  app.domHost.mount({ id: "info", nodeOrFactory: panelB, host: hostB });
  assert.strictEqual(app.domHost.isMounted("stats"), true);
  assert.strictEqual(app.domHost.isMounted("info"), true);
  assert.strictEqual(app.domHost.mountedId(), "info", "mountedId не последний смонтированный");

  app.domHost.returnAll();

  assert.deepStrictEqual(restoreOrder, ["info", "stats"], "returnAll обошёл не в обратном порядке");
  assert.strictEqual(app.domHost.isMounted("stats"), false);
  assert.strictEqual(app.domHost.isMounted("info"), false);
  assert.strictEqual(app.domHost.mountedId(), null);
  assert.strictEqual(app.panel.parentNode, app.board, "первый узел не вернулся");
  assert.strictEqual(panelB.parentNode, boardB, "второй узел не вернулся");
  assert.strictEqual(app.panel.hidden, true, "hidden первого узла не восстановлен");
  assert.strictEqual(panelB.hidden, true, "hidden второго узла не восстановлен");
  assert.deepStrictEqual(childLabels(app.board), ["before", "panel", "after"]);
  assert.deepStrictEqual(childLabels(boardB), ["panel-b"]);
  assert.strictEqual(commentsIn(app.board).length + commentsIn(boardB).length, 0,
    "returnAll оставил якоря");
});

/* -------------------------------------------------------------------------- */
/* 14. Утечка якорей                                                          */
/* -------------------------------------------------------------------------- */

test("14. после unmount в childNodes не остаётся комментариев", function () {
  const app = setup();
  app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });
  assert.strictEqual(commentsIn(app.board).length, 1, "якорь не создан");

  app.domHost.unmount("stats");
  assert.strictEqual(commentsIn(app.board).length, 0, "якорь остался в childNodes родителя");
  assert.strictEqual(commentsIn(app.host).length, 0, "якорь попал в хост");
  assert.strictEqual(commentsIn(app.doc.body).length, 0, "комментарий остался в body");

  // И после returnAll — тоже.
  app.domHost.mount({ id: "stats", nodeOrFactory: app.panel, host: app.host });
  app.domHost.returnAll();
  assert.strictEqual(commentsIn(app.doc.body).length, 0, "returnAll оставил якорь");
  assert.strictEqual(app.panel.parentNode, app.board);
});

/* -------------------------------------------------------------------------- */
/* 15. Класс панели «Пульта»                                                  */
/* -------------------------------------------------------------------------- */

test("15. mount/unmount с className pult-embedded-panel", function () {
  const app = setup();
  const host = app.domHost;

  assert.strictEqual(app.panel.getAttribute("class"), "card", "преусловие: класс .card");

  const handle = host.mount({
    id: "panel-equalizer",
    nodeOrFactory: app.panel,
    host: app.host,
    className: "pult-embedded-panel",
  });
  assert.ok(handle, "mount вернул null");
  assert.strictEqual(app.panel.parentNode, app.host, "узел не перенесён");
  assert.strictEqual(app.panel.classList.contains("pult-embedded-panel"), true,
    "класс pult-embedded-panel не добавлен");
  assert.strictEqual(app.panel.classList.contains("card"), true,
    "существующий класс .card потерян при добавлении");

  assert.strictEqual(handle.restore(), true);
  assert.strictEqual(app.panel.parentNode, app.board, "узел не вернулся на место");
  assert.strictEqual(app.panel.getAttribute("class"), "card",
    "class не восстановлен в исходное значение");
  assert.strictEqual(app.panel.classList.contains("pult-embedded-panel"), false,
    "pult-embedded-panel остался после unmount");
  assert.deepStrictEqual(childLabels(app.board), ["before", "panel", "after"]);
});

/* -------------------------------------------------------------------------- */

out("\nИтог: " + passed + "/" + (passed + failures.length) + " проверок ok.");
if (failures.length) {
  out("\nПадения:");
  failures.forEach(function (item) {
    out("  ✗ " + item.name + " — " + item.error.message);
  });
}
process.exitCode = failures.length ? 1 : 0;
