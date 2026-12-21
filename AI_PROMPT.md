# AI_PROMPT — рабочий контекст для нейросетей

> **Читай этот файл первым.** Он заменяет чтение всего проекта.
> Здесь: карта ответственности, публичные API, состояние, события, команды,
> DOM/CSS-контракт, подводные камни и маршруты «задача → файлы».
> Открывай код только по маршруту из §11 и только нужные файлы.
>
> Версия проекта: **3.9.7** · обновлено: 2026-12-20 («Пульт» — основная компоновка)
> Если этот файл расходится с кодом — прав код; обнови файл.

> **Схема версионирования (обязательна для каждого коммита):**
> - первая цифра (мажор) — меняется **исключительно по явному запросу
>   владельца** проекта, агент самостоятельно её не трогает;
> - вторая цифра (релиз) — **+1 на каждый коммит, НЕ являющийся
>   исправлением** (`feat`), третья обнуляется: 3.4.1 → 3.5.0;
> - третья цифра — **исправления багов и т.п.** (`fix`): +1 к третьей
>   цифре: 3.5.0 → 3.5.1;
> - при изменении старшего порядка младшие цифры зануляются;
> - версия меняется В САМОМ КОММИТЕ правкой файлов: `js/config/app.js`
>   (`version: "X.Y.Z"`), `index.html` (`#footer-version` v…"X.Y.Z" и
>   `#settings-version`), `AI_PROMPT.md` (шапка), `README.md`,
>   `ARCHITECTURE.md` — все 6 мест синхронно;
> - версия также указывается последней строкой сообщения коммита (`vX.Y.Z`);
> - тип коммита (`feat`/`fix`) определяет инкремент: `fix(cards): …` —
>   патч, `feat(pult): …` — минор (релиз).


---

## 0. Как работать (экономия контекста)

1. Прочитай этот файл целиком. Он — основной контекст.
2. Найди задачу в маршрутной таблице §11.
3. Открой **только** перечисленные там файлы. Для точечной правки используй
   `grep` по имени функции, а не чтение файла целиком.
4. Не открывай CSS, если задача не визуальная. Не открывай `js/services/`,
   если задача про UI. Не открывай `index.html`, если тебе хватает DOM-контракта §7.
5. API, DOM-id и CSS-классы ниже — авторитетные контракты. Доверяй им.
6. Перед правкой напиши план из 3–6 шагов и перечисли файлы.
7. После правки выполни проверки §14. Меняй этот файл, только если изменилась
   архитектура (новый модуль/команда/событие/поле состояния).
8. Не читай `ARCHITECTURE.md`, если нужен только маршрут: он для глубокого
   разбора потоков данных. `README.md` — для пользователя, не для агента.

**Бюджет:** небольшая правка = 1–3 файла. Средняя = 3–5. Если хочется открыть
больше — сначала проверь, не покрывает ли задачу playbook §12.

**Полезные поисковые запросы (вместо чтения файлов):**

```bash
grep -n "function validateStationInput" js/core/state.js
grep -n "MR.commands.register" js/ui/*.js
grep -n "data-command=" index.html
grep -rn "MR.store.on(" js/ui js/visualizer
grep -n "function renderProgress" js/ui/header.js
grep -n "case\|drawSpectrum\|drawAurora\|drawOrbit" js/visualizer/background.js
grep -rn "perfMode" js/                          # где учтён производительный режим
grep -n "function getOrderedStations\|function isStationWorking" js/core/state.js
```

---

## 1. Что это за проект

MultiRadio — одностраничное интернет-радио **без сборки и зависимостей**.
Открывается двойным кликом по `index.html` (`file://`), также работает с любого
статического сервера.

- 8 станций; у каждой до 6 источников, и **у каждой ссылки свой битрейт**.
  При запуске выбирается доступный источник с максимальным битрейтом, затем
  остальные по убыванию.
- Плеер: play/pause, стоп, next/prev, громкость, mute.
  Громкость меняется и колесом мыши при наведении на блок громкости.
  Кнопка ★ в карточке «сейчас играет» (`#player-favorite-btn`) добавляет или
  убирает текущую станцию из избранного (то же делает клавиша `F`).
- Случайная станция: пункт «Радио → 🎲 Случайная станция» (`playback:random`)
  включает случайную станцию из видимого списка (избранное в производительном
  режиме, фильтр группы/поиска), не повторяя текущую, если есть выбор.
- 10-полосный эквалайзер (Web Audio `BiquadFilterNode`) с предусилением
  (P0: ползунок −12…0 дБ перед полосами, отдельный GainNode в графе,
  защита от клиппинга усиленных полос; в снимке `eq.preamp` и в своих
  пресетах, встроенные пресеты предусиление не меняют), 7 встроенных пресетов
  и свои пресеты; двойной клик по полосе сбрасывает её в 0 дБ (тост, если
  значение было не нулевым): «Сохранить пресет» запоминает текущие полосы и
  предусиление под именем,
  одноимённый свой пресет обновляется, занятые имена встроенных отклоняются,
  свой пресет удаляется крестиком. Свои пресеты хранятся в снимке
  (`state.eqCustomPresets`) и переживают reload/экспорт.
- Группы станций и избранное, поиск и фильтры. Фильтр «Только рабочие»
  показывает лишь станции, у которых есть живой источник, и обновляется
  прямо во время проверки. Счётчик `#stations-count` занимает фиксированную
  ячейку тулбара (B2: `min-width` + выравнивание вправо), смена текста
  «N станций» ↔ «N из M станций» не двигает кнопки и чипы тулбара.
- Перетаскивание станций и групп: удержание мыши/пальца «поднимает» плашку,
  карточка цепляется за точку захвата (за что потянул — за то и держишь) и
  неотрывно следует за указателем; на скорости она объёмно доворачивается по
  X/Y и разворачивает стороны вокруг Z, а после остановки пружина возвращает
  наклон в нейтраль.
  Порядок сохраняется: избранное (в т.ч. перетаскиванием в производительном
  режиме), станции внутри группы, порядок групп.
  Цель перестановки — слот исходной раскладки под указателем; щель показывает
  этот слот и не перескакивает от собственного перемещения (базовая геометрия
  слотов фиксирована, у границы запас 10 px). После отпускания порядок
  обновляется без кадра отката.
  Станцию можно бросить на карточку группы — она перейдёт в неё, а из
  прежней группы уйдёт.
- Корректировка станции: в форме редактирования кнопка «Найти потоки» ищет
  ту же станцию по всем каталогам и по согласию добавляет найденные потоки
  в список источников; при заполненной станции (6 источников) окно предлагает
  заменить конкретную строку: сломанный источник предвыбран по health,
  найденный поток показывается с битрейтом, отмена сохраняет прежний URL,
  а «Сохранить» меняет ровно один источник без перестановки остальных.
- Проверка станций со степенями (B22): периодический планировщик с
  настраиваемым интервалом (`ui.autocheckIntervalSec`, 10–600 с, дефолт 30)
  и режимом `ui.autocheckMode` — «Относительная» (visible, дефолт: только
  видимые строки), «Абсолютная» (all: все станции) или «Отключено» (off);
  сегменты и поле интервала — в «Настройки → Проверка станций»
  (`#setting-autocheck-mode`, `#setting-autocheck-interval`);
  непроверенные видимые станции проверяются сразу, без таймера.
- Проверка станций без таймера: автоматически проверяются только станции,
  которые ещё не проверялись (и новые/изменённые — сразу), прогресс —
  fixed-полоса внизу экрана (не двигает интерфейс, B1).
- Автоповтор после возвращения сети: если все источники станции не загрузились
  (`playback.status === "error"`), событие `online` через 0.4 с пробует включить
  ту же станцию заново и сообщает об этом; пауза, стоп и удаление станции
  отменяют отложенный повтор.
- Автоповтор при ошибке потока (`audio.reconnectDelaysMs = [3000, 8000, 15000]`):
  после ошибки всех источников (`status="error"`, `intendedPlaying` остаётся
  true) планируется повтор с нарастающей задержкой, пока попытки не кончатся
  или браузер не офлайн (тогда повтор по `online`, как выше). Успешный
  `onPlaying`, ручной `playStation`, `pause`, `stop`, `dispose` сбрасывают
  серию; `fromReconnect: true` в `playStation` не сбрасывает счётчик попыток.
  Отложенный таймер сверяет `currentToken` и статус `error` той же станции.
- Сторож зависшего потока с гейтом живости (B6): сигналы `waiting`/`stalled`/
  `error` при звучащем эфире сначала проверяются по продвижению позиции
  элемента (окно 3 с): `currentTime` идёт — звук жив, ложный сигнал
  подавляется (поток не трогаем); позиция стоит — через 15 с переход к
  следующему источнику, вернувшийся звук отменяет переключение.
- Три уровня прозрачности панелей (плотные / полупрозрачные / стекло),
  компактное меню «Вид» с плиткой режимов.
- Фоны (только URL, файлов в проекте нет): галерея готовых фонов и свои ссылки,
  выбор в настройках, передача ссылкой (`#share=` и прямая `#bg=`). Акцентные
  цвета интерфейса подстраиваются под выбранный фон; без фона остаётся прежняя
  живая визуализация.
- Визуализация: три режима полосы потока в плеере и полноэкранный Canvas
  (6 режимов), включаемый кнопкой «Визуализация» в шапке.
- **Две компоновки интерфейса (U3):** «Пульт» — основной вид и значение по
  умолчанию; «Карточки» — прежний интерфейс. Переключаются в
  «Настройки → Внешний вид → Компоновка» (`ui.layout`), а у «Пульта» есть
  собственное окно настроек (вкладки
  «Интерфейс / Панели / Таблица / Фон / Акцент»). «Пульт» — отдельное
  представление `#pult-root` с другой разметкой, меню, панелями, таблицей,
  плеером и настройками: сверху тонкая строка меню, слева библиотека
  (Все станции / Избранные / Недавние / группы), справа поиск и настоящая
  таблица с сортировкой по колонкам, снизу закреплённый плеер с встроенной
  полосой потока (canvas) и строка состояния (связь, статус, битрейт, число
  станций, часы). Старый DOM в это время скрыт; общими остаются стор, аудио,
  команды, сервисы и общие модалки/панели. Нет эмодзи-кнопок, перетаскивания
  строк и прежнего синего акцента: по умолчанию тёплый акцент, а режим
  «Из фона» берёт палитру обоев. Панели и колонки таблицы можно скрывать
  (меню «Вид → Панели» и настройки «Пульта»). Общая палитра, команды разделов и
  `/` учитывают активное представление: в «Пультах» они ведут в его категории,
  панели и поиск, а не в скрытые вкладки. Фоновая визуализация и полноэкранный
  режим в «Пультах» не работают; полоса потока остаётся в нижнем плеере. Звук
  при переключении не прерывается, старые снимки без компоновки открывают
  «Пульт»; явно выбранные «Карточки» сохраняются. Правка,
  ссылка, радиокнопка и перенос в группу — в меню строки `⋯`; на телефоне
  библиотека раскрывается поверх таблицы, фону ставится `inert`, `Esc`
  закрывает. UI «машины времени» и голосового поиска остаётся в «Карточках»
  (старый плеер/шапка); в «Пультах» его нет.
- Производительный режим: остаётся плеер и избранные станции, без
  визуализации, проверок, буфера, записи и статистики.
- Всё состояние — `localStorage`, экспорт/импорт JSON, миграция v1. Если
  localStorage недоступен или переполнен, часть данных живёт в памяти; их число
  видно в «Настройки → О приложении → Локальное хранилище», а при первом сбое
  выводится одноразовый info-тост (`MR.storage.takeMemoryNotice`).
- Две вкладки одного origin не затирают коллекции друг друга (T2): каждая
  запись помечается ревизией `rev`, отложенная запись сверяет её с диском.
  Правки только настроек (громкость/тема/вид) объединяются тихо — станция из
  другой вкладки не исчезает; расхождение данных показывает выбор
  «Перечитать / Скачать мою копию JSON». Циклов сохранений нет: после выбора
  пользователя — ровно одна запись.
- Резервная копия: перед заменой импортом, `resetAll` и возвратом стандартных
  станций текущие данные пишутся в слот `multiradio:backup:v1`
  (`createBackup`); если копия не записалась на диск (memory-fallback),
  операция отменяется до изменения данных — UI предлагает «Скачать текущий
  JSON». Кнопка «↩ Восстановить резервную копию»
  (`settings:restore-backup` → `restoreBackup`) возвращает их одной заменой
  без перезаписи самой копии (`skipBackup`). `merge`-импорт копию не меняет,
  а результат импорта честно различает «в памяти» и «на диске» (`persisted`).
- Предпросмотр импорта: `previewImport(data)` ничего не меняет и считает новые
  станции, совпадения по имени/потоку (включая совпадения внутри файла), битые
  записи, превышение лимита, новые/сливаемые группы и избранное/недавние/свои
  пресеты/фоны; модалка импорта показывает разбивку и предупреждает, что
  «Заменить» сохраняет резервную копию.
- Поиск станций по каталогам (Radio Browser, SomaFM, Radio Paradise, Radio France,
  Radio Record, HostingRadio) с добавлением найденного в свою коллекцию или в группу;
  кнопка ▶ в карточке результата слушает поток до добавления (один `Audio` на
  панель, повторный клик/перерисовка/закрытие останавливают), а кнопка
  «↻ Проверить видимые» в тулбаре перепроверяет health всех видимых карточек
  вручную — пробы с `refresh: true` мимо кеша проб (в производительном режиме
  кнопка скрыта; на время прогона она disabled с подписью «Проверка…» и
  спиннером).
- У кнопки LIVE — бейдж отставания от эфира (`−5 с`), пока слушается буфер.
- Фрагмент буфера эфира в WAV: кнопка «⤓ WAV» над визуализатором скачивает
  последние 30 с (или весь буфер, если он короче) через
  `MR.timemachine.exportClip(0, 30)` без второго `AudioContext` и без влияния
  на воспроизведение; недоступна в `perfMode`, compat и при пустом/выключенном
  буфере. Режим «✂ Фрагмент» (F3, кнопка `#timemachine-clip` рядом с «⤓ WAV»)
  поднимает слой выбора поверх ползунка: две ручки (начало/конец,
  `#timemachine-clip-start/end`) или два последовательных клика по шкале
  задают границы, выбранный диапазон подсвечен, подпись под LIVE —
  «Фрагмент: −1:20 … −0:45 (35 с)»; повторный «✂»/Esc отменяет, «⤓ WAV» качает
  выбранный кусок (`exportClip(clipEnd, clipStart − clipEnd)`), граница
  клампится в `availableSeconds` с минимумом 1 с, а вытесненное из буфера
  начало даёт warning-тост «доступно с −N с» без скачивания.
- Архив записей эфира в IndexedDB и вкладка «Записи» (прослушивание с перемоткой,
  кнопка скорости `0.75×/1×/1.25×/1.5×/2×`, скачивание, переименование, удаление).
  Метаданные и blob хранятся раздельно (база v2, `list()` не тянет аудио),
  в шапке вкладки видно «Занято: …» по `navigator.storage.estimate()`, при
  нехватке квоты старые записи удаляются автоматически.
- Проверка источника в форме станции: кнопка «Проверить» в `.source-row`
  проверяет только URL этой строки и показывает результат в `.source-row__probe`
  (`aria-live`), не меняя черновик; в `perfMode` скрыта.
- Передача станции/группы/фона ссылкой `#share=…`/`?share=…`/`#bg=…` и генерация
  ссылки из формы, а также кнопкой 🔗 в строке списка станций (`station:share`).
  Битая или неподдерживаемая ссылка показывает тост; `clearLocation()` убирает
  только `share`/`bg`/`bgname` из query и hash, сохраняя остальные параметры.
  Совпадение станции по имени (без учёта регистра) или любому общему URL не
  создаёт дубль: окно импорта предлагает «Добавить источники» — объединение
  списков источников (уникальные URL, лимит `config.audio.maxSources`, лишние
  отбрасываются) через `store.updateStation` с сохранением группы и ★.
  Кнопка «QR-код» в окне «Поделиться» рисует QR на `<canvas>` (`services/qr.js`,
  Model 2, byte mode, версии 1–40, уровень L, собственный Рид–Соломон по
  GF(256), multi-block interleave, без зависимостей); ссылка длиннее
  2953 байт (v40-L) даёт warning-тост
  «Слишком длинная ссылка для QR» вместо генерации.
- Панель статистики, настройка автопроверки станций, визуализация «Голос».
  Активная кнопка периода сводки «7/30/всё время» залита акцентом
  (B3: `var(--accent)` + `var(--accent-ink)` — читается в обеих темах).
- Статистика считает только реально звучавший эфир: ожидание потока
  (`buffering`, `isPlaying` остаётся истинным) секунды не наращивает,
  скрытая вкладка с продолжающимся эфиром — наращивает.
- Экспорт статистики из панели «Статистика» в JSON и CSV (полные
  `data.stations` по станциям, жанры и `totalSeconds`; статистика по-прежнему
  вне `exportData`; в `perfMode` экспорт заблокирован).
- Системные медиаклавиши (Media Session API): экран блокировки и уведомление ОС
  показывают станцию, а кнопки play/pause/stop/next/prev управляют плеером;
  если API недоступен, сервис молча выключается. Разовый сбой записи
  `metadata` не считается «показано»: `sync()` повторит попытку при следующем
  событии, пока станция не сменится.
- **Что сейчас в эфире** (F1): для играющей станции с известным каталогом треков
  (SomaFM, `api.somafm.com/songs/<channel>.json`, CORS без ключа) в плеере
  показывается компактная строка «Исполнитель — Трек» (`#station-track`), а ОС-
  метаданные получают трек исполнителя; при смене станции подпись сбрасывается,
  поздний ответ каталога игнорируется, в отмотке звучащий буфер не подменяется
  текущим треком эфира, пауза/стоп останавливают опрос. Нет данных/CORS —
  строка скрыта, показывается имя станции.
- **Недавние станции**: чип «🕘 Недавние» в панели списка показывает станции,
  которые недавно играли (последние 20, новые первыми), с поиском, фильтром
  группы и «Только рабочие»; кнопка «Очистить» видна только при открытом
  фильтре. История обновляется только при переходе в `playing`, хранится в
  снимке (`state.recent`) и переживает reload; в производительном режиме
  фильтр не действует (только избранное).
- **Последняя станция при запуске**: после загрузки плеер показывает станцию
  `recent[0]` в статусе `idle` (без автозапуска — звук стартует по ▶ или
  `Space`); если истории нет, плеер пуст, как раньше.
- Горячие клавиши по всему приложению (по физической клавише, раскладка не
  важна): `Space` — play/pause, `N`/`P` — следующая/предыдущая станция,
  `S` — стоп, `M` — mute, `R` — запись, `F` — избранное, `=`/`+` и `−` —
  громкость ±5%, `/` — перейти к поиску станций (фокус в поле), `?`/`F1` —
  окно подсказки «Горячие клавиши» (там же `V`, `Esc`, стрелки и
  `Home`/`End`, а также `Ctrl/⌘`+`↑`/`↓` — перестановка строки списка).
  **Радиокнопки 1–9** (F15): цифра включает назначенную станцию; назначение —
  кнопка ⌗ в строке списка (цифра закрепляется за станцией, повторное
  назначение перезаписывает слот, тост называет прежнее имя; Esc снимает
  номер), вызов — цифрой или пунктом `«N · Имя»` в командной палитре.
  Номер виден только у назначенных станций (цифра на кнопке ⌗ «⌗N»,
  отдельного бейджа/надписи нет — B18), назначения
  переживают reload и не зависят от порядка списка.
  В полях ввода, при открытом окне или меню клавиши не срабатывают.
  Перестановка клавиатурой зовёт `onDragStart`/`onDragEnd`, а новую позицию
  озвучивает живая область `#reorder-live` («имя: позиция N из M»).
- **Командная палитра** (`Ctrl/⌘+K`, «Данные → Командная палитра»,
  `ui:command-palette`): единый поиск по командам приложения и станциям из
  стора; подсказка фильтрует по всем словам запроса, стрелки/`Home`/`End`
  выбирают строку, `Enter`/клик выполняют, `Esc` закрывает. В производительном
  режиме из станций остаются только видимые (избранные). Открытие идёт через
  `MR.modal` (focus trap и возврат фокуса), поэтому в полях ввода и при уже
  открытом окне `Ctrl/⌘+K` не срабатывает.
- **Плавающий мини-плеер (Document PiP, U4)**: «Вид → Плавающий мини-плеер»
  и команда `ui:pip` (меню и палитра) открывают Document Picture-in-Picture
  окно 320×160 с пультом того же `MR.audio` — станция, жанр, ▶/пауза, ⏭
  следующая, громкость и mute. Второго потока нет: кнопки зовут те же
  публичные методы (`MR.audio.toggle/next`, `store.setVolume/toggleMute`),
  а PiP слушает события стора (`playback`/`volume`/`stations`) и обновляет
  подписи/иконку/слайдер в обе стороны. Тема фиксируется при открытии,
  стили — инлайн-строкой `<style>` в PiP-документе. Закрытие окна чистит
  слушатели, повторное открытие пересоздаёт его без двойных команд. Без API
  пункт скрыт, `toggle()` — no-op с info-тостом «Плавающее окно не
  поддерживается браузером»; обычный запуск `file://` от поддержки плавающих
  окон не зависит.
- Таймер сна: 5/10/15/30/60/90/120 минут; в шапке виден отсчёт, а перед
  остановкой звук плавно затихает 12 секунд («Затухание…»). Отмена во время
  затухания возвращает громкость, не останавливая радио; сохранённая
  громкость в state не меняется. Ручная остановка плеера (`playback` → `idle`)
  снимает отсчёт и затухание молча, а истечение таймера при уже не играющем
  радио не шлёт ложного тоста: в `connecting`/`error` отменяется
  незавершённый запуск (`MR.audio.cancelPendingStart()` — connect-фаза,
  retryTimer, reconnectTimer и online-retry), поэтому поздний ответ потока
  или возврат сети не включают звук — тишина до ручного ▶.
- Импорт станций из плейлистов M3U/M3U8/PLS: файл можно перетащить в окно
  или выбрать в «Настройках → Данные → Импорт». Плейлист добавляет новые
  `http(s)`-потоки к текущей коллекции (эмодзи 🎧, жанр «Плейлист», битрейт
  неизвестен), не заменяя настройки и не открывая окно режима импорта;
  известные URL пропускаются, одинаковые имена получают суффикс ` 2`, ` 3`.
- Экспорт плейлиста M3U: кнопка «🎵 Экспорт плейлиста M3U» в меню «Данные» и
  «🎵 Экспорт M3U» в настройках скачивает `multiradio-playlist-YYYY-MM-DD.m3u`;
  в файле по одной записи на станцию — лучший по битрейту источник
  (`store.getPlaybackSources(station)[0]`), при обратном импорте названия и
  URL сохраняются. Экспортируются только станции, видимые на активной панели
  (`store.getPanelStations()`): в «Избранных» — все избранные в порядке
  вставки (как `#favorites-list`), в «Все станции» — результат
  `store.getVisibleStations()` (поиск, группа, «Только рабочие», «Недавние»);
  в «Эквалайзере»/«Записях» — те же `getVisibleStations()`; в
  производительном режиме — избранные.
- Экспорт и импорт XSPF: кнопка «🎼 Экспорт XSPF» в «Настройках → Данные» и
  «Экспорт плейлиста XSPF» в меню «Данные» скачивает
  `multiradio-playlist-YYYY-MM-DD.xspf` (`toXspf`); в собственном
  `mr`-расширении сохраняются все источники с битрейтами, группа и ★. Состав
  станций тот же, что у M3U (`store.getPanelStations()`). Импорт
  XSPF (включая чужие файлы по title/location) восстанавливает их round-trip,
  не меняя контракт M3U/PLS.
- Отмена удаления: после удаления станции или группы тост предлагает «Вернуть»
  (9 с). Станция возвращается с тем же id, местом в списке, группой, ★,
  недавними и health; группа — на своё место, но не забирает станции, которые
  уже успели попасть в другие группы. Конфликты id/имени/URL не перезаписываются.
- Язык интерфейса — русский. Код и API — английские имена.

**Технологии:** HTML5, CSS3 (Grid/Flex, переменные), JavaScript ES2017+,
Web Audio API, Canvas 2D, localStorage. Никаких npm-пакетов, фреймворков,
транспиляции и ES-модулей.

---

## 2. Жёсткие ограничения (не нарушать)

1. **Никаких ES-модулей** (`import`/`export`) — на `file://` они блокируются.
   Каждый JS-файл — IIFE, пишущая в глобальный namespace:
   ```js
   (function (global) {
     "use strict";
     const MR = (global.MR = global.MR || {});
     // ...
   })(window);
   ```
2. **Порядок подключения скриптов важен** (см. §3). Новый файл добавляется
   в `index.html` в правильное место и в карту §3/§11.
3. **Никаких новых зависимостей и сборки.** Не предлагать React/Vite/npm.
4. **`MR.store.state` — только чтение.** Любое изменение — через действие стора.
5. **UI не мутирует state напрямую**, не пишет в `localStorage` напрямую
   (только `MR.storage`).
6. **Пользовательские строки — только `textContent`/`dom.el`.** Никакого
   `innerHTML` с именами станций/групп/URL (XSS).
7. **Никаких `alert`, `confirm`, `prompt`.** Только `MR.toast` и `MR.modal`.
8. **Один `requestAnimationFrame` на приложение** — в `visualizer/index.js`.
   Не запускать свои rAF-циклы в других модулях. Единственное исключение —
   `ui/reorder.js`: временный цикл живёт только во время жеста перетаскивания
   и отменяется на `pointerup`/`cancel`.
9. **Кнопки действий** — `<button type="button" data-command="...">`.
   Без `type="button"` кнопка внутри формы отправит форму.
10. **Русские подписи** в UI и комментарии; имена функций/полей — английские.

---

## 3. Карта проекта и порядок загрузки

```
index.html
css/  base.css · layout.css · components.css · palette.css · player.css
      visualizer.css · wallpaper.css · panels.css · nav-view.css · repair.css
      reorder.css · pult.css · performance.css
js/
  config/     app.js · stations.js · equalizer.js · search-providers.js
              backgrounds.js
  core/       utils.js · storage.js · state.js · dom.js
  services/   analyser.js · audio.js · media-session.js · network.js · health.js
              radio-search.js · playlist.js · stats.js · recordings.js
              recorder.js · now-playing.js · timemachine.js · share.js · qr.js
  ui/         toast.js · modal.js · commands.js · views.js · nav.js · header.js
              player.js · stations.js · groups.js · reorder.js · equalizer.js
              station-form.js · station-search.js · station-repair.js · settings.js
              info.js · stats.js · sleep-timer.js · voice-search.js · recorder.js
              recordings.js · timemachine.js · theme.js · panels.js · wallpaper.js
              performance.js · pip.js · command-palette.js · shortcuts.js
  ui/pult/    icons.js · library.js · table.js · player.js · settings.js · menus.js · group-edit.js · index.js
  visualizer/ mini.js · background.js · index.js
  main.js
tests/  store.test.js · autocheck.test.js · search.test.js · share.test.js
        recordings.test.js · rec-search-filter.test.js · background-catalog.test.js
        backgrounds.test.js · stats.test.js · media-session.test.js
        shortcuts.test.js · palette.test.js · recent.test.js · audio.test.js
        audio-watchdog.test.js · sleep-timer.test.js · playlist.test.js · undo.test.js
        timemachine.test.js · t3-worklet.test.js · eq-presets.test.js · storage.test.js
        network.test.js · probe.test.js · recorder.test.js · backup.test.js
        import-preview.test.js · recordings-idb.test.js · station-form.test.js
        ui-space-modal.test.js · auto-theme.test.js · ui-drawer-css.test.js
        boot-t6.test.js · stats-undo.test.js · stats-import.test.js · ui-drawer-inert.test.js
        focus-preserve.test.js · ui-fixes.test.js · timemachine-clip.test.js
        · ui-drawer-timer-align.test.js · search-utils.test.js
        canvas-quality.test.js · perf-drag.test.js · pip.test.js · pult.test.js
        run-all.js · browser-smoke.js · background-smoke.js · shortcuts-smoke.js
        drag-visual.js · recent-smoke.js · playlist-smoke.js · undo-smoke.js
        palette-smoke.js · rec-search-smoke.js
```

**Порядок `<script>` в `index.html` (не менять произвольно):**

```
utils → config/app → config/stations → config/equalizer → config/search-providers
→ config/backgrounds → storage → state → dom → analyser → audio → media-session
→ network → health → radio-search → playlist → stats → recordings → recorder
→ now-playing → timemachine → share → qr
→ toast → modal → commands → views → nav → header → player → stations → groups
→ reorder → equalizer → station-form → station-search → station-repair → settings
→ info → stats → sleep-timer → voice-search → recorder → recordings → timemachine
→ theme → panels → wallpaper → performance → pip → command-palette → shortcuts
→ visualizer/mini → visualizer/background → visualizer/index
→ pult/icons → pult/library → pult/table → pult/player → pult/settings → pult/menus → pult/group-edit → pult/index
→ main
```

**Порядок `<link>`:** `base → layout → components → palette → player → visualizer →
wallpaper → panels → nav-view → repair → reorder → pult → performance`. `palette.css`
идёт после `components.css` (перекрывает модалку палитры), `panels.css`
обязан идти после `components.css` (перекрывает `.card`), `nav-view.css` — после
`layout.css` (меню «Вид»), `wallpaper.css` — после `visualizer.css` (слой фона и
галерея), `pult.css` — перед `performance.css` (отдельное представление и его
общие модалки; производительный режим остаётся последним).

Зависимости направлены **вниз**: `ui/` и `visualizer/` знают о `core/` и
`services/`; `services/` знают о `core/`; `core/` не знает о UI/DOM
(исключение — `core/dom.js`, это обёртка DOM).

---

## 4. Ответственность файлов

