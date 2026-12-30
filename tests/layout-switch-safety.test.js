/**
 * tests/layout-switch-safety.test.js — T14: безопасное переключение
 * компоновок и синхронизация контролов темы/компоновки.
 *
 * Запуск: node tests/layout-switch-safety.test.js
 *
 * Без jsdom/playwright: окружение браузера строит tests/_harness.js, модули
 * исполняются в порядке index.html. Проверяется фактическое поведение:
 *  1. activate() бросил → откат: ui.layout прежний, прежний адаптер активен,
 *     data-layout/владелец прежние, toast.error вызван, лишнего «ui» нет;
 *  2. deactivate() вернул false → переключения нет, ui.layout прежний;
 *  3. setLayout(v, {silent:true}) не эмитит «ui», но сохраняет снимок;
 *  4. смена темы в общей модалке настроек, открытой из «Пульта»
 *     (#setting-theme), обновляет #theme-toggle aria-pressed;
 *  5. смена компоновки в общей модалке (#setting-layout) обновляет
 *     ui.layout/активный адаптер и синхронизирует контрол;
 *  7. у настроек «Пульта» нет вкладки «Общие»; пункт «Общие настройки…»
 *     верхнего меню открывает плавающую панель с #settings-panel-general;
 *  5b. панель с #setting-layout гаснет мгновенно (до старта перехода),
 *     а компоновка меняется в нижней точке.
 */
"use strict";

const path = require("path");
const fs = require("fs");
const assert = require("assert");
const vm = require("vm");
const harness = require("./_harness.js");

const ROOT = path.resolve(__dirname, "..");

const INDEX_HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const BODY_HTML = INDEX_HTML.slice(
  INDEX_HTML.indexOf("<body"),
  INDEX_HTML.lastIndexOf("</body>") + "</body>".length
);
const BODY_MARKUP = BODY_HTML.slice(
  BODY_HTML.indexOf(">") + 1,
  BODY_HTML.lastIndexOf("</body>")
);

/** Модули в порядке index.html (без main.js). */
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
  "js/services/health.js",
  "js/ui/toast.js",
  "js/ui/modal.js",
  "js/ui/commands.js",
  "js/ui/shared/dom-host.js",
  "js/ui/views.js",
  "js/ui/station-form.js",
  "js/ui/settings.js",
  "js/ui/theme.js",
  "js/ui/layouts/transition.js",
  "js/ui/layouts/manager.js",
  "js/ui/layouts/cards.js",
  "js/ui/layouts/console.js",
  "js/ui/layouts/manifest.js",
  "js/ui/layouts/loader.js",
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
const pending = [];

function test(name, fn) {
  let result;
  try {
    result = fn();
  } catch (error) {
    failures.push({ name, error });
    out("  ✗ " + name + " — " + brief(error));
    return;
  }
  if (result && typeof result.then === "function") {
    pending.push(result.then(
      function () {
        passed += 1;
        out("  ✓ " + name);
      },
      function (error) {
        failures.push({ name, error });
        out("  ✗ " + name + " — " + brief(error));
      }
    ));
    return;
  }
  passed += 1;
  out("  ✓ " + name);
}

/* --------------------------------------------------------------------------
   Запуск приложения в фейковом браузере
   -------------------------------------------------------------------------- */

function boot(storage) {
  const env = harness.installGlobals({ html: BODY_MARKUP, localStorage: storage });
  delete global.MR; // «перезагрузка страницы»: новый граф модулей
  harness.loadModules(MODULES, { fresh: true });
  const MR = global.MR;
  MR.layoutLoader._setExecutor(function (source) { vm.runInThisContext(source); });
  MR.layoutLoader.init();
  MR.store.init();
  MR.toast.init();
  MR.layoutLoader.flushNotices();
  MR.modal.init();
  MR.commands.init();
  MR.views.init();
  MR.stationForm.init();
  // FakeNode-DOM не строит HTMLSelectElement.options из <option>-детей —
  // ui/settings.js перебирает их в init(). Даём селектам обычный массив.
  ["setting-layout", "setting-panel-opacity"].forEach(function (id) {
    const select = env.document.querySelector("#" + id);
    if (select && !select.options) select.options = select.querySelectorAll("option");
  });
  MR.settingsUI.init();
  MR.themeUI.init();
  MR.pult.init();
  MR.layouts.init();
  return { env, MR, doc: env.document, storage: env.storage };
}

