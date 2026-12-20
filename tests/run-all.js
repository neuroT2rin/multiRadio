/**
 * tests/run-all.js — единый прогон проверок: логика + браузерный smoke.
 * Запуск: node tests/run-all.js [--verbose] [--no-browser]
 *
 * Что делает:
 *  1. проверяет синтаксис всех js-файлов приложения (`node --check`);
 *  2. запускает все tests/*.test.js по очереди;
 *  3. браузерный smoke (если не передан --no-browser): находит Chrome
 *     (стандартные пути Windows, затем PATH), поднимает `--headless=new`
 *     с remote-debugging-port на свободном порту (динамический перебор
 *     от 9223 вверх), ждёт готовности CDP (poll http://127.0.0.1:PORT/json/version)
 *     и запускает tests/browser-smoke.js со `file://`-ссылкой на index.html.
 *     Итог smoke входит в общий вердикт: падение smoke (exit≠0 или
 *     консоль-ошибки/исключения в его гейтах) → run-all завершается
 *     ненулевым кодом и называет сценарий «browser-smoke». Если Chrome
 *     не найден — блок пропускается с отчётом «chrome not found», прогон
 *     не падает. Chrome убивается в finally даже при ошибке;
 *  4. печатает сводку и возвращает ненулевой код при любой ошибке.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const net = require("net");
const http = require("http");
const os = require("os");
const { spawnSync, spawn } = require("child_process");

const root = path.join(__dirname, "..");
const verbose = process.argv.includes("--verbose");
const noBrowser = process.argv.includes("--no-browser");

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

// --- Браузерный smoke: поиск Chrome, свободный порт, ожидание CDP ---

/** Ищет Chrome: стандартные пути Windows, затем PATH. Возвращает абсолютный путь или null. */
function findChrome() {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    path.join(process.env.LOCALAPPDATA || "", "Google\\Chrome\\Application\\chrome.exe"),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  const onPath = spawnSync("where", ["chrome"], { encoding: "utf8", shell: true });
  if (onPath.status === 0) {
    const found = (onPath.stdout || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && fs.existsSync(line));
    if (found.length) return found[0];
  }
  return null;
}

/** Проверяет, свободен ли TCP-порт (никто не слушает на 127.0.0.1). */
function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen(port, "127.0.0.1");
  });
}

/** Ищет свободный порт: динамический перебор от startPort вверх (9223+). */
async function findFreePort(startPort) {
  for (let port = startPort; port < startPort + 100; port += 1) {
    if (await isPortFree(port)) return port;
  }
  return null;
}

/** GET http://127.0.0.1:port/json/version → распарсенный JSON или null. */
function fetchJsonVersion(port) {
  return new Promise((resolve) => {
    const request = http.get(
      { host: "127.0.0.1", port, path: "/json/version", timeout: 2000 },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          resolve(null);
          return;
        }
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { body += chunk; });
        response.on("end", () => {
          try { resolve(JSON.parse(body)); } catch (error) { resolve(null); }
        });
      }
    );
    request.on("timeout", () => { request.destroy(); resolve(null); });
    request.on("error", () => resolve(null));
  });
}

/** Poll /json/version, пока CDP не ответит или не истечёт timeoutMs. */
async function waitForCdp(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = await fetchJsonVersion(port);
    if (info) return info;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("CDP not ready on 127.0.0.1:" + port + " (timeout " + timeoutMs + " ms)");
}

/**
 * Поднимает headless Chrome, ждёт CDP и запускает tests/browser-smoke.js
 * со file://-ссылкой на index.html. Chrome гарантированно убивается в finally.
 * Возвращает { ok, output, port, url }.
 */
async function runBrowserSmoke(chromePath) {
  const smokeScript = path.join(__dirname, "browser-smoke.js");
  const indexHtml = path.join(root, "index.html");
  const outDir = path.join(__dirname, "screenshots");
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "mr-chrome-"));
  let chrome = null;

  try {
    const port = await findFreePort(9223);
    if (!port) throw new Error("не найден свободный порт в диапазоне 9223+");

    chrome = spawn(chromePath, [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--autoplay-policy=no-user-gesture-required",
      "--remote-debugging-port=" + port,
      // Windows-путь с обратными слэшами Chrome 159 в headless иногда
      // разбирает как ещё одну цель; прямые слэши работают стабильно.
      "--user-data-dir=" + profileDir.replace(/\\/g, "/"),
      "about:blank",
    ], { stdio: "ignore" });

    const versionInfo = await waitForCdp(port, 30000);
    const wsEndpoint = versionInfo.webSocketDebuggerUrl;
    if (!wsEndpoint) throw new Error("в /json/version нет webSocketDebuggerUrl");

    const pageUrl = "file:///" + indexHtml.replace(/\\/g, "/");

    const smoke = spawnSync(process.execPath, [
      smokeScript, pageUrl, wsEndpoint, outDir,
    ], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 10 * 60 * 1000,
    });

    const output = (smoke.stdout || "") + (smoke.stderr || "");
    // browser-smoke печатает итог одним JSON-объектом; вытаскиваем его,
    // чтобы гейтить не только код выхода, но и consoleErrors/exceptions.
    const parsed = parseSmokeResults(smoke.stdout || "");
    const ok = smoke.status === 0 &&
      (!parsed || (parsed.consoleErrors.length === 0 && parsed.exceptions.length === 0));
    let summary = "";
    if (smoke.error) {
      summary = "spawn error: " + smoke.error.message;
    } else if (smoke.status === null) {
      summary = "browser-smoke terminated (signal/timeout)";
    } else if (smoke.status !== 0 && parsed && parsed.newChecksFailed) {
      summary = "failed checks: " + parsed.newChecksFailed.join(", ");
    } else if (parsed && (parsed.consoleErrors.length || parsed.exceptions.length)) {
      summary = "consoleErrors: " + parsed.consoleErrors.length +
        ", exceptions: " + parsed.exceptions.length;
    }
    return { ok, output, parsed, port, url: pageUrl, summary };
  } finally {
    if (chrome) {
      try { chrome.kill(); } catch (error) { /* процесс уже завершён */ }
    }
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch (error) { /* временный каталог */ }
  }
}

