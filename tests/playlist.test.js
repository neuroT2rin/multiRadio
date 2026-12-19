/**
 * tests/playlist.test.js — импорт и экспорт плейлистов M3U/M3U8, PLS и XSPF без браузера.
 * Запуск: node tests/playlist.test.js
 *
 * Проверяется: разбор форматов (EXTINF, PLS File/Title, XSPF, BOM, дубли,
 * мусор), лимит, ошибки, добавление через стор, пропуск известных URL,
 * уникальные имена, round-trip XSPF с источниками/группами/избранным.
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

test("toXspf: XML-экранирование, все источники, группа и избранное", () => {
  reset();
  const added = store.addStation({
    name: 'Rock & "Roll" <Live>',
    emoji: "🎧",
    genre: "Плейлист",
    sources: [
      { url: "https://example.com/low.mp3?a=1&b=2", bitrate: 64 },
      { url: "https://example.com/high.mp3?a=1&b=2", bitrate: 256 },
    ],
  });
  assert.strictEqual(added.ok, true);
  const station = added.station;
  const group = store.addGroup({ name: "Jazz & <Blues>", stationIds: [station.id] });
  assert.strictEqual(group.ok, true);
  store.toggleFavorite(station.id);

  const xml = playlist.toXspf([station]);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes('<playlist version="1" xmlns="http://xspf.org/ns/0/"'));
  assert.ok(xml.includes("<title>Rock &amp; &quot;Roll&quot; &lt;Live&gt;</title>"));
  assert.ok(xml.includes("<location>https://example.com/high.mp3?a=1&amp;b=2</location>"));
  assert.ok(xml.includes('<mr:source bitrate="64">https://example.com/low.mp3?a=1&amp;b=2</mr:source>'));
  assert.ok(xml.includes('<mr:source bitrate="256">https://example.com/high.mp3?a=1&amp;b=2</mr:source>'));
  assert.ok(xml.includes("<mr:group>Jazz &amp; &lt;Blues&gt;</mr:group>"));
  assert.ok(xml.includes("<mr:favorite>1</mr:favorite>"));
  assert.ok(!xml.includes("<b>"), "внутренний HTML в названии не появляется");
});

test("XSPF: round-trip экспорт → очистка → импорт сохраняет источники, группу и избранное", () => {
  reset();
  const first = store.addStation({
    name: "Round Trip One",
    emoji: "🎧",
    genre: "Плейлист",
    sources: [
      { url: "https://example.com/rt-one-low.mp3", bitrate: 64 },
      { url: "https://example.com/rt-one-high.mp3", bitrate: 320 },
      { url: "https://example.com/rt-one-mid.mp3", bitrate: 128 },
    ],
  });
  const second = store.addStation({
    name: "Round Trip Two",
    emoji: "🎧",
    genre: "Плейлист",
    sources: [{ url: "https://example.com/rt-two.mp3", bitrate: 192 }],
  });
  assert.ok(first.ok && second.ok);

  const group = store.addGroup({
    name: "Round Trip & <Group>",
    stationIds: [first.station.id, second.station.id],
  });
  assert.strictEqual(group.ok, true);
  store.toggleFavorite(first.station.id);

  const exported = store.state.stations.filter((station) =>
    station.id === first.station.id || station.id === second.station.id);
  const xml = playlist.toXspf(exported);
  reset();

  const result = playlist.importText(xml, "multiradio-playlist-2026-01-01.xspf");
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.format, "xspf");
  assert.strictEqual(result.added, 2);
  assert.strictEqual(result.failed, 0);

  const importedFirst = stationByName("Round Trip One");
  const importedSecond = stationByName("Round Trip Two");
  assert.ok(importedFirst && importedSecond, "обе станции восстановлены");
  assert.deepStrictEqual(importedFirst.sources, [
    { url: "https://example.com/rt-one-low.mp3", bitrate: 64 },
    { url: "https://example.com/rt-one-high.mp3", bitrate: 320 },
    { url: "https://example.com/rt-one-mid.mp3", bitrate: 128 },
  ]);
  assert.deepStrictEqual(importedSecond.sources, [
    { url: "https://example.com/rt-two.mp3", bitrate: 192 },
  ]);

  const importedGroup = store.state.groups.find((item) => item.name === "Round Trip & <Group>");
  assert.ok(importedGroup, "группа восстановлена");
  assert.deepStrictEqual(
    importedGroup.stationIds.slice().sort(),
    [importedFirst.id, importedSecond.id].sort()
  );
  assert.strictEqual(store.state.favorites.has(importedFirst.id), true);
  assert.strictEqual(store.state.favorites.has(importedSecond.id), false);
});

test("XSPF от чужой программы: title/location, битые записи и fallback имени", () => {
  reset();
  const text = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<playlist version="1" xmlns="http://xspf.org/ns/0/">',
    "  <trackList>",
    "    <track>",
    "      <title>Foreign &amp; One</title>",
    "      <location>https://example.com/foreign-one.mp3</location>",
    "    </track>",
    "    <track>",
    "      <title>Без ссылки</title>",
    "    </track>",
    "    <track>",
    "      <title>FTP</title>",
    "      <location>ftp://example.com/old.mp3</location>",
    "    </track>",
    "    <track>",
    "      <location>https://example.com/foreign-two.mp3</location>",
    "    </track>",
    "  </trackList>",
    "</playlist>",
  ].join("\n");

  assert.strictEqual(playlist.parse(text, "stream.txt").format, "xspf");
  const parsed = playlist.parse(text, "foreign.xspf");
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.format, "xspf");
  assert.strictEqual(parsed.skipped, 2);
  assert.strictEqual(parsed.entries.length, 2);
  assert.strictEqual(parsed.entries[0].name, "Foreign & One");
  assert.strictEqual(parsed.entries[0].url, "https://example.com/foreign-one.mp3");
  assert.deepStrictEqual(parsed.entries[0].sources, [
    { url: "https://example.com/foreign-one.mp3", bitrate: 0 },
  ]);
  assert.strictEqual(parsed.entries[1].name, "");
  assert.strictEqual(parsed.entries[1].url, "https://example.com/foreign-two.mp3");

  const imported = playlist.importText(text, "foreign.xspf");
  assert.strictEqual(imported.added, 2);
  assert.strictEqual(imported.skippedInFile, 2);
  assert.strictEqual(imported.failed, 0);
  const foreign = stationByName("Foreign & One");
  const fallback = stationByName("example.com");
  assert.ok(foreign && fallback, "станция с именем и без имени добавлены");
  assert.deepStrictEqual(foreign.sources, [
    { url: "https://example.com/foreign-one.mp3", bitrate: 0 },
  ]);
});

test("XSPF: пустой, невалидный и не-XSPF файл дают ошибку", () => {
  assert.strictEqual(playlist.parse("", "empty.xspf").ok, false);
  assert.ok(/пуст/i.test(playlist.parse("  \n", "empty.xspf").error));

  const emptyList = '<playlist version="1" xmlns="http://xspf.org/ns/0/"><trackList></trackList></playlist>';
  const empty = playlist.parse(emptyList, "empty.xspf");
  assert.strictEqual(empty.ok, false);
  assert.ok(/http/i.test(empty.error));

  const broken = '<playlist xmlns="http://xspf.org/ns/0/"><trackList><track><location>https://example.com/a.mp3</location></trackList></playlist>';
  const bad = playlist.parse(broken, "broken.xspf");
  assert.strictEqual(bad.ok, false);
  assert.ok(/xml/i.test(bad.error));

  const notXspf = "<notplaylist><track></track></notplaylist>";
  const other = playlist.parse(notXspf, "other.xspf");
  assert.strictEqual(other.ok, false);
  assert.ok(/xspf/i.test(other.error));

  const onlyBad = '<playlist xmlns="http://xspf.org/ns/0/"><trackList><track><location>ftp://example.com/a.mp3</location></track></trackList></playlist>';
  assert.strictEqual(playlist.parse(onlyBad, "bad-links.xspf").ok, false);
});

test("XSPF: лимит станций, дубли URL и уникальные имена", () => {
  reset();
  const limit = MR.config.limits.stations;
  const tracks = [];
  for (let i = 0; i < limit + 3; i += 1) {
    tracks.push(
      "<track><title>Limit " + i + "</title><location>https://example.com/xspf-limit-" +
      i + ".mp3</location></track>"
    );
  }
  const big = '<playlist version="1" xmlns="http://xspf.org/ns/0/"><trackList>' +
    tracks.join("") + "</trackList></playlist>";
  const result = playlist.parse(big, "big.xspf");
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.entries.length, limit);
  assert.strictEqual(result.skipped, 3);

  const duplicate = [
    '<playlist version="1" xmlns="http://xspf.org/ns/0/">',
    "<trackList>",
    "<track><title>First</title><location>https://example.com/dup.mp3</location></track>",
    "<track><title>Second</title><location>https://example.com/dup.mp3</location></track>",
    "<track><title>Bad</title><location>file:///tmp/a.mp3</location></track>",
    "<track><title>Third</title><location>https://example.com/unique.mp3</location></track>",
    "</trackList>",
    "</playlist>",
  ].join("\n");
  const dup = playlist.parse(duplicate, "dup.xspf");
  assert.strictEqual(dup.ok, true);
  assert.deepStrictEqual(dup.entries.map((entry) => entry.url), [
    "https://example.com/dup.mp3",
    "https://example.com/unique.mp3",
  ]);
  assert.strictEqual(dup.skipped, 2);

  const imported = playlist.importText(duplicate, "dup.xspf");
  assert.strictEqual(imported.added, 2);
  assert.strictEqual(imported.failed, 0);
  assert.ok(stationByName("First") && stationByName("Third"));

  const sameNames = '<playlist version="1" xmlns="http://xspf.org/ns/0/"><trackList>' +
    '<track><title>Same XSPF</title><location>https://example.com/same-1.mp3</location></track>' +
    '<track><title>Same XSPF</title><location>https://example.com/same-2.mp3</location></track>' +
    "</trackList></playlist>";
  const named = playlist.importText(sameNames, "names.xspf");
  assert.strictEqual(named.added, 2);
  assert.ok(stationByName("Same XSPF") && stationByName("Same XSPF 2"));
});

console.log("\nHLS-манифесты");

test("master-манифест HLS распознаётся по тегам, варианты качества не становятся станциями", () => {
  reset();
  const text = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    '#EXT-X-STREAM-INF:BANDWIDTH=1280000,CODECS="mp4a.40.2",RESOLUTION=640x360',
    "https://cdn.example.com/live/360/playlist.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=2560000,CODECS="mp4a.40.2",RESOLUTION=1280x720',
    "https://cdn.example.com/live/720/playlist.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=5120000,CODECS="mp4a.40.2"',
    "https://cdn.example.com/live/1080/playlist.m3u8",
  ].join("\n");

  const parsed = playlist.parse(text, "live.m3u8");
  assert.strictEqual(parsed.ok, false, "master-манифест не импортируется");
  assert.ok(/HLS/i.test(parsed.error), "пользователь видит причину: " + parsed.error);
  assert.ok(/список радиостанций/i.test(parsed.error));
  assert.strictEqual(store.state.stations.length, 8, "коллекция не изменилась");

  const imported = playlist.importText(text, "live.m3u8");
  assert.strictEqual(imported.ok, false);
  assert.ok(/HLS/i.test(imported.error));
  assert.strictEqual(store.state.stations.length, 8);
});

test("media-манифест HLS со сегментами тоже не становится станциями", () => {
  reset();
  const text = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-TARGETDURATION:10",
    "#EXT-X-MEDIA-SEQUENCE:340",
    "#EXTINF:9.009,",
    "https://cdn.example.com/live/720/segment-340.ts",
    "#EXTINF:9.009,",
    "https://cdn.example.com/live/720/segment-341.ts",
    "#EXT-X-ENDLIST",
  ].join("\n");

  const parsed = playlist.parse(text, "media.m3u8");
  assert.strictEqual(parsed.ok, false, "media-манифест не импортируется");
  assert.ok(/HLS/i.test(parsed.error));
  assert.strictEqual(store.state.stations.length, 8);
});

test("манифест узнаётся по содержимому даже без расширения .m3u8", () => {
  const master = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:BANDWIDTH=1280000",
    "https://cdn.example.com/live/low.m3u8",
  ].join("\n");

  // Расширение файла не влияет: решают теги HLS.
  assert.strictEqual(playlist.parse(master, "radio.m3u").ok, false);
  assert.strictEqual(playlist.parse(master, "radio.txt").ok, false);
  assert.strictEqual(playlist.parse(master, "").ok, false);
});

test("обычный M3U8 со ссылкой на .m3u8 как на один поток по-прежнему импортируется", () => {
  reset();
  const text = [
    "#EXTM3U",
    "#EXTINF:-1,Поток-плейлист",
    "https://cdn.example.com/live/stream.m3u8",
    "#EXTINF:-1,Ещё эфир",
    "https://cdn.example.com/live/other.m3u8?quality=high",
  ].join("\n");

  const parsed = playlist.parse(text, "stations.m3u8");
  assert.strictEqual(parsed.ok, true, "без тегов HLS это список станций");
  assert.strictEqual(parsed.format, "m3u");
  assert.deepStrictEqual(parsed.entries, [
    { name: "Поток-плейлист", url: "https://cdn.example.com/live/stream.m3u8" },
    { name: "Ещё эфир", url: "https://cdn.example.com/live/other.m3u8?quality=high" },
  ]);

  const imported = playlist.importText(text, "stations.m3u8");
  assert.strictEqual(imported.added, 2);
  const first = stationByName("Поток-плейлист");
  assert.ok(first, "станция с .m3u8-ссылкой добавлена");
  assert.strictEqual(first.sources[0].url, "https://cdn.example.com/live/stream.m3u8");
});

test("HLS-теги в PLS и XSPF не делают файл манифестом (проверка только для m3u-формата)", () => {
  const pls = [
    "[playlist]",
    "File1=https://example.com/named.m3u8",
    "Title1=#EXT-X-STREAM-INF в названии",
  ].join("\n");
  const parsed = playlist.parse(pls, "named.pls");
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.format, "pls");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