| Файл | Отвечает за | Ключевые функции / экспорт |
|---|---|---|
| `js/config/app.js` | Версия, ключи хранилища, интервалы, лимиты (источники/битрейт, недавние, свои EQ-пресеты, станции/группы/фоны), 4 раздела, 6 режимов фона, окно тайм-машины, уровни прозрачности, компоновки, подписи статусов | `MR.config` (`views`, `visualizerModes`, `layouts`, `audio.maxSources`, `audio.livenessGraceMs`, `audio.livenessMinAdvanceSec`, `panelOpacities`, `autocheckKey`, `health.autocheckDebounceMs`, `limits.recent`, `limits.eqCustomPresets`, `limits.eqPresetNameLength`), `MR.config.playbackLabels`, `panelOpacityLabels`, `layoutLabels` |
| `js/config/stations.js` | 8 стартовых станций с источниками и битрейтами | `MR.defaults.stations` |
| `js/config/equalizer.js` | 10 полос EQ, пределы предусиления (P0: −12…0 дБ, шаг 0.5), 7 встроенных пресетов (без preamp); свои пресеты живут в `state.eqCustomPresets` | `MR.defaults.eqBands`, `eqPresets`, `eqPreamp` (`{min, max, step}`), `findPreset(gains)`, `normalizeEqPreamp(value)` |
| `js/config/search-providers.js` | Реестр 6 каталогов для поиска станций, страны/языки, резервный каталог | `MR.searchProviders` (`providers`, `countries`, `languages`, `fallbackStations`) |
| `js/config/backgrounds.js` | Каталог 14 готовых фонов: путь к файлу на Wikimedia Commons, собранные адреса превью (`url` 3840, `thumb` 960, `tile` 500, `srcset` 960/1280/1920/3840), имя, палитра акцентов, credit | `MR.backgroundPresets` |
| `js/core/utils.js` | Чистые функции | `el`, `clamp`, `slugify`, `isHttpUrl`, `parseUrlList`, `normalizeBitrate`, `formatBitrate`, `pluralRu`, `formatDuration`, `formatRelative`, `formatBytes`, `debounce`, `prefersReducedMotion`, `uid`, `normalizeSearchText`, `parseSearchQuery`, `matchSearchQuery` |
| `js/core/storage.js` | Безопасный localStorage + memory fallback (чтение сначала из памяти — при переполнении квоты новое значение сразу видно; удаление чистит оба слоя); `peek` читает без удаления битой записи (сверка ревизий вкладок, T2) | `get`, `set`, `remove`, `peek`, `size`, `status() → {supported, persistent, memoryKeys, lastError}`, `takeMemoryNotice() → string|null`, `isAvailable` |
| `js/core/state.js` | Единое состояние, действия, события, порядок списков, нормализация, persist, импорт/экспорт; ревизии снимка `rev` и разрешение конфликтов двух вкладок (T2): `storage`-событие обновляет knownRev, debounce-`save()` сверяет rev диска, merge настроек тихий, расхождение данных — выбор пользователя (одна запись, без циклов) | `MR.store` (§5) |
| `js/core/dom.js` | DOM-хелперы | `$`, `$$`, `el`, `on`, `delegate`, `setText`, `setHidden`, `toggleClass`, `focusFirst`, `ready` |
| `js/services/analyser.js` | Один `AnalyserNode` на всё приложение | `attach(node)`, `detach()`, `read(now)`, `size`, `isAttached` |
| `js/services/audio.js` | `<audio>` + Web Audio, перебор источников по битрейту, compat-режим, громкость, EQ, шина буфера, плавное затухание; PCM-tap для «машины времени» (T3): при доступном `ctx.audioWorklet` модуль `mr-pcm-tap` грузится Blob-URL (`addModule` с тайм-аутом 3 с, `URL.revokeObjectURL` в `teardownGraph`/отказе), данные идут через `port.onmessage` узла (`Float32Array`-копия, transfer `[data.buffer]`); отказ `addModule` (SecurityError на `file://`), тайм-аут или отсутствие `audioWorklet` — возврат к прежнему пути: `ScriptProcessorNode` (4096×1×1, `onaudioprocess`) дословно; арбитраж слышимых источников (A1): `beginAudibleSession(owner)`/`endAudibleSession(owner)` — один слышимый источник (эфир/превью/запись), последний выбор выигрывает, `playStation`/`stop` вытесняют владельца (`supersedeAudibleOwner`), эфир не возобновляется сам после `endAudibleSession`; гейт живости (B6): `waiting`/`stalled`/`error` при звучавшем эфире откладываются на `livenessGraceMs` (3 с) и сверяются с продвижением `audioEl.currentTime` — движущаяся позиция подавляет ложный сигнал, стоячая даёт штатную обработку (см. §8) | `init`, `dispose`, `playStation`, `toggle`, `pause`, `stop`, `cancelPendingStart`, `next`, `prev`, `random`, `beginAudibleSession`, `endAudibleSession`, `isCompat`, `isGraphReady`, `getSourceLabel`, `getBufferBus`, `setBufferSilent`, `fadeOut(ms, done)`, `cancelFade`, `isFading`, `getFadeFactor`, `createPCMTap(onSamples) → {disconnect} \| null` |
| `js/services/network.js` | online/offline, `navigator.connection`, контрольные запросы (в производительном режиме не выполняются; одноразовый `rerun` при событии во время прогона, `generation` отсекает устаревший прогон, `dispose` снимает слушатели и не оставляет `checking`) | `init`, `check`, `dispose` |
| `js/services/media-session.js` | Системные медиаклавиши и метаданные (Media Session API): станция, `playbackState`, обработчики play/pause/stop/prev/next; PNG-обложка с эмодзи; F1: при известном треке текущей станции (`MR.nowPlaying.get()`) ОС получает `title` = трек и `artist` = исполнитель, иначе имя станции; событие `nowplaying` тоже обновляет метаданные | `init`, `dispose`, `sync`, `isSupported` |
| `js/services/health.js` | Проверка источников через `Audio(preload=metadata)`, пул, прогресс; автопроверка — единый планировщик H1 с двумя очередями задач (первичная всех непроверенных + повторная видимых по `recheckIntervalMs`), одна фоновая проба за раз с паузой, строгий приоритет первичных с гарантированной долей повторных — одна повторная на `recheckFairShare` (4) первичных (№9), паузы при hidden/офлайне/connecting/buffering, A5-сверка подписи перед записью; `runGeneration` глушит устаревший прогон после `dispose` | `init`, `run({manual, stationIds})`, `runUnverified(reason)`, `dispose`, `isRunning`, `setObservableStations(ids)`, `noteStationVisible(id)`, `noteStationHidden(id)`, `schedulerStats()` |
| `js/services/radio-search.js` | Асинхронные адаптеры каталогов, нормализация, дедупликация, проверка источников; `probeStation` перебирает все источники, `probeSource` проверяет один URL, общая проба URL не зависит от сигнала одного вызывающего, `dispose` разрешает очередь | `init`, `dispose`, `search(filters)`, `getFallbackMatches(filters)`, `probeStation(record, {signal, refresh})`, `probeSource(url, {signal, refresh})`, `probe` |
| `js/services/playlist.js` | Разбор и экспорт M3U/M3U8/PLS/XSPF; манифесты HLS распознаются по тегам `#EXT-X-…` (не по расширению) и отклоняются с понятной ошибкой; XSPF хранит источники, битрейты, группу и ★ в `mr`-расширении; добавление через `store.addStation`; только `http(s)`, лимит `config.limits.stations`, уникальные имена | `parse(text, filename) → {ok, format, entries:[{name,url,...}], skipped} \| {ok:false, error}` (XSPF-запись несёт `sources`, `group`, `favorite`), `importEntries(entries) → {added, skipped, failed}`, `importText(text, filename)`, `toM3u(stations) → string`, `toXspf(stations) → string`, `fallbackName(url)` |
| `js/services/stats.js` | Статистика прослушивания (секунды по станциям/жанрам) — только при `status === "playing"`; `buffering` время не наращивает; `reset()` продолжает отсчёт при игре, удалённые станции чистятся по событию `stations` (срез счётчика удалённой станции живёт в `stashes` до возврата: `restoreDeleted`/`canRestoreDeleted`/`forgetDeleted`, сброс стирает срезы — D8); дневные итоги `days` (локальная дата YYYY-MM-DD → секунды, деление отрезка через полночь), экспорт `days` в JSON, `toDailyCsv()` («дата,секунды»), `importFromData(data)` — замена без сложения с предпросмотром `describeImportData` (старый экспорт без `days` принимается, неверная дата/неизвестная станция не роняют, perfMode-гейт); сводка за период (S3): `getPeriodSummary(period, now?)` — окна 7/30/всё время из `days` (секунды, активные дни, среднее, сравнение с прошлым окном только при полной базе, неполный охват), `getPeriodStationRating(period, now?)` — топ станций периода по `lastAt` (живая с объектом, удалённая `station:null`); подписки снимаются в `dispose()`; экспорт вне `store.exportData` | `init`, `getSummary`, `toJson(now?)`/`exportJson(now?) → string`, `toCsv()`/`exportCsv() → string`, `toDailyCsv()`, `getPeriodSummary(period, now?)`, `getPeriodStationRating(period, now?)`, `describeImportData(data)`, `importFromData(data)`, `restoreDeleted(id)`, `canRestoreDeleted(id)`, `forgetDeleted(id)`, `reset`, `saveNow`, `dispose` |
| `js/services/recordings.js` | Архив записей в IndexedDB (база v2: `recordings` — метаданные, `blobs` — фрагменты; миграция v1→v2, `list()` без blob) с fallback в память; при `QuotaExceededError` автоудаления нет (D3): `save` паркует фрагмент в память `{ok:true, persistent:false, quota:true}` и поднимает `record:quota` — UI предлагает выбор, `saveWithRemovals(entry, ids)` удаляет только выбранное и повторяет; резервный слой `pending` читается `list()`/`get()` первым, `isTemporary(id)` для бейджа «до перезагрузки»; пользовательское имя `title` (пусто = имя станции) | `supported`, `isPersistent`, `save`, `saveWithRemovals(entry, ids)`, `isTemporary(id)`, `list`, `get`, `rename(id, title)`, `remove`, `clear`, `getUsage() → {supported, usedBytes, quotaBytes}`, `fileName` |
| `js/services/recorder.js` | Запись эфира через MediaRecorder → архив записей; повторный `stop()` при уже неактивном рекордере безопасен и не сбрасывает чанки; `dispose()` снимает обработчики до остановки и не сохраняет запись; при `persistent:false` тост «Запись сохранена до перезагрузки» с действием «Скачать» (`downloadBlob`: `<a download>` + object URL); `isBusy()` — идёт запись **или** висит асинхронное сохранение (D10: предупреждение `beforeunload` в `main.js` до завершения) | `start`, `stop`, `isRecording`, `isBusy`, `elapsedMs`, `supported`, `dispose` |
| `js/services/now-playing.js` | «Что сейчас в эфире» (F1): исполнитель и трек для подтверждённой играющей станции. Один каталог — SomaFM `https://api.somafm.com/songs/<channel>.json` (JSON, CORS `*`, без ключа); адаптер выбирается по домену потока (`ADAPTERS`), `config/stations.js` не меняется. Опрос только при `status==="playing"` и `playback.url` с адаптером; смена станции инкрементирует token — поздние ответы прежней станции игнорируются; в отмотке (`MR.timemachine.isBufferPlaying()`) подпись скрывается и каталог не опрашивается; пауза/стоп останавливают опрос; ошибка/CORS/нет данных → пусто. Интервал 30 с (`setTimeout`-цепочка, `rearmPoll` не перебивает свежий план), `perfMode` не гейтит; результат — событие стора `nowplaying` + `subscribe(fn)` | `init`, `dispose`, `sync`, `subscribe(fn) → off`, `get() → {stationId, artist, title}\|null`, `supports(url)` |
| `js/services/timemachine.js` | Буфер последних минут, непрерывная перемотка через шину AudioContext, экспорт записанного PCM в WAV (PCM16, моно 16 кГц) без второго AudioContext; неудачный `createPCMTap` повторяется одним отложенным таймером (снимается при выключении буфера и в `dispose`) | `init`, `availableSeconds`, `prepare`, `playFrom`, `seek`, `resume`, `returnLive`, `isEnabled`, `isBufferPlaying`, `maxSeconds`, `exportClip(secondsBack?, durationSeconds?) → {ok, buffer, filename, seconds, sampleRate, channels} \| {ok:false, error}`, `buildWav(samples) → ArrayBuffer`, `applyVolume` (громкость шины × `audio.getFadeFactor()`), `dispose` |
| `js/services/share.js` | Ссылки `#share=`/`?share=` для станции/группы/фона, прямая ссылка `#bg=`; encode/decode, приём, тост о битой ссылке, добавление; окно share обслуживает он же; merge-импорт: совпавшая станция (имя без учёта регистра или общий URL) получает «Добавить источники» (`mergeStationSources` — полный `sources` через `store.updateStation`, сохраняя группу и ★; для группы слияние делает `applyGroup`, `findMergeSources` подбирает кандидата, `skipMerge` его отключает); QR-код ссылки на canvas; `clearLocation()` чистит только `share`/`bg`/`bgname`, сохраняя остальной query/hash | `init`, `processLocation`, `apply`, `mergeStationSources`, `findMergeSources`, `buildStationLink`, `buildGroupLink`, `buildBackgroundLink`, `copy`, `clearLocation` |
| `js/services/qr.js` | Собственный QR Code Model 2 без зависимостей: byte mode, версии 1–10, уровень L, фиксированная маска 2; GF(256) (полином 0x11D), собственный Рид–Соломон, BCH-строки формата (0x537/0x5412) и версии (0x1F25), спиральное размещение; лимит 271 байт (версия 10), счётчик символов 8 бит до версии 9 | `MR.qr.encode(text) → {ok, size, modules} \| {ok:false, error}`, `MAX_VERSION` |
| `js/ui/commands.js` | Шина `data-command` → обработчик | `init`, `register`, `registerMany`, `run`, `has` |
| `js/ui/toast.js` | Тосты; слушает `notice`; `show(message, {type, timeout, action:{label, onClick}})` рисует кнопку действия (например, «Вернуть») и закрывает тост после клика | `init`, `show`, `success`, `error`, `warning`, `info` |
| `js/ui/modal.js` | Модалки, focus trap, `confirm()` | `init`, `open`, `close`, `closeAll`, `confirm`, `isOpen`, `hasOpen` |
| `js/ui/views.js` | Вкладки «Станции/Избранные/Эквалайзер/Записи»; в «Пультах» те же команды `view:*` через `MR.pultUI.openView` ведут в категории библиотеки и собственные панели, в «Карточках» — в вкладки | `init`, `apply`, `set(view)` |
| `js/ui/nav.js` | Выпадающие меню, keyboard, mobile drawer, галочки; при открытом drawer контент `#main` получает `inert` (fallback: `aria-hidden` + `focusin`-возврат), Tab/Shift+Tab зациклены внутри drawer, при закрытии фокус возвращается на `#nav-toggle` | `init`, `closeAll`, `isContentInert`, `isFallbackActive` |
| `js/ui/header.js` | Бейджи сети/плеера, прогресс проверки (fixed-полоса внизу экрана, B1), `document.title` | `init` |
| `js/ui/player.js` | Карточка «сейчас играет», управление, громкость (ползунок и колесо мыши), чипы битрейта/источника, кнопка ★ текущей станции (`player:favorite`), `Space`; строка «Исполнитель — Трек» (`#station-track`, F1) по событию `nowplaying` — только для той же станции, пустая скрывается | `init`, `render` |
| `js/ui/stations.js` | Списки станций/избранного, поиск, фильтры («Только рабочие»), вид «список/плитка», точки здоровья, перетаскивание порядка, drop станции на карточку группы; кнопка 🔗 «Ссылка» в строке (`station:share`); радиокнопки 1–9 (F15): кнопка ⌗ (`station:assign-hotkey`, показывает «⌗N» у назначенной — единственный индикатор, отдельного бейджа нет; B18), `handleHotkeyDigit`/`handleHotkeyEscape` для shortcuts; IntersectionObserver видимости строк для планировщика H1 (`noteStationVisible/Hidden` в `MR.health`, disconnect устаревших наблюдений в render, cleanup в `dispose`); T1: сохранение фокуса при перерисовке — по id+command (`restoreFocus`, `focus({preventScroll: true})`), при исчезновении строки — соседняя; поле/модалка не перехватываются; №15: стабилизация вертикали при вводе в поиск — `captureSearchAnchor`/`restoreSearchAnchor` (возврат scrollY по положению тулбара после перерисовки; без геометрии тихо выключается) | `init`, `render`, `dispose`, `handleHotkeyDigit`, `handleHotkeyEscape`, `isHotkeyMenuOpen` |
| `js/ui/groups.js` | CRUD групп, модалка, чекбоксы, фильтр группы, аккордеон, кнопка «Ссылка», перетаскивание порядка групп; T1: сохранение фокуса при перерисовке — по `data-group-id`+command, соседняя карточка при исчезновении | `init`, `render`, `openEditor(groupId)`, `flushDeferredRender` |
| `js/ui/reorder.js` | Перетаскивание плашек (мышь и палец): жёсткая привязка к точке захвата, компактная 3D-карточка/«папка», пружинный наклон с инерцией, щель, автопрокрутка, клавиатура (`Ctrl/⌘`+`↑`/`↓`, озвучивание через `#reorder-live`), drop станции на группу с подсветкой цели | `attach(container, options)`, `isDragging()`, `isBusy()`, `cancel()` |
| `js/ui/panels.js` | Три уровня прозрачности панелей: `html[data-panels]`, команда `ui:panel-opacity` | `init`, `apply` |
| `js/ui/performance.js` | Производительный режим: класс `body.is-perf-mode`, оркестрация сервисов | `init`, `apply`, `toggle`, `isEnabled` |
| `js/ui/pip.js` | Мини-плеер поверх других окон (Document Picture-in-Picture API, U4): пульт того же `MR.audio` (▶/пауза, ⏭, громкость, mute) в отдельном PiP-окне 320×160; кнопки зовут те же публичные методы (`MR.audio.toggle/next`, `store.setVolume/toggleMute`), второй поток не создаётся; двустороннее обновление по событиям стора (`playback`/`volume`/`stations`); тема фиксируется при открытии (тёмная/светлая), стили — инлайн-строкой `<style>` внутри PiP-документа (окно чужое, внешние css не подключаются); закрытие (pagehide/unload) чистит слушатели, повторное открытие пересоздаёт окно без дублей (счётчик сессии отбрасывает устаревший resolve `requestWindow`); без API пункт меню/палитры скрыт, `toggle()` — no-op с info-тостом | `init`, `dispose`, `isOpen`, `toggle`, `open`, `close`, getter `supported` |
| `js/ui/command-palette.js` | Командная палитра `Ctrl/⌘+K`: статические команды через шину + станции из стора, фильтрация по всем словам, стрелки/`Home`/`End`, `Enter`/клик, `Esc` через `MR.modal`, focus trap; в производительном режиме только видимые станции; пункт станции с цифрой — заголовок `«N · Имя»` (F15); опциональная команда `ui:pip` (U4) попадает в список только при `MR.pip.supported`; в «Пультах» значки команд и станций рисуются собственными SVG-иконками (`MR.pultIcons.forCommand`) вместо эмодзи | `init`, `dispose`, `open`, `close`, `isOpen`, `buildItems`, `filterItems` |
| `js/ui/shortcuts.js` | Глобальные горячие клавиши (по `event.code`), окно «Горячие клавиши» и `Ctrl/⌘+K` для палитры; `record:toggle` через шину команд, `favorite` — текущая станция, `/` — фокус в поиске станций (в «Пультах» — `#pult-search` через `MR.pultUI.focusSearch`); радиокнопки 1–9 (F15): `Digit1..9` → `runHotkeyDigit` (запуск назначенной станции, назначение при открытом меню, perfMode-гейт); `isOverlayOpen` учитывает открытые меню строки и библиотеку «Пульта» | `init`, `dispose`, `match(event)`, `run(action)`, `isTypingTarget(el)`, `openHelp()`, `focusSearch()`, `runHotkeyDigit(digit)`, `VOLUME_STEP` |
| `js/ui/wallpaper.js` | Слой фонового изображения по URL и акцентные переменные темы: палитра пресета, извлечение палитры из картинки (canvas, CORS-fallback), светлый вариант; отдельная переменная `--wallpaper-accent` (палитра обоев как есть) питает свотч «Из фона» в настройках «Пульта», не завися от выбранного акцента (B14) | `init`, `apply`, `dispose`, `extractPalette`, `getCurrent` |
| `js/ui/station-repair.js` | «Корректировка станции»: поиск потоков по каталогам и окно согласия; при заполненной станции (maxSources) — режим замены: выбор заменяемой строки (радиокнопки `#repair-old`, сломанный по health предвыбран) и одного найденного потока, замена — через `MR.stationForm.replaceSource` (черновик) | `init`, `open`, `isOpen` |
| `js/ui/equalizer.js` | Ползунки, предусиление (P0: горизонтальный ползунок `#eq-preamp` с подписью «Предусиление» и значением «−3.0 дБ», двойной клик — сброс в 0 дБ), двойной клик по полосе — сброс в 0 дБ, встроенные и свои пресеты (сохранение/обновление/удаление, восстановление preamp), индикаторы | `init`, `tick(analysis)`, `update` |
| `js/ui/station-form.js` | Добавление/редактирование/удаление станции, источники URL+битрейт, кнопка «Проверить» (`.source-row__check`) у источника — `radioSearch.probeSource`, статус в `.source-row__probe` (aria-live, `data-state`), store/черновик не меняются; в `perfMode` скрыта; кнопки «Найти потоки» и «Ссылка»; `replaceSource(index, {url, bitrate})` меняет ровно одну строку черновика без перестановки остальных (F11, режим замены «Найти потоки») | `init`, `open({mode, stationId})`, `getDraft()`, `appendSources(list)`, `replaceSource(index, source)` |
| `js/ui/station-search.js` | Модалка поиска по каталогам, фильтры, список/плитка, health-точки видимых карточек, предпрослушивание потока кнопкой ▶ (`.search-card__preview`), кнопка «↻ Проверить видимые» (`#search-recheck`): перепроверка видимых карточек с `refresh: true` мимо кеша проб, на время прогона disabled («Проверка…» + спиннер `.is-busy`), в `perfMode` скрыта и отвечает info-тостом, разделённая кнопка «Добавить» + меню групп | `init`, `dispose`, `openPanel` |
| `js/ui/settings.js` | Настройки вида, раздел «Фон» (галерея пресетов, свои ссылки, выбор/удаление), компоновка (`#setting-layout` → `store.setLayout`), визуализация потока «Карточек» (`#setting-mini-mode` → `setMiniMode`, B13), прозрачность, производительный режим, compat, буфер, автопроверка, export/import (drag&drop JSON и плейлистов M3U/PLS/XSPF), экспорт M3U/XSPF, reset; строка «Локальное хранилище» показывает число записей в памяти, при `memoryKeys > 0` один раз выводится info-тост (`takeMemoryNotice`); в «Пультах» `settings:open` открывает собственные настройки (`MR.pultUI.openSettings`), старое окно — только по `settings:open-legacy`; вкладка «Фон» собственных настроек временно переносит `#bg-gallery` из старой модалки и возвращает её при закрытии | `init`, `open` |
| `js/ui/info.js` | Карточка «Источники и сеть», список источников текущей станции, ручная проверка; таймер «N мин назад» останавливается в `ui.perfMode` | `init`, `render`, `dispose` |
| `js/ui/sleep-timer.js` | Таймер сна в шапке: 5–120 минут, отсчёт, плавное затухание 12 с через `MR.audio.fadeOut` и остановка; отмена во время затухания возвращает громкость; подписка на `playback` снимает таймер при `idle`; при истечении в `connecting`/`error` зовёт `MR.audio.cancelPendingStart()` — тишина до ручного ▶ | `init`, `start(minutes)`, `cancel`, `dispose`, `remainingMs`, `isFading`, `FADE_MS` |
| `js/ui/voice-search.js` | Голосовой подбор станции (Web Speech API + локальный матчер) | `init`, `start`, `stop`, `match(text)`, `supported`, `dispose` |
| `js/ui/stats-heatmap.js` | Календарная тепловая карта прослушивания на Canvas (S2): рисует годовую решётку 53 недели × 7 дней из модели `statsUI.buildHeatmapModel` — клетки-скруглённые квадраты (radius ~3–4px при клетке 11–13px), уровни акцента через `--accent-3` + прозрачность (0.38/0.58/0.8/1), off-дни — тонкая рамка; подписи месяцев сверху и дней недели слева (Пн/Ср/Пт) рисуются в canvas; геометрия без скролла: клетка = (ширина − подписи) / 53 недели, зажата 7–14px, высота canvas вычислена — вся карта видна целиком; DPR ≤2, `setTransform` после resize (ResizeObserver с fallback на window resize); интерактивность: клик по клетке → hit-test (координаты → клетка → dateKey) → `onSelect(dateKey)`, canvas — единственная точка Tab (`tabindex="0"`, `role="grid"`), стрелки двигают выделение, Enter — детали, Esc — `onEscape`; выбранная клетка рисуется с рамкой акцента, сегодня — пунктиром; цвета читаются из CSS-переменных через `getComputedStyle` (светлая тема по `html[data-theme]`); рисование по событию, без rAF-цикла | `init`, `dispose`, `render(model, {selected, onSelect, onEscape})`, `computeLayout(availableWidth)`, `getLayout`, `hitTest(x, y)`, `hitCell`, `cellCenter`, `cellDateKey`, `findCellByKey`, `moveSelection(step)`, `onKeydown`, `onPointer`, `readThemeColors`, `isLightTheme`, `WEEKS`, `DAYS`, `CELL_MIN`, `CELL_MAX` |
| `js/ui/stats.js` | Панель статистики (модалка «Статистика»), экспорт JSON/CSV в файлы `multiradio-stats-YYYY-MM-DD.*`; календарная тепловая карта прослушивания (S2): модель `buildHeatmapModel(days, todayMs)` строит полную годовую решётку из 53 недель (как год активности GitHub, столбец-неделя с понедельника), рисование делегирует в `MR.statsHeat.render(model, {selected, onSelect, onEscape})` — клетки, подписи и выделение на canvas, клик мапится в dateKey hit-test'ом модуля; детали дня по клику/Enter (итог `days`, станции по `lastAt`, жанры станций дня) в `#stats-heatmap-detail` (aria-live); 4 уровня акцента (0 / до 15 мин / 15–59 мин / 1–3 ч / от 3 ч), дни до начала учёта и будущее — off-клетки с тонкой рамкой; клавиатура (стрелки/Enter/Esc) обслуживает canvas через колбэки `onSelect`/`onEscape`; пересборка по подписи `days` только при открытой панели; сводка за период (S3): сегмент «7/30/всё время», показатели, сравнение при полной базе, неполный охват помечен, жанры только за «всё время» (поминутной разбивки нет), клик по живой строке рейтинга включает станцию (`playStation`/`toggle`), удалённые — без ссылки | `init`, `render`, `open`, `exportJson`, `exportCsv`, `buildHeatmapModel(days, todayMs)`, `heatLevelOf`, `renderHeatmap(force?)`, `selectHeatmapDay(dateKey)`, `renderSummary()`, `setSummaryPeriod()`, `playPeriodStation()` |
| `js/ui/theme.js` | Тема: тёмная/светлая/«как в системе» (`auto` из `prefers-color-scheme`); фактическая тема — атрибут `data-theme` на `<html>`, слушатель `matchMedia` переключает на лету (и пересчитывает акценты фона через `MR.wallpaper.apply`); кнопка в шапке переключает ровно 2 режима (dark ↔ light, `ORDER = ["dark", "light"]`; из `auto` уходит в `dark`), `auto` выбирается только в настройках; `colorScheme` и `meta theme-color` следуют фактической теме | `init`, `apply`, `dispose`, `mode()`, `effectiveTheme()`, `systemTheme()` |
| `js/ui/recorder.js` | Кнопка записи и чип REC в плеере | `init`, `render`, `dispose` |
| `js/ui/recordings.js` | Вкладка «Записи»: список, поиск по архиву (F12: по названию и станции через общий разбор ё→е, сортировка `#rec-sort` по дате/размеру, счётчик «Найдено: N … · X МБ» в `#rec-found`; фильтрация только по метаданным `list()` без blob-ов), плеер с перемоткой, кнопка скорости `0.75×–2×` (`.record-card__speed`, `audio.playbackRate`), скачивание, inline-переименование (✎, Enter/blur — сохранить, Esc — отмена), удаление; blob догружается лениво через `get(id)` (▶/⤓/переименование), «Занято: …» в `#recordings-usage`; ввод в поиск не пересоздаёт карточки (hide/reorder) — звучащая запись не прерывается; пустой архив («Архив пока пуст») отличим от пустой выдачи («Ничего не найдено») | `init`, `dispose`, `render`, `filterEntries`, `sortEntries`, `formatFound` |
| `js/ui/timemachine.js` | Ползунок перемотки, кнопка LIVE и бейдж отставания от эфира, кнопка «⤓ WAV» и скачивание фрагмента буфера; режим выбора фрагмента (F3): кнопка `#timemachine-clip` (`timemachine:clip`) поднимает слой `#timemachine-clip-layer` с ручками начала/конца и подсветкой диапазона, границы — отступы от живого края (`clipStart` ≥ `clipEnd` + 1), тянуть/кликать по шкале (два клика)/стрелки/Esc; экспорт диапазона — `exportClip(clipEnd, duration)`, вытесненное начало → warning без скачивания, позиция прослушивания не меняется | `init`, `render`, `exportClip`, `dispose`, `toggleClipMode(force)`, `isClipMode`, `setClipBounds(start, end)`, `getClipBounds`, `clipStartDisplaced`, `exportClipRange` |
| `js/visualizer/mini.js` | Визуализация потока в плеере (3 режима); адаптивное качество: DPR-лимит и число искр от профиля (`qualityProfile`) | `init`, `draw(analysis)`, `drawIdle`, `setMode`, `mode`, `resize`, `dispose`, `qualityProfile({width, saveData, narrow?}) → {dprCap, qualityScale}` |
| `js/visualizer/background.js` | Полноэкранный canvas, 6 режимов (включая voice/туннель); адаптивное качество: DPR-лимит, `qualityScale` для частиц/звёзд/колец/рёбер/искры, кеш градиентов, кольцевой буфер следа орбит | `init`, `draw(analysis, dt, now)`, `resize`, `setMode`, `mode`, `qualityProfile({width, saveData, narrow?}) → {dprCap, qualityScale}` |
| `js/visualizer/index.js` | Единственный rAF-цикл, синхронизация UI, режим визуализации, остановка цикла в производительном режиме; в «Пультах» `showBackground()` false, фоновая визуализация и полноэкранный режим запрещены (info-тост), а анализ рисует полосу `#pult-wave` через `MR.pultUI.drawWave`; `bgEnabled`/`vizMode` не сбрасываются | `init`, `dispose`, `setVizMode(bool)`, `isVizMode()`, `setPerfMode(bool)`, `isPerfMode` |
| `js/ui/pult/icons.js` | Минималистичные SVG-иконки «Пульта» (`currentColor`, без эмодзи и внешних библиотек; для кнопки темы — `theme`/`moon`, при `auto` показывается фактическая тема), карта команд палитры (`COMMAND_ICONS`, `forCommand(id)`), заполнение `[data-pult-icon]` | `MR.pultIcons`: `create`, `apply`, `set`, `forCommand` |
| `js/ui/pult/library.js` | Левая библиотека: категории, счётчики, группы, активные состояния, заголовок/мета; клики по `data-pult-category`/`data-pult-group` | `MR.pult.library`: `init`, `render` |
| `js/ui/pult/table.js` | Таблица станций: колонки/сортировка, health-точки, звёзды, меню строки, пустое состояние с действием (`pult-empty-action`), без перетаскивания; фокус при перерисовке (`captureFocus`/`restoreFocus`) | `MR.pult.table`: `init`, `render`, `sortStations` |
| `js/ui/pult/player.js` | Закреплённый плеер и строка состояния: станция/жанр/трек, транспорт, запись, `#pult-wave` (canvas, `drawWave(analysis)`), громкость, часы, таймер сна, сеть/битрейт/счётчик; полоса потока рисуется в шести режимах `ui.pult.waveMode` (B13): базовые `wave`/`ribbon`/`sparkle` (те же имена, что у мини-визуализатора «Карточек») плюс `spectrum`/`aurora`/`tunnel`, переосмысленные под горизонтальную полосу в минималистичном стиле «Пульта» (адаптация математики mini.js: 72 точки, косинусная выборка, Catmull-Rom, ATTACK/RELEASE; буферы без аллокаций в кадре); режимы `orbit`/`spiral`/`voice` из полосы удалены (№5) и живут только в фоновой визуализации «Карточек»; без своего rAF | `MR.pult.player`: `init`, `render`, `start`, `stop`, `drawWave`, `dispose` |
| `js/ui/pult/settings.js` | Собственные настройки «Пульта» (B04): контент — единый узел `.pult-settings`, строится `buildDom(tab)` и переносится `mountInto(host, extraNode)` в панельный слой (`MR.pultUI.openPanel` id `"settings"`) или в модалку-фолбэк `#pult-settings-modal`; вкладки «Интерфейс/Панели/Таблица/Фон/Акцент» и контролы работают в обоих хостах, «Фон» переносит `#bg-gallery` (и при переключении вкладки); вкладка «Панели» — сегмент «Полоса потока» с шестью режимами `ui.pult.waveMode` (B13, №5: orbit/spiral/voice удалены); «Дополнительные настройки…» → `settings:open-legacy` | `MR.pult.settings`: `init`, `buildDom(tab)`, `buildExtraButtonDom()`, `mountInto`, `unmount`, `selectTab`, `open(tab)` (фолбэк), `close`, `sync` |
| `js/ui/pult/menus.js` | Верхние меню и меню строки: `app/view/playback/library/help/mobile`, подменю «Переместить в группу», фокус/стрелки/Esc/клик-вне, `aria-checked`; DOM только через `dom.el`/`textContent`, команды и стор | `MR.pult.menus`: `init`, `openTop`, `openRow`, `openMobile`, `closeAll`, `closeRow`, `isOpen`, `isRowOpen` |
| `js/ui/pult/group-edit.js` | Редактирование группы в основной панели «Пульта» (B02): режим в `#pult-main` — шапка с полем имени, список ВСЕХ станций с чек-боксом слева (клик по строке = toggle чек-бокса, Enter/Space — то же; звёзды и меню ⋯ работают как обычно), футер «Сохранить/Отмена/Удалить группу» (с подтверждением и тостом «Вернуть»); сортировка — общий `ui.pult.sort`; Esc/«Отмена»/переход в категорию — выход с подтверждением ТОЛЬКО при реальных правках (№22: имя с учётом пробелов или состав как множество — `sameIdSet`; порядок строк — сортировка таблицы, правкой не считается; успешное «Сохранить» сбрасывает dirty — закрытие после него без вопросов; внешние правки состава, например «Переместить в группу», обновляют точку отсчёта, пока форма чиста); сохранение — `store.updateGroup(id, {name, stationIds})` полным списком (ручной порядок хранит стор, D7); использует панельный слой `MR.pultUI.openPanel` при наличии, иначе модалку `#pult-panel-modal` (перенос `#pult-ge-container`) | `MR.pult.groupEdit`: `init`, `dispose`, `open(groupId)`, `close()`, `isOpen(groupId?)`, `buildDom(groupId, {onDone})`, `requestClose(reason)` |
| `js/ui/pult/index.js` | Контроллер представления: активация по `ui.layout`, `html[data-layout="console"]`, маршрутизация `view:*` (`openView`), категории ↔ фильтры, панели/модалки, мобильная библиотека (`inert`/focus trap), отложенный рендер таблицы при открытом меню строки (`tableRenderPending`/`flushDeferredTableRender`), контентный слой основной панели `#pult-panel-layer` (B03: немодальный слой поверх `#pult-main` — шапка/таблица скрыты классом `.pult-main--layered`, плеер и статус остаются кликабельными; `#pult-info` → «Источники и сеть» через перенос `#info-card`, Esc/«Назад»/категория/perfMode закрывают, фокус возвращается на источник; повторный `openPanel` с тем же id переиспользует слой без mount), настройки «Пульта» этим же слоем (B04: `openSettings` → слой id `"settings"`; фолбэк — модалка; `settings:open-legacy` закрывает слой), открытая панель помечает `.is-active`+`aria-current` кнопку `[data-pult-open="<id>"]` библиотеки (`updateOpenPanelHighlight`), публичный API и команды `pult:show-all`/`pult:clear-search` | `MR.pultUI`: `init`, `dispose`, `apply`, `isActive`, `isOverlayOpen`, `openView`, `openSettings`, `selectCategory`, `focusSearch`, `drawWave`, `openPanel({id, title, subtitle?, mount, onClose?, closable?})`, `closePanel()`, `isPanelOpen(id?)` |
| `js/main.js` | Инициализация (в т.ч. `MR.pultUI.init()` до визуализатора, `MR.pip.init()` после performance, до command-palette — палитра при построении пунктов читает `MR.pip.supported`), uptime (№25: единый `renderUptime` — перезапрос `#uptime` на каждом тике, один интервал, `startedAt` от boot; bfcache: suspend/resume без сброса, T6; регресс в `tests/boot-t6.test.js` — тик пишет в текущий узел, пересозданный подвал не замерзает), cleanup (`MR.pultUI.dispose()` снимает слушатели представления; `MR.pip.dispose()` закрывает PiP-окно) | — |
| `css/base.css` | Сброс, токены, типографика, утилиты | `:root` переменные, `.sr-only`, `.skip-link` |
| `css/layout.css` | Шапка, меню, прогресс (fixed-полоса внизу, B1), сетка, футер, адаптив | `.app-header`, `.main-nav`, `.health-progress`, `.app-container` |
| `css/components.css` | Кнопки, бейджи, формы, модалки, тосты, группы, настройки | `.btn`, `.badge`, `.modal`, `.toast`, `.group-card` |
| `css/palette.css` | Командная палитра: размер панели, поле поиска, список результатов, активная строка, пустой результат; светлая пара для иконок | `.modal__panel--palette`, `.palette__input`, `.palette__list`, `.palette__empty`, `.palette-item`, `.palette-item__*` |
| `css/player.css` | Плеер, вкладки, станции, EQ, мини-визуализатор, подсказка громкости | `.player-card`, `.station-row`, `.eq-band`, `.volume-wheel-hint` |
| `css/visualizer.css` | Фоновая визуализация и режим визуализации | `.bg-visualizer`, `body.is-viz-mode` |
| `css/wallpaper.css` | Слой фонового изображения, скрим, совместимость с canvas, галерея фонов в настройках | `.bg-wallpaper`, `html.has-wallpaper`, `.bg-gallery`, `.bg-tile` |
| `css/panels.css` | Три уровня прозрачности панелей и общая кромка (карточки, модалки, меню, тосты); меню и модалки берут уровень на шаг плотнее режима | `html[data-panels]`, `--lvl-<уровень>-*` → `--panel-*`/`--sheet-*`/`--menu-*`, `--edge`, `--rim` |
| `css/nav-view.css` | Компактное меню «Вид»: плитка режимов, сегменты, переключатели (в т.ч. `view-pip-toggle` — U4; сами стили PiP-окна инлайном в `js/ui/pip.js`) | `.nav-menu--view`, `.view-section`, `.view-grid`, `.view-tile`, `.view-segments`, `.view-segment`, `.view-bg-toggle`, `.view-perf-toggle`, `.view-pip-toggle` |
| `css/pult.css` | «Пульт» (U3): токены `--pult-*` (тёмная/светлая, полупрозрачные поверхности для обоев, тёплый акцент и палитры «Из фона»), собственный каркас `#pult-root` (топбар, библиотека, таблица, плеер, строка состояния), меню/формы/модалки/тосты, настройки и вкладка «Фон», адаптив, показ/скрытие панелей; старый экран скрыт в `console`, `#pult-root` вне `console` скрыт; подключается до `performance.css` | `html[data-layout="console"]`, `#pult-root`, `.pult-*`, `.pult--no-sidebar/player/wave/status/groups`, `.pult--sidebar-open`, `.pult-menu*`, `.pult-background`, `.pult-only`/`.cards-only`, `.shortcut-row--cards-only`; `html[data-theme="light"][data-layout="console"]` |
| `css/repair.css` | Окно «Корректировка станции»: чек-лист найденных потоков и секция замены при заполненной станции | `.repair-list`, `.repair-item`, `.repair-status`, `.repair-replace`, `.repair-old`, `.repair-old__item` |
| `css/reorder.css` | Призрак перетаскивания (карточка/папка), щель и подсветка группы-цели | `.reorder-ghost`, `.reorder-ghost__*`, `.reorder-gap`, `.is-dragging`, `.is-reordering`, `.group-card.is-reorder-target` |
| `css/performance.css` | Производительный режим: скрытие тяжёлого UI, бейдж, пункт меню, заголовок «Избранные» вместо вкладок | `body.is-perf-mode`, `.perf-badge`, `.perf-favorites-label` |

