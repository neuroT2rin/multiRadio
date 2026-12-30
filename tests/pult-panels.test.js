/**
 * tests/pult-panels.test.js — T11: PultPanels и PultSidebar без браузера.
 *
 * Проверяется поведение настоящих модулей js/ui/pult/{panels,sidebar,index}.js
 * на фейковом DOM из tests/_harness.js:
 *  1. открытие/закрытие слоя; 2. идемпотентность; 3. смена слоя;
 *  4. возврат фокуса (включая смену слоя); 5. isOpen(id); 6. highlight;
 *  7. dispose очищает; 8. openPanelModal закрывает живой слой;
 *  9. sidebar.toggle; 10. trapTab (первый/последний);
 *  11. sidebar.close снимает inert; 12. Esc-приоритет слоя над сайдбаром.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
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

/** Полный boot приложения во фейковом браузере (как tests/pult-render-zones.js). */
function boot() {
  const env = harness.installGlobals({ html: BODY_MARKUP, localStorage: harness.createStorage() });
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
  return { env: env, MR: MR, doc: env.document, root: env.document.querySelector("#pult-root") };
}

let passed = 0;
const failures = [];
const pending = [];

function test(name, fn) {
  let result;
  try {
    result = fn();
  } catch (error) {
    failures.push({ name: name, error: error });
    console.log("  ✗ " + name + " — " + error.message);
    return;
  }
  if (result && typeof result.then === "function") {
    pending.push(result.then(
      function () { passed += 1; console.log("  ✓ " + name); },
      function (error) {
        failures.push({ name: name, error: error });
        console.log("  ✗ " + name + " — " + error.message);
      }
    ));
    return;
  }
  passed += 1;
  console.log("  ✓ " + name);
}

function focusables(doc) {
  const sidebar = doc.querySelector("#pult-sidebar");
  return Array.prototype.slice.call(
    sidebar.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), ' +
      'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter(function (node) {
    return node.getClientRects && node.getClientRects().length > 0;
  });
}

console.log("\nT11: PultPanels и PultSidebar");

test("T11 panels: открытие/закрытие слоя, mount(body, actions), onClose", function () {
  const app = boot();
  const doc = app.doc;
  const root = app.root;
  const panels = app.MR.pult.panels;
  const calls = { mount: 0, close: 0 };
  let mountBody = null;
  let mountActions = null;

  const opened = panels.open({
    id: "t11-open-close",
    title: "Тест",
    subtitle: "подзаголовок",
    mount: function (body, actions) {
      calls.mount += 1;
      mountBody = body;
      mountActions = actions;
      body.appendChild(doc.createElement("p"));
    },
    onClose: function () { calls.close += 1; },
  });

  assert.strictEqual(opened, true, "open не вернул true");
  assert.strictEqual(panels.isOpen(), true);
  assert.strictEqual(panels.isOpen("t11-open-close"), true);
  const layer = doc.querySelector("#pult-panel-layer");
  assert.ok(layer, "слой #pult-panel-layer не создан");
  assert.strictEqual(layer.hidden, false, "слой должен быть видим");
  assert.ok(root.querySelector("#pult-main").classList.contains("pult-main--layered"),
    "нет .pult-main--layered");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Тест");
  assert.strictEqual(doc.querySelector("#pult-layer-subtitle").textContent, "подзаголовок");
  assert.strictEqual(calls.mount, 1, "mount не вызван ровно один раз");
  assert.ok(mountBody, "mount не получил body");
  assert.ok(mountActions, "mount не получил actions");

  assert.strictEqual(panels.close(true), true, "close(true) не вернул true");
  assert.strictEqual(panels.isOpen(), false);
  assert.strictEqual(panels.isOpen("t11-open-close"), false);
  assert.strictEqual(layer.hidden, true, "слой должен быть скрыт");
  assert.strictEqual(root.querySelector("#pult-main").classList.contains("pult-main--layered"), false);
  assert.strictEqual(calls.close, 1, "onClose не вызван");
  assert.strictEqual(mountBody.children.length, 0, "тело слоя не очищено");
  assert.strictEqual(panels.close(), false, "повторное закрытие должно быть false");
});

test("T11 panels: open идемпотентен по id — mount не повторяется", function () {
  const app = boot();
  const doc = app.doc;
  const panels = app.MR.pult.panels;
  let mounts = 0;
  let closes = 0;

  panels.open({
    id: "t11-same",
    title: "Первая",
    mount: function () { mounts += 1; },
    onClose: function () { closes += 1; },
  });
  panels.open({
    id: "t11-same",
    title: "Вторая",
    mount: function () { mounts += 1; },
    onClose: function () { closes += 1; },
  });

  assert.strictEqual(mounts, 1, "повторный open с тем же id вызвал mount");
  assert.strictEqual(doc.querySelectorAll("#pult-panel-layer").length, 1,
    "создан второй #pult-panel-layer");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Вторая",
    "заголовок слоя не обновился");
  panels.close();
  assert.strictEqual(closes, 1, "onClose вызван не один раз");
});

test("T11 panels: смена слоя закрывает прежний и монтирует новый", function () {
  const app = boot();
  const doc = app.doc;
  const panels = app.MR.pult.panels;
  let closedA = 0;
  let mountedB = 0;

  panels.open({ id: "t11-a", title: "A", mount: function () {}, onClose: function () { closedA += 1; } });
  panels.open({ id: "t11-b", title: "B", mount: function () { mountedB += 1; } });

  assert.strictEqual(closedA, 1, "onClose прежнего слоя не вызван");
  assert.strictEqual(mountedB, 1, "новый слой не смонтирован");
  assert.strictEqual(panels.isOpen("t11-a"), false);
  assert.strictEqual(panels.isOpen("t11-b"), true);
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "B");
  assert.strictEqual(doc.querySelectorAll("#pult-panel-layer").length, 1,
    "смена слоя создала второй контейнер");
});

test("T11 panels: close возвращает исходный фокус, в том числе после смены слоя", function () {
  const app = boot();
  const doc = app.doc;
  const root = app.root;
  const panels = app.MR.pult.panels;
  const trigger = doc.createElement("button");
  trigger.setAttribute("id", "t11-trigger");
  root.appendChild(trigger);
  trigger.focus();
  assert.strictEqual(doc.activeElement, trigger, "предусловие: фокус на trigger");

  let inner = null;
  panels.open({
    id: "t11-focus-a",
    mount: function (body) {
      inner = doc.createElement("button");
      body.appendChild(inner);
    },
  });
  assert.strictEqual(doc.activeElement, doc.querySelector(".pult-layer__back"),
    "фокус не переведён на «Назад»");
  inner.focus();
  panels.open({ id: "t11-focus-b", mount: function () {} });
  assert.strictEqual(panels.isOpen("t11-focus-b"), true);
  panels.close(true);

  assert.strictEqual(doc.activeElement, trigger,
    "фокус до первого открытия не возвращён после смены слоя");

  // close(false) не возвращает фокус (контракт restoreFocus !== false).
  trigger.focus();
  panels.open({
    id: "t11-focus-c",
    mount: function (body) {
      inner = doc.createElement("button");
      body.appendChild(inner);
    },
  });
  inner.focus();
  panels.close(false);
  assert.strictEqual(panels.isOpen(), false);
  assert.notStrictEqual(doc.activeElement, trigger, "close(false) вернул фокус");
});

test("T11 panels: isOpen() и isOpen(id) различают id", function () {
  const app = boot();
  const panels = app.MR.pult.panels;

  assert.strictEqual(panels.isOpen(), false);
  assert.strictEqual(panels.isOpen("t11-id"), false);
  panels.open({ id: "t11-id", mount: function () {} });
  assert.strictEqual(panels.isOpen(), true);
  assert.strictEqual(panels.isOpen("t11-id"), true);
  assert.strictEqual(panels.isOpen("t11-other"), false);
  panels.close();
  assert.strictEqual(panels.isOpen(), false);
  assert.strictEqual(panels.isOpen("t11-id"), false);
});

test("T11 panels: highlight(active) подсвечивает кнопку data-pult-open и снимает aria-current", function () {
  const app = boot();
  const doc = app.doc;
  const panels = app.MR.pult.panels;
  const button = doc.querySelector('#pult-sidebar [data-pult-open="equalizer"]');
  assert.ok(button, "нет кнопки библиотеки data-pult-open=\"equalizer\"");

  panels.open({ id: "equalizer", mount: function () {} });
  assert.strictEqual(button.classList.contains("is-active"), true, "кнопка слоя не подсвечена");
  assert.strictEqual(button.getAttribute("aria-current"), "page", "aria-current не выставлен");

  button.classList.remove("is-active");
  button.removeAttribute("aria-current");
  panels.highlight(true);
  assert.strictEqual(button.classList.contains("is-active"), true, "highlight(true) не вернул .is-active");
  assert.strictEqual(button.getAttribute("aria-current"), "page");

  panels.highlight(false);
  assert.strictEqual(button.classList.contains("is-active"), false, "highlight(false) не снял .is-active");
  assert.strictEqual(button.getAttribute("aria-current"), null, "highlight(false) не снял aria-current");
  panels.close();
});

