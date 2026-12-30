# Архитектура MultiRadio

> **Агентам и нейросетям:** сначала [AI_PROMPT.md](AI_PROMPT.md) — там
> контракты, API, DOM/CSS-классы и маршруты «задача → файлы». Этот документ —
> глубокое описание потоков данных и инвариантов; к нему обращаются при
> изменении архитектуры.
>
> Версия: **3.23.9** · обновлено: 2026-12-31.

Документ для людей и нейросетей: где что лежит, кто за что отвечает,
как модули общаются и куда добавлять новое.

## Принципы

1. **Один файл — одна ответственность.** Никаких «God object» на 1500 строк.
2. **DOM только в `ui/` и `visualizer/`.** `core/` и `services/` не знают
   о разметке (исключения: `core/dom.js` — тонкая обёртка, и offscreen canvas
   для обложки уведомления в `services/media-session.js`).
3. **Единый источник истины — `MR.store`.** UI не меняет состояние напрямую,
   а вызывает действие; стор публикует событие; подписчики перерисовываются.
4. **Действия через команды.** Любая кнопка с `data-command="..."` вызывает
   обработчик из `ui/commands.js`: один обработчик — много точек входа.
5. **Классические скрипты, без сборки.** Проект открывается двойным кликом по
   `index.html`; ES-модули на `file://` заблокированы CORS. Каждый файл — IIFE,
   который дописывает себя в глобальный namespace `window.MR`. `services/playlist.js`
   может вызывать `store.addStation` (сервисы знают о `core/`), а `ui/` — о них.
6. **Один постоянный `requestAnimationFrame`-цикл на приложение** — в
   `visualizer/index.js`. Одноразовые rAF-кадры (фокус после открытия,
   добавление класса, коалесинг перерисовки списков) допустимы. Временные
   циклы — `ui/reorder.js` и `ui/cards-panels.js`: они живут только во время
   активного жеста перетаскивания и снимаются на `pointerup`/`cancel`.
7. **Фоновая работа гейтится минималистичным режимом.** Сервис, который тратит
   CPU/сеть/память в фоне, обязан проверять `store.state.ui.perfMode`.
8. **Внешних сервисов нет.** Голосовое распознавание — Web Speech API,
   понимание — встроенная модель браузера или локальный матчер; запись,
   статистика и записи эфира остаются на устройстве.

## Порядок загрузки

```text
utils → config/app → config/stations → config/equalizer → config/search-providers
→ config/backgrounds → storage → state → dom → lifecycle → analyser → audio → media-session
→ network → health → radio-search → playlist → stats → recordings → recorder
→ now-playing → timemachine → share → qr
→ toast → modal → commands → shared/dom-host → views → nav → header → player → stations → groups
→ shared/ghost-tilt → reorder → cards-panels → equalizer → station-form → station-search
→ station-repair → settings → newyear
→ info → stats-heatmap → stats → sleep-timer → voice-search → recorder → recordings → timemachine
→ theme → panels → wallpaper → performance → pip → command-palette → shortcuts
→ visualizer/mini → visualizer/background → visualizer/index
→ layouts/transition → layouts/manager → layouts/cards → layouts/console
→ pult/icons → pult/library → pult/table → pult/player → pult/settings → pult/menus
→ pult/group-edit → pult/panels → pult/sidebar → pult/index
→ main
```

CSS подключается в порядке `base → layouts/base → components → palette → player →
layouts/cards → visualizer → wallpaper → panels → nav-view → repair → reorder →
layouts/cards-panels → layouts/console → layout-transition → performance → newyear`.
Порядок важен для перекрытия: `palette.css` после `components.css` (модалка
палитры), `panels.css` перекрывает `.card` из `components.css`,
`wallpaper.css` идёт после `visualizer.css`; `layout-transition.css` — после
обеих компоновок (переход перекрывает их раскладку), `performance.css` — после
перехода, `newyear.css` — последним (сезонные правила перекрывают оформление
плеера и шапки, но не сам минималистичный режим).
`css/layouts/cards-panels.css` идёт после `cards.css` и `reorder.css` (сетка
панелей «Карточек» и вариант призрака перекрывают базовые правила щели) и до
`console.css`.
`css/layouts/base.css` — базовое представление (бывший `layout.css`),
`css/layouts/cards.css` — deck «Карточек» (плеер, волна, вкладки, станции,
адаптив; layout-правила под `html[data-layout="cards"]`), а
`css/layouts/console.css` — «Пульт» (бывший `pult.css`, T08). `player.css`
держит только общие панели (эквалайзер и архив записей).

`main.js` инициализирует сервисы и UI в порядке зависимостей: `media-session`
после `audio`, `MR.pult.init()` до визуализатора (инициализация модулей
«Пульта» без активации), затем `MR.layouts.init()` — первичная активация
представления по `ui.layout` (цикл визуализатора сразу знает об активной
полосе «Пульта»), затем `MR.cardsPanels.init()` — сетка и порядок панелей
«Карточек» после активации представления; `MR.pip.init()` после `performance` и до
`command-palette` (палитра при построении пунктов читает `MR.pip.supported`),
`shortcuts` после `performance` и всех профильных UI-модулей; при выгрузке
страницы `mediaSession.dispose()` и `shortcuts.dispose()` вызываются
до `audio.dispose()`.

Порядок JS важен только для кода, исполняемого при загрузке. Все обращения
к другим модулям внутри функций безопасны: `main.js` вызывает `init()` после
загрузки всех файлов, в том же порядке зависимостей.

`ui/stats.js` и `services/stats.js` (а также `ui/recorder.js` и
`services/recorder.js`, `ui/timemachine.js` и `services/timemachine.js`) —
разные файлы с одинаковыми именами: первые рисуют интерфейс, вторые работают
с данными и браузерными API.

## Панельные слои «Пульта» (B03/B04/B05/B10/B21)

Основная панель `#pult-main` может показывать контентный слой
`#pult-panel-layer` вместо таблицы (`MR.layouts.route("openPanel", {id, title,
subtitle, mount, onClose, closable})`; `Pult.panels.open` — та же
точка входа для кода «Пульта»): шапка/таблица скрываются классом
`.pult-main--layered`, плеер и строка состояния остаются видимыми и
кликабельными. Слой используют: «Источники и сеть» (перенос `#info-card`),
настройки «Пульта» (`pult/settings.js` строит контент через
`buildDom`/`mountInto`; слой открывается с `wide: true`, как статистика и
редактор группы), статистика (перенос `.stats-panel` с живым heatmap
canvas — ResizeObserver переезжает вместе с контейнером) и поиск по
каталогам (перенос `.modal__panel`). Ссылка библиотеки
`[data-pult-open]` с тем же id подсвечивается как активная вкладка
(`Pult.panels.highlight`). За перенос отвечает `MR.domHost` (T07), за сам
слой — `js/ui/pult/panels.js` (T11); fallback при недоступном слое — прежние
модалки. `#pult-panel-layer` и `#pult-layer-title/subtitle/body/actions`
создаются JS, в `index.html` их нет.
Поверх контентного слоя и навигации открывается плавающая панель
`#pult-panel-modal` (маршрут `MR.layouts.route("openFloatingPanel", spec)`,
реализация — `Pult.openFloatingPanel`): контент строит `mount(body)`,
`onClose` вызывается один раз, `state.nav` не меняется. Её использует
панель «Свои компоновки» в «Пульте».
`--pult-layer-width` остаётся ограничением «летающих» панелей; `wide: true`
снимает его для настроек, статистики и редактора группы.
Фон `.pult-panel-layer` — `transparent`: сквозь слой видны `body`/`--pult-bg`
и `#bg-wallpaper`. Таблица «Все станции» добавляет вторую заливку
`--pult-main` (`.pult-tablewrap` поверх `#pult-main`), поэтому настройки
(`.pult-layer__body .pult-settings`), `.stats-panel`, редактор группы
(`.pult-layer__body .pult-group-edit`) и панель поиска (`.pult-search-panel`)
получают такую же вторую заливку — плотность фона совпадает с таблицей.
У `.pult-layer__head`/`.pult-layer__body` своих плотных фонов нет;
`#info-card` сохраняет свой. 3.18.14: в слое у `.pult-embedded-panel` снят
потолок `max-height: 70vh` (правило T09 с префиксом компоновки — иначе
перебивало по специфичности), а `.stats-panel` тянется на всю высоту слоя
(`min-height: 100%`): иначе под панелью оставалась полоса без второй заливки.
3.18.15: `.pult-search-panel` в слое больше не `transparent` — та же вторая
заливка `--pult-main !important` и `min-height: 100%`.

3.18.8: «Общие настройки…» в верхнем меню «Пульт» — отдельная плавающая
панель `#pult-panel-modal` (`Pult.openGeneralSettings()`), а не модалка
`#modal-settings`. В её `#pult-panel-body` через `MR.domHost` (id
`settings-general`, class `pult-embedded-panel`) переносится ровно
`#settings-panel-general` (без `#settings-panel-layout`); закрытие,
деактивация «Пульта» и смена категории возвращают узел в `#modal-settings`.
`openLegacySettings()`/`settings:open-legacy` остаются для совместимости.

B21: «Настройки пульта», «Статистика» и «Записи» — не одноразовые панели, а
состояния навигации `state.nav.scope` (`settings`/`stats`/`recordings`),
равноправные категориям `all`/`favorites`/`recent`: `Pult.syncPageLayer()`
открывает/закрывает слой по scope, `ui.nav.console` обновляется на каждое
изменение навигации (reload и переключение компоновок восстанавливают раздел).
Слой настроек/статистики создаётся с `closable:false` — кнопки «Назад» нет,
выход — другая категория библиотеки или Esc (возврат в прежнюю категорию).
«Записи» — страница С кнопкой «Назад» (`closable:true`): контент
`#panel-recordings` монтируется через `MR.domHost` (id `panel-recordings`,
`MR.recordingsUI.load()` при открытии), «Назад»/Esc возвращают в
`pageReturn`-категорию/группу (с прежними `query`/`workingOnly`), а выход
синхронизирует `state.view` — иначе в «Карточках» осталась бы чужая вкладка
(`setNav` при выходе из `recordings` `view` не эмитит). Плавающие панели
(эквалайзер, «Источники и сеть», «Общие настройки») открываются модалкой
поверх слоя и не сбрасывают scope (`Pult.isPageLayerOpen()`). 3.18.13: редактор группы —
не плавающая панель: он всегда занимает контентный слой `#pult-panel-layer`
(id `group-edit`) в `#pult-main`, как «Все станции», с кнопкой «Назад»
(модальный дубль `openInModal` удалён). Слой страницы при этом закрывается как
смена слоя (`keepSource` → `Pult.panels.isSwitching()`), поэтому
`schedulePageExit` не сбрасывает `state.nav`; после закрытия редактора
`restorePageLayer()` (микрозадача) зовёт `Pult.syncPageLayer()` и возвращает
контент страницы. Остальные контентные слои (поиск станций) сохраняют прежнее
поведение.

## Свои компоновки (Ф0–Ф3, 3.23.0–3.23.8)

Пользователь прикрепляет JSON-файл компоновки; она становится равноправным
представлением в реестре `MR.layouts`, получает весь `MR` и собственную
поверхность. Слои:

- **Манифест** (`js/ui/layouts/manifest.js`) — чистый разбор без DOM/eval:
  `format: "multiradio-layout"`, `api: 1`, id-слаг 2–24 (не `console`/`cards`),
  label 1–60, 11 capabilities, `requires`, `styles`/`code`. `validateStyles`
  требует, чтобы каждое правило начиналось со `html[data-layout="<id>"]`, и
  запрещает `!important`/`@import`/`@font-face`. `toAdapter` собирает адаптер
  менеджера вокруг фабрики, возвращающей методы экземпляра.
- **Загрузчик** (`js/ui/layouts/loader.js`, `MR.layoutLoader`) — установка,
  хранение, активация, откат и удаление. `init()` вызывается в `main.js`
  ДО `store.init()`: читает `ui.customLayouts` из сырого снимка, проверяет
  файлы `MR.storage` (`multiradio:layout:<id>`), исполняет код и дописывает id
  в `config.layouts`/`layoutLabels` — иначе `hydrate` откатил бы `ui.layout`
  к «Пульту». Код исполняется инлайновым `<script data-layout-code>` с
  `textContent` (обёртка кладёт результат IIFE в
  `window.__MR_LAYOUT_MODULES__[id]`); CSS — `<style data-layout-style>`.
  Поверхность `#custom-layout-root[data-layout-surface="<id>"]` создаётся в
  `activate()` до вызова кода; на время активности на `<html>` стоит
  `data-custom-layout` (пишет только загрузчик), `data-layout` — только
  менеджер. Ошибка активации получает `error.layoutMessage` и откатывается
  менеджером. Удаление активной компоновки сначала переключает на «Пульт»,
  затем снимает адаптер/стиль/ключ после `MR.layoutTransition.whenIdle`.
  3.23.2: `isCustomLayout(id)`/`isCustomActive()` (по активному адаптеру),
  `confirmActivation(id) → Promise<boolean>` — `MR.modal.confirm` с
  предупреждением, сам не активирует (не-своя/без confirm → `true`);
  `announceActivation(id)` — один info-тост после `whenIdle`, только при
  `MR.layouts.activeId() === id`; `exitToDefault() → boolean` — закрывает
  общие модалки, `store.setLayout("console")`, info-тост; `false`, если
  активна не своя.
- **Хранение** — метаданные в `ui.customLayouts`, код и CSS в отдельных
  ключах `MR.storage`; в снимок/экспорт JSON они не входят. Количество
  компоновок не ограничено, ограничивают `maxBytes`, `maxCssBytes`,
  `maxCodeBytes` и `maxTotalBytes`; при переполнении — отказ без тихой
  потери, memory-fallback даёт предупреждение «до перезагрузки».
- **Панель** (`js/ui/custom-layouts.js`, `MR.customLayoutsUI`) — один контент
  на две поверхности: в «Пульте» — плавающая панель
  `MR.layouts.route("openFloatingPanel", spec)` (в «Пульте» —
  `#pult-panel-modal` поверх представления; обычный контентный слой
  закрывается, `state.nav` сохраняется), иначе — `route("openPanel")`
  (контентный слой) или `#modal-custom-layouts` (фолбэк). Attach
  `<input type=file>` + drop, список, activate/rename/remove, лимиты,
  ошибки, копирование промпта. 3.23.2: «Включить» сначала
  `confirmActivation`, отмена оставляет панель открытой; после `activate` —
  закрытие панели и один info-тост из загрузчика. Команда
  `layouts:custom-panel`, точки входа — меню «Пульт» и «Вид → Интерфейс».
- **Промпт** (`js/ui/layouts/prompt.js`) — детерминированное инженерное
  задание (579 строк): маршрут чтения репозитория (AI_PROMPT §0.0/§2/§5–§9/
  §18, `manager.js`/`manifest.js`, оба эталона — `console.js` + `js/ui/pult/*`
  и `cards.js` + `js/ui/cards-panels.js`/`stations.js`/`player.js`, CSS-каркас,
  `main.js`, тесты загрузчика), общий контракт адаптера с выдержками
  `MR.layouts.register`/`activate`/`deactivate`, жизненный цикл и поверхность,
  практический справочник API (состояние/селекторы/действия/события, реальные
  `data-command`/`MR.commands.run`, audio/visualizer/`drawStream`, domHost,
  toast/modal, `MR.layouts.*`, ограничение `MR.layoutLoader`), планка
  качества и обязательства `panelHost`/`streamWave`/`timeMachine`, таблица
  11 capabilities, DOM/CSS-контракт с токенами и брейкпоинтами, поля/лимиты
  манифеста с JSON-примером (валиден для `manifest.parse`) и рабочий
  IIFE-скелет. Без DOM/сети; при наличии репозитория ведёт по точным файлам,
  без него самодостаточен. 3.23.7: `build({wishes})` добавляет после §1
  раздел «Пожелания владельца» (текст в маркерах `<<<WISHES`/`WISHES>>>`,
  лимит 4000 символов), без пожеланий текст не меняется. 3.23.8: версия
  в заголовке промпта берётся из `MR.config.version`.

## Карта модулей