---

## 5. `MR.store` — API и состояние

### 5.1 Состояние (читать через `MR.store.state`)

```js
{
  stations: [{ id, name, genre, emoji,
               sources: [{ url, bitrate }] }],  // bitrate — целое кбит/с, 0 = неизвестен
  favorites: Set<id>,
  groups: [{ id, name, stationIds: [] }],        // станция максимум в одной группе
  backgrounds: [{ id, name, url, accent, accent2, accent3, ink }], // только свои фоны; пресеты — в конфиге
  recent: [{ id, at }],                          // недавние станции, новые первыми, максимум config.limits.recent (20)
  filters: { favoritesOnly, workingOnly, recentOnly, groupId, query },
  view: 'stations' | 'favorites' | 'equalizer' | 'recordings',

  playback: {
    status: 'idle'|'connecting'|'buffering'|'playing'|'paused'|'error'|'blocked',
    stationId, urlIndex, url, bitrate, sourceLabel, isPlaying, error
  },

  volume: 0..1,
  muted: bool,
  eqGains: number[10],       // −20..+20 дБ
  eqPreset: id,               // ключ встроенного ('flat'|'bass'|…), id своего пресета ('my-…') или 'custom'
  eqPreamp: number,           // предусиление (P0), дБ: −12..0, по умолчанию 0; 0 = без ослабления
  eqCustomPresets: [{ id, name, gains, preamp }], // свои пресеты, максимум config.limits.eqCustomPresets (20), имя до 24 символов

  health: { [stationId]: { sources: Probe[], checkedAt } },
  healthProgress: { running, done, total, stationsDone, stationsTotal, startedAt, finishedAt },

  network: { online, status: 'checking'|'online'|'restricted'|'offline',
             effectiveType, downlink },

  ui: { bgEnabled,
        mode: 'spectrum'|'aurora'|'orbit'|'tunnel'|'spiral'|'voice',
        miniMode: 'wave'|'ribbon'|'sparkle',
        wallpaper: '',                 // id фона; "" — без фона, остаётся визуализация
        stationView: 'list'|'grid', theme: 'dark'|'light'|'auto',
        layout: 'console'|'cards',     // U3: «Пульт» (основная, по умолчанию) / «Карточки»; старые снимки → console
        compatMode,
        bufferEnabled, bufferMinutes,   // 1|2|3|5|10, по умолчанию 3
        autoHealthCheck,                // по умолчанию true
        panelOpacity: 'solid'|'soft'|'glass',   // по умолчанию 'soft'
        perfMode,                       // производительный режим, по умолчанию false
        stationHotkeys,               // радиокнопки 1–9 (F15): { "1": stationId, … }
        pult,                         // настройки «Пульта» (U3): panels/columns/sort/accent +
                                      //   waveMode 'wave'|'ribbon'|'sparkle'|'spectrum'|'aurora'|'tunnel' (B13);
                                      //   удалённые orbit/spiral/voice при hydrate → 'wave' (№5)
        quality }                     // выбор качества (F2): { mode: 'auto'|'limit'|'manual', limitKbps, manualUrl }
}
```

`Probe = { ok: bool, reason: 'timeout'|'media-error'|'offline'|'invalid-url'|'no-url'|'now-playing'|null }`

Порядок списков: в фильтре группы — `group.stationIds`; в «Все станции» —
группы в порядке `state.groups`, внутри каждой её `stationIds`, затем станции
без группы в порядке `state.stations`. Порядок избранного — порядок вставки в
`Set` (поэтому `moveFavorite` пересобирает Set). С фильтром `recentOnly`
(вне производительного режима) порядок — `state.recent` (новые первыми);
если одновременно выбран `groupId`, остаются только станции этой группы.
В производительном режиме `recentOnly` (и остальные скрытые фильтры — группа,
`workingOnly`, поиск) игнорируется: `getVisibleStations()` оставляет только
избранное в порядке вставки `Set` (как в «Избранных»), этот порядок можно
перетаскивать (`moveFavorite`).

### 5.2 Методы

| Группа | Сигнатуры |
|---|---|
| Жизненный цикл | `init()`, `on(event, fn) → off`, `emit(event, detail)`, `save()`, `saveNow() → {ok, persisted}`, `serialize()`, `hydrate(data)`, `checkForeignWrite() → {conflict, diskRev, diskData}` (T2: сверка ревизий вкладок), `resolveTabConflictChoice('reload'\|'keep'\|'export')` (T2), `getTabConflict()` (T2: отложенный конфликт или null), `dismissTabConflict()` (T2: закрыть уведомление без выбора, подавление до новой ревизии) |
| Селекторы | `findStation(id)`, `getStationIndex(id)`, `getCurrentStation()`, `getGroup(id)`, `getGroupOfStation(id)`, `getVisibleStations()`, `getPanelStations()`, `isStationWorking(id)`, `getStationSources(station)`, `getStationUrls(station)`, `getPlaybackOrder(station)`, `getPlaybackSources(station)`, `getStationBitrate(station)`, `getRecentStations()`, `getHealth(id)`, `getHealthSummary()`, `listBackgrounds()`, `findBackground(id)` |
| Станции | `addStation(input) → {ok, station?, errors}`, `updateStation(id, input) → {ok, station, errors, streamChanged}`, `removeStation(id)`, `createStationSnapshot(id) → snapshot\|null`, `restoreStation(snapshot) → {ok, station?, errors}`, `validateStationInput(input, excludeId?)` |
| Избранное | `toggleFavorite(id)`, `clearFavorites()`, `moveFavorite(stationId, targetId\|null, place)` |
| Недавние | `markStationPlayed(id)` (вызывается из `setPlayback` при `status === 'playing'`), `clearRecent()` |
| Группы | `addGroup({name, stationIds})`, `updateGroup(id, input)` — меняет только состав: прежний ручной порядок участников сохраняется (снятые убираются, новые дописываются в конец), явная перестановка — `moveGroupStation` (D7), `deleteGroup(id)`, `createGroupSnapshot(id) → snapshot\|null`, `restoreGroup(snapshot) → {ok, group?, errors}`, `assignStationToGroup(stationId, groupId\|null)`, `removeStationFromGroup(stationId, groupId)`, `moveGroupStation(groupId, stationId, targetId\|null, place)`, `moveGroup(groupId, targetId\|null, place)`, `validateGroupInput(input, excludeId?)` |
| Фильтры | `setFilters({favoritesOnly?, workingOnly?, recentOnly?, groupId?, query?})`, `clearFilters()` |
| Плеер/звук | `setPlayback(patch)`, `setVolume(0..1)`, `toggleMute()`, `setEqGain(i, дБ)`, `setEqGains(arr)`, `setEqPreamp(value)` (P0: клампит в −12…0, событие `eq`, возвращает фактическое значение), `applyEqPreset(key)` (встроенный не трогает preamp, свой восстанавливает), `resetEq()` (обнуляет и preamp), `saveEqPreset(name) → {ok, preset?, updated?, errors}` (запоминает и preamp), `removeEqPreset(id)` |
| Проверка | `setHealth(id, {sources, checkedAt})`, `setHealthBatch(map)`, `setHealthProgress(patch)` |
| Фоны | `addBackground({name?, url, accent?, accent2?, accent3?, ink?}) → {ok, background, duplicate?} \| {ok:false, errors}`, `removeBackground(id) → {ok, removed, selectionCleared}`, `setWallpaper(id) → id` |
| Сеть/вид | `setNetwork(patch)`, `setView(view)`, `setLayout('console'\|'cards')` (U3: валидирует `config.layouts`, пишет `ui.layout`, emit `ui`, save; по умолчанию и первым идёт `console`; не трогает звук), `setBgEnabled(bool)`, `toggleBg()`, `setVisualizerMode(mode)`, `setMiniMode(mode)`, `setStationView('list'\|'grid')`, `setTheme('dark'\|'light'\|'auto')`, `setCompatMode(bool)`, `setBufferEnabled(bool)`, `setBufferMinutes(n)`, `setAutoHealthCheck(bool)`, `setPanelOpacity('solid'\|'soft'\|'glass')`, `setPerfMode(bool)`, `setStationHotkey(digit, stationId\|null)` → прежний владелец слота (`null` — слот был свободен/отказ), `getStationHotkeys()` → копия карты { "1": stationId } (F15), `setQuality({mode, limitKbps?, manualUrl?})`, `getQualityPlan(station)` — план источников с учётом лимита/manual (F2) |
| Данные | `exportData() → v2-объект`, `previewImport(obj)` и `importData(obj)` (replace и merge) проходят единую структурную проверку `validateSnapshot` до записи бэкапа и остановки звука: не-объект, неизвестная версия, `{version:2}` без списка станций и `stations:null` отклоняются; валидный v1 и пустой v2 (`stations:[]`) принимаются; `previewImport(obj) → {ok, stations:{total,added,duplicates,invalid,limited}, groups:{total,added,merged}, favorites, recent, customPresets, backgrounds, current:{stations,groups}}`, `importData(obj, {mode:'replace'\|'merge', skipBackup?}) → {ok, mode, counts, persisted, error?}` (`persisted` — запись основного ключа через `saveNow`; при отказе копии перед replace — `{ok:false, reason:"backup-unpersisted"}`), `resetAll() → {ok}\|{ok:false, reason:"backup-unpersisted"}`, `restoreDefaultStations() → {ok}\|{ok:false, reason:"backup-unpersisted"}`, `createBackup() → {ok, savedAt, stationCount}\|{ok:false, reason:"unpersisted", savedAt, stationCount, error?}` (`ok` — копия записана на диск; в памяти — отказ), `getBackupInfo() → {savedAt, stationCount, groupCount, favoritesCount}\|null` (битая копия = отсутствие копии), `hasBackup() → bool`, `restoreBackup() → {ok, mode, counts, savedAt\|error}` |

### 5.3 Входные данные

```js
// Станция (новый формат)
{ name, emoji, genre, sources: [{ url, bitrate }], groupId }
// Ошибки: { field: "текст" }, field ∈ name|groupId|general|sources
//         и построчные sources.<i>.url / sources.<i>.bitrate
// Старый формат входа тоже принимается: { primary, fallbacks, bitrate }
// Группа
{ name, stationIds: string[] }   // ошибки: name|general
// Свой фон (только URL)
{ name?, url, accent?, accent2?, accent3?, ink? }
// Ошибки: { url?: "текст", name?: "текст", general?: "текст" }
```

Правила: имя станции/группы уникально без учёта регистра; у станции 1–6
источников (`config.audio.maxSources`); URL — абсолютный `http(s)`, без дублей
внутри станции и у других станций; битрейт — целое 8–1024 кбит/с, пусто или `0`
означает «неизвестен»; станция состоит максимум в одной группе; удаление станции
чистит избранное, группы и здоровье.
Фон: URL — абсолютный `http(s)` до 2048 символов, дубликатов по URL нет, имя
необязательно (выводится из адреса), палитра — только `#rrggbb` или пусто,
своих фонов не больше 30 (`config.limits.backgrounds`). Id фона не совпадает
с id пресета; при повторе добавляется `-2`, `-3`.
`id` новой станции генерируется из названия (`utils.slugify`, транслитерация
кириллицы) и всегда соответствует `[a-z0-9-]`; при совпадении добавляется `-2`, `-3`.
База id укорачивается до 46 символов, чтобы id с суффиксом укладывался в
`isValidId` (48); старые слишком длинные id при `hydrate` нормализуются
с переносом всех связей — ★, `groups[].stationIds`, `recent` (D11).
Все локальные поиски по коллекции пользователя используют общий разбор (F13):
поиск по коллекции (`filters.query`/`getVisibleStations`), командная палитра,
поиск по архиву записей (`#rec-search`, F12), поиск групп (`#groups-search`),
голосовой матчер (`voice-search.js`) и локальная сверка имён в поиске по
каталогам (`findStationForRecord`) — нормализация ё→е
(`utils.normalizeSearchText`), запрос на слова (`utils.parseSearchQuery`),
все слова должны встретиться; нестрогий матчинг (подстрока) сохранён,
исходные названия не меняются; точка вызова для includes-поиска —
`utils.matchSearchQuery`; поиск «Пульта» (`#pult-search`) идёт через общий
`filters.query`. Тест: `tests/search-utils.test.js`.

Порядок воспроизведения не совпадает с порядком ввода: `getPlaybackOrder()`
сортирует источники по убыванию битрейта (при равенстве — по порядку ввода,
неизвестный битрейт — в конце). `playback.urlIndex` и `sourceLabel` считаются
в этом порядке; `health.sources` — в порядке ввода (как `station.sources`).
Выбор качества (F2, `ui.quality`) влияет только на этот порядок: при
`mode:"limit"` источники выше `limitKbps` уходят в конец (ближайший к лимиту
первым, крайний резерв), при пустом лимите — fallback выше лимита с одним
warning-тостом на запуск; при `mode:"manual"` выбранный `manualUrl` — первым
(сброс при смене станции/«Авто», битая ссылка сбрасывается при hydrate).
`station.sources` и соответствие health не меняются; `getQualityPlan(station)`
отдаёт план с пометками, `sourceLabel` помечает «выбранный источник»/«выше
лимита».

### 5.4 События

| Событие | Payload | Когда |
|---|---|---|
| `stations` | — | добавление/удаление/правка станции, ★ |
| `favorites` | — | изменение избранного |
| `recent` | — | включение станции (`playing`) с изменением порядка/состава истории, `clearRecent`, удаление станции, импорт/сброс |
| `groups` | — | CRUD групп, membership |
| `backgrounds` | — | добавление/удаление своего фона |
| `filters` | — | поиск/фильтр |
| `view` | — | смена вкладки |
| `playback` | `state.playback`* | статус/источник |
| `volume` | — | громкость/mute |
| `eq` | — | ползунки/пресет |
| `health` | — | результат проверки |
| `health:progress` | `state.healthProgress`* | старт/шаг/финиш проверки |
| `network` | `state.network`* | смена сети |
| `ui` | — | фон/режим/мини-режим/выбранный фон/панели/compat/буфер/автопроверка/производительный режим/радиокнопки станций (F15)/компоновка `layout` (U3) |
| `timemachine` | — | позиция в буфере эфира (живой эфир / отмотка) |
| `stats` | — | обновилась статистика прослушивания |
| `record` | — | старт/стоп записи (кнопка REC) |
| `record:saved` | `entry` | запись сохранена в архив (`MR.recordings.save`) |
| `record:quota` | `entry` | переполнение квоты архива (D3): запись в памяти, UI «Записей» открывает окно выбора «что удалить» |
| `nowplaying` | `{stationId, artist, title} \| null` | «Что сейчас в эфире» (F1): новый трек подтверждённой станции или сброс подписи (смена станции, отмотка, стоп, dispose). `null`/пустые artist+title = данных нет |
| `notice` | `{ level: 'success'\|'error'\|'warning'\|'info', message }` | тост |
| `notice` (T2) | `{ level: 'warning', message, tabConflict: true, diskStationCount, localStationCount }` | конфликт данных двух вкладок: `ui/settings.js` показывает тосты с «Перечитать» / «Скачать мою копию JSON»; выбор — `store.resolveTabConflictChoice` |

\* Некоторые вызовы (`emitAll`, `setNetwork` через `emitAll`) приходят **без
payload**. Обработчик обязан делать `payload = payload || store.state.X`.

### 5.5 Persist (localStorage)

Ключ: `multiradio:state:v2`. Слот резервной копии — `multiradio:backup:v1`:
`{ app: "MultiRadio", backup: 1, savedAt, stationCount, groupCount, favoritesCount, data: <v2-снимок> }`;
`restoreBackup()` применяет `data` как `replace` с `skipBackup: true`; битая
копия/неизвестная версия считаются отсутствием копии (`getBackupInfo() → null`).
`MR.storage.set()` возвращает `{ ok, persisted, error? }`: `ok` — значение
принято (пусть даже только в память), `persisted` — оно реально записано в
localStorage и переживёт перезагрузку (объект truthy — старые проверки не
ломаются). `saveNow()` отдаёт `{ ok, persisted }` записи основного ключа.
`createBackup()` требует `persisted`: копия, осевшая в memory-fallback,
возвращает `{ ok:false, reason:"unpersisted" }`, а `resetAll()`,
`restoreDefaultStations()` и replace-импорт при этом **отменяются**
(`{ ok:false, reason:"backup-unpersisted" }`) — состояние, звук и диск не
меняются, UI предлагает «Скачать текущий JSON» (`settings.js::notifyBackupUnpersisted`).
`importData` (merge и replace) всегда сообщает `persisted` записи основного
ключа; при `ok:true, persisted:false` настройки вместо тоста об успехе
объясняют, что правки живут только до перезагрузки, и предлагают
«Скачать итоговый JSON» (`settings.js::notifyImportInMemory`). Запись копии
merge-импорту и импорту не запрещена — гейтится только отказ копии перед
replace. Схема:

```js
{
  app: "MultiRadio", version: 2, savedAt, rev,
  stations: [{ id, name, genre, emoji, sources: [{ url, bitrate }] }],
  favorites: [id], groups: [{ id, name, stationIds }],
  backgrounds: [{ id, name, url, accent, accent2, accent3, ink }],
  recent: [{ id, at }],
  volume, muted, eq: { gains: [10], preset, preamp, customPresets: [{ id, name, gains, preamp }] }, view,
  ui: { bgEnabled, mode, miniMode, wallpaper, stationView, theme, layout, compatMode,
        bufferEnabled, bufferMinutes, autoHealthCheck, panelOpacity, perfMode,
        stationHotkeys: { "1": stationId, … },
        quality: { mode: 'auto'|'limit'|'manual', limitKbps, manualUrl } }
}
```

**Ревизии и вкладки (T2).** `rev` — положительное целое рядом с `savedAt`:
монотонно растёт с каждой записью вкладки, случайный старт (2^31) при первом
создании, поэтому ревизии двух вкладок никогда не совпадают. Вкладка помнит
`knownRev` (последняя согласованная ревизия диска) и данные последней сверки.
Событие `storage` (чужие записи того же origin) обновляет `knownRev`.
Перед debounce-записью `save()` читает ключ (`storage.peek` — битая запись
не удаляется): `rev` на диске ≠ `knownRev` или замечено непросверенное
`storage`-событие → конфликт. Разрешение (`resolveTabConflict`):
  • локально менялись только настройки (поля вне `stations`/`groups`/
    `favorites`/`backgrounds`/`recent`) → чужие данные + свои настройки
    объединяются и пишутся одной записью (merge тихий, станция другой
    вкладки не исчезает);
  • чужая вкладка писала только настройки → пишется своё состояние;
  • обе стороны правили данные → `notice` с `tabConflict: true`, выбор
    пользователя «Перечитать» (данные диска + свои настройки, одна запись) /
    «Скачать мою копию JSON» (экспорт, диск не тронут) / закрытие тоста
    (подавление до новой ревизии). «Последний пишет выигрывает» для данных
    допустим только по явному выбору, циклов сохранений нет.
`saveNow()` (импорт, сброс, backup, cleanup) конфликт не проверяет — это
осознанные записи. Снимки без `rev` (до T2) при загрузке получают случайный
старт; миграция v1 и бэкапы не затрагиваются.

`panelOpacity` проверяется по `MR.config.panelOpacities` (иначе `"soft"`),
`perfMode` — булево. Оба поля пишутся в снимок и восстанавливаются.
`ui.layout` (U3) при `hydrate` проверяется по `MR.config.layouts`: допустимы
`"console"` и `"cards"`, всё остальное (включая старые снимки без поля)
открывает основную компоновку `config.layouts[0]` (сейчас «Пульт»). Компоновка
независима от темы и `perfMode`; `setLayout`
не меняет звук. Категории «Пульта» живут в его `localState`, а `ui/pult/index.js`
при активации/деактивации переносит выбор между категориями и фильтрами
`favoritesOnly`/`recentOnly`/`groupId` (и обратно), не теряя контекст; общие
`view:*` в «Пультах» ведут через `MR.pultUI.openView`.
`ui.stationHotkeys` (радиокнопки 1–9, F15): при `hydrate` валидируется —
ключи только `"1"`–`"9"`, значения только id существующих станций, у
станции максимум один номер (первая подходящая цифра сохраняется);
мусор отбрасывается. Удаление станции освобождает её слот; повторное
назначение цифры другой станции перезаписывает слот (старый владелец
теряет номер, `setStationHotkey` возвращает прежний id для тоста).
`wallpaper` при загрузке проверяется по объединённому списку пресетов и своих
фонов: неизвестный id сбрасывается в `""` (без фона). `backgrounds` при
`hydrate` фильтруется: только `http(s)`, без дублей по URL, не больше
`config.limits.backgrounds`, id не конфликтует с пресетами.
`recent` при `hydrate` фильтруется: только id существующих станций, без дублей,
не больше `config.limits.recent` (20), нечисловой/отрицательный `at` становится
`0`; строковые элементы принимаются как `{ id, at: 0 }`, мусор отбрасывается.
`mergeImport` мапит связи пропущенных дублей через `findMergeTarget(fileStation,
localStations)` — единое правило для `mergeImport` и `previewImport`: дубль —
это станция из файла, совпавшая с локальной по имени (без учёта регистра) или
любому URL; совпадение по имени сильнее. Цель связей — совпавшая по имени
станция; при отсутствии соответствия по имени — совпавшая по URL; если имя
и URL указывают на разные станции (конфликт), связи отбрасываются, ничего
не перезаписывается. Несмэпленная связь (нет записи в карте) используется
как есть. Связи дубля: `favorites` (★), `groups[].stationIds` (группа),
`recent`; у новых станций входной id мапится на фактически созданный.
Объединяется с текущей историей по `id`, сортируется по `at` (новые первыми)
и обрезается до лимита; в `counts` добавлен `recent` — число новых записей.
В v1-файлах поля `recent` нет — история пустая. После `hydrate` плеер получает
`playback.stationId = recent[0]?.id` (или `null`), `status: "idle"`, `url: ""`,
`isPlaying: false` — последняя станция видна наготове, но звук не запускается.
Нажатие ▶/`Space` вызывает `playStation` с `urlIndex: 0`.

`eq.customPresets` при `hydrate`: имена нормализуются до
`config.limits.eqPresetNameLength` (24), дубли имён и имена встроенных пресетов
(ключи и подписи, без учёта регистра) пропускаются, невалидный/занятый `id`
заменяется на `my-<slug>` с суффиксом, полосы приводятся к 10 числам −20…+20
(нечисловые — 0), записей не больше `config.limits.eqCustomPresets` (20).
`preamp` каждого пресета и `eq.preamp` валидируются `normalizeEqPreamp`
(нечисловое/вне −12…0 → 0; старые пресеты без поля получают 0).
`eq.preset` при загрузке может быть ключом встроенного пресета, `id` своего
пресета или `"custom"`; неизвестный откатывается к совпадению полос или
`"custom"`. `saveEqPreset(name)`: одноимённый свой пресет обновляется
(`updated:true`, включая `preamp`), имя встроенного (`Бас`/`bass`/…), пустое
имя и лимит дают `{ok:false, errors}`; `applyEqPreset`: встроенный пресет
предусиление не трогает (остаётся текущим), свой — восстанавливает
сохранённое; `removeEqPreset(id)` снимает только свои пресеты, если
удалён активный — `eqPreset` становится совпавшим встроенным или `"custom"`.
В `mergeImport` пресеты не смешиваются: режим `merge` оставляет текущие
настройки звука, `replace` берёт их из файла.

Отдельный ключ автопроверки — `multiradio:autocheck:v1`:
`{ v: 1, stations: { [id]: { sig, at } } }`, где `sig` — подпись источников
(`url|bitrate`, по строке на источник). Станция проверяется автоматически
только при отсутствии/устаревании подписи (§10). Ключ чистится от удалённых
станций и ограничен `config.health.autocheckLimit`.

`miniMode` — режим визуализации потока в плеере; при загрузке проверяется по
`MR.config.miniVisualizerModes`, неизвестное значение откатывается к `wave`.

`bufferEnabled`/`bufferMinutes` — «машина времени». Длительность проверяется по
`MR.config.timemachine.options` (`[1, 2, 3, 5, 10]`), иначе берётся
`defaultMinutes = 3`. Выключение освобождает PCM, скрывает ползунок и LIVE.

`hydrate(data)` понимает v1: `volume`, `equalizer[]`, `favorites`, `groups`,
`stationGroups` (маппинг → membership), `stations`. Станции старого формата
(`primary`/`fallbacks` + общий `bitrate`) нормализуются в `sources`: общий
битрейт проставляется каждой ссылке, дубли и невалидные URL отбрасываются.
Сохранение — debounce 300 мс; `saveNow()` — немедленно.

