/**
 * tests/backgrounds.test.js — фоны (только URL) и ссылки на фон, без браузера.
 * Запуск: node tests/backgrounds.test.js
 */
"use strict";

const path = require("path");
const fs = require("fs");
const assert = require("assert");

/* --- Минимальное окружение браузера --- */
function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    clear: () => map.clear(),
    get size() { return map.size; },
  };
}

global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};
global.location = {
  href: "file:///C:/radio/index.html",
  pathname: "/C:/radio/index.html",
  search: "",
  hash: "",
};

const root = path.join(__dirname, "..");
const files = [
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
];
if (fs.existsSync(path.join(root, "js/config/backgrounds.js"))) {
  files.push("js/config/backgrounds.js");
}
files.push("js/core/storage.js", "js/core/state.js", "js/services/share.js");
files.forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
const share = MR.share;
store.init();

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name, error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

function reset() {
  store.resetAll();
  global.location.hash = "";
  global.location.search = "";
  return store.state;
}

function backgroundPayload(url, name) {
  return {
    v: 1,
    type: "background",
    background: { name: name || "Фон", url: url },
  };
}

const presets = Array.isArray(MR.backgroundPresets) ? MR.backgroundPresets : [];

/* ------------------------------------------------------------------------ */
console.log("\nКаталог пресетов");

test("пресеты загружены и имеют уникальные id", () => {
  assert.ok(presets.length >= 10, "пресетов: " + presets.length);
  const ids = presets.map((preset) => preset.id);
  assert.strictEqual(new Set(ids).size, ids.length);
  presets.forEach((preset) => {
    assert.ok(/^[a-z0-9-]+$/.test(preset.id), preset.id);
    assert.ok(/^https:\/\//.test(preset.url), preset.url);
  });
});

test("listBackgrounds отдаёт пресеты как builtin", () => {
  reset();
  const list = store.listBackgrounds();
  assert.strictEqual(list.length, presets.length);
  list.forEach((item) => assert.strictEqual(item.builtin, true));
});

test("пресет отдаёт tile и srcset, свой фон — только url", () => {
  reset();
  if (!presets.length) return;

  const preset = store.listBackgrounds()[0];
  assert.ok(/\/3840px-/.test(preset.url), preset.url);
  assert.ok(/\/960px-/.test(preset.thumb), preset.thumb);
  assert.ok(/\/500px-/.test(preset.tile), preset.tile);
  assert.ok(preset.srcset.indexOf("3840w") !== -1, preset.srcset);

  const own = store.addBackground({ name: "Свой", url: "https://example.com/own.jpg" });
  const custom = store.findBackground(own.background.id);
  assert.ok(!custom.tile, "у своего фона нет tile");
  assert.ok(!custom.srcset, "у своего фона нет srcset");
});

test("findBackground находит пресет и не находит пустой id", () => {
  reset();
  if (!presets.length) return;
  const found = store.findBackground(presets[0].id);
  assert.ok(found);
  assert.strictEqual(found.builtin, true);
  assert.strictEqual(store.findBackground(""), null);
  assert.strictEqual(store.findBackground("nope"), null);
});

/* ------------------------------------------------------------------------ */
console.log("\nСвои фоны: добавление");

test("addBackground принимает http(s) и генерирует безопасный id", () => {
  const state = reset();
  const result = store.addBackground({ name: "Мой фон", url: "https://example.com/bg.jpg" });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.background.name, "Мой фон");
  assert.ok(/^[a-z0-9-]+$/.test(result.background.id), result.background.id);
  assert.strictEqual(result.background.builtin, false);
  assert.strictEqual(state.backgrounds.length, 1);
  assert.strictEqual(state.backgrounds[0].url, "https://example.com/bg.jpg");
});

test("addBackground выводит имя из адреса", () => {
  reset();
  const result = store.addBackground({ url: "https://example.com/2560px-Orion_Nebula.jpg" });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.background.name, "Orion Nebula");
});

test("addBackground чистит невалидные цвета палитры", () => {
  reset();
  const result = store.addBackground({
    name: "Цвета",
    url: "https://example.com/colors.jpg",
    accent: "#ABCDEF",
    accent2: "red",
    accent3: "#12345",
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.background.accent, "#abcdef");
  assert.strictEqual(result.background.accent2, "");
  assert.strictEqual(result.background.accent3, "");
});

test("addBackground отвергает пустой, ftp и javascript URL", () => {
  reset();
  ["", "   ", "ftp://example.com/a.jpg", "javascript:alert(1)", "data:image/png;base64,AAA"]
    .forEach((url) => {
      const result = store.addBackground({ name: "Плохой", url: url });
      assert.strictEqual(result.ok, false, "принят: " + url);
      assert.ok(result.errors.url, "нет ошибки для: " + url);
    });
  assert.strictEqual(store.state.backgrounds.length, 0);
});

test("addBackground не дублирует один и тот же URL", () => {
  reset();
  const first = store.addBackground({ name: "Один", url: "https://example.com/dup.jpg" });
  const second = store.addBackground({ name: "Два", url: "https://example.com/dup.jpg" });
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.duplicate, true);
  assert.strictEqual(second.background.id, first.background.id);
  assert.strictEqual(store.state.backgrounds.length, 1);
});

