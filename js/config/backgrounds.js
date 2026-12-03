/**
 * config/backgrounds.js — каталог фонов-изображений для оформления плеера.
 *
 * Только данные: идентификаторы, русские названия, прямые ссылки на
 * изображения и палитра, выведенная из картинки. Никаких локальных файлов —
 * фоны не входят в репозиторий и не требуют сборки.
 *
 * Источники — Wikimedia Commons (upload.wikimedia.org). Ссылки `url` — это
 * превью 1920 px для фона на весь экран, `thumb` — превью 960 px для плитки
 * в настройках. Wikimedia отдаёт напрямую только стандартные ширины превью
 * (20/40/60/120/250/330/500/960/1280/1920/3840, см. T414805):
 * запросы 2560 px и 640 px возвращают HTTP 400, поэтому взяты ближайшие
 * стандартные размеры — 1920 px и 960 px.
 *
 * Палитра: `accent` — насыщенный светлый акцент, читаемый на тёмной
 * поверхности #101a2c (контраст >= 3:1); `ink` — цвет текста на accent
 * (контраст >= 4.5:1); `accent2`/`accent3` — соседние тона того же оттенка
 * (контраст на #101a2c >= 2.5:1). Все цвета — #rrggbb в нижнем регистре.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  MR.backgroundPresets = [
    // --- Космос ---
    {
      id: "carina",
      name: "Туманность Киля",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/e/ea/Carina_Nebula.jpg/1920px-Carina_Nebula.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/e/ea/Carina_Nebula.jpg/960px-Carina_Nebula.jpg",
      accent: "#65d1ec",
      accent2: "#6ca3e9",
      accent3: "#57ead2",
      ink: "#070c0e",
      credit: "Wikimedia Commons"
    },
    {
      id: "andromeda",
      name: "Галактика Андромеды",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/6/60/Galaxie_d%27Androm%C3%A8de_M31.jpg/1920px-Galaxie_d%27Androm%C3%A8de_M31.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/6/60/Galaxie_d%27Androm%C3%A8de_M31.jpg/960px-Galaxie_d%27Androm%C3%A8de_M31.jpg",
      accent: "#f0b275",
      accent2: "#edde7d",
      accent3: "#ee7968",
      ink: "#0e0a07",
      credit: "Wikimedia Commons"
    },
    {
      id: "earth",
      name: "Земля из космоса",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/2/2c/North_America_from_low_orbiting_satellite_Suomi_NPP.jpg/1920px-North_America_from_low_orbiting_satellite_Suomi_NPP.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/2/2c/North_America_from_low_orbiting_satellite_Suomi_NPP.jpg/960px-North_America_from_low_orbiting_satellite_Suomi_NPP.jpg",
      accent: "#5ea1ed",
      accent2: "#6674ea",
      accent3: "#51d2ec",
      ink: "#070a0e",
      credit: "Wikimedia Commons"
    },

    // --- Пейзажи ---
    {
      id: "matterhorn",
      name: "Маттерхорн на закате",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/2/21/Matterhorn_sunset_2016_%28Unsplash%29.jpg/1920px-Matterhorn_sunset_2016_%28Unsplash%29.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/2/21/Matterhorn_sunset_2016_%28Unsplash%29.jpg/960px-Matterhorn_sunset_2016_%28Unsplash%29.jpg",
      accent: "#ea80a7",
      accent2: "#e88787",
      accent3: "#e873c9",
      ink: "#0e0709",
      credit: "Wikimedia Commons"
    },
    {
      id: "jokulsarlon",
      name: "Ледниковая лагуна",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a5/Jokulsarlon_lake%2C_Iceland.jpg/1920px-Jokulsarlon_lake%2C_Iceland.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a5/Jokulsarlon_lake%2C_Iceland.jpg/960px-Jokulsarlon_lake%2C_Iceland.jpg",
      accent: "#a88de7",
      accent2: "#ca94e6",
      accent3: "#8187e4",
      ink: "#09070e",
      credit: "Wikimedia Commons"
    },
    {
      id: "fanal",
      name: "Туманный лес",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/2/2b/Fanal_%28Madeira%2C_Portugal%29%2C_Lorbeerwald_--_2025_--_1546.jpg/1920px-Fanal_%28Madeira%2C_Portugal%29%2C_Lorbeerwald_--_2025_--_1546.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/2/2b/Fanal_%28Madeira%2C_Portugal%29%2C_Lorbeerwald_--_2025_--_1546.jpg/960px-Fanal_%28Madeira%2C_Portugal%29%2C_Lorbeerwald_--_2025_--_1546.jpg",
      accent: "#9add78",
      accent2: "#7fdc82",
      accent3: "#b9da6c",
      ink: "#090e07",
      credit: "Wikimedia Commons"
    },
    {
      id: "deadvlei",
      name: "Долина Дэдвли",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/f/fe/054e_Dead_camel_thorn_tree_in_Deadvlei_Photo_by_Giles_Laurent.jpg/1920px-054e_Dead_camel_thorn_tree_in_Deadvlei_Photo_by_Giles_Laurent.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/f/fe/054e_Dead_camel_thorn_tree_in_Deadvlei_Photo_by_Giles_Laurent.jpg/960px-054e_Dead_camel_thorn_tree_in_Deadvlei_Photo_by_Giles_Laurent.jpg",
      accent: "#f09d66",
      accent2: "#edcf6e",
      accent3: "#ee5d58",
      ink: "#0e0907",
      credit: "Wikimedia Commons"
    },
    {
      id: "atlantic",
      name: "Атлантический прибой",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/4/44/Porto_Covo_July_2011-6.jpg/1920px-Porto_Covo_July_2011-6.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/4/44/Porto_Covo_July_2011-6.jpg/960px-Porto_Covo_July_2011-6.jpg",
      accent: "#67e4d4",
      accent2: "#6fc7e2",
      accent3: "#5ae29e",
      ink: "#070e0d",
      credit: "Wikimedia Commons"
    },

    // --- Ночное сияние ---
    {
      id: "aurora",
      name: "Полярное сияние",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/3/31/Aurora_and_perseids.jpg/1920px-Aurora_and_perseids.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/3/31/Aurora_and_perseids.jpg/960px-Aurora_and_perseids.jpg",
      accent: "#da7de8",
      accent2: "#e684cf",
      accent3: "#ab70e6",
      ink: "#0d070e",
      credit: "Wikimedia Commons"
    },
    {
      id: "igloo",
      name: "Сияние над иглу",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/4/40/Aurora_australis_dancing_over_an_LED_illuminated_igloo.jpg/1920px-Aurora_australis_dancing_over_an_LED_illuminated_igloo.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/4/40/Aurora_australis_dancing_over_an_LED_illuminated_igloo.jpg/960px-Aurora_australis_dancing_over_an_LED_illuminated_igloo.jpg",
      accent: "#74e2b4",
      accent2: "#7be0db",
      accent3: "#68df81",
      ink: "#070e0b",
      credit: "Wikimedia Commons"
    },
    {
      id: "milkyway",
      name: "Млечный Путь",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/8/8e/Llyn_Ogwen_Milky_Way.jpg/1920px-Llyn_Ogwen_Milky_Way.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/8/8e/Llyn_Ogwen_Milky_Way.jpg/960px-Llyn_Ogwen_Milky_Way.jpg",
      accent: "#edd697",
      accent2: "#e4eb9d",
      accent3: "#eaad8a",
      ink: "#0e0c07",
      credit: "Wikimedia Commons"
    },

    // --- Свет и абстракция ---
    {
      id: "cumulonimbus",
      name: "Золотое облако",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a7/Cumulonimbus_sunset_panorama%2C_Albury_NSW_Australia.jpg/1920px-Cumulonimbus_sunset_panorama%2C_Albury_NSW_Australia.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a7/Cumulonimbus_sunset_panorama%2C_Albury_NSW_Australia.jpg/960px-Cumulonimbus_sunset_panorama%2C_Albury_NSW_Australia.jpg",
      accent: "#f2cd5f",
      accent2: "#dfef67",
      accent3: "#f18e50",
      ink: "#0e0c07",
      credit: "Wikimedia Commons"
    },
    {
      id: "reflection",
      name: "Отражение заката",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/4/4a/Water_reflection_of_sunset_with_gray_and_orange_clouds_and_pirogues_moored_to_the_bank_in_Don_Det_Laos.jpg/1920px-Water_reflection_of_sunset_with_gray_and_orange_clouds_and_pirogues_moored_to_the_bank_in_Don_Det_Laos.jpg",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/4/4a/Water_reflection_of_sunset_with_gray_and_orange_clouds_and_pirogues_moored_to_the_bank_in_Don_Det_Laos.jpg/960px-Water_reflection_of_sunset_with_gray_and_orange_clouds_and_pirogues_moored_to_the_bank_in_Don_Det_Laos.jpg",
      accent: "#81b2e4",
      accent2: "#8794e3",
      accent3: "#74d3e2",
      ink: "#070a0e",
      credit: "Wikimedia Commons"
    },

    // --- Город ---
    {
      id: "hongkong",
      name: "Гонконг ночью",
      url: "https://upload.wikimedia.org/wikipedia/commons/thumb/5/5e/Vista_del_Puerto_de_Victoria_desde_Sky100%2C_Hong_Kong%2C_2013-08-09%2C_DD_10.JPG/1920px-Vista_del_Puerto_de_Victoria_desde_Sky100%2C_Hong_Kong%2C_2013-08-09%2C_DD_10.JPG",
      thumb: "https://upload.wikimedia.org/wikipedia/commons/thumb/5/5e/Vista_del_Puerto_de_Victoria_desde_Sky100%2C_Hong_Kong%2C_2013-08-09%2C_DD_10.JPG/960px-Vista_del_Puerto_de_Victoria_desde_Sky100%2C_Hong_Kong%2C_2013-08-09%2C_DD_10.JPG",
      accent: "#e481bb",
      accent2: "#e3879b",
      accent3: "#e274dc",
      ink: "#0e070b",
      credit: "Wikimedia Commons"
    }
  ];
})(window);
