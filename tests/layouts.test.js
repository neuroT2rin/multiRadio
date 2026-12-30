/**
 * tests/layouts.test.js — T15: контракт реестра представлений MR.layouts.
 *
 * Запуск: node tests/layouts.test.js
 *
 * Никаких jsdom/playwright: tests/_harness.js строит окружение браузера, а
 * тесты исполняют настоящие js/ui/layouts/{manager,cards,console}.js вместе
 * с настоящим стором (js/core/state.js).
 *
 * Проверяется для каждого зарегистрированного адаптера:
 *  1. id/label — непустые строки, label совпадает с config.layoutLabels;
 *  2. capabilities — все ключи контракта §11.2 с правильными типами;
 *  3. init/activate/deactivate — функции, опциональные методы — функции;
 *  4. register дубля id → false, реестр не подменяется;
 *  5. register невалидного адаптера → false;
 *  6. route() отсутствующего метода → false, до init() → false;
 *  7. capabilities() заморожен, не бросает, отдаёт поля активного адаптера;
 *  8. activeId()/isActive() соответствуют store.state.ui.layout;
 *  9. порядок deactivate предыдущего → activate нового;
 * 10. поздняя регистрация после init() сразу получает init(ctx) ровно раз.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const harness = require("./_harness.js");

const CORE_MODULES = [
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/backgrounds.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
];

const LAYOUT_MODULES = [
  "js/ui/layouts/manager.js",
  "js/ui/layouts/cards.js",
  "js/ui/layouts/console.js",
];

/**
 * Контракт capabilities §11.2. В плане T15 сказано «9 ключей», фактический
 * контракт (EMPTY_CAPS менеджера и оба адаптера) содержит 11: девять
 * булевых флагов + settingsSurface/iconSet. Проверяются все 11.
 */
const CAPABILITY_TYPES = {
  backgroundVisualizer: "boolean",
  fullscreenVisualizer: "boolean",
  streamWave: "boolean",
  rowReorder: "boolean",
  timeMachine: "boolean",
  voiceSearch: "boolean",
  panelHost: "boolean",
  inlineHealthProgress: "boolean",
  perfMode: "boolean",
  settingsSurface: "string",
  iconSet: "string",
};

/** Опциональные методы адаптера (§11.2): если объявлены — обязаны быть функциями. */
const OPTIONAL_METHODS = {
  console: [
    "openView", "openSettings", "focusSearch", "isOverlayOpen", "drawStream",
    "openGroupEditor", "openPanel", "closePanel", "isPanelOpen",
  ],
  cards: [
    "setActive", "openView", "openSettings", "focusSearch", "isOverlayOpen",
    "drawStream", "openPanel", "closePanel",
  ],
};

let passed = 0;
const failures = [];

function brief(error) {
  const message = error && (error.message || String(error)) || "ошибка";
  return String(message).split(/\r?\n/)[0];
}

function test(name, fn) {
  try {
    fn();
    passed += 1;
    process.stdout.write("  \u2713 " + name + "\n");
  } catch (error) {
    failures.push({ name: name, error: error });
    process.stdout.write("  \u2717 " + name + " \u2014 " + brief(error) + "\n");
  }
}

/* --------------------------------------------------------------------------
   Стенд: настоящие стор + manager + cards + console
   -------------------------------------------------------------------------- */

function boot(options) {
  const opts = options || {};
  const env = harness.installGlobals();
  delete global.MR;

  harness.loadModules(CORE_MODULES, { fresh: true });
  const MR = global.MR;
  MR.store.init();

  // Минимальные сервисы, которые адаптеры читают только под guard.
  MR.commands = { run: function () { return false; }, register: function () {}, registerMany: function () {} };
  MR.toast = { info: function () {}, success: function () {}, error: function () {}, warning: function () {} };
  MR.modal = { hasOpen: false, isOpen: function () { return false; }, open: function () {}, close: function () {} };

  harness.loadModules(LAYOUT_MODULES, { fresh: true });

  if (opts.layout && MR.store.state.ui.layout !== opts.layout) MR.store.setLayout(opts.layout);
  if (!opts.defer) MR.layouts.init();

  return {
    MR: MR,
    store: MR.store,
    doc: env.document,
    html: env.document.documentElement,
    timers: harness.fakeTimers(),
  };
}

