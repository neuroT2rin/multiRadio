/**
 * tests/layout-baseline.test.js — поведенческий baseline переключения
 * компоновок интерфейса (T02) на настоящем коде приложения.
 *
 * Запуск: node tests/layout-baseline.test.js
 *
 * Никаких jsdom/playwright: окружение браузера строит tests/_harness.js,
 * а тесты исполняют реальные модули js/ (в порядке index.html):
 *   core/utils, config/*, core/storage, core/state, core/dom,
 *   ui/toast, ui/modal, ui/commands, ui/views, ui/station-form,
 *   ui/pult/{icons,library,table,player,settings,menus,group-edit,index}.
 *
 * Проверяется фактическое поведение (а не текст исходников):
 *  0. сам harness: дерево, селекторы (#id, .class, [attr], tag, >), фрагменты,
 *     события, управляемые таймеры (на них стоят кейсы ниже);
 *  1. дефолт — console при пустом хранилище;
 *  2. явные cards переживают reload (сериализация/гидратация);
 *  3. setLayout("console") ставит data-layout="console", isActive() истинно;
 *  4. setLayout("cards") ставит data-layout="cards", isActive() ложно,
 *     выбранная категория проецируется обратно в «Карточки»;
 *  5. view:favorites в console открывает категорию, не меняя вкладку;
 *  6. query/workingOnly очищаются при активации console;
 *  7. добавление станции из формы: станция добавляется, таблица обновляется;
 *  7b. активная категория «Пульта» при этом сохраняется (§6.3, исправлено
 *     в T04: навигация — единый state.nav, тест строгий);
 *  8. модули грузятся в правильном порядке: pult/index.js последним,
 *     после появления всех MR.pult.*, и поднимает рабочее представление.
 *  9. MR.layouts (T03): два адаптера и list(), apply() активирует console,
 *     повторный apply() ничего не дёргает, неизвестный ui.layout →
 *     config.layouts[0], переключение cards↔console с data-layout,
 *     capabilities() активного адаптера и route() в консоль.
 * 10. порядок §12.4 (T05/T03): владелец набора видимых строк назначается до
 *     activate(), поэтому запись таблицы/списка принимается, а не отклоняется.
 */
"use strict";

const path = require("path");
const fs = require("fs");
const assert = require("assert");
const harness = require("./_harness.js");

const ROOT = path.resolve(__dirname, "..");

/* --------------------------------------------------------------------------
   Разметка: реальный <body> index.html — та же структура id/классов, что
   видит приложение. Модули исполняются против неё.
   -------------------------------------------------------------------------- */
const INDEX_HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const BODY_HTML = INDEX_HTML.slice(
  INDEX_HTML.indexOf("<body"),
  INDEX_HTML.lastIndexOf("</body>") + "</body>".length
);
const BODY_OPEN = BODY_HTML.indexOf(">") + 1;
const BODY_MARKUP = BODY_HTML.slice(BODY_OPEN, BODY_HTML.lastIndexOf("</body>"));

/** Модули в порядке подключения (index.html), кроме main.js (boot приложения). */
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
  "js/ui/views.js",
  "js/ui/station-form.js",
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
  "js/ui/pult/player-fullscreen.js",
  "js/ui/pult/index.js",
];

const PULT_MODULES = MODULES.filter(function (file) { return file.indexOf("js/ui/pult/") === 0; });
const PULT_INDEX = "js/ui/pult/index.js";

/* --------------------------------------------------------------------------
   Мини-раннер: печатает «✓/✗/⊘», в конце — итог; exit code только при падении.
   -------------------------------------------------------------------------- */
function out(line) {
  process.stdout.write(line + "\n");
}

/** Первая строка сообщения — без многострочного diff от assert. */
function brief(error) {
  const message = error && (error.message || String(error)) || "ошибка";
  return String(message).split(/\r?\n/)[0];
}

let passed = 0;
const failures = [];
const knownDefects = [];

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

/**
 * Известный дефект §6.3 (двойная истина навигации): тест ожидает падения.
 * Пока дефект воспроизводится — прогон зелёный; если дефект исчез, тест
 * падает и требует снять пометку.
 */
