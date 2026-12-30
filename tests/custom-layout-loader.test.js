/**
 * tests/custom-layout-loader.test.js — Ф1 «Свои компоновки».
 *
 * Запуск: node tests/custom-layout-loader.test.js
 *
 * Проверяется настоящий `js/ui/layouts/loader.js` вместе с менеджером, стором,
 * манифестом и `MR.storage`: восстановление до `store.init()`, установка из
 * текста файла, квота и лимиты, инъекция `<style>`/`<script>` (исполнитель
 * подменяется на `vm` — реальный `<script>` проверяет browser-smoke),
 * активация/откат, удаление активной и неактивной компоновки, переименование.
 */
"use strict";

const assert = require("assert");
const vm = require("vm");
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
  "js/core/lifecycle.js",
];

const LAYOUT_MODULES = [
  "js/ui/layouts/manager.js",
  "js/ui/layouts/cards.js",
  "js/ui/layouts/console.js",
  "js/ui/layouts/manifest.js",
  "js/ui/layouts/loader.js",
];

const LAYOUT_ID = "lay-one";
const SCRIPT_SELECTOR = "[data-layout-code]";

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    process.stdout.write("  \u2713 " + name + "\n");
  } catch (error) {
    failures.push({ name: name, error: error });
    process.stdout.write("  \u2717 " + name + " \u2014 " + brief(error) + "\n");
  }
}

function brief(error) {
  const message = error && (error.message || String(error)) || "ошибка";
  return String(message).split(/\r?\n/)[0];
}

/* --------------------------------------------------------------------------
   Стенд: минимальный DOM + настоящие core/state/layouts/manifest/loader
   -------------------------------------------------------------------------- */

function boot(options) {
  const opts = options || {};
  const env = harness.installGlobals({
    html: "<div id=\"toast-region\"></div><main id=\"main\" data-layout-surface=\"cards\"></main>" +
      "<div id=\"pult-root\" data-layout-surface=\"console\"></div>",
  });
  delete global.MR;
  harness.loadModules(CORE_MODULES.concat(LAYOUT_MODULES), { fresh: true });

  const MR = global.MR;
  const toasts = [];
  const audioCalls = [];
  let healthOwner = null;
  MR.toast = {
    info: function (text) { toasts.push({ type: "info", text: text }); },
    success: function (text) { toasts.push({ type: "success", text: text }); },
    warning: function (text) { toasts.push({ type: "warning", text: text }); },
    error: function (text) { toasts.push({ type: "error", text: text }); },
  };
  MR.commands = {
    register: function () {},
    registerMany: function () {},
    unregister: function () { return true; },
    run: function () { return false; },
    has: function () { return false; },
  };
  MR.modal = {
    hasOpen: false,
    isOpen: function () { return false; },
    open: function () {},
    close: function () {},
  };
  MR.audio = {
    stop: function () { audioCalls.push("stop"); },
    pause: function () { audioCalls.push("pause"); },
    playStation: function () { audioCalls.push("playStation"); },
  };
  MR.health = {
    setObservableOwner: function (id) { healthOwner = id; },
    getObservableOwner: function () { return healthOwner; },
    setObservableStations: function () { return true; },
  };

  MR.layoutLoader._setExecutor(function (source) {
    vm.runInThisContext(source);
  });

  if (typeof opts.seed === "function") opts.seed(MR, env);
  MR.layoutLoader.init();
  MR.store.init();
  MR.layoutLoader.flushNotices();
  MR.layouts.init();

  return {
    MR: MR,
    store: MR.store,
    loader: MR.layoutLoader,
    doc: env.document,
    html: env.document.documentElement,
    toasts: toasts,
    audioCalls: audioCalls,
    healthOwner: function () { return healthOwner; },
    timers: harness.fakeTimers(),
  };
}

function scopedStyles(id) {
  return "html[data-layout=\"" + id + "\"] .root { display: block; }";
}

