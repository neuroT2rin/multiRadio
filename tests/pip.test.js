/**
 * tests/pip.test.js — мини-плеер поверх других окон (U4, Document PiP).
 * Запуск: node tests/pip.test.js
 *
 * Проверяется: скрытие пункта меню и no-op с info-тостом без API;
 * открытие создаёт окно и пульт; кнопки зовут те же публичные методы
 * (toggle/next/setVolume/toggleMute — без дублей в MR.audio);
 * события стора обновляют подписи/иконку/слайдер в PiP; закрытие окна
 * чистит слушатели; повторное открытие без дублей; dispose.
 * №6: открытие PiP при открытой панели эквалайзера не трогает звук и
 * состояние playback (нет pause/stop/playStation/пересборки графа, нет
 * событий playback/volume/eq); пульт собирается в документе PiP-окна, а не
 * в главном; окно показывается пустым каркасом, пульт дорисовывается
 * следующим тактом — такт создания окна не содержит построения DOM.
 *
 * Стаб documentPictureInPicture.requestWindow отдаёт Promise с окном-заглушкой
 * (documentElement/body, addEventListener, close → pagehide/unload).
 */
"use strict";

const path = require("path");
const assert = require("assert");

/* --- Минимальное окружение браузера --- */
function createStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    clear: () => map.clear(),
    get size() { return map.size; },
  };
}

global.window = global;
global.localStorage = createStorage();
global.Audio = function () {};

function createNode(tag) {
  // №10: классы как в DOM — Set + синхронный className (колесо громкости
  // в pip.js переключает is-wheeling/is-visible через classList).
  const classSet = new Set();
  const node = {
    tagName: String(tag).toUpperCase(),
    dataset: {},
    attrs: {},
    children: [],
    listeners: {},
    hidden: false,
    value: "",
    title: "",
    focused: false,
    id: "",
    parentNode: null,
    style: {},
    get className() { return Array.from(classSet).join(" "); },
    set className(value) {
      classSet.clear();
      String(value).split(/\s+/).filter(Boolean).forEach((name) => classSet.add(name));
    },
    classList: {
      add(name) { classSet.add(String(name)); },
      remove(name) { classSet.delete(String(name)); },
      contains(name) { return classSet.has(String(name)); },
      toggle(name, force) {
        const key = String(name);
        const next = force === undefined ? !classSet.has(key) : Boolean(force);
        if (next) classSet.add(key);
        else classSet.delete(key);
        return next;
      },
    },
    setAttribute(name, value) { this.attrs[name] = String(value); },
    removeAttribute(name) { delete this.attrs[name]; },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name)
        ? this.attrs[name]
        : null;
    },
    addEventListener(type, handler) {
      (this.listeners[type] = this.listeners[type] || []).push(handler);
    },
    removeEventListener(type, handler) {
      const list = this.listeners[type] || [];
      const index = list.indexOf(handler);
      if (index !== -1) list.splice(index, 1);
    },
    dispatch(type, event) {
      (this.listeners[type] || []).slice().forEach((handler) => handler(event));
    },
    appendChild(child) {
      if (child) {
        child.parentNode = this;
        this.children.push(child);
      }
      return child;
    },
    focus() { this.focused = true; },
    close() { throw new Error("close вызван не на окне"); },
    getElementById(id) { return findNodeById(this, id); },
    createElement(tag) { return createNode(tag); },
  };

  let text = "";
  Object.defineProperty(node, "textContent", {
    get() { return text; },
    set(value) {
      text = value == null ? "" : String(value);
      if (!text) this.children.length = 0;
    },
  });

  return node;
}

function findNodeById(root, id) {
  if (root.id === id) return root;
  for (const child of root.children) {
    const found = findNodeById(child, id);
    if (found) return found;
  }
  return null;
}

