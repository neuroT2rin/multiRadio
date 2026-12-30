/**
 * tests/custom-layout-manifest.test.js — Ф0 «Свои компоновки».
 *
 * Запуск: node tests/custom-layout-manifest.test.js
 *
 * Проверяется чистый модуль `js/ui/layouts/manifest.js` (константы, parse,
 * validate, normalize, toAdapter) и `js/ui/layouts/prompt.js` (текст для
 * нейросети). DOM, стор и сеть не нужны: только `window` и `MR.config`.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

global.window = global;

const root = path.join(__dirname, "..");
[
  "js/config/app.js",
  "js/ui/layouts/manifest.js",
  "js/ui/layouts/prompt.js",
].forEach(function (file) {
  require(path.join(root, file));
});

const ML = global.MR.layoutManifest;
const MP = global.MR.layoutPrompt;
const config = global.MR.config;

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  \u2713 " + name);
  } catch (error) {
    failures.push({ name: name, error: error });
    console.log("  \u2717 " + name + " — " + error.message);
  }
}

function manifest(overrides) {
  const value = Object.assign({
    format: ML.FORMAT,
    api: ML.API_VERSION,
    id: "my-layout",
    label: "Моя компоновка",
    version: "1.0.0",
    capabilities: { panelHost: true, streamWave: true },
    styles: "html[data-layout=\"my-layout\"] .root { display: grid; }",
    code: "(function () { return { activate: function () {}, deactivate: function () {} }; })();",
  }, overrides || {});
  // Скоуп CSS обязан совпадать с id: helper пересобирает styles, если id
  // изменён, а явные styles в overrides остаются как есть (для негативных проб).
  if (!(overrides && Object.prototype.hasOwnProperty.call(overrides, "styles")) &&
      value.id !== "my-layout") {
    value.styles = "html[data-layout=\"" + value.id + "\"] .root { display: grid; }";
  }
  return value;
}

function parseOf(overrides) {
  return ML.parse(JSON.stringify(manifest(overrides)));
}

function withLimits(patch, fn) {
  const spec = config.limits.layoutFiles;
  const before = { maxCount: spec.maxCount, maxBytes: spec.maxBytes, maxCssBytes: spec.maxCssBytes };
  Object.assign(spec, patch);
  try {
    return fn();
  } finally {
    Object.assign(spec, before);
  }
}

console.log("\nМанифест: константы и формат");

test("1. константы формата, API, зарезервированные id и шаблон id", function () {
  assert.strictEqual(ML.FORMAT, "multiradio-layout");
  assert.strictEqual(ML.API_VERSION, 1);
  assert.deepStrictEqual(Array.from(ML.RESERVED_IDS), ["console", "cards"]);
  assert.ok(ML.ID_PATTERN instanceof RegExp);
  assert.strictEqual(ML.ID_PATTERN.test("a1"), true);
  assert.strictEqual(ML.ID_PATTERN.test("a"), false);
  assert.strictEqual(ML.ID_PATTERN.test("1a"), false);
  assert.strictEqual(ML.ID_PATTERN.test("A1"), false);
});

test("2. лимиты файла заданы в config.limits.layoutFiles", function () {
  assert.deepStrictEqual(config.limits.layoutFiles, {
    maxBytes: 393216,
    maxCssBytes: 131072,
    maxCodeBytes: 262144,
    maxTotalBytes: 4194304,
  });
});

test("3. валидный манифест проходит и нормализуется", function () {
  const result = ML.parse(JSON.stringify(manifest()));
  assert.strictEqual(result.ok, true);
  assert.ok(result.manifest);
  assert.strictEqual(result.manifest.id, "my-layout");
  assert.strictEqual(result.manifest.api, ML.API_VERSION);
  assert.strictEqual(result.manifest.capabilities.panelHost, true);
  assert.strictEqual(result.manifest.capabilities.iconSet, "svg");
  assert.strictEqual(result.manifest.capabilities.settingsSurface, "console");
  assert.strictEqual(result.manifest.version, "1.0.0");
});

test("4. битый JSON — понятная русская ошибка, без исключения", function () {
  const result = ML.parse("{ не json");
  assert.strictEqual(result.ok, false);
  assert.ok(/JSON/i.test(result.error));
  assert.strictEqual(ML.parse(null).ok, false);
  assert.strictEqual(ML.parse(42).ok, false);
});

test("5. размер файла ограничен maxBytes из конфига", function () {
  const result = withLimits({ maxBytes: 120 }, function () {
    return ML.parse(JSON.stringify(manifest({ styles: "x".repeat(200) })));
  });
  assert.strictEqual(result.ok, false);
  assert.ok(/слишком большой|лимит/i.test(result.error));
});

console.log("\nМанифест: поля и границы");

test("6. format и api обязательны и совпадают с константами", function () {
  assert.strictEqual(parseOf({ format: "other" }).ok, false);
  assert.strictEqual(parseOf({ api: 2 }).ok, false);
  assert.strictEqual(parseOf({ api: "1" }).ok, true);
});

test("7. id: слаг, длина 2–24, зарезервированные запрещены", function () {
  [
    "a",
    "1a",
    "My-Layout",
    "my_layout",
    "a".repeat(25),
  ].forEach(function (id) {
    assert.strictEqual(parseOf({ id: id }).ok, false, "id принят: " + id);
  });
  assert.strictEqual(parseOf({ id: "ab" }).ok, true);
  assert.strictEqual(parseOf({ id: "a" + "b".repeat(23) }).ok, true);
  assert.strictEqual(parseOf({ id: "console" }).ok, false);
  assert.strictEqual(parseOf({ id: "cards" }).ok, false);
});

test("8. label: непустой, не длиннее 60 символов", function () {
  assert.strictEqual(parseOf({ label: "   " }).ok, false);
  assert.strictEqual(parseOf({ label: "я".repeat(61) }).ok, false);
  assert.strictEqual(parseOf({ label: "я".repeat(60) }).ok, true);
});

test("9. capabilities: только 11 ключей, типы boolean/string", function () {
  assert.strictEqual(parseOf({ capabilities: { nope: true } }).ok, false);
  assert.strictEqual(parseOf({ capabilities: { panelHost: "true" } }).ok, false);
  assert.strictEqual(parseOf({ capabilities: { settingsSurface: 1 } }).ok, false);
  assert.strictEqual(parseOf({ capabilities: { iconSet: true } }).ok, false);
  assert.strictEqual(parseOf({ capabilities: [] }).ok, false);
  assert.strictEqual(parseOf({ capabilities: { settingsSurface: "panel", iconSet: "emoji" } }).ok, true);
});

test("10. requires: объект булевых того же набора", function () {
  assert.strictEqual(parseOf({ requires: { streamWave: true } }).ok, true);
  assert.strictEqual(parseOf({ requires: { streamWave: "yes" } }).ok, false);
  assert.strictEqual(parseOf({ requires: { nope: true } }).ok, false);
  assert.strictEqual(parseOf({ requires: [] }).ok, false);
});

test("11. styles: строка и предел maxCssBytes", function () {
  const result = withLimits({ maxCssBytes: 60 }, function () {
    return parseOf({ styles: "a".repeat(61) });
  });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(parseOf({ styles: 12 }).ok, false);
  assert.strictEqual(parseOf({ styles: "" }).ok, true);
});

test("12. code: непустая строка и предел maxBytes", function () {
  const result = withLimits({ maxBytes: 100 }, function () {
    return parseOf({ code: "x".repeat(101) });
  });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(parseOf({ code: "   " }).ok, false);
  assert.strictEqual(parseOf({ code: 1 }).ok, false);
});

test("13. normalize: trim, дефолты, фильтрация возможностей и requires", function () {
  const normalized = ML.normalize({
    id: "  my-layout  ",
    label: "  Метка  ",
    capabilities: { panelHost: true, nope: true, iconSet: "  emoji  " },
    requires: { streamWave: true, nope: true, voiceSearch: "yes" },
    styles: "  a{}  ",
    code: "  (function(){})();  ",
  });
  assert.strictEqual(normalized.id, "my-layout");
  assert.strictEqual(normalized.label, "Метка");
  assert.strictEqual(normalized.capabilities.panelHost, true);
  assert.strictEqual(normalized.capabilities.iconSet, "emoji");
  assert.strictEqual(Object.prototype.hasOwnProperty.call(normalized.capabilities, "nope"), false);
  assert.deepStrictEqual(normalized.requires, { streamWave: true });
  assert.strictEqual(normalized.styles, "a{}");
  assert.strictEqual(normalized.code, "(function(){})();");
  assert.strictEqual(normalized.api, ML.API_VERSION);
  assert.strictEqual(normalized.format, ML.FORMAT);
});

test("14. validate отдаёт массив ошибок и manifest только при успехе", function () {
  const bad = ML.validate({});
  assert.strictEqual(bad.ok, false);
  assert.ok(bad.errors.length >= 5);
  assert.strictEqual(bad.manifest, null);
  const good = ML.validate(manifest());
  assert.strictEqual(good.ok, true);
  assert.deepStrictEqual(good.errors, []);
  assert.ok(good.manifest);
});

console.log("\nАдаптер");

test("15. toAdapter отдаёт id/label/capabilities и контракт менеджера", function () {
  const adapter = ML.toAdapter(manifest(), function () {
    return { activate: function () {}, deactivate: function () {} };
  });
  assert.strictEqual(adapter.id, "my-layout");
  assert.strictEqual(adapter.label, "Моя компоновка");
  assert.strictEqual(Object.keys(adapter.capabilities).length, 11);
  assert.strictEqual(adapter.capabilities.panelHost, true);
  ["init", "activate", "deactivate", "dispose"].forEach(function (method) {
    assert.strictEqual(typeof adapter[method], "function", method);
  });
});

test("16. фабрика получает env и вызывается один раз при активациях", function () {
  const seen = [];
  let activations = 0;
  let deactivations = 0;
  const adapter = ML.toAdapter(manifest(), function (env) {
    seen.push(env);
    return {
      activate: function () { activations += 1; },
      deactivate: function () { deactivations += 1; },
    };
  });
  adapter.init({ store: { tag: "store" }, config: config, layouts: { tag: "layouts" } });
  adapter.activate();
  adapter.activate();
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].id, "my-layout");
  assert.strictEqual(seen[0].store.tag, "store");
  assert.strictEqual(seen[0].layouts.tag, "layouts");
  assert.strictEqual(seen[0].MR, global.MR);
  adapter.deactivate();
  assert.strictEqual(activations, 2);
  assert.strictEqual(deactivations, 1);
});

test("17. ошибка фабрики не глотается — activate бросает", function () {
  const adapter = ML.toAdapter(manifest(), function () {
    throw new Error("фабрика упала");
  });
  adapter.init({});
  assert.throws(function () { adapter.activate(); }, /фабрика упала/);
});

test("18. dispose сбрасывает экземпляр; следующая активация создаёт новый", function () {
  const events = [];
  const adapter = ML.toAdapter(manifest(), function () {
    events.push("factory");
    return {
      activate: function () { events.push("activate"); },
      deactivate: function () { events.push("deactivate"); },
      dispose: function () { events.push("dispose"); },
    };
  });
  adapter.init({});
  adapter.activate();
  adapter.dispose();
  adapter.activate();
  assert.deepStrictEqual(events, ["factory", "activate", "dispose", "factory", "activate"]);
});

test("19. опциональные маршруты: false до активации, затем проксируются", function () {
  const calls = [];
  const adapter = ML.toAdapter(manifest(), function () {
    return {
      activate: function () {},
      deactivate: function () {},
      openView: function (view) { calls.push(view); return true; },
      isOverlayOpen: function () { return false; },
    };
  });
  adapter.init({});
  assert.strictEqual(adapter.openView("stations"), false);
  assert.deepStrictEqual(calls, []);
  adapter.activate();
  assert.strictEqual(adapter.openView("stations"), true);
  assert.deepStrictEqual(calls, ["stations"]);
  assert.strictEqual(adapter.isOverlayOpen(), false);
});

test("20. toAdapter отвергает некорректный манифест и не-фабрику", function () {
  assert.throws(function () { ML.toAdapter(manifest({ id: "console" }), function () { return {}; }); },
    /некорректный манифест/);
  assert.throws(function () { ML.toAdapter(manifest(), null); }, TypeError);
});

console.log("\nПромпт для нейросети");

test("21. build возвращает строку с форматом, API и лимитами из конфига", function () {
  const text = MP.build();
  assert.strictEqual(typeof text, "string");
  assert.ok(text.indexOf(ML.FORMAT) !== -1);
  assert.ok(text.indexOf("\"api\": " + ML.API_VERSION) !== -1);
  assert.ok(text.indexOf(String(config.limits.layoutFiles.maxBytes)) !== -1);
  assert.ok(text.indexOf(String(config.limits.layoutFiles.maxCssBytes)) !== -1);
  assert.ok(text.indexOf(String(config.limits.layoutFiles.maxCodeBytes)) !== -1);
  assert.ok(text.indexOf(String(config.limits.layoutFiles.maxTotalBytes)) !== -1);
});

test("22. промпт перечисляет все 11 возможностей с назначением", function () {
  const text = MP.build();
  Object.keys(ML.CAPABILITY_TYPES).forEach(function (key) {
    assert.ok(text.indexOf(key) !== -1, "нет возможности " + key);
  });
  assert.ok(/panelHost \(boolean\): контентные панели/i.test(text));
  assert.ok(/settingsSurface \(string\)/i.test(text));
});

test("23. промпт содержит окружение, DOM/CSS-контракт и запреты §2", function () {
  const text = MP.build();
  [
    "MR.domHost",
    "MR.lifecycle.createScope",
    "[data-layout-surface",
    "AI_PROMPT.md §7",
    "html[data-layout=",
    "!important",
    "ES-модули",
    "innerHTML",
    "alert",
    "requestAnimationFrame",
    "AudioContext",
    "localStorage",
    "console.log",
    "переименование",
  ].forEach(function (token) {
    assert.ok(text.indexOf(token) !== -1, "в промпте нет «" + token + "»");
  });
});

test("24. промпт показывает структуру проекта и детерминирован", function () {
  const first = MP.build();
  const second = MP.build();
  assert.strictEqual(first, second);
  ["js/core/", "js/config/", "js/services/", "js/ui/", "css/layouts/", "tests/"].forEach(function (dir) {
    assert.ok(first.indexOf(dir) !== -1, "в промпте нет " + dir);
  });
});

test("25. options.layoutId подставляется в пример, невалидный — fallback", function () {
  const custom = MP.build({ layoutId: "night-radio" });
  assert.ok(custom.indexOf("\"id\": \"night-radio\"") !== -1);
  assert.ok(custom.indexOf("html[data-layout=\\\"night-radio\\\"]") !== -1);
  const fallback = MP.build({ layoutId: "console" });
  assert.ok(fallback.indexOf("\"id\": \"my-layout\"") !== -1);
});

test("26. промпт — 320–700 строк (самодостаточный инженерный контракт)", function () {
  const lines = MP.build().split("\n");
  assert.ok(lines.length >= 320, "строк: " + lines.length);
  assert.ok(lines.length <= 700, "строк: " + lines.length);
});

test("27. пример из промпта проходит parse и содержит контракт поверхности", function () {
  const text = MP.build({ layoutId: "night-radio" });
  ["custom-layout-root", "data-layout-surface", "MR.store", "MR.commands",
    "scrollToStation", "data-theme=\"light\"", "dispose"].forEach(function (token) {
    assert.ok(text.indexOf(token) !== -1, "в промпте нет «" + token + "»");
  });
  const start = text.indexOf("{\n");
  const end = text.indexOf("\n}", start);
  assert.ok(start !== -1 && end !== -1, "в промпте нет JSON-примера");
  const example = text.slice(start, end + 2);
  const parsed = ML.parse(example);
  assert.strictEqual(parsed.ok, true, parsed.error);
  assert.strictEqual(parsed.manifest.id, "night-radio");
});

console.log("\nПромпт: репозиторий, эталоны и планка качества");

test("28. промпт задаёт маршрут чтения репозитория, а не всё подряд", function () {
  const text = MP.build();
  [
    "AI_PROMPT.md §0.0",
    "js/ui/layouts/manager.js",
    "js/ui/layouts/manifest.js",
    "js/ui/layouts/console.js",
    "js/ui/layouts/cards.js",
    "js/ui/pult/index.js",
    "js/ui/pult/library.js",
    "js/ui/pult/table.js",
    "js/ui/pult/player.js",
    "js/ui/pult/menus.js",
    "js/ui/pult/panels.js",
    "js/ui/pult/settings.js",
    "js/ui/cards-panels.js",
    "js/ui/stations.js",
    "js/ui/player.js",
    "js/ui/nav.js",
    "js/ui/settings.js",
    "css/layouts/base.css",
    "css/layouts/console.css",
    "css/layouts/cards.css",
    "css/layouts/custom.css",
    "js/main.js",
    "tests/custom-layout-loader.test.js",
    "tests/custom-layouts-ui.test.js",
    "tests/custom-layout-manifest.test.js",
  ].forEach(function (token) {
    assert.ok(text.indexOf(token) !== -1, "в промпте нет «" + token + "»");
  });
  assert.ok(/grep/i.test(text), "нет правила поиска по именам");
  assert.ok(/не читай проект\s+целиком/i.test(text), "нет запрета читать всё");
  assert.ok(/самодостаточ/i.test(text), "нет оговорки про отсутствие репозитория");
});

test("29. оба эталона описаны одним контрактом адаптера", function () {
  const text = MP.build();
  [
    "MR.layouts.register",
    "capabilities",
    "init",
    "activate",
    "deactivate",
    "openView",
    "openSettings",
    "focusSearch",
    "isOverlayOpen",
    "drawStream",
    "scrollToStation",
    "data-layout",
    "менеджер",
    "Пульт",
    "Карточки",
    "console.js",
    "cards.js",
    "MR.pult",
    "cardsPanels",
  ].forEach(function (token) {
    assert.ok(text.indexOf(token) !== -1, "в промпте нет «" + token + "»");
  });
  assert.ok(/пишет ТОЛЬКО менеджер|только менеджер/i.test(text),
    "не сказано, что data-layout пишет только менеджер");
  assert.ok(/у обеих есть|обе регистрируются|одинаково по контракту/i.test(text),
    "нет утверждения об общем контракте эталонов");
});

test("30. есть планка качества и обязательства возможностей", function () {
  const text = MP.build();
  [
    "Планка качества",
    "список станций",
    "поиск",
    "транспорт",
    "громкость",
    "избранн",
    "health",
    "настройки",
    "клавиатур",
    "адаптив",
    "prefers-reduced-motion",
    "panelHost",
    "openPanel",
    "streamWave",
    "drawStream",
    "timeMachine",
    "MR.timemachine",
    "perfMode",
    "voiceSearch",
    "backgroundVisualizer",
  ].forEach(function (token) {
    assert.ok(text.indexOf(token) !== -1, "в промпте нет «" + token + "»");
  });
  assert.ok(/пуст/i.test(text), "нет пустых состояний");
  assert.ok(/утечк|очистк/i.test(text), "нет требования очистки ресурсов");
});

test("31. API-справочник содержит стор, события, команды и сервисы", function () {
  const text = MP.build();
  [
    "MR.store.state",
    "getVisibleStations",
    "getCurrentStation",
    "getHealth",
    "isPerfModeActive",
    "setNav",
    "setVolume",
    "toggleMute",
    "toggleFavorite",
    "markStationPlayed",
    "scope.store",
    "playback:toggle",
    "playback:next",
    "station:play",
    "player:favorite",
    "record:toggle",
    "settings:open",
    "stats:open",
    "health:check",
    "view:stations",
    "MR.audio",
    "MR.domHost",
    "MR.toast",
    "MR.modal",
    "MR.utils",
    "MR.config",
    "setObservableStations",
    "MR.layoutLoader",
    "MR.layouts.route",
  ].forEach(function (token) {
    assert.ok(text.indexOf(token) !== -1, "в промпте нет «" + token + "»");
  });
  assert.ok(/console\.log/.test(text), "нет запрета console.log");
  assert.ok(/AudioContext/.test(text), "нет запрета второго AudioContext");
});

test("32. пример styles/code — строки, запреты §2 и размер на месте", function () {
  const text = MP.build({ layoutId: "night-radio" });
  assert.ok(text.indexOf('"styles": "html[data-layout=\\"night-radio\\"]') !== -1,
    "styles не строка или не совпадает со скоупом id");
  assert.ok(text.indexOf('"code": "(function ()') !== -1, "code не строка с IIFE");
  [
    "ES-модули",
    "innerHTML",
    "eval",
    "localStorage",
    "!important",
    "@import",
    "@font-face",
    "переименование",
    "network|сеть",
  ].forEach(function (token) {
    if (token === "network|сеть") {
      assert.ok(/сеть/.test(text), "нет запрета сети");
      return;
    }
    assert.ok(text.indexOf(token) !== -1, "в промпте нет «" + token + "»");
  });
  const lines = text.split("\n").length;
  const bytes = Buffer.byteLength(text, "utf8");
  assert.ok(lines >= 320 && lines <= 700, "строк: " + lines);
  assert.ok(bytes > 20000 && bytes < 131072, "байт: " + bytes);
});

test("33. CSS-пример промпта проходит validateStyles для любого id", function () {
  ["my-layout", "night-radio"].forEach(function (id) {
    const text = MP.build({ layoutId: id });
    const start = text.indexOf("```css");
    const end = text.indexOf("```", start + 6);
    assert.ok(start !== -1 && end !== -1, "в промпте нет CSS-примера");
    const css = text.slice(start + 6, end);
    const result = ML.validateStyles(css, id);
    assert.strictEqual(result.ok, true, id + ": " + result.errors.join("; "));
  });
});

test("34. без пожеланий нет раздела и маркеров, размер 320–700 строк", function () {
  const text = MP.build();
  assert.strictEqual(text.indexOf("Пожелания владельца"), -1, "появился раздел пожеланий");
  assert.strictEqual(text.indexOf("<<<WISHES"), -1, "появился маркер <<<WISHES");
  assert.strictEqual(text.indexOf("WISHES>>>"), -1, "появился маркер WISHES>>>");
  assert.strictEqual(MP.build({ wishes: "" }), text);
  assert.strictEqual(MP.build({ wishes: "   \r\n " }), text);
  assert.strictEqual(MP.build({ wishes: 42 }), text);
  const lines = text.split("\n").length;
  assert.ok(lines >= 320 && lines <= 700, "строк: " + lines);
  assert.ok(Buffer.byteLength(text, "utf8") > 20000, "байт: " + Buffer.byteLength(text, "utf8"));
});

test("35. пожелания: раздел после §1, trim, лимит 4000, детерминированность", function () {
  const heading = "## 1a. Пожелания владельца (обязательны к выполнению)";
  const text = MP.build({ wishes: "  Тёмный минимализм  " });
  assert.ok(text.indexOf(heading) !== -1, "нет раздела пожеланий");
  assert.ok(text.indexOf("<<<WISHES\nТёмный минимализм\nWISHES>>>") !== -1,
    "пожелания не обрезаны или не в маркерах");
  assert.ok(text.indexOf(heading) > text.indexOf("## 1. Роль, миссия и формат ответа"),
    "раздел пожеланий не после §1");
  assert.ok(text.indexOf(heading) < text.indexOf("## 2. Если у тебя есть исходники"),
    "раздел пожеланий не перед §2");
  assert.strictEqual(text, MP.build({ wishes: "\r\n Тёмный минимализм \r\n" }),
    "промпт с пожеланиями недетерминирован");
  assert.strictEqual(text.indexOf("Тёмный минимализм"), text.lastIndexOf("Тёмный минимализм"));
  assert.ok(MP.build({ wishes: "Строка 1\r\nСтрока 2" })
    .indexOf("<<<WISHES\nСтрока 1\nСтрока 2\nWISHES>>>") !== -1, "CRLF не нормализован");

  const longText = MP.build({ wishes: "я".repeat(4500) });
  const start = longText.indexOf("<<<WISHES\n") + "<<<WISHES\n".length;
  const end = longText.indexOf("\nWISHES>>>", start);
  assert.ok(start !== -1 && end !== -1, "нет маркеров для длинных пожеланий");
  const section = longText.slice(start, end);
  assert.strictEqual(section.length, 4000, "длина пожеланий: " + section.length);
  assert.strictEqual(section, "я".repeat(4000));
  const lines = longText.split("\n").length;
  assert.ok(lines >= 320 && lines <= 700, "строк: " + lines);
});

test("36. версия в заголовке промпта берётся из config.version", function () {
  const before = config.version;
  try {
    config.version = "9.9.9";
    const text = MP.build();
    assert.strictEqual(text.split("\n")[0],
      "# Задание: собственная компоновка MultiRadio (v9.9.9)",
      "заголовок не отражает config.version");
  } finally {
    config.version = before;
  }
  assert.strictEqual(MP.build().split("\n")[0],
    "# Задание: собственная компоновка MultiRadio (v" + config.version + ")",
    "заголовок не вернулся к фактической версии");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");

if (failures.length > 0) {
  failures.forEach(function (failure) {
    console.error("\n" + failure.name);
    console.error(failure.error.stack);
  });
  process.exitCode = 1;
}