function testFailing(name, fn) {
  try {
    fn();
    failures.push({ name: name, error: new Error("известный дефект §6.3 больше не воспроизводится — снимите пометку test.failing") });
    out("  ✗ " + name + " — дефект не воспроизвёлся, пометка устарела");
  } catch (error) {
    knownDefects.push({ name: name, error: error });
    out("  ⊘ " + name + " — известный дефект §6.3: " + brief(error));
  }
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
  MR.pult.init();
  MR.layouts.init();
  MR.stationForm.init();
  return { env: env, MR: MR, doc: env.document, storage: env.storage };
}

function rowCount(doc) {
  return doc.querySelectorAll("#pult-stations .pult-row").length;
}

/* --------------------------------------------------------------------------
   0. Проверка самого harness (примитивы, на которых стоят кейсы 1–8)
   -------------------------------------------------------------------------- */

test("0. harness: дерево, селекторы (#id, .class, [attr], tag, >), фрагменты, таймеры", function () {
  const env = harness.installGlobals();
  const doc = env.document;

  const outer = harness.createNode("section", { id: "outer", class: "card wide" });
  const inner = harness.createNode("button", {
    class: "btn",
    attrs: { type: "button", "data-kind": "primary" },
    dataset: { command: "view:stations" },
  });
  const other = harness.createNode("button", { disabled: true, class: "btn" });
  outer.appendChild(inner);
  outer.appendChild(other);
  doc.body.appendChild(outer);

  assert.strictEqual(harness.createStorage().getItem("missing"), null, "createStorage не пуст");
  assert.strictEqual(doc.getElementById("outer"), outer, "getElementById не нашёл узел");
  assert.deepStrictEqual(doc.querySelectorAll("#outer .btn"), [inner, other], "селектор #id .class");
  assert.deepStrictEqual(doc.querySelectorAll('[data-kind="primary"]'), [inner], "селектор [attr=value]");
  assert.deepStrictEqual(doc.querySelectorAll("button:not([disabled])"), [inner], "селектор :not([attr])");
  assert.deepStrictEqual(outer.querySelectorAll("> button"), [inner, other], "комбинатор >");
  assert.strictEqual(inner.dataset.command, "view:stations", "dataset ↔ data-атрибуты");
  assert.strictEqual(inner.closest("section"), outer, "closest не поднялся к родителю");

  const fragment = doc.createDocumentFragment();
  fragment.appendChild(harness.createNode("span", { text: "внутри" }));
  doc.body.appendChild(fragment);
  assert.strictEqual(doc.querySelector("#outer + span").textContent, "внутри", "фрагмент не вставлен в документ");

  const seen = [];
  const comment = doc.createComment("служебный");
  doc.body.appendChild(comment);
  assert.strictEqual(doc.body.lastChild.nodeType, 8, "createComment не создал узел-комментарий");
  inner.addEventListener("click", function (event) {
    seen.push(event.type);
    event.preventDefault();
  });
  const dispatched = inner.dispatchEvent({ type: "click" });
  assert.deepStrictEqual(seen, ["click"], "addEventListener/dispatchEvent не доставили событие");
  assert.strictEqual(dispatched, false, "preventDefault не отменил событие по умолчанию");

  let fired = 0;
  global.setTimeout(function () { fired += 1; }, 300);
  harness.flushTimers(100);
  assert.strictEqual(fired, 0, "flushTimers выполнил не созревший таймер");
  harness.flushTimers(250);
  assert.strictEqual(fired, 1, "flushTimers не выполнил созревший таймер");
  assert.ok(harness.flushTimers(0) === 0, "очередь таймеров не опустела");
});

/* --------------------------------------------------------------------------
   1. Дефолт — console при пустом хранилище
   -------------------------------------------------------------------------- */

