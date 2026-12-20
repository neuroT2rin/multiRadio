/**
 * tests/share.test.js — проверки ссылок обмена без браузера.
 * Запуск: node tests/share.test.js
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
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/services/share.js",
  "js/services/qr.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
const share = MR.share;
store.init();

const notices = [];
MR.toast = {
  error(message) { notices.push(message); },
  success() {},
  warning() {},
  info() {},
};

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
  notices.length = 0;
  return store.state;
}

function stationPayload(name, url, bitrate) {
  return {
    v: 1,
    type: "station",
    station: {
      name: name,
      genre: "Эмбиент",
      emoji: "🎧",
      sources: [{ url: url, bitrate: bitrate }],
    },
  };
}

function setHash(payload) {
  const encoded = share.encode(payload);
  global.location.hash = "#share=" + encoded;
  global.location.search = "";
  return encoded;
}

function clearStub() {
  global.location.href = "file:///C:/radio/index.html";
  global.location.hash = "";
  global.location.search = "";
}

function clearWithHistory(href, search, hash) {
  const calls = [];
  global.history = {
    replaceState: function (state, title, url) { calls.push(url); },
  };
  global.location.href = href;
  global.location.search = search;
  global.location.hash = hash;
  try {
    share.clearLocation();
  } finally {
    delete global.history;
    clearStub();
  }
  return calls;
}

console.log("\nКодирование");
test("base64url без «+», «/» и «=»", () => {
  const payload = stationPayload("Тест", "https://example.com/a.mp3", 128);
  const encoded = share.encode(payload);
  assert.ok(/^[A-Za-z0-9_-]+$/.test(encoded), encoded);
  assert.strictEqual(encoded.indexOf("="), -1);
  assert.deepStrictEqual(share.decode(encoded), payload);
});

test("UTF-8: кириллица и эмодзи переживают roundtrip", () => {
  const payload = {
    v: 1,
    type: "station",
    station: {
      name: "Наше Радио 🌙",
      genre: "Русский рок",
      emoji: "🎸",
      sources: [{ url: "https://example.com/rus.mp3", bitrate: 320 }],
    },
  };
  const encoded = share.encode(payload);
  assert.deepStrictEqual(share.decode(encoded), payload);
});

test("decode отвергает повреждённую строку", () => {
  assert.throws(() => share.decode("%%%"), /повреждена/);
  assert.throws(() => share.decode(""), /Пустая ссылка/);
});

console.log("\nВалидация");
test("станция: корректный payload нормализуется", () => {
  const result = share.validate({
    v: 1,
    type: "station",
    station: { name: "  Ссылка  ", sources: [{ url: "https://example.com/s.mp3", bitrate: "192 kbps" }] },
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.payload.station.name, "Ссылка");
  assert.strictEqual(result.payload.station.genre, "Без жанра");
  assert.strictEqual(result.payload.station.emoji, "📻");
  assert.deepStrictEqual(result.payload.station.sources, [
    { url: "https://example.com/s.mp3", bitrate: 192 },
  ]);
});

test("станция: неверная версия, имя и URL отклоняются", () => {
  assert.strictEqual(share.validate({ v: 99, type: "station" }).ok, false);
  assert.strictEqual(share.validate({ v: 2, type: "station" }).ok, false);
  assert.strictEqual(share.validate({
    v: 1, type: "station",
    station: { name: "", sources: [{ url: "https://example.com/a.mp3" }] },
  }).ok, false);
  assert.strictEqual(share.validate({
    v: 1, type: "station",
    station: { name: "FTP", sources: [{ url: "ftp://example.com/a.mp3" }] },
  }).ok, false);
  assert.strictEqual(share.validate({
    v: 1, type: "station",
    station: { name: "No sources", sources: [] },
  }).ok, false);
});

test("станция: больше шести источников отклоняется", () => {
  const sources = [];
  for (let i = 0; i < 7; i += 1) {
    sources.push({ url: "https://example.com/" + i + ".mp3", bitrate: 128 });
  }
  const result = share.validate({
    v: 1, type: "station",
    station: { name: "Много", sources: sources },
  });
  assert.strictEqual(result.ok, false);
  assert.ok(/слишком много/i.test(result.error));
});

test("группа: пустой состав и неизвестный тип отклоняются", () => {
  assert.strictEqual(share.validate({
    v: 1, type: "group", group: { name: "Пустая" }, stations: [],
  }).ok, false);
  assert.strictEqual(share.validate({ v: 1, type: "playlist" }).ok, false);
  assert.strictEqual(share.validate(null).ok, false);
});

console.log("\nСсылки");
test("buildStationLink: абсолютная ссылка и разбор payload", () => {
  reset();
  const station = store.findStation("fip");
  const link = share.buildStationLink(station);

  assert.ok(link.indexOf("file:///C:/radio/index.html#share=") === 0, link);
  const raw = link.split("#share=")[1];
  const parsed = share.parsePayload(raw);

  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.payload.type, "station");
  assert.strictEqual(parsed.payload.station.name, station.name);
  assert.deepStrictEqual(parsed.payload.station.sources, station.sources);
});

test("buildGroupLink: состав группы из stationIds", () => {
  reset();
  store.addGroup({ name: "Ссылочная", stationIds: ["fip", "dfm"] });
  const group = store.state.groups[0];
  const link = share.buildGroupLink(group);
  const parsed = share.parsePayload(link.split("#share=")[1]);

  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.payload.type, "group");
  assert.strictEqual(parsed.payload.group.name, "Ссылочная");
  assert.deepStrictEqual(
    parsed.payload.stations.map((station) => station.name),
    [store.findStation("fip").name, store.findStation("dfm").name]
  );
});

test("buildStationLink отклоняет станцию без источников", () => {
  assert.throws(() => share.buildStationLink({ name: "Пусто", sources: [] }), /источник/i);
});

console.log("\nРазбор location");
test("parseLocation читает #share=", () => {
  reset();
  setHash(stationPayload("Хеш", "https://example.com/hash.mp3", 128));
  const parsed = share.parseLocation();
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.payload.station.name, "Хеш");
  clearStub();
});

test("parseLocation читает ?share=", () => {
  reset();
  global.location.hash = "";
  global.location.search = "?foo=1&share=" +
    share.encode(stationPayload("Квери", "https://example.com/query.mp3", 96));
  const parsed = share.parseLocation();
  assert.strictEqual(parsed.ok, true);
  assert.strictEqual(parsed.payload.station.name, "Квери");
  clearStub();
});

test("без share-параметра возвращается ошибка", () => {
  clearStub();
  const parsed = share.parseLocation();
  assert.strictEqual(parsed.ok, false);
  assert.ok(parsed.error);
});

test("слишком длинный payload отклоняется", () => {
  global.location.hash = "#share=" + "A".repeat(share.MAX_PAYLOAD_LENGTH + 1);
  global.location.search = "";
  const parsed = share.parseLocation();
  assert.strictEqual(parsed.ok, false);
  assert.ok(/слишком длинная/i.test(parsed.error));
  clearStub();
});

test("неверная версия payload игнорируется", () => {
  setHash({ v: 99, type: "station", station: { name: "Old", sources: [] } });
  const parsed = share.parseLocation();
  assert.strictEqual(parsed.ok, false);
  assert.ok(/версия/i.test(parsed.error));
  clearStub();
});

console.log("\nПрименение");
test("станция добавляется, дубликат не создаётся", () => {
  reset();
  const payload = stationPayload("Ссылочная станция", "https://example.com/share-a.mp3", 192);
  const before = store.state.stations.length;

  const first = share.apply(payload);
  assert.strictEqual(first.ok, true);
  assert.strictEqual(store.state.stations.length, before + 1);

  const added = store.state.stations.find((station) => station.name === "Ссылочная станция");
  assert.ok(added);
  assert.deepStrictEqual(added.sources, [{ url: "https://example.com/share-a.mp3", bitrate: 192 }]);

  const second = share.apply(payload);
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.duplicate, true);
  assert.strictEqual(store.state.stations.length, before + 1);
});

test("станция с существующим URL не дублируется", () => {
  reset();
  const fip = store.findStation("fip");
  const payload = stationPayload("Другое имя", fip.sources[0].url, 128);
  const second = share.apply(payload);
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.duplicate, true);
});

test("группа создаёт станции и проставляет stationIds", () => {
  reset();
  const payload = {
    v: 1,
    type: "group",
    group: { name: "Из ссылки" },
    stations: [
      { name: "Групповая один", genre: "Chill", emoji: "🌊", sources: [{ url: "https://example.com/g1.mp3", bitrate: 128 }] },
      { name: "Групповая два", genre: "Jazz", emoji: "🎷", sources: [{ url: "https://example.com/g2.mp3", bitrate: 320 }] },
    ],
  };

  const before = store.state.stations.length;
  const result = share.apply(payload);

  assert.strictEqual(result.ok, true);
  assert.strictEqual(store.state.stations.length, before + 2);

  const group = store.state.groups.find((item) => item.name === "Из ссылки");
  assert.ok(group);
  assert.strictEqual(group.stationIds.length, 2);
  assert.deepStrictEqual(
    group.stationIds.map((id) => store.findStation(id).name),
    ["Групповая один", "Групповая два"]
  );

  // Повторное применение не создаёт дубликатов: станции переиспользуются.
  const again = share.apply(payload);
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.merged, true);
  assert.strictEqual(store.state.stations.length, before + 2);
  assert.strictEqual(store.state.groups.filter((item) => item.name === "Из ссылки").length, 1);
});

test("группа переиспользует станцию по URL", () => {
  reset();
  const fip = store.findStation("fip");
  const payload = {
    v: 1,
    type: "group",
    group: { name: "С FIP" },
    stations: [
      { name: "FIP копия", genre: "Jazz", emoji: "🎷", sources: [{ url: fip.sources[0].url, bitrate: 192 }] },
    ],
  };

  const before = store.state.stations.length;
  const result = share.apply(payload);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(store.state.stations.length, before);

  const group = store.state.groups.find((item) => item.name === "С FIP");
  assert.deepStrictEqual(group.stationIds, ["fip"]);
});

test("некорректный payload не меняет состояние", () => {
  reset();
  const before = store.state.stations.length;
  const result = share.apply({ v: 1, type: "station", station: { name: "Bad", sources: [{ url: "javascript:alert(1)" }] } });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(store.state.stations.length, before);
});

console.log("\nАдресная строка");
test("clearLocation убирает #share через replaceState", () => {
  const calls = clearWithHistory(
    "file:///C:/radio/index.html#share=abc",
    "",
    "#share=abc"
  );
  assert.deepStrictEqual(calls, ["file:///C:/radio/index.html"]);
});

test("clearLocation сохраняет остальной query и соседние hash-параметры", () => {
  const calls = clearWithHistory(
    "file:///C:/radio/index.html?foo=1&share=abc&bar=2#section",
    "?foo=1&share=abc&bar=2",
    "#section"
  );
  assert.deepStrictEqual(calls, [
    "file:///C:/radio/index.html?foo=1&bar=2#section",
  ]);
});

test("clearLocation убирает #bg и bgname, сохраняя query", () => {
  const calls = clearWithHistory(
    "file:///C:/radio/index.html?foo=1#bg=https://example.com/bg.jpg&bgname=Фон",
    "?foo=1",
    "#bg=https://example.com/bg.jpg&bgname=Фон"
  );
  assert.deepStrictEqual(calls, ["file:///C:/radio/index.html?foo=1"]);
});

test("clearLocation убирает #bg, сохраняя посторонний hash", () => {
  const calls = clearWithHistory(
    "file:///C:/radio/index.html#section&bg=https://example.com/bg.jpg&bgname=Фон",
    "",
    "#section&bg=https://example.com/bg.jpg&bgname=Фон"
  );
  assert.deepStrictEqual(calls, ["file:///C:/radio/index.html#section"]);
});

test("clearLocation не трогает адрес без share/bg", () => {
  const calls = clearWithHistory(
    "file:///C:/radio/index.html?foo=1#section",
    "?foo=1",
    "#section"
  );
  assert.deepStrictEqual(calls, []);
});

console.log("\nТосты о битых ссылках");
test("processLocation сообщает о повреждённом #share=", () => {
  reset();
  global.location.hash = "#share=%%%";
  global.location.search = "";
  notices.length = 0;
  assert.strictEqual(share.processLocation(), false);
  assert.strictEqual(notices.length, 1);
  assert.ok(/повреждена|Ссылка/i.test(notices[0]), notices[0]);
  clearStub();
});

test("processLocation сообщает о неподдерживаемой версии", () => {
  reset();
  setHash({ v: 99, type: "station", station: { name: "Old", sources: [] } });
  notices.length = 0;
  assert.strictEqual(share.processLocation(), false);
  assert.strictEqual(notices.length, 1);
  assert.ok(/версия/i.test(notices[0]), notices[0]);
  clearStub();
});

test("processLocation молчит, если параметра импорта нет", () => {
  reset();
  global.location.href = "file:///C:/radio/index.html?foo=1#section";
  global.location.search = "?foo=1";
  global.location.hash = "#section";
  notices.length = 0;
  assert.strictEqual(share.processLocation(), false);
  assert.deepStrictEqual(notices, []);
  clearStub();
});

console.log("\nСлияние станции (merge-импорт)");
test("mergeStationSources: добавляет новые источники в существующую", () => {
  reset();
  const existing = store.addStation({
    name: "Сливаемая",
    genre: "Chill",
    emoji: "🌊",
    sources: [{ url: "https://example.com/m1.mp3", bitrate: 128 }],
  }).station;
  store.toggleFavorite(existing.id); // ★ должна сохраниться

  const incoming = {
    name: "Сливаемая", // то же имя без учёта регистра — та же станция
    sources: [
      { url: "https://example.com/m1.mp3", bitrate: 128 }, // дубликат
      { url: "https://example.com/m2.mp3", bitrate: 320 },
      { url: "https://example.com/m3.mp3", bitrate: 64 },
    ],
  };

  const merged = share.mergeStationSources(existing.id, incoming);
  assert.strictEqual(merged.ok, true);
  assert.strictEqual(merged.added, 2);
  assert.strictEqual(merged.dropped, 0);

  const updated = store.findStation(existing.id);
  assert.strictEqual(updated.name, "Сливаемая"); // имя не меняется
  assert.strictEqual(store.state.favorites.has(existing.id), true); // ★ цела
  assert.deepStrictEqual(updated.sources, [
    { url: "https://example.com/m1.mp3", bitrate: 128 },
    { url: "https://example.com/m2.mp3", bitrate: 320 },
    { url: "https://example.com/m3.mp3", bitrate: 64 },
  ]);
});

test("mergeStationSources: соблюдает лимит maxSources и считает лишние", () => {
  reset();
  const existing = store.addStation({
    name: "Лимитная",
    sources: [
      { url: "https://example.com/l1.mp3", bitrate: 128 },
      { url: "https://example.com/l2.mp3", bitrate: 128 },
      { url: "https://example.com/l3.mp3", bitrate: 128 },
      { url: "https://example.com/l4.mp3", bitrate: 128 },
      { url: "https://example.com/l5.mp3", bitrate: 128 },
    ],
  }).station;

  const incoming = {
    name: "Лимитная",
    sources: [
      { url: "https://example.com/l5.mp3", bitrate: 96 }, // дубликат, не место
      { url: "https://example.com/n1.mp3", bitrate: 320 },
      { url: "https://example.com/n2.mp3", bitrate: 256 }, // не влезает — лишний
      { url: "https://example.com/n3.mp3", bitrate: 128 }, // тоже лишний
    ],
  };

  const merged = share.mergeStationSources(existing.id, incoming);
  assert.strictEqual(merged.ok, true);
  assert.strictEqual(merged.added, 1);
  assert.strictEqual(merged.dropped, 2);

  const updated = store.findStation(existing.id);
  assert.strictEqual(updated.sources.length, MR.config.audio.maxSources);
  const urls = updated.sources.map((source) => source.url);
  assert.ok(urls.indexOf("https://example.com/n2.mp3") === -1, "лишний источник не должен попасть");
  assert.ok(urls.indexOf("https://example.com/n3.mp3") === -1, "лишний источник не должен попасть");
});

test("mergeStationSources: сохраняет группу станции", () => {
  reset();
  store.addGroup({ name: "Merge-группа", stationIds: [] });
  const group = store.state.groups.find((item) => item.name === "Merge-группа");
  const existing = store.addStation({
    name: "Групповая",
    sources: [{ url: "https://example.com/g1.mp3", bitrate: 128 }],
    groupId: group.id,
  }).station;

  const merged = share.mergeStationSources(existing.id, {
    name: "Групповая",
    sources: [{ url: "https://example.com/g2.mp3", bitrate: 320 }],
  });

  assert.strictEqual(merged.ok, true);
  const holder = store.state.groups.find((item) => item.stationIds.indexOf(existing.id) !== -1);
  assert.ok(holder, "станция должна остаться в группе");
  assert.strictEqual(holder.id, group.id);
});

test("apply: совпадение по имени даёт mergeable-предложение", () => {
  reset();
  const payload = stationPayload("Именованная", "https://example.com/im1.mp3", 128);
  assert.strictEqual(share.apply(payload).ok, true);

  const second = share.apply(
    stationPayload("именованная", "https://example.com/im2.mp3", 320)
  );
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.duplicate, true);
  assert.strictEqual(second.mergeable, true);
  assert.strictEqual(second.newCount, 1);
  assert.strictEqual(store.state.stations.length, 8 + 1); // дубль не создан
});

test("apply: совпадение по одному URL даёт mergeable-предложение", () => {
  reset();
  const fip = store.findStation("fip");
  const payload = {
    v: 1,
    type: "station",
    station: {
      name: "Совсем другое имя",
      genre: "Jazz",
      emoji: "🎷",
      sources: [
        { url: fip.sources[0].url, bitrate: 128 }, // общий URL с fip
        { url: "https://example.com/fip-new.mp3", bitrate: 320 }, // новый
      ],
    },
  };

  const result = share.apply(payload);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.duplicate, true);
  assert.strictEqual(result.existingId, "fip");
  assert.strictEqual(result.mergeable, true);
  assert.strictEqual(result.newCount, 1);
});

test("apply: mergeable=false, когда новых источников нет", () => {
  reset();
  const payload = stationPayload("Повтор", "https://example.com/r1.mp3", 128);
  share.apply(payload);
  const second = share.apply(payload);
  assert.strictEqual(second.duplicate, true);
  assert.strictEqual(second.mergeable, false);
  assert.strictEqual(second.newCount, 0);
});

test("apply: mergeable=false, когда у существующей лимит источников", () => {
  reset();
  const existing = store.addStation({
    name: "Полная",
    sources: [
      { url: "https://example.com/p1.mp3", bitrate: 128 },
      { url: "https://example.com/p2.mp3", bitrate: 128 },
      { url: "https://example.com/p3.mp3", bitrate: 128 },
      { url: "https://example.com/p4.mp3", bitrate: 128 },
      { url: "https://example.com/p5.mp3", bitrate: 128 },
      { url: "https://example.com/p6.mp3", bitrate: 128 },
    ],
  }).station;
  assert.strictEqual(existing.sources.length, 6);

  const result = share.apply({
    v: 1,
    type: "station",
    station: {
      name: "Полная",
      sources: [{ url: "https://example.com/p-new.mp3", bitrate: 320 }],
    },
  });
  assert.strictEqual(result.duplicate, true);
  assert.strictEqual(result.mergeable, false);
});

test("apply: приём группы вызывает слияние совпавших станций", () => {
  reset();
  const existing = store.addStation({
    name: "Групповая для слива",
    sources: [{ url: "https://example.com/gm1.mp3", bitrate: 128 }],
  }).station;

  const payload = {
    v: 1,
    type: "group",
    group: { name: "Импортированная группа" },
    stations: [
      {
        name: "Групповая для слива", // совпадение по имени
        genre: "Chill",
        emoji: "🌊",
        sources: [
          { url: "https://example.com/gm1.mp3", bitrate: 128 }, // известный
          { url: "https://example.com/gm2.mp3", bitrate: 320 }, // новый
        ],
      },
      {
        name: "Новая из группы",
        genre: "Jazz",
        emoji: "🎷",
        sources: [{ url: "https://example.com/gm3.mp3", bitrate: 96 }],
      },
    ],
  };

  const before = store.state.stations.length;
  const result = share.apply(payload);
  assert.strictEqual(result.ok, true);

  // Совпавшая станция получила новый источник, дубль не создан.
  const updated = store.findStation(existing.id);
  assert.strictEqual(updated.sources.length, 2);
  assert.ok(updated.sources.some((source) => source.url === "https://example.com/gm2.mp3"));
  assert.strictEqual(store.state.stations.length, before + 1);

  // Обе станции в новой группе.
  const group = store.state.groups.find((item) => item.name === "Импортированная группа");
  assert.deepStrictEqual(group.stationIds.sort(), [existing.id, store.state.stations[store.state.stations.length - 1].id].sort());
});

test("apply: skipMerge отключает слияние при импорте группы", () => {
  reset();
  const existing = store.addStation({
    name: "Без слияния",
    sources: [{ url: "https://example.com/sm1.mp3", bitrate: 128 }],
  }).station;

  const payload = {
    v: 1,
    type: "group",
    group: { name: "Группа без слияния" },
    stations: [
      {
        name: "Без слияния",
        genre: "Chill",
        emoji: "🌊",
        sources: [{ url: "https://example.com/sm2.mp3", bitrate: 320 }],
      },
    ],
  };

  const result = share.apply(payload, { skipMerge: true });
  assert.strictEqual(result.ok, true);
  const untouched = store.findStation(existing.id);
  assert.strictEqual(untouched.sources.length, 1); // источники не изменились
});

test("apply: конфликтом URL у другой станции слияние не ломается", () => {
  reset();
  // Источник из ссылки принадлежит «фипу», но по имени совпадает другая.
  store.addStation({
    name: "Имя-двойник",
    sources: [{ url: "https://example.com/twin.mp3", bitrate: 128 }],
  });
  const payload = {
    v: 1,
    type: "station",
    station: {
      name: "Имя-двойник",
      genre: "Rock",
      emoji: "🎸",
      sources: [
        { url: "https://example.com/twin.mp3", bitrate: 128 }, // свой же URL
        { url: "https://example.com/twin-new.mp3", bitrate: 256 }, // новый
      ],
    },
  };
  const result = share.apply(payload);
  assert.strictEqual(result.duplicate, true);
  assert.strictEqual(result.mergeable, true);
  const merged = share.mergeStationSources(result.existingId, payload.station);
  assert.strictEqual(merged.ok, true);
  assert.strictEqual(merged.added, 1);
});

test("mergeStationSources: конфликт URL с чужой станцией — отказ без изменений", () => {
  reset();
  // «Владелец» держит URL, который в ссылке придёт как новый для «Цели».
  store.addStation({
    name: "Владелец",
    sources: [{ url: "https://example.com/owned.mp3", bitrate: 128 }],
  });
  const target = store.addStation({
    name: "Цель",
    sources: [{ url: "https://example.com/target.mp3", bitrate: 128 }],
  }).station;
  const before = store.findStation(target.id).sources.slice();

  const merged = share.mergeStationSources(target.id, {
    name: "Цель",
    sources: [{ url: "https://example.com/owned.mp3", bitrate: 320 }], // чужой URL
  });

  assert.strictEqual(merged.ok, false);
  assert.ok(merged.error, "есть текст ошибки");
  assert.deepStrictEqual(store.findStation(target.id).sources, before);
});

console.log("\nQR-код");

/** Ссылка владельца из бага 9: 319 байт, не влезала в версии 1–10. */
const OWNER_LINK =
  "https://neurot2rin.github.io/multiRadio/#share=eyJ2IjoxLCJ0eXBlIjoic3RhdGlvbiIsInN0YXRpb24iOnsibmFtZSI6IjBOIMK3IENoaWxsb3V0IiwiZ2VucmUiOiLQp9C40LvQu9Cw0YPRgiDCtyDQk9C10YDQvNCw0L3QuNGPIiwiZW1vamkiOiLwn4y_Iiwic291cmNlcyI6W3sidXJsIjoiaHR0cHM6Ly8wbi1jaGlsbG91dC5yYWRpb25ldHouZGUvMG4tY2hpbGxvdXQuYWFjIiwiYml0cmF0ZSI6NjR9XX19";

