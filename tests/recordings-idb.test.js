/**
 * tests/recordings-idb.test.js — архив записей с эмуляцией IndexedDB.
 * Запуск: node tests/recordings-idb.test.js
 *
 * Проверяет то, что не проверить в memory-fallback:
 *  - list() читает только метаданные и не трогает хранилище blobs;
 *  - get(id) возвращает запись с blob;
 *  - миграцию существующей базы версии 1 (blob внутри recordings);
 *  - поведение при QuotaExceededError (D3): ничего не удаляется
 *    автоматически, запись живёт в резервном слое памяти до перезагрузки
 *    и доступна для скачивания, повторное сохранение с выбором
 *    пользователя проходит без потерь;
 *  - оценку занятого объёма через navigator.storage.estimate().
 */
"use strict";

const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const DB_NAME = "multiradio:recordings";
const STORE = "recordings";
const BLOB_STORE = "blobs";
const servicePath = path.join(root, "js/services/recordings.js");

global.window = global;
require(path.join(root, "js/core/utils.js"));
require(path.join(root, "js/config/app.js"));

const MR = global.MR;

/* --- Минимальная эмуляция IndexedDB ------------------------------------ */

function makeError(name, message) {
  const error = new Error(message || name);
  error.name = name;
  if (name === "QuotaExceededError") error.code = 22;
  return error;
}

function FakeRequest() {
  this.result = undefined;
  this.error = null;
  this.onsuccess = null;
  this.onerror = null;
}

function cloneStore(store) {
  return {
    name: store.name,
    keyPath: store.keyPath,
    indexes: new Set(store.indexes),
    records: new Map(store.records),
  };
}

function cloneStores(stores) {
  const copy = new Map();
  stores.forEach(function (store, name) { copy.set(name, cloneStore(store)); });
  return copy;
}

function namesOf(stores) {
  return {
    contains: function (name) { return stores.has(name); },
    get length() { return stores.size; },
  };
}

function FakeIndexedDB() {
  this.databases = new Map();
  this.quotaBytes = Infinity;
  this.upgrades = [];
  this.stats = { blobGets: 0, blobPuts: 0, metaGets: 0, metaPuts: 0 };
}

FakeIndexedDB.prototype.open = function (name, version) {
  const fake = this;
  const request = new FakeRequest();

  queueMicrotask(function () {
    let record = fake.databases.get(name);
    const oldVersion = record ? record.version : 0;
    const targetVersion = version === undefined ? 1 : Number(version);

    if (!Number.isFinite(targetVersion) || targetVersion < 1) {
      request.error = makeError("TypeError");
      if (typeof request.onerror === "function") request.onerror({ target: request });
      return;
    }
    if (targetVersion < oldVersion) {
      request.error = makeError("VersionError");
      if (typeof request.onerror === "function") request.onerror({ target: request });
      return;
    }

    if (!record) {
      record = { name: name, version: 0, stores: new Map() };
      fake.databases.set(name, record);
    }

    const conn = makeConnection(fake, record);
    request.result = conn;

    if (targetVersion === oldVersion) {
      if (typeof request.onsuccess === "function") request.onsuccess({ target: request });
      return;
    }

    const working = cloneStores(record.stores);
    conn._stores = working;
    conn._upgrade = true;

    const tx = makeTransaction(
      conn, record, working, Array.from(working.keys()), "versionchange", true, targetVersion
    );
    request.transaction = tx;
    tx._onDone = function (ok, error) {
      if (ok) {
        if (typeof request.onsuccess === "function") request.onsuccess({ target: request });
      } else {
        request.error = error;
        if (typeof request.onerror === "function") request.onerror({ target: request });
      }
    };

    fake.upgrades.push({ name: name, oldVersion: oldVersion, newVersion: targetVersion });

    try {
      if (typeof request.onupgradeneeded === "function") {
        request.onupgradeneeded({
          oldVersion: oldVersion,
          newVersion: targetVersion,
          target: request,
        });
      }
    } catch (error) {
      abortTransaction(tx, error);
      return;
    }

    if (tx._pending === 0) {
      queueMicrotask(function () { completeTransaction(tx); });
    }
  });

  return request;
};