test("addBackground не создаёт id, совпадающий с пресетом", () => {
  reset();
  const presetId = presets.length ? presets[0].id : "aurora";
  const result = store.addBackground({ name: presetId, url: "https://example.com/name.jpg" });
  assert.strictEqual(result.ok, true);
  assert.notStrictEqual(result.background.id, presetId);
});

test("addBackground соблюдает лимит коллекции", () => {
  reset();
  const limit = MR.config.limits.backgrounds;
  for (let i = 0; i < limit; i += 1) {
    const result = store.addBackground({
      name: "Фон " + i,
      url: "https://example.com/bg-" + i + ".jpg",
    });
    assert.strictEqual(result.ok, true, "фон " + i);
  }
  const extra = store.addBackground({ name: "Лишний", url: "https://example.com/extra.jpg" });
  assert.strictEqual(extra.ok, false);
  assert.ok(extra.errors.general);
  assert.strictEqual(store.state.backgrounds.length, limit);
});

/* ------------------------------------------------------------------------ */
console.log("\nВыбор и удаление");

test("setWallpaper выбирает свой фон и сбрасывается в пустую строку", () => {
  const state = reset();
  const added = store.addBackground({ name: "Выбор", url: "https://example.com/w.jpg" });
  assert.strictEqual(store.setWallpaper(added.background.id), added.background.id);
  assert.strictEqual(state.ui.wallpaper, added.background.id);
  assert.strictEqual(store.setWallpaper(""), "");
  assert.strictEqual(state.ui.wallpaper, "");
});

test("setWallpaper игнорирует неизвестный id", () => {
  const state = reset();
  assert.strictEqual(store.setWallpaper("nope"), "");
  assert.strictEqual(state.ui.wallpaper, "");
});

test("setWallpaper выбирает пресет, если он есть в каталоге", () => {
  const state = reset();
  if (!presets.length) return;
  assert.strictEqual(store.setWallpaper(presets[0].id), presets[0].id);
  assert.strictEqual(state.ui.wallpaper, presets[0].id);
});

test("removeBackground удаляет фон и снимает выбор", () => {
  const state = reset();
  const added = store.addBackground({ name: "Удалить", url: "https://example.com/del.jpg" });
  store.setWallpaper(added.background.id);

  const result = store.removeBackground(added.background.id);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.selectionCleared, true);
  assert.strictEqual(state.backgrounds.length, 0);
  assert.strictEqual(state.ui.wallpaper, "");
});

test("removeBackground не удаляет пресет", () => {
  reset();
  if (!presets.length) return;
  const result = store.removeBackground(presets[0].id);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(store.state.backgrounds.length, 0);
});

/* ------------------------------------------------------------------------ */
console.log("\nСохранение");

test("serialize пишет фоны и выбранный id", () => {
  reset();
  const added = store.addBackground({
    name: "Сохранение",
    url: "https://example.com/save.jpg",
    accent: "#112233",
  });
  store.setWallpaper(added.background.id);

  const saved = store.serialize();
  assert.strictEqual(saved.backgrounds.length, 1);
  assert.strictEqual(saved.ui.wallpaper, added.background.id);
  assert.strictEqual(saved.backgrounds[0].accent, "#112233");
});

test("hydrate восстанавливает фоны и выбор", () => {
  reset();
  const added = store.addBackground({ name: "Восстановить", url: "https://example.com/r.jpg" });
  store.setWallpaper(added.background.id);
  const saved = store.serialize();

  store.hydrate({});
  assert.strictEqual(store.state.backgrounds.length, 0);
  assert.strictEqual(store.state.ui.wallpaper, "");

  store.hydrate(saved);
  assert.strictEqual(store.state.backgrounds.length, 1);
  assert.strictEqual(store.state.ui.wallpaper, added.background.id);
});

test("hydrate отбрасывает неизвестный выбор и плохие URL", () => {
  reset();
  store.hydrate({
    version: 2,
    backgrounds: [
      { id: "good", name: "Хороший", url: "https://example.com/good.jpg" },
      { id: "bad", name: "Плохой", url: "ftp://example.com/bad.jpg" },
      { id: "dup", name: "Дубль", url: "https://example.com/good.jpg" },
    ],
    ui: { wallpaper: "missing" },
  });

  assert.strictEqual(store.state.backgrounds.length, 1);
  assert.strictEqual(store.state.backgrounds[0].url, "https://example.com/good.jpg");
  assert.strictEqual(store.state.ui.wallpaper, "");
});

/* ------------------------------------------------------------------------ */
console.log("\nСсылки на фон");