/** Копия utils.el для дом-заглушек (те же соглашения: дети отдельными аргументами). */
function fakeEl(tag, props) {
  const node = createNode(tag);
  const options = props || {};

  if (options.class) node.className = options.class;
  if (options.id) node.id = options.id;
  if (options.text != null) node.textContent = String(options.text);
  if (options.title) node.title = String(options.title);
  if (options.type) node.type = options.type;
  if (options.value !== undefined) node.value = String(options.value);
  if (options.dataset) Object.assign(node.dataset, options.dataset);
  if (options.attrs) {
    Object.keys(options.attrs).forEach((name) => {
      if (options.attrs[name] === undefined || options.attrs[name] === null) return;
      node.setAttribute(name, options.attrs[name]);
    });
  }
  Object.keys(options).forEach((key) => {
    if (key.slice(0, 2) === "on" && typeof options[key] === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), options[key]);
    }
  });

  Array.prototype.slice.call(arguments, 2).forEach((child) => {
    if (child === undefined || child === null || child === false) return;
    if (typeof child === "string") {
      node.textContent += child;
    } else {
      node.appendChild(child);
    }
  });
  return node;
}

const nodes = {
  "#view-pip-toggle": createNode("button"),
};
nodes["#view-pip-toggle"].id = "view-pip-toggle";

const documentStub = createNode("document");
documentStub.documentElement = createNode("html");
global.document = documentStub;

const root = path.join(__dirname, "..");
[
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/core/storage.js",
  "js/core/state.js",
].forEach((file) => require(path.join(root, file)));

const MR = global.MR;
const store = MR.store;
store.init();

/* --- Заглушки окружения, с которым общается PiP --- */
const handlers = {};
const notices = [];
const audioCalls = [];
/** Состояние «звука» для проверки «открытие PiP не трогает эфир». */
const audioState = { paused: false, graphRebuilds: 0, graphReady: true, compat: false };

MR.commands = {
  register(name, handler) { handlers[name] = handler; },
  run(name, payload) {
    const handler = handlers[name];
    return handler ? handler(payload || {}) : false;
  },
  has(name) { return Object.prototype.hasOwnProperty.call(handlers, name); },
};

MR.toast = {
  info(message) { notices.push("info:" + message); },
  warning(message) { notices.push("warning:" + message); },
  error(message) { notices.push("error:" + message); },
};

MR.audio = {
  toggle() { audioCalls.push("toggle"); },
  next() { audioCalls.push("next"); },
  pause() { audioState.paused = true; audioCalls.push("pause"); },
  stop() { audioState.paused = true; audioCalls.push("stop"); },
  playStation(id) { audioCalls.push("playStation:" + id); },
  prev() { audioCalls.push("prev"); },
  fadeOut() { audioCalls.push("fadeOut"); },
  cancelFade() { audioCalls.push("cancelFade"); },
  /** Пересборка графа Web Audio (ensureGraph/teardownGraph) — под запретом. */
  ensureGraph() { audioState.graphRebuilds += 1; },
  get isGraphReady() { return audioState.graphReady; },
  get isCompat() { return audioState.compat; },
};

MR.dom = {
  $: (selector) => nodes[selector] || null,
  el: fakeEl,
};

/** Счётчик живых подписок стора по событию (для проверки «без дублей»). */
const liveListeners = { playback: 0, volume: 0, stations: 0 };
const originalOn = store.on.bind(store);
store.on = function (event, handler) {
  if (liveListeners[event] !== undefined) liveListeners[event] += 1;
  const off = originalOn(event, handler);
  return function () {
    if (liveListeners[event] !== undefined) liveListeners[event] -= 1;
    off();
  };
};

/** Создаёт стаб PiP-окна с documentElement/body. */
function createPipWindow() {
  const win = createNode("window");
  win.document = createNode("document");
  win.document.head = createNode("head");
  win.document.body = createNode("body");
  win.document.documentElement = createNode("html");
  win.document.getElementById = function (id) {
    return findNodeById(this.body, id) || findNodeById(this.head, id);
  };
  win.document.createElement = function (tag) { return createNode(tag); };
  win.focus = function () { win.focused = true; };
  win.close = function () {
    win.closed = true;
    win.dispatch("pagehide", { });
    win.dispatch("unload", { });
  };
  win.closed = false;
  return win;
}

let requestWindowCalls = [];
let pipWindowStub = null;
let requestWindowError = null;

function installPiPApi() {
  global.documentPictureInPicture = {
    requestWindow(options) {
      requestWindowCalls.push(options);
      if (requestWindowError) return Promise.reject(requestWindowError);
      return Promise.resolve(pipWindowStub);
    },
  };
}