function makeConnection(fake, record) {
  const conn = {
    _fake: fake,
    _record: record,
    _stores: record.stores,
    _upgrade: false,
  };

  Object.defineProperty(conn, "objectStoreNames", {
    get: function () { return namesOf(conn._stores); },
  });

  conn.close = function () {};

  conn.createObjectStore = function (storeName, options) {
    if (!conn._upgrade) throw makeError("InvalidStateError");
    if (conn._stores.has(storeName)) throw makeError("ConstraintError");

    const store = {
      name: storeName,
      keyPath: options && options.keyPath ? options.keyPath : null,
      indexes: new Set(),
      records: new Map(),
    };
    conn._stores.set(storeName, store);

    return {
      name: storeName,
      keyPath: store.keyPath,
      indexNames: { contains: function (indexName) { return store.indexes.has(indexName); } },
      createIndex: function (indexName) {
        store.indexes.add(indexName);
        return {};
      },
    };
  };

  conn.transaction = function (names, mode) {
    if (conn._upgrade) throw makeError("InvalidStateError");
    const list = Array.isArray(names) ? names.slice() : [names];
    const working = new Map();

    list.forEach(function (storeName) {
      const store = conn._stores.get(storeName);
      if (!store) throw makeError("NotFoundError", "store " + storeName);
      working.set(storeName, cloneStore(store));
    });

    return makeTransaction(
      conn, record, working, list, mode || "readonly", false, record.version
    );
  };

  return conn;
}

function makeTransaction(conn, record, working, names, mode, upgrade, targetVersion) {
  const tx = {
    _fake: conn._fake,
    _conn: conn,
    _record: record,
    _working: working,
    _names: names,
    _mode: mode,
    _upgrade: upgrade,
    _targetVersion: targetVersion,
    _pending: 0,
    _finished: false,
    error: null,
    oncomplete: null,
    onabort: null,
    _onDone: null,
  };

  tx.objectStore = function (storeName) { return makeHandle(tx, storeName); };
  return tx;
}

function makeHandle(tx, storeName) {
  function getStore() {
    const store = tx._working.get(storeName);
    if (!store) throw makeError("NotFoundError", "store " + storeName);
    return store;
  }

  return {
    get name() { return storeName; },
    get indexNames() {
      return {
        contains: function (indexName) { return getStore().indexes.has(indexName); },
      };
    },
    createIndex: function (indexName) {
      getStore().indexes.add(indexName);
      return {};
    },
    put: function (value) {
      return enqueueOperation(tx, function (request) {
        putRecord(tx, getStore(), value, request);
      });
    },
    get: function (key) {
      return enqueueOperation(tx, function (request) {
        getRecord(tx, getStore(), key, request);
      });
    },
    getAll: function () {
      return enqueueOperation(tx, function (request) {
        const store = getStore();
        if (store.name === BLOB_STORE) tx._fake.stats.blobGets += 1;
        request.result = Array.from(store.records.values());
      });
    },
    delete: function (key) {
      return enqueueOperation(tx, function (request) {
        getStore().records.delete(key);
        request.result = undefined;
      });
    },
    clear: function () {
      return enqueueOperation(tx, function (request) {
        getStore().records.clear();
        request.result = undefined;
      });
    },
  };
}

function putRecord(tx, store, value, request) {
  const key = store.keyPath ? (value && value[store.keyPath]) : undefined;
  if (store.keyPath && (key === undefined || key === null)) {
    throw makeError("DataError");
  }

  // Квота считается по blob-хранилищу: метаданные крошечные.
  if (store.name === BLOB_STORE) {
    const quota = tx._fake.quotaBytes;
    if (Number.isFinite(quota)) {
      let total = 0;
      tx._working.forEach(function (other) {
        if (other.name !== BLOB_STORE) return;
        other.records.forEach(function (record, recordKey) {
          if (recordKey === key) return;
          total += (record && record.blob && record.blob.size) || 0;
        });
      });
      total += (value && value.blob && value.blob.size) || 0;
      if (total > quota) throw makeError("QuotaExceededError");
    }
    tx._fake.stats.blobPuts += 1;
  } else {
    tx._fake.stats.metaPuts += 1;
  }

  store.records.set(key, value);
  request.result = key;
}

