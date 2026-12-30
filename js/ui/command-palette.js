/**
 * ui/command-palette.js — командная палитра (хоткей Ё/`/Backquote).
 *
 * Единый поиск по действиям приложения и станциям из стора. Палитра
 * открывается поверх страницы через MR.modal, поэтому focus trap, Esc и
 * возврат фокуса остаются общими. В минималистичном режиме из станций
 * показываются только видимые (избранные) — как и в остальном интерфейсе.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;

  /** Сколько строк максимум показываем в списке. */
  const LIMIT = 30;

  /**
   * Статические команды. Действие выполняется через шину команд, а не
   * напрямую, чтобы палитра не обходила проверки и уведомления модулей.
   */
  const COMMANDS = [
    {
      id: "view:stations",
      title: "Все станции",
      hint: "Перейти к списку станций",
      icon: "📻",
      kind: "Раздел",
      keywords: "радио список станции коллекция",
    },
    {
      id: "view:favorites",
      title: "Избранные",
      hint: "Перейти к избранным станциям",
      icon: "★",
      kind: "Раздел",
      keywords: "избранное любимые звезда",
    },
    {
      id: "view:equalizer",
      title: "Эквалайзер",
      hint: "Полосы, пресеты и сохранённые настройки",
      icon: "🎛",
      kind: "Раздел",
      keywords: "звук тембр пресет эквалайзер",
    },
    {
      id: "view:recordings",
      title: "Записи эфира",
      hint: "Архив записей и прослушивание",
      icon: "⏺",
      kind: "Раздел",
      keywords: "записи архив эфир",
    },
    {
      id: "playback:toggle",
      title: "Воспроизвести / пауза",
      hint: "Переключить плеер",
      icon: "▶",
      kind: "Плеер",
      keywords: "играть пауза плей плеер запуск",
    },
    {
      id: "playback:stop",
      title: "Остановить воспроизведение",
      hint: "Полностью остановить радио",
      icon: "■",
      kind: "Плеер",
      keywords: "стоп остановить плеер",
    },
    {
      id: "playback:next",
      title: "Следующая станция",
      hint: "Перейти по видимому списку",
      icon: "⏭",
      kind: "Плеер",
      keywords: "next следующий вперёд",
    },
    {
      id: "playback:prev",
      title: "Предыдущая станция",
      hint: "Вернуться по видимому списку",
      icon: "⏮",
      kind: "Плеер",
      keywords: "prev предыдущий назад",
    },
    {
      id: "playback:random",
      title: "Случайная станция",
      hint: "Включить случайную из видимых",
      icon: "🎲",
      kind: "Плеер",
      keywords: "случайная рандом шафл",
    },
    {
      id: "playback:mute",
      title: "Выключить / включить звук",
      hint: "Переключить mute",
      icon: "🔇",
      kind: "Плеер",
      keywords: "звук mute тишина без звука",
    },
    {
      id: "station:add",
      title: "Добавить станцию",
      hint: "Новая станция с источниками",
      icon: "➕",
      kind: "Коллекция",
      keywords: "новая станция добавить создать",
    },
    {
      id: "search:open",
      title: "Поиск станций по каталогам",
      hint: "Radio Browser, SomaFM, Radio Paradise и другие",
      icon: "🔎",
      kind: "Коллекция",
      keywords: "поиск найти каталог станции",
    },
    {
      id: "group:create",
      title: "Создать группу",
      hint: "Объединить станции в группу",
      icon: "🗂",
      kind: "Коллекция",
      keywords: "группа группировка создать",
    },
    {
      id: "health:check",
      title: "Проверить станции",
      hint: "Ручная проверка источников",
      icon: "🔄",
      kind: "Сервис",
      keywords: "проверка здоровье источники health",
    },
    {
      id: "record:toggle",
      title: "Начать / остановить запись эфира",
      hint: "Сохранить фрагмент в архив записей",
      icon: "⏺",
      kind: "Сервис",
      keywords: "запись записать эфир rec",
    },
    {
      id: "stats:open",
      title: "Статистика прослушивания",
      hint: "Время по станциям и жанрам",
      icon: "📊",
      kind: "Сервис",
      keywords: "статистика время отчёт",
    },
    {
      id: "settings:open",
      title: "Настройки приложения",
      hint: "Вид, фон, звук, данные",
      icon: "⚙",
      kind: "Сервис",
      keywords: "настройки параметры конфигурация",
    },
    {
      id: "shortcuts:open",
      title: "Горячие клавиши",
      hint: "Полный список сочетаний",
      icon: "⌨",
      kind: "Сервис",
      keywords: "клавиши подсказка справка",
    },
    {
      id: "ui:theme",
      title: "Сменить тему",
      hint: "Светлая / тёмная / как в системе",
      icon: "◐",
      kind: "Сервис",
      keywords: "тема светлая тёмная системная авто оформление",
    },
    {
      id: "ui:perf-mode",
      title: "Минималистичный режим",
      hint: "Только плеер и избранные станции",
      icon: "⚡",
      kind: "Сервис",
      keywords: "минимализм лёгкий простой",
    },
    {
      id: "ui:viz-mode",
      title: "Режим визуализации",
      hint: "Полноэкранный фон и скрытие панелей",
      icon: "🌌",
      kind: "Сервис",
      keywords: "визуализация фон полноэкранный",
    },
  ];

  /**
   * Команды, зависящие от возможностей браузера. Пункт «Плавающий
   * мини-плеер» показывается только при поддержке Document PiP API;
   * иначе его скрывают и в меню «Вид», и в палитре (не показываем
   * нерабочий пункт).
   */
  const OPTIONAL_COMMANDS = [
    {
      id: "ui:pip",
      title: "Плавающий мини-плеер",
      hint: "Пульт поверх других окон (Document PiP)",
      icon: "🪟",
      kind: "Сервис",
      keywords: "плавающее окно pip picture-in-picture мини-плеер пульт поверх",
    },
  ];

  let modal = null;
  let input = null;
  let list = null;
  let empty = null;
  let initialized = false;
  let items = [];
  let activeIndex = -1;
  let offs = [];

  /**
   * Чистая фильтрация: все слова запроса должны встретиться в строке.
   * Использует общий хелпер matchSearchQuery (F13) — тот же, что и в
   * getVisibleStations, поэтому запрос «рок  елка» ведёт себя одинаково
   * в списке станций и в палитре. Нормализация (ё→е) — общий
   * normalizeSearchText из core/utils.js.
   * @param {Array} source
   * @param {string} query
   * @param {number} [limit]
   * @returns {Array}
   */
  function filterItems(source, query, limit) {
    const matched = (source || []).filter(function (item) {
      if (!item) return false;
      return MR.utils.matchSearchQuery(
        [item.title, item.hint, item.kind, item.keywords],
        query
      );
    });
    return typeof limit === "number" && limit > 0 ? matched.slice(0, limit) : matched;
  }

  function commandItems() {
    const pipSupported = MR.pip && MR.pip.supported;
    const optional = pipSupported ? OPTIONAL_COMMANDS : [];
    const perfAvailable = typeof store.isPerfModeAvailable === "function"
      ? store.isPerfModeAvailable()
      : true;
    // Пункт минималистичного режима — настройка «Карточек»: в компоновке,
    // которая его не поддерживает, команды в палитре нет.
    const commands = COMMANDS.filter(function (command) {
      return perfAvailable || command.id !== "ui:perf-mode";
    });

    return commands.concat(optional).map(function (command) {
      return {
        id: command.id,
        title: command.title,
        hint: command.hint,
        icon: command.icon,
        kind: command.kind,
        keywords: command.keywords,
        run: function () {
          return MR.commands.run(command.id);
        },
      };
    });
  }

  function stationItems() {
    const state = store.state;
    const stations = store.isPerfModeActive() && typeof store.getVisibleStations === "function"
      ? store.getVisibleStations()
      : state.stations;
    const playback = state.playback || {};
    // Радиокнопки 1–9 (F15): id станции → цифра, для подписи пункта.
    const hotkeys = typeof store.getStationHotkeys === "function"
      ? store.getStationHotkeys()
      : {};
    const digitById = {};
    Object.keys(hotkeys).forEach(function (digit) {
      digitById[hotkeys[digit]] = digit;
    });

    return (stations || []).map(function (station) {
      const current = playback.stationId === station.id;
      const digit = digitById[station.id];
      return {
        id: "station:" + station.id,
        title: digit ? digit + " · " + station.name : station.name,
        hint: [
          current ? "сейчас в плеере" : "",
          station.genre || "",
        ].filter(Boolean).join(" · "),
        icon: station.emoji || "📻",
        kind: "Станция",
        keywords: [station.name, station.genre, "станция", "радио",
          digit ? digit + " цифра радиокнопка кнопка горячая" : ""].join(" "),
        run: function () {
          return MR.commands.run("station:play", {
            dataset: { stationId: station.id },
          });
        },
      };
    });
  }

  /** Команды + станции из стора. */
  function buildItems() {
    return commandItems().concat(stationItems());
  }

  function isOpen() {
    return Boolean(modal && MR.modal && typeof MR.modal.isOpen === "function" && MR.modal.isOpen(modal));
  }

  function scrollActive() {
    if (activeIndex < 0 || !list) return;
    const node = list.children && list.children[activeIndex];
    if (node && typeof node.scrollIntoView === "function") {
      try {
        node.scrollIntoView({ block: "nearest" });
      } catch (error) {
        /* старый браузер без options */
      }
    }
  }

  /**
   * T13: набор значков — capability iconSet активного адаптера.
   * "svg" — фирменные иконки «Пульта», иначе (и без layouts) — эмодзи.
   */
  function usesSvgIcons() {
    const layouts = MR.layouts;
    if (!layouts || typeof layouts.capabilities !== "function") return false;
    return layouts.capabilities().iconSet === "svg";
  }

  function render() {
    if (!list) return;
    const query = input ? input.value : "";
    const svgIcons = usesSvgIcons();
    items = filterItems(buildItems(), query, LIMIT);
    if (!items.length) {
      activeIndex = -1;
    } else if (activeIndex < 0 || activeIndex >= items.length) {
      activeIndex = 0;
    }

    list.textContent = "";

    items.forEach(function (item, index) {
      const active = index === activeIndex;
      const option = dom.el("li", {
        class: "palette-item" + (active ? " is-active" : ""),
        attrs: {
          role: "option",
          id: "palette-option-" + index,
          "aria-selected": String(active),
        },
      },
        dom.el("button", {
          type: "button",
          class: "palette-item__button",
          dataset: { paletteIndex: String(index), paletteId: item.id },
          attrs: { tabindex: "-1" },
        },
          (function () {
            const icon = dom.el("span", {
              class: "palette-item__icon",
              attrs: { "aria-hidden": "true" },
            });
            if (svgIcons && MR.pultIcons && typeof MR.pultIcons.forCommand === "function") {
              icon.setAttribute("data-pult-icon", MR.pultIcons.forCommand(item.id));
            } else {
              icon.textContent = item.icon || "•";
            }
            return icon;
          })(),
          dom.el("span", { class: "palette-item__body" },
            dom.el("span", { class: "palette-item__title", text: item.title }),
            item.hint
              ? dom.el("span", { class: "palette-item__hint", text: item.hint })
              : null
          ),
          dom.el("span", { class: "palette-item__kind", text: item.kind })
        )
      );
      list.appendChild(option);
    });

    if (svgIcons && MR.pultIcons && typeof MR.pultIcons.apply === "function") {
      MR.pultIcons.apply(list);
    }

    list.hidden = items.length === 0;

    if (empty) {
      empty.hidden = items.length > 0;
      if (!items.length) {
        empty.textContent = query
          ? "Ничего не найдено. Попробуйте другой запрос."
          : "Нет доступных команд.";
      } else {
        empty.textContent = "";
      }
    }

    if (input) {
      if (items.length) {
        input.setAttribute("aria-activedescendant", "palette-option-" + activeIndex);
      } else {
        input.removeAttribute("aria-activedescendant");
      }
    }

    scrollActive();
  }

  function moveActive(delta) {
    if (!items.length) return;
    if (activeIndex < 0) {
      activeIndex = delta >= 0 ? 0 : items.length - 1;
    } else {
      activeIndex = (activeIndex + delta + items.length) % items.length;
    }
    render();
  }

  function setActive(index) {
    if (!items.length) return;
    activeIndex = Math.max(0, Math.min(items.length - 1, index));
    render();
  }

  function executeIndex(index) {
    const item = items[index];
    if (!item) return false;
    closePalette();
    try {
      const result = item.run();
      if (result === false && MR.toast && typeof MR.toast.error === "function") {
        MR.toast.error("Команда сейчас недоступна.");
      }
      return result !== false;
    } catch (error) {
      console.error("[MultiRadio] Ошибка команды палитры:", error);
      if (MR.toast && typeof MR.toast.error === "function") {
        MR.toast.error("Не удалось выполнить команду.");
      }
      return false;
    }
  }

  function onInput() {
    activeIndex = 0;
    render();
  }

  function onKeydown(event) {
    if (!isOpen() || !event) return;
    if (event.isComposing) return;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(items.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      executeIndex(activeIndex);
    }
  }

  function onListClick(event) {
    const target = event && event.target;
    const button = target && typeof target.closest === "function"
      ? target.closest("[data-palette-index]")
      : null;
    if (!button || !button.dataset) return;
    const index = parseInt(button.dataset.paletteIndex, 10);
    if (!isNaN(index)) executeIndex(index);
  }

  function onModalClose() {
    activeIndex = -1;
    items = [];
    if (list) list.textContent = "";
    if (input) input.value = "";
  }

  function openPalette() {
    if (!initialized) init();
    if (!modal || !input || !list) return false;
    if (isOpen()) {
      input.focus();
      return true;
    }

    input.value = "";
    activeIndex = 0;
    items = filterItems(buildItems(), "", LIMIT);
    render();
    MR.modal.open(modal, {
      initialFocus: input,
      onClose: onModalClose,
    });
    return true;
  }

  function closePalette() {
    if (!isOpen()) return;
    MR.modal.close(modal, { reason: "palette" });
  }

  function onStoreChange() {
    if (isOpen()) render();
  }

  function init() {
    if (initialized) return;
    initialized = true;

    MR.commands.register("ui:command-palette", openPalette);

    if (!dom) return;
    modal = dom.$("#modal-palette");
    input = dom.$("#palette-input");
    list = dom.$("#palette-list");
    empty = dom.$("#palette-empty");
    if (!modal || !input || !list) return;

    input.addEventListener("input", onInput);
    input.addEventListener("keydown", onKeydown);
    list.addEventListener("click", onListClick);

    if (store && typeof store.on === "function") {
      ["stations", "favorites", "ui"].forEach(function (event) {
        offs.push(store.on(event, onStoreChange));
      });
    }
    // T13: набор значков зависит от активного представления; палитра не
    // закрывается при переключении, поэтому перестраиваем открытый список.
    if (MR.layouts && typeof MR.layouts.onChange === "function") {
      offs.push(MR.layouts.onChange(onStoreChange));
    }
  }
  function dispose() {
    if (isOpen()) closePalette();
    offs.forEach(function (off) {
      if (typeof off === "function") off();
    });
    offs = [];
    if (input) {
      input.removeEventListener("input", onInput);
      input.removeEventListener("keydown", onKeydown);
    }
    if (list) list.removeEventListener("click", onListClick);
    modal = null;
    input = null;
    list = null;
    empty = null;
    initialized = false;
    activeIndex = -1;
    items = [];
  }

  MR.commandPalette = {
    init: init,
    dispose: dispose,
    open: openPalette,
    close: closePalette,
    isOpen: isOpen,
    buildItems: buildItems,
    filterItems: filterItems,
  };
})(window);