function removePiPApi() {
  delete global.documentPictureInPicture;
}

require(path.join(root, "js/ui/pip.js"));
const pip = MR.pip;

const menuItem = nodes["#view-pip-toggle"];

let passed = 0;
const failures = [];

/** Тесты идут строго последовательно: PiP-состояние глобально в модуле. */
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function resetCalls() {
  audioCalls.length = 0;
  notices.length = 0;
  requestWindowCalls = [];
  requestWindowError = null;
}

function assertVolumeRender(doc, percent) {
  assert.strictEqual(doc.getElementById("pip-volume").value, String(percent));
  assert.strictEqual(
    doc.getElementById("pip-volume-value").textContent,
    percent + "%"
  );
}

/** Событие колеса мыши для заглушек узлов (№10). */
function wheelEvent(deltaY, extra) {
  const event = Object.assign(
    { deltaY: deltaY, deltaMode: 0, ctrlKey: false, defaultPrevented: false },
    extra || {}
  );
  event.preventDefault = function () { event.defaultPrevented = true; };
  return event;
}

/** Ждёт микрозадачи (resolves промисов requestWindow). */
function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

/* --- Тесты --- */

test("supported false без API, init прячет пункт меню", () => {
  removePiPApi();
  pip.init();
  assert.strictEqual(pip.supported, false);
  assert.strictEqual(menuItem.hidden, true);
  assert.strictEqual(MR.commands.has("ui:pip"), true);
});

test("toggle без API: no-op и info-тост «Плавающее окно не поддерживается»", async () => {
  removePiPApi();
  resetCalls();
  const result = await pip.toggle();
  assert.strictEqual(result, false);
  assert.strictEqual(requestWindowCalls.length, 0);
  assert.ok(
    notices.includes("info:Плавающее окно не поддерживается браузером."),
    "info-тост показан: " + JSON.stringify(notices)
  );
  assert.strictEqual(pip.isOpen(), false);
});

test("supported true с API, init показывает пункт и команду ui:pip", () => {
  pipWindowStub = createPipWindow();
  installPiPApi();
  pip.init();
  assert.strictEqual(pip.supported, true);
  assert.strictEqual(menuItem.hidden, false);
  assert.strictEqual(MR.commands.has("ui:pip"), true);
  assert.strictEqual(menuItem.attrs["aria-checked"], "false");
});

test("toggle открывает окно 320×160 и собирает пульт (станция/жанр/кнопки/слайдер)", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();

  store.resetAll();
  store.setVolume(0.5);

  const result = await pip.toggle();
  await tick();

  assert.strictEqual(result, true);
  assert.strictEqual(requestWindowCalls.length, 1);
  assert.deepStrictEqual(requestWindowCalls[0], { width: 320, height: 160 });
  assert.strictEqual(pip.isOpen(), true);

  const doc = pipWindowStub.document;
  ["pip-station", "pip-genre", "pip-emoji", "pip-status",
    "pip-play", "pip-play-icon", "pip-next", "pip-mute", "pip-mute-icon",
    "pip-volume", "pip-volume-value"].forEach((id) => {
    assert.ok(doc.getElementById(id), "элемент #" + id + " есть");
  });

  // Пустой плеер: приглашение вместо станции.
  assert.strictEqual(doc.getElementById("pip-station").textContent, "Выберите станцию");

  // Начальное состояние подставлено из стора.
  assertVolumeRender(doc, 50);
  assert.strictEqual(doc.getElementById("pip-play-icon").textContent, "▶");
  assert.strictEqual(menuItem.attrs["aria-checked"], "true");

  // Подписки стора повешены: по одной на событие.
  assert.strictEqual(liveListeners.playback, 1);
  assert.strictEqual(liveListeners.volume, 1);
  assert.strictEqual(liveListeners.stations, 1);

  pip.close();
  await tick();
});

