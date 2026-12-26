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
 *  4. смена темы в «Общих» настройках «Пульта» (#setting-theme) обновляет
 *     #theme-toggle aria-pressed;
 *  5. смена компоновки контролом «Карточек» (#setting-layout) обновляет
 *     #setting-layout в «Общих» настройках «Пульта».
 */
"use strict";

const path = require("path");
const fs = require("fs");
const assert = require("assert");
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
  "js/ui/layouts/manager.js",
  "js/ui/layouts/cards.js",
  "js/ui/layouts/console.js",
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
  MR.store.init();
  MR.toast.init();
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

test("4. смена темы в настройках «Пульта» обновляет #theme-toggle aria-pressed", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;

  const built = MR.pult.settings.buildDom("general");
  assert.ok(built && built.root, "настройки «Пульта» не построены");
  const theme = built.root.querySelector("#setting-theme");
  assert.ok(theme, "нет выбора темы #setting-theme в «Общих» настройках «Пульта»");

  theme.value = "light";
  theme.dispatchEvent({ type: "change" });

  assert.strictEqual(MR.store.state.ui.theme, "light", "тема не сменилась на light");
  const toggle = app.doc.querySelector("#theme-toggle");
  assert.ok(toggle, "нет #theme-toggle");
  assert.strictEqual(toggle.getAttribute("aria-pressed"), "true",
    "#theme-toggle не синхронизировался после смены темы в «Пультах»");
});

/* --------------------------------------------------------------------------
   5. Смена компоновки контролом «Карточек» обновляет сегмент «Пульта»
   -------------------------------------------------------------------------- */

test("5. смена компоновки в «Карточках» обновляет #setting-layout в общих настройках «Пульта»", function () {
  const app = boot(harness.createStorage());
  const MR = app.MR;

  MR.store.setLayout("cards");
  assert.strictEqual(MR.layouts.activeId(), "cards", "предусловие: не перешли в «Карточки»");

  const built = MR.pult.settings.buildDom("general");
  assert.ok(built && built.root, "настройки «Пульта» не построены");
  const selectInPult = built.root.querySelector("#setting-layout");
  assert.ok(selectInPult, "нет #setting-layout в «Общих» настройках «Пульта»");
  assert.strictEqual(selectInPult.value, "cards", "#setting-layout в «Пультах» не показывает «Карточки»");

  selectInPult.value = "console";
  selectInPult.dispatchEvent({ type: "change" });

  assert.strictEqual(MR.store.state.ui.layout, "console", "контрол «Карточек» не переключил компоновку");
  assert.strictEqual(MR.layouts.activeId(), "console", "«Пульт» не активировался");
  assert.strictEqual(selectInPult.value, "console",
    "#setting-layout в «Общих» настройках «Пульта» не обновился после смены в «Карточках»");
});

/* --------------------------------------------------------------------------
   6. Редактор группы с несохранёнными изменениями: отказ отменяет переход,
      согласие — повторяет (риск «залипания» из §18 ТЗ)
   -------------------------------------------------------------------------- */

function flushMicrotasks() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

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
   7. Общая панель настроек «Пульта»: монтирование и обязательный возврат
   -------------------------------------------------------------------------- */

test("7. общая панель настроек монтируется во вкладке «Общие» и возвращается", async function () {
  // Тест 6 асинхронный (подтверждение и flushMicrotasks) и работает с тем же
  // глобальным окружением: ждём его завершения, чтобы boot() не подменил DOM.
  await new Promise(function (resolve) { setImmediate(resolve); });
  await new Promise(function (resolve) { setImmediate(resolve); });

  const app = boot(harness.createStorage());
  const MR = app.MR;
  const doc = app.doc;
  const panel = doc.querySelector("#settings-panel-general");
  assert.ok(panel, "нет #settings-panel-general");
  const home = panel.parentNode;
  assert.ok(home, "у общей панели нет домашнего узла");

  MR.pult.openSettings("general");
  assert.strictEqual(MR.pult.panels.isOpen("settings"), true, "слой настроек не открыт");
  assert.strictEqual(MR.domHost.isMounted("settings-general"), true, "общая панель не смонтирована");
  assert.ok(panel.classList.contains("pult-general"), "нет класса pult-general");
  assert.ok(panel.parentNode && panel.parentNode.classList.contains("pult-general-slot"),
    "панель не в слоте .pult-general-slot");

  MR.pult.settings.selectTab("panels");
  assert.strictEqual(MR.domHost.isMounted("settings-general"), false,
    "панель осталась смонтированной после ухода с вкладки");
  assert.strictEqual(panel.parentNode, home, "панель не вернулась домой после ухода с вкладки");

  MR.pult.settings.selectTab("general");
  assert.strictEqual(MR.domHost.isMounted("settings-general"), true, "панель не смонтирована повторно");
  MR.pult.panels.close();
  assert.strictEqual(MR.domHost.isMounted("settings-general"), false, "панель осталась после закрытия слоя");
  assert.strictEqual(panel.parentNode, home, "панель не вернулась после закрытия слоя");

  // Переключение компоновки из смонтированной панели: «Пульт» закрывается,
  // панель возвращается в модалку, а не остаётся в чужом хосте.
  MR.pult.openSettings("general");
  const layout = doc.querySelector("#setting-layout");
  assert.ok(layout && panel.contains(layout), "нет #setting-layout внутри смонтированной общей панели");
  layout.value = "cards";
  layout.dispatchEvent({ type: "change" });
  assert.strictEqual(MR.store.state.ui.layout, "cards", "компоновка не переключилась из общей панели");
  assert.strictEqual(MR.pult.panels.isOpen("settings"), false, "слой настроек остался после смены компоновки");
  assert.strictEqual(MR.domHost.isMounted("settings-general"), false, "панель осталась в хосте после смены компоновки");
  assert.strictEqual(panel.parentNode, home, "панель не вернулась после смены компоновки");

  // Окно «Карточек» снова показывает общие контролы на вкладке «Общие».
  MR.settingsUI.open();
  const generalTab = doc.querySelector("#settings-scope-general-tab");
  assert.strictEqual(generalTab.getAttribute("aria-selected"), "true", "модалка открылась не на «Общих»");
  assert.strictEqual(panel.hidden, false, "общая панель скрыта в модалке «Карточек»");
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
