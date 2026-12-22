/**
 * ui/voice-search.js — голосовой подбор станции.
 *
 * Распознавание речи — Web Speech API (браузер, ru-RU). Понимание запроса:
 *  • если доступна встроенная on-device модель Chrome (Prompt API / LanguageModel),
 *    она выбирает станцию из сохранённых;
 *  • иначе — локальный матчер по названиям, жанрам и словарю синонимов.
 * Никаких внешних API-ключей и серверов.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const dom = MR.dom;
  const store = MR.store;
  const utils = MR.utils;

  /** Смысловые группы: ключи в запросе → слова в жанрах станций. */
  const GENRE_HINTS = [
    {
      keys: ["джаз", "jazz", "блюз", "blues", "саксофон", "свинг", "swing", "лаунж", "lounge"],
      words: ["jazz", "blues", "swing", "lounge", "spy"],
    },
    {
      keys: ["рок", "rock", "гитар", "метал", "metal", "панк", "punk", "альтернатив"],
      words: ["rock", "metal", "punk", "guitar", "eclectic"],
    },
    {
      keys: ["электрон", "electronic", "техно", "techno", "хаус", "house", "dance", "танц", "клуб", "club", "idm", "хит"],
      words: ["dance", "electronic", "techno", "house", "club", "pop"],
    },
    {
      keys: ["эмбиент", "ambient", "спокойн", "relax", "расслаб", "чилл", "chill", "медитац", "drone", "дрон", "сон", "sleep", "фонов"],
      words: ["ambient", "drone", "chill", "downtempo", "lounge"],
    },
    {
      keys: ["поп", "pop", "весел", "позитив"],
      words: ["pop", "хиты", "dance"],
    },
    {
      keys: ["работ", "work", "фокус", "focus", "концентрац", "учёб", "учеб", "study"],
      words: ["ambient", "downtempo", "chill", "drone", "lounge"],
    },
    {
      keys: ["вечер", "evening", "ночь", "night", "романт", "romantic", "ужин"],
      words: ["lounge", "jazz", "chill", "downtempo"],
    },
    {
      keys: ["русск", "russian", "наше", "отечествен"],
      words: ["русский", "russian", "наше"],
    },
    {
      keys: ["world", "мир", "этник", "folk", "фолк"],
      words: ["world", "folk"],
    },
  ];

  const STOP_WORDS = new Set([
    "привет", "хочу", "хотел", "хотела", "сегодня", "послушать", "послушаю",
    "включи", "включить", "поставь", "пожалуйста", "мне", "бы", "что", "нибудь",
    "какую", "какой", "давай", "можно", "немного", "радио", "музыку", "музыка",
    "звук", "настроение", "под", "для", "the", "and", "please", "play", "listen",
  ]);

  let button = null;
  let live = null;
  let recognition = null;
  let listening = false;
  let processing = false;
  let lastTranscript = "";
  /**
   * Сессия обработки запроса (A11): растёт при ручном выборе, стопе, dispose
   * и новом запросе, поэтому поздние ответы модели/распознавания и локальный
   * подбор устаревшей сессии не меняют звук.
   */
  let currentGeneration = 0;

  const SpeechRecognitionClass = global.SpeechRecognition || global.webkitSpeechRecognition;
  const supported = Boolean(SpeechRecognitionClass);

  /**
   * №14 (F13): нормализация через общий utils.normalizeSearchText —
   * нижний регистр и ё→е, как во всех локальных поисках по коллекции.
   * Дальше своя очистка (только буквы/цифры) для сопоставления с речью.
   */
  function normalize(text) {
    return utils.normalizeSearchText(text)
      .replace(/[^a-zа-я0-9\s]/gi, " ") // ё уже сведён к е нормализатором
      .replace(/\s+/g, " ")
      .trim();
  }

  function tokens(text) {
    return normalize(text)
      .split(" ")
      .filter(function (token) {
        return token.length >= 3 && !STOP_WORDS.has(token);
      });
  }

  /** Локальная оценка станции под запрос. */
  function scoreStation(station, query) {
    const name = normalize(station.name);
    const genre = normalize(station.genre);
    const haystack = name + " " + genre;
    let score = 0;

    if (name && query.indexOf(name) !== -1) score += 20;

    tokens(query).forEach(function (token) {
      if (name.indexOf(token) !== -1) score += 8;
      else if (genre.indexOf(token) !== -1) score += 6;
    });

    GENRE_HINTS.forEach(function (hint) {
      const queryHit = hint.keys.some(function (key) { return query.indexOf(key) !== -1; });
      if (!queryHit) return;
      const stationHit = hint.words.some(function (word) { return haystack.indexOf(word) !== -1; });
      if (stationHit) score += 10;
    });

    return score;
  }

  /** Возвращает лучшую станцию по тексту запроса или null. */
  function match(text) {
    const query = normalize(text);
    if (!query) return null;

    let best = null;
    let bestScore = 0;

    store.state.stations.forEach(function (station) {
      const score = scoreStation(station, query);
      if (score > bestScore) {
        bestScore = score;
        best = station;
      }
    });

    return bestScore >= 6 ? best : null;
  }

  function setStatus(text) {
    if (!live) return;
    if (!text) {
      live.hidden = true;
      live.textContent = "";
      live.classList.remove("is-busy");
      return;
    }
    live.hidden = false;
    live.textContent = text;
  }

  function setListening(next) {
    listening = Boolean(next);
    if (!button) return;
    button.classList.toggle("is-listening", listening);
    button.setAttribute("aria-pressed", String(listening));
    if (listening) setStatus("🎤 Слушаю…");
    else if (!processing) setStatus("");
  }

  function chooseStation(station, transcript) {
    if (!station) {
      setStatus("");
      MR.toast.warning("Не понял, что включить. Попробуйте назвать жанр или станцию.");
      return;
    }

    MR.audio.playStation(station.id);
    MR.toast.success("Включаю «" + station.name + "» — по запросу «" + transcript + "».");
    setTimeout(function () { setStatus(""); }, 1600);
  }

  /** Ручное действие с плеером (включение/стоп) отменяет ждущий голосовой ответ. */
  function onPlaybackChange(payload) {
    const current = payload || store.state.playback;
    if (current.isPlaying || (current.status === "idle" && !current.isPlaying)) {
      currentGeneration += 1;
    }
  }

  /** Пытаемся использовать встроенную бесплатную модель Chrome, если она готова. */
  async function askBuiltInAI(transcript, session) {
    const LanguageModel = global.LanguageModel ||
      (global.ai && global.ai.languageModel) || null;
    if (!LanguageModel) return null;

    try {
      if (typeof LanguageModel.availability === "function") {
        const availability = await LanguageModel.availability();
        if (availability !== "available") return null;
      }

      const stations = store.state.stations.map(function (station) {
        return station.id + " | " + station.name + " | " + station.genre;
      });

      const modelSession = await LanguageModel.create({
        systemPrompt:
          "Ты помогаешь выбрать интернет-радиостанцию. Пользователь диктует, что хочет послушать. " +
          "Выбери ровно одну станцию из списка и верни только её id, без пояснений.",
      });
      if (session.generation !== currentGeneration) {
        if (typeof modelSession.destroy === "function") modelSession.destroy();
        return undefined;
      }

      const answer = await Promise.race([
        modelSession.prompt(
          "Станции (id | название | жанр):\n" + stations.join("\n") +
          "\n\nЗапрос: «" + transcript + "»\nОтветь только id."
        ),
        new Promise(function (resolve) {
          session.promptTimer = setTimeout(function () { resolve(""); }, 8000);
        }),
      ]);

      if (typeof modelSession.destroy === "function") modelSession.destroy();

      if (session.generation !== currentGeneration) return undefined;

      const id = String(answer === undefined ? "" : answer).trim().replace(/[^a-z0-9-]/gi, "");
      return id ? store.findStation(id) : null;
    } catch (error) {
      return null;
    }
  }

  /**
   * Подбор станции по услышанной фразе. Все источники результата (модель и
   * локальный матчер) обязаны проверить сессию перед действием (A11): за 8 с
   * ожидания пользователь мог включить станцию вручную, остановить эфир или
   * нажать другую голосовую кнопку. Поздний ответ звука не меняет.
   */
  async function processTranscript(transcript) {
    const session = { generation: currentGeneration, promptTimer: null };
    processing = true;
    setStatus("«" + transcript + "» — подбираю…");

    let station;
    try {
      station = await askBuiltInAI(transcript, session);
    } catch (error) {
      station = null;
    }

    if (session.promptTimer) {
      clearTimeout(session.promptTimer);
      session.promptTimer = null;
    }

    // Сессия устарела: ручной выбор, стоп, dispose или новый голосовой запрос.
    if (session.generation !== currentGeneration) {
      processing = false;
      return;
    }

    if (!station) station = match(transcript);

    processing = false;
    chooseStation(station, transcript);
  }

  function startListening() {
    if (!supported) {
      MR.toast.warning("Браузер не поддерживает распознавание речи. Попробуйте Chrome или Edge.");
      return;
    }
    if (listening) {
      stopListening();
      return;
    }
    if (processing) return;

    // Новый запрос начинает новую сессию: поздний ответ модели на прежний
    // запрос не перебьёт свежий выбор.
    currentGeneration += 1;

    try {
      if (!recognition) {
        recognition = new SpeechRecognitionClass();
        recognition.lang = "ru-RU";
        recognition.interimResults = true;
        recognition.continuous = false;
        recognition.maxAlternatives = 1;

        recognition.onresult = function (event) {
          let finalText = "";
          let interim = "";
          for (let i = event.resultIndex; i < event.results.length; i += 1) {
            const result = event.results[i];
            if (result.isFinal) finalText += result[0].transcript;
            else interim += result[0].transcript;
          }
          if (interim) setStatus("🎤 " + interim.trim());
          if (finalText) lastTranscript = finalText.trim();
        };

        recognition.onerror = function (event) {
          setListening(false);
          processing = false;
          // Ошибка распознавания закрывает сессию и её таймер: следующий
          // запрос должен работать с чистого листа.
          currentGeneration += 1;
          setStatus("");
          if (event && event.error === "not-allowed") {
            MR.toast.error("Нет доступа к микрофону: разрешите его в настройках браузера.");
          } else if (event && event.error === "no-speech") {
            MR.toast.warning("Не расслышал — попробуйте ещё раз.");
          } else if (event && event.error !== "aborted") {
            MR.toast.error("Не удалось распознать речь.");
          }
        };

        recognition.onend = function () {
          setListening(false);
          if (lastTranscript && !processing) {
            const transcript = lastTranscript;
            lastTranscript = "";
            processTranscript(transcript);
          } else if (!processing) {
            setStatus("");
          }
        };
      }

      lastTranscript = "";
      recognition.start();
      setListening(true);
    } catch (error) {
      setListening(false);
      currentGeneration += 1;
      MR.toast.error("Не удалось запустить микрофон: " + (error.message || error));
    }
  }

  function stopListening() {
    if (!recognition) return;
    try { recognition.stop(); } catch (error) { /* уже остановлено */ }
  }

  function init() {
    button = dom.$("#voice-search-btn");
    live = dom.$("#voice-live");
    if (!button) return;

    if (!supported) {
      button.title = "Голосовой поиск не поддерживается этим браузером";
    }

    MR.commands.registerMany({
      "search:voice": startListening,
    });

    // Ручной выбор станции или стоп эфира отменяют ждущий ответ модели.
    offPlayback = store.on("playback", onPlaybackChange);
  }

  let offPlayback = null;
  /* T12: подписка «Карточек»; в фоне не нужна. */
  let active = true;
  let disposed = false;

  function setActive(next) {
    const value = Boolean(next);
    if (disposed || value === active) return;
    active = value;
    if (!value) {
      if (typeof offPlayback === "function") {
        offPlayback();
        offPlayback = null;
      }
      if (listening) stopListening();
      return;
    }
    ensureSubscribed();
  }

  function ensureSubscribed() {
    if (!offPlayback && !disposed && store && typeof store.on === "function") {
      offPlayback = store.on("playback", onPlaybackChange);
    }
  }

  function dispose() {
    disposed = true;
    if (offPlayback) {
      offPlayback();
      offPlayback = null;
    }
    // Поздний onend после dispose не должен запускать подбор (A11):
    // помечаем обработку, снимаем recognition и закрываем сессию.
    processing = true;
    if (recognition) {
      try { recognition.abort(); } catch (error) { /* уже остановлено */ }
      recognition = null;
    }
    currentGeneration += 1;
    processing = false;
    listening = false;
    lastTranscript = "";
    if (live) setStatus("");
  }

  MR.voiceSearch = {
    init: init,
    dispose: dispose,
    setActive: setActive,
    start: startListening,
    stop: stopListening,
    match: match,
    supported: supported,
  };
})(window);