test("кнопки PiP зовут те же публичные методы (toggle/next/toggleMute/setVolume)", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();

  store.resetAll();
  store.setVolume(0.3);
  store.toggleMute();
  store.toggleMute();

  await pip.open();
  await tick();

  const doc = pipWindowStub.document;

  doc.getElementById("pip-play").listeners.click[0]();
  assert.deepStrictEqual(audioCalls, ["toggle"]);

  doc.getElementById("pip-next").listeners.click[0]();
  assert.deepStrictEqual(audioCalls, ["toggle", "next"]);

  doc.getElementById("pip-mute").listeners.click[0]();
  assert.strictEqual(store.state.muted, true);

  const slider = doc.getElementById("pip-volume");
  slider.value = "20";
  slider.listeners.input[0]({ target: slider });
  assert.strictEqual(store.state.volume, 0.2);

  // Двусторонность: смена громкости в store отражается в PiP-слайдере.
  store.setVolume(0.6);
  await tick();
  assertVolumeRender(doc, 60);

  pip.close();
  await tick();
});

test("№10: колесо над блоком громкости меняет store.setVolume (±5%)", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();

  store.resetAll();
  store.setVolume(0.5);

  await pip.open();
  await tick();

  const doc = pipWindowStub.document;
  const volumeBox = doc.getElementById("pip-volume").parentNode;
  assert.ok(volumeBox, "блок громкости .pip-volume построен");
  assert.strictEqual(
    doc.getElementById("pip-volume-hint"), null,
    "подсказка создаётся только при прокрутке (как в «Карточках»)"
  );

  // Троттлинг шага и накопитель живут по Date.now — управляем часами.
  const realNow = Date.now;
  let now = 1000000;
  Date.now = function () { return now; };
  try {
    // Вверх (deltaY < 0) — громче на 5%, прокрутка перехвачена.
    const up = wheelEvent(-120);
    volumeBox.dispatch("wheel", up);
    assert.strictEqual(up.defaultPrevented, true, "preventDefault не вызван");
    assert.strictEqual(store.state.volume, 0.55);
    assertVolumeRender(doc, 55);

    // Подсказка создана в PiP-документе и показывает громкость.
    const hint = doc.getElementById("pip-volume-hint");
    assert.ok(hint, "подсказка #pip-volume-hint не создана");
    assert.strictEqual(hint.textContent, "55%");
    assert.ok(hint.classList.contains("is-visible"), "подсказка не показана");
    assert.ok(volumeBox.classList.contains("is-wheeling"), "нет is-wheeling");

    // Троттлинг: мгновенный мелкий тик шаг не даёт, дельта копится.
    volumeBox.dispatch("wheel", wheelEvent(30));
    assert.strictEqual(store.state.volume, 0.55);

    now += 100;
    volumeBox.dispatch("wheel", wheelEvent(90)); // 30 + 90 = 120 → один шаг
    assert.strictEqual(store.state.volume, 0.5);

    // Вниз (deltaY > 0) — тише на 5%.
    now += 100;
    volumeBox.dispatch("wheel", wheelEvent(120));
    assert.strictEqual(store.state.volume, 0.45);

    // Ctrl+колесо (зум браузера) не перехватывается.
    now += 100;
    const zoom = wheelEvent(120, { ctrlKey: true });
    volumeBox.dispatch("wheel", zoom);
    assert.strictEqual(zoom.defaultPrevented, false, "Ctrl+колесо перехвачено");
    assert.strictEqual(store.state.volume, 0.45);

    // Горизонтальная прокрутка (deltaY === 0) игнорируется.
    now += 100;
    const flat = wheelEvent(0);
    volumeBox.dispatch("wheel", flat);
    assert.strictEqual(flat.defaultPrevented, false, "deltaY=0 перехвачен");
    assert.strictEqual(store.state.volume, 0.45);

    // Mute: прокрутка вверх при выключенном звуке включает его — тихо,
    // без тоста в главном окне (обратная связь в самом PiP).
    store.toggleMute();
    assert.strictEqual(store.state.muted, true);
    store.setVolume(0.5);
    now += 100;
    volumeBox.dispatch("wheel", wheelEvent(-120));
    assert.strictEqual(store.state.muted, false, "mute не снят колесом");
    assert.strictEqual(store.state.volume, 0.55);
    assert.strictEqual(notices.length, 0,
      "тост из PiP не показывается: " + JSON.stringify(notices));
  } finally {
    Date.now = realNow;
  }

  // Закрытие окна чистит подсказку и слушателя колеса.
  pip.close();
  await tick();
  assert.strictEqual(pip.isOpen(), false);
  assert.strictEqual(
    doc.getElementById("pip-volume-hint"), null,
    "тело PiP-окна не очищено при закрытии"
  );
});