/* --------------------------------------------------------------------------
   1. Брошенный activate() → откат по §8.11, без повторного «ui»
   -------------------------------------------------------------------------- */

test("1. брошенный activate() откатывает layout, активирует прежний адаптер и показывает toast", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;
  let uiEvents = 0;
  const offUi = MR.store.on("ui", function () { uiEvents += 1; });

  const cards = MR.layouts.get("cards");
  const originalDeactivate = cards.deactivate;
  let deactivated = 0;
  cards.deactivate = function () {
    deactivated += 1;
    return originalDeactivate.apply(cards, arguments);
  };
  cards.activate = function () {
    throw new Error("T14: сбой активации «Карточек»");
  };

  const errors = [];
  const toast = MR.toast.error;
  MR.toast.error = function () {
    errors.push(String(arguments[0]));
    return toast.apply(MR.toast, arguments);
  };

  // Ожидаемая ошибка activate() логируется manager'ом — не засоряем stderr.
  const logged = [];
  const originalConsoleError = console.error;
  console.error = function () { logged.push(Array.prototype.join.call(arguments, " ")); };
  try {
    assert.strictEqual(MR.store.setLayout("cards"), "cards", "setLayout не вернул запрошенное значение");

    assert.strictEqual(MR.store.state.ui.layout, "console", "ui.layout не вернулся к прежнему");
    assert.strictEqual(MR.layouts.activeId(), "console", "активен не прежний адаптер");
    assert.strictEqual(MR.layouts.isActive("console"), true, "прежнее представление не активно");
    assert.strictEqual(app.doc.documentElement.dataset.layout, "console", "data-layout не восстановлен");
    assert.strictEqual(deactivated, 1, "несостоявшийся адаптер не деактивирован при откате");
    assert.ok(
      errors.indexOf("Не удалось открыть представление. Осталось прежнее.") !== -1,
      "текст toast.error не тот: " + JSON.stringify(errors)
    );
    assert.strictEqual(uiEvents, 1, "откат эмитит лишнее событие ui (рекурсия)");
    assert.ok(logged.length >= 1, "ошибка activate() не залогирована");
  } finally {
    console.error = originalConsoleError;
    offUi();
  }
});

/* --------------------------------------------------------------------------
   2. deactivate() вернул false → переключения нет
   -------------------------------------------------------------------------- */

test("2. deactivate() вернул false → переключения нет, ui.layout прежний", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;

  const consoleAdapter = MR.layouts.get("console");
  let deactivations = 0;
  consoleAdapter.deactivate = function () {
    deactivations += 1;
    return false;
  };
  let cardsActivated = 0;
  const cards = MR.layouts.get("cards");
  const originalActivate = cards.activate;
  cards.activate = function () {
    cardsActivated += 1;
    return originalActivate.apply(cards, arguments);
  };

  MR.store.setLayout("cards");

  assert.strictEqual(deactivations, 1, "deactivate не был вызван");
  assert.strictEqual(cardsActivated, 0, "целевой адаптер активирован вопреки отмене");
  assert.strictEqual(MR.layouts.activeId(), "console", "активный адаптер сменился вопреки отмене");
  assert.strictEqual(MR.store.state.ui.layout, "console", "ui.layout не восстановлен без события");
  assert.strictEqual(app.doc.documentElement.dataset.layout, "console", "data-layout не прежний");
  assert.strictEqual(MR.layouts.isActive("console"), true, "«Пульт» перестал быть активным");
});