test("1. пустое хранилище → layout console, представление активно, data-layout=console", function () {
  const app = boot(harness.createStorage());
  assert.strictEqual(app.MR.config.layouts[0], "console", "config.layouts[0] не console");
  assert.strictEqual(app.MR.store.state.ui.layout, "console", "store не открыл console по умолчанию");
  assert.strictEqual(app.doc.documentElement.dataset.layout, "console", "data-layout не console");
  assert.strictEqual(app.MR.layouts.isActive("console"), true, "MR.layouts.isActive(console) должно быть истинно");
  assert.ok(rowCount(app.doc) > 0, "таблица «Пульта» не отрисована");
  assert.strictEqual(app.doc.querySelector("#modal-station").hidden, true, "форма станции не должна быть открыта");
});

/* --------------------------------------------------------------------------
   2. Явные cards переживают reload
   -------------------------------------------------------------------------- */

test("2. cards сохраняются в снимке и восстанавливаются после reload", function () {
  const storage = harness.createStorage();
  const first = boot(storage);
  assert.strictEqual(first.MR.store.setLayout("cards"), "cards", "setLayout('cards') не применился");

  harness.flushTimers(400); // debounce store.save()
  const raw = storage.getItem(first.MR.config.storageKey);
  assert.ok(raw, "снимок не лёг в localStorage");
  assert.strictEqual(JSON.parse(raw).ui.layout, "cards", "в снимке не ui.layout='cards'");

  const second = boot(storage);
  assert.strictEqual(second.MR.store.state.ui.layout, "cards", "reload не восстановил cards");
  assert.strictEqual(second.MR.layouts.isActive("console"), false, "после reload с cards «Пульт» активен");
  assert.notStrictEqual(second.doc.documentElement.dataset.layout, "console",
    "после reload с cards на <html> остался data-layout=console");
});

/* --------------------------------------------------------------------------
   3. setLayout("console") — data-layout и isActive()
   -------------------------------------------------------------------------- */

test("3. setLayout('console') ставит data-layout='console' и isActive() истинно", function () {
  const app = boot(harness.createStorage());
  app.MR.store.setLayout("cards");
  assert.strictEqual(app.MR.layouts.isActive("console"), false, "предусловие: cards не деактивировал «Пульт»");

  const applied = app.MR.store.setLayout("console");
  assert.strictEqual(applied, "console", "setLayout('console') вернул не console");
  assert.strictEqual(app.doc.documentElement.dataset.layout, "console", "data-layout не console");
  assert.strictEqual(app.MR.layouts.isActive("console"), true, "isActive() ложно после активации console");
  assert.ok(rowCount(app.doc) > 0, "таблица не отрисована после активации");
  assert.strictEqual(app.doc.querySelector("#pult-heading").textContent, "Все станции",
    "заголовок «Пульта» не отражает категорию «Все станции»");
});

/* --------------------------------------------------------------------------
   4. setLayout("cards") — data-layout и isActive()
   -------------------------------------------------------------------------- */

test("4. setLayout('cards') ставит data-layout='cards', isActive() ложно, категория → вкладки", function () {
  const app = boot(harness.createStorage());
  app.MR.commands.run("view:favorites");
  assert.strictEqual(app.MR.store.state.filters.favoritesOnly, true, "предусловие: категория «Избранные» не выбрана");

  const applied = app.MR.store.setLayout("cards");
  assert.strictEqual(applied, "cards", "setLayout('cards') вернул не cards");
  assert.strictEqual(app.doc.documentElement.dataset.layout, "cards", "data-layout не cards");
  assert.strictEqual(app.MR.layouts.isActive("console"), false, "isActive() истинно после ухода в cards");
  assert.strictEqual(app.MR.pult.panels.isOpen(), false, "в cards не должно быть открытой панели «Пульта»");
  // Обратная проекция категории: «Избранные» становятся вкладкой «Карточек».
  assert.strictEqual(app.MR.store.state.view, "favorites", "категория не спроецирована во view=favorites");
  assert.strictEqual(app.doc.querySelector("#tab-favorites").getAttribute("aria-selected"), "true",
    "вкладка «Избранные» не выбрана после ухода в cards");
  assert.strictEqual(app.doc.querySelector("#pult-root").hidden, false,
    "разметка «Пульта» не должна прятаться через hidden (её прячет CSS по data-layout)");
});

/* --------------------------------------------------------------------------
   5. view:favorites в console — категория без смены вкладки
   -------------------------------------------------------------------------- */