function codeFor(id, options) {
  const opts = options || {};
  const lines = [
    "(function () {",
    "  window.__mrLayoutLog = window.__mrLayoutLog || [];",
    "  return {",
    "    activate: function () {",
  ];
  if (opts.throwOnActivate) {
    lines.push("      throw new Error(\"сломанная активация\");");
  } else {
    lines.push("      window.__mrLayoutLog.push(\"activate:" + id + "\");");
    lines.push("      window.__mrOwnerAtActivate = MR.health && MR.health.getObservableOwner ? MR.health.getObservableOwner() : null;");
    lines.push("      var surface = document.querySelector('[data-layout-surface=\"" + id + "\"]');");
    lines.push("      if (surface) surface.textContent = \"ready\";");
  }
  lines.push("    },");
  lines.push("    deactivate: function () { window.__mrLayoutLog.push(\"deactivate:" + id + "\"); },");
  lines.push("    dispose: function () { window.__mrLayoutLog.push(\"dispose:" + id + "\"); }");
  lines.push("  };");
  lines.push("})();");
  return lines.join("\n");
}

function manifest(overrides) {
  const id = overrides && overrides.id ? overrides.id : LAYOUT_ID;
  return Object.assign({
    format: "multiradio-layout",
    api: 1,
    id: id,
    label: "Своя компоновка",
    version: "1.2.3",
    capabilities: { panelHost: true, streamWave: true, settingsSurface: "panel", iconSet: "svg" },
    requires: { streamWave: true },
    styles: scopedStyles(id),
    code: codeFor(id),
  }, overrides || {});
}

function json(value) {
  return JSON.stringify(value);
}

function storageKey(MR, id) {
  return MR.config.layoutKeyPrefix + id;
}

function meta(id, label) {
  return { id: id, label: label || "Своя", version: "1.0.0", size: 10, updatedAt: 111 };
}

function snapshot(layoutId, metas) {
  return {
    app: "MultiRadio",
    version: 2,
    ui: { layout: layoutId, customLayouts: metas || [] },
  };
}

function log() {
  return global.__mrLayoutLog || [];
}

/* --------------------------------------------------------------------------
   A. Восстановление при старте (до store.init)
   -------------------------------------------------------------------------- */

