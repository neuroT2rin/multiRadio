/**
 * tests/pip.test.js — мини-плеер поверх других окон (U4, Document PiP).
 * Запуск: node tests/pip.test.js
 *
 * Проверяется: скрытие пункта меню и no-op с info-тостом без API;
 * открытие создаёт окно и пульт; кнопки зовут те же публичные методы
 * (toggle/next/setVolume/toggleMute — без дублей в MR.audio);
 * события стора обновляют подписи/иконку/слайдер в PiP; закрытие окна
 * чистит слушатели; повторное открытие без дублей; dispose.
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
  const node = {
    tagName: String(tag).toUpperCase(),
    className: "",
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