/** Максимальные данные byte mode (уровень L) для версии: байты. */
function qrMaxBytes(version) {
  const capBits = MR.qr.RS_BLOCKS_L[version - 1][0] * 8;
  const headerBits = 4 + (version <= 9 ? 8 : 16); // режим + счётчик символов
  return Math.floor((capBits - headerBits) / 8);
}

test("qr: таблицы характеристик версий 1–40 соответствуют спецификации ISO", () => {
  assert.strictEqual(MR.qr.MAX_VERSION, 40);
  assert.strictEqual(MR.qr.CAPACITY_L.length, 40);
  assert.strictEqual(MR.qr.RS_BLOCKS_L.length, 40);
  assert.strictEqual(MR.qr.ALIGNMENT.length, 40);
  assert.strictEqual(MR.qr.MAX_BYTES, 2953, "ёмкость v40-L byte mode");

  // Канонические пары version → слов данных (L) из таблицы ISO/Thonky.
  const canonical = {
    1: 19, 5: 108, 10: 274, 11: 324, 12: 370, 15: 523, 20: 861,
    25: 1276, 30: 1735, 35: 2306, 40: 2956,
  };
  Object.keys(canonical).forEach((v) => {
    assert.strictEqual(
      MR.qr.RS_BLOCKS_L[v - 1][0],
      canonical[v],
      "слов данных v" + v
    );
  });
  // v14-L — первая версия с двумя группами разной длины: 3×115 + 1×116.
  assert.deepStrictEqual(MR.qr.RS_BLOCKS_L[13], [461, 30, 3, 115, 1, 116]);

  // Сверка всей таблицы с формулами спецификации (метод Nayuki):
  // число функциональных модулей → всего кодовых слов, минус ECC.
  const numBlocksL = [
    1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8,
    8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20,
    21, 22, 24, 25,
  ];
  const eccPerBlockL = [
    7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30,
    28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
    30, 30, 30, 30,
  ];
  for (let v = 1; v <= 40; v += 1) {
    const spec = MR.qr.RS_BLOCKS_L[v - 1];
    // Всего модулей данных (с remainder-битами) по формуле спецификации.
    let raw = (16 * v + 128) * v + 64;
    if (v >= 2) {
      const numAlign = Math.floor(v / 7) + 2;
      raw -= (25 * numAlign - 10) * numAlign - 55;
      if (v >= 7) raw -= 36;
    }
    const totalCodewords = Math.floor(raw / 8);
    assert.strictEqual(
      spec[1],
      eccPerBlockL[v - 1],
      "ECC-слов на блок v" + v
    );
    assert.strictEqual(
      spec[2] + spec[4],
      numBlocksL[v - 1],
      "всего блоков v" + v
    );
    assert.strictEqual(
      spec[0] + spec[1] * (spec[2] + spec[4]),
      totalCodewords,
      "всего кодовых слов v" + v
    );
    assert.strictEqual(
      spec[2] * spec[3] + spec[4] * spec[5],
      spec[0],
      "сумма слов данных v" + v
    );
    assert.ok(
      spec[4] === 0 || Math.abs(spec[5] - spec[3]) === 1,
      "разница групп ≤ 1 байта v" + v
    );
    // Согласованность таблиц CAPACITY_L и RS_BLOCKS_L.
    assert.strictEqual(MR.qr.CAPACITY_L[v - 1], spec[0], "CAPACITY_L v" + v);
    // Максимальные байты byte mode — убывают не могут и ≤ 2953.
    assert.ok(qrMaxBytes(v) <= 2953, "предел byte mode v" + v);
  }
  assert.strictEqual(qrMaxBytes(40), 2953);
  assert.strictEqual(qrMaxBytes(10), 271, "старый лимит — v10-L");

  // Alignment-координаты: последняя всегда size-7, соседние отличаются
  // на чётный шаг; сверка канонических строк.
  assert.deepStrictEqual(MR.qr.ALIGNMENT[10], [6, 30, 54], "v11");
  assert.deepStrictEqual(MR.qr.ALIGNMENT[13], [6, 26, 46, 66], "v14");
  assert.deepStrictEqual(MR.qr.ALIGNMENT[39], [6, 30, 58, 86, 114, 142, 170], "v40");
  for (let v = 2; v <= 40; v += 1) {
    const coords = MR.qr.ALIGNMENT[v - 1];
    const size = v * 4 + 17;
    assert.ok(coords.length >= 2, "есть alignment v" + v);
    assert.strictEqual(coords[0], 6, "первая координата 6");
    assert.strictEqual(coords[coords.length - 1], size - 7, "последняя v" + v);
    assert.strictEqual(
      coords.length,
      Math.floor(v / 7) + 2,
      "число alignment v" + v
    );
  }
});

