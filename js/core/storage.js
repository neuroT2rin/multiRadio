/**
 * core/storage.js — безопасная обёртка над localStorage.
 *
 * В file:// или приватном режиме localStorage может быть недоступен.
 * В этом случае данные живут в памяти: приложение продолжает работать,
 * просто не переживает перезагрузку.
 * `set()` возвращает `{ ok, persisted, error? }`: ok — значение принято
 * (пусть даже в память), persisted — оно реально записано в localStorage.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const memory = new Map();
  let available = false;
  let lastError = null;
  let memoryNoticeTaken = false;

  try {
    const probe = "__multiradio_probe__";
    global.localStorage.setItem(probe, "1");
    global.localStorage.removeItem(probe);
    available = true;
  } catch (error) {
    available = false;
    lastError = error;
  }

  function readRaw(key) {
    // Если запись не легла в localStorage (квота/запрет), актуальное значение
    // живёт в памяти — читаем его первым, иначе вернём устаревшее из хранилища.
    if (memory.has(key)) return memory.get(key);
    if (available) {
      try {
        return global.localStorage.getItem(key);
      } catch (error) {
        lastError = error;
        return null;
      }
    }
    return null;
  }

  /** Внутренний итог записи: { persisted, error? } для честного ответа set(). */
  function writeRaw(key, raw) {
    if (available) {
      try {
        global.localStorage.setItem(key, raw);
        memory.delete(key);
        lastError = null;
        return { persisted: true };
      } catch (error) {
        // Переполнение квоты или запрет записи — уходим в память.
        lastError = error;
        memory.set(key, raw);
        console.warn("[MultiRadio] localStorage недоступен для записи:", error);
        return { persisted: false, error: String((error && error.message) || error) };
      }
    }
    memory.set(key, raw);
    return { persisted: false };
  }

  function get(key, fallback) {
    const raw = readRaw(key);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw);
    } catch (error) {
      console.warn("[MultiRadio] Повреждённые данные в хранилище:", key);
      remove(key);
      return fallback;
    }
  }

  /**
   * Чтение без удаления и без fallback-записи: повреждённое значение
   * возвращает null, но остаётся лежать как есть. Нужно для сверки ревизий
   * двух вкладок (T2): даже битый чужой снимок не должен молча исчезать
   * из хранилища из-за того, что другая вкладка лишь «посмотрела» ключ.
   */
  function peek(key) {
    const raw = readRaw(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (error) {
      return null;
    }
  }

  /**
   * Результат записи для вызывающих, которым важно, где лежат данные:
   * ok — значение принято (пусть даже только в память), persisted — оно
   * реально записано в localStorage и переживёт перезагрузку.
   * Объект всегда truthy — старые вызовы, проверявшие truthiness, не ломаются.
   */
  function set(key, value) {
    try {
      const written = writeRaw(key, JSON.stringify(value));
      const result = { ok: true, persisted: Boolean(written && written.persisted) };
      if (written && written.error) result.error = written.error;
      return result;
    } catch (error) {
      console.warn("[MultiRadio] Не удалось сохранить данные:", error);
      return { ok: false, persisted: false, error: String((error && error.message) || error) };
    }
  }

  function remove(key) {
    memory.delete(key);
    if (!available) return;
    try {
      global.localStorage.removeItem(key);
    } catch (error) {
      lastError = error;
      // Удалить из localStorage не вышло — помечаем ключ удалённым в памяти,
      // иначе readRaw вернул бы старое значение.
      memory.set(key, null);
    }
  }

  function size(key) {
    const raw = readRaw(key);
    if (!raw) return 0;
    if (typeof global.Blob === "function") {
      try {
        return new global.Blob([raw]).size;
      } catch (error) {
        /* fallback ниже */
      }
    }
    return raw.length * 2;
  }

  /**
   * Состояние хранилища для диагностики: доступен ли localStorage,
   * сколько значений вынужденно живёт в памяти и последняя ошибка записи.
   */
  function status() {
    return {
      supported: available,
      persistent: available && memory.size === 0,
      memoryKeys: memory.size,
      lastError: lastError ? String(lastError.name || lastError.message || lastError) : null,
    };
  }

  /**
   * Одноразовое уведомление о данных, живущих только в памяти.
   * Возвращает текст первый раз, пока memoryKeys > 0, затем null.
   */
  function takeMemoryNotice() {
    if (memoryNoticeTaken || memory.size === 0) return null;
    memoryNoticeTaken = true;
    return "Часть данных хранится только в памяти (записей: " + memory.size +
      "). localStorage недоступен или переполнен — после перезагрузки они пропадут.";
  }

  MR.storage = {
    get: get,
    peek: peek,
    set: set,
    remove: remove,
    size: size,
    status: status,
    takeMemoryNotice: takeMemoryNotice,
    isAvailable: function () { return available; },
  };
})(window);
