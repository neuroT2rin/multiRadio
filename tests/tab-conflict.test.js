/**
 * tests/tab-conflict.test.js — защита от конфликтов двух вкладок (T2).
 * Запуск: node tests/tab-conflict.test.js
 *
 * Две логические «вкладки» — два независимых контекста state.js (vm) поверх
 * общего localStorage-хранилища-заглушки, как две вкладки одного origin.
 *
 * Проверяется:
 *  • схема ревизий: rev пишется в снимок, растёт с каждой записью, у вкладок
 *    разные случайные старты, событие storage обновляет knownRev;
 *  • B меняла только громкость, A добавила станцию: при debounce-записи B
 *    принимает чужие данные + свои настройки (одна объединяющая запись),
 *    станция A не исчезает;
 *  • обе вкладки меняли станции: B не перезаписывает молча — поднимается
 *    конфликт с выбором (notice-заглушка проверяет флаг);
 *  • разрешение (перечитать / оставить свою / экспорт) — ровно одна запись,
 *    циклов сохранений нет;
 *  • «чужая вкладка писала только настройки» — своя запись проходит тихо;
 *  • закрытие уведомления без выбора подавляет спам до новой ревизии.
 */
"use strict";

const path = require("path");
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

const root = path.join(__dirname, "..");
const STORAGE_KEY = "multiradio:state:v2";

/* --- Общее хранилище-заглушка: общий localStorage для обеих «вкладок» --- */
const sharedStore = new Map();
function createSharedLocalStorage() {
  return {
    getItem: (key) => (sharedStore.has(key) ? sharedStore.get(key) : null),
    setItem: (key, value) => { sharedStore.set(key, String(value)); },
    removeItem: (key) => { sharedStore.delete(key); },
    clear: () => sharedStore.clear(),
    get size() { return sharedStore.size; },
  };
}

/**
 * Одна логическая «вкладка»: собственный vm-контекст со своими копиями
 * core/config (state.js — IIFE, второй require в том же контексте дал бы
 * кеш первого). Слушатели `storage` складываются в массив — тест решает,
 * какая вкладка их получает (браузер рассылает событие всем, кроме
 * писавшей вкладки).
 */
function createTab() {
  const storageHandlers = [];
  const sandbox = {
    console: { warn: () => {}, error: () => {}, info: () => {} },
    Math, Date, JSON, Set, Map, Array, Object, Number, String, Boolean,
    RegExp, Error, Promise, Symbol,
    setTimeout, clearTimeout, setInterval, clearInterval,
    URL: URL,
    localStorage: createSharedLocalStorage(),
    addEventListener: (type, handler) => {
      if (type === "storage") storageHandlers.push(handler);
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.global = sandbox;
  vm.createContext(sandbox);

  [
    "js/core/utils.js",
    "js/config/app.js",
    "js/config/stations.js",
    "js/config/equalizer.js",
    "js/core/storage.js",
    "js/core/state.js",
  ].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), sandbox, {
      filename: file,
    });
  });

  return { sandbox, MR: sandbox.MR, storageHandlers };
}

/** Событие storage (браузер доставляет всем, кроме писавшей вкладки). */
function deliverStorageEvent(targetTab) {
  const raw = sharedStore.get(STORAGE_KEY);
  targetTab.storageHandlers.forEach((handler) => {
    handler({ key: STORAGE_KEY, newValue: raw, oldValue: null });
  });
}

/** Прямой разбор снимка на диске, как его видела бы чужая вкладка. */
function diskSnapshot() {
  const raw = sharedStore.get(STORAGE_KEY);
  return raw ? JSON.parse(raw) : null;
}

/** Ждём debounce 300 мс отложенной записи save(). */
function flushSave() {
  return new Promise((resolve) => setTimeout(resolve, 350));
}

let passed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name, error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

function addStationInput(name, url) {
  return {
    name: name,
    genre: "Test",
    emoji: "🎵",
    sources: [{ url: url, bitrate: 128 }],
  };
}