/* --------------------------------------------------------------------------
   3. setLayout(v, {silent:true}) не эмитит «ui», но сохраняет снимок
   -------------------------------------------------------------------------- */

test("3. setLayout(v, {silent:true}) не эмитит «ui», но вызывает save()", function () {
  const storage = harness.createStorage();
  const app = boot(storage);
  const MR = app.MR;

  let uiEvents = 0;
  const offUi = MR.store.on("ui", function () { uiEvents += 1; });

  assert.strictEqual(MR.store.setLayout("cards", { silent: true }), "cards", "silent setLayout не применился");
  assert.strictEqual(MR.store.state.ui.layout, "cards", "ui.layout не изменён");
  assert.strictEqual(uiEvents, 0, "silent setLayout эмитит ui");
  assert.strictEqual(MR.layouts.activeId(), "console", "silent setLayout не должен запускать apply()");

  harness.flushTimers(400); // debounce store.save()
  const raw = storage.getItem(MR.config.storageKey);
  assert.ok(raw, "silent setLayout не сохранил снимок");
  assert.strictEqual(JSON.parse(raw).ui.layout, "cards", "в снимке не ui.layout='cards'");

  offUi();
});

/* --------------------------------------------------------------------------
   4. Смена темы в «Пультах» обновляет #theme-toggle (aria-pressed)
   -------------------------------------------------------------------------- */

test("4. смена темы в общей модалке настроек, открытой в «Пульте», обновляет #theme-toggle aria-pressed", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;

  assert.strictEqual(MR.store.state.ui.layout, "console", "предусловие: «Пульт» активен");
  MR.settingsUI.open();
  const modal = app.doc.querySelector("#modal-settings");
  assert.ok(modal, "нет общей модалки #modal-settings");
  assert.strictEqual(MR.modal.isOpen(modal), true,
    "общая модалка настроек не открылась в «Пульте»");
  const theme = modal.querySelector("#setting-theme");
  assert.ok(theme, "нет выбора темы #setting-theme в общей модалке настроек");

  theme.value = "light";
  theme.dispatchEvent({ type: "change" });

  assert.strictEqual(MR.store.state.ui.theme, "light", "тема не сменилась на light");
  const toggle = app.doc.querySelector("#theme-toggle");
  assert.ok(toggle, "нет #theme-toggle");
  assert.strictEqual(toggle.getAttribute("aria-pressed"), "true",
    "#theme-toggle не синхронизировался после смены темы в общей модалке");
});

/* --------------------------------------------------------------------------
   5. Смена компоновки контролом «Карточек» обновляет сегмент «Пульта»
   -------------------------------------------------------------------------- */

test("5. смена компоновки в общей модалке настроек обновляет ui.layout и #setting-layout", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;

  assert.strictEqual(MR.layouts.activeId(), "console", "предусловие: «Пульт» активен");
  MR.settingsUI.open();
  const modal = app.doc.querySelector("#modal-settings");
  assert.strictEqual(MR.modal.isOpen(modal), true,
    "общая модалка настроек не открылась в «Пульте»");
  const selectInModal = modal.querySelector("#setting-layout");
  assert.ok(selectInModal, "нет #setting-layout в общей модалке настроек");
  assert.strictEqual(selectInModal.value, "console", "#setting-layout не показывает текущую компоновку");

  selectInModal.value = "cards";
  selectInModal.dispatchEvent({ type: "change" });

  assert.strictEqual(MR.store.state.ui.layout, "cards", "контрол не переключил компоновку на «Карточки»");
  assert.strictEqual(MR.layouts.activeId(), "cards", "«Карточки» не активировались");
  assert.strictEqual(selectInModal.value, "cards",
    "#setting-layout не обновился после перехода в «Карточки»");

  selectInModal.value = "console";
  selectInModal.dispatchEvent({ type: "change" });

  assert.strictEqual(MR.store.state.ui.layout, "console", "контрол не вернул компоновку «Пульт»");
  assert.strictEqual(MR.layouts.activeId(), "console", "«Пульт» не активировался");
  assert.strictEqual(selectInModal.value, "console",
    "#setting-layout не обновился после возврата в «Пульт»");
});