function assertAdapterContract(adapter, id, config) {
  assert.ok(adapter && typeof adapter === "object", id + ": адаптер не зарегистрирован");
  assert.strictEqual(adapter.id, id, id + ": adapter.id");
  assert.strictEqual(typeof adapter.label, "string", id + ": label — не строка");
  assert.ok(adapter.label.length > 0, id + ": label пуст");
  assert.strictEqual(adapter.label, config.layoutLabels[id], id + ": label не совпадает с config.layoutLabels");

  ["init", "activate", "deactivate"].forEach(function (method) {
    assert.strictEqual(typeof adapter[method], "function", id + ": " + method + "() отсутствует");
  });

  (OPTIONAL_METHODS[id] || []).forEach(function (method) {
    assert.strictEqual(typeof adapter[method], "function", id + ": опциональный " + method + "() не функция");
  });

  assert.ok(adapter.capabilities && typeof adapter.capabilities === "object",
    id + ": capabilities не объект");
  const keys = Object.keys(adapter.capabilities).sort();
  assert.deepStrictEqual(keys, Object.keys(CAPABILITY_TYPES).sort(),
    id + ": набор ключей capabilities не совпадает с контрактом");
  Object.keys(CAPABILITY_TYPES).forEach(function (key) {
    assert.strictEqual(typeof adapter.capabilities[key], CAPABILITY_TYPES[key],
      id + ": capabilities." + key + " должен быть " + CAPABILITY_TYPES[key]);
  });
}

/* --------------------------------------------------------------------------
   1–4. Состав реестра и контракт адаптеров
   -------------------------------------------------------------------------- */

process.stdout.write("\nMR.layouts: контракт (T15)\n");

test("1. зарегистрированы console и cards; list() — в порядке config.layouts", function () {
  const app = boot();
  assert.deepStrictEqual(app.MR.layouts.list(), ["console", "cards"],
    "list() должен идти в порядке config.layouts");
  assert.ok(app.MR.layouts.get("console"), "console не зарегистрирован");
  assert.ok(app.MR.layouts.get("cards"), "cards не зарегистрирован");
  assert.strictEqual(app.MR.layouts.get("nope"), null, "get() несуществующего id должен быть null");
});

test("2. адаптер console: id, label, init/activate/deactivate, опциональные, capabilities", function () {
  const app = boot();
  assertAdapterContract(app.MR.layouts.get("console"), "console", app.MR.config);
});

test("3. адаптер cards: id, label, init/activate/deactivate, опциональные, capabilities", function () {
  const app = boot();
  assertAdapterContract(app.MR.layouts.get("cards"), "cards", app.MR.config);
});

test("4. capabilities обоих адаптеров: все 11 ключей с типами, без лишних", function () {
  const app = boot();
  ["console", "cards"].forEach(function (id) {
    const adapter = app.MR.layouts.get(id);
    const keys = Object.keys(adapter.capabilities);
    assert.strictEqual(keys.length, 11, id + ": ожидалось 11 ключей, найдено " + keys.length);
    Object.keys(CAPABILITY_TYPES).forEach(function (key) {
      assert.strictEqual(typeof adapter.capabilities[key], CAPABILITY_TYPES[key],
        id + ": тип capabilities." + key);
    });
  });
});

/* --------------------------------------------------------------------------
   5–6. capabilities() активного адаптера
   -------------------------------------------------------------------------- */