test("события стора обновляют PiP-подписи: playback, volume, stations", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();

  store.resetAll();
  store.setVolume(0.5);

  await pip.open();
  await tick();

  const doc = pipWindowStub.document;

  // playback: включаем станцию — подпись, статус и иконка меняются.
  store.setPlayback({ stationId: "fip", status: "playing", isPlaying: true });
  await tick();
  assert.strictEqual(doc.getElementById("pip-station").textContent, "FIP");
  assert.strictEqual(doc.getElementById("pip-play-icon").textContent, "⏸");
  assert.ok(/Играет/.test(doc.getElementById("pip-status").textContent));
  assert.strictEqual(doc.getElementById("pip-genre").textContent, "Jazz / World");

  // volume: громкость уходит в слайдер.
  store.setVolume(0.7);
  await tick();
  assertVolumeRender(doc, 70);

  // stations: правка станции обновляет подписи.
  const fip = store.findStation("fip");
  store.updateStation(fip.id, {
    name: "FIP Radio",
    genre: "Jazz Mix",
    sources: fip.sources,
  });
  await tick();
  assert.strictEqual(doc.getElementById("pip-station").textContent, "FIP Radio");
  assert.strictEqual(doc.getElementById("pip-genre").textContent, "Jazz Mix");

  // Смена станции в плеере тоже видна.
  store.setPlayback({ stationId: "groove-salad", status: "paused", isPlaying: false });
  await tick();
  assert.strictEqual(doc.getElementById("pip-station").textContent, "Groove Salad");
  assert.strictEqual(doc.getElementById("pip-play-icon").textContent, "▶");

  pip.close();
  await tick();
});

test("закрытие окна пользователем чистит слушатели, isOpen() false", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();

  store.resetAll();
  await pip.open();
  await tick();
  assert.strictEqual(pip.isOpen(), true);

  // Пользователь закрыл окно (стаб close() шлёт pagehide + unload).
  pipWindowStub.close();
  await tick();

  assert.strictEqual(pip.isOpen(), false);
  assert.strictEqual(menuItem.attrs["aria-checked"], "false");

  // Подписки сняты — события стора больше не трогают закрытое окно.
  assert.strictEqual(liveListeners.playback, 0);
  assert.strictEqual(liveListeners.volume, 0);
  assert.strictEqual(liveListeners.stations, 0);

  store.setPlayback({ stationId: "fip", status: "playing", isPlaying: true });
  store.setVolume(0.9);
  await tick();
  assert.strictEqual(pip.isOpen(), false);
});

test("повторное открытие пересоздаёт окно без двойных обработчиков", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();

  store.resetAll();
  await pip.open();
  await tick();
  pip.close();
  await tick();

  assert.strictEqual(pip.isOpen(), false);

  // Второе окно — новый документ и новый набор кнопок.
  const secondWindow = createPipWindow();
  pipWindowStub = secondWindow;
  await pip.open();
  await tick();

  assert.strictEqual(pip.isOpen(), true);
  assert.strictEqual(requestWindowCalls.length, 2, "requestWindow вызван второй раз");

  // По-прежнему одна подписка на каждое событие.
  assert.strictEqual(liveListeners.playback, 1);
  assert.strictEqual(liveListeners.volume, 1);
  assert.strictEqual(liveListeners.stations, 1);

  // Кнопки свежего окна реагируют ровно один раз.
  audioCalls.length = 0;
  secondWindow.document.getElementById("pip-play").listeners.click[0]();
  assert.deepStrictEqual(audioCalls, ["toggle"]);

  // toggle по открытому окну не плодит третье окно, а закрывает его.
  const result = await pip.toggle();
  await tick();
  assert.strictEqual(result, true);
  assert.strictEqual(pip.isOpen(), false);
  assert.strictEqual(secondWindow.closed, true);
  assert.strictEqual(requestWindowCalls.length, 2);

  pip.close();
  await tick();
});

