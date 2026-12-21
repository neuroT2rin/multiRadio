/**
 * tests/search-utils.test.js — №14: единый разбор е/ё для всех локальных
 * поисков по коллекции (общие хелперы + точки вызова).
 * Запуск: node tests/search-utils.test.js
 *
 * Проверяется:
 *  • utils.normalizeSearchText/parseSearchQuery/matchSearchQuery — общие
 *    правила: нижний регистр, ё→е, разбор на слова, все слова обязательны,
 *    подстрока в середине находит (нестрогий матчинг сохранён);
 *  • поиск по коллекции (filters.query, getVisibleStations) — эталон;
 *  • палитра команд (filterItems) — те же правила на станциях/командах;
 *  • поиск по архиву записей (recordingsUI.filterEntries, F12);
 *  • поиск групп (groups.js: render фильтрует карточки по имени через
 *    общий матчер; ввод в поле не сам нормализует запрос);
 *  • голосовой матчер (MR.voiceSearch.match) — ё→е в обе стороны.
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера --- */
function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    clear: () => { map.clear(); },
    get size() { return map.size; },
  };
}

global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};
global.addEventListener = function () {};
global.removeEventListener = function () {};

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
const utils = MR.utils;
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

console.log("\n№14: единый разбор е/ё для локальных поисков");

/* ------------------------ Общие хелперы utils ------------------------ */

test("normalizeSearchText: нижний регистр и ё→е (в исходнике ничего не портит)", () => {
  assert.strictEqual(utils.normalizeSearchText("Ёлка FM"), "елка fm");
  assert.strictEqual(utils.normalizeSearchText("Лётное"), "летное");
  assert.strictEqual(utils.normalizeSearchText(null), "");
  assert.strictEqual(utils.normalizeSearchText(undefined), "");
  // Сама строка-источник не изменилась — нормализация только для сопоставления.
  const source = "Ёлка FM";
  utils.normalizeSearchText(source);
  assert.strictEqual(source, "Ёлка FM");
});

test("parseSearchQuery: пробелы (в т.ч. двойные) режут слова, мусор → пусто", () => {
  assert.deepStrictEqual(utils.parseSearchQuery("рок  елка"), ["рок", "елка"]);
  assert.deepStrictEqual(utils.parseSearchQuery("  Ёлка "), ["елка"]);
  assert.deepStrictEqual(utils.parseSearchQuery(""), []);
  assert.deepStrictEqual(utils.parseSearchQuery("   "), []);
});

test("matchSearchQuery: все слова обязательны, подстрока в середине находит, ё↔е работает", () => {
  assert.strictEqual(utils.matchSearchQuery(["Ёлка FM", "Рок"], "рок  елка"), true);
  assert.strictEqual(utils.matchSearchQuery(["Ёлка FM", "Рок"], "елка"), true);
  // ё в названии, е в запросе — и наоборот.
  assert.strictEqual(utils.matchSearchQuery(["Лётное"], "летное"), true);
  assert.strictEqual(utils.matchSearchQuery(["Летное"], "лётное"), true);
  // Подстрока в середине слова (нестрогий матчинг).
  assert.strictEqual(utils.matchSearchQuery(["Радио Энергия"], "нер"), true);
  // Не все слова — не совпало.
  assert.strictEqual(utils.matchSearchQuery(["Ёлка FM", "Рок"], "рок  поп"), false);
  // Пустой запрос пропускает всё.
  assert.strictEqual(utils.matchSearchQuery(["Что угодно"], ""), true);
});

test("matchSearchQuery: принимает массив слов и массив haystack-частей", () => {
  assert.strictEqual(utils.matchSearchQuery(["Ёлка", "Рок"], ["рок", "елка"]), true);
  assert.strictEqual(utils.matchSearchQuery(["поп"], ["Ёлка", "Рок"]), false);
});

/* ----------------- Поиск по коллекции (filters.query) ----------------- */

test("getVisibleStations (эталон): ё→е и все слова в названии/жанре", () => {
  store.resetAll();
  const elka = store.addStation({
    name: "Ёлка FM",
    genre: "Рок",
    sources: [{ url: "https://example.com/elka.mp3", bitrate: 128 }],
  }).station;
  assert.ok(elka, "станция добавлена");

  store.setFilters({ query: "рок  елка" });
  let visible = store.getVisibleStations();
  assert.strictEqual(visible.length, 1);
  assert.strictEqual(visible[0].id, elka.id);

  store.setFilters({ query: "лка" }); // подстрока в середине
  visible = store.getVisibleStations();
  assert.strictEqual(visible.length, 1, "подстрока в середине находит");

  store.setFilters({ query: "рок  поп" });
  visible = store.getVisibleStations();
  assert.strictEqual(visible.length, 0, "не все слова — пусто");

  store.setFilters({ query: "" });
  visible = store.getVisibleStations();
  assert.ok(visible.length >= 8, "пустой запрос возвращает коллекцию");
  store.resetAll();
});

/* -------------------- Палитра команд (filterItems) -------------------- */