/**
 * Разбирает stdout browser-smoke: итоговый JSON-объект с результатами.
 * Возвращает { consoleErrors, exceptions, newChecksFailed, checks, localPlaybackState }
 * или null, если JSON найти не удалось.
 */
function parseSmokeResults(stdout) {
  const text = String(stdout || "").trim();
  if (!text) return null;
  const candidates = [];
  // Обычный случай: весь stdout — один JSON.
  candidates.push(text);
  // Запасной: JSON начинается с первой строки "{" и идёт до конца.
  const firstBrace = text.indexOf("{\n");
  if (firstBrace > 0) candidates.push(text.slice(firstBrace));
  for (const candidate of candidates) {
    try {
      const results = JSON.parse(candidate);
      if (results && typeof results === "object" && ("consoleErrors" in results)) {
        return {
          consoleErrors: Array.isArray(results.consoleErrors) ? results.consoleErrors : [],
          exceptions: Array.isArray(results.exceptions) ? results.exceptions : [],
          newChecksFailed: Array.isArray(results.newChecksFailed) ? results.newChecksFailed : null,
          checks: Object.keys(results).length,
          localPlaybackState: results.localPlayback && results.localPlayback.state || null,
        };
      }
    } catch (error) { /* не JSON — пробуем следующий кандидат */ }
  }
  return null;
}

// --- Основной поток: синтаксис → логика → браузерный smoke ---

async function main() {
console.log("MultiRadio — единый прогон (логика" + (noBrowser ? "" : " + браузерный smoke") + ")\n");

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

// --- Браузерный smoke ---
let browserFailed = false;

if (noBrowser) {
  console.log("\nБраузерный smoke: пропущен (--no-browser).");
} else {
  console.log("\nБраузерный smoke (browser-smoke):");
  const chromePath = findChrome();
  if (!chromePath) {
    console.log("  — chrome not found, блок пропущен (прогон не падает).");
  } else {
    console.log("  Chrome: " + chromePath);
    let smoke = null;
    try {
      smoke = await runBrowserSmoke(chromePath);
    } catch (error) {
      smoke = { ok: false, output: String((error && (error.stack || error.message)) || error), summary: "" };
    }
    if (smoke.ok) {
      const details = smoke.parsed
        ? " — " + smoke.parsed.checks + " проверок, consoleErrors: " +
          smoke.parsed.consoleErrors.length + ", exceptions: " +
          smoke.parsed.exceptions.length +
          (smoke.parsed.localPlaybackState ? ", localPlayback.state: " +
            JSON.stringify(smoke.parsed.localPlaybackState) : "")
        : "";
      console.log("  ✓ browser-smoke" + details +
        (smoke.port ? " (порт " + smoke.port + ", " + smoke.url + ")" : ""));
    } else {
      browserFailed = true;
      console.log("  ✗ browser-smoke" + (smoke.summary ? " — " + smoke.summary : ""));
      const text = (smoke.output || "").trim();
      if (text) console.log(text.split(/\r?\n/).map((line) => "      " + line).join("\n"));
      // При консоль-ошибках/исключениях показываем их списком.
      const parsed = smoke.parsed;
      if (parsed && parsed.consoleErrors.length) {
        console.log("    consoleErrors:");
        parsed.consoleErrors.forEach((message) => console.log("      - " + message));
      }
      if (parsed && parsed.exceptions.length) {
        console.log("    exceptions:");
        parsed.exceptions.forEach((message) => console.log("      - " + message));
      }
    }
  }
}

if (browserFailed) {
  console.log("\nВердикт: FAIL — сценарий «browser-smoke».");
} else if (syntax.failed.length || failedTests) {
  console.log("\nВердикт: FAIL — см. ошибки выше.");
}

process.exitCode = syntax.failed.length || failedTests || browserFailed ? 1 : 0;
}

main().catch((error) => {
  console.error("RUN-ALL FAILED:", (error && (error.stack || error.message)) || error);
  process.exitCode = 1;
});