function getRecord(tx, store, key, request) {
  if (store.name === BLOB_STORE) tx._fake.stats.blobGets += 1;
  else tx._fake.stats.metaGets += 1;
  request.result = store.records.get(key);
}

function enqueueOperation(tx, run) {
  const request = new FakeRequest();
  tx._pending += 1;

  queueMicrotask(function () {
    if (tx._finished) return;

    let error = null;
    try {
      run(request);
    } catch (caught) {
      error = caught;
    }
    tx._pending -= 1;

    if (error) {
      request.error = error;
      if (typeof request.onerror === "function") {
        try { request.onerror({ target: request }); } catch (ignored) { /* noop */ }
      }
      abortTransaction(tx, error);
      return;
    }

    if (typeof request.onsuccess === "function") {
      try {
        request.onsuccess({ target: request });
      } catch (caught) {
        abortTransaction(tx, caught);
        return;
      }
    }

    completeTransaction(tx);
  });

  return request;
}

function abortTransaction(tx, error) {
  if (tx._finished) return;
  tx._finished = true;
  tx.error = error || tx.error;

  if (tx._upgrade) {
    tx._conn._upgrade = false;
    tx._conn._stores = tx._record.stores;
  }

  if (typeof tx.onabort === "function") {
    try { tx.onabort({ target: tx }); } catch (ignored) { /* noop */ }
  }
  if (typeof tx._onDone === "function") tx._onDone(false, tx.error);
}

function completeTransaction(tx) {
  if (tx._finished || tx._pending > 0) return;
  tx._finished = true;

  if (tx._upgrade) {
    tx._record.stores = tx._working;
    tx._record.version = tx._targetVersion;
    tx._conn._stores = tx._record.stores;
    tx._conn._upgrade = false;
  } else {
    tx._names.forEach(function (storeName) {
      tx._record.stores.set(storeName, tx._working.get(storeName));
    });
    tx._conn._stores = tx._record.stores;
  }

  if (typeof tx.oncomplete === "function") {
    try { tx.oncomplete({ target: tx }); } catch (ignored) { /* noop */ }
  }
  if (typeof tx._onDone === "function") tx._onDone(true, null);
}

/* --- Загрузка сервиса с подменой окружения ------------------------------ */

function loadRecordings(fake, estimate) {
  global.indexedDB = fake;

  const navigatorStub = estimate
    ? { storage: { estimate: estimate } }
    : {};
  Object.defineProperty(global, "navigator", {
    value: navigatorStub,
    configurable: true,
    writable: true,
  });

  const resolved = require.resolve(servicePath);
  delete require.cache[resolved];
  require(servicePath);
  return MR.recordings;
}

function makeBlob(size) {
  return new Blob([new Uint8Array(size)], { type: "audio/webm" });
}

function seedLegacy(fake, entries) {
  const store = {
    name: STORE,
    keyPath: "id",
    indexes: new Set(["createdAt"]),
    records: new Map(),
  };
  entries.forEach(function (entry) { store.records.set(entry.id, entry); });
  fake.databases.set(DB_NAME, {
    name: DB_NAME,
    version: 1,
    stores: new Map([[STORE, store]]),
  });
}

/* --- Тесты --------------------------------------------------------------- */

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name: name, error: error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

