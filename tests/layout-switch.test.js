/**
 * tests/layout-switch.test.js — T15: 50 переключений представлений не
 * накапливают ресурсы.
 *
 * Запуск: node tests/layout-switch.test.js
 *
 * Стенд: tests/_harness.js поднимает настоящее приложение по разметке
 * index.html и настоящие модули js/ (ядро, стор, domHost, layouts/{manager,
 * cards,console}, весь js/ui/pult/*), затем 50 раз выполняет
 * setLayout("cards")/setLayout("console"). Доказательства:
 *  1. число живых подписок стора на ui/stations/filters/playback не выросло
 *     (счётчик — обёртка store.on/off, снятая до init);
 *  2. в DOM ровно один #pult-panel-layer (слой не дублируется);
 *  3. у MR.domHost нет активных монтирований (mountedId() === null);
 *  4. тостов не больше, чем до цикла: ошибок/откатов не было, notice даёт
 *     ровно один тост (нет дублей подписок);
 *  5. фокус не сброшен в body и остаётся в документе;
 *  6. 50 циклов действительно прошли через deactivate/activate адаптеров,
 *     финальное состояние — console.
 */
"use strict";

const assert = require("assert");
const harness = require("./_harness.js");

const CYCLES = 50;

let passed = 0;
const failures = [];

function brief(error) {
  const message = error && (error.message || String(error)) || "ошибка";
  return String(message).split(/\r?\n/)[0];
}

let prepared = null;
let prepareError = null;

function test(name, fn) {
  try {
    if (prepareError) throw prepareError;
    fn(prepared);
    passed += 1;
    process.stdout.write("  \u2713 " + name + "\n");
  } catch (error) {
    failures.push({ name: name, error: error });
    process.stdout.write("  \u2717 " + name + " \u2014 " + brief(error) + "\n");
  }
}

/* --------------------------------------------------------------------------
   Стенд: настоящий «Пульт» + реестр + 50 переключений (один прогон)
   -------------------------------------------------------------------------- */

function prepare() {
  // initPult:false — чтобы счётчик подписок был снят до pultUI.init():
  // тогда baseline включает и подписки «Пульта», и подписку менеджера.
  const app = harness.mountRealPult({ initPult: false });
  const MR = app.MR;
  const store = MR.store;
  const doc = app.document;

  assert.ok(MR.pultUI && typeof MR.pultUI.init === "function", "MR.pultUI не загружен");
  assert.ok(MR.layouts && typeof MR.layouts.init === "function", "MR.layouts не загружен");
  assert.ok(MR.domHost && typeof MR.domHost.mount === "function", "MR.domHost не загружен");

  const counters = harness.countListeners(store, ["ui", "stations", "filters", "playback"]);

  MR.pultUI.init();
  MR.layouts.init();

  const baseline = counters.snapshot();
  // Точные числа не контракт: важно, что подписки есть и после цикла их
  // столько же. Ожидаемый минимум — «Пульт» + менеджер на ui и по одной
  // подписке на stations/filters/playback (сам «Пульт»).
  assert.ok(baseline.ui >= 2, "baseline ui < 2: " + JSON.stringify(baseline));
  ["stations", "filters", "playback"].forEach(function (event) {
    assert.ok(baseline[event] >= 1,
      "baseline «" + event + "» < 1: " + JSON.stringify(baseline));
  });
  assert.strictEqual(MR.layouts.activeId(), "console", "стартовое представление не console");
  assert.strictEqual(app.document.documentElement.dataset.layout, "console",
    "data-layout не console");

  // Слой панели создаётся один раз и переживает переключения; внутри — узел,
  // перенесённый через MR.domHost (его обязано вернуть onClose/deactivate).
  const infoCard = doc.querySelector("#info-card");
  assert.ok(infoCard, "в разметке index.html нет #info-card");
  const opened = MR.pultUI.openPanel({
    id: "t15-layer",
    title: "T15",
    subtitle: "проверка слоя",
    mount: function (body) {
      body.appendChild(harness.createNode("div", { id: "t15-panel-body" }));
      MR.domHost.mount({
        id: "t15-info",
        nodeOrFactory: infoCard,
        host: body,
        className: "pult-embedded-panel",
      });
    },
    onClose: function () { MR.domHost.unmount("t15-info"); },
  });
  assert.strictEqual(opened, true, "openPanel() не создал слой");
  assert.strictEqual(MR.domHost.mountedId(), "t15-info", "domHost не смонтировал #info-card");
  // Открытая панель фокусирует «Назад» — фиксируем это как исходную точку.
  assert.ok(doc.activeElement && doc.activeElement !== doc.body,
    "предусловие фокуса: панель не сфокусировала «Назад»");
  assert.strictEqual(doc.activeElement.closest("#pult-root") !== null, true,
    "предусловие фокуса: активный элемент вне #pult-root");

  const toastRegion = doc.querySelector("#toast-region");
  assert.ok(toastRegion, "в разметке index.html нет #toast-region");
  const toastBefore = toastRegion.children.length;
  const errorSpy = harness.spy(MR.toast, "error");

  const consoleAdapter = MR.layouts.get("console");
  const cardsAdapter = MR.layouts.get("cards");
  const lifecycle = { consoleDeactivate: 0, cardsActivate: 0 };
  const originalConsoleDeactivate = consoleAdapter.deactivate;
  const originalCardsActivate = cardsAdapter.activate;
  consoleAdapter.deactivate = function () {
    lifecycle.consoleDeactivate += 1;
    return originalConsoleDeactivate.apply(this, arguments);
  };
  cardsAdapter.activate = function () {
    lifecycle.cardsActivate += 1;
    return originalCardsActivate.apply(this, arguments);
  };

  for (let i = 0; i < CYCLES; i += 1) {
    store.setLayout("cards");
    store.setLayout("console");
  }
  harness.flushTimers(600);

  consoleAdapter.deactivate = originalConsoleDeactivate;
  cardsAdapter.activate = originalCardsActivate;
  errorSpy.restore();

  const layers = doc.querySelectorAll("#pult-panel-layer");
  const focus = doc.activeElement;
  const mountedId = MR.domHost.mountedId();
  const infoMounted = MR.domHost.isMounted("t15-info");

  return {
    MR: MR,
    store: store,
    doc: doc,
    counters: counters,
    baseline: baseline,
    after: counters.snapshot(),
    layers: layers,
    focus: focus,
    mountedId: mountedId,
    infoMounted: infoMounted,
    toastRegion: toastRegion,
    toastBefore: toastBefore,
    errorCalls: errorSpy.calls.length,
    lifecycle: lifecycle,
  };
}

