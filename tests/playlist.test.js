/**
 * tests/playlist.test.js — импорт станций из M3U/M3U8 и PLS без браузера.
 * Запуск: node tests/playlist.test.js
 *
 * Проверяется: разбор форматов (EXTINF, PLS File/Title, BOM, дубли, мусор),
 * лимит, ошибки, добавление через стор, пропуск известных URL и уникальные
 * имена при совпадении названий.
 */
"use strict";

const path = require("path");
const assert = require("assert");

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

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/services/playlist.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
const playlist = MR.playlist;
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
  return store.state;
}

function stationByName(name) {
  return store.state.stations.find((station) => station.name === name) || null;
}

console.log("\nPlaylist");

test("M3U: EXTINF-имена, кавычки с запятыми, BOM, дубли и мусор", () => {
  const text = [
    "\uFEFF#EXTM3U",
    '#EXTINF:-1 tvg-id="x" tvg-name="A, B" group-title="Jazz",My Station, Plus',
    "https://example.com/one.mp3",
    "#EXTINF:-1,Вторая",
    "https://example.com/two.mp3",
    "https://example.com/plain.mp3",
    "https://example.com/one.mp3",
    "#EXTINF:-1,Плохая ссылка",
    "ftp://example.com/old.mp3",
    "#EXTVLCOPT:http-referrer=https://example.com",
    "",
  ].join("\r\n");

  const result = playlist.parse(text, "radio.m3u");
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.format, "m3u");
  assert.deepStrictEqual(result.entries, [
    { name: "My Station, Plus", url: "https://example.com/one.mp3" },
    { name: "Вторая", url: "https://example.com/two.mp3" },
    { name: "", url: "https://example.com/plain.mp3" },
  ]);
  assert.strictEqual(result.skipped, 2); // дубль URL и ftp-ссылка
});

test("PLS: FileN/TitleN, порядок по номеру, без названия и дублей", () => {
  const text = [
    "[playlist]",
    "NumberOfEntries=3",
    "File1=https://example.com/first.mp3",
    "Title1=Первая",
    "File10=https://example.com/tenth.mp3",
    "Title10=Десятая",
    "File2=https://example.com/second.mp3",
    "Title2=Вторая",
    "File3=not-a-url",
    "Title3=Мусор",
    "File4=https://example.com/first.mp3",
    "; комментарий",
  ].join("\n");

  const result = playlist.parse(text, "radio.pls");
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.format, "pls");
  assert.deepStrictEqual(result.entries, [
    { name: "Первая", url: "https://example.com/first.mp3" },
    { name: "Вторая", url: "https://example.com/second.mp3" },
    { name: "Десятая", url: "https://example.com/tenth.mp3" },
  ]);
  assert.strictEqual(result.skipped, 2); // not-a-url и дубль File4
});

test("формат определяется по содержимому, а не только по расширению", () => {
  const pls = "[playlist]\nFile1=https://example.com/a.mp3\nTitle1=A\n";
  assert.strictEqual(playlist.parse(pls, "без-расширения").format, "pls");
  const m3u = "#EXTM3U\nhttps://example.com/b.mp3\n";
  assert.strictEqual(playlist.parse(m3u, "stream.txt").format, "m3u");
});

test("пустой файл, без ссылок и слишком большой плейлист дают ошибку", () => {
  assert.strictEqual(playlist.parse("", "a.m3u").ok, false);
  assert.ok(/пуст/i.test(playlist.parse("   \n", "a.m3u").error));

  const none = playlist.parse("#EXTM3U\n#EXTINF:-1,Без адреса\nftp://example.com/x\n", "a.m3u");
  assert.strictEqual(none.ok, false);
  assert.ok(/http/i.test(none.error));

  const huge = "https://example.com/big.mp3\n" + "x".repeat(2 * 1024 * 1024 + 1);
  const big = playlist.parse(huge, "big.m3u");
  assert.strictEqual(big.ok, false);
  assert.ok(/больш/i.test(big.error));
});

