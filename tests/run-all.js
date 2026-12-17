/**
 * tests/run-all.js — единый прогон проверок без браузера.
 * Запуск: node tests/run-all.js [--verbose]
 *
 * Что делает:
 *  1. проверяет синтаксис всех js-файлов приложения (`node --check`);
 *  2. запускает все tests/*.test.js по очереди;
 *  3. печатает сводку и возвращает ненулевой код при любой ошибке.
 *
 * Браузерные CDP-сценарии (browser-smoke, background-smoke, drag-visual)
 * требуют запущенного Chrome с remote-debugging-port и в этот прогон
 * не входят — у них отдельный запуск (см. AI_PROMPT.md §14).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.join(__dirname, "..");
const verbose = process.argv.includes("--verbose");

function collectFiles(dir, extension, result) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.forEach((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, extension, result);
    else if (entry.name.endsWith(extension)) result.push(full);
  });
  return result;
}

function relative(file) {
  return path.relative(root, file).replace(/\\/g, "/");
}

function runNode(args) {
  return spawnSync(process.execPath, args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function checkSyntax() {
  const files = collectFiles(path.join(root, "js"), ".js", []).sort();
  const failed = [];
  files.forEach((file) => {
    const result = runNode(["--check", file]);
    if (result.status !== 0) {
      failed.push({ file: relative(file), output: (result.stderr || "") + (result.stdout || "") });
    }
  });
  return { total: files.length, failed };
}

function runTests() {
  const dir = __dirname;
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".test.js"))
    .sort()
    .map((name) => path.join(dir, name));

  const results = files.map((file) => {
    const result = runNode([file]);
    const output = (result.stdout || "") + (result.stderr || "");
    const lines = output.trim().split(/\r?\n/);
    const lastLine = lines.length ? lines[lines.length - 1].trim() : "";
    return {
      name: relative(file),
      ok: result.status === 0,
      output,
      summary: lastLine,
    };
  });
  return results;
}

console.log("MultiRadio — проверки без браузера\n");

const syntax = checkSyntax();
if (syntax.failed.length) {
  console.log("Синтаксис: ОШИБКИ (" + syntax.failed.length + " из " + syntax.total + ")");
  syntax.failed.forEach((item) => {
    console.log("  ✗ " + item.file);
    if (item.output.trim()) console.log("    " + item.output.trim().split(/\r?\n/).join("\n    "));
  });
} else {
  console.log("Синтаксис: ok (" + syntax.total + " файлов)");
}

const tests = runTests();
console.log("\nЛогика:");
let passedFiles = 0;
tests.forEach((test) => {
  if (test.ok) {
    passedFiles += 1;
    console.log("  ✓ " + test.name + (test.summary ? " — " + test.summary : ""));
    if (verbose && test.output.trim()) {
      console.log(test.output.trim().split(/\r?\n/).map((line) => "      " + line).join("\n"));
    }
  } else {
    console.log("  ✗ " + test.name);
    console.log(test.output.trim().split(/\r?\n/).map((line) => "      " + line).join("\n"));
  }
});

const failedTests = tests.length - passedFiles;
console.log(
  "\nИтог: синтаксис " + (syntax.total - syntax.failed.length) + "/" + syntax.total +
  ", тестов " + passedFiles + "/" + tests.length + "."
);

process.exitCode = syntax.failed.length || failedTests ? 1 : 0;