async function main() {
  console.log("\nTab-conflict (T2)");

  /* -------------------------------------------------------------- */
  /* 1. Схема ревизий                                                */
  /* -------------------------------------------------------------- */

  await test("rev пишется в снимок, растёт с записью, старты вкладок различны", async () => {
    sharedStore.clear();
    const tabA = createTab();
    tabA.MR.store.init();

    const first = diskSnapshot();
    assert.strictEqual(first, null, "init() не пишет: записи ещё нет");

    tabA.MR.store.saveNow();
    const written = diskSnapshot();
    assert.ok(
      Number.isInteger(written.rev) && written.rev > 0,
      "rev — положительное целое (random seed)"
    );

    tabA.MR.store.setVolume(0.5);
    tabA.MR.store.saveNow();
    const second = diskSnapshot();
    assert.strictEqual(second.rev, written.rev + 1, "rev растёт на 1 с каждой записью");

    // Вторая вкладка поверх того же хранилища продолжает счётчик.
    const tabB = createTab();
    tabB.MR.store.init();
    tabB.MR.store.setVolume(0.7);
    tabB.MR.store.saveNow();
    assert.strictEqual(diskSnapshot().rev, second.rev + 1, "чужая запись тоже инкрементирует");

    // Две «чистые» вкладки инициализируются над пустым хранилищем: их
    // случайные старты независимы, первые записи получают разные rev
    // (вероятность совпадения стартов — 2^-31).
    sharedStore.clear();
    const t1 = createTab();
    t1.MR.store.init();
    const t2 = createTab();
    t2.MR.store.init();
    t1.MR.store.saveNow();
    const rev1 = diskSnapshot().rev;
    t2.MR.store.saveNow();
    const rev2 = diskSnapshot().rev;
    assert.notStrictEqual(rev1, rev2, "случайные старты дают разные ревизии");
  });

  /* -------------------------------------------------------------- */
  /* 2. B (громкость) против A (новая станция): тихое объединение    */
  /* -------------------------------------------------------------- */

  await test("B (громкость) против A (новая станция): объединение, станция A выживает", async () => {
    sharedStore.clear();
    const tabA = createTab();
    tabA.MR.store.init();
    tabA.MR.store.saveNow();

    // B открывается поверх записей A.
    const tabB = createTab();
    tabB.MR.store.init();

    // A добавляет станцию и пишет (B скрыта — событие storage недоставлено).
    const added = tabA.MR.store.addStation(addStationInput(
      "Тест-вкладка-A", "https://example.com/tab-a.mp3"
    ));
    assert.strictEqual(added.ok, true, JSON.stringify(added.errors));
    tabA.MR.store.saveNow();
    const stationId = added.station.id;
    const diskAfterA = diskSnapshot();
    assert.ok(diskAfterA.stations.some((s) => s.id === stationId), "станция A на диске");

    // B меняет громкость (настройку, не данные) и готовит debounce-запись.
    tabB.MR.store.setVolume(0.33);
    tabB.MR.store.save();

    // B возвращается на экран: событие storage доставлено — сверка при
    // записи знает о чужой ревизии и принимает чужие данные.
    deliverStorageEvent(tabB);
    await flushSave();

    const disk = diskSnapshot();
    assert.ok(disk.stations.some((s) => s.id === stationId), "станция A не исчезла");
    assert.strictEqual(disk.volume, 0.33, "громкость B применена");
    assert.strictEqual(disk.rev, diskAfterA.rev + 1, "объединяющая запись: rev вырос на 1");
    assert.ok(tabB.MR.store.findStation(stationId), "B видит станцию A в state");
    assert.strictEqual(tabB.MR.store.getTabConflict(), null, "конфликта данных не поднято");
  });

  /* -------------------------------------------------------------- */
  /* 3. Обе вкладки меняли станции → конфликт и выбор пользователя    */
  /* -------------------------------------------------------------- */

  await test("обе меняли станции: B не пишет молча, конфликт поднимается", async () => {
    sharedStore.clear();
    const tabA = createTab();
    tabA.MR.store.init();
    tabA.MR.store.saveNow();

    const tabB = createTab();
    tabB.MR.store.init();

    // A добавляет станцию и пишет (B в фоне, событие недоставлено).
    const addedA = tabA.MR.store.addStation(addStationInput(
      "Станция-из-A", "https://example.com/a-only.mp3"
    ));
    tabA.MR.store.saveNow();
    const diskAfterA = diskSnapshot();

    // B тоже добавляет свою станцию (локально менялись данные).
    const addedB = tabB.MR.store.addStation(addStationInput(
      "Станция-из-B", "https://example.com/b-only.mp3"
    ));
    assert.strictEqual(addedB.ok, true, JSON.stringify(addedB.errors));

    // B узнаёт о записи A и пытается записать своё.
    deliverStorageEvent(tabB);
    tabB.MR.store.save();

    const notices = [];
    const off = tabB.MR.store.on("notice", (notice) => notices.push(notice));
    await flushSave();
    off();

    // Диск не перезаписан молча: там всё ещё данные A.
    const disk = diskSnapshot();
    assert.strictEqual(disk.rev, diskAfterA.rev, "B не писала поверх без согласия");
    assert.ok(disk.stations.some((s) => s.id === addedA.station.id), "данные A не тронуты");
    assert.ok(!disk.stations.some((s) => s.id === addedB.station.id), "данные B молча не записаны");

    // Конфликт поднят: уведомление с выбором.
    assert.notStrictEqual(tabB.MR.store.getTabConflict(), null, "конфликт отложен");
    const conflictNotice = notices.find((n) => n.tabConflict);
    assert.ok(conflictNotice, "notice с tabConflict опубликован");
    assert.strictEqual(conflictNotice.level, "warning");
    assert.ok(/вкладке/i.test(conflictNotice.message), "сообщение называет вкладку");
  });

  /* -------------------------------------------------------------- */
  /* 4. Разрешение конфликта — одна запись, без циклов                */
  /* -------------------------------------------------------------- */

  await test("выбор «перечитать»: одна запись, данные диска применены", async () => {
    sharedStore.clear();
    const tabA = createTab();
    tabA.MR.store.init();
    const stationA = tabA.MR.store.state.stations[0].id;
    tabA.MR.store.saveNow();

    const tabB = createTab();
    tabB.MR.store.init();

    // A удаляет станцию и пишет; B добавляет свою.
    tabA.MR.store.removeStation(stationA);
    tabA.MR.store.saveNow();
    const diskAfterA = diskSnapshot();
    assert.ok(!diskAfterA.stations.some((s) => s.id === stationA), "A удалила станцию на диске");

    tabB.MR.store.addStation(addStationInput(
      "Свои-данные-B", "https://example.com/b-own.mp3"
    ));
    deliverStorageEvent(tabB);
    tabB.MR.store.save();
    await flushSave();

    assert.notStrictEqual(tabB.MR.store.getTabConflict(), null, "конфликт поднят");

    const before = diskSnapshot();
    const result = tabB.MR.store.resolveTabConflictChoice("reload");
    const after = diskSnapshot();

    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.choice, "reload");
    assert.strictEqual(after.rev, before.rev + 1, "ровно одна запись (rev +1)");
    assert.ok(!after.stations.some((s) => s.id === stationA), "данные диска (без удалённой A) применены");
    assert.strictEqual(tabB.MR.store.getTabConflict(), null, "конфликт снят");

    // Повторные обычные записи работают как раньше.
    tabB.MR.store.setVolume(0.9);
    tabB.MR.store.save();
    await flushSave();
    const final = diskSnapshot();
    assert.strictEqual(final.rev, after.rev + 1, "обычная запись после разрешения");
    assert.strictEqual(final.volume, 0.9);
  });

  await test("выбор «оставить свою»: одна запись, своя коллекция записана", async () => {
    sharedStore.clear();
    const tabA = createTab();
    tabA.MR.store.init();
    tabA.MR.store.saveNow();

    const tabB = createTab();
    tabB.MR.store.init();

    const addedA = tabA.MR.store.addStation(addStationInput(
      "Только-в-A", "https://example.com/a2.mp3"
    ));
    tabA.MR.store.saveNow();

    const addedB = tabB.MR.store.addStation(addStationInput(
      "Только-в-B", "https://example.com/b2.mp3"
    ));
    deliverStorageEvent(tabB);
    tabB.MR.store.save();
    await flushSave();

    assert.notStrictEqual(tabB.MR.store.getTabConflict(), null, "конфликт поднят");
    const before = diskSnapshot();
    const result = tabB.MR.store.resolveTabConflictChoice("keep");
    const after = diskSnapshot();

    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.choice, "keep");
    assert.strictEqual(after.rev, before.rev + 1, "ровно одна запись");
    assert.ok(after.stations.some((s) => s.id === addedB.station.id), "своя станция записана");
    assert.ok(!after.stations.some((s) => s.id === addedA.station.id), "чужая станция не продублирована");
  });

  await test("выбор «экспорт»: записи нет, конфликт снят, диск не тронут", async () => {
    sharedStore.clear();
    const tabA = createTab();
    tabA.MR.store.init();
    tabA.MR.store.saveNow();

    const tabB = createTab();
    tabB.MR.store.init();

    tabA.MR.store.addStation(addStationInput("A-экспорт", "https://example.com/a3.mp3"));
    tabA.MR.store.saveNow();
    const before = diskSnapshot();

    tabB.MR.store.addStation(addStationInput("B-экспорт", "https://example.com/b3.mp3"));
    deliverStorageEvent(tabB);
    tabB.MR.store.save();
    await flushSave();

    assert.notStrictEqual(tabB.MR.store.getTabConflict(), null, "конфликт поднят");
    const result = tabB.MR.store.resolveTabConflictChoice("export");
    assert.deepStrictEqual(diskSnapshot(), before, "диск не тронут (то же содержимое)");
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.choice, "export");
    assert.strictEqual(tabB.MR.store.getTabConflict(), null, "конфликт снят");

    // Экспорт не циклит: следующая настройка пишется без нового конфликта
    // (ревизия диска принята как известная после экспорта).
    tabB.MR.store.setVolume(0.55);
    tabB.MR.store.save();
    await flushSave();
    const final = diskSnapshot();
    assert.strictEqual(final.volume, 0.55, "запись после экспорта прошла тихо");
    assert.ok(final.stations.some((s) => s.id === "b-eksport"), "коллекция диска сохранена");
    assert.ok(!final.stations.some((s) => s.id === "b3-id"), "данные B не записаны без согласия");
  });

  /* -------------------------------------------------------------- */
  /* 5. Чужая запись без изменения данных — тихая запись              */
  /* -------------------------------------------------------------- */

  await test("чужая вкладка писала только настройки: своя запись проходит тихо", async () => {
    sharedStore.clear();
    const tabA = createTab();
    tabA.MR.store.init();
    tabA.MR.store.saveNow();

    const tabB = createTab();
    tabB.MR.store.init();

    // A меняет только громкость (настройку) и пишет.
    tabA.MR.store.setVolume(0.15);
    tabA.MR.store.saveNow();

    // B тоже меняет настройку: данные обеих вкладок одинаковы, тихая
    // запись (настройка A перезаписана — это настройка, не коллекция).
    tabB.MR.store.setVolume(0.25);
    deliverStorageEvent(tabB);
    tabB.MR.store.save();
    await flushSave();

    assert.strictEqual(diskSnapshot().volume, 0.25, "своя настройка записана");
    assert.strictEqual(tabB.MR.store.getTabConflict(), null, "конфликта нет: данные не менялись");
  });

  /* -------------------------------------------------------------- */
  /* 6. Событие storage обновляет knownRev                            */
  /* -------------------------------------------------------------- */

  await test("событие storage обновляет knownRev: последующая запись не конфликтует", async () => {
    sharedStore.clear();
    const tabA = createTab();
    tabA.MR.store.init();
    tabA.MR.store.saveNow();

    const tabB = createTab();
    tabB.MR.store.init();

    // A пишет; B получает событие — ревизия синхронизирована.
    tabA.MR.store.setVolume(0.66);
    tabA.MR.store.saveNow();
    deliverStorageEvent(tabB);

    // B пишет свою настройку без конфликта данных.
    tabB.MR.store.setVolume(0.77);
    tabB.MR.store.save();
    await flushSave();

    assert.strictEqual(diskSnapshot().volume, 0.77, "запись B прошла после события");
    assert.strictEqual(tabB.MR.store.getTabConflict(), null, "конфликта нет");
  });

  await test("закрытие конфликта без выбора подавляет спам до новой ревизии", async () => {
    sharedStore.clear();
    const tabA = createTab();
    tabA.MR.store.init();
    tabA.MR.store.saveNow();

    const tabB = createTab();
    tabB.MR.store.init();

    tabA.MR.store.addStation(addStationInput("Спам-A", "https://example.com/spam-a.mp3"));
    tabA.MR.store.saveNow();
    const diskAfterA = diskSnapshot();

    tabB.MR.store.addStation(addStationInput("Спам-B", "https://example.com/spam-b.mp3"));
    deliverStorageEvent(tabB);
    tabB.MR.store.save();
    await flushSave();
    assert.notStrictEqual(tabB.MR.store.getTabConflict(), null, "конфликт поднят");

    // Пользователь закрыл тост без выбора.
    tabB.MR.store.dismissTabConflict();
    assert.strictEqual(tabB.MR.store.getTabConflict(), null, "конфликт снят (dismiss)");

    // Новая настройка (не данные) пытается записаться: подавление держится,
    // уведомление не спамит, данные B молча не пишутся.
    const notices = [];
    const off = tabB.MR.store.on("notice", (n) => notices.push(n));
    tabB.MR.store.setVolume(0.44);
    tabB.MR.store.save();
    await flushSave();
    off();

    assert.strictEqual(
      notices.filter((n) => n.tabConflict).length, 0,
      "уведомление не показано повторно (подавление)"
    );
    const disk = diskSnapshot();
    assert.strictEqual(disk.rev, diskAfterA.rev, "диск не тронут записью B");
    assert.ok(!disk.stations.some((s) => s.name === "Спам-B"), "данные B не записаны молча");
  });
}

main().then(() => {
  console.log("\n" + passed + " passed, " + failures.length + " failed\n");
  if (failures.length) {
    failures.forEach((item) => console.error(item.error));
    process.exitCode = 1;
  }
});