| Файл | Ответственность |
|---|---|
| `js/core/utils.js` | Чистые функции: `el`, `clamp`, `slugify`, `isHttpUrl`, `parseUrlList`, `normalizeBitrate`, `formatBitrate`, `pluralRu`, форматирование, `debounce`, `prefersReducedMotion`, `uid`, поиск с ё→е: `normalizeSearchText`/`parseSearchQuery`/`matchSearchQuery` (F13). |
| `js/core/storage.js` | Безопасная обёртка `localStorage` с fallback в память (чтение сначала из памяти — при переполнении квоты новое значение сразу видно); `peek` читает без удаления битой записи (сверка ревизий вкладок, T2). |
| `js/core/state.js` | Стор: состояние, селекторы, действия, события, нормализация, persist, импорт/экспорт (замена и слияние, единая `validateSnapshot` — D1), миграция v1; история «Недавних», свои пресеты EQ (с `preamp`), предусиление `setEqPreamp` (P0), ревизии снимка `rev` и защита двух вкладок (T2): `checkForeignWrite` перед debounce-записью, тихий merge настроек, выбор пользователя при конфликте данных (`resolveTabConflictChoice`); `updateGroup` сохраняет ручной порядок (D7), `uniqueId` укорачивает базу под лимит 48 с переносом связей при `hydrate` (D11), радиокнопки станций `setStationHotkey` (F15), выбор качества `setQuality` (F2), компоновки `setLayout(value, {silent})` и настройки «Пульта» `setPultPrefs` (`ui.layout`, `ui.pult`; по умолчанию `console`, старые снимки без поля получают основную компоновку); T04: единая навигация `state.nav` (`scope` `all/favorites/recent/group/equalizer/recordings/settings/stats` — B21, `groupId`, `query`, `workingOnly`) — `getNav`/`setNav`/`getNavMemory`/`setNavMemory`, проекции `deriveFilters`/`deriveView`; панели «Карточек» `getCardsPanels`/`setCardsPanels`/`setCardsPanelHidden`/`moveCardsPanel` (`ui.cardsPanels` = `{order, spans, hidden}`, нормализация известных id/ширин/скрытых, событие `ui` только при реальном изменении; правило «минимум одна видимая» — в UI); `filters` — производное, `setFilters` — алиас `setNav`. |
| `js/core/dom.js` | `$`, `$$`, `el`, `on`, `delegate`, `setText`, `setHidden`, `toggleClass`, `focusFirst`, `ready`. |
| `js/core/lifecycle.js` | `MR.lifecycle.createScope(name)` (T01): `on`/`store`/`add`/`timeout`/`interval`/`raf`, идемпотентный `dispose()`, `size`/`disposed`. `on` после `dispose` — no-op; ошибки освобождения не прерывают остальные. |
| `js/config/app.js` | Версия, ключи хранилища (состояние, автопроверка, статистика), интервалы, лимиты (источники/битрейт, станции/группы/фоны, недавние, свои пресеты EQ), 4 раздела, 6 фоновых режимов, 3 мини-режима, 3 уровня прозрачности, окно тайм-машины, подписи статусов, две компоновки (`console` — «Пульт» основная и по умолчанию, `cards` — «Карточки») и схема настроек `pult` (панели/колонки/сортировки/акценты), схема панелей «Карточек» `cardsPanels` (`ids`, дефолтные `spans` 12/8/6/4, `spansAllowed`). |
| `js/config/stations.js` | 8 стартовых станций с проверенными потоками и резервами. |
| `js/config/equalizer.js` | 10 полос, 7 встроенных пресетов, пределы предусиления `eqPreamp` (−12…0 дБ, шаг 0.5, `normalizeEqPreamp`), поиск пресета по усилениям; свои пресеты — в `state.eqCustomPresets`. |
| `js/config/search-providers.js` | Каталоги поиска станций: Radio Browser, SomaFM, Radio Paradise, Radio France, Radio Record, HostingRadio; страны/языки и резервный каталог. |
| `js/config/backgrounds.js` | 14 готовых фонов: прямые URL (Wikimedia Commons), имя, палитра акцентов, `credit`. Файлов изображений в репозитории нет. |
| `js/services/analyser.js` | Один `AnalyserNode`: спектр (64 полосы), энергии EQ (10), RMS, бас/середина/верх, бит. |
| `js/services/audio.js` | `<audio>` + цепочка Web Audio `source → gain → preamp → EQ×10 → analyser → destination` (P0: `preampNode` — отдельный GainNode перед полосами, −12…0 дБ, не пересекается с громкостью/затуханием), перебор источников по убыванию битрейта (с учётом лимита/ручного выбора качества — F2), таймаут 12 с, сторож зависания 15 с с гейтом живости (B6: `gateLiveness` — спуриозные `waiting`/`stalled`/`error` при движущемся `currentTime` подавляются, окно 3 с), автоповтор по `online`, режим совместимости, громкость, EQ, захват потока для записи, PCM-ответвление (T3: AudioWorklet `mr-pcm-tap` через Blob-URL с fallback на `ScriptProcessorNode`) и шина буфера, плавное затухание `fadeOut`/`cancelFade`, случайная станция `random`; арбитраж слышимых источников `beginAudibleSession`/`endAudibleSession` (A1). |
| `js/services/media-session.js` | Опциональная интеграция Media Session API: метаданные станции или текущего трека (`MR.nowPlaying.get()` — F1: трек в `title`, исполнитель в `artist`; событие `nowplaying` обновляет метаданные), `playbackState`, обработчики play/pause/stop/prev/next, PNG-обложка из эмодзи; без API молча выключается. |
| `js/services/network.js` | `online/offline`, `navigator.connection`, проверка контрольных хостов. |
| `js/services/health.js` | Проверка каждого URL через `Audio(preload=metadata)`, пул 10, дедупликация, пропуск играющего адреса, прогресс, Probe по источникам; единый планировщик автопроверки (H1): первичная очередь всех непроверенных + повторная видимых строк по `recheckIntervalMs`, одна фоновая проба за раз, паузы hidden/офлайн/connecting; A5-сверка подписи перед записью результата; периодическая проверка со степенями (B22); T05: набор видимых строк принадлежит активной компоновке — `setObservableOwner(ownerId)`/`getObservableOwner()`, `setObservableStations(map, ownerId)` принимает запись только от текущего владельца. |
| `js/services/radio-search.js` | Асинхронные адаптеры каталогов, нормализация, метаданные-дедупликация, пул проверки видимых результатов. |
| `js/services/playlist.js` | Разбор M3U/M3U8/PLS/XSPF и экспорт M3U/XSPF: только `http(s)`, лимит станций и 2 МБ, дедупликация URL, уникальные имена, добавление через `store.addStation`; манифесты HLS распознаются по тегам `#EXT-X-…` и отклоняются (A6). |
| `js/services/stats.js` | Статистика прослушивания: секунды по станциям и жанрам, дневные итоги `days`, сводка за период `getPeriodSummary`/`getPeriodStationRating` (S3), импорт/экспорт своей статистики (S4), срез счётчика удалённой станции для возврата (D8); отдельный ключ localStorage; в минималистичном режиме счётчики замораживаются и продолжаются после выхода с текущего момента. |
| `js/services/recordings.js` | Асинхронный архив записей в IndexedDB с memory-fallback; пользовательское имя `title` и `rename` (в памяти запись заменяется по id); при переполнении квоты автоудаления нет (D3): `save` паркует фрагмент в память и поднимает `record:quota`, `saveWithRemovals` удаляет только выбранное пользователем. |
| `js/services/recorder.js` | Запись эфира через `MediaRecorder` → архив записей, лимит 60 минут, без автоскачивания; тост «до перезагрузки» с «Скачать» при `persistent:false` (D9), `isBusy()` для предупреждения beforeunload (D10), завершение записи до звука новой станции (A10), прослушивание архива через арбитраж `startPlayback`/`stopPlayback` (A1). |
| `js/services/timemachine.js` | PCM-буфер последних минут (перенос дробной фазы децимации между блоками — T5), непрерывные сегменты через шину AudioContext, беззвучный живой эфир, экспорт WAV и выбранного диапазона `exportClip` (F3). |
| `js/services/now-playing.js` | «Что сейчас в эфире» (F1): исполнитель и трек играющей станции; один каталог — SomaFM (`api.somafm.com/songs/<channel>.json`, CORS без ключа), адаптер выбирается по домену потока. Опрос только при `playing`, смена станции сбрасывает подпись (token отбрасывает поздние ответы), в отмотке подпись скрыта и опрос остановлен, пауза/стоп снимают цепочку. Результат — событие стора `nowplaying` + `subscribe(fn)`. |
| `js/services/share.js` | Кодирование/разбор ссылок `#share=` (base64url, лимит ~12k) и прямой `#bg=<url>`; приём и добавление станций, групп и фонов, копирование, merge-импорт источников дубликата. |
| `js/services/qr.js` | Собственный QR Code Model 2 (byte mode, версии 1–40, уровень L, multi-block Рид–Соломон по GF(256), BCH-строки формата/версии) без зависимостей; до ~2953 байт. |
| `js/ui/commands.js` | Шина `data-command` → обработчик; регистрация команд модулями. |
| `js/ui/shared/dom-host.js` | `MR.domHost.mount/unmount/returnAll/isMounted/mountedId` (T07): перенос общего узла в чужой каркас через comment-якорь, один активный слот на хост, восстановление `hidden`/`className`/`aria-hidden` и фокуса, идемпотентность, `null` вместо исключения. |
| `js/ui/shared/ghost-tilt.js` | Общая пружина 3D-наклона призраков перетаскивания для `ui/reorder.js` и панелей «Карточек»: затухание скорости, `rotateX`/`rotateY`/`rotateZ`, клампы углов; позиция призрака остаётся жёсткой (наклон не сдвигает точку захвата) |
| `js/ui/toast.js` | Уведомления; подписан на `store.on('notice')`; `show(message, {action:{label,onClick}})` рисует кнопку действия (например, «Вернуть»). |
| `js/ui/modal.js` | Открытие/закрытие, Escape, backdrop, focus trap, стек модалок (`z-index` по глубине), `confirm()` через Promise. |
| `js/ui/views.js` | Вкладки «Станции / Избранные / Эквалайзер / Записи», `aria-selected`, клавиши ←/→; в минималистичном режиме пропускает скрытые; T13: `view:*` идут через `MR.layouts.route("openView", view)` — активный адаптер решает, вести в категории библиотеки и панели «Пульта» или в вкладки «Карточек»; fallback `store.setView`. |
| `js/ui/layouts/manager.js` | `MR.layouts` (T03/T14): реестр адаптеров, `apply()` по `ui.layout` (сохранить навигацию → `deactivate` → владелец health → восстановить навигацию → `activate` → `data-layout`), откат при ошибке активации, отмена переключения через `deactivate() === false`, `capabilities()`, `route()`, `onChange()`, `_reset()`; Ф0: `has(id)` и `unregister(id)` (только неактивный адаптер, `dispose()` в try/catch). 3.19.0: `apply()` оборачивает смену в `MR.layoutTransition.run(performSwap)`, `pendingId` не даёт второму событию `ui` запустить параллельный цикл; первичная активация — `apply({instant:true})`; `data-layout` пишет только менеджер. |
| `js/ui/layouts/manifest.js` | Ф0 «Свои компоновки»: чистый модуль без DOM/стора/eval. Константы `FORMAT="multiradio-layout"`, `API_VERSION=1`, `RESERVED_IDS=["console","cards"]`, `ID_PATTERN=/^[a-z][a-z0-9-]{1,23}$/`. `parse(text)` — лимит `limits.layoutFiles.maxBytes`, JSON и `validate`; `validate(value)` — format/api/id/label/version, 11 capabilities (9 boolean + строки `settingsSurface`/`iconSet`), `requires`, размеры `styles` (`maxCssBytes`) и `code`; `normalize(value)` — канонический манифест; `toAdapter(manifest, factory)` — адаптер контракта менеджера (`id`, `label`, `capabilities`, `init`, `activate`, `deactivate`, `dispose`, опциональные route-методы), фабрика получает `{id, manifest, capabilities, MR, store, config, layouts}`, её ошибки не глотаются. |
| `js/ui/layouts/prompt.js` | Ф0 «Свои компоновки»: `MR.layoutPrompt.build({layoutId?, wishes?})` — детерминированный текст-инструкция для нейросети (формат манифеста и лимиты из конфига, код-IIFE и возвращаемые методы, окружение `MR`/`MR.domHost`/`MR.lifecycle.createScope`, поверхность `[data-layout-surface]`, 11 capabilities, DOM/CSS-контракт с §7, запреты §2, дерево `js/`/`css/`/`tests/`). Пожелания (строка, trim, лимит 4000) добавляются разделом после §1 в маркерах `<<<WISHES`/`WISHES>>>`; без них текст не меняется. Без DOM, сети и буфера обмена. |
| `js/ui/layouts/transition.js` | `MR.layoutTransition` — плавный пространственный переход компоновки: out 420 мс (scale 1 → 0.95, opacity 1 → 0.9) → заморозка `HOLD_MS` 260 мс в нижней точке → commit менеджера → in 720 мс `ease-out` (итого 1400 мс); активная поверхность — `[data-layout-surface="<id>"]` по `dataset.layout` (читает, не пишет): `#main` у «Карточек», `#pult-root` у «Пульта» (масштабируется весь каркас), origin — центр видимой области по нетрансформированному rect; панель с `#setting-layout` закрывается мгновенно до старта (`ui/settings.js`); классы `html.is-layout-transition`/`.is-layout-zooming-out`/`.is-layout-zooming-in`, `aria-busy`; `prefers-reduced-motion`, отсутствие CSS и `document.hidden` — мгновенный путь; частые клики перезапускают цикл, `pendingId` в менеджере не даёт параллельному `ui`-событию запустить второй цикл; `cancel()`/`whenIdle()` и страховочные таймеры снимают классы. Модуль не знает названий компоновок и не пишет `data-layout`. |
| `js/ui/newyear.js` | `MR.newyear` — сезонное новогоднее оформление (локальная дата 1 декабря – 15 января включительно): в сезон создаёт `#newyear-snow` (24 снежинки, из них резные кристаллы через SVG-маску) и по копии `.newyear-garland` в каждый слот `.newyear-garland-host` (8 дуг × 3 лампочки; шапка «Карточек», топбар «Пульта»), ставит на `<html>` `data-newyear` и `data-newyear-snow/garland/player`; вне сезона нет DOM, подписки и таймеров. Настройки — профиль на компоновку `ui.newyear.layouts[layoutId]` (`enabled` + `snow`/`garland`/`player`), `store.getNewyearPrefs`/`setNewyearPrefs(patch, layoutId)`/`setNewyearLayoutPrefs`; активный профиль — `MR.layouts.activeId()`/`onChange`, без литералов компоновок. `createSettings({idPrefix, hint, layoutId, control, controlClass})` строит сезонную главу для «Карточек» (`setting-newyear-*`, `.switch`) и отдельную вкладку «Новогоднее» «Пульта» (`pult-newyear-*`, `control:"checkbox"`, `pult-checkbox`); мастер выключает три эффекта (`disabled`, `.is-disabled`), значения сохраняются. Граница сезона проверяется таймером ≤6 ч, 16 января всё снимается; старый плоский снимок мигрирует в оба профиля. |
| `js/ui/layouts/cards.js` | Адаптер «Карточек» (T03/T12): `init` не поднимает подсистему (её инициализирует `main.js`), `setActive` замораживает/размораживает модули, навигация `cards` в `ui.nav`, `openView`/`openSettings`/`focusSearch`/`isOverlayOpen`/`drawStream`, `scrollToStation` (BUG[6/BUG[0]] 3.17.29–3.17.33): случай А — строка `.station-row[data-station-id]` открытой панели, один `scrollIntoView({block:"nearest"})` в кадре; случай Б — `setNav({scope:"all",…})`+`setView("stations")`, затем прокрутка. 3.19.0: `activate()`/`deactivate()` включают и выключают Hover Proximity тепловой карты через `MR.statsHeat.setHoverProximity(...)`. |
| `js/ui/layouts/console.js` | Адаптер «Пульта» (T03/T13): активация/деактивация `MR.pult`, подтверждённое закрытие редактора группы, маршруты в панели/слой/настройки, `drawStream`, `scrollToStation` — делегат `Pult.scrollToStation`; `init` пуст — модули «Пульта» поднимает `MR.pult.init()`. 3.19.0: в «Пульте» Hover Proximity тепловой карты выключен (`activate`/`deactivate` зовут `setHoverProximity(false)`). |
| `js/ui/nav.js` | Выпадающие меню, клавиатура, мобильный drawer (inert/focus-trap контента при открытом drawer), компактное меню «Вид» с пунктом-меню «Интерфейс» (с 3.20.13 — первым элементом меню): disclosure-подменю (`aria-expanded`/`aria-controls`, клик/Enter/Space/←/→, Esc сворачивает подменю и возвращает фокус, повторный — закрывает меню; клик вне/другой пункт/закрытие группы сворачивают; пункты `hidden`-подменю исключены из стрелок/Tab; на десктопе панель — боковой flyout, в drawer ≤1080px — в потоке), синхронизация галочек/`aria-checked` (включая пять чекбоксов `cards:panel-toggle`: `aria-checked` из `hidden`, `disabled`/`aria-disabled` у последней видимой панели; пересинхронизация при открытии меню и событии `ui`). С 3.20.12 `isPersistentMenuItem()` не даёт закрыть меню на пункте-переключателе (`role="menuitemcheckbox"`/`aria-pressed`): команда выполняется, состояние и фокус остаются; обычные действия и `menuitemradio` по-прежнему зовут `closeAll()`. |
| `js/ui/header.js` | Бейджи сети/плеера, fixed-полоса прогресса проверки внизу экрана (B1), класс `body.is-checking` (отступ футера под полосу) и версия в `#footer-version` (B4), `document.title`. |
| `js/ui/player.js` | Карточка «сейчас играет», управление (включая случайную станцию: после выбора зовёт `MR.layouts.route("scrollToStation", id)`, если станция сменилась — 3.17.29), громкость (ползунок и колесо мыши), чипы битрейта/источника, кнопка ★ текущей станции, `Space`. |
| `js/ui/stations.js` | Списки станций и избранного, поиск (общий разбор ё→е — F13), фильтры («Только рабочие», «Недавние», группа), очистка истории недавних, точки здоровья, вид «список/плитка», empty states, drag-перестановка (в «Недавних» отключена), drop станции на группу; радиокнопки 1–9 (F15): `station:assign-hotkey` — меню назначения цифры (3.17.35: кнопка ⌗ перенесена из строки в редактор станции `station-form.js`, меню строки «⋯» «Пульта» остался); IntersectionObserver видимости строк для планировщика H1 и `setObservableStations(map, "cards")` — литерал «cards» закреплён контрактом T05 (исключение из статической A3-проверки T13); сохранение фокуса при перерисовке (T1). |
| `js/ui/groups.js` | CRUD групп, модалка, чекбоксы, фильтр, аккордеон (не более одной открытой), прокрутка после 5 групп, поиск после 10, кнопка «Ссылка», drag групп; отмена удаления через тост «Вернуть»; сохранение фокуса при перерисовке (T1). |
| `js/ui/reorder.js` | Перетаскивание плашек (мышь и палец): привязка к точке захвата, компактные 3D-карточка/«папка», пружинный наклон, щель, автопрокрутка, клавиатура, drop станции на группу. Физика наклона вынесена в общий `MR.ghostTilt.step` (`ui/shared/ghost-tilt.js`), чтобы панели «Карточек» использовали те же константы. |
| `js/ui/cards-panels.js` | Сетка панелей «Карточек»: пять панелей (`.player-card`, `.views-card`, `#info-card`, `.quick-card`, `.groups-card`) в одной 12-колоночной сетке `#main`, обёртки `.content-grid/.content-main/.content-side` — `display: contents`; автоупаковка `planLayout` без внутренних дыр (ширины 12/8/6/4, на ≤980 — 6/3, на ≤720 — одна колонка, `hidden` исключается — и в apply, и в предпросмотре); сохранённые ширины в шкале 12 колонок, drop коммитит базовую, если показанная — лишь проекция брейкпоинта; drag по удержанию 400 мс (допуск 7 px) с большой карточкой-призраком `.reorder-ghost--panel` фиксированного размера, общим наклоном `ghost-tilt` и FLIP соседей 180 мс; pointer capture на `#main`, Esc отменяет и подготовку, второй указатель игнорируется, `lostpointercapture`/`blur`/`pointercancel` завершают жест; акцентная щель `.cards-panel-gap`; drop пишет итог одним действием стора из точки отпускания, без изменений — молчит; клик после drag подавляется; eye-off-зона `#cards-panel-hidezone` (132×78, bottom 24, `pointer-events: none`, hit-test по `hideZoneRect`) скрывает панель через `store.setCardsPanelHidden` без перестановки; команда `cards:panel-toggle`; `hidden`-панели без grid-стилей, не источники drag; озвучивание переноса (позиция среди видимых) и скрытия в `#cards-panels-live`; resize во время drag обновляет брейкпоинт и призрак; `#info-card`, уехавшая в «Пульт» через `domHost`, не ломает упаковку (MutationObserver переприменяет раскладку). |
| `js/ui/equalizer.js` | Ползунки, предусиление (`#eq-preamp` — горизонтальная строка над полосами, «−3.0 дБ», двойной клик — сброс в 0 дБ), встроенные и свои пресеты (сохранение/обновление/удаление с `preamp`, восстановление предусиления, сбой имени в поле), индикаторы; `tick(analysis)` вызывает визуализатор. |
| `js/ui/station-form.js` | Добавление/редактирование/удаление станции с валидацией; динамические строки «URL + битрейт», кнопки «Найти потоки», «Ссылка» и «⌗ Радиокнопка» (3.17.35: назначение цифры 1–9, только режим правки); снимок станции перед удалением и тост «Вернуть». |
| `js/ui/station-search.js` | Модалка поиска по каталогам: фильтры, список/плитка, health-точки видимых карточек, разделённая кнопка «Добавить» и меню групп; BUG[3] (3.17.47/3.17.51): страна и язык — собственный компонент `createSearchDropdown(spec)` (`#search-country-trigger`/`#search-country-list`, `#search-language-trigger`/`#search-language-list`, классы `.search-dropdown*`, `role="listbox"`), список 15 видимых строк с прокруткой, скрытые нативные `<select>` остаются носителем значения (`value`/`change`/`collectFilters`/`resetFilters` не менялись), одновременно открыт один список, `Esc` закрывает список, не панель. |
| `js/ui/station-repair.js` | «Корректировка станции»: поиск потоков по каталогам и окно согласия поверх формы; при заполненной станции — режим замены выбранной строки (F11). |
| `js/ui/settings.js` | Общая модалка `#modal-settings` с двумя областями — табы `.settings-scope` «Общие»/«Компоновка» (`#settings-panel-general`/`#settings-panel-layout`, стрелки/Home/End): общие — компоновка, тема (`#setting-theme`), compat, буфер, качество, автопроверка, данные, «О приложении»; компоновка «Карточек» — фоновая визуализация, режимы, полоса потока, минималистичный режим, прозрачность и раздел «Фон» (галерея пресетов, свои ссылки, выбор/удаление); export/import JSON с выбором «Заменить/Объединить», импорт плейлистов M3U/M3U8/PLS и экспорт M3U, глобальный drag-and-drop, сброс; `open()` возвращает `#settings-panel-general` из плавающей панели «Пульта» (`MR.domHost`); в «Пультах» `settings:open` открывает собственные настройки, старое окно — `settings:open-legacy`; вкладка «Фон» настроек «Пульта» временно переносит галерею. BUG[2] (3.17.48): подпись дефолтной плитки галереи зависит от `capabilities().backgroundVisualizer` — `«Без фона»` в «Пульте», `«Визуализация»` в «Карточках» (`bgDefaultLabel`, `MR.settingsUI.syncBackgrounds`, перерисовка на смену компоновки). |
| `js/ui/info.js` | Карточка «Источники и сеть», список источников текущей станции с битрейтами, ручная проверка, относительное время. |
| `js/ui/stats-heatmap.js` | `MR.statsHeat` — календарная тепловая карта на Canvas (S2): рисует модель из `statsUI.buildHeatmapModel` (53 недели × 7 дней), клетки-скруглённые квадраты без скролла (геометрия 7–14 px, высота canvas вычислена), подписи месяцев/дней в canvas, hit-test координат → dateKey, клавиатура (стрелки/Enter/Esc) на canvas (`tabindex="0"`, `role="grid"`), цвета из CSS-переменных обеих тем; рисование по событию, без rAF. Грузится до `ui/stats.js`. BUG[4] (3.17.44): клетка владеет всей ячейкой шага сетки — `hitCell` берёт `floor((x−gridX)/step)` с клампом в `[0..52]/[0..6]`, поэтому клик в зазор/скруглённый угол выбирает ближайшую (левую-верхнюю) клетку; `null` — только подписи и область за canvas. 3.19.0: Hover Proximity клетки (`setHoverProximity(true)` включает адаптер «Карточек», в «Пульте» выключено) — увеличение на 16% за 130 мс коротким rAF-tween без постоянного цикла; hit-test и клавиатура идут по исходной сетке; hover-подсказка `#stats-heat-tooltip` — fixed-портал в `body`, только длительность дня или «Нет прослушивания», кламп к краям viewport, скрытие на leave/scroll/resize/blur/pointerdown/keydown/render/dispose. 3.19.3: `measure()` берёт `clientWidth` (лейаутная ширина без transform), поэтому выбор дня в «Карточках» не сдвигает карту; у `#modal-stats .modal__body` и слоя «Пульта» — `scrollbar-gutter: stable`. 3.19.2: после `measure()`/ResizeObserver зовётся `options.onLayout` — в «Пульте» описание дня получает высоту карты (равные высоты), карта прижата влево; при ширине контейнера < 1024px описание уходит под неё (`@container` в `console.css`). |
| `js/ui/stats.js` | Панель статистики: топ станций и жанров, календарная тепловая карта за год — первая секция панели (S2/B7), рисование делегировано `MR.statsHeat` из модели `buildHeatmapModel`; сводка за период 7/30/всё (S3), экспорт JSON/CSV/CSV-по-дням, импорт своей статистики (S4), сброс; B21: в «Пульте» `open()` маршрутизирует `route("openView","stats")`, контент слоя — `mountPanel`/`unmountPanel` через `MR.domHost`. |
| `js/ui/recordings.js` | Вкладка «Записи»: список архива с поиском/сортировкой по метаданным без чтения blob-ов (F12), прослушивание с перемоткой (через арбитраж A1), переименование ✎ (Enter/blur — сохранить, Esc — отмена), скачивание, удаление; окно «Архив заполнен» при квоте (D3). В «Пульте» тот же узел `#panel-recordings` — страница `scope recordings` контентного слоя (`load()` при открытии, «Назад» в шапке). |
| `js/ui/sleep-timer.js` | Таймер сна в шапке: 5–120 минут, обратный отсчёт, плавное затухание 12 с через `MR.audio.fadeOut` и остановка; отмена во время затухания возвращает громкость. |
| `js/ui/voice-search.js` | Голосовой подбор станции: Web Speech API + встроенная модель Chrome или локальный матчер. |
| `js/ui/recorder.js` | Кнопка записи и чип REC в плеере. |
| `js/ui/timemachine.js` | Две поверхности тайм-машины с общим состоянием: «Карточки» (`#timemachine*`) и «Пульт» (`pult-timemachine-*` в `#pult-wave-wrap`, классы `.pult-wave__tm*`); `render()` обходит поверхности, границы фрагмента и экспорт общие. Ползунок перемотки, кнопка LIVE и бейдж отставания от эфира, «⤓ WAV»; BUG[8] (3.17.38): `render()` ставит/снимает `.is-buffer-live` на виджете (`.mini-visualizer` / `#pult-wave-wrap`) по `isBufferPlaying()` — LIVE видна при звучании буфера и вне фокус-режима №26; режим «✂ Фрагмент» (F3): слой выбора с ручками начала/конца поверх шкалы, стрелки/клики задают границы, экспорт диапазона через `exportClip(clipEnd, duration)`, вытесненное начало → warning без скачивания. |
| `js/ui/theme.js` | Тема: тёмная/светлая/«как в системе» — режим `ui.theme` (`dark`/`light`/`auto`), кнопка в шапке циклит; фактическая тема — `data-theme` на `<html>`, слушатель `matchMedia('(prefers-color-scheme: dark)')` переключает на лету (и пересчитывает акценты фона), `colorScheme` и `meta theme-color` следуют фактической теме. |
| `js/ui/panels.js` | Три уровня прозрачности панелей: `html[data-panels]`, команда `ui:panel-opacity`. |
| `js/ui/wallpaper.js` | Слой фонового изображения `#bg-wallpaper` и акцентные переменные темы: палитра пресета, извлечение палитры из картинки (canvas + CORS-fallback), светлый вариант, кеш палитр. |
| `js/ui/performance.js` | Минималистичный режим: `body.is-perf-mode`, оркестрация сервисов и визуализатора, бейдж в шапке. |
| `js/ui/pip.js` | Мини-плеер поверх других окон (Document Picture-in-Picture, U4): окно 320×160 с пультом того же `MR.audio` (▶/пауза, ⏭, громкость, mute — только публичные методы, второй поток не создаётся); двустороннее обновление по событиям стора; тема фиксируется при открытии, стили — инлайн-строкой в PiP-документе; закрытие чистит слушатели, повторное открытие пересоздаёт окно без дублей; без API пункт скрыт, `toggle()` — no-op с info-тостом. Грузится после `performance` и до `command-palette`. |
| `js/ui/command-palette.js` | Командная палитра (хоткей `Ё`/`` ` `` — Backquote, №28): команды + станции стора, фильтрация общим разбором ё→е, пункты радиокнопок «N · Имя» (F15); опциональная команда `ui:pip` (U4) попадает в список только при `MR.pip.supported`; T13: набор иконок — `MR.layouts.capabilities().iconSet` (`"svg"` → `MR.pultIcons.forCommand`, иначе эмодзи), подписка на `MR.layouts.onChange`. |
| `js/ui/shortcuts.js` | Глобальные горячие клавиши по `event.code` и окно «Горячие клавиши»: `N/P/S/M/R/F`, громкость `=`/`−`, `/` — `MR.layouts.route("focusSearch")` (активный адаптер фокусирует `#pult-search`/`#stations-search`), `?`/`F1` — справка, `Ё`/`` ` `` (Backquote, №28) — командная палитра, радиокнопки станций `Digit1..9` (F15); `isOverlayOpen` — через `route("isOverlayOpen")`; игнорирует поля ввода, модалки, меню строки и библиотеку «Пульта». 3.23.2: выход из своей компоновки — отдельный capture-слушатель `keydown` (`Ctrl/⌘+Shift+L`, физическая `KeyL`, `repeat`/раскладка игнорируются) → `MR.layoutLoader.isCustomActive()`/`exitToDefault()`, вне `matchShortcut` и приоритетов Esc/меню; `isExitLayoutKey(event)`, `exitCustomLayout()`. |
| `js/visualizer/mini.js` | Визуализация потока в плеере: режимы `wave`, `ribbon`, `sparkle`, DPR, ResizeObserver; адаптивное качество `qualityProfile` — DPR-лимит (2/1.5/1.25) и масштаб искр. |
| `js/visualizer/background.js` | Полноэкранный canvas: `spectrum`, `aurora`, `orbit`, `tunnel` (3D-туннель с bbox-culling и скоростью по BPM), `spiral` (кохлеарный спектр по 64 бинам), `voice` (форманты/осциллограмма речи); адаптивное качество `qualityProfile` — DPR-лимит, `qualityScale` для частиц/звёзд/колец/рёбер/искр, кеш градиентов, кольцевой буфер следа орбит. BUG[7] (3.17.43 → 3.17.49): цвет кольца туннеля привязан к НЕИЗМЕННОЙ мировой `worldZ` (перерождение `worldZ += tunnelRingCount*SPACING`, birth=0) — палитра не «прыгает» на витке камеры; `TUNNEL_RINGS` 44 и `TUNNEL_PANELS_DENSITY` 0.7 (при панелях ~31 кольцо, в viz-mode 44); fade-in `TUNNEL_BIRTH_SECONDS` 0.65 с (alpha и толщина растут от нуля, пол `Math.max` — только на базе до `birth`); при пересборке буферов фазы `birth` разнесены. BUG[9] (3.17.46): светлая тема — поле `lightTheme` (MutationObserver на `html[data-theme]`), единая точка цвета `hsla()` усиливает alpha ×2.5 (потолок 0.95) и насыщенность +8, сбрасывает кеши градиентов при смене темы; чистая функция `MR.bg.hslaLight`, тёмная ветка — passthrough. |
| `js/visualizer/index.js` | Единственный `requestAnimationFrame`, режим визуализации, остановка цикла в минималистичном режиме, раздача данных анализатора; T13: возможности — `MR.layouts.capabilities()` (`backgroundVisualizer`/`fullscreenVisualizer`/`streamWave`), кадр в активное представление — `MR.layouts.route("drawStream", analysis)` (в «Пультах» — `#pult-wave`). |
| `js/ui/pult/icons.js` | SVG-иконки «Пульта» (`currentColor`, без эмодзи/внешних библиотек), карта значков команд палитры (`COMMAND_ICONS`, `forCommand`), заполнение `[data-pult-icon]`. |
| `js/ui/pult/library.js` | Левая библиотека «Пульта»: категории «Все станции / Избранные / Недавние», счётчики, группы, активные состояния, заголовок и meta; клики по `data-pult-category`/`data-pult-group`. Перетаскивание групп: удержание 260 мс, без призрака; 3.20.7 — копия строки `.pult-group-drag-copy` 1:1 под курсором; 3.20.8 — исходная строка на время активного жеста скрыта из потока (`.is-drag-source`), список смыкается, слоты/линия/`scrollHeight` считаются без неё, на drop/отмене/перерисовке строка возвращается; 3.20.9 — в копии нет ✎ и счётчика (`.pult-group__edit`/`.pult-group__count`), имя занимает всю ширину, строка списка не меняется; единственная акцентная линия `.pult-group-drop-line` на ближайшей границе (по серединам оставшихся строк), порядок строк до отпускания не меняется; с 3.20.14 линия — обычный индикатор места вставки и показывается также на текущей позиции группы (до/после себя, первая/последняя строка, единственная оставшаяся видимая строка), а drop на своём месте стор не трогает; drop — `store.moveGroup` + синхронная перерисовка без кадра отката; `Esc`/`pointercancel`/`blur` отменяют; клик после drag гасится до шины команд; автопрокрутка у краёв только на время жеста; клавиатура `Ctrl`/`⌘`+`↑`/`↓` с озвучиванием в `#reorder-live`; `dispose()` вызывается из `Pult.dispose()`. |
| `js/ui/pult/table.js` | Таблица «Пульта»: колонки/сортировка, health-точки, звёзды, меню строки, пустое состояние с действием, без drag/reorder; сохранение фокуса при перерисовке (`captureFocus`/`restoreFocus`). |
| `js/ui/pult/player.js` | Закреплённый плеер и строка состояния «Пульта»: станция/жанр/трек, транспорт, запись, canvas `#pult-wave` (в фокусе — инструменты тайм-машины `pult-timemachine-*`, общий `ui/timemachine.js`), иконка станции `.pult-player__cover` — кнопка `#pult-info`, громкость, часы, таймер сна, сеть/битрейт/счётчик; своего rAF нет. |
| `js/ui/pult/settings.js` | Собственные настройки «Пульта»: 4 постоянные вкладки «Панели / Таблица / Фон / Акцент» + сезонная пятая «Новогоднее» (только 1 декабря – 15 января, `#pult-settings-tab-newyear`; вне сезона `visibleTabs()` её не отдаёт, `activeTab` откатывается на `"panels"`, `MR.newyear.onSeasonChange` снимает вкладку без reload). Вкладки/панели «Общие» в них нет, «Фон» временно переносит общую галерею и возвращает её при закрытии; общие настройки — отдельная плавающая панель по пункту верхнего меню «Пульт → Общие настройки…» (`Pult.openGeneralSettings()` → `#pult-panel-modal` с `#settings-panel-general`, не модалка `#modal-settings`); B25: на десктопе вкладки — колонка слева, на ≤760 px — строка сверху без боковой полосы. 3.19.15: все переключатели «Пульта» — квадратные чекбоксы `pult-checkbox` 16×16, общие `.switch` внутри `html[data-layout="console"]` перерисованы в чекбоксы, «Карточки» сохраняют капсулы. |
| `js/ui/pult/group-edit.js` | Редактирование и создание группы в контентном слое `#pult-panel-layer` основной панели (B02/B08/B15/B27; замечание владельца): все станции с чекбоксами, поле имени, поиск и сортировка по колонкам, без ★/⋯, «Отмена» только при правке, `store.updateGroup`/`addGroup` полным списком. 3.18.13: единственная поверхность — контентный слой с «Назад» (модальный дубль `openInModal` удалён); из «Статистики»/«Настроек» тот же встроенный редактор, `state.nav` не сбрасывается (`Pult.panels.isSwitching()`), после закрытия `restorePageLayer()` возвращает контент страницы через `Pult.syncPageLayer()`. 3.18.11: заголовок режима только в шапке слоя; 3.18.12: фон — вторая заливка `--pult-main` |
| `js/ui/pult/menus.js` | Верхние меню «Пульт / Вид / Плеер / Библиотека / Справка / mobile» и меню строки с подменю «Переместить в группу»; в верхнем меню «Пульт» — «Настройки пульта…» и сразу под ним «Общие настройки…» (плавающая панель `#pult-panel-modal` с `#settings-panel-general`); фокус, стрелки, Esc, клик-вне, `aria-checked`; с 3.20.12 `isPersistentMenuItem()` не закрывает меню на переключателе (`menuitemcheckbox`/`aria-pressed`), пересобирает его и возвращает фокус; DOM через `dom.el`/`textContent`. |
| `js/ui/pult/panels.js` | Контентный слой `#pult-panel-layer` (T11): создаёт `#pult-layer-title/subtitle/body/actions` в `#pult-main`, `.pult-main--layered`, «Назад» без крестика (№4), подсветка `[data-pult-open]`, возврат фокуса, `MR.domHost.returnAll()` при закрытии; 3.18.13: смена слоя (`keepSource`) выставляет `switching`, читается через `isSwitching()` — закрытие страницы «изнутри переключения» не сбрасывает `state.nav`. |
| `js/ui/pult/sidebar.js` | Мобильная библиотека «Пульта» (T11): оверлей на ≤900 px, scrim, `inert`/focus trap, Esc и выбор закрывают, фокус возвращается на `#pult-sidebar-toggle`. |
| `js/ui/pult/index.js` | Контроллер «Пульта»: `Pult.init/activate/deactivate/dispose`, навигация через `store.getNav`/`setNav` (категории ↔ `scope`/`groupId`/`query`), память `ui.nav.console` (обновляется на каждое изменение навигации), мобильная библиотека (`inert`/focus trap), маршрутизация `view:*`, перенос общих панелей/модалок, команды `pult:show-all`/`pult:clear-search`; B21: `syncPageLayer()` держит `scope settings/stats` ↔ слой без «Назад», `returnFromPage` по Esc возвращает прежнюю категорию, `isPageLayerOpen()` защищает страницы от закрытия плавающими панелями. T17: переходный фасад `MR.pultUI` удалён; прямые точки входа — `MR.pult.openView`/`openSettings`/`openGeneralSettings`/`focusSearch`/`isOverlayOpen` (их зовёт адаптер `console`; `openGeneralSettings` — плавающая панель с `#settings-panel-general`), панели — `MR.pult.panels`, мобильная библиотека — `MR.pult.sidebar`, волна — `MR.pult.player.drawWave`; активность — `MR.layouts.isActive("console")`. |
| `js/main.js` | Инициализация в правильном порядке (включая `mediaSession.init()`, `MR.pult.init()` → `MR.layouts.init()` → `MR.cardsPanels.init()` → визуализатор, `MR.pip.init()` — после performance, до command-palette — и `shortcuts.init()`), uptime, один `boot()` без повторов, восстановление после bfcache (`pageshow.persisted` — T6), предупреждение `beforeunload` при незавершённой записи (D10), очистка при фактическом `pagehide` (включая `MR.pult.dispose()`, `MR.cardsPanels.dispose()` и `MR.pip.dispose()`). |
| `css/layouts/cards-panels.css` | Сетка панелей «Карточек»: `#main` — 12/6/1 колонок, обёртки `display: contents`, fallback-ширины через `--cards-panel-span`, акцентная щель `.cards-panel-gap`, большая карточка-призрак `.reorder-ghost--panel` (базовые классы/тень/perspective 220px — в `reorder.css`), eye-off-зона `.cards-panel-hidezone` (132×78, bottom 24, `pointer-events: none`, `.is-visible/.is-hot/.is-leaving`, светлая тема, reduced-motion), reduced-motion; подключается после `cards.css` и `reorder.css`, до `console.css`. |

## Модель состояния

```js
state = {
  stations: [{ id, name, genre, emoji, sources: [{ url, bitrate }] }],
  favorites: Set<string>,                          // порядок вставки = порядок ★
  groups: [{ id, name, stationIds: string[] }],    // станция максимум в одной группе
  backgrounds: [{ id, name, url, accent, accent2, accent3, ink }], // свои фоны; пресеты — в config
  recent: [{ id, at }],                            // недавние станции, новые первыми, максимум 20
  nav: {                                           // T04: единая навигация, источник истины
    scope: 'all'|'favorites'|'recent'|'group'|'equalizer'|'recordings',
    groupId: string|null,
    query: string,                                 // ≤ 60 символов
    workingOnly: bool,
  },
  filters: { favoritesOnly, workingOnly, recentOnly, groupId, query }, // проекция deriveFilters(nav)
  view: 'stations' | 'favorites' | 'equalizer' | 'recordings',
  playback: { status, stationId, urlIndex, url, bitrate, sourceLabel, isPlaying, error },
  volume: 0..1,
  muted: bool,
  eqGains: number[10],
  eqPreamp: number,                                // предусиление EQ (P0), дБ: −12..0, по умолчанию 0
  eqPreset: 'flat' | ... | 'custom' | id своего пресета ('my-…'),
  eqCustomPresets: [{ id, name, gains, preamp }],  // свои пресеты, до 20, имя до 24, хранят preamp
  health: { [stationId]: { sources: Probe[], checkedAt } },
  healthProgress: { running, done, total, stationsDone, stationsTotal, startedAt, finishedAt },
  network: { online, status: 'checking'|'online'|'restricted'|'offline', effectiveType, downlink },
  ui: {
    bgEnabled, mode: 'spectrum'|'aurora'|'orbit'|'tunnel'|'spiral'|'voice',
    miniMode: 'wave'|'ribbon'|'sparkle',
    wallpaper: ''|id,           // id выбранного фона; '' — без фона
    stationView: 'list'|'grid',
    theme: 'dark'|'light'|'auto',   // auto — «как в системе» (prefers-color-scheme)
    layout: 'console'|'cards',      // «Пульт» (основная, по умолчанию) / «Карточки»
    compatMode,
    bufferEnabled, bufferMinutes: 1|2|3|5|10,
    autoHealthCheck,
    panelOpacity: 'solid'|'soft'|'glass',
    perfMode,
    stationHotkeys: { "1": stationId, … },   // радиокнопки 1–9 (F15)
    pult: {                                // настройки представления «Пульт»
      panels: { sidebar, player, wave, status, groups },   // true/false
      columns: { genre, bitrate, favorite },              // true/false
      sort: { key: 'name'|'genre'|'bitrate'|'favorite', dir: 'asc'|'desc' },
      accent: 'auto'|'warm'|'graphite'|'green',           // auto — «Из фона»
    },
    cardsPanels: {                         // панели «Карточек»: порядок, ширины и видимость
      order: ['player', 'views', 'quick', 'info', 'groups'],   // последовательность панелей
      spans: { player: 12, views: 8, quick: 4, info: 8, groups: 4 }, // 12|8|6|4
      hidden: ['quick'],                   // id скрытых пользователем панелей (по умолчанию [])
    },
    nav: { console: NavState, cards: NavState }, // память навигации компоновок (T04)
    quality: { mode: 'auto'|'limit'|'manual', limitKbps, manualUrl },  // F2
    newyear: {                             // сезонное оформление (1 дек – 15 янв)
      layouts: {
        console: { enabled, snow, garland, player },  // профиль «Пульта»
        cards: { enabled, snow, garland, player },    // профиль «Карточек»
      },
    },
  },
}
```

`Probe = { ok: boolean, reason: 'timeout'|'media-error'|'offline'|'invalid-url'|
'no-url'|'now-playing'|null }`. Причина `"now-playing"` означает, что адрес не
проверялся сетью, потому что уже звучит.

### Инварианты

- `id` станции — `[a-z0-9-]`, уникален, до 48 символов; генерируется из
  названия с транслитерацией, база укорачивается до 46, чтобы суффикс `-2`
  укладывался в лимит (D11); слишком длинные id старых снимков нормализуются
  при `hydrate` с переносом связей (★, группы, недавние).
- Имена станций и групп уникальны без учёта регистра.
- `stationIds` группы ссылаются только на существующие станции; дубликат
  membership невозможен — `addGroup`/`updateGroup`/`assignStationToGroup`
  вычищают станцию из остальных групп. `updateGroup` меняет только состав:
  прежний ручной порядок участников сохраняется (снятые убираются, новые
  дописываются в конец — D7); явная перестановка — `moveGroupStation`.
- Поиск по коллекции (`filters.query`) и командная палитра используют общий
  разбор ё→е (`utils.parseSearchQuery`/`matchSearchQuery` — F13); все слова
  запроса должны встретиться в названии/жанре; исходные названия не меняются.
- `state.nav` — единственный источник навигации (T04): `filters` всегда
  пересчитывается `deriveFilters(nav)`, `scope === "favorites"` даёт
  `favoritesOnly`, `"recent"` — `recentOnly`, `"group"` — `groupId`;
  `setNav` эмитит `filters` всегда, а `view` — только для `equalizer`/`recordings`
  (вкладки «Карточек» проецируются на переходах представлений). `query` —
  строка ≤ 60 символов, `groupId` — только существующая группа, иначе `null`.
  `ui.nav.<layout>` хранит точку навигации каждого представления; менеджер
  сохраняет её при уходе и восстанавливает при активации. B21: `settings`,
  `stats` и `recordings` — такие же допустимые `scope` (страницы «Пульта»);
  контроллер обновляет `ui.nav.console` на каждое изменение навигации, поэтому
  reload восстанавливает выбранный раздел, а не только точку при смене
  компоновки. У `recordings` есть «Назад»; выход из него возвращает `view`
  к текущей навигации (вкладки «Карточек»).
- `ui.stationHotkeys` — ключи `"1"`–`"9"`, значения только id существующих
  станций, у станции максимум один номер; при `hydrate` мусор отбрасывается,
  удаление станции освобождает слот (F15).
- `favorites` содержит только существующие `id`; при удалении станции чистится;
  порядок избранного — порядок вставки в `Set` (`moveFavorite` пересобирает Set).
- `recent` содержит только существующие `id`, без дублей, максимум
  `config.limits.recent` (20), новые первыми. Пишется автоматически в
  `setPlayback` при `status === "playing"`; пауза/ошибка/перебор без запуска
  историю не меняют. Удаление станции, `restoreDefaultStations`, `resetAll`
  и импорт чистят/валидируют историю. Фильтр `recentOnly` задаёт порядок
  списка по `recent` (с учётом `groupId`), в минималистичном режиме
  игнорируется; drag-перестановка в этом списке отключена. После `hydrate`
  `playback.stationId` может указывать на `recent[0]` при `status='idle'`
  (без автозапуска) — это нормальное состояние, а не «играющая станция».
- `eqCustomPresets` — только пользовательские пресеты (`id` формата `my-…`),
  встроенные остаются в `defaults.eqPresets`; имена нормализуются до 24
  символов, уникальны без учёта регистра и не совпадают с ключами/подписями
  встроенных; при сохранении одноимённого своего пресета он обновляется.
  Каждый пресет хранит `preamp`. `eqPreset` может быть ключом встроенного,
  `id` своего или `"custom"`; удаление активного своего пресета переводит
  `eqPreset` к совпавшему встроенному или `"custom"`. `eqPreamp` —
  предусиление −12…0 дБ (P0): `setEqPreamp` клампит значение, встроенные
  пресеты предусиление не трогают, свой пресет восстанавливает сохранённое,
  `resetEq()` обнуляет его.
- `station.sources` — 1–6 источников `{url, bitrate}`: только абсолютные
  `http(s)` URL, без дублей внутри станции и между станциями; `bitrate` — целое
  кбит/с (`0` = неизвестен). Порядок ввода хранится, но воспроизведение идёт
  по убыванию битрейта; `health.sources[i]` соответствует `station.sources[i]`.
- Порядок списков задаёт стор, а не порядок ввода: избранное — `Set`, группы —
  `state.groups`, внутри группы — `group.stationIds`; станции без группы идут
  после групп в порядке `state.stations`.
- При удалении текущей станции `playback` сбрасывается в `idle`, звук останавливается.
  Любой сброс `playback` в `idle` (`removeStation`, `hydrate`, импорт/сброс
  настроек) при активном `intendedPlaying` останавливает звук независимо от
  `stationId`: `playback` может законно иметь `stationId` последней станции
  из `recent` при `idle`, поэтому проверка не сужается до `stationId === null`.
- Автоповтор по `online` срабатывает только при `playback.status === "error"`
  и `navigator.onLine !== false`: через 400 мс повторяется та же станция
  (`playStation`), с info-тостом; пауза, стоп, смена станции, удаление и
  `dispose()` отменяют отложенный повтор. Сторож зависания (`stallTimer`,
  15 с) запускается только при `waiting`/`stalled` в статусе `playing` и
  переводит на следующий источник; вернувшийся `playing` снимает таймер.
  Гейт живости (B6) стоит перед остановкой: сигнал `waiting`/`stalled`/`error`
  при звучавшем эфире (`playing`/`buffering`) откладывается на
  `livenessGraceMs` (3 с) и сверяется с продвижением `audioEl.currentTime`
  (минимум `livenessMinAdvanceSec` = 0.1 с). Позиция идёт — звук жив,
  спуриозный сигнал подавлен (статус остаётся `playing`, сторож не взводится);
  позиция стоит — штатная обработка (сторож/`tryNext`), суммарная задержка до
  резерва = 3 с + 15 с. `timeupdate` с продвижением позиции возвращает
  `playing` из `buffering` без события браузера.
- Плавное затухание (`fadeOut`/`cancelFade`) — временный множитель `fadeFactor`
  в `applyVolume`, сохранённый `state.volume` не меняется; `done(true)` — по
  завершении, `done(false)` — при отмене (`playStation`/`pause`/`stop`/
  `onEnded`/`dispose`). Таймер сна снимает состояние «Затухание…» по `false`.
- Две вкладки одного origin не затирают коллекции друг друга (T2). Вкладка
  помнит `knownRev` (последняя согласованная ревизия диска) и обновляет её по
  событию `storage` от чужих записей. Debounce-`save()` перед записью читает
  ключ (`storage.peek` — битая запись не удаляется): `rev` на диске ≠
  `knownRev` или замечено непросверенное `storage`-событие → конфликт.
  Разрешение: локально менялись только настройки (всё вне
  `stations`/`groups`/`favorites`/`backgrounds`/`recent`) — чужие данные +
  свои настройки объединяются и пишутся одной записью, станция другой вкладки
  не исчезает; чужая вкладка писала только настройки — пишется своё
  состояние; обе стороны правили данные — `notice` с `tabConflict: true` и
  выбор пользователя «Перечитать» (данные диска + свои настройки, одна
  запись) / «Скачать мою копию JSON» (экспорт, диск не тронут); закрытый без
  выбора тост подавляется до новой ревизии (`dismissTabConflict`). «Последний
  пишет выигрывает» для данных допустим только по явному выбору; циклов
  сохранений нет.
- Импорт в режиме `merge` не меняет текущие настройки звука/вида: только
  станции (по имени), группы (по имени), избранное, недавние (по времени,
  id маппятся) и свои фоны (без дублей по URL) дополняются; свои EQ-пресеты
  при `merge` остаются текущими, `replace` берёт их из файла.
- `ui.panelOpacity` — единственный источник истины плотности панелей; меню и
  модалки берут уровень на шаг плотнее (`solid→solid`, `soft→solid`, `glass→soft`),
  своих альфа-значений у них нет.
- `ui.perfMode` — глобальный гейт фоновой работы; выключение возвращает сервисы
  в работу без перезагрузки.
- `ui.layout` — `console` («Пульт», основная и значение по умолчанию) или
  `cards` («Карточки»); неизвестное/отсутствующее значение при `hydrate`
  откатывается к `config.layouts[0]`. Смена компоновки не трогает звук и не
  сбрасывает выбор вкладки/фильтра «Карточек». `ui.pult` нормализуется:
  известные панели/колонки, допустимый ключ/направление сортировки и акцент;
  старые снимки получают дефолты.
- `ui.cardsPanels` — порядок, ширина и видимость панелей «Карточек»: только
  известные id (`config.cardsPanels.ids`) без дублей, недостающие
  дописываются в конец, ширины — только из
  `config.cardsPanels.spansAllowed` (12/8/6/4), `hidden` — известные id без
  дублей; мусор при `hydrate` отбрасывается, старый снимок без поля получает
  дефолт (player 12 → views 8 + quick 4 → info 8 + groups 4, `hidden: []`).
  Меняется только действиями `setCardsPanels`/`setCardsPanelHidden`/
  `moveCardsPanel`; событие `ui` эмитится при реальном изменении, `save` —
  через общий persist. Стор принимает любую комбинацию `hidden` (снимок
  совместим), а «минимум одна видимая панель» держит UI: команда
  `cards:panel-toggle` и eye-off-drop не скрывают последнюю, чекбокс меню
  `disabled`.
- `ui.newyear.layouts` — отдельный профиль на каждую компоновку
  (`{enabled, snow, garland, player}`); изменение одной компоновки не влияет
  на другую. `enabled` — мастер: при `false` три эффекта не работают, но их
  значения сохраняются. Нормализация оставляет только `true`/`false` (явный
  `false` выключает, мусор — включает); старый плоский снимок
  `{snow, garland, player}` разворачивается в одинаковые профили обеих
  компоновок с `enabled: true`.
- `state.backgrounds` — только свои фоны; пресеты живут в `MR.backgroundPresets`
  и не сохраняются. URL — абсолютный `http(s)` до 2048 символов, дубликатов по
  URL нет, id не конфликтует с пресетами (при совпадении `-2`, `-3`), не больше
  `config.limits.backgrounds` (30).
- `ui.wallpaper` — id выбранного фона из объединённого списка пресетов и своих;
  неизвестный id при загрузке сбрасывается в `""` (без фона, визуализация).
- Акценты интерфейса при выбранном фоне задаются inline-переменными на `<html>`
  из `ui/wallpaper.js`; при `""` переменные снимаются, и работают токены темы.
- `hydrate` ограничивает объём данных (`config.limits`), чтобы раздутый JSON
  не вешал интерфейс; `recent` и `eq.customPresets` валидируются (только
  существующие станции, без дублей, лимит; для пресетов — имена/полосы/id).
- Снимки для отмены удаления (`createStationSnapshot`/`createGroupSnapshot`)
  живут в замыкании тоста, а не в state; `restoreStation` проверяет лимит,
  `id`, имя и URL через `validateStationInput` и при конфликте возвращает
  `{ok:false, errors}`, ничего не перезаписывая; места в группе/избранном/
  недавних возвращаются, если контейнер существует. `restoreGroup` не забирает
  станции, которые уже в других группах; конфликт имени/лимита — `{ok:false}`.

### Persist

- `multiradio:state:v2` — станции (`sources`), группы, избранное, свои фоны
  (`backgrounds`), недавние (`recent`), громкость, EQ (полосы, активный пресет,
  предусиление `preamp` и `customPresets` с `preamp` у каждого), вид и весь
  блок `ui` (включая тему `dark`/`light`/`auto`, режимы визуализации, выбранный
  фон, компоновку `layout`, настройки «Пульта» `pult`, панели «Карточек»
  `cardsPanels`, сезонное оформление
  `newyear.layouts[layoutId]`, прозрачность панелей,
  минималистичный режим, радиокнопки станций и выбор качества). Каждая запись помечена ревизией
  `rev` (T2): монотонный счётчик вкладки со случайным стартом, рядом с
  `savedAt`. Сохранение — debounce 300 мс; перед записью `save()` сверяет
  `rev` диска с `knownRev` (`storage.peek`), совпадение защищает от затирания
  чужой вкладки — см. инвариант T2 ниже.
  `saveNow()` — немедленно (и без сверки ревизии: импорт, сброс, backup —
  осознанные записи). Станции старого формата (`primary`/`fallbacks` +
  общий `bitrate`) нормализуются при загрузке; отсутствие `recent`/
  `eq.customPresets`/`ui.stationHotkeys`/`ui.quality` в старых v2-файлах
  допустимо. Импорт проходит единую структурную проверку `validateSnapshot`:
  не-объект, неизвестная версия и `{"version":2}`/`stations:null` отклоняются
  до записи бэкапа и остановки звука (D1); валидный v1 и пустой v2
  (`stations: []`) принимаются.
- `multiradio:autocheck:v1` — `{ v: 1, stations: { [id]: { sig, at } } }`, где
  `sig` — подпись источников (`url|bitrate`). Станция проверяется автоматически
  только при отсутствии/устаревании метки; ключ чистится от удалённых станций
  и ограничен `config.health.autocheckLimit` (200).
- `multiradio:stats:v1` — `{ totalSeconds, stations: { id: { seconds, lastAt } },
  genres: { name: seconds }, days: { "YYYY-MM-DD": seconds } }` (`days` —
  необязательное поле дневных итогов, S4; у срезов удалённых станций для
  возврата при отмене — D8). Статистика не входит в export/import настроек,
  но выгружается/восстанавливается отдельно (`toJson`/`importFromData` — S4)
  и сбрасывается командой `stats:reset`.
- IndexedDB `multiradio:recordings` (store `recordings`, keyPath `id`, индекс
  `createdAt`) — архив записей эфира, включая пользовательское имя `title`.
  На `file://`/при запрете IDB используется memory-fallback; записи тогда
  живут до перезагрузки. `rename` сохраняет запись через `save` (в памяти —
  заменяет по `id`, не дублирует); `fileName` использует `title` раньше
  `stationName`. При `QuotaExceededError` автоудаления нет (D3): `save`
  паркует фрагмент в резервный слой памяти и возвращает
  `{ok:true, persistent:false, quota:true}`, UI предлагает выбор удаления
  (`saveWithRemovals(entry, ids)`), `isTemporary(id)` помечает карточку.
- `#share=…` — ссылка-передача станции/группы, в хранилище не попадает.

## События стора

| Событие | Когда | Кто слушает |
|---|---|---|
| `stations` | добавление/удаление/редактирование, membership | списки, плеер, шапка, группы |
| `favorites` | ★ | списки, плеер (кнопка ★) |
| `recent` | изменение истории «Недавних» (порядок/состав) | список станций, плеер (кнопка ★) |
| `groups` | CRUD групп, membership | группы, станции, фильтр |
| `backgrounds` | добавление/удаление своего фона | галерея в настройках |
| `filters` | любая запись `setNav`/`setFilters` — проекция `nav` (поиск/фильтры, «Только рабочие») | станции, «Пульт» |
| `view` | смена вкладки; `setNav` эмитит только для `scope` `equalizer`/`recordings` | views, nav |
| `playback` | статус и источник | плеер, шапка, звук, статистика, тайм-машина, media-session, now-playing, «Недавние»/последняя станция |
| `volume` | громкость/mute | звук, плеер, PiP |
| `eq` | ползунки, пресет, свои пресеты EQ, предусиление | звук, EQ UI |
| `health` | результат проверки станции | станции (с троттлингом), информация |
| `health:progress` | старт/шаг/финиш проверки | шапка, информация |
| `network` | онлайн/ограничена/офлайн | шапка, информация |
| `ui` | фон, режимы, вид станций, выбранный фон, тема, компоновка, настройки «Пульта», compat, буфер, автопроверка, панели, perf, тема-режим | визуализатор, настройки, станции, тема, EQ, панели, performance, wallpaper, command-palette, pip, «Пульт» |
| `timemachine` | рост буфера, вход/выход из буфера | ползунок, LIVE, бейдж отставания, подпись трека (скрывается в отмотке) |
| `stats` | обновление статистики | панель статистики |
| `record` | старт/стоп записи | кнопка REC |
| `record:saved` | запись сохранена в архив | вкладка «Записи» |
| `record:quota` | переполнение квоты архива (D3) | модалка «Архив заполнен» во вкладке «Записи» |
| `nowplaying` | `{stationId, artist, title} \| null` — новый трек играющей станции (SomaFM-каталог) или сброс подписи | плеер (строка «Исполнитель — Трек»), media-session (метаданные ОС) |
| `notice` | сообщение для тоста; при конфликте двух вкладок (T2) — `tabConflict: true` и выбор «Перечитать / Скачать мою копию JSON» | toast, settings |

Подписка: `const off = MR.store.on('view', handler)`. `emitAll()` (после сброса
и импорта) приходит **без payload** — обработчики обязаны брать текущее
значение из `store.state`.

## Команды

| Команда | Действие |
|---|---|
| `view:stations/favorites/equalizer/recordings` | `ui/views.js` → `MR.layouts.route("openView", view)`: в «Карточках» — вкладка, в «Пультах» — категория библиотеки или собственная панель |
| `station:add`, `station:edit`, `station:repair`, `station:share` | модалка станции, корректировка, ссылка (3.17.35: кнопка «Ссылка» — в форме редактирования станции) |
| `station:play`, `station:favorite`, `station:assign-hotkey` | воспроизведение, ★, назначение радиокнопки 1–9 (F15: кнопка ⌗ в редакторе станции и меню строки «⋯» «Пульта»; 3.17.35 — из плашки списка удалено) |
| `stations:view`, `filter:working`, `filter:recent`, `recent:clear` | список/плитка (3.17.37: переключатель в тулбарах «Все станции» и «Избранные» — режим отображения общий), «Только рабочие», «Недавние», очистка истории |
| `group:create/edit/delete/filter/clear-filter/remove-station/toggle/share` | группы, аккордеон, ссылка; `group:delete` после подтверждения показывает тост «Вернуть» |
| `search:open`, `search:voice` | каталоги станций, голосовой подбор |
| `playback:toggle/stop/next/prev/random/mute`, `player:favorite` | плеер, случайная станция, ★ текущей станции |
| `health:check` | ручная проверка |
| `settings:open/export/import/reset/restore-stations/restore-backup`, `settings:open-legacy`, `playlist:export`, `playlist:export-xspf` | настройки (в «Пультах» `settings:open` — собственные, `settings:open-legacy` — старое окно), экспорт M3U/XSPF, возврат резервной копии |
| `stats:open`, `stats:reset`, `stats:export-json`, `stats:export-csv`, `stats:export-daily-csv`, `stats:import-stats` | статистика: панель, сброс, экспорт JSON/CSV/CSV-по-дням, импорт своей статистики (S4) |
| `background:select/clear/add-url/remove/share` | фоны: выбор, сброс, своя ссылка, удаление, ссылка на фон |
| `ui:toggle-bg`, `ui:mode`, `ui:mini-mode`, `ui:viz-mode`, `ui:theme` | визуализация и тема |
| `ui:panel-opacity`, `ui:perf-mode`, `ui:pip` | прозрачность панелей, минималистичный режим, плавающий мини-плеер (Document PiP) |
| `ui:command-palette` | командная палитра (также `Ё`/`` ` `` — Backquote, №28) |
| `timer:start`, `timer:cancel` | таймер сна (5–120 минут, затухание 12 с) |
| `record:toggle`, `recordings:clear` | запись эфира, очистка архива |
| `timemachine:export`, `timemachine:clip` | экспорт WAV буфера, включение режима «✂ Фрагмент» (F3) |
| `stats:open`, `stats:reset` | статистика |
| `eq:reset`, `eq:save-preset`, `eq:save-preset-confirm`, `eq:save-preset-cancel` | эквалайзер и свои пресеты |
| `pult:show-all`, `pult:clear-search` | действия пустого состояния таблицы «Пульта»: вернуться ко всем станциям / сбросить поиск и фильтр |
| `shortcuts:open` | окно «Горячие клавиши» (также `?` / `F1`) |

Добавление команды: `MR.commands.register('my:action', handler)` в `init()`
модуля; иначе `commands.run` напишет warning.

## Потоки данных

### Запуск станции

1. `station:play` → `MR.audio.playStation(id)`; звучащий источник панели
   (превью/запись) вытесняется (`supersedeAudibleOwner` — A1).
2. Движок берёт источники из `store.getPlaybackSources()` — они отсортированы
   по убыванию битрейта (с учётом `ui.quality`: при лимите выше-лимитные
   источники уходят в конец как крайний резерв с warning-тостом при пустом
   лимите, ручной URL — первым — F2) — и ставит `connecting`, создаёт (один
   раз) `AudioContext` и граф
   `source → gain(громкость) → preamp (P0) → EQ×10 → analyser → destination`;
   PCM-тап тайм-машины ответвляется от `source` до GainNode (T3: узел
   AudioWorklet `mr-pcm-tap` через Blob-URL, при отказе/тайм-ауте 3 с —
   `ScriptProcessorNode` с тем же колбэком).
3. `<audio crossOrigin="anonymous">` грузит поток; `playback.bitrate` и
   `sourceLabel` показывают текущий источник (пометки «выбранный источник»/
   «выше лимита» при F2).
4. `playing` → `status='playing'`; `setPlayback` отмечает станцию в `recent`
   (новые первыми, до 20), анализатор отдаёт данные визуализатору,
   PCM-ответвление тайм-машины пишет эфир, статистика начинает считать время
   и дневные итоги, Media Session получает метаданные станции или трека
   (`now-playing`, F1) и `playbackState`, now-playing начинает опрос каталога
   треков.
5. Ошибка/таймаут 12 с → следующий URL. Все адреса не удались → режим
   совместимости и повтор с первого; если и там ошибка — `status='error'`.
6. **Сторож зависания с гейтом живости (B6):** `waiting`/`stalled`/`error` в
   статусе `playing`/`buffering` не обрабатываются немедленно — `gateLiveness`
   взводит окно 3 с и сверяет продвижение `currentTime`; движущаяся позиция
   подавляет ложный сигнал, стоячая запускает `stallTimer` (15 с), после
   которого `tryNext` пробует следующий источник. Вернувшийся `playing` (или
   `timeupdate` с продвижением) снимает таймеры.
7. **Возврат сети:** событие `online` при `status='error'` через 400 мс
   повторяет `playStation` той же станции с info-тостом; пауза, стоп, смена
   станции и `dispose()` отменяют отложенный повтор. Если браузер ещё офлайн
   (`navigator.onLine === false`), повтор не запускается.
8. **Сброс в `idle`** (удаление станции, `hydrate`, импорт/сброс настроек) при
   `intendedPlaying` останавливает звук независимо от `stationId` — после
   reload `stationId` может указывать на последнюю станцию из `recent`, но
   статус `idle` не означает, что она играет.

### Случайная станция

`playback:random` → `MR.audio.random()`: берёт `playbackOrder()`
(`getPanelStations()` — порядок открытой панели, A4), исключает текущую
станцию, если выбор больше одного, и вызывает `playStation` для случайного
элемента. Уважает избранное в минималистичном режиме, фильтр группы и
поиск; пустой видимый список — молчание без запуска невыбранных станций.

После смены станции `ui/player.js` зовёт `MR.layouts.route("scrollToStation", id)`
(3.17.29 → 3.17.33) — прокрутка к выбранной строке, в обеих компоновках:
если список на экране — один `scrollIntoView({block:"nearest"})` в кадре;
если открыта «страница» (`settings`/`stats`), контентный слой «Поиска
станций», редактор группы или мобильная библиотека — «Пульт» сначала
закрывает их штатными API, переходит в `scope: "all"` и только затем крутит
список. В «Пульте» после прокрутки вверх строка дополнительно опускается под
липкую шапку таблицы (`adjustRowBelowStickyHeader` — высота `thead`
берётся из живой геометрии, зазор 4 px), иначе название оставалось под
шапкой. В «Карточках» модалки не закрываются: список под ними виден.

### Арбитраж слышимых источников (A1)

Эфир, превью поиска и прослушивание записи архива — взаимоисключающие
источники звука. Панель заявляет владение через `MR.audio.beginAudibleSession(owner)`
(эфир ставится на паузу, буфер возвращается в live, прежний владелец
останавливается), закрытие/стоп — `endAudibleSession(owner)` (эфир сам не
возобновляется: пользователь слышал другой источник). `playStation` и
ручной `stop` вытесняют владельца сами. Прослушивание записи идёт через
`MR.recorder.startPlayback(audio)`/`stopPlayback()`, превью поиска —
владелец «preview»; кнопка превью перепривязывается по ключу результата,
поэтому догрузка каталога и смена вида звук не обрывают (A3).

### Медиа-клавиши (Media Session)

`services/media-session.js` инициализируется после `audio` и подписывается на
`playback`, `stations` и `nowplaying` (F1). Если `navigator.mediaSession`
недоступен, сервис молча
выключается. В `init()` один раз ставятся обработчики `play`, `pause`, `stop`,
`previoustrack`, `nexttrack`: `play` вызывает `MR.audio.toggle()` только когда
радио не играет/не подключается, `pause` игнорируется в `idle`/`error`/`blocked`,
остальные зовут `stop`/`prev`/`next`. Метаданные: если `MR.nowPlaying.get()`
знает трек той же станции — `title` = трек, `artist` = исполнитель; иначе
`title = station.name`, `artist = "MultiRadio"`,
`album = station.genre || "Интернет-радио"`, `artwork` —
PNG 256×256 с эмодзи станции (offscreen canvas, кеш по эмодзи; ошибка canvas —
штатный отказ без обложки). Подпись трека входит в `lastKey`, поэтому смена
песни перезаписывает метаданные; разовый сбой записи `metadata` не считается
«показано» — `sync()` повторит попытку при следующем событии.
`playbackState`: `playing`/`buffering` → `"playing"`,
`connecting`/`paused`/`blocked` → `"paused"`, остальное → `"none"`. Для живого
потока `setPositionState` не используется. `dispose()` снимает обработчики,
обнуляет метаданные и `playbackState`.

### Текущий трек (now-playing, F1)

`services/now-playing.js` опрашивает каталог треков только для подтверждённой
играющей станции (`status === "playing"`, `playback.url` с адаптером).
Один каталог — SomaFM (`https://api.somafm.com/songs/<channel>.json`, JSON с
CORS `*`, без ключа); адаптер выбирается по домену потока, `config/stations.js`
не меняется. Цикл — `setTimeout`-цепочка 30 с (`rearmPoll` не перебивает более
свежий план). Смена станции инкрементирует token — поздний ответ прежней
станции игнорируется; в отмотке (`MR.timemachine.isBufferPlaying()`) подпись
скрыта и каталог не опрашивается, возврат в live восстанавливает опрос;
пауза/стоп/`connecting` останавливают цепочку. Ошибка/CORS/нет данных — пустая
подпись, штатный отказ без тостов. Результат публикуется событием стора
`nowplaying` `{stationId, artist, title}` (или `null`); `ui/player.js` по нему
показывает/скрывает строку `#station-track`, `media-session.js` обновляет
метаданные ОС. `perfMode` опрос не гейтит — это один лёгкий fetch для
звучащей станции.

### Горячие клавиши и окно справки

`ui/shortcuts.js` вешает `keydown` на `document` после инициализации UI.
Клавиши сопоставляются по `event.code` (раскладка не важна), `Ctrl`/`Meta`/`Alt`
не перехватываются; палитру открывает чистая `Backquote` (Ё в русской
раскладке, `` ` `` — в английской, №28) без модификаторов и без Shift
(заглавная Ё/`~` не перехватывается); поля ввода (`INPUT`/
`TEXTAREA`/`SELECT`/`contentEditable`), открытые модалки и меню/`drawer`
игнорируются; `event.repeat` разрешён только для громкости. Действия:
`N`/`P` — next/prev, `S` — стоп, `M` — mute, `R` — `commands.run("record:toggle")`,
`F` — ★ текущей станции с тостом, `=`/`NumpadAdd` и `−`/`NumpadSubtract` —
громкость ±5%, `?`/`Shift+/`/`F1` — `#modal-shortcuts` (фокус на кнопке
закрытия), `/` — `focusSearch()`: переключает на раздел «Станции» и в
одноразовом rAF фокусирует/выделяет `#stations-search` (в минималистичном
режиме показывает тост, потому что поиск скрыт), `Digit1..9`/`Numpad1..9` —
радиокнопки станций: запуск назначенной станции, назначение при открытом
меню (⌗ из редактора станции или меню строки «Пульта»; цифра принимается
и поверх открытой модалки редактора), снятие цифры — Esc, который
модалка редактора уступает меню назначения (3.17.36: `ui/modal.js`
пропускает Escape без close, пока `isHotkeyMenuOpen()`), в `perfMode` — только
видимые/избранные (F15). `Space`,
`V`/`М`, `Esc` и стрелки вкладок/меню остаются в `ui/player.js`,
`visualizer/index.js`, `ui/nav.js`, `ui/views.js` и `ui/modal.js`; дублировать
их в `shortcuts.js` не нужно.

3.23.2: выход из установленной пользовательской компоновки —
`Ctrl/⌘+Shift+L` (физическая `KeyL`; `altKey` не участвует, `repeat`
игнорируется). Это отдельный `keydown`-слушатель в capture-фазе
(`document.addEventListener("keydown", …, true)`), вне `matchShortcut` и
общей карты: чистая проверка `isExitLayoutKey(event)`, действие
`exitCustomLayout()` → `MR.layoutLoader.isCustomActive()`/`exitToDefault()`;
`preventDefault`/`stopPropagation` — только при состоявшемся выходе.
Слушатель срабатывает и при открытом оверлее, фокусе в поле ввода и
собственном keydown-обработчике компоновки.

### Недавние и последняя станция

- `setPlayback` при `status === "playing"` вызывает `markStationPlayed(id)`:
  станция становится первой в `state.recent`, дубли убираются, лимит
  `config.limits.recent` (20); повторная первая станция лишь обновляет `at`
  без события, остальные сдвиги публикуют `recent` и сохраняют снимок.
  Пауза, ошибка и выбор без `playing` историю не меняют.
- `filter:recent` переключает `filters.recentOnly`; `getOrderedStations`
  берёт порядок из `state.recent`, `getVisibleStations` дополнительно
  пересекает с группой/поиском/«Только рабочие», а в минималистичном режиме
  игнорирует `recentOnly` (только избранное). В `stations.js` drag-перестановка
  в этом списке отключена (`isRecentOnlyView`), а `recent:clear` очищает
  историю с тостом.
- `hydrate` кладёт `recent[0]` в `playback.stationId` при `status: "idle"`,
  пустом `url` и `isPlaying: false` — после reload плеер показывает последнюю
  станцию наготове, но звук запускается только ▶/`Space`. Импорт `merge`
  маппит `id` недавних через `idMap`, объединяет и сортирует по `at`.

### Свои пресеты эквалайзера

`ui/equalizer.js` строит ряд пресетов из встроенных `defaults.eqPresets` и
`state.eqCustomPresets`; при изменении подписи (`id:name`) ряд
пересобирается, на движении ползунка — нет. Предусиление (P0) —
горизонтальный ползунок `#eq-preamp` в строке `.eq-preamp-row` **вне**
`.eq-controls` (сетка вертикальных полос не подстраивается под него):
значение −12…0 дБ, формат «−3.0 дБ» (типографский минус), двойной клик
сбрасывает в 0 дБ с тостом. В графе `preampNode` — отдельный GainNode между
громкостью и полосами (`gainNode → preampNode → filters…`): громкость и
затухание (`fadeFactor`) живут в своей точке, preamp гасит сигнал до полос,
где усиленные полосы могли бы клиппировать; `applyEq()` применяет его по
событию `eq` (`setTargetAtTime`, сглаживание 0.03), в compat-режиме не
действует. `teardownGraph()` обязан отключать и `preampNode`.
«💾 Сохранить пресет» открывает
`#eq-save-row` с полем имени; Enter/«Сохранить» зовёт `store.saveEqPreset(name)`,
ошибки (`name`/`general`) пишутся в `#eq-preset-error`, Esc/«Отмена» закрывают
строку. Одноимённый свой пресет обновляется (`updated:true`, включая
`preamp`), имена встроенных
(ключи и подписи, без учёта регистра) заняты, пустое имя и лимит 20 дают
`{ok:false}`. Свои пресеты рисуются пунктирной кнопкой с крестиком
(`removeEqPreset`), `applyEqPreset` ищет и во встроенных, и в своих;
встроенный пресет предусиление не трогает, свой восстанавливает сохранённое.
В снимок попадает `eq.customPresets` (с `preamp` каждого) и `eq.preamp`;
`hydrate` валидирует имена/полосы/id/лимит и `normalizeEqPreamp`.

### Отмена удаления

Удаление станции (`ui/station-form.js`) и группы (`ui/groups.js`) сначала
проходит `MR.modal.confirm`, затем создаётся снимок (`createStationSnapshot`/
`createGroupSnapshot`), выполняется удаление, и `MR.toast.show(...)` показывает
кнопку «Вернуть» (9 с). Клик по ней закрывает тост и вызывает
`restoreStation(snapshot)`/`restoreGroup(snapshot)`; при успехе — тост
«… возвращена», при конфликте — ошибка. Снимок станции хранит `id`, источники,
место в `state.stations`, `groupId`/позицию в группе, позицию в избранном,
запись `recent`, `health` и признак `wasCurrent`. Восстановление проверяет
лимит, `id`, имя и URL через `validateStationInput`; при конфликте ничего не
перезаписывает. Снимок группы хранит `id`, имя, `stationIds` и позицию;
`restoreGroup` не забирает станции, которые уже в других группах. Снимки живут
только в замыкании тоста и не сохраняются в state/снимок настроек.

### Плейлисты M3U/PLS/XSPF

- **Импорт.** Глобальный drop и `#import-file` принимают JSON и плейлисты
  M3U/M3U8/PLS/XSPF (расширение или MIME). Плейлист читается FileReader-ом и
  передаётся в `MR.playlist.parse(text, filename)`; JSON по-прежнему открывает
  `#modal-import` с «Заменить/Объединить», а плейлист добавляет станции
  сразу, без модалки и без изменения остальных настроек. Манифесты HLS
  распознаются по тегам `#EXT-X-…` (не по расширению) и отклоняются с
  понятной причиной — варианты качества и сегменты не становятся станциями;
  обычный M3U8 со ссылкой на `.m3u8` как на один поток импортируется (A6).
- **Разбор.** `parse()` снимает BOM, определяет PLS по `[playlist]`/`FileN=`
  или расширению, иначе M3U: `#EXTINF` даёт имя после первой запятой вне
  кавычек, строки-комментарии игнорируются, принимаются только `http(s)` URL.
  PLS читает пары `FileN`/`TitleN` и сортирует по номеру. Дубли URL и лишние
  строки считаются `skipped`, текст больше 2 МБ и отсутствие ссылок — ошибка.
- **Добавление.** `importEntries` сверяет URL с уже известными в коллекции,
  пропускает повторы, делает имена уникальными (` 2`, ` 3`, …), создаёт
  станции через `store.addStation` с эмодзи 🎧, жанром «Плейлист» и битрейтом 0;
  лимит — `config.limits.stations` (200) и `config.limits.stations` в парсере.
  Тост сообщает, сколько добавлено и сколько пропущено; пустой результат —
  info/ warning без исключений.
- **Экспорт.** Кнопки `playlist:export` в меню «Данные» и
  «Настройки → Данные» вызывают `MR.playlist.toM3u(stations)` и скачивают
  `multiradio-playlist-YYYY-MM-DD.m3u`: по одной записи на станцию с лучшим по
  битрейту источником (`getPlaybackSources(station)[0]`), имя сворачивается в
  одну строку; резервы в файл не попадают, чтобы обратный импорт не плодил
  станции. Файл собирается через `URL.createObjectURL` и освобождается через
  1 с; `downloadJson` использует ту же обёртку `downloadFile`.

### Проверка станций и автопроверка

1. `MR.health.run()` собирает уникальные URL; адрес текущего эфира не
   проверяется (`now-playing`) — второй запрос мог бы оборвать вещание.
2. Пул из 10 воркеров запускает `Audio(preload=metadata)` без `crossOrigin`.
3. После probe обновляется `health:progress`; завершённая станция получает
   `health.sources` (по одному Probe на источник в порядке `station.sources`)
   и точку в списке. Сводка «онлайн» учитывает лучший битрейт, «только резерв» —
   когда лучший недоступен, но другой источник жив.
4. Финиш: `health:progress` с `running:false`, сводка на 1,5 с, полоса скрывается.
5. **Таймера полного обхода нет.** Автопроверка — единый планировщик (H1) с
   двумя очередями: первичная — все станции без актуальной метки
   (`multiradio:autocheck:v1`, включая скрытые и вне экрана; изменение
   подписи `url|bitrate` требует новой проверки), повторная — только видимые
   строки активной панели по истечении `recheckIntervalMs` (30 мин,
   `IntersectionObserver` в `ui/stations.js`: прокрутка снимает повторы
   ушедших строк, возврат на экран не обнуляет срок). Одна фоновая проба URL
   за раз с паузой 350 мс, чередование очередей, дедупликация совпадающих и
   звучащего URL; паузы при `document.hidden`/офлайне/`connecting`/
   `buffering`, после паузы очередь пересчитывается без всплеска. Триггеры
   прежние событийные: старт приложения через 250 мс; событие `stations`
   (debounce 500 мс); возврат сети и вкладки. Фоновые триггеры уважают
   `ui.autoHealthCheck !== false`, проверка только что добавленной/изменённой
   станции выполняется всегда; ручная проверка приоритетнее фоновой. В
   минималистичном режиме `run()` сразу возвращает `{ok:false,
   reason:'perf-mode'}`, таймеры и наблюдение снимаются. Перед каждой записью
   результата сверяется подпись источников (A5): правленную во время прогона
   станцию старый ответ не описывает — её проверит отложенный прогон.
6. Перерисовки списка от `health` сглажены троттлингом 220 мс; фокус строк
   сохраняется при перерисовке (T1).

### Перетаскивание станций и групп

Модуль `ui/reorder.js` — pointer-логика перестановки строк станций и групп
(у панелей «Карточек» и групп «Пульта» свои модули, см. ниже); списки лишь
передают опции.

1. **Подготовка.** `pointerdown` на `.station-row` / `.group-card` (кнопки и
   действия игнорируются) запускает таймер удержания 180 мс; движение >10 px
   или `pointerup` до истечения отменяют жест. После удержания строится призрак
   из данных стора (`stationGhostData`/`groupGhostData`), а исходная плашка
   получает `is-dragging` (место занимает `.reorder-gap` высотой плашки).
   На touch прокрутка блокируется постоянным непассивным `touchmove`-слушателем
   на `document` (регистрируется при загрузке модуля, `preventDefault()` — только
   при активном жесте). Слушатель, добавленный в `pointerdown`, iOS Safari не
   применяет к текущему касанию: `touch-action: pan-y` разрешает композитору
   скролл, и страница/список прокручиваются вместе с призраком. Обычный свайп
   до удержания по-прежнему скроллит.
2. **Привязка.** Точка захвата записывается при `pointerdown` (локальные
   координаты и нормированные доли). Целевая позиция призрака — указатель минус
   эта точка, пропорционально перенесённая на меньший призрак
   (`anchor = grabN * ghostSize`), с клампом 10 px от краёв. Поэтому карточка
   висит под той точкой, за которую её взяли.
3. **Физика.** Один rAF на время жеста (исключение из правила «один rAF»).
   Позиция **жёсткая**: призрак ставится ровно в `указатель − anchor` прямо в
   `pointermove` (и подтверждается в кадре), поэтому точка захвата неотрывна от
   курсора даже на быстром движении — позиционной пружины нет. Чтобы наклон и
   масштаб не уводили её в сторону, `transform-origin` карточки выставлен в
   точку захвата. Пружина осталась у наклона: ω = 18, ζ = 0.75, усиление
   28 °/(px/мс), кламп ±40° у станции и ±32° у папки; плюс отдельный поворот
   вокруг Z (`rotateZ`, усиление 10 °/(px/мс), ±12°/±10°) — именно он даёт
   «разворот сторон» и читается лучше всего. Горизонтальный наклон зеркальный:
   знак вклада X-скорости в `rotateY`/`rotateZ` задаёт `TILT_X_SIGN = 1`
   (движение вправо доворачивает карточку так, как раньше доворачивало влево);
   вертикальный `rotateX` от этой константы не зависит. Скорость указателя
   затухает с τ = 250 мс, поэтому после остановки карточка доворачивается по
   инерции и плавно возвращается в нейтраль. Подъём 0.94 → 1.0 за 120 мс.
   **3D-объём держится на перспективе:** у `.reorder-ghost` стоит
   `perspective: 220px`; при 900px на карточке 218×58 тот же наклон почти не
   виден (разница краёв <5%). Интегратор — подшаг 1/120 с, dt ≤ 50 мс.
   В кадре только запись `transform`; геометрия (соседи, группы-цели,
   скроллеры) кэшируется и пересчитывается вне кадра по scroll/resize/
   автопрокрутке с троттлингом 80 мс.
4. **Цели.** Порядок — по индексу вставки и `.reorder-gap`; в сетке — по
   ближайшей плитке. Для станции дополнительно сканируются
   `.group-card[data-group-id]` (в т.ч. в сайдбаре): над разрешённой группой
   ровно одна карточка получает `.is-reorder-target`, `body` —
   `is-reordering--over-group`, призрак — `reorder-ghost--over-group`, а вторая
   строка карточки показывает «→ Имя группы». В своей группе — «Уже в „…“» и
   приглушённая подсветка. `allowGroupDrop(sourceId, groupId)` решает,
   разрешён ли дроп; `onGroupDrop(sourceId, groupId)` выполняет перенос
   (в `stations.js` — `store.assignStationToGroup` + тост), если обработчика нет,
   модуль переносит сам.
5. **Завершение.** Клик после жеста подавляется. Дроп на группу имеет
   приоритет над перестановкой порядка. `onDragEnd` снимает отложенный рендер
   списков (`flushDeferredRender`), `isBusy()` становится `false` сразу, а
   призрак гаснет 150 мс отдельным таймером и удаляет себя сам. `Esc`,
   `pointercancel` и `blur` отменяют жест без изменений. Клавиатура —
   `Ctrl+↑/↓` по одной позиции. `prefers-reduced-motion` отключает лаг и наклон.

### Перетаскивание панелей «Карточек»

Пять панелей «Карточек» (`.player-card`, `.views-card`, `#info-card`,
`.quick-card`, `.groups-card`) — не отдельные колонки, а одна 12-колоночная
сетка `#main`. Под `html[data-layout="cards"]` обёртки
`.content-grid/.content-main/.content-side` получают `display: contents`,
поэтому DOM и id прежние, а раскладку задают ширины панелей. Модуль —
`js/ui/cards-panels.js`, стили — `css/layouts/cards-panels.css`.

1. **Порядок, ширины и видимость.** Источник истины — `ui.cardsPanels`
   (`{order, spans, hidden}`), действия — только
   `store.setCardsPanels`/`store.setCardsPanelHidden`/`store.moveCardsPanel`. Дефолт:
   player 12, затем views 8 + quick 4, затем info 8 + groups 4. Ширины —
   12/8/6/4 из `config.cardsPanels.spansAllowed`; на ≤980 сетка 6 колонок
   (панели 6/3), на ≤720 — одна колонка. Сохранённые ширины всегда в шкале
   12 колонок: на узком экране они лишь проецируются (`toAllowedSpan`), а drop
   коммитит базовую ширину, если показанная — проекция (8→6, любая→1). Поэтому
   перенос на планшете/телефоне не перезаписывает десктопную раскладку, но
   явно выбранная узкая ширина (3 на планшете) сохраняется.
2. **Автоупаковка.** `planLayout(layout, bp)` идёт по порядку панелей и
   подбирает ширины так, чтобы в строках не было внутренних дыр; сама
   последовательность панелей не меняется. Если `#info-card` временно уехала
   в «Пульт» через `MR.domHost`, модуль просто не находит узел в `#main` —
   упаковка не ломается, а `MutationObserver` переприменяет раскладку после
   возврата. `planLayout` фильтрует `hidden`; `apply` ставит скрытым узлам
   `hidden` и снимает grid-стили, а видимым возвращает их и пересобирает
   упаковку без дыр.
3. **Жест.** `pointerdown` на панели (кнопки и интерактивные элементы
   игнорируются) запускает удержание 400 мс с допуском 7 px; до этого жест
   отменяют движение или `pointerup`. После удержания панель получает
   `is-panel-dragging`, строится большая карточка-призрак
   `.reorder-ghost--panel` (фиксированные 272×106 / 240×96 / 208×86 по
   брейкпоинту, наклон — общая пружина `MR.ghostTilt` из
   `ui/shared/ghost-tilt.js`, `perspective: 220px`),
   а будущее место показывает акцентная щель `.cards-panel-gap`. Щель сразу
   занимает слот исходной панели (те же `grid-row`/`grid-column`) и её высоту:
   иначе строка схлопывается до `min-height` и кеш слотов, прочитанный в
   `refreshGeometry()` после подъёма, смещается — drop вставляет панель не под
   курсором. Соседи
   перетекают FLIP-анимацией 180 мс. Геометрия кешируется, в кадре — только
   `transform`. Сам подъём раскладку не меняет (3.20.16): до первого реального
   движения (> 7 px) предпросмотра нет, а в своём слоте ширина берётся
   сохранённая в сторе, не по точке нажатия; перед замерами `refreshGeometry`
   снимает FLIP-трансформации соседей — `getBoundingClientRect` учитывает
   `transform`, и scroll/resize в 180 мс перетекания сдвигал кеш слотов.
   Указатель захватывается на `#main` (`setPointerCapture`):
   `pointerup` доставляется даже из-за окна, а `lostpointercapture` завершает
   жест. Esc отменяет и активный жест, и подготовку (до 400 мс); события
   второго указателя (`pointerId`) жест не трогают. Resize во время жеста
   пересобирает призрак под новый брейкпоинт и пересчитывает предпросмотр.
   Захват ставится только на поднятой панели: иначе обычный click по панели
   перенацеливался бы на `#main`. «Конец списка» удерживается лишь у нижней
   половины последнего слота — иначе на одной колонке последнюю панель нельзя
   поднять на позицию выше.
4. **Drop и отмена.** Отпускание пишет итог одним действием стора
   (`setCardsPanels`/`moveCardsPanel`), после чего раскладка применяется без
   кадра отката. Координаты берутся из `pointerup` (последняя точка
   предпросмотра). `Esc`, `pointercancel`, `blur` отменяют жест; клик после
   drag подавляется, новая позиция озвучивается в `#cards-panels-live` только
   при реальном изменении раскладки и считается по видимым панелям. Перед
   коммитом `finish` перечитывает `store.getCardsPanels()`: если
   `order`/`hidden`/`spans` за время жеста изменились извне, drop отменяется
   без записи и объявления (чужая раскладка не затирается); иначе порядок и
   ширины считаются по свежему снимку, а в невидимые для расчёта входят и
   `hidden`, и отсутствующие в `#main` узлы — предпросмотр, итог и счёт live
   совпадают. Точка возврата фокуса снимается в `prepare()` до возможного
   блюра и возвращается в `finish()`.
   `prefers-reduced-motion` отключает FLIP и наклон.
5. **Скрытие (eye-off).** Пока жест активен и видимых панелей больше одной,
   внизу по центру создаётся временная `#cards-panel-hidezone`
   (`.cards-panel-hidezone`, 132×78, `bottom: 24px`, `z-index: 490`,
   `pointer-events: none`) с inline-SVG перечёркнутого глаза. Наведение
   считается по геометрии (`hideZoneRect`/`isPointInHideZone`), а не
   hit-test'ом перекрывающего узла; над зоной предпросмотр раскладки
   замирает, зона получает `.is-hot` (`--danger`). Drop на неё вызывает
   `store.setCardsPanelHidden(id, true)` — `order` не меняется, призрак
   гаснет, `#cards-panels-live` объявляет возврат через «Вид → Интерфейс».
   `Esc`/`pointercancel` ничего не скрывают. У последней видимой панели зона
   не создаётся, а команда меню показывает info-тост.

### Перетаскивание групп в библиотеке «Пульта»

Группы в `#pult-groups` (`.pult-groups__list`) переставляются отдельным
жестом с точной копией строки под курсором (без наклона/тени/масштаба) и скрытием исходной строки; индикатор — только линия. Модуль —
`js/ui/pult/library.js`.

1. **Старт.** `pointerdown` на `.pult-group` (кнопка ✎ игнорируется) запускает
   удержание 260 мс; обычный свайп до удержания по-прежнему прокручивает
   библиотеку, на touch скролл не блокируется до старта жеста.
2. **Индикатор.** На время жеста список получает `.is-group-dragging`, а
   единственный визуальный отклик — `.pult-group-drop-line` (absolute, 2px,
   `var(--pult-accent, var(--accent))`, `pointer-events: none`). Целевая
   граница считается по серединам строк. С 3.20.7 под курсором едет точная
   копия строки (`.pult-group-drag-copy`, `position: fixed`, 1:1 размер/фон),
   с 3.20.9 — без ✎ и счётчика станций: иконка папки и имя, занимающее всю
   ширину; строка списка сохраняет оба элемента. С 3.20.8 сама исходная
   строка получает `.is-drag-source`
   (`display: none` только под `html[data-layout="console"]`) и выпадает из
   потока: оставшиеся строки смыкаются, `d.rows`, слоты и `scrollHeight`/max
   пересчитываются без неё. Копия строится до скрытия (нужен rect 1:1) и
   живёт в сайдбаре отдельным узлом, поэтому скрытие оригинала её не задевает.
   До отпускания порядок строк не меняется, `top` линии берётся из кеша
   геометрии (линия прокручивается вместе с содержимым). С 3.20.14 линия —
   обычный индикатор места вставки: она показывается и на своём месте
   (до/после себя, первая/последняя строка, единственная оставшаяся видимая
   строка), а не скрывается по `computeTarget(...).changed`; `changed` остаётся
   только для drop — при `false` стор не пишется. У краёв — автопрокрутка цепочкой
   `setTimeout` только на время жеста.
3. **Drop.** Отпускание вызывает `store.moveGroup(groupId, targetId, place)` и
   сразу перерисовывает список — без кадра отката и без промежуточных
   перестановок. `Esc`, `pointercancel` и `blur` окна отменяют жест; клик
   после drag гасится до шины команд, поэтому группа не выбирается и ✎ не
   открывается. Клавиатура — `Ctrl`/`⌘`+`↑`/`↓` на сфокусированной группе,
   позиция озвучивается в `#reorder-live`. Слушатели и таймеры живут в
   `MR.lifecycle`-областях, `dispose()` зовётся из `Pult.dispose()`.
   На drop, отмене и `dispose` класс `.is-drag-source` снимается — строка
   немедленно возвращается в список; перерисовка `groups` во время жеста
   создаёт новую строку без класса, и `syncDragAfterRender` прячет её заново
   до замера геометрии.

### Группы и аккордеон

1. `group:create` → модалка с чекбоксами станций.
2. Submit → `store.addGroup({name, stationIds})`; имя уникально, станции
   переносятся из прежних групп.
3. `groups` + `stations` → перерисовка карточек.
4. Список станций группы по умолчанию скрыт; `group:toggle` раскрывает одну
   группу и закрывает предыдущую. Больше пяти групп — прокрутка; больше
   десяти — поле поиска по имени (локальный фильтр в `groups.js`).

### Импорт настроек

1. JSON выбирается кнопкой, drop-зоной (`#import-drop`) или перетаскиванием
   файла в любое место окна (обработчик один; JSON и плейлисты M3U/M3U8/PLS —
   см. раздел «Плейлисты M3U/PLS»).
2. Показывается `#modal-import` с количеством станций/групп в файле и в сторе.
3. «Заменить» → `store.importData(data)` (`hydrate` + `emitAll`).
4. «Объединить» → `store.importData(data, {mode:'merge'})`: станции добавляются
   через `addStation` (дубликаты по имени пропускаются), группы объединяются
   по имени, избранное дополняется, свои фоны — без дублей по URL, недавние
   маппятся по `id` и сортируются по `at`; текущие настройки звука/вида
   (включая свои EQ-пресеты) остаются.

### Передача станции/группы ссылкой

1. `station:share`/`group:share` собирают payload `{v:1,type,...}`, кодируют
   base64url и открывают `#modal-share` с готовой ссылкой `#share=…`.
2. При загрузке `MR.share.processLocation()` читает hash/query, валидирует
   размер (~12k), типы и `http(s)` URL и предлагает добавить станцию/группу.
3. После добавления/отмены `history.replaceState` убирает hash, чтобы
   перезагрузка не добавляла повторно; дубликаты по имени/URL не создаются.

### Фон по ссылке

1. `background:share` собирает payload `{v:1,type:"background",background:{name,url,accent…}}`
   и открывает `#modal-share` с превью картинки и палитры.
2. Прямая ссылка `#bg=<url>&bgname=<имя>` (или `?bg=`) разбирается тем же
   `parseLocation()`: URL не обрезается по `&`, допускается только `http(s)`
   до 2048 символов. Оба варианта показывают предпросмотр и добавляют фон
   только после «Добавить».
3. `apply` для фона вызывает `store.addBackground` (дубликат по URL
   переиспользуется) и `store.setWallpaper`, после чего `ui/wallpaper.js`
   грузит картинку и применяет акценты. Hash очищается, как у станций.

### Поиск станций по каталогам

1. `search:open` открывает `#modal-search`; UI дебаунсит ввод и отменяет
   предыдущий запрос через `AbortController`.
2. `services/radio-search.js` параллельно опрашивает адаптеры
   (`Promise.allSettled`), нормализует записи, сразу отдаёт частичные
   результаты; встроенный каталог доступен без сети.
3. URL-дубликаты объединяются; разные URL сливаются только по сильным
   метаданным (название/страна/homepage/теги), не по аудио. Основной источник —
   максимальный битрейт, затем успешная проверка.
4. `IntersectionObserver` запускает probe только для видимых карточек
   (`<audio preload=metadata>`, пул ≤4, кеш по URL).
5. «Добавить» → `store.addStation({ sources })`; для уже добавленной станции
   выбор группы в меню вызывает `assignStationToGroup`, а не создаёт дубль.

### Корректировка станции

`station:repair` открывает `#modal-repair` поверх формы: `radio-search` ищет
потоки той же станции по каталогам, `ui/station-repair.js` показывает их с
битрейтом и состоянием. Согласие добавляет строки источников в форму через
`MR.stationForm.appendSources` и НЕ сохраняет станцию: сохранение — штатной
кнопкой, чтобы отработали валидация, лимит 6 источников и правило «поток уже
занят». Модалки стека получают растущий `z-index`.

### Таймер сна

`timer:start` (5/10/15/30/60/90/120 минут) задаёт момент остановки и секундный
интервал, обновляющий подпись кнопки в шапке. По истечении, если радио играет,
запускается `MR.audio.fadeOut(12000, done)`: кнопка показывает «Затухание…»,
информационный тост сообщает, что радио плавно затихает. По завершении
(`done(true)`) `MR.audio.stop()` и тост «воспроизведение остановлено»;
`done(false)` приходит при отмене затухания и означает, что останавливать уже
нечего. `timer:cancel` (в т.ч. во время затухания) очищает интервал и вызывает
`cancelFade`, возвращая громкость; новый `timer:start` поверх затухания тоже
отменяет старое затухание. Если радио на паузе, остановка происходит сразу,
без затухания. Громкость в `state` во время затухания не меняется; таймер
не переживает перезагрузку страницы.

### Голосовой подбор

1. Кнопка `search:voice` запускает `SpeechRecognition` (`ru-RU`), показывает
   живой статус.
2. Финальная фраза: если доступна встроенная модель Chrome
   (`LanguageModel.availability() === "available"`), она выбирает id станции;
   иначе работает локальный `match()` по названию, жанру и словарю синонимов.
3. Лучшая станция запускается через `MR.audio.playStation`; при отсутствии
   совпадений — предупреждение. Внешние API не используются.
4. Поздние ответы не отменяют ручной выбор (A11): `currentGeneration` растёт
   на ручное включение/стоп/dispose/ошибку/новый запрос — ответ модели,
   локальный подбор после таймаута и поздний `recognition.onend` после
   `dispose` игнорируются; таймаут `prompt` (8 с) освобождает сессию, и
   следующий запрос работает.

### Архив записей

1. Остановка `MediaRecorder` → `MR.recordings.save({blob, stationId, ...})`
   (IndexedDB или memory-fallback) → событие `record:saved`. При
   переполнении квоты автоудаления нет (D3): фрагмент паркуется в резервный
   слой памяти, рекордер показывает тост «Архив заполнен — запись сохранена
   до перезагрузки» с «Скачать» и поднимает `record:quota`.
2. Вкладка «Записи» (`ui/recordings.js`) при открытии делает `list()`,
   показывает название (`entry.title || entry.stationName`), дату, длительность
   и размер; поиск/сортировка по метаданным без чтения blob-ов (F12):
   карточки скрываются/переставляются, звучащая запись не прерывается,
   пустой архив отличим от пустой выдачи.
3. Кнопка ✎ превращает заголовок в inline-поле: Enter/blur вызывают
   `MR.recordings.rename(id, value)` (пустое значение сбрасывает `title`),
   Esc отменяет; после успеха обновляются заголовок, `download`-имя
   (`fileName` берёт `title` раньше `stationName`) и тост, без полной
   перерисовки архива. В памяти `save` заменяет запись по `id`, не дублируя.
4. Прослушивание — `<audio>` с blob URL и перемоткой через арбитраж
   `MR.recorder.startPlayback` (A1): эфир и превью глушатся, включение эфира
   останавливает запись с сохранением позиции; скачивание — вручную по
   кнопке; удаление — `confirm` + `remove` + revoke URL.
5. Модалка «Архив заполнен» (`record:quota`): чекбоксы записей, «Удалить
   старые N», «Удалить выбранные и сохранить» (`saveWithRemovals`) или
   «Оставить в памяти» — отмена ничего не удаляет; карточка спасённой
   записи помечена «до перезагрузки» (`isTemporary`).

### Непрерывный буфер эфира

1. `cursor` — абсолютная позиция в PCM; `availableSeconds`/`getRewind`
   считаются от `totalSamples` и `cursor`.
2. PCM-сегменты копируются в `AudioBuffer` и ставятся в график
   `AudioBufferSourceNode.start(when)` через `getBufferBus()`; следующий
   сегмент готовится за ~0.6 с до конца, live остаётся заглушённым.
3. `quietLiveBuffering` скрывает transient `buffering` беззвучного эфира, пока
   звучит буфер; LIVE/stop возвращают живой звук и честный статус.
4. При `ui.bufferEnabled=false` захват и планирование не запускаются.

### Статистика

`services/stats.js` подписан на `playback` и `ui`. Пока `isPlaying`, накапливает
секунды с последнего среза (раз в 30 с и при паузе/остановке), добавляет их
станции, первому жанру (`genre.split('/')[0]`) и дневному итогу `days`
(локальная дата, отрезок через полночь делится между днями — S4), сохраняет
отдельным ключом. В минималистичном режиме при входе (`ui`-событие)
накопленное время фиксируется, `startedAt` сбрасывается, `activeStationId`
очищается; тик и события `playback` внутри режима не копят время. При выходе
`ui`-событие запускает отсчёт заново с текущего момента, если радио всё ещё
играет, — время простоя в режиме не догоняется. Удаление станции чистит
счётчик, но срез живёт в `stashes` для возврата по «Вернуть» (D8): секунды
станции возвращаются без удвоения totalSeconds/жанров/дней; `reset()` стирает
срезы честно, срез одноразовый и не переживает перезагрузку.
`ui/stats.js` строит панель, где первая секция — календарная тепловая карта
за год (S2/B7): модель `buildHeatmapModel(days, todayMs)` строит полную
годовую решётку из 53 недель (столбец-неделя с понедельника), а рисование
делегировано `MR.statsHeat.render(model, {selected, onSelect, onEscape})`
(`js/ui/stats-heatmap.js`) — клетки-скруглённые квадраты, подписи месяцев и
дней недели, выделение и сегодня — всё на canvas; геометрия без скролла
(клетка 7–14 px, высота canvas вычислена), клик мапится в dateKey
hit-test'ом, клавиатура (стрелки/Enter/Esc) живёт на canvas
(`tabindex="0"`, `role="grid"`), детали дня — в `#stats-heatmap-detail`
(aria-live). Уровни 0/до 15 мин/15–59 мин/1–3 ч/от 3 ч, off-клетки «до
начала учёта»/будущее.
Затем сводка за период 7/30/всё
(`getPeriodSummary`/`getPeriodStationRating` — S3: сравнение с прошлым окном
только при полной базе, неполный охват помечен, жанры только за «всё время»,
активная кнопка периода залита акцентом — B3,
клик по живой станции включает её), топ станций и жанров, экспорт
JSON/CSV/CSV-по-дням и импорт своей статистики с предпросмотром (S4:
`importFromData` — замена без сложения).

### Запись эфира

`record:toggle` → `MR.audio.getCaptureStream()` (звук после анализатора) →
`MediaRecorder` с webm/opus (или другим поддерживаемым типом). Чанки пишутся
в память, по остановке собирается Blob и сохраняется в `MR.recordings` (IndexedDB
или memory-fallback), а не скачивается автоматически. Лимит — 60 минут. Без CORS
или в compat-режиме запись недоступна (штатный отказ). Смена станции (уже в
фазе `connecting`) и стоп эфира завершают запись **до** звука новой станции —
«A → B → стоп» даёт один файл с именем A без B; резервный URL, пауза и
buffering запись не делят (A10). При `persistent:false` (memory-fallback
или квота) рекордер показывает тост «до перезагрузки» с действием «Скачать»
(D9/D3). `isBusy()` (запись или висящее асинхронное сохранение) держит
штатное предупреждение `beforeunload` в `main.js`; после успешного
сохранения предупреждение снято; асинхронную запись при фактическом
закрытии не обещаем (D10).

### Тайм-машина

- `audio.createPCMTap` ответвляется **до GainNode** и отдаёт моно-сэмплы
  16 кГц; децимация переносит дробную фазу чтения между PCM-блоками, поэтому
  длина записи не теряется на стыках (T5: 3000×4096 отсчётов при 48 кГц →
  ровно 4 096 000 сэмплов при 16 кГц; смена частоты контекста и станции
  сбрасывает фазу). Захват — T3: узел AudioWorklet (`mr-pcm-tap`, модуль
  грузится Blob-URL с тайм-аутом 3 с; Blob-URL, а не файл — на `file://`
  модуль с диска блокируется opaque origin) с `port.onmessage` и transfer
  `Float32Array`; отказ (`SecurityError`), тайм-аут или отсутствие
  `audioWorklet` — прозрачный fallback на прежний `ScriptProcessorNode(4096,
  1, 1)`: тайм-машине оба пути выглядят одинаково. Состояние модуля кэшируется
  на контексте, `teardownGraph` отзывает Blob-URL. Окно буфера —
  `state.ui.bufferMinutes` (1/2/3/5/10
  минут, максимум 10 минут ≈ 38 МБ). Выключение `ui.bufferEnabled` стирает
  PCM, останавливает захват и скрывает UI.
- Буфер играет через шину `getBufferBus()` — отдельный GainNode того же
  `AudioContext`, без второго контекста и `<audio>`. Позиция — абсолютный
  `cursor` в PCM; сегменты (`AudioBuffer`) ставятся встык
  `AudioBufferSourceNode.start(when)`, следующий готовится заранее.
- Живой эфир **не ставится на паузу**, а глушится `setBufferSilent(true)` —
  он продолжает играть и писаться.
- Пауза данные не стирает: `seek` готовит позицию, Play/`resume` продолжает.
  Смена станции, остановка, LIVE и выключение настройки завершают буфер.

### Фрагмент из отмотки (F3)

Кнопка «✂ Фрагмент» (`#timemachine-clip`, команда `timemachine:clip`) рядом
с «⤓ WAV» включает слой выбора поверх ползунка (`#timemachine-clip-layer`,
`z-index: 3`; ползунок в этом режиме `disabled` и затемнён, LIVE скрыт).
Границы — две ручки (`#timemachine-clip-start`/`--end`, pointer capture) или
два последовательных клика по шкале; стрелки двигают выделение
(Shift — ×10). Хранятся только в замыкании модуля: выделение не переживает
reload и не попадает в снимок. `render()` по событию `timemachine` не сужает
границы при уменьшении окна буфера — вытесненное начало помечается в подписи
(«Фрагмент: −1:20 … −0:45 (35 с)») и отказывает при экспорте с
warning-тостом «доступно с −N с», молча скачать другой кусок нельзя.
Экспорт диапазона вызывает `MR.timemachine.exportClip(clipEnd,
clipStart − clipEnd)` (параметры сервиса всегда считаются от живого края,
граница клампится в `availableSeconds` с минимумом 1 с) и не трогает
`playFrom`/`seek`/`returnLive` — позиция прослушивания не прыгает.
Повторный «✂» и Esc (глобально, кроме полей ввода) выключают режим.

### Визуализация

- `visualizer/index.js` — единственный rAF: читает анализатор один раз за кадр,
  раздаёт данные мини-визуализатору, эквалайзеру и фону. Частота фона: 30 fps
  при игре, ~16 fps в режиме визуализации без звука, ~9 fps в паузе. В простое
  (пауза, фон выключен, EQ не показан) кадр не читает анализатор.
- В «Пультах» фоновая и полноэкранная визуализация отключены (`showBackground()`
  false, `V`/`ui:viz-mode` дают info-тост); полосу потока рисует тот же цикл
  через `MR.layouts.route("drawStream", analysis)` в `#pult-wave` (без отдельного rAF).
  При активации «Пульта» включённый полноэкранный режим выключается без
  остановки звука.
- `MR.mini` — три режима полосы: `wave` (плавная волна), `ribbon` (ленты),
  `sparkle` (искры). **Адаптивное качество canvas (P0):** чистая функция
  `qualityProfile({width, saveData, narrow?})` — своя копия в `mini.js` и в
  `background.js`, потому что мини грузится раньше — возвращает `dprCap` и
  `qualityScale`: базово DPR ≤ 2, узкий экран (< 720 px) — 1.5, `saveData` —
  1.25; `qualityScale` (1 / 0.6 / 0.5) уменьшает число частиц, звёзд, колец и
  рёбер туннеля, искр «Спирали» и лимит искр мини. Пересчёт — только в
  `resize()`/`measure()` при реальном изменении окна, не в кадре; градиенты
  кешируются по квантованным цветам, след орбит — кольцевой буфер
  `Float32Array`.
- `MR.bg` — шесть режимов: `spectrum`, `aurora`, `orbit`, `tunnel`, `spiral`,
  `voice`. «Туннель» — полёт сквозь органический 3D-туннель; кольца/рёбра
  отсекаются только по bbox за пределами canvas, скорость камеры сглаженно
  зависит от BPM и энергии (3.17.43: яркость и цвет дымки сглажены по dt,
  новые кольца проявляются birth-фазой 0.65 с, дальний план плотнее в
  viz-mode — база 44 кольца против доли 0.7 при панелях, пересборка через
  `MR.bg.onLayoutChanged()` при входе/выходе из полноэкранного режима;
  3.17.47: у кольца неизменная мировая worldZ — глубина = worldZ − camera,
  порядок «ближнее → дальнее» через tunnelNearest, цвет и градиент —
  функция от worldZ (hue непрерывен, без скачков на витке камеры),
  lineWidth = base * birth, birth при пересборке отрицательный разнесённый).
  «Спираль» — кохлеарная карта спектра: угол = лог
  частоты (64 бина), радиус/размер/яркость = энергия полосы, два симметричных
  рукава; бас качает ядро, `beat`/атака баса гонят волну по рукавам, `treble`
  зажигает искры внешних витков. «Голос» — формантные полосы 200–800/800–2000/
  2000–4500 Гц и осциллограмма из `analysis.wave`; бас не акцентируется.
- Режим визуализации (`#viz-toggle`, команда `ui:viz-mode`) ставит
  `body.is-viz-mode`: скрыты все панели, кроме «Вид» и кнопки; фон развёрнут
  на весь экран. Выход — повторный клик, `Esc`, `V`/`М`. В «Карточках» `#main`
  гасится правилом `html[data-layout="cards"] body.is-viz-mode #main
  { display: none }` в `css/layouts/cards-panels.css` (3.20.15): селектор
  сетки панелей сильнее базового `body.is-viz-mode .app-container` из
  `css/layouts/base.css`, и без отдельного правила панели оставались
  на экране.
- Светлая тема: `html[data-theme="light"]` переопределяет токены в `base.css`
  и добавляет блоки в каждом css-файле; фоновая визуализация инвертируется
  фильтром, чтобы оставаться читаемой на светлом фоне.

### Тема и «как в системе»

`ui/theme.js` хранит режим в `ui.theme` (`dark` | `light` | `auto`,
валидация по `config.themes`). Фактическая тема — атрибут `data-theme` на
`<html>`: при `auto` она берётся из `matchMedia('(prefers-color-scheme:
dark)')` (без API или при `no-preference` — светлая). Кнопка в шапке (и
кнопка темы «Пульта») переключает ровно два режима dark ↔ light, `auto`
выбирается только в настройках; смена системной схемы в режиме `auto`
применяется на лету слушателем `matchMedia` и пересчитывает акценты фона
(`MR.wallpaper.apply`). `colorScheme` и `meta theme-color` следуют
фактической теме. Недопустимое значение из снимка откатывается к `dark` при
`hydrate`.

Смена темы анимируется круговой волной View Transitions: `startViewTransition`
+ `clip-path: circle` из центра нажатого контрола (`payload.source` шины
команд или сегмента настроек через `MR.themeUI.setMode(mode, source)`), точка
и радиус передаются переменными `--theme-reveal-x/y/r`; `finished` (или
страховочный таймер) их снимает. Базовый `clip-path` у
`::view-transition-new(root)` — полный круг, анимация с
`animation-fill-mode: both`, поэтому в конце нет кадра со старым снимком.
Пока идёт волна, `isRevealing()` истинно, на `<html>` стоит
`is-theme-revealing`, кнопки получают `aria-disabled`/`pointer-events: none`
и повторные нажатия игнорируются. Без API, при `prefers-reduced-motion` и при
ошибке тема меняется мгновенно.

### Плавающий мини-плеер (Document PiP, U4)

`ui/pip.js` открывает Document Picture-in-Picture окно 320×160
(`documentPictureInPicture.requestWindow` — только из клика/команды, иначе
warning-тост и состояние не ломается). Пульт — кнопки того же `MR.audio` и
стора (`toggle`/`next`/`setVolume`/`toggleMute`), второй поток не создаётся;
обновление двустороннее по событиям стора `playback`/`volume`/`stations` —
подписи, иконка и слайдер синхронны с главным окном. DOM строится в чужом
документе (`win.document`) через `dom.el`, стили — инлайн-строкой `<style>`
внутри PiP-документа (внешние css и палитра главного окна туда не попадают);
тема фиксируется при открытии (`data-pip-theme`). Закрытие окна
(`pagehide`/`unload`) чистит слушатели; повторное открытие пересоздаёт окно —
счётчик сессии отбрасывает устаревший resolve `requestWindow`, чтобы не
повесить второй набор слушателей. `dispose()` главного окна закрывает PiP.
Без API (`'documentPictureInPicture' in window === false`) пункт меню «Вид»
(`#view-pip-toggle`) и палитры скрыт, `toggle()` — no-op с info-тостом;
команда `ui:pip` попадает в палитру только при `MR.pip.supported`.

### Фоны по URL и акценты

- Каталог `js/config/backgrounds.js` (`MR.backgroundPresets`) — 14 пар
  `url`/`thumb` на Wikimedia Commons, имя, палитра и `credit`. Файлов
  изображений в репозитории нет; свои фоны хранятся в `state.backgrounds`
  (только URL и палитра), лимит 30.
- `ui/settings.js` строит галерею: «Без фона» + пресеты + свои; выбор идёт
  через `store.setWallpaper(id)`, добавление — `background:add-url` →
  `store.addBackground({url, name})` с ошибками в `#bg-hint`, удаление —
  `background:remove` с `MR.modal.confirm`.
- `ui/wallpaper.js` подписан на `ui`: находит фон через `store.findBackground`,
  ставит `img.src` в `#bg-wallpaper`, вешает `html.has-wallpaper` и
  `data-wallpaper`, применяет акценты. Палитра берётся из каталога, а для
  своего фона без палитры — извлекается из картинки (canvas 32×32,
  `crossOrigin`, кеш по URL); при CORS/ошибке акценты возвращаются к теме.
- Акценты — inline-переменные `--accent`, `--accent-2`, `--accent-3`,
  `--accent-ink`, `--accent-soft`, `--accent-softer`, `--glow-accent` на
  `<html>`; для светлой темы они затемняются до контраста на белом, при
  `ui.wallpaper=""` снимаются.
- Слой лежит под canvas визуализации: при активном фоне `.bg-visualizer`
  становится прозрачным, а canvas рисует светящиеся линии поверх фото
  (`mix-blend-mode: screen`); скрим фона обеспечивает контраст текста.
  В светлой теме «Пульт» всегда получает светлый скрим (тот же, что
  «Карточки» при включённом `ui.bgLighten`); настройка засветления относится
  к «Карточкам», в «Пульте» она не участвует.

### Минималистичный режим

`ui/performance.js` — оркестратор, `body.is-perf-mode` и `html[data-perf="on"]` —
состояние. Режим — настройка визуализации «Карточек»: чекбокс
`#setting-perf-mode` живёт в области «Компоновка» общей модалки, доступность
решает `capabilities().perfMode` (у «Карточек» `true`, у «Пульта»/`EMPTY_CAPS`
— `false`). Включается из меню «Вид», настроек и бейджа в шапке. В «Пульте»
`apply()` тихо выключает режим, а `ui:perf-mode`/чекбокс отвечают
info-тостом; спящий CSS `.pult--perf` остаётся фолбэком. Выключает:
визуализацию (цикл rAF остановлен, canvas скрыт, `ui:viz-mode` отвечает тостом),
проверки станций (автотриггеры молчат, полоса прогресса скрыта), буфер эфира
(захват остановлен, сохранённый `ui.bufferEnabled` не меняется), запись,
поиск по каталогам и контроль сети. Список станций оставляет только избранное:
`getVisibleStations()` возвращает лишь `favorites` в обычном порядке, игнорируя
все скрытые фильтры (`recentOnly`, `workingOnly`, `groupId`, `query`); сами
значения фильтров остаются до выхода из режима. Порядок видимого списка —
порядок вставки `favorites`, поэтому карточки перетаскиваются:
`ui/stations.js::attachReorder` при `perfMode` разрешает drop без фильтра
группы и вызывает `store.moveFavorite(sourceId, targetId, place)` — порядок
переживает выход из режима и reload; drop на карточку группы остаётся
запрещённым. Вкладки заменяет заголовок
«Избранные», поиск, группы, чипы и сайдбар скрыты. Статистика замораживается
(`services/stats.js` снимает/продолжает отсчёт по `ui`-событию), а не теряет
уже накопленное. Слой фона `#bg-wallpaper` скрыт (`display:none`), картинка не
грузится и палитра не считается; выбранный фон в state сохраняется. Выход
возвращает сервисы, цикл и фильтры без перезагрузки.

### Прозрачность панелей

`ui/panels.js` ставит `html[data-panels="solid|soft|glass"]`. Три уровня заданы
переменными `--lvl-<уровень>-*` (`panel`/`sheet`/`menu` + `filter`), режим лишь
раскладывает их по поверхностям: `solid` — плотная заливка без blur, `soft` —
белая плёнка + `blur(36px)`, `glass` — почти без размытия (`blur(3px)`) с
затемнением. Меню, тосты и модалки берут уровень на шаг плотнее режима
(`--menu-*`/`--sheet-*` ссылаются на соседний `--lvl-*`), поэтому меню не бывает
прозрачнее панели под ним. Кромка (`--edge`, `--rim`) общая; у `soft`/`glass`
она усилена. В светлой теме уровни переопределены отдельным блоком.

### Две компоновки: «Пульт» и «Карточки»

`ui.layout` хранит `console` («Пульт», основная и значение по умолчанию) или
`cards` («Карточки»). При первом запуске и в старых снимках без поля открывается
«Пульт»; явно сохранённые «Карточки» остаются. Переключатель — `#setting-layout`
в старых настройках и вкладка «Интерфейс» собственных настроек «Пульта»;
`store.setLayout(value, {silent})` валидирует значение по `config.layouts`,
пишет снимок и не трогает звук; `silent` используется для тихого отката,
чтобы не запускать повторный `apply`.

Переключением владеет реестр `MR.layouts` (`js/ui/layouts/manager.js`), а не
отдельный модуль представления:

```text
ui.layout ──> MR.layouts.apply()
                   │
          сохранить ui.nav[old]
                   │
        old.deactivate()  ──(false: отмена)──> вернуть ui.layout (silent)
                   │
     setObservableOwner(next)   ← ДО activate (T05)
                   │
        restoreNav(ui.nav[next])
                   │
             next.activate()
                   │
   documentElement.dataset.layout = next   ← пишет только менеджер
```

Адаптер (`ui/layouts/console.js`, `ui/layouts/cards.js`) объявляет `id`,
`label`, `capabilities`, `init(ctx)`, `activate`, `deactivate` и опциональные
маршруты (`openView`, `openSettings`, `focusSearch`, `isOverlayOpen`,
`drawStream`, `openPanel`, `closePanel`, `openFloatingPanel`,
`closeFloatingPanel`, `isFloatingPanelOpen`). `init` не активирует представление;
`activate`/`deactivate` идемпотентны. Общие модули не знают названий
компоновок: возможности — `MR.layouts.capabilities()` (11 ключей, см.
`AI_PROMPT.md` §13), действия — `MR.layouts.route(...)`, который видит только
активный адаптер и возвращает `false`, если метода нет.

Память навигации: при уходе менеджер кладёт `store.getNav()` в
`ui.nav[oldId]`, при активации — восстанавливает `ui.nav[nextId]` через
`store.setNav(...)`. Поэтому «Пульт» и «Карточки» помнят свои категории,
группы и поиск независимо.

Смена компоновки обёрнута в `MR.layoutTransition.run(performSwap)`
(`js/ui/layouts/transition.js`, `css/layout-transition.css`): уходящая
поверхность `[data-layout-surface="<id>"]` (`#main` у «Карточек»,
`#pult-root` у «Пульта» — целиком, вместе с топбаром, библиотекой, таблицей,
плеером и статусом) уменьшается до `scale(0.95)`/`opacity(0.9)` за 420 мс,
замирает на `HOLD_MS` 260 мс, затем менеджер применяет новую компоновку и
новая поверхность возвращается за 720 мс `ease-out` — всего 1400 мс. Панель,
из которой переключили компоновку (`#modal-settings` или
`#pult-panel-modal`), закрывается мгновенно до старта; частые клики
перезапускают цикл, но не оставляют застрявший масштаб. При
`prefers-reduced-motion`, `document.hidden` или отсутствии CSS переход
мгновенный; `data-layout` по-прежнему пишет только менеджер, а
`pendingId` не даёт второму событию `ui` запустить параллельный цикл.

- `#pult-root` — отдельный DOM: `#pult-topbar` (меню), `#pult-sidebar`
  (категории/группы/панели), `#pult-main` (поиск + таблица), `#pult-player`
  (canvas `#pult-wave`), `#pult-status`. Старые `.app-header`/`.app-container`/
  `.app-footer` скрыты CSS, но живут в DOM; общими остаются стор, аудио, команды,
  сервисы и модалки/панели.
- «Карточки» остаются `#main`, но пять панелей — одна 12-колоночная сетка:
  `.content-grid/.content-main/.content-side` под `html[data-layout="cards"]`
  получают `display: contents`, порядок и ширины живут в `ui.cardsPanels`,
  упаковку без дыр считает `planLayout` (см. «Перетаскивание панелей
  „Карточек“»).
- `ui/pult/index.js` — контроллер представления: `Pult.activate()` запускает
  плеер и рендер зон, выключает уже включённый полноэкранный режим
  визуализации; `Pult.deactivate()` закрывает меню/модалки/мобильную
  библиотеку. Категории читаются и пишутся через `store.getNav`/`setNav`,
  `ui.nav.console` — их память (обновляется на каждое изменение навигации).
  B21: `scope settings/stats/recordings` — страницы; `syncPageLayer` открывает
  их слой. У настроек/статистики «Назад» нет, Esc возвращает прежнюю
  категорию; у записей есть «Назад» (`openRecordingsLayer`; `#panel-recordings`
  монтируется через `domHost`, `MR.recordingsUI.load()` при открытии), Esc
  делает то же, а выход синхронизирует `state.view`. 3.20.23: панель записей
  растянута на всю высоту тела слоя (`min-height: 100%` в `components.css`);
  тело слоя у страниц — блочный скролл-контейнер, поэтому прокрутка одна, а
  невысокий архив не оставляет внизу полосу без заливки `--pult-main`.
  `html[data-layout]` ставит только менеджер.
- `ui/pult/library.js` рисует категории/группы/счётчики; `table.js` — таблицу с
  сортировкой (`ui.pult.sort`), колонками (`ui.pult.columns`), health-точками,
  звёздами, строковым меню и пустыми состояниями; `player.js` — закреплённый
  плеер, статус, часы, сон, REC и canvas; `menus.js` — верхние меню и меню
  строки; `settings.js` — собственные настройки (4 постоянные вкладки:
  «Панели», «Таблица», «Фон», «Акцент» + сезонная «Новогоднее»). Общие
  настройки — отдельная плавающая панель
  `Pult.openGeneralSettings()` (`#pult-panel-modal` + `#settings-panel-general`,
  см. раздел панельных слоёв); в самих настройках вкладки «Общие» нет.
- `ui/pult/panels.js` (T11) владеет контентным слоем `#pult-panel-layer`, а
  `ui/pult/sidebar.js` — мобильной библиотекой. Перенос общих узлов идёт
  через `MR.domHost`, подписки/таймеры представления — через
  `MR.lifecycle.createScope`. B21: плавающие панели (эквалайзер,
  «Источники и сеть») открываются модалкой поверх слоя страницы и
  не сбрасывают её `scope`. 3.18.13: редактор группы тоже контентный слой
  `#pult-panel-layer` (id `group-edit`) — везде, включая открытие из
  «Статистики»/«Настроек»; смена слоя (`isSwitching()`) сохраняет `state.nav`,
  а `restorePageLayer()` после закрытия возвращает контент страницы.
- Вкладка «Фон» не копирует галерею: при открытии раздел `#bg-gallery` и форма
  из старой модалки временно переносятся в слот, а при закрытии возвращаются в
  `#modal-settings`. Так же общие панели эквалайзера/источников переносятся
  в `#pult-panel-modal` и возвращаются на место; страница записей переносит
  `#panel-recordings` в `#pult-panel-layer` и возвращает его в панель
  «Карточек» (модалка — только фолбэк при недоступном слое).
- Команды и клавиши: `view:*` → `route("openView")`, `settings:open` →
  `route("openSettings")` (в «Пульте» — собственные настройки, в «Карточках» —
  прежнее окно; `settings:open-legacy` всегда открывает старое), `/` →
  `route("focusSearch")`; палитра выбирает иконки по
  `capabilities().iconSet`. `pult:show-all`/`pult:clear-search` обслуживают
  пустые состояния. T17: фасад `MR.pultUI` удалён. Внешние модули идут через
  `MR.layouts.route(...)`; адаптер `console` зовёт прямые `MR.pult.openView`/
  `openSettings`/`focusSearch`/`isOverlayOpen` (делегирование в `route` дало бы
  рекурсию), а панели/сайдбар/волну — через `MR.pult.panels`, `MR.pult.sidebar`
  и `MR.pult.player.drawWave`. Активность «Пульта» — `MR.layouts.isActive("console")`.
- Мобильная библиотека на ≤900 px — оверлей: `.pult--sidebar-open`, scrim,
  `inert` на `#pult-topbar`/`#pult-main`/`#pult-player`/`#pult-status`, focus
  trap, Esc/выбор закрывают и возвращают фокус. Полоса проверки станций
  (`#health-progress`) в «Пультах» поднята над плеером и перекрашена в плоский
  акцент.
- CSS — `css/layouts/console.css` до `performance.css`; селекторы привязаны к
  `html[data-layout="console"]`, в «Карточках» `#pult-root` скрыт.
- B04: цвет нижних панелей — `ui.pult.playerColor`. В режиме `accent`
  (дефолт) `#pult-player`/`#pult-status` красятся производным
  `--pult-player-accent`; в режиме `bg` — тем же `--pult-bg`, что и `body`
  компоновки, кромка `--pult-line`, трек и обёртка волны — `--pult-text-muted`
  (canvas волны остаётся акцентным).
- BUG[13] (3.17.53 → 3.17.56): большое свечение НАД плеером, только сверху —
  псевдоэлемент `.pult-player::before` (`position: absolute; bottom: 100%;
  left/right: 0; height: var(--pult-player-glow-height, 72px);
  pointer-events: none`) на всю ширину плеера; токен
  `--pult-player-edge-glow` — сам градиент `linear-gradient(to top, …)` из
  `--pult-accent` (78%) в прозрачность (у кромки насыщенно, кверху
  затухание). Кругового ореола и `box-shadow` у плеера нет (3.17.56 убрал
  inset-ореол 3.17.55 по замечанию владельца). `.pult-player` —
  `position: relative; z-index: 4`: выше контентного слоя
  `.pult-panel-layer` (3; фон слоя прозрачный, как у таблицы), но ниже
  меню (400) и модалок. Не зависит от hover
  строк поиска, видно в любой вкладке. Настройка — чекбокс «Свечение
  границы плеера» во вкладке «Акцент» настроек «Пульта»
  (`ui.pult.playerEdgeGlow`, дефолт `true`); выключение — атрибут
  `data-pult-player-edge-glow="off"` на `<html>` (гейт
  `… .pult-player::before { display: none }`); скрытый плеер гасит
  свечение (`.pult--no-player`), на статус ореол не переносится. Утечка
  стилей «Карточек» закрыта: у перенесённой в контентный слой панели
  поиска (`.pult-search-panel`) карточный `backdrop-filter` из
  panels.css снят (`none`) — он рисовал янтарное размытие над плеером
  при движении мыши по строкам поиска.
- UI «машины времени» (ползунок/фрагмент) и голосового поиска остаётся в
  старом плеере/шапке и доступен в «Карточках»; в «Пультах» его нет.

### Периодическая проверка со степенями (B22)

Планировщик `health.js` держит один интервал-таймер: «Относительная»
степень (`ui.autocheckMode = "visible"`, дефолт) ставит повторные задачи
только для видимых строк, «Абсолютная» (`"all"`) — для всех станций,
«Отключено» (`"off"`) — таймер снят. Интервал `ui.autocheckIntervalSec`
(10–600 с, дефолт 30) хранится в `autocheckTimerMs` (в браузере
`setInterval` возвращает Number — свойство на него не ставится,
strict TypeError). Смена режима/интервала пересоздаёт таймер,
`dispose` снимает. Непроверенные видимые станции уходят в первичную
очередь сразу из `noteStationVisible`. Настройки — сегменты и поле
интервала в «Настройки → Проверка станций».

## Добавление нового кода

**Новая станция по умолчанию** — `js/config/stations.js`.
**Новый пресет EQ:** встроенный — `js/config/equalizer.js`; свои пресеты
пользователь сохраняет в интерфейсе (`saveEqPreset`), они хранятся в
`state.eqCustomPresets` и не требуют правок кода.
**Новый фоновый режим**:
1. имя в `config.visualizerModes`;
2. ветка в `background.js::draw`;
3. кнопка `data-command="ui:mode" data-mode="..."` в меню «Вид»;
4. `<option>` в `#setting-mode`; `nav.js` синхронизирует `aria-checked`.
**Новый режим визуализации потока**:
1. имя в `config.miniVisualizerModes`;
2. ветка в `mini.js::draw`/`drawIdle`;
3. пункт меню `data-command="ui:mini-mode" data-mini-mode="..."`.
**Новый раздел**: вкладка в HTML (`data-command="view:x"`, панель `panel-x`) →
значение в `config.views` → обработчик в `views.js`.
**Новое представление (компоновка)** — по §23 плана:
1. `js/ui/layouts/<id>.js` — адаптер: `id`, `label`, все 11 ключей
   `capabilities`, `init(ctx)` (не активирует), `activate`/`deactivate`,
   `dispose`, при необходимости маршруты `openView`/`openSettings`/
   `focusSearch`/`isOverlayOpen`/`drawStream`; подписки — через
   `MR.lifecycle.createScope`, перенос узлов — только `MR.domHost`.
2. статический каркас в `index.html` (`#<id>-root hidden`) и `<script>` после
   `layouts/manager.js`.
3. `config.layouts` + `config.layoutLabels`; CSS — `css/layouts/<id>.css`
   после `console.css`, селекторы только `html[data-layout="<id>"]` и свои
   классы.
4. не менять `manager.js`, `state.js`, `main.js`; `dataset.layout` пишет
   менеджер; никаких `if (layout === "<id>")` в общих модулях — только
   `capabilities()`/`route()`.
5. проверка: `tests/mock-layout.test.js`, затем `node tests/run-all.js
   --no-browser`; в чек-листе §23 — отсутствие второго rAF и прямых
   `appendChild` чужих узлов.
**Новый сервис**: IIFE в `js/services/`, событие в стор для UI, `init()` в
`main.js`, `dispose()` при выгрузке, строка в этом файле и в §3/§4
`AI_PROMPT.md`. Если сервис работает в фоне — гейт `store.state.ui.perfMode`.
Сервис может знать о `core/` (например, `playlist.js` вызывает
`store.addStation`), но не о DOM, кроме оправданных offscreen-исключений
вроде canvas обложки в `media-session.js`.
**Новый источник перетаскивания**: `MR.reorder.attach(container, options)` —
`kind`, `allowDrop()`, `onDrop(sourceId, targetId, place)`,
`allowGroupDrop(sourceId, groupId)`, `onGroupDrop(sourceId, groupId)`.
Хит-тест групп, подсветку и подавление порядка при дропе на группу модуль
делает сам; не дублируй pointer-логику и не создавай второй rAF.
**Новое действие**: кнопка `type="button" data-command="domain:action"` →
`MR.commands.register` в `init()` профильного модуля. Не дублируйте обработчики.
Для действия, которое можно отменить, используйте `MR.toast.show(message,
{type, timeout, action:{label, onClick}})` и снимок в замыкании тоста, а не в state.

## Тесты

**Единый прогон:** `node tests/run-all.js` — `node --check` для
всех `js/**/*.js`, запуск всех `tests/*.test.js` (сейчас 113 наборов,
82 JS-файла) и затем браузерный smoke: скрипт сам находит Chrome
(стандартные пути Windows, затем PATH), поднимает headless-экземпляр со
свободным CDP-портом и запускает `tests/browser-smoke.js` (T4). Chrome не
найден — блок пропускается с отчётом «chrome not found», прогон не падает;
`--no-browser` ограничивает прогон синтаксисом и логикой (для сред без
браузера). Остальные CDP-сценарии (background-smoke, drag-visual и
профильные smoke-скрипты) запускаются отдельно.

Логика (Node, без DOM):

- `tests/store.test.js` — валидация, группы, membership и перенос между
  группами, фильтры, сохранение, миграция, сброс, настройки буфера, битрейты
  и порядок источников, метаданные своих компоновок `ui.customLayouts` (63).
- `tests/autocheck.test.js` — планировщик автопроверки H1 на управляемых
  часах, A5-сверка подписи (28).
- `tests/health-queue.test.js` — планировщик: одна проба за раз, чередование,
  звучащий URL, гейты, паузы (11).
- `tests/probe-queue.test.js` — изоляция очереди проб после отмены и
  перезапуска сервиса (A12/A13) (5).
- `tests/search.test.js` — нормализация/дедупликация каталогов, выбор основного
  источника, фильтры (23).
- `tests/share.test.js` — base64url, payload станции/группы, лимиты, QR (44).
- `tests/recordings.test.js` — имена/форматы, memory-fallback хранилища,
  пользовательское имя и `rename` без дублей (10).
- `tests/rec-quota.test.js` — квота архива: отмена сохраняет записи, выбор
  удаляет выбранное (D3) (7).
- `tests/rec-search-filter.test.js` — поиск по архиву без blob-ов (F12) (9).
- `tests/background-catalog.test.js` — данные каталога фонов (13).
- `tests/backgrounds.test.js` — свои фоны, выбор, persist, ссылки (28).
- `tests/stats.test.js` — накопление, заморозка perfMode, срезы удалённых
  станций (D8) (14).
- `tests/stats-undo.test.js` — возврат счётчика при отмене удаления (D8) (4).
- `tests/stats-import.test.js` — days, CSV по дням, импорт без удвоения (S4) (9).
- `tests/stats-summary.test.js` — сводка за период (S3) (15).
- `tests/stats-heatmap.test.js` — годовая тепловая карта (S2) (16).
- `tests/stats-heatmap-canvas.test.js` — canvas карты: геометрия без скролла,
  пиксели уровней, hit-test, клавиатура, resize (S2) (17).
- `tests/stats-heatmap-hover.test.js` — Hover Proximity клеток карты в
  «Карточках»: tween без постоянного rAF, hit-test/клик без изменений,
  reduced-motion, touch, resize (10).
- `tests/stats-heatmap-tooltip.test.js` — hover-подсказка `#stats-heat-tooltip`:
  портал в `body`, только длительность дня, позиция и скрытие (30).
- `tests/stats-heatmap-detail.test.js` — раскладка карты и описания дня:
  «Пульт» (шкала слева, описание справа/под шкалой, равные высоты, порог
  1024), «Карточки» (без сдвига карты) (18).
- `tests/stats-heatmap-stability.test.js` — стабильность карты при выборе
  дня: `clientWidth` вместо rect во время анимации, `scrollbar-gutter` (7).
- `tests/hover-proximity.test.js` — Hover Proximity «Карточек»: только
  `html[data-layout="cards"]`, `scale` без `transform`, `--cards-hover-prox-*`,
  панели-контейнеры не цели, сохранение transition-списков, reduced-motion,
  reorder (18).
- `tests/cards-panels.test.js` — панели «Карточек»: дефолт `ui.cardsPanels`
  (12 / 8+4 / 8+4), hydrate/serialize и мусор + `hidden`,
  `setCardsPanels`/`setCardsPanelHidden`/`moveCardsPanel`, apply скрывает/
  возвращает и пересчитывает упаковку, команда `cards:panel-toggle` и
  `aria-checked`/`disabled` меню, drop на eye-off-зону и `Esc` над ней,
  запрет скрытия последней панели, автоупаковка `planLayout` без внутренних
  дыр, брейкпоинты 980/720, индекс вставки и ширины drop,
  DOM/перерисовка/`#info-card`, `Esc`/drop, общая пружина наклона,
  отсутствие ручек/грипа, фокус после drop и озвучивание в
  `#cards-panels-live`, размер призрака 272×106/240×96/208×86,
  reduced-motion, аудит 3.20.6 (Esc до удержания, второй указатель, pointer
  capture, drop без изменений, скрытая панель в предпросмотре, ширины на
  планшете/телефоне, resize во время drag, видимый счёт в aria-live,
  идемпотентность apply, повторный init/dispose, панель вне `#main` без дыры,
  eye-off при двух видимых, щель занимает слот панели, «конец списка» не
  залипает), 3.20.16 (подъём без движения не меняет ширину/стор/DOM/live,
  FLIP не портит кеш слотов при scroll, ≤2·N замеров за pointermove),
  3.20.17 (drop при отсутствующем `#info-card` = предпросмотр и live «4 из 4»,
  внешний порядок во время жеста отменяет drop, фокус из `prepare`,
  статический аудит мёртвых полей/классов, fallback `moveCardsPanel` с hidden),
  3.20.18 (eye-off-геометрия по `clientWidth`), 3.20.19 (отпущенная до
  удержания кнопка `buttons=0` не поднимает панель, `visibilitychange` гасит
  подготовку и активный жест, `dispose()` во время жеста без узлов и
  отложенных таймеров) (58).
- `tests/cards-panel-visibility.test.js` — пункт-меню «Вид → Интерфейс»:
  первым элементом меню (3.20.13; Home → «Интерфейс», End → последний пункт),
  `aria-expanded`/`aria-controls`, раскрытие/закрытие кликом, Enter/Space и
  Esc, клик вне/другой пункт, стрелки/Home/End и фокус; пять чекбоксов
  панелей (`data-command`/`data-panel-id`, `.cards-only`), перенос
  «Минималистичного режима», PiP в обеих компоновках, синхронизация
  `aria-checked`/`disabled` в `nav.js`, геометрия `hideZoneRect` и
  CSS-контракт бокового подменю (desktop flyout / ≤1080 inline) и
  eye-off-зоны; с 3.20.12 — переключатели панели/фона/perf/PiP и
  `aria-pressed` не закрывают меню/подменю, Enter/Space, обычный пункт и
  радиопункт закрывают, мобильный drawer (12).
- `tests/pult-group-drag.test.js` — перетаскивание групп «Пульта»: слот по
  серединам строк, цели до/после и своё место, `moveGroup`, линия-индикатор
  (3.20.14: видна и на своём месте) без
  перестановки до drop, перерисовка `groups` во время жеста, `is-active`
  после drop, отмена (смещение/Esc/`pointercancel`), гашение клика (включая
  ✎), клавиатура и `#reorder-live`, автопрокрутка только в жесте, CSS-гейт
  «только console»; 3.20.8 — исходная строка видима до удержания и скрыта
  после, копия независима, слоты/линия/`scrollHeight` без неё, drop/отмена/
  перерисовка возвращают строку, две/одна группа; 3.20.9 — копия без ✎ и
  счётчика, имя/иконка на месте, геометрия 1:1 (29).
- `tests/layout-transition.test.js` — переход компоновки: out → swap → in,
  заморозка `HOLD_MS`, поверхности, очистка классов и `aria-busy`, частые
  клики, reduced-motion, `whenIdle` (12).
- `tests/newyear.test.js` — сезон 1 декабря – 15 января, `ui.newyear`
  persist/hydrate, профили компоновок и миграция плоского снимка, мастер и
  независимые выключатели, вкладка «Новогоднее», отсутствие DOM/таймеров вне
  сезона, снятие 16 января, CSS/perf/reduced-motion (33).
- `tests/auto-theme.test.js` — тема: цикл dark ↔ light, `matchMedia` на лету,
  persist, сброс мусора; волна View Transitions — переменные точки/радиуса,
  очередь быстрых нажатий, пауза новогодних анимаций (30).
- `tests/eq-preamp.test.js` — предусиление EQ (P0): кламп −12…0 дБ, GainNode
  перед полосами, сохранение в своих пресетах (11).
- `tests/audio-watchdog.test.js` — гейт живости (B6): спуриозные
  `waiting`/`stalled`/`error` при движущемся `currentTime` не глушат эфир;
  настоящая тишина и `error` проходят штатно; `timeupdate` возвращает
  `playing` (10).
- `tests/timemachine-clip.test.js` — режим «✂ Фрагмент» (F3): ручки, клики,
  границы от живого края, экспорт диапазона, вытесненное начало; BUG[8:
  класс `.is-buffer-live` ставится при звучании буфера и снимается после
  returnLive/выключения (15).
- `tests/t3-worklet.test.js` — захват PCM через AudioWorklet с fallback на
  ScriptProcessor: Blob-URL, transfer, тайм-аут `addModule`, revoke (16).
- `tests/canvas-quality.test.js` — профиль качества canvas: DPR 2/1.5/1.25,
  масштаб 1/0.6/0.5, согласованность `MR.bg` и `MR.mini` (9).
- `tests/perf-drag.test.js` — перетаскивание избранного в минималистичном
  режиме: `moveFavorite`, порядок видимого списка, отказ вне режима (14).
- `tests/tab-conflict.test.js` — конфликт двух вкладок (T2): ревизии `rev`,
  тихий merge настроек, выбор «reload/keep/export» — одна запись (9).
- `tests/pip.test.js` — плавающий мини-плеер (U4): скрытие пункта без API,
  пульт того же `MR.audio`, события стора, чистка слушателей (13).
- `tests/pult.test.js` — «Пульт» (U3): `ui.layout`/`ui.pult`, дефолт `console`
  и старые снимки, `setPultPrefs`, контракт разметки/CSS, маршрутизация палитры,
  разделов, настроек и поиска, слои B03, индикатор проверки №1, интеграция
  с общими модулями, «Общие настройки…» — плавающая панель, ширины плавающих
  панелей (+30%, 3.18.10), один встроенный редактор группы (3.18.13),
  высота панели статистики (3.18.14), сезонная вкладка «Новогоднее» и
  чекбоксы «Пульта» (3.19.4/3.19.15); 3.20.12 — галочки панелей меню «Вид»
  не закрывают меню, состояние и фокус сохраняются; «Записи» — страница
  `scope recordings` с «Назад» и возвратом узла через `domHost` (131).
- `tests/ui-fixes.test.js` — UX-контракт B1–B5, B8: fixed-полоса прогресса,
  стабильный счётчик, фон активного периода, версия в подвале
  (`#footer-version`), отступ футера при `body.is-checking`, слот бейджа,
  sticky-footer, CSS-метрика `console.css < 3950` строк; 3.20.22 — ширины
  «Горячих клавиш» в «Пульте» (`min(92vw, 644px)`, 560 → 644) и
  «Статистики» в «Карточках» (`min(94vw, 828px)`, 720 → 828) под скоупом
  `data-layout`, с vw-клампом (47).
- `tests/now-playing.test.js` — «что сейчас в эфире» (F1): SomaFM-адаптер,
  сброс при смене станции, token против поздних ответов, отмотка (13).
- `tests/media-session.test.js` — метаданные (включая трек F1), `playbackState`,
  системные
  кнопки, отключение без API, `dispose` (8).
- `tests/shortcuts.test.js` — карта клавиш по `code`, поля ввода/модалки,
  громкость с повтором, `/`, справка, Ё/` (Backquote, №28); 3.23.2 —
  `isExitLayoutKey` и capture-выход Ctrl/⌘+Shift+L (13).
- `tests/hotkeys-store.test.js`, `hotkeys-shortcuts.test.js`,
  `hotkeys-palette.test.js` — радиокнопки станций 1–9 (F15) (12/7/7;
  в hotkeys-palette добавлен №28: Ё/` открывает палитру).
- `tests/recent.test.js` — порядок/лимит/события истории, фильтр «Недавние»,
  perfMode, persist/импорт, последняя станция (9).
- `tests/audio.test.js` — автоповтор, сторож, затухание, случайная станция,
  арбитраж A1, порядок панели A4 (22).
- `tests/playback-search-preview.test.js` — превью поиска переживает
  догрузку каталога (A3) (5).
- `tests/playback-recorder-voice.test.js` — границы записи (A10) и поздние
  ответы голоса (A11) (8).
- `tests/sleep-timer.test.js` — таймер сна, затухание, отмена (8).
- `tests/playlist.test.js` — разбор M3U/M3U8/PLS/XSPF, HLS-манифесты (A6),
  round-trip XSPF (19).
- `tests/repair-replace.test.js` — замена потока при заполненной станции
  (F11) (8).
- `tests/undo.test.js` — снимки и возврат удалённых станций/групп (4).
- `tests/eq-presets.test.js` — свои пресеты EQ (4).
- `tests/backup.test.js` — резервная копия, гейт записи на диск, D1 (12).
- `tests/import-preview.test.js` — предпросмотр импорта, связи дубликата (9).
- `tests/quality.test.js` — лимит/ручной выбор качества (F2) (15).
- `tests/storage.test.js` — квота/память, ok/persisted (6).
- `tests/network.test.js` — гонка check/online, perf-гейт (3).
- `tests/palette.test.js` — командная палитра, фильтр, клавиши, хоткей Ё/` №28 (10).
- `tests/ui-space-modal.test.js` — Space плеера (T7) и фокус модалок (T8) (15).
- `tests/ui-drawer-css.test.js` — safe-area/100dvh drawer (8).
- `tests/ui-drawer-inert.test.js` — inert/focus-trap drawer (6).
- `tests/boot-t6.test.js` — bfcache: один boot, живой uptime (T6) (11).
- `tests/focus-preserve.test.js` — фокус в списках при перерисовке (T1) и
  стабильность строк под нажатием (B02) (17).
- `tests/rec-beforeunload.test.js` — защита записи при уходе (D10) (6).
- `tests/timemachine.test.js` — буфер, экспорт WAV, фаза децимации (T5) (19).
- `tests/recorder.test.js` — двойной stop, D9, isBusy (D10), B20, №17 (12).
- `tests/station-form.test.js` — кнопка «Проверить», статус, отмена (7).
- `tests/recordings-idb.test.js` — схема v2, миграция, квота (7).
- `tests/probe.test.js` — перебор источников, изоляция отмены, dispose (11).
- `tests/layouts.test.js` — контракт `MR.layouts`: реестр, `capabilities`
  (11 ключей), `route`, порядок `deactivate → activate`, поздняя регистрация,
  `has`/`unregister` (активный/неактивный/повтор/до `init`/после `_reset`),
  статическая проверка карты `AI_PROMPT.md` §3 (21).
- `tests/custom-layout-manifest.test.js` — манифест и промпт своих
   компоновок (36): parse/validate/normalize/toAdapter, границы id/размера,
  скоуп CSS, 11 capabilities, `requires`; промпт — маршрут чтения
  репозитория, оба эталона и общий контракт адаптера, планка качества и
  обязательства `panelHost`/`streamWave`/`timeMachine`, API-справочник,
  строки `styles`/`code`, запреты §2, детерминированность, 320–700 строк,
  JSON-пример проходит `parse`; 3.23.7 — пожелания в промпте (раздел после
  §1, маркеры, trim/CRLF, лимит 4000); `custom-layout-loader.test.js` —
  загрузчик (23), `custom-layouts-ui.test.js` — панель (35, включая поле
  пожеланий; 3.23.9 — светлая пара ghost-кнопки «Удалить»).
- `tests/layout-baseline.test.js` — поведенческая базовая линия: дефолт
  `console`, сохранение `cards` после reload, `data-layout`, категории ↔
  вкладки, владелец видимых строк (18).
- `tests/layout-freeze.test.js` — замораживание модулей неактивной компоновки
  (`setActive`), отсутствие лишних подписок (7).
- `tests/layout-routing.test.js` — `route` видит только активный адаптер,
  fallback на `false` (7); `layout-switch.test.js` — переключение и звук (6);
  `layout-switch-safety.test.js` — откат/отмена при ошибке `activate`, 3.23.2
  — confirm для своей компоновки в `#setting-layout` (9).
- `tests/nav-model.test.js` — `state.nav`, проекции `deriveFilters`/`deriveView`,
  приоритеты `setFilters`, память `ui.nav` (49).
- `tests/lifecycle.test.js` — scope: `on`/`store`/таймеры/`raf`, идемпотентный
  `dispose`, no-op после dispose (10).
- `tests/panel-host.test.js` — `MR.domHost`: якорь, один слот, восстановление
  атрибутов/фокуса, идемпотентность (15); `pult-panels.test.js` — контентный
  слой «Пульта» и страница записей (27); `pult-render-zones.test.js` — зоны
  рендера (7).
- `tests/health-observability.test.js` — владелец видимых строк, приём
  `setObservableStations(map, ownerId)` только от текущего владельца (8).
- `tests/css-isolation.test.js` — изоляция CSS компоновок: селекторы
  `html[data-layout]`, отсутствие утечек (8); `mock-layout.test.js` — контракт
  нового адаптера на заглушке (6); `audio-continuity.test.js` — звук не
  прерывается при переключении (5).

Браузер (Chrome DevTools Protocol):

- `tests/browser-smoke.js` — основной дымовой тест (147 проверок, в составе
  `run-all.js`, см. выше): загрузка и открытие «Пульта» по умолчанию, меню,
  группы, фильтр, станции и вид «плитка», эквалайзер (включая свои пресеты),
  фон, шесть фоновых режимов (включая voice), режим визуализации, настройки
  (автопроверка, буфер), импорт (слияние и drag-and-drop), светлая тема,
  голосовой матчер, таймер, панель статистики, поиск станций и добавление,
  ссылки `#share=`, вкладка «Записи» (включая переименование), подвал,
  непрерывная тайм-машина, мобильный drawer, «Пульт» (сортировка, поиск,
  звёзды, меню строки, настройки и вкладка «Фон», SVG-палитра, `/`,
  возврат в «Карточки»), `console.error`/исключения и скриншоты.
- `tests/background-smoke.js` — фоны через CDP: каталог, галерея, выбор и
  акценты, светлая тема, минималистичный режим, свой фон по URL, `#share=` и
  `#bg=`, reload, удаление, 390px (см. AI_PROMPT §14).
- `tests/drag-visual.js` — CDP-приёмка перетаскивания: привязка к точке
  захвата, компактность карточки/папки, лаг и возврат, подсветка группы,
  drop с переносом membership, порядок групп, чистый DOM, скриншоты 1440/390
  и светлой темы (36 проверок, ожидается `ok: true`).
- `tests/shortcuts-smoke.js` — клавиши `N/P/S/M/F/R`, громкость, `?`/`F1`/`/`,
  окно подсказки, кнопка ★ в плеере, поля ввода/модалки, 390px (`ok: true`).
- `tests/recent-smoke.js` — «Недавние»: фильтр, порядок, счётчик, группа,
  очистка, perfMode, reload с последней станцией, localStorage, 390px
  (`ok: true`).
- `tests/playlist-smoke.js` — drop M3U/PLS, дубли, пустой плейлист, JSON-импорт
  не сломан, кнопки и M3U-экспорт (`ok: true`).
- `tests/undo-smoke.js` — удаление станции/группы через подтверждение → тост
  «Вернуть» → восстановление id, группы, ★ (`ok: true`).
- `tests/palette-smoke.js` — командная палитра `Ё`/`` ` `` (Backquote, №28):
  фокус, фильтр, Enter/Esc, меню, поля ввода, perfMode, 390px, светлая
  тема (`ok: true`).
- `tests/rec-search-smoke.js` — поиск по архиву записей (F12): фильтрация
  без чтения blob-ов, звучащая запись не прерывается, 390px/светлая тема.

## Ограничения

- Один `AudioContext` и один `MediaElementAudioSourceNode` на страницу; при
  включении режима совместимости элемент пересоздаётся, потому что отменить
  `createMediaElementSource` нельзя.
- Один постоянный rAF-цикл на приложение; временный цикл перетаскивания —
  единственное исключение и живёт только во время жеста. Одноразовые rAF-кадры
  (фокус, класс, отложенный рендер) — не циклы.
- CORS-политика не позволяет ни обойти ограничение, ни точно определить
  причину ошибки media (код 4); используется эвристика с режимом совместимости.
- VPN не определяется из браузера: «Сеть: ограничена» — только эвристика.
- Запись и тайм-машина работают только при доступном Web Audio (не в compat)
  и не загружаются на сервер.
- `MediaRecorder` и Web Speech API зависят от браузера; при их отсутствии
  интерфейс показывает предупреждение, а не падает.
- Media Session API — необязательный слой: в браузере без `navigator.mediaSession`
  сервис молча выключен; обложка-эмодзи может не сгенерироваться (canvas/шрифт),
  тогда уведомление остаётся без artwork; позиция живого потока не передаётся
  (`setPositionState` не используется).
- В минималистичном режиме недоступны проверки, буфер, запись, поиск,
  визуализация и скрытые фильтры; статистика замораживается, а не теряется —
  это осознанный контракт, а не баг.
- История «Недавних» ограничена 20 станциями и не является полной статистикой
  прослушивания; после загрузки последняя станция показывается в `idle`, но
  звук не запускается без жеста пользователя. `recentOnly` — фильтр, а не
  отдельная вкладка; drag-перестановка в нём отключена.
- Плейлисты: только M3U/M3U8/PLS/XSPF и только `http(s)`-потоки, текст до
  2 МБ, не больше `config.limits.stations` (200); HLS-манифесты отклоняются
  по тегам (A6); экспорт M3U пишет одну запись на станцию (лучший поток),
  XSPF хранит все источники с битрейтами в `mr`-расширении; операция `merge`
  не смешивает свои EQ-пресеты.
- Отмена удаления живёт только в тосте 9 с и не переживает перезагрузку;
  конфликты id/имени/URL не перезаписываются, удалённая группа возвращает
  только те станции, что ещё не попали в другие группы. Очистка записей и
  сброс настроек по-прежнему идут через подтверждение, без «Вернуть».
- Таймер сна: 5/10/15/30/60/90/120 минут, затухание 12 с; не сохраняется между
  перезагрузками; `state.volume` во время затухания не меняется.
- Статистика, тема, режимы, прозрачность панелей, вид станций, недавние и свои
  EQ-пресеты хранятся локально; статистика выгружается и восстанавливается
  только своим JSON/CSV (S4), в JSON-настройки не входит. Записи эфира лежат
  в IndexedDB (или в памяти) и тоже не входят в экспорт настроек.
- Свои пресеты EQ: до 20 штук, имя до 24 символов, имена встроенных заняты;
  при `mergeImport` настройки звука (включая пресеты) остаются текущими.
- Для тайм-машины память ограничена ~11 МБ на три минуты; окно не стоит
  увеличивать без необходимости. Плавное затухание и сторож зависания не
  создают второй `AudioContext`/rAF и не меняют сохранённую громкость.
- Гейт живости (B6) добавляет до 3 с к реакции на настоящий зависший поток
  (3 с окно + 15 с сторож) — это осознанная цена за отсутствие ложного
  глушения живых станций; не убирай сверку позиции ради «быстрого отклика».
- «Что сейчас в эфире» (F1) зависит от каталога SomaFM: для станций вне его
  строки трека нет — это штатный отказ, а не баг; опрос останавливается в
  отмотке, паузе и при стопе.
- Плавающий мини-плеер (U4) требует Document Picture-in-Picture API (Chrome/
  Edge); без него пункт меню скрыт, а не задизейблен — обычный запуск
  `file://` от поддержки плавающих окон не зависит.
- Защита двух вкладок (T2) покрывает только записи через debounce-`save()`;
  `saveNow()` (импорт, сброс, backup) конфликт ревизий не проверяет — это
  осознанные записи. Снимки без `rev` (до T2) получают случайный старт.