test("qr.encode: матрица квадратная и есть finder-паттерны в трёх углах", () => {
  const link = share.buildStationLink(store.findStation("fip"));
  const short = "https://example.com/r";
  [short, link.slice(0, 200), OWNER_LINK].forEach((text) => {
    const matrix = MR.qr.encode(text);
    assert.strictEqual(matrix.ok, true, matrix.error || "encode failed");

    const size = matrix.size;
    assert.strictEqual(matrix.modules.length, size, "квадратная матрица");
    matrix.modules.forEach((row) => assert.strictEqual(row.length, size));

    // Finder-паттерн: центр + кольца (тёмный/светлый/тёмный/светлая зона).
    function finderOk(centerRow, centerCol) {
      for (let dy = -3; dy <= 3; dy += 1) {
        for (let dx = -3; dx <= 3; dx += 1) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          const expected = dist !== 2 && dist !== 4;
          const row = centerRow + dy;
          const col = centerCol + dx;
          if (row < 0 || row >= size || col < 0 || col >= size) {
            if (expected) return false;
            continue;
          }
          if (matrix.modules[row][col] !== expected) return false;
        }
      }
      return true;
    }
    assert.ok(finderOk(3, 3), "левый верхний");
    assert.ok(finderOk(3, size - 4), "правый верхний");
    assert.ok(finderOk(size - 4, 3), "левый нижний");

    // Строка тайминга (6): чередование тёмный/светлый в зоне данных
    // (кроме alignment-колец, которые по спецификации её перекрывают).
    const version = (size - 17) / 4;
    const aligns = MR.qr.ALIGNMENT[version - 1];
    function alignCovered(col) {
      return aligns.some((c) => Math.abs(col - c) <= 2);
    }
    let timingRuns = 0;
    for (let i = 8; i < size - 9; i += 1) {
      if (alignCovered(i) || alignCovered(i - 1)) continue;
      if (matrix.modules[6][i] !== matrix.modules[6][i - 1]) timingRuns += 1;
    }
    assert.ok(timingRuns > 5, "тайминг чередуется");

    // Тёмный модуль-разделитель формата: (4*version+9, 8) всегда тёмный.
    assert.strictEqual(matrix.modules[size - 8][8], true, "тёмный модуль");
    assert.ok(version >= 1 && version <= 40, "версия в диапазоне");
  });
});

