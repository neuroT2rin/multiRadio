/**
 * tests/eq-preamp.test.js — предусиление EQ (P0) без браузера.
 * Запуск: node tests/eq-preamp.test.js
 *
 * Проверяется: setEqPreamp клампит и шлёт событие eq, значение попадает
 * в снимок и переживает hydrate (с валидацией мусора), resetEq обнуляет,
 * свой пресет сохраняет/применяет/обновляет preamp, старый пресет без
 * preamp даёт 0, встроенные пресеты не трогают текущее предусиление.
 */
"use strict";

const path = require("path");
const assert = require("assert");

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

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log("  ✓ " + name);
  } catch (error) {
    failures.push({ name, error });
    console.log("  ✗ " + name + " — " + error.message);
  }
}

function reset() {
  store.resetAll();
  return store.state;
}

/** Счётчик событий eq. */
function eqEvents() {
  let count = 0;
  const off = store.on("eq", () => { count += 1; });
  return {
    get count() { return count; },
    off: off,
  };
}

console.log("\nEQ preamp");

test("по умолчанию 0 дБ, setEqPreamp клампит и возвращает фактическое значение", () => {
  reset();
  assert.strictEqual(store.state.eqPreamp, 0);
  assert.strictEqual(MR.defaults.eqPreamp.min, -12);
  assert.strictEqual(MR.defaults.eqPreamp.max, 0);

  assert.strictEqual(store.setEqPreamp(-3), -3);
  assert.strictEqual(store.state.eqPreamp, -3);
  assert.strictEqual(store.setEqPreamp(-99), -12, "кламп снизу");
  assert.strictEqual(store.setEqPreamp(5), 0, "кламп сверху");
  assert.strictEqual(store.setEqPreamp("-3.5"), -3.5, "строка с минусом понимается");
  assert.strictEqual(store.setEqPreamp("мусор"), 0, "нечисловое → 0");
  assert.strictEqual(store.setEqPreamp(NaN), 0);
  assert.strictEqual(store.setEqPreamp(null), 0);
});

test("setEqPreamp шлёт событие eq только при изменении", () => {
  reset();
  const events = eqEvents();
  try {
    store.setEqPreamp(-4);
    assert.strictEqual(events.count, 1, "изменение публикует eq");
    store.setEqPreamp(-4);
    assert.strictEqual(events.count, 1, "то же значение — без события");
    store.setEqPreamp(-99);
    assert.strictEqual(events.count, 2, "кламп тоже публикует изменение");
    store.setEqPreamp(-12);
    assert.strictEqual(events.count, 2, "кламп без изменения — без события");
  } finally {
    events.off();
  }
});

test("снимок содержит eq.preamp и переживает hydrate", () => {
  reset();
  store.setEqPreamp(-6.5);
  const snapshot = store.serialize();
  assert.strictEqual(snapshot.eq.preamp, -6.5);

  const counts = store.hydrate(snapshot);
  assert.strictEqual(store.state.eqPreamp, -6.5);
  assert.ok(counts.stations > 0);

  // Громкость и полосы не задеты.
  assert.strictEqual(store.state.volume, 0.8);
  assert.deepStrictEqual(store.state.eqGains, new Array(10).fill(0));
});

test("hydrate валидирует eq.preamp: нечисловое и вне диапазона → 0", () => {
  reset();
  store.hydrate({ version: 2, eq: { preamp: -20 } });
  assert.strictEqual(store.state.eqPreamp, -12, "ниже −12 клампится");

  store.hydrate({ version: 2, eq: { preamp: 3 } });
  assert.strictEqual(store.state.eqPreamp, 0, "выше 0 клампится");

  store.hydrate({ version: 2, eq: { preamp: "не число" } });
  assert.strictEqual(store.state.eqPreamp, 0, "мусор → 0");

  store.hydrate({ version: 2, eq: { preamp: null } });
  assert.strictEqual(store.state.eqPreamp, 0);

  store.hydrate({ version: 2 });
  assert.strictEqual(store.state.eqPreamp, 0, "без поля eq — 0");
});

test("resetEq обнуляет предусиление вместе с полосами", () => {
  reset();
  store.setEqGain(0, 7);
  store.setEqPreamp(-8);
  assert.strictEqual(store.resetEq(), true);
  assert.strictEqual(store.state.eqPreamp, 0);
  assert.strictEqual(store.state.eqPreset, "flat");
  assert.deepStrictEqual(store.state.eqGains, new Array(10).fill(0));

  // Снимок после сброса тоже без preamp.
  assert.strictEqual(store.serialize().eq.preamp, 0);
});

