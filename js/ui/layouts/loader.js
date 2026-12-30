/**
 * ui/layouts/loader.js — загрузчик собственных компоновок (Ф1, «Свои
 * компоновки»).
 *
 * Модуль владеет установкой, хранением, активацией и удалением пользовательских
 * компоновок. Формат файла и его проверка — `MR.layoutManifest`; переключение
 * представлений — только `MR.layouts` (`document.documentElement.dataset.layout`
 * пишет менеджер, загрузчик его не трогает).
 *
 * Хранение раздельное, чтобы основной снимок и экспорт JSON не раздувались:
 *   - метаданные (id, label, version, size, updatedAt) — `state.ui.customLayouts`;
 *   - манифест целиком (код + CSS) — `MR.storage` по ключу
 *     `<config.layoutKeyPrefix><id>` (по умолчанию `multiradio:layout:<id>`).
 *
 * Порядок запуска (main.js): `MR.layoutLoader.init()` ДО `store.init()`.
 * Загрузчик читает метаданные из снимка напрямую, проверяет каждый файл,
 * регистрирует адаптеры и расширяет `MR.config.layouts`/`layoutLabels`, иначе
 * `hydrate` откатил бы `ui.layout` к `config.layouts[0]`. Если файл потерян или
 * повреждён — компоновка не попадает в список, а приложение остаётся на
 * «Пульте»; предупреждение показывается после `MR.toast.init()`.
 *
 * Код компоновки исполняется один раз при установке (и при восстановлении):
 * инлайновый `<script data-layout-code="<id>">` с `textContent` кладёт результат
 * IIFE в `window.__MR_LAYOUT_MODULES__[id]`. `eval`/`new Function`/ES-модули не
 * используются. CSS инжектится `<style data-layout-style="<id>">`; скоуп
 * `html[data-layout="<id>"]` проверяет `MR.layoutManifest.validateStyles`.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  /** Глобальный реестр результатов IIFE собственных компоновок. */
  const MODULE_FIELD = "__MR_LAYOUT_MODULES__";
  /** id рабочей поверхности своей компоновки (создаёт загрузчик). */
  const SURFACE_ID = "custom-layout-root";
  /** Маршруты, которые менеджер зовёт через `MR.layouts.route()`. */
  const ROUTE_METHODS = [
    "openView",
    "openSettings",
    "focusSearch",
    "isOverlayOpen",
    "drawStream",
    "scrollToStation",
  ];

  /** id -> { manifest, adapter, style, script, scope, bytes }. */
  const records = new Map();
  /** Предупреждения до/без инициализированных тостов. */
  const notices = [];

  let initialized = false;
  let noticesFlushed = false;
  let executor = null;

  /* ------------------------------------------------------------------------ */
  /* Служебное                                                                  */
  /* ------------------------------------------------------------------------ */

  function manifestAPI() {
    return MR.layoutManifest || null;
  }

  function config() {
    return MR.config || {};
  }

  function limits() {
    const spec = config().limits && config().limits.layoutFiles;
    const source = spec && typeof spec === "object" ? spec : {};
    const read = function (key) {
      const value = Number(source[key]);
      return Number.isFinite(value) && value > 0 ? value : 0;
    };
    return {
      maxBytes: read("maxBytes"),
      maxCssBytes: read("maxCssBytes"),
      maxCodeBytes: read("maxCodeBytes"),
      maxTotalBytes: read("maxTotalBytes"),
    };
  }

  function keyPrefix() {
    return typeof config().layoutKeyPrefix === "string" && config().layoutKeyPrefix
      ? config().layoutKeyPrefix
      : "multiradio:layout:";
  }

  function storageKey(id) {
    return keyPrefix() + id;
  }

  function byteLength(text) {
    const api = manifestAPI();
    if (api && typeof api.byteLength === "function") return api.byteLength(text);
    return String(text == null ? "" : text).length;
  }

  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value >= 1048576) return (value / 1048576).toFixed(1) + " МБ";
    if (value >= 1024) return Math.round(value / 1024) + " КБ";
    return value + " Б";
  }

  function labelMax() {
    const api = manifestAPI();
    return api && Number.isFinite(api.LABEL_MAX) ? api.LABEL_MAX : 60;
  }

  function layoutLabel(id) {
    const labels = config().layoutLabels || {};
    return typeof labels[id] === "string" && labels[id] ? labels[id] : id;
  }

  function reason(error) {
    if (!error) return "неизвестная ошибка";
    return String(error.message || error);
  }

  function fail(error) {
    return { ok: false, error: String(error) };
  }

  function notice(message) {
    if (!message) return;
    if (noticesFlushed && MR.toast && typeof MR.toast.warning === "function") {
      MR.toast.warning(message);
      return;
    }
    notices.push(String(message));
  }

  function layoutError(manifest, message) {
    const error = new Error(message);
    error.layoutMessage = "Компоновка «" + manifest.label + "»: " + message;
    return error;
  }

  /* ------------------------------------------------------------------------ */
  /* Метаданные в снимке (до store.init)                                        */
  /* ------------------------------------------------------------------------ */

  function isValidId(id) {
    const api = manifestAPI();
    if (!api || !(api.ID_PATTERN instanceof RegExp)) return false;
    const text = typeof id === "string" ? id.trim() : "";
    if (!text || !api.ID_PATTERN.test(text)) return false;
    return (api.RESERVED_IDS || []).indexOf(text) === -1;
  }

  /** Записи `ui.customLayouts` из сырого снимка (без нормализации стора). */
  function readSnapshotMetadata() {
    const storage = MR.storage;
    const storageKeyName = config().storageKey;
    if (!storage || !storageKeyName || typeof storage.peek !== "function") return [];
    const payload = storage.peek(storageKeyName);
    const ui = payload && typeof payload === "object" ? payload.ui : null;
    const raw = ui && Array.isArray(ui.customLayouts) ? ui.customLayouts : [];
    const list = [];
    const seen = new Set();
    raw.forEach(function (value) {
      if (!value || typeof value !== "object" || Array.isArray(value)) return;
      const id = typeof value.id === "string" ? value.id.trim() : "";
      if (!isValidId(id) || seen.has(id)) return;
      const label = typeof value.label === "string" ? value.label.trim() : "";
      if (!label) return;
      const version = typeof value.version === "string" && value.version.trim()
        ? value.version.trim()
        : "1.0.0";
      const size = Number(value.size);
      const updatedAt = Number(value.updatedAt);
      seen.add(id);
      list.push({
        id: id,
        label: label.slice(0, labelMax()),
        version: version,
        size: Number.isFinite(size) && size > 0 ? Math.round(size) : 0,
        updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? Math.round(updatedAt) : 0,
      });
    });
    return list;
  }

  function metadataFromStore(id) {
    const store = MR.store;
    if (!store || typeof store.getCustomLayouts !== "function") return null;
    try {
      const list = store.getCustomLayouts();
      for (let i = 0; i < list.length; i += 1) {
        if (list[i].id === id) return list[i];
      }
    } catch (error) {
      console.warn("[MultiRadio] layouts loader: чтение метаданных:", error);
    }
    return null;
  }

  function findMetadata(id) {
    const live = metadataFromStore(id);
    if (live) return live;
    if (!initialized) {
      const list = readSnapshotMetadata();
      for (let i = 0; i < list.length; i += 1) {
        if (list[i].id === id) return list[i];
      }
    }
    return null;
  }

  /** Метаданные для панели: живой стор, до его инициализации — сырой снимок. */
  function allMetadata() {
    const store = MR.store;
    if (store && store.state && typeof store.getCustomLayouts === "function") {
      try {
        return store.getCustomLayouts();
      } catch (error) {
        console.warn("[MultiRadio] layouts loader: список метаданных:", error);
      }
    }
    return readSnapshotMetadata();
  }

  function addToConfigLayouts(meta) {
    const list = config().layouts;
    if (Array.isArray(list) && list.indexOf(meta.id) === -1) list.push(meta.id);
    if (!config().layoutLabels || typeof config().layoutLabels !== "object") {
      config().layoutLabels = {};
    }
    config().layoutLabels[meta.id] = meta.label;
  }

  function removeFromConfigLayouts(id) {
    const list = config().layouts;
    if (Array.isArray(list)) {
      const index = list.indexOf(id);
      if (index !== -1) list.splice(index, 1);
    }
    if (config().layoutLabels && typeof config().layoutLabels === "object") {
      delete config().layoutLabels[id];
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Хранилище                                                                  */
  /* ------------------------------------------------------------------------ */

  function readStored(id) {
    if (!MR.storage || typeof MR.storage.get !== "function") return null;
    const value = MR.storage.get(storageKey(id), null);
    return value && typeof value === "object" ? value : null;
  }

  function toStored(manifest) {
    const data = {
      format: manifest.format,
      api: manifest.api,
      id: manifest.id,
      label: manifest.label,
      version: manifest.version,
      capabilities: Object.assign({}, manifest.capabilities),
      styles: manifest.styles,
      code: manifest.code,
      installedAt: Date.now(),
    };
    if (manifest.requires) data.requires = Object.assign({}, manifest.requires);
    return data;
  }

  function writeStored(manifest) {
    if (!MR.storage || typeof MR.storage.set !== "function") {
      return { ok: false, error: "Хранилище недоступно." };
    }
    const data = toStored(manifest);
    const saved = MR.storage.set(storageKey(manifest.id), data);
    if (!saved || !saved.ok) {
      return { ok: false, error: (saved && saved.error) || "запись не удалась" };
    }
    if (!saved.persisted) {
      notice("Компоновка «" + manifest.label + "» сохранена только в памяти — " +
        "после перезагрузки её придётся прикрепить заново.");
    }
    return { ok: true };
  }

  function usageBytes() {
    let total = 0;
    records.forEach(function (record) {
      total += record.bytes.code + record.bytes.css;
    });
    return total;
  }

  /* ------------------------------------------------------------------------ */
  /* Инъекция CSS и кода                                                        */
  /* ------------------------------------------------------------------------ */

  function headNode() {
    const doc = global.document;
    if (!doc) return null;
    return doc.head || doc.documentElement || null;
  }

  function createStyle(manifest) {
    const doc = global.document;
    if (!doc || typeof doc.createElement !== "function") {
      throw layoutError(manifest, "нет DOM для стилей компоновки.");
    }
    const style = doc.createElement("style");
    style.setAttribute("data-layout-style", manifest.id);
    style.textContent = manifest.styles || "";
    const host = headNode();
    if (!host) throw layoutError(manifest, "нет <head> для стилей компоновки.");
    host.appendChild(style);
    return style;
  }

  /** Обернуть IIFE так, чтобы её результат попал в глобальный реестр. */
  function wrapCode(id, code) {
    const body = String(code).trim().replace(/;\s*$/, "");
    return "(function () {\n" +
      "  var __mrLayoutResult = (" + body + ");\n" +
      "  var __mrRegistry = window." + MODULE_FIELD + " || (window." + MODULE_FIELD + " = {});\n" +
      "  __mrRegistry[" + JSON.stringify(id) + "] = __mrLayoutResult;\n" +
      "})();";
  }

  function injectScript(id, source) {
    const doc = global.document;
    if (!doc || typeof doc.createElement !== "function") {
      throw new Error("нет DOM для кода компоновки.");
    }
    const script = doc.createElement("script");
    script.setAttribute("data-layout-code", id);
    script.textContent = source;
    const host = headNode();
    if (!host) throw new Error("нет <head> для кода компоновки.");
    host.appendChild(script);
    return script;
  }

  /**
   * Исполнить код компоновки. По умолчанию — инлайновый `<script>`; тесты
   * подменяют исполнитель через `_setExecutor` (тот же текст, `vm`).
   */
  function evaluate(manifest) {
    const source = wrapCode(manifest.id, manifest.code);
    let script = null;
    try {
      if (typeof executor === "function") {
        executor(source, manifest.id);
      } else {
        script = injectScript(manifest.id, source);
      }
    } catch (error) {
      throw layoutError(manifest, "код не выполнился — " + reason(error));
    }
    const registry = global[MODULE_FIELD];
    const api = registry && typeof registry === "object" ? registry[manifest.id] : null;
    if (!api || typeof api !== "object") {
      if (script && script.parentNode) script.parentNode.removeChild(script);
      throw layoutError(manifest, "код не вернул объект методов (нужна IIFE с return).");
    }
    return { api: api, script: script };
  }

  /* ------------------------------------------------------------------------ */
  /* Поверхность и адаптер                                                      */
  /* ------------------------------------------------------------------------ */

  function surfaceNode() {
    const doc = global.document;
    if (!doc || typeof doc.getElementById !== "function") return null;
    return doc.getElementById(SURFACE_ID);
  }

  function ensureSurface(id) {
    const doc = global.document;
    if (!doc || typeof doc.createElement !== "function") {
      throw new Error("нет DOM для поверхности компоновки.");
    }
    let surface = surfaceNode();
    if (!surface) {
      surface = doc.createElement("div");
      surface.id = SURFACE_ID;
      surface.className = "custom-layout";
      const host = doc.body || doc.documentElement;
      if (!host) throw new Error("нет body для поверхности компоновки.");
      host.appendChild(surface);
    }
    surface.setAttribute("data-layout-surface", id);
    const root = doc.documentElement;
    if (root && root.dataset) root.dataset.customLayout = id;
    return surface;
  }

  function removeSurface() {
    const surface = surfaceNode();
    if (surface && surface.parentNode) surface.parentNode.removeChild(surface);
    const doc = global.document;
    const root = doc && doc.documentElement;
    if (root && root.dataset) delete root.dataset.customLayout;
  }

  /**
   * Адаптер менеджера: поверхность создаётся до `activate()` и снимается в
   * `deactivate()`/`dispose()`. Ошибка активации получает `layoutMessage` —
   * менеджер покажет её в тосте отката.
   */
  function buildAdapter(manifest, moduleAPI) {
    const base = manifestAPI().toAdapter(manifest, function () { return moduleAPI; });
    const scope = MR.lifecycle && typeof MR.lifecycle.createScope === "function"
      ? MR.lifecycle.createScope("layout:" + manifest.id)
      : null;

    const adapter = {
      id: base.id,
      label: base.label,
      capabilities: base.capabilities,
      init: function (ctx) { base.init(ctx); },
      activate: function () {
        ensureSurface(manifest.id);
        try {
          return base.activate();
        } catch (error) {
          removeSurface();
          throw error && error.layoutMessage
            ? error
            : layoutError(manifest, reason(error));
        }
      },
      deactivate: function () {
        try {
          if (typeof base.deactivate === "function") return base.deactivate();
          return undefined;
        } finally {
          removeSurface();
        }
      },
      dispose: function () {
        try {
          if (typeof base.dispose === "function") return base.dispose();
          return undefined;
        } finally {
          removeSurface();
          if (scope && typeof scope.dispose === "function") scope.dispose();
        }
      },
    };

    ROUTE_METHODS.forEach(function (method) {
      adapter[method] = function () {
        try {
          return base[method].apply(base, arguments);
        } catch (error) {
          console.error("[MultiRadio] layouts loader: route «" + method + "»:", error);
          return false;
        }
      };
    });

    return adapter;
  }

  /* ------------------------------------------------------------------------ */
  /* Установка и восстановление                                                 */
  /* ------------------------------------------------------------------------ */

  function disposeRecord(id) {
    const record = records.get(id);
    if (!record) return;
    records.delete(id);
    try {
      if (MR.layouts && typeof MR.layouts.has === "function" && MR.layouts.has(id)) {
        MR.layouts.unregister(id);
      }
    } catch (error) {
      console.error("[MultiRadio] layouts loader: unregister «" + id + "»:", error);
    }
    if (record.style && record.style.parentNode) record.style.parentNode.removeChild(record.style);
    if (record.script && record.script.parentNode) record.script.parentNode.removeChild(record.script);
    const registry = global[MODULE_FIELD];
    if (registry && typeof registry === "object") delete registry[id];
  }

  /**
   * Проверить и зарегистрировать компоновку: код исполняется, стиль
   * инжектится, адаптер попадает в реестр. Данные в хранилище не пишутся.
   */
  function prepare(manifest) {
    const sizes = {
      code: byteLength(manifest.code),
      css: byteLength(manifest.styles),
    };
    const limit = limits();
    const nextTotal = usageBytes() + sizes.code + sizes.css;
    if (limit.maxTotalBytes && nextTotal > limit.maxTotalBytes) {
      throw layoutError(manifest, "недостаточно места: нужно " +
        formatBytes(nextTotal) + " при квоте " + formatBytes(limit.maxTotalBytes) +
        ". Удалите ненужные компоновки в панели «Свои компоновки».");
    }

    const evaluated = evaluate(manifest);
    const record = {
      manifest: manifest,
      adapter: null,
      style: null,
      script: evaluated.script,
      bytes: sizes,
    };
    try {
      record.style = createStyle(manifest);
      record.adapter = buildAdapter(manifest, evaluated.api);
      record.adapter.label = manifest.label;
      const registered = MR.layouts && typeof MR.layouts.register === "function"
        ? MR.layouts.register(record.adapter)
        : false;
      if (!registered) {
        throw layoutError(manifest, "компоновка с таким id уже зарегистрирована.");
      }
    } catch (error) {
      if (record.style && record.style.parentNode) record.style.parentNode.removeChild(record.style);
      if (record.script && record.script.parentNode) record.script.parentNode.removeChild(record.script);
      const registry = global[MODULE_FIELD];
      if (registry && typeof registry === "object") delete registry[manifest.id];
      throw error;
    }
    records.set(manifest.id, record);
    return record;
  }

  function upsertMetadata(manifest, sizes) {
    const store = MR.store;
    if (!store || typeof store.upsertCustomLayout !== "function") return null;
    try {
      return store.upsertCustomLayout({
        id: manifest.id,
        label: manifest.label,
        version: manifest.version,
        size: sizes.code + sizes.css,
        updatedAt: Date.now(),
      });
    } catch (error) {
      console.error("[MultiRadio] layouts loader: метаданные «" + manifest.id + "»:", error);
      return null;
    }
  }

  function restore() {
    const list = readSnapshotMetadata();
    list.forEach(function (meta) {
      const data = readStored(meta.id);
      if (!data) {
        notice("Своя компоновка «" + meta.label + "» не найдена в хранилище — открыт «Пульт».");
        return;
      }
      const api = manifestAPI();
      const check = api && typeof api.validate === "function"
        ? api.validate(data)
        : { ok: false, errors: ["модуль манифеста не загружен"] };
      if (!check.ok) {
        notice("Своя компоновка «" + meta.label + "» повреждена — открыт «Пульт»: " +
          check.errors[0]);
        return;
      }
      if (check.manifest.id !== meta.id) {
        notice("Своя компоновка «" + meta.label + "» не совпадает с хранилищем — открыт «Пульт».");
        return;
      }
      try {
        const record = prepare(check.manifest);
        record.meta = meta;
        addToConfigLayouts(check.manifest);
      } catch (error) {
        notice("Своя компоновка «" + meta.label + "» не загрузилась — открыт «Пульт»: " +
          reason(error));
      }
    });
  }

  /* ------------------------------------------------------------------------ */
  /* Публичные операции                                                         */
  /* ------------------------------------------------------------------------ */

  function init() {
    if (initialized) return;
    initialized = true;
    restore();
  }

  /** Показать отложенные предупреждения (после `MR.toast.init()`). */
  function flushNotices() {
    noticesFlushed = true;
    while (notices.length) {
      const message = notices.shift();
      if (MR.toast && typeof MR.toast.warning === "function") MR.toast.warning(message);
    }
  }

  function scheduleAfterTransition(callback) {
    const transition = MR.layoutTransition;
    if (transition && typeof transition.whenIdle === "function") {
      transition.whenIdle(callback);
      return;
    }
    global.setTimeout(callback, 0);
  }

  /**
   * Установить компоновку из текста файла.
   * @param {string} text — JSON манифеста.
   * @param {{replace?: boolean, sourceName?: string}} [options]
   * @returns {{ok: boolean, id?: string, replaced?: boolean, pending?: boolean, duplicate?: boolean, error?: string}}
   */
  function install(text, options) {
    const opts = options || {};
    if (!initialized) return fail("Загрузчик компоновок ещё не готов.");
    const api = manifestAPI();
    if (!api) return fail("Модуль манифеста не загружен.");

    const parsed = api.parse(text);
    if (!parsed.ok) return fail(parsed.error);
    const manifest = parsed.manifest;
    const id = manifest.id;
    const existing = records.has(id) || Boolean(findMetadata(id));

    if (existing && !opts.replace) {
      return {
        ok: false,
        id: id,
        duplicate: true,
        error: "Компоновка «" + layoutLabel(id) + "» уже установлена — прикрепите файл заново для замены.",
      };
    }

    // Замена активной компоновки: сначала уходим на «Пульт», потом меняем файл.
    if (MR.layouts && MR.layouts.isActive && MR.layouts.isActive(id)) {
      if (!MR.store || typeof MR.store.setLayout !== "function") {
        return fail("Стор не готов для смены компоновки.");
      }
      MR.store.setLayout("console");
      scheduleAfterTransition(function () {
        const result = installNow(manifest, opts);
        if (!result.ok) notice("Не удалось заменить компоновку: " + result.error);
      });
      return { ok: true, id: id, replaced: existing, pending: true };
    }

    return installNow(manifest, opts);
  }

  function installNow(manifest) {
    const id = manifest.id;
    const sizes = { code: byteLength(manifest.code), css: byteLength(manifest.styles) };
    const previous = readStored(id);
    const saved = writeStored(manifest);
    if (!saved.ok) {
      return fail("Не удалось сохранить компоновку: " + saved.error + ".");
    }

    if (records.has(id)) disposeRecord(id);

    let record = null;
    try {
      record = prepare(manifest);
    } catch (error) {
      MR.storage.remove(storageKey(id));
      if (previous) MR.storage.set(storageKey(id), previous);
      return fail(reason(error));
    }
    record.meta = upsertMetadata(manifest, sizes);
    addToConfigLayouts(manifest);
    return { ok: true, id: id, replaced: Boolean(previous) };
  }

  /**
   * Удалить компоновку. Активная сначала переключает приложение на «Пульт»,
   * затем удаляется после завершения перехода.
   * @returns {{ok: boolean, deferred?: boolean, error?: string}}
   */
  function remove(id) {
    const key = typeof id === "string" ? id.trim() : "";
    if (!initialized) return fail("Загрузчик компоновок ещё не готов.");
    const exists = records.has(key) || Boolean(findMetadata(key));
    if (!exists) return fail("Компоновка не найдена.");

    const finish = function () {
      disposeRecord(key);
      if (MR.storage && typeof MR.storage.remove === "function") MR.storage.remove(storageKey(key));
      removeFromConfigLayouts(key);
      const store = MR.store;
      if (store && typeof store.removeCustomLayout === "function") {
        try {
          store.removeCustomLayout(key);
        } catch (error) {
          console.error("[MultiRadio] layouts loader: удаление метаданных «" + key + "»:", error);
        }
      }
    };

    if (MR.layouts && MR.layouts.isActive && MR.layouts.isActive(key)) {
      if (!MR.store || typeof MR.store.setLayout !== "function") {
        return fail("Стор не готов для смены компоновки.");
      }
      MR.store.setLayout("console");
      scheduleAfterTransition(finish);
      return { ok: true, deferred: true };
    }
    finish();
    return { ok: true };
  }

  /** Переименовать установленную компоновку (label в метаданных и файле). */
  function rename(id, label) {
    const key = typeof id === "string" ? id.trim() : "";
    const text = typeof label === "string" ? label.trim() : "";
    if (!initialized) return fail("Загрузчик компоновок ещё не готов.");
    if (!records.has(key) && !findMetadata(key)) return fail("Компоновка не найдена.");
    if (!text) return fail("Имя компоновки не может быть пустым.");
    if (Array.from(text).length > labelMax()) {
      return fail("Имя длиннее " + labelMax() + " символов.");
    }

    const record = records.get(key);
    if (record) {
      record.manifest.label = text;
      record.adapter.label = text;
    }
    const data = readStored(key);
    if (data) {
      data.label = text;
      if (MR.storage && typeof MR.storage.set === "function") MR.storage.set(storageKey(key), data);
    }
    if (records.has(key)) addToConfigLayouts({ id: key, label: text });
    const store = MR.store;
    if (store && typeof store.upsertCustomLayout === "function") {
      store.upsertCustomLayout({ id: key, label: text });
    }
    return { ok: true, id: key, label: text };
  }

  /** Переключиться на установленную компоновку (через менеджер и стор). */
  function activate(id) {
    const key = typeof id === "string" ? id.trim() : "";
    if (!initialized) return fail("Загрузчик компоновок ещё не готов.");
    if (!records.has(key)) return fail("Компоновка не загружена.");
    if (MR.layouts && MR.layouts.isActive && MR.layouts.isActive(key)) {
      return { ok: true, id: key, already: true };
    }
    if (!MR.store || typeof MR.store.setLayout !== "function") {
      return fail("Стор не готов для смены компоновки.");
    }
    MR.store.setLayout(key);
    announceActivation(key);
    return { ok: true, id: key, pending: true };
  }

  /* ------------------------------------------------------------------------ */
  /* Своя компоновка: распознавание, подтверждение и выход                     */
  /* ------------------------------------------------------------------------ */

  /** Активный адаптер: источник истины — менеджер, до него — стор. */
  function activeLayoutId() {
    if (MR.layouts && typeof MR.layouts.activeId === "function") {
      try {
        const id = MR.layouts.activeId();
        if (typeof id === "string") return id;
      } catch (error) {
        console.warn("[MultiRadio] layouts loader: activeId:", error);
      }
    }
    const store = MR.store;
    return store && store.state && store.state.ui ? store.state.ui.layout : null;
  }

  /** id — установленная пользовательская (не встроенная) компоновка? */
  function isCustomLayout(id) {
    const key = typeof id === "string" ? id.trim() : "";
    if (!key || key === "console" || key === "cards") return false;
    return records.has(key) || Boolean(findMetadata(key));
  }

  /** Активна ли сейчас пользовательская компоновка. */
  function isCustomActive() {
    return isCustomLayout(activeLayoutId());
  }

  /**
   * Спросить подтверждение перед переходом на свою компоновку.
   * Не-своя компоновка и отсутствие `MR.modal.confirm` активацию не блокируют.
   * @returns {Promise<boolean>}
   */
  function confirmActivation(id) {
    const key = typeof id === "string" ? id.trim() : "";
    if (!isCustomLayout(key)) return Promise.resolve(true);
    if (!MR.modal || typeof MR.modal.confirm !== "function") {
      return Promise.resolve(true);
    }
    let answer;
    try {
      answer = MR.modal.confirm({
        title: "Включить свою компоновку?",
        message: "Компоновка «" + layoutLabel(key) + "» установлена из внешнего файла и может " +
          "работать некорректно или не запуститься. Вернуться в «Пульт» можно будет только " +
          "сочетанием клавиш Ctrl+Shift+L (⌘+Shift+L на macOS).",
        confirmLabel: "Включить",
        cancelLabel: "Отмена",
        danger: false,
      });
    } catch (error) {
      console.error("[MultiRadio] layouts loader: confirm activation:", error);
      return Promise.resolve(true);
    }
    return Promise.resolve(answer).then(function (confirmed) {
      return confirmed === true;
    }, function (error) {
      console.warn("[MultiRadio] layouts loader: confirm activation:", error);
      return false;
    });
  }

  /**
   * Тост об успешной активации: дождаться `MR.layoutTransition.whenIdle` и
   * проверить, что активен именно этот адаптер (при откате — молчим).
   */
  function announceActivation(id) {
    const key = typeof id === "string" ? id.trim() : "";
    if (!key) return;
    const check = function () {
      if (activeLayoutId() !== key || !isCustomLayout(key)) return;
      if (!MR.toast || typeof MR.toast.info !== "function") return;
      MR.toast.info("Своя компоновка «" + layoutLabel(key) + "» активна. " +
        "Выйти в «Пульт» — Ctrl+Shift+L.");
    };
    const transition = MR.layoutTransition;
    if (transition && typeof transition.whenIdle === "function") {
      transition.whenIdle(check);
      return;
    }
    check();
  }

  /**
   * Выйти из активной пользовательской компоновки в «Пульт».
   * Общие модалки закрываются, чтобы поверх «Пульта» не остался оверлей
   * закрытого представления. Возвращает false, если активна встроенная.
   */
  function exitToDefault() {
    if (!isCustomActive()) return false;
    const store = MR.store;
    if (!store || typeof store.setLayout !== "function") return false;
    store.setLayout("console");
    if (MR.modal && typeof MR.modal.closeAll === "function") {
      try {
        MR.modal.closeAll();
      } catch (error) {
        console.warn("[MultiRadio] layouts loader: closeAll:", error);
      }
    }
    if (MR.toast && typeof MR.toast.info === "function") {
      MR.toast.info("Открыт «Пульт». Своя компоновка выключена.");
    }
    return true;
  }

  /** Установленные компоновки + записи метаданных без рабочего файла. */
  function getInstalled() {
    const list = [];
    records.forEach(function (record) {
      const meta = metadataFromStore(record.manifest.id) || record.meta || null;
      list.push({
        id: record.manifest.id,
        label: record.manifest.label,
        version: record.manifest.version,
        size: record.bytes.code + record.bytes.css,
        updatedAt: meta && meta.updatedAt ? meta.updatedAt : 0,
        active: Boolean(MR.layouts && MR.layouts.isActive && MR.layouts.isActive(record.manifest.id)),
        ready: true,
      });
    });
    allMetadata().forEach(function (meta) {
      if (records.has(meta.id)) return;
      list.push({
        id: meta.id,
        label: meta.label,
        version: meta.version,
        size: meta.size,
        updatedAt: meta.updatedAt,
        active: false,
        ready: false,
      });
    });
    return list;
  }

  /** Занятое и доступное место (код + CSS установленных компоновок). */
  function getUsage() {
    const limit = limits();
    return {
      count: records.size,
      bytes: usageBytes(),
      maxTotalBytes: limit.maxTotalBytes,
      maxBytes: limit.maxBytes,
      maxCssBytes: limit.maxCssBytes,
      maxCodeBytes: limit.maxCodeBytes,
    };
  }

  /**
   * Прочитать выбранный файл (`<input type=file>` или drag&drop). Работает на
   * `file://`: `FileReader.readAsText`, без сети.
   * @param {File} file
   * @returns {Promise<{ok: true, text: string} | {ok: false, error: string}>}
   */
  function readFile(file) {
    return new Promise(function (resolve) {
      if (!file) {
        resolve(fail("Файл не выбран."));
        return;
      }
      const limit = limits();
      if (limit.maxBytes && Number(file.size) > limit.maxBytes) {
        resolve(fail("Файл слишком большой: " + formatBytes(file.size) +
          " при лимите " + formatBytes(limit.maxBytes) + "."));
        return;
      }
      if (typeof global.FileReader !== "function") {
        resolve(fail("Браузер не поддерживает чтение файлов."));
        return;
      }
      const reader = new global.FileReader();
      reader.onload = function () {
        resolve({ ok: true, text: String(reader.result == null ? "" : reader.result) });
      };
      reader.onerror = function () {
        resolve(fail("Не удалось прочитать файл компоновки."));
      };
      try {
        reader.readAsText(file);
      } catch (error) {
        resolve(fail("Не удалось прочитать файл: " + reason(error)));
      }
    });
  }

  function dispose() {
    Array.from(records.keys()).forEach(function (id) {
      const record = records.get(id);
      if (record && record.style && record.style.parentNode) {
        record.style.parentNode.removeChild(record.style);
      }
      if (record && record.script && record.script.parentNode) {
        record.script.parentNode.removeChild(record.script);
      }
      if (MR.layouts && typeof MR.layouts.unregister === "function") {
        try { MR.layouts.unregister(id); } catch (error) { /* уже снят */ }
      }
      const registry = global[MODULE_FIELD];
      if (registry && typeof registry === "object") delete registry[id];
    });
    records.clear();
    removeSurface();
    initialized = false;
  }

  /** Только для тестов: подменить исполнение кода (vm вместо `<script>`). */
  function _setExecutor(fn) {
    executor = typeof fn === "function" ? fn : null;
  }

  /** Только для тестов: сбросить состояние без стора и хранилища. */
  function _reset() {
    records.clear();
    notices.length = 0;
    noticesFlushed = false;
    initialized = false;
    executor = null;
    const registry = global[MODULE_FIELD];
    if (registry && typeof registry === "object") {
      Object.keys(registry).forEach(function (id) { delete registry[id]; });
    }
  }

  MR.layoutLoader = {
    SURFACE_ID: SURFACE_ID,
    MODULE_FIELD: MODULE_FIELD,
    init: init,
    install: install,
    remove: remove,
    rename: rename,
    activate: activate,
    isCustomLayout: isCustomLayout,
    isCustomActive: isCustomActive,
    confirmActivation: confirmActivation,
    announceActivation: announceActivation,
    exitToDefault: exitToDefault,
    getInstalled: getInstalled,
    getUsage: getUsage,
    readFile: readFile,
    flushNotices: flushNotices,
    dispose: dispose,
    _setExecutor: _setExecutor,
    _reset: _reset,
  };
})(window);