test("T11 dispose: MR.pult.dispose очищает слой, сайдбар, inert и DOM слоя", function () {
  const app = boot();
  const doc = app.doc;
  const root = app.root;
  const panels = app.MR.pult.panels;
  const sidebar = app.MR.pult.sidebar;
  global.innerWidth = 390;

  sidebar.open();
  panels.open({ id: "t11-dispose", mount: function () {} });
  assert.strictEqual(sidebar.isOpen(), true, "предусловие: сайдбар открыт");
  assert.strictEqual(panels.isOpen(), true, "предусловие: слой открыт");

  app.MR.pult.dispose();

  assert.strictEqual(panels.isOpen(), false, "dispose не закрыл слой");
  assert.strictEqual(sidebar.isOpen(), false, "dispose не закрыл сайдбар");
  assert.strictEqual(root.classList.contains("pult--sidebar-open"), false,
    "dispose оставил .pult--sidebar-open");
  assert.strictEqual(root.querySelector("#pult-main").classList.contains("pult-main--layered"), false,
    "dispose оставил .pult-main--layered");
  assert.strictEqual(doc.querySelector("#pult-panel-layer"), null, "dispose не убрал DOM слоя");
  assert.strictEqual(root.querySelector("#pult-main").inert, false, "dispose оставил фон inert");
});

test("T11 panels: openPanelModal при живом слое закрывает его", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;

  assert.strictEqual(MR.pult.panels.open({ id: "t11-live", title: "Живой", mount: function () {} }), true);
  assert.strictEqual(MR.pult.panels.isOpen("t11-live"), true, "предусловие: слой открыт");

  const equalizer = doc.querySelector('#pult-sidebar [data-pult-open="equalizer"]');
  assert.ok(equalizer, "нет кнопки панели equalizer");
  equalizer.dispatchEvent({ type: "click" });

  assert.strictEqual(MR.pult.panels.isOpen(), false, "openPanelModal не закрыл живой слой");
  assert.strictEqual(MR.pult.panels.isOpen("t11-live"), false);
  const modal = doc.querySelector("#pult-panel-modal");
  assert.strictEqual(modal.hidden, false, "модалка панели equalizer не открылась");
});

/* --------------------------------------------------------------------------
   B21: «Настройки пульта» и «Статистика» — состояния навигации, а не
   одноразовые слои. Плавающие панели открываются поверх и не сбрасывают их.
   -------------------------------------------------------------------------- */

test("B21: настройки — scope settings, подсветка библиотеки, без «Назад»", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  MR.store.setNav({ scope: "favorites" });

  assert.strictEqual(pult.openSettings(), true, "openSettings не открыл настройки");
  assert.strictEqual(MR.store.getNav().scope, "settings",
    "настройки не перевели state.nav.scope в settings");
  assert.strictEqual(pult.panels.isOpen("settings"), true, "слой настроек не открыт");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Настройки пульта");
  assert.strictEqual(doc.querySelector("#pult-heading").textContent, "Настройки");

  const settingsButton = doc.querySelector('#pult-sidebar [data-pult-open="settings"]');
  assert.ok(settingsButton.classList.contains("is-active"),
    "кнопка настроек в библиотеке не подсвечена");
  assert.strictEqual(settingsButton.getAttribute("aria-current"), "page");
  assert.strictEqual(doc.querySelector('#pult-sidebar [data-pult-category="favorites"]')
    .classList.contains("is-active"), false, "категория осталась активной под слоем");

  assert.strictEqual(doc.querySelector("#pult-main").classList.contains("pult-main--layered"), true);
  assert.strictEqual(doc.querySelector(".pult-layer__back").hidden, true,
    "B21: у слоя настроек осталась кнопка «Назад»");

  // Esc возвращает в прежнюю категорию (а не в «Все станции» вслепую).
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(pult.panels.isOpen(), false, "Esc не закрыл слой настроек");
  assert.strictEqual(MR.store.getNav().scope, "favorites",
    "Esc не вернул прежнюю категорию «Избранные»");
  assert.strictEqual(doc.querySelector('#pult-sidebar [data-pult-category="favorites"]')
    .classList.contains("is-active"), true, "категория не подсвечена после закрытия");
  assert.ok(!settingsButton.classList.contains("is-active"), "подсветка настроек не снята");
});

test("B21: эквалайзер/источники/группа поверх настроек не сбрасывают scope", async function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  const modal = doc.querySelector("#pult-panel-modal");
  MR.store.setNav({ scope: "all" });
  pult.openSettings();

  // Эквалайзер: плавающая модалка поверх слоя настроек.
  doc.querySelector('#pult-sidebar [data-pult-open="equalizer"]').dispatchEvent({ type: "click" });
  assert.strictEqual(MR.modal.isOpen(modal), true, "эквалайзер не открылся");
  assert.strictEqual(MR.store.getNav().scope, "settings", "эквалайзер сбросил scope");
  assert.strictEqual(pult.panels.isOpen("settings"), true,
    "эквалайзер закрыл слой настроек");

  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  harness.flushTimers();
  assert.strictEqual(MR.modal.isOpen(modal), false, "Esc не закрыл эквалайзер");
  assert.strictEqual(MR.store.getNav().scope, "settings",
    "после закрытия эквалайзера потерялся scope settings");
  assert.strictEqual(pult.panels.isOpen("settings"), true,
    "после закрытия эквалайзера слой настроек не виден");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Настройки пульта");

  // «Источники и сеть» — та же плавающая панель.
  doc.querySelector("#pult-info").dispatchEvent({ type: "click" });
  assert.strictEqual(MR.modal.isOpen(modal), true, "инфо-панель не открылась");
  assert.strictEqual(pult.panels.isOpen("settings"), true,
    "инфо-панель закрыла слой настроек");
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  harness.flushTimers();
  assert.strictEqual(pult.panels.isOpen("settings"), true,
    "инфо-панель сбросила настройки после закрытия");

  // 3.18.13: редактор группы поверх «страницы» — ТОТ ЖЕ встроенный слой
  // (модального дубля без «Назад» больше нет), а после закрытия страница
  // возвращается на место.
  assert.strictEqual(MR.pult.groupEdit.open(null), true, "редактор группы не открылся");
  assert.strictEqual(pult.panels.isOpen("group-edit"), true,
    "редактор группы открылся не в контентном слое");
  assert.strictEqual(MR.modal.isOpen(modal), false,
    "редактор группы не должен открываться плавающей модалкой");
  assert.ok(doc.querySelector("#pult-panel-layer .pult-layer__back"),
    "у встроенного редактора должна быть кнопка «Назад»");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Новая группа");
  doc.querySelector("#pult-layer-body #pult-ge-cancel").dispatchEvent({ type: "click" });
  await Promise.resolve();
  await Promise.resolve();
  harness.flushTimers();
  assert.strictEqual(pult.panels.isOpen("group-edit"), false, "редактор группы не закрылся");
  assert.strictEqual(MR.store.getNav().scope, "settings", "редактор группы сбросил scope");
  assert.strictEqual(pult.panels.isOpen("settings"), true,
    "после редактора группы настройки не вернулись");
});

test("B21: статистика — scope stats, подсветка, плавающая панель не сбрасывает", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  const modal = doc.querySelector("#pult-panel-modal");
  const calls = { mount: 0, unmount: 0, refresh: 0 };
  MR.statsUI = {
    mountPanel: function (body) {
      calls.mount += 1;
      const node = doc.createElement("section");
      node.setAttribute("id", "stats-test-panel");
      body.appendChild(node);
      return true;
    },
    unmountPanel: function () { calls.unmount += 1; },
    refreshPanel: function () { calls.refresh += 1; },
  };
  MR.store.setNav({ scope: "recent" });

  assert.strictEqual(pult.openView("stats"), true, "openView(stats) не открыл статистику");
  assert.strictEqual(MR.store.getNav().scope, "stats", "статистика не стала scope stats");
  assert.strictEqual(pult.panels.isOpen("stats"), true, "слой статистики не открыт");
  assert.strictEqual(calls.mount, 1, "контент статистики не смонтирован");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Статистика");
  assert.strictEqual(doc.querySelector("#pult-heading").textContent, "Статистика");
  const statsButton = doc.querySelector('#pult-sidebar [data-pult-open="stats"]');
  assert.ok(statsButton.classList.contains("is-active"), "кнопка статистики не подсвечена");
  assert.strictEqual(statsButton.getAttribute("aria-current"), "page");
  assert.strictEqual(doc.querySelector(".pult-layer__back").hidden, true,
    "B21: у слоя статистики осталась кнопка «Назад»");

  // Плавающая панель поверх страницы статистики не сбрасывает её scope.
  // (Раньше здесь открывались «Записи»; с B21 они сами стали страницей.)
  doc.querySelector('#pult-sidebar [data-pult-open="equalizer"]').dispatchEvent({ type: "click" });
  assert.strictEqual(MR.modal.isOpen(modal), true, "эквалайзер не открылся");
  assert.strictEqual(pult.panels.isOpen("stats"), true, "эквалайзер закрыл слой статистики");
  assert.strictEqual(MR.store.getNav().scope, "stats", "эквалайзер сбросил scope stats");
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  harness.flushTimers();
  assert.strictEqual(MR.modal.isOpen(modal), false, "Esc не закрыл эквалайзер");
  assert.strictEqual(MR.store.getNav().scope, "stats",
    "после закрытия эквалайзера потерялся scope stats");
  assert.strictEqual(pult.panels.isOpen("stats"), true,
    "после закрытия эквалайзера статистика не видна");

  // Esc на самой статистике возвращает прежнюю категорию «Недавние».
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(pult.panels.isOpen(), false, "Esc не закрыл статистику");
  assert.strictEqual(MR.store.getNav().scope, "recent", "Esc не вернул «Недавние»");
  assert.strictEqual(calls.unmount, 1, "контент статистики не возвращён на место");
});

