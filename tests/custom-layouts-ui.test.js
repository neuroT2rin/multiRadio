/**
 * tests/custom-layouts-ui.test.js — Ф2 «Свои компоновки»: панель в обеих
 * встроенных поверхностях.
 *
 * Запуск: node tests/custom-layouts-ui.test.js
 *
 * Проверяется настоящий `js/ui/custom-layouts.js` на фейковом DOM из
 * `tests/_harness.js` вместе с реальными `MR.layoutLoader`, менеджером
 * компоновок, стором, модалкой, «Пультом» и меню. Код устанавливаемых
 * компоновок исполняется через `vm` (как в tests/custom-layout-loader.test.js).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const vm = require("vm");
const harness = require("./_harness.js");

const ROOT = path.resolve(__dirname, "..");
const INDEX_HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const BODY_HTML = INDEX_HTML.slice(
  INDEX_HTML.indexOf("<body"),
  INDEX_HTML.lastIndexOf("</body>") + "</body>".length
);
const BODY_OPEN = BODY_HTML.indexOf(">") + 1;
const BODY_MARKUP = BODY_HTML.slice(BODY_OPEN, BODY_HTML.lastIndexOf("</body>"));

const MODULES = [
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/search-providers.js",
  "js/config/backgrounds.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/core/lifecycle.js",
  "js/ui/toast.js",
  "js/ui/modal.js",
  "js/ui/commands.js",
  "js/ui/views.js",
  "js/ui/station-form.js",
  "js/ui/shared/dom-host.js",
  "js/ui/station-search.js",
  "js/ui/layouts/manager.js",
  "js/ui/layouts/cards.js",
  "js/ui/layouts/console.js",
  "js/ui/layouts/manifest.js",
  "js/ui/layouts/prompt.js",
  "js/ui/layouts/loader.js",
  "js/ui/custom-layouts.js",
  "js/ui/pult/icons.js",
  "js/ui/pult/library.js",
  "js/ui/pult/table.js",
  "js/ui/pult/player.js",
  "js/ui/pult/settings.js",
  "js/ui/pult/menus.js",
  "js/ui/pult/group-edit.js",
  "js/ui/pult/panels.js",
  "js/ui/pult/sidebar.js",
  "js/ui/pult/index.js",
];

function FakeFileReader() {
  this.result = null;
  this.onload = null;
  this.onerror = null;
}

FakeFileReader.prototype.readAsText = function (file) {
  this.result = file && file.__text != null ? String(file.__text) : "";
  if (typeof this.onload === "function") this.onload();
};

function boot() {
  const env = harness.installGlobals({ html: BODY_MARKUP, localStorage: harness.createStorage() });
  delete global.MR;
  harness.loadModules(MODULES, { fresh: true });
  global.FileReader = FakeFileReader;

  const MR = global.MR;
  MR.layoutLoader._setExecutor(function (source) { vm.runInThisContext(source); });
  MR.layoutLoader.init();
  MR.store.init();
  MR.toast.init();
  MR.layoutLoader.flushNotices();
  MR.modal.init();
  MR.commands.init();
  MR.views.init();
  MR.pult.init();
  MR.layouts.init();
  MR.customLayoutsUI.init();
  MR.stationForm.init();
  return {
    MR: MR,
    store: MR.store,
    doc: env.document,
    root: env.document.querySelector("#pult-root"),
    timers: harness.fakeTimers(),
  };
}

let passed = 0;
const failures = [];
const queue = [];

function test(name, fn) {
  queue.push(async function () {
    try {
      await fn();
      passed += 1;
      process.stdout.write("  \u2713 " + name + "\n");
    } catch (error) {
      failures.push({ name: name, error: error });
      const message = error && (error.stack || error.message || String(error));
      process.stdout.write("  \u2717 " + name + " \u2014 " + String(message).split(/\r?\n/)[0] + "\n");
    }
  });
}

function tick() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

function clipboardStub() {
  const holder = { copied: "" };
  const descriptor = Object.getOwnPropertyDescriptor(global, "navigator");
  Object.defineProperty(global, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: function (text) {
          holder.copied = String(text);
          return Promise.resolve();
        },
      },
    },
  });
  holder.restore = function () {
    if (descriptor) Object.defineProperty(global, "navigator", descriptor);
    else delete global.navigator;
  };
  return holder;
}

function click(node) {
  assert.ok(node, "не найден элемент для клика");
  node.dispatchEvent({ type: "click" });
}

function fileFor(text, name) {
  return { name: name || "layout.json", size: Buffer.byteLength(text, "utf8"), __text: text };
}

async function attach(app, text, name) {
  const input = app.doc.querySelector("#custom-layouts-file");
  assert.ok(input, "нет input#custom-layouts-file");
  input.files = [fileFor(text, name)];
  input.dispatchEvent({ type: "change" });
  await tick();
  await tick();
  await tick();
}

function layoutCode(id) {
  return "(function () { return { activate: function () {}, deactivate: function () {}, " +
    "dispose: function () {} }; })();";
}

function manifest(id, label, version) {
  return {
    format: "multiradio-layout",
    api: 1,
    id: id,
    label: label || "Своя компоновка",
    version: version || "1.2.3",
    capabilities: { panelHost: true, streamWave: true, settingsSurface: "panel", iconSet: "svg" },
    styles: "html[data-layout=\"" + id + "\"] .test { display: block; }",
    code: layoutCode(id),
  };
}

function json(value) {
  return JSON.stringify(value);
}

function errorNode(app) {
  return app.doc.querySelector(".custom-layouts-error");
}

function items(app) {
  return app.doc.querySelectorAll(".custom-layouts__item");
}

function itemFor(app, id) {
  return app.doc.querySelector('[data-layout-id="' + id + '"]');
}

function confirmStub(app, answer) {
  const calls = [];
  app.MR.modal.confirm = function (options) {
    calls.push(options);
    return Promise.resolve(typeof answer === "function" ? answer(options) : answer);
  };
  return calls;
}

function escape(app) {
  app.doc.dispatchEvent({ type: "keydown", key: "Escape" });
}

function floatingModal(app) {
  return app.doc.querySelector("#pult-panel-modal");
}

console.log("\nФ2: панель «Свои компоновки»");

test("модуль без innerHTML и без названий встроенных компоновок", function () {
  const source = fs.readFileSync(path.join(ROOT, "js/ui/custom-layouts.js"), "utf8");
  assert.strictEqual(source.indexOf("innerHTML"), -1, "innerHTML в модуле");
  assert.strictEqual(source.indexOf("console"), -1, "строка console в модуле");
  assert.strictEqual(source.indexOf("cards"), -1, "строка cards в модуле");
  assert.ok(/MR\.customLayoutsUI\s*=/.test(source), "нет экспорта MR.customLayoutsUI");
});

test("точки входа: меню «Вид» и команда layouts:custom-panel", function () {
  const app = boot();
  const viewItem = app.doc.querySelector('#main-nav [data-command="layouts:custom-panel"]');
  assert.ok(viewItem, "в меню «Вид» нет пункта «Свои компоновки…»");
  assert.ok(app.MR.commands.has("layouts:custom-panel"), "команда не зарегистрирована");
});

test("в «Карточках» панель строится в модалке #modal-custom-layouts", function () {
  const app = boot();
  app.store.setLayout("cards");
  assert.strictEqual(app.MR.commands.run("layouts:custom-panel"), true);
  const modal = app.doc.querySelector("#modal-custom-layouts");
  assert.ok(modal, "нет статической модалки");
  assert.strictEqual(modal.hidden, false, "модалка не открыта");
  assert.strictEqual(app.doc.querySelectorAll("#modal-custom-layouts .custom-layouts").length, 1);
  assert.strictEqual(app.doc.querySelector("#modal-custom-layouts .modal__title").textContent,
    "Свои компоновки");
  assert.ok(app.doc.querySelector("#custom-layouts-attach"), "нет кнопки прикрепления");
  assert.ok(app.doc.querySelector("#custom-layouts-drop"), "нет drag&drop зоны");
  assert.strictEqual(
    app.doc.querySelector("#custom-layouts-file").getAttribute("accept"),
    ".json,application/json"
  );
});

test("повторная команда фокусирует открытую панель, а не строит дубль", function () {
  const app = boot();
  app.store.setLayout("cards");
  app.MR.commands.run("layouts:custom-panel");
  const first = app.doc.querySelector("#custom-layouts-content");
  app.MR.commands.run("layouts:custom-panel");
  assert.strictEqual(app.doc.querySelectorAll("#modal-custom-layouts .custom-layouts").length, 1);
  assert.strictEqual(app.doc.querySelector("#custom-layouts-content"), first);
  assert.strictEqual(app.doc.activeElement.id, "custom-layouts-attach");
});

test("в «Пульте» панель открывается плавающей поверх слоя, Esc закрывает", function () {
  const app = boot();
  assert.ok(app.MR.layouts.isActive("console"));
  assert.strictEqual(app.MR.commands.run("layouts:custom-panel"), true);
  assert.strictEqual(app.MR.pult.isFloatingPanelOpen("custom-layouts"), true);
  assert.strictEqual(app.MR.pult.panels.isOpen("custom-layouts"), false,
    "панель заняла контентный слой");
  assert.strictEqual(floatingModal(app).hidden, false, "плавающая панель не открыта");
  const body = app.doc.querySelector("#pult-panel-body");
  assert.ok(body.querySelector(".custom-layouts"), "контент не попал в плавающую панель");
  assert.strictEqual(app.doc.querySelector("#pult-panel-title").textContent, "Свои компоновки");
  assert.strictEqual(app.doc.querySelector("#pult-panel-subtitle").textContent,
    "Прикрепление, включение и удаление файлов компоновок");
  assert.strictEqual(app.doc.querySelector("#modal-custom-layouts").hidden, true);
  assert.strictEqual(app.doc.querySelector("#pult-panel-body .custom-layouts").parentNode,
    body);
  escape(app);
  assert.strictEqual(app.MR.pult.isFloatingPanelOpen(), false);
  assert.strictEqual(app.MR.pult.panels.isOpen("custom-layouts"), false);
  assert.strictEqual(app.doc.querySelector("#pult-panel-body").children.length, 0);
  assert.strictEqual(app.doc.querySelector(".custom-layouts"), null, "контент не убран");
  assert.strictEqual(floatingModal(app).hidden, true);
  assert.strictEqual(app.MR.customLayoutsUI.isOpen(), false);
  assert.strictEqual(app.MR.layouts.route("isFloatingPanelOpen", "custom-layouts"), false);
});

test("крестик плавающей панели чистит контент и не сбрасывает страницу настроек", function () {
  const app = boot();
  app.MR.pult.openSettings();
  assert.strictEqual(app.store.getNav().scope, "settings");
  assert.strictEqual(app.MR.pult.panels.isOpen("settings"), true);
  app.MR.commands.run("layouts:custom-panel");
  assert.strictEqual(app.MR.pult.isFloatingPanelOpen("custom-layouts"), true);
  assert.strictEqual(app.store.getNav().scope, "settings", "навигация сброшена");
  assert.strictEqual(app.MR.pult.panels.isOpen("settings"), true,
    "страница настроек закрыта плавающей панелью");
  click(app.doc.querySelector("#pult-panel-modal .modal__close"));
  assert.strictEqual(app.MR.pult.isFloatingPanelOpen(), false);
  assert.strictEqual(app.doc.querySelector("#pult-panel-body").children.length, 0);
  assert.strictEqual(app.store.getNav().scope, "settings");
  assert.strictEqual(app.MR.pult.panels.isOpen("settings"), true);
});

test("повторное открытие фокусирует панель, а не создаёт дубль", function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  const first = app.doc.querySelector("#custom-layouts-content");
  app.MR.commands.run("layouts:custom-panel");
  assert.strictEqual(app.doc.querySelectorAll("#pult-panel-body .custom-layouts").length, 1);
  assert.strictEqual(app.doc.querySelector("#custom-layouts-content"), first);
  assert.strictEqual(app.MR.pult.isFloatingPanelOpen("custom-layouts"), true);
  assert.strictEqual(app.doc.activeElement.id, "custom-layouts-attach");
});

test("закрытие плавающей панели снимает подписку контента (без утечки)", function () {
  const app = boot();
  const counter = harness.countListeners(app.store, ["ui"]);
  const base = counter.count("ui");
  app.MR.commands.run("layouts:custom-panel");
  assert.strictEqual(counter.count("ui"), base + 1, "контент не подписался на ui");
  escape(app);
  assert.strictEqual(counter.count("ui"), base, "onClose не снял подписку");
  assert.strictEqual(app.doc.querySelector(".custom-layouts"), null);
  counter.restore();
});

test("пустое состояние, лимиты и строка занятого места", function () {
  const app = boot();
  app.store.setLayout("cards");
  app.MR.commands.run("layouts:custom-panel");
  const empty = app.doc.querySelector("#custom-layouts-empty");
  assert.ok(empty);
  assert.strictEqual(empty.hidden, false);
  const limits = app.doc.querySelector(".custom-layouts__limits").textContent;
  assert.ok(limits.indexOf("Лимиты") === 0, "нет строки лимитов: " + limits);
  assert.ok(limits.indexOf("384") !== -1 && limits.indexOf("4.00 МБ") !== -1, limits);
  assert.strictEqual(app.doc.querySelector("#custom-layouts-usage").textContent,
    "Занято 0 Б из 4.00 МБ · компоновок 0");
});

test("фокус при открытии плавающей панели «Пульта» — на «Прикрепить файл…»", function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  assert.strictEqual(app.doc.activeElement.id, "custom-layouts-attach");
});

test("прикрепление через input и FileReader: список, размер, дата, статус", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  await attach(app, json(manifest("lay-one", "Первая", "1.2.3")), "first.json");
  assert.strictEqual(items(app).length, 1);
  const item = itemFor(app, "lay-one");
  assert.ok(item, "нет строки установленной компоновки");
  assert.strictEqual(item.querySelector(".custom-layouts__name").textContent, "Первая");
  assert.ok(item.querySelector(".custom-layouts__meta").textContent.indexOf("вер. 1.2.3") === 0);
  assert.ok(item.querySelector(".custom-layouts__meta").textContent.indexOf("КБ") !== -1 ||
    item.querySelector(".custom-layouts__meta").textContent.indexOf("Б") !== -1);
  assert.strictEqual(item.querySelector(".custom-layouts__status").textContent, "Не активна");
  assert.ok(app.doc.querySelector("#custom-layouts-usage").textContent.indexOf("компоновок 1") !== -1);
  assert.strictEqual(app.doc.querySelector("#custom-layouts-empty").hidden, true);
});

test("drag&drop: dragover подсвечивает, drop устанавливает файл", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  const drop = app.doc.querySelector("#custom-layouts-drop");
  drop.dispatchEvent({ type: "dragover" });
  assert.strictEqual(drop.classList.contains("is-dragover"), true);
  drop.dispatchEvent({ type: "dragleave" });
  assert.strictEqual(drop.classList.contains("is-dragover"), false);
  drop.dispatchEvent({
    type: "drop",
    dataTransfer: { files: [fileFor(json(manifest("lay-drop", "Дроп")), "drop.json")] },
  });
  await tick();
  await tick();
  await tick();
  assert.ok(itemFor(app, "lay-drop"), "drop не установил компоновку");
});

test("несколько файлов сразу отклоняются ошибкой, без установки", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  const input = app.doc.querySelector("#custom-layouts-file");
  input.files = [
    fileFor(json(manifest("lay-a", "A")), "a.json"),
    fileFor(json(manifest("lay-b", "B")), "b.json"),
  ];
  input.dispatchEvent({ type: "change" });
  await tick();
  assert.strictEqual(items(app).length, 0);
  const error = errorNode(app);
  assert.strictEqual(error.hidden, false);
  assert.strictEqual(error.getAttribute("role"), "alert");
  assert.ok(error.textContent.indexOf("один файл") !== -1, error.textContent);
});

test("слишком большой файл: ошибка в .custom-layouts-error и тост", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  const input = app.doc.querySelector("#custom-layouts-file");
  input.files = [{ name: "big.json", size: 999999999, __text: "{}" }];
  input.dispatchEvent({ type: "change" });
  await tick();
  await tick();
  const error = errorNode(app);
  assert.strictEqual(error.hidden, false);
  assert.ok(/больш/i.test(error.textContent), error.textContent);
});

test("битый JSON показывается строкой .custom-layouts-error (role=alert)", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  await attach(app, "{ это не json", "broken.json");
  const error = errorNode(app);
  assert.strictEqual(error.hidden, false);
  assert.strictEqual(error.getAttribute("role"), "alert");
  assert.ok(error.textContent.length > 0);
  assert.strictEqual(items(app).length, 0);
});

test("дубль id: MR.modal.confirm, при согласии — install(text,{replace:true})", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  await attach(app, json(manifest("lay-one", "Первая")), "one.json");
  const calls = confirmStub(app, true);
  await attach(app, json(manifest("lay-one", "Заменённая", "2.0.0")), "one.json");
  assert.strictEqual(calls.length, 1, "confirm не спросили");
  assert.ok(calls[0].title.indexOf("Заменить") === 0, calls[0].title);
  assert.strictEqual(itemFor(app, "lay-one").querySelector(".custom-layouts__name").textContent,
    "Заменённая");
  assert.ok(itemFor(app, "lay-one").querySelector(".custom-layouts__meta").textContent
    .indexOf("вер. 2.0.0") === 0);
});

test("дубль id: отказ в confirm оставляет прежнюю компоновку", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  await attach(app, json(manifest("lay-one", "Первая")), "one.json");
  const calls = confirmStub(app, false);
  await attach(app, json(manifest("lay-one", "Другая")), "one.json");
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(itemFor(app, "lay-one").querySelector(".custom-layouts__name").textContent,
    "Первая");
});

test("«Включить» вызывает loader.activate; у активной — disabled и aria-current", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  app.MR.layoutLoader.install(json(manifest("lay-one", "Первая")));
  app.MR.customLayoutsUI.render();
  const original = app.MR.layoutLoader.activate;
  const calls = [];
  app.MR.layoutLoader.activate = function (id) {
    calls.push(id);
    return { ok: true, id: id };
  };
  const confirms = confirmStub(app, true);
  click(itemFor(app, "lay-one").querySelector('[data-action="activate"]'));
  await tick();
  await tick();
  assert.deepStrictEqual(calls, ["lay-one"]);
  assert.strictEqual(confirms.length, 1, "перед включением должен быть confirm");
  assert.strictEqual(confirms[0].title, "Включить свою компоновку?");
  app.MR.layoutLoader.activate = original;
  // Панель не висит поверх смены компоновки.
  assert.strictEqual(app.MR.customLayoutsUI.isOpen(), false);
  app.MR.commands.run("layouts:custom-panel");

  const originalList = app.MR.layoutLoader.getInstalled;
  app.MR.layoutLoader.getInstalled = function () {
    return [{ id: "lay-one", label: "Первая", version: "1.2.3", size: 10,
      updatedAt: Date.now(), active: true, ready: true }];
  };
  app.MR.customLayoutsUI.render();
  const button = itemFor(app, "lay-one").querySelector('[data-action="activate"]');
  assert.strictEqual(button.disabled, true);
  assert.strictEqual(button.getAttribute("aria-current"), "true");
  assert.strictEqual(itemFor(app, "lay-one").querySelector(".custom-layouts__status").textContent,
    "Активна");
  app.MR.layoutLoader.getInstalled = originalList;
});

test("3.23.2: «Включить» — отмена оставляет панель открытой и компоновку неактивной; согласие активирует и даёт один тост", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  app.MR.layoutLoader.install(json(manifest("lay-one", "Первая")));
  app.MR.customLayoutsUI.render();

  const cancelled = confirmStub(app, false);
  click(itemFor(app, "lay-one").querySelector('[data-action="activate"]'));
  await tick();
  await tick();
  assert.strictEqual(cancelled.length, 1, "confirm должен показываться до активации");
  assert.strictEqual(app.store.state.ui.layout, "console", "отмена не должна включать компоновку");
  assert.strictEqual(app.MR.layouts.activeId(), "console");
  assert.strictEqual(app.MR.customLayoutsUI.isOpen(), true, "после отмены панель должна остаться открытой");
  assert.ok(itemFor(app, "lay-one").querySelector('[data-action="activate"]'),
    "после отмены кнопка «Включить» должна остаться");

  const accepted = confirmStub(app, true);
  const info = harness.spy(app.MR.toast, "info");
  click(itemFor(app, "lay-one").querySelector('[data-action="activate"]'));
  await tick();
  await tick();
  assert.strictEqual(accepted.length, 1);
  assert.strictEqual(app.store.state.ui.layout, "lay-one", "согласие должно активировать компоновку");
  assert.strictEqual(app.MR.layouts.activeId(), "lay-one");
  assert.strictEqual(app.MR.customLayoutsUI.isOpen(), false, "после включения панель закрывается");
  const messages = info.calls.map(function (args) { return String(args[0]); });
  assert.deepStrictEqual(messages, [
    "Своя компоновка «Первая» активна. Выйти в «Пульт» — Ctrl+Shift+L.",
  ], "после активации должен быть ровно один info-тост об активной своей компоновке");
  info.restore();
});

test("переименование: Enter сохраняет через loader.rename", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  await attach(app, json(manifest("lay-one", "Старое имя")), "one.json");
  click(itemFor(app, "lay-one").querySelector('[data-action="rename"]'));
  const input = itemFor(app, "lay-one").querySelector(".custom-layouts__rename");
  assert.ok(input, "нет inline-поля переименования");
  input.value = "Новое имя";
  input.dispatchEvent({ type: "keydown", key: "Enter" });
  assert.strictEqual(itemFor(app, "lay-one").querySelector(".custom-layouts__name").textContent,
    "Новое имя");
});

test("переименование: Esc отменяет без вызова loader.rename", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  await attach(app, json(manifest("lay-one", "Старое имя")), "one.json");
  const spy = harness.spy(app.MR.layoutLoader, "rename");
  click(itemFor(app, "lay-one").querySelector('[data-action="rename"]'));
  const input = itemFor(app, "lay-one").querySelector(".custom-layouts__rename");
  input.value = "Не сохранять";
  input.dispatchEvent({ type: "keydown", key: "Escape" });
  spy.restore();
  assert.strictEqual(spy.count(), 0, "rename вызван при Esc");
  assert.strictEqual(itemFor(app, "lay-one").querySelector(".custom-layouts__name").textContent,
    "Старое имя");
});

test("переименование: blur сохраняет значение", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  await attach(app, json(manifest("lay-one", "Старое имя")), "one.json");
  click(itemFor(app, "lay-one").querySelector('[data-action="rename"]'));
  const input = itemFor(app, "lay-one").querySelector(".custom-layouts__rename");
  input.value = "Из фокуса";
  input.dispatchEvent({ type: "blur" });
  assert.strictEqual(itemFor(app, "lay-one").querySelector(".custom-layouts__name").textContent,
    "Из фокуса");
});

test("удаление: confirm и удаление компоновки", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  await attach(app, json(manifest("lay-one", "Первая")), "one.json");
  const calls = confirmStub(app, true);
  click(itemFor(app, "lay-one").querySelector('[data-action="delete"]'));
  await tick();
  await tick();
  assert.strictEqual(calls.length, 1);
  assert.ok(calls[0].message.indexOf("Первая") !== -1);
  assert.strictEqual(itemFor(app, "lay-one"), null);
  assert.strictEqual(app.MR.layoutLoader.getInstalled().length, 0);
  assert.strictEqual(app.doc.querySelector("#custom-layouts-empty").hidden, false);
});

test("удаление: отказ в confirm ничего не удаляет", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  await attach(app, json(manifest("lay-one", "Первая")), "one.json");
  confirmStub(app, false);
  click(itemFor(app, "lay-one").querySelector('[data-action="delete"]'));
  await tick();
  await tick();
  assert.ok(itemFor(app, "lay-one"), "компоновка удалена без подтверждения");
});

test("ready:false — только «Удалить» и подсказка про потерянный файл", function () {
  const app = boot();
  // Метаданные есть (например, после импорта JSON), файла компоновки — нет.
  app.store.upsertCustomLayout({
    id: "ghost-layout", label: "Призрак", version: "2.0.0", size: 12, updatedAt: Date.now(),
  });
  app.store.setLayout("cards");
  app.MR.customLayoutsUI.open();
  const item = itemFor(app, "ghost-layout");
  assert.ok(item, "нет записи без файла");
  assert.strictEqual(item.querySelector(".custom-layouts__status").textContent, "Не загружена");
  assert.ok(item.querySelector(".custom-layouts__missing"), "нет подсказки о файле");
  assert.strictEqual(item.querySelectorAll('[data-action="activate"]').length, 0);
  assert.strictEqual(item.querySelectorAll('[data-action="rename"]').length, 0);
  assert.strictEqual(item.querySelectorAll('[data-action="delete"]').length, 1);
});

test("список обновляется по событию стора «ui»", async function () {
  const app = boot();
  app.store.setLayout("cards");
  app.MR.customLayoutsUI.open();
  assert.strictEqual(items(app).length, 0);
  await attach(app, json(manifest("lay-one", "Старое имя")), "one.json");
  assert.strictEqual(itemFor(app, "lay-one").querySelector(".custom-layouts__name").textContent,
    "Старое имя");
  const result = app.MR.layoutLoader.rename("lay-one", "Из события");
  assert.strictEqual(result.ok, true);
  assert.strictEqual(itemFor(app, "lay-one").querySelector(".custom-layouts__name").textContent,
    "Из события", "список не обновился по событию ui");
});

test("dispose снимает подписку и команду, закрывает панель", function () {
  const app = boot();
  const counter = harness.countListeners(app.store, ["ui"]);
  const base = counter.count("ui");
  app.store.setLayout("cards");
  app.MR.customLayoutsUI.open();
  assert.strictEqual(counter.count("ui"), base + 1, "нет подписки панели на ui");
  app.MR.customLayoutsUI.dispose();
  assert.strictEqual(counter.count("ui"), base, "подписка не снята");
  assert.strictEqual(app.MR.customLayoutsUI.isOpen(), false);
  assert.strictEqual(app.MR.commands.has("layouts:custom-panel"), false);
  assert.strictEqual(app.doc.querySelector(".custom-layouts"), null);
  counter.restore();
});

test("пункт меню «Пульта» открывает плавающую панель custom-layouts", function () {
  const app = boot();
  const anchor = app.doc.querySelector('[data-pult-menu="app"]');
  app.MR.pult.menus.openTop("app", anchor);
  const item = app.doc.querySelector('#pult-menu [data-command="layouts:custom-panel"]');
  assert.ok(item, "в меню «Пульт» нет пункта «Свои компоновки…»");
  click(item);
  assert.strictEqual(app.MR.pult.isFloatingPanelOpen("custom-layouts"), true);
  assert.ok(app.doc.querySelector("#pult-panel-body .custom-layouts"));
  escape(app);
  assert.strictEqual(app.MR.pult.isFloatingPanelOpen(), false);
  assert.strictEqual(app.MR.pult.panels.isOpen("custom-layouts"), false);
});

test("текст пользовательских данных выводится как textContent, без разметки", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  const text = json(manifest("lay-one", "<b>Жирный</b> & <i>опасный</i>"));
  await attach(app, text, "x.json");
  const name = itemFor(app, "lay-one").querySelector(".custom-layouts__name");
  assert.strictEqual(name.textContent, "<b>Жирный</b> & <i>опасный</i>");
  assert.strictEqual(name.children.length, 0, "имя разобрано как разметка");
});

test("Ф3: «Скопировать промпт» кладёт MR.layoutPrompt.build в буфер и тост", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  const button = app.doc.querySelector("#custom-layouts-copy-prompt");
  assert.ok(button, "нет кнопки «Скопировать промпт»");
  assert.strictEqual(button.textContent, "Скопировать промпт");

  let copied = "";
  const descriptor = Object.getOwnPropertyDescriptor(global, "navigator");
  Object.defineProperty(global, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: function (text) {
          copied = String(text);
          return Promise.resolve();
        },
      },
    },
  });
  const success = harness.spy(app.MR.toast, "success");
  try {
    click(button);
    await tick();
    assert.ok(copied.indexOf("multiradio-layout") !== -1, "промпт не скопирован");
    assert.ok(copied.indexOf("data-layout-surface") !== -1);
    assert.strictEqual(success.count(), 1, "нет успешного тоста");
    assert.strictEqual(button.disabled, false, "кнопка осталась disabled");
  } finally {
    success.restore();
    if (descriptor) Object.defineProperty(global, "navigator", descriptor);
    else delete global.navigator;
  }
});

test("Ф3: поле пожеланий — label, textarea#custom-layouts-wishes, maxlength=4000", function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  const field = app.doc.querySelector("#custom-layouts-wishes");
  assert.ok(field, "нет textarea#custom-layouts-wishes");
  assert.strictEqual(field.tagName, "TEXTAREA");
  assert.ok(field.classList.contains("custom-layouts__wishes"), "нет класса поля");
  assert.strictEqual(field.getAttribute("maxlength"), "4000");
  assert.strictEqual(field.getAttribute("rows"), "3");
  assert.strictEqual(field.value, "");
  const label = app.doc.querySelector("label.custom-layouts__wishes-label");
  assert.ok(label, "нет label поля пожеланий");
  assert.strictEqual(label.getAttribute("for"), "custom-layouts-wishes");
  assert.ok(label.textContent.indexOf("Пожелания") !== -1, label.textContent);
  assert.ok(String(field.getAttribute("placeholder") || "").length > 0);
  assert.ok(app.doc.querySelector(".custom-layouts__prompt .custom-layouts__prompt-row"),
    "поле и кнопка не в общем контейнере");
});

test("Ф3: пустое поле — скопированный промпт без раздела пожеланий", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  const clip = clipboardStub();
  try {
    click(app.doc.querySelector("#custom-layouts-copy-prompt"));
    await tick();
    assert.ok(clip.copied.indexOf("multiradio-layout") !== -1, "промпт не скопирован");
    assert.strictEqual(clip.copied.indexOf("Пожелания владельца"), -1,
      "в промпте появился раздел пожеланий");
    assert.strictEqual(clip.copied.indexOf("<<<WISHES"), -1, "в промпте появились маркеры");
  } finally {
    clip.restore();
  }
});

test("Ф3: введённые пожелания попадают в скопированный промпт", async function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  const field = app.doc.querySelector("#custom-layouts-wishes");
  field.value = "  Тёмный минимализм  ";
  field.dispatchEvent({ type: "input" });
  const clip = clipboardStub();
  try {
    click(app.doc.querySelector("#custom-layouts-copy-prompt"));
    await tick();
    assert.ok(clip.copied.indexOf("## 1a. Пожелания владельца") !== -1,
      "нет раздела пожеланий");
    assert.ok(clip.copied.indexOf("<<<WISHES\nТёмный минимализм\nWISHES>>>") !== -1,
      "пожелание не попало в маркеры дословно");
  } finally {
    clip.restore();
  }
});

test("Ф3: пожелания переживают закрытие/открытие панели, dispose сбрасывает", function () {
  const app = boot();
  app.MR.commands.run("layouts:custom-panel");
  let field = app.doc.querySelector("#custom-layouts-wishes");
  field.value = "Крупный плеер";
  field.dispatchEvent({ type: "input" });
  escape(app);
  assert.strictEqual(app.doc.querySelector("#custom-layouts-wishes"), null, "контент не убран");
  app.MR.commands.run("layouts:custom-panel");
  field = app.doc.querySelector("#custom-layouts-wishes");
  assert.ok(field, "панель не открылась повторно");
  assert.strictEqual(field.value, "Крупный плеер", "пожелания не пережили повторное открытие");

  app.MR.customLayoutsUI.dispose();
  app.MR.customLayoutsUI.init();
  app.MR.commands.run("layouts:custom-panel");
  assert.strictEqual(app.doc.querySelector("#custom-layouts-wishes").value, "",
    "dispose не сбросил пожелания");
});

test("3.23.9: «Удалить» в светлой теме — ghost-кнопка с контрастными чернилами", function () {
  const components = fs.readFileSync(path.join(ROOT, "css/components.css"), "utf8");
  const consoleCss = fs.readFileSync(path.join(ROOT, "css/layouts/console.css"), "utf8");
  function body(selector) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(escaped + "\\s*\\{([^}]*)\\}").exec(components);
    return match ? match[1] : "";
  }
  function weight(selector) {
    const ids = (selector.match(/#[\w-]+/g) || []).length;
    const classes = (selector.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) || []).length;
    const tags = (selector.match(/(^|[\s>+])[a-zA-Z][\w-]*/g) || []).length;
    return [ids, classes, tags];
  }
  function beats(left, right) {
    for (let i = 0; i < 3; i += 1) {
      if (left[i] !== right[i]) return left[i] > right[i];
    }
    return false;
  }
  const BASE = 'html[data-theme="light"] .btn-danger.btn-ghost';
  const HOVER = BASE + ":hover";
  const base = body(BASE);
  const hover = body(HOVER);
  assert.ok(/color:\s*var\(--danger\)/.test(base),
    "светлая тема не вернула «Удалить» контрастные чернила var(--danger)");
  assert.ok(/background:\s*transparent/.test(base),
    "«Удалить» в светлой теме получила заливку вместо ghost");
  assert.ok(/background:\s*var\(--danger-soft\)/.test(hover),
    "hover «Удалить» в светлой теме потерял var(--danger-soft)");
  assert.ok(beats(weight(BASE), weight('html[data-theme="light"] .btn-danger')),
    "пара (0,3,1) обязана бить общее светлое .btn-danger (0,2,1)");
  assert.ok(beats(weight(HOVER), weight(BASE)),
    "hover (0,4,1) обязан бить базовую пару (0,3,1)");
  // «Пульт» цвет не переопределяет: он обязан приходить из этой пары.
  assert.ok(!/html\[data-layout="console"\] \.btn-danger\.btn-ghost\s*\{[^}]*(?:^|[;{\s])color:/.test(consoleCss),
    "console.css не должен переопределять цвет «Удалить» — иначе пара разойдётся");
});

(async function run() {
  for (const next of queue) await next();
  console.log("\nИтого: " + passed + " проверок, " + failures.length + " сбоев");
  if (failures.length) {
    failures.forEach(function (failure) {
      process.stdout.write("\n  " + failure.name + "\n" +
        (failure.error && failure.error.stack ? failure.error.stack : failure.error) + "\n");
    });
    process.exitCode = 1;
  }
})();
