/**
 * tests/drag-visual.js — визуальная проверка перетаскивания через Chrome DevTools Protocol.
 *
 * Проверяет измеримые вещи, за которые отвечает визуальная часть перетаскивания:
 * жёсткую привязку точки захвата под курсором, компактность «летящей»
 * карточки/папки, инерционный наклон (пружина осталась у наклона), подсветку
 * группы и drop станции в группу, порядок групп, а также снимает скриншоты для
 * приёмки стиля.
 *
 * Запуск:
 *   node tests/drag-visual.js "<file:///.../index.html>" "<ws-endpoint>" [outDir]
 *
 * outDir по умолчанию — tests/screenshots/drag. Скрипт сам открывает страницу,
 * ставит окно 1440×900, собирает console.error/исключения и печатает итоговый
 * JSON { ok, checks, consoleErrors, exceptions }. Код выхода — 1, если ok=false.
 *
 * Скрипт рассчитан и на старую реализацию без drop в группу: проверки тогда
 * дают понятный fail с числами, а не падают.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const pageUrl = process.argv[2];
const wsEndpoint = process.argv[3];
const shotsDir = process.argv[4] || path.join(__dirname, "screenshots", "drag");

if (!pageUrl || !wsEndpoint) {
  console.error("Использование: node tests/drag-visual.js <url> <ws-endpoint> [outDir]");
  process.exit(2);
}

fs.mkdirSync(shotsDir, { recursive: true });

const consoleErrors = [];
const exceptions = [];
const checks = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function round(value) {
  return Math.round(value * 100) / 100;
}

function format(value) {
  return Number.isFinite(value) ? String(round(value)) : String(value);
}

function check(name, ok, detail) {
  checks.push({
    name: name,
    ok: Boolean(ok),
    detail: detail === undefined || detail === null ? "" : String(detail),
  });
  return Boolean(ok);
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const entry = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
        else entry.resolve(message.result);
        return;
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        consoleErrors.push(message.params.args
          .map((arg) => arg.value || arg.description || "")
          .join(" "));
      }
      if (message.method === "Runtime.exceptionThrown") {
        const details = message.params.exceptionDetails;
        exceptions.push(details.text + " " +
          ((details.exception && details.exception.description) || ""));
      }
    });
  }

  send(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error("CDP timeout: " + method));
      }, 20000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.ws.send(JSON.stringify({ id: id, method: method, params: params || {} }));
    });
  }
}

let cdp = null;
let ws = null;

async function evaluate(expression) {
  const result = await cdp.send("Runtime.evaluate", {
    expression: expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    const description = result.exceptionDetails.exception && result.exceptionDetails.exception.description;
    throw new Error("evaluate: " + result.exceptionDetails.text + (description ? " :: " + description : ""));
  }
  return result.result.value;
}

async function waitFor(expression, timeoutMs, intervalMs) {
  const started = Date.now();
  while (Date.now() - started <= timeoutMs) {
    try {
      if (await evaluate(expression)) return true;
    } catch (error) {
      // Во время навигации контекст может быть разрушен — просто пробуем снова.
    }
    await sleep(intervalMs || 50);
  }
  return false;
}

async function screenshot(name) {
  const result = await cdp.send("Page.captureScreenshot", { format: "png" });
  const filePath = path.join(shotsDir, name);
  fs.writeFileSync(filePath, Buffer.from(result.data, "base64"));
  return filePath;
}

/* --------------------------------------------------------------------------
   Указатель
   -------------------------------------------------------------------------- */

let pointerDown = false;
let pointerX = 0;
let pointerY = 0;

async function mouseHover(x, y) {
  pointerX = x;
  pointerY = y;
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved", x: x, y: y, button: "none", buttons: 0, pointerType: "mouse",
  });
}

async function mousePress(x, y) {
  pointerX = x;
  pointerY = y;
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed", x: x, y: y, button: "left", buttons: 1, clickCount: 1, pointerType: "mouse",
  });
  pointerDown = true;
}

async function mouseMove(x, y) {
  pointerX = x;
  pointerY = y;
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved", x: x, y: y, button: "none", buttons: 1, pointerType: "mouse",
  });
}

async function mouseRelease(x, y) {
  pointerX = x;
  pointerY = y;
  try {
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased", x: x, y: y, button: "left", buttons: 0, clickCount: 1, pointerType: "mouse",
    });
  } finally {
    pointerDown = false;
  }
}

async function releasePointer() {
  if (!pointerDown) return;
  try {
    await mouseRelease(pointerX, pointerY);
  } catch (error) {
    pointerDown = false;
  }
  await sleep(450);
}

/**
 * Запускает жест станции и при необходимости повторяет попытку: список мог
 * перерисоваться между наведением и нажатием, тогда первый pointerdown уходит
 * в пустоту. Для скриншотов важна предсказуемость, поэтому здесь есть retry.
 */
async function startStationDrag(point) {
  await mouseHover(point.x, point.y);
  await sleep(60);
  await mousePress(point.x, point.y);
  await sleep(280);
  let ghost = await measureGhost();
  if (ghost) return ghost;

  await releasePointer();
  await sleep(300);
  await mouseHover(point.x, point.y);
  await sleep(60);
  await mousePress(point.x, point.y);
  await sleep(280);
  ghost = await measureGhost();
  return ghost;
}

async function cancelDragIfNeeded() {
  try {
    const busy = await evaluate(
      "Boolean(document.querySelector('.reorder-ghost, .reorder-gap'))"
    );
    if (busy) {
      await evaluate("window.MR && MR.reorder && MR.reorder.cancel && MR.reorder.cancel()");
      await sleep(200);
    }
  } catch (error) {
    // Браузер мог закрыться — отчёт всё равно печатаем.
  }
}

async function stage(name, fn) {
  try {
    await fn();
  } catch (error) {
    check(name, false, "Ошибка выполнения: " + ((error && error.message) || String(error)));
  } finally {
    await releasePointer();
    await cancelDragIfNeeded();
  }
}

/* --------------------------------------------------------------------------
   Измерения DOM
   -------------------------------------------------------------------------- */