test("5. view:favorites в console открывает категорию, не меняя вкладку", function () {
  const app = boot(harness.createStorage());
  assert.strictEqual(app.MR.store.state.view, "stations", "предусловие: стартовая вкладка не stations");

  const ok = app.MR.commands.run("view:favorites");
  assert.strictEqual(ok, true, "команда view:favorites не выполнена");

  assert.strictEqual(app.MR.layouts.isActive("console"), true, "«Пульт» перестал быть активным");
  assert.strictEqual(app.MR.store.state.view, "stations", "команда переключила скрытую вкладку «Карточек»");
  assert.strictEqual(app.MR.store.state.filters.favoritesOnly, true, "фильтр favoritesOnly не выставлен");
  assert.strictEqual(app.doc.querySelector('[data-pult-category="favorites"]').getAttribute("aria-current"), "page",
    "категория «Избранные» не подсвечена в библиотеке");
  assert.strictEqual(app.doc.querySelector("#pult-heading").textContent, "Избранные",
    "заголовок «Пульта» не «Избранные»");
  assert.strictEqual(app.doc.querySelector("#tab-stations").getAttribute("aria-selected"), "true",
    "вкладка «Станции» в «Карточках» оказалась снята");
  assert.strictEqual(app.doc.querySelector("#tab-favorites").getAttribute("aria-selected"), "false",
    "вкладка «Избранные» в «Карточках» оказалась выбрана");
});

/* --------------------------------------------------------------------------
   6. query/workingOnly очищаются при активации console
   -------------------------------------------------------------------------- */

test("6. query/workingOnly очищаются при активации console", function () {
  const app = boot(harness.createStorage());
  app.MR.store.setLayout("cards");
  app.MR.store.setFilters({ query: "radio", workingOnly: true });
  assert.strictEqual(app.MR.store.state.filters.query, "radio", "предусловие: query не выставлен");
  assert.strictEqual(app.MR.store.state.filters.workingOnly, true, "предусловие: workingOnly не выставлен");

  app.MR.store.setLayout("console");
  assert.strictEqual(app.MR.store.state.filters.query, "", "query не очищен при активации console");
  assert.strictEqual(app.MR.store.state.filters.workingOnly, false, "workingOnly не очищен при активации console");
  assert.strictEqual(app.doc.querySelector("#pult-search").value, "", "поле поиска «Пульта» не очищено");
  assert.strictEqual(app.doc.querySelector("#pult-working").getAttribute("aria-pressed"), "false",
    "кнопка «Только рабочие» осталась нажатой");
  assert.strictEqual(app.doc.querySelector("#pult-heading").textContent, "Все станции",
    "категория не сброшена к «Все станции»");
});

/* --------------------------------------------------------------------------
   7. Добавление станции из формы
   -------------------------------------------------------------------------- */

test("7. добавление станции из формы добавляет станцию и обновляет таблицу", function () {
  const app = boot(harness.createStorage());
  const before = app.MR.store.state.stations.length;
  app.MR.commands.run("view:favorites");
  assert.ok(app.MR.stationForm && typeof app.MR.stationForm.open === "function", "station-form не подключён");

  app.MR.commands.run("station:add");
  const modal = app.doc.querySelector("#modal-station");
  assert.strictEqual(app.MR.modal.isOpen(modal), true, "форма добавления не открылась");

  app.doc.querySelector("#st-name").value = "Baseline FM";
  app.doc.querySelector("#st-genre").value = "Test";
  app.doc.querySelector('#st-sources [data-field="url"]').value = "https://example.com/baseline.mp3";
  const form = app.doc.querySelector("#station-form");
  form.dispatchEvent({ type: "submit", target: form, preventDefault: function () {} });
  harness.flushTimers(100); // rAF подсветки новой станции

  const stations = app.MR.store.state.stations;
  assert.strictEqual(stations.length, before + 1, "станция не добавилась в стор");
  const added = stations[stations.length - 1];
  assert.strictEqual(added.name, "Baseline FM", "добавлена не та станция");
  assert.strictEqual(app.MR.store.findStation(added.id) !== null, true, "станция не найдена в сторе");
  assert.ok(app.doc.querySelectorAll("#pult-stations .pult-row").length >= 1,
    "таблица «Пульта» не отрисована после добавления");
});