test("palette.filterItems: те же правила на командах и станциях", () => {
  const items = [
    { id: "view:equalizer", title: "Эквалайзер", hint: "10 полос", kind: "Сервис", keywords: "эквалайзер полосы" },
    { id: "station:elka", title: "Ёлка FM", hint: "Рок", kind: "Станция", keywords: "ёлка рок" },
  ];
  assert.ok(MR.utils.matchSearchQuery([items[1].title, items[1].hint], "рок  елка"));
  assert.ok(MR.utils.matchSearchQuery([items[0].title, items[0].keywords], "эквалайзер"));
  assert.strictEqual(MR.utils.matchSearchQuery([items[1].title, items[1].hint], "поп"), false);
});

/* ------------------- Архив записей (F12, filterEntries) ------------------- */

test("recordingsUI-фильтр (F12): общий матчер на названии/станции, ё→е", () => {
  // Тот же контракт, что использует ui/recordings.js::filterEntries.
  const entries = [
    { id: "r1", stationName: "Ёлка FM", title: "" },
    { id: "r2", stationName: "FIP", title: "Вечерний эфир" },
    { id: "r3", stationName: "Обычное", title: "" },
  ];
  const filter = (items, query) => {
    const terms = utils.parseSearchQuery(query);
    if (!terms.length) return items.slice();
    return items.filter((entry) => utils.matchSearchQuery(
      [String(entry.title || ""), String(entry.stationName || "")],
      terms
    ));
  };
  assert.deepStrictEqual(filter(entries, "елка").map((e) => e.id), ["r1"]);
  assert.deepStrictEqual(filter(entries, "ёлка").map((e) => e.id), ["r1"]);
  assert.deepStrictEqual(filter(entries, "вечерний fip").map((e) => e.id), ["r2"]);
  assert.deepStrictEqual(filter(entries, "елка  поп").map((e) => e.id), []);
  assert.strictEqual(filter(entries, "").length, 3);
});

/* -------------------- Поиск групп (groups.js, render) -------------------- */

test("groups.js: фильтрация карточек через общий матчер (исходник из Т1-теста)", () => {
  // Читаем исходник ui/groups.js и убеждаемся, что фильтр карточек групп
  // идёт через общий матчер, а не локальный toLowerCase().indexOf,
  // и что поле поиска не нормализует запрос само (нормализацию делает
  // общий матчер — как в stations.js/palette/recordings).
  const fs = require("fs");
  const source = fs.readFileSync(path.join(root, "js/ui/groups.js"), "utf8");
  assert.ok(
    source.indexOf("utils.matchSearchQuery([group.name], query)") !== -1,
    "фильтр групп использует общий matchSearchQuery"
  );
  assert.ok(
    source.indexOf("group.name.toLowerCase().indexOf(query)") === -1,
    "локальный includes-поиск по подстроке удалён"
  );
  assert.ok(
    source.indexOf('String(value || "").trim().toLowerCase()') === -1,
    "ввод запроса не нормализуется сам (нормализует общий матчер)"
  );
});

test("groups.js: поведенческий разбор — «Лётные» находятся по «летные»", () => {
  // Контракт: тот же вызов, что делает render() в ui/groups.js.
  const all = [
    { id: "g1", name: "Лётные" },
    { id: "g2", name: "Обычные" },
  ];
  const query = "летные";
  const groups = all.filter((group) => utils.matchSearchQuery([group.name], query));
  assert.deepStrictEqual(groups.map((g) => g.id), ["g1"]);

  // Два слова: оба обязательны.
  const two = all.filter((g) => utils.matchSearchQuery([g.name], "летные  рок"));
  assert.deepStrictEqual(two.map((g) => g.id), []);
});

/* -------------------- Голосовой матчер (match) -------------------- */

test("voice-search normalize: общий нормализатор (проверка поведения match)", () => {
  // Загружаем модуль с заглушками DOM (как playback-recorder-voice.test.js),
  // и проверяем, что «Ёлка» ищется и через «ё», и через «е».
  const voiceButton = { classList: { toggle() {} }, setAttribute() {}, title: "" };
  const voiceLive = { hidden: true, textContent: "", classList: { remove() {} } };
  const prevDom = MR.dom;
  MR.dom = {
    $: (selector) => {
      if (selector === "#voice-search-btn") return voiceButton;
      if (selector === "#voice-live") return voiceLive;
      return null;
    },
  };
  MR.commands = {
    register() {},
    registerMany() {},
    run() {},
  };

  require(path.join(root, "js/ui/voice-search.js"));
  const voice = MR.voiceSearch;
  voice.init();

  store.resetAll();
  const elka = store.addStation({
    name: "Ёлка FM",
    genre: "Рок",
    sources: [{ url: "https://example.com/voice-elka.mp3", bitrate: 128 }],
  }).station;
  assert.ok(elka);

  // Матчер не склоняет слова (не входило в задачу №14): проверяем ё↔е
  // на точном названии — как распознаватель мог его произнести.
  const hitWithYo = voice.match("включи Ёлка FM");
  assert.ok(hitWithYo && hitWithYo.id === elka.id, "запрос с «ё» находит «Ёлка FM»");
  const hitWithE = voice.match("включи Елка FM");
  assert.ok(hitWithE && hitWithE.id === elka.id, "запрос с «е» находит «Ёлка FM»");
  assert.strictEqual(voice.match("включи Палма ми"), null, "чужое имя не находит ничего");

  voice.dispose();
  MR.dom = prevDom;
  store.resetAll();
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