async function main() {
  console.log("Архив записей: IndexedDB, лёгкий список, квота и миграция");

  await test("миграция v1→v2: старые записи с blob не пропадают", async function () {
    const fake = new FakeIndexedDB();
    const legacyBlob = makeBlob(4);
    seedLegacy(fake, [{
      id: "legacy-1",
      stationId: "fip",
      stationName: "FIP",
      title: "Старый эфир",
      createdAt: 1000,
      durationMs: 5000,
      mimeType: "audio/webm",
      size: 4,
      blob: legacyBlob,
    }]);

    const recordings = loadRecordings(fake, function () {
      return Promise.resolve({ usage: 2048, quota: 8192 });
    });

    assert.strictEqual(await recordings.supported(), true);
    assert.strictEqual(await recordings.isPersistent(), true);
    assert.strictEqual(fake.upgrades.length, 1);
    assert.strictEqual(fake.upgrades[0].oldVersion, 1);
    assert.strictEqual(fake.upgrades[0].newVersion, 2);

    const record = fake.databases.get(DB_NAME);
    assert.strictEqual(record.version, 2);
    assert.ok(record.stores.has(STORE));
    assert.ok(record.stores.has(BLOB_STORE));

    const storedMeta = record.stores.get(STORE).records.get("legacy-1");
    assert.strictEqual("blob" in storedMeta, false, "blob вынесен из метаданных");
    assert.strictEqual(storedMeta.stationName, "FIP");
    const storedBlob = record.stores.get(BLOB_STORE).records.get("legacy-1");
    assert.ok(storedBlob && storedBlob.blob && storedBlob.blob.size === 4);

    fake.stats.blobGets = 0;
    const items = await recordings.list();
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].title, "Старый эфир");
    assert.strictEqual("blob" in items[0], false);
    assert.strictEqual(fake.stats.blobGets, 0, "list() не читает blobs");

    const full = await recordings.get("legacy-1");
    assert.ok(full && full.blob);
    assert.strictEqual(full.blob.size, 4);
    assert.strictEqual(fake.stats.blobGets, 1, "get(id) читает blob");

    assert.deepStrictEqual(await recordings.getUsage(), {
      supported: true,
      usedBytes: 2048,
      quotaBytes: 8192,
    });
  });

  await test("свежая БД v2: list() без blob, get(id) с blob, rename без дубля", async function () {
    const fake = new FakeIndexedDB();
    const recordings = loadRecordings(fake, function () {
      return Promise.resolve({ usage: 300, quota: 9000 });
    });

    assert.strictEqual(await recordings.supported(), true);
    assert.strictEqual(await recordings.isPersistent(), true);

    const firstBlob = makeBlob(10);
    const secondBlob = makeBlob(20);
    const first = await recordings.save({
      stationName: "Первая",
      createdAt: 1000,
      durationMs: 1000,
      mimeType: "audio/webm",
      blob: firstBlob,
    });
    const second = await recordings.save({
      stationName: "Вторая",
      createdAt: 2000,
      durationMs: 2000,
      mimeType: "audio/webm",
      blob: secondBlob,
    });
    assert.strictEqual(first.ok, true);
    assert.strictEqual(first.persistent, true);
    assert.strictEqual(second.ok, true);

    fake.stats.blobGets = 0;
    const items = await recordings.list();
    assert.strictEqual(items.length, 2);
    assert.strictEqual(items[0].stationName, "Вторая", "свежие первыми");
    assert.strictEqual("blob" in items[0], false);
    assert.strictEqual("blob" in items[1], false);
    assert.strictEqual(fake.stats.blobGets, 0, "list() не читает blobs");

    const full = await recordings.get(second.entry.id);
    assert.strictEqual(full.blob, secondBlob);
    assert.strictEqual(full.size, 20);
    assert.strictEqual(fake.stats.blobGets, 1, "get(id) читает blob");

    const renamed = await recordings.rename(first.entry.id, "  Мой эфир  ");
    assert.strictEqual(renamed.ok, true);
    assert.strictEqual(renamed.entry.title, "Мой эфир");
    assert.strictEqual(renamed.entry.blob, firstBlob);
    assert.strictEqual((await recordings.list()).length, 2, "rename не создаёт дубль");
    assert.strictEqual((await recordings.get(first.entry.id)).title, "Мой эфир");

    assert.deepStrictEqual(await recordings.getUsage(), {
      supported: true,
      usedBytes: 300,
      quotaBytes: 9000,
    });
  });

  await test("QuotaExceededError (D3): автоудаления нет, запись живёт в памяти и скачивается", async function () {
    const fake = new FakeIndexedDB();
    const recordings = loadRecordings(fake);
    await recordings.isPersistent();

    const a = await recordings.save({ stationName: "A", createdAt: 1000, blob: makeBlob(100) });
    const b = await recordings.save({ stationName: "B", createdAt: 2000, blob: makeBlob(100) });
    const c = await recordings.save({ stationName: "C", createdAt: 3000, blob: makeBlob(100) });
    assert.strictEqual(a.ok, true);
    assert.strictEqual(b.ok, true);
    assert.strictEqual(c.ok, true);

    // Хранилище переполнено навсегда: даже после удаления не освобождается.
    fake.quotaBytes = 350;
    const quotaBlob = makeBlob(100);
    const d = await recordings.save({ stationName: "D", createdAt: 4000, blob: quotaBlob });

    // Контракт D3: без согласия ничего не удаляется.
    assert.strictEqual(d.ok, true, "запись принята в резервный слой");
    assert.strictEqual(d.persistent, false);
    assert.strictEqual(d.quota, true);
    assert.deepStrictEqual(d.removed, [], "автоудаления нет — removed пуст");

    // Все прежние записи по-прежнему читаются.
    const ids = (await recordings.list()).map(function (item) { return item.id; });
    assert.deepStrictEqual(ids, [d.entry.id, c.entry.id, b.entry.id, a.entry.id]);
    assert.ok((await recordings.get(a.entry.id)).blob, "самая старая запись цела");
    assert.strictEqual(await recordings.get("nope"), null);

    // Новый фрагмент доступен для скачивания: get() отдаёт blob.
    const saved = await recordings.get(d.entry.id);
    assert.ok(saved && saved.blob === quotaBlob, "фрагмент доступен для скачивания");
    assert.strictEqual(saved.size, 100);

    // Пометка «до перезагрузки» видна только у спасённой записи.
    assert.strictEqual(await recordings.isTemporary(d.entry.id), true);
    assert.strictEqual(await recordings.isTemporary(a.entry.id), false);
  });

  await test("QuotaExceededError (D3): обновление сохраняемой записи не удаляет чужие", async function () {
    const fake = new FakeIndexedDB();
    const recordings = loadRecordings(fake);
    await recordings.isPersistent();

    const u1 = await recordings.save({ id: "u1", stationName: "U1", createdAt: 1000, blob: makeBlob(100) });
    const u2 = await recordings.save({ id: "u2", stationName: "U2", createdAt: 2000, blob: makeBlob(100) });
    assert.strictEqual(u1.ok, true);
    assert.strictEqual(u2.ok, true);

    fake.quotaBytes = 200;
    const updated = await recordings.save({
      id: "u1",
      stationName: "U1",
      createdAt: 1000,
      title: "Обновлённая",
      blob: makeBlob(150),
    });

    // Обновление не влезло — но удалять u2 без согласия нельзя.
    assert.strictEqual(updated.ok, true);
    assert.strictEqual(updated.persistent, false);
    assert.strictEqual(updated.quota, true);
    assert.deepStrictEqual(updated.removed, []);

    const items = await recordings.list();
    assert.strictEqual(items.length, 2, "обе записи на месте");
    // Свежие первыми: u2 (2000) из IDB, u1 (1000) — из резервного слоя.
    assert.strictEqual(items[0].id, "u2");
    assert.strictEqual(items[1].id, "u1");
    assert.strictEqual(items[1].title, "Обновлённая", "резервный слой отдаёт обновление");
    const full = await recordings.get("u1");
    assert.strictEqual(full.blob.size, 150);
    assert.ok((await recordings.get("u2")).blob, "u2 не тронута");
  });

  await test("QuotaExceededError (D3): выбор пользователя — удалены выбранные, сохранение ок", async function () {
    const fake = new FakeIndexedDB();
    const recordings = loadRecordings(fake);
    await recordings.isPersistent();

    const f1 = await recordings.save({ id: "f1", createdAt: 1000, blob: makeBlob(100) });
    const f2 = await recordings.save({ id: "f2", createdAt: 2000, blob: makeBlob(100) });
    assert.strictEqual(f1.ok, true);
    assert.strictEqual(f2.ok, true);

    // Квота: влезает одна запись — после удаления f1 и f2 место освобождается.
    fake.quotaBytes = 150;
    const f3 = await recordings.save({ id: "f3", stationName: "Не влезает", createdAt: 3000, blob: makeBlob(100) });
    assert.strictEqual(f3.ok, true);
    assert.strictEqual(f3.quota, true, "фрагмент спасён в память");

    // Пользователь выбрал удалить f1 и f2 — сохранение повторяется.
    const retried = await recordings.saveWithRemovals(
      { id: "f3", stationName: "Не влезает", createdAt: 3000, blob: makeBlob(100) },
      ["f1", "f2"]
    );

    assert.strictEqual(retried.ok, true);
    assert.strictEqual(retried.persistent, true, "после освобождения запись легла в IDB");
    assert.strictEqual(retried.quota, undefined);
    assert.deepStrictEqual(retried.removed, ["f1", "f2"], "удалены именно выбранные");

    const ids = (await recordings.list()).map(function (item) { return item.id; });
    assert.deepStrictEqual(ids, ["f3"]);
    assert.strictEqual(await recordings.get("f1"), null);
    assert.strictEqual(await recordings.get("f2"), null);
    const full = await recordings.get("f3");
    assert.strictEqual(full.blob.size, 100);

    // Пометка «до перезагрузки» снята — запись теперь в IDB.
    assert.strictEqual(await recordings.isTemporary("f3"), false);
  });

  await test("QuotaExceededError (D3): постоянная квота — повтор с выбором тоже честен", async function () {
    const fake = new FakeIndexedDB();
    const recordings = loadRecordings(fake);
    await recordings.isPersistent();

    const g1 = await recordings.save({ id: "g1", createdAt: 1000, blob: makeBlob(100) });
    assert.strictEqual(g1.ok, true);

    // Квота остаётся переполненной навсегда (больше любого архива).
    fake.quotaBytes = 50;
    const blob = makeBlob(100);
    const g2 = await recordings.save({ id: "g2", createdAt: 2000, blob: blob });
    assert.strictEqual(g2.ok, true);
    assert.strictEqual(g2.quota, true);

    // Пользователь согласился удалить g1, но место не освободилось:
    // удаление выполнено (согласие было), фрагмент остаётся в памяти.
    const retried = await recordings.saveWithRemovals(
      { id: "g2", createdAt: 2000, blob: blob },
      ["g1"]
    );

    assert.strictEqual(retried.ok, true, "фрагмент не потерян");
    assert.strictEqual(retried.persistent, false, "в IDB не легло");
    assert.strictEqual(retried.quota, true);
    assert.deepStrictEqual(retried.removed, ["g1"], "выбранная запись удалена по согласию");

    assert.strictEqual(await recordings.get("g1"), null);
    const full = await recordings.get("g2");
    assert.strictEqual(full.blob, blob, "фрагмент доступен для скачивания");
    assert.strictEqual((await recordings.list()).length, 1);
  });

  await test("getUsage: navigator.storage.estimate недоступен/падает → supported:false", async function () {
    const withoutStorage = loadRecordings(new FakeIndexedDB(), null);
    assert.deepStrictEqual(await withoutStorage.getUsage(), {
      supported: false,
      usedBytes: 0,
      quotaBytes: 0,
    });

    const failing = loadRecordings(new FakeIndexedDB(), function () {
      return Promise.reject(new Error("denied"));
    });
    assert.deepStrictEqual(await failing.getUsage(), {
      supported: false,
      usedBytes: 0,
      quotaBytes: 0,
    });
  });

  console.log("");
  if (failures.length) {
    console.log("Провалено: " + failures.length + " из " + (passed + failures.length));
    failures.forEach(function (item) {
      console.error("\n" + item.name + "\n" + (item.error.stack || item.error));
    });
    process.exit(1);
  }

  console.log("Все проверки пройдены: " + passed + "/" + passed);
}

main().catch(function (error) {
  console.error(error.stack || error);
  process.exit(1);
});