Статистика прослушивания хранится отдельным ключом `multiradio:stats:v1`:
`{ totalSeconds, stations: { id: { seconds, lastAt } }, genres: { name: seconds },
days: { "YYYY-MM-DD": seconds } }` (`days` — необязательное поле, локальная
дата, отрезок через полночь делится между днями; старые хранилища совместимы).
`reset()` при играющем радио продолжает отсчёт с нуля; удалённые станции
вычищаются из `stations` по событию `stations` — но срез их счётчика живёт
в памяти (`stashes`) для возврата при отмене удаления: `restoreDeleted(id)`
возвращает счётчик без удвоения, `reset()` стирает срезы (после сброса
«Вернуть» не воскрешает старые цифры), срез одноразовый и не переживает
перезагрузку (D8). `dispose()` снимает
подписки стора и слушатели документа, поэтому повторный `init()` не удваивает учёт.
В экспорт/импорт настроек она не входит; сбрасывается командой `stats:reset`.
`MR.stats.toJson(now?)`/`toCsv()` отдают полные данные по станциям (id, name,
genre, emoji, seconds, lastAt), genres, totalSeconds и `days`; CSV экранирует
кавычки, запятые и переводы строк. В `ui.perfMode` экспорт заблокирован тостом.
Импорт своей статистики (S4): `MR.stats.importFromData(data)` — замена
текущих цифр без сложения (повторная загрузка не удваивает), перед
применением `describeImportData(data)` показывает период/дни/время для
подтверждения `MR.modal.confirm`; старый экспорт без `days` принимается,
неверные даты отбрасываются по календарю, неизвестные станции не роняют
импорт; в `ui.perfMode` импорт запрещён. Точка входа UI — команды
`stats:export-daily-csv` и `stats:import-stats` (кнопки в панели «Статистика»,
`ui/stats.js`).

---

## 6. Команды (шина действий)

Кнопка: `<button type="button" data-command="domain:action" data-...>...</button>`.
Обработчик регистрируется в `init()` профильного UI-модуля:
`MR.commands.register('domain:action', fn)`, аргумент — `{source, dataset, event}`.

| Команда | Где обработчик |
|---|---|
| `view:stations`, `view:favorites`, `view:equalizer`, `view:recordings` | `ui/views.js` (в «Пультах» маршрутизирует через `MR.pultUI.openView` в категории библиотеки и собственные панели, в «Карточках» — вкладки) |
| `station:add` | `ui/station-form.js` |
| `station:edit`, `station:play`, `station:favorite`, `station:assign-hotkey`, `filter:working`, `filter:recent`, `recent:clear`, `stations:view` | `ui/stations.js` (`station:assign-hotkey` — кнопка ⌗ в строке: меню назначения цифры 1–9, F15) |
| `station:repair` | `ui/station-repair.js` (кнопка `#st-repair` в форме станции) |
| `station:share` | `services/share.js` (кнопка в форме станции и 🔗 в строке списка) |
| `group:create`, `group:edit`, `group:delete`, `group:filter`, `group:clear-filter`, `group:remove-station`, `group:toggle` | `ui/groups.js` |
| `group:share` | `ui/groups.js` (через `MR.share`) |
| `background:select`, `background:clear`, `background:add-url`, `background:remove` | `ui/settings.js` |
| `background:share` | `services/share.js` |
| `search:open` | `ui/station-search.js` |
| `playback:toggle`, `playback:stop`, `playback:next`, `playback:prev`, `playback:random`, `playback:mute`, `player:favorite` | `ui/player.js` |
| `eq:reset`, `eq:save-preset`, `eq:save-preset-confirm`, `eq:save-preset-cancel`, `eq:compat-reset` (B21: сброс режима совместимости из шапки EQ — `#eq-compat-reset`/`#pult-eq-compat-reset`, гейт compatMode) | `ui/equalizer.js` |
| `health:check` | `ui/info.js` |
| `timer:start`, `timer:cancel` | `ui/sleep-timer.js` |
| `search:voice` | `ui/voice-search.js` |
| `stats:open`, `stats:reset`, `stats:export-json`, `stats:export-csv`, `stats:export-daily-csv`, `stats:import-stats` | `ui/stats.js` |
| `ui:theme` | `ui/theme.js` |
| `record:toggle` | `ui/recorder.js` |
| `recordings:clear` | `ui/recordings.js` |
| `settings:open`, `settings:open-legacy`, `settings:export`, `settings:import`, `settings:reset`, `settings:restore-stations`, `settings:restore-backup`, `playlist:export`, `playlist:export-xspf` | `ui/settings.js` (в «Пультах» `settings:open` открывает собственные настройки; `settings:open-legacy` — старое окно) |
| `timemachine:export`, `timemachine:clip` | `ui/timemachine.js` (кнопки `#timemachine-export` и `#timemachine-clip` в плеере; `clip` включает/выключает режим выбора фрагмента F3) |
| `ui:toggle-bg`, `ui:mode`, `ui:mini-mode`, `ui:viz-mode` | `visualizer/index.js` (в «Пультах» `ui:toggle-bg`/`ui:mode` скрыты, фоновая визуализация и `viz-mode` не работают, полоса потока рисуется в `#pult-wave`) |
| `ui:panel-opacity` | `ui/panels.js` |
| `ui:perf-mode` | `ui/performance.js` |
| `pult:show-all`, `pult:clear-search` | `ui/pult/index.js` (действия пустого состояния таблицы «Пульта»: вернуться ко всем станциям / сбросить поиск и фильтр) |
| `ui:pip` | `ui/pip.js` (плавающий мини-плеер поверх других окон, Document PiP; также пункт «Плавающий мини-плеер» в меню «Вид»; без API скрыт, `toggle()` — no-op с info-тостом) |
| `ui:command-palette` | `ui/command-palette.js` (палитра команд и станций; также `Ctrl/⌘+K` и «Данные → Командная палитра») |
| `shortcuts:open` | `ui/shortcuts.js` (окно «Горячие клавиши»; также `?`/`F1`) |

Новую команду регистрировать **до** первого клика (в `init()`), иначе
`commands.run` напишет warning.

### 6.1 Шпаргалка вызовов (не открывать модули ради этого)

```js
// Уведомление
MR.toast.success("Готово.", { timeout: 2600 });
MR.store.emit("notice", { level: "warning", message: "Текст" });

// Подтверждение (Promise<boolean>)
const ok = await MR.modal.confirm({
  title: "Удалить?", message: "Текст", confirmLabel: "Удалить",
  cancelLabel: "Отмена", danger: true,
});

// Модалки и формы
MR.modal.open("#modal-settings", { initialFocus: "#setting-bg" });
MR.modal.close("#modal-settings");
MR.stationForm.open({ mode: "edit", stationId: "fip" });
MR.groupsUI.openEditor(groupId);          // null → создание
MR.commands.run("view:equalizer");

// Фоны: пресеты + свои, выбор и ссылка
const list = MR.store.listBackgrounds();          // [{..., builtin}]
MR.store.setWallpaper("aurora");                  // "" — без фона
const bg = MR.store.listBackgrounds().find(function (b) { return !b.builtin; });
if (bg) MR.share.openBackgroundLink(bg.id);

// Подписка и ручная отрисовка
const off = MR.store.on("groups", () => render());
const row = MR.dom.el("li", { class: "station-row" },
  MR.dom.el("button", { type: "button", text: "Play" }),
  MR.dom.el("span", { text: "хвост" })
);
document.querySelector("#stations-list").appendChild(row);
```

---

## 7. DOM- и CSS-контракт

Разметка — `index.html` (≈1400 строк). Часто используемые id:

```text
Шапка:    app-header, main-nav, nav-toggle, viz-toggle, theme-toggle,
          theme-icon, perf-badge, sleep-timer, sleep-timer-label, network-badge,
          network-badge-text, stream-status
Прогресс: health-progress (в конце body, fixed внизу экрана), health-progress-fill,
          health-progress-label
PiP:      view-pip-toggle (кнопка «Плавающий мини-плеер» в меню «Вид»; в PiP-окне —
          свои id: pip-station, pip-genre, pip-emoji, pip-status, pip-play,
          pip-play-icon, pip-next, pip-mute, pip-mute-icon, pip-volume,
          pip-volume-value — живут в чужом документе, не ищутся из main-окна)
Плеер:    station-name, station-genre, station-bitrate-chip, station-source-chip,
          player-favorite-btn, player-favorite-icon, player-favorite-label,
          record-chip, player-art-emoji, play-pause-btn, play-pause-icon, stop-btn,
          prev-btn, next-btn, record-btn, volume, volume-value, mute-btn, mute-icon,
          mini-canvas, mini-hint, timemachine, timemachine-live, timemachine-lag,
          timemachine-export, timemachine-clip, timemachine-clip-layer,
          timemachine-clip-range, timemachine-clip-start, timemachine-clip-end,
          timemachine-clip-label
Вкладки:  tab-stations, tab-favorites, tab-equalizer, tab-recordings,
          panel-stations, panel-favorites, panel-equalizer, panel-recordings,
          stations-search, voice-search-btn, voice-live, filter-working,
          filter-recent, filter-recent-clear, group-filter-chip, group-filter-name,
          stations-count, stations-list, stations-empty, favorites-list,
          favorites-empty, eq-presets, eq-preamp, eq-preamp-value, eq-controls, eq-hint, eq-save-preset,
          eq-save-row, eq-preset-name, eq-preset-save, eq-preset-cancel, eq-preset-error,
          recordings-usage, recordings-count, recordings-list, recordings-empty,
          recordings-loading, recordings-fallback, recordings-clear,
          rec-search, rec-sort, rec-found
Группы:   groups-list, groups-empty, groups-search, modal-group, group-form,
          group-modal-title,
          group-modal-subtitle, gr-name, group-station-options, group-submit,
          group-delete, group-form-error, group-share
Станция:  modal-station, station-form, station-modal-title, station-modal-subtitle,
          st-name, st-emoji, st-genre, st-sources, st-add-source, st-repair,
          bitrate-options, st-group, station-submit, station-delete, station-share,
          station-form-error
Ремонт:   modal-repair, repair-modal-title, repair-modal-subtitle, repair-hint,
          repair-replace, repair-replace-label, repair-old, repair-status,
          repair-list, repair-submit
Поиск:    modal-search, search-modal-title, search-query, search-country,
          search-genre, search-language, search-count, search-status,
          search-recheck, search-clear, search-error, search-results, search-empty
Статистика: modal-stats, stats-modal-title, stats-total, stats-export-json,
          stats-export-csv, stats-stations, stats-genres, stats-empty,
          stats-heatmap, stats-heatmap-title, stats-heat-canvas-wrap,
          stats-heat-canvas (tabindex="0", role="grid"), stats-heatmap-empty,
          stats-heatmap-legend, stats-heatmap-detail (aria-live="polite"),
          stats-summary, stats-period-7/30/all, stats-summary-metrics/compare/
          coverage/genres/genres-empty/stations/stations-empty
Настройки: modal-settings, setting-layout (U3: cards/console),
          setting-bg, setting-mode, setting-panel-opacity,
          setting-perf-mode, setting-compat,
          setting-buffer, setting-buffer-minutes, setting-auto-health, import-file,
          restore-backup, settings-version, settings-storage,
          bg-gallery, bg-url, bg-name, bg-hint
Поделиться: modal-share, share-title, share-subtitle, share-preview, share-warning,
          share-link-row, share-link, share-hint, share-qr, share-qr-canvas,
          share-copy, share-add, share-cancel
Пульт:    pult-root, pult-topbar, pult-menubar, pult-menu-mobile, pult-sidebar,
          pult-sidebar-toggle, pult-sidebar-close, pult-sidebar-scrim,
          pult-count-all/favorites/recent, pult-groups, pult-main, pult-heading,
          pult-heading-meta, pult-search, pult-search-clear, pult-working,
          pult-table, pult-table-head, pult-stations, pult-empty,
          pult-empty-title, pult-empty-text, pult-empty-action,
          pult-player, pult-station, pult-meta, pult-track, pult-play,
          pult-play-icon, pult-record, pult-wave, pult-mute, pult-volume,
          pult-volume-value, pult-status, pult-net, pult-net-dot,
          pult-playback-status, pult-bitrate, pult-count, pult-check,
          pult-check-text, pult-sleep, pult-rec,
          pult-info, pult-clock, pult-menu, pult-theme,
          pult-settings-modal, pult-settings-tabs, pult-settings-content,
          pult-settings-extra, pult-panel-modal, pult-panel-body,
          pult-panel-title, pult-panel-subtitle, pult-panel-actions,
          pult-ge-container, pult-ge-name, pult-ge-error, pult-ge-body,
          pult-ge-save, pult-ge-cancel, pult-ge-delete, pult-ge-count,
          pult-panel-layer, pult-layer-title, pult-layer-subtitle,
          pult-layer-body, pult-layer-actions (слой B03, создаётся JS)
Прочее:   modal-confirm, confirm-title, confirm-message, confirm-ok, confirm-cancel,
          modal-import, import-title, import-warning, import-merge, import-replace,
          import-cancel, import-drop, info-card (панель «Источники и сеть»,
          переносится в Пульт), info-connection, info-connection-state,
          info-source, info-bitrate, info-sources,
          info-playback, info-health, recheck-btn, recheck-label,
          bg-visualizer, bg-canvas, bg-wallpaper, uptime, toast-region,
          modal-palette, palette-title, palette-input, palette-list,
          palette-empty, palette-close,
          modal-shortcuts, shortcuts-title, shortcuts-close
```

Полный список: `grep 'id="' index.html`. ID — контракт: если переименовываешь,
ищи `grep '#id' js/`.

**Раскладка:** `.content-main` — вкладки «Станции/Избранные/Эквалайзер/Записи»
и «Источники и сеть»; `.content-side` — «Быстрые действия» (Станция → Поиск →
Статистика → Настройки), под ними «Группы станций». Статистика и поиск — модальные
панели, не сайдбар. Отдельной панели визуализации нет: режимы и фон — в меню
«Вид» и в настройках. Меню «Вид» — компактный поповер (≈344 px). Порядок:
1) строка-переключатель «Фоновая визуализация» (`ui:toggle-bg`) — первая,
   без заголовка «Фон»; 2) плитка 3×2 «Режим визуализации» (`ui:mode`);
3) ряд «Полоса потока» (`ui:mini-mode`); 4) ряд «Панели» (`ui:panel-opacity`);
5) после разделителя — «Производительный режим» (`ui:perf-mode`);
6) после второго разделителя — «Плавающий мини-плеер» (`ui:pip`, Document PiP,
   скрыт без API).

**«Пульт» (U3, `html[data-layout="console"]`).** Отдельное представление
`#pult-root`; старые `.app-header`/`.app-container`/`.app-footer` скрыты CSS,
но остаются в DOM. Включается через `ui.layout` (переключатель — в настройках
«Карточек» и в собственных настройках). В этой компоновке:

- `#pult-topbar` — своя тонкая строка: бренд, меню «Пульт / Вид / Плеер /
  Библиотека / Справка» и переключатель темы (`#pult-theme`, как кнопка в
  шапке — ровно 2 режима dark ↔ light, две SVG-иконки: `moon` — тёмная,
  `theme` — светлая; при `auto` из настроек показывается фактическая тема,
  обновляется в `ui/theme.js` через `MR.pultIcons.set`). Кнопки
  настроек в топбаре НЕТ — дубль (B8): настройки открываются из левой
  панели (`data-pult-open="settings"` в `#pult-sidebar`) и из меню
  «Пульт → Настройки пульта…». На ≤900 px меню сворачивается в
  `#pult-menu-mobile`, `#pult-sidebar-toggle` открывает библиотеку
  (обе кнопки `.pult-topbar__mobile` скрыты на десктопе — справа только
  кнопка темы).
- `#pult-sidebar` — «Все станции / Избранные / Недавние» (`data-pult-category`),
  группы `#pult-groups` (клик — фильтр, карандаш — `group:edit`), ссылки
  «Эквалайзер / Записи / Статистика / Настройки» (`data-pult-open`).
- `#pult-main` — заголовок, `#pult-search`, фильтр «Только рабочие», поиск по
  каталогам и случайная станция; таблица `#pult-table` с `thead`/`tbody`,
  сортировка по колонкам (`data-pult-sort`), звёзды (`data-pult-favorite`),
  меню строки (`data-pult-row-menu`). Перетаскивания строк нет; сортировка и
  действия таблицы сохраняют фокус. Пустое состояние `#pult-empty` имеет
  действие `#pult-empty-action` (`station:add` / `pult:show-all` /
  `pult:clear-search`).
- `#pult-player` — закреплённый плеер: станция/жанр/трек, транспорт, запись,
  `#pult-wave` (canvas), громкость; волну рисует единственный rAF-цикл
  `visualizer/index.js` через `MR.pultUI.drawWave`. B12: высота 93px
  (1.5× от прежних 62px; 132px ≤900px, 123px ≤600px), фон — акцентная
  поверхность `color-mix(--pult-accent 22%, --pult-bg)`, без свечения,
  элементы плеера перекрашены под акцентный фон (трек/волна/ползунок —
  `--pult-accent-ink`, play — «чернильная» кнопка на акцентном фоне).
- `#pult-status` — сеть, статус плеера, битрейт, число станций, индикатор
  проверки станций (`#pult-check` + `#pult-check-text`, №1: пульсирующая
  точка и «Проверка X/Y»/«Проверено N станций» вместо fixed-полосы),
  таймер сна (`#pult-sleep`, «Сон MM:SS»/«Затухание…», обновляется сразу
  по событию стора `ui` из `sleep-timer.js`, не только своим секундным
  интервалом), REC, источники (`#pult-info` → контентный слой
  «Источники и сеть» B03, узел `#info-card` из разметки «Карточек»
  переносится в слой) и часы.
- `#pult-panel-layer` (B03) — контентный слой, который JS создаёт в
  `#pult-main` по запросу `MR.pultUI.openPanel({id, title, subtitle, mount,
  onClose, closable})`. Открывшись, он скрывает шапку/таблицу/пустое
  состояние классом `.pult-main--layered` и занимает всю область
  `#pult-main`, но НЕ накрывает `#pult-player`/`#pult-status` — они
  остаются видимыми и кликабельными (отличие от модалки
  `#pult-panel-modal`). `#pult-info` открывает слой «Источники и сеть»:
  `#info-card` физически переносится в `.pult-layer__body` и возвращается
  на место при закрытии (Esc, «Назад», переход в категорию/группу,
  perfMode, `dispose`). `#info-card` в слое Пульта переоформлен в стиль
  «Пульта» (№3): селектор `html[data-layout="console"] .pult-layer__body
  #info-card` снимает карточные радиус/фон/кромку/тень/blur и `::before`,
  внутренние `.info-grid/.info-row/.info-source/.info-source__mark` идут
  токенами `--pult-*` с углами 2px; в «Карточках» узел остаётся `.card`.
  Тест: `tests/pult-info-style.test.js` (14 проверок). Повторный вызов
  с тем же `id` переиспользует слой
  и не зовёт `mount` повторно. Тосты в «Пульте» всплывают над плеером и
  статусом (`--pult-player-offset`/`--pult-status-offset` в pult.css:
  72/23px базово, 98/23 на ≤900px, 92/23 на ≤600px), а мобильный оверлей
  библиотеки (`z-index` 1000/950 для scrim) выше тостов.
- `#pult-menu` — верхние меню и меню строки `⋯` (воспроизведение, ★, правка,
  ссылка, радиокнопка, «Переместить в группу»); «Вид → Панели» и «Вид → Фон…»
  показывают/скрывают панели и открывают вкладку фона. Все строки пользователя
  строятся `dom.el`/`textContent`.
- `#pult-settings-modal` — модалка-фолбэк настроек «Пульта» (B04: основной
  путь — контентный слой `#pult-panel-layer` id `"settings"` через
  `MR.pultUI.openSettings`; вкладки/контент строятся JS в `.pult-settings`
  и переносятся в слой `mountInto`, модалка открывается только при
  недоступном слое). «Фон» переносит общий раздел `#bg-gallery`;
  «Дополнительные настройки…» — `settings:open-legacy`.
- Поиск станций в «Пуль» (B10, №24) открывается контентным слоем
  `MR.pultUI.openPanel({id:"search"})`: `.modal__panel` из `#modal-search`
  физически переносится в `.pult-layer__body` с классом `pult-search-panel`
  и раскрывается на всю область слоя (`html[data-layout="console"]
  .pult-layer__body .pult-search-panel` — селектор специфичнее модального
  ограничения `min(94vw, 760px)`; `width: 100%`, без max-height, шапка
  модалки скрыта). Фильтры — один ряд из 4 `minmax`-колонок; вид «плитками» —
  `repeat(auto-fill, minmax(240px, 1fr))` (≤760px — 210px, ≤430px — одна
  колонка), число карточек в ряду считается динамически, фиксированного
  `repeat(N,…)` нет. В «Карточках» и при недоступном слое — прежняя модалка
  без изменений. Тест: `tests/ui-search-panel.test.js`.
- Общие панели (`#panel-equalizer`, `#panel-recordings`, `#info-card`) по
  запросу временно переносятся в `#pult-panel-modal` и возвращаются на место.
- Только визуализация полосы потока и фон: фоновая визуализация и полноэкранный
  `viz-mode` запрещены (`showBackground()` false, `V`/`ui:viz-mode` дают
  info-тост), фон-обои остаётся. Звук, стор, команды и сервисы — общие.
- `ui.perfMode` в «Пультах»: `.pult--perf` скрывает библиотеку, поиск/тулбар и
  запись, заголовок становится «Избранные», таблица через `getVisibleStations`
  показывает только ★; пустое состояние — «В избранном пусто» без кнопки.
- Общая командная палитра в «Пультах» рисует SVG-иконки
  (`MR.pultIcons.forCommand`), а команды `view:*`/`settings:open` через
  `MR.pultUI.openView`/`openSettings` открывают категории, панели и собственные
  настройки; `/` фокусирует `#pult-search`. В справке скрыты пункты, которых
  в «Пультах» нет (V-режим и перестановка строк).
- На ≤900 px библиотека — фиксированный оверлей (`.pult--sidebar-open`,
  `#pult-sidebar-scrim`, фону `inert` у топбара/таблицы/плеера/статуса, Tab
  зациклен, Esc и выбор закрывают, фокус возвращается на
  `#pult-sidebar-toggle`).

**Адаптив «Пульта»:** 900 px — библиотека-оверлей, меню в `#pult-menu-mobile`,
плеер в две строки; 760 px — скрыты колонки «Жанр»/«Битрейт», тулбар
переносится, кнопки строки всегда видны; 600 px — скрыт текст бренда, плеер
компактнее, скрыт битрейт в строке состояния, вкладки настроек горизонтальные;
420 px — скрыт счётчик станций, статус воспроизведения обрезается. Горизонтального
скролла нет (`scrollbar-gutter: auto`).

**Состояния бейджей:** `[data-state]` на `.badge`: `pending|online|restricted|offline`
(сеть), `idle|connecting|buffering|playing|paused|error|blocked` (плеер).

**Ключевые CSS-классы:**

| Блок | Классы |
|---|---|
| Каркас | `.app-header`, `.header-inner`, `.brand`, `.main-nav`, `.nav-group`, `.nav-btn`, `.nav-menu`, `.nav-item`, `.header-meta`, `.nav-toggle` |
| Прогресс | `.health-progress` (fixed внизу экрана, см. §1 B1), `.is-active`, `.health-progress__track`, `__fill`, `__label` |
| Карточки | `.card`, `.content-grid`, `.content-main`, `.content-side`, `.section-head`, `.section-title` |
| Кнопки | `.btn`, `.btn-primary`, `.btn-outline`, `.btn-ghost`, `.btn-danger`, `.btn-sm`, `.icon-btn`, `.icon-btn--sm` |
| Тайм-машина | `.timemachine` (ползунок, `--clipping` — режим фрагмента), `.timemachine-live`, `.timemachine-lag`, `.timemachine-export`, `.timemachine-clip[aria-pressed]`, `.timemachine-clip-layer` (слой выбора поверх шкалы), `.timemachine-clip-range` (подсветка диапазона), `.timemachine-clip-handle--start/--end` (ручки), `.timemachine-clip-label` (подпись «Фрагмент: −1:20 … −0:45 (35 с)») |
| Станции | `.view-tabs`, `.view-tab`, `.toolbar`, `.view-switch`, `.view-switch__btn[aria-pressed]`, `.stations-list`, `.stations-list--grid`, `.station-row`, `.is-active`, `.station-row__main/__body/__name/__meta/__actions`, `.hotkey-btn` (кнопка ⌗ — `station:assign-hotkey`, показывает «⌗N» у назначенной; отдельного бейджа `.station-row__hotkey` больше нет — B18), `.health-dot[data-health=online|fallback|offline|checking|unknown]` |
| EQ | `.eq-controls`, `.eq-band`, `.eq-band__slider`, `.eq-meter__fill`, `.eq-preamp-row` (P0: `__label/__slider/__value`, горизонтальная строка над полосами, не в `.eq-controls`), `.eq-preset[aria-pressed]`, `.eq-head__actions`, `.eq-save-row`, `.eq-preset-wrap`, `.eq-preset--custom`, `.eq-preset__remove` |
| Группы | `.group-card`, `.is-filtered`, `.is-expanded`, `.group-card__head/__toggle/__chev/__stations/__actions`, `.group-station`, `.groups-search`, `.groups-list.is-scrollable` |
| Модалки | `.modal`, `.modal__backdrop/__panel/__header/__body/__footer` |
| Формы | `.form`, `.form-grid`, `.field`, `.field--span2`, `.field__error`, `.input`, `.checklist`, `.check-item` |
| Источники | `.sources-list`, `.source-row`, `.source-row__url/__rate/__bitrate/__check/__remove/__error/__probe`, `#st-add-source`, `.info-sources`, `.info-sources__title/__list`, `.info-source`, `.is-best`, `.is-current` |
| Поиск станций | `.modal__panel--search`, `.search-filters`, `.search-filters__query`, `.search-toolbar`, `.search-count`, `.search-status`, `.search-recheck[.is-busy]` (`.search-recheck__icon/__label`), `.search-error`, `.search-results`, `.search-results--grid`, `.search-card`, `.search-card__name/__meta/__preview/__add/__add-group/__add-toggle`, `.search-add-menu`, `.search-add-menu__item/__label/__count/__check/__sep`, `.is-added`, `.search-skeleton` |
| Статистика | `.stats-panel`, `.stats-panel__head`, `.stats-panel__grid`, `.stats-total`, `.stats-block`, `.stats-block__title`, `.stats-list`, `.stats-row`, `.stats-bar`, `.stats-empty`, `.stats-heatmap`, `.stats-heat__*` (head, hint, wrap, canvas, empty, legend, legend-item, legend-swatch, legend-text, detail, detail-title, detail-row, detail-label, detail-value), `.stats-heat__legend-swatch--l0..l4` (уровни через `var(--accent-3)` и прозрачность), `.stats-heat__legend-swatch--off` (до учёта/будущее), `.stats-summary__*` (head, switch, period, metrics, metric, compare, coverage, genres, genres-empty, stations, station, station-btn, station-name, station-value) |
| Записи | `.recordings-*` (карточка, плеер, range, действия), `.recordings-toolbar` (панель поиска F12: `.rec-search`, `.rec-sort`, `#rec-found`), `.record-card__speed`, `.is-playing`, `#recordings-usage` (скрыт, пока нет `navigator.storage.estimate`; `textContent` «Занято: …») |
| Поделиться | `.share-*` (`share-preview`, `share-source`, `share-station`, `share-warning`, `.share-qr-canvas` — QR на белом фоне, `hidden` вне показа) |
| Подвал | `.app-footer`, `.footer-inner`, `.footer-meta`, `.footer-link` |
| Тосты | `.toast-region`, `.toast--success|error|warning|info`, `.toast__action` (кнопка действия) |
| Импорт | `.import-drop`, `.is-dragover` |
| Визуализация | `.bg-visualizer.is-hidden`, `.mini-visualizer`, `body.is-viz-mode`, `.nav-group--view`, `.viz-btn[aria-pressed]` |
| Фоны | `.bg-wallpaper`, `.bg-wallpaper.is-active`, `.bg-wallpaper__img`, `html.has-wallpaper`, `html[data-wallpaper]`, `.bg-gallery`, `.bg-tile[.is-active]`, `.bg-tile--default`, `.bg-tile__select/__preview/__name/__badge/__actions/__remove/__share`, `.bg-gallery__empty`, `.bg-custom`, `.bg-hint[.is-error]`, `.share-preview__image`, `.share-preview__swatches`, `.share-swatch` |
| Меню «Вид» | `.nav-menu--view`, `.view-section`, `.view-grid`, `.view-tile`, `.view-tile__ico/__label`, `.view-segments`, `.view-segment`, `.view-bg-toggle[aria-checked]`, `.view-perf-toggle[aria-checked]`, `.view-pip-toggle[aria-checked]` (U4: скрыт `hidden` без Document PiP API) |
| Пульт (U3) | `html[data-layout="console"]`, `#pult-root`, `.pult-topbar`, `.pult-menubar*`, `.pult-brand*`, `.pult-iconbtn`, `.pult-tree__item[.is-active]`, `.pult-group*`, `.pult-main*`, `.pult-heading*`, `.pult-toolbar`, `.pult-search*`, `.pult-toolbtn`, `.pult-table`, `.pult-th*`, `.pult-row*`, `.pult-col--*`, `.pult-empty*`, `.pult-player*`, `.pult-playbtn`, `.pult-status*`, `.pult-menu*`, `.pult-modal*`, `.pult-settings*`, `.pult-segmented*`, `.pult-checkbox*`, `.pult-accent*`, `.pult-background`, `.pult--no-sidebar/player/wave/status/groups`, `.pult--perf`, `.pult--sidebar-open`, `.pult-panel-layer` (B03), `.pult-main--layered`, `.pult-layer__head/__title/__subtitle/__back/__close/__body/__actions`; плюс скрытие старого экрана в `console` |
| Прозрачность | `html[data-panels="solid\|soft\|glass"]`, `--lvl-<уровень>-*` → `--panel-bg-a/--panel-bg-b/--panel-blur/--panel-filter`, `--sheet-*`, `--menu-*`, `--edge`/`--rim` |
| Громкость (колесо) | `.volume-control.is-wheeling`, `.volume-wheel-hint.is-visible` |
| Ремонт станции | `.sources-actions`, `.repair-hint`, `.repair-status`, `.repair-list`, `.repair-item`, `.repair-item__body/__head/__provider/__bitrate/__url/__state[data-state]`, `.repair-replace`, `.repair-old`, `.repair-old__item[.is-selected]`, `.repair-old__input/__body/__url/__bitrate` |
| Перетаскивание | `.reorder-ghost`, `--station/--group/--tile/--denied/--over-group`, `.reorder-ghost__float/__shadow/__card/__emoji/__body/__head/__name/__meta/__meta-text/__chip/__dot`, `.reorder-ghost__target[.is-current]`, `.reorder-gap[--grid]`, `.is-dragging`, `body.is-reordering`, `body.is-reordering--denied`, `body.is-reordering--over-group`, `.group-card.is-reorder-target[--current]` |
| Производительный режим | `body.is-perf-mode`, `html[data-perf="on"]`, `.perf-badge`, `.perf-badge__dot/__label`, `.view-perf-toggle`, `.perf-favorites-label` |
| Горячие клавиши | `#modal-shortcuts`, `.shortcuts-grid`, `.shortcuts-group`, `.shortcuts-group__title`, `.shortcuts-list`, `.shortcut-row`, `.kbd` |
| Командная палитра | `#modal-palette`, `.modal__panel--palette`, `.palette__header/__body/__input/__list/__empty`, `.palette-item[.is-active]`, `.palette-item__button/__icon/__body/__title/__hint/__kind` |

**CSS-файлы:** базовые токены (`--bg-0`, `--surface`, `--accent`, `--danger`,
`--radius-*`, `--header-height`) — только `base.css`. Не хардкодить цвета в
компонентах, если есть токен. Исключение: градиенты Canvas — они заданы
константами в `mini.js`/`background.js`.

Новые фичи держат стили в отдельных файлах: `panels.css` (прозрачность),
`nav-view.css` (меню «Вид»), `pult.css` («Пульт», U3), `repair.css`,
`reorder.css`, `performance.css`. Не переносить их правила в `components.css`
без причины — так проще мержить. `pult.css` подключается до
`performance.css`; его селекторы привязаны к `html[data-layout="console"]`,
а `#pult-root` и служебные классы «Пульта» скрыты в «Карточках».