test("5. capabilities() заморожен, не бросает и отдаёт поля активного console", function () {
  const app = boot({ layout: "console" });
  const caps = app.MR.layouts.capabilities();
  assert.strictEqual(Object.isFrozen(caps), true, "capabilities() не заморожен");
  assert.strictEqual(caps.panelHost, true, "console.panelHost потерян");
  assert.strictEqual(caps.settingsSurface, "console", "console.settingsSurface потерян");
  assert.strictEqual(caps.rowReorder, false, "console.rowReorder должен быть false");
  assert.strictEqual(caps.perfMode, false, "console.perfMode должен быть false (минималистичный режим — «Карточки»)");
  assert.throws(function () { caps.panelHost = false; }, TypeError,
    "запись в capabilities() не бросила TypeError");
  assert.doesNotThrow(function () { app.MR.layouts.capabilities(); },
    "повторный capabilities() бросил");
});

test("6. capabilities() отражает активные cards и не разделяет объект между вызовами", function () {
  const app = boot({ layout: "cards" });
  const first = app.MR.layouts.capabilities();
  const second = app.MR.layouts.capabilities();
  assert.notStrictEqual(first, second, "capabilities() вернул один и тот же объект");
  assert.strictEqual(first.backgroundVisualizer, true, "cards.backgroundVisualizer потерян");
  assert.strictEqual(first.iconSet, "emoji", "cards.iconSet потерян");
  assert.strictEqual(first.settingsSurface, "cards", "cards.settingsSurface потерян");
  assert.strictEqual(first.panelHost, false, "cards.panelHost должен быть false");
  assert.strictEqual(first.perfMode, true, "cards.perfMode должен быть true");
});

/* --------------------------------------------------------------------------
   7–9. activeId()/data-layout
   -------------------------------------------------------------------------- */

test("7. activeId() соответствует store.state.ui.layout (console по умолчанию)", function () {
  const app = boot();
  assert.strictEqual(app.store.state.ui.layout, "console", "стартовая компоновка не console");
  assert.strictEqual(app.MR.layouts.activeId(), app.store.state.ui.layout,
    "activeId() не совпадает с ui.layout");
  assert.strictEqual(app.MR.layouts.isActive("console"), true, "isActive(console) ложно");
  assert.strictEqual(app.MR.layouts.isActive("cards"), false, "isActive(cards) истинно");
  assert.strictEqual(app.html.dataset.layout, "console", "data-layout не console");
});

test("8. setLayout(\"cards\") переключает activeId и data-layout", function () {
  const app = boot({ layout: "console" });
  app.store.setLayout("cards");
  assert.strictEqual(app.store.state.ui.layout, "cards", "ui.layout не cards");
  assert.strictEqual(app.MR.layouts.activeId(), "cards", "activeId() не cards");
  assert.strictEqual(app.MR.layouts.active(), app.MR.layouts.get("cards"),
    "active() не вернул адаптер cards");
  assert.strictEqual(app.MR.layouts.isActive("cards"), true, "isActive(cards) ложно");
  assert.strictEqual(app.html.dataset.layout, "cards", "data-layout не cards");
});

test("9. возврат setLayout(\"console\") синхронизирует activeId и data-layout", function () {
  const app = boot({ layout: "cards" });
  assert.strictEqual(app.MR.layouts.activeId(), "cards", "старт не cards");
  app.store.setLayout("console");
  assert.strictEqual(app.MR.layouts.activeId(), "console", "activeId() не console");
  assert.strictEqual(app.html.dataset.layout, "console", "data-layout не console");
  assert.strictEqual(app.store.state.ui.layout, "console", "ui.layout не console");
});

/* --------------------------------------------------------------------------
   10–12. register()
   -------------------------------------------------------------------------- */

test("10. register дубля id → false, прежний адаптер не подменяется", function () {
  const app = boot();
  ["console", "cards"].forEach(function (id) {
    const original = app.MR.layouts.get(id);
    const registered = app.MR.layouts.register({
      id: id,
      label: "Дубль",
      capabilities: {},
      init: function () {},
      activate: function () {},
      deactivate: function () {},
    });
    assert.strictEqual(registered, false, id + ": повторная регистрация вернула true");
    assert.strictEqual(app.MR.layouts.get(id), original, id + ": адаптер подменён дублем");
  });
});

