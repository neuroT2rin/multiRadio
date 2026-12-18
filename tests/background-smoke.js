/**
 * tests/background-smoke.js — проверка фонов (URL) в Chrome через CDP.
 * Запуск: node tests/background-smoke.js <url> <ws-endpoint> [screenshots-dir]
 *
 * Проверяет: каталог пресетов, галерею в настройках, выбор фона, слой и
 * акцентные переменные, светлую тему, палитру из превью (3840 ради сэмпла
 * не запрашивается), добавление своего фона, валидацию URL,
 * ссылку #share= и прямую #bg=, сохранение после reload, удаление, 390px.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const pageUrl = process.argv[2];
const wsEndpoint = process.argv[3];
const shotsDir = process.argv[4] || path.join(__dirname, "screenshots");

fs.mkdirSync(shotsDir, { recursive: true });

const consoleErrors = [];
const exceptions = [];

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
        return;
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        consoleErrors.push(message.params.args.map((arg) => arg.value || arg.description || "").join(" "));
      }
      if (message.method === "Runtime.exceptionThrown") {
        exceptions.push(message.params.exceptionDetails.text + " " +
          ((message.params.exceptionDetails.exception &&
            message.params.exceptionDetails.exception.description) || ""));
      }
    });
  }

  send(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error("CDP timeout: " + method));
        }
      }, 20000);
    });
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  let endpoint = wsEndpoint;
  if (/\/devtools\/browser\//.test(endpoint)) {
    try {
      const httpBase = endpoint.replace(/^ws/, "http").replace(/\/devtools\/browser\/.*$/, "");
      const response = await fetch(httpBase + "/json/list");
      const targets = await response.json();
      const page = targets.find((target) => target.type === "page");
      if (page && page.webSocketDebuggerUrl) endpoint = page.webSocketDebuggerUrl;
    } catch (error) {
      console.error("Не удалось получить страницу из /json/list:", error.message);
    }
  }

  const ws = new WebSocket(endpoint);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });

  const cdp = new CDP(ws);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await cdp.send("Log.enable");

  // Сетевые запросы слоя фона: палитра должна сэмплировать превью (thumb,
  // 960 px), а не качать полноразмерный url (3840 px) ради 32×32-сэмплов.
  // Трекинг включается вручную вокруг проверяемого сценария (resetRequests /
  // requestsSince), чтобы в список не попадала навигация и прочие страницы.
  const requestedUrls = [];
  await cdp.send("Network.enable");
  cdp.ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Network.requestWillBeSent" &&
        message.params && message.params.request) {
      requestedUrls.push(message.params.request.url);
    }
  });
  function resetRequests() {
    requestedUrls.length = 0;
  }
  function requestsSince(pattern) {
    return requestedUrls.filter((url) => pattern.test(url));
  }

  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
  });

  const checks = [];
  function check(name, ok, detail) {
    checks.push({ name, ok: Boolean(ok), detail: detail === undefined ? "" : String(detail) });
    console.log((ok ? "  ✓ " : "  ✗ ") + name + (ok ? "" : " — " + detail));
  }

  async function evaluate(expression) {
    const result = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error("Eval failed: " + result.exceptionDetails.text +
        " :: " + (result.exceptionDetails.exception &&
          result.exceptionDetails.exception.description));
    }
    return result.result.value;
  }

  async function screenshot(name) {
    const result = await cdp.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(shotsDir, name), Buffer.from(result.data, "base64"));
  }

  /** Прокручивает тело модалки к разделу «Фон» — для скриншота галереи. */
  async function scrollToWallpaperSection() {
    await evaluate(`(() => {
      const body = document.querySelector('#modal-settings .modal__body');
      const section = document.querySelector('#settings-wallpaper');
      if (!body || !section) return -1;
      const delta = section.getBoundingClientRect().top - body.getBoundingClientRect().top;
      body.scrollTop = body.scrollTop + delta - 16;
      return body.scrollTop;
    })()`);
    await sleep(350);
  }

  async function navigate(url) {
    // Chrome не перезагружает документ при смене только hash, поэтому
    // добавляем одноразовый query-параметр перед hash — это полная навигация.
    const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const parts = String(url).split("#");
    const base = parts[0];
    const hash = parts.length > 1 ? "#" + parts.slice(1).join("#") : "";
    const sep = base.indexOf("?") === -1 ? "?" : "&";
    await cdp.send("Page.navigate", { url: base + sep + "r=" + stamp + hash });
    await sleep(2600);
  }

  async function waitForImage() {
    for (let i = 0; i < 30; i += 1) {
      const info = await evaluate(`(() => {
        const img = document.querySelector('#bg-wallpaper img');
        return img ? { complete: img.complete, w: img.naturalWidth, src: img.getAttribute('src') } : null;
      })()`);
      if (info && info.complete && info.w > 0) return info;
      await sleep(500);
    }
    return null;
  }

  /** Ждёт второй этап загрузки: srcset и выбранный браузером крупный вариант. */
  async function waitForUpgrade(timeoutMs) {
    const started = Date.now();
    let last = { srcset: false, width: 0, current: "" };
    while (Date.now() - started < timeoutMs) {
      const info = await evaluate(`(() => {
        const img = document.querySelector('#bg-wallpaper img');
        if (!img) return null;
        const current = img.currentSrc || '';
        const match = current.match(/\\/(\\d+)px-/);
        return {
          srcset: Boolean(img.getAttribute('srcset')),
          width: match ? Number(match[1]) : 0,
          current: current,
        };
      })()`);
      if (info) {
        last = info;
        if (info.srcset && info.width >= 1920) return info;
      }
      await sleep(400);
    }
    return last;
  }

  /* ------------------------------------------------------------------ */
  console.log("\nКаталог и галерея");
  await navigate(pageUrl);

  // Чистое состояние: профиль Chrome переиспользуется между прогонами.
  // resetAll() сбрасывает и память, и localStorage (в отличие от clear(),
  // после которого pagehide успевает сохранить старое состояние).
  await evaluate("MR.store.resetAll()");
  await sleep(400);
  await cdp.send("Page.reload");
  await sleep(2600);

  const presets = await evaluate(
    "(MR.backgroundPresets || []).map(function (p) { return { id: p.id, name: p.name, url: p.url, accent: p.accent }; })"
  );
  check("каталог пресетов загружен", presets.length >= 10, "пресетов: " + presets.length);
  check("MR.wallpaper доступен", await evaluate("typeof MR.wallpaper.apply === 'function'"));

  await evaluate('MR.commands.run("settings:open")');
  await sleep(500);

  const gallery = await evaluate(`(() => {
    const tiles = document.querySelectorAll('#bg-gallery .bg-tile');
    return {
      count: tiles.length,
      defaultFirst: Boolean(document.querySelector('#bg-gallery .bg-tile--default')),
      empty: Boolean(document.querySelector('#bg-gallery .bg-gallery__empty')),
      modalOpen: !document.querySelector('#modal-settings').hidden,
      expected: 1 + (MR.backgroundPresets || []).length,
    };
  })()`);
  check("настройки открылись", gallery.modalOpen);
  check("галерея = «Без фона» + пресеты", gallery.count === gallery.expected,
    gallery.count + " из " + gallery.expected);
  check("плитка «Без фона» первая", gallery.defaultFirst);
  check("пустое состояние своих фонов", gallery.empty);

  const presetActions = await evaluate(`(() => {
    const preset = document.querySelectorAll('#bg-gallery .bg-tile:not(.bg-tile--default)')[0];
    return {
      share: Boolean(preset.querySelector('.bg-tile__share')),
      remove: Boolean(preset.querySelector('.bg-tile__remove')),
    };
  })()`);
  check("у пресета есть «Ссылка» и нет «Удалить»",
    presetActions.share && !presetActions.remove, JSON.stringify(presetActions));

  await scrollToWallpaperSection();
  await screenshot("bg-gallery.png");

  /* ------------------------------------------------------------------ */
  console.log("\nВыбор пресета и акценты");
  // В headless-среде navigator.connection может репортить "3g" (rtt 550,
  // downlink ~1.5) — штатный гейт allowsLargeImage() оставит слой на превью
  // и апгрейд до srcset не проверить. На время секции подменяем connection
  // собственным свойством navigator (геттер прототипа присваиванием не
  // переопределить — молча игнорируется в sloppy-режиме):
  await evaluate(`(() => {
    if (!("connection" in navigator)) return;
    Object.defineProperty(navigator, "connection", {
      value: { saveData: false, effectiveType: "4g" },
      configurable: true,
    });
  })()`);
  await evaluate(`document.querySelectorAll('#bg-gallery .bg-tile:not(.bg-tile--default) .bg-tile__select')[0].click()`);
  await sleep(700);

  const selected = await evaluate(`(() => {
    const ui = MR.store.state.ui;
    const bg = MR.store.findBackground(ui.wallpaper);
    const root = document.documentElement;
    const layer = document.querySelector('#bg-wallpaper');
    const active = document.querySelector('#bg-gallery .bg-tile.is-active');
    return {
      id: ui.wallpaper,
      has: root.classList.contains('has-wallpaper'),
      attr: root.dataset.wallpaper,
      accent: getComputedStyle(root).getPropertyValue('--accent').trim(),
      accent2: getComputedStyle(root).getPropertyValue('--accent-2').trim(),
      active: layer.classList.contains('is-active'),
      layerOpacity: getComputedStyle(layer).opacity,
      activeTiles: document.querySelectorAll('#bg-gallery .bg-tile.is-active').length,
      pressed: active ? active.querySelector('.bg-tile__select').getAttribute('aria-pressed') : null,
      bgAccent: bg && bg.accent,
      bgName: bg && bg.name,
    };
  })()`);

  check("фон выбран в сторе", selected.id === presets[0].id, selected.id);
  check("html.has-wallpaper выставлен", selected.has);
  check("data-wallpaper = id", selected.attr === presets[0].id, selected.attr);
  check("слой видим", selected.active && selected.layerOpacity !== "0", selected.layerOpacity);
  check("активная плитка ровно одна", selected.activeTiles === 1, selected.activeTiles);
  check("aria-pressed=true", selected.pressed === "true", selected.pressed);
  check("--accent из палитры фона",
    selected.accent.toLowerCase() === String(selected.bgAccent).toLowerCase(),
    selected.accent + " vs " + selected.bgAccent);
  check("--accent-2 задан", Boolean(selected.accent2), selected.accent2);

  const image = await waitForImage();
  check("изображение фона загрузилось", Boolean(image),
    image ? image.src : "нет naturalWidth");

  // Второй этап: после превью 960 на <img> ставится srcset, и браузер берёт
  // вариант под окно 1440 и DPR 1 — это 1920 px, а не 960.
  const upgrade = await waitForUpgrade(15000);
  check("после превью слой получил srcset", upgrade.srcset, "нет srcset");
  check("браузер выбрал крупный вариант (>= 1920 px)", upgrade.width >= 1920,
    upgrade.width + " px · " + upgrade.current);

  await evaluate('MR.modal.close("#modal-settings")');
  await sleep(800);
  await screenshot("bg-wallpaper-dark.png");

  /* ------------------------------------------------------------------ */
  console.log("\nСветлая тема");
  await evaluate('MR.store.setTheme("light")');
  await sleep(600);
  const light = await evaluate(`(() => {
    const root = document.documentElement;
    return {
      theme: root.dataset.theme,
      accent: getComputedStyle(root).getPropertyValue('--accent').trim(),
      has: root.classList.contains('has-wallpaper'),
    };
  })()`);
  check("тема переключилась", light.theme === "light", light.theme);
  check("светлый вариант акцента", light.accent && light.accent !== selected.accent,
    light.accent);
  check("фон остаётся активным", light.has);
  await screenshot("bg-wallpaper-light.png");
  await evaluate('MR.store.setTheme("dark")');
  await sleep(400);
  // Возвращаем navigator.connection: снимаем собственное свойство, геттер
  // прототипа снова становится видимым.
  await evaluate(`(() => {
    try { delete navigator.connection; } catch (error) { /* не критично */ }
  })()`);

  /* ------------------------------------------------------------------ */
  console.log("\nПалитра из превью (без загрузки 3840)");
  // У пресетов палитра уже есть в каталоге, поэтому apply() сам extractPalette
  // не зовёт — вызываем его напрямую с описанием фона, как это делает apply()
  // для фонов без accent. Кеш палитр предварительно сброшен через публичный
  // dispose()+init(), иначе повторный вызов не запросил бы ничего. За окном
  // следит Network.requestWillBeSent: сэмпл должен пойти с превью 960 px,
  // полноразмерный url (3840) ради палитры не запрашивается вовсе.
  resetRequests();
  await evaluate("MR.wallpaper.dispose(); MR.wallpaper.init();");
  await sleep(800);

  const paletteProbe = await evaluate(`(() => {
    const bg = MR.store.findBackground(MR.store.state.ui.wallpaper);
    const img = document.querySelector('#bg-wallpaper img');
    const current = (img && typeof img.currentSrc === 'string') ? img.currentSrc : '';
    return MR.wallpaper.extractPalette({
      url: bg && bg.url,
      thumb: bg && bg.thumb,
      currentSrc: current,
    }).then(function (palette) {
      return {
        palette: palette,
        hasThumb: Boolean(bg && bg.thumb),
        current: current,
      };
    });
  })()`);
  check("у пресета есть thumb (960 px)", paletteProbe.hasThumb, JSON.stringify(paletteProbe));
  check("extractPalette вернул палитру", Boolean(paletteProbe.palette) &&
    /^#[0-9a-f]{6}$/i.test(paletteProbe.palette.accent || ""),
    JSON.stringify(paletteProbe.palette));
  check("превью 960 запрашивалось в окне проверки",
    requestsSince(/\/960px-/).length > 0,
    "нет запроса превью 960 px");
  check("3840 не запрашивался ради палитры",
    requestsSince(/\/3840px-/).length === 0, requestsSince(/\/3840px-/).join(", "));

  /* ------------------------------------------------------------------ */
  console.log("\nПроизводительный режим и выключенная визуализация");
  await evaluate("MR.store.setPerfMode(true)");
  await sleep(350);
  const perf = await evaluate(`(() => ({
    display: getComputedStyle(document.querySelector('#bg-wallpaper')).display,
    has: document.documentElement.classList.contains('has-wallpaper'),
    wallpaper: MR.store.state.ui.wallpaper,
  }))()`);
  check("perf: слой фона скрыт", perf.display === "none", perf.display);
  check("perf: выбор в state сохраняется", perf.has && Boolean(perf.wallpaper));

  await evaluate("MR.store.setPerfMode(false)");
  await sleep(350);
  const perfOff = await evaluate(
    "getComputedStyle(document.querySelector('#bg-wallpaper')).display"
  );
  check("выход из perf: слой снова виден", perfOff !== "none", perfOff);

  await evaluate("MR.store.setBgEnabled(false)");
  await sleep(350);
  const noViz = await evaluate(`(() => ({
    hidden: document.querySelector('#bg-visualizer').classList.contains('is-hidden'),
    opacity: getComputedStyle(document.querySelector('#bg-wallpaper')).opacity,
  }))()`);
  check("визуализация выключена, фон остаётся",
    noViz.hidden && noViz.opacity !== "0", JSON.stringify(noViz));
  await evaluate("MR.store.setBgEnabled(true)");
  await sleep(350);

  // Дальше работаем с галереей в настройках.
  await evaluate('MR.commands.run("settings:open")');
  await sleep(500);

  /* ------------------------------------------------------------------ */
  console.log("\nСвой фон по ссылке");
  const customUrl = "https://upload.wikimedia.org/wikipedia/commons/3/3f/JPEG_example_flower.jpg";
  await evaluate(`(() => {
    document.querySelector('#bg-url').value = ${JSON.stringify(customUrl)};
    document.querySelector('#bg-name').value = "Тестовый фон";
    MR.commands.run('background:add-url');
  })()`);
  await sleep(700);

  const custom = await evaluate(`(() => {
    const own = MR.store.listBackgrounds().filter(function (b) { return !b.builtin; });
    return {
      count: own.length,
      id: own[0] && own[0].id,
      name: own[0] && own[0].name,
      selected: MR.store.state.ui.wallpaper,
      tiles: document.querySelectorAll('#bg-gallery .bg-tile').length,
      remove: Boolean(document.querySelector('.bg-tile__remove')),
      share: Boolean(document.querySelector('.bg-tile__share')),
      hint: document.querySelector('#bg-hint').textContent,
      urlValue: document.querySelector('#bg-url').value,
    };
  })()`);

  check("свой фон добавлен", custom.count === 1, custom.count);
  check("имя сохранено", custom.name === "Тестовый фон", custom.name);
  check("свой фон сразу выбран", custom.selected === custom.id, custom.selected);
  check("плитка добавлена", custom.tiles === gallery.expected + 1, custom.tiles);
  check("кнопки удаления и ссылки", custom.remove && custom.share);
  check("поля очищены, подсказка пустая", custom.urlValue === "" && custom.hint === "",
    custom.urlValue + " / " + custom.hint);

  await evaluate(`(() => {
    document.querySelector('#bg-url').value = "ftp://example.com/bad.jpg";
    MR.commands.run('background:add-url');
  })()`);
  await sleep(250);
  const invalid = await evaluate(`(() => ({
    error: document.querySelector('#bg-hint').classList.contains('is-error'),
    text: document.querySelector('#bg-hint').textContent,
    count: MR.store.listBackgrounds().filter(function (b) { return !b.builtin; }).length,
  }))()`);
  check("плохой URL показывает ошибку", invalid.error && Boolean(invalid.text), invalid.text);
  check("плохой URL не добавился", invalid.count === 1, invalid.count);

  /* ------------------------------------------------------------------ */
  console.log("\nСсылка #share=");
  const shareLink = await evaluate(
    "MR.share.buildBackgroundLink(MR.store.listBackgrounds().filter(function (b) { return !b.builtin; })[0])"
  );
  check("ссылка на фон построена", String(shareLink).indexOf("#share=") !== -1, shareLink);

  await navigate(pageUrl + "#share=" + shareLink.split("#share=")[1]);
  const importShare = await evaluate(`(() => ({
    open: !document.querySelector('#modal-share').hidden,
    title: document.querySelector('#share-title').textContent,
    image: Boolean(document.querySelector('#share-preview img')),
    hint: document.querySelector('#share-hint').textContent,
  }))()`);
  check("модалка входящего фона открылась", importShare.open && importShare.title === "Вам передали фон",
    importShare.title);
  check("в предпросмотре есть картинка", importShare.image);
  check("подсказка про добавление", /коллекц/i.test(importShare.hint), importShare.hint);
  await screenshot("bg-share-import.png");

  await evaluate("document.querySelector('#share-add').click()");
  await sleep(600);
  const afterShare = await evaluate(`(() => ({
    count: MR.store.listBackgrounds().filter(function (b) { return !b.builtin; }).length,
    selected: MR.store.state.ui.wallpaper,
    has: document.documentElement.classList.contains('has-wallpaper'),
    hash: location.hash,
  }))()`);
  check("фон из ссылки не дублировался", afterShare.count === 1, afterShare.count);
  check("фон из ссылки включён", afterShare.has && Boolean(afterShare.selected));
  check("hash очищен после добавления", afterShare.hash === "", afterShare.hash);

  /* ------------------------------------------------------------------ */
  console.log("\nПрямая ссылка #bg=");
  const directUrl = "https://upload.wikimedia.org/wikipedia/commons/3/3f/JPEG_example_flower.jpg?v=direct";
  await navigate(pageUrl + "#bg=" + encodeURIComponent(directUrl) + "&bgname=" +
    encodeURIComponent("Из адресной строки"));
  const direct = await evaluate(`(() => ({
    open: !document.querySelector('#modal-share').hidden,
    title: document.querySelector('#share-title').textContent,
    name: document.querySelector('#share-subtitle').textContent,
  }))()`);
  check("прямая #bg= показывает импорт", direct.open && direct.title === "Вам передали фон",
    direct.title);
  check("имя из bgname", direct.name.indexOf("Из адресной строки") !== -1, direct.name);

  await evaluate("document.querySelector('#share-add').click()");
  await sleep(800);
  const directAdded = await evaluate(`(() => ({
    count: MR.store.listBackgrounds().filter(function (b) { return !b.builtin; }).length,
    wallpaper: MR.store.state.ui.wallpaper,
    has: document.documentElement.classList.contains('has-wallpaper'),
  }))()`);
  check("прямой фон добавлен", directAdded.count === 2, directAdded.count);

  /* ------------------------------------------------------------------ */
  console.log("\nСохранение после reload");
  await cdp.send("Page.reload");
  await sleep(3000);
  const afterReload = await evaluate(`(() => ({
    count: MR.store.listBackgrounds().filter(function (b) { return !b.builtin; }).length,
    wallpaper: MR.store.state.ui.wallpaper,
    has: document.documentElement.classList.contains('has-wallpaper'),
    src: (document.querySelector('#bg-wallpaper img') || {}).getAttribute
      ? document.querySelector('#bg-wallpaper img').getAttribute('src') : "",
  }))()`);
  check("свои фоны пережили reload", afterReload.count === 2, afterReload.count);
  check("выбранный фон пережил reload", Boolean(afterReload.wallpaper) && afterReload.has,
    afterReload.wallpaper);
  check("src слоя восстановлен", Boolean(afterReload.src), afterReload.src);

  /* ------------------------------------------------------------------ */
  console.log("\nМобильная ширина и удаление");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });
  await sleep(400);
  await evaluate('MR.commands.run("settings:open")');
  await sleep(500);
  const mobile = await evaluate(`(() => {
    const gallery = document.querySelector('#bg-gallery');
    const columns = getComputedStyle(gallery).gridTemplateColumns.split(' ').filter(Boolean);
    return {
      columns: columns.length,
      scrollX: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  })()`);
  check("на 390px галерея в 2 колонки", mobile.columns === 2, mobile.columns);
  check("нет горизонтального скролла", !mobile.scrollX);
  await scrollToWallpaperSection();
  await screenshot("bg-mobile.png");

  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
  });
  await sleep(300);

  const beforeRemove = await evaluate(
    "MR.store.listBackgrounds().filter(function (b) { return !b.builtin; }).length"
  );
  await evaluate("document.querySelector('#bg-gallery .bg-tile__remove').click()");
  await sleep(400);
  const confirmOpen = await evaluate("!document.querySelector('#modal-confirm').hidden");
  check("удаление спрашивает подтверждение", confirmOpen);
  await evaluate("document.querySelector('#confirm-ok').click()");
  await sleep(600);
  const afterRemove = await evaluate(`(() => ({
    count: MR.store.listBackgrounds().filter(function (b) { return !b.builtin; }).length,
    removeButtons: document.querySelectorAll('#bg-gallery .bg-tile__remove').length,
  }))()`);
  check("фон удалён", afterRemove.count === beforeRemove - 1, afterRemove.count);
  check("кнопок удаления стало меньше", afterRemove.removeButtons === beforeRemove - 1,
    afterRemove.removeButtons);

  /* ------------------------------------------------------------------ */
  console.log("\nВозврат к визуализации");
  await evaluate('MR.store.setWallpaper("")');
  await sleep(500);
  const cleared = await evaluate(`(() => ({
    has: document.documentElement.classList.contains('has-wallpaper'),
    accent: document.documentElement.style.getPropertyValue('--accent'),
    active: document.querySelector('#bg-wallpaper').classList.contains('is-active'),
  }))()`);
  check("без фона: класс снят", !cleared.has && !cleared.active, JSON.stringify(cleared));
  check("без фона: акценты вернулись к теме", cleared.accent === "", cleared.accent);

  /* ------------------------------------------------------------------ */
  check("нет console.error", consoleErrors.length === 0, consoleErrors.join(" | "));
  check("нет исключений", exceptions.length === 0, exceptions.join(" | "));

  const failed = checks.filter((item) => !item.ok);
  console.log("\n" + (checks.length - failed.length) + "/" + checks.length + " проверок");
  if (failed.length) {
    console.log(failed.map((item) => "  ✗ " + item.name + " — " + item.detail).join("\n"));
    process.exitCode = 1;
  }

  ws.close();
}

main().catch((error) => {
  console.error("Ошибка smoke-теста фонов:", error);
  process.exitCode = 1;
});