test("лимит станций ограничивает число записей из файла", () => {
  const lines = [];
  for (let i = 0; i < MR.config.limits.stations + 5; i += 1) {
    lines.push("https://example.com/limit-" + i + ".mp3");
  }
  const result = playlist.parse(lines.join("\n"), "many.m3u");
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.entries.length, MR.config.limits.stations);
  assert.strictEqual(result.skipped, 5);
});

test("importEntries добавляет станции, пропускает известные URL и делает имена уникальными", () => {
  reset();
  const fipUrl = store.findStation("fip").sources[0].url;

  const counts = playlist.importEntries([
    { name: "Уже есть", url: fipUrl },
    { name: "Новая станция", url: "https://example.com/new-1.mp3" },
    { name: "Новая станция", url: "https://example.com/new-2.mp3" },
    { name: "", url: "https://stream.example.com/live" },
    { name: "Дубль URL", url: "https://example.com/new-2.mp3" },
    { name: "Не ссылка", url: "ftp://example.com/x.mp3" },
  ]);

  assert.deepStrictEqual(counts, { added: 3, skipped: 3, failed: 0 });

  const first = stationByName("Новая станция");
  const second = stationByName("Новая станция 2");
  const host = stationByName("stream.example.com");
  assert.ok(first && second && host, "все три станции добавлены");
  assert.strictEqual(first.emoji, "🎧");
  assert.strictEqual(first.genre, "Плейлист");
  assert.deepStrictEqual(first.sources, [{ url: "https://example.com/new-1.mp3", bitrate: 0 }]);
  assert.strictEqual(second.sources[0].url, "https://example.com/new-2.mp3");
  assert.strictEqual(host.sources[0].url, "https://stream.example.com/live");
});

test("importText разбирает и добавляет за один вызов", () => {
  reset();
  const text = [
    "#EXTM3U",
    "#EXTINF:-1,Плейлист-станция",
    "https://example.com/playlist-station.mp3",
    "#EXTINF:-1,Плейлист-станция",
    "https://example.com/playlist-station-2.mp3",
  ].join("\n");

  const result = playlist.importText(text, "mix.m3u");
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.format, "m3u");
  assert.strictEqual(result.entries, 2);
  assert.strictEqual(result.added, 2);
  assert.strictEqual(result.failed, 0);

  const again = playlist.importText(text, "mix.m3u");
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.added, 0);
  assert.strictEqual(again.skipped, 2);
});

test("fallbackName берёт домен и не падает на мусоре", () => {
  assert.strictEqual(playlist.fallbackName("https://www.example.com/live.mp3"), "example.com");
  assert.strictEqual(playlist.fallbackName("https://stream.example.com:8000/"), "stream.example.com");
  assert.ok(playlist.fallbackName("not a url").length > 0);
});

test("toM3u выбирает лучший источник и переживает обратный разбор", () => {
  const text = playlist.toM3u([
    {
      name: "My, Station\nLive",
      sources: [
        { url: "https://example.com/low.mp3", bitrate: 64 },
        { url: "https://example.com/high.mp3", bitrate: 256 },
      ],
    },
    { name: "Without sources", sources: [] },
  ]);

  const lines = text.trim().split("\n");
  assert.deepStrictEqual(lines, [
    "#EXTM3U",
    "#EXTINF:-1,My, Station Live",
    "https://example.com/high.mp3",
  ]);

  const parsed = playlist.parse(text, "export.m3u");
  assert.strictEqual(parsed.ok, true);
  assert.deepStrictEqual(parsed.entries, [
    { name: "My, Station Live", url: "https://example.com/high.mp3" },
  ]);

  const fip = store.findStation("fip");
  const fipParsed = playlist.parse(playlist.toM3u([fip]), "fip.m3u");
  assert.strictEqual(fipParsed.ok, true);
  assert.strictEqual(fipParsed.entries[0].name, fip.name);
  assert.strictEqual(fipParsed.entries[0].url, store.getPlaybackSources(fip)[0].url);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
