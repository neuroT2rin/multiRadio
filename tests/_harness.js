/**
 * tests/_harness.js — общий мини-harness для поведенческих тестов MultiRadio
 * без браузера и без внешних зависимостей (только Node).
 *
 * Что даёт:
 *   installGlobals({ html? }) — поднимает окружение браузерной страницы:
 *     global.window === global, FakeDocument/FakeNode, фейковый localStorage,
 *     управляемые таймеры (setTimeout/setInterval/rAF/performance.now),
 *     глобальная шина window.addEventListener (storage, resize, ...).
 *     `html` — разметка внутри <body> (содержимое index.html или его фрагмент);
 *     без `html` документ содержит голый <html><body></body></html>.
 *     Сам по себе MR не сбрасывает: перед «перезагрузкой» страницы тест
 *     удаляет global.MR и грузит модули заново ({ fresh: true }).
 *   createNode(tag, props) — создаёт узел вне документа (props: id, class,
 *     className, dataset, attrs, text, on<Event> — как dom.el).
 *   createStorage() — независимый фейковый localStorage (Map под капотом).
 *   loadModules([...]) — подключает настоящие js-модули из корня репозитория
 *     в переданном порядке (пути относительно корня). Повторный вызов с теми
 *     же файлами переиспользует кэш require; чтобы перечитать модуль
 *     заново (например, после «reload»), предварительно вызовите
 *     loadModules.fresh(file) или loadModules(list, { fresh: true }).
 *   flushTimers(ms?) — выполняет созревшие таймеры в хронологическом порядке.
 *     Без аргумента — только то, что уже наступило; с числом — дополнительно
 *     прокручивает время вперёд на `ms` и выполняет всё по пути (debounce
 *     store.save() = 300 мс, rAF = 16 мс). Возвращает число срабатываний.
 *   spy(obj, method) — обёртка метода счётчиком вызовов (calls/count/restore).
 *   countListeners(store, events) — счётчик живых подписок стора по событиям
 *     (обёртка store.on/off; снимается до init, если нужен полный baseline).
 *   fakeTimers() — фасад управляемых таймеров текущего окружения.
 *   mountRealPult(options?) — настоящее приложение по разметке index.html:
 *     модули в порядке <script> (кроме main.js), store.init(), тосты/модалки/
 *     команды/виды и MR.pult.init(); MR.layouts.init() вызывает тест.
 *
 * Контракт: harness НЕ вызывает MR.*.init() и не знает о приложении —
 * это делает тест. FakeNode/FakeDocument намеренно минимальны: достаточно
 * для querySelector(All) с `#id`, `.class`, `[attr]`, `[attr="v"]`, `tag`,
 * `:not(...)` и комбинатором `>`, а также для createElement /
 * createDocumentFragment / createComment / getElementById /
 * addEventListener / dispatchEvent.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SVG_NS = "http://www.w3.org/2000/svg";

/* --------------------------------------------------------------------------
   Фейковое хранилище
   -------------------------------------------------------------------------- */

function createStorage() {
  const map = new Map();
  return {
    getItem(key) {
      key = String(key);
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
    key(index) {
      return Array.from(map.keys())[index] || null;
    },
    get length() {
      return map.size;
    },
    get size() {
      return map.size;
    },
  };
}

/* --------------------------------------------------------------------------
   Управляемые таймеры
   -------------------------------------------------------------------------- */

function createTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();

  function schedule(fn, delay, args, interval) {
    const id = nextId;
    nextId += 1;
    const wait = Math.max(0, Number(delay) || 0);
    timers.set(id, { id, fn, args, at: now + wait, interval: interval ? Math.max(1, wait) : 0 });
    return id;
  }

  function clear(id) {
    timers.delete(id);
  }

  function nextDue(limit) {
    let best = null;
    timers.forEach(function (timer) {
      if (limit !== undefined && timer.at > limit) return;
      if (!best || timer.at < best.at || (timer.at === best.at && timer.id < best.id)) best = timer;
    });
    return best;
  }

  /**
   * Выполняет таймеры, чьё время <= now + ms (по умолчанию ms = 0 — только
   * уже созревшие), в хронологическом порядке. Интервалы перепланируются.
   */
  function flush(ms) {
    const limit = now + (ms === undefined ? 0 : Math.max(0, Number(ms) || 0));
    let fired = 0;
    let guard = 0;
    for (;;) {
      const timer = nextDue(limit);
      if (!timer) break;
      guard += 1;
      if (guard > 100000) throw new Error("flushTimers: слишком много срабатываний подряд");
      if (timer.at > now) now = timer.at;
      if (timer.interval) {
        timer.at = now + timer.interval;
      } else {
        timers.delete(timer.id);
      }
      fired += 1;
      timer.fn.apply(null, timer.args || []);
    }
    if (limit > now) now = limit;
    return fired;
  }

  return {
    now: function () { return now; },
    setTimeout: function (fn, delay) { return schedule(fn, delay, Array.prototype.slice.call(arguments, 2), false); },
    setInterval: function (fn, delay) { return schedule(fn, delay, Array.prototype.slice.call(arguments, 2), true); },
    clear: clear,
    flush: flush,
    peek: function (id) { return timers.get(id) || null; },
    pending: function () { return timers.size; },
  };
}

/* --------------------------------------------------------------------------
   Селекторы: разбор и сопоставление
   -------------------------------------------------------------------------- */

function camelToKebab(name) {
  return String(name).replace(/[A-Z]/g, function (ch) { return "-" + ch.toLowerCase(); });
}