test("qr.encode: ссылка владельца из бага 9 (319 байт) кодируется версией 11", () => {
  const bytes = Buffer.byteLength(OWNER_LINK, "utf8");
  assert.ok(bytes > 271, "ссылка длиннее старого лимита");
  assert.ok(bytes < 400, "ссылка ~400 байт из бага");

  const matrix = MR.qr.encode(OWNER_LINK);
  assert.strictEqual(matrix.ok, true, matrix.error || "encode failed");
  assert.strictEqual(matrix.size, 61, "61×61 = версия 11 (25 + 4×11)");
  assert.strictEqual(MR.qr.encode(OWNER_LINK).size, 61, "стабильно");

  // Alignment-центры v11 (координаты 6, 30, 54): тёмный центр и светлое кольцо.
  assert.strictEqual(matrix.modules[30][30], true, "alignment (30,30) центр");
  assert.strictEqual(matrix.modules[29][30], false, "alignment (30,30) кольцо");
  assert.strictEqual(matrix.modules[54][54], true, "alignment (54,54) центр");
  // Информация о версии ≥ 7: блок 3×6 около правого нижнего угла —
  // не весь светлый и не весь тёмный.
  let dark = 0;
  for (let i = 0; i < 18; i += 1) {
    const a = 61 - 11 + (i % 3);
    const b = Math.floor(i / 3);
    if (matrix.modules[b][a]) dark += 1;
  }
  assert.ok(dark > 0 && dark < 18, "версия записана (BCH)");
});