/* --------------------------------------------------------------------------
   B21: «Записи» — страница основной панели (scope "recordings") с кнопкой
   «Назад», а не плавающая модалка. Контент #panel-recordings переносится
   через MR.domHost и возвращается на место; «Карточки» не меняются.
   -------------------------------------------------------------------------- */

test("B21: «Записи» — scope recordings, слой с «Назад», domHost и память навигации", async function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  const panel = doc.querySelector("#panel-recordings");
  const home = panel.parentNode;
  const modal = doc.querySelector("#pult-panel-modal");
  const calls = { load: 0 };
  MR.recordingsUI = { load: function () { calls.load += 1; } };
  MR.store.setNav({ scope: "favorites" });

  // Пункт библиотеки «Записи» ведёт в состояние навигации, а не в модалку.
  doc.querySelector('#pult-sidebar [data-pult-open="recordings"]').dispatchEvent({ type: "click" });

  assert.strictEqual(MR.store.getNav().scope, "recordings",
    "клик по «Записям» не перевёл state.nav.scope в recordings");
  assert.strictEqual(pult.panels.isOpen("recordings"), true, "слой записей не открыт");
  assert.strictEqual(MR.modal.isOpen(modal), false,
    "«Записи» открылись плавающей модалкой вместо слоя");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Записи эфира");
  assert.strictEqual(doc.querySelector("#pult-heading").textContent, "Записи");
  const button = doc.querySelector('#pult-sidebar [data-pult-open="recordings"]');
  assert.ok(button.classList.contains("is-active"), "пункт библиотеки «Записи» не подсвечен");
  assert.strictEqual(button.getAttribute("aria-current"), "page");
  assert.strictEqual(doc.querySelector("#pult-main").classList.contains("pult-main--layered"), true);
  const back = doc.querySelector("#pult-panel-layer .pult-layer__back");
  assert.strictEqual(back.hidden, false,
    "B21: у страницы записей должна быть кнопка «Назад» (в отличие от stats/settings)");
  const body = doc.querySelector("#pult-layer-body");
  assert.strictEqual(panel.parentNode, body, "#panel-recordings не перенесён в слой");
  assert.strictEqual(doc.querySelectorAll("#panel-recordings").length, 1,
    "перенос продублировал #panel-recordings");
  assert.strictEqual(MR.domHost.isMounted("panel-recordings"), true,
    "узел не смонтирован через domHost");
  assert.ok(panel.classList.contains("pult-embedded-panel"),
    "нет класса pult-embedded-panel при переносе в слой");
  assert.ok(panel.classList.contains("pult-recordings-panel"),
    "нет класса pult-recordings-panel — CSS страницы записей не применится");
  // 3.20.23: растяжение панели по высоте работает только на wide-теле слоя
  // (min-height: 100% в components.css); без него панель остаётся по контенту.
  assert.ok(body.classList.contains("pult-layer__body--wide"),
    "тело слоя записей не wide — панель не растянется на всю высоту");
  assert.ok(doc.querySelector("#pult-panel-layer").classList.contains("pult-panel-layer--wide"),
    "слой записей не wide — не снимается ограничение ширины");
  assert.ok(calls.load >= 1, "архив не перечитан при открытии страницы");
  assert.strictEqual(MR.store.getNavMemory("console").scope, "recordings",
    "память навигации «Пульта» не обновлена (reload не восстановит страницу)");

  // «Назад» возвращает в прежнюю категорию (микрозадача schedulePageExit).
  back.dispatchEvent({ type: "click" });
  await Promise.resolve();
  await Promise.resolve();
  harness.flushTimers();

  assert.strictEqual(pult.panels.isOpen(), false, "«Назад» не закрыл страницу записей");
  assert.strictEqual(MR.store.getNav().scope, "favorites",
    "«Назад» не вернул прежнюю категорию «Избранные»");
  assert.strictEqual(panel.parentNode, home, "#panel-recordings не вернулся на место");
  assert.strictEqual(MR.domHost.isMounted("panel-recordings"), false, "слот domHost остался");
  assert.strictEqual(panel.hidden, true, "скрытое состояние узла не восстановлено");
  assert.strictEqual(doc.querySelector("#pult-heading").textContent, "Избранные");
  assert.ok(doc.querySelector('#pult-sidebar [data-pult-category="favorites"]')
    .classList.contains("is-active"), "категория не подсвечена после возврата");
  assert.ok(!button.classList.contains("is-active"), "подсветка «Записей» не снята");
  assert.notStrictEqual(MR.store.state.view, "recordings",
    "вкладка «Карточек» осталась на «Записях» после выхода из страницы");
});

test("B21: Esc со страницы записей возвращает группу, поиск и «Только рабочие»", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  MR.recordingsUI = { load: function () {} };
  const created = MR.store.addGroup({ name: "Записи-группа", stationIds: [] });
  assert.ok(created.ok, "предусловие: группа не создана");
  MR.store.setNav({
    scope: "group",
    groupId: created.group.id,
    query: "рок",
    workingOnly: true,
  });

  assert.strictEqual(pult.openView("recordings"), true, "openView(recordings) не открыл страницу");
  assert.strictEqual(MR.store.getNav().scope, "recordings");
  assert.strictEqual(MR.store.getNav().query, "",
    "страница записей не является чистым разделом: поиск не очищен");
  assert.strictEqual(pult.panels.isOpen("recordings"), true);

  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(pult.panels.isOpen(), false, "Esc не закрыл страницу записей");
  const nav = MR.store.getNav();
  assert.strictEqual(nav.scope, "group", "Esc не вернул прежнюю группу");
  assert.strictEqual(nav.groupId, created.group.id, "Esc потерял groupId");
  assert.strictEqual(nav.query, "рок", "Esc потерял поисковый запрос");
  assert.strictEqual(nav.workingOnly, true, "Esc потерял фильтр «Только рабочие»");
  assert.strictEqual(doc.querySelector("#pult-heading").textContent, "Записи-группа");
});

test("B21: плавающие панели поверх страницы записей не сбрасывают её", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  const modal = doc.querySelector("#pult-panel-modal");
  MR.recordingsUI = { load: function () {} };
  MR.store.setNav({ scope: "all" });
  assert.strictEqual(pult.openView("recordings"), true);
  assert.strictEqual(pult.panels.isOpen("recordings"), true, "предусловие: страница открыта");

  // Эквалайзер — плавающая модалка поверх страницы, scope не меняется.
  doc.querySelector('#pult-sidebar [data-pult-open="equalizer"]').dispatchEvent({ type: "click" });
  assert.strictEqual(MR.modal.isOpen(modal), true, "эквалайзер не открылся");
  assert.strictEqual(MR.store.getNav().scope, "recordings", "эквалайзер сбросил scope recordings");
  assert.strictEqual(pult.panels.isOpen("recordings"), true,
    "эквалайзер закрыл страницу записей");
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  harness.flushTimers();
  assert.strictEqual(MR.modal.isOpen(modal), false, "Esc не закрыл эквалайзер");
  assert.strictEqual(pult.panels.isOpen("recordings"), true,
    "после закрытия эквалайзера страница записей не видна");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Записи эфира");

  // «Источники и сеть» — та же плавающая панель, страница остаётся.
  doc.querySelector("#pult-info").dispatchEvent({ type: "click" });
  assert.strictEqual(MR.modal.isOpen(modal), true, "панель «Источники и сеть» не открылась");
  assert.strictEqual(pult.panels.isOpen("recordings"), true,
    "«Источники и сеть» закрыли страницу записей");
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  harness.flushTimers();
  assert.strictEqual(MR.store.getNav().scope, "recordings",
    "после плавающих панелей потерялся scope recordings");
  assert.strictEqual(pult.panels.isOpen("recordings"), true);
});