test("validate принимает фон и отвергает плохие адреса", () => {
  assert.strictEqual(share.validate(backgroundPayload("https://example.com/a.jpg")).ok, true);
  assert.strictEqual(share.validate(backgroundPayload("ftp://example.com/a.jpg")).ok, false);
  assert.strictEqual(share.validate(backgroundPayload("javascript:alert(1)")).ok, false);
  assert.strictEqual(
    share.validate(backgroundPayload("https://example.com/" + "a".repeat(2100) + ".jpg")).ok,
    false
  );
  assert.strictEqual(share.validate({ v: 1, type: "background" }).ok, false);
  assert.strictEqual(share.validate({ v: 2, type: "background", background: { url: "https://e.com/a.jpg" } }).ok, false);
});

test("buildBackgroundLink кодируется и разбирается обратно", () => {
  const link = share.buildBackgroundLink({ name: "Ночной город", url: "https://example.com/night.jpg" });
  assert.ok(link.indexOf("#share=") !== -1, link);
  const parsed = share.parsePayload(link.split("#share=")[1]);
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.payload.type, "background");
  assert.strictEqual(parsed.payload.background.name, "Ночной город");
  assert.strictEqual(parsed.payload.background.url, "https://example.com/night.jpg");
});

test("apply добавляет фон из ссылки и включает его", () => {
  reset();
  const result = share.apply(backgroundPayload("https://example.com/from-link.jpg", "Из ссылки"));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.type, "background");
  assert.strictEqual(store.state.backgrounds.length, 1);
  assert.strictEqual(store.state.ui.wallpaper, result.backgroundId);
});

test("apply не дублирует фон из одной и той же ссылки", () => {
  reset();
  const payload = backgroundPayload("https://example.com/same.jpg", "Тот же");
  const first = share.apply(payload);
  const second = share.apply(payload);
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.duplicate, true);
  assert.strictEqual(second.backgroundId, first.backgroundId);
  assert.strictEqual(store.state.backgrounds.length, 1);
});

test("прямая ссылка #bg= распознаётся как фон", () => {
  reset();
  global.location.hash = "#bg=" + encodeURIComponent("https://example.com/direct.jpg") +
    "&bgname=" + encodeURIComponent("Прямой фон");

  const parsed = share.parseLocation();
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.payload.type, "background");
  assert.strictEqual(parsed.payload.background.name, "Прямой фон");
  assert.strictEqual(parsed.payload.background.url, "https://example.com/direct.jpg");
});

test("прямая ссылка #bg= с плохим адресом отвергается", () => {
  reset();
  global.location.hash = "#bg=" + encodeURIComponent("javascript:alert(1)");
  assert.strictEqual(share.parseLocation().ok, false);
});

test("прямая ссылка #bg= сохраняет query-параметры URL", () => {
  reset();
  const url = "https://example.com/photo.jpg?w=1920&h=1080";
  global.location.hash = "#bg=" + encodeURIComponent(url);
  const parsed = share.parseLocation();
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.payload.background.url, url);

  // Некодированный URL тоже не должен обрезаться по «&».
  global.location.hash = "#bg=" + url;
  const raw = share.parseLocation();
  assert.strictEqual(raw.ok, true);
  assert.strictEqual(raw.payload.background.url, url);
});

test("пустой hash не даёт ложного фона", () => {
  reset();
  global.location.hash = "";
  global.location.search = "";
  assert.strictEqual(share.parseLocation().ok, false);
});

/* ------------------------------------------------------------------------ */
console.log("\nГалерея: подпись дефолтной плитки (BUG[2])");

test("статика: подпись дефолтной плитки зависит от capabilities().backgroundVisualizer", () => {
  // Общий модуль галереи не знает названий компоновок — только capabilities
  // (§0.0). В «Пульте» (backgroundVisualizer === false) плитка называется
  // «Без фона», в «Карточках» остаётся «Визуализация».
  const settingsJs = fs.readFileSync(path.join(root, "js/ui/settings.js"), "utf8");
  assert.ok(settingsJs.includes('const BG_DEFAULT_LABEL = "Визуализация"'),
    "нет исходной подписи «Визуализация» для «Карточек»");
  assert.ok(settingsJs.includes('const BG_DEFAULT_LABEL_PLAIN = "Без фона"'),
    "нет нейтральной подписи «Без фона» для «Пульта»");
  assert.ok(settingsJs.includes("backgroundVisualizer === false"),
    "выбор подписи не через capabilities().backgroundVisualizer");
  assert.ok(settingsJs.includes("capabilities"),
    "общий модуль галереи не спрашивает capabilities()");
  assert.ok(!settingsJs.includes("activeId()"),
    "общий модуль галереи не должен спрашивать активную компоновку (§0.0)");
});

/* ------------------------------------------------------------------------ */
console.log("");
if (failures.length) {
  console.log("Провалено: " + failures.length + " из " + (passed + failures.length));
  failures.forEach((item) => console.log("  ✗ " + item.name + " — " + item.error.stack));
  process.exitCode = 1;
} else {
  console.log(passed + " passed");
}