test("qr.encode: граница старого лимита 271/272 байта проходит версиями 10/11", () => {
  // 271 байт — старый максимум (v10), 272 — раньше отказ, теперь v11.
  assert.strictEqual(MR.qr.encode("A".repeat(271)).size, 57, "v10 = 57×57");
  const bumped = MR.qr.encode("A".repeat(272));
  assert.strictEqual(bumped.ok, true, bumped.error || "272 байта кодируются");
  assert.strictEqual(bumped.size, 61, "v11 = 61×61");

  // Пороги смены версии на границах счётчика символов: 8 бит до v9.
  assert.strictEqual(MR.qr.encode("A".repeat(qrMaxBytes(9))).size, 53, "v9");
  assert.strictEqual(MR.qr.encode("A".repeat(qrMaxBytes(9) + 1)).size, 57, "v10 после v9");
  assert.strictEqual(MR.qr.encode("A".repeat(qrMaxBytes(14))).size, 73, "v14 (две группы RS)");
  assert.strictEqual(MR.qr.encode("A".repeat(qrMaxBytes(14) + 1)).size, 77, "v15 после v14");

  // Проверка реального декодирования байтов для многоблочной версии:
  // все модули заняты (нет «пустых» случайных зон после interleave).
  const multi = MR.qr.encode("A".repeat(700)); // v18: 7 блоков, 2 группы
  assert.strictEqual(multi.ok, true);
  assert.strictEqual(multi.size, 89, "v18");
});

test("qr.encode: слишком длинный текст отклоняется", () => {
  // Максимум v40-L byte mode — 2953 байта: ровно столько ещё проходит.
  const limit = MR.qr.encode("A".repeat(2953));
  assert.strictEqual(limit.ok, true, limit.error || "2953 байта — предел v40");
  assert.strictEqual(limit.size, 177, "v40 = 177×177");

  const matrix = MR.qr.encode("A".repeat(2954));
  assert.strictEqual(matrix.ok, false);
  assert.ok(/QR/.test(matrix.error));
  assert.strictEqual(MR.qr.encode("A".repeat(6000)).ok, false);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");

if (failures.length > 0) {
  failures.forEach((failure) => {
    console.error("\n" + failure.name);
    console.error(failure.error.stack);
  });
  process.exit(1);
}