test("B21: категория и смена компоновки закрывают страницу записей, reload-память жива", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  const panel = doc.querySelector("#panel-recordings");
  const home = panel.parentNode;
  MR.recordingsUI = { load: function () {} };
  MR.store.setNav({ scope: "favorites" });
  assert.strictEqual(pult.openView("recordings"), true);

  // Выбор категории библиотеки закрывает страницу и возвращает узлы.
  doc.querySelector('#pult-sidebar [data-pult-category="all"]').dispatchEvent({ type: "click" });
  assert.strictEqual(pult.panels.isOpen(), false, "категория не закрыла страницу записей");
  assert.strictEqual(MR.store.getNav().scope, "all", "категория не перевела навигацию");
  assert.strictEqual(panel.parentNode, home, "#panel-recordings не вернулся на место");
  assert.strictEqual(doc.querySelector("#pult-heading").textContent, "Все станции");

  // Уход в «Карточки» закрывает слой, память «Пульта» помнит страницу.
  assert.strictEqual(pult.openView("recordings"), true);
  MR.store.setLayout("cards");
  assert.strictEqual(pult.panels.isOpen(), false, "при уходе в «Карточки» слой не закрыт");
  assert.strictEqual(MR.store.getNavMemory("console").scope, "recordings",
    "записи не сохранены в памяти навигации «Пульта»");
  assert.notStrictEqual(MR.store.state.view, "recordings",
    "«Карточки» открылись на вкладке «Записи» после ухода со страницы «Пульта»");

  // Возврат в «Пульт» восстанавливает страницу и её подсветку.
  MR.store.setLayout("console");
  assert.strictEqual(MR.store.getNav().scope, "recordings",
    "переключение компоновки не восстановило scope recordings");
  assert.strictEqual(pult.panels.isOpen("recordings"), true,
    "после возврата в «Пульт» страница записей не открылась");
  assert.ok(doc.querySelector('#pult-sidebar [data-pult-open="recordings"]')
    .classList.contains("is-active"), "подсветка «Записей» не восстановлена");
});

test("B21: сохранённый perfMode «Карточек» не гейтит страницы «Пульта»", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  MR.recordingsUI = { load: function () {} };
  MR.store.setNav({ scope: "all" });
  // Предпочтение включено, но активная компоновка «Пульт» режим не поддерживает.
  MR.store.setPerfMode(true);
  assert.strictEqual(MR.store.isPerfModeActive(), false,
    "в «Пульте» минималистичный режим активен");

  assert.strictEqual(pult.openView("recordings"), true, "openView(recordings) не открыл страницу");
  assert.strictEqual(pult.panels.isOpen(), true,
    "сохранённая настройка «Карточек» заблокировала страницу «Записей»");
  assert.strictEqual(MR.store.getNav().scope, "recordings",
    "страница «Записей» не стала состоянием навигации");
  assert.strictEqual(MR.store.state.ui.perfMode, true,
    "открытие страницы «Пульта» сбросило настройку «Карточек»");
});

test("B21: переключение компоновки сохраняет settings и открывает слой заново", function () {
  const app = boot();
  const MR = app.MR;
  const pult = MR.pult;
  MR.store.setNav({ scope: "favorites" });
  pult.openSettings();
  assert.strictEqual(MR.store.getNav().scope, "settings");

  MR.store.setLayout("cards");
  assert.strictEqual(pult.panels.isOpen(), false, "при уходе в «Карточки» слой не закрыт");
  assert.strictEqual(MR.store.getNavMemory("console").scope, "settings",
    "settings не сохранён в памяти навигации «Пульта»");

  MR.store.setLayout("console");
  assert.strictEqual(MR.store.getNav().scope, "settings",
    "переключение компоновки не восстановило scope settings");
  assert.strictEqual(pult.panels.isOpen("settings"), true,
    "после возврата в «Пульт» слой настроек не открылся");
  assert.ok(app.doc.querySelector('#pult-sidebar [data-pult-open="settings"]')
    .classList.contains("is-active"), "подсветка настроек не восстановлена");
});

test("B21: Esc сначала закрывает мобильную библиотеку, затем страницу", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  global.innerWidth = 390;
  MR.store.setNav({ scope: "all" });
  pult.openSettings();
  pult.sidebar.open();
  harness.flushTimers();
  assert.strictEqual(pult.sidebar.isOpen(), true, "предусловие: drawer открыт");
  assert.strictEqual(pult.panels.isOpen("settings"), true, "предусловие: слой открыт");

  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(pult.sidebar.isOpen(), false,
    "Esc закрыл фоновую страницу вместо мобильной библиотеки");
  assert.strictEqual(MR.store.getNav().scope, "settings", "scope сменился вместе с drawer");
  assert.strictEqual(pult.panels.isOpen("settings"), true, "страница закрылась вместе с drawer");

  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(pult.panels.isOpen(), false, "второй Esc не закрыл страницу");
  assert.strictEqual(MR.store.getNav().scope, "all", "второй Esc не вернул категорию");
});

test("B14: #pult-info открывает плавающую модалку «Источники и сеть»", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const card = doc.querySelector("#info-card");
  const home = card.parentNode;
  const trigger = doc.querySelector("#pult-info");
  assert.ok(card, "в разметке нет #info-card");
  assert.ok(trigger, "в строке состояния нет #pult-info");
  const modal = doc.querySelector("#pult-panel-modal");
  assert.strictEqual(modal.hidden, true, "модалка должна быть скрыта до клика");
  assert.strictEqual(card.parentNode, home, "предусловие: #info-card дома");
  // B14: в «Пульте» cards.js замораживает infoUI; на время панели — активен.
  const infoCalls = [];
  MR.infoUI = { setActive: function (value) { infoCalls.push(value); } };

  trigger.focus();
  trigger.dispatchEvent({ type: "click" });
  harness.flushTimers();

  // Плавающая модалка поверх «Пульта»: тот же путь, что у эквалайзера/записей.
  assert.strictEqual(modal.hidden, false, "модалка #pult-panel-modal не открылась");
  assert.strictEqual(modal.classList.contains("is-open"), true, "модалка без .is-open");
  assert.strictEqual(doc.querySelector("#pult-panel-title").textContent, "Источники и сеть");
  assert.strictEqual(doc.querySelector("#pult-panel-subtitle").textContent,
    "Как приложение выбрало текущий поток");
  const body = doc.querySelector("#pult-panel-body");
  assert.strictEqual(card.parentNode, body, "#info-card не перенесён в тело модалки");
  assert.ok(card.classList.contains("pult-embedded-panel"),
    "нет класса pult-embedded-panel при переносе");
  assert.strictEqual(doc.querySelectorAll("#info-card").length, 1,
    "перенос продублировал #info-card");
  assert.strictEqual(infoCalls[infoCalls.length - 1], true,
    "модуль «Источники и сеть» не разморожен при открытии панели");

  // Таблица/категория под модалкой не подменяются контентным слоем.
  assert.strictEqual(MR.pult.panels.isOpen(), false,
    "info не должен открывать контентный слой поверх таблицы");
  assert.strictEqual(doc.querySelector("#pult-tablewrap").hidden, false,
    "таблица под модалкой не должна скрываться");

  // Повторный клик не пересобирает слой и не дублирует узел.
  trigger.dispatchEvent({ type: "click" });
  harness.flushTimers();
  assert.strictEqual(doc.querySelectorAll("#info-card").length, 1,
    "повторный клик продублировал #info-card");
  assert.strictEqual(card.parentNode, body, "повторный клик пересобрал тело модалки");
  assert.strictEqual(modal.hidden, false);

  // Esc закрывает через MR.modal; узел возвращается домой, фокус — на #pult-info.
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  harness.flushTimers();
  assert.strictEqual(modal.hidden, true, "Esc не закрыл модалку info");
  assert.strictEqual(card.parentNode, home, "#info-card не вернулся на место");
  assert.strictEqual(card.classList.contains("pult-embedded-panel"), false,
    "класс pult-embedded-panel не снят");
  assert.strictEqual(doc.querySelectorAll("#info-card").length, 1,
    "после закрытия #info-card продублирован");
  assert.strictEqual(doc.activeElement, trigger,
    "фокус не вернулся на #pult-info");
  assert.strictEqual(infoCalls[infoCalls.length - 1], false,
    "модуль «Источники и сеть» не возвращён в замороженное состояние");
});