test("dispose закрывает PiP-окно и чистит всё", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();

  store.resetAll();
  await pip.open();
  await tick();
  assert.strictEqual(pip.isOpen(), true);
  assert.strictEqual(liveListeners.playback, 1);

  pip.dispose();
  await tick();

  assert.strictEqual(pip.isOpen(), false);
  assert.strictEqual(pipWindowStub.closed, true, "окно закрыто");
  assert.strictEqual(menuItem.attrs["aria-checked"], "false");
  assert.strictEqual(liveListeners.playback, 0);
  assert.strictEqual(liveListeners.volume, 0);
  assert.strictEqual(liveListeners.stations, 0);

  // После dispose init снова работает (повторный boot).
  pip.init();
  assert.strictEqual(menuItem.hidden, false);
});

test("ошибка requestWindow (NotAllowedError): warning-тост, состояние цело", async () => {
  resetCalls();
  installPiPApi();
  requestWindowError = Object.assign(new Error("Пользователь не дал разрешение"), {
    name: "NotAllowedError",
  });

  const result = await pip.toggle();
  await tick();

  assert.strictEqual(result, false);
  assert.strictEqual(pip.isOpen(), false);
  assert.ok(
    notices.some((n) => /^warning:Не удалось открыть плавающее окно/.test(n)),
    "warning-тост показан: " + JSON.stringify(notices)
  );

  // После ошибки окно можно открыть снова.
  requestWindowError = null;
  pipWindowStub = createPipWindow();
  const ok = await pip.toggle();
  await tick();
  assert.strictEqual(ok, true);
  assert.strictEqual(pip.isOpen(), true);

  pip.close();
  await tick();
});

test("тема главного окна фиксируется при открытии: light → светлая, иначе тёмная", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();

  store.resetAll();

  documentStub.documentElement.setAttribute("data-theme", "light");
  await pip.open();
  await tick();
  assert.strictEqual(
    pipWindowStub.document.documentElement.attrs["data-pip-theme"],
    "light"
  );
  pip.close();
  await tick();

  // Тёмная — по умолчанию (data-theme отсутствует).
  documentStub.documentElement.removeAttribute("data-theme");
  pipWindowStub = createPipWindow();
  await pip.open();
  await tick();
  assert.strictEqual(
    pipWindowStub.document.documentElement.attrs["data-pip-theme"],
    "dark"
  );

  // Стили и у тёмной, и у светлой темы — в строке <style> внутри PiP-документа.
  const styleNode = pipWindowStub.document.head.children[0];
  assert.ok(styleNode, "style в head PiP-документа");
  assert.ok(
    /--pip-bg/.test(styleNode.textContent),
    "стили пульта инлайном в <style>"
  );
  assert.ok(/data-pip-theme='light'/.test(styleNode.textContent), "есть светлая пара");

  pip.close();
  await tick();
});

test("команда ui:pip из шины вызывает toggle", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();

  store.resetAll();

  assert.notStrictEqual(MR.commands.run("ui:pip"), false);
  await tick();
  assert.strictEqual(pip.isOpen(), true);

  // Повторная команда — закрытие (toggle).
  assert.strictEqual(MR.commands.run("ui:pip"), true);
  await tick();
  assert.strictEqual(pip.isOpen(), false);

  removePiPApi();
});

/* --------------------------------------------------------------------------
   №6: открытие мини-плеера не должно трогать звук — ни при открытой панели
   эквалайзера в «Пульте», ни в любом другом состоянии.
   -------------------------------------------------------------------------- */

/** Прокручивает микрозадачи: цепочка requestWindow → построение → render. */
async function flushMicrotasks(times) {
  const limit = times || 8;
  for (let i = 0; i < limit; i += 1) await Promise.resolve();
}