**Темы:** `html[data-theme="light"]` переопределяет токены в `base.css` и
добавляет блок в конце каждого css-файла (компоненты, каркас, плеер, фон).
Новый компонент со своим `background` обязан получить пару в светлом блоке,
иначе он останется тёмным. Canvas в светлой теме инвертируется фильтром
(и фоновой `--bg-visualizer`, и мини `--mini-visualizer`: `invert(1)
hue-rotate(180deg)`). Выделение текста (`::selection`) и hover скроллбара
(`--scrollbar-thumb-hover`) в обеих темах идут через токены `base.css`
(`--selection-bg`/`--selection-ink`); статусные пары (`#fda4af`, `#f87171`,
`#fcd34d` — запись, голосовой поиск, предупреждение) обязаны иметь тёмные
светлые варианты (`--danger`/`--warning`) в светлом блоке своего файла.

**Прозрачность панелей и кромка.** Всё в `css/panels.css`, состояние — `ui.panelOpacity`
(`html[data-panels]`). Три независимых слоя:

1. **Кромка одинакова во всех режимах**: радиус 24px у `.card` и модалок, 20px у
   меню, 16px у тостов; волосяная рамка `--edge` (white 10.5% / в светлой теме
   11.5% тёмного), верхний внутренний блик `--rim` (white 8.5% / 94%) через
   `box-shadow: inset 0 1px 0` и мягкая рассеянная тень без цветного ореола.
   Цветная неоновая линия `.card::before` отключена — не возвращай. У прозрачных
   режимов кромка усилена: `soft` — 19%, `glass` — 24% (в светлой теме — тёмная
   рамка 19/23%).
2. **Три уровня** заданы один раз переменными `--lvl-<уровень>-*`
   (`solid` / `soft` / `glass`, `panel`/`sheet`/`menu` + `filter`; отдельный блок
   для светлой темы), а режим только раскладывает их по поверхностям
   (`--panel-*`, `--sheet-*`, `--menu-*`):
   - `solid` — плотные 0.985/0.995 без размытия;
   - `soft` — **прежнее «стекло»**: белая плёнка 6% → 2% тёмного,
     `blur(36px) saturate(175%) brightness(0.7)` (фон темнеет вместо плотной
     заливки), панель заметно просвечивает;
   - `glass` — **новый, ещё менее матовый** уровень: плёнка 2.5% → 7.5%
     затемнения, `blur(3px) saturate(160%) brightness(0.7)` — размытия почти нет,
     панель читается как прозрачная плёнка поверх фона; контраст держат
     затемнение, усиленная кромка и `text-shadow`. В светлой теме —
     `blur(2px) saturate(160%) brightness(1.02)`.

3. **Меню, тосты и модалки не имеют своих значений**: они берут уровень на шаг
   плотнее текущего режима — `solid → solid`, `soft → solid`, `glass → soft`
   (`--menu-*`/`--sheet-*` ссылаются на `--lvl-*` соседа). Поэтому выпадающее
   меню никогда не бывает прозрачнее панели, над которой открылось. Не задавай
   меню и модалкам собственную альфу — именно так возникал баг «меню прозрачнее
   панели».

Не убирай `text-shadow` у `soft`/`glass` (и `--text-muted/--text-dim` в светлой
теме): на светлом спектре текст иначе теряет контраст. На экранах ≤720px
`--panel-blur` переопределяется в media-блоке: `soft` — 24px, `glass` — 18px,
меню/модалки — 26px. У `glass` это единственное место, где мобильный blur больше
десктопного (3px): если размытие на узких экранах не нужно, правь media-блок,
а не уровень.

**Адаптив:** 1080px — мобильное меню; 980px — одна колонка; 720px — компактный
плеер; 520px — скрыт сетевой бейдж. У «Пульта» свои пороги: 900px — библиотека
становится оверлеем и меню уходит в `#pult-menu-mobile`; 760px — скрыты колонки
«Жанр»/«Битрейт»; 600px — без подписи бренда и без битрейта в строке состояния;
420px — без счётчика станций.

---

## 8. Аудио: как устроено и что не сломать

```
<audio> → MediaElementSource → Gain(volume) → Gain(preamp, P0) → BiquadFilter ×10 → Analyser → destination
```

- `ensureGraph()` создаёт `AudioContext` и граф **лениво**, при первом play
  (браузер требует жест). Внутри выставляется `audioEl.crossOrigin = "anonymous"`
  **до** первой загрузки — иначе Web Audio не получит данные.
- `createMediaElementSource` можно вызвать для элемента только один раз.
  Поэтому режим совместимости **пересоздаёт** `<audio>` и закрывает контекст.
- Порядок источников: `store.getPlaybackSources()` сортирует их по убыванию
  битрейта (при равенстве — как введены); `playback.urlIndex` — позиция в этом
  порядке, `playback.bitrate` — битрейт текущего источника. Таймаут
  подключения — 12 с; пауза перед резервом — 0.7 с.
- **Сторож зависания** (`stallTimer`, `config.audio.stallTimeoutMs = 15000`):
  `onWaiting()` при статусе `playing` переводит в `buffering` и запускает
  таймер; если через 15 с `onPlaying()` не пришёл, `tryNext()` пробует
  следующий источник с причиной «поток перестал отвечать». `onPlaying()`,
  `tryNext()`, `playStation()`, `pause()`, `stop()`, `onEnded()`, `dispose()`
  и удаление станции снимают таймер; не запускай его для `connecting` — там
  уже работает `connectTimer`.
- **Гейт живости (B6) — проверка «currentTime-гейт перед остановкой».**
  Сигналы `waiting`/`stalled`/`error` при звучавшем эфире (`playing`/
  `buffering`) обрабатываются НЕ немедленно: `gateLiveness()` взводит
  `livenessTimer` на `config.audio.livenessGraceMs` (3 с) и снимает базу
  `audioEl.currentTime`. Когда окно истекло, позиция сверяется с базой:
  продвинулась ≥ `livenessMinAdvanceSec` (0.1 с) — данные идут, звук жив,
  сигнал подавлен (статус остаётся `playing`, сторож не взводится,
  `tryNext` не вызывается); не продвинулась — штатная обработка (`buffering` +
  сторож / `tryNext`), как до B6. Прослушиватель `timeupdate`
  (`onTimeUpdate`) помнит последнюю позицию (`lastKnownTime`) и, если
  позиция пошла при статусе `buffering`, возвращает `playing` без события
  `playing` от браузера (снимает `stallTimer`/`livenessTimer`). Колбэк
  `stallTimer` повторно проверяет позицию с момента взвода — транзиентные
  `waiting`→`playing` на живом буфере не выбивают резерв. Позиция гейта
  сбрасывается в `clearLivenessTimer()` (`playStation`/`tryNext`/`pause`/
  `stop`/`onEnded`/`cancelPendingStart`/`onPlaying`/`dispose`/
  `destroyElement`/idle-сброс) и защищена сверкой `currentToken`/`stationId`
  от позднего решения после смены источника. Гейт НЕ применяется к
  connect-фазе (`connecting`/`blocked`/`paused`): там звука ещё не было,
  работает `connectTimer`; `error` при живом статусе гейтится так же —
  браузер мог бросить error по сетевому сбою сегмента, а звук продолжает
  идти из буфера.
- Если все адреса не загрузились и Web Audio включён — включается
  `ui.compatMode`: прямой звук без анализа, EQ/спектр отключаются.
  Повтор с первого URL; если и там ошибка — `playback.status='error'`.
- **Предусиление EQ (P0)** — отдельный `GainNode` **перед** цепочкой
  `BiquadFilter` (после Gain громкости), а не умножение в общий выходной
  gain: громкость (и затухание таймера сна через `fadeFactor`) живут в своей
  точке графа, а preamp гасит сигнал до полос, где усиленные полосы могли бы
  клиппировать. Значение — `state.eqPreamp` (−12…0 дБ), линейный множитель
  `10^(dB/20)`, применяется в `applyEq()` по событию `eq` (`setTargetAtTime`
  с тем же сглаживанием 0.03, что и полосы). В compat-режиме не действует
  (как и EQ). `createPCMTap` по-прежнему ответвляется от `sourceNode` до
  GainNode — буфер «машины времени» пишет неослабленный живой эфир.
- В compat-режиме громкость применяется к `audioEl.volume`, в обычном — к GainNode.
- **Сброс в `idle`** (удаление станции, `hydrate`, импорт/сброс настроек)
  останавливает звук при `intendedPlaying` независимо от `stationId`:
  слушатель `playback` проверяет `status === "idle" && !isPlaying`. После
  появления `recent` плеер может законно иметь `stationId` последней станции
  при `idle` (после hydrate), поэтому не сужай условие до `stationId === null` —
  иначе старый поток продолжит играть поверх нового состояния.
- **Отложенные переключения** (`retryTimer`, `clearRetryTimer`) — один таймер на
  `tryNext` (пауза `retryDelayMs`) и перезапуск после compat (250 мс). Он
  отменяется в `playStation`/`pause`/`stop`/`onEnded`/`dispose` и сверяет
  `currentToken`, поэтому старый таймер не перебьёт новый выбор пользователя.
  **Отмена по таймеру сна:** `cancelPendingStart()` при истечении таймера в
  статусах `connecting`/`error` снимает connect-фазу (`connectTimer`,
  `stallTimer`), `retryTimer`, `reconnectTimer` и online-retry, сбрасывает
  `intendedPlaying`/`currentToken`, переводит `playback` в `idle` и снимает
  `src` элемента — поздний `onPlaying`, сработавший `retryTimer` или
  вернувшаяся сеть тишину не нарушают (до ручного ▶). Играющий эфир и пауза
  не считаются «незавершённым запуском» (возвращают `false` и ничего не
  трогают — их останавливают штатные `pause`/`stop`, затухание не отменяется);
  новый `playStation` сбрасывает все отмены. `applyCompatMode(false)`
  (ручное выключение compat) сбрасывает `graphFailed`
  и `noticeShown` — после этого `ensureGraph()` снова пробует собрать граф.
  Возобновление с паузы (`toggle()` в `paused`) ставит `connecting`, запускает
  `startConnectTimer` и `resumeContext`; `waiting` при `connecting`/`paused`
  переводит в `buffering` и включает сторож зависания — поток не залипает в
  паузе при отсутствии ответа.
- `state.playback.sourceLabel` — «320 kbps · лучший источник» / «128 kbps · резерв N из M».
- `toggle()`: играет → pause; пауза с загруженным src → resume;
  ошибка → повтор с `urlIndex=0`. Если после загрузки `stationId` уже выбран
  из `recent`, но статус `idle` и src пуст — `toggle()` запускает эту станцию
  с `urlIndex=0` (автозапуска при `hydrate` нет).
- `next()`/`prev()` идут по **видимому** списку (`getVisibleStations()`), поэтому
  в производительном режиме листают только избранное, а при фильтре группы —
  станции этой группы. Если видимый список пуст — по всем станциям.
- **Возврат сети** (`online` на `window`): если `playback.status === "error"` и
  `playback.stationId` указывает на существующую станцию, `audio.js` через
  400 мс повторяет `playStation(stationId)` и показывает info-тост «Сеть
  вернулась — пробуем снова включить «…»». Если браузер всё ещё офлайн
  (`navigator.onLine === false`), пауза/стоп/удаление станции, отмена по
  таймеру сна (`cancelPendingStart()` переводит статус в `idle`) или новый
  `playStation` уже сняли ошибку — повтор не запускается (`clearOnlineRetry`).
  `dispose()` снимает слушатель `online` и отменяет отложенный таймер. Это
  единственный автозапуск звука без жеста: он происходит только после
  пользовательской попытки воспроизведения, завершившейся ошибкой.
- **Плавное затухание** (`fadeOut(ms, done)` / `cancelFade()` / `isFading`):
  громкость умножается на временный `fadeFactor` в `applyVolume()` (GainNode в
  обычном режиме, `audioEl.volume` в compat), сам `state.volume` не меняется.
  `applyVolume()` также пересчитывает шину буфера «машины времени»
  (`MR.timemachine.applyVolume()` умножает на `getFadeFactor()`), поэтому
  таймер сна гасит и звучащий буфер. Шаг — 100 мс; по завершении `done(true)`, при отмене — `done(false)`.
  `playStation`/`pause`/`stop`/`onEnded`/`dispose` вызывают `cancelFade()` и
  восстанавливают громкость; таймер сна снимает своё состояние «Затухание…»
  по `done(false)`. Не создавай второй таймер затухания и не меняй
  `state.volume` ради плавности.
- **Буфер эфира** играет через отдельную шину `getBufferBus()` — собственный
  `GainNode` в том же `AudioContext` (второй контекст и второй `<audio>` не
  создаются). Живой эфир глушится `setBufferSilent(true)`, но продолжает
  писаться; PCM-сегменты буфера ставятся в график `AudioBufferSourceNode`
  встык. Пока буфер реально звучит, транзиентный `buffering` беззвучного эфира
  не показывается в шапке (`quietLiveBuffering`), после LIVE/stop статус снова
  честный. При `ui.bufferEnabled=false` захват не запускается, шина не нужна —
  интерфейс не должен страдать от «фоновой буферизации».
- **PCM-tap (T3): AudioWorklet с возвратом к ScriptProcessor.** Захват для
  «машины времени» делает `createPCMTap(onSamples)`. При наличии
  `ctx.audioWorklet` модуль процессора `"mr-pcm-tap"` грузится Blob-URL:
  исходник живёт строкой в `audio.js` (класс `PCMProcessor extends
  AudioWorkletProcessor`, `process(inputs)` копирует `input[0][0]` в новый
  `Float32Array` и пересылает через `port.postMessage(data, [data.buffer])`),
  `URL.createObjectURL(new Blob([src], {type:"application/javascript"}))` →
  `audioWorklet.addModule(blobUrl)` с тайм-аутом 3 с. Blob-URL, а не отдельный
  файл: на `file://` worklet-модуль с диска блокируется (opaque origin), а
  `blob:` наследует origin документа — в Chrome `addModule(blobUrl)` проходит.
  Отказ (`SecurityError`), тайм-аут или синхронный throw → прозрачный
  fallback на прежний путь: `ScriptProcessorNode(4096, 1, 1)` с
  `onaudioprocess` (ветка сохранена дословно). Точка подключения одна — до
  GainNode (`sourceNode.connect(tap)`), колбэк тот же
  `onSamples(left, right, ctx.sampleRate)` — тайм-машина не различает источник.
  `loadPCMTapWorklet` кэширует состояние модуля на контексте (idle/loading/
  ready/failed): повторные тапы не грузят модуль заново, отказ не ретраится;
  `teardownGraph` сбрасывает состояние и отзывает Blob-URL
  (`URL.revokeObjectURL`), новый граф загрузит модуль заново. `disconnect()`
  тапа снимает `port.onmessage`, отключает узел от `sourceNode` и гасит
  fallback-узел, если он был подменён. Worklet-узел появляется асинхронно
  (после resolve `addModule`) — первый блок данных может прийти чуть позже,
  это не пропуск: децимация в тайм-машине не зависит от размеров блоков.

**Ошибки media (код 4)** не позволяют отличить 404 от CORS. Не пытайся
«починить» это точной проверкой — используй существующую эвристику.
Сторож зависания не должен переключать источник, пока статус `playing` или
звук вернулся; его таймер снимается при паузе/стопе/смене станции/ошибке,
иначе фоновый таймер дёрнет резерв после ручной остановки.
**Правило B6:** любое «умное» переключение источника, остановка или переход
в `error` при статусе `playing`/`buffering` требует доказательства, что
звука реально нет — позиция элемента не продвигалась 3 с (движущийся
`currentTime` = данные идут = звук есть). Событие `playing` от браузера —
не единственный признак: `timeupdate` с продвижением позиции тоже
возвращает `playing` из `buffering`. Не добавляй опросы чаще гейта и не
убирай сверку `currentToken`/`stationId` в отложенном решении — поздний
колбэк не должен трогать новый запуск (см. «Гейт живости (B6)» выше).
Автоповтор по `online` (`onOnlineRetry`) работает только со статусом `error`
и той же станцией; не запускай его из `init()` и не снимай проверку
`navigator.onLine`/`status`, иначе радио само включится после ручного стопа.

**Media Session** (`services/media-session.js`) — необязательный слой: своих
кнопок и таймеров не создаёт, обработчики ставит один раз в `init()` и снимает
в `dispose()`, синхронизацию ведёт по событиям `playback`/`stations`/
`nowplaying` (F1: смена трека обновляет и ОС-метаданные). В браузере
без `navigator.mediaSession` сервис молча выключается; не вызывай API без
проверки и не задавай `setPositionState` для живого потока. `sync()` не должен
бросать исключения: ошибки метаданных/обложки — штатный отказ, но `lastKey`
обновляется **только после успешной записи** `metadata` — разовый сбой
повторяется при следующем `sync()` до смены станции (своих таймеров нет,
повтор инициируют только события `playback`/`stations`/`nowplaying`).
Если `MR.nowPlaying.get()` знает трек той же станции — `title` = трек,
`artist` = исполнитель, иначе имя станции, как раньше; подпись трека входит
в `lastKey`, поэтому смена песни перезаписывает метаданные.

**Текущий трек** (`services/now-playing.js`, F1): опрашивает каталог
только для подтверждённой играющей станции (`status === "playing"`,
`playback.url` с адаптером). Смена станции сбрасывает подпись и
инкрементирует token — поздний ответ прежней станции игнорируется;
`rearmPoll()` не перебивает более свежий план опроса. В отмотке
(`MR.timemachine.isBufferPlaying()`) подпись скрыта и каталог не
опрашивается, возврат в live восстанавливает опрос. Пауза/стоп/`connecting`
останавливают цепочку. Ошибка/CORS/нет данных — пустая подпись, не тост:
`file://` и чужие домены — штатный отказ. Обращение к `MR.timemachine`
позднее по порядку скриптов — только через проверку
`MR.timemachine && typeof ... === "function"`.

---

## 9. Визуализация

- **«Пульт» (U3):** в компоновке `console` `showBackground()` возвращает false:
  фоновая визуализация и полноэкранный `viz-mode` не рисуются, `.bg-visualizer`
  скрыт. Полоса потока — `#pult-wave`; её рисует тот же цикл через
  `MR.pultUI.drawWave(analysis)` (без своего rAF). `setVizMode(true)` в «Пультах»
  не входит в режим и показывает info-тост; при активации «Пульта»
  `ui/pult/index.js` выходит из уже включённого полноэкранного режима, не трогая
  звук. `bgEnabled`/`vizMode` и выбранный фон сохраняются для возврата в
  «Карточки»; настройки фоновой визуализации в «Пультах» скрыты.
- `analyser.read(now)` вызывается **один раз за кадр** в `visualizer/index.js`.
  Возвращает:
  ```js
  { active, silent, level, bass, mid, treble,
    spectrum: number[64], eqBands: number[10],
    wave: Uint8Array, beat: boolean }
  ```
- `visualizer/index.js::frame` раздаёт данные: `mini.draw(analysis)`,
  `eqUI.tick(analysis)` (~20 Гц, только когда открыта вкладка «Эквалайзер»),
  `bg.draw(analysis, dt, now)` (30 fps при игре, ~16 fps в режиме визуализации
  без звука, ~9 fps в паузе). Не создавай второй rAF.
- **Экономия в простое:** если музыка на паузе, фон выключен и эквалайзер не
  показан, кадр не читает анализатор и ничего не рисует — обновляется только
  подсказка `#mini-hint` (~1.4 раза в секунду). Не добавляй работу в этот путь.
- **Производительный режим** (`ui.perfMode`) полностью останавливает цикл
  (`stopLoop()`), прячет canvas и запрещает `ui:viz-mode` с тостом. Выход из
  режима возвращает цикл через `applyUi()`; `MR.visualizer.setPerfMode(bool)`
  — принудительное применение, `isPerfMode` — чтение флага.
- В `mini.js` буферы кадра (точки волны, ленты, `targets`) создаются один раз:
  в `draw()` не должно быть `new Array/ Float32Array/ slice()/ reverse()`.
  Градиент «искр» кешируется по квантованному уровню (`sparkFloorCache`),
  кеш сбрасывается в `measure()` при resize.
- `MR.bg` режимы: `spectrum` (круговой спектр), `aurora` (волны), `orbit` (орбиты),
  `tunnel` (непрерывный полёт сквозь органический 3D-туннель), `spiral`
  (кохлеарный спектр: угол = лог частоты, радиус/яркость = энергия бина,
  64 полосы, два симметричных рукава; бас качает ядро, удар гонит волну,
  высокие зажигают искры) и `voice` («Голос» — форманты и осциллограмма для
  чистой речи). `MR.bg.setMode(next)` игнорирует тот же режим (без лишнего
  кадра), `draw()` не рисует в `ui.perfMode`, `resize()`-слушатель снимается
  в `MR.bg.dispose()`. `MR.mini` в `dispose()` снимает и fallback-слушатель
  `resize`.
  `tunnel`: кольца и рёбра рисуются, пока их bbox пересекает canvas с запасом
  `TUNNEL_CULL_MARGIN`; раннего гашения по глубине нет. Скорость камеры
  сглаженно зависит от BPM (по `analysis.beat`) и громкости: быстрый темп —
  быстрее, медленный/idle — плавный дрейф.
  `voice`: три речевые полосы 200–800 / 800–2000 / 2000–4500 Гц (из
  `analysis.spectrum`), сглаженные дуги + осциллограмма из `analysis.wave`;
  бас и `beat` не акцентируются, в тишине — «дыхание». Свой rAF не создавать.
  Круговой спектр центрируется по экрану (`cy = height * 0.5`), орбиты — чуть
  выше центра (`0.46`), чтобы кольца не упирались в подвал.
  В `orbit` центральное ядро пульсирует: `coreRadius` зависит от `level`,
  `bass`, `beat` и `treble`, вокруг рисуется двойной ореол и энергетическое
  кольцо. Не делай ядро статичным — это главный акцент режима.
  Добавление режима: `config/app.js` → ветка в `background.js::draw` →
  кнопка `data-command="ui:mode" data-mode="..."` в меню «Вид» → `visualizer/index.js`
  и `ui/nav.js` синхронизируют `aria-checked` автоматически.
- **Режим визуализации** — `#viz-toggle` в шапке (команда `ui:viz-mode`):
  ставит `body.is-viz-mode`, скрывает всё, кроме группы «Вид» и самой кнопки,
  разворачивает фон на весь экран и не трогает сохранённый `ui.bgEnabled`.
  Повторный клик, `Esc` или `V` (в русской раскладке — `М`) возвращают страницу
  и прежнюю позицию скролла. `V`/`М` не срабатывает при открытых модалках/меню
  (`isOverlayOpen()`), с `repeat`, `defaultPrevented` и в полях ввода.
- **«Уменьшение движения» на лету:** `prefers-reduced-motion` переключается
  через `matchMedia`-слушатель в `init()`; при включении цикл останавливается
  и рисуется один статичный кадр, при выключении цикл возвращается.
  `dispose()` снимает подписки `ui`/`playback`, слушатель `visibilitychange`,
  `matchMedia`, класс `is-viz-mode` и вызывает `MR.bg.dispose()`/`MR.mini.dispose()`.
- `MR.mini` — компактная визуализация потока с тремя режимами
  (`ui.miniMode`): `wave` — зеркальная плавная волна; `ribbon` — несколько
  световых лент с аддитивным свечением; `sparkle` — искры из светящегося
  основания (частицы живут внутри `mini.js`, своего rAF не создают).
  Общая база: 72 опорные точки, косинусная выборка спектра, Catmull-Rom
  сглаживание и экспоненциальное сглаживание по времени (`ATTACK`/`RELEASE`).
  Режим задаётся `MR.mini.setMode(mode)` из `applyUi`; столбиков больше нет —
  не возвращай их.
- Canvas: DPR ≤2, `setTransform` после изменения размеров, `canvas.width`
  меняется только при реальном resize (иначе каждый кадр очищает canvas).
  **Адаптивное качество (P0):** на узких экранах (viewport < 720 px) и при
  `navigator.connection.saveData` лимит DPR снижается до 1.5 (узкий) и
  1.25 (saveData) вместо 2, а объём сцены уменьшает один коэффициент
  `qualityScale` (0.5–1): частицы, звёзды, кольца и рёбра туннеля, искры
  «Спирали», лимит и частота искр мини. Профиль считает чистая функция
  `MR.bg.qualityProfile({width, saveData, narrow?})` (в `MR.mini` — та же
  логика; мини подключается в index.html раньше background.js, поэтому
  держит собственную копию). Пересчёт — в `resize()`/`measure()` при
  реальном изменении окна; буферы сущностей пересобираются там же, не в
  кадре. Градиенты не создаются в кадре: радиальные и линейные
  «авроры»/орбит/туннеля/спирали кешируются по квантованным цветам
  (energy шаг 1/24, hue шаг 10) и рисуются в единичных координатах
  (позиция/радиус задаются `save/translate/scale/restore`);
  `voice`-градиенты пересоздаются только при resize (`ensureVoiceGradients`),
  мини — в `measure()`, градиент «искр» — кеш по квантованным level/bass
  (`sparkFloorCache`). След орбит — кольцевой буфер `Float32Array`
  (индекс головы, без push/unshift/pop в кадре). Отдельный гейт
  `document.hidden` для rAF не нужен: rAF не тикает в скрытой вкладке,
  `frame()` дополнительно пропускает кадр при `document.hidden`, а
  `visibilitychange`-обработчик уже сбрасывает таймеры (`lastTs`/`lastBgAt`)
  для плавного возврата.
- `prefers-reduced-motion` → статичный кадр, без цикла.
- `analysis.silent` = играет, но данных нет (обычно CORS) — подсказка `#mini-hint`.
- `ui.bgEnabled=false` → `.bg-visualizer.is-hidden`, фон не рисуется (кроме
  режима визуализации: там фон показывается принудительно).
- **Фон по URL** — отдельный слой `#bg-wallpaper` (id в `ui.wallpaper`), лежит
  под canvas визуализации. Когда он активен (`html.has-wallpaper`), у
  `.bg-visualizer` прозрачный фон и canvas работает как светящийся слой
  (`mix-blend-mode: screen`), а скрим фона держит контраст текста. Акценты темы
  задаёт `js/ui/wallpaper.js` inline-переменными на `<html>`: палитра пресета
  или цвета, извлечённые из картинки через canvas; для светлой темы они
  затемняются. Без фона всё как раньше — визуализация по умолчанию.
- **Загрузка фона в два этапа** (`js/ui/wallpaper.js`): сначала 960 px `thumb`
  (фон виден почти сразу), после его `load` на тот же `<img>` ставится `srcset`
  пресета (960/1280/1920/3840 с `w`) и `sizes="100vw"` — браузер сам выбирает
  ширину по окну и DPR, подмена происходит без вспышки (старый кадр живёт до
  декодирования нового). На `saveData`/2g/3g крупный вариант не запрашивается.
  Своих фонов `srcset` нет: грузится их единственный `url`.

---

## 10. Проверка станций и сеть

**Health** (`services/health.js`):
- каждый URL проверяется `<audio preload="metadata">` **без** `crossOrigin`;
- пул 10 воркеров, таймаут 6 с; одинаковые URL разных станций проверяются
  один раз (дедупликация), станции без адресов завершаются сразу;
- прогресс: `done/total` по источникам и `stationsDone/stationsTotal` по станциям;
- результат станции: `{sources: Probe[], checkedAt}` — по одному Probe на
  источник в порядке `station.sources`; сводка «онлайн» учитывает лучший битрейт,
  «только резерв» — когда лучший недоступен, но другой источник жив;
- адрес, который сейчас звучит, не проверяется повторно (`reason: "now-playing"`):
  второй запрос к тому же потоку может оборвать вещание;
- **таймера полного обхода нет.** Автопроверка — один планировщик (H1) с двумя
  источниками задач в общей очереди ограниченной нагрузки:
  1. Первичная проверка всех станций без отметки (`multiradio:autocheck:v1`)
     для текущего набора URL — включая скрытые фильтром и вне экрана;
     изменение URL (подпись `url|bitrate`) требует новой проверки. Триггеры
     прежние событийные: старт приложения (250 мс), `stations` (debounce
     500 мс), возврат сети/вкладки — непроверенные.
  2. Повторная — только по истечении `config.health.recheckIntervalMs`
     (30 мин) и только для реально видимых строк/плиток активной панели
     (`IntersectionObserver` в `ui/stations.js`: `noteStationVisible`/
     `noteStationHidden`/`setObservableStations`; прокрутка снимает повторы
     ушедших строк, возврат на экран не обнуляет срок и не копит повторы).
  Планировщик стартует одну фоновую пробу URL за раз с паузой
  `backgroundPauseMs` (350 мс); очереди обслуживаются со строгим приоритетом
  первичных задач (№9): повторная задача берётся только после
  `config.health.recheckFairShare` (4) первичных подряд, пока есть спрос в
  обеих очередях (паттерн P P P P R — повторы не перебивают первичную проверку
  хвоста списка, но и не голодают); очередь без спроса не влияет;
  дедуплицирует совпадающие и звучащий URL, перед стартом сверяет подпись.
  Ручная проверка приоритетнее фоновой. При `perfMode` или отключённой
  автопроверке — таймеры и наблюдение сняты, фоновые пробы отменены без
  ложных ошибок; при `document.hidden`/офлайне/`connecting`/`buffering`
  новые фоновые запросы приостановлены, после паузы очередь пересчитывается
  без всплеска. Полный обход по таймеру не запускается.
  Фоновые триггеры уважают `state.ui.autoHealthCheck !== false`, а проверка
  только что добавленной/изменённой станции выполняется всегда. Пока прогон
  идёт, новые запросы ставятся в очередь (один отложенный прогон);
- переключатель — `#setting-auto-health` («Проверять новые станции в фоне»);
  вручную — `MR.health.run({manual:true})`, работает всегда, кроме
  производительного режима;
- `run({stationIds})` ограничивает прогон списком; `runUnverified(reason)` —
  только непроверенные; повторный запуск при `running` игнорируется
  (для manual — тост). Исключение внутри прогона не оставляет `running=true`
  (обёртка try/catch);
- в производительном режиме `run()` сразу возвращает `{ok:false, reason:"perf-mode"}`.
- `runGeneration` растёт в `dispose()`: текущий прогон перестаёт писать
  `health`/`health:progress` и не сбрасывает `running`/очередь нового прогона.
  `store.setHealth` игнорирует удалённую станцию (как и `setHealthBatch`).
- перед каждой записью `setHealth`/`setHealthBatch` и перед `markVerified`
  сервис сверяет подпись источников (`url|bitrate`) с зафиксированной на
  старте прогона (`liveSig`): правленную во время прогона станцию старый
  ответ не записывает и не отмечает (A5) — новый URL проверит отложенный
  прогон после debounce.

**Network** (`services/network.js`): `navigator.onLine`, `navigator.connection`,
проверка двух control-хостов через `fetch(..., {mode:'no-cors'})` (в
производительном режиме запросы не выполняются).
Статусы: `online` / `restricted` (возможен VPN/фильтр) / `offline`.
VPN точно определить нельзя — не обещать этого.
Событие `online`/возврат вкладки во время идущего `check()` ставит `rerun`
и повторяет прогон после завершения (устаревший результат не затирает новый).
В `perfMode` проверка не запускается и статус не остаётся `checking`; выход
из режима возобновляет контроль (`skippedInPerf`). `dispose()` увеличивает
`generation`, снимает все слушатели и не оставляет `checking`. В
производительном режиме запросы не выполняются.

