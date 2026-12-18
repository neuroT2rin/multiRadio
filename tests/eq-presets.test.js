/**
 * tests/eq-presets.test.js — свои пресеты эквалайзера без браузера.
 * Запуск: node tests/eq-presets.test.js
 *
 * Проверяется: сохранение текущих полос под именем, обновление одноимённого
 * своего пресета, занятые имена встроенных пресетов, лимит, удаление,
 * применение и сохранение/восстановление в снимке с валидацией.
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

console.log("\nEQ presets");

test("сохранение текущих полос как своего пресета и применение", () => {
  reset();
  store.setEqGain(0, 5);
  store.setEqGain(5, -3);

  const saved = store.saveEqPreset("  Мой   вечер  ");
  assert.strictEqual(saved.ok, true, JSON.stringify(saved.errors));
  assert.strictEqual(saved.updated, false);
  assert.strictEqual(saved.preset.name, "Мой вечер");
  assert.deepStrictEqual(saved.preset.gains, store.state.eqGains);
  assert.strictEqual(saved.preset.gains[0], 5);
  assert.strictEqual(saved.preset.gains[5], -3);
  assert.ok(/^my-/.test(saved.preset.id));
  assert.strictEqual(store.state.eqPreset, saved.preset.id);
  assert.strictEqual(store.state.eqCustomPresets.length, 1);

  // Встроенный пресет меняет полосы, свой возвращает сохранённые.
  assert.strictEqual(store.applyEqPreset("vocal"), true);
  assert.notStrictEqual(store.state.eqGains[0], 5);
  assert.strictEqual(store.applyEqPreset(saved.preset.id), true);
  assert.strictEqual(store.state.eqPreset, saved.preset.id);
  assert.strictEqual(store.state.eqGains[0], 5);
  assert.strictEqual(store.state.eqGains[5], -3);

  // Ползунок после своего пресета снимает выделение пресета.
  store.setEqGain(0, 6);
  assert.strictEqual(store.state.eqPreset, "custom");
});

test("одноимённый свой пресет обновляется, встроенные имена заняты", () => {
  reset();
  store.setEqGain(1, 4);
  const first = store.saveEqPreset("Вечер");
  assert.strictEqual(first.ok, true);

  store.setEqGain(1, 9);
  const updated = store.saveEqPreset("вечер");
  assert.strictEqual(updated.ok, true);
  assert.strictEqual(updated.updated, true);
  assert.strictEqual(updated.preset.id, first.preset.id);
  assert.strictEqual(store.state.eqCustomPresets.length, 1);
  assert.strictEqual(store.state.eqCustomPresets[0].gains[1], 9);
  assert.strictEqual(store.state.eqPreset, first.preset.id);

  ["Бас", "bass", "рок"].forEach((name) => {
    const result = store.saveEqPreset(name);
    assert.strictEqual(result.ok, false, name);
    assert.ok(result.errors.name, name);
  });
  assert.strictEqual(store.saveEqPreset("   ").ok, false);
  assert.strictEqual(store.saveEqPreset("x".repeat(100)).preset.name.length,
    MR.config.limits.eqPresetNameLength);
});

test("лимит своих пресетов и удаление (в т.ч. активного)", () => {
  reset();
  const limit = MR.config.limits.eqCustomPresets;
  let last = null;
  for (let i = 0; i < limit; i += 1) {
    store.setEqGain(0, (i % 20) - 10);
    last = store.saveEqPreset("Пресет " + i);
    assert.strictEqual(last.ok, true, "пресет " + i);
  }
  assert.strictEqual(store.state.eqCustomPresets.length, limit);

  const over = store.saveEqPreset("Ещё один");
  assert.strictEqual(over.ok, false);
  assert.ok(/лимит/i.test(over.errors.general));

  assert.strictEqual(store.removeEqPreset(last.preset.id), true);
  assert.strictEqual(store.state.eqCustomPresets.length, limit - 1);
  assert.notStrictEqual(store.state.eqPreset, last.preset.id);
  assert.strictEqual(store.removeEqPreset(last.preset.id), false);
  assert.strictEqual(store.applyEqPreset(last.preset.id), false);

  // После удаления можно сохранить новый пресет под тем же именем.
  const again = store.saveEqPreset("Ещё один");
  assert.strictEqual(again.ok, true);
});

test("снимок сохраняет свои пресеты, hydrate валидирует и чистит мусор", () => {
  reset();
  store.setEqGain(2, 7);
  const saved = store.saveEqPreset("Ночной");
  const snapshot = store.serialize();
  assert.strictEqual(snapshot.eq.customPresets.length, 1);
  assert.strictEqual(snapshot.eq.customPresets[0].name, "Ночной");
  assert.strictEqual(snapshot.eq.preset, saved.preset.id);

  store.hydrate(snapshot);
  assert.strictEqual(store.state.eqCustomPresets.length, 1);
  assert.strictEqual(store.state.eqCustomPresets[0].id, saved.preset.id);
  assert.strictEqual(store.state.eqPreset, saved.preset.id);
  assert.strictEqual(store.state.eqGains[2], 7);

  const gains = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const counts = store.hydrate({
    version: 2,
    eq: {
      gains: gains,
      preset: "custom-id",
      customPresets: [
        { id: "custom-id", name: "Мой", gains: gains },
        { id: "custom-id", name: "Дубль id", gains: gains },
        { id: "bad id", name: "Бас", gains: gains },
        { id: "second", name: "Второй", gains: [99, -99, "x"] },
        { id: "no-gains", name: "Без полос" },
        null,
        "строка",
        { id: "same-name", name: "Мой", gains: gains },
        { id: "empty-name", name: "   ", gains: gains },
      ],
    },
  });

  const presets = store.state.eqCustomPresets;
  assert.strictEqual(presets.length, 3);
  assert.strictEqual(new Set(presets.map((preset) => preset.id)).size, 3);
  assert.deepStrictEqual(presets.map((preset) => preset.name), ["Мой", "Дубль id", "Второй"]);
  assert.strictEqual(presets.some((preset) => preset.id === "bass"), false);
  assert.deepStrictEqual(presets[2].gains, [20, -20, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.strictEqual(store.state.eqPreset, "custom-id");
  assert.ok(counts.stations > 0);

  store.hydrate({ version: 2, eq: { gains: gains, preset: "nope" } });
  assert.deepStrictEqual(store.state.eqCustomPresets, []);
  assert.strictEqual(store.state.eqPreset, "custom");

  store.resetAll();
  assert.deepStrictEqual(store.state.eqCustomPresets, []);
  assert.strictEqual(store.state.eqPreset, "flat");
});

console.log("\n" + passed + " passed, " + failures.length + " failed\n");
if (failures.length) {
  failures.forEach((item) => console.error(item.error));
  process.exitCode = 1;
}