test("B02/№20: создание группы — контентный слой #pult-panel-layer, не модалка", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const modal = doc.querySelector("#pult-panel-modal");
  const main = doc.querySelector("#pult-main");
  const groupsBefore = MR.store.state.groups.length;

  assert.strictEqual(MR.pult.groupEdit.open(null), true, "open(null) не открылся");
  assert.strictEqual(modal.hidden, true, "модалка #pult-panel-modal не должна открываться в слое");
  const layer = doc.querySelector("#pult-panel-layer");
  assert.ok(layer, "контентный слой #pult-panel-layer не создан");
  assert.strictEqual(layer.hidden, false, "слой должен быть видим");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Новая группа");
  assert.strictEqual(MR.pult.panels.isOpen("group-edit"), true, "слой group-edit не открыт");
  assert.strictEqual(main.classList.contains("pult-main--layered"), true,
    "основной экран должен уходить в контентный слой");
  assert.ok(layer.querySelector(".pult-layer__back"), "в шапке слоя должна быть кнопка «Назад»");
  const body = layer.querySelector("#pult-layer-body");
  // 3.18.11: заголовок режима только в шапке слоя — в контенте его нет.
  assert.strictEqual(body.querySelector("#pult-ge-title"), null,
    "в контенте вернулся дублирующий заголовок режима");
  assert.strictEqual(body.querySelector("#pult-ge-save").textContent, "Создать",
    "кнопка сохранения не «Создать»");
  assert.strictEqual(body.querySelector("#pult-ge-delete").hidden, true,
    "у создания не должно быть «Удалить группу»");
  assert.ok(body.querySelector("#pult-ge-list"), "таблица станций не смонтирована в панель");
  // Замечание владельца: счётчик и действия — в верхней части редактора,
  // до поиска и списка станций (видны без прокрутки).
  assert.deepStrictEqual(
    body.querySelectorAll("#pult-ge-meta, #pult-ge-save, #pult-ge-search, #pult-ge-list")
      .map(function (node) { return node.getAttribute("id"); }),
    ["pult-ge-meta", "pult-ge-save", "pult-ge-search", "pult-ge-list"],
    "кнопки/счётчик должны идти до поиска и таблицы станций");
  assert.strictEqual(MR.domHost.isMounted("group-edit"), true, "контейнер не перенесён через domHost");
  assert.strictEqual(MR.store.state.groups.length, groupsBefore, "группа создана до «Создать»");

  // «Отмена» без правок закрывает слой синхронно и чистит тело.
  body.querySelector("#pult-ge-cancel").dispatchEvent({ type: "click" });
  assert.strictEqual(MR.pult.panels.isOpen(), false, "слой не закрыт после «Отмена»");
  assert.strictEqual(layer.hidden, true, "слой остался видимым");
  assert.strictEqual(body.children.length, 0, "тело панели не очищено");
  assert.strictEqual(MR.pult.groupEdit.isOpen(), false, "редактор не закрылся");
  assert.strictEqual(MR.store.state.groups.length, groupsBefore, "группа создана при отмене");

  // Повторное открытие: тот же слой, единственная таблица, успешное создание.
  assert.strictEqual(MR.pult.groupEdit.open(null), true, "повторное открытие не удалось");
  assert.strictEqual(body.querySelectorAll("#pult-ge-list").length, 1,
    "повторное открытие продублировало контент");
  body.querySelector("#pult-ge-name").value = "B15-группа";
  body.querySelector("#pult-ge-save").dispatchEvent({ type: "click" });
  assert.strictEqual(MR.store.state.groups.length, groupsBefore + 1, "группа не создана");
  assert.strictEqual(MR.store.state.groups[MR.store.state.groups.length - 1].name, "B15-группа");
  assert.strictEqual(MR.pult.panels.isOpen(), false, "слой не закрыт после создания");
  assert.strictEqual(body.children.length, 0, "тело панели не очищено после создания");
});

test("B02/№20: редактирование в том же слое; переключение со слоем/панелью", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const modal = doc.querySelector("#pult-panel-modal");
  const created = MR.store.addGroup({ name: "B15-правка", stationIds: [] });
  assert.ok(created.ok, "предусловие: группа не создана");

  assert.strictEqual(MR.pult.groupEdit.open(created.group.id), true);
  const layer = doc.querySelector("#pult-panel-layer");
  const body = layer.querySelector("#pult-layer-body");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Редактирование группы");
  assert.strictEqual(body.querySelector("#pult-ge-save").textContent, "Сохранить");
  assert.strictEqual(body.querySelector("#pult-ge-delete").hidden, false,
    "у существующей группы должна быть «Удалить группу»");
  body.querySelector("#pult-ge-cancel").dispatchEvent({ type: "click" });
  assert.strictEqual(MR.pult.panels.isOpen(), false, "слой не закрыт после «Отмена»");

  // Эквалайзер — плавающая модалка поверх основного экрана…
  doc.querySelector('#pult-sidebar [data-pult-open="equalizer"]').dispatchEvent({ type: "click" });
  assert.strictEqual(MR.modal.isOpen(modal), true, "эквалайзер не открылся в панели");
  const modalBody = doc.querySelector("#pult-panel-body");
  assert.ok(modalBody.querySelector("#panel-equalizer"), "эквалайзер не смонтирован");

  // …а создание группы закрывает модалку (узел эквалайзера на месте) и
  // открывает контентный слой.
  assert.strictEqual(MR.pult.groupEdit.open(null), true);
  assert.strictEqual(MR.modal.isOpen(modal), false, "модалка эквалайзера не закрыта");
  assert.strictEqual(body.querySelector("#panel-equalizer"), null,
    "эквалайзер остался в панели рядом с редактором");
  assert.strictEqual(body.querySelectorAll("#pult-ge-list").length, 1);
  assert.strictEqual(MR.pult.panels.isOpen("group-edit"), true, "слой group-edit не открыт");
  assert.ok(doc.querySelector("#panel-equalizer"), "узел эквалайзера не возвращён на место");
  // B27: у создания «Отмены» нет — закрываем штатным API редактора.
  MR.pult.groupEdit.close();
  assert.strictEqual(MR.pult.panels.isOpen(), false, "слой не закрыт после close()");
});

test("B27: сортировка, поиск и отсутствие ★/⋯ в редакторе группы", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const modal = doc.querySelector("#pult-panel-modal");
  const stations = MR.store.state.stations;
  MR.store.setPultPrefs({ sort: { key: "name", dir: "asc" } });
  const created = MR.store.addGroup({ name: "B27-панель", stationIds: [stations[0].id] });
  assert.ok(created.ok, "предусловие: группа не создана");

  assert.strictEqual(MR.pult.groupEdit.open(created.group.id), true);
  const rowOrder = function () {
    return Array.prototype.map.call(body.querySelectorAll("[data-station-id]"), function (row) {
      return row.getAttribute("data-station-id");
    });
  };
  const expectedOrder = function () {
    return MR.pult.table.sortStations(MR.store.state.stations).map(function (station) {
      return station.id;
    });
  };

  // B27: ★ и ⋯ из строк редактора убраны; остались чек-бокс/название/жанр/битрейт.
  const layer = doc.querySelector("#pult-panel-layer");
  const body = layer.querySelector("#pult-layer-body");
  assert.strictEqual(body.querySelectorAll("[data-pult-favorite]").length, 0,
    "колонка ★ осталась в редакторе");
  assert.strictEqual(body.querySelectorAll("[data-pult-row-menu]").length, 0,
    "колонка ⋯ осталась в редакторе");
  assert.strictEqual(body.querySelectorAll("[data-pult-ge-sort]").length, 3,
    "ожидаются три сортируемых заголовка");
  assert.strictEqual(body.querySelector("#pult-ge-cancel").hidden, false,
    "у редактирования «Отмена» должна быть видна");
  assert.ok(layer.querySelector(".pult-layer__back"), "в слое должна быть кнопка «Назад»");

  // Сортировка по «Жанру» меняет порядок и живёт в ui.pult.sort.
  const before = rowOrder();
  body.querySelector('[data-pult-ge-sort="genre"]').dispatchEvent({ type: "click" });
  assert.deepStrictEqual(MR.store.state.ui.pult.sort, { key: "genre", dir: "asc" },
    "клик по «Жанру» не обновил ui.pult.sort");
  assert.deepStrictEqual(rowOrder(), expectedOrder(), "порядок строк не отсортирован по жанру");
  assert.notDeepStrictEqual(rowOrder(), before, "порядок строк не изменился");
  assert.strictEqual(
    body.querySelector(".pult-group-edit__col--genre").getAttribute("aria-sort"),
    "ascending", "нет индикатора направления сортировки");
  // Отмеченный состав не сбросился сортировкой.
  assert.strictEqual(
    body.querySelector('[data-pult-ge-check="' + stations[0].id + '"]').checked, true,
    "сортировка сбросила отмеченный состав");

  // Поиск фильтрует список, не сбрасывая галочки и счётчик полного состава.
  const extra = stations.filter(function (station) {
    return created.group.stationIds.indexOf(station.id) === -1;
  })[0];
  body.querySelector('[data-station-id="' + extra.id + '"]').dispatchEvent({ type: "click" });
  const search = body.querySelector("#pult-ge-search");
  const clear = body.querySelector("#pult-ge-search-clear");
  assert.ok(search, "нет поля поиска в редакторе");
  search.value = "рок";
  search.dispatchEvent({ type: "input" });
  const filtered = rowOrder();
  assert.ok(filtered.length > 0 && filtered.length < stations.length,
    "поиск не сузил список станций: " + filtered.length + " из " + stations.length);
  assert.strictEqual(clear.hidden, false, "кнопка очистки поиска не показана");
  assert.strictEqual(body.querySelector("#pult-ge-meta").textContent,
    "Отмечено 2 станции из " + stations.length,
    "счётчик должен считаться по полному составу");

  // Очистка возвращает все строки, галочки на месте.
  clear.dispatchEvent({ type: "click" });
  assert.strictEqual(search.value, "", "очистка не сбросила запрос");
  assert.strictEqual(rowOrder().length, stations.length, "после очистки список не полный");
  assert.strictEqual(
    body.querySelector('[data-pult-ge-check="' + extra.id + '"]').checked, true,
    "станция, скрытая поиском, потеряла галочку");

  // Esc при непустом поиске сначала очищает запрос — панель остаётся открытой.
  search.value = "рок";
  search.dispatchEvent({ type: "input" });
  assert.strictEqual(clear.hidden, false, "поиск не активировался повторно");
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(search.value, "", "Esc должен очистить поиск");
  assert.strictEqual(MR.pult.panels.isOpen("group-edit"), true,
    "Esc при непустом поиске не должен закрывать слой");
  assert.strictEqual(rowOrder().length, stations.length,
    "после Esc-очистки поиска список должен быть полным");
  assert.strictEqual(
    body.querySelector('[data-pult-ge-check="' + extra.id + '"]').checked, true,
    "Esc-очистка поиска сбросила отмеченный состав");

  // Сохранение — полным составом, включая скрытую поиском станцию.
  body.querySelector("#pult-ge-save").dispatchEvent({ type: "click" });
  const saved = MR.store.getGroup(created.group.id);
  assert.ok(saved, "группа исчезла после сохранения");
  assert.strictEqual(saved.stationIds.length, 2, "сохранён не полный состав");
  assert.ok(saved.stationIds.indexOf(extra.id) !== -1, "скрытая поиском станция не сохранилась");

  // Создание: «Отмены» нет, «Назад» в шапке слоя есть (№4).
  assert.strictEqual(MR.pult.groupEdit.open(null), true);
  assert.strictEqual(body.querySelector("#pult-ge-cancel").hidden, true,
    "у создания не должно быть «Отмены»");
  assert.strictEqual(body.querySelector("#pult-ge-cancel").textContent, "Отмена");
  assert.ok(layer.querySelector(".pult-layer__back"), "в слое должна быть кнопка «Назад»");
  MR.pult.groupEdit.close();
  assert.strictEqual(MR.pult.panels.isOpen(), false, "слой не закрыт после close()");
});