test("11. register невалидного адаптера → false, реестр не растёт", function () {
  const app = boot();
  const before = app.MR.layouts.list();
  const invalid = [
    null,
    {},
    { id: "", init: function () {}, activate: function () {}, deactivate: function () {} },
    { id: "no-init", activate: function () {}, deactivate: function () {} },
    { id: "no-activate", init: function () {}, deactivate: function () {} },
    { id: "no-deactivate", init: function () {}, activate: function () {} },
  ];
  invalid.forEach(function (adapter) {
    assert.strictEqual(app.MR.layouts.register(adapter), false,
      "невалидный адаптер принят: " + JSON.stringify(adapter && adapter.id));
  });
  assert.deepStrictEqual(app.MR.layouts.list(), before, "реестр изменился после невалидных регистраций");
});

test("12. route() отсутствующего метода и route() до init() → false", function () {
  const app = boot({ defer: true });
  assert.strictEqual(app.MR.layouts.route("openView", "stations"), false,
    "route() до init() должен быть false");
  app.MR.layouts.init();
  assert.strictEqual(app.MR.layouts.route("openView", "stations"), false,
    "console.openView без MR.pult должен вернуть false");
  assert.strictEqual(app.MR.layouts.route("methodThatDoesNotExist"), false,
    "route() отсутствующего метода должен быть false");
});

/* --------------------------------------------------------------------------
   13–14. Порядок жизненного цикла и init(ctx)
   -------------------------------------------------------------------------- */

test("13. deactivate предыдущего вызывается до activate нового", function () {
  const app = boot({ layout: "console" });
  const order = [];
  ["console", "cards"].forEach(function (id) {
    const adapter = app.MR.layouts.get(id);
    ["activate", "deactivate"].forEach(function (method) {
      const original = adapter[method];
      adapter[method] = function () {
        order.push(id + "." + method);
        return original.apply(this, arguments);
      };
    });
  });

  app.store.setLayout("cards");
  assert.deepStrictEqual(order, ["console.deactivate", "cards.activate"],
    "переход console → cards нарушил порядок §11.2");

  order.length = 0;
  app.store.setLayout("console");
  assert.deepStrictEqual(order, ["cards.deactivate", "console.activate"],
    "переход cards → console нарушил порядок §11.2");
});

test("14. init() адаптеров вызван ровно один раз, повторный init() не повторяет", function () {
  const app = boot({ defer: true });
  const calls = {};
  ["console", "cards"].forEach(function (id) {
    const adapter = app.MR.layouts.get(id);
    const original = adapter.init;
    calls[id] = 0;
    adapter.init = function (ctx) {
      calls[id] += 1;
      assert.ok(ctx && ctx.store === app.store, id + ": init() получил неверный ctx.store");
      assert.ok(ctx.config === app.MR.config, id + ": init() получил неверный ctx.config");
      assert.ok(ctx.layouts === app.MR.layouts, id + ": init() получил неверный ctx.layouts");
      return original.apply(this, arguments);
    };
  });

  app.MR.layouts.init();
  app.MR.layouts.init();
  assert.deepStrictEqual(calls, { console: 1, cards: 1 },
    "init() адаптеров вызван не ровно один раз");
});

/* --------------------------------------------------------------------------
   15. Поздняя регистрация
   -------------------------------------------------------------------------- */

test("15. поздняя регистрация после init() сразу получает init(ctx) ровно раз", function () {
  const app = boot();
  const seen = [];
  const id = "late-adapter";
  const registered = app.MR.layouts.register({
    id: id,
    label: "Поздний",
    capabilities: { panelHost: true },
    init: function (ctx) { seen.push(ctx); },
    activate: function () {},
    deactivate: function () {},
  });

  assert.strictEqual(registered, true, "поздняя регистрация вернула false");
  assert.strictEqual(seen.length, 1, "init(ctx) позднего адаптера вызван не один раз");
  assert.strictEqual(seen[0].store, app.store, "поздний init(ctx) получил неверный store");
  assert.ok(app.MR.layouts.list().indexOf(id) !== -1, "поздний адаптер не попал в list()");

  assert.strictEqual(app.MR.layouts.register({
    id: id,
    label: "Поздний-дубль",
    capabilities: {},
    init: function () {},
    activate: function () {},
    deactivate: function () {},
  }), false, "повторная регистрация позднего id accepted");
  assert.strictEqual(seen.length, 1, "повторная регистрация повторно вызвала init()");
});