try {
  prepared = prepare();
} catch (error) {
  prepareError = error;
}

process.stdout.write("\n50 переключений компоновок (T15)\n");

/* --------------------------------------------------------------------------
   1–6. Инварианты после цикла
   -------------------------------------------------------------------------- */

test("1. подписки store на ui/stations/filters/playback не выросли", function (state) {
  assert.deepStrictEqual(state.after, state.baseline,
    "подписки выросли: было " + JSON.stringify(state.baseline) +
    ", стало " + JSON.stringify(state.after));
  ["ui", "stations", "filters", "playback"].forEach(function (event) {
    assert.strictEqual(state.counters.count(event), state.baseline[event],
      "подписка на «" + event + "» накопилась");
  });
});

test("2. в DOM ровно один #pult-panel-layer, слой переиспользован", function (state) {
  assert.strictEqual(state.layers.length, 1,
    "слоёв #pult-panel-layer: " + state.layers.length + ", ожидался 1");
  const layer = state.layers[0];
  assert.strictEqual(layer.id, "pult-panel-layer", "id слоя изменён");
  assert.ok(layer.parentNode, "слой оторван от DOM");
  assert.strictEqual(layer.parentNode.id, "pult-main", "слой не в #pult-main");
  assert.strictEqual(state.doc.querySelectorAll("#pult-main .pult-panel-layer").length, 1,
    "слой размножился внутри #pult-main");
});

test("3. MR.domHost не имеет активных монтирований после цикла", function (state) {
  assert.strictEqual(state.mountedId, null, "domHost оставил активный слот: " + state.mountedId);
  assert.strictEqual(state.infoMounted, false, "#info-card остался смонтированным");
  assert.strictEqual(state.MR.domHost.mountedId(), null, "mountedId() не null после цикла");
});

test("4. тостов не больше исходного, notice даёт ровно один тост", function (state) {
  assert.strictEqual(state.errorCalls, 0, "были ошибки/откаты: toast.error вызван " + state.errorCalls + " раз");
  assert.strictEqual(state.toastRegion.children.length, state.toastBefore,
    "после 50 переключений появились тосты");
  assert.strictEqual(state.toastBefore, 0, "предусловие: до цикла уже были тосты");

  // Один notice → один тост: подписка на notice не размножилась.
  state.store.emit("notice", { message: "T15: один тост", level: "info" });
  assert.strictEqual(state.toastRegion.children.length, 1,
    "notice создал " + state.toastRegion.children.length + " тостов вместо одного");
  harness.flushTimers(6000);
});

test("5. фокус не остаётся в body и остаётся в документе", function (state) {
  assert.ok(state.focus, "document.activeElement пуст");
  assert.ok(state.focus !== state.doc.body,
    "фокус сброшен в body после переключений");
  assert.strictEqual(state.doc.documentElement.contains(state.focus), true,
    "активный элемент оторван от документа");
  assert.strictEqual(state.focus.closest("#pult-root") !== null, true,
    "фокус потерян вне #pult-root");
});

test("6. 50 циклов реально прошли lifecycle, финал — console", function (state) {
  assert.strictEqual(state.lifecycle.consoleDeactivate, CYCLES,
    "console.deactivate вызван " + state.lifecycle.consoleDeactivate + " раз");
  assert.strictEqual(state.lifecycle.cardsActivate, CYCLES,
    "cards.activate вызван " + state.lifecycle.cardsActivate + " раз");
  assert.strictEqual(state.store.state.ui.layout, "console", "ui.layout не console");
  assert.strictEqual(state.MR.layouts.activeId(), "console", "activeId() не console");
  assert.strictEqual(state.doc.documentElement.dataset.layout, "console",
    "data-layout не console");
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

const failed = failures.length;
process.stdout.write("\nlayout-switch: " + passed + " passed, " + failed + " failed\n");
if (failed) {
  failures.forEach(function (failure) {
    process.stderr.write("  \u2717 " + failure.name + "\n");
    process.stderr.write(failure.error.stack + "\n");
  });
  process.exitCode = 1;
}