/* --------------------------------------------------------------------------
   5b. Панель, из которой переключили компоновку, гаснет мгновенно — до старта
       пространственного перехода (а не только в его нижней точке).
   -------------------------------------------------------------------------- */

test("5b. панель с #setting-layout закрывается сразу, переход начинается уже без неё", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;
  const doc = app.doc;
  global.CSS = {
    supports: function (prop) { return prop === "transform" || prop === "transition"; },
  };
  try {
    assert.strictEqual(MR.layouts.activeId(), "console", "предусловие: активен «Пульт»");
    MR.settingsUI.open();
    const modal = doc.querySelector("#modal-settings");
    assert.strictEqual(MR.modal.isOpen(modal), true, "общая модалка настроек не открылась");
    const select = modal.querySelector("#setting-layout");
    assert.ok(select, "нет #setting-layout в модалке");

    select.value = "cards";
    select.dispatchEvent({ type: "change" });

    // Панель погасла в том же тике, ещё до нижней точки перехода.
    assert.strictEqual(MR.modal.isOpen(modal), false, "модалка осталась открытой на время перехода");
    assert.strictEqual(modal.hidden, true, "модалка не скрыта мгновенно");
    assert.strictEqual(doc.body.classList.contains("modal-open"), false,
      "body.modal-open остался — подложка затемняет переход");
    // Переход уже идёт: уходящая поверхность уменьшается, но компоновка ещё прежняя.
    assert.strictEqual(doc.documentElement.dataset.layout, "console",
      "data-layout сменился до нижней точки перехода");
    assert.strictEqual(MR.layouts.activeId(), "console", "адаптер сменился до нижней точки");
    assert.strictEqual(MR.layoutTransition.isAnimating(), true, "переход не начался");
    assert.ok(doc.querySelector("#pult-root").classList.contains("is-layout-zooming-out"),
      "уходящая поверхность (#pult-root — весь «Пульт») не получила is-layout-zooming-out");
    assert.strictEqual(select.value, "cards", "контрол не показывает запрошенную компоновку");

    harness.flushTimers(MR.layoutTransition.OUT_MS + MR.layoutTransition.HOLD_MS);
    assert.strictEqual(doc.documentElement.dataset.layout, "cards", "компоновка не применилась в нижней точке");
    assert.strictEqual(MR.layouts.activeId(), "cards", "«Карточки» не активировались");
    assert.ok(doc.querySelector("#main").classList.contains("is-layout-zooming-in"),
      "новая поверхность не возвращается");
    harness.flushTimers(MR.layoutTransition.IN_MS + 30);
    assert.strictEqual(MR.layoutTransition.isAnimating(), false, "переход не завершился");
    assert.deepStrictEqual(
      Array.prototype.slice.call(doc.querySelectorAll("[data-layout-surface]")).filter(function (node) {
        return /is-layout-zooming-/.test(node.className);
      }),
      [],
      "после перехода остались transition-классы");
  } finally {
    delete global.CSS;
  }
});

/* --------------------------------------------------------------------------
   6. Редактор группы с несохранёнными изменениями: отказ отменяет переход,
      согласие — повторяет (риск «залипания» из §18 ТЗ)
   -------------------------------------------------------------------------- */

function flushMicrotasks() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