test("B02/№20: Esc при открытом меню строки закрывает только меню, не редактор", async function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  const modal = doc.querySelector("#pult-panel-modal");
  const confirm = doc.querySelector("#modal-confirm");
  const editorOpen = function () { return MR.pult.panels.isOpen("group-edit"); };
  void modal;

  assert.strictEqual(MR.pult.groupEdit.open(null), true);
  const body = doc.querySelector("#pult-layer-body");
  // B27: колонки ⋯ в редакторе больше нет — меню строки могло остаться
  // открытым от основной таблицы, поэтому привязываем его к временному якорю.
  assert.strictEqual(body.querySelectorAll("[data-pult-row-menu]").length, 0,
    "в редакторе не должно быть меню строки ⋯");
  const stationId = MR.store.state.stations[0].id;
  const rowMenu = doc.createElement("button");
  rowMenu.setAttribute("data-pult-row-menu", stationId);
  doc.body.appendChild(rowMenu);

  // Чистая форма: Esc закрывает меню, редактор остаётся открытым.
  MR.pult.menus.openRow(rowMenu, stationId);
  assert.strictEqual(MR.pult.menus.isOpen(), true, "меню строки не открылось");
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(MR.pult.menus.isOpen(), false, "Esc не закрыл меню строки");
  assert.strictEqual(editorOpen(), true, "Esc закрыл слой вместо меню");
  assert.strictEqual(MR.pult.groupEdit.isOpen(), true, "редактор закрылся вместе с меню");
  assert.strictEqual(MR.modal.isOpen(confirm), false, "появилось подтверждение при чистой форме");

  // Несохранённые правки: первый Esc — только меню, второй — панель/подтверждение.
  const name = body.querySelector("#pult-ge-name");
  name.value = "B15-Esc";
  name.dispatchEvent({ type: "input" });
  MR.pult.menus.openRow(rowMenu, stationId);
  assert.strictEqual(MR.pult.menus.isOpen(), true, "меню строки не открылось повторно");
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(MR.pult.menus.isOpen(), false, "Esc не закрыл меню при правках");
  assert.strictEqual(editorOpen(), true, "Esc закрыл слой вместо меню при правках");
  assert.strictEqual(MR.pult.groupEdit.isOpen(), true, "редактор с правками закрылся вместе с меню");
  assert.strictEqual(MR.modal.isOpen(confirm), false, "подтверждение открылось на первом Esc");

  // Второй Esc (меню закрыто) — подтверждение, «Продолжить» оставляет слой.
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(MR.modal.isOpen(confirm), true, "второй Esc не открыл подтверждение");
  assert.strictEqual(MR.pult.groupEdit.isOpen(), true, "редактор пропал до решения");
  confirm.querySelector("#confirm-cancel").dispatchEvent({ type: "click" });
  await Promise.resolve();
  await Promise.resolve();
  assert.strictEqual(editorOpen(), true, "«Продолжить редактирование» не сохранило слой");
  assert.strictEqual(MR.modal.isOpen(confirm), false);
  assert.strictEqual(body.querySelector("#pult-ge-name").value, "B15-Esc",
    "введённые данные потерялись после отмены подтверждения");
});

test("T11 sidebar: toggle открывает и закрывает drawer", function () {
  const app = boot();
  const doc = app.doc;
  const root = app.root;
  const sidebar = app.MR.pult.sidebar;
  global.innerWidth = 390;

  assert.strictEqual(sidebar.isOpen(), false);
  sidebar.toggle();
  assert.strictEqual(sidebar.isOpen(), true, "toggle не открыл сайдбар");
  assert.strictEqual(root.classList.contains("pult--sidebar-open"), true);
  assert.strictEqual(doc.querySelector("#pult-sidebar-scrim").hidden, false, "scrim не показан");
  assert.strictEqual(doc.querySelector("#pult-sidebar-toggle").getAttribute("aria-expanded"), "true");
  harness.flushTimers();

  sidebar.toggle();
  assert.strictEqual(sidebar.isOpen(), false, "повторный toggle не закрыл сайдбар");
  assert.strictEqual(root.classList.contains("pult--sidebar-open"), false);
  assert.strictEqual(doc.querySelector("#pult-sidebar-scrim").hidden, true, "scrim не скрыт");
  assert.strictEqual(doc.querySelector("#pult-sidebar-toggle").getAttribute("aria-expanded"), "false");
});

test("T11 sidebar: trapTab замыкает Tab на первом и последнем элементе", function () {
  const app = boot();
  const doc = app.doc;
  const sidebar = app.MR.pult.sidebar;
  global.innerWidth = 390;
  sidebar.open();
  harness.flushTimers();

  const items = focusables(doc);
  assert.ok(items.length >= 2, "в сайдбаре меньше двух focusable-элементов");
  const first = items[0];
  const last = items[items.length - 1];

  last.focus();
  assert.strictEqual(doc.activeElement, last);
  let prevented = 0;
  sidebar.trapTab({ shiftKey: false, preventDefault: function () { prevented += 1; } });
  assert.strictEqual(prevented, 1, "Tab с последнего элемента не перехвачен");
  assert.strictEqual(doc.activeElement, first, "Tab с последнего не перевёл фокус на первый");

  first.focus();
  prevented = 0;
  sidebar.trapTab({ shiftKey: true, preventDefault: function () { prevented += 1; } });
  assert.strictEqual(prevented, 1, "Shift+Tab с первого элемента не перехвачен");
  assert.strictEqual(doc.activeElement, last, "Shift+Tab с первого не перевёл фокус на последний");
});

test("T11 sidebar: close снимает inert фона и возвращает фокус на toggle", function () {
  const app = boot();
  const doc = app.doc;
  const sidebar = app.MR.pult.sidebar;
  global.innerWidth = 390;
  sidebar.open();
  harness.flushTimers();

  const background = ["#pult-topbar", "#pult-main", "#pult-player", "#pult-status"];
  background.forEach(function (selector) {
    const node = doc.querySelector(selector);
    assert.ok(node, "нет узла " + selector);
    assert.strictEqual(node.inert, true, selector + " не стал inert при открытом сайдбаре");
  });

  sidebar.close(true);
  assert.strictEqual(sidebar.isOpen(), false);
  background.forEach(function (selector) {
    assert.strictEqual(doc.querySelector(selector).inert, false, selector + " остался inert");
  });
  assert.strictEqual(doc.activeElement, doc.querySelector("#pult-sidebar-toggle"),
    "фокус не вернулся на кнопку библиотеки");
});

test("T11 Esc-приоритет: сначала закрывается слой, затем мобильная библиотека", function () {
  const app = boot();
  const doc = app.doc;
  const MR = app.MR;
  global.innerWidth = 390;
  MR.pult.sidebar.open();
  harness.flushTimers();
  MR.pult.panels.open({ id: "t11-esc", title: "Esc", mount: function () {} });

  assert.strictEqual(MR.pult.sidebar.isOpen(), true, "предусловие: сайдбар открыт");
  assert.strictEqual(MR.pult.panels.isOpen(), true, "предусловие: слой открыт");

  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(MR.pult.panels.isOpen(), false, "первый Esc не закрыл слой");
  assert.strictEqual(MR.pult.sidebar.isOpen(), true, "первый Esc закрыл сайдбар раньше слоя");

  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(MR.pult.sidebar.isOpen(), false, "второй Esc не закрыл сайдбар");
});

