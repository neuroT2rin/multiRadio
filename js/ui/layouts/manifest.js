/**
 * ui/layouts/manifest.js — манифест собственной компоновки (Ф0, «Свои
 * компоновки»).
 *
 * Чистый модуль: без DOM, без обращения к MR.store и без eval/`new Function`.
 * Он только разбирает, валидирует и нормализует JSON-файл компоновки и умеет
 * собрать адаптер по контракту `js/ui/layouts/manager.js`.
 *
 * Регистрации здесь нет: установкой, `<style>` и инъекцией кода занимается
 * будущий загрузчик (Ф1, §18 AI_PROMPT).
 *
 * Формат файла (JSON):
 *   {
 *     "format": "multiradio-layout",
 *     "api": 1,
 *     "id": "my-layout",
 *     "label": "Моя компоновка",
 *     "version": "1.0.0",
 *     "capabilities": { "panelHost": true, ... },
 *     "requires": { "streamWave": true },        // необязательно
 *     "styles": "html[data-layout=\"my-layout\"] { … }",
 *     "code": "(function () { … return { activate, deactivate }; })();"
 *   }
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  /** Идентификатор формата: поле `format` манифеста. */
  const FORMAT = "multiradio-layout";
  /** Версия контракта манифеста и API адаптера. */
  const API_VERSION = 1;
  /** id, занятые встроенными компоновками: свои их не перекрывают. */
  const RESERVED_IDS = Object.freeze(["console", "cards"]);
  /** Слаг: строчная латиница, первая буква, 2–24 символа. */
  const ID_PATTERN = /^[a-z][a-z0-9-]{1,23}$/;

  /** 11 ключей capabilities — ровно как EMPTY_CAPS в manager.js. */
  const CAPABILITY_TYPES = Object.freeze({
    backgroundVisualizer: "boolean",
    fullscreenVisualizer: "boolean",
    streamWave: "boolean",
    rowReorder: "boolean",
    timeMachine: "boolean",
    voiceSearch: "boolean",
    panelHost: "boolean",
    inlineHealthProgress: "boolean",
    perfMode: "boolean",
    settingsSurface: "string",
    iconSet: "string",
  });

  /** Значения по умолчанию для неуказанных возможностей. */
  const CAPABILITY_DEFAULTS = Object.freeze({
    backgroundVisualizer: false,
    fullscreenVisualizer: false,
    streamWave: false,
    rowReorder: false,
    timeMachine: false,
    voiceSearch: false,
    panelHost: false,
    inlineHealthProgress: false,
    perfMode: false,
    settingsSurface: "console",
    iconSet: "svg",
  });

  const CAPABILITY_KEYS = Object.freeze(Object.keys(CAPABILITY_TYPES));
  const LABEL_MAX = 60;
  const VERSION_MAX = 24;
  const CAP_STRING_MAX = 32;

  /** Методы-маршруты, которые менеджер зовёт через `route()` (опциональные). */
  const ROUTE_METHODS = Object.freeze([
    "openView",
    "openSettings",
    "focusSearch",
    "isOverlayOpen",
    "drawStream",
    "scrollToStation",
  ]);

  /* ------------------------------------------------------------------------ */
  /* Служебное                                                                  */
  /* ------------------------------------------------------------------------ */

  function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function cleanString(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
  }

  /**
   * Лимиты файла — из `MR.config.limits.layoutFiles` (единственный источник).
   * 0/отсутствие означает «проверка выключена»; в приложении значения заданы
   * в `js/config/app.js`.
   */
  function fileLimits() {
    const spec = MR.config && MR.config.limits && MR.config.limits.layoutFiles;
    const source = isPlainObject(spec) ? spec : {};
    const maxBytes = Number(source.maxBytes);
    const maxCssBytes = Number(source.maxCssBytes);
    const maxCodeBytes = Number(source.maxCodeBytes);
    return {
      maxBytes: Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : 0,
      maxCssBytes: Number.isFinite(maxCssBytes) && maxCssBytes > 0 ? maxCssBytes : 0,
      maxCodeBytes: Number.isFinite(maxCodeBytes) && maxCodeBytes > 0 ? maxCodeBytes : 0,
    };
  }

  /** Длина строки в UTF-8 байтах (без DOM: TextEncoder, fallback — escape). */
  function byteLength(text) {
    const source = typeof text === "string" ? text : String(text == null ? "" : text);
    if (typeof TextEncoder === "function") {
      try {
        return new TextEncoder().encode(source).length;
      } catch (error) {
        /* fall through */
      }
    }
    try {
      return encodeURIComponent(source).replace(/%[0-9A-F]{2}/g, "x").length;
    } catch (error) {
      return source.length;
    }
  }

  function formatBytes(bytes) {
    return String(bytes) + " Б";
  }

  function fail(error) {
    return { ok: false, error: error };
  }

  function isReserved(id) {
    return RESERVED_IDS.indexOf(id) !== -1;
  }

  /* ------------------------------------------------------------------------ */
  /* Скоуп CSS                                                                  */
  /* ------------------------------------------------------------------------ */

  /** Убрать комментарии: на разбор селекторов они не влияют, но мешают. */
  function stripCssComments(css) {
    return String(css).replace(/\/\*[\s\S]*?\*\//g, " ");
  }

  /** Нормализованный селектор и ожидаемый префикс скоупа (без пробелов/кавычек). */
  function selectorNeedle(id) {
    return "html[data-layout=" + id + "]";
  }

  function normalizeSelector(text) {
    return String(text).replace(/\s+/g, "").replace(/["']/g, "");
  }

  /** Разделить список селекторов по запятым вне скобок (для `:is(a, b)`). */
  function splitSelectors(selector) {
    const parts = [];
    let depth = 0;
    let current = "";
    for (let i = 0; i < selector.length; i += 1) {
      const ch = selector[i];
      if (ch === "(" || ch === "[") depth += 1;
      else if ((ch === ")" || ch === "]") && depth > 0) depth -= 1;
      if (ch === "," && depth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
      current += ch;
    }
    parts.push(current);
    return parts;
  }

  /** Индекс закрывающей скобки блока, начиная с открывающей (brace counting). */
  function blockEnd(css, start) {
    let depth = 0;
    for (let i = start; i < css.length; i += 1) {
      const ch = css[i];
      if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  const NESTED_AT_RULES = Object.freeze(["media", "supports", "container", "layer"]);
  const SKIPPED_AT_RULES = Object.freeze(["keyframes", "-webkit-keyframes"]);

  /**
   * Проверить, что каждое правило CSS начинается со скоупа
   * `html[data-layout="<id>"]`. Вложенные `@media`/`@supports`/`@container`/
   * `@layer` проверяются внутри; `@keyframes` разрешены как есть; остальные
   * `@`-правила (`@import`, `@font-face`, …) запрещены.
   * @returns {{ok: boolean, errors: string[]}}
   */
  function validateStyles(styles, id) {
    const errors = [];
    const layoutId = cleanString(id);
    if (!layoutId) return { ok: false, errors: ["Нельзя проверить CSS без id компоновки."] };
    const css = stripCssComments(styles);
    if (!css.trim()) return { ok: true, errors: [] };
    if (/!important/i.test(css)) {
      errors.push("CSS: `!important` запрещён контрактом компоновок.");
    }
    const needle = selectorNeedle(layoutId);

    function checkSelector(selector) {
      splitSelectors(selector).forEach(function (part) {
        const text = part.trim();
        if (!text) return;
        if (normalizeSelector(text).indexOf(needle) !== 0) {
          errors.push("CSS: правило «" + text + "» вне скоупа html[data-layout=\"" + layoutId + "\"].");
        }
      });
    }

    function walk(source) {
      let index = 0;
      let prelude = "";
      while (index < source.length) {
        const ch = source[index];
        if (ch === "{") {
          const head = prelude.trim();
          prelude = "";
          const end = blockEnd(source, index);
          if (end === -1) {
            errors.push("CSS: незакрытый блок «" + head + "».");
            return;
          }
          const body = source.slice(index + 1, end);
          if (head.charAt(0) === "@") {
            const name = head.slice(1).split(/[\s({]/)[0].toLowerCase();
            if (NESTED_AT_RULES.indexOf(name) !== -1) {
              walk(body);
            } else if (SKIPPED_AT_RULES.indexOf(name) === -1) {
              errors.push("CSS: @" + name + " запрещён — правило должно быть заскоплено.");
            }
          } else if (head) {
            checkSelector(head);
          }
          index = end + 1;
          continue;
        }
        prelude += ch;
        index += 1;
      }
    }

    walk(css);
    return { ok: errors.length === 0, errors: errors };
  }

  /* ------------------------------------------------------------------------ */
  /* Валидация                                                                  */
  /* ------------------------------------------------------------------------ */

  function validateCapabilities(value, errors) {
    if (!isPlainObject(value)) {
      errors.push("Поле «capabilities» должно быть объектом.");
      return;
    }
    Object.keys(value).forEach(function (key) {
      if (!hasOwn(CAPABILITY_TYPES, key)) {
        errors.push("capabilities: неизвестная возможность «" + key + "».");
        return;
      }
      const expected = CAPABILITY_TYPES[key];
      const actual = value[key];
      if (expected === "boolean") {
        if (typeof actual !== "boolean") {
          errors.push("capabilities." + key + ": ожидается boolean.");
        }
        return;
      }
      const text = cleanString(actual);
      if (typeof actual !== "string" || !text) {
        errors.push("capabilities." + key + ": ожидается непустая строка.");
      } else if (text.length > CAP_STRING_MAX) {
        errors.push("capabilities." + key + ": строка длиннее " + CAP_STRING_MAX + " символов.");
      }
    });
  }

  function validateRequires(value, errors) {
    if (value === undefined || value === null) return;
    if (!isPlainObject(value)) {
      errors.push("Поле «requires» должно быть объектом булевых значений.");
      return;
    }
    Object.keys(value).forEach(function (key) {
      if (!hasOwn(CAPABILITY_TYPES, key)) {
        errors.push("requires: неизвестная возможность «" + key + "».");
        return;
      }
      if (typeof value[key] !== "boolean") {
        errors.push("requires." + key + ": ожидается boolean.");
      }
    });
  }

  /**
   * Проверка распарсенного объекта манифеста.
   * @returns {{ok: boolean, errors: string[], manifest: object|null}}
   */
  function validate(value) {
    const errors = [];
    if (!isPlainObject(value)) {
      return { ok: false, errors: ["Манифест должен быть JSON-объектом."], manifest: null };
    }

    if (value.format !== FORMAT) {
      errors.push("Поле «format» должно быть \"" + FORMAT + "\".");
    }
    if (Number(value.api) !== API_VERSION) {
      errors.push("Поле «api» должно быть " + API_VERSION + ".");
    }

    const id = cleanString(value.id);
    if (!id) {
      errors.push("Поле «id» обязательно.");
    } else if (!ID_PATTERN.test(id)) {
      errors.push("id «" + id + "» не подходит: нужен слаг [a-z][a-z0-9-]{1,23} (2–24 символа).");
    } else if (isReserved(id)) {
      errors.push("id «" + id + "» зарезервирован встроенной компоновкой.");
    }

    const label = cleanString(value.label);
    if (!label) {
      errors.push("Поле «label» обязательно.");
    } else if (Array.from(label).length > LABEL_MAX) {
      errors.push("label длиннее " + LABEL_MAX + " символов.");
    }

    if (value.version !== undefined && value.version !== null) {
      const version = cleanString(value.version);
      if (typeof value.version !== "string" || !version) {
        errors.push("Поле «version» должно быть непустой строкой.");
      } else if (version.length > VERSION_MAX) {
        errors.push("version длиннее " + VERSION_MAX + " символов.");
      }
    }

    validateCapabilities(value.capabilities, errors);
    validateRequires(value.requires, errors);

    const limits = fileLimits();
    if (typeof value.styles !== "string") {
      errors.push("Поле «styles» должно быть строкой CSS.");
    } else if (limits.maxCssBytes && byteLength(value.styles) > limits.maxCssBytes) {
      errors.push("styles больше лимита " + formatBytes(limits.maxCssBytes) + ".");
    } else if (id) {
      const scope = validateStyles(value.styles, id);
      if (!scope.ok) errors.push.apply(errors, scope.errors);
    }

    if (typeof value.code !== "string") {
      errors.push("Поле «code» должно быть строкой с IIFE.");
    } else if (!value.code.trim()) {
      errors.push("Поле «code» не должно быть пустым.");
    } else if (limits.maxBytes && byteLength(value.code) > limits.maxBytes) {
      errors.push("code больше лимита " + formatBytes(limits.maxBytes) + ".");
    } else if (limits.maxCodeBytes && byteLength(value.code) > limits.maxCodeBytes) {
      errors.push("code больше лимита " + formatBytes(limits.maxCodeBytes) + ".");
    }

    if (errors.length) return { ok: false, errors: errors, manifest: null };
    return { ok: true, errors: [], manifest: normalize(value) };
  }

  /* ------------------------------------------------------------------------ */
  /* Нормализация                                                               */
  /* ------------------------------------------------------------------------ */

  /**
   * Канонический манифест: строки обрезаны, capabilities — только 11
   * известных ключей с правильными типами и дефолтами, `requires` — только
   * распознанные булевы. Мусор не бросает.
   */
  function normalize(value) {
    const source = isPlainObject(value) ? value : {};
    const capsSource = isPlainObject(source.capabilities) ? source.capabilities : {};

    const capabilities = {};
    CAPABILITY_KEYS.forEach(function (key) {
      const fallback = CAPABILITY_DEFAULTS[key];
      if (typeof fallback === "boolean") {
        capabilities[key] = capsSource[key] === true;
      } else {
        const text = cleanString(capsSource[key]);
        capabilities[key] = text || fallback;
      }
    });

    const normalized = {
      format: FORMAT,
      api: API_VERSION,
      id: cleanString(source.id),
      label: cleanString(source.label),
      version: cleanString(source.version) || "1.0.0",
      capabilities: capabilities,
      styles: typeof source.styles === "string" ? source.styles.trim() : "",
      code: typeof source.code === "string" ? source.code.trim() : "",
    };

    if (isPlainObject(source.requires)) {
      const requires = {};
      let any = false;
      Object.keys(source.requires).forEach(function (key) {
        if (!hasOwn(CAPABILITY_TYPES, key)) return;
        if (typeof source.requires[key] !== "boolean") return;
        requires[key] = source.requires[key];
        any = true;
      });
      if (any) normalized.requires = requires;
    }

    return normalized;
  }

  /* ------------------------------------------------------------------------ */
  /* Адаптер по контракту manager.js                                            */
  /* ------------------------------------------------------------------------ */

  /**
   * Собрать адаптер из манифеста и фабрики.
   *
   * `factory(env)` вызывается один раз при первой активации и возвращает
   * методы экземпляра: `{activate?, deactivate?, dispose?, openView?,
   * openSettings?, focusSearch?, isOverlayOpen?, drawStream?,
   * scrollToStation?}`. Ошибки фабрики не глотаются: `activate()` бросает,
   * менеджер делает `rollback` (manager.js).
   *
   * @param {object} manifest
   * @param {(env: object) => object} factory
   * @returns {object} адаптер для `MR.layouts.register`
   */
  function toAdapter(manifest, factory) {
    if (typeof factory !== "function") {
      throw new TypeError("layoutManifest.toAdapter: нужна фабрика методов.");
    }

    const normalized = normalize(manifest);
    const check = validate(normalized);
    if (!check.ok) {
      throw new Error("layoutManifest.toAdapter: некорректный манифест — " + check.errors.join(" "));
    }

    const capabilities = Object.freeze(Object.assign({}, normalized.capabilities));
    let instance = null;
    let env = null;

    function makeEnv(ctx) {
      const base = ctx && typeof ctx === "object" ? ctx : {};
      return Object.freeze({
        id: normalized.id,
        manifest: normalized,
        capabilities: capabilities,
        MR: MR,
        store: base.store || null,
        config: base.config || MR.config || null,
        layouts: base.layouts || MR.layouts || null,
      });
    }

    function ensureInstance() {
      if (instance) return instance;
      if (!env) env = makeEnv(null);
      const created = factory(env);
      if (!created || typeof created !== "object") {
        throw new Error("layoutManifest: фабрика «" + normalized.id + "» не вернула объект методов.");
      }
      instance = created;
      return instance;
    }

    const adapter = {
      id: normalized.id,
      label: normalized.label,
      capabilities: capabilities,
      init: function (ctx) {
        env = makeEnv(ctx);
      },
      activate: function () {
        const api = ensureInstance();
        if (typeof api.activate === "function") return api.activate();
        return undefined;
      },
      deactivate: function () {
        if (!instance || typeof instance.deactivate !== "function") return undefined;
        return instance.deactivate();
      },
      dispose: function () {
        const current = instance;
        instance = null;
        if (current && typeof current.dispose === "function") return current.dispose();
        return undefined;
      },
    };

    // Опциональные маршруты manager.route(): до активации — false, без
    // побочного создания экземпляра.
    ROUTE_METHODS.forEach(function (method) {
      adapter[method] = function () {
        if (!instance || typeof instance[method] !== "function") return false;
        return Boolean(instance[method].apply(instance, arguments));
      };
    });

    return adapter;
  }

  /* ------------------------------------------------------------------------ */
  /* Разбор файла                                                               */
  /* ------------------------------------------------------------------------ */

  /**
   * @param {string} text — содержимое файла компоновки.
   * @returns {{ok: true, manifest: object} | {ok: false, error: string}}
   */
  function parse(text) {
    if (typeof text !== "string") {
      return fail("Файл компоновки должен быть текстом JSON.");
    }
    const limits = fileLimits();
    if (limits.maxBytes && byteLength(text) > limits.maxBytes) {
      return fail("Файл компоновки слишком большой: " + byteLength(text) +
        " Б при лимите " + formatBytes(limits.maxBytes) + ".");
    }

    let value;
    try {
      value = JSON.parse(text);
    } catch (error) {
      const reason = error && error.message ? error.message : "неизвестная ошибка";
      return fail("Не удалось разобрать JSON компоновки: " + reason + ".");
    }

    const result = validate(value);
    if (!result.ok) {
      return fail("Манифест компоновки не прошёл проверку: " + result.errors.join(" "));
    }
    return { ok: true, manifest: result.manifest };
  }

  MR.layoutManifest = {
    FORMAT: FORMAT,
    API_VERSION: API_VERSION,
    RESERVED_IDS: RESERVED_IDS,
    ID_PATTERN: ID_PATTERN,
    LABEL_MAX: LABEL_MAX,
    CAPABILITY_TYPES: CAPABILITY_TYPES,
    CAPABILITY_KEYS: CAPABILITY_KEYS,
    byteLength: byteLength,
    validateStyles: validateStyles,
    parse: parse,
    validate: validate,
    normalize: normalize,
    toAdapter: toAdapter,
  };
})(window);