test("5c. 3.23.2: #setting-layout для своей компоновки — confirm, отмена и согласие", async function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;
  const custom = {
    format: "multiradio-layout",
    api: 1,
    id: "lay-confirm",
    label: "Своя проверка",
    version: "1.0.0",
    capabilities: { panelHost: true, streamWave: true, settingsSurface: "panel", iconSet: "svg" },
    styles: "html[data-layout=\"lay-confirm\"] .confirm-test { display: block; }",
    code: "(function () { return { activate: function () {}, deactivate: function () {}, " +
      "dispose: function () {} }; })();",
  };
  const installed = MR.layoutLoader.install(JSON.stringify(custom));
  assert.strictEqual(installed.ok, true, installed.error);

  MR.settingsUI.open();
  const modal = app.doc.querySelector("#modal-settings");
  assert.strictEqual(MR.modal.isOpen(modal), true, "общая модалка настроек не открылась");
  const select = modal.querySelector("#setting-layout");
  assert.ok(select, "нет #setting-layout");

  const calls = [];
  let answer = false;
  MR.modal.confirm = function (options) {
    calls.push(options);
    return Promise.resolve(answer);
  };

  // Отмена: контрол возвращается к фактической компоновке, панель открыта.
  select.value = "lay-confirm";
  select.dispatchEvent({ type: "change" });
  await flushMicrotasks();
  assert.strictEqual(calls.length, 1, "confirm не показан перед переходом на свою компоновку");
  assert.strictEqual(calls[0].title, "Включить свою компоновку?");
  assert.strictEqual(calls[0].confirmLabel, "Включить");
  assert.strictEqual(calls[0].cancelLabel, "Отмена");
  assert.strictEqual(calls[0].danger, false);
  assert.strictEqual(select.value, "console", "отмена не вернула контрол к фактической компоновке");
  assert.strictEqual(MR.store.state.ui.layout, "console");
  assert.strictEqual(MR.layouts.activeId(), "console");
  assert.strictEqual(app.doc.documentElement.dataset.layout, "console");
  assert.strictEqual(MR.modal.isOpen(modal), true, "отмена закрыла настройки");

  // Согласие: панель-хозяин гаснет, store.setLayout, один info-тост.
  answer = true;
  calls.length = 0;
  const info = harness.spy(MR.toast, "info");
  select.value = "lay-confirm";
  select.dispatchEvent({ type: "change" });
  await flushMicrotasks();
  await flushMicrotasks();
  await flushMicrotasks();
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(MR.store.state.ui.layout, "lay-confirm");
  assert.strictEqual(MR.layouts.activeId(), "lay-confirm");
  assert.strictEqual(select.value, "lay-confirm");
  assert.strictEqual(MR.modal.isOpen(modal), false, "панель-хозяин не закрылась при согласии");
  const messages = info.calls.map(function (args) { return String(args[0]); });
  const success = messages.filter(function (text) {
    return text.indexOf("Своя компоновка «Своя проверка» активна") === 0;
  });
  assert.strictEqual(success.length, 1,
    "ожидался один тост активации, пришли: " + JSON.stringify(messages));
  assert.strictEqual(success[0],
    "Своя компоновка «Своя проверка» активна. Выйти в «Пульт» — Ctrl+Shift+L.");
  assert.strictEqual(messages.some(function (text) { return /^Компоновка:/.test(text); }), false,
    "не должно быть второго generic-тоста «Компоновка: …»");
  info.restore();
});