test("resetAll и hydrate({}) возвращают preamp к 0", () => {
  store.setEqPreamp(-5);
  store.resetAll();
  assert.strictEqual(store.state.eqPreamp, 0);

  store.setEqPreamp(-5);
  store.hydrate({ version: 2, stations: [] });
  assert.strictEqual(store.state.eqPreamp, 0);
});

test("свой пресет сохраняет и применяет preamp, обновление перезаписывает", () => {
  reset();
  store.setEqGain(0, 5);
  store.setEqPreamp(-4);

  const saved = store.saveEqPreset("Тихий рок");
  assert.strictEqual(saved.ok, true, JSON.stringify(saved.errors));
  assert.strictEqual(saved.preset.preamp, -4);
  assert.strictEqual(saved.preset.gains[0], 5);
  assert.strictEqual(store.state.eqCustomPresets[0].preamp, -4);

  // Встроенный пресет меняет полосы и оставляет preamp как есть.
  store.applyEqPreset("bass");
  assert.strictEqual(store.state.eqPreamp, -4, "встроенный пресет не трогает preamp");

  // Свой пресет возвращает и полосы, и preamp.
  assert.strictEqual(store.applyEqPreset(saved.preset.id), true);
  assert.strictEqual(store.state.eqGains[0], 5);
  assert.strictEqual(store.state.eqPreamp, -4);
  assert.strictEqual(store.state.eqPreset, saved.preset.id);

  // Одноимённый свой пресет обновляется вместе с preamp.
  store.setEqGain(0, 9);
  store.setEqPreamp(-10);
  const updated = store.saveEqPreset("тихий рок");
  assert.strictEqual(updated.ok, true);
  assert.strictEqual(updated.updated, true);
  assert.strictEqual(updated.preset.id, saved.preset.id);
  assert.strictEqual(store.state.eqCustomPresets[0].preamp, -10);
  assert.strictEqual(store.state.eqCustomPresets[0].gains[0], 9);
});

test("снимок со своим пресетом: preamp в customPresets и hydrate-возврат", () => {
  reset();
  store.setEqPreamp(-7);
  const saved = store.saveEqPreset("Вечер");
  const snapshot = store.serialize();
  assert.strictEqual(snapshot.eq.customPresets[0].preamp, -7);

  store.hydrate(snapshot);
  assert.strictEqual(store.state.eqCustomPresets[0].id, saved.preset.id);
  assert.strictEqual(store.state.eqCustomPresets[0].preamp, -7);
  assert.strictEqual(store.state.eqPreamp, -7);
  assert.strictEqual(store.state.eqPreset, saved.preset.id);
});

test("старый пресет без preamp при hydrate получает 0", () => {
  reset();
  const gains = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  store.hydrate({
    version: 2,
    eq: {
      gains: gains,
      preset: "my-old",
      preamp: -3,
      customPresets: [
        { id: "my-old", name: "Старый без preamp", gains: gains },
        { id: "my-bad", name: "Мусорный preamp", gains: gains, preamp: "x" },
        { id: "my-over", name: "Вне диапазона", gains: gains, preamp: -50 },
      ],
    },
  });

  const presets = store.state.eqCustomPresets;
  assert.strictEqual(presets.length, 3);
  assert.strictEqual(presets[0].preamp, 0, "нет поля — 0");
  assert.strictEqual(presets[1].preamp, 0, "нечисловое — 0");
  assert.strictEqual(presets[2].preamp, -12, "вне диапазона клампится");
  assert.strictEqual(store.state.eqPreamp, -3, "верхний preamp читается отдельно");
  assert.strictEqual(store.state.eqPreset, "my-old");

  // Применение старого пресета с preamp 0 возвращает 0.
  store.setEqPreamp(-6);
  assert.strictEqual(store.applyEqPreset("my-old"), true);
  assert.strictEqual(store.state.eqPreamp, 0, "применение пресета восстановило его preamp");
});

test("применение встроенного пресета после смены preamp оставляет значение", () => {
  reset();
  store.setEqPreamp(-2.5);
  store.applyEqPreset("vocal");
  assert.strictEqual(store.state.eqPreamp, -2.5);
  assert.deepStrictEqual(store.state.eqGains, MR.defaults.eqPresets.vocal.gains);

  // Полоса после пресета не сбрасывает preamp.
  store.setEqGain(0, 1);
  assert.strictEqual(store.state.eqPreamp, -2.5);
  assert.strictEqual(store.state.eqPreset, "custom");
});

test("ползунок не ломает чужие поля: событие eq не трогает полосы", () => {
  reset();
  store.setEqGain(3, 4);
  store.setEqPreamp(-1);
  assert.strictEqual(store.state.eqGains[3], 4);
  assert.strictEqual(store.state.eqPreset, "custom");
  assert.strictEqual(store.state.eqPreamp, -1);
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