test("№6: открытие PiP при открытой панели эквалайзера не трогает звук и playback", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();

  store.resetAll();
  store.setVolume(0.4);
  store.setEqGains([3, -2, 1, 0, 4, -1, 2, 0, -3, 1]);
  store.setPlayback({
    status: "playing",
    stationId: "fip",
    isPlaying: true,
    url: "https://example.com/eq-open.mp3",
  });

  // Панель эквалайзера «Пульта» физически перенесена в #pult-panel-body.
  const pultBody = createNode("div");
  pultBody.id = "pult-panel-body";
  const eqPanel = createNode("div");
  eqPanel.id = "panel-equalizer";
  eqPanel.className = "pult-embedded-panel";
  pultBody.appendChild(eqPanel);

  audioState.paused = false;
  audioState.graphRebuilds = 0;
  audioState.graphReady = true;
  audioState.compat = false;

  const beforePlayback = JSON.parse(JSON.stringify(store.state.playback));
  const beforeEq = store.state.eqGains.slice();
  const emitted = [];
  const originalEmit = store.emit;
  store.emit = function (event) {
    emitted.push(String(event));
    return originalEmit.apply(this, arguments);
  };

  let opened;
  try {
    opened = await pip.open();
    await tick();
  } finally {
    store.emit = originalEmit;
  }

  assert.strictEqual(opened, true, "окно не открылось");
  assert.deepStrictEqual(audioCalls, [],
    "открытие PiP звало публичные методы звука: " + audioCalls.join(", "));
  assert.strictEqual(audioState.paused, false, "эфир поставлен на паузу при открытии PiP");
  assert.strictEqual(audioState.graphRebuilds, 0,
    "граф Web Audio пересобран при открытии PiP");
  assert.strictEqual(audioState.graphReady, true, "граф Web Audio пропал");
  assert.deepStrictEqual(emitted, [],
    "открытие PiP эмитило события стора: " + emitted.join(", "));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(store.state.playback)), beforePlayback,
    "состояние playback изменилось");
  assert.deepStrictEqual(store.state.eqGains, beforeEq, "эквалайзер изменился");
  assert.strictEqual(pip.isOpen(), true);
  assert.ok(eqPanel.parentNode === pultBody, "панель эквалайзера вынута из модалки");

  pip.close();
  await tick();
});

test("№6: пульт собирается в документе PiP-окна, главный документ не трогается", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();
  store.resetAll();

  let mainElCalls = 0;
  let mainCreates = 0;
  let pipCreates = 0;

  const originalEl = MR.dom.el;
  const originalMainCreate = documentStub.createElement;
  const originalPipCreate = pipWindowStub.document.createElement;
  MR.dom.el = function () {
    mainElCalls += 1;
    return originalEl.apply(null, arguments);
  };
  documentStub.createElement = function (tag) {
    mainCreates += 1;
    return originalMainCreate.call(documentStub, tag);
  };
  pipWindowStub.document.createElement = function (tag) {
    pipCreates += 1;
    return originalPipCreate.call(pipWindowStub.document, tag);
  };

  try {
    assert.strictEqual(await pip.open(), true);
    await tick();

    // №10: подсказка колеса — тоже узел PiP-документа, а не главного.
    const volume = pipWindowStub.document.body.children[0].children[1].children[2];
    assert.ok(volume && /(^|\s)pip-volume(\s|$)/.test(volume.className),
      "блок громкости PiP не найден");
    volume.dispatch("wheel", wheelEvent(-120));
    assert.ok(pipWindowStub.document.getElementById("pip-volume-hint"),
      "подсказка колеса не построена в PiP-документе");
  } finally {
    MR.dom.el = originalEl;
    documentStub.createElement = originalMainCreate;
    pipWindowStub.document.createElement = originalPipCreate;
  }

  assert.strictEqual(mainElCalls, 0,
    "пульт собран через MR.dom.el (узлы главного документа): " + mainElCalls);
  assert.strictEqual(mainCreates, 0,
    "в главном документе создавались узлы: " + mainCreates);
  // Пульт — 17 узлов (style + эмодзи/подписи/кнопки/слайдер/обёртки).
  assert.ok(pipCreates >= 15,
    "в документе PiP-окна создано слишком мало узлов: " + pipCreates);

  pip.close();
  await tick();
});