/**
 * Дефект §6.3 (двойная истина навигации) ровно по сценарию плана:
 * пользователь открыл в «Пультах» группу X, затем добавил станцию из формы;
 * station-form сбрасывал filters (groupId → null, favoritesOnly → false), а
 * локальное состояние «Пульта» оставалось прежним: заголовок и подсветка
 * библиотеки говорили «группа X», таблица показывала все станции.
 *
 * Было известно до T04 (test.failing). T04 свёл навигацию к одному
 * источнику (state.nav), поэтому станция добавляется без потери категории —
 * тест стал строгим: он падает, если дефект вернётся.
 */
test("7b. добавление станции из формы не ломает активную категорию (§6.3, исправлено в T04)", function () {
  const app = boot(harness.createStorage());
  const firstStationId = app.MR.store.state.stations[0].id;
  const created = app.MR.store.addGroup({ name: "Baseline Группа", stationIds: [firstStationId] });
  assert.strictEqual(created.ok, true, "предусловие: группа не создана");
  const groupId = created.group.id;

  // Открываем группу так же, как пользователь — кликом в библиотеке.
  const groupButton = app.doc.querySelector('[data-pult-group="' + groupId + '"]');
  assert.ok(groupButton, "кнопка группы не отрисована в библиотеке");
  groupButton.dispatchEvent({ type: "click", target: groupButton, preventDefault: function () {} });
  assert.strictEqual(app.MR.store.state.filters.groupId, groupId, "предусловие: группа не открыта");
  assert.strictEqual(app.doc.querySelector("#pult-heading").textContent, "Baseline Группа",
    "предусловие: заголовок не отражает открытую группу");
  const groupRows = rowCount(app.doc);

  app.MR.commands.run("station:add");
  app.doc.querySelector("#st-name").value = "Baseline Defect FM";
  app.doc.querySelector("#st-genre").value = "Test";
  app.doc.querySelector('#st-sources [data-field="url"]').value = "https://example.com/defect.mp3";
  const form = app.doc.querySelector("#station-form");
  form.dispatchEvent({ type: "submit", target: form, preventDefault: function () {} });
  harness.flushTimers(100);

  const heading = app.doc.querySelector("#pult-heading").textContent;
  const libraryActive = app.doc.querySelectorAll("#pult-groups .pult-group.is-active").length;
  const visible = app.MR.store.getVisibleStations().length;
  const total = app.MR.store.state.stations.length;
  const detail = "заголовок «" + heading + "», подсвеченных групп в библиотеке " + libraryActive +
    ", favoritesOnly=" + app.MR.store.state.filters.favoritesOnly +
    ", groupId=" + app.MR.store.state.filters.groupId +
    ", видимых строк " + visible + " из " + total + " (до добавления было " + groupRows + ")";

  assert.strictEqual(app.MR.store.state.filters.groupId, groupId,
    "форма сбросила filters.groupId — заголовок и библиотека показывают группу, а таблица все станции: " + detail);
  assert.strictEqual(visible, groupRows,
    "таблица показывает не только станции группы: " + detail);
});

/* --------------------------------------------------------------------------
   8. Загрузка модулей в правильном порядке
   -------------------------------------------------------------------------- */