**Прогресс проверки (fixed-полоса внизу):** `health:progress` →
`ui/header.js::renderProgress`: `hidden=false` + `.is-active`, ширина
`done/total`, подпись «Проверка станций · X/Y · источников A из B», после
финиша 1.5 с показывается сводка и полоса скрывается. Полоса —
`position: fixed` внизу экрана (B1): появление не сдвигает интерфейс, при
прокрутке всегда видна, `pointer-events: none` (клики проходят к подвалу),
`z-index` выше контента и ниже модалок; элемент живёт в конце `body`
(не в шапке), роль `status` + `aria-live="polite"`. **В «Пульте» полоса
не показывается (№1):** `renderProgress` гейтит активное представление
(`MR.pultUI.isActive()`) — полоса принудительно скрывается, `is-checking`
снимается; событие `ui` (смена `layout` посреди прогона) обрабатывается
сразу. Вместо полосы в строке состояния `#pult-status` живёт компактный
индикатор `#pult-check` (js/ui/pult/player.js::renderCheck, подписка на
`health:progress`): пульсирующая точка + «Проверка X/Y» (по станциям),
после финиша — итог «Проверено N станций» с зелёной точкой (2 с, затем
скрытие; поздние `render()` итог не воскрешают — `checkFinishShown`);
`dispose()` снимает подписку. CSS-полоса в `console` дополнительно
закрыта `html[data-layout="console"] .health-progress { display:none
!important }` (css/pult.css). В «Карточках» полоса работает как раньше
(B1-контракт tests/ui-fixes.test.js).

### 10.1 Производительный режим (`ui.perfMode`)

Включается в меню «Вид» (`ui:perf-mode`), в настройках (`#setting-perf-mode`)
и бейджем `#perf-badge` в шапке (он же — быстрый выход). Оркестратор —
`js/ui/performance.js`, оформление — `css/performance.css`.

Что выключается (проверять при правках любого из модулей):
1. **Визуализация** — цикл rAF остановлен, `#bg-visualizer` и `.mini-visualizer`
   скрыты, `ui:viz-mode` отвечает тостом. Выход из режима возвращает цикл.
2. **Проверки станций** — `MR.health.run()` не запускается (тост для ручного),
   автоматические триггеры молчат, полоса прогресса скрыта.
3. **Буфер эфира** — `MR.timemachine.isEnabled()` false: захват PCM остановлен,
   ползунок и LIVE скрыты, сохранённый `ui.bufferEnabled` не меняется.
4. **Запись** — `MR.recorder.start()` отказывает с тостом, кнопка REC скрыта.
5. **Статистика** — тик не накапливает секунды; счётчики заморожены
   (`services/stats.js` слушает `ui`: при входе в режим фиксирует накопленное
   время, при выходе продолжает отсчёт с текущего момента, а не догоняет
   простой).
6. **Список станций** — `getVisibleStations()` оставляет только избранное
   (счётчик показывает «N из M»), поиск, группы, чипы и сайдбар скрыты
   (в тулбаре скрыты `#filter-working`, `#filter-recent`,
   `#filter-recent-clear`, `#group-filter-chip` — css/performance.css, №31),
   вкладки «Эквалайзер»/«Записи» недоступны (`views.js` пропускает скрытые).
   Полоса вкладок скрыта целиком (в ней остались бы два дубля — «Все станции»
   и «Избранные»), вместо неё виден заголовок `.perf-favorites-label`
   («Избранные»); он есть в разметке всегда и показывается только через
   `body.is-perf-mode`. В этом режиме игнорируются все фильтры, чьи элементы
   управления скрыты (`recentOnly`, `workingOnly`, `groupId`, `query`):
   `getVisibleStations()` возвращает только избранные станции, а сами поля
   фильтров остаются как были до выхода из режима. Порядок видимого списка —
   порядок избранного (порядок вставки в `Set`, как в `#favorites-list`),
   поэтому карточки избранных в этом списке можно перетаскивать:
   `ui/stations.js::attachReorder` при `perfMode` разрешает drop без фильтра
   группы и вызывает `store.moveFavorite(sourceId, targetId, place)` —
   порядок живёт в сторе и переживает выход из режима и reload. Drop станции
   на карточку группы остаётся запрещённым (`allowGroupDrop` возвращает
   false), reject-тост про «Все станции» в этом режиме не показывается.
7. **Поиск по каталогам и контроль сети** — не выполняются.
8. **Фон по URL** — слой `#bg-wallpaper` скрыт (`display: none`), изображение
   не загружается и палитра не считается; выбранный фон в state сохраняется.

Не добавляй в режим новых «тяжёлых» путей и не забывай гейтить новый сервис:
правило простое — если сервис тратит CPU/сеть/память в фоне, он должен
проверять `store.state.ui.perfMode`.

---

## 11. Маршрутная таблица «задача → файлы»

| Задача | Читать | Править | Проверка |
|---|---|---|---|
| Меню, пункты, mobile drawer | `ui/nav.js`, `index.html` (header), `css/layout.css` | те же | клик/клавиатура, mobile resize |
| «Пульт» — отдельное представление (U3) | `ui/pult/*`, `css/pult.css`, `index.html` (`#pult-root`, `#info-card`), `state.js` (`ui.layout`, `ui.pult`, `setLayout`, `setPultPrefs`), `ui/command-palette.js` (SVG-иконки), `ui/views.js`/`ui/settings.js` (маршрутизация `view:*`/`settings:*`), `ui/shortcuts.js` (`/`), `visualizer/index.js` (гейт + `drawWave`), `main.js` | те же | `tests/pult.test.js` (76: U3 + полоса потока 6 режимов + №5-миграция + меню строки + B03-слои + №1 индикатор проверки); browser-smoke `pultDefault`/`pultLayout`/`pultSort`/`pultSearch`/`pultFavorite`/`pultRowMenu`/`pultRowEdit`/`pultPanelToggle`/`pultSettings`/`pultPanels`/`pultBackground`/`pultBackgroundRestored`/`pultSearchFocus`/`pultPalette`/`pultPaletteEqualizer`/`pultPaletteSettings`/`pultBack`/`pultAudio`/`pultMobile`/`pultZoom`; обе темы, 390/720/1440, смена на ходу без обрыва звука, reload |
| Панельные слои «Пульта» (B03) | `ui/pult/index.js` (`openPanelLayerApi`/`closePanelApi`/`isPanelOpenApi`, `openInfoLayer`), `css/pult.css` (`.pult-panel-layer`, `.pult-main--layered`, `.pult-layer__*`, `html[data-layout="console"] .toast-region` с `--pult-player-offset`), `ui/pult/icons.js` (`arrowLeft`), `index.html` (`#info-card`) | те же | `tests/pult.test.js` (секция 8): API-контракт, CSS-контракт, поведение open/close/reuse на FakeNode-DOM, `#pult-info` → слой; вручную — Esc/«Назад» закрывают, плеер кликабелен при открытом слое, тосты не наезжают на плеер/статус, `.health-progress` не перекрывается |
| Горячие клавиши и окно подсказки | `ui/shortcuts.js`, `index.html` (`#modal-shortcuts`, меню «Данные»), `css/components.css` | те же + `main.js` | `tests/shortcuts.test.js`, `tests/hotkeys-shortcuts.test.js`, `tests/shortcuts-smoke.js` (`ok: true`), `?`/`F1`, `N`/`P`/`M`/`R`/`F`/`S`, `−`/`=`, `Ctrl/⌘+K`, поля ввода/модалки, `Esc`, цифры 1–9 |
| Командная палитра | `ui/command-palette.js`, `ui/shortcuts.js`, `index.html` (`#modal-palette`, меню «Данные»), `css/palette.css` | те же + `main.js`, `ui/modal.js` | `tests/palette.test.js`, `tests/hotkeys-palette.test.js`, `tests/palette-smoke.js` (`ok: true`), `tests/shortcuts.test.js`, `Ctrl/⌘+K`, фильтр, стрелки/Enter/Esc, клик, perfMode, 390/1440 |
| Радиокнопки станций 1–9 (F15) | `state.js` (`stationHotkeys`, `setStationHotkey`, `getStationHotkeys`), `ui/shortcuts.js` (`runHotkeyDigit`), `ui/command-palette.js`, `ui/stations.js` (кнопка ⌗ «⌗N») | те же | `tests/hotkeys-store.test.js`, `tests/hotkeys-shortcuts.test.js`, `tests/hotkeys-palette.test.js`, `tests/hotkey-assign-toast.test.js`, назначение/замена/удаление, reload, perfMode |
| Новая кнопка/действие | `ui/commands.js` + модуль-владелец | `index.html`, `init()` модуля | `commands.has(name)`, клик |
| Список станций, поиск, фильтры, избранное | `ui/stations.js`, `store.getVisibleStations` | `ui/stations.js` | список/empty state/фильтр |
| Недавние станции | `state.js` (`recent`, `markStationPlayed`, `clearRecent`, `getRecentStations`, `getVisibleStations`), `ui/stations.js`, `config/app.js` (`limits.recent`), `index.html` (чипы) | те же | `tests/recent.test.js`, `tests/recent-smoke.js` (`ok: true`), reload, perfMode, 390px |
| Валидация или добавление станции | `core/state.js` (`validateStationInput`, `addStation`), `ui/station-form.js` | оба + `index.html` (modal) | `tests/store.test.js` |
| Конфликты двух вкладок (T2) | `core/state.js` (rev, `checkForeignWrite`, `resolveTabConflict`, `applyDiskData`, storage-событие), `core/storage.js` (`peek`), `ui/settings.js` (тосты «Перечитать»/«Скачать мою копию JSON») | те же | `tests/tab-conflict.test.js` (9 проверок: ревизии, merge настроек, конфликт данных, reload/keep/export — одна запись, подавление спама), `tests/storage.test.js`, `tests/backup.test.js`, `tests/store.test.js`; ручной чек: две вкладки браузера, A добавляет станцию, B меняет громкость → после перезагрузки B станция A жива |
| Источники и битрейт станции | `state.js` (`normalizeStationSources`, `getPlaybackSources`, `validateStationInput`), `ui/station-form.js`, `services/audio.js` | те же + `config/stations.js`, `config/app.js` | тесты порядка/валидации, smoke формы |
| Поля станции в хранилище | `state.js::normalizeStation`, `serialize`, `hydrate` | те же + `config/stations.js`, форма | тесты, reload |
| Редактирование группы в «Пульте» (B02) | `js/ui/pult/group-edit.js`, `js/ui/pult/index.js` (связки), `js/ui/groups.js` (маршрутизатор `group:edit`/`group:create`), `js/ui/pult/library.js` (is-editing), `js/ui/pult/menus.js` (пункт «Создать группу…»), `css/pult.css` | те же | `tests/pult.test.js` (B02: статика + FakeNode-поведение), все станции с чек-боксами, сохранение/отмена/удаление |
| Группы и фильтр группы | `state.js` (group actions), `ui/groups.js`, `ui/stations.js` | те же + modal в HTML | тесты, создание/фильтр, прокрутка/поиск |
| Отмена удаления станции/группы | `state.js` (`createStationSnapshot`, `restoreStation`, `createGroupSnapshot`, `restoreGroup`), `ui/station-form.js`, `ui/groups.js`, `ui/toast.js` (action), `index.html` | те же + `components.css` (`.toast__action`) | `tests/undo.test.js`, `tests/undo-smoke.js` (`ok: true`), удалить → «Вернуть», конфликты id/имени/URL |
| Плеер, play/pause, громкость | `ui/player.js`, `services/audio.js` | те же | клик, статус, звук, кнопка ★ и `player:favorite` |
| Случайная станция | `services/audio.js` (`random`, `playbackOrder`), `ui/player.js` (`playback:random`), `index.html` (меню «Радио») | те же | `tests/audio.test.js`, выбор из видимого списка, текущая не повторяется, perfMode — только избранное |
| Фолбэки, CORS, compat | `services/audio.js`, `state.js::getPlaybackSources` | `audio.js` (+ `ui/settings.js`, если настройка) | аудио-тест/локальный WAV |
| Возврат сети после ошибки потока | `services/audio.js` (`onOnlineRetry`, `clearOnlineRetry`, `init`/`dispose`), `tests/audio.test.js` | `audio.js` | `tests/audio.test.js`, `online` при error, офлайн, стоп/пауза, dispose |
| Зависший поток (watchdog) | `services/audio.js` (`startStallTimer`, `clearStallTimer`, `onWaiting`, `onPlaying`), `config/app.js` (`audio.stallTimeoutMs`) | те же | `tests/audio.test.js`, `tests/audio-watchdog.test.js`, `waiting` → резерв, возврат `playing` отменяет; B6: спуриозные сигналы при живой позиции подавляются |
| Эквалайзер, пресеты, полосы, предусиление | `config/equalizer.js`, `ui/equalizer.js`, `audio.js::applyEq` (preamp-узел), `state.js` (`saveEqPreset`, `removeEqPreset`, `applyEqPreset`, `setEqPreamp`) | те же + `index.html` (`#eq-save-row`, `#eq-preamp`), `player.css` | 10 полос, пресет, предусиление (P0: `tests/eq-preamp.test.js`), свои пресеты (`eq-presets.test.js`, `browser-smoke` `eqCustom`), метры |
| Визуализатор, режимы, canvas | `visualizer/*`, `analyser.js` | те же + `visualizer.css` | скриншот, `level>0`, нет ошибок, 6 режимов |
| Режим визуализации (шапка) | `visualizer/index.js`, `index.html` (header), `css/layout.css` | те же | клик туда/обратно, `Esc`, скрытие панелей |
| Таймер сна | `ui/sleep-timer.js`, меню в шапке, `services/audio.js` (`fadeOut`/`cancelFade`) | `sleep-timer.js`, `index.html`, `audio.js`, `main.js` | `tests/sleep-timer.test.js`, `tests/audio.test.js`, запуск/отмена, затухание 12 с, `Затухание…` |
| Голосовой подбор станции | `ui/voice-search.js`, `index.html` (toolbar) | те же | `MR.voiceSearch.match()`, микрофон, fallback |
| Статистика прослушивания | `services/stats.js`, `ui/stats.js`, `ui/stats-heatmap.js` (canvas карты), `index.html` (модалка) | те же + `components.css` | открыть из быстрых действий/меню «Данные», сброс, экспорт JSON/CSV (`tests/stats.test.js`); тепловая карта (`tests/stats-heatmap.test.js`, `tests/stats-heatmap-canvas.test.js`) — клик/Enter/стрелки/Esc, hit-test, геометрия без скролла |
| Поиск станций | `config/search-providers.js`, `services/radio-search.js`, `ui/station-search.js` | те же + `index.html`, `components.css`, `main.js` | открыть из двух точек, фильтры, видимые health-точки, добавление, меню групп, не-JSON/сеть |
| Передача станции/группы | `services/share.js`, `services/qr.js`, `ui/station-form.js`, `ui/groups.js`, `index.html` | те же + `components.css`, `main.js` | ссылка `#share=`, приём, дубль → предложение «Добавить источники» (по имени и по URL, лимит 6, группа/★ сохраняются, отказ без изменений при конфликте), QR-код кнопкой, длинная ссылка → warning-тост, группа, битая ссылка → тост, `clearLocation()` сохраняет остальной query (`tests/share.test.js`) |
| Фоны (URL, галерея, акценты) | `config/backgrounds.js`, `ui/wallpaper.js`, `ui/settings.js`, `services/share.js`, `css/wallpaper.css` | те же + `index.html` (настройки, `#bg-wallpaper`) | `tests/background-catalog.test.js`, `tests/backgrounds.test.js`, `tests/background-smoke.js` |
| Архив записей | `services/recordings.js`, `services/recorder.js`, `ui/recordings.js`, `ui/views.js` | те же + `config/app.js`, `index.html`, `player.css`, `main.js` | запись, список, seek, скачивание, переименование (✎/Enter/Esc), удаление, fallback IDB; поиск/сортировка/счётчик найденного (`tests/rec-search-filter.test.js`, `tests/rec-search-smoke.js`) |
| Светлая тема | `ui/theme.js`, `css/base.css` (токены), блоки `html[data-theme="light"]` во всех css | те же + `state.js` | переключение, reload, контраст |
| Запись эфира | `services/recorder.js`, `services/audio.js` (`getCaptureStream`), `ui/recorder.js` | те же + `player.css` | старт/стоп, файл, CORS-режим |
| Тайм-машина | `services/timemachine.js`, `services/audio.js` (`createPCMTap` — AudioWorklet с fallback, `getBufferBus`), `ui/timemachine.js`, `config/app.js::timemachine`, `state.js` (`bufferEnabled`/`bufferMinutes`) | те же + `ui/settings.js`, `index.html` (настройки), `player.css` | буфер, отмотка, пауза, LIVE, бейдж отставания, настройки, память, экспорт WAV (`tests/timemachine.test.js`), worklet-захват PCM и fallback (`tests/t3-worklet.test.js`) |
| Режимы визуализации потока (мини) | `visualizer/mini.js`, `config/app.js`, `state.js` (`miniMode`), `index.html` (меню «Вид») | те же | переключение, отрисовка в каждом режиме, reload |
| Прогресс/статусы проверки | `ui/header.js`, `services/health.js`, `health:progress`, `ui/pult/player.js` (`renderCheck`, №1), `css/pult.css` (`.pult-status__check*`) | `header.js`, `layout.css`, `ui/pult/player.js`, `css/pult.css` | ручная проверка, полоса; `tests/ui-fixes.test.js` (B1); `tests/pult.test.js` (№1: гейт полосы в «Пульте» + индикатор FakeNode-DOM) |
| Сеть/VPN-статус | `services/network.js`, `ui/header.js`, `ui/info.js` | те же | online/offline, бейдж |
| Медиа-клавиши и метаданные ОС | `services/media-session.js`, `main.js`, `index.html` (порядок script) | те же | `tests/media-session.test.js`, кнопки play/pause/next/prev, `navigator.mediaSession.metadata` |
| Текущий трек «в эфире» (F1) | `services/now-playing.js`, `ui/player.js` (`#station-track`), `services/media-session.js`, `main.js`, `index.html` (script + строка трека), `css/player.css` (`.station-track`) | те же | `tests/now-playing.test.js`, `tests/media-session.test.js`: смена станции сбрасывает, поздний ответ игнорируется, отмотка не обновляет, пауза останавливает опрос, dispose чистит таймеры; вручную — SomaFM-станция играет, трек появляется, при отмотке исчезает |
| Настройки, export/import | `ui/settings.js`, `state.js::exportData/importData` | те же + `modal-settings`/`modal-import`/`components.css` | экспорт→импорт, v1-файл, замена, слияние, drop файла в любое место окна, буфер, автопроверка |
| Импорт/экспорт плейлиста M3U/PLS/XSPF | `services/playlist.js`, `ui/settings.js` (`isPlaylistFile`, `handlePlaylistText`, `exportPlaylist`, `exportXspf`), `index.html` (`#import-file`, `#import-drop`, кнопки `playlist:export`, `playlist:export-xspf`) | те же | `tests/playlist.test.js`, `tests/playlist-smoke.js` (`ok: true`), drop M3U/PLS/XSPF, дубль URL, пустой плейлист, JSON-импорт не сломан, экспорт M3U/XSPF только `store.getPanelStations()`, round-trip XSPF |
| Автопроверка станций | `services/health.js` (метки, триггеры), `config/app.js::health`, `ui/settings.js` | те же + `tests/autocheck.test.js` | `tests/autocheck.test.js`, добавить/изменить станцию → проверяется только она, reload |
| Корректировка станции | `ui/station-repair.js`, `services/radio-search.js`, `ui/station-form.js` (`getDraft`, `appendSources`, `replaceSource`), `index.html` (`#modal-repair`) | те же + `css/repair.css` | кнопка в edit-форме, найденные потоки, дедуп, лимит 6, сохранение формы; F11: `tests/repair-replace.test.js` — режим замены при 6/6, отмена сохраняет прежний URL, замена ровно одного источника |
| Прозрачность панелей | `js/ui/panels.js`, `css/panels.css`, `state.js` (`panelOpacity`) | те же + `index.html` (меню/настройки), `ui/nav.js` | `html[data-panels]`, computed `backdrop-filter` у `.card`/`.nav-menu`/`.modal__panel`, плотность меню ≥ панели, светлая тема, reload |
| Меню «Вид» (компактное) | `index.html` (nav-group--view), `css/nav-view.css`, `ui/nav.js` | те же | плитка 3×2, сегменты, клавиатура, 390px drawer |
| Производительный режим | `js/ui/performance.js`, `css/performance.css`, `state.js` (`perfMode`) | те же + все сервисы, которые он глушит | §10.1: цикл rAF стоп, проверки/буфер/запись/статистика/поиск отключены, избранное (порядок перетаскивается), вкладки заменены заголовком «Избранные», reload |
| Плавающий мини-плеер (PiP, U4) | `ui/pip.js`, `index.html` (меню «Вид», порядок script), `ui/command-palette.js` (пункт `ui:pip`), `main.js` | те же | `tests/pip.test.js` (12): скрытие пункта/тост без API, открытие и пульт, кнопки зовут toggle/next/setVolume/toggleMute, события стора обновляют PiP, закрытие чистит слушатели, повторное открытие без дублей, dispose, warning при NotAllowedError, тема light/dark, команда из шины |
| «Только рабочие» | `state.js` (`isStationWorking`, `getVisibleStations`), `ui/stations.js` | те же | живая станция видна, мёртвая/непроверенная скрыта, обновление во время проверки |
| Перетаскивание порядка | `js/ui/reorder.js`, `css/reorder.css`, `state.js` (`moveFavorite`/`moveGroupStation`/`moveGroup`/`assignStationToGroup`), `ui/stations.js`, `ui/groups.js` | те же | `tests/drag-visual.js` (`ok: true`): якорь, компактность, лаг/возврат, группы; touch; reload; `tests/perf-drag.test.js` — drag избранного в perf-режиме |
| Станция → группа (drop) | `ui/reorder.js` (`allowGroupDrop`/`onGroupDrop`, `groupTargets`), `ui/stations.js`, `state.js` (`assignStationToGroup`) | `ui/stations.js` (+ `ui/reorder.js` только если меняется хит-тест) | `tests/drag-visual.js` (пункты про подсветку и перенос), `tests/store.test.js` |
| Громкость колесом | `ui/player.js`, `css/player.css` | те же | колесо над `.volume-control`, шаг 5%, preventDefault, подсказка, mute |
| Подвал / ссылки проекта | `index.html` (footer), `css/layout.css` | те же | ссылка, `rel`, 390/1440, светлая тема |
| Тема, цвета, отступы | `css/base.css` + конкретный css | css | визуальный просмотр |
| Адаптив | `css/layout.css`, `css/player.css`, `css/components.css` | css | 390/768/1440 |
| Тесты логики | `tests/store.test.js` + `tests/{autocheck,search,share,recordings}.test.js` | тест + код | 48/48, 20/20, 23/23, 41/41, 10/10 (store, autocheck, search, share, recordings) |

---

## 12. Playbooks

### A. Добавить поле станции (например, «страна»)
1. `config/stations.js` — добавить поле в стартовые станции (опционально).
2. `state.js`: `normalizeStation` (чтение/валидация), `validateStationInput`
   (правило), `addStation`/`updateStation` (проброс), `serialize`/`hydrate`.
   Если поле относится к источнику — `normalizeStationSources` и построчные
   ошибки `sources.<i>.<field>`.
3. `index.html`: поле в `#station-form` + `data-error-for` (для источника —
   строка в `#st-sources`).
4. `ui/station-form.js`: `FIELD_IDS` (статическое) или `createSourceRow`/
   `collectSources` (источник), `open()`, `collect()`.
5. `ui/stations.js::createRow` — если поле видно в списке.
6. `tests/store.test.js` — добавить проверку сохранения/валидации.
7. `AI_PROMPT.md` — обновить схему состояния/persist, если поле сохраняется.

### B. Добавить команду
1. В `init()` модуля-владельца: `MR.commands.register('domain:action', fn)`.
2. HTML: `<button type="button" data-command="domain:action">`.
3. Если кнопка в модалке — проверь, что форма не отправляется.
4. Проверить порядок init в `main.js` (модуль должен инициализироваться до клика).
5. Добавить строку в таблицу §6.

### C. Добавить режим визуализации
1. `config/app.js`: имя в `visualizerModes`.
2. `background.js`: функция `drawMyMode(...)` + ветка в `draw()`.
3. `index.html`: плитка в меню «Вид» (`data-command="ui:mode"`, `.view-tile`)
   и `<option>` в `#setting-mode`; отдельной панели визуализации в сайдбаре нет.
4. `visualizer/index.js`: ничего, если режим берётся из `store.state.ui.mode`.
5. Проверить DPR/resize/reduced-motion и что плитка не ломает 3×2.

### D. Изменить оформление
1. Сначала токены в `base.css`. 2. Затем конкретный css-файл.
3. Не ломать контраст текста на фоне canvas.
4. Проверить 390px и 1440px; меню, модалки, тосты.
5. Не переносить стили между файлами без причины.

### E. Исправить группу
1. Инвариант: membership — только `group.stationIds`, без `stationGroups`.
2. Проверить `addGroup`/`updateGroup`/`assignStationToGroup` на перемещение
   станции из прежней группы.
3. UI: `groups.js` + `stations.js` (фильтр и чип).
4. Тест: дубликат имени, перенос, удаление, фильтр.

### F. Разобрать проблему со звуком
1. `state.playback.status/error` → какой этап: connecting, error, blocked.
2. `audio.js`: `onError`, `tryNext`, `applyCompatMode`, `ensureGraph`, а для
   внезапных остановок — гейт живости (`gateLiveness`/`onTimeUpdate`).
3. Проверить, не сработал ли ранее compat (`state.ui.compatMode`).
4. Локальный тест: WAV data URL через `MR.audio.playStation` (см. `tests/browser-smoke.js`);
   для «глушит живой поток» — `tests/audio-watchdog.test.js` (заглушка с
   управляемым `currentTime`: спуриозный waiting/error при движущейся позиции).
5. Не добавлять второй `AudioContext`/rAF.

### G. Добавить новый модуль
1. Файл-IIFE в нужной папке, API на `MR`.
2. `<script>` в `index.html` в правильное место порядка загрузки.
3. `init()` в `main.js` (если нужен).
4. Строка в §3/§4 и в маршрутную таблицу.
5. Тест/проверка, обновить документацию.

### H. Добавить режим визуализации потока (мини)
1. `config/app.js`: имя в `miniVisualizerModes`.
2. `mini.js`: функция отрисовки + ветка в `draw()` и `drawIdle()`.
   Буферы точек — общие, не аллоцируй в кадре.
3. `index.html`: сегмент в меню «Вид → Полоса потока»:
   `data-command="ui:mini-mode" data-mini-mode="..."` (класс `.view-segment`).
4. `state.js`: ничего, если режим валидируется по `miniVisualizerModes`;
   `nav.js` синхронизирует `aria-checked` по `state.ui.miniMode`.
5. Проверить переключение на паузе и во время игры, reload (persist).

### I. Добавить фоновый сервис (таймер, сеть, буфер)
1. Если сервис работает постоянно — предусмотри `perfMode`-гейт
   (`store.state.ui.perfMode`) и `dispose()`.
2. Тяжёлую работу не запускай в `init()` без задержки: дай интерфейсу
   отрисоваться (`setTimeout(..., 250)`).
3. Не плоди таймеры: один `setInterval` на сервис, очистка в `dispose()`.
4. Проверить, что выход из производительного режима возвращает сервис в работу.

### J. Добавить перетаскивание/порядок
1. Порядок живёт в сторе: `group.stationIds`, массив `state.groups`,
   порядок вставки `favorites`. Новый порядок — новое действие стора,
   не прямая мутация из UI. В производительном режиме drag в `#stations-list`
   идёт через `moveFavorite` (видимые строки — избранное), порядок видимого
   списка обязан совпадать с порядком `favorites`, иначе карточка вернётся
   на старое место после drop.
2. `MR.reorder.attach(container, options)` — `kind`, `allowDrop()`,
   `onDrop(sourceId, targetId, place)`, `allowGroupDrop(sourceId, groupId)`,
   `onGroupDrop(sourceId, groupId)`. Не дублируй pointer-логику: hit-test групп,
   подсветку (`is-reorder-target`, `body.is-reordering--over-group`,
   `reorder-ghost--over-group`) и подавление перестановки порядка при дропе
   на группу модуль делает сам.
3. Пока идёт жест, список не перерисовывается: `scheduleRender` откладывает
   рендер (`MR.reorder.isBusy()`), иначе DOM под пальцем исчезнет.
4. Проверить: клик работает как раньше, Esc отменяет, touch-скролл до
   удержания не блокируется, порядок выживает reload.
5. Прокрутка на touch блокируется постоянным непассивным `touchmove`-слушателем
   на `document` (`handleTouchMove` в `ui/reorder.js`): он висит с загрузки
   модуля и вызывает `preventDefault()` только при `session.active`. Не переноси
   его регистрацию в `pointerdown` — слушатель, добавленный в середине касания,
   iOS Safari не применяет к текущему жесту, и страница/список едут вместе
   с призраком.

### K. Правка «Пульта» / отдельного представления (U3)
1. Состояние — `ui.layout` (`console|cards`, `store.setLayout`) и `ui.pult`
   (панели/колонки/сортировка/акцент, `store.setPultPrefs`); снимок и `hydrate`
   валидируют по `config.layouts`/`config.pult`; старые снимки → основная
   компоновка `config.layouts[0]` (сейчас «Пульт») и значения по умолчанию.
2. «Пульт» — отдельный DOM `#pult-root`, а не переделка «Карточек». Старые
   `.app-header`/`.app-container`/`.app-footer` скрываются CSS, но не удаляются;
   не дублируй плеер/стор/аудио и не вызывай `boot`. `#pult-root` вне `console`
   скрыт.
3. Свой каркас: `#pult-topbar` (меню), `#pult-sidebar` (категории/группы/панели),
   `#pult-main` (поиск + таблица), `#pult-player` (canvas `#pult-wave`),
   `#pult-status`. Меню/панели/настройки — `js/ui/pult/*`.
4. Общими остаются стор, аудио, команды, сервисы и старые модалки/панели.
   В `ui/views.js` `view:*` в «Пультах» идут через `MR.pultUI.openView`;
   `ui/settings.js` `settings:open` → `MR.pultUI.openSettings`, старое окно —
   `settings:open-legacy`. `/` в `ui/shortcuts.js` → `MR.pultUI.focusSearch`.
5. В «Пультах» фоновая визуализация/полноэкранный `viz-mode` запрещены
   (`visualizer/index.js`), полоса рисуется `drawWave`; при активации
   представление выходит из уже включённого viz-mode. Фон-обои остаётся,
   вкладка «Фон» временно переносит `#bg-gallery` из старой модалки (вернуть
   при закрытии!). Общие панели эквалайзера/записей/источников так же
   переносятся в `#pult-panel-modal`.
6. CSS — только `html[data-layout="console"]`, `pult.css` до `performance.css`;
   вспомогательные `.pult-only`/`.cards-only`/`.shortcut-row--cards-only`
   управляют подписями и справкой; `.pult--perf` (при `ui.perfMode`) скрывает
   библиотеку/тулбар/запись и оставляет таблицу избранного. На ≤900 px библиотека — оверлей с `inert`
   фона и focus trap, возврат фокуса на `#pult-sidebar-toggle`.
7. Таблица: сортировка по `ui.pult.sort`, колонки по `ui.pult.columns`, без
   reorder/drag; меню строки строит `menus.js` через `dom.el`/`textContent`,
   перенос — `store.assignStationToGroup`. Пользовательские имена не попадают
   в `innerHTML`.
8. Проверка: `tests/pult.test.js` + browser-smoke ключи `pult*`; обе темы,
   390/720/1440; переключение на ходу не должно менять `playback.status`.

---

## 13. Подводные камни (проверять в первую очередь)

- **«Пульт» (U3):** старый экран остаётся в DOM, но скрыт CSS; бери данные и
  элементы из `#pult-*`, не дублируй стор/аудио. В `console` `#pult-root`
  показан, вне — скрыт. `pult.css` идёт до `performance.css`; на ≤900 px
  оверлей библиотеки ставит `inert` на `#pult-topbar`/`#pult-main`/
  `#pult-player`/`#pult-status` и снимает его до возврата фокуса. При активации
  выходи из viz-mode, но не трогай звук. Вкладка «Фон» и общие панели физически
  переносятся в модалки — обязательно возвращай их в `onClose`.
- `utils.el(tag, props, ...children)` — дети передаются **отдельными
  аргументами**, не массивом в `props`. Раньше это ломало списки.
- Обработчики событий получают payload не всегда: делай
  `const x = payload || store.state.X`.