/* --------------------------------------------------------------------------
   3.21.1: возврат слоя поиска станций туда, откуда его открыли.
   Поиск — контентный слой с `returns: true`; Pult.panels помнит источник
   (страницу/редактор группы/plaвающую панель/навигацию категории).
   -------------------------------------------------------------------------- */

/** Полный boot + инициализированный поиск с заглушкой сервиса каталогов. */
function bootWithSearch() {
  const app = boot();
  const MR = app.MR;
  MR.radioSearch = {
    search: function (filters, handlers) {
      const payload = { results: [], errors: [], aborted: false };
      if (handlers && typeof handlers.onDone === "function") handlers.onDone(payload);
      return Promise.resolve(payload);
    },
    probeStation: function () { return Promise.resolve({ state: "unknown", title: "" }); },
    dispose: function () {},
  };
  MR.stationSearch.init();
  return app;
}

function layerBack(doc) {
  const back = doc.querySelector("#pult-panel-layer .pult-layer__back");
  assert.ok(back, "в слое нет кнопки «Назад»");
  back.dispatchEvent({ type: "click" });
}

function assertSearchModalHome(doc, panel, home) {
  assert.strictEqual(panel.parentNode, home,
    "#modal-search .modal__panel не вернулся в #modal-search");
  assert.strictEqual(doc.querySelectorAll("#modal-search .modal__panel").length, 1,
    "панель поиска продублирована/потеряна после возврата");
}

test("B10 возврат 1: поиск из «Настроек» → «Назад»/Esc → настройки, затем прежняя категория", function () {
  const app = bootWithSearch();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  const panel = doc.querySelector("#modal-search .modal__panel");
  const home = panel.parentNode;

  MR.store.setNav({ scope: "favorites", query: "рок", workingOnly: true });
  assert.strictEqual(pult.openSettings(), true, "настройки не открылись");
  assert.strictEqual(MR.store.getNav().scope, "settings");
  assert.strictEqual(pult.panels.isOpen("settings"), true);

  MR.stationSearch.open();
  assert.strictEqual(pult.panels.isOpen("search"), true, "поиск не открылся слоем");
  assert.strictEqual(pult.panels.isOpen("settings"), false, "страница не уступила слой поиску");
  assert.strictEqual(MR.store.getNav().scope, "settings",
    "открытие поиска сбросило scope страницы");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Поиск станций");
  assert.strictEqual(panel.parentNode, doc.querySelector("#pult-layer-body"),
    "панель поиска не перенесена в слой");

  // «Назад» поиска — обратно в настройки, а не в «Все станции».
  layerBack(doc);
  assert.strictEqual(pult.panels.isOpen("search"), false, "«Назад» не закрыл поиск");
  assert.strictEqual(pult.panels.isOpen("settings"), true,
    "«Назад» поиска не вернул страницу настроек");
  assert.strictEqual(MR.store.getNav().scope, "settings", "возврат потерял scope settings");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Настройки пульта");
  assert.ok(doc.querySelector("#pult-layer-body .pult-settings"),
    "контент настроек не восстановлен в слое");
  assertSearchModalHome(doc, panel, home);
  assert.strictEqual(MR.domHost.isMounted("search"), false, "слот domHost поиска остался");

  // Esc из поиска поверх настроек — тоже возврат в настройки.
  MR.stationSearch.open();
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(pult.panels.isOpen("search"), false, "Esc не закрыл поиск");
  assert.strictEqual(pult.panels.isOpen("settings"), true,
    "Esc поиска не вернул страницу настроек");
  assert.strictEqual(MR.store.getNav().scope, "settings");

  // Esc уже на самой странице — выход в прежнюю категорию с query/workingOnly.
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(pult.panels.isOpen(), false, "Esc не закрыл страницу настроек");
  const nav = MR.store.getNav();
  assert.strictEqual(nav.scope, "favorites", "после страницы потеряна категория");
  assert.strictEqual(nav.query, "рок", "потерян поисковый запрос категории");
  assert.strictEqual(nav.workingOnly, true, "потерян фильтр «Только рабочие»");
});

test("B10 возврат 2: поиск из «Статистики» → «Назад» → та же страница", function () {
  const app = bootWithSearch();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  const calls = { mount: 0, unmount: 0 };
  MR.statsUI = {
    mountPanel: function (body) {
      calls.mount += 1;
      const node = doc.createElement("section");
      node.setAttribute("id", "stats-stub");
      body.appendChild(node);
      return true;
    },
    unmountPanel: function () { calls.unmount += 1; },
    refreshPanel: function () {},
  };
  MR.store.setNav({ scope: "recent", query: "джаз", workingOnly: true });
  assert.strictEqual(pult.openView("stats"), true, "статистика не открылась");
  assert.strictEqual(MR.store.getNav().scope, "stats");
  assert.strictEqual(pult.panels.isOpen("stats"), true);

  MR.stationSearch.open();
  assert.strictEqual(pult.panels.isOpen("search"), true);
  assert.strictEqual(MR.store.getNav().scope, "stats", "поиск сбросил scope статистики");

  layerBack(doc);
  assert.strictEqual(pult.panels.isOpen("search"), false);
  assert.strictEqual(pult.panels.isOpen("stats"), true,
    "поиск не вернул слой статистики");
  assert.strictEqual(MR.store.getNav().scope, "stats");
  assert.ok(doc.querySelector("#pult-layer-body #stats-stub"),
    "контент статистики не восстановлен");
  assert.ok(calls.mount >= 2, "статистика не перемонтирована при возврате");

  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(pult.panels.isOpen(), false, "Esc не закрыл страницу статистики");
  const nav = MR.store.getNav();
  assert.strictEqual(nav.scope, "recent");
  assert.strictEqual(nav.query, "джаз");
  assert.strictEqual(nav.workingOnly, true);
});

test("B10 возврат 3: поиск из «Записей» → «Назад» → записи; Esc страницы — прежняя категория", function () {
  const app = bootWithSearch();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  const panel = doc.querySelector("#panel-recordings");
  const home = panel.parentNode;
  MR.recordingsUI = { load: function () {} };
  MR.store.setNav({ scope: "recent", query: "эфир", workingOnly: true });
  assert.strictEqual(pult.openView("recordings"), true, "«Записи» не открылись");
  assert.strictEqual(MR.store.getNav().scope, "recordings");
  assert.strictEqual(pult.panels.isOpen("recordings"), true);
  assert.strictEqual(panel.parentNode, doc.querySelector("#pult-layer-body"));

  MR.stationSearch.open();
  assert.strictEqual(pult.panels.isOpen("search"), true);
  assert.strictEqual(MR.store.getNav().scope, "recordings");
  assert.strictEqual(panel.parentNode, home, "#panel-recordings не вернулся домой при уходе в поиск");

  layerBack(doc);
  assert.strictEqual(pult.panels.isOpen("search"), false);
  assert.strictEqual(pult.panels.isOpen("recordings"), true,
    "поиск не вернул страницу записей");
  assert.strictEqual(MR.store.getNav().scope, "recordings");
  assert.strictEqual(panel.parentNode, doc.querySelector("#pult-layer-body"),
    "#panel-recordings не вернулся в слой страницы записей");
  assert.strictEqual(MR.domHost.isMounted("panel-recordings"), true);

  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(pult.panels.isOpen(), false, "Esc не закрыл страницу записей");
  assert.strictEqual(panel.parentNode, home, "#panel-recordings не вернулся домой");
  const nav = MR.store.getNav();
  assert.strictEqual(nav.scope, "recent");
  assert.strictEqual(nav.query, "эфир");
  assert.strictEqual(nav.workingOnly, true);
});

test("B10 возврат 4: поиск поверх редактора группы не теряет несохранённый черновик", function () {
  const app = bootWithSearch();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;

  // Создание группы (open(null)).
  assert.strictEqual(pult.groupEdit.open(null), true, "редактор создания не открылся");
  assert.strictEqual(pult.panels.isOpen("group-edit"), true);
  const name = doc.querySelector("#pult-layer-body #pult-ge-name");
  const searchField = doc.querySelector("#pult-layer-body #pult-ge-search");
  let box = doc.querySelector("#pult-layer-body [data-pult-ge-check]");
  assert.ok(name && searchField && box, "нет полей редактора группы");
  name.value = "Черновик поиска";
  searchField.value = "рок";
  searchField.dispatchEvent({ type: "input" });
  // Поиск редактора перестраивает таблицу — берём чек-бокс уже видимой
  // строки, чтобы после возврата сравнить тот же отфильтрованный список.
  box = doc.querySelector("#pult-layer-body [data-pult-ge-check]");
  assert.ok(box, "поиск редактора не оставил видимых строк");
  box.checked = !box.checked;
  box.dispatchEvent({ type: "change" });
  const checked = box.checked;
  const checkedId = box.getAttribute("data-pult-ge-check");

  MR.stationSearch.open();
  assert.strictEqual(pult.panels.isOpen("search"), true, "поиск не открылся поверх редактора");
  assert.strictEqual(pult.panels.isOpen("group-edit"), false, "редактор не уступил слой поиску");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Поиск станций");

  layerBack(doc);
  assert.strictEqual(pult.panels.isOpen("search"), false);
  assert.strictEqual(pult.panels.isOpen("group-edit"), true,
    "поиск не вернул редактор группы");
  assert.strictEqual(pult.groupEdit.isOpen(), true);
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Новая группа");
  assert.strictEqual(doc.querySelector("#pult-layer-body #pult-ge-name").value,
    "Черновик поиска", "несохранённое имя группы потеряно при возврате из поиска");
  assert.strictEqual(doc.querySelector("#pult-layer-body #pult-ge-search").value, "рок",
    "строка поиска редактора потеряна при возврате из поиска");
  assert.strictEqual(
    doc.querySelector('#pult-layer-body [data-pult-ge-check="' + checkedId + '"]').checked,
    checked,
    "отметка станции потеряна при возврате из поиска");
  assert.strictEqual(MR.domHost.isMounted("group-edit"), true,
    "контейнер редактора не перемонтирован после поиска");
  pult.groupEdit.close();
});