test("8. модули «Пульта» грузятся в порядке index.html, index.js — последним", function () {
  const env = harness.installGlobals({ html: BODY_MARKUP, localStorage: harness.createStorage() });
  delete global.MR;

  // Ядро и общие UI: без них контроллер «Пульта» не поднимется.
  harness.loadModules(MODULES.slice(0, MODULES.indexOf("js/ui/pult/icons.js")), { fresh: true });
  let MR = global.MR;
  assert.ok(MR.store && MR.dom && MR.commands && MR.views, "ядро/общие UI-модули не загрузились");
  assert.strictEqual(MR.pult, undefined, "MR.pult появился до pult/index.js");
  MR.store.init();
  MR.toast.init();
  MR.modal.init();
  MR.commands.init();
  MR.views.init();

  // Подсистемы «Пульта» — до контроллера (каждый файл — свежим require,
  // чтобы проверялся именно порядок загрузки, а не кэш прошлых boot()).
  PULT_MODULES.filter(function (file) { return file !== PULT_INDEX; }).forEach(function (file) {
    harness.loadModules([file], { fresh: true });
    MR = global.MR;
  });
  assert.ok(MR.pultIcons && MR.pultIcons.apply, "нет MR.pultIcons (icons.js)");
  assert.ok(MR.pult.library && MR.pult.library.render, "нет MR.pult.library");
  assert.ok(MR.pult.table && MR.pult.table.render, "нет MR.pult.table");
  assert.ok(MR.pult.player && MR.pult.player.render, "нет MR.pult.player");
  assert.ok(MR.pult.settings && MR.pult.settings.buildDom, "нет MR.pult.settings");
  assert.ok(MR.pult.menus && MR.pult.menus.openTop, "нет MR.pult.menus");
  assert.ok(MR.pult.groupEdit && MR.pult.groupEdit.open, "нет MR.pult.groupEdit");
  assert.strictEqual(typeof MR.pult.init, "undefined", "MR.pult.init появился до pult/index.js");

  // Контроллер представления — последним.
  harness.loadModules([PULT_INDEX], { fresh: true });
  MR = global.MR;
  assert.ok(MR.pult && typeof MR.pult.init === "function", "pult/index.js не создал MR.pult.init");
  assert.ok(MR.pult.panels && typeof MR.pult.panels.open === "function", "pult/index.js не связал Pult.panels");
  assert.strictEqual(MR.layouts.isActive("console"), false, "до init() представление не должно быть активным");

  MR.pult.init();
  MR.layouts.init();
  assert.strictEqual(MR.layouts.isActive("console"), true, "MR.pult.init() не активировал console");
  assert.strictEqual(env.document.documentElement.dataset.layout, "console", "data-layout не console после init()");
  assert.ok(MR.pult.openView && typeof MR.pult.openView === "function", "нет MR.pult.openView");
});

/* --------------------------------------------------------------------------
   9. MR.layouts (T03): реестр и адаптеры
   -------------------------------------------------------------------------- */

/** Счётчики вызовов на уже зарегистрированном адаптере (объект живёт в Map). */
function spy(adapter) {
  const calls = { activate: 0, deactivate: 0 };
  const activate = adapter.activate;
  const deactivate = adapter.deactivate;
  adapter.activate = function () {
    calls.activate += 1;
    return activate.apply(adapter, arguments);
  };
  adapter.deactivate = function () {
    calls.deactivate += 1;
    return deactivate.apply(adapter, arguments);
  };
  return calls;
}

test("9a. менеджер регистрирует два адаптера, list() — порядок config.layouts", function () {
  const app = boot(harness.createStorage());
  const layouts = app.MR.layouts;
  assert.ok(layouts && typeof layouts.register === "function", "MR.layouts не создан");
  assert.deepStrictEqual(layouts.list(), ["console", "cards"], "list() не [console, cards]");
  assert.strictEqual(layouts.get("console").id, "console", "нет адаптера console");
  assert.strictEqual(layouts.get("cards").id, "cards", "нет адаптера cards");
  assert.strictEqual(layouts.get("nope"), null, "get() неизвестного id не null");
  assert.strictEqual(
    layouts.register({ id: "console", init: function () {}, activate: function () {}, deactivate: function () {} }),
    false, "дубль id зарегистрирован"
  );
  assert.strictEqual(
    layouts.register({ id: "", init: function () {}, activate: function () {}, deactivate: function () {} }),
    false, "пустой id зарегистрирован"
  );
  assert.strictEqual(layouts.register({ id: "x", init: function () {} }), false,
    "адаптер без activate/deactivate зарегистрирован");
});