- `store.state.favorites` — это `Set`, а не массив.
- `state.groups[].stationIds` — единственный источник membership.
  Редактор группы передаёт состав из чекбоксов; `updateGroup` сохраняет
  ручной порядок — не заменяй порядок списком чекбоксов (снятые убираются,
  новые дописываются в конец, D7).
- Источники станции — `station.sources: [{url, bitrate}]` в порядке ввода;
  битрейт — число кбит/с (`0` = неизвестен), не строка. Нельзя менять
  `station.sources` напрямую: используй `updateStation` с полным `sources`.
- Порядок воспроизведения ≠ порядок ввода: `getPlaybackOrder`/`getPlaybackSources`
  сортируют по убыванию битрейта, `playback.urlIndex` — позиция в этом порядке.
  `health.sources[i]` соответствует `station.sources[i]` (исходный порядок).
- Старый вход/хранилище (`primary`/`fallbacks` + общий `bitrate`) поддерживается
  только на входе `normalizeStation`/`validateStationInput`; новый код работает
  с `sources`. Общий битрейт при миграции проставляется каждой ссылке.
- Перерисовка списков уничтожает DOM-узлы; не сохраняй ссылки на строки
  между событиями.
- **Сохранение фокуса при перерисовке списков (T1)**: `render()` в
  `stations.js`/`groups.js` перед перестройкой снимает отпечаток фокуса
  (id строки + `data-command` кнопки + индекс), после — возвращает фокус
  тем же элементом (`focus({preventScroll: true})`); исчезнувшая строка
  отдаёт фокус соседней (индекс ±1, затем первый/последний), не body.
  Фокус в поле ввода (`INPUT/TEXTAREA/SELECT/isContentEditable`) и при
  открытой модалке не перехватывается. Не обходится: rAF-коалесинг
  (`scheduleRender`), троттлинг `scheduleHealthRender`.
- `render()` в `stations.js`/`groups.js` вызывается через rAF-коалесинг;
  в тестах после действия нужно подождать кадр.
- `audio.js` вызывает `crossOrigin` только при создании графа; не ставь его
  в `createElement` — это ломает compat-режим.
- **B6: события `waiting`/`stalled`/`error` при играющем эфире — не факт.**
  Браузер шлёт их при моргнувшей сети сегмента или полном буфере, при этом
  звук продолжается (`currentTime` движется). Не переключай источник и не
  ставь `error` без гейта живости (`gateLiveness`): сначала окно
  `livenessGraceMs`, потом сверка позиции с базой. Обратная сторона:
  настоящий зависший поток теперь переживает окно гейта — суммарная
  задержка до резерва = `livenessGraceMs` + `stallTimeoutMs`; не убирай
  эту сверку ради «быстрого отклика», иначе вернётся ложное глушение живых
  станций. Паузу нельзя переводить в `buffering` через гейт: пользователь
  сам остановил звук, возобновление — только `toggle()` (см. §8).
- Не включай второй `requestAnimationFrame` для визуализации.
- Не меняй `canvas.width` каждый кадр — только в `resize()`.
- `.main-nav` в мобильном режиме — `absolute` внутри `header` (у шапки
  `backdrop-filter`, `fixed` может обрезаться). Не меняй без проверки.
- `type="button"` обязателен для команд внутри форм.
- Не используй `alert/confirm/prompt`.
- Глобальный drag&drop (`ui/settings.js`) принимает JSON (`.json` или
  `application/json`) и плейлисты M3U/M3U8/PLS (`.m3u`, `.m3u8`, `.pls` или
  соответствующий MIME). JSON открывает окно «Заменить/Объединить»; плейлист
  добавляет новые станции сразу, без модалки и без замены настроек. Прочие
  файлы дают предупреждение с упоминанием JSON (`JSON_WARNING`) и не меняют
  данные. Обработчик один — не добавляй локальные `drop` на модалки, иначе
  двойное срабатывание. Парсер плейлиста (`services/playlist.js`) не трогает
  DOM, принимает только `http(s)`, пропускает дубли URL (в файле и в
  коллекции), делает имена уникальными и ограничен
  `config.limits.stations` и размером текста 2 МБ; манифест HLS (`#EXT-X-…`
  в m3u-формате) отклоняется с объяснением — варианты качества и сегменты
  не становятся станциями; не используй `eval` и не
  открывай плейлист как настройки. Экспорт M3U (`toM3u`) пишет одну запись на
  станцию — только лучший источник; не дублируй резервы, иначе обратный импорт
  превратит их в отдельные станции. Экспорт M3U и XSPF берёт станции из
  `store.getPanelStations()` (то, что показано на активной панели: в «Избранных» —
  избранные в порядке `Set`, иначе `getVisibleStations()` с фильтрами), а не все
  `state.stations`; в производительном режиме — только избранные. Имя в EXTINF
  не может содержать перевод строки (сворачивается в пробел), запятые допустимы.
- Поиск станций (`ui/station-search.js` + `services/radio-search.js`) полностью
  асинхронный: новый запрос отменяет предыдущий (`AbortController`), провайдеры
  — `Promise.allSettled`; один упавший каталог не блокирует остальные. Health-
  точки проверяются только для видимых карточек (`IntersectionObserver`,
  `<audio preload=metadata>`, пул ≤4, кеш по URL). `probeStation` перебирает
  **все** источники станции (основной, затем резервы по порядку) до первого
  живого; общая проба URL идёт без сигнала одного вызывающего, поэтому отмена
  старого поиска отдаёт `aborted` только ему и не ломает карточку нового
  поиска; `dispose` разрешает ожидающие пробы как `aborted`, идущие
  досчитывают сами; ещё не запущенная проба без подписчиков снимается с
  очереди и слот не тратит (A12), а после `dispose`/`init` кеш и ожидающие
  пробы прошлой сессии не переиспользуются — записи проб сверяют эпоху
  сессии (A13). Отметка health в карточке живёт 60 с (`HEALTH_TTL`) и
  перепроверяется с `refresh: true` (мимо кеша проб); новый поиск и закрытие
  панели чистят `state.health`; результат устаревшего поиска сверяется по
  `state.seq` и не затирает новый. Кнопка «↻ Проверить видимые» (`#search-recheck`)
   перепроверяет все видимые карточки по клику: пробы всегда с `refresh: true`,
   повторный клик при идущем прогоне игнорируется, кнопка на это время
   disabled с подписью «Проверка…» и вращающейся иконкой (`.is-busy` +
   `@keyframes spin` из base.css); новый поиск и закрытие панели отменяют
   прогон по сигналу, итог сводится по online/fallback/offline/unknown и
   обновляет точки карточек. В производительном режиме кнопка скрыта
   (подписка на событие `ui`), а клик в этом режиме даёт info-тост — единый
   гейт с ▶-предпрослушиванием и health-точками.
   Предпрослушивание (`.search-card__preview`)
  использует один `new Audio()` на панель: клик ▶ запускает лучший источник
  (`record.primaryUrl`/максимальный битрейт), повторный клик останавливает;
  `render()` и `cleanupSearch()` вызывают `stopPreview()`, поэтому DOM не
  теряет звук; ошибка/`NotAllowedError` показывают warning-тост. Дедупликация URL — всегда;
  разные URL сливаются только при сильном совпадении метаданных (не по аудио).
  Разделённая кнопка: `[data-search-add]` добавляет без группы,
  `[data-search-add-toggle]` открывает `.search-add-menu`; для уже добавленной
  станции выбор группы вызывает `assignStationToGroup`, а не `addStation`.
  Меню одно, `Esc`/клик вне закрывают; `Esc` ловится в capture, чтобы модалка
  поиска осталась открытой.
- Бейдж `#timemachine-lag` показывает `MR.timemachine.getRewind()` (секунды
  позади эфира, `−5 с`/`−1:05`), виден только при `isBuffered()` и позиции > 0;
  не создавай для него таймер — обновление в `render()` по событию
  `timemachine`. `pointer-events: none`, кнопка LIVE остаётся кликабельной.
- Режим фрагмента (F3, `ui/timemachine.js`): границы — отступы от живого края
  (`clipStart` старее `clipEnd`, минимум 1 с), хранятся только в замыкании
  модуля (не в state — выделение не переживает reload и не должно попадать
  в снимок). `render()` по событию `timemachine` **не сужает** границы при
  уменьшении окна: вытесненное начало помечается в подписи и отказывает при
  экспорте — молча скачать другой кусок нельзя. Экспорт диапазона вызывает
  `MR.timemachine.exportClip(clipEnd, clipStart − clipEnd)` (параметры
  сервиса всегда «от живого края») и не трогает `playFrom/seek/returnLive` —
  позиция прослушивания не прыгает. Слой `#timemachine-clip-layer` лежит
  поверх ползунка (`z-index: 3`, та же геометрия `right/left: 8px`), ползунок
  в режиме фрагмента `disabled` и затемнён (`.timemachine--clipping`), LIVE
  скрыт. Ручки — `pointerdown` + `setPointerCapture`, стрелки (Shift — ×10),
  Esc гасит режим глобально (кроме полей ввода — через
  `MR.shortcuts.isTypingTarget`).
- Ссылки `#share=` кодируются base64url; лимит ~12k, только `http(s)` источники.
  После приёма/отмены `history.replaceState` убирает hash, иначе повторное
  добавление при перезагрузке. Кнопки share — `type="button"`.
  **Merge-импорт:** `updateStation` с пустым `groupId` выкидывает станцию из
  группы — `mergeStationSources` обязан сначала прочитать текущую группу
  (`getGroupOfStation`) и передать её id обратно; слияние меняет только
  `sources` (полный список, порядок: существующие, затем новые, уникальные URL,
  лимит `maxSources`, лишние отбрасываются). Предложение слияния — флаги
  `mergeable`/`newCount`/`existingId` в ответе `apply` для дубликата; при импорте
  группы слияние выполняется автоматически, `{skipMerge: true}` его отключает
  (используется при отказе пользователя).
  **Связи дубликата при merge-импорте** (`core/state.js::mergeImport`):
  пропущенный дубль ищется единым правилом `findMergeTarget(fileStation,
  localStations)` (то же в `previewImport`) — цель по имени (без учёта
  регистра), иначе по входному id файла; карта хранит и `null` конфликта
  (имя и URL указывают на разные станции), поэтому маппинг читается через
  `unionTargets.has(...)` — «нет цели» должно отбросить связь, а не подставить
  чужой входной id. Связи: `favorites` (★), `groups[].stationIds`, `recent`.
  **QR:** генератор — `services/qr.js` (Model 2, byte mode, версии 1–10, уровень
  L, маска 2, собственный Рид–Соломон); счётчик символов byte mode — 8 бит
  **до версии 9 включительно**, 16 бит с 10-й (частая ошибка). Лимит данных —
  271 байт (v10-L); всё, что больше, — warning-тост вместо генерации.
  Канвас рисуется с белой подложкой и «тихой зоной» 4 модуля (сканеры требуют
  контраста), `hidden` вне показа, сбрасывается в `onClose` модалки.
- Записи: архив в IndexedDB `multiradio:recordings` (версия 2: `recordings` —
  метаданные, `blobs` — фрагменты; v1→v2 мигрирует в `onupgradeneeded`, старый
  вложенный blob читается в `get()` как запасной путь). `list()` не загружает
  blob — UI берёт его через `get(id)` лениво (▶/⤓/переименование). При
  `QuotaExceededError` `save` удаляет старейшие (кроме сохраняемой) и повторяет,
  возвращая `removed: [id]`; UI убирает их карточки. На `file://` IDB может быть
  недоступен — обязателен memory-fallback с `isPersistent()=false`; рекордер
  при `persistent:false` показывает warning-тост с «Скачать» прямым вызовом
  `MR.toast` (шина `notice` не передаёт action). Auto-download
  при остановке записи больше нет; blob URL освобождай при удалении/перерисовке.
- Проверка URL в форме станции (`station-form.js`): только `probeSource` для
  своей строки; `AbortController` отменяет при повторном клике/смене URL/удалении
  строки/закрытии формы, запоздавший ответ игнорируется по записи в `Map`.
  Статус живёт в DOM строки (`.source-row__probe`, `data-state`), не в store и
  черновике; в `perfMode` кнопка `.source-row__check` скрыта, проверка не
  запускается.
  Пользовательское имя — `entry.title` (нормализуется до 80 символов, пусто =
  имя станции); `rename(id, title)` сохраняет запись через `save` (в памяти
  запись заменяется по id, а не дублируется), `fileName` берёт `title` раньше
  `stationName`. В UI переименование inline: кнопка ✎ в шапке карточки,
  Enter/blur сохраняет, Esc отменяет; после успеха обновляются заголовок,
  `download`-имя и тост — без полной перерисовки архива.
  Тосты: лимит считается по `.toast:not(.is-leaving)`, иначе бесконечный цикл.
- `voice` и `tunnel` живут в `background.js`; не добавляй им свой rAF. Туннель
  не гасит кольца по глубине — только bbox-culling с запасом; скорость — от BPM
  и энергии. `voice` акцентирует 200–4500 Гц, а не бас.
- Статистика и поиск — модальные панели; в сайдбаре их нет. У вкладок теперь 4:
  `recordings` добавлен в `config.views` и `ui/views.js`.
- Строки интерфейса — по-русски; не переводить тосты/ошибки на английский.
- `localStorage` может быть недоступен — приложение работает в памяти.
  При переполнении квоты значения, не легшие в `localStorage`, живут в памяти и
  читаются оттуда первыми (иначе читалось бы устаревшее); после успешной записи
  память синхронизируется. `MR.storage.status()` показывает диагностику
  (`supported`, `persistent`, `memoryKeys`, `lastError`) — её использует панель
  «Настройки → Хранилище».
- **Две вкладки одного origin (T2): не молча перезаписывай чужие записи.**
  Каждая запись помечается `rev` в снимке; отложенный `save()` перед записью
  сверяет ревизию диска с `knownRev` (`storage.peek`, не `get` — битая запись
  не должна удаляться чьим-то «просмотром»). Правки только настроек
  (громкость/тема/вид — всё вне `stations`/`groups`/`favorites`/`backgrounds`/
  `recent`) объединяются тихо; при расхождении данных показывается выбор
  «Перечитать / Скачать мою копию JSON» (`notice` с `tabConflict: true`,
  слушает `ui/settings.js`), и только выбор пользователя решает, чья
  коллекция останется. «Последний пишет выигрывает» недопустим для данных
  без явного согласия. Не устраивай цикл сохранений: после выбора — ровно
  одна запись; закрытый без выбора тост подавляется до новой ревизии
  (`dismissTabConflict`). `beforeunload`/`pagehide` для синхронизации не
  трогай (T6/bfcache). `saveNow()` конфликт не проверяет — это осознанные
  записи (импорт/сброс/cleanup), они легитимно перезаписывают диск.
- **Не обещай несохранённую копию.** `MR.storage.set()` отдаёт
  `{ ok, persisted, error? }`, а не boolean: «принято» (`ok`) и «записано на
  диск» (`persisted`) — разные вещи. `createBackup()` считает успехом только
  `persisted`; копия в памяти — `{ok:false, reason:"unpersisted"}`, и гейт
  отменяет `resetAll`/`restoreDefaultStations`/replace-импорт с
  `reason:"backup-unpersisted"` до изменения состояния, остановки звука и
  записи основного ключа. Merge-импорт копию не пишет и не гейтится, но его
  `persisted` (как и у replace) обязан доходить до UI: при `persisted:false` —
  не «успех», а предупреждение «правки только до перезагрузки» с
  «Скачать итоговый JSON» (экспорт формируется после импорта). Не «чинить»
  это автоповтором записи: сбой записи ключа бэкапа — штатный отказ операции.
- Не обещай определение VPN: это эвристика.
- Голосовой поиск не должен зависеть от внешних API: распознавание — Web Speech
  API, понимание — встроенная модель Chrome (если `LanguageModel.availability()`
  равно `"available"`) или локальный матчер `match()`. Микрофон требует
  разрешения и работает только по клику.
- Запись эфира — только локальный файл, без загрузки на сервер. Источник —
  `MR.audio.getCaptureStream()` (звук после анализатора); без CORS или в
  compat-режиме запись может быть недоступна — это штатный отказ, не «чини»
  его записью с микрофона. Повторный `stop()` до события `stop` (двойное `R`)
  не бросает исключение и не чистит `chunks`/`startedAt`: дождитесь события
  `stop`; `dispose()` снимает `dataavailable`/`stop`-обработчики до остановки,
  поэтому после него запись не сохраняется и тосты не приходят. Пока идёт
  запись или висит асинхронное сохранение (`isBusy()`), `main.js` ставит
  штатное предупреждение `beforeunload`; после успешного сохранения оно
  снято, а асинхронную запись при фактическом закрытии не обещаем (D10).
- Тайм-машина держит PCM в памяти (моно 16 кГц): 3 минуты ≈ 11 МБ, максимум
  настроек — 10 минут ≈ 38 МБ. Окно берётся из `state.ui.bufferMinutes`
  (`MR.timemachine.maxSeconds()`), выключение (`ui.bufferEnabled=false`) стирает
  PCM, прячет ползунок с LIVE и **не запускает захват/фоновую буферизацию**.
  Источник — `createPCMTap` до GainNode (T3: AudioWorklet-узел с
  `port.onmessage` при доступном `audioWorklet`, иначе прежний
  `ScriptProcessorNode`; детали — §8); для тайм-машины оба пути выглядят
  одинаково — колбэк `onSamples(left, right, rate)`, `appendSamples`/`cursor`
  не меняются, меняется только источник чанков. Буфер играет через
  `getBufferBus()` (отдельный GainNode того же AudioContext, без второго
  контекста/`<audio>`). Отключение буфера и `dispose` гасят тап
  (`disconnect` + отзыв Blob-URL внутри `audio.js`).
  Живой эфир глушится `setBufferSilent(true)`, но пишется. Позиция — абсолютный
  `cursor` в PCM; сегменты ставятся встык (`AudioBufferSourceNode.start`), при
  конце автоматически готовится следующий — скачка в live быть не должно.
  Пока буфер звучит, транзиентный `buffering` беззвучного эфира скрывается
  (`quietLiveBuffering`), после LIVE/stop статус честный. Пауза данные не
  стирает, `seek` готовит позицию, Play продолжает. Громкость/mute — через
  GainNode шины. Остановка/смена станции/выключение настройки сбрасывают буфер.
  Перемотка применяется один раз по `change`; `input` только помечает dragging.
  В compat-режиме Web Audio нет: буфер недоступен, ползунок скрыт.
  Если `createPCMTap` вернул `null` (граф ещё не собран), `ensureTap`
  планирует **один** отложенный повтор (800 мс); повторные события `playback`
  не добавляют второй таймер, выключение буфера и `dispose` снимают его
  (как и подписки стора — повторный `init` не удваивает захват). Не вешайте
  второй `setTimeout(ensureTap, …)` рядом с существующим: шторм событий
  `playback` при неготовом графе плодит параллельные попытки захвата.
- **Модалки стека:** `MR.modal.open()` выдаёт растущий inline `z-index`
  (`500 + 10 * глубина`), `close()` снимает его. `body.modal-open` снимается
  только при закрытии последней модалки, а `Esc`/`Tab` обрабатывает только
  верхняя — иначе редактор группы закрывался бы вместе с окном поиска.
- **Свои пресеты эквалайзера** (`state.eqCustomPresets`): массив
  `{id,name,gains,preamp}` в снимке, встроенные пресеты остаются в
  `defaults.eqPresets` (без `preamp` — применение встроенного оставляет
  текущее предусиление). Имена своих
  пресетов нормализуются (`cleanEqPresetName`: пробелы сворачиваются, до 24),
  не могут совпадать с ключами/подписями встроенных; одноимённый свой
  обновляется. `id` — `my-<slug>` через `uniqueId`; `eqPreset` может быть
  ключом встроенного, id своего или `"custom"`. UI перестраивает ряд пресетов
  только при смене подписи (`presetsKey`), не на каждом движении ползунка;
  ошибки сохранения — в `#eq-preset-error`, Enter/blur строки сохраняют,
  Esc/«Отмена» закрывают.
- **Порядок узлов в аудиографе важен для preamp (P0)**: `preampNode`
  подключается `gainNode → preampNode → filters…` и не заменяет
  `gainNode.gain.value` громкости. Не умножай preamp в общий выходной gain —
  тогда затухание таймера сна (`fadeFactor` в `applyVolume`) и mute
  переплетутся с предусилением, а анализатор увидит уже не тот сигнал.
  `teardownGraph()` обязан отключать и `preampNode` (иначе повторный
  `ensureGraph` после выхода из compat оставит висящий узел). Ползунок
  preamp в UI — горизонтальная строка `.eq-preamp-row` **вне** `.eq-controls`
  (сетка вертикальных полос не должна подстраиваться под него), значение
  форматируется как «−3.0 дБ» (типографский минус, один знак).
- **Порядок списков** (`getVisibleStations`) строится по группам, а не по
  порядку ввода. Не сортируй `state.stations` и не полагайся на него в UI:
  порядок задают `group.stationIds` и порядок `state.groups`. Исключение —
  производительный режим: там список — избранное, и порядок задаёт
  порядок вставки `state.favorites` (его меняет `moveFavorite`), как
  в «Избранных», чтобы drag-перестановка работала и не было кадра отката.
- **Недавние** живут только в `state.recent` (`[{ id, at }]`), а не в статистике
  и не в `filters`. Запись — автоматически в `setPlayback` при
  `status === "playing"` (пауза, перебор без запуска и `error` историю не
  трогают); повторная первая станция лишь обновляет `at` без события.
  Лимит — `config.limits.recent` (20); удаление станции, `restoreDefaultStations`,
  `resetAll` и импорт чистят/валидируют историю. `recentOnly` задаёт порядок по
  `recent`, в `perfMode` игнорируется вместе с остальными скрытыми фильтрами,
  drag-перестановка в этом списке отключена (`isRecentOnlyView`). Не храни историю отдельным ключом — она
  входит в снимок и экспорт. `hydrate` дополнительно поднимает
  `playback.stationId` из `recent[0]` (статус `idle`, без звука) — не
  запускай `playStation` из `hydrate`/`init`, иначе браузер заблокирует
  автозапуск и покажет `blocked`.
- **Случайная станция** (`audio.random`) берёт список из `playbackOrder()` —
  это `getVisibleStations()` с фолбэком на все станции, поэтому уважает
  производительный режим, фильтр группы и поиск. Текущая станция исключается
  из пула, если станций больше одной; не выбирай напрямую из `state.stations`
  и не добавляй отдельную кнопку в элементы управления плеера без нужды.
- **Перерисовки от проверки станций сглажены**: `health` → 220 мс троттлинг
  (`scheduleHealthRender`). Не подписывай список напрямую на событие `health`,
  иначе 200 строк будут перестраиваться десятки раз за прогон.
- **Пока идёт перетаскивание**, `stations.js`/`groups.js` откладывают рендер
  (`MR.reorder.isBusy()`); после drop отложенный рендер выполняется. Не вызывай
  `render()` через `innerHTML` из обработчиков pointer-событий.
- Призрак перетаскивания собирается из данных стора (`stationGhostData`/
  `groupGhostData`), а не клонированием строки: новое поле в карточке — добавь
  туда. Карточка компактная (218×58), «папка» — 202×62; не увеличивай их до
  размера плашки.
- **Точка захвата призрака** пропорциональна точке нажатия на плашке
  (`anchor = grabN * ghostSize`), а не фиксированный offset: карточка висит
  под той точкой, за которую её взяли. Позиция жёсткая (обновляется прямо в
  `pointermove`), а `transform-origin` карточки выставлен в точку захвата,
  чтобы наклон и масштаб не отрывали её от курсора. Не возвращай позиционную
  пружину: пружина осталась только у наклона.
- **3D-наклон читается только при сильной перспективе.** Карточка 218×58 при
  `perspective: 220px` и углах до 40° выглядит объёмной; при 900px тот же
  наклон почти не виден (разница краёв <5%) — именно так выглядел баг
  «карточка не наклоняется». Не увеличивай perspective «для аккуратности» и не
  убирай `rotateZ`: поворот вокруг Z (разворот сторон) читается лучше всего.
- **Наклон по горизонтали зеркальный** (`TILT_X_SIGN = 1` в `ui/reorder.js`):
  движение вправо доворачивает карточку так, как раньше доворачивало влево.
  Знак задаётся одной константой, которая входит в `rotateY` и `rotateZ`;
  вертикальный `rotateX` от неё не зависит. Не меняй знаки в формуле по
  отдельности — они должны оставаться согласованными.
- **Группы-цели дропа кэшируются** (`groupTargets`), в кадре нет
  `querySelector`/`getBoundingClientRect`; пересчёт — вне кадра по scroll/
  resize и автопрокрутке. Подсветка — ровно одна `.group-card.is-reorder-target`.
- Призрак после отпускания гаснет ~150 мс, но `isBusy()` снимается сразу:
  списки перерисовываются штатно, призрак живёт отдельно и удаляет себя сам.
- **Цель перестановки — слот исходной раскладки под указателем**, а не
  «до/после» относительно сдвинутых щелью соседей. `refreshSiblings` снимает
  `baseSlots` при щели, временно возвращённой в исходный слот (сумма высот не
  меняется), и только по ним `computeInsertIndex` выбирает индекс. Внутри
  текущего слота с запасом `HYSTERESIS` (10 px) цель не меняется; при смене
  индекса не планируй `scheduleGeometry` — это исключает осцилляцию соседей.
- **Drop без кадра отката**: `finish(s, true)` сначала вызывает `onDrop` /
  `onGroupDrop` (сессия ещё занята, списки откладывают рендер), затем
  `teardown` снимает щель, а `onDragEnd` синхронно дорисовывает итог
  (`stations.js::flushDeferredRender` — прямой `render()`, а не rAF). Не
  меняй этот порядок: иначе карточка на кадр возвращается на старое место.
- Подавление клика (`suppressNextClick`) ставится только в зафиксированном
  жесте (`finish(s, true)`): отмена по `Esc`/`blur`/`pointercancel` не глотает
  следующий настоящий клик. `contextmenu` при активном жесте отменяется
  (`handleContextMenu`), чтобы долгое нажатие на Android не срывало drag.
- **Прокрутка на touch отключена постоянным непассивным `touchmove`-слушателем**
  (`ui/reorder.js`, регистрируется при загрузке модуля на `document`).
  `preventDefault()` вызывается только при активном жесте (`session.active`),
  поэтому обычный свайп по списку до удержания скроллит как раньше. Не переноси
  регистрацию в `pointerdown`/`teardown`: добавленный в середине касания
  слушатель iOS Safari не учитывает для текущего жеста — `touch-action: pan-y`
  разрешает композитору скролл, и страница со списком «едут» под призраком.
- **Производительный режим** глушит сервисы (§10.1). Если добавляешь фоновую
  работу (таймер, сеть, canvas, аудио-захват) — проверь `ui.perfMode`.
- В производительном режиме фильтр избранного применяется в сторе
  (`getVisibleStations`), а не в UI: не дублируй фильтрацию в `stations.js`.
- Колесо громкости: `preventDefault()` только когда курсор реально над
  `.volume-control`; `ctrlKey` (зум) и `deltaY === 0` игнорируются. Подсказка
  `.volume-wheel-hint` создаётся в JS, её не нужно держать в разметке.
- **Горячие клавиши** (`ui/shortcuts.js`): буквы определяются по `event.code`,
  поэтому раскладка не важна; `Ctrl`/`Meta`/`Alt` не перехватываются, кроме
  `Ctrl/⌘+K` (палитра), поля ввода, открытые модалки и меню
  (`.nav-group.is-open`, drawer) игнорируются, `event.repeat` повторяет только
  громкость. `/` (без Shift) вызывает `focusSearch()`: переключает на раздел
  «Станции», в `requestAnimationFrame` ставит фокус и выделяет
  `#stations-search`; в производительном режиме показывает тост, потому что
  поиск скрыт. **Радиокнопки 1–9 (F15)**: `Digit1..Digit9`/`Numpad1..9` без
  Shift дают действие `station-N`; при открытом меню назначения (кнопка ⌗
  в строке, `station:assign-hotkey`) цифра закрепляется за станцией через
  `MR.stationsUI.handleHotkeyDigit()`, Esc снимает закреплённую цифру
  (`handleHotkeyEscape()` — вызывается в `onKeydown` до `matchShortcut`,
  потому что Esc не имеет собственного действия в карте). Запуск:
  `MR.shortcuts.runHotkeyDigit(digit)` → `MR.audio.playStation`; в `perfMode`
  назначенная станция обязана быть в видимом списке (избранное), иначе
  info-тост без звука; свободная цифра и «висячая» привязка — тоже info-тост.
  Не дублируй в модуле `Space`, `V`/`М`, `Esc` и стрелки
  вкладок/меню — они уже в `ui/player.js`, `visualizer/index.js`, `ui/nav.js`,
  `ui/views.js` и `ui/modal.js`. Кнопки-подсказки с названиями клавиш должны
  совпадать с окном `#modal-shortcuts` и README.
- **Командная палитра** (`ui/command-palette.js`): открывается через
  `MR.modal`, поэтому не делай свой focus trap, обработчик `Esc` или возврат
  фокуса. `Ctrl/⌘+K` не должен перехватываться в полях ввода и при уже
  открытом окне (это проверяет `ui/shortcuts.js`). Список пересобирается из
  стора при вводе и событиях `stations`/`favorites`/`ui`; в `perfMode`
  показывай только видимые станции. Пункт станции с назначенной цифрой
  (F15) получает заголовок `«N · Имя»` и ключевое слово-цифру для поиска;
  выполняется той же командой `station:play`. Пользовательские названия — только
  `textContent`/`dom.el`, без `innerHTML`.
- **Плавающий мини-плеер** (`ui/pip.js`, U4): это пульт того же `MR.audio`,
  не второй поток — кнопки PiP обязаны звать только публичные методы
  (`MR.audio.toggle()`, `MR.audio.next()`, `store.setVolume()`,
  `store.toggleMute()`), никакого второго `Audio`/`AudioContext`. Окно чужое:
  DOM строится через `dom.el` в его документе (`win.document`), стили —
  инлайн-строкой в `<style>`, внешние css и палитра главного окна туда не
  попадают (новый css-файл в проект не заводить). Тема фиксируется при
  открытии (`data-pip-theme` на `documentElement` PiP-окна), слежение за
  `ui`-событиями не нужно. `requestWindow` требует user gesture — вызов
  только из клика/команды; ошибка (`NotAllowedError` и т.п.) — warning-тост,
  состояние не ломается. Закрытие чистится через `pagehide`/`unload`
  (плюс promise `closed`, если браузер его отдаёт); повторное открытие
  пересоздаёт окно — счётчик сессии отбрасывает устаревший resolve, чтобы
  не повесить второй набор слушателей. `dispose()` главного окна закрывает
  PiP. Без API (`'documentPictureInPicture' in window === false`) пункт
  меню и палитры скрыт, `toggle()` — no-op с info-тостом.
- **Клик по строке станции** (`station:play`): если `playback.stationId`
  совпадает, вызывается `MR.audio.toggle()` — для текущей станции в любом
  статусе (играет → пауза, пауза → продолжение, ошибка → повтор с первого
  источника); другая станция запускается `playStation`. Не сужай условие до
  `isPlaying`: подпись строки — «Пауза / продолжить».
- **Подтверждение удаления не закрывает форму заранее**: `handleDelete`
  станции и кнопка `#group-delete` ждут `MR.modal.confirm` и закрывают
  форму/редактор только при подтверждении; «Оставить» сохраняет введённые
  правки и контекст. Новая станция сбрасывает и `recentOnly`, чтобы быть
  видимой при открытом фильтре «Недавние».
- **Отмена удаления** (`createStationSnapshot`/`restoreStation`,
  `createGroupSnapshot`/`restoreGroup`): снимок — обычный объект в замыкании
  тоста, не в state. Восстановление станции проверяет лимит, `id`, имя и URL
  через `validateStationInput`; при конфликте возвращает `{ok:false, errors}`
  и ничего не перезаписывает. Места в группе/избранном/недавних возвращаются,
  если контейнер ещё существует; `wasCurrent` возвращает `stationId` только
  при `idle` и пустом `stationId`. Группа возвращается на своё место, но не
  забирает станции, которые уже в других группах. Не убирай подтверждение
  удаления: «Вернуть» в тосте — дополнение к нему, а не замена.