async function run() {
  process.stdout.write("\nСвои компоновки: восстановление\n");

  await test("1. config.layouts и layoutLabels дополнены до store.init", function () {
    const app = boot({
      seed: function (MR) {
        MR.storage.set(MR.config.storageKey, snapshot(LAYOUT_ID, [meta(LAYOUT_ID)]));
        MR.storage.set(storageKey(MR, LAYOUT_ID), manifest());
        MR.storage.set(MR.config.storageKey, snapshot(LAYOUT_ID, [
          meta(LAYOUT_ID, "Своя компоновка"),
        ]));
      },
    });
    assert.strictEqual(app.MR.config.layouts.indexOf(LAYOUT_ID) !== -1, true);
    assert.strictEqual(app.MR.config.layoutLabels[LAYOUT_ID], "Своя компоновка");
    assert.strictEqual(app.store.state.ui.layout, LAYOUT_ID);
    assert.strictEqual(app.MR.layouts.has(LAYOUT_ID), true);
  });

  await test("2. активная компоновка восстановлена, поверхность и код работают", function () {
    const app = boot({
      seed: function (MR) {
        MR.storage.set(MR.config.storageKey, snapshot(LAYOUT_ID, [meta(LAYOUT_ID, "Своя компоновка")]));
        MR.storage.set(storageKey(MR, LAYOUT_ID), manifest());
      },
    });
    assert.strictEqual(app.html.dataset.layout, LAYOUT_ID);
    const surface = app.doc.getElementById("custom-layout-root");
    assert.ok(surface, "нет поверхности своей компоновки");
    assert.strictEqual(surface.getAttribute("data-layout-surface"), LAYOUT_ID);
    assert.strictEqual(surface.textContent, "ready");
    assert.ok(app.doc.querySelector("[data-layout-style=\"" + LAYOUT_ID + "\"]"), "нет <style>");
    assert.ok(log().indexOf("activate:" + LAYOUT_ID) !== -1, "код не активировался");
  });

  await test("3. память навигации и новогодний профиль своей компоновки", function () {
    const app = boot({
      seed: function (MR) {
        MR.storage.set(MR.config.storageKey, snapshot(LAYOUT_ID, [meta(LAYOUT_ID)]));
        MR.storage.set(storageKey(MR, LAYOUT_ID), manifest());
      },
    });
    app.store.setNavMemory(LAYOUT_ID, { scope: "favorites", query: "jazz" });
    assert.strictEqual(app.store.getNavMemory(LAYOUT_ID).scope, "favorites");
    assert.strictEqual(app.store.getNavMemory(LAYOUT_ID).query, "jazz");
    const snapshotValue = app.store.serialize();
    assert.strictEqual(snapshotValue.ui.nav[LAYOUT_ID].scope, "favorites");
    assert.ok(snapshotValue.ui.newyear.layouts[LAYOUT_ID], "нет новогоднего профиля");

    app.store.setNewyearPrefs({ snow: false }, LAYOUT_ID);
    assert.strictEqual(app.store.getNewyearPrefs(LAYOUT_ID).snow, false);
    assert.strictEqual(app.store.serialize().ui.newyear.layouts[LAYOUT_ID].snow, false);
  });

  await test("4. потерянный файл: тихий откат на «Пульт» и предупреждение", function () {
    const app = boot({
      seed: function (MR) {
        MR.storage.set(MR.config.storageKey, snapshot(LAYOUT_ID, [meta(LAYOUT_ID, "Пропавшая")]));
      },
    });
    assert.strictEqual(app.store.state.ui.layout, "console");
    assert.strictEqual(app.MR.config.layouts.indexOf(LAYOUT_ID), -1);
    assert.strictEqual(app.MR.layouts.has(LAYOUT_ID), false);
    const warning = app.toasts.filter(function (item) { return item.type === "warning"; });
    assert.strictEqual(warning.length, 1);
    assert.ok(warning[0].text.indexOf("Пропавшая") !== -1);
  });

  await test("5. сломанный код: компоновка не регистрируется, «Пульт» открыт", function () {
    const app = boot({
      seed: function (MR) {
        MR.storage.set(MR.config.storageKey, snapshot(LAYOUT_ID, [meta(LAYOUT_ID, "Сломанная")]));
        MR.storage.set(storageKey(MR, LAYOUT_ID), manifest({
          code: "(function () { throw new Error(\"boom\"); })();",
        }));
      },
    });
    assert.strictEqual(app.store.state.ui.layout, "console");
    assert.strictEqual(app.MR.layouts.has(LAYOUT_ID), false);
    assert.ok(app.toasts.some(function (item) {
      return item.type === "warning" && item.text.indexOf("Сломанная") !== -1;
    }));
    assert.strictEqual(app.doc.querySelector("[data-layout-style=\"" + LAYOUT_ID + "\"]"), null);
  });

  /* ------------------------------------------------------------------------
     B. Установка
     ------------------------------------------------------------------------ */

  process.stdout.write("\nСвои компоновки: установка\n");

  await test("6. install: хранилище, метаданные, config, style/script, квота", function () {
    const app = boot();
    const result = app.loader.install(json(manifest()));
    assert.strictEqual(result.ok, true, result.error);
    assert.strictEqual(result.id, LAYOUT_ID);
    assert.ok(app.MR.storage.get(storageKey(app.MR, LAYOUT_ID), null), "нет ключа хранилища");
    assert.deepStrictEqual(app.store.getCustomLayouts().map(function (item) { return item.id; }), [LAYOUT_ID]);
    assert.strictEqual(app.MR.config.layouts.indexOf(LAYOUT_ID) !== -1, true);
    assert.ok(app.doc.querySelector("[data-layout-style=\"" + LAYOUT_ID + "\"]"), "нет <style>");
    const usage = app.loader.getUsage();
    assert.strictEqual(usage.count, 1);
    assert.ok(usage.bytes > 0);
    assert.strictEqual(app.loader.getInstalled()[0].ready, true);
  });

  await test("7. повторная установка: duplicate без replace, замена с replace", function () {
    const app = boot();
    assert.strictEqual(app.loader.install(json(manifest())).ok, true);
    const duplicate = app.loader.install(json(manifest()));
    assert.strictEqual(duplicate.ok, false);
    assert.strictEqual(duplicate.duplicate, true);
    assert.strictEqual(app.store.getCustomLayouts().length, 1);
    const replaced = app.loader.install(json(manifest({ version: "2.0.0" })));
    assert.strictEqual(replaced.ok, false);
    const replacing = app.loader.install(json(manifest({ version: "2.0.0" })), { replace: true });
    assert.strictEqual(replacing.ok, true, replacing.error);
    assert.strictEqual(app.store.getCustomLayouts()[0].version, "2.0.0");
  });

  await test("8. плохой JSON, CSS вне скоупа, превышение code — без записи", function () {
    const app = boot();
    assert.strictEqual(app.loader.install("{").ok, false);
    const unscoped = app.loader.install(json(manifest({
      styles: ".root { color: red; }",
    })));
    assert.strictEqual(unscoped.ok, false);
    assert.ok(unscoped.error.indexOf("скоупа") !== -1 || unscoped.error.indexOf("html[data-layout") !== -1);

    const limits = app.MR.config.limits.layoutFiles;
    const before = limits.maxCodeBytes;
    limits.maxCodeBytes = 10;
    try {
      const oversized = app.loader.install(json(manifest()));
      assert.strictEqual(oversized.ok, false);
      assert.ok(oversized.error.indexOf("code") !== -1);
    } finally {
      limits.maxCodeBytes = before;
    }
    assert.strictEqual(app.store.getCustomLayouts().length, 0);
    assert.strictEqual(app.MR.storage.get(storageKey(app.MR, LAYOUT_ID), null), null);
  });

  await test("9. квота: отказ без тихой потери, хранилище не тронуто", function () {
    const app = boot();
    const limits = app.MR.config.limits.layoutFiles;
    const before = limits.maxTotalBytes;
    limits.maxTotalBytes = 100;
    try {
      const result = app.loader.install(json(manifest()));
      assert.strictEqual(result.ok, false);
      assert.ok(result.error.indexOf("места") !== -1);
      assert.strictEqual(app.store.getCustomLayouts().length, 0);
      assert.strictEqual(app.MR.storage.get(storageKey(app.MR, LAYOUT_ID), null), null);
      assert.strictEqual(app.doc.querySelector("[data-layout-style=\"" + LAYOUT_ID + "\"]"), null);
    } finally {
      limits.maxTotalBytes = before;
    }
  });

  await test("10. readFile: лимит размера и успешное чтение через FileReader", async function () {
    const app = boot();
    const big = await app.loader.readFile({ size: 1024 * 1024 * 10, name: "big.json" });
    assert.strictEqual(big.ok, false);
    assert.ok(big.error.indexOf("слишком большой") !== -1);

    function FakeFileReader() {
      const self = this;
      this.readAsText = function (file) {
        self.result = file._text;
        self.onload();
      };
    }
    const previous = global.FileReader;
    global.FileReader = FakeFileReader;
    try {
      const small = await app.loader.readFile({ size: 4, _text: "{}" });
      assert.deepStrictEqual(small, { ok: true, text: "{}" });
    } finally {
      global.FileReader = previous;
    }
  });

  /* ------------------------------------------------------------------------
     C. Активация и откат
     ------------------------------------------------------------------------ */

  process.stdout.write("\nСвои компоновки: активация\n");

  await test("11. activate: data-layout, поверхность, код; возврат на «Пульт»", function () {
    const app = boot();
    assert.strictEqual(app.loader.install(json(manifest())).ok, true);
    const active = app.loader.activate(LAYOUT_ID);
    assert.strictEqual(active.ok, true, active.error);
    assert.strictEqual(app.store.state.ui.layout, LAYOUT_ID);
    assert.strictEqual(app.html.dataset.layout, LAYOUT_ID);
    assert.strictEqual(app.html.dataset.customLayout, LAYOUT_ID);
    assert.ok(log().indexOf("activate:" + LAYOUT_ID) !== -1);
    assert.strictEqual(app.healthOwner(), LAYOUT_ID, "health-владелец не назначен до activate");
    assert.strictEqual(global.__mrOwnerAtActivate, LAYOUT_ID, "код не увидел владельца до activate");
    assert.deepStrictEqual(app.audioCalls, [], "переключение тронуло звук");

    app.store.setLayout("console");
    assert.strictEqual(app.store.state.ui.layout, "console");
    assert.strictEqual(app.html.dataset.layout, "console");
    assert.strictEqual(app.html.dataset.customLayout, undefined);
    assert.strictEqual(app.doc.getElementById("custom-layout-root"), null);
    assert.ok(log().indexOf("deactivate:" + LAYOUT_ID) !== -1);
    assert.deepStrictEqual(app.audioCalls, [], "возврат на «Пульт» тронул звук");
    // Установленная (но неактивная) компоновка не теряет стиль.
    assert.ok(app.doc.querySelector("[data-layout-style=\"" + LAYOUT_ID + "\"]"));
  });

  await test("12. ошибка activate: откат на «Пульт», тост с причиной, без поверхности", function () {
    const app = boot();
    assert.strictEqual(app.loader.install(json(manifest({
      code: codeFor(LAYOUT_ID, { throwOnActivate: true }),
    }))).ok, true);
    const originalError = console.error;
    console.error = function () {};
    try {
      app.store.setLayout(LAYOUT_ID);
    } finally {
      console.error = originalError;
    }
    assert.strictEqual(app.store.state.ui.layout, "console");
    assert.strictEqual(app.html.dataset.layout, "console");
    assert.strictEqual(app.doc.getElementById("custom-layout-root"), null);
    assert.strictEqual(app.MR.layouts.isActive(LAYOUT_ID), false);
    assert.ok(app.MR.layouts.has(LAYOUT_ID), "адаптер должен остаться для повторной попытки");
    const errors = app.toasts.filter(function (item) { return item.type === "error"; });
    assert.strictEqual(errors.length, 1);
    assert.ok(errors[0].text.indexOf("Своя компоновка") !== -1, errors[0].text);
    assert.ok(errors[0].text.indexOf("сломанная активация") !== -1, errors[0].text);
  });

  /* ------------------------------------------------------------------------
     D. Удаление, переименование, dispose
     ------------------------------------------------------------------------ */

  process.stdout.write("\nСвои компоновки: удаление\n");

  await test("13. remove неактивной: чистит хранилище, стили, метаданные, config", function () {
    const app = boot();
    assert.strictEqual(app.loader.install(json(manifest())).ok, true);
    assert.strictEqual(app.loader.remove(LAYOUT_ID).ok, true);
    assert.strictEqual(app.MR.storage.get(storageKey(app.MR, LAYOUT_ID), null), null);
    assert.strictEqual(app.store.getCustomLayouts().length, 0);
    assert.strictEqual(app.MR.config.layouts.indexOf(LAYOUT_ID), -1);
    assert.strictEqual(app.MR.config.layoutLabels[LAYOUT_ID], undefined);
    assert.strictEqual(app.doc.querySelector("[data-layout-style=\"" + LAYOUT_ID + "\"]"), null);
    assert.strictEqual(app.doc.querySelector(SCRIPT_SELECTOR), null);
    assert.strictEqual(app.html.dataset.layout, "console");
    assert.strictEqual(app.loader.remove(LAYOUT_ID).ok, false);
  });

  await test("14. remove активной: сначала «Пульт», потом удаление", function () {
    const app = boot();
    assert.strictEqual(app.loader.install(json(manifest())).ok, true);
    app.loader.activate(LAYOUT_ID);
    assert.strictEqual(app.store.state.ui.layout, LAYOUT_ID);
    const removed = app.loader.remove(LAYOUT_ID);
    assert.strictEqual(removed.ok, true);
    assert.strictEqual(removed.deferred, true);
    assert.strictEqual(app.store.state.ui.layout, "console");
    app.timers.flush(10);
    assert.strictEqual(app.MR.storage.get(storageKey(app.MR, LAYOUT_ID), null), null);
    assert.strictEqual(app.store.getCustomLayouts().length, 0);
    assert.strictEqual(app.MR.layouts.has(LAYOUT_ID), false);
    assert.strictEqual(app.doc.getElementById("custom-layout-root"), null);
    assert.strictEqual(app.doc.querySelector("[data-layout-style=\"" + LAYOUT_ID + "\"]"), null);
  });

  await test("15. rename обновляет label в метаданных, файле, config и адаптере", function () {
    const app = boot();
    assert.strictEqual(app.loader.install(json(manifest())).ok, true);
    const renamed = app.loader.rename(LAYOUT_ID, "  Ночное радио  ");
    assert.strictEqual(renamed.ok, true, renamed.error);
    assert.strictEqual(app.store.getCustomLayouts()[0].label, "Ночное радио");
    assert.strictEqual(app.MR.storage.get(storageKey(app.MR, LAYOUT_ID), null).label, "Ночное радио");
    assert.strictEqual(app.MR.config.layoutLabels[LAYOUT_ID], "Ночное радио");
    assert.strictEqual(app.MR.layouts.get(LAYOUT_ID).label, "Ночное радио");
    assert.strictEqual(app.loader.rename(LAYOUT_ID, "  ").ok, false);
    assert.strictEqual(app.loader.rename("nope", "Имя").ok, false);
  });

  await test("16. dispose: поверхность, стили, скрипты и реестр очищены", function () {
    const app = boot();
    assert.strictEqual(app.loader.install(json(manifest())).ok, true);
    app.loader.activate(LAYOUT_ID);
    app.loader.dispose();
    assert.strictEqual(app.doc.getElementById("custom-layout-root"), null);
    assert.strictEqual(app.doc.querySelector("[data-layout-style=\"" + LAYOUT_ID + "\"]"), null);
    assert.strictEqual(app.doc.querySelector(SCRIPT_SELECTOR), null);
    assert.strictEqual(global.__MR_LAYOUT_MODULES__[LAYOUT_ID], undefined);
  });

  await test("17. по умолчанию код вставляется тегом <script data-layout-code>", function () {
    const app = boot();
    app.loader._setExecutor(null);
    const original = app.doc.createElement.bind(app.doc);
    const created = [];
    app.doc.createElement = function (tag, options) {
      created.push(String(tag).toLowerCase());
      return original(tag, options);
    };
    try {
      // FakeDOM не исполняет <script>: установка обязана честно откатиться,
      // а тег — быть создан и убран (реальное исполнение — browser-smoke).
      const result = app.loader.install(json(manifest()));
      assert.strictEqual(result.ok, false);
      assert.ok(result.error.indexOf("не вернул") !== -1, result.error);
    } finally {
      app.doc.createElement = original;
    }
    assert.ok(created.indexOf("script") !== -1, "script не создавался");
    assert.strictEqual(app.doc.querySelector(SCRIPT_SELECTOR), null);
    assert.strictEqual(app.store.getCustomLayouts().length, 0);
  });

  await test("18. getInstalled видит живые метаданные стора сразу", function () {
    const app = boot();
    app.store.upsertCustomLayout({ id: "ghost-one", label: "Призрак", version: "1.0.0" });
    const ghost = app.loader.getInstalled().filter(function (item) {
      return item.id === "ghost-one";
    })[0];
    assert.ok(ghost, "метаданные без файла не попали в список");
    assert.strictEqual(ghost.ready, false);
    assert.strictEqual(ghost.active, false);
  });

  await test("19. загрузчик не пишет data-layout сам (только менеджер)", function () {
    const source = require("fs").readFileSync(
      require("path").join(__dirname, "..", "js", "ui", "layouts", "loader.js"),
      "utf8"
    );
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.strictEqual(code.indexOf("dataset.layout") === -1, true);
    assert.strictEqual(code.indexOf("setAttribute(\"data-layout\"") === -1, true);
  });

  process.stdout.write("\nСвои компоновки: подтверждение и выход (3.23.2)\n");

  await test("20. isCustomLayout/isCustomActive: только своя, не console/cards", function () {
    const app = boot();
    assert.strictEqual(app.loader.isCustomLayout("console"), false);
    assert.strictEqual(app.loader.isCustomLayout("cards"), false);
    assert.strictEqual(app.loader.isCustomLayout("ghost"), false);
    assert.strictEqual(app.loader.isCustomLayout(""), false);
    assert.strictEqual(app.loader.isCustomLayout(null), false);
    assert.strictEqual(app.loader.isCustomLayout(LAYOUT_ID), false, "до установки это не своя компоновка");
    assert.strictEqual(app.loader.isCustomActive(), false);

    assert.strictEqual(app.loader.install(json(manifest())).ok, true);
    assert.strictEqual(app.loader.isCustomLayout(LAYOUT_ID), true);
    assert.strictEqual(app.loader.isCustomLayout("  " + LAYOUT_ID + "  "), true);
    assert.strictEqual(app.loader.isCustomActive(), false, "установленная, но неактивная — не активна");

    app.loader.activate(LAYOUT_ID);
    assert.strictEqual(app.loader.isCustomActive(), true);

    app.store.setLayout("cards");
    assert.strictEqual(app.loader.isCustomActive(), false, "встроенные «Карточки» — не своя");
    app.store.setLayout("console");
    assert.strictEqual(app.loader.isCustomActive(), false);
  });

  await test("21. confirmActivation: точный confirm, отмена → false, согласие → true, не-своя → сразу true", async function () {
    const app = boot();
    assert.strictEqual(app.loader.install(json(manifest())).ok, true);
    const calls = [];
    let answer = false;
    app.MR.modal.confirm = function (options) {
      calls.push(options);
      return Promise.resolve(answer);
    };

    const cancelled = await app.loader.confirmActivation(LAYOUT_ID);
    assert.strictEqual(cancelled, false);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].title, "Включить свою компоновку?");
    assert.strictEqual(calls[0].confirmLabel, "Включить");
    assert.strictEqual(calls[0].cancelLabel, "Отмена");
    assert.strictEqual(calls[0].danger, false);
    assert.strictEqual(
      calls[0].message,
      "Компоновка «Своя компоновка» установлена из внешнего файла и может работать " +
        "некорректно или не запуститься. Вернуться в «Пульт» можно будет только " +
        "сочетанием клавиш Ctrl+Shift+L (⌘+Shift+L на macOS)."
    );
    assert.strictEqual(app.store.state.ui.layout, "console", "подтверждение само ничего не включает");

    answer = true;
    assert.strictEqual(await app.loader.confirmActivation(LAYOUT_ID), true);
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(app.store.state.ui.layout, "console", "confirmActivation только спрашивает");

    assert.strictEqual(await app.loader.confirmActivation("console"), true);
    assert.strictEqual(await app.loader.confirmActivation("cards"), true);
    assert.strictEqual(calls.length, 2, "встроенные компоновки confirm не показывают");

    app.MR.modal.confirm = undefined;
    assert.strictEqual(await app.loader.confirmActivation(LAYOUT_ID), true,
      "без MR.modal.confirm подтверждение не блокирует");
    app.MR.modal = undefined;
    assert.strictEqual(await app.loader.confirmActivation(LAYOUT_ID), true,
      "без MR.modal подтверждение не блокирует");
  });

  await test("22. exitToDefault: своя → console и тост; не-своя → false; общие модалки закрываются", function () {
    const app = boot();
    assert.strictEqual(app.loader.install(json(manifest())).ok, true);
    assert.strictEqual(app.loader.exitToDefault(), false, "на «Пульте» выходить неоткуда");
    app.store.setLayout("cards");
    assert.strictEqual(app.loader.exitToDefault(), false, "«Карточки» — не своя компоновка");

    app.store.setLayout(LAYOUT_ID);
    assert.strictEqual(app.loader.isCustomActive(), true);
    let closed = 0;
    app.MR.modal.closeAll = function () { closed += 1; };
    app.toasts.length = 0;
    assert.strictEqual(app.loader.exitToDefault(), true);
    assert.strictEqual(app.store.state.ui.layout, "console");
    assert.strictEqual(app.MR.layouts.activeId(), "console");
    assert.strictEqual(app.loader.isCustomActive(), false);
    assert.strictEqual(closed, 1, "общие модалки не закрыты перед выходом");
    assert.deepStrictEqual(app.toasts, [{
      type: "info",
      text: "Открыт «Пульт». Своя компоновка выключена.",
    }]);
    assert.strictEqual(app.loader.exitToDefault(), false, "повторный выход без своей компоновки — false");
  });

  await test("23. activate: тост после whenIdle и только при activeId === id; откат — без тоста", function () {
    const app = boot();
    assert.strictEqual(app.loader.install(json(manifest())).ok, true);
    const queued = [];
    app.MR.layoutTransition = {
      whenIdle: function (callback) { queued.push(callback); },
    };
    app.loader.activate(LAYOUT_ID);
    assert.strictEqual(app.MR.layouts.activeId(), LAYOUT_ID);
    assert.strictEqual(queued.length, 1, "тост должен ждать whenIdle");
    assert.strictEqual(app.toasts.some(function (item) { return item.type === "info"; }), false,
      "тост показан до whenIdle");
    queued.shift()();
    assert.deepStrictEqual(app.toasts, [{
      type: "info",
      text: "Своя компоновка «Своя компоновка» активна. Выйти в «Пульт» — Ctrl+Shift+L.",
    }]);
    app.MR.layoutTransition = undefined;

    const broken = boot();
    assert.strictEqual(broken.loader.install(json(manifest({
      code: codeFor(LAYOUT_ID, { throwOnActivate: true }),
    }))).ok, true);
    const originalError = console.error;
    console.error = function () {};
    try {
      broken.loader.activate(LAYOUT_ID);
    } finally {
      console.error = originalError;
    }
    assert.strictEqual(broken.store.state.ui.layout, "console", "активация должна откатиться");
    assert.strictEqual(broken.toasts.some(function (item) { return item.type === "info"; }), false,
      "при откате тост об активации не показывается");
  });

  process.stdout.write("\n" + passed + " passed, " + failures.length + " failed\n\n");
  if (failures.length > 0) {
    failures.forEach(function (failure) {
      process.stdout.write("  \u2717 " + failure.name + "\n");
      process.stdout.write(String(failure.error && failure.error.stack || failure.error) + "\n\n");
    });
    process.exitCode = 1;
  }
}

run().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
