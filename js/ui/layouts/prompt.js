/**
 * ui/layouts/prompt.js — текст-инструкция для нейросети (Ф0, «Свои
 * компоновки»).
 *
 * `MR.layoutPrompt.build(options?)` собирает детерминированную строку для
 * будущей кнопки «Скопировать промпт» (Ф3). Модуль не трогает DOM, сеть и
 * буфер обмена: только читает константы `MR.layoutManifest` и лимиты
 * `MR.config.limits.layoutFiles`.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  /** Назначение каждой из 11 возможностей (ключи — как в manager.js). */
  const CAPABILITY_PURPOSE = {
    backgroundVisualizer: "фоновая визуализация (canvas, режимы spectrum/aurora/tunnel и др.)",
    fullscreenVisualizer: "полноэкранный режим фоновой визуализации",
    streamWave: "компактная полоса/визуализация потока в плеере",
    rowReorder: "перетаскивание порядка строк списка станций",
    timeMachine: "тайм-машина: буфер эфира, отмотка, экспорт WAV",
    voiceSearch: "голосовой поиск станции (Web Speech API)",
    panelHost: "контентные панели и слои внутри компоновки через MR.domHost",
    inlineHealthProgress: "прогресс/точка проверки источников в строке станции",
    perfMode: "минималистичный режим (только избранное и плеер)",
    settingsSurface: "строка: где открывать настройки — console | cards | panel",
    iconSet: "строка: набор иконок — svg | emoji",
  };

  function cleanString(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function fileLimits() {
    const spec = MR.config && MR.config.limits && MR.config.limits.layoutFiles;
    const source = spec && typeof spec === "object" ? spec : {};
    return {
      maxBytes: Number(source.maxBytes) || 0,
      maxCssBytes: Number(source.maxCssBytes) || 0,
      maxCodeBytes: Number(source.maxCodeBytes) || 0,
      maxTotalBytes: Number(source.maxTotalBytes) || 0,
    };
  }

  function exampleId(options) {
    const manifest = MR.layoutManifest;
    const wanted = cleanString(options && options.layoutId);
    const pattern = manifest && manifest.ID_PATTERN instanceof RegExp ? manifest.ID_PATTERN : null;
    const reserved = manifest && Array.isArray(manifest.RESERVED_IDS) ? manifest.RESERVED_IDS : [];
    if (pattern && wanted && pattern.test(wanted) && reserved.indexOf(wanted) === -1) {
      return wanted;
    }
    return "my-layout";
  }

  /**
   * Собрать промпт. `options.layoutId` подставляет пример id в JSON и CSS
   * (невалидный/зарезервированный заменяется на `my-layout`).
   * @param {{layoutId?: string}} [options]
   * @returns {string}
   */
  function build(options) {
    const manifest = MR.layoutManifest;
    const format = manifest ? manifest.FORMAT : "multiradio-layout";
    const api = manifest ? manifest.API_VERSION : 1;
    const reserved = manifest && Array.isArray(manifest.RESERVED_IDS)
      ? manifest.RESERVED_IDS.join(", ")
      : "console, cards";
    const keys = manifest && Array.isArray(manifest.CAPABILITY_KEYS)
      ? manifest.CAPABILITY_KEYS
      : Object.keys(CAPABILITY_PURPOSE);
    const id = exampleId(options);
    const limits = fileLimits();
    const lines = [];

    lines.push("# Задание: собственная компоновка MultiRadio");
    lines.push("");
    lines.push("Сделай файл компоновки для MultiRadio — одностраничного интернет-радио");
    lines.push("без сборки и зависимостей (vanilla JS, открывается по file://).");
    lines.push("Верни ОДИН JSON-объект без markdown-обёртки и пояснений вокруг.");
    lines.push("");
    lines.push("## 1. Формат манифеста");
    lines.push("Обязательные поля: format, api, id, label, capabilities, styles, code.");
    lines.push("Необязательные: version (строка, по умолчанию \"1.0.0\"), requires (объект булевых).");
    lines.push("- format: строка \"" + format + "\".");
    lines.push("- api: число " + api + " (версия контракта; другая версия отклоняется).");
    lines.push("- id: слаг [a-z][a-z0-9-]{1,23}, 2–24 символа; зарезервированы: " + reserved + ".");
    lines.push("- label: 1–60 символов, человекочитаемое название.");
    lines.push("- capabilities: объект, только 11 ключей из раздела 4 и правильные типы.");
    lines.push("- styles: строка CSS не больше " + limits.maxCssBytes + " Б.");
    lines.push("- code: непустая строка не больше " + limits.maxCodeBytes + " Б — IIFE, возвращающая методы.");
    lines.push("- requires (необязательно): объект булевых с теми же 11 ключами.");
    lines.push("Лимиты установки: файл ≤ " + limits.maxBytes + " Б, общая квота кода и CSS — " +
      limits.maxTotalBytes + " Б; количество компоновок не ограничено.");
    lines.push("");
    lines.push("Пример (id «" + id + "»):");
    lines.push("{");
    lines.push("  \"format\": \"" + format + "\",");
    lines.push("  \"api\": " + api + ",");
    lines.push("  \"id\": \"" + id + "\",");
    lines.push("  \"label\": \"Моя компоновка\",");
    lines.push("  \"version\": \"1.0.0\",");
    lines.push("  \"capabilities\": { \"panelHost\": true, \"streamWave\": true, \"settingsSurface\": \"panel\", \"iconSet\": \"svg\" },");
    lines.push("  \"requires\": { \"streamWave\": true },");
    lines.push("  \"styles\": \"html[data-layout=\\\"" + id + "\\\"] .my-root { display: grid; }\",");
    lines.push("  \"code\": \"(function () { /* ... */ return { activate: function () {}, deactivate: function () {} }; })();\"");
    lines.push("}");
    lines.push("");
    lines.push("## 2. Код (`code`)");
    lines.push("`code` — IIFE без аргументов. Она возвращает объект методов:");
    lines.push("{ activate, deactivate, dispose?, openView?, openSettings?, focusSearch?,");
    lines.push("  isOverlayOpen?, drawStream?, scrollToStation? }.");
    lines.push("`activate`/`deactivate` обязательны и не должны бросать без причины;");
    lines.push("ошибка активации откатывается менеджером (rollback).");
    lines.push("");
    lines.push("Окружение внутри IIFE:");
    lines.push("- глобальный namespace `MR` (все модули приложения);");
    lines.push("- `MR.domHost.mount/unmount/returnAll` — только так переносите общие узлы;");
    lines.push("- `MR.lifecycle.createScope(name)` — подписки, таймеры, rAF; `dispose()` обязателен;");
    lines.push("- корневая поверхность компоновки: `[data-layout-surface=\"<id>\"]`;");
    lines.push("- `document.documentElement.dataset.layout` пишет ТОЛЬКО менеджер, не ваш код.");
    lines.push("Состояние читайте через `MR.store.state` и селекторы; меняйте только");
    lines.push("действиями стора — прямых записей в `MR.store.state`/`localStorage` нет.");
    lines.push("");
    lines.push("## 3. DOM и ID");
    lines.push("Разметка `index.html` статическая. Не переименовывайте общие DOM-id и");
    lines.push("классы: их используют общие модули (шапка, поиск, плеер, настройки,");
    lines.push("панели, тосты, модалки). Полный контракт узлов — AI_PROMPT.md §7.");
    lines.push("Свои узлы создавайте через `document.createElement`/`MR.utils.el`,");
    lines.push("пользовательские строки — только `textContent`.");
    lines.push("");
    lines.push("## 4. Возможности (capabilities)");
    lines.push("Объявите только то, что реально поддерживаете: boolean-флаги и две строки.");
    keys.forEach(function (key) {
      const type = manifest && manifest.CAPABILITY_TYPES
        ? manifest.CAPABILITY_TYPES[key]
        : (key === "settingsSurface" || key === "iconSet" ? "string" : "boolean");
      const purpose = CAPABILITY_PURPOSE[key] || "возможность компоновки";
      lines.push("- " + key + " (" + type + "): " + purpose + ".");
    });
    lines.push("");
    lines.push("## 5. CSS (`styles`)");
    lines.push("Каждое правило начинайте со скоупа `html[data-layout=\"" + id + "\"]`:");
    lines.push("чужие компоновки не должны измениться. Запрещены `!important`, внешние");
    lines.push("@import и правки общих файлов `css/`. Укладывайтесь в лимит выше.");
    lines.push("");
    lines.push("## 6. Жёсткие запреты (§2 AI_PROMPT)");
    lines.push("- ES-модули (`import`/`export`), сборка, npm-зависимости;");
    lines.push("- `innerHTML` с пользовательскими данными (XSS);");
    lines.push("- `alert`/`confirm`/`prompt` — только `MR.toast` и `MR.modal`;");
    lines.push("- второй `requestAnimationFrame`-цикл или второй `AudioContext`;");
    lines.push("- прямая запись в `MR.store.state` или `localStorage`;");
    lines.push("- переименование/удаление общих DOM-id;");
    lines.push("- `console.log` (допустимы `console.warn`/`console.error`).");
    lines.push("");
    lines.push("## 7. Структура проекта (кратко)");
    lines.push("js/core/ — utils, storage, state, dom, lifecycle;");
    lines.push("js/config/ — app, stations, equalizer, backgrounds;");
    lines.push("js/services/ — audio, health, network, playlist, stats, timemachine;");
    lines.push("js/ui/ — общие модули; js/ui/layouts/ — manager, manifest, prompt, адаптеры;");
    lines.push("js/visualizer/ — фон и мини-визуализация;");
    lines.push("css/layouts/ — стили компоновок; tests/ — Node-тесты без браузера.");
    lines.push("");
    lines.push("Перед ответом мысленно проверьте: JSON валиден, id свободен, code — IIFE,");
    lines.push("возможности честные, CSS заскоплен, запреты §2 соблюдены.");

    return lines.join("\n");
  }

  MR.layoutPrompt = { build: build };
})(window);