- «Корректировка станции» **не сохраняет** изменения сама: она добавляет
  строки источников в форму (`MR.stationForm.appendSources`) или заменяет одну
  строку черновика (`MR.stationForm.replaceSource` — режим замены при
  заполненной станции, F11), сохранение — штатной кнопкой, чтобы отработала
  валидация и правило «поток уже занят». Замена меняет ровно один источник
  без перестановки остальных; отмена окна оставляет прежний URL. Замена URL
  при сохранении идёт полным списком `sources` через `updateStation` (контракт
  стора), health по старому URL не подставляется — сверка подписи уже в
  `services/health.js` (A5).
- `hydrate()` ограничивает объём данных (`config.limits.stations/groups`):
  раздутый JSON не должен завешивать интерфейс. Не убирай эти проверки.
- Панельная прозрачность — атрибут `html[data-panels]` из `ui/panels.js`;
  `ui.panelOpacity` — единственный источник истины. Не хардкодь альфу панелей
  в новых компонентах: плотность берётся из уровней `--lvl-<уровень>-*`
  (карточки — `--panel-*`, модалки — `--sheet-*`, меню и тосты — `--menu-*`,
  кромка — `--edge`/`--rim`). Меню и модалки **не получают своих значений**:
  это всегда уровень на шаг плотнее режима (`soft → solid`, `glass → soft`),
  иначе меню снова окажется прозрачнее панели. Новый «панельный» компонент
  должен получить кромку тем же способом (`border: 1px solid var(--edge)` +
  `inset 0 1px 0 var(--rim)`), иначе он выпадет из общей стилистики.
- «Фоновая визуализация» — **первая** строка меню «Вид», без заголовка «Фон»:
  не переставляй её вниз при добавлении новых секций и не возвращай подпись.
- **Фоны — только URL, файлов в репозитории нет.** Пресеты живут в
  `js/config/backgrounds.js` (`MR.backgroundPresets`), свои — в
  `state.backgrounds`; в `localStorage` попадают только ссылки и палитра.
  Не добавляй картинки в проект и не кешируй их в IndexedDB.
- **Превью Wikimedia бывают только стандартных ширин** — 500/960/1280/1920/3840
  (`js/config/backgrounds.js` собирает адреса из пути к файлу). Запросы
  640/1024/2048/2560/2880 отдают HTTP 400 — не подставляй их «для точности».
  `url` — 3840 (ссылка и запас для браузеров без `srcset`), `thumb` — 960
  (первый кадр), `tile` — 500 (галерея), `srcset` — 960/1280/1920/3840.
  Галерея обязана брать `tile`, иначе настройки тянут десятки мегабайт.
- **Фон грузится в два этапа** (`ui/wallpaper.js`): `thumb` → `srcset` после
  `load`; состояние держат `loadedId`/`loadedStage`. Не ставь крупный `url`
  сразу в `src` и не убирай проверку `loadedId !== id` — иначе каждый
  `ui`-эвент (тема, режим, панели) перезапускает загрузку. Ошибка крупного
  варианта не должна гасить фон: остаётся превью (`fullFailedId`).
  В производительном режиме загрузка не начинается, при выходе — стартует:
  `handleImageLoad()` не просит крупный вариант при `isPerfMode()`, а `apply()`
  после выхода из режима сам вызывает `upgradeToFull()` для уже загруженного
  превью. `paletteToken` растёт при смене id фона (даже если новая палитра
  берётся из каталога, а фон в perf-режиме/заблокирован) — незавершённое
  извлечение прошлого фона не перекрасит новый.
  В производительном режиме загрузка не начинается, при выходе — стартует.
- `#bg-wallpaper` — отдельный слой **перед** `#bg-visualizer`. Не переноси его
  внутрь визуализатора: при `ui.bgEnabled=false` контейнер получает
  `is-hidden`, и фон исчез бы вместе с ним.
- Акцентные переменные (`--accent`, `--accent-2`, `--accent-3`, `--accent-ink`,
  `--accent-soft`, `--accent-softer`, `--glow-accent`) ставятся inline на
  `<html>` из `ui/wallpaper.js`. При «без фона» их обязательно снимать
  (`style.removeProperty`), иначе тема не вернётся к своим токенам.
- Палитра из пользовательской картинки извлекается canvas'ом с
  `crossOrigin="anonymous"` из лёгкого превью (`thumb` 960 px, fallback —
  `url`; `extractPalette` принимает `{url, thumb, currentSrc}` или строку,
  кеш палитры — по адресу сэмпла); `SecurityError`/CORS — **штатный** отказ:
  акценты возвращаются к токенам темы, интерфейс не ломается. Не «чини» это
  прокси и не проси отключить CORS.
- Галерея перерисовывается по событию `backgrounds`, а выделение плитки
  обновляется по `ui` без пересборки DOM: событие `ui` приходит и на смену
  темы/режимов, полная перерисовка там не нужна.
- `background:add-url` не отправляет форму: кнопка — `type="button"`, Enter в
  полях вызывает `MR.commands.run("background:add-url")` с `preventDefault()`.
- `#share=` для фона — base64-payload `{type:"background"}`, а прямая
  `#bg=<url>&bgname=<имя>` — без base64 (только `http(s)` до 2048 символов).
  После приёма обе чистятся из адресной строки, иначе импорт повторится.

---

## 14. Проверки

> В окружении DSH `node` и `chrome` могут быть не в `PATH`. Путь к Node берётся
> из `load_workspace_dependencies`, Chrome обычно:
> `C:\Program Files\Google\Chrome\Application\chrome.exe`.

**Синтаксис (после правок JS):**
```bash
node --check js/path/to/file.js
```

`tests/store.test.js` грузит только `core/` и `config/` с заглушками
`window`/`localStorage`/`Audio`. Стор не должен обращаться к DOM — иначе тест
перестанет запускаться без браузера.

**Единый прогон (синтаксис + вся логика + браузерный smoke):**
```bash
node tests/run-all.js              # логика + browser-smoke (по умолчанию)
node tests/run-all.js --no-browser # только синтаксис и *.test.js, без Chrome
```
Проверяет `node --check` у всех `js/**/*.js`, запускает все `tests/*.test.js`,
затем — браузерный блок «browser-smoke»: сам находит Chrome (стандартные пути
Windows `C:\Program Files\Google\Chrome\Application\chrome.exe` и
`(x86)`, затем PATH; не найден → блок пропускается с отчётом
«chrome not found», прогон не падает), поднимает
`chrome --headless=new --no-sandbox --disable-gpu
--autoplay-policy=no-user-gesture-required
--remote-debugging-port=<свободный порт, перебор от 9223>
--user-data-dir=<temp>` (в run-all путь идёт с прямыми слэшами: Chrome 159 на
Windows с обратными слэшами в headless иногда видит лишнюю цель), ждёт готовности CDP
(poll `http://127.0.0.1:PORT/json/version`) и запускает
`tests/browser-smoke.js "file://…/index.html" <ws-endpoint> tests/screenshots`.
Падение smoke (exit≠0, консоль-ошибки/исключения в его гейтах) делает весь
прогон ненулевым и называет сценарий «browser-smoke»; Chrome убивается
в finally даже при ошибке. `--no-browser` — для сред без Chrome.
Остальные CDP-сценарии (background-smoke, drag-visual и профильные
smoke-скрипты ниже) запускаются отдельно.

**Логика (обязательно при изменении store/config/сервисов):**
```bash
node tests/store.test.js        # 57 passed
node tests/autocheck.test.js    # 28 passed — A5 + H1: планировщик с управляемыми часами (200 станций, видимые 8, скрытые проверяются, повтор только видимых; №9: хвост доходит до первичной проверки, повторные не голодают)
node tests/search.test.js       # 23 passed
node tests/probe.test.js        # 11 passed — перебор источников, probeSource, изоляция отмены, dispose, refresh мимо кеша, гонка, кнопка «↻ Проверить видимые» (perfMode), изоляция проб health и поиска
node tests/health-queue.test.js # 11 passed — H1: планировщик (одна проба за раз с паузой, чередование, звучащий URL, perfMode/тумблер, паузы без всплеска, приоритет manual, A5, dispose)
node tests/probe-queue.test.js  # 5 passed — A12: слот достаётся новому поиску, общая проба переживает отмену первой карточки; A13: изоляция кеша и probePending после dispose→init
node tests/share.test.js        # 41 passed — ссылки, merge-импорт (по имени/URL, лимит, группа/★, конфликт URL), QR-структура
node tests/palette.test.js       # 8 passed
node tests/pult.test.js         # 76 passed — U3: ui.layout/ui.pult (default/serialize/
                                  #   hydrate/setLayout/setPultPrefs), старые снимки → console,
                                  #   контракт разметки/команд/CSS «Пульта», маршрутизация
                                  #   палитры/разделов/настроек/поиска, модули-связки;
                                  #   полоса потока: 6 режимов (B13+), №5-миграция
                                  #   удалённых orbit/spiral/voice → wave при hydrate;
                                  #   меню строки (T1–T6, отложенный рендер);
                                  #   B03: панельные слои (openPanel/closePanel/isPanelOpen,
                                  #   CSS-контракт, поведение на FakeNode-DOM, #pult-info)
node tests/pip.test.js           # 12 passed — U4: Document PiP (стаб requestWindow): скрытие
                                  #   пункта/тост без API, пульт 320×160, кнопки зовут те же
                                  #   методы, события стора обновляют PiP, закрытие чистит
                                  #   подписки, повторное открытие без дублей, dispose,
                                  #   NotAllowedError → warning, тема light/dark
node tests/hotkeys-store.test.js     # 12 passed — F15: назначение/замена/снятие цифры,
                                     #   удаление станции, снимок, hydrate-валидация,
                                     #   событие ui, независимость от порядка списка
node tests/hotkeys-shortcuts.test.js # 6 passed — F15: Digit/Numpad, Shift-гейт,
                                     #   запуск станции, поля ввода/модалки/повторы,
                                     #   меню назначения (цифра/Esc), perfMode-гейт
node tests/hotkeys-palette.test.js   # 6 passed — F15: пункт «N · Имя», поиск по цифре,
                                     #   переназначение, perfMode, перерисовка по ui — палитра, фильтр, MR.modal, клавиши
node tests/recordings.test.js   # 10/10
node tests/rec-search-filter.test.js # 9/9 — поиск по архиву (F12): фильтрация без blob (get не вызывается), звучащая запись не прерывается, пустой архив ≠ пустая выдача, сортировка date/size, счётчик «Найдено»
node tests/recordings-idb.test.js # 6/6 — схема v2, миграция, квота, getUsage
node tests/repair-replace.test.js  # 8 passed — F11: замена потока при заполненной станции
                                  #   (режим замены, предвыбор сломанного, отмена сохраняет URL,
                                  #   ровно один источник без перестановки, полный sources в
                                  #   updateStation, незаполненная станция — прежнее поведение)
node tests/station-form.test.js  # 6 passed — кнопка «Проверить», статус, perfMode, отмена
node tests/recorder.test.js     # 5 passed — двойной stop и dispose, сценарий D9 (persistent:false → warning + «Скачать», persistent:true → прежний текст), isBusy (D10)
node tests/rec-beforeunload.test.js # 6 passed — D10: предупреждение при записи/сохранении, отмена ухода не прерывает запись, после сохранения не блокирует, bfcache не трогает
node tests/rec-quota.test.js       # 7 passed — D3: постоянная квота — отмена сохраняет все прежние записи и скачивание, выбор удаляет выбранное и сохраняет
node tests/focus-preserve.test.js  # 14 passed — T1: фокус в списках при перерисовке/★/фильтрах (id+command, сосед при исчезновении, поле/модалка не трогаются)
node tests/perf-drag.test.js    # 14 passed — perf-drag: перетаскивание избранного в perf-режиме
                                #   (allowDrop без groupId, onDrop → moveFavorite,
                                #   порядок видимого списка = порядок избранного,
                                #   reload/выход из режима, allowGroupDrop false,
                                #   onReject молчит; вне perf: без groupId — отказ,
                                #   с groupId — moveGroupStation, recentOnly — отказ)
node tests/background-catalog.test.js   # 13 passed
node tests/backgrounds.test.js          # 27 passed
node tests/stats.test.js                # 14 passed — заморозка в perfMode, buffering не считается, скрытая вкладка считается; срезы удалённой станции (D8)
node tests/stats-undo.test.js           # 4 passed — отмена удаления возвращает счётчик станции без удвоения, сброс стирает срез (D8)
node tests/stats-import.test.js         # 9 passed — days в экспорте, деление через полночь, CSV по дням, импорт без удвоения, предпросмотр, perfMode (S4)
node tests/stats-heatmap.test.js        # 16 passed — S2: модель недель/29 февраля/границы года, пороги легенды, off-дни ≠ нулевые, клик/Enter со станциями по lastAt, Esc/стрелки, светлая пара
node tests/stats-heatmap-canvas.test.js # 14 passed — S2 canvas: геометрия (клетка 7–14px, высота без скролла, DPR), модель → пиксели (уровни по секундам, off-рамки), hit-test (координаты → dateKey, зазоры), выбор/Esc/стрелки, resize, dispose
node tests/stats-summary.test.js        # 14 passed — S3: сводка 7/30/всё (30+90 мин → 2 ч/2 дня/1 ч), база сравнения/без базы, охват, жанры только «всё время», клик по станции рейтинга
node tests/timemachine.test.js          # 15/15 — экспорт буфера в WAV, границы и режимы, одиночный повтор PCMTap
node tests/t3-worklet.test.js           # 16/16 — T3: AudioWorklet-захват PCM (worklet-узел через Blob-URL,
                                        #   port.onmessage/transfer, fallback ScriptProcessor при SecurityError/
                                        #   тайм-ауте/отсутствии audioWorklet, dispose → revokeObjectURL,
                                        #   нет второго AudioContext, длительность WAV на синусе — обе ветки)
node tests/network.test.js              # 3 passed — гонка check/online и perf-гейт
node tests/media-session.test.js        # 8 passed
node tests/now-playing.test.js          # 13 passed — F1: трек только в playing,
                                        #   смена станции сбрасывает подпись, поздний
                                        #   ответ игнорируется (token), отмотка не
                                        #   обновляет, пауза/стоп/очистка dispose,
                                        #   сеть — только заглушки fetch
node tests/shortcuts.test.js            # 6 passed
node tests/recent.test.js               # 9 passed
node tests/audio.test.js                # 21 passed — плюс cancelPendingStart: connecting/error, поздний onPlaying и online, играющий эфир не тронут; A1 арбитраж, A4 порядок панели
node tests/audio-watchdog.test.js       # 10 passed — B6: спуриозные waiting/stalled/error при живом currentTime не глушат эфир; настоящая тишина/ошибка, сторож и автоповтор работают
node tests/playback-search-preview.test.js   # 5 passed — A3: превью переживает догрузку каталога и смену вида, другой URL гасит прежний звук, закрытие панели гасит
node tests/playback-recorder-voice.test.js   # 8 passed — A10: смена станции завершает запись до звука B, резерв/пауза не делят; A11: поздние ответы голосового поиска не меняют звук
node tests/sleep-timer.test.js          # 8 passed — плюс истечение таймера в connecting/error отменяет запуск без тоста
node tests/playlist.test.js             # 19 passed — M3U/PLS/XSPF, импорт/экспорт и round-trip; HLS master/media отклоняются по тегам, обычный M3U8 с .m3u8-ссылкой импортируется
node tests/undo.test.js                 # 4 passed
node tests/backup.test.js               # 12 passed — копия перед сбросом/заменой/стандартными,
                                        #   гейт «копия записана на диск» (unpersisted → отмена),
                                        #   persisted импорта при отказе основного ключа;
                                        #   время фиксировано (Date.now) — флак savedAt исключён
node tests/import-preview.test.js       # 9 passed — предпросмотр импорта, перенос связей дубликата (имя → id, конфликт), merge
node tests/eq-presets.test.js           # 4 passed
node tests/storage.test.js              # 6 passed — квота/память, ok/persisted записи,
                                        #   status() и takeMemoryNotice(), peek без удаления (T2)
node tests/tab-conflict.test.js         # 9 passed — T2: ревизии вкладок (random seed, рост
                                        #   с записью, storage-событие), громкость B против
                                        #   станции A → тихий merge (одна запись), конфликт
                                        #   данных → выбор, reload/keep/export — ровно одна
                                        #   запись, подавление спама после закрытия тоста
node tests/quality.test.js      # 15 passed — F2: 320/128/64 при лимите 160 → 128 затем 64, fallback выше лимита с warning, manual первым, station.sources не изменён, reload, «Авто»
node tests/canvas-quality.test.js # 9 passed — P0: профиль качества canvas (2 / 1.5 / 1.25 DPR, 1 / 0.6 / 0.5 масштаб), согласованность MR.bg и MR.mini
node tests/ui-space-modal.test.js       # 15 passed — Space плеера (T7) и отложенный фокус модалок (T8)
node tests/ui-drawer-css.test.js        # 8 passed — safe-area/100dvh drawer, порядок фолбэков env/dvh
node tests/boot-t6.test.js              # 10 passed — bfcache: pagehide/pageshow persisted не чистят приложение, один boot, uptime жив (T6)
node tests/ui-drawer-inert.test.js      # 6 passed — inert/focus-trap drawer, fallback, возврат фокуса на #nav-toggle
node tests/ui-fixes.test.js             # 12 passed — B1–B3 (CSS-контракт): fixed-полоса прогресса
                                        #   (z-index, pointer-events, safe-area, отсутствие height-анимации,
                                        #   разметка вне шапки с role=status), стабильная ячейка счётчика
                                        #   станций (min-width/высота/выравнивание), фон активной кнопки
                                        #   периода статистики (accent + accent-ink, hover)
```

**Браузерный дымовой тест (Chrome DevTools Protocol):**
```bash
chrome --headless=new --no-sandbox --disable-gpu \
  --autoplay-policy=no-user-gesture-required \
  --remote-debugging-port=9223 --user-data-dir=/tmp/mr-profile about:blank
# затем:
node tests/browser-smoke.js "file:///.../index.html" "<ws-endpoint>" tests/screenshots
```
Проверяет: загрузку, меню, группу, фильтр, валидацию/добавление станции
с источниками и битрейтами, EQ (включая свои пресеты: сохранить, применить,
ошибка имени встроенного пресета, удалить; двойной клик по полосе сбрасывает
её в 0 дБ с тостом только при ненулевом значении), фон (переключатель в меню «Вид»), три режима
визуализации потока (переключение + отрисовка), шесть фоновых режимов
(отрисовка каждого, включая «Голос» и кохлеарную «Спираль»), режим
визуализации туда/обратно, настройки (включая автопроверку и буфер),
мобильный drawer, реальный звук через WAV data-URL, уровень анализатора,
отрисовку canvas, чипы
битрейта/источника, список источников в карточке «Источники и сети»,
непрерывную тайм-машину (сегменты без скачка в live, скрытие transient
`buffering`), бейдж отставания у LIVE, панель статистики, поиск станций
(каталоги, фильтры, добавление, меню групп, ▶-предпрослушивание на
`.search-card__preview`: один общий Audio, клик включает/останавливает —
конструктор Audio в тесте подменяется стабом, без сети), кнопка 🔗 в строке
станции (клик по `.share-btn` открывает `#modal-share` со ссылкой),
вкладку «Записи» (сохранение, переименование, seek, скачивание, удаление,
кнопка скорости `.record-card__speed` циклит 0.75×→1×→1.25×→1.5×→2×),
переключение компоновки через `#setting-layout` (меню/библиотека/таблица/
строка состояния «Пульта», меню строки и перенос в группу, возврат в
«Карточки»), вкладку «Фон» с возвратом галереи, `/` → `#pult-search`,
SVG-иконки палитры и её команды «Эквалайзер»/«Настройки», смену компоновки во
время звука без обрыва, мобильную раскрываемую библиотеку (`inert`, focus trap,
Esc, возврат фокуса),
масштаб 200% (720×450: одна колонка, без горизонтального скролла),
подвал с GitHub, `console.error`/исключения.
Ожидается `consoleErrors: []`, `exceptions: []`, `localPlayback.state: "playing"`,
сводка `newChecks` (eqBandReset, recordingsSpeed, stationRowShare,
searchPreview, pultDefault, pultLayout, pultSort, pultSearch, pultFavorite, pultRowMenu,
pultRowEdit, pultPanelToggle, pultSettings, pultPanels, pultBackground,
pultBackgroundRestored, pultSearchFocus, pultPalette, pultPaletteEqualizer,
pultPaletteSettings, pultBack, pultAudio, pultMobile, pultZoom) без `false`.
Полный прогон smoke: 133 проверки (счётчик в выводе).

**Фоны (CDP):**
```bash
node tests/background-smoke.js "file:///.../index.html" "<ws-endpoint>" [outDir]
```
Проверяет: каталог пресетов, галерею (пресеты + пустое состояние), выбор фона,
`html.has-wallpaper`/`data-wallpaper`, акцентные переменные, загрузку картинки и
второй этап (`srcset`, вариант >= 1920 px), светлую тему, палитру из превью
(запрос 960, полноразмерный 3840 ради сэмпла не запрашивается), добавление
своего фона
по URL, ошибку невалидного URL, ссылки `#share=` и `#bg=`, сохранение после
reload, удаление с подтверждением, 2 колонки галереи на 390px. Ожидается
`console.error: []`, `exceptions: []`, 59/59 проверок и скриншоты
`bg-gallery.png`, `bg-wallpaper-dark.png`, `bg-wallpaper-light.png`,
`bg-share-import.png`, `bg-mobile.png`.

**Визуальная приёмка перетаскивания (CDP):**
```bash
node tests/drag-visual.js "file:///.../index.html" "<ws-endpoint>" [outDir]
```
Проверяет: точку захвата (якорь под курсором ≤6 px после остановки; захват за
левый верх и за правый низ дают разные привязки), компактность карточки
(218×58 против строки), якорь ≤2 px даже на быстром движении, наклон >6° и
разворот сторон (`rotateZ`) на синтетическом быстром жесте (24 px за 16 мс,
иначе в headless указатель «едет» слишком медленно), подсветку группы
(`.is-reorder-target`, `body.is-reordering--over-group`), drop в группу с
переносом membership и тостом, «папку» группы (202×62), изменение порядка
групп, устойчивость щели при неподвижном указателе (список и плитка) и
отсутствие кадра отката после drop станции, скриншоты `drag-station.png`,
`drag-station-light.png`, `drag-mobile.png`, `over-group.png`,
`group-ghost.png` и чистый DOM/консоль после жестов. Ожидается `ok: true`
(44 проверки).

Дополнительно стоит проверять отдельными CDP-скриптами (эти сценарии в smoke
не входят, но обязательны при правках соответствующих модулей):
- поиск по архиву записей (F12): `tests/rec-search-smoke.js` (фильтрация
  без чтения blob-ов, счётчик «Найдено», «Ничего не найдено» ≠ «Архив пуст»,
  звучащая запись не прерывается при вводе, сортировка, 390px/светлая тема,
  все проверки `true`);
- горячие клавиши и окно подсказки: `tests/shortcuts-smoke.js` (N/P/S/M/F/R,
  `=`/`−`, `?`/`F1`, `/`, кнопка ★ в плеере, поля ввода, модалки, 390px,
  `ok: true`);
- командная палитра: `tests/palette-smoke.js` (`Ctrl/⌘+K`, фокус, фильтр,
  `Enter`/`Esc`, пункт меню, поле ввода, `perfMode`, 390px, светлая тема,
  `ok: true`);
- недавние станции: `tests/recent-smoke.js` (фильтр, порядок, счётчик,
  группа, очистка, perfMode, reload, 390px, `ok: true`);
- импорт и экспорт плейлистов: `tests/playlist-smoke.js` (drop M3U/PLS, дубли,
  пустой плейлист, JSON-импорт, кнопки и M3U-экспорт, `ok: true`); экспорт
  берёт только станции активной панели (`store.getPanelStations()`) — проверить
  фильтр и вкладку «Избранные» перед нажатием;
- отмена удаления: `tests/undo-smoke.js` (удаление станции/группы через
  подтверждение → тост «Вернуть» → восстановление id, группы, ★, `ok: true`);
- «Вид»: меню-поповер, плитка 3×2, сегменты панели/полосы, `html[data-panels]`,
  computed `backdrop-filter` для `solid/soft/glass`, светлая тема;
- перетаскивание: `tests/drag-visual.js` (якорь, компактность, лаг/возврат,
  drop в группу, скриншоты); отдельно touch-удержание на 390px и порядок
  избранного/группы/групп после reload;
- «Только рабочие»: пусто без проверок, 1–2 живые станции, обновление во время
  проверки, счётчик «N из M»;
- производительный режим: `body.is-perf-mode`, остановка rAF (счётчик кадров),
  запрет проверок/поиска/записи, только избранное, выход по бейджу, persist;
- колесо громкости: `+5%` за деление, `defaultPrevented`, подсказка, mute;
- корректировка станции: окно поверх формы, дедуп URL, лимит 6, сохранение формы.

**Минимальный ручной чек-лист:**
- меню открывается/закрывается, `Esc` работает;
- вкладки переключаются, фильтр группы включает вкладку станций;
- создание группы с дубликатом имени даёт ошибку, без дубликата — карточку;
- добавление станции с `ftp://` даёт ошибку, с `https://` — строку в списке;
- play/pause меняет иконку и статус; при CORS — compat и звук;
- прогресс-бар появляется при проверке и исчезает;
- кнопка «Визуализация» скрывает панели, фон занимает экран, `Esc` возвращает всё;
- мобильная ширина 390px без горизонтального скролла;
- производительный режим включается/выключается без перезагрузки, бейдж виден;
- перетаскивание мышью и пальцем не мешает обычному клику по станции;
- командная палитра открывается по `Ctrl/⌘+K` и из «Данные → Командная палитра»,
  фильтрует команды/станции, `Enter` запускает, `Esc` закрывает, в поле ввода и
  при открытом окне сочетание не перехватывается; на 390px и в светлой теме
  список читаем, без горизонтального скролла;
- плавающий мини-плеер (если браузер поддерживает Document PiP): «Вид →
  Плавающий мини-плеер» открывает пульт поверх окон, ▶/⏭/громкость меняют
  тот же эфир (проверить синхронность с главным окном), закрытие PiP не
  глушит звук, повторное открытие работает; в браузере без API пункта в
  меню и палитре нет.

---

## 15. Definition of Done

- [ ] Логика меняется только через `MR.store`; события публикуются.
- [ ] Нет новых `innerHTML` с пользовательскими данными.
- [ ] Нет `alert/confirm/prompt` и второго rAF/AudioContext
      (исключение — временный цикл перетаскивания, он живёт только во время жеста).
- [ ] `node --check` пройден; `store` 48/48, `autocheck` 20/20 и остальные
      специализированные тесты зелёные; для правок перетаскивания —
      `tests/drag-visual.js` (`ok: true`), для фонов —
      `tests/backgrounds.test.js` и `tests/background-smoke.js`.
- [ ] Для визуальных правок проверены 390px и 1440px, светлая тема.
- [ ] Новая фоновая работа гейтится производительным режимом.
- [ ] Для новой команды/модуля/поля обновлены `AI_PROMPT.md` и, при
      необходимости, `ARCHITECTURE.md`/`README.md`.
- [ ] В ответе указано, какие файлы изменены и чем проверено.

---

## 16. Приоритет источников истины

1. Код — окончательная истина.
2. `AI_PROMPT.md` — контракты, маршруты, правила (этот файл).
3. `ARCHITECTURE.md` — глубокие потоки данных и инварианты.
4. `README.md` — пользовательское поведение и запуск.

Если правка меняет архитектуру (новый модуль, команда, событие, поле состояния,
DOM-id, режим визуализации), **сразу обнови §3–§11**, чтобы следующая нейросеть
не читала код заново.

---

## 17. Цели развития

> Все цели в этом разделе утверждены и подлежат выполнению. Можно самостоятельно
> выбирать и реализовывать их без отдельного поручения или подтверждения владельца.
> Приоритеты и зависимости помогают определить порядок работы.
> Согласование с владельцем нужно только для добавления новых целей в список.
> Это цели, не действующие контракты: перед работой сверяйся с кодом и §1–§16.
> После проверки по §15 убери выполненный пункт из списка в том же коммите,
> в котором добавлены тесты и обновлена документация.

Для исправлений сначала воспроизведи сценарий тестом. Пути `core/`, `ui/`,
`services/` ниже считаются от `js/`. ID сохраняются, пропуски намеренны.

### P0 — сохранность данных

### P2 — новые возможности


### P3 — качество и сопровождение

### Мелкое / техдолг

- [ ] **Браузерные CDP-проверки новых фич** — частично покрыто
  (см. §14, сводка `newChecks` в `browser-smoke.js`): скорость записей,
  ▶-предпрослушивание в поиске (стаб Audio, без сети), кнопка 🔗 в строке,
  двойной клик EQ, резервная копия (`tests/backup.test.js`), предпросмотр
  импорта (`tests/import-preview.test.js`), автоповтор, `Ctrl+↑/↓` и
  `#reorder-live` (остались: автоповтор и клавиатурная перестановка —
  последняя требует реального клика мышью в CDP, помечена ручной), «Пульт»
  (U3: `pultDefault`, `pultLayout`, `pultSort`, `pultSearch`, `pultFavorite`,
  `pultRowMenu`, `pultRowEdit`, `pultPanelToggle`, `pultSettings`, `pultPanels`,
  `pultBackground`, `pultBackgroundRestored`, `pultSearchFocus`, `pultPalette`,
  `pultPaletteEqualizer`, `pultPaletteSettings`, `pultBack`, `pultAudio`,
  `pultMobile`, `pultZoom`). Сверяйся с `newChecksFailed` в выводе smoke.
  Сам `browser-smoke` запускается из `tests/run-all.js` автоматически
  (T4, см. §14).

#### Статистика — когда, сколько и что я слушал

- [x] **Свой лёгкий Canvas с кнопками для календарной тепловой карты прослушивания**.
  Все клетки — скруглённые квадратики, вся тепловая карта помещается на панели
  без скролбаров. Реализовано: `js/ui/stats-heatmap.js` (`MR.statsHeat`) рисует
  годовую решётку 53×7 из модели `statsUI.buildHeatmapModel` на canvas — клетки
  со скруглением ~3–4px, уровни `--accent-3` + прозрачность, off-дни тонкой
  рамкой, подписи месяцев/дней недели в canvas; клетка = (ширина − подписи)/53
  недели (7–14px), высота canvas вычислена, ResizeObserver пересчитывает;
  клик по клетке → hit-test → `selectHeatmapDay`, клавиатура (стрелки/Enter/Esc)
  на canvas (`tabindex="0"`, `role="grid"`), выбранная клетка — рамка акцента,
  сегодня — пунктир; рисование по событию, без rAF; DPR ≤2. Тесты:
  `tests/stats-heatmap-canvas.test.js` (геометрия/пиксели/hit-test/выбор/resize),
  обновлён `tests/stats-heatmap.test.js` (модель + детали через canvas-модуль).

#### UX-баги интерфейса (от владельца)

Выполнены и описаны в §1/§7/§10: B1 — полоса прогресса fixed внизу;
B2 — стабильная ячейка счётчика станций; B3 — фон активной кнопки периода
статистики; B6 — гейт живости перед остановками в `services/audio.js`
(§8, `tests/audio-watchdog.test.js`). Тесты контракта —
`tests/ui-fixes.test.js` (12 проверок); для B6 —
`tests/audio-watchdog.test.js` (10 сценариев: спуриозные waiting/stalled/
error при живой позиции, настоящая тишина/ошибка, возврат playing без
события, пауза/таймер сна, connect-фаза).

#### Сырые цели от главного лида:

(выполнено: перетаскивание избранных в производительном режиме — §10.1 п.6,
`tests/perf-drag.test.js`)
