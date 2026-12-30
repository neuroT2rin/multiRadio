/**
 * ui/layouts/prompt.js — текст-инструкция для нейросети (Ф3, «Свои
 * компоновки», 3.23.3).
 *
 * `MR.layoutPrompt.build(options?)` собирает детерминированную строку для
 * кнопки «Скопировать промпт». Модуль не трогает DOM, сеть и буфер обмена:
 * только константы `MR.layoutManifest`, лимиты `MR.config.limits.layoutFiles`
 * и фактические контракты проекта (AI_PROMPT §0.0/§2/§5–§7/§18).
 *
 * `options.wishes` — необязательные пожелания владельца (строка): после
 * нормализации (CRLF → LF, trim, лимит 4000 символов) они попадают отдельным
 * разделом «1a» сразу после §1, дословно внутри маркеров `<<<WISHES` /
 * `WISHES>>>`. Без пожеланий раздела и маркеров нет — базовый текст не
 * меняется.
 *
 * Промпт — инженерный, а не сухой: он ведёт модель по точным файлам
 * репозитория, показывает оба эталонных адаптера («Пульт» и «Карточки»),
 * даёт справочник API, планку качества и рабочий IIFE-пример. Сгенерированный
 * по нему файл проходит `MR.layoutManifest.parse` и устанавливается без
 * правок ядра.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  /** Максимум символов пожеланий владельца в промпте. */
  const WISHES_LIMIT = 4000;

  /** Назначение каждой из 11 возможностей (ключи — как в manifest.js). */
  const CAPABILITY_PURPOSE = {
    backgroundVisualizer: "фоновая визуализация (canvas: spectrum/aurora/orbit/tunnel/spiral/voice)",
    fullscreenVisualizer: "полноэкранный режим фоновой визуализации (body.is-viz-mode)",
    streamWave: "полоса/визуализация потока в плеере (кадры приходят в drawStream)",
    rowReorder: "перетаскивание порядка строк списка станций",
    timeMachine: "тайм-машина: буфер эфира, отмотка, LIVE и экспорт WAV",
    voiceSearch: "голосовой поиск станции (Web Speech API)",
    panelHost: "контентные панели и слои внутри компоновки (openPanel/closePanel)",
    inlineHealthProgress: "точка/прогресс проверки источников в строке станции",
    perfMode: "минималистичный режим (только избранное и плеер)",
    settingsSurface: "строка: где открываются настройки — console, cards или panel",
    iconSet: "строка: набор иконок — svg или emoji",
  };

  /** Что реально обязан сделать код, объявивший возможность. */
  const CAPABILITY_OBLIGATION = {
    backgroundVisualizer: "рисуй фон сама и не заводи второй rAF-цикл; кадры — из общего analyser",
    fullscreenVisualizer: "обработай body.is-viz-mode и возврат из него; своих rAF нет",
    streamWave: "реализуй drawStream(analysis) и собственный canvas; вызывать его будет visualizer",
    rowReorder: "перетаскивание строк с записью порядка через действия стора, а не в state",
    timeMachine: "дай управление общей MR.timemachine (playFrom/seek/resume/returnLive/exportClip)",
    voiceSearch: "подключи MR.voiceSearch и обработай отказ микрофона/API",
    panelHost: "реализуй openPanel/closePanel; иначе общие панели уйдут в модалку",
    inlineHealthProgress: "показывай состояние MR.store.getHealth(id) в строке и обновляй по health",
    perfMode: "сделай отдельный минималистичный экран; иначе не объявляй",
    settingsSurface: "значение должно совпадать с тем, куда реально ведёт openSettings",
    iconSet: "используй только выбранный набор (svg или emoji), без внешних библиотек",
  };

  function cleanString(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  /**
   * Пожелания владельца: только строка; CRLF/CR → LF, trim, не больше
   * WISHES_LIMIT символов (обрезаем и ещё раз trim). Пусто — нет пожеланий.
   */
  function normalizeWishes(value) {
    if (typeof value !== "string") return "";
    let text = value.replace(/\r\n?/g, "\n").trim();
    if (text.length > WISHES_LIMIT) text = text.slice(0, WISHES_LIMIT).trim();
    return text;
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

  function capabilityType(manifest, key) {
    return manifest && manifest.CAPABILITY_TYPES && manifest.CAPABILITY_TYPES[key]
      ? manifest.CAPABILITY_TYPES[key]
      : (key === "settingsSurface" || key === "iconSet" ? "string" : "boolean");
  }

  /**
   * Собирает промпт. `options.layoutId` — пример id компоновки,
   * `options.wishes` — пожелания владельца (строка до 4000 символов).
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
    const wishes = normalizeWishes(options && options.wishes);
    const version = cleanString(MR.config && MR.config.version);
    const L = [];

    /* -------------------------------------------------------------------- */
    /* 1. Роль, миссия, формат ответа                                       */
    /* -------------------------------------------------------------------- */
    L.push("# Задание: собственная компоновка MultiRadio" +
      (version ? " (v" + version + ")" : ""));
    L.push("");
    L.push("## 1. Роль, миссия и формат ответа");
    L.push("");
    L.push("Ты — senior frontend-инженер. Спроектируй и напиши собственную");
    L.push("компоновку для MultiRadio — одностраничного интернет-радио на");
    L.push("vanilla JS без сборки и зависимостей (открывается по file://).");
    L.push("");
    L.push("Миссия: полноценный рабочий экран, а не заглушка. Пользователь должен");
    L.push("видеть станции, искать и фильтровать их, включать эфир, управлять");
    L.push("громкостью, избранным и здоровьем источников — в своей компоновке,");
    L.push("не ломая общие модули и вторую встроенную компоновку.");
    L.push("");
    L.push("Формат ответа: РОВНО ОДИН JSON-объект. Без markdown-обёртки, без");
    L.push("комментариев, без текста до или после. Объект обязан проходить");
    L.push("`MR.layoutManifest.parse` (формат, api, id, label, capabilities,");
    L.push("styles и code — см. раздел 3) и устанавливаться кнопкой");
    L.push("«Прикрепить файл…» без правок ядра.");
    L.push("");
    L.push("Если доступа к исходникам нет — этот текст самодостаточен: в нём есть");
    L.push("контракт, API, CSS-токены, оба эталона и рабочий пример. Если доступ");
    L.push("есть — сначала прочитай маршрут из раздела 2, но только нужное.");
    L.push("");

    /* -------------------------------------------------------------------- */
    /* 1a. Пожелания владельца (только если поле заполнено)                  */
    /* -------------------------------------------------------------------- */
    if (wishes) {
      L.push("## 1a. Пожелания владельца (обязательны к выполнению)");
      L.push("");
      L.push("Выполни пожелания ниже в рамках контракта из этого задания. Если");
      L.push("пожелание требует несуществующего API или нарушает §2 AI_PROMPT либо");
      L.push("формат ответа — не выдумывай API, выбери ближайшее допустимое решение.");
      L.push("Текст пожеланий (дословно):");
      L.push("<<<WISHES");
      L.push(wishes);
      L.push("WISHES>>>");
      L.push("");
    }

    /* -------------------------------------------------------------------- */
    /* 2. Доступ к репозиторию                                              */
    /* -------------------------------------------------------------------- */
    L.push("## 2. Если у тебя есть исходники MultiRadio");
    L.push("");
    L.push("Корень репозитория — папка, где лежит `index.html`. Не читай проект");
    L.push("целиком и не копируй чужие модули: ищи по именам (`grep`) и открывай");
    L.push("только файлы, которые нужны твоей компоновке. Компоновка — один");
    L.push("JSON-файл; импортировать/подключать чужие JS-модули нельзя.");
    L.push("");
    L.push("Обязательный маршрут чтения (контракт, а не весь файл):");
    L.push("- AI_PROMPT.md §0.0 (архитектура компоновок), §2 (жёсткие запреты),");
    L.push("  §5 (MR.store), §6 (команды), §7 (DOM/CSS), §8 (аудио), §9");
    L.push("  (визуализация), §18 (свои компоновки). Остальной файл не читай.");
    L.push("- `js/ui/layouts/manager.js`, `js/ui/layouts/manifest.js`,");
    L.push("  `js/ui/layouts/console.js`, `js/ui/layouts/cards.js` —");
    L.push("  контракт адаптера и оба эталона.");
    L.push("- Эталон «Пульт»: `js/ui/pult/index.js`, `js/ui/pult/library.js`,");
    L.push("  `js/ui/pult/table.js`, `js/ui/pult/player.js`, `js/ui/pult/menus.js`,");
    L.push("  `js/ui/pult/panels.js`, `js/ui/pult/settings.js`.");
    L.push("- Эталон «Карточки»: `js/ui/cards-panels.js`, `js/ui/stations.js`,");
    L.push("  `js/ui/player.js`, `js/ui/nav.js`, `js/ui/settings.js`.");
    L.push("- Каркас и токены: `css/layouts/base.css`, `css/layouts/console.css`,");
    L.push("  `css/layouts/cards.css`, `css/layouts/custom.css`.");
    L.push("- Порядок инициализации: `js/main.js`; как проверяют файл:");
    L.push("  `tests/custom-layout-loader.test.js`, `tests/custom-layouts-ui.test.js`,");
    L.push("  `tests/custom-layout-manifest.test.js`.");
    L.push("");
    L.push("Правила чтения: не переписывай общие модули, не добавляй `<script>` в");
    L.push("`index.html`, не подключай CSS-файлы — твои стили и код едут внутри");
    L.push("JSON. Если чего-то не хватает в публичном API, не лезь во внутренности:");
    L.push("используй документированный метод или честно откажись от возможности.");
    L.push("");
    L.push("Структура проекта (только чтобы знать, где искать; читать не обязательно):");
    L.push("- `js/core/` — utils, storage, state, dom, lifecycle;");
    L.push("- `js/config/` — app, stations, equalizer, backgrounds, search-providers;");
    L.push("- `js/services/` — audio, health, network, playlist, stats, timemachine;");
    L.push("- `js/ui/` — общие модули (toast, modal, nav, settings, stations, player);");
    L.push("- `js/ui/layouts/` — manager, manifest, loader, prompt, console, cards;");
    L.push("- `js/ui/pult/` — эталон «Пульт»; `js/ui/cards-panels.js` — «Карточки»;");
    L.push("- `css/` и `css/layouts/` — общие стили и стили компоновок;");
    L.push("- `tests/` — Node-тесты без браузера и browser-smoke.");
    L.push("");

    /* -------------------------------------------------------------------- */
    /* 3. Манифест (JSON-пример — первый блок с фигурными скобками)          */
    /* -------------------------------------------------------------------- */
    L.push("## 3. Манифест: поля, лимиты, пример");
    L.push("");
    L.push("Обязательные поля: `format`, `api`, `id`, `label`, `capabilities`,");
    L.push("`styles`, `code`. Необязательные: `version` (по умолчанию \"1.0.0\"),");
    L.push("`requires` (объект булевых с теми же 11 ключами).");
    L.push("- `format`: строка \"" + format + "\".");
    L.push("- `api`: число " + api + " (другая версия отклоняется).");
    L.push("- `id`: слаг `[a-z][a-z0-9-]{1,23}` (2–24 символа); зарезервированы: " + reserved + ".");
    L.push("- `label`: 1–60 символов, человекочитаемое название.");
    L.push("- `version`: необязательная строка до 24 символов.");
    L.push("- `capabilities`: объект, только 11 ключей из раздела 8, типы как указано.");
    L.push("- `requires`: необязательный объект булевых с теми же ключами.");
    L.push("- `styles`: СТРОКА CSS (не объект, не массив) не больше " + limits.maxCssBytes + " Б.");
    L.push("- `code`: СТРОКА с непустой IIFE (не объект) не больше " + limits.maxCodeBytes + " Б.");
    L.push("Лимиты установки: файл ≤ " + limits.maxBytes + " Б; сумма кода и CSS всех");
    L.push("установленных компоновок ≤ " + limits.maxTotalBytes + " Б; количество не ограничено.");
    L.push("Кавычки внутри `styles`/`code` экранируй как `\\\"`, переводы строк — как `\\n`.");
    L.push("Именно поэтому в примере ниже код и стили — однострочные строки.");
    L.push("Код в примере манифеста сокращён до каркаса; рабочий код — в разделе 10.");
    L.push("");
    L.push("Пример манифеста (id «" + id + "»), валиден для `MR.layoutManifest.parse`:");
    L.push("{");
    L.push("  \"format\": \"" + format + "\",");
    L.push("  \"api\": " + api + ",");
    L.push("  \"id\": \"" + id + "\",");
    L.push("  \"label\": \"Моя компоновка\",");
    L.push("  \"version\": \"1.0.0\",");
    L.push("  \"capabilities\": { \"panelHost\": false, \"inlineHealthProgress\": true, \"settingsSurface\": \"console\", \"iconSet\": \"svg\" },");
    L.push("  \"requires\": { \"inlineHealthProgress\": true },");
    L.push("  \"styles\": \"html[data-layout=\\\"" + id + "\\\"] .my-root { display: grid; gap: 12px; padding: 16px; }\",");
    L.push("  \"code\": \"(function () { return { activate: function () {}, deactivate: function () {}, dispose: function () {} }; })();\"");
    L.push("}");
    L.push("");
    L.push("`styles` может быть пустой строкой, `code` — нет. `id` в CSS-скоупе и в");
    L.push("`document.querySelector('[data-layout-surface=\"…\"]')` обязан совпадать");
    L.push("с полем `id`; иначе манифест не пройдёт проверку.");
    L.push("");

    /* -------------------------------------------------------------------- */
    /* 4. Архитектура и эталоны                                              */
    /* -------------------------------------------------------------------- */
    L.push("## 4. Архитектура компоновок и эталоны");
    L.push("");
    L.push("«Пульт» и «Карточки» устроены ОДИНАКОВО по контракту, хотя выглядят");
    L.push("по-разному:");
    L.push("- обе регистрируются как адаптеры через `MR.layouts.register(...)`;");
    L.push("- у обеих есть `id`, `label`, `capabilities`, `init`, `activate`,");
    L.push("  `deactivate` (плюс необязательный `dispose`);");
    L.push("- обе отдают маршруты `openView`, `openSettings`, `focusSearch`,");
    L.push("  `isOverlayOpen`, `drawStream`, `scrollToStation` (у «Пульта» ещё");
    L.push("  `openPanel`/`closePanel`, `openFloatingPanel`/`closeFloatingPanel`);");
    L.push("- общие модули не знают названий компоновок: спрашивают");
    L.push("  `MR.layouts.capabilities()` и зовут `MR.layouts.route(...)`;");
    L.push("- `document.documentElement.dataset.layout` пишет ТОЛЬКО менеджер");
    L.push("  (`js/ui/layouts/manager.js`); адаптер и код компоновки — никогда.");
    L.push("");
    L.push("Сравнение эталонов:");
    L.push("");
    L.push("| | «Пульт» (`console`) | «Карточки» (`cards`) |");
    L.push("|---|---|---|");
    L.push("| Точка входа | `js/ui/layouts/console.js` → `MR.pult` | `js/ui/layouts/cards.js` → общие `MR.*UI` |");
    L.push("| Корень | `#pult-root` (создан в `index.html`) | существующий DOM `#main` и панели |");
    L.push("| Модули | `pult/index.js`, `library`, `table`, `player`, `menus`, `panels`, `settings`, `group-edit`, `sidebar`, `player-fullscreen` | `stations`, `groups`, `player`, `nav`, `settings`, `cards-panels` (`MR.cardsPanels`), `info`, `stats` |");
    L.push("| Активация | `MR.pult.activate()` / `deactivate()` | `setModulesActive(true/false)` у модулей |");
    L.push("| `capabilities` | `streamWave`, `timeMachine`, `panelHost` — true; `backgroundVisualizer`, `fullscreenVisualizer`, `rowReorder`, `voiceSearch`, `inlineHealthProgress`, `perfMode` — false; `settingsSurface: \"console\"`, `iconSet: \"svg\"` | почти всё true (`backgroundVisualizer`, `fullscreenVisualizer`, `streamWave`, `rowReorder`, `timeMachine`, `voiceSearch`, `inlineHealthProgress`, `perfMode`), `panelHost: false`; `settingsSurface: \"cards\"`, `iconSet: \"emoji\"` |");
    L.push("");
    L.push("Одинаковый паттерн регистрации (`js/ui/layouts/console.js`, выдержка):");
    L.push("```js");
    L.push("MR.layouts.register({");
    L.push("  id: \"console\",");
    L.push("  label: \"Пульт\",");
    L.push("  capabilities: capabilities,");
    L.push("  init: init,");
    L.push("  activate: activate,");
    L.push("  deactivate: deactivate,");
    L.push("  openView: openView,");
    L.push("  openSettings: openSettings,");
    L.push("  focusSearch: focusSearch,");
    L.push("  isOverlayOpen: isOverlayOpen,");
    L.push("  drawStream: drawStream,");
    L.push("  scrollToStation: scrollToStation,");
    L.push("  openPanel: openPanel,");
    L.push("  closePanel: closePanel,");
    L.push("});");
    L.push("```");
    L.push("");
    L.push("Активация «Пульта» — делегирование контроллеру, без второго DOM-дерева:");
    L.push("```js");
    L.push("function activate() {");
    L.push("  setStatsHeatHover(false);");
    L.push("  const pult = pultApi();");
    L.push("  if (!pult) return;");
    L.push("  pult.activate();");
    L.push("}");
    L.push("function deactivate() {");
    L.push("  setStatsHeatHover(false);");
    L.push("  const pult = MR.pult;");
    L.push("  if (!pult || typeof pult.deactivate !== \"function\") return;");
    L.push("  if (!closeGroupEditorForLayout()) return false;");
    L.push("  pult.deactivate();");
    L.push("}");
    L.push("```");
    L.push("");
    L.push("«Карточки» замораживают/размораживают существующие модули (`js/ui/layouts/cards.js`):");
    L.push("```js");
    L.push("function activate() {");
    L.push("  restoreNav();");
    L.push("  setModulesActive(true);");
    L.push("  setStatsHeatHover(true);");
    L.push("}");
    L.push("function deactivate() {");
    L.push("  saveNav();");
    L.push("  setModulesActive(false);");
    L.push("  setStatsHeatHover(false);");
    L.push("}");
    L.push("MR.layouts.register({");
    L.push("  id: \"cards\",");
    L.push("  label: \"Карточки\",");
    L.push("  capabilities: capabilities,");
    L.push("  init: init,");
    L.push("  activate: activate,");
    L.push("  deactivate: deactivate,");
    L.push("  openView: openView,");
    L.push("  openSettings: openSettings,");
    L.push("  focusSearch: focusSearch,");
    L.push("  scrollToStation: scrollToStation,");
    L.push("  isOverlayOpen: isOverlayOpen,");
    L.push("  drawStream: drawStream,");
    L.push("});");
    L.push("```");
    L.push("");
    L.push("Твоя компоновка повторяет эту форму, но регистрировать себя не должна:");
    L.push("загрузчик (`MR.layoutLoader.install`) сам обернёт вернувшийся объект в");
    L.push("адаптер и вызовет `MR.layouts.register`. Верни из IIFE объект методов.");
    L.push("");

    /* -------------------------------------------------------------------- */
    /* 5. Контракт файла компоновки                                          */
    /* -------------------------------------------------------------------- */
    L.push("## 5. Контракт файла компоновки");
    L.push("");
    L.push("Жизненный цикл:");
    L.push("- `code` исполняется ОДИН раз при установке (инлайновый `<script>`);");
    L.push("  верхнеуровневые побочные эффекты запрещены — создавай DOM в `activate`.");
    L.push("- `activate()` — построить интерфейс в своей поверхности, подписаться");
    L.push("  на стор, включить обработчики. Может быть вызван повторно после");
    L.push("  `deactivate()` (возврат в компоновку) — не плоди дубли.");
    L.push("- `deactivate()` — снять подписки/таймеры/слушатели, убрать свои узлы,");
    L.push("  снять команды. Обязан быть идемпотентным.");
    L.push("- `dispose()` — окончательное освобождение при удалении компоновки;");
    L.push("  вызывай `deactivate()` и обнуляй ссылки.");
    L.push("");
    L.push("Поверхность (её создаёт загрузчик ДО `activate`):");
    L.push("```js");
    L.push("var root = document.querySelector('[data-layout-surface=\"" + id + "\"]');");
    L.push("```");
    L.push("Это `div#custom-layout-root.custom-layout`; на `<html>` на время жизни");
    L.push("стоит `data-custom-layout=\"<id>\"`, а `css/layouts/custom.css` скрывает");
    L.push("встроенные экраны. Атрибут `data-layout` на `<html>` ставит менеджер;");
    L.push("ты его только читаешь (и не переписываешь). Если поверхности нет —");
    L.push("брось `Error` с понятным текстом: менеджер откатит переход и покажет");
    L.push("причину тостом.");
    L.push("");
    L.push("Ресурсы — только через `MR.lifecycle.createScope(name)`; `scope.store`,");
    L.push("`scope.on`, `scope.timeout`, `scope.interval`, `scope.raf`, `scope.add`.");
    L.push("Один `dispose()` снимает всё. Своих `setInterval`/`addEventListener`");
    L.push("без снятия не оставляй — это утечка. Свои команды регистрируй через");
    L.push("`MR.commands.register` и снимай `MR.commands.unregister` в `deactivate`.");
    L.push("");
    L.push("Изоляции и песочницы НЕТ: код получает весь `MR` и доверенный DOM.");
    L.push("Ошибка `activate` откатывается менеджером на прежнюю компоновку.");
    L.push("");

    /* -------------------------------------------------------------------- */
    /* 6. API проекта                                                        */
    /* -------------------------------------------------------------------- */
    L.push("## 6. API проекта: практический справочник");
    L.push("");
    L.push("### 6.1 Состояние и селекторы `MR.store`");
    L.push("`MR.store.state` — только чтение. Важные ключи:");
    L.push("- `stations`, `favorites` (Set), `groups`, `recent`;");
    L.push("- `nav` (`{scope, groupId, query, workingOnly}`), `view`;");
    L.push("- `playback` (`status`, `stationId`, `isPlaying`, `url`, `bitrate`,");
    L.push("  `sourceLabel`, `error`), `volume` (0..1), `muted`;");
    L.push("- `health[id]` (`{sources, checkedAt}`), `healthProgress`;");
    L.push("- `ui` (`layout`, `theme`, `bgEnabled`, `perfMode`, `stationView`, `pult`…).");
    L.push("Селекторы: `findStation(id)`, `getCurrentStation()`, `getVisibleStations()`,");
    L.push("`getPanelStations()`, `getGroup(id)`, `getGroupOfStation(id)`,");
    L.push("`getRecentStations()`, `getHealth(id)`, `getHealthSummary()`,");
    L.push("`isStationWorking(id)`, `getStationSources(station)`,");
    L.push("`isPerfModeAvailable()`, `isPerfModeActive()`.");
    L.push("Действия: `setNav(patch)` (поиск/фильтр/категория), `setView(view)`,");
    L.push("`setVolume(0..1)`, `toggleMute()`, `toggleFavorite(id)`,");
    L.push("`markStationPlayed(id)`, `setLayout(id)` (только по явному действию");
    L.push("пользователя). Прямая запись в `state` и `localStorage` запрещена.");
    L.push("");
    L.push("### 6.2 События стора");
    L.push("`playback`, `stations`, `favorites`, `groups`, `recent`, `filters`,");
    L.push("`view`, `volume`, `ui`, `health`, `health:progress`, `timemachine`,");
    L.push("`nowplaying`, `record`, `network`. Подписывайся ТОЛЬКО через");
    L.push("`scope.store(\"playback\", render)` — `dispose()` снимет подписку.");
    L.push("Некоторые события приходят без payload — читай `MR.store.state`.");
    L.push("");
    L.push("### 6.3 Команды `MR.commands.run(id, payload)`");
    L.push("Реальные id (сверены с `index.html` и модулями):");
    L.push("- транспорт: `playback:toggle`, `playback:stop`, `playback:next`,");
    L.push("  `playback:prev`, `playback:random`, `playback:mute`;");
    L.push("- станция/плеер: `station:play` (`{dataset:{stationId}}`),");
    L.push("  `station:favorite`, `player:favorite`, `station:add`, `station:edit`,");
    L.push("  `station:share`, `station:repair`, `station:assign-hotkey`;");
    L.push("- разделы: `view:stations`, `view:favorites`, `view:equalizer`,");
    L.push("  `view:recordings`, `filter:working`, `filter:recent`, `recent:clear`,");
    L.push("  `stations:view`, `search:open`, `search:voice`;");
    L.push("- настройки/данные: `settings:open`, `settings:export`,");
    L.push("  `settings:import`, `stats:open`, `stats:export-json`,");
    L.push("  `stats:export-csv`, `stats:reset`, `health:check`,");
    L.push("  `health:check-station`, `timer:start` (`{dataset:{minutes}}`),");
    L.push("  `timer:cancel`, `record:toggle`, `recordings:clear`,");
    L.push("  `recordings:autoplay`, `recordings:repeat`, `timemachine:export`,");
    L.push("  `timemachine:clip`, `eq:reset`, `eq:compat-reset`;");
    L.push("- группы/фоны/UI: `group:create`, `group:edit`, `group:delete`,");
    L.push("  `group:filter`, `group:clear-filter`, `group:share`,");
    L.push("  `background:select`, `background:clear`, `background:add-url`,");
    L.push("  `ui:theme`, `ui:perf-mode`, `ui:panel-opacity`, `ui:pip`,");
    L.push("  `ui:command-palette`, `shortcuts:open`, `layouts:custom-panel`.");
    L.push("Кнопка: `<button type=\"button\" data-command=\"playback:toggle\">`;");
    L.push("шина обрабатывает клик сама. `MR.commands.run` возвращает boolean.");
    L.push("Не выдумывай id: неизвестная команда даёт warning и `false`.");
    L.push("");
    L.push("### 6.4 Звук, визуализация, общие сервисы");
    L.push("- `MR.audio`: `playStation(id)`, `toggle()`, `stop()`, `next()`, `prev()`,");
    L.push("  `random()`, `pause()`, `isCompat()`. Создавать `<audio>`, `AudioContext`");
    L.push("  или второй rAF-цикл ЗАПРЕЩЕНО — звук один на приложение.");
    L.push("- `MR.visualizer` — общий цикл кадров. При `streamWave: true` менеджер");
    L.push("  зовёт твой `drawStream(analysis)`: нарисуй кадр на своём canvas и");
    L.push("  верни `true`; своего rAF не заводи. `MR.timemachine` (`playFrom`,");
    L.push("  `seek`, `resume`, `returnLive`, `exportClip`) — при `timeMachine: true`.");
    L.push("- `MR.domHost.mount({id, nodeOrFactory, host, className, hidden})`,");
    L.push("  `unmount(id)`, `returnAll()`, `isMounted(id)` — единственный способ");
    L.push("  перенести общий узел (`#info-card`, `#panel-recordings`, `#bg-gallery`).");
    L.push("- `MR.toast.success/error/warning/info`, `MR.modal.open/close/confirm` —");
    L.push("  вместо `alert`/`confirm`. `MR.modal.confirm` возвращает Promise<boolean>.");
    L.push("- `MR.utils`: `el`, `clamp`, `formatBytes`, `formatRelative`, `pluralRu`,");
    L.push("  `debounce`, `prefersReducedMotion`, `normalizeSearchText`,");
    L.push("  `parseSearchQuery`, `matchSearchQuery`.");
    L.push("- `MR.config`: `views`, `layouts`, `layoutLabels`, `playbackLabels`,");
    L.push("  `limits`. `MR.health.setObservableStations(map, id)` — `Map`");
    L.push("  `stationId → {el}` видимых строк; владелец уже назначен менеджером,");
    L.push("  передавай свой `id`.");
    L.push("- `MR.layouts`: изнутри компоновки можно читать `activeId()`,");
    L.push("  `capabilities()`, `isActive(id)`, подписываться `onChange(fn)`;");
    L.push("  `register`/`unregister`/`apply`/`route` самой компоновкой не зовутся.");
    L.push("- `MR.layoutLoader` (`getInstalled`, `confirmActivation`, `exitToDefault`)");
    L.push("  — только для панели управления, НЕ для кода компоновки.");
    L.push("");

    /* -------------------------------------------------------------------- */
    /* 7. Планка качества                                                    */
    /* -------------------------------------------------------------------- */
    L.push("## 7. Планка качества: рабочая компоновка, а не заглушка");
    L.push("");
    L.push("Обязательный минимум функциональности:");
    L.push("- список станций: все / избранное / недавние / группы, поиск по `nav.query`,");
    L.push("  фильтр «только рабочие», пустое состояние и состояние ошибки;");
    L.push("- текущая станция: имя, жанр, статус (`playback.status`), источник/битрейт;");
    L.push("- транспорт: play/pause, stop, next, prev — через `MR.commands.run`;");
    L.push("- громкость и mute (ползунок + кнопка), ★ текущей станции;");
    L.push("- точки здоровья источников (`MR.store.getHealth`) и их обновление;");
    L.push("- вход в настройки (`settings:open`) и фокус в поиск (`focusSearch`);");
    L.push("- обработка пустых/ошибочных состояний без падения и без `alert`;");
    L.push("- клавиатура и видимый фокус (`:focus-visible`), Enter/Esc в своих слоях;");
    L.push("- адаптив 390/720/1080/1440, светлая и тёмная тема, `prefers-reduced-motion`;");
    L.push("- отсутствие утечек: всё снято в `deactivate`/`dispose`.");
    L.push("");
    L.push("Возможности включай только вместе с реализацией:");
    L.push("- `panelHost: true` — реализуй `openPanel(spec)`/`closePanel()`; иначе");
    L.push("  общие панели уйдут в модалку. Учти ограничение текущего ядра:");
    L.push("  `manifest.toAdapter`/загрузчик прокидывают маршруты `openView`,");
    L.push("  `openSettings`, `focusSearch`, `isOverlayOpen`, `drawStream`,");
    L.push("  `scrollToStation`; `openPanel` в этот список пока не входит — если");
    L.push("  панели нужны обязательно, опиши это в ответе, но не обещай в");
    L.push("  `capabilities` то, чего ядро не вызовет.");
    L.push("- `streamWave: true` — реализуй `drawStream(analysis)` и canvas;");
    L.push("- `timeMachine: true` — дай управление общей тайм-машиной;");
    L.push("- `perfMode`/`voiceSearch`/`backgroundVisualizer` — только если реально");
    L.push("  реализованы соответствующие экраны/режимы, а не ради галочки.");
    L.push("");

    /* -------------------------------------------------------------------- */
    /* 8. 11 возможностей                                                    */
    /* -------------------------------------------------------------------- */
    L.push("## 8. 11 возможностей (`capabilities`)");
    L.push("");
    L.push("| ключ (тип) | что обещает | что обязательно реализовать |");
    L.push("|---|---|---|");
    keys.forEach(function (key) {
      L.push("| " + key + " (" + capabilityType(manifest, key) + "): " +
        (CAPABILITY_PURPOSE[key] || "возможность компоновки") + " | " +
        (CAPABILITY_OBLIGATION[key] || "реализовать по факту") + " |");
    });
    L.push("");
    L.push("В `requires` перечисляй только те ключи, без которых код не работает.");
    L.push("Общие модули по `capabilities` решают, включать ли визуализацию,");
    L.push("панели, `perfMode` и маршруты. Ложное обещание = сломанный интерфейс.");
    L.push("");

    /* -------------------------------------------------------------------- */
    /* 9. DOM/CSS-контракт                                                   */
    /* -------------------------------------------------------------------- */
    L.push("## 9. DOM/CSS-контракт");
    L.push("");
    L.push("Каждое правило CSS начинай со скоупа `html[data-layout=\"" + id + "\"]`.");
    L.push("Запрещены `!important`, `@import`, `@font-face`, глобальные селекторы и");
    L.push("правки общих файлов `css/`. Вложенные `@media`/`@supports`/`@container`");
    L.push("разрешены, но селекторы внутри тоже со скоупом. `@keyframes` — можно.");
    L.push("");
    L.push("Токены (меняются темой, не хардкодь цвета): `--bg-0`, `--bg-1`,");
    L.push("`--bg-2`, `--surface`, `--surface-2`, `--surface-3`, `--border`,");
    L.push("`--border-soft`, `--border-strong`, `--text`, `--text-muted`,");
    L.push("`--text-dim`, `--accent`, `--accent-2`, `--accent-3`, `--accent-ink`,");
    L.push("`--success`, `--warning`, `--danger`, `--radius-sm/md/lg/xl/pill`,");
    L.push("`--shadow-sm/md/lg`, `--ease`, `--ease-out`.");
    L.push("Брейкпоинты проекта: 1080, 900, 720, 640 px. Светлая тема —");
    L.push("`html[data-layout=\"" + id + "\"][data-theme=\"light\"]` (атрибут");
    L.push("`data-layout` всегда идёт первым — по нему проверяется скоуп);");
    L.push("движение — через `--ease`, при `prefers-reduced-motion: reduce`");
    L.push("анимации отключай.");
    L.push("");
    L.push("Рабочий CSS-пример (классы совпадают с примером кода из раздела 10):");
    L.push("```css");
    L.push("html[data-layout=\"" + id + "\"] .my-root {");
    L.push("  display: grid;");
    L.push("  gap: 12px;");
    L.push("  padding: 20px;");
    L.push("  min-height: 100vh;");
    L.push("  background: var(--bg-1);");
    L.push("  color: var(--text);");
    L.push("}");
    L.push("html[data-layout=\"" + id + "\"] .my-station {");
    L.push("  display: flex;");
    L.push("  gap: 10px;");
    L.push("  align-items: center;");
    L.push("  padding: 10px 12px;");
    L.push("  border: 1px solid var(--border);");
    L.push("  border-radius: var(--radius-md);");
    L.push("  background: var(--surface);");
    L.push("  transition: border-color 160ms var(--ease);");
    L.push("}");
    L.push("html[data-layout=\"" + id + "\"] .my-station:hover {");
    L.push("  border-color: var(--accent);");
    L.push("}");
    L.push("html[data-layout=\"" + id + "\"][data-theme=\"light\"] .my-root {");
    L.push("  background: var(--bg-0);");
    L.push("}");
    L.push("@media (max-width: 720px) {");
    L.push("  html[data-layout=\"" + id + "\"] .my-root { padding: 12px; }");
    L.push("}");
    L.push("@media (prefers-reduced-motion: reduce) {");
    L.push("  html[data-layout=\"" + id + "\"] .my-station { transition: none; }");
    L.push("}");
    L.push("```");
    L.push("");
    L.push("Общие DOM-id переименовывать/удалять нельзя: `#app-header`, `#main`,");
    L.push("`#pult-root`, `#toast-region`, `#modal-settings`, `#modal-confirm`,");
    L.push("`#setting-layout`, `#pult-panel-layer`, `#station-name`, `#stations-search`,");
    L.push("`#health-progress`; классы `.modal`, `.toast`, `.card`, `.pult-*`.");
    L.push("Свои узлы — `document.createElement`/`MR.dom.el`, текст — `textContent`.");
    L.push("Полный контракт узлов — AI_PROMPT.md §7; переименовывать id нельзя.");
    L.push("");

    /* -------------------------------------------------------------------- */
    /* 10. Полный пример кода                                                */
    /* -------------------------------------------------------------------- */
    L.push("## 10. Полный пример `code` (id «" + id + "»), 119 строк");
    L.push("");
    L.push("Это скелет рабочей компоновки: поверхность, шапка, поиск, список,");
    L.push("статус, транспорт, ★, health-точки, маршруты и очистка. Замени");
    L.push("разметку/классы под свой дизайн, сохранив контракт.");
    L.push("");
    L.push("```js");
    L.push("(function () {");
    L.push("  \"use strict\";");
    L.push("  var ID = \"my-layout\";");
    L.push("  var scope = null, root = null, list = null, search = null, status = null;");
    L.push("");
    L.push("  function el(tag, className, text) {");
    L.push("    return MR.dom.el(tag, { class: className, text: text });");
    L.push("  }");
    L.push("");
    L.push("  function stationStatus() {");
    L.push("    var station = MR.store.getCurrentStation();");
    L.push("    var playback = MR.store.state.playback;");
    L.push("    if (!station) return \"Станция не выбрана\";");
    L.push("    return station.name + \" · \" + (MR.config.playbackLabels[playback.status] || playback.status);");
    L.push("  }");
    L.push("");
    L.push("  function healthDot(stationId) {");
    L.push("    var health = MR.store.getHealth(stationId);");
    L.push("    var dot = el(\"span\", \"my-station__dot\");");
    L.push("    var ok = health && health.sources && health.sources.some(function (s) { return s.ok; });");
    L.push("    dot.dataset.state = ok ? \"ok\" : (health ? \"bad\" : \"unknown\");");
    L.push("    dot.setAttribute(\"aria-hidden\", \"true\");");
    L.push("    return dot;");
    L.push("  }");
    L.push("");
    L.push("  function renderList() {");
    L.push("    if (!list) return;");
    L.push("    list.textContent = \"\";");
    L.push("    var stations = MR.store.getVisibleStations();");
    L.push("    if (!stations.length) {");
    L.push("      list.appendChild(el(\"p\", \"my-root__empty\", \"Ничего не найдено.\"));");
    L.push("      return;");
    L.push("    }");
    L.push("    stations.forEach(function (station) {");
    L.push("      var row = el(\"li\", \"my-station\");");
    L.push("      var play = el(\"button\", \"my-station__play\", \"▶\");");
    L.push("      play.type = \"button\";");
    L.push("      play.dataset.stationId = station.id;");
    L.push("      row.appendChild(play);");
    L.push("      row.appendChild(el(\"span\", \"my-station__name\", station.name));");
    L.push("      row.appendChild(healthDot(station.id));");
    L.push("      list.appendChild(row);");
    L.push("    });");
    L.push("  }");
    L.push("");
    L.push("  function render() { renderStatus(); renderList(); }");
    L.push("");
    L.push("  function onListClick(event) {");
    L.push("    var row = event.target.closest(\"[data-station-id]\");");
    L.push("    if (!row) return;");
    L.push("    MR.commands.run(\"station:play\", { dataset: { stationId: row.dataset.stationId } });");
    L.push("  }");
    L.push("");
    L.push("  function onSearch() { MR.store.setNav({ query: search.value }); }");
    L.push("");
    L.push("  function build() {");
    L.push("    root.textContent = \"\"; root.classList.add(\"my-root\");");
    L.push("    var head = el(\"header\", \"my-root__head\");");
    L.push("    status = el(\"p\", \"my-root__status\", stationStatus());");
    L.push("    search = el(\"input\", \"my-root__search\");");
    L.push("    search.type = \"search\";");
    L.push("    search.placeholder = \"Поиск станции\";");
    L.push("    search.addEventListener(\"input\", onSearch);");
    L.push("    head.appendChild(status);");
    L.push("    head.appendChild(search);");
    L.push("    list = el(\"ul\", \"my-root__list\");");
    L.push("    list.addEventListener(\"click\", onListClick);");
    L.push("    root.appendChild(head);");
    L.push("    root.appendChild(list);");
    L.push("  }");
    L.push("");
    L.push("  function subscribe() {");
    L.push("    scope = MR.lifecycle.createScope(\"layout:\" + ID);");
    L.push("    [\"playback\", \"stations\", \"favorites\", \"groups\", \"health\"].forEach(function (e) {");
    L.push("      scope.store(e, render);");
    L.push("    });");
    L.push("    scope.store(\"filters\", renderList);");
    L.push("    scope.store(\"volume\", renderStatus);");
    L.push("  }");
    L.push("");
    L.push("  return {");
    L.push("    activate: function () {");
    L.push("      root = document.querySelector('[data-layout-surface=\"' + ID + '\"]');");
    L.push("      if (!root) throw new Error(\"Поверхность компоновки не найдена\");");
    L.push("      build();");
    L.push("      subscribe();");
    L.push("      render();");
    L.push("    },");
    L.push("    deactivate: function () {");
    L.push("      if (list) list.removeEventListener(\"click\", onListClick);");
    L.push("      if (search) search.removeEventListener(\"input\", onSearch);");
    L.push("      if (scope) { scope.dispose(); scope = null; }");
    L.push("      if (root) root.textContent = \"\";");
    L.push("      root = list = search = status = null;");
    L.push("    },");
    L.push("    dispose: function () { this.deactivate(); },");
    L.push("    openView: function (view) {");
    L.push("      if (view === \"stations\") MR.store.setNav({ scope: \"all\" });");
    L.push("      else if (view === \"favorites\") MR.store.setNav({ scope: \"favorites\" });");
    L.push("      else return false;");
    L.push("      render();");
    L.push("      return true;");
    L.push("    },");
    L.push("    openSettings: function () { return false; },");
    L.push("    focusSearch: function () {");
    L.push("      if (!search) return false;");
    L.push("      search.focus();");
    L.push("      return true;");
    L.push("    },");
    L.push("    isOverlayOpen: function () { return Boolean(MR.modal && MR.modal.hasOpen); },");
    L.push("    scrollToStation: function (stationId) {");
    L.push("      var row = list && list.querySelector('[data-station-id=\"' + stationId + '\"]');");
    L.push("      if (!row) return false;");
    L.push("      row.scrollIntoView({ block: \"nearest\" });");
    L.push("      return true;");
    L.push("    },");
    L.push("    drawStream: function () { return false; }");
    L.push("  };");
    L.push("})();");
    L.push("```");
    L.push("");
    L.push("В манифесте этот код едет ОДНОЙ строкой с экранированными кавычками.");
    L.push("Если нужен `panelHost`/`streamWave`, добавь в объект `openPanel`/");
    L.push("`closePanel`/`drawStream` — но только вместе с реальной реализацией.");
    L.push("`openSettings` возвращает `false`, если своей поверхности настроек");
    L.push("нет: общий модуль откроет стандартное окно. Не зови `settings:open`");
    L.push("изнутри `openSettings` — это замкнёт маршрут сам на себя.");
    L.push("");

    /* -------------------------------------------------------------------- */
    /* 11. Запреты и чек-лист                                                */
    /* -------------------------------------------------------------------- */
    L.push("## 11. Жёсткие запреты (§2 AI_PROMPT) и чек-лист");
    L.push("");
    L.push("- ES-модули (`import`/`export`), сборка, npm-зависимости, подключение");
    L.push("  чужих файлов — только один JSON с инлайновыми CSS/JS.");
    L.push("- `innerHTML` с пользовательскими данными, `eval`, `new Function`.");
    L.push("- `alert`/`confirm`/`prompt` — только `MR.toast`/`MR.modal`.");
    L.push("- второй `requestAnimationFrame`-цикл, второй `<audio>`/`AudioContext`.");
    L.push("- прямая запись в `MR.store.state` и `localStorage` (только действия/MR.storage).");
    L.push("- переименование/удаление общих DOM-id и запись `data-layout`.");
    L.push("- `console.log` (допустимы `console.warn`/`console.error`).");
    L.push("- CSS вне `html[data-layout=\"" + id + "\"]`, `!important`, `@import`, `@font-face`.");
    L.push("- сеть, загрузка шрифтов/картинок, `fetch` за данными компоновки.");
    L.push("");
    L.push("Чек-лист перед ответом:");
    L.push("- [ ] ответ — ровно один JSON-объект, без markdown и текста вокруг;");
    L.push("- [ ] `format`, `api`, `id`, `label`, `capabilities`, `styles`, `code` на месте;");
    L.push("- [ ] id свободен (не console и не cards), совпадает со скоупом CSS и с кодом;");
    L.push("- [ ] `styles`/`code` — строки, кавычки экранированы, JSON валиден;");
    L.push("- [ ] `code` — IIFE с `activate`/`deactivate`/`dispose` и маршрутами;");
    L.push("- [ ] `capabilities` честные, каждая true-возможность реализована;");
    L.push("- [ ] CSS заскоплен, токены/темы/reduced-motion учтены;");
    L.push("- [ ] нет сети, сборки, зависимостей, второго аудио/rAF, `console.log`;");
    L.push("- [ ] клавиатура/фокус, пустые и ошибочные состояния, очистка ресурсов.");
    L.push("");
    L.push("## 12. Как отвечать");
    L.push("");
    L.push("Верни только JSON-объект. Пояснения, план, комментарии и markdown-");
    L.push("обёртку в файл не включай: всё, что не входит в JSON, будет отброшено");
    L.push("или сломает установку. Если сомневаешься в возможности — не объявляй");
    L.push("её, а сделай меньший, но полностью рабочий экран.");

    return L.join("\n");
  }

  MR.layoutPrompt = { build: build };
})(window);
