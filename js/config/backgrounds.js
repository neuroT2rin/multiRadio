/**
 * config/backgrounds.js — каталог фонов-изображений для оформления плеера.
 *
 * Только данные: идентификаторы, русские названия, прямые ссылки на
 * изображения и палитра, выведенная из картинки. Никаких локальных файлов —
 * фоны не входят в репозиторий и не требуют сборки.
 *
 * Источники — Wikimedia Commons (upload.wikimedia.org). Викисклад отдаёт
 * превью только стандартных ширин (500/960/1280/1920/3840, см. T414805);
 * 640/2048/2560/2880 возвращают HTTP 400. Поэтому фон описывается путём к
 * файлу, а адреса превью собирает `variant()`:
 *   url    — 3840 px, максимальное превью: ссылка «Поделиться» и запасные
 *            браузеры без `srcset`;
 *   thumb  —  960 px, быстрый первый кадр (пока грузится крупный вариант);
 *   tile   —  500 px, превью-плитка в галерее настроек;
 *   srcset — 960/1280/1920/3840 с дескрипторами `w`: браузер сам выбирает
 *            вариант по ширине окна и DPR (никаких 2560 px — их не отдают).
 *
 * Палитра: `accent` — насыщенный светлый акцент, читаемый на тёмной
 * поверхности #101a2c (контраст >= 3:1); `ink` — цвет текста на accent
 * (контраст >= 4.5:1); `accent2`/`accent3` — соседние тона того же оттенка
 * (контраст на #101a2c >= 2.5:1). Все цвета — #rrggbb в нижнем регистре.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  const BASE = "https://upload.wikimedia.org/wikipedia/commons/thumb/";
  const SRCSET_WIDTHS = [960, 1280, 1920, 3840];
  const WIDE_WIDTH = 3840;
  const THUMB_WIDTH = 960;
  const TILE_WIDTH = 500;

  /** Адрес превью шириной `width` px для пути "e/ea/Carina_Nebula.jpg". */
  function variant(path, width) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    return BASE + path + "/" + width + "px-" + name;
  }

  /** Собирает пресет: адреса превью и srcset из пути к файлу на Commons. */
  function preset(item) {
    return {
      id: item.id,
      name: item.name,
      url: variant(item.path, WIDE_WIDTH),
      thumb: variant(item.path, THUMB_WIDTH),
      tile: variant(item.path, TILE_WIDTH),
      srcset: SRCSET_WIDTHS.map(function (width) {
        return variant(item.path, width) + " " + width + "w";
      }).join(", "),
      accent: item.accent,
      accent2: item.accent2,
      accent3: item.accent3,
      ink: item.ink,
      credit: "Wikimedia Commons",
    };
  }

  const catalog = [
    // --- Космос ---
    {
      id: "carina",
      name: "Туманность Киля",
      path: "e/ea/Carina_Nebula.jpg",
      accent: "#65d1ec",
      accent2: "#6ca3e9",
      accent3: "#57ead2",
      ink: "#070c0e",
    },
    {
      id: "andromeda",
      name: "Галактика Андромеды",
      path: "6/60/Galaxie_d%27Androm%C3%A8de_M31.jpg",
      accent: "#f0b275",
      accent2: "#edde7d",
      accent3: "#ee7968",
      ink: "#0e0a07",
    },
    {
      id: "earth",
      name: "Земля из космоса",
      path: "2/2c/North_America_from_low_orbiting_satellite_Suomi_NPP.jpg",
      accent: "#5ea1ed",
      accent2: "#6674ea",
      accent3: "#51d2ec",
      ink: "#070a0e",
    },

    // --- Пейзажи ---
    {
      id: "matterhorn",
      name: "Маттерхорн на закате",
      path: "2/21/Matterhorn_sunset_2016_%28Unsplash%29.jpg",
      accent: "#ea80a7",
      accent2: "#e88787",
      accent3: "#e873c9",
      ink: "#0e0709",
    },
    {
      id: "jokulsarlon",
      name: "Ледниковая лагуна",
      path: "a/af/J%C3%B6kulsarlon_Dawn_-_Flickr_-_Simaron.jpg",
      accent: "#a88de7",
      accent2: "#ca94e6",
      accent3: "#8187e4",
      ink: "#09070e",
    },
    {
      id: "fanal",
      name: "Туманный лес",
      path: "2/2b/Fanal_%28Madeira%2C_Portugal%29%2C_Lorbeerwald_--_2025_--_1546.jpg",
      accent: "#9add78",
      accent2: "#7fdc82",
      accent3: "#b9da6c",
      ink: "#090e07",
    },
    {
      id: "deadvlei",
      name: "Долина Дэдвли",
      path: "f/fe/054e_Dead_camel_thorn_tree_in_Deadvlei_Photo_by_Giles_Laurent.jpg",
      accent: "#f09d66",
      accent2: "#edcf6e",
      accent3: "#ee5d58",
      ink: "#0e0907",
    },
    {
      id: "atlantic",
      name: "Атлантический прибой",
      path: "a/a0/Sea_spray_and_waves_%28Unsplash%29.jpg",
      accent: "#67e4d4",
      accent2: "#6fc7e2",
      accent3: "#5ae29e",
      ink: "#070e0d",
    },

    // --- Ночное сияние ---
    {
      id: "aurora",
      name: "Полярное сияние",
      path: "3/31/Aurora_and_perseids.jpg",
      accent: "#da7de8",
      accent2: "#e684cf",
      accent3: "#ab70e6",
      ink: "#0d070e",
    },
    {
      id: "igloo",
      name: "Сияние над иглу",
      path: "4/40/Aurora_australis_dancing_over_an_LED_illuminated_igloo.jpg",
      accent: "#74e2b4",
      accent2: "#7be0db",
      accent3: "#68df81",
      ink: "#070e0b",
    },
    {
      id: "milkyway",
      name: "Млечный Путь",
      path: "8/8e/Llyn_Ogwen_Milky_Way.jpg",
      accent: "#edd697",
      accent2: "#e4eb9d",
      accent3: "#eaad8a",
      ink: "#0e0c07",
    },

    // --- Свет и абстракция ---
    {
      id: "cumulonimbus",
      name: "Золотое облако",
      path: "a/a7/Cumulonimbus_sunset_panorama%2C_Albury_NSW_Australia.jpg",
      accent: "#f2cd5f",
      accent2: "#dfef67",
      accent3: "#f18e50",
      ink: "#0e0c07",
    },
    {
      id: "reflection",
      name: "Отражение заката",
      path: "4/4a/Water_reflection_of_sunset_with_gray_and_orange_clouds_and_pirogues_moored_to_the_bank_in_Don_Det_Laos.jpg",
      accent: "#81b2e4",
      accent2: "#8794e3",
      accent3: "#74d3e2",
      ink: "#070a0e",
    },

    // --- Город ---
    {
      id: "hongkong",
      name: "Гонконг ночью",
      path: "5/5e/Vista_del_Puerto_de_Victoria_desde_Sky100%2C_Hong_Kong%2C_2013-08-09%2C_DD_10.JPG",
      accent: "#e481bb",
      accent2: "#e3879b",
      accent3: "#e274dc",
      ink: "#0e070b",
    },
  ];

  MR.backgroundPresets = catalog.map(preset);
})(window);