test("6. редактор группы: отказ отменяет переключение, согласие — повторяет", async function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;
  const station = MR.store.state.stations[0];
  const created = MR.store.addGroup({
    name: "T14-группа",
    stationIds: station ? [station.id] : [],
  });
  assert.ok(created && created.ok, "не удалось создать группу для редактора");
  const groupId = created.group.id;

  assert.strictEqual(MR.pult.groupEdit.open(groupId), true, "редактор группы не открылся");
  assert.strictEqual(MR.pult.groupEdit.isOpen(groupId), true, "редактор группы не отмечен открытым");

  const nameField = app.doc.querySelector("#pult-ge-name");
  assert.ok(nameField, "нет поля имени редактора группы");
  nameField.value = "T14-группа (изменено)";
  assert.strictEqual(MR.layouts.isActive("console"), true, "предусловие: «Пульт» не активен");

  let resolveConfirm = null;
  let confirms = 0;
  MR.modal.confirm = function () {
    confirms += 1;
    return new Promise(function (resolve) { resolveConfirm = resolve; });
  };

  const select = app.doc.querySelector("#setting-layout");
  assert.ok(select, "нет #setting-layout");
  const infoToasts = [];
  const toastInfo = MR.toast.info;
  MR.toast.info = function () {
    infoToasts.push(String(arguments[0]));
    return toastInfo.apply(MR.toast, arguments);
  };

  select.value = "cards";
  select.dispatchEvent({ type: "change" });
  assert.strictEqual(confirms, 1, "requestClose не запросил подтверждение");
  assert.strictEqual(MR.store.state.ui.layout, "console", "пока нет ответа, layout не восстановлен");
  assert.strictEqual(MR.layouts.activeId(), "console", "пока нет ответа, активен не прежний адаптер");
  assert.strictEqual(MR.pult.groupEdit.isOpen(groupId), true, "редактор закрылся без решения");
  assert.strictEqual(select.value, "console",
    "контрол #setting-layout не вернулся к прежней компоновке при отмене");

  // Отказ: редактор остаётся, переключения нет.
  resolveConfirm(false);
  await flushMicrotasks();
  assert.strictEqual(MR.pult.groupEdit.isOpen(groupId), true, "отказ закрыл редактор");
  assert.strictEqual(MR.store.state.ui.layout, "console", "отказ всё-таки сменил layout");
  assert.strictEqual(MR.layouts.activeId(), "console", "отказ всё-таки сменил активный адаптер");
  assert.ok(infoToasts.indexOf("Компоновка: «Карточки».") === -1,
    "отмена показала toast о переходе в «Карточки»");

  // Повторная попытка после отказа не «залипла»: снова спрашивает и после
  // согласия переключает layout.
  select.value = "cards";
  select.dispatchEvent({ type: "change" });
  assert.strictEqual(confirms, 2, "после отказа переключение «залипло»");
  assert.strictEqual(MR.store.state.ui.layout, "console", "до согласия layout не прежний");
  assert.strictEqual(select.value, "console", "до согласия контрол показывает cards");

  resolveConfirm(true);
  await flushMicrotasks();
  await flushMicrotasks();

  assert.strictEqual(MR.pult.groupEdit.isOpen(groupId), false, "согласие не закрыло редактор");
  assert.strictEqual(MR.store.state.ui.layout, "cards", "после согласия переключение не повторилось");
  assert.strictEqual(MR.layouts.activeId(), "cards", "после согласия активен не cards");
  assert.strictEqual(MR.layouts.isActive("console"), false, "после согласия «Пульт» остался активным");
  assert.strictEqual(app.doc.documentElement.dataset.layout, "cards", "data-layout не cards после повтора");
  assert.strictEqual(select.value, "cards", "контрол не показал итоговую компоновку");
});

/* --------------------------------------------------------------------------
   7. «Общие настройки…» — плавающая панель, обязательный возврат общей панели
   -------------------------------------------------------------------------- */