test("9b. apply() активирует console при ui.layout=console", function () {
  const app = boot(harness.createStorage());
  assert.strictEqual(app.MR.store.setLayout("cards"), "cards", "предусловие: не ушли в cards");
  const consoleCalls = spy(app.MR.layouts.get("console"));
  const cardsCalls = spy(app.MR.layouts.get("cards"));

  assert.strictEqual(app.MR.store.setLayout("console"), "console", "setLayout('console') не применился");
  assert.strictEqual(consoleCalls.activate, 1, "console.activate() не вызван ровно один раз");
  assert.strictEqual(cardsCalls.deactivate, 1, "cards.deactivate() не вызван ровно один раз");
  assert.strictEqual(app.MR.layouts.activeId(), "console", "активен не console");
  assert.strictEqual(app.MR.layouts.isActive("console"), true, "«Пульт» не активен после apply()");
});

test("9c. повторный apply() не вызывает activate/deactivate", function () {
  const app = boot(harness.createStorage());
  const consoleCalls = spy(app.MR.layouts.get("console"));
  const cardsCalls = spy(app.MR.layouts.get("cards"));

  app.MR.layouts.apply();
  app.MR.layouts.apply();
  app.MR.store.setLayout("console"); // то же значение — даже события нет
  assert.strictEqual(consoleCalls.activate, 0, "повторный apply() активировал адаптер");
  assert.strictEqual(consoleCalls.deactivate, 0, "повторный apply() деактивировал адаптер");
  assert.strictEqual(cardsCalls.activate, 0, "повторный apply() активировал cards");
  assert.strictEqual(app.MR.layouts.activeId(), "console", "активный адаптер изменился");
});

test("9d. неизвестный ui.layout → config.layouts[0]", function () {
  const app = boot(harness.createStorage());
  app.MR.store.setLayout("cards");
  const consoleCalls = spy(app.MR.layouts.get("console"));

  // Снимок/чужой код мог положить в стор неизвестное значение.
  app.MR.store.state.ui.layout = "bogus";
  app.MR.layouts.apply();
  assert.strictEqual(app.MR.layouts.activeId(), "console",
    "неизвестный ui.layout не откатился к config.layouts[0]");
  assert.strictEqual(app.doc.documentElement.dataset.layout, "console",
    "data-layout не вернулся к console");
  assert.strictEqual(consoleCalls.activate, 1, "console.activate() не вызван при откате");
});

test("9e. apply() переключает cards↔console и ставит data-layout", function () {
  const app = boot(harness.createStorage());
  const layouts = app.MR.layouts;
  assert.strictEqual(layouts.activeId(), "console", "старт не console");
  const cardsCalls = spy(layouts.get("cards"));
  const consoleCalls = spy(layouts.get("console"));

  app.MR.store.setLayout("cards");
  assert.strictEqual(layouts.activeId(), "cards", "не переключились на cards");
  assert.strictEqual(app.doc.documentElement.dataset.layout, "cards", "data-layout не cards");
  assert.strictEqual(app.MR.layouts.isActive("console"), false, "«Пульт» активен в cards");
  assert.strictEqual(cardsCalls.activate, 1, "cards.activate() не вызван");
  assert.strictEqual(consoleCalls.deactivate, 1, "console.deactivate() не вызван");

  app.MR.store.setLayout("console");
  assert.strictEqual(layouts.activeId(), "console", "не вернулись в console");
  assert.strictEqual(app.doc.documentElement.dataset.layout, "console", "data-layout не console");
  assert.strictEqual(cardsCalls.deactivate, 1, "cards.deactivate() не вызван");
  assert.strictEqual(consoleCalls.activate, 1, "console.activate() не вызван при возврате");
});