test("№6: окно показывается пустым каркасом, пульт дорисовывается следующим тактом", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();
  store.resetAll();

  const realSetTimeout = global.setTimeout;
  const scheduled = [];
  global.setTimeout = function (fn, ms) {
    scheduled.push({ fn, ms });
    return scheduled.length;
  };

  try {
    const promise = pip.open();
    await flushMicrotasks(10);

    const doc = pipWindowStub.document;
    // Окно уже показано: тема и фон есть, пульта ещё нет.
    assert.strictEqual(doc.documentElement.getAttribute("data-pip-theme"), "dark",
      "каркас окна без темы");
    assert.strictEqual(doc.body.style.background, "#0f1114",
      "каркас окна без фона (окно мигнёт белым)");
    assert.strictEqual(doc.getElementById("pip-play"), null,
      "пульт построен в такте создания окна");
    assert.strictEqual(scheduled.length, 1, "постройка пульта не отложена на такт");

    scheduled[0].fn();
    assert.strictEqual(await promise, true);
    assert.ok(doc.getElementById("pip-play"), "пульт не построен следующим тактом");
    assert.ok(doc.getElementById("pip-station"), "подписи не отрисованы");
  } finally {
    global.setTimeout = realSetTimeout;
    pip.close();
    await tick();
  }
});

test("№6: закрытие окна до отложенной сборки — пульт не строится, promise → false", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();
  store.resetAll();

  const realSetTimeout = global.setTimeout;
  const scheduled = [];
  global.setTimeout = function (fn, ms) {
    scheduled.push({ fn, ms });
    return scheduled.length;
  };

  try {
    const promise = pip.open();
    await flushMicrotasks(10);
    assert.strictEqual(scheduled.length, 1, "постройка пульта не отложена на такт");

    // Пользователь закрыл окно, пока такт сборки ещё не наступил.
    pip.close();
    scheduled[0].fn();

    assert.strictEqual(await promise, false,
      "устаревшая отложенная сборка должна резолвить false");
    assert.strictEqual(pipWindowStub.document.getElementById("pip-play"), null,
      "устаревшая сборка построила пульт в уже закрытом окне");
    assert.strictEqual(pip.isOpen(), false, "закрытое окно снова считается открытым");
    assert.strictEqual(liveListeners.playback, 0, "подписка на playback осталась");
    assert.strictEqual(liveListeners.volume, 0, "подписка на volume осталась");
    assert.strictEqual(liveListeners.stations, 0, "подписка на stations осталась");
  } finally {
    global.setTimeout = realSetTimeout;
    pip.close();
    await tick();
  }
});

test("№6: ошибка сборки пульта закрывает окно и резолвит false (promise не виснет)", async () => {
  resetCalls();
  pipWindowStub = createPipWindow();
  installPiPApi();
  store.resetAll();

  const originalAppend = pipWindowStub.document.head.appendChild;
  pipWindowStub.document.head.appendChild = function () {
    throw new Error("boom");
  };

  try {
    assert.strictEqual(await pip.open(), false,
      "ошибка сборки должна резолвить open() в false");
    await tick();
    assert.strictEqual(pip.isOpen(), false, "пустое окно осталось открытым");
    assert.strictEqual(pipWindowStub.closed, true, "окно не закрыто после ошибки сборки");
    assert.ok(
      notices.some((n) => /^warning:Не удалось построить пульт/.test(n)),
      "warning-тост об ошибке сборки не показан: " + JSON.stringify(notices)
    );
    assert.strictEqual(liveListeners.playback, 0, "подписка на playback осталась");
    assert.strictEqual(liveListeners.volume, 0, "подписка на volume осталась");
    assert.strictEqual(liveListeners.stations, 0, "подписка на stations осталась");
  } finally {
    pipWindowStub.document.head.appendChild = originalAppend;
    pip.close();
    await tick();
  }
});

(async function run() {
  console.log("\nPiP (U4)");
  for (const item of tests) {
    try {
      await item.fn();
      passed += 1;
      console.log("  ✓ " + item.name);
    } catch (error) {
      failures.push({ name: item.name, error });
      console.log("  ✗ " + item.name + " — " + error.message);
    } finally {
      // Между тестами PiP-окно закрыто, чтобы падение одного теста
      // не каскадом валило остальные.
      try { pip.dispose(); } catch (error) { /* noop */ }
      try { pip.init(); } catch (error) { /* noop */ }
      resetCalls();
    }
  }

  removePiPApi();
  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
})();