function parseCompound(text) {
  const compound = { tag: null, ids: [], classes: [], attrs: [], nots: [] };
  let rest = String(text || "").trim();
  while (rest.length) {
    if (/^[\s>+]/.test(rest)) break; // конец компаунда — комбинатор
    let match;
    if (rest[0] === "#") {
      match = /^#([\w-]+)/.exec(rest);
      if (!match) return null;
      compound.ids.push(match[1]);
      rest = rest.slice(match[0].length);
    } else if (rest[0] === ".") {
      match = /^\.([\w-]+)/.exec(rest);
      if (!match) return null;
      compound.classes.push(match[1]);
      rest = rest.slice(match[0].length);
    } else if (rest[0] === "[") {
      let end = -1;
      let quote = null;
      for (let i = 1; i < rest.length; i += 1) {
        const ch = rest[i];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === "\"" || ch === "'") {
          quote = ch;
        } else if (ch === "]") {
          end = i;
          break;
        }
      }
      if (end === -1) return null;
      const body = rest.slice(1, end).trim();
      const attr = /^([\w:-]+)(?:\s*(~?[\^*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?$/.exec(body);
      if (!attr) return null;
      compound.attrs.push({
        name: attr[1].toLowerCase(),
        op: attr[2] || null,
        value: attr[3] !== undefined ? attr[3] : (attr[4] !== undefined ? attr[4] : attr[5]),
      });
      rest = rest.slice(end + 1);
    } else if (rest[0] === ":") {
      match = /^:not\(/.exec(rest);
      if (!match) return null;
      let depth = 0;
      let end = -1;
      for (let i = match[0].length - 1; i < rest.length; i += 1) {
        if (rest[i] === "(") depth += 1;
        else if (rest[i] === ")") {
          depth -= 1;
          if (depth === 0) { end = i; break; }
        }
      }
      if (end === -1) return null;
      const inner = parseList(rest.slice(match[0].length, end));
      if (!inner) return null;
      compound.nots.push(inner);
      rest = rest.slice(end + 1);
    } else if (/^[a-zA-Z*]/.test(rest)) {
      match = /^([a-zA-Z][\w-]*|\*)/.exec(rest);
      compound.tag = match[1].toUpperCase();
      rest = rest.slice(match[0].length);
    } else {
      return null;
    }
  }
  return compound;
}

/** Селектор → список альтернатив; альтернатива — цепочка {compound, combinator}. */
function parseList(selector) {
  const alternatives = [];
  String(selector).split(",").forEach(function (part) {
    const source = part.trim();
    if (!source) return;
    const chain = [];
    let rest = source;
    let combinator = null;
    while (rest.length) {
      rest = rest.replace(/^\s+/, "");
      if (!rest.length) break;
      const compound = parseCompound(rest);
      if (!compound) throw new SyntaxError("_harness: неподдерживаемый селектор «" + part + "»");
      chain.push({ compound, combinator });
      rest = rest.slice(compoundEnd(rest));
      const sep = /^\s*([>+])\s*/.exec(rest);
      if (sep) {
        combinator = sep[1];
        rest = rest.slice(sep[0].length);
      } else {
        combinator = " ";
      }
    }
    if (chain.length) alternatives.push(chain);
  });
  return alternatives;
}

function compoundEnd(text) {
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/[\s>+]/.test(ch)) break;
    if (ch === "[") {
      let quote = null;
      i += 1;
      while (i < text.length) {
        if (quote) {
          if (text[i] === quote) quote = null;
        } else if (text[i] === "\"" || text[i] === "'") quote = text[i];
        else if (text[i] === "]") { i += 1; break; }
        i += 1;
      }
    } else if (ch === ":" && text.slice(i, i + 5) === ":not(") {
      let depth = 0;
      i += 4;
      while (i < text.length) {
        if (text[i] === "(") depth += 1;
        else if (text[i] === ")") { depth -= 1; if (depth === 0) { i += 1; break; } }
        i += 1;
      }
    } else {
      i += 1;
    }
  }
  return i;
}

function matchesCompound(node, compound) {
  if (!node || !node.tagName || node.nodeType !== 1) return false;
  if (compound.tag && compound.tag !== "*" && node.tagName !== compound.tag) return false;
  for (let i = 0; i < compound.ids.length; i += 1) {
    if (node.getAttribute("id") !== compound.ids[i]) return false;
  }
  for (let i = 0; i < compound.classes.length; i += 1) {
    if (!node.classList.contains(compound.classes[i])) return false;
  }
  for (let i = 0; i < compound.attrs.length; i += 1) {
    const spec = compound.attrs[i];
    const value = node.getAttribute(spec.name);
    if (value === null) return false;
    if (!spec.op) continue;
    const wanted = spec.value === undefined ? "" : String(spec.value);
    if (spec.op === "=" && value !== wanted) return false;
    if (spec.op === "~=" && value.split(/\s+/).indexOf(wanted) === -1) return false;
    if (spec.op === "*=" && value.indexOf(wanted) === -1) return false;
    if (spec.op === "^=" && value.indexOf(wanted) !== 0) return false;
    if (spec.op === "$=" && (wanted.length > value.length || value.slice(-wanted.length) !== wanted)) return false;
  }
  for (let i = 0; i < compound.nots.length; i += 1) {
    // nots[i] — список альтернатив :not(...); совпала любая → элемент не подходит.
    const alternatives = compound.nots[i];
    if (alternatives.some(function (chain) { return matchesChain(node, chain); })) return false;
  }
  return true;
}

function matchesChain(node, chain) {
  let index = chain.length - 1;
  if (!matchesCompound(node, chain[index].compound)) return false;
  let current = node;
  while (index > 0) {
    const combinator = chain[index].combinator;
    index -= 1;
    if (combinator === ">") {
      current = current.parentNode;
      if (!current || current.nodeType !== 1 || !matchesCompound(current, chain[index].compound)) return false;
    } else if (combinator === "+") {
      current = current.previousSibling;
      while (current && current.nodeType !== 1) current = current.previousSibling;
      if (!current || !matchesCompound(current, chain[index].compound)) return false;
    } else {
      let parent = current.parentNode;
      let found = null;
      while (parent && parent.nodeType === 1) {
        if (matchesCompound(parent, chain[index].compound)) { found = parent; break; }
        parent = parent.parentNode;
      }
      if (!found) return false;
      current = found;
    }
  }
  return true;
}

function matchesSelector(node, selector) {
  return parseList(selector).some(function (chain) { return matchesChain(node, chain); });
}

/* --------------------------------------------------------------------------
   FakeNode / FakeDocument
   -------------------------------------------------------------------------- */

class ClassList {
  constructor(node) {
    this.node = node;
    this.set = new Set();
    this._sync();
  }
  _sync() {
    this.set.clear();
    const raw = this.node.getAttribute("class");
    if (raw) String(raw).split(/\s+/).filter(Boolean).forEach((name) => this.set.add(name));
  }
  _store() {
    this.node.attrs["class"] = Array.from(this.set).join(" ");
  }
  add(...names) {
    names.forEach((name) => this.set.add(String(name)));
    this._store();
  }
  remove(...names) {
    names.forEach((name) => this.set.delete(String(name)));
    this._store();
  }
  toggle(name, force) {
    name = String(name);
    const has = this.set.has(name);
    const next = force === undefined ? !has : Boolean(force);
    if (next) this.set.add(name); else this.set.delete(name);
    this._store();
    return next;
  }
  contains(name) {
    return this.set.has(String(name));
  }
  get length() {
    return this.set.size;
  }
}

function createStyle() {
  const props = {};
  const api = {
    setProperty(name, value) { props[String(name)] = String(value); },
    removeProperty(name) { delete props[String(name)]; },
    getPropertyValue(name) { return props[String(name)] || ""; },
  };
  // Ссылка на сами свойства для cloneNode(): non-enumerable, чтобы не
  // попадать в перечисление inline-стилей.
  Object.defineProperty(api, "__props", { value: props });
  return new Proxy(api, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return props[String(prop)] || "";
    },
    set(target, prop, value) {
      if (prop in target) return true;
      props[String(prop)] = String(value);
      return true;
    },
  });
}