/* --------------------------------------------------------------------------
   15b. Минималистичный режим — свойство «Карточек» (3.18.3)
   -------------------------------------------------------------------------- */

test("15b. perfMode: в «Карточках» включается, в «Пульте» не применяется без записи в стор", function () {
  const app = boot({ layout: "cards" });
  const MR = app.MR;

  // Чекбокс строки настроек: проверяем и режим, и disabled/класс строки.
  const row = app.doc.createElement("div");
  row.className = "settings-row";
  const checkbox = app.doc.createElement("input");
  checkbox.type = "checkbox";
  checkbox.setAttribute("id", "setting-perf-mode");
  row.appendChild(checkbox);
  app.doc.body.appendChild(row);

  const notices = [];
  app.store.on("notice", function (detail) { notices.push(detail); });

  harness.loadModules(["js/ui/performance.js"], { fresh: true });
  MR.performance.init();

  // «Карточки»: режим включается как раньше.
  assert.strictEqual(MR.performance.toggle(), true, "в «Карточках» режим не включился");
  assert.strictEqual(app.store.state.ui.perfMode, true, "ui.perfMode не выставлен");
  assert.strictEqual(app.store.isPerfModeActive(), true, "в «Карточках» режим не активен");
  assert.strictEqual(row.hidden, false, "в «Карточках» строка режима скрыта");
  assert.strictEqual(app.doc.body.classList.contains("is-perf-mode"), true,
    "в «Карточках» нет body.is-perf-mode");

  // «Пульт»: режим не применяется, предпочтение в сторе сохраняется —
  // при переключении компоновки в стор ничего не пишется.
  app.store.setLayout("console");
  assert.strictEqual(app.store.state.ui.perfMode, true,
    "предпочтение «Карточек» потерялось при переходе в «Пульт»");
  assert.strictEqual(app.store.isPerfModeActive(), false,
    "в «Пульте» минималистичный режим активен");
  assert.strictEqual(row.hidden, true, "в «Пульте» строка режима осталась видимой");
  assert.strictEqual(checkbox.disabled, false, "в «Пульте» чекбокс заблокирован вместо скрытия");
  assert.strictEqual(app.doc.body.classList.contains("is-perf-mode"), false,
    "в «Пульте» остался body.is-perf-mode");
  assert.strictEqual(app.doc.documentElement.dataset.perf, "off",
    "в «Пульте» остался html[data-perf=\"on\"]");

  // Список «Пульта» снова полный: фильтр избранного не действует.
  assert.ok(app.store.state.stations.length > app.store.state.favorites.size,
    "предусловие: станций больше, чем избранных");
  assert.strictEqual(app.store.getVisibleStations().length,
    app.store.state.stations.length, "в «Пульте» список остался минималистичным");

  // Команда в «Пульте» — тихий отказ, без info-тоста-заглушки.
  const before = notices.length;
  assert.strictEqual(MR.performance.toggle(), false, "toggle() в «Пульте» вернул true");
  assert.strictEqual(app.store.state.ui.perfMode, true,
    "toggle() в «Пульте» изменил предпочтение");
  assert.strictEqual(notices.length, before, "в «Пульте» показан info-тост-заглушка");

  // Возврат в «Карточки»: сохранённое предпочтение снова действует.
  app.store.setLayout("cards");
  assert.strictEqual(app.store.isPerfModeActive(), true,
    "после возврата в «Карточки» режим не восстановился");
  assert.strictEqual(row.hidden, false, "после возврата в «Карточки» строка режима скрыта");
  assert.strictEqual(app.doc.body.classList.contains("is-perf-mode"), true,
    "после возврата в «Карточки» нет body.is-perf-mode");
  assert.strictEqual(app.store.getVisibleStations().length,
    app.store.state.favorites.size, "в «Карточках» список не сузился до избранного");
});