test("9f. capabilities() активного адаптера и route()", function () {
  const app = boot(harness.createStorage());
  const layouts = app.MR.layouts;

  const consoleCaps = layouts.capabilities();
  assert.strictEqual(consoleCaps.panelHost, true, "console: panelHost не true");
  assert.strictEqual(consoleCaps.streamWave, true, "console: streamWave не true");
  assert.strictEqual(consoleCaps.settingsSurface, "console", "console: settingsSurface не console");
  assert.strictEqual(consoleCaps.backgroundVisualizer, false, "console: backgroundVisualizer не false");

  app.MR.store.setLayout("cards");
  const cardsCaps = layouts.capabilities();
  assert.strictEqual(cardsCaps.panelHost, false, "cards: panelHost не false");
  assert.strictEqual(cardsCaps.backgroundVisualizer, true, "cards: backgroundVisualizer не true");
  assert.strictEqual(cardsCaps.settingsSurface, "cards", "cards: settingsSurface не cards");
  assert.strictEqual(cardsCaps.iconSet, "emoji", "cards: iconSet не emoji");
  assert.strictEqual(layouts.route("openView", "favorites"), true,
    "cards: route(openView) должен обработать раздел");

  app.MR.store.setLayout("console");
  assert.strictEqual(layouts.route("openView", "favorites"), true, "console: route(openView) не выполнен");
  assert.strictEqual(layouts.route("no-such-method"), false, "route() неизвестного метода не false");
});

/* --------------------------------------------------------------------------
   10. Порядок §12.4 (T05/T03): владелец набора видимых строк — до activate()
   -------------------------------------------------------------------------- */

/**
 * Адаптер при activate() сразу рендерит таблицу/список и пишет
 * setObservableStations(map, ownerId). Если менеджер назначает владельца
 * после activate(), запись отклоняется, а затем setObservableOwner очищает
 * набор — видимых строк не остаётся. Тест ловит именно отказ записи.
 */
test("10a. после boot владелец console, и запись набора таблицей принимается", function () {
  const app = boot(harness.createStorage());
  assert.ok(app.MR.health && typeof app.MR.health.getObservableOwner === "function",
    "services/health не подключён в harness (MODULES)");
  assert.strictEqual(app.MR.health.getObservableOwner(), "console",
    "после boot владелец набора не console");

  // table.init() рисует таблицу ещё до layouts.init(), поэтому первую запись
  // набора проверяем на ближайшей перерисовке: уход в cards сбрасывает ключ
  // рендера (table.dispose), и возврат в console снова рендерит таблицу.
  const writes = [];
  const health = app.MR.health;
  const original = health.setObservableStations;
  health.setObservableStations = function (map, ownerId) {
    const accepted = original.call(health, map, ownerId);
    writes.push({ owner: ownerId == null ? null : String(ownerId), accepted: accepted });
    return accepted;
  };

  app.MR.store.setLayout("cards");
  writes.length = 0;
  app.MR.store.setLayout("console");

  assert.strictEqual(health.getObservableOwner(), "console",
    "после возврата в console владелец набора не console");
  const consoleWrites = writes.filter(function (write) { return write.owner === "console"; });
  assert.ok(consoleWrites.length > 0,
    "таблица «Пульта» не сообщила набор строк при активации console");
  assert.ok(consoleWrites.every(function (write) { return write.accepted; }),
    "запись набора отклонена: владелец назначен после activate() (T05/T03, §12.4)");
});

test("10b. после setLayout('cards') владелец набора — cards, при возврате — console", function () {
  const app = boot(harness.createStorage());
  assert.strictEqual(app.MR.health.getObservableOwner(), "console",
    "предусловие: после boot владелец не console");

  app.MR.store.setLayout("cards");
  assert.strictEqual(app.MR.layouts.activeId(), "cards", "не переключились на cards");
  assert.strictEqual(app.MR.health.getObservableOwner(), "cards",
    "после setLayout('cards') владелец набора не cards");

  app.MR.store.setLayout("console");
  assert.strictEqual(app.MR.health.getObservableOwner(), "console",
    "при возврате в console владелец набора не console");
});

/* --------------------------------------------------------------------------
   Итог
   -------------------------------------------------------------------------- */

if (knownDefects.length) {
  out("\nИзвестные дефекты (ожидаемо падают, прогон не валят):");
  knownDefects.forEach(function (item) {
    out("  ⊘ " + item.name + " — " + brief(item.error));
  });
}

if (failures.length) {
  out("\nПадения:");
  failures.forEach(function (item) {
    out("  ✗ " + item.name + " — " + brief(item.error));
  });
}

out("\nИтог: " + passed + "/" + (passed + failures.length) +
  " проверок ok" + (knownDefects.length ? ", известных дефектов: " + knownDefects.length : "") + ".");
process.exitCode = failures.length ? 1 : 0;