test("B10 возврат 4: редактирование существующей группы — черновик тоже жив", function () {
  const app = bootWithSearch();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  const created = MR.store.addGroup({ name: "B10-группа", stationIds: [] });
  assert.ok(created.ok, "предусловие: группа не создана");
  assert.strictEqual(pult.groupEdit.open(created.group.id), true);
  const name = doc.querySelector("#pult-layer-body #pult-ge-name");
  name.value = "B10-переименована";
  const box = doc.querySelector("#pult-layer-body [data-pult-ge-check]");
  box.checked = true;
  box.dispatchEvent({ type: "change" });

  MR.stationSearch.open();
  doc.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.strictEqual(pult.panels.isOpen("search"), false, "Esc не закрыл поиск");
  assert.strictEqual(pult.panels.isOpen("group-edit"), true,
    "Esc поиска не вернул редактор существующей группы");
  assert.strictEqual(doc.querySelector("#pult-layer-body #pult-ge-name").value,
    "B10-переименована");
  assert.strictEqual(
    doc.querySelector("#pult-layer-body [data-pult-ge-check]").checked, true);
  pult.groupEdit.close();
});

test("B10 возврат 5: поиск из категории возвращает её scope/группу/query/workingOnly", function () {
  const app = bootWithSearch();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  const created = MR.store.addGroup({ name: "B10-категория", stationIds: [] });
  assert.ok(created.ok, "предусловие: группа не создана");
  const cases = [
    { scope: "all", groupId: null, query: "", workingOnly: false },
    { scope: "favorites", groupId: null, query: "рок", workingOnly: true },
    { scope: "recent", groupId: null, query: "", workingOnly: true },
    { scope: "group", groupId: created.group.id, query: "джаз", workingOnly: true },
  ];
  cases.forEach(function (expected) {
    MR.store.setNav(expected);
    MR.stationSearch.open();
    assert.strictEqual(pult.panels.isOpen("search"), true, "поиск не открылся: " + expected.scope);
    // Слой поиска не меняет навигацию категории.
    assert.strictEqual(MR.store.getNav().scope, expected.scope);
    layerBack(doc);
    assert.strictEqual(pult.panels.isOpen(), false,
      "поиск не закрылся из категории: " + expected.scope);
    assert.strictEqual(doc.querySelector("#pult-main").classList.contains("pult-main--layered"),
      false, "после возврата остался .pult-main--layered");
    const nav = MR.store.getNav();
    assert.strictEqual(nav.scope, expected.scope, "потерян scope " + expected.scope);
    assert.strictEqual(nav.groupId || null, expected.groupId || null,
      "потерян groupId категории " + expected.scope);
    assert.strictEqual(nav.query, expected.query, "потерян query категории " + expected.scope);
    assert.strictEqual(nav.workingOnly, expected.workingOnly,
      "потерян workingOnly категории " + expected.scope);
  });

  // «Пульт» без открытых слоёв не сломан: категория снова открывается.
  pult.selectCategory("favorites");
  assert.strictEqual(MR.store.getNav().scope, "favorites");
  assert.strictEqual(pult.panels.isOpen(), false);
});

test("B10 возврат 6: поиск поверх плавающей панели закрывает и возвращает её (#pult-panel-modal)", function () {
  const app = bootWithSearch();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  const modal = doc.querySelector("#pult-panel-modal");
  const eq = doc.querySelector("#panel-equalizer");
  const eqHome = eq.parentNode;

  // Эквалайзер — плавающая панель.
  doc.querySelector('#pult-sidebar [data-pult-open="equalizer"]').dispatchEvent({ type: "click" });
  assert.strictEqual(MR.modal.isOpen(modal), true, "эквалайзер не открылся");
  assert.strictEqual(eq.parentNode, doc.querySelector("#pult-panel-body"));

  MR.stationSearch.open();
  assert.strictEqual(pult.panels.isOpen("search"), true, "поиск не открылся");
  assert.strictEqual(MR.modal.isOpen(modal), false,
    "плавающая панель не закрыта при открытии поиска (перекрыла бы слой)");
  assert.strictEqual(doc.querySelector("#pult-layer-title").textContent, "Поиск станций");

  layerBack(doc);
  assert.strictEqual(pult.panels.isOpen("search"), false);
  assert.strictEqual(MR.modal.isOpen(modal), true,
    "после возврата плавающая панель-источник не открыта заново");
  assert.strictEqual(eq.parentNode, doc.querySelector("#pult-panel-body"),
    "#panel-equalizer не вернулся в плавающую панель");
  MR.modal.close(modal);
  harness.flushTimers();
  assert.strictEqual(eq.parentNode, eqHome, "#panel-equalizer не вернулся домой");

  // «Источники и сеть» — та же плавающая панель.
  const info = doc.querySelector("#info-card");
  const infoHome = info.parentNode;
  doc.querySelector("#pult-info").dispatchEvent({ type: "click" });
  harness.flushTimers();
  assert.strictEqual(MR.modal.isOpen(modal), true, "«Источники и сеть» не открылись");
  MR.stationSearch.open();
  assert.strictEqual(MR.modal.isOpen(modal), false, "инфо-панель не закрыта поиском");
  assert.strictEqual(pult.panels.isOpen("search"), true);
  layerBack(doc);
  assert.strictEqual(MR.modal.isOpen(modal), true,
    "поиск не вернул «Источники и сеть»");
  assert.strictEqual(info.parentNode, doc.querySelector("#pult-panel-body"));
  MR.modal.close(modal);
  harness.flushTimers();
  assert.strictEqual(info.parentNode, infoHome);
});

test("B10: повторный openPanel при открытом поиске фокусирует поле, не пересобирая слой", function () {
  const app = bootWithSearch();
  const doc = app.doc;
  const MR = app.MR;
  const pult = MR.pult;
  MR.store.setNav({ scope: "all" });
  MR.stationSearch.open();
  assert.strictEqual(pult.panels.isOpen("search"), true);
  const query = doc.querySelector("#search-query");
  assert.ok(query, "нет поля поиска");
  assert.strictEqual(doc.querySelectorAll("#pult-panel-layer").length, 1);

  MR.stationSearch.open();
  assert.strictEqual(doc.activeElement, query,
    "повторный openPanel не сфокусировал поле поиска");
  assert.strictEqual(doc.querySelectorAll("#search-query").length, 1,
    "повторный openPanel продублировал поле поиска");
  assert.strictEqual(pult.panels.isOpen("search"), true);
});

test("B10: модалка-фолбэк поиска в «Карточках» закрывается как раньше, слой «Пульта» не задет", function () {
  const app = bootWithSearch();
  const doc = app.doc;
  const MR = app.MR;
  const panel = doc.querySelector("#modal-search .modal__panel");
  const home = panel.parentNode;
  MR.store.setLayout("cards");
  MR.stationSearch.open();
  assert.strictEqual(MR.modal.isOpen(doc.querySelector("#modal-search")), true,
    "в «Карточках» поиск не открылся модалкой");
  assert.strictEqual(MR.stationSearch.isPanelMode, false);
  assert.strictEqual(panel.parentNode, home, "модалка поиска «Карточек» сдвинута");
  assert.strictEqual(MR.pult.panels.isOpen(), false, "«Карточки» открыли слой «Пульта»");

  MR.stationSearch.close();
  assert.strictEqual(MR.modal.isOpen(doc.querySelector("#modal-search")), false,
    "модалка поиска «Карточек» не закрылась");
  assert.strictEqual(panel.parentNode, home);
  assert.strictEqual(MR.domHost.isMounted("search"), false);
});

Promise.all(pending).then(function () {
  console.log("\nИтог: " + passed + "/" + (passed + failures.length) + " проверок ok.");
  if (failures.length) {
    console.log("\nПадения:");
    failures.forEach(function (item) {
      console.log("  ✗ " + item.name + " — " + (item.error && item.error.stack || item.error));
    });
  }
  process.exitCode = failures.length ? 1 : 0;
});