/* --------------------------------------------------------------------------
   16. Документация §3 не расходится с кодом (T16)
   -------------------------------------------------------------------------- */

test("16. AI_PROMPT.md §3 перечисляет новые файлы компоновок", function () {
  const promptPath = path.join(__dirname, "..", "AI_PROMPT.md");
  const text = fs.readFileSync(promptPath, "utf8");
  const start = text.indexOf("## 3. Карта проекта");
  const end = text.indexOf("## 4. Ответственность");
  assert.ok(start !== -1 && end > start, "AI_PROMPT.md: не найден §3");
  const section = text.slice(start, end);
  [
    "js/core/lifecycle.js",
    "js/ui/layouts/manager.js",
    "js/ui/layouts/cards.js",
    "js/ui/layouts/console.js",
    "js/ui/shared/dom-host.js",
  ].forEach(function (file) {
    assert.ok(section.indexOf(file) !== -1,
      "AI_PROMPT.md §3 не перечисляет " + file);
  });
});

/* --------------------------------------------------------------------------
   17–20. has()/unregister() — Ф0 «Свои компоновки»
   -------------------------------------------------------------------------- */

test("17. has(): знает зарегистрированные id и не знает чужие", function () {
  const app = boot();
  assert.strictEqual(app.MR.layouts.has("console"), true);
  assert.strictEqual(app.MR.layouts.has("cards"), true);
  assert.strictEqual(app.MR.layouts.has("nope"), false);
  assert.strictEqual(app.MR.layouts.has(""), false);
});

test("18. unregister неактивного адаптера: удаляет, зовёт dispose, повтор → false", function () {
  const app = boot();
  let disposed = 0;
  const id = "temp-layout";
  assert.strictEqual(app.MR.layouts.register({
    id: id,
    label: "Временная",
    capabilities: {},
    init: function () {},
    activate: function () {},
    deactivate: function () {},
    dispose: function () { disposed += 1; },
  }), true);
  assert.strictEqual(app.MR.layouts.has(id), true);

  assert.strictEqual(app.MR.layouts.unregister(id), true);
  assert.strictEqual(disposed, 1);
  assert.strictEqual(app.MR.layouts.has(id), false);
  assert.strictEqual(app.MR.layouts.get(id), null);
  assert.strictEqual(app.MR.layouts.list().indexOf(id), -1);
  assert.strictEqual(app.MR.layouts.unregister(id), false);
  assert.strictEqual(disposed, 1);
});

test("19. unregister активного адаптера → false, реестр не меняется", function () {
  const app = boot({ layout: "cards" });
  assert.strictEqual(app.MR.layouts.activeId(), "cards");
  const adapter = app.MR.layouts.get("cards");
  assert.strictEqual(app.MR.layouts.unregister("cards"), false);
  assert.strictEqual(app.MR.layouts.has("cards"), true);
  assert.strictEqual(app.MR.layouts.get("cards"), adapter);
  assert.strictEqual(app.MR.layouts.activeId(), "cards");
});

test("20. unregister до init() и после _reset() → false", function () {
  const deferred = boot({ defer: true });
  assert.strictEqual(deferred.MR.layouts.unregister("console"), false);
  assert.strictEqual(deferred.MR.layouts.has("console"), true);

  const app = boot();
  app.MR.layouts._reset();
  assert.strictEqual(app.MR.layouts.has("console"), false);
  assert.strictEqual(app.MR.layouts.unregister("console"), false);
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

const failed = failures.length;
process.stdout.write("\nlayouts: " + passed + " passed, " + failed + " failed\n");
if (failed) {
  failures.forEach(function (failure) {
    process.stderr.write("  \u2717 " + failure.name + "\n");
    process.stderr.write(failure.error.stack + "\n");
  });
  process.exitCode = 1;
}