async function rectOf(selector) {
  return evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) return null;
    const box = node.getBoundingClientRect();
    if (!box.width && !box.height) return null;
    return {
      left: box.left, top: box.top, width: box.width, height: box.height,
      right: box.right, bottom: box.bottom,
      centerX: box.left + box.width / 2, centerY: box.top + box.height / 2,
    };
  })()`);
}

async function elementInfoAt(x, y) {
  return evaluate(`(() => {
    const node = document.elementFromPoint(${x}, ${y});
    if (!node) return null;
    const row = node.closest ? node.closest('.station-row') : null;
    const group = node.closest ? node.closest('.group-card') : null;
    return {
      tag: node.tagName,
      className: String(node.className || ''),
      rowId: row ? row.dataset.stationId : '',
      groupId: group ? group.dataset.groupId : '',
      ignored: Boolean(node.closest(
        ".station-row__actions, [data-command='station:favorite'], [data-command='station:edit'], " +
        ".group-card__actions, [data-command='group:edit'], [data-command='group:delete'], [data-command='group:filter']"
      )),
    };
  })()`);
}

async function stationGrabPoint(stationId, fractionX, fractionY) {
  const selector = '.station-row[data-station-id="' + stationId + '"]';
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const rect = await rectOf(selector);
    if (!rect) return null;
    let x = rect.left + rect.width * fractionX;
    const y = rect.top + rect.height * fractionY;
    for (let nudge = 0; nudge < 6; nudge += 1) {
      const info = await elementInfoAt(x, y);
      if (!info) break;
      if (info.rowId === stationId && !info.ignored) {
        return {
          rect: rect,
          x: x,
          y: y,
          fractionX: (x - rect.left) / rect.width,
          fractionY: (y - rect.top) / rect.height,
        };
      }
      if (!info.ignored) break; // строка перерисовалась — берём её rect заново
      x -= rect.width * 0.05;
    }
    await sleep(120);
  }
  return null;
}

async function groupGrabPoint(groupId, fractionX, fractionY) {
  const selector = '.group-card[data-group-id="' + groupId + '"]';
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const rect = await rectOf(selector);
    if (!rect) return null;
    let x = rect.left + rect.width * fractionX;
    const y = rect.top + rect.height * fractionY;
    for (let nudge = 0; nudge < 6; nudge += 1) {
      const info = await elementInfoAt(x, y);
      if (!info) break;
      if (info.groupId === groupId && !info.ignored) {
        return {
          rect: rect,
          x: x,
          y: y,
          fractionX: (x - rect.left) / rect.width,
          fractionY: (y - rect.top) / rect.height,
        };
      }
      if (!info.ignored) break;
      x -= rect.width * 0.05;
    }
    await sleep(120);
  }
  return null;
}

async function measureGhost() {
  return evaluate(`(() => {
    const ghost = document.querySelector('.reorder-ghost');
    if (!ghost) return null;
    const box = ghost.getBoundingClientRect();
    const target = document.querySelector('.group-card.is-reorder-target');
    return {
      left: box.left, top: box.top, width: box.width, height: box.height,
      centerX: box.left + box.width / 2,
      centerY: box.top + box.height / 2,
      className: ghost.className,
      groupKind: ghost.classList.contains('reorder-ghost--group'),
      targetId: target ? target.dataset.groupId : '',
      overGroup: document.body.classList.contains('is-reordering--over-group'),
      bodyClasses: Array.prototype.slice.call(document.body.classList),
    };
  })()`);
}

/**
 * Ждёт, пока призрак визуально остановится: наклон доводит пружина, и
 * фиксированная пауза на быстрой машине иногда застаёт карточку в пути.
 * Возвращает последний замер.
 */
async function waitGhostSettled(timeoutMs) {
  const started = Date.now();
  let previous = await measureGhost();
  if (!previous) return null;
  await sleep(80);
  while (Date.now() - started < (timeoutMs || 1500)) {
    const current = await measureGhost();
    if (!current) return null;
    if (Math.abs(current.left - previous.left) < 0.3 &&
        Math.abs(current.top - previous.top) < 0.3) {
      return current;
    }
    previous = current;
    await sleep(80);
  }
  return previous;
}

function anchorOffsets(ghost, cursorX, cursorY, fractionX, fractionY) {  if (!ghost) return { dx: Infinity, dy: Infinity, distance: Infinity };
  const dx = ghost.left + fractionX * ghost.width - cursorX;
  const dy = ghost.top + fractionY * ghost.height - cursorY;
  return { dx: dx, dy: dy, distance: Math.sqrt(dx * dx + dy * dy) };
}

function anchorDetail(ghost, cursorX, cursorY, fractionX, fractionY, offsets, tolerance) {
  if (!ghost) return ".reorder-ghost не найден";
  return "anchor=(" + format(ghost.left + fractionX * ghost.width) + "; " +
    format(ghost.top + fractionY * ghost.height) + "), курсор=(" +
    format(cursorX) + "; " + format(cursorY) + "), отклонение=(" +
    format(offsets.dx) + "; " + format(offsets.dy) + ") px, допуск " + tolerance + " px";
}

/**
 * Угол наклона призрака в градусах (из matrix3d). Позиция карточки жёсткая,
 * поэтому «пружинность» жеста проверяется именно по наклону.
 */
async function measureGhostTilt() {
  return evaluate(`(() => {
    const node = document.querySelector('.reorder-ghost__float');
    if (!node) return null;
    const transform = getComputedStyle(node).transform;
    if (!transform || transform === 'none') return { deg: 0, m12: 0 };
    if (transform.indexOf('matrix3d') !== 0) return { deg: 0, m12: 0 };
    const parts = transform.slice(9, -1).split(',').map(Number);
    if (parts.length !== 16) return null;
    // Полный угол поворота из следа матрицы: работает и при Rz * Rx * Ry.
    const trace = parts[0] + parts[5] + parts[10];
    const deg = Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * 180 / Math.PI;
    // m12 (a5) — вклад поворота вокруг Z, то есть «разворота сторон».
    return { deg: deg, m12: parts[4] };
  })()`);
}

async function cleanupState() {
  return evaluate(`(() => ({
    ghosts: document.querySelectorAll('.reorder-ghost').length,
    gaps: document.querySelectorAll('.reorder-gap').length,
    draggingNodes: document.querySelectorAll('.is-dragging').length,
    bodyClasses: Array.prototype.slice.call(document.body.classList),
    reordering: Array.prototype.slice.call(document.body.classList)
      .some((name) => name.indexOf('is-reordering') === 0),
    viewport: [window.innerWidth, window.innerHeight],
    theme: document.documentElement.dataset.theme,
  }))()`);
}

const CLEAN_DOM_EXPRESSION =
  "document.querySelectorAll('.reorder-ghost').length === 0 && " +
  "document.querySelectorAll('.reorder-gap').length === 0 && " +
  "!Array.prototype.some.call(document.body.classList, function (name) { return name.indexOf('is-reordering') === 0; })";

/* --------------------------------------------------------------------------
   Сценарии
   -------------------------------------------------------------------------- */

async function ensureGroups() {
  return evaluate(`(() => {
    const names = ['Drag test A', 'Drag test B', 'Drag test C'];
    names.forEach((name) => {
      if (!MR.store.state.groups.some((group) => group.name === name)) {
        MR.store.addGroup({ name: name, stationIds: [] });
      }
    });
    return MR.store.state.groups.map((group) => ({ id: group.id, name: group.name, count: group.stationIds.length }));
  })()`);
}

async function firstStationId() {
  return evaluate(`(() => {
    const row = document.querySelector('#stations-list .station-row');
    return row ? row.dataset.stationId : '';
  })()`);
}

async function sceneLayout() {
  return evaluate(`(() => {
    const row = document.querySelector('#stations-list .station-row');
    const group = document.querySelector('#groups-list .group-card');
    const box = (node) => {
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
    };
    return {
      viewport: [window.innerWidth, window.innerHeight],
      scrollY: window.scrollY,
      row: box(row),
      group: box(group),
    };
  })()`);
}

async function scrollToScene() {
  await evaluate(`(() => {
    if (window.MR && MR.store && MR.store.clearFilters) MR.store.clearFilters();
    const row = document.querySelector('#stations-list .station-row');
    const cards = document.querySelectorAll('#groups-list .group-card');
    // Целимся во вторую группу: она же цель drop, и обе карточки должны быть
    // видны одновременно со строкой станции.
    const group = cards.length > 1 ? cards[1] : cards[0];
    if (!row && !group) return;
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    if (group) {
      const groupTop = group.getBoundingClientRect().top + window.scrollY;
      const target = Math.min(maxScroll, Math.max(0, groupTop - Math.round(window.innerHeight * 0.6)));
      window.scrollTo({ top: target, behavior: 'instant' });
    } else if (row) {
      row.scrollIntoView({ block: 'center' });
    }
    return true;
  })()`);
  await sleep(450);
}

async function runScenarios() {
  // --- Подготовка сцены -------------------------------------------------
  await stage("подготовка сцены", async () => {
    await evaluate(`(() => {
      if (MR.store.clearFilters) MR.store.clearFilters();
      if (MR.store.setPerfMode) MR.store.setPerfMode(false);
      if (MR.store.setStationView) MR.store.setStationView('list');
      if (MR.store.setTheme) MR.store.setTheme('dark');
      return true;
    })()`);
    await sleep(500);
  });

  let groups = [];
  await stage("подготовка групп", async () => {
    groups = await ensureGroups();
    await sleep(700);
    check("группы для сценария", groups.length >= 2,
      "групп в сторе: " + groups.length + " (" + groups.map((group) => group.name).join(", ") + ")");
  });

  const stationId = await firstStationId();
  check("станции в списке", Boolean(stationId), stationId ? "первая станция: " + stationId : "в #stations-list нет .station-row");

  if (!stationId) return;

  let firstGroupId = groups.length ? groups[0].id : "";
  const secondGroupId = groups.length > 1 ? groups[1].id : "";

  // Станция должна быть в группе A, чтобы после drop в B проверить перенос.
  // Вторую станцию тоже кладём в A: в фильтре группы будет не одна строка,
  // а скриншоты стиля покажут обычную карточку (drop внутри группы разрешён).
  if (firstGroupId) {
    await stage("станции в исходной группе", async () => {
      await evaluate(`(() => {
        const first = MR.store.findStation(${JSON.stringify(stationId)});
        const second = MR.store.state.stations.find((station) => station.id !== ${JSON.stringify(stationId)});
        if (MR.store.assignStationToGroup) {
          if (first) MR.store.assignStationToGroup(first.id, ${JSON.stringify(firstGroupId)});
          if (second) MR.store.assignStationToGroup(second.id, ${JSON.stringify(firstGroupId)});
        }
        return true;
      })()`);
      await sleep(500);
    });
  }

  await scrollToScene();
  let layout = await sceneLayout();
  check("сцена видна", Boolean(layout.row && layout.group &&
    layout.row.top >= 0 && layout.row.bottom <= layout.viewport[1] &&
    layout.group.top >= 0 && layout.group.bottom <= layout.viewport[1]),
    "viewport=" + layout.viewport.join("×") + ", scrollY=" + format(layout.scrollY) +
    ", строка=" + (layout.row ? format(layout.row.top) + ".." + format(layout.row.bottom) : "нет") +
    ", группа=" + (layout.group ? format(layout.group.top) + ".." + format(layout.group.bottom) : "нет"));

  // --- 1. Призрак и захват за левый верх (25% / 50%) --------------------
  let firstDrag = null;
  await stage("перетаскивание станции 25%/50%", async () => {
    const rowId = await firstStationId();
    const point = await stationGrabPoint(rowId, 0.25, 0.5);
    if (!point) throw new Error("не удалось навести указатель на первую станцию");

    firstDrag = {
      rowRect: point.rect,
      fractionX: point.fractionX,
      fractionY: point.fractionY,
      cursorX: 0,
      cursorY: 0,
      ghost: null,
    };

    await mouseHover(point.x, point.y);
    await sleep(60);
    await mousePress(point.x, point.y);
    await sleep(260);

    const ghostAfterHold = await measureGhost();
    check("призрак станции появляется", Boolean(ghostAfterHold),
      ghostAfterHold ? "класс: " + ghostAfterHold.className : ".reorder-ghost не найден после удержания 260 мс");

    if (!ghostAfterHold) return;

    let cursorX = point.x;
    let cursorY = point.y;
    for (let step = 0; step < 5; step += 1) {
      cursorX += 20;
      cursorY += 6;
      await mouseMove(cursorX, cursorY);
    }
    firstDrag.cursorX = cursorX;
    firstDrag.cursorY = cursorY;

    await sleep(350);
    const rest = await waitGhostSettled(1500);
    firstDrag.ghost = rest;

    const offsets = anchorOffsets(rest, cursorX, cursorY, point.fractionX, point.fractionY);
    check("точка захвата 25%/50%",
      Boolean(rest) && Math.abs(offsets.dx) <= 6 && Math.abs(offsets.dy) <= 6,
      anchorDetail(rest, cursorX, cursorY, point.fractionX, point.fractionY, offsets, 6));

    if (rest) {
      const compact = rest.width < point.rect.width && rest.height < point.rect.height * 0.9;
      check("компактность карточки", compact,
        "карточка " + format(rest.width) + "×" + format(rest.height) +
        " px, строка " + format(point.rect.width) + "×" + format(point.rect.height) +
        " px; нужно width < " + format(point.rect.width) +
        " и height < " + format(point.rect.height * 0.9) + " px");
    } else {
      check("компактность карточки", false, "карточка исчезла до замера");
    }

    await releasePointer();
    await waitFor(CLEAN_DOM_EXPRESSION, 2000, 50);
  });

  // --- 2. Захват за правый низ (75% / 80%), лаг и возврат ---------------
  await stage("перетаскивание станции 75%/80%", async () => {
    const rowId = await firstStationId();
    const point = await stationGrabPoint(rowId, 0.75, 0.8);
    if (!point) throw new Error("не удалось навести указатель на правый нижний угол строки");

    await mouseHover(point.x, point.y);
    await sleep(60);
    await mousePress(point.x, point.y);
    await sleep(260);

    const ghostAfterHold = await measureGhost();
    check("призрак станции появляется повторно", Boolean(ghostAfterHold),
      ghostAfterHold ? "класс: " + ghostAfterHold.className : ".reorder-ghost не найден после удержания 260 мс");
    if (!ghostAfterHold) return;

    let cursorX = point.x;
    let cursorY = point.y;
    for (let step = 0; step < 5; step += 1) {
      cursorX += 20;
      cursorY += 8;
      await mouseMove(cursorX, cursorY);
    }

    // Карточка не должна отставать от курсора: якорь едет вместе с указателем.
    const moving = await measureGhost();
    const lag = anchorOffsets(moving, cursorX, cursorY, point.fractionX, point.fractionY);
    check("якорь не отрывается от курсора",
      Boolean(moving) && lag.distance <= 2,
      moving
        ? "отклонение точки захвата на скорости " + format(lag.distance) + " px (dx=" +
          format(lag.dx) + ", dy=" + format(lag.dy) + "); нужно ≤ 2 px"
        : ".reorder-ghost не найден во время движения");

    await sleep(400);
    const rest = await waitGhostSettled(1500);
    const settled = anchorOffsets(rest, cursorX, cursorY, point.fractionX, point.fractionY);
    check("возврат после остановки",
      Boolean(rest) && settled.distance < 6,
      rest
        ? "отклонение после остановки: " + format(settled.distance) + " px (dx=" +
          format(settled.dx) + ", dy=" + format(settled.dy) + "); нужно < 6 px"
        : ".reorder-ghost исчез после паузы");

    const centerDistance = rest
      ? Math.sqrt(Math.pow(rest.centerX - cursorX, 2) + Math.pow(rest.centerY - cursorY, 2))
      : Infinity;
    check("карточка не прыгает к центру курсора", Boolean(rest) && centerDistance > 12,
      rest
        ? "расстояние от центра карточки до курсора " + format(centerDistance) + " px; нужно > 12 px"
        : "карточка не найдена");

    check("точка захвата 75%/80%",
      Boolean(rest) && Math.abs(settled.dx) <= 6 && Math.abs(settled.dy) <= 6,
      anchorDetail(rest, cursorX, cursorY, point.fractionX, point.fractionY, settled, 6));

    if (firstDrag && firstDrag.ghost && rest) {
      const offsetA = {
        x: firstDrag.ghost.left - firstDrag.cursorX,
        y: firstDrag.ghost.top - firstDrag.cursorY,
      };
      const offsetB = {
        x: rest.left - cursorX,
        y: rest.top - cursorY,
      };
      const diffX = Math.abs(offsetA.x - offsetB.x);
      const diffY = Math.abs(offsetA.y - offsetB.y);
      const needX = 0.2 * Math.max(firstDrag.ghost.width, rest.width);
      const needY = 0.15 * Math.max(firstDrag.ghost.height, rest.height);
      check("точка привязки различается",
        diffX >= needX && diffY >= needY,
        "смещение ghost.left-cursor: слева-сверху " + format(offsetA.x) +
        ", справа-снизу " + format(offsetB.x) + " (разница " + format(diffX) +
        " px, нужно ≥ " + format(needX) + "); по Y разница " + format(diffY) +
        " px, нужно ≥ " + format(needY));
    } else {
      check("точка привязки различается", false,
        "нет двух пригодных замеров призрака для сравнения");
    }

    await releasePointer();
    await waitFor(CLEAN_DOM_EXPRESSION, 2000, 50);
  });

  // --- 3. Наклон: синтетический быстрый жест ----------------------------
  // Input.dispatchMouseEvent в headless идёт с большими паузами, поэтому
  // скорость указателя занижена и пружина наклона не успевает развернуться.
  // Здесь жест рассылается внутри страницы с шагом 16 мс — как живая рука.
  await stage("инерционный наклон на быстром жесте", async () => {
    await scrollToScene();
    const started = await evaluate(`(() => {
      const row = document.querySelector('#stations-list .station-row');
      if (!row) return null;
      const rect = row.getBoundingClientRect();
      window.__synthDrag = { x: rect.left + rect.width * 0.3, y: rect.top + rect.height * 0.55 };
      row.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, composed: true,
        clientX: window.__synthDrag.x, clientY: window.__synthDrag.y,
        pointerId: 7, pointerType: 'mouse', isPrimary: true,
        button: 0, buttons: 1,
      }));
      return window.__synthDrag;
    })()`);
    if (!started) {
      check("призрак для проверки наклона", false, "нет строки станции");
      check("инерционный наклон на скорости", false, "жест не начался");
      check("стороны карточки разворачиваются (rotateZ)", false, "жест не начался");
      return;
    }
    await sleep(300);
    check("призрак для проверки наклона", Boolean(await measureGhost()),
      "синтетический pointerdown, удержание 300 мс");

    await evaluate(`(async () => {
      let x = window.__synthDrag.x;
      let y = window.__synthDrag.y;
      for (let i = 0; i < 20; i += 1) {
        x += 24; y += 8;
        document.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, clientX: x, clientY: y,
          pointerId: 7, pointerType: 'mouse', isPrimary: true, buttons: 1,
        }));
        await new Promise((resolve) => setTimeout(resolve, 16));
      }
      return true;
    })()`);

    // Один принудительный кадр: в headless rAF без него почти не тикает.
    await cdp.send("Page.captureScreenshot", { format: "png" });
    const tilt = await measureGhostTilt();
    check("инерционный наклон на скорости",
      Boolean(tilt) && tilt.deg > 6,
      tilt
        ? "наклон " + format(tilt.deg) + "° после жеста 24 px/16 мс; нужно > 6°"
        : ".reorder-ghost не найден");
    check("стороны карточки разворачиваются (rotateZ)",
      Boolean(tilt) && Math.abs(tilt.m12) > 0.02,
      tilt ? "m12 = " + format(tilt.m12) + "; нужно |m12| > 0.02" : "transform не прочитан");

    await evaluate(`document.dispatchEvent(new PointerEvent('pointerup', {
      bubbles: true, pointerId: 7, pointerType: 'mouse',
    }))`);
    await waitFor(CLEAN_DOM_EXPRESSION, 2000, 50);
  });

  // --- 4. Подсветка группы и drop станции в группу ----------------------
  await stage("drop станции в группу", async () => {
    if (!secondGroupId) {
      check("подсветка группы при наведении", false, "в сторе нет второй группы");
      check("drop в группу: членство", false, "в сторе нет второй группы");
      check("drop в группу: выход из прежней группы", false, "в сторе нет второй группы");
      check("drop в группу: тост", false, "в сторе нет второй группы");
      return;
    }

    await scrollToScene();
    const layoutNow = await sceneLayout();
    if (!layoutNow.row || !layoutNow.group) {
      check("подсветка группы при наведении", false,
        "не видно строку станции или .group-card после прокрутки");
      return;
    }

    const point = await stationGrabPoint(stationId, 0.25, 0.5);
    if (!point) throw new Error("не удалось навести указатель на станцию " + stationId);

    const groupSelector = '.group-card[data-group-id="' + secondGroupId + '"]';
    const targetRect = await rectOf(groupSelector);
    if (!targetRect) throw new Error("не найдена карточка целевой группы " + secondGroupId);

    // Тост после drop должен быть новым — чистим ленту перед отпусканием.
    await evaluate(`(() => { const region = document.querySelector('#toast-region'); if (region) region.innerHTML = ''; return true; })()`);

    await mouseHover(point.x, point.y);
    await sleep(60);
    await mousePress(point.x, point.y);
    await sleep(260);

    const ghost = await measureGhost();
    if (!ghost) {
      check("подсветка группы при наведении", false,
        ".reorder-ghost не появился — перетаскивание не началось");
      return;
    }

    // Ведём указатель в центр карточки группы. Делаем несколько шагов, чтобы
    // обработчики наведения успели получить pointerover/pointerenter.
    const startX = point.x;
    const startY = point.y;
    for (let step = 1; step <= 8; step += 1) {
      const ratio = step / 8;
      await mouseMove(startX + (targetRect.centerX - startX) * ratio,
        startY + (targetRect.centerY - startY) * ratio);
      await sleep(30);
    }

    const highlighted = await waitFor(
      "Boolean(document.querySelector('.group-card.is-reorder-target')) && " +
      "document.body.classList.contains('is-reordering--over-group')",
      1500, 60
    );
    const highlightState = await evaluate(`(() => {
      const target = document.querySelector('.group-card.is-reorder-target');
      return {
        targetId: target ? target.dataset.groupId : '',
        targets: document.querySelectorAll('.group-card.is-reorder-target').length,
        overGroup: document.body.classList.contains('is-reordering--over-group'),
        bodyClasses: Array.prototype.slice.call(document.body.classList),
      };
    })()`);

    check("подсветка группы при наведении",
      highlightState.targets > 0 && highlightState.targetId === secondGroupId,
      "через 1.5 с: .group-card.is-reorder-target=" + highlightState.targets +
      " (id=" + (highlightState.targetId || "нет") + "), ожидалась группа " + secondGroupId +
      (highlighted ? "" : "; подсветка не появилась"));

    check("флаг body.is-reordering--over-group", highlightState.overGroup,
      "classList body: " + highlightState.bodyClasses.join(" "));

    await screenshot("over-group.png");
    await mouseRelease(targetRect.centerX, targetRect.centerY);
    await waitFor(CLEAN_DOM_EXPRESSION, 2500, 50);
    await sleep(350);

    const after = await evaluate(`(() => {
      const group = MR.store.getGroupOfStation(${JSON.stringify(stationId)});
      const previous = MR.store.getGroup(${JSON.stringify(firstGroupId)});
      const toasts = Array.prototype.map.call(
        document.querySelectorAll('#toast-region .toast'),
        (node) => String(node.textContent || '').trim()
      ).filter(Boolean);
      return {
        groupId: group ? group.id : '',
        groupName: group ? group.name : '',
        previousHas: previous ? previous.stationIds.indexOf(${JSON.stringify(stationId)}) !== -1 : false,
        previousName: previous ? previous.name : '',
        toasts: toasts,
      };
    })()`);

    check("drop в группу: членство", after.groupId === secondGroupId,
      "MR.store.getGroupOfStation(" + stationId + ") → " +
      (after.groupId || "нет") + (after.groupName ? " «" + after.groupName + "»" : "") +
      "; ожидалась группа " + secondGroupId);

    check("drop в группу: выход из прежней группы", after.previousHas === false,
      "в прежней группе «" + after.previousName + "» станция " +
      (after.previousHas ? "осталась" : "больше не числится"));

    const rejectionOnly = after.toasts.length > 0 && after.toasts.every(
      (text) => text.indexOf("задаётся группами") !== -1
    );
    check("drop в группу: тост", after.toasts.length > 0 && !rejectionOnly,
      after.toasts.length
        ? (rejectionOnly
          ? "появился только тост-отказ («" + after.toasts.join(" | ") + "»)"
          : "тост: " + after.toasts.join(" | "))
        : "после drop в #toast-region нет ни одного .toast");

    const highlightCleared = await evaluate(`(() => ({
      targets: document.querySelectorAll('.group-card.is-reorder-target').length,
      overGroup: document.body.classList.contains('is-reordering--over-group'),
    }))()`);
    check("подсветка группы снята после drop",
      highlightCleared.targets === 0 && !highlightCleared.overGroup,
      ".is-reorder-target=" + highlightCleared.targets +
      ", is-reordering--over-group=" + String(highlightCleared.overGroup));
  });

  // --- 4. Призрак папки и порядок групп --------------------------------
  await stage("перетаскивание группы", async () => {
    const groupIdsOrder = await evaluate("MR.store.state.groups.map((group) => group.id)");
    if (groupIdsOrder.length < 2) {
      check("призрак папки", false, "в сторе меньше двух групп");
      check("компактность папки", false, "в сторе меньше двух групп");
      check("язычок/иконка папки", false, "в сторе меньше двух групп");
      check("порядок групп изменился", false, "в сторе меньше двух групп");
      return;
    }

    // Прокручиваем к списку групп.
    await evaluate(`(() => {
      const list = document.querySelector('#groups-list');
      if (!list) return false;
      const top = list.getBoundingClientRect().top + window.scrollY;
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo({ top: Math.min(maxScroll, Math.max(0, top - 220)), behavior: 'instant' });
      return true;
    })()`);
    await sleep(400);

    const firstGroupId = groupIdsOrder[0];
    const point = await groupGrabPoint(firstGroupId, 0.3, 0.5);
    if (!point) throw new Error("не удалось навести указатель на первую карточку группы");

    const orderBefore = groupIdsOrder.join(",");

    await mouseHover(point.x, point.y);
    await sleep(60);
    await mousePress(point.x, point.y);
    await sleep(260);

    const ghostInfo = await evaluate(`(() => {
      const ghost = document.querySelector('.reorder-ghost--group');
      if (!ghost) return null;
      const box = ghost.getBoundingClientRect();
      const card = ghost.querySelector('.reorder-ghost__card') || ghost;
      const icon = ghost.querySelector(
        '.reorder-ghost__emoji, [class*="emoji"], [class*="icon"], ' +
        '[class*="tab"], [class*="tongue"], [class*="handle"], svg, img'
      );
      const pseudo = getComputedStyle(card, '::before');
      const tabContent = pseudo ? String(pseudo.content || '') : '';
      return {
        left: box.left, top: box.top, width: box.width, height: box.height,
        className: ghost.className,
        icon: Boolean(icon),
        iconText: icon ? String(icon.textContent || '').trim() : '',
        tab: Boolean(tabContent && tabContent !== 'none' && tabContent !== 'normal'),
        tabContent: tabContent,
      };
    })()`);

    check("призрак папки", Boolean(ghostInfo),
      ghostInfo ? "класс: " + ghostInfo.className : ".reorder-ghost--group не найден после удержания 260 мс");

    if (ghostInfo) {
      check("компактность папки", ghostInfo.width <= 260 && ghostInfo.height <= 90,
        "папка " + format(ghostInfo.width) + "×" + format(ghostInfo.height) +
        " px; нужно width ≤ 260 и height ≤ 90 px");

      check("язычок/иконка папки", ghostInfo.icon || ghostInfo.tab,
        "иконка: " + (ghostInfo.icon ? "да" + (ghostInfo.iconText ? " («" + ghostInfo.iconText + "»)" : "") : "нет") +
        ", язычок ::before: " + (ghostInfo.tab ? "да" : "нет") +
        (ghostInfo.tabContent ? " (content=" + ghostInfo.tabContent + ")" : ""));
    } else {
      check("компактность папки", false, "папка не найдена");
      check("язычок/иконка папки", false, "папка не найдена");
    }

    await screenshot("group-ghost.png");

    // Ведём первую группу к последней видимой карточке — порядок должен измениться.
    const lastRect = await evaluate(`(() => {
      const cards = Array.prototype.slice.call(document.querySelectorAll('#groups-list .group-card'));
      if (!cards.length) return null;
      const visible = cards.filter((node) => {
        const box = node.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= window.innerHeight;
      });
      const node = (visible.length > 1 ? visible[visible.length - 1] : cards[cards.length - 1]);
      const box = node.getBoundingClientRect();
      return {
        id: node.dataset.groupId,
        centerX: box.left + box.width / 2,
        centerY: box.top + box.height / 2,
        bottom: box.bottom,
      };
    })()`);
    if (!lastRect) throw new Error("в списке групп нет карточек");

    const startX = point.x;
    const startY = point.y;
    for (let step = 1; step <= 8; step += 1) {
      const ratio = step / 8;
      await mouseMove(startX + (lastRect.centerX - startX) * ratio,
        startY + (lastRect.centerY - startY) * ratio);
      await sleep(30);
    }
    await sleep(250);
    await mouseRelease(lastRect.centerX, lastRect.centerY);
    await waitFor(CLEAN_DOM_EXPRESSION, 2500, 50);

    // Порядок может обновиться на следующем кадре после drop.
    await waitFor(
      "MR.store.state.groups.map((group) => group.id).join(',') !== " +
      JSON.stringify(orderBefore),
      2000, 100
    );
    const orderAfter = await evaluate("MR.store.state.groups.map((group) => group.id).join(',')");
    check("порядок групп изменился", orderAfter !== orderBefore,
      "до: [" + orderBefore + "], после: [" + orderAfter + "]");
  });

  // --- 4.5. Перестановка станций без «прыжков» соседей -------------------
  await stage("перестановка станции без фьюзов", async () => {
    if (!firstGroupId) {
      check("в группе минимум три станции", false, "нет группы для перестановки");
      return;
    }

    await evaluate(`(() => {
      const group = MR.store.getGroup(${JSON.stringify(firstGroupId)});
      if (!group) return false;
      const extra = MR.store.state.stations.filter(
        (station) => group.stationIds.indexOf(station.id) === -1
      ).slice(0, 2);
      extra.forEach((station) => MR.store.assignStationToGroup(station.id, group.id));
      MR.store.setView('stations');
      MR.store.setFilters({
        groupId: group.id, favoritesOnly: false, workingOnly: false,
        recentOnly: false, query: '',
      });
      return true;
    })()`);
    await sleep(700);

    await evaluate(`(() => {
      const rows = document.querySelectorAll('#stations-list .station-row');
      if (rows.length > 2) rows[2].scrollIntoView({ block: 'center' });
      return true;
    })()`);
    await sleep(350);

    const beforeOrder = await evaluate(`Array.prototype.map.call(
      document.querySelectorAll('#stations-list .station-row'),
      (row) => row.dataset.stationId
    )`);
    check("в группе минимум три станции", beforeOrder.length >= 3,
      "строк: " + beforeOrder.length + " (" + beforeOrder.join(", ") + ")");
    if (beforeOrder.length < 3) return;

    // Ведём первую строку к третьему слоту и останавливаем указатель.
    const point = await stationGrabPoint(beforeOrder[0], 0.25, 0.5);
    const target = await stationGrabPoint(beforeOrder[2], 0.5, 0.5);
    if (!point || !target) {
      check("щель не перескакивает при остановке", false, "нет строк для перетаскивания");
      return;
    }

    await mouseHover(point.x, point.y);
    await sleep(60);
    await mousePress(point.x, point.y);
    await sleep(260);

    const startX = point.x;
    const startY = point.y;
    for (let step = 1; step <= 6; step += 1) {
      await mouseMove(startX + (target.x - startX) * (step / 6),
        startY + (target.y - startY) * (step / 6));
      await sleep(25);
    }
    await mouseMove(target.x, target.y);
    await sleep(120);

    const gapSlot = () => evaluate(`(() => {
      const gap = document.querySelector('#stations-list .reorder-gap');
      if (!gap) return -1;
      const gapTop = gap.getBoundingClientRect().top;
      const rows = Array.prototype.slice.call(
        document.querySelectorAll('#stations-list .station-row')
      );
      let slot = 0;
      for (const row of rows) {
        if (row.classList.contains('is-dragging')) continue;
        if (row.getBoundingClientRect().bottom <= gapTop + 1) slot += 1;
      }
      return slot;
    })()`);

    const slots = [];
    for (let i = 0; i < 7; i += 1) {
      slots.push(await gapSlot());
      await sleep(100);
    }
    const stable = slots[0] >= 0 && slots.every((value) => value === slots[0]);
    check("щель не перескакивает при остановке", stable,
      "слоты щели под неподвижным указателем: [" + slots.join(", ") +
      "]; ожидался один и тот же слот");

    const expectedOrder = [beforeOrder[1], beforeOrder[2], beforeOrder[0]]
      .concat(beforeOrder.slice(3));

    // Слушаем pointerup на window (всплытие после обработчика document):
    // к этому моменту список уже должен быть перерисован в новый порядок,
    // иначе браузер успевает показать кадр отката.
    await evaluate(`(() => {
      window.__mrOrderAtPointerUp = null;
      window.__mrPointerUpProbe = function () {
        window.__mrOrderAtPointerUp = Array.prototype.map.call(
          document.querySelectorAll('#stations-list .station-row'),
          (row) => row.dataset.stationId
        ).join(',');
        window.removeEventListener('pointerup', window.__mrPointerUpProbe, false);
      };
      window.addEventListener('pointerup', window.__mrPointerUpProbe, false);
      return true;
    })()`);

    await releasePointer();
    await waitFor(CLEAN_DOM_EXPRESSION, 2000, 50);
    await sleep(120);

    const afterOrder = await evaluate(`Array.prototype.map.call(
      document.querySelectorAll('#stations-list .station-row'),
      (row) => row.dataset.stationId
    ).join(',')`);
    const atPointerUp = await evaluate("window.__mrOrderAtPointerUp || ''");
    const expectedJoined = expectedOrder.join(",");

    check("drop ставит станцию в целевой слот", afterOrder === expectedJoined,
      "ожидалось [" + expectedJoined + "], получено [" + afterOrder + "]");
    check("порядок обновляется без кадра отката", atPointerUp === expectedJoined,
      "в момент pointerup: [" + atPointerUp + "]; ожидалось [" + expectedJoined + "]");
  });

  // --- 4.6. То же плиткой: цель — слот под указателем -------------------
  await stage("перестановка плиткой без фьюзов", async () => {
    await evaluate("(() => { MR.store.setStationView('grid'); return true; })()");
    await sleep(650);
    await evaluate(`(() => {
      const list = document.querySelector('#stations-list');
      if (list) list.scrollIntoView({ block: 'center' });
      return true;
    })()`);
    await sleep(300);

    const beforeOrder = await evaluate(`Array.prototype.map.call(
      document.querySelectorAll('#stations-list .station-row'),
      (row) => row.dataset.stationId
    )`);
    check("в плитке минимум три станции", beforeOrder.length >= 3,
      "плиток: " + beforeOrder.length + " (" + beforeOrder.join(", ") + ")");
    if (beforeOrder.length < 3) return;

    const point = await stationGrabPoint(beforeOrder[0], 0.3, 0.5);
    const target = await stationGrabPoint(beforeOrder[2], 0.5, 0.5);
    if (!point || !target) {
      check("щель плитки не перескакивает", false, "нет плиток для перетаскивания");
      return;
    }

    await mouseHover(point.x, point.y);
    await sleep(60);
    await mousePress(point.x, point.y);
    await sleep(260);

    const startX = point.x;
    const startY = point.y;
    for (let step = 1; step <= 6; step += 1) {
      await mouseMove(startX + (target.x - startX) * (step / 6),
        startY + (target.y - startY) * (step / 6));
      await sleep(25);
    }
    await mouseMove(target.x, target.y);
    await sleep(120);

    const gapSlot = () => evaluate(`(() => {
      const list = document.querySelector('#stations-list');
      if (!list) return -1;
      const gap = list.querySelector('.reorder-gap');
      if (!gap) return -1;
      let slot = 0;
      for (const child of list.children) {
        if (child === gap) return slot;
        if (child.classList && child.classList.contains('station-row') &&
            !child.classList.contains('is-dragging')) slot += 1;
      }
      return -1;
    })()`);

    const slots = [];
    for (let i = 0; i < 7; i += 1) {
      slots.push(await gapSlot());
      await sleep(100);
    }
    const stable = slots[0] >= 0 && slots.every((value) => value === slots[0]);
    check("щель плитки не перескакивает", stable,
      "слоты щели плитки под неподвижным указателем: [" + slots.join(", ") +
      "]; ожидался один и тот же слот");

    const expectedOrder = [beforeOrder[1], beforeOrder[2], beforeOrder[0]]
      .concat(beforeOrder.slice(3));
    const expectedJoined = expectedOrder.join(",");

    await evaluate(`(() => {
      window.__mrGridOrderAtPointerUp = null;
      window.__mrGridPointerUpProbe = function () {
        window.__mrGridOrderAtPointerUp = Array.prototype.map.call(
          document.querySelectorAll('#stations-list .station-row'),
          (row) => row.dataset.stationId
        ).join(',');
        window.removeEventListener('pointerup', window.__mrGridPointerUpProbe, false);
      };
      window.addEventListener('pointerup', window.__mrGridPointerUpProbe, false);
      return true;
    })()`);

    await releasePointer();
    await waitFor(CLEAN_DOM_EXPRESSION, 2000, 50);
    await sleep(120);

    const afterOrder = await evaluate(`Array.prototype.map.call(
      document.querySelectorAll('#stations-list .station-row'),
      (row) => row.dataset.stationId
    ).join(',')`);
    const atPointerUp = await evaluate("window.__mrGridOrderAtPointerUp || ''");
    check("drop плитки ставит станцию в целевой слот", afterOrder === expectedJoined,
      "ожидалось [" + expectedJoined + "], получено [" + afterOrder + "]");
    check("плитка обновляется без кадра отката", atPointerUp === expectedJoined,
      "в момент pointerup: [" + atPointerUp + "]; ожидалось [" + expectedJoined + "]");

    await evaluate("(() => { MR.store.setStationView('list'); return true; })()");
    await sleep(400);
  });

  // --- 5. Скриншоты стиля: обычная карточка внутри группы --------------
  await stage("скриншоты стиля (тёмная тема)", async () => {
    // В «Все станции» drop запрещён, поэтому для скриншота стиля включаем
    // фильтр группы: там карточка показывается в обычном, а не denied-виде.
    if (firstGroupId) {
      await evaluate(`MR.store.setFilters({ groupId: ${JSON.stringify(firstGroupId)} })`);
      await sleep(650);
    }

    const scrollToRow = async () => {
      await evaluate(`(() => {
        const row = document.querySelector('#stations-list .station-row');
        if (row) row.scrollIntoView({ block: 'center' });
        return true;
      })()`);
      await sleep(400);
    };

    await scrollToRow();
    let rowId = await firstStationId();
    let point = await stationGrabPoint(rowId, 0.25, 0.5);
    if (!point) throw new Error("строка станции не видна для скриншота");

    let ghost = await startStationDrag(point);
    check("призрак для drag-station.png", Boolean(ghost),
      ghost ? "класс: " + ghost.className : ".reorder-ghost не найден для скриншота");
    const darkTheme = await evaluate("document.documentElement.dataset.theme");
    for (let step = 0; step < 5; step += 1) {
      await mouseMove(point.x + 20 * (step + 1), point.y + 6 * (step + 1));
    }
    await sleep(220);
    await screenshot("drag-station.png");
    await releasePointer();
    await waitFor(CLEAN_DOM_EXPRESSION, 2000, 50);

    // Светлая тема.
    await evaluate("MR.store.setTheme ? MR.store.setTheme('light') : (document.documentElement.dataset.theme = 'light')");
    await sleep(450);
    const theme = await evaluate("document.documentElement.dataset.theme");
    check("светлая тема включена", theme === "light", "data-theme=\"" + theme + "\"");
    check("drag-station.png на тёмной теме", darkTheme === "dark", "тема при съёмке: \"" + darkTheme + "\"");

    await scrollToRow();
    rowId = await firstStationId();
    point = await stationGrabPoint(rowId, 0.25, 0.5);
    if (!point) throw new Error("строка станции не видна в светлой теме");
    ghost = await startStationDrag(point);
    check("призрак для drag-station-light.png", Boolean(ghost),
      ghost ? "класс: " + ghost.className : ".reorder-ghost не найден для скриншота");
    for (let step = 0; step < 5; step += 1) {
      await mouseMove(point.x + 20 * (step + 1), point.y + 6 * (step + 1));
    }
    await sleep(220);
    await screenshot("drag-station-light.png");
    await releasePointer();
    await waitFor(CLEAN_DOM_EXPRESSION, 2000, 50);

    await evaluate("MR.store.setTheme ? MR.store.setTheme('dark') : (document.documentElement.dataset.theme = 'dark')");
    await sleep(350);
  });

  // --- 6. Мобильная ширина 390px ---------------------------------------
  await stage("скриншот мобильной ширины", async () => {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390, height: 844, deviceScaleFactor: 1, mobile: true,
    });
    await sleep(700);
    await evaluate(`(() => {
      const row = document.querySelector('#stations-list .station-row');
      if (row) row.scrollIntoView({ block: 'center' });
      return true;
    })()`);
    await sleep(450);

    const viewport = await evaluate("[window.innerWidth, window.innerHeight]");
    check("мобильная ширина 390px", viewport[0] === 390,
      "viewport=" + viewport.join("×") + ", ожидалось 390×844");

    const rowId = await firstStationId();
    const point = await stationGrabPoint(rowId, 0.25, 0.5);
    if (!point) throw new Error("строка станции не видна на мобильной ширине");

    const ghost = await startStationDrag(point);
    check("призрак на мобильной ширине", Boolean(ghost),
      ghost ? "класс: " + ghost.className + ", " + format(ghost.width) + "×" + format(ghost.height) + " px"
        : ".reorder-ghost не найден на 390px");
    for (let step = 0; step < 4; step += 1) {
      await mouseMove(point.x + 20 * (step + 1), point.y + 6 * (step + 1));
    }
    await sleep(180);
    await screenshot("drag-mobile.png");
    await releasePointer();
    await waitFor(CLEAN_DOM_EXPRESSION, 2000, 50);

    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await sleep(500);
    await evaluate(`(() => {
      if (MR.store.clearFilters) MR.store.clearFilters();
      window.scrollTo({ top: 0, behavior: 'instant' });
      return true;
    })()`);
    await sleep(300);
  });

  // --- 7. Наличие скриншотов -------------------------------------------
  const expectedShots = [
    "drag-station.png",
    "drag-station-light.png",
    "drag-mobile.png",
    "over-group.png",
    "group-ghost.png",
  ];
  const missingShots = expectedShots.filter((name) => {
    try {
      return fs.statSync(path.join(shotsDir, name)).size < 1000;
    } catch (error) {
      return true;
    }
  });
  check("скриншоты созданы", missingShots.length === 0,
    missingShots.length
      ? "нет/пустые: " + missingShots.join(", ") + " в " + shotsDir
      : expectedShots.length + " файлов в " + shotsDir);

  // --- 8. После всех отпусканий DOM и body должны быть чистыми ----------
  const cleaned = await cleanupState();
  check("очистка DOM после жестов",
    cleaned.ghosts === 0 && cleaned.gaps === 0 && !cleaned.reordering,
    "ghost=" + cleaned.ghosts + ", gap=" + cleaned.gaps +
    ", .is-dragging=" + cleaned.draggingNodes +
    ", body=[" + cleaned.bodyClasses.join(" ") + "]" +
    ", viewport=" + cleaned.viewport.join("×") + ", тема=" + cleaned.theme);
}

/* --------------------------------------------------------------------------
   Точка входа
   -------------------------------------------------------------------------- */

async function resolveEndpoint(raw) {
  let endpoint = raw;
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
  return endpoint;
}

async function main() {
  try {
    const endpoint = await resolveEndpoint(wsEndpoint);
    ws = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("Не удалось открыть WebSocket: " + endpoint)), { once: true });
    });

    cdp = new CDP(ws);
    await cdp.send("Runtime.enable");
    await cdp.send("Page.enable");
    await cdp.send("Log.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
    });

    await cdp.send("Page.navigate", { url: pageUrl });
    const loaded = await waitFor(
      "document.readyState === 'complete' && !!window.MR && " +
      "document.querySelectorAll('#stations-list .station-row').length > 0",
      20000, 150
    );
    check("загрузка страницы", loaded,
      loaded
        ? "URL: " + pageUrl + ", строк станций: " +
          (await evaluate("document.querySelectorAll('#stations-list .station-row').length"))
        : "страница не загрузилась за 20 с (нет #stations-list .station-row)");

    if (!loaded) throw new Error("страница не загрузилась");
    // В base.css включён smooth scroll: пока страница «доезжает», координаты
    // карточек уезжают и замеры якоря/цели становятся нестабильными.
    await evaluate("document.documentElement.style.scrollBehavior = 'auto'; true");
    await sleep(500);

    await runScenarios();
  } catch (error) {
    check("выполнение сценария", false, "Исключение: " + ((error && error.message) || String(error)));
    console.error("[drag-visual] " + ((error && error.stack) || error));
  } finally {
    // Гасим возможный незавершённый жест и закрываем соединение.
    try {
      if (cdp) {
        await releasePointer();
        await cancelDragIfNeeded();
      }
    } catch (error) {
      // ignore
    }

    check("ошибки консоли", consoleErrors.length === 0,
      consoleErrors.length ? consoleErrors.join(" | ") : "console.error не зафиксировано");
    check("исключения страницы", exceptions.length === 0,
      exceptions.length ? exceptions.join(" | ") : "исключений нет");

    const report = {
      ok: checks.length > 0 && checks.every((item) => item.ok) &&
        consoleErrors.length === 0 && exceptions.length === 0,
      checks: checks,
      consoleErrors: consoleErrors,
      exceptions: exceptions,
    };

    const failed = checks.filter((item) => !item.ok);
    console.error(
      "[drag-visual] " + (checks.length - failed.length) + "/" + checks.length +
      " проверок пройдено; consoleErrors=" + consoleErrors.length +
      "; exceptions=" + exceptions.length + "; скриншоты: " + shotsDir
    );
    if (failed.length) {
      console.error("[drag-visual] упали: " + failed.map((item) => item.name).join(", "));
    }

    console.log(JSON.stringify(report, null, 2));

    try {
      if (ws) ws.close();
    } catch (error) {
      // ignore
    }

    // Браузер не закрываем: им управляет вызывающая сторона, а endpoint может
    // быть передан от уже запущенного Chrome (в отличие от browser-smoke.js).
    process.exit(report.ok ? 0 : 1);
  }
}

main();
