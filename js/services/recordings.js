/**
 * services/recordings.js — архив записей эфира в IndexedDB.
 *
 * Записи хранятся только в браузере пользователя: никуда не загружаются.
 * На `file://` IndexedDB может быть недоступен (SecurityError,
 * InvalidStateError, запрет на opaque origin). В этом случае модуль молча
 * переключается на массив в памяти: записи живут до перезагрузки страницы,
 * а `isPersistent()` возвращает `false`, чтобы UI показал подсказку.
 *
 * Схема базы (версия 2):
 *   recordings — метаданные записей ({ id, stationId, stationName, title,
 *                createdAt, durationMs, mimeType, size }) без blob;
 *   blobs      — сами фрагменты ({ id, blob }).
 * `list()` читает только метаданные, blob загружается по `get(id)`.
 * При обновлении с версии 1 старые записи с вложенным blob переносятся
 * в `blobs`, а метаданные остаются в `recordings`; старый формат
 * с вложенным `blob` всё ещё читается в `get()` как запасной вариант.
 *
 * Все операции возвращают Promise и не выбрасывают исключений наружу:
 * ошибки quota/abort/недоступного хранилища превращаются в результат.
 *
 * Переполнение квоты (D3): архив не чистится автоматически. Спасённая
 * при квоте запись живёт в резервном слое памяти (перезаписи по id), видна
 * в `list()`/`get()` до перезагрузки и скачивается как обычно. `save()`
 * возвращает `{ ok:true, persistent:false, quota:true, removed:[] }` —
 * по флагу `quota` UI показывает выбор «что удалить» и повторяет сохранение.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const utils = MR.utils;

  const DB_NAME = "multiradio:recordings";
  const DB_VERSION = 2;
  const STORE = "recordings";
  const BLOB_STORE = "blobs";
  const INDEX = "createdAt";
  /** Если open() молчит дольше — считаем IndexedDB недоступным. */
  const OPEN_TIMEOUT_MS = 2000;

  let dbPromise = null;
  let database = null;
  let persistent = false;
  let fallback = false;
  let memory = [];
  /**
   * Резервный слой при переполнении квоты (D3): записи, не легшие в IDB.
   * Читаются `list()`/`get()` первыми — как memory-fallback у localStorage,
   * чтобы свежесохранённый фрагмент сразу был виден и доступен для
   * скачивания. Перезагрузка страницу честно очищает слой.
   */
  let pending = new Map();
  /** id записей, спасённых при квоте: карточки помечаются «до перезагрузки». */
  let quotaIds = new Set();

  function markFallback() {
    fallback = true;
    persistent = false;
  }

  function byNewest(a, b) {
    return (Number(b && b.createdAt) || 0) - (Number(a && a.createdAt) || 0);
  }

  function isQuotaError(error) {
    if (!error) return false;
    return error.name === "QuotaExceededError" || error.code === 22;
  }

  /**
   * Метаданные записи без blob. Чистая функция для list() и хранилища
   * метаданных; размер берётся из size, а для старых записей — из blob.
   */
  function metadataOf(entry) {
    const source = entry || {};
    const blob = source.blob || null;

    return {
      id: String(source.id || utils.uid("rec")),
      stationId: String(source.stationId || ""),
      stationName: String(source.stationName || "Радио").slice(0, 80),
      title: String(source.title || "").replace(/\s+/g, " ").trim().slice(0, 80),
      createdAt: Number(source.createdAt) || Date.now(),
      durationMs: Math.max(0, Math.round(Number(source.durationMs) || 0)),
      mimeType: String(source.mimeType || "audio/webm"),
      size: Math.max(0, Math.round(Number(source.size) || (blob && blob.size) || 0)),
    };
  }

  /**
   * Приводит запись к единой схеме; id создаётся, если его не передали.
   * `title` — необязательное пользовательское имя записи (пусто = имя станции).
   */
  function normalize(entry) {
    const record = metadataOf(entry);
    record.blob = (entry && entry.blob) || null;
    return record;
  }

  /**
   * Переносит записи из версии 1 (blob внутри `recordings`) в новую схему.
   * Работает в транзакции upgrade; ошибка имени/квоты не должна терять
   * данные: старые записи с вложенным blob остаются читаемыми в get().
   */
  function migrateLegacy(transaction) {
    if (!transaction) return;

    let metaStore;
    let blobStore;
    try {
      metaStore = transaction.objectStore(STORE);
      blobStore = transaction.objectStore(BLOB_STORE);
    } catch (error) {
      return;
    }

    let request;
    try {
      request = metaStore.getAll();
    } catch (error) {
      return;
    }

    request.onsuccess = function () {
      const items = Array.isArray(request.result) ? request.result : [];
      items.forEach(function (item) {
        if (!item || !item.id) return;
        const key = String(item.id);

        if (item.blob) {
          try {
            blobStore.put({ id: key, blob: item.blob });
          } catch (error) {
            // Не смогли вынести blob — он останется в метаданных и прочтётся get().
          }
        }
        try {
          metaStore.put(metadataOf(item));
        } catch (error) {
          // Старая запись с вложенным blob остаётся рабочим запасным вариантом.
        }
      });
    };
  }

  function openDb() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise(function (resolve) {
      let settled = false;
      let timer = null;
      let request = null;

      function settle(value) {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        timer = null;
        resolve(value);
      }

      function fail() {
        markFallback();
        settle(null);
      }

      if (!global.indexedDB) {
        fail();
        return;
      }

      try {
        request = global.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (error) {
        fail();
        return;
      }

      // На файловом протоколе некоторые браузеры вообще не отвечают на open().
      timer = setTimeout(fail, OPEN_TIMEOUT_MS);

      request.onupgradeneeded = function (event) {
        try {
          const db = request.result;
          const transaction = request.transaction;
          const oldVersion = event && typeof event.oldVersion === "number" ? event.oldVersion : 0;
          const hadStore = Boolean(db.objectStoreNames && db.objectStoreNames.contains(STORE));

          if (!hadStore) {
            const store = db.createObjectStore(STORE, { keyPath: "id" });
            try {
              store.createIndex(INDEX, INDEX, { unique: false });
            } catch (error) {
              // Без индекса тоже можно жить: сортируем список после getAll().
            }
          } else if (transaction) {
            try {
              const store = transaction.objectStore(STORE);
              if (store.indexNames && !store.indexNames.contains(INDEX)) {
                store.createIndex(INDEX, INDEX, { unique: false });
              }
            } catch (error) {
              // Индекс необязателен.
            }
          }

          if (!db.objectStoreNames.contains(BLOB_STORE)) {
            db.createObjectStore(BLOB_STORE, { keyPath: "id" });
          }

          // Версия 1 хранила blob прямо в записи — переносим в blobs.
          if (hadStore && !(oldVersion >= 2)) {
            migrateLegacy(transaction);
          }
        } catch (error) {
          // Ошибку структуры/миграции транзакция зафиксирует через abort;
          // запрос open() завершится onerror и модуль уйдёт в память.
        }
      };

      request.onsuccess = function () {
        const db = request.result;

        if (settled) {
          // Уже ушли в fallback по таймауту — лишнее соединение закрываем.
          try { db.close(); } catch (error) { /* соединение уже закрыто */ }
          return;
        }

        try {
          db.onversionchange = function () {
            try { db.close(); } catch (error) { /* noop */ }
            database = null;
            dbPromise = null;
          };
        } catch (error) {
          // Старые реализации не дают повесить onversionchange — не критично.
        }

        database = db;
        persistent = true;
        settle(db);
      };

      request.onerror = fail;
      request.onblocked = fail;
    });

    return dbPromise;
  }

  /**
   * Открывает транзакцию по перечисленным хранилищам. Если хранилища нет —
   * work(null) работает с массивом в памяти.
   */
  function withTransaction(names, mode, work) {
    return openDb().then(function (db) {
      if (!db) return work(null);

      let transaction;
      try {
        transaction = db.transaction(names, mode);
      } catch (error) {
        markFallback();
        return work(null);
      }

      return work(transaction);
    });
  }

  function memoryList() {
    const merged = memory.map(metadataOf);
    pending.forEach(function (record) {
      // Запись из резерва квоты перекрывает одноимённую в памяти.
      const index = merged.findIndex(function (item) { return item.id === record.id; });
      if (index !== -1) merged.splice(index, 1);
      merged.push(metadataOf(record));
    });
    return merged.sort(byNewest);
  }

  function memoryGet(key) {
    if (pending.has(key)) return Object.assign({}, pending.get(key));
    const found = memory.find(function (item) { return item.id === key; });
    if (!found) return null;
    return Object.assign({}, found);
  }

  /** Сохранение в одной транзакции: метаданные + blob. */
  function saveOnce(record) {
    return withTransaction([STORE, BLOB_STORE], "readwrite", function (transaction) {
      if (!transaction) {
        // В памяти сохраняем по id: повторное сохранение (например, rename)
        // обновляет запись, а не создаёт дубль.
        memory = memory.filter(function (item) { return item.id !== record.id; });
        memory.push(record);
        return { ok: true, entry: record, persistent: false };
      }

      return new Promise(function (resolve) {
        let settled = false;
        let requestError = null;

        function settle(result) {
          if (settled) return;
          settled = true;
          resolve(result);
        }

        function onRequestError(event) {
          const target = event && event.target;
          if (target && target.error) requestError = target.error;
        }

        function abortResult(error) {
          const source = error || requestError;
          const name = (source && source.name) || "abort";
          return {
            ok: false,
            error: name,
            quota: isQuotaError(error) || isQuotaError(requestError),
            entry: record,
          };
        }

        transaction.oncomplete = function () {
          settle({ ok: true, entry: record, persistent: true });
        };

        transaction.onabort = function () {
          settle(abortResult(transaction.error));
        };

        try {
          const metaRequest = transaction.objectStore(STORE).put(metadataOf(record));
          metaRequest.onerror = onRequestError;
          const blobRequest = transaction.objectStore(BLOB_STORE).put({
            id: record.id,
            blob: record.blob,
          });
          blobRequest.onerror = onRequestError;
        } catch (error) {
          settle(abortResult(error));
        }
      });
    }).catch(function (error) {
      return {
        ok: false,
        error: (error && error.name) || "error",
        quota: isQuotaError(error),
        entry: record,
      };
    });
  }

  /**
   * Спасение записи в резервный слой при переполнении (D3): не легший в IDB
   * фрагмент остаётся доступен для скачивания до перезагрузки. Повторное
   * сохранение с тем же id обновляет запись, а не создаёт дубль.
   */
  function parkRecord(record) {
    pending.set(record.id, record);
    quotaIds.add(record.id);
  }

  /**
   * Сохранение фрагмента. Результат: { ok, entry?, error?, quota?, removed }.
   *
   * При QuotaExceededError (D3) ничего не удаляется: запись паркуется в
   * резервный слой памяти и возвращается
   * `{ ok:true, persistent:false, quota:true, removed:[] }` — UI предлагает
   * пользователю выбор, что удалить, и повторяет сохранение. `removed` —
   * записи, удалённые при повторе по явному выбору пользователя.
   */
  function save(entry) {
    const record = normalize(entry);

    if (!record.blob || !record.blob.size) {
      return Promise.resolve({ ok: false, error: "empty" });
    }

    return saveOnce(record).then(function (result) {
      if (result.ok) {
        // Легло в IDB — резерв и пометка квоты не нужны (например, повторное
        // сохранение после выбора пользователя).
        pending.delete(record.id);
        quotaIds.delete(record.id);
        return result;
      }

      if (result.quota) {
        parkRecord(record);
        return {
          ok: true,
          entry: record,
          persistent: false,
          quota: true,
          removed: [],
        };
      }

      return result;
    });
  }

  /** Список записей (только метаданные, без blob), свежие первыми. */
  function list() {
    return withTransaction([STORE], "readonly", function (transaction) {
      if (!transaction) return memoryList();

      return new Promise(function (resolve) {
        let request;
        try {
          request = transaction.objectStore(STORE).getAll();
        } catch (error) {
          resolve(memoryList());
          return;
        }

        request.onsuccess = function () {
          const items = Array.isArray(request.result) ? request.result : [];
          const merged = items.map(metadataOf);
          // Записи, спасённые при квоте, читаются первыми (как у localStorage:
          // при переполнении новое значение видно сразу).
          pending.forEach(function (record) {
            const index = merged.findIndex(function (item) { return item.id === record.id; });
            if (index !== -1) merged.splice(index, 1);
            merged.push(metadataOf(record));
          });
          resolve(merged.sort(byNewest));
        };

        request.onerror = function () {
          markFallback();
          resolve(memoryList());
        };
      });
    }).catch(function () {
      return memoryList();
    });
  }

  /** Одна запись по id (с blob) или null. */
  function get(id) {
    const key = String(id);

    return withTransaction([STORE, BLOB_STORE], "readonly", function (transaction) {
      if (!transaction) return memoryGet(key);

      // Спасённая при квоте запись отдаётся из резерва — в IDB её нет.
      if (pending.has(key)) return memoryGet(key);

      return new Promise(function (resolve) {
        let meta = null;
        let blobEntry = null;
        let pending = 2;
        let done = false;

        function finish() {
          if (done || pending > 0) return;
          done = true;
          if (!meta) {
            resolve(null);
            return;
          }

          const record = metadataOf(meta);
          // Запасной путь для старых записей: blob мог остаться в метаданных.
          const blob = (blobEntry && blobEntry.blob) || meta.blob || null;
          if (blob) record.blob = blob;
          resolve(record);
        }

        function fail() {
          if (done) return;
          done = true;
          resolve(null);
        }

        try {
          const metaRequest = transaction.objectStore(STORE).get(key);
          metaRequest.onsuccess = function () {
            meta = metaRequest.result || null;
            pending -= 1;
            finish();
          };
          metaRequest.onerror = fail;

          const blobRequest = transaction.objectStore(BLOB_STORE).get(key);
          blobRequest.onsuccess = function () {
            blobEntry = blobRequest.result || null;
            pending -= 1;
            finish();
          };
          blobRequest.onerror = fail;
        } catch (error) {
          fail();
        }
      });
    }).catch(function () {
      return null;
    });
  }

  /** Переименование записи. Пустое имя сбрасывает пользовательский заголовок. */
  function rename(id, title) {
    const key = String(id);
    const clean = String(title == null ? "" : title).replace(/\s+/g, " ").trim().slice(0, 80);

    return get(key).then(function (entry) {
      if (!entry) return { ok: false, error: "not-found" };
      return save(Object.assign({}, entry, { title: clean }));
    });
  }

  /** Удаление записи без ретраев квоты. Результат: { ok, error? }. */
  function removeRecord(id) {
    const key = String(id);
    memory = memory.filter(function (item) { return item.id !== key; });
    pending.delete(key);
    quotaIds.delete(key);

    return withTransaction([STORE, BLOB_STORE], "readwrite", function (transaction) {
      if (!transaction) return { ok: true };

      return new Promise(function (resolve) {
        let settled = false;

        function settle(result) {
          if (settled) return;
          settled = true;
          resolve(result);
        }

        transaction.oncomplete = function () { settle({ ok: true }); };
        transaction.onabort = function () {
          const error = transaction.error;
          settle({
            ok: false,
            error: (error && error.name) || "abort",
          });
        };

        try {
          transaction.objectStore(STORE).delete(key);
          transaction.objectStore(BLOB_STORE).delete(key);
        } catch (error) {
          settle({ ok: false, error: error.name || "error" });
        }
      });
    }).catch(function (error) {
      return { ok: false, error: (error && error.name) || "error" };
    });
  }

  /** Удаление записи. Результат: { ok, error? }. */
  function remove(id) {
    return removeRecord(id);
  }

  /** Полная очистка архива. Результат: { ok, error? }. */
  function clear() {
    memory = [];
    pending.clear();
    quotaIds.clear();

    return withTransaction([STORE, BLOB_STORE], "readwrite", function (transaction) {
      if (!transaction) return { ok: true };

      return new Promise(function (resolve) {
        let settled = false;

        function settle(result) {
          if (settled) return;
          settled = true;
          resolve(result);
        }

        transaction.oncomplete = function () { settle({ ok: true }); };
        transaction.onabort = function () {
          const error = transaction.error;
          settle({
            ok: false,
            error: (error && error.name) || "abort",
          });
        };

        try {
          transaction.objectStore(STORE).clear();
          transaction.objectStore(BLOB_STORE).clear();
        } catch (error) {
          settle({ ok: false, error: error.name || "error" });
        }
      });
    }).catch(function (error) {
      return { ok: false, error: (error && error.name) || "error" };
    });
  }

  /** true — записи переживут перезагрузку страницы. */
  function isPersistent() {
    return openDb().then(function () { return persistent && !fallback; });
  }

  /**
   * Запись не легла в IDB из-за квоты и живёт только до перезагрузки (D3).
   * Карточка в архиве помечается бейджем «до перезагрузки».
   */
  function isTemporary(id) {
    if (id == null) return quotaIds.size > 0;
    return quotaIds.has(String(id));
  }

  /**
   * Пробует уложиться в квоту без чужих удалений (D3): убирает записи,
   * выбранные пользователем в окне «Архив заполнен», и повторяет сохранение.
   * Возвращает результат `save()`; `removed` — id выбранных и удалённых записей.
   */
  function saveWithRemovals(entry, idsToRemove) {
    const wanted = (Array.isArray(idsToRemove) ? idsToRemove : [])
      .map(function (id) { return String(id); })
      .filter(Boolean);

    if (!wanted.length) return save(entry);

    // Спасённый при квоте фрагмент уже виден в list() (резервный слой);
    // при повторе он не должен попасть в список кандидатов на удаление.
    return list().then(function (items) {
      const removable = wanted.filter(function (id) {
        return items.some(function (item) { return item && item.id === id; });
      });

      const chain = removable.reduce(function (acc, id) {
        return acc.then(function () { return removeRecord(id); });
      }, Promise.resolve());

      return chain.then(function () {
        return save(entry).then(function (result) {
          if (result && result.ok) {
            result.removed = removable;
            // Спасённая запись легла в IDB — резерв и пометка квоты сняты
            // внутри save(); карточка обновится по record:saved.
          }
          return result;
        });
      });
    });
  }

  /** Есть ли в браузере IndexedDB (без открытия базы). */
  function supported() {
    return Promise.resolve(Boolean(global.indexedDB) && !fallback);
  }

  /**
   * Оценка занятого объёма через navigator.storage.estimate().
   * Результат: { supported, usedBytes, quotaBytes }.
   * Если API недоступен (в том числе в Node/на file://), supported=false.
   */
  function getUsage() {
    const storage = global.navigator && global.navigator.storage;
    if (!storage || typeof storage.estimate !== "function") {
      return Promise.resolve({ supported: false, usedBytes: 0, quotaBytes: 0 });
    }

    let estimate;
    try {
      estimate = storage.estimate();
    } catch (error) {
      return Promise.resolve({ supported: false, usedBytes: 0, quotaBytes: 0 });
    }

    return Promise.resolve(estimate).then(function (info) {
      const used = Number(info && (info.usage != null ? info.usage : info.usedBytes)) || 0;
      const quota = Number(info && (info.quota != null ? info.quota : info.quotaBytes)) || 0;
      return {
        supported: true,
        usedBytes: Math.max(0, used),
        quotaBytes: Math.max(0, quota),
      };
    }).catch(function () {
      return { supported: false, usedBytes: 0, quotaBytes: 0 };
    });
  }

  /** Расширение файла по MIME-типу записи. */
  function extensionFor(mimeType) {
    const type = String(mimeType || "");
    if (type.indexOf("ogg") !== -1) return "ogg";
    if (type.indexOf("mp4") !== -1 || type.indexOf("m4a") !== -1) return "m4a";
    if (type.indexOf("mpeg") !== -1) return "mp3";
    if (type.indexOf("wav") !== -1) return "wav";
    return "webm";
  }

  function stamp(timestamp) {
    const date = new Date(Number(timestamp) || Date.now());
    const pad = function (value) { return value < 10 ? "0" + value : String(value); };
    return date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) +
      "-" + pad(date.getHours()) + pad(date.getMinutes());
  }

  /**
   * Имя файла для скачивания: multiradio-<название или станция>-<дата>.<ext>.
   * Чистая функция — используется UI и тестами.
   */
  function fileName(entry) {
    const source = entry || {};
    const station = source.title || source.stationName || source.stationId || "radio";
    return "multiradio-" + utils.slugify(station) + "-" +
      stamp(source.createdAt) + "." + extensionFor(source.mimeType);
  }

  MR.recordings = {
    supported: supported,
    save: save,
    saveWithRemovals: saveWithRemovals,
    list: list,
    get: get,
    rename: rename,
    remove: remove,
    clear: clear,
    isPersistent: isPersistent,
    isTemporary: isTemporary,
    getUsage: getUsage,
    fileName: fileName,
  };
})(window);