const BOOLEAN_ATTRS = new Set(["hidden", "disabled", "inert", "checked", "selected", "open"]);

class FakeNode {
  constructor(tagName, props) {
    const tag = String(tagName || "div");
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.localName = tag.toLowerCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this._listeners = {};
    this._text = "";
    this.classList = new ClassList(this);
    this.style = createStyle();
    this.hidden = false;
    this.disabled = false;
    this.inert = false;
    this.checked = false;
    this.selected = false;
    this.value = "";
    this.type = "";
    this.title = "";
    this.tabIndex = 0;
    this.offsetParent = this;
    this.offsetWidth = 320;
    this.offsetHeight = 240;
    const self = this;
    this.dataset = new Proxy({}, {
      get(target, prop) {
        if (typeof prop !== "string") return undefined;
        if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop];
        const value = self.getAttribute("data-" + camelToKebab(prop));
        return value === null ? undefined : value;
      },
      set(target, prop, value) {
        target[prop] = value;
        self.setAttribute("data-" + camelToKebab(prop), value == null ? "" : String(value));
        return true;
      },
      deleteProperty(target, prop) {
        delete target[prop];
        self.removeAttribute("data-" + camelToKebab(prop));
        return true;
      },
      has(target, prop) {
        return typeof prop === "string" &&
          (Object.prototype.hasOwnProperty.call(target, prop) || self.getAttribute("data-" + camelToKebab(prop)) !== null);
      },
      ownKeys(target) {
        return Object.keys(target);
      },
    });
    if (props) this._applyProps(props);
  }

  _applyProps(props) {
    const node = this;
    Object.keys(props || {}).forEach(function (key) {
      const value = props[key];
      if (value === undefined || value === null || value === false) return;
      if (key === "class" || key === "className") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (key === "dataset") Object.assign(node.dataset, value);
      else if (key === "attrs") {
        Object.keys(value).forEach(function (name) { node.setAttribute(name, value[name]); });
      } else if (key === "style" && typeof value === "object") {
        Object.keys(value).forEach(function (name) { node.style[name] = value[name]; });
      } else if (key.slice(0, 2) === "on" && typeof value === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === "children" && Array.isArray(value)) {
        value.forEach(function (child) { if (child) node.appendChild(child); });
      } else {
        node[key] = value;
      }
    });
    return this;
  }

  get ownerDocument() {
    return this._doc || null;
  }
  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
  get nextSibling() {
    const parent = this.parentNode;
    if (!parent || !Array.isArray(parent.children)) return null;
    const index = parent.children.indexOf(this);
    return index === -1 ? null : (parent.children[index + 1] || null);
  }
  get previousSibling() {
    const parent = this.parentNode;
    if (!parent || !Array.isArray(parent.children)) return null;
    const index = parent.children.indexOf(this);
    return index <= 0 ? null : parent.children[index - 1];
  }
  get firstChild() {
    return this.children[0] || null;
  }
  get lastChild() {
    return this.children[this.children.length - 1] || null;
  }

  get id() {
    return this.getAttribute("id") || "";
  }
  set id(value) {
    this.setAttribute("id", value);
  }
  get className() {
    return Array.from(this.classList.set).join(" ");
  }
  set className(value) {
    this.attrs["class"] = String(value == null ? "" : value).split(/\s+/).filter(Boolean).join(" ");
    this.classList._sync();
  }

  get textContent() {
    if (this.children.length) {
      return this.children.map(function (child) { return child.textContent; }).join("");
    }
    return this._text;
  }
  set textContent(value) {
    const text = value == null ? "" : String(value);
    this.children.forEach(function (child) { child.parentNode = null; });
    this.children = [];
    this._text = text;
  }

  get innerHTML() {
    return this._innerHTML || "";
  }
  set innerHTML(value) {
    // Хватает для статичных SVG-иконок и очистки контейнеров (el.innerHTML = "").
    this.children.forEach(function (child) { child.parentNode = null; });
    this.children = [];
    this._text = "";
    this._innerHTML = String(value == null ? "" : value);
  }

  appendChild(node) {
    if (!node) return node;
    if (node.nodeType === 11 || node.__isFragment) {
      node.children.slice().forEach((child) => this.appendChild(child));
      node.children = [];
      return node;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    if (node._doc === undefined || !node._doc) node._doc = this._doc || null;
    this.children.push(node);
    return node;
  }
  insertBefore(node, ref) {
    if (!ref) return this.appendChild(node);
    if (node.nodeType === 11 || node.__isFragment) {
      node.children.slice().forEach((child) => this.insertBefore(child, ref));
      node.children = [];
      return node;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    const index = this.children.indexOf(ref);
    node.parentNode = this;
    if (index === -1) this.children.push(node);
    else this.children.splice(index, 0, node);
    return node;
  }
  removeChild(node) {
    const index = this.children.indexOf(node);
    if (index !== -1) {
      this.children.splice(index, 1);
      node.parentNode = null;
    }
    return node;
  }
  replaceChild(next, old) {
    const index = this.children.indexOf(old);
    if (index === -1) return old;
    if (next.parentNode) next.parentNode.removeChild(next);
    next.parentNode = this;
    this.children[index] = next;
    old.parentNode = null;
    return old;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  contains(node) {
    let current = node;
    while (current) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }
  matches(selector) {
    return matchesSelector(this, selector);
  }
  closest(selector) {
    let node = this;
    while (node) {
      if (node.nodeType === 1 && node.matches(selector)) return node;
      node = node.parentNode;
    }
    return null;
  }
  getAttributeNames() {
    const names = Object.keys(this.attrs);
    if (this.hidden) names.push("hidden");
    if (this.disabled) names.push("disabled");
    if (this.inert) names.push("inert");
    return names.filter(function (name, index) {
      return names.indexOf(name) === index;
    });
  }
  /**
   * Как Element.cloneNode: атрибуты, inline-стили, текст и (deep) дети.
   * Слушатели не копируются — ровно как в браузере.
   */
  cloneNode(deep) {
    const copy = new FakeNode(this.localName);
    Object.keys(this.attrs).forEach(function (name) {
      copy.setAttribute(name, this.attrs[name]);
    }, this);
    copy.hidden = this.hidden;
    copy.disabled = this.disabled;
    copy.inert = this.inert;
    copy.checked = this.checked;
    copy.selected = this.selected;
    copy.value = this.value;
    copy.title = this.title;
    copy.tabIndex = this.tabIndex;
    copy._text = this._text;
    copy._innerHTML = this._innerHTML;
    const styleProps = this.style && this.style.__props;
    if (styleProps) {
      Object.keys(styleProps).forEach(function (name) {
        copy.style[name] = styleProps[name];
      });
    }
    if (deep !== false) {
      this.children.forEach(function (child) {
        if (child.nodeType === 1) copy.appendChild(child.cloneNode(true));
        else if (child.nodeType === 3) copy.appendChild(createTextNode(child.data));
        else if (child.nodeType === 8) copy.appendChild(createComment(child.data));
      });
    }
    return copy;
  }
  querySelectorAll(selector) {
    const alternatives = parseList(selector);
    const found = [];
    (function walk(node) {
      node.children.forEach(function (child) {
        if (child.nodeType === 1 && alternatives.some(function (chain) { return matchesChain(child, chain); })) {
          found.push(child);
        }
        if (Array.isArray(child.children)) walk(child);
      });
    })(this);
    return found;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  getAttribute(name) {
    name = String(name).toLowerCase();
    if (BOOLEAN_ATTRS.has(name)) {
      if (name === "hidden") return this.hidden ? "" : null;
      if (name === "disabled") return this.disabled ? "" : null;
      if (name === "inert") return this.inert ? "" : null;
    }
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  hasAttribute(name) {
    return this.getAttribute(name) !== null;
  }
  setAttribute(name, value) {
    name = String(name).toLowerCase();
    const string = value == null ? "" : String(value);
    this.attrs[name] = string;
    if (name === "class") this.classList._sync();
    else if (name === "value") this.value = string;
    else if (name === "type") this.type = string.toLowerCase();
    else if (name === "hidden") this.hidden = true;
    else if (name === "disabled") this.disabled = true;
    else if (name === "inert") this.inert = true;
    else if (name === "checked") this.checked = true;
  }
  removeAttribute(name) {
    name = String(name).toLowerCase();
    delete this.attrs[name];
    if (name === "class") this.classList._sync();
    else if (name === "hidden") this.hidden = false;
    else if (name === "disabled") this.disabled = false;
    else if (name === "inert") this.inert = false;
  }
  toggleAttribute(name, force) {
    const has = this.hasAttribute(name);
    const next = force === undefined ? !has : Boolean(force);
    if (next) this.setAttribute(name, "");
    else this.removeAttribute(name);
    return next;
  }

  addEventListener(type, handler) {
    if (!handler) return;
    (this._listeners[type] = this._listeners[type] || []).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this._listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  }
  dispatchEvent(event) {
    if (!event.type) throw new TypeError("dispatchEvent: у события нет type");
    const path = [];
    let current = this;
    while (current) { path.push(current); current = current.parentNode; }
    if (this._doc && path[path.length - 1] !== this._doc) path.push(this._doc);
    const state = { stopped: false, prevented: event.defaultPrevented === true };
    const proxy = Object.create(event);
    proxy.target = this;
    proxy.defaultPrevented = state.prevented;
    proxy.preventDefault = function () {
      state.prevented = true;
      proxy.defaultPrevented = true;
      if (typeof event.preventDefault === "function") event.preventDefault();
    };
    proxy.stopPropagation = function () {
      state.stopped = true;
      if (typeof event.stopPropagation === "function") event.stopPropagation();
    };
    for (let i = 0; i < path.length && !state.stopped; i += 1) {
      const node = path[i];
      proxy.currentTarget = node;
      const list = (node._listeners[event.type] || []).slice();
      list.forEach(function (handler) {
        if (typeof handler === "function") handler.call(node, proxy);
        else if (handler && typeof handler.handleEvent === "function") handler.handleEvent(proxy);
      });
    }
    return !proxy.defaultPrevented;
  }
  focus() {
    if (this.disabled) return;
    const doc = this._doc || (this.ownerDocument && this.ownerDocument.nodeType === 9 ? this.ownerDocument : null);
    if (doc && doc._setActive) doc._setActive(this);
  }
  blur() {
    const doc = this._doc || (this.ownerDocument && this.ownerDocument.nodeType === 9 ? this.ownerDocument : null);
    if (doc && doc._setActive && doc._activeElement === this) doc._setActive(null);
  }
  select() {}
  scrollIntoView() {}
  getClientRects() {
    return [this.getBoundingClientRect()];
  }
  getBoundingClientRect() {
    return { x: 0, y: 0, left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 };
  }
  getContext(kind) {
    if (kind !== "2d") return null;
    if (!this._ctx) this._ctx = createStubContext(this);
    return this._ctx;
  }
}

/** 2D-контекст-заглушка: принимает любые вызовы canvas API (player.js рисует волну). */
function createStubContext(canvas) {
  const gradient = { addColorStop: function () {} };
  const ctx = {
    canvas: canvas,
    measureText: function () { return { width: 0 }; },
    createLinearGradient: function () { return gradient; },
    createRadialGradient: function () { return gradient; },
    createPattern: function () { return null; },
    getImageData: function () { return { data: new Uint8ClampedArray(4), width: 1, height: 1 }; },
  };
  return new Proxy(ctx, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === "string") return function () {};
      return undefined;
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  });
}

/** Узлы без разметки (текст, комментарий): без children/классов/атрибутов. */
function createLeafNode(nodeType, data) {
  const node = Object.create(null);
  node.nodeType = nodeType;
  node.data = String(data == null ? "" : data);
  node.textContent = node.data;
  node.children = null;
  node.parentNode = null;
  node._doc = null;
  node._listeners = {};
  node.tagName = undefined;
  node.localName = undefined;
  node.classList = undefined;
  node.dataset = undefined;
  node.style = undefined;
  node.attrs = {};
  node.querySelectorAll = function () { return []; };
  node.querySelector = function () { return null; };
  node.matches = function () { return false; };
  node.closest = function () { return null; };
  node.getAttribute = function () { return null; };
  node.setAttribute = function () {};
  node.removeAttribute = function () {};
  node.addEventListener = function (type, handler) {
    if (handler) (node._listeners[type] = node._listeners[type] || []).push(handler);
  };
  node.removeEventListener = function (type, handler) {
    const list = node._listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  };
  node.remove = function () {
    if (node.parentNode && Array.isArray(node.parentNode.children)) node.parentNode.removeChild(node);
  };
  return node;
}

function createComment(data) {
  return createLeafNode(8, data);
}

function createTextNode(data) {
  return createLeafNode(3, data);
}

function createDocumentFragment(doc) {
  const fragment = new FakeNode("#document-fragment");
  fragment.nodeType = 11;
  fragment.tagName = undefined;
  fragment.localName = undefined;
  fragment.classList = undefined;
  fragment.dataset = undefined;
  fragment.__isFragment = true;
  fragment._doc = doc || null;
  fragment.matches = function () { return false; };
  return fragment;
}

class FakeDocument {
  constructor(nodes) {
    this.nodeType = 9;
    this._listeners = {};
    this._doc = this;
    this.documentElement = nodes.documentElement;
    this.body = nodes.body;
    this.head = nodes.head || null;
    this._activeElement = null;
    this.readyState = "complete";
    this.documentElement._doc = this;
    this.body._doc = this;
    if (this.head) this.head._doc = this;
  }
  get activeElement() {
    return this._activeElement || this.body;
  }
  _setActive(node) {
    const previous = this._activeElement;
    this._activeElement = node || null;
    if (previous && previous !== this._activeElement) {
      (previous._listeners.blur || []).slice().forEach(function (handler) { handler({ type: "blur", target: previous }); });
    }
  }
  createElement(tag, options) {
    const node = new FakeNode(tag);
    node._doc = this;
    if (options && options.is) node.setAttribute("is", options.is);
    return node;
  }
  createElementNS(namespace, tag) {
    const node = new FakeNode(tag);
    node._doc = this;
    node.namespaceURI = namespace || SVG_NS;
    return node;
  }
  createTextNode(text) {
    const node = createTextNode(text);
    node._doc = this;
    return node;
  }
  createComment(data) {
    const node = createComment(data);
    node._doc = this;
    return node;
  }
  createDocumentFragment() {
    return createDocumentFragment(this);
  }
  getElementById(id) {
    const wanted = String(id);
    let found = null;
    (function walk(node) {
      if (found) return;
      if (node.nodeType === 1 && node.getAttribute("id") === wanted) { found = node; return; }
      if (Array.isArray(node.children)) node.children.forEach(walk);
    })(this.documentElement);
    return found;
  }
  querySelectorAll(selector) {
    const alternatives = parseList(selector);
    const found = [];
    (function walk(node) {
      if (node.nodeType === 1 && alternatives.some(function (chain) { return matchesChain(node, chain); })) {
        found.push(node);
      }
      if (Array.isArray(node.children)) node.children.forEach(walk);
    })(this.documentElement);
    return found;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  addEventListener(type, handler) {
    if (!handler) return;
    (this._listeners[type] = this._listeners[type] || []).push(handler);
  }
  removeEventListener(type, handler) {
    const list = this._listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  }
  dispatchEvent(event) {
    if (!event.type) throw new TypeError("dispatchEvent: у события нет type");
    const proxy = Object.create(event);
    proxy.target = this;
    proxy.currentTarget = this;
    proxy.defaultPrevented = event.defaultPrevented === true;
    proxy.preventDefault = function () {
      proxy.defaultPrevented = true;
      if (typeof event.preventDefault === "function") event.preventDefault();
    };
    proxy.stopPropagation = function () {};
    const list = (this._listeners[event.type] || []).slice();
    list.forEach((handler) => {
      if (typeof handler === "function") handler.call(this, proxy);
      else if (handler && typeof handler.handleEvent === "function") handler.handleEvent(proxy);
    });
    return !proxy.defaultPrevented;
  }
}

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW_TAGS = new Set(["script", "style", "textarea", "title"]);

function decodeEntities(text) {
  return String(text)
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, function (_, code) { return String.fromCharCode(Number(code)); })
    .replace(/&#x([0-9a-f]+);/gi, function (_, code) { return String.fromCharCode(parseInt(code, 16)); });
}

function parseAttributes(source) {
  const attrs = {};
  const re = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(source))) {
    const name = match[1].toLowerCase();
    const raw = match[2] !== undefined ? match[2] : (match[3] !== undefined ? match[3] : (match[4] !== undefined ? match[4] : ""));
    attrs[name] = decodeEntities(raw);
  }
  return attrs;
}

/** Минимальный разборщик HTML → FakeDocument (достаточно для статичной разметки index.html). */
function parseHTML(doc, html) {
  const root = doc.documentElement;
  const stack = [root];
  const source = String(html || "");
  let i = 0;
  let textBuffer = "";
  function flushText() {
    if (!textBuffer) return;
    const top = stack[stack.length - 1];
    if (!RAW_TAGS.has(top.localName) || textBuffer.trim()) top.appendChild(doc.createTextNode(decodeEntities(textBuffer)));
    textBuffer = "";
  }
  while (i < source.length) {
    const ch = source[i];
    if (ch !== "<") { textBuffer += ch; i += 1; continue; }
    if (source.startsWith("<!--", i)) {
      flushText();
      const end = source.indexOf("-->", i + 4);
      stack[stack.length - 1].appendChild(doc.createComment(source.slice(i + 4, end === -1 ? source.length : end)));
      i = end === -1 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<!", i) || source.startsWith("<?", i)) {
      flushText();
      const end = source.indexOf(">", i);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    if (source[i + 1] === "/") {
      flushText();
      const end = source.indexOf(">", i);
      const name = source.slice(i + 2, end === -1 ? source.length : end).trim().toLowerCase();
      for (let k = stack.length - 1; k > 0; k -= 1) {
        if (stack[k].localName === name) { stack.length = k; break; }
      }
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    const nameMatch = /^<([a-zA-Z][\w:-]*)/.exec(source.slice(i));
    if (!nameMatch) { textBuffer += ch; i += 1; continue; }
    flushText();
    const name = nameMatch[1].toLowerCase();
    // ищем конец открывающего тега с учётом кавычек в атрибутах
    let j = i + nameMatch[0].length;
    let quote = null;
    while (j < source.length) {
      const c = source[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === "\"" || c === "'") quote = c;
      else if (c === ">") break;
      j += 1;
    }
    let attrSource = source.slice(i + nameMatch[0].length, j);
    let selfClosing = false;
    if (/\/\s*$/.test(attrSource)) { selfClosing = true; attrSource = attrSource.replace(/\/\s*$/, ""); }
    const attributes = parseAttributes(attrSource);
    // <html>/<body>/<head> не создают вторых корней: атрибуты сливаются в уже
    // существующие узлы документа.
    if (name === "html" || name === "body" || name === "head") {
      const target = name === "html" ? root : (name === "body" ? doc.body : (doc.head || doc.body));
      Object.keys(attributes).forEach(function (key) { target.setAttribute(key, attributes[key]); });
      i = j + 1;
      if (!selfClosing) stack.push(target);
      continue;
    }
    const target = doc.createElement(name);
    Object.keys(attributes).forEach(function (key) { target.setAttribute(key, attributes[key]); });
    stack[stack.length - 1].appendChild(target);
    const raw = RAW_TAGS.has(name);
    if (VOID_TAGS.has(name) || selfClosing) {
      i = j + 1;
      continue;
    }
    i = j + 1;
    if (raw) {
      const close = new RegExp("</" + name + "\\s*>", "i");
      const rest = source.slice(i);
      const found = close.exec(rest);
      const content = found ? rest.slice(0, found.index) : rest;
      if (content) target.appendChild(doc.createTextNode(name === "title" || name === "textarea" ? decodeEntities(content) : content));
      i = found ? i + found.index + found[0].length : source.length;
      continue;
    }
    stack.push(target);
  }
  flushText();
  return doc;
}

/* --------------------------------------------------------------------------
   createNode
   -------------------------------------------------------------------------- */

function createNode(tag, props, ownerDocument) {
  const node = new FakeNode(tag);
  if (props) node._applyProps(props);
  node._doc = ownerDocument || global.document || null;
  return node;
}

/* --------------------------------------------------------------------------
   Установка глобальных браузерных объектов
   -------------------------------------------------------------------------- */

let current = null;

function installGlobals(options) {
  const opts = options || {};
  const timers = createTimers();
  const g = global;
  g.window = g;
  g.self = g;
  const doc = new FakeDocument({
    documentElement: new FakeNode("html"),
    body: new FakeNode("body"),
  });
  doc.documentElement._doc = doc;
  doc.body._doc = doc;
  doc.documentElement.appendChild(doc.body);
  if (opts.html) parseHTML(doc, opts.html);

  g.document = doc;
  g.Node = FakeNode;
  g.Element = FakeNode;
  g.HTMLElement = FakeNode;
  g.DocumentFragment = FakeNode;
  g.Document = FakeDocument;
  g.localStorage = opts.localStorage || createStorage();
  g.sessionStorage = createStorage();

  // Управляемые таймеры: приложение (store.save, player, toast) не должно
  // оставлять реальных таймеров, которые бы держали процесс Node.
  const rawNow = typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now.bind(performance)
    : Date.now;
  g.performance = {
    now: function () { return timers.now(); },
    timeOrigin: rawNow(),
  };
  g.setTimeout = timers.setTimeout;
  g.clearTimeout = timers.clear;
  g.setInterval = timers.setInterval;
  g.clearInterval = timers.clear;
  g.requestAnimationFrame = function (fn) { return timers.setTimeout(function () { fn(timers.now()); }, 16); };
  g.cancelAnimationFrame = timers.clear;
  g.queueMicrotask = (fn) => { Promise.resolve().then(fn); };

  // Слушатели window (storage/online/resize/...), как в браузере.
  g._listeners = {};
  g.addEventListener = function (type, handler) {
    if (!handler) return;
    (g._listeners[type] = g._listeners[type] || []).push(handler);
  };
  g.removeEventListener = function (type, handler) {
    const list = g._listeners[type] || [];
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
  };
  g.dispatchEvent = function (event) {
    const list = (g._listeners[event.type] || []).slice();
    list.forEach(function (handler) { handler.call(g, event); });
    return true;
  };

  g.innerWidth = 1280;
  g.innerHeight = 800;
  g.devicePixelRatio = 1;
  g.matchMedia = function (query) {
    return {
      matches: false,
      media: query,
      addEventListener: function () {},
      removeEventListener: function () {},
      addListener: function () {},
      removeListener: function () {},
    };
  };
  g.getComputedStyle = function () {
    return {
      color: "rgb(210, 160, 94)",
      getPropertyValue: function () { return ""; },
    };
  };
  g.scrollTo = function () {};
  g.Audio = function () {};
  g.Image = function () {};

  current = { document: doc, timers: timers, storage: g.localStorage };
  return current;
}

/* --------------------------------------------------------------------------
   Загрузка модулей и таймеры
   -------------------------------------------------------------------------- */

function loadModules(list, options) {
  const opts = options || {};
  const loaded = [];
  (Array.isArray(list) ? list : [list]).forEach(function (file) {
    const resolved = path.isAbsolute(file) ? file : path.join(ROOT, file);
    const absolute = require.resolve(resolved);
    if (opts.fresh) delete require.cache[absolute];
    require(absolute);
    loaded.push(path.relative(ROOT, absolute).replace(/\\/g, "/"));
  });
  return loaded;
}

loadModules.fresh = function (list) {
  return loadModules(list, { fresh: true });
};
loadModules.resolve = function (file) {
  return require.resolve(path.isAbsolute(file) ? file : path.join(ROOT, file));
};
loadModules.ROOT = ROOT;

function flushTimers(ms) {
  if (!current) throw new Error("flushTimers: сначала вызовите installGlobals()");
  return current.timers.flush(ms);
}

/* --------------------------------------------------------------------------
   Шпионы и счётчики подписок (T15)
   -------------------------------------------------------------------------- */

/**
 * Оборачивает метод объекта счётчиком вызовов. Возвращает обёртку:
 *   spy.calls   — массив аргументов каждого вызова;
 *   spy.count() — число вызовов;
 *   spy.errors  — исключения, брошенные оригиналом;
 *   spy.restore() — вернуть оригинальный метод (идемпотентно).
 * Метод вызывается с тем же this и возвращает исходный результат.
 */
function spy(object, method) {
  if (!object || typeof object[method] !== "function") {
    throw new TypeError("spy: у объекта нет метода «" + method + "»");
  }
  const original = object[method];
  const calls = [];
  const errors = [];

  function wrapper() {
    const args = Array.prototype.slice.call(arguments);
    calls.push(args);
    try {
      return original.apply(this, args);
    } catch (error) {
      errors.push(error);
      throw error;
    }
  }

  wrapper.original = original;
  wrapper.calls = calls;
  wrapper.errors = errors;
  wrapper.count = function () { return calls.length; };
  wrapper.restore = function () {
    if (object[method] === wrapper) object[method] = original;
  };

  object[method] = wrapper;
  return wrapper;
}

/**
 * Счётчик живых подписок стора по событиям. Стор закрывает `listeners`,
 * поэтому `store.on` (и `store.off`, если он есть) оборачивается в тесте:
 * каждая подписка учитывается до вызова возвращённой функции отписки.
 *
 * @param {object} store
 * @param {string|string[]} events
 * @returns {{count: (event: string) => number, snapshot: () => object,
 *            restore: () => void, tracked: Set<Function>}}
 */
function countListeners(store, events) {
  if (!store || typeof store.on !== "function") {
    throw new TypeError("countListeners: у стора нет on()");
  }
  const wanted = (Array.isArray(events) ? events : [events]).map(String);
  const counts = new Map();
  wanted.forEach(function (event) { counts.set(event, 0); });

  const originalOn = store.on;
  const originalOff = typeof store.off === "function" ? store.off : null;
  const records = [];
  const tracked = new Set();
  let restored = false;

  function trackedOn(event, handler) {
    const off = originalOn.call(this, event, handler);
    if (!counts.has(event)) return off;

    counts.set(event, counts.get(event) + 1);
    const record = { event: event, handler: handler, active: true, record: null };
    let active = true;

    function wrappedOff() {
      if (!active) return undefined;
      active = false;
      record.active = false;
      tracked.delete(wrappedOff);
      counts.set(event, Math.max(0, counts.get(event) - 1));
      return off();
    }

    record.wrapped = wrappedOff;
    tracked.add(wrappedOff);
    records.push(record);
    return wrappedOff;
  }

  function trackedOff(event, handler) {
    const record = records.find(function (entry) {
      return entry.active && entry.event === event && entry.handler === handler;
    });
    if (record) {
      record.active = false;
      tracked.delete(record.wrapped);
      counts.set(event, Math.max(0, counts.get(event) - 1));
    }
    return originalOff ? originalOff.call(this, event, handler) : undefined;
  }

  store.on = trackedOn;
  if (originalOff) store.off = trackedOff;

  return {
    count: function (event) { return counts.get(String(event)) || 0; },
    snapshot: function () {
      const result = {};
      counts.forEach(function (value, key) { result[key] = value; });
      return result;
    },
    restore: function () {
      if (restored) return;
      restored = true;
      if (store.on === trackedOn) store.on = originalOn;
      if (originalOff && store.off === trackedOff) store.off = originalOff;
    },
    tracked: tracked,
  };
}

/**
 * Управляемые таймеры текущего окружения (installGlobals уже ставит фейковые
 * setTimeout/setInterval/rAF). Возвращает фасад: now(), flush(ms), tick(ms),
 * pending(), peek(id).
 */
function fakeTimers() {
  if (!current) throw new Error("fakeTimers: сначала вызовите installGlobals()");
  const timers = current.timers;
  return {
    now: function () { return timers.now(); },
    flush: function (ms) { return timers.flush(ms); },
    tick: function (ms) { return timers.flush(ms === undefined ? 0 : ms); },
    pending: function () { return timers.pending(); },
    peek: function (id) { return timers.peek(id); },
  };
}

/* --------------------------------------------------------------------------
   Реальный «Пульт» (T15): index.html + модули в порядке <script>
   -------------------------------------------------------------------------- */

/**
 * Модули приложения в порядке index.html, кроме main.js: ядро, тосты/модалки/
 * команды/виды, domHost, реестр layouts, адаптеры и «Пульт». Набор проверен
 * tests/layout-baseline.test.js на настоящей разметке index.html.
 */
const REAL_APP_MODULES = [
  "js/core/utils.js",
  "js/config/app.js",
  "js/config/stations.js",
  "js/config/equalizer.js",
  "js/config/search-providers.js",
  "js/config/backgrounds.js",
  "js/core/storage.js",
  "js/core/state.js",
  "js/core/dom.js",
  "js/core/lifecycle.js",
  "js/services/health.js",
  "js/ui/toast.js",
  "js/ui/modal.js",
  "js/ui/commands.js",
  "js/ui/shared/dom-host.js",
  "js/ui/views.js",
  "js/ui/station-form.js",
  "js/ui/layouts/transition.js",
  "js/ui/layouts/manager.js",
  "js/ui/layouts/cards.js",
  "js/ui/layouts/console.js",
  "js/ui/pult/icons.js",
  "js/ui/pult/library.js",
  "js/ui/pult/table.js",
  "js/ui/pult/player.js",
  "js/ui/pult/settings.js",
  "js/ui/pult/menus.js",
  "js/ui/pult/group-edit.js",
  "js/ui/pult/panels.js",
  "js/ui/pult/sidebar.js",
  "js/ui/pult/player-fullscreen.js",
  "js/ui/pult/index.js",
];

let cachedIndexMarkup = null;

/** Разметка <body> настоящего index.html (без тегов <body>). */
function indexBodyMarkup() {
  if (cachedIndexMarkup === null) {
    const source = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    const start = source.indexOf("<body");
    const end = source.lastIndexOf("</body>");
    if (start === -1 || end === -1) throw new Error("mountRealPult: в index.html нет <body>");
    const inner = source.indexOf(">", start) + 1;
    cachedIndexMarkup = source.slice(inner, end);
  }
  return cachedIndexMarkup;
}

/**
 * Поднимает настоящее приложение без main.js: окружение по разметке index.html,
 * модули в порядке <script>, store.init(), тосты/модалки/команды/виды и
 * MR.pult.init(). Реестр MR.layouts НЕ инициализируется — это делает тест
 * (чтобы снять baseline подписок до первого apply).
 *
 * @param {{html?: string, localStorage?: object, modules?: string[],
 *          initStore?: boolean, initPult?: boolean, initSurfaces?: boolean,
 *          beforeStore?: (MR: object, env: object) => void}} [options]
 */
function mountRealPult(options) {
  const opts = options || {};
  const html = opts.html === undefined ? indexBodyMarkup() : opts.html;
  const env = installGlobals({ html: html, localStorage: opts.localStorage });
  delete global.MR;

  const modules = Array.isArray(opts.modules) ? opts.modules : REAL_APP_MODULES;
  loadModules(modules, { fresh: true });

  const MR = global.MR;
  if (typeof opts.beforeStore === "function") {
    opts.beforeStore(MR, env);
  }
  if (opts.initStore !== false && MR.store && typeof MR.store.init === "function") {
    MR.store.init();
  }
  if (opts.initSurfaces !== false) {
    ["toast", "modal", "commands", "views"].forEach(function (name) {
      const module = MR[name];
      if (module && typeof module.init === "function") module.init();
    });
  }
  if (opts.initPult !== false && MR.pult && typeof MR.pult.init === "function") {
    MR.pult.init();
  }

  return {
    MR: MR,
    env: env,
    document: env.document,
    root: env.document.querySelector("#pult-root"),
    storage: env.storage,
    modules: modules.slice(),
  };
}

module.exports = {
  installGlobals,
  createNode,
  createStorage,
  loadModules,
  flushTimers,
  spy,
  countListeners,
  fakeTimers,
  mountRealPult,
  REAL_APP_MODULES,
  FakeNode,
  FakeDocument,
  ClassList,
  parseHTML,
  matchesSelector,
  ROOT,
};
