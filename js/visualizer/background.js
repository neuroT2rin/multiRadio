/**
 * visualizer/background.js — полноэкранная визуализация.
 *
 * Шесть режимов:
 *  • spectrum — круговой спектр с ядром, кольцами и частицами;
 *  • aurora   — слоистые волны, реагирующие на бас;
 *  • orbit    — орбиты со шлейфами и звёздами;
 *  • tunnel   — полёт сквозь органический 3D-туннель;
 *  • spiral   — кохлеарный спектр: угол = частота, радиус точки = энергия
 *               полосы, цвет — градиент по частоте; бас качает ядро, удар
 *               гонит волну по рукавам, высокие зажигают искры;
 *  • voice    — форманты и осциллограмма для чистой речи.
 *
 * Canvas масштабируется под devicePixelRatio, размеры пересчитываются
 * только при реальном изменении окна (а не каждый кадр, как раньше).
 *
 * Адаптивное качество (P0, §17): на узких экранах (< 720 px) и при
 * navigator.connection.saveData лимит DPR ниже (1.5 / 1.25 вместо 2), а набор
 * сущностей (частицы, звёзды, кольца и рёбра туннеля, орбитеры, искры
 * «Спирали», полосы спектра) уменьшается коэффициентом qualityScale при
 * инициализации буферов — не в кадре. Градиенты не создаются в кадре:
 * радиальные строятся в единичных координатах (позиция/радиус задаются
 * трансформом), цветовые параметры квантуются и кешируются; след орбит —
 * кольцевой буфер Float32Array без push/unshift.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const utils = MR.utils;

  const MODES = ["spectrum", "aurora", "orbit", "tunnel", "spiral", "voice"];
  const PARTICLE_COUNT = 64;
  const STAR_COUNT = 90;

  /* ---------------- Адаптивное качество (P0) ---------------- */

  /** Порог «узкого» экрана — тот же, что у адаптива панелей в CSS (720 px). */
  const NARROW_WIDTH = 720;
  /** Лимит DPR на широком экране без saveData. */
  const DPR_CAP_DEFAULT = 2;
  /** Лимит DPR на узком экране или в saveData без усиления. */
  const DPR_CAP_NARROW = 1.5;
  /** Лимит DPR при saveData — трафик дороже пары пикселей. */
  const DPR_CAP_SAVE_DATA = 1.25;
  /** Число орбитеров не зависит от качества (масштаб сцены), см. buildOrbiters. */
  const ORBITER_COUNT = 6;
  /** Длина следа орбитера в точках (кольцевой буфер). */
  const ORBITER_TRAIL = 14;

  /** Палитры «Туннеля»: музыка меняет цвет и скорость их переключения. */
  const TUNNEL_PALETTES = [
    [186, 198, 210, 224, 258],
    [262, 280, 296, 312, 332],
    [12, 30, 348, 316, 288],
    [150, 164, 178, 194, 208],
    [36, 46, 26, 318, 288],
  ];
  const TUNNEL_RINGS = 44;
  const TUNNEL_SEGMENTS = 48;
  const TUNNEL_RIBS = 16;
  const TUNNEL_SPACING = 100;
  const TUNNEL_NEAR = 90;
  const TUNNEL_FOCAL = 780;
  const TUNNEL_RADIUS = 132;
  /** Шаг точек кольца на одно продольное ребро (48 / 16 = 3). */
  const TUNNEL_RIB_STRIDE = TUNNEL_SEGMENTS / TUNNEL_RIBS;
  /** Диагональ холста 1440×900 — эталон, от которого труба масштабируется под экран. */
  const TUNNEL_REF_DIAGONAL = 1700;
  /** Запас bbox: толщина линии и свечение вокруг уже посчитанных точек. */
  const TUNNEL_CULL_MARGIN = 72;
  /** Скорость камеры на единицу сглаженного множителя, px/с. */
  const TUNNEL_BASE_SPEED = 160;
  const TUNNEL_SPEED_MIN = 0.2;
  const TUNNEL_SPEED_MAX = 2.4;
  /** Доля дальних колец при показанных панелях: чуть меньше, чем в полный экран. */
  const TUNNEL_PANELS_DENSITY = 0.7;
  /** Проявление новой кривой в глубине: alpha 0 → 1 за это время, секунды. */
  const TUNNEL_BIRTH_SECONDS = 0.65;
  /** Релаксация цвета дымки к целевой палитре, секунды (без скачков палитры). */
  const TUNNEL_COLOR_TAU = 0.45;
  /** Атака/спад сглаженной яркости туннеля: удары слышны, вспышки уровня — нет. */
  const TUNNEL_ENERGY_ATTACK = 0.12;
  const TUNNEL_ENERGY_RELEASE = 0.4;

  /** «Голос»: число точек осциллограммы и оттенки трёх формантных полос. */
  const VOICE_POINTS = 128;
  const VOICE_HUES = [176, 198, 262];

  /**
   * «Спираль»: два симметричных рукава, каждый — вся логарифмическая шкала
   * частот (64 полосы `analysis.spectrum`): низ у ядра, верх на внешних витках.
   */
  const SPIRAL_ARMS = 2;
  const SPIRAL_TURNS = 1.9;
  const SPIRAL_STEPS = 128;
  const SPIRAL_BINS = 64;
  const SPIRAL_SPARKS = 22;
  const SPIRAL_SQUASH = 0.74;
  const SPIRAL_INNER = 0.055;
  const SPIRAL_OUTER = 0.42;
  /** Вынос точки наружу на максимальную энергию полосы, доля от base. */
  const SPIRAL_SPREAD = 0.05;
  /** Оттенок низа (фиолетовый) и верха (бирюзовый) — градиент по частоте. */
  const SPIRAL_HUE_LOW = 286;
  const SPIRAL_HUE_HIGH = 170;

  /**
   * Чистый расчёт профиля качества (адаптивный canvas, P0): лимит DPR и
   * масштаб количества сущностей. Не читает DOM — только переданные входы,
   * поэтому покрыт тестом `tests/canvas-quality.test.js`.
   *
   * Правила:
   *  • saveData → dprCap 1.25, qualityScale 0.5 (сильнейшее снижение);
   *  • иначе узкий viewport (width < 720) → 1.5 / 0.6;
   *  • иначе → 2 / 1 (полное качество);
   *  • при комбинациях побеждает более экономный вариант (min по обоим полям).
   *
   * @param {Object} input входные данные
   * @param {number} input.width ширина viewport в CSS-пикселях
   * @param {boolean} [input.saveData] navigator.connection.saveData
   * @param {boolean} [input.narrow] true → считать экран узким, если width не задан
   * @returns {{dprCap: number, qualityScale: number}}
   */
  function qualityProfile(input) {
    const data = input || {};
    const width = Number(data.width);
    const narrow = typeof data.narrow === "boolean"
      ? data.narrow
      : (isFinite(width) && width > 0 ? width < NARROW_WIDTH : false);
    const saveData = Boolean(data.saveData);

    const dprCap = saveData
      ? DPR_CAP_SAVE_DATA
      : narrow
        ? DPR_CAP_NARROW
        : DPR_CAP_DEFAULT;
    const qualityScale = saveData
      ? 0.5
      : narrow
        ? 0.6
        : 1;

    return { dprCap: dprCap, qualityScale: qualityScale };
  }

  /**
   * Фактическая ширина viewport (CSS-пиксели) или null, когда окно недоступно
   * (ранний init, тесты). При window.innerWidth === 0 тоже null — такой
   * «узкий» результат был бы ложным.
   */
  function viewportWidth() {
    const w = global.innerWidth;
    return typeof w === "number" && w > 0 ? w : null;
  }

  /** saveData из navigator.connection (нет API → false, экономить нечего). */
  function isSaveData() {
    const connection = global.navigator && global.navigator.connection;
    return Boolean(connection && connection.saveData);
  }

  /** Текущий профиль качества: чистая функция над живым окружением. */
  function currentQualityProfile() {
    const width = viewportWidth();
    return qualityProfile({
      width: width === null ? 0 : width,
      narrow: width === null ? false : undefined,
      saveData: isSaveData(),
    });
  }

  let tunnelProgress = 0;
  let tunnelLastAt = 0;
  let tunnelCamera = 0;
  let tunnelSpeed = 0.55;
  let tunnelBpm = 0;
  let tunnelLastBeatAt = 0;
  let tunnelTime = 0;
  let tunnelViewScale = 1;
  // Сглаженные величины туннеля: -1 — «не инициализировано», первый кадр
  // берёт целевое значение как стартовое (без рывка от нуля).
  let tunnelEnergy = -1;
  let tunnelFogHue = -1;
  // Индекс слота, кольцо которого сейчас ближе всего к камере. Глубину колец
  // не пересчитываем от camera % TUNNEL_SPACING (это давало скачок глубины
  // +SPACING у ВСЕХ колец на каждом витке и, как следствие, скачок цвета):
  // у кольца неизменная мировая worldZ, глубина = worldZ − tunnelCamera,
  // а порядок обхода «ближнее → дальнее» задаёт этот циклический указатель.
  let tunnelNearest = 0;

  /**
   * Точки колец и рёбер пересоздаются только при смене качества (узкий экран
   * /saveData/resize/смена режима экрана): в кадре координаты только
   * перезаписываются, без аллокаций. Количество колец и рёбер масштабируется
   * qualityScale, шаг сегментов кольца подбирается так, чтобы stride
   * оставался целым.
   *
   * У каждого кольца неизменная мировая worldZ (назначается при
   * создании/перерождении и больше не пересчитывается от camera % SPACING):
   * глубина для отрисовки — worldZ − tunnelCamera (убывает, пока камера
   * едет вперёд), цвет — функция от worldZ. Кольцо, ушедшее за ближнюю
   * границу, получает worldZ += полный цикл (дальний план) и birth = 0.
   * Фаза рождения birth — секунды от «спавна»: alpha/толщина растут 0 → 1
   * за TUNNEL_BIRTH_SECONDS. Рёбра не имеют своей фазы: их точки — общие
   * ссылки на точки колец в порядке «ближнее → дальнее» (см. tunnelNearest).
   */
  const tunnelRings = [];
  const tunnelRibs = [];
  let tunnelRingCount = TUNNEL_RINGS;
  let tunnelRibCount = TUNNEL_RIBS;
  let tunnelSegments = TUNNEL_SEGMENTS;
  let tunnelRibStride = TUNNEL_RIB_STRIDE;

  /**
   * Лимит живых колец (пересборка буферов, не кадр). Полный экран —
   * body.is-viz-mode — вся база TUNNEL_RINGS с учётом qualityScale; при
   * показанных панелях дальний план прорежен TUNNEL_PANELS_DENSITY — линий
   * чуть меньше, чем в полноэкранном режиме.
   */
  function tunnelRingTarget() {
    const density = document && document.body &&
      document.body.classList.contains("is-viz-mode")
      ? 1
      : TUNNEL_PANELS_DENSITY;
    return Math.max(1, Math.round(entityCount(TUNNEL_RINGS) * density));
  }

  function buildTunnelBuffers() {
    tunnelRingCount = tunnelRingTarget();
    // Порядок «ближнее → дальнее» — циклический обход от этого слота.
    tunnelNearest = 0;
    // Рёбра: делитель кольца, stride ≥ 1; при полном качестве 48/16 = 3.
    tunnelRibCount = Math.max(4, Math.round(TUNNEL_RIBS * qualityScale));
    tunnelSegments = Math.max(
      tunnelRibCount * 3,
      Math.round(TUNNEL_SEGMENTS * qualityScale)
    );
    tunnelRibStride = Math.max(1, Math.floor(tunnelSegments / tunnelRibCount));

    tunnelRings.length = 0;
    tunnelRibs.length = 0;

    // Мировая z отсчитывается от текущей камеры, чтобы новая сцена сразу
    // стояла «вокруг» неё. birth — отрицательный возраст, разнесённый по
    // кольцам: после пересборки (resize/смена качества/viz-mode) кольца
    // проявляются по очереди, а не залпом все одновременно.
    for (let order = 0; order < tunnelRingCount; order += 1) {
      const points = new Array(tunnelSegments);
      for (let i = 0; i < tunnelSegments; i += 1) {
        points[i] = { x: 0, y: 0 };
      }
      tunnelRings.push({
        depth: 0,
        worldZ: tunnelCamera + TUNNEL_NEAR + order * TUNNEL_SPACING,
        visible: true,
        birth: -(order / tunnelRingCount) * TUNNEL_BIRTH_SECONDS,
        points: points,
      });
    }

    for (let rib = 0; rib < tunnelRibCount; rib += 1) {
      const points = new Array(tunnelRingCount);
      for (let order = 0; order < tunnelRingCount; order += 1) {
        points[order] = tunnelRings[order].points[
          Math.min(tunnelSegments - 1, rib * tunnelRibStride)
        ];
      }
      tunnelRibs.push(points);
    }
  }

  // Начальный буфер строится с qualityScale по умолчанию (1); при init() и
  // resize() буферы пересобираются под фактический профиль качества.

  /** Осевая линия туннеля: плавные изгибы, которые меняются во времени. */
  function tunnelPathX(z) {
    return 62 * Math.sin(z * 0.0011 + tunnelTime * 0.07) +
      26 * Math.sin(z * 0.0029 + 1.7 + tunnelTime * 0.05);
  }

  function tunnelPathY(z) {
    return 34 * Math.cos(z * 0.0014 + 0.6 + tunnelTime * 0.03) +
      18 * Math.sin(z * 0.0031 + tunnelTime * 0.04);
  }

  /** Радиус туннеля «дышит» по глубине и масштабируется под размер холста. */
  function tunnelPathRadius(z) {
    return TUNNEL_RADIUS * tunnelViewScale * (1 +
      0.16 * Math.sin(z * 0.0032 + tunnelTime * 0.22) +
      0.08 * Math.sin(z * 0.0061 - tunnelTime * 0.13));
  }

  let voiceWave = null;
  let voiceLevel = 0;
  const voiceBands = [0, 0, 0];
  let voiceLastAt = 0;
  let voiceGlow = null;
  let voiceStroke = null;
  let voiceGradWidth = 0;
  let voiceGradHeight = 0;

  let resizeHandler = null;
  let canvas = null;
  let ctx = null;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let mode = "spectrum";

  /* ---------------- Светлая тема: контраст линий ---------------- */

  /**
   * Светлая тема ослабляет canvas-визуализацию: CSS-фильтр
   * `invert(1) hue-rotate(180deg)` превращает яркие линии в тёмные, но при
   * исходной полупрозрачности они почти растворяются на светлом фоне
   * (BUG[9]). Поэтому в светлой теме линии рисуются плотнее: alpha
   * умножается на LIGHT_ALPHA_BOOST (с потолком). Цветовые каналы не
   * меняются — инверсия сама делает их тёмными и насыщенными.
   * Признак читается вне кадра (MutationObserver на data-theme), смена
   * темы сбрасывает кеши градиентов и перерисовывает кадр.
   */
  let lightTheme = false;
  /** Множитель alpha линий в светлой теме. */
  const LIGHT_ALPHA_BOOST = 2.5;
  /** Потолок alpha после усиления: линии остаются полупрозрачными. */
  const LIGHT_ALPHA_CAP = 0.95;
  /** Прибавка насыщенности в светлой теме: инверсия выцветает без неё. */
  const LIGHT_SATURATION_BOOST = 8;
  let themeObserver = null;

  /** Читает фактическую тему из data-theme (null → тёмная). */
  function readThemeFlag() {
    const doc = global.document;
    const theme = doc && doc.documentElement
      ? doc.documentElement.getAttribute("data-theme")
      : null;
    lightTheme = theme === "light";
    return lightTheme;
  }

  /**
   * Кеш градиентов привязан к цветам: после смены темы альфа-базис в
   * стопах меняется, поэтому кеш сбрасываем явно, иначе до следующего
   * resize кадры рисуются старыми (бледными) градиентами.
   */
  function onThemeChange() {
    const wasLight = lightTheme;
    readThemeFlag();
    if (wasLight === lightTheme) return;
    colorGradientCache.clear();
    // Голосовые градиенты тоже зависят от альфы — пересоздадим при draw.
    voiceGlow = null;
    voiceStroke = null;
    voiceGradWidth = 0;
    voiceGradHeight = 0;
    if (ctx && lastAnalysis) draw(lastAnalysis, 0, performance.now());
  }

  function watchTheme() {
    unwatchTheme();
    if (!global.document || typeof global.MutationObserver !== "function") {
      readThemeFlag();
      return;
    }
    themeObserver = new MutationObserver(onThemeChange);
    themeObserver.observe(global.document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    readThemeFlag();
  }

  function unwatchTheme() {
    if (themeObserver) {
      themeObserver.disconnect();
      themeObserver = null;
    }
  }

  let qualityScale = 1;
  let particles = [];
  let stars = [];
  let orbiters = [];
  let beatFlash = 0;
  let rotation = 0;
  let lastAnalysis = null;

  /** Состояние «Спирали»: вращение, волна от удара, искры внешних витков. */
  let spiralSpin = 0;
  let spiralLastAt = 0;
  let spiralRipple = 0;
  let spiralLastRippleAt = -1e9;
  let spiralBassAvg = 0;
  const spiralSparks = [];

  /**
   * Общая точка цвета всех режимов. В светлой теме alpha усиливается
   * (LIGHT_ALPHA_BOOST, потолок LIGHT_ALPHA_CAP), а насыщенность
   * подрастает на LIGHT_SATURATION_BOOST: CSS-фильтр инвертирует цвет
   * и сохраняет alpha, без усиления тонкие линии на светлом фоне почти
   * не видны, а инверсия выцветает до серого (BUG[9]). Тёмная тема
   * рисует как раньше.
   */
  function hsla(hue, saturation, lightness, alpha) {
    if (!lightTheme) {
      return "hsla(" + hue + ", " + saturation + "%, " + lightness + "%, " + alpha + ")";
    }
    return hslaLight(hue, saturation, lightness, alpha);
  }

  /**
   * Чистая часть `hsla` для светлой темы — экспортируется для теста
   * (`tests/viz-light-theme.test.js`), как `qualityProfile`.
   */
  function hslaLight(hue, saturation, lightness, alpha) {
    const nextAlpha = Math.min(LIGHT_ALPHA_CAP, alpha * LIGHT_ALPHA_BOOST);
    const nextSaturation = Math.min(100, saturation + LIGHT_SATURATION_BOOST);
    return "hsla(" + hue + ", " + nextSaturation + "%, " + lightness + "%, " + nextAlpha + ")";
  }

  function randomBetween(min, max) {
    return min + Math.random() * (max - min);
  }

  /** Число сущностей типа при текущем качестве (инициализация, не кадр). */
  function entityCount(base) {
    return Math.max(1, Math.round(base * qualityScale));
  }

  function buildParticles() {
    particles = new Array(entityCount(PARTICLE_COUNT)).fill(null).map(function () {
      return {
        x: Math.random(),
        y: Math.random(),
        vx: randomBetween(-0.008, 0.008),
        vy: randomBetween(-0.006, 0.006),
        size: randomBetween(0.6, 2.2),
        alpha: randomBetween(0.18, 0.55),
        hue: randomBetween(-30, 60),
        phase: randomBetween(0, Math.PI * 2),
      };
    });
  }

  function buildStars() {
    stars = new Array(entityCount(STAR_COUNT)).fill(null).map(function () {
      return {
        x: Math.random(),
        y: Math.random() * 0.9,
        size: randomBetween(0.5, 1.7),
        alpha: randomBetween(0.15, 0.6),
        phase: randomBetween(0, Math.PI * 2),
      };
    });
  }

  /**
   * Орбитёры: след — кольцевой буфер Float32Array (x,y парами) с индексом
   * головы, без push/unshift/pop и без аллокаций в кадре.
   */
  function buildOrbiters() {
    orbiters = new Array(ORBITER_COUNT).fill(null).map(function (_, index) {
      const trail = new Float32Array(ORBITER_TRAIL * 2);
      return {
        radius: 0.16 + index * 0.055,
        speed: 0.00016 + index * 0.000045,
        offset: (Math.PI * 2 * index) / ORBITER_COUNT,
        tilt: 0.38 + (index % 3) * 0.08,
        size: 1.6 + (index % 3),
        hue: index * 38,
        trail: trail,
        trailHead: 0,
        trailFill: 0,
      };
    });
  }

  /** Искры внешних витков создаются один раз: в кадре только координаты. */
  function buildSpiralSparks() {
    spiralSparks.length = 0;
    const count = entityCount(SPIRAL_SPARKS);
    for (let i = 0; i < count; i += 1) {
      spiralSparks.push({
        angle: randomBetween(0, Math.PI * 2),
        t: randomBetween(0.58, 1.06),
        speed: randomBetween(0.00012, 0.00042),
        phase: randomBetween(0, Math.PI * 2),
        size: randomBetween(0.55, 1.6),
        alpha: randomBetween(0.3, 0.9),
      });
    }
  }

  function resize() {
    if (!canvas) return false;

    const nextWidth = Math.max(1, global.innerWidth);
    const nextHeight = Math.max(1, global.innerHeight);
    // DPR ограничен профилем качества: на узких экранах и в saveData — ниже 2.
    const profile = currentQualityProfile();
    const nextDpr = Math.min(global.devicePixelRatio || 1, profile.dprCap);
    const nextScale = profile.qualityScale;
    const scaleChanged = nextScale !== qualityScale;

    if (nextWidth === width && nextHeight === height && nextDpr === dpr && !scaleChanged) {
      return false;
    }

    width = nextWidth;
    height = nextHeight;
    dpr = nextDpr;

    if (scaleChanged || tunnelRingCount !== tunnelRingTarget()) {
      // Пересборка буферов сущностей — редкое событие (resize/смена сети или
      // режима экрана), не в кадре. Кеш цветовых градиентов сбрасывается
      // вместе с ними. Смена числа колец (viz-mode ↔ панели) тоже пересобирает
      // буферы: birth-фазы рассеяны, залпа появления не будет.
      qualityScale = nextScale;
      buildTunnelBuffers();
      buildParticles();
      buildStars();
      buildOrbiters();
      buildSpiralSparks();
      colorGradientCache.clear();
    }

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (lastAnalysis) draw(lastAnalysis, 0, performance.now());
    return true;
  }

  function drawParticles(now, energy, hue, seconds) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    particles.forEach(function (particle) {
      particle.x += particle.vx * seconds;
      particle.y += particle.vy * seconds;

      if (particle.x < -0.02) particle.x = 1.02;
      if (particle.x > 1.02) particle.x = -0.02;
      if (particle.y < -0.02) particle.y = 1.02;
      if (particle.y > 1.02) particle.y = -0.02;

      const twinkle = 0.55 + 0.45 * Math.sin(now * 0.001 + particle.phase);
      const x = particle.x * width;
      const y = particle.y * height;
      const radius = particle.size * (1 + energy * 0.8);

      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = hsla(hue + particle.hue, 80, 72, particle.alpha * twinkle * (0.45 + energy));
      ctx.fill();
    });

    ctx.restore();
  }

  /* ------------------------- Кеш градиентов ------------------------- */

  /**
   * Общий кеш радиальных градиентов (glow/oreol/ядро/туман): ключ — строка
   * квантованных цветовых параметров (hue, energy, альфа-базис). Геометрия
   * (позиция и радиус) в ключ не входит — градиент строится в единичных
   * координатах (центр 0,0; внутренний радиус 0; внешний 1), а позиция и
   * размер задаются save/translate/scale/restore в кадре. Инвалидация —
   * при resize (размер canvas сам сбрасывает градиент) и смене качества.
   */
  const colorGradientCache = new Map();
  /** Порог квантования energy: шаг в долях единицы. */
  const ENERGY_STEP = 1 / 24;
  /** Шаг квантования оттенка: hue в кадре плывёт от treble, без шага ключи растут каждый кадр. */
  const HUE_STEP = 10;
  /** Страховка от неограниченного роста кеша (hue×energy×формы). */
  const GRADIENT_CACHE_LIMIT = 1024;

  /** Квантует энергию в сетку шага ENERGY_STEP. */
  function quantizeEnergy(value) {
    return Math.round(utils.clamp(value, 0, 1) / ENERGY_STEP);
  }

  /** Квантует оттенок в сетку шага HUE_STEP — для ключей кеша градиентов. */
  function quantizeHue(hue) {
    return Math.round(hue / HUE_STEP) * HUE_STEP;
  }

  /**
   * Возвращает кешированный единичный радиальный градиент. Строится один
   * раз на комбинацию цветов; в кадре — только трансформ.
   */
  function unitRadial(stops) {
    const key = stops.join("|");
    let gradient = colorGradientCache.get(key);
    if (!gradient) {
      gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      for (let i = 0; i < stops.length; i += 2) {
        gradient.addColorStop(stops[i], stops[i + 1]);
      }
      if (colorGradientCache.size > GRADIENT_CACHE_LIMIT) colorGradientCache.clear();
      colorGradientCache.set(key, gradient);
    }
    return gradient;
  }

  /** Рисует единичный градиент в позицию (x, y) с радиусом radius. */
  function paintUnitRadial(gradient, x, y, radius) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(radius, radius);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawCoreGlow(cx, cy, radius, hue, energy) {
    // hue квантуется: в кадре он плывёт от treble, без шага кеш рос бы каждый кадр.
    const qhue = quantizeHue(hue);
    const step = quantizeEnergy(energy);
    const gradient = unitRadial([
      0, hsla(qhue, 90, 62, 0.22 + (step * ENERGY_STEP) * 0.24),
      0.4, hsla(qhue + 24, 85, 55, 0.08 + (step * ENERGY_STEP) * 0.08),
      1, hsla(qhue + 40, 80, 50, 0),
    ]);
    paintUnitRadial(gradient, cx, cy, radius * 3.2);
  }

  function drawSpectrum(analysis, now, hue, energy, idle) {
    const cx = width / 2;
    const cy = height * 0.5;
    const baseRadius = Math.min(width, height) * 0.085 +
      (idle ? 0 : utils.clamp(analysis.level, 0, 1) * 34) +
      beatFlash * 7;

    drawCoreGlow(cx, cy, baseRadius, hue, energy);

    // Ядро — кешированный единичный градиент (энергия и оттенок квантуются).
    const coreStep = quantizeEnergy(energy);
    const coreQhue = quantizeHue(hue);
    const core = unitRadial([
      0, hsla(coreQhue, 95, 70, 0.38 + (coreStep * ENERGY_STEP) * 0.35),
      0.6, hsla(coreQhue + 20, 90, 58, 0.18 + (coreStep * ENERGY_STEP) * 0.2),
      1, hsla(coreQhue + 40, 90, 50, 0.02),
    ]);
    paintUnitRadial(core, cx, cy, baseRadius);

    // Кольца-дуги.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rotation);

    for (let ring = 0; ring < 3; ring += 1) {
      const radius = baseRadius * (1.45 + ring * 0.5);
      const start = ring * 1.9;
      const length = 1.1 + ring * 0.35;

      ctx.beginPath();
      ctx.arc(0, 0, radius, start, start + length);
      ctx.strokeStyle = hsla(hue + ring * 45, 85, 62, 0.10 + energy * 0.14);
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    ctx.restore();

    // Круговая волна по осциллограмме.
    if (!idle && analysis.wave && analysis.wave.length > 0) {
      const wave = analysis.wave;
      const points = 140;
      ctx.beginPath();
      for (let i = 0; i <= points; i += 1) {
        const index = Math.floor((i / points) * (wave.length - 1));
        const amplitude = ((wave[index] - 128) / 128) * baseRadius * 0.28;
        const angle = (i / points) * Math.PI * 2 - Math.PI / 2;
        const radius = baseRadius * 1.02 + amplitude;
        const x = cx + Math.cos(angle) * radius;
        const y = cy + Math.sin(angle) * radius;

        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = hsla(hue + 60, 90, 70, 0.32 + energy * 0.25);
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }

    // Радиальные полосы.
    const values = analysis && analysis.spectrum ? analysis.spectrum : null;
    const bars = 72;
    const inner = baseRadius * 1.18 + 5;
    const maxLength = Math.min(width, height) * 0.27;

    ctx.lineCap = "round";

    for (let i = 0; i < bars; i += 1) {
      const angle = (i / bars) * Math.PI * 2 - Math.PI / 2;
      const mirror = i <= bars / 2 ? i : bars - i;
      const spectrumIndex = Math.min(
        values ? values.length - 1 : 0,
        Math.floor((mirror / bars) * (values ? values.length : 1))
      );
      const value = values
        ? Math.pow(utils.clamp(values[spectrumIndex], 0, 1), 0.92)
        : 0.06 + 0.03 * Math.sin(i * 0.5 + now * 0.0008);

      const length = 5 + value * maxLength * (0.55 + energy * 0.6);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);

      ctx.beginPath();
      ctx.moveTo(cx + cos * inner, cy + sin * inner);
      ctx.lineTo(cx + cos * (inner + length), cy + sin * (inner + length));
      ctx.strokeStyle = hsla(hue + value * 95, 90, 62, 0.16 + value * 0.66);
      ctx.lineWidth = 1.4 + value * 3.4;
      ctx.stroke();
    }

    // Вспышка на удар.
    if (beatFlash > 0.02) {
      ctx.beginPath();
      ctx.arc(cx, cy, baseRadius * (1.4 + (1 - beatFlash) * 2.2), 0, Math.PI * 2);
      ctx.strokeStyle = hsla(hue + 30, 95, 70, beatFlash * 0.28);
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
  }

  /**
   * Кеш линейных градиентов «Авроры» по цветовой сигнатуре: геометрия
   * (baseY, амплитуда) в ключ не входит — кеш хранит «нормализованный»
   * градиент в единичной вертикали (0 → 1), а позиционирование делается
   * трансформом: translate(0, baseY - amplitude*3) + scale(1, span).
   * Вертикальная «вспышка» на удар и пятно света у горизонта тоже кешируются
   * по цвету; форма одна — линейный градиент от 0 до 1.
   */
  function unitLinear(stops, horizontal) {
    const key = (horizontal ? "h|" : "v|") + stops.join("|");
    let gradient = colorGradientCache.get(key);
    if (!gradient) {
      gradient = horizontal
        ? ctx.createLinearGradient(0, 0, 1, 0)
        : ctx.createLinearGradient(0, 0, 0, 1);
      for (let i = 0; i < stops.length; i += 2) {
        gradient.addColorStop(stops[i], stops[i + 1]);
      }
      if (colorGradientCache.size > GRADIENT_CACHE_LIMIT) colorGradientCache.clear();
      colorGradientCache.set(key, gradient);
    }
    return gradient;
  }

  function drawAurora(analysis, now, hue, energy, idle) {
    const bass = idle ? 0 : utils.clamp(analysis.bass, 0, 1);
    const treble = idle ? 0 : utils.clamp(analysis.treble, 0, 1);
    const step = 26;
    const energyStep = quantizeEnergy(energy);
    const qhue = quantizeHue(hue);

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    for (let layer = 2; layer >= 0; layer -= 1) {
      const baseY = height * (0.34 + layer * 0.13);
      const amplitude = height * (0.05 + bass * 0.12) * (0.7 + layer * 0.4);
      const phase = now * (0.00018 + layer * 0.00006) + layer * 2.1;
      const frequency = 0.0026 * (1 + treble * 0.9) * (1 + layer * 0.2);

      // Кешированный вертикальный градиент слоя: цвет зависит от hue и
      // квантованной энергии, геометрия — трансформом при заливке.
      const stops = [
        0, hsla(qhue + layer * 45, 90, 62, 0.16 + (energyStep * ENERGY_STEP) * 0.12),
        0.45, hsla(qhue + layer * 45 + 18, 90, 52, 0.08 + (energyStep * ENERGY_STEP) * 0.08),
        1, hsla(qhue + layer * 45, 90, 40, 0),
      ];
      const gradient = unitLinear(stops);

      // Путь строится в нормализованных координатах: x абсолютный (0..width),
      // y — доля от вертикали слоя (0 — верх, 1 — дно холста). Трансформ
      // translate(0, top) · scale(1, span) переводит его в экранные
      // координаты и одновременно растягивает градиент 0→1.
      const topY = baseY - amplitude * 3;
      const spanY = height * 1.05 - topY;

      ctx.save();
      ctx.translate(0, topY);
      ctx.scale(1, spanY);

      ctx.beginPath();
      ctx.moveTo(0, 1);

      for (let x = 0; x <= width + step; x += step) {
        const y = baseY +
          Math.sin(x * frequency + phase) * amplitude +
          Math.sin(x * frequency * 0.37 + phase * 1.7) * amplitude * 0.55;
        ctx.lineTo(x, (y - topY) / spanY);
      }

      ctx.lineTo(width, 1);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();
      ctx.restore();

      // Светящаяся кромка.
      ctx.beginPath();
      for (let x = 0; x <= width + step; x += step) {
        const y = baseY +
          Math.sin(x * frequency + phase) * amplitude +
          Math.sin(x * frequency * 0.37 + phase * 1.7) * amplitude * 0.55;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = hsla(hue + layer * 45 + 20, 95, 72, 0.14 + energy * 0.22);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // Мягкое пятно света у горизонта — единичный радиальный градиент.
    const glow = unitRadial([
      0, hsla(qhue + 20, 90, 58, 0.10 + (energyStep * ENERGY_STEP) * 0.10),
      1, hsla(qhue + 20, 90, 58, 0),
    ]);
    paintUnitRadial(glow, width * 0.5, height * 0.72, Math.min(width, height) * 0.7);

    if (beatFlash > 0.02) {
      const bandHeight = height * 0.16;
      const bandY = height * 0.62 - bandHeight / 2;
      const flashStep = quantizeEnergy(beatFlash);
      const flash = unitLinear([
        0, hsla(qhue + 10, 95, 70, 0),
        0.5, hsla(qhue + 30, 95, 70, (flashStep * ENERGY_STEP) * 0.16),
        1, hsla(qhue + 10, 95, 70, 0),
      ]);
      // Прямоугольник рисуем в нормализованных координатах (высота 1),
      // градиент (0→1) растягивается тем же трансформом.
      ctx.save();
      ctx.translate(0, bandY);
      ctx.scale(1, bandHeight);
      ctx.fillStyle = flash;
      ctx.fillRect(0, 0, width, 1);
      ctx.restore();
    }

    ctx.restore();
  }

  function drawOrbit(analysis, now, hue, energy, idle) {
    const cx = width / 2;
    const cy = height * 0.46;
    const base = Math.min(width, height);
    const level = idle ? 0 : utils.clamp(analysis.level, 0, 1);
    const bass = idle ? 0 : utils.clamp(analysis.bass, 0, 1);
    const treble = idle ? 0 : utils.clamp(analysis.treble, 0, 1);
    const qhue = quantizeHue(hue);

    // Звёзды.
    stars.forEach(function (star) {
      const twinkle = 0.4 + 0.6 * Math.abs(Math.sin(now * 0.0007 + star.phase));
      ctx.beginPath();
      ctx.arc(star.x * width, star.y * height, star.size, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(220, 240, 255, " + (star.alpha * twinkle * 0.7) + ")";
      ctx.fill();
    });

    // Ядро «дышит» под музыку: радиус, яркость и ореол зависят от уровня,
    // баса и удара, а не стоят на месте.
    const coreRadius = base * (
      0.045 + level * 0.085 + bass * 0.035 + beatFlash * 0.03 + treble * 0.012
    );
    const glowRadius = coreRadius * (1.1 + energy * 0.55);

    drawCoreGlow(cx, cy, glowRadius, hue, energy);

    // Двойной ореол вокруг ядра — кешированный единичный градиент: стопы
    // пересчитаны в доли радиуса 2.6 (0.35/2.6 ≈ 0.135). Квантуем энергию,
    // геометрию задаёт трансформ.
    const haloStep = quantizeEnergy(energy);
    const halo = unitRadial([
      0.135, hsla(qhue + 10, 95, 68, 0.16 + (haloStep * ENERGY_STEP) * 0.18),
      0.5, hsla(qhue + 26, 92, 60, 0.06 + (haloStep * ENERGY_STEP) * 0.08),
      1, hsla(qhue + 40, 90, 55, 0),
    ]);
    paintUnitRadial(halo, cx, cy, coreRadius * 2.6);

    // Эллиптические орбиты.
    for (let i = 0; i < 3; i += 1) {
      const radius = base * (0.16 + i * 0.11);
      ctx.beginPath();
      ctx.ellipse(cx, cy, radius, radius * 0.42, -0.18, 0, Math.PI * 2);
      ctx.strokeStyle = hsla(hue + i * 40, 80, 60, 0.08 + energy * 0.08);
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    const coreStep = quantizeEnergy(energy);
    const core = unitRadial([
      0, hsla(qhue, 95, 78, Math.min(1, 0.72 + (coreStep * ENERGY_STEP) * 0.26)),
      0.55, hsla(qhue + 14, 92, 64, 0.22 + (coreStep * ENERGY_STEP) * 0.2),
      1, hsla(qhue + 20, 90, 55, 0),
    ]);
    paintUnitRadial(core, cx, cy, coreRadius);

    // Энергетическое кольцо — видимая амплитуда реакции на громкость.
    ctx.beginPath();
    ctx.arc(cx, cy, coreRadius * (1.3 + level * 0.5), 0, Math.PI * 2);
    ctx.strokeStyle = hsla(hue + 30, 95, 70, 0.1 + energy * 0.22);
    ctx.lineWidth = 0.8 + level * 1.8;
    ctx.stroke();

    // Планеты со шлейфами.
    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    orbiters.forEach(function (orbiter) {
      const radius = base * (orbiter.radius + level * 0.02);
      const angle = now * orbiter.speed + orbiter.offset;
      const x = cx + Math.cos(angle) * radius;
      const y = cy + Math.sin(angle) * radius * orbiter.tilt;

      // След — кольцевой буфер: голова двигается вперёд, старые точки
      // перезаписываются; порядок вывода — от свежей точки к старой.
      const trail = orbiter.trail;
      const head = orbiter.trailHead;
      trail[head * 2] = x;
      trail[head * 2 + 1] = y;
      const filled = Math.min(ORBITER_TRAIL, orbiter.trailFill + 1);
      orbiter.trailFill = filled;
      orbiter.trailHead = (head + 1) % ORBITER_TRAIL;

      for (let i = filled - 1; i >= 0; i -= 1) {
        const pointIndex = (head - i + ORBITER_TRAIL * 2) % ORBITER_TRAIL;
        const px = trail[pointIndex * 2];
        const py = trail[pointIndex * 2 + 1];
        const alpha = (1 - i / filled) * 0.22;
        ctx.beginPath();
        ctx.arc(px, py, Math.max(0.4, orbiter.size * (1 - i / filled)), 0, Math.PI * 2);
        ctx.fillStyle = hsla(hue + orbiter.hue, 85, 65, alpha);
        ctx.fill();
      }

      const size = orbiter.size * (1 + level * 0.9 + beatFlash * 0.4);
      // Свечение планеты — кешированный единичный градиент (hue орбитёра
      // фиксирован), позиция и радиус задаются трансформом.
      const glow = unitRadial([
        0, hsla(qhue + orbiter.hue, 90, 70, 0.7),
        0.35, hsla(qhue + orbiter.hue, 90, 62, 0.22),
        1, hsla(qhue + orbiter.hue, 90, 60, 0),
      ]);
      paintUnitRadial(glow, x, y, size * 6);

      ctx.beginPath();
      ctx.arc(x, y, size, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
      ctx.fill();
    });

    ctx.restore();

    if (beatFlash > 0.02) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, base * (0.4 + (1 - beatFlash) * 0.15), base * 0.17, -0.18, 0, Math.PI * 2);
      ctx.strokeStyle = hsla(hue + 40, 95, 70, beatFlash * 0.18);
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }

  function smoothStep(t) {
    return t * t * (3 - 2 * t);
  }

  /** Кратчайший переход между оттенками по кругу. */
  function lerpHue(from, to, t) {
    const diff = ((to - from + 540) % 360) - 180;
    return (from + diff * t + 360) % 360;
  }

  /** Сглаженная кривая Catmull-Rom по точкам. */
  function traceSmooth(points) {
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 0; i < points.length - 1; i += 1) {
      const p0 = points[i - 1] || points[i];
      const p1 = points[i];
      const p2 = points[i + 1];
      const p3 = points[i + 2] || p2;
      ctx.bezierCurveTo(
        p1.x + (p2.x - p0.x) / 6,
        p1.y + (p2.y - p0.y) / 6,
        p2.x - (p3.x - p1.x) / 6,
        p2.y - (p3.y - p1.y) / 6,
        p2.x,
        p2.y
      );
    }
  }

  /**
   * Неоднородность стены: у камеры она сильнее, в глубине — мягче,
   * чтобы дальние кольца сходились к точке схода и не пересекались.
   */
  function tunnelWobble(theta, z, depth, totalDepth, time) {
    const taper = utils.clamp(1.1 - depth / totalDepth, 0.25, 1);
    return 1 + taper * (
      0.12 * Math.sin(3 * theta + z * 0.012 + time * 0.6) +
      0.06 * Math.sin(5 * theta - z * 0.02 + time * 0.9) +
      0.04 * Math.sin(2 * theta + z * 0.028 - time * 0.5)
    );
  }

  /** Замкнутая сглаженная кривая Catmull-Rom — контур стены туннеля. */
  function traceClosedSmooth(points) {
    const n = points.length;
    ctx.moveTo(points[0].x, points[0].y);

    for (let i = 0; i < n; i += 1) {
      const p0 = points[(i - 1 + n) % n];
      const p1 = points[i];
      const p2 = points[(i + 1) % n];
      const p3 = points[(i + 2) % n];

      ctx.bezierCurveTo(
        p1.x + (p2.x - p0.x) / 6,
        p1.y + (p2.y - p0.y) / 6,
        p2.x - (p3.x - p1.x) / 6,
        p2.y - (p3.y - p1.y) / 6,
        p2.x,
        p2.y
      );
    }

    ctx.closePath();
  }

  /**
   * «Туннель» — полёт сквозь органический туннель.
   *
   * Стены — замкнутые кривые Безье с неоднородным радиусом, закрученные по
   * глубине. Кольца и продольные рёбра рисуются, пока их bbox (с запасом на
   * толщину линии и свечение) пересекается с холстом: раннего гашения по
   * глубине больше нет, поэтому кривые доходят до краёв экрана и не обрываются
   * в центре. Скорость камеры плавно следует за темпом трека (BPM по
   * интервалам ударов) и его энергией; в паузе — медленный дрейф.
   *
   * Плавность: у кольца неизменная мировая worldZ (назначается при создании
   * и при перерождении в дальнем плане: worldZ += totalDepth); глубина для
   * отрисовки — worldZ − tunnelCamera — только убывает. Цвет — функция от
   * worldZ (слот палитры и периодичный по totalDepth градиент), поэтому hue
   * колебается только вместе с плавной сменой палитры (mix), без скачков на
   * витке камеры. Яркость (tunnelEnergy) и цвет дымки (tunnelFogHue)
   * сглаживаются экспоненциально по dt. Кольцо, ушедшее за ближнюю границу,
   * перерождается в дальнем плане с birth = 0 и проявляется за
   * TUNNEL_BIRTH_SECONDS (alpha и толщина от нуля). Плотность дальнего плана
   * зависит от режима экрана: viz-mode — вся база колец, панели — доля
   * TUNNEL_PANELS_DENSITY (пересборка буферов вне кадра; birth-фазы
   * разнесены отрицательным возрастом — без залпа появления).
   */
  function drawTunnel(analysis, now, hue, energy, idle) {
    const level = idle ? 0 : utils.clamp(analysis.level, 0, 1);
    const mid = idle ? 0 : utils.clamp(analysis.mid, 0, 1);
    const treble = idle ? 0 : utils.clamp(analysis.treble, 0, 1);

    // dt не бывает отрицательным: время кадра может прийти из другого источника
    // (resize/видимость вкладки), и тогда камера не должна ехать назад.
    const dt = tunnelLastAt
      ? utils.clamp(now - tunnelLastAt, 0, 80) / 1000
      : 0.016;
    tunnelLastAt = now;
    tunnelTime = now * 0.001;
    tunnelViewScale = utils.clamp(
      Math.hypot(width, height) / TUNNEL_REF_DIAGONAL,
      0.5,
      1.5
    );

    // Темп: интервалы между ударами → BPM (сглаженный).
    // Удар приходит не чаще, чем раз в 170 мс (см. analyser.detectBeat).
    const beat = Boolean(!idle && analysis && analysis.beat);
    if (beat) {
      if (tunnelLastBeatAt) {
        const gap = now - tunnelLastBeatAt;
        if (gap >= 170 && gap <= 1600) {
          const instantBpm = 60000 / gap;
          tunnelBpm = tunnelBpm
            ? tunnelBpm + (instantBpm - tunnelBpm) * 0.2
            : instantBpm;
        }
      }
      tunnelLastBeatAt = now;
    } else if (tunnelBpm && now - tunnelLastBeatAt > 2200) {
      // Музыка стихла — плавно возвращаемся к спокойному дрейфу.
      tunnelBpm *= Math.exp(-dt * 1.1);
      if (tunnelBpm < 1) tunnelBpm = 0;
    }

    // Множитель скорости: 60 BPM → 0, 170 BPM и выше → 1.
    const tempo = tunnelBpm ? utils.clamp((tunnelBpm - 60) / 110, 0, 1) : 0;
    const loudness = idle
      ? 0
      : utils.clamp(level * 0.62 + mid * 0.28 + treble * 0.1, 0, 1);
    const targetSpeed = idle
      ? TUNNEL_SPEED_MIN
      : utils.clamp(
        0.3 + tempo * 1.05 + loudness * 0.8 + beatFlash * 0.18,
        TUNNEL_SPEED_MIN,
        TUNNEL_SPEED_MAX
      );

    // Экспоненциальное сглаживание — камера разгоняется и тормозит без рывков.
    tunnelSpeed += (targetSpeed - tunnelSpeed) * (1 - Math.exp(-dt * 3.4));
    tunnelCamera += dt * TUNNEL_BASE_SPEED * tunnelSpeed;

    // Перерождение колец: worldZ у кольца постоянна, поэтому глубина
    // (worldZ − tunnelCamera) только убывает. Кольцо, ушедшее за ближнюю
    // границу, пересоздаётся за самым дальним: worldZ += полный цикл, birth=0.
    // Никаких «переиндексаций» всех колец на витке камеры — цвет каждого
    // кольца зависит только от его worldZ и не прыгает.
    const tunnelCycle = tunnelRingCount * TUNNEL_SPACING;
    let respawnGuard = tunnelRingCount;
    while (respawnGuard > 0) {
      const nearRing = tunnelRings[tunnelNearest];
      if (nearRing.worldZ - tunnelCamera >= TUNNEL_NEAR) break;
      nearRing.worldZ += tunnelCycle;
      nearRing.birth = 0;
      tunnelNearest = (tunnelNearest + 1) % tunnelRingCount;
      respawnGuard -= 1;
    }

    // Цвет: та же палитра, что и раньше; музыка меняет скорость перехода.
    const paletteSpeed = 0.08 + level * 0.55 + treble * 0.3 + beatFlash * 0.9;
    tunnelProgress += dt * paletteSpeed;

    const count = TUNNEL_PALETTES.length;
    // Остаток берём с положительным знаком: прогресс только растёт, но защита
    // от выбросов времени не должна давать undefined-палитру.
    const current = ((Math.floor(tunnelProgress) % count) + count) % count;
    const next = (current + 1) % count;
    const mix = smoothStep(tunnelProgress - Math.floor(tunnelProgress));
    const paletteA = TUNNEL_PALETTES[current];
    const paletteB = TUNNEL_PALETTES[next];

    // Сглаженная яркость туннеля: атака быстрее спада — удары слышны, а
    // вспышки уровня перестают дёргать альфу каждый кадр. Первый кадр
    // (tunnelEnergy < 0) стартует прямо с целевого значения.
    const targetEnergy = utils.clamp(energy, 0, 1);
    if (tunnelEnergy < 0) {
      tunnelEnergy = targetEnergy;
    } else {
      const tau = targetEnergy > tunnelEnergy
        ? TUNNEL_ENERGY_ATTACK
        : TUNNEL_ENERGY_RELEASE;
      tunnelEnergy += (targetEnergy - tunnelEnergy) * (1 - Math.exp(-dt / tau));
    }
    const smoothEnergy = tunnelEnergy;

    // Оттенок дымки тоже сглажен (по кругу): палитры переключаются без
    // мгновенного скачка цвета в глубине туннеля.
    const targetFogHue = lerpHue(paletteA[0], paletteB[0], mix);
    if (tunnelFogHue < 0) {
      tunnelFogHue = targetFogHue;
    } else {
      const fogDiff = ((targetFogHue - tunnelFogHue + 540) % 360) - 180;
      tunnelFogHue = (tunnelFogHue + fogDiff *
        (1 - Math.exp(-dt / TUNNEL_COLOR_TAU)) + 360) % 360;
    }

    // Глубина туннеля определяется фактическим числом колец (qualityScale).
    const totalDepth = tunnelCycle;
    const camX = tunnelPathX(tunnelCamera);
    const camY = tunnelPathY(tunnelCamera);
    const cx = width / 2;
    const cy = height * 0.5;

    // 1) Точки всех колец в порядке «ближнее → дальнее» (циклический обход от
    // tunnelNearest) и их bbox. Глубина = worldZ − tunnelCamera: worldZ у
    // кольца неизменна, поэтому глубина только убывает (никаких скачков +100
    // у всех колец на витке камеры), а цвет — функция от worldZ — стабилен.
    // birth стареет здесь же у всех колец (даже отсеянных bbox'ом), чтобы
    // фаза рождения шла по времени независимо от видимости.
    for (let order = 0; order < tunnelRingCount; order += 1) {
      const ring = tunnelRings[(tunnelNearest + order) % tunnelRingCount];
      const depth = ring.worldZ - tunnelCamera;
      const z = ring.worldZ;
      const scale = TUNNEL_FOCAL / depth;
      const ringX = cx + (tunnelPathX(z) - camX) * scale;
      const ringY = cy + (tunnelPathY(z) - camY) * scale;
      const radius = tunnelPathRadius(z) * scale;

      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;

      for (let i = 0; i < tunnelSegments; i += 1) {
        const theta = (i / tunnelSegments) * Math.PI * 2;
        const wobble = tunnelWobble(theta, z, depth, totalDepth, tunnelTime);
        const rr = radius * wobble;
        const x = ringX + Math.cos(theta) * rr;
        const y = ringY + Math.sin(theta) * rr;
        const point = ring.points[i];

        point.x = x;
        point.y = y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }

      ring.depth = depth;
      if (ring.birth < TUNNEL_BIRTH_SECONDS) ring.birth += dt;
      ring.visible = maxX > -TUNNEL_CULL_MARGIN &&
        minX < width + TUNNEL_CULL_MARGIN &&
        maxY > -TUNNEL_CULL_MARGIN &&
        minY < height + TUNNEL_CULL_MARGIN;
    }

    // Рёбра — продольные кривые по точкам колец в порядке «ближнее → дальнее».
    // После перерождения порядок слотов циклически сдвигается (tunnelNearest),
    // поэтому ссылки на УЖЕ существующие точки пересобираем каждый кадр —
    // без аллокаций (только присваивания в готовый массив).
    for (let rib = 0; rib < tunnelRibCount; rib += 1) {
      const ribPoints = tunnelRibs[rib];
      const pointIndex = Math.min(tunnelSegments - 1, rib * tunnelRibStride);
      for (let order = 0; order < tunnelRingCount; order += 1) {
        ribPoints[order] =
          tunnelRings[(tunnelNearest + order) % tunnelRingCount].points[pointIndex];
      }
    }

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";

    // 2) Продольные рёбра стен — плавные кривые по уже посчитанным точкам.
    for (let rib = 0; rib < tunnelRibCount; rib += 1) {
      const points = tunnelRibs[rib];

      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;

      for (let order = 0; order < tunnelRingCount; order += 1) {
        const point = points[order];
        if (point.x < minX) minX = point.x;
        if (point.x > maxX) maxX = point.x;
        if (point.y < minY) minY = point.y;
        if (point.y > maxY) maxY = point.y;
      }

      if (maxX < -TUNNEL_CULL_MARGIN || minX > width + TUNNEL_CULL_MARGIN ||
        maxY < -TUNNEL_CULL_MARGIN || minY > height + TUNNEL_CULL_MARGIN) {
        continue;
      }

      const paletteIndex = rib % paletteA.length;
      const ribHue = lerpHue(paletteA[paletteIndex], paletteB[paletteIndex], mix);

      ctx.beginPath();
      traceSmooth(points);
      ctx.strokeStyle = hsla(ribHue + 18, 88, 64, 0.06 + smoothEnergy * 0.07);
      ctx.lineWidth = 1.05;
      ctx.stroke();
    }

    // 3) Замкнутые органические стены туннеля. Обход — по слотам буфера
    // (не по порядку глубины): у слота неизменный worldZ, поэтому цвет его
    // кольца между кадрами непрерывен (порядок глубины задаётся отдельно
    // через tunnelNearest для геометрии и рёбер).
    for (let slot = 0; slot < tunnelRingCount; slot += 1) {
      const ring = tunnelRings[slot];
      if (!ring.visible) continue;

      // Проявление при рождении: пока birth < TUNNEL_BIRTH_SECONDS, кривая
      // плавно наращивает альфу и толщину от нуля к рабочим значениям.
      // (birth уже состарен в цикле геометрии — для всех колец.)
      const birth = ring.birth < TUNNEL_BIRTH_SECONDS
        ? smoothStep(utils.clamp(ring.birth / TUNNEL_BIRTH_SECONDS, 0, 1))
        : 1;

      const depth = ring.depth;
      // Цвет — функция от мировой worldZ кольца (неизменна, пока кольцо
      // живо). При перерождении worldZ += totalDepth = tunnelRingCount *
      // TUNNEL_SPACING: floor(worldZ/SPACING) % tunnelRingCount возвращает тот
      // же слот палитры, а градиент по глубине периодичен по totalDepth —
      // hue непрерывен и на перерождении, без скачков на витке камеры.
      const zSlot = Math.floor(ring.worldZ / TUNNEL_SPACING);
      const paletteIndex = (((zSlot % tunnelRingCount) + tunnelRingCount) %
        tunnelRingCount) % paletteA.length;
      const depthFrac = (((ring.worldZ % totalDepth) + totalDepth) % totalDepth) / totalDepth;
      const ringHue = lerpHue(paletteA[paletteIndex], paletteB[paletteIndex], mix) +
        depthFrac * 34;
      const sizeFade = 1 - depth / (totalDepth + TUNNEL_NEAR);
      // Мягкая глубина: дальние кольца чуть прозрачнее, но никогда не гаснут.
      const depthShade = 0.55 + 0.45 * (1 - depth / totalDepth);
      const alpha = Math.min(1, (0.12 + smoothEnergy * 0.28) * depthShade) * birth;

      // Толщина: пол-минимум применяем к рабочей толщине ДО умножения на
      // birth, иначе у дальних колец (sizeFade≈0) пол 0.6/0.5 съедал
      // анимацию появления — толщина не росла. Теперь lw = база * birth:
      // при рождении 0 → растёт до рабочей.
      const glowBase = Math.max(0.6, 4.2 * sizeFade);
      const coreBase = Math.max(0.5, 1.1 * sizeFade + 0.35);

      ctx.beginPath();
      traceClosedSmooth(ring.points);
      ctx.strokeStyle = hsla(ringHue, 90, 64, alpha * 0.5);
      ctx.lineWidth = glowBase * birth;
      ctx.stroke();

      ctx.strokeStyle = hsla(ringHue, 96, 76, alpha);
      ctx.lineWidth = coreBase * birth;
      ctx.stroke();
    }

    ctx.restore();

    // Дымка в глубине туннеля: цвет сглажен (tunnelFogHue), яркость — тоже.
    const fogHue = quantizeHue(tunnelFogHue);
    const fogStep = quantizeEnergy(smoothEnergy);
    const fog = unitRadial([
      0, hsla(fogHue, 90, 58, 0.07 + (fogStep * ENERGY_STEP) * 0.07),
      1, hsla(fogHue, 90, 45, 0),
    ]);
    paintUnitRadial(fog, cx, cy, Math.min(width, height) * 0.6);
  }

  /* ------------------------------------------------------------------ */
  /* «Голос» — спокойная визуализация речи.                              */
  /* Три форманты (200–800, 800–2000, 2000–4500 Гц) ведут светящиеся дуги, */
  /* а по центру живёт сглаженная осциллограмма из analysis.wave.         */
  /* ------------------------------------------------------------------ */

  /** Речь тише музыки: мягкая гамма и усиление, чтобы полосы дышали. */
  function voiceShape(value) {
    return utils.clamp(Math.pow(utils.clamp(value, 0, 1), 0.7) * 1.35, 0, 1);
  }

  /** Экспоненциальное сглаживание, не зависящее от частоты кадров. */
  function voiceEase(current, target, dt, attack, release) {
    const tau = target > current ? attack : release;
    return current + (target - current) * (1 - Math.exp(-dt / tau));
  }

  /** Средняя энергия спектра в речевой полосе, Гц (лог-шкала анализатора). */
  function voiceSpectrumBand(values, fromHz, toHz) {
    if (!values || !values.length) return 0;
    const steps = values.length;
    const minLog = Math.log(30);
    const maxLog = Math.log(16000);
    const from = utils.clamp(
      Math.floor((steps * (Math.log(fromHz) - minLog)) / (maxLog - minLog)),
      0,
      steps - 1
    );
    const to = utils.clamp(
      Math.ceil((steps * (Math.log(toHz) - minLog)) / (maxLog - minLog)),
      from + 1,
      steps
    );
    let sum = 0;
    for (let i = from; i < to; i += 1) sum += values[i];
    return sum / (to - from);
  }

  function buildVoice() {
    voiceWave = new Float32Array(VOICE_POINTS);
    voiceBands[0] = 0;
    voiceBands[1] = 0;
    voiceBands[2] = 0;
    voiceLevel = 0;
    voiceLastAt = 0;
    voiceGlow = null;
    voiceStroke = null;
    voiceGradWidth = 0;
    voiceGradHeight = 0;
  }

  /** Градиенты зависят только от размеров — обновляем их при resize, не в кадре. */
  function ensureVoiceGradients() {
    if (!voiceWave) buildVoice();
    if (voiceGlow && voiceGradWidth === width && voiceGradHeight === height) return;

    const cx = width / 2;
    const cy = height * 0.5;
    const base = Math.min(width, height);
    const halfSpan = Math.min(width * 0.39, base * 0.56);

    voiceGlow = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(140, base * 0.66));
    voiceGlow.addColorStop(0, hsla(184, 86, 64, 0.2));
    voiceGlow.addColorStop(0.45, hsla(222, 82, 58, 0.08));
    voiceGlow.addColorStop(1, hsla(262, 80, 52, 0));

    voiceStroke = ctx.createLinearGradient(cx - halfSpan, 0, cx + halfSpan, 0);
    voiceStroke.addColorStop(0, hsla(170, 92, 64, 1));
    voiceStroke.addColorStop(0.5, hsla(192, 94, 72, 1));
    voiceStroke.addColorStop(1, hsla(266, 92, 74, 1));

    voiceGradWidth = width;
    voiceGradHeight = height;
  }

  /** Верхняя и нижняя дуги эллипса с разрывами по бокам — «формантные ленты». */
  function traceVoiceArcs(cx, cy, rx, ry, gap) {
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, Math.PI + gap, Math.PI * 2 - gap);
    ctx.moveTo(cx + Math.cos(gap) * rx, cy + Math.sin(gap) * ry);
    ctx.ellipse(cx, cy, rx, ry, 0, gap, Math.PI - gap);
  }

  /** Осциллограмма: фиксированные 128 точек, без аллокаций в каждом кадре. */
  function traceVoiceWave(x0, cy, stepX, amplitude, idleSine, now) {
    ctx.beginPath();
    for (let i = 0; i < VOICE_POINTS; i += 1) {
      const drift = idleSine ? Math.sin(i * 0.16 + now * 0.0012) * idleSine : 0;
      const y = cy + voiceWave[i] * amplitude + drift;
      if (i === 0) ctx.moveTo(x0, y);
      else ctx.lineTo(x0 + i * stepX, y);
    }
  }

  function drawVoice(analysis, now, hue, energy, idle) {
    ensureVoiceGradients();

    const cx = width / 2;
    const cy = height * 0.5;
    const base = Math.min(width, height);
    const halfSpan = Math.min(width * 0.39, base * 0.56);
    const dt = voiceLastAt ? utils.clamp(now - voiceLastAt, 0, 120) / 1000 : 0.016;
    voiceLastAt = now;

    const spectrum = !idle && analysis && analysis.spectrum ? analysis.spectrum : null;
    let targetLow = 0;
    let targetMid = 0;
    let targetHigh = 0;
    let targetLevel = 0;

    if (spectrum) {
      targetLow = voiceShape(voiceSpectrumBand(spectrum, 200, 800));
      targetMid = voiceShape(voiceSpectrumBand(spectrum, 800, 2000));
      targetHigh = voiceShape(voiceSpectrumBand(spectrum, 2000, 4500));
      targetLevel = voiceShape(voiceSpectrumBand(spectrum, 200, 4000));
    }

    voiceBands[0] = voiceEase(voiceBands[0], targetLow, dt, 0.05, 0.22);
    voiceBands[1] = voiceEase(voiceBands[1], targetMid, dt, 0.05, 0.26);
    voiceBands[2] = voiceEase(voiceBands[2], targetHigh, dt, 0.04, 0.3);
    voiceLevel = voiceEase(voiceLevel, targetLevel, dt, 0.05, 0.26);

    const breath = 0.5 + 0.5 * Math.sin(now * 0.0009);

    // Дымка вокруг центра: в тишине «дышит» вместо пустого экрана.
    ctx.save();
    ctx.fillStyle = voiceGlow;
    ctx.globalAlpha = idle
      ? 0.22 + breath * 0.22
      : 0.34 + voiceLevel * 0.42 + utils.clamp(energy, 0, 1) * 0.12;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();

    // Осевая линия, к которой возвращается волна в паузах.
    ctx.save();
    ctx.strokeStyle = hsla(hue, 82, 66, idle ? 0.1 + breath * 0.05 : 0.1 + voiceLevel * 0.12);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - halfSpan, cy);
    ctx.lineTo(cx + halfSpan, cy);
    ctx.stroke();
    ctx.restore();

    // Осциллограмма: обновляем точки один раз за кадр, паузы гасим плавно.
    const source = !idle && analysis && analysis.wave ? analysis.wave : null;
    const waveLength = source ? source.length : 0;

    for (let i = 0; i < VOICE_POINTS; i += 1) {
      let target = 0;
      if (waveLength > 1) {
        const index = Math.round((i / (VOICE_POINTS - 1)) * (waveLength - 1));
        target = (source[index] - 128) / 128;
      }
      voiceWave[i] = voiceEase(voiceWave[i], target, dt, 0.035, 0.16);
    }

    const amplitude = base * 0.115 * (idle ? 0.12 : 0.55 + voiceLevel * 0.85);
    const idleSine = idle ? base * 0.0045 : 0;
    const stepX = (halfSpan * 2) / (VOICE_POINTS - 1);
    const x0 = cx - halfSpan;

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Заливка под волной — мягкое «тело» голоса.
    traceVoiceWave(x0, cy, stepX, amplitude, idleSine, now);
    ctx.lineTo(x0 + halfSpan * 2, cy);
    ctx.lineTo(x0, cy);
    ctx.closePath();
    ctx.fillStyle = hsla(hue + 28, 86, 66, idle ? 0.03 : 0.05 + voiceLevel * 0.05);
    ctx.fill();

    // Формантные дуги: внешняя — высокая полоса, внутренняя — низкая.
    for (let band = 2; band >= 0; band -= 1) {
      const value = voiceBands[band];
      const rx = base * (0.245 + band * 0.105) * (1 + value * 0.035) +
        (idle ? base * 0.006 * breath : 0);
      const ry = rx * (0.5 + band * 0.02);
      const gap = 0.16 + band * 0.04 + (idle ? 0 : (1 - value) * 0.05) +
        Math.sin(now * 0.00022 + band * 1.7) * 0.025;
      const alpha = idle ? 0.05 + breath * 0.05 : 0.1 + value * 0.55;
      const lineWidth = 0.9 + value * 3.4;

      traceVoiceArcs(cx, cy, rx, ry, gap);
      ctx.strokeStyle = hsla(VOICE_HUES[band], 92, 64, alpha * 0.32);
      ctx.lineWidth = lineWidth * 6;
      ctx.stroke();

      traceVoiceArcs(cx, cy, rx, ry, gap);
      ctx.strokeStyle = hsla(VOICE_HUES[band], 95, 74, alpha);
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }

    // Свечение и чистая линия осциллограммы.
    traceVoiceWave(x0, cy, stepX, amplitude, idleSine, now);
    ctx.strokeStyle = hsla(hue + 12, 90, 66, idle ? 0.08 : 0.1 + voiceLevel * 0.16);
    ctx.lineWidth = 7;
    ctx.stroke();

    traceVoiceWave(x0, cy, stepX, amplitude, idleSine, now);
    ctx.globalAlpha = idle ? 0.32 + breath * 0.22 : 0.55 + voiceLevel * 0.45;
    ctx.strokeStyle = voiceStroke;
    ctx.lineWidth = 1.7;
    ctx.stroke();

    ctx.restore();
  }

  /* ------------------------------------------------------------------ */
  /* «Спираль» — кохлеарный (спектральный) спектр.                       */
  /* Угол вдоль рукава — логарифм частоты: низкие полосы у ядра, высокие */
  /* на внешних витках. Радиус точки — энергия полосы, цвет — градиент   */
  /* по частоте, движение — вращение и волна от удара.                   */
  /* ------------------------------------------------------------------ */

  /**
   * Радиус вдоль рукава: t = 0 — низкие частоты, t = 1 — высокие.
   * Рост логарифмический (равные октавы — равные углы, как в улитке):
   * витки расходятся наружу, поэтому спираль читается как спираль,
   * а не как набор концентрических колец.
   */
  function spiralRadius(t, inner, outer) {
    return inner * Math.pow(outer / inner, t);
  }

  /** Цвет по частоте: фиолетовый низ → бирюзовый верх. */
  function spiralHue(t) {
    return lerpHue(SPIRAL_HUE_LOW, SPIRAL_HUE_HIGH, smoothStep(utils.clamp(t, 0, 1)));
  }

  function drawSpiral(analysis, now, hue, energy, idle) {
    const cx = width / 2;
    const cy = height * 0.5;
    const base = Math.min(width, height);
    const level = idle ? 0 : utils.clamp(analysis.level, 0, 1);
    const bass = idle ? 0 : utils.clamp(analysis.bass, 0, 1);
    const treble = idle ? 0 : utils.clamp(analysis.treble, 0, 1);
    // Без данных (пауза, CORS) — ровное «дыхание» спирали, а не пустой экран.
    const spectrum = !idle && analysis && analysis.spectrum && !analysis.silent
      ? analysis.spectrum
      : null;
    // В тишине добавляем ровное свечение: спираль должна читаться и без музыки.
    const idleGlow = spectrum ? 0 : 1;
    const glow = utils.clamp(energy, 0, 1);

    const dt = spiralLastAt ? utils.clamp(now - spiralLastAt, 0, 80) / 1000 : 0.016;
    spiralLastAt = now;

    // Вращение: спокойный дрейф, который под музыку ускоряется громкостью и
    // высокими. Один оборот — не самоцель, а «проигрывание» времени.
    spiralSpin += dt * (0.05 + level * 0.16 + treble * 0.05);

    // Удар запускает волну вдоль рукавов. Атаку баса ловим и отдельно: фон
    // рисуется реже кадров анализатора, и часть ударов иначе терялась бы.
    spiralBassAvg += (bass - spiralBassAvg) * (1 - Math.exp(-dt * 2.2));
    const onset = !idle && bass > 0.16 && bass > spiralBassAvg * 1.3;
    const beat = !idle && Boolean(analysis && analysis.beat);
    if ((beat || onset) && now - spiralLastRippleAt >= 280) {
      spiralRipple = 0.0001;
      spiralLastRippleAt = now;
    }

    let ripple = -1;
    if (spiralRipple > 0) {
      spiralRipple += dt * 1.35;
      if (spiralRipple >= 1.12) spiralRipple = 0;
      else ripple = spiralRipple;
    }
    const rippleAmp = ripple >= 0 ? Math.pow(1 - ripple / 1.12, 0.65) : 0;

    const inner = base * SPIRAL_INNER;
    const outer = base * SPIRAL_OUTER;
    const spread = base * SPIRAL_SPREAD;
    const span = Math.PI * 2 * SPIRAL_TURNS;
    const count = spectrum ? spectrum.length : SPIRAL_BINS;
    const step = 1 / count;
    // Оттенок ядра квантуется: hue плывёт по времени/treble, а кеш градиентов
    // держит дискретные цветовые сигнатуры.
    const coreHue = quantizeHue(lerpHue(SPIRAL_HUE_LOW, hue, 0.12));

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // 1) Звёзды на фоне — глубина сцены.
    for (let s = 0; s < stars.length; s += 2) {
      const star = stars[s];
      const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(now * 0.0006 + star.phase));
      ctx.beginPath();
      ctx.arc(star.x * width, star.y * height, star.size * 0.9, 0, Math.PI * 2);
      ctx.fillStyle = hsla(214, 70, 80, star.alpha * twinkle * 0.3);
      ctx.fill();
    }

    // 2) Непрерывная ось спирали: сглаженный виток на оба рукава.
    for (let arm = 0; arm < SPIRAL_ARMS; arm += 1) {
      const armOffset = Math.PI * arm;
      ctx.beginPath();
      for (let s = 0; s <= SPIRAL_STEPS; s += 1) {
        const t = s / SPIRAL_STEPS;
        const angle = armOffset + t * span + spiralSpin;
        const radius = spiralRadius(t, inner, outer) * (1 + bass * 0.012);
        const x = cx + Math.cos(angle) * radius;
        const y = cy + Math.sin(angle) * radius * SPIRAL_SQUASH;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = hsla(
        lerpHue(spiralHue(0.5), hue, 0.1), 88, 64,
        0.03 + glow * 0.045 + idleGlow * 0.02
      );
      ctx.lineWidth = base * 0.0045;
      ctx.stroke();
    }

    // 3) Полосы спектра: сегмент оси светится энергией полосы, а точка
    //    выносится наружу на её громкость. Толщина и яркость — от энергии.
    for (let arm = 0; arm < SPIRAL_ARMS; arm += 1) {
      const armOffset = Math.PI * arm;

      for (let i = 0; i < count; i += 1) {
        const t = (i + 0.5) * step;
        const binEnergy = spectrum
          ? Math.pow(utils.clamp(spectrum[i], 0, 1), 0.9)
          : utils.clamp(
            0.085 + 0.05 * Math.sin(i * 0.42 + now * 0.0011) +
            0.025 * Math.sin(i * 0.13 - now * 0.0007),
            0,
            1
          );
        const boost = rippleAmp > 0
          ? rippleAmp * Math.exp(-Math.pow((t - ripple) / 0.12, 2))
          : 0;

        const angle = armOffset + t * span + spiralSpin;
        const nextAngle = angle + span * step;
        const radius = spiralRadius(t, inner, outer);
        const nextRadius = spiralRadius(t + step, inner, outer);
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const x = cx + cos * radius;
        const y = cy + sin * radius * SPIRAL_SQUASH;
        const nextX = cx + Math.cos(nextAngle) * nextRadius;
        const nextY = cy + Math.sin(nextAngle) * nextRadius * SPIRAL_SQUASH;

        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(nextX, nextY);
        ctx.strokeStyle = hsla(
          spiralHue(t), 92, 66,
          Math.min(1, 0.055 + binEnergy * 0.5 + boost * 0.4 + idleGlow * 0.03)
        );
        ctx.lineWidth = 0.7 + binEnergy * 2.6 + level * 0.7 + boost * 1.8;
        ctx.stroke();

        if (binEnergy < 0.035 && boost < 0.05) continue;

        // Радиус точки = энергия полосы; цвет — её место на шкале частот.
        // У ядра вынос мягче: там витки плотнее и полосы не должны слипаться.
        const reach = spread * (0.5 + 0.5 * t);
        const dotRadius = radius + reach * (binEnergy + boost * 0.55);
        const dotX = cx + cos * dotRadius;
        const dotY = cy + sin * dotRadius * SPIRAL_SQUASH;
        const dotSize = 0.65 + binEnergy * 2.3 + level * 0.55 + boost * 1.5;
        const alpha = Math.min(1, 0.12 + binEnergy * 0.8 + boost * 0.6 + idleGlow * 0.05);

        if (binEnergy > 0.12 || boost > 0.15) {
          ctx.beginPath();
          ctx.arc(dotX, dotY, dotSize * 2.6, 0, Math.PI * 2);
          ctx.fillStyle = hsla(spiralHue(t) + 6, 95, 72, alpha * 0.13);
          ctx.fill();
        }

        ctx.beginPath();
        ctx.arc(dotX, dotY, dotSize, 0, Math.PI * 2);
        ctx.fillStyle = hsla(spiralHue(t) + 4, 96, 74, alpha);
        ctx.fill();
      }
    }

    // 4) Волна от удара бежит по рукавам от ядра к внешним виткам.
    if (ripple >= 0) {
      const from = Math.max(0, ripple - 0.14);
      const to = Math.min(1, ripple + 0.14);
      if (to > from) {
        for (let arm = 0; arm < SPIRAL_ARMS; arm += 1) {
          const armOffset = Math.PI * arm;
          ctx.beginPath();
          for (let s = 0; s <= 14; s += 1) {
            const t = from + ((to - from) * s) / 14;
            const angle = armOffset + t * span + spiralSpin;
            const radius = spiralRadius(t, inner, outer);
            const x = cx + Math.cos(angle) * radius;
            const y = cy + Math.sin(angle) * radius * SPIRAL_SQUASH;
            if (s === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = hsla(spiralHue(ripple) + 10, 96, 80, 0.55 * rippleAmp);
          ctx.lineWidth = 1.4 + rippleAmp * 2.2;
          ctx.stroke();
        }
      }
    }

    // 5) Ядро: низкие частоты пульсируют басом, громкостью и ударом.
    const coreRadius = base * (0.05 + bass * 0.05 + level * 0.02 + beatFlash * 0.025);
    const glowStep = quantizeEnergy(glow);
    const coreGlow = unitRadial([
      0, hsla(coreHue, 95, 76, 0.3 + (glowStep * ENERGY_STEP) * 0.26),
      0.38, hsla(coreHue - 8, 92, 62, 0.12 + (glowStep * ENERGY_STEP) * 0.12),
      1, hsla(coreHue + 18, 90, 54, 0),
    ]);
    paintUnitRadial(coreGlow, cx, cy, coreRadius * 3.6);

    const coreStep = quantizeEnergy(glow);
    const core = unitRadial([
      0, hsla(coreHue + 8, 100, 88, Math.min(1, 0.62 + (coreStep * ENERGY_STEP) * 0.3)),
      0.6, hsla(coreHue, 95, 64, 0.22 + (coreStep * ENERGY_STEP) * 0.18),
      1, hsla(coreHue - 14, 90, 52, 0),
    ]);
    paintUnitRadial(core, cx, cy, coreRadius);

    // 6) Высокие частоты — искры на внешних витках.
    const sparkAlpha = 0.03 + treble * 0.62 + (spectrum ? 0 : 0.04);
    if (sparkAlpha > 0.04) {
      for (let i = 0; i < spiralSparks.length; i += 1) {
        const spark = spiralSparks[i];
        const twinkle = 0.4 + 0.6 * Math.abs(Math.sin(now * 0.0014 + spark.phase));
        const alpha = sparkAlpha * spark.alpha * twinkle;
        if (alpha < 0.02) continue;

        const baseAngle = spark.angle + spiralSpin * 1.7 + now * spark.speed;
        const radius = spiralRadius(spark.t, inner, outer);

        for (let trail = 2; trail >= 0; trail -= 1) {
          const angle = baseAngle - trail * 0.035;
          const x = cx + Math.cos(angle) * radius * (1 + trail * 0.012);
          const y = cy + Math.sin(angle) * radius * SPIRAL_SQUASH * (1 + trail * 0.012);
          ctx.beginPath();
          ctx.arc(x, y, spark.size * (1 - trail * 0.22), 0, Math.PI * 2);
          ctx.fillStyle = hsla(spiralHue(spark.t) + 12, 92, 84, alpha / (trail + 1));
          ctx.fill();
        }
      }
    }

    ctx.restore();
  }

  function draw(analysis, dtMs, now) {
    if (!ctx) return;
    // В минималистичном режиме кадры не рисуем (resize()/setMode() зовут draw
    // напрямую, поэтому проверка нужна и здесь).
    if (MR.store && typeof MR.store.isPerfModeActive === "function" &&
        MR.store.isPerfModeActive()) return;
    if (!width || !height) {
      if (!resize()) return;
    }

    lastAnalysis = analysis;

    const seconds = utils.clamp(dtMs || 0, 0, 80) / 1000;
    const playing = Boolean(
      MR.store && MR.store.state.playback && MR.store.state.playback.isPlaying
    );
    const idle = !analysis || !analysis.active || !playing;

    const level = idle ? 0 : utils.clamp(analysis.level, 0, 1);
    const bass = idle ? 0 : utils.clamp(analysis.bass, 0, 1);
    const treble = idle ? 0 : utils.clamp(analysis.treble, 0, 1);

    if (analysis && analysis.beat) beatFlash = 1;
    else beatFlash = Math.max(0, beatFlash * Math.pow(0.9, Math.max(1, (dtMs || 16.7) / 16.7)));

    rotation += seconds * (0.06 + level * 0.3);

    const hue = 196 + Math.sin(now * 0.00004) * 16 + treble * 26;
    const energy = idle
      ? 0.16 + 0.05 * Math.sin(now * 0.0018)
      : 0.32 + level * 0.65 + bass * 0.15;

    ctx.clearRect(0, 0, width, height);

    drawParticles(now, energy, hue, seconds);

    if (mode === "aurora") {
      drawAurora(analysis, now, hue, energy, idle);
    } else if (mode === "orbit") {
      drawOrbit(analysis, now, hue, energy, idle);
    } else if (mode === "tunnel") {
      drawTunnel(analysis, now, hue, energy, idle);
    } else if (mode === "spiral") {
      drawSpiral(analysis, now, hue, energy, idle);
    } else if (mode === "voice") {
      drawVoice(analysis, now, hue, energy, idle);
    } else {
      drawSpectrum(analysis, now, hue, energy, idle);
    }
  }

  function setMode(nextMode) {
    if (MODES.indexOf(nextMode) === -1) return;
    if (nextMode === mode) return;
    mode = nextMode;
    // След орбит живёт кольцевым буфером — сброс через обнуление счётчика
    // заполнения (массив не пересоздаётся).
    orbiters.forEach(function (orbiter) {
      orbiter.trailHead = 0;
      orbiter.trailFill = 0;
    });
    if (ctx) draw(lastAnalysis, 0, performance.now());
  }

  /**
   * Изменился режим экрана (viz-mode включён/выключен): плотность дальнего
   * плана туннеля пересчитывается здесь — пересборка буферов вне кадра,
   * birth-фазы рассеяны, так что появления «скопом» не будет. Если число
   * колец не поменялось (смена не случилась), пересборка пропускается.
   */
  function onLayoutChanged() {
    if (!ctx) return;
    const target = tunnelRingTarget();
    if (target === tunnelRingCount) return;
    buildTunnelBuffers();
    colorGradientCache.clear();
    draw(lastAnalysis, 0, performance.now());
  }

  function init() {
    canvas = document.getElementById("bg-canvas");
    if (!canvas) return;

    ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    // resize() применит фактический профиль качества (DPR cap, qualityScale)
    // и пересоберёт буферы сущностей, включая туннель.
    buildTunnelBuffers();
    buildParticles();
    buildStars();
    buildOrbiters();
    buildVoice();
    buildSpiralSparks();
    watchTheme();
    resize();

    resizeHandler = utils.debounce(resize, 160);
    global.addEventListener("resize", resizeHandler);
  }

  function dispose() {
    unwatchTheme();
    if (resizeHandler) {
      global.removeEventListener("resize", resizeHandler);
      resizeHandler = null;
    }
    canvas = null;
    ctx = null;
  }

  MR.bg = {
    init: init,
    dispose: dispose,
    draw: draw,
    resize: resize,
    setMode: setMode,
    onLayoutChanged: onLayoutChanged,
    qualityProfile: qualityProfile,
    hslaLight: hslaLight,
    get mode() { return mode; },
  };
})(window);
