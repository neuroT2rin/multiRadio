/**
 * ui/layouts/prompt.js — текст-инструкция для нейросети (Ф3, «Свои
 * компоновки»).
 *
 * `MR.layoutPrompt.build(options?)` собирает детерминированную строку для
 * кнопки «Скопировать промпт». Модуль не трогает DOM, сеть и буфер обмена:
 * только константы `MR.layoutManifest`, лимиты `MR.config.limits.layoutFiles`
 * и фактические контракты проекта (AI_PROMPT §2/§7/§18).
 *
 * Промпт самодостаточен: сгенерированный по нему файл проходит
 * `MR.layoutManifest.parse` и устанавливается без правок ядра.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  /** Назначение каждой из 11 возможностей (ключи — как в manager.js). */
  const CAPABILITY_PURPOSE = {
    backgroundVisualizer: "фоновая визуализация (canvas spectrum/aurora/orbit/tunnel/spiral/voice)",
    fullscreenVisualizer: "полноэкранный режим фоновой визуализации (body.is-viz-mode)",
    streamWave: "полоса/визуализация потока в плеере (drawStream)",
    rowReorder: "перетаскивание порядка строк списка станций",
    timeMachine: "тайм-машина: буфер эфира, отмотка, экспорт WAV",
    voiceSearch: "голосовой поиск станции (Web Speech API)",
    panelHost: "контентные панели и слои внутри компоновки через MR.domHost",
    inlineHealthProgress: "точка/прогресс проверки источников в строке станции",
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
    const L = [];

    L.push("# Задание: собственная компоновка MultiRadio");
    L.push("");
    L.push("Сделай файл компоновки для MultiRadio — одностраничного интернет-радио");
    L.push("на vanilla JS без сборки и зависимостей (открывается по file://).");
    L.push("Верни ОДИН JSON-объект без markdown-обёртки, комментариев и текста вокруг.");
    L.push("");
    L.push("## 1. Формат манифеста");
    L.push("Обязательные поля: format, api, id, label, capabilities, styles, code.");
    L.push("Необязательные: version (по умолчанию \"1.0.0\"), requires (объект булевых).");
    L.push("- format: строка \"" + format + "\".");
    L.push("- api: число " + api + " (другая версия отклоняется).");
    L.push("- id: слаг [a-z][a-z0-9-]{1,23} (2–24 символа); зарезервированы: " + reserved + ".");
    L.push("- label: 1–60 символов, человекочитаемое название.");
    L.push("- version: необязательная строка до 24 символов.");
    L.push("- capabilities: объект, только 11 ключей из раздела 7, типы как указано.");
    L.push("- styles: строка CSS не больше " + limits.maxCssBytes + " Б (см. раздел 6).");
    L.push("- code: непустая IIFE не больше " + limits.maxCodeBytes +
      " Б, возвращающая объект методов (раздел 3).");
    L.push("- requires: необязательный объект булевых с теми же 11 ключами.");
    L.push("Лимиты установки: файл ≤ " + limits.maxBytes + " Б; сумма кода и CSS всех");
    L.push("установленных компоновок ≤ " + limits.maxTotalBytes +
      " Б; количество не ограничено.");
    L.push("");
    L.push("Пример манифеста (id «" + id + "»):");
    L.push("{");
    L.push("  \"format\": \"" + format + "\",");
    L.push("  \"api\": " + api + ",");
    L.push("  \"id\": \"" + id + "\",");
    L.push("  \"label\": \"Моя компоновка\",");
    L.push("  \"version\": \"1.0.0\",");
    L.push("  \"capabilities\": { \"streamWave\": true, \"panelHost\": true, \"settingsSurface\": \"panel\", \"iconSet\": \"svg\" },");
    L.push("  \"requires\": { \"streamWave\": true },");
    L.push("  \"styles\": \"html[data-layout=\\\"" + id + "\\\"] .my-root { display: grid; gap: 12px; }\",");
    L.push("  \"code\": \"(function () { return { activate: function () {}, deactivate: function () {} }; })();\"");
    L.push("}");
    L.push("");
    L.push("## 2. Жизненный цикл и поверхность");
    L.push("Код исполняется один раз при установке (инлайновый <script>), поэтому");
    L.push("верхнеуровневые побочные эффекты минимизируй: создавай DOM в activate().");
    L.push("Рабочая поверхность — уже существующий div с id \"custom-layout-root\" и");
    L.push("атрибутом data-layout-surface=\"<id>\". Найди её так:");
    L.push("  var root = document.querySelector('[data-layout-surface=\"" + id + "\"]');");
    L.push("На <html> в это время стоит data-layout=\"<id>\"; сам этот атрибут НЕ пиши —");
    L.push("его пишет только менеджер компоновок.");
    L.push("activate() рисует интерфейс в root и подписывается на стор; deactivate()");
    L.push("останавливает подписки/таймеры и может очистить root; dispose() освобождает");
    L.push("всё окончательно (вызывается при удалении компоновки).");
    L.push("");
    L.push("## 3. Код (`code`)");
    L.push("`code` — IIFE без аргументов, возвращающая объект:");
    L.push("{ activate, deactivate, dispose?, openView?, openSettings?, focusSearch?,");
    L.push("  isOverlayOpen?, drawStream?, scrollToStation? }.");
    L.push("activate/deactivate обязательны. Ошибка activate откатывается менеджером:");
    L.push("приложение вернётся на прежнюю компоновку и покажет причину.");
    L.push("Внутри IIFE доступен глобальный namespace `MR` (window.MR).");
    L.push("");
    L.push("Маршруты (вызывай только их, не дублируй чужие подсистемы):");
    L.push("- openView(view) — переключить раздел: stations | favorites | equalizer | recordings;");
    L.push("- openSettings() — открыть настройки (верни true, если открыл сам);");
    L.push("- focusSearch() — поставить фокус в поиск станций;");
    L.push("- isOverlayOpen() — true, если открыт твой оверлей (гейт горячих клавиш);");
    L.push("- drawStream(analysis) — нарисовать кадр полосы потока, если streamWave: true;");
    L.push("- scrollToStation(stationId) — прокрутить список к станции.");
    L.push("");
    L.push("## 4. Доступный API проекта (полный, без песочницы)");
    L.push("- MR.store: чтение `MR.store.state` (stations, favorites, playback, volume, ui…),");
    L.push("  действия `setLayout`, `setNav`, `setVolume`, `toggleMute`, `playStation`-события");
    L.push("  через `MR.commands.run`. Прямая запись в state запрещена — только действия.");
    L.push("- MR.domHost.mount/unmount/returnAll — единственный способ перенести общий узел");
    L.push("  (например, #info-card) в свою поверхность; локальные снимки DOM не делай.");
    L.push("- MR.lifecycle.createScope(name) — все подписки/таймеры/rAF; `scope.store(event,fn)`,");
    L.push("  `scope.on(target,type,fn)`, `scope.timeout`, `scope.interval`; `dispose()` обязателен.");
    L.push("- MR.layouts.route(\"openView\"|\"openSettings\"|\"focusSearch\"|\"isOverlayOpen\"|");
    L.push("  \"drawStream\"|\"scrollToStation\", ...) — командные маршруты активной компоновки.");
    L.push("- MR.toast (success/error/warning/info) и MR.modal (open/confirm) — вместо alert.");
    L.push("- MR.config, MR.utils (el, formatBytes, formatRelative, pluralRu, debounce…),");
    L.push("  MR.health.setObservableStations(map, id) — набор видимых строк (владелец уже id).");
    L.push("- MR.commands.register(name, handler) / unregister(name) — свои команды;");
    L.push("  кнопки: <button type=\"button\" data-command=\"...\">.");
    L.push("- Транспорт — `MR.commands.run(\"playback:...\")`/`MR.store.setVolume`; НЕ создавай");
    L.push("  второй AudioContext и не дублируй <audio>.");
    L.push("");
    L.push("## 5. DOM и общие id");
    L.push("Разметка index.html статическая. Не переименовывай и не удаляй общие DOM-id:");
    L.push("#app-header, #main, #pult-root, #toast-region, #modal-settings, #modal-confirm,");
    L.push("#setting-layout, #pult-panel-layer, #station-name, #stations-search, #health-progress,");
    L.push("а также классы .modal, .toast, .card, .pult-*. Свои узлы создавай через");
    L.push("document.createElement/MR.utils.el и наполняй textContent (innerHTML с данными");
    L.push("запрещён). Полный контракт узлов — AI_PROMPT.md §7.");
    L.push("");
    L.push("## 6. CSS (`styles`)");
    L.push("Каждое правило начинай со скоупа `html[data-layout=\"" + id + "\"]` — чужие");
    L.push("компоновки не должны измениться. Вложенные @media/@supports/@container разрешены,");
    L.push("внутри них селекторы тоже со скоупом. Запрещены `!important`, `@import`,");
    L.push("`@font-face` и правки общих файлов css/. Учитывай светлую тему");
    L.push("(`html[data-theme=\"light\"]`) и prefers-reduced-motion. Укладывайся в лимит выше.");
    L.push("");
    L.push("## 7. Возможности (capabilities)");
    keys.forEach(function (key) {
      const type = manifest && manifest.CAPABILITY_TYPES
        ? manifest.CAPABILITY_TYPES[key]
        : (key === "settingsSurface" || key === "iconSet" ? "string" : "boolean");
      const purpose = CAPABILITY_PURPOSE[key] || "возможность компоновки";
      L.push("- " + key + " (" + type + "): " + purpose + ".");
    });
    L.push("Объявляй только то, что реально реализовано: по capabilities общие модули");
    L.push("решают, включать ли визуализацию, панели, perfMode и маршруты.");
    L.push("");
    L.push("## 8. Жёсткие запреты (§2 AI_PROMPT)");
    L.push("- ES-модули (import/export), сборка, npm-зависимости;");
    L.push("- innerHTML с пользовательскими данными (XSS) и eval/new Function;");
    L.push("- alert/confirm/prompt — только MR.toast и MR.modal;");
    L.push("- второй requestAnimationFrame-цикл или второй AudioContext;");
    L.push("- прямая запись в MR.store.state или localStorage (только действия стора/MR.storage);");
    L.push("- переименование/удаление общих DOM-id и запись data-layout;");
    L.push("- console.log (допустимы console.warn/console.error);");
    L.push("- правила CSS вне html[data-layout=\"" + id + "\"], !important, @import, @font-face.");
    L.push("");
    L.push("## 9. Структура проекта (для справки)");
    L.push("js/core/ — utils, storage, state, dom, lifecycle;");
    L.push("js/config/ — app, stations, equalizer, backgrounds, search-providers;");
    L.push("js/services/ — audio, health, network, playlist, stats, timemachine, share, qr;");
    L.push("js/ui/ — общие модули (toast, modal, nav, settings, stations, player…);");
    L.push("js/ui/layouts/ — manager, manifest, loader, prompt, адаптеры console/cards;");
    L.push("js/visualizer/ — фон и мини-визуализация (один rAF-цикл);");
    L.push("css/ и css/layouts/ — общие стили и стили компоновок;");
    L.push("tests/ — Node-тесты без браузера и browser-smoke (Chrome/CDP).");
    L.push("");
    L.push("## 10. Пример полного `code` (id «" + id + "»)");
    L.push("(function () {");
    L.push("  var scope = MR.lifecycle.createScope(\"" + id + "\");");
    L.push("  var root = null;");
    L.push("  function render() {");
    L.push("    if (!root) return;");
    L.push("    root.textContent = \"\";");
    L.push("    var title = document.createElement(\"h1\");");
    L.push("    title.className = \"my-root__title\";");
    L.push("    title.textContent = \"Моя компоновка\";");
    L.push("    root.appendChild(title);");
    L.push("    var status = document.createElement(\"p\");");
    L.push("    status.textContent = MR.store.state.playback.isPlaying ? \"Играет\" : \"Пауза\";");
    L.push("    root.appendChild(status);");
    L.push("  }");
    L.push("  scope.store(\"playback\", render);");
    L.push("  return {");
    L.push("    activate: function () {");
    L.push("      root = document.querySelector('[data-layout-surface=\"" + id + "\"]');");
    L.push("      render();");
    L.push("    },");
    L.push("    deactivate: function () { if (root) root.textContent = \"\"; },");
    L.push("    dispose: function () { scope.dispose(); }");
    L.push("  };");
    L.push("})();");
    L.push("");
    L.push("## 11. Чек-лист перед ответом");
    L.push("JSON валиден; id свободен и совпадает со скоупом CSS; code — IIFE с обязательными");
    L.push("activate/deactivate; capabilities честные; CSS заскоплен; запреты §2 соблюдены;");
    L.push("нет обращений к сети, сборки и зависимостей.");

    return L.join("\n");
  }

  MR.layoutPrompt = { build: build };
})(window);