test("7. у настроек «Пульта» нет вкладки «Общие»; пункт меню открывает плавающую панель", async function () {
  // Тест 6 асинхронный (подтверждение и flushMicrotasks) и работает с тем же
  // глобальным окружением: ждём его завершения, чтобы boot() не подменил DOM.
  await new Promise(function (resolve) { setImmediate(resolve); });
  await new Promise(function (resolve) { setImmediate(resolve); });

  const app = boot(harness.createStorage());
  const MR = app.MR;
  const doc = app.doc;
  const modal = doc.querySelector("#modal-settings");
  const panel = doc.querySelector("#settings-panel-general");
  const panelModal = doc.querySelector("#pult-panel-modal");
  assert.ok(modal && panel && panelModal,
    "нет общей модалки/панели #settings-panel-general или #pult-panel-modal");
  const home = panel.parentNode;
  assert.ok(home, "у общей панели нет домашнего узла");

  MR.pult.openSettings();
  assert.strictEqual(MR.pult.panels.isOpen("settings"), true, "слой настроек не открыт");
  const layer = doc.querySelector("#pult-panel-layer");
  assert.ok(layer, "нет контентного слоя #pult-panel-layer");
  assert.ok(!layer.querySelector('[data-pult-settings-tab="general"]'),
    "в настройках «Пульта» осталась вкладка «Общие»");
  assert.ok(!layer.querySelector("#pult-settings-general"),
    "в настройках «Пульта» осталась панель «Общие»");
  assert.ok(!layer.querySelector("#settings-panel-general"),
    "общая панель не должна монтироваться в настройки «Пульта»");
  assert.strictEqual(MR.domHost.isMounted("settings-general"), false,
    "общая панель смонтирована в «Пульт»");
  assert.strictEqual(panel.parentNode, home, "общая панель ушла со своего места в модалке");

  // Пункт верхнего меню «Пульт»: сразу под «Настройки пульта…».
  const anchor = doc.querySelector('[data-pult-menu="app"]');
  assert.ok(anchor, "нет кнопки верхнего меню «Пульт»");
  MR.pult.menus.openTop("app", anchor);
  const items = Array.prototype.slice.call(doc.querySelectorAll("#pult-menu .pult-menu__item"));
  const labels = items.map(function (node) { return node.textContent.trim(); });
  const settingsIndex = labels.indexOf("Настройки пульта…");
  const generalIndex = labels.indexOf("Общие настройки…");
  assert.notStrictEqual(settingsIndex, -1, "нет пункта «Настройки пульта…»");
  assert.notStrictEqual(generalIndex, -1, "нет пункта «Общие настройки…»");
  assert.strictEqual(generalIndex, settingsIndex + 1,
    "«Общие настройки…» должен идти сразу под «Настройки пульта…»");

  items[generalIndex].dispatchEvent({ type: "click" });
  assert.strictEqual(MR.modal.isOpen(panelModal), true,
    "пункт «Общие настройки…» не открыл плавающую панель");
  assert.strictEqual(MR.modal.isOpen(modal), false,
    "пункт «Общие настройки…» не должен открывать #modal-settings");
  assert.strictEqual(doc.querySelector("#pult-panel-title").textContent, "Общие настройки");
  const floatingBody = doc.querySelector("#pult-panel-body");
  assert.ok(floatingBody, "нет тела плавающей панели #pult-panel-body");
  assert.strictEqual(panel.parentNode, floatingBody,
    "общая панель не смонтирована в плавающую панель «Пульта»");
  assert.strictEqual(panel.hidden, false, "общая панель скрыта в плавающей панели");
  assert.ok(floatingBody.querySelector("#setting-layout"),
    "в плавающей панели нет выбора компоновки #setting-layout");
  assert.strictEqual(floatingBody.querySelector("#settings-panel-layout"), null,
    "в плавающую панель попала #settings-panel-layout");
  assert.strictEqual(MR.pult.panels.isOpen("settings"), true,
    "плавающая панель не должна закрывать страницу настроек «Пульта» (B21)");

  MR.modal.close(panelModal);
  assert.strictEqual(MR.modal.isOpen(panelModal), false, "плавающая панель не закрылась");
  assert.strictEqual(panel.parentNode, home,
    "после закрытия общая панель не вернулась в #modal-settings");
  assert.strictEqual(MR.domHost.isMounted("settings-general"), false,
    "после закрытия settings-general осталась смонтированной");
  if (MR.pult.panels.isOpen()) MR.pult.panels.close();
  assert.strictEqual(MR.pult.panels.isOpen(), false, "слой настроек «Пульта» не закрыт");
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

Promise.all(pending).then(function () {
  if (failures.length) {
    out("\nПровалено: " + failures.length);
    failures.forEach(function (failure) {
      out("  ✗ " + failure.name + " — " + brief(failure.error));
    });
    process.exitCode = 1;
    return;
  }
  out("\nOK: " + passed + " тестов");
}).catch(function (error) {
  out("\nRUNNER FAILED: " + ((error && (error.stack || error.message)) || error));
  process.exitCode = 1;
});
