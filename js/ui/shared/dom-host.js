/**
 * ui/shared/dom-host.js — единый механизм временного переноса DOM-узлов (T07, §11.3).
 *
 * Контракт: MR.domHost.mount / unmount / returnAll / isMounted / mountedId.
 * Знание о конкретных панелях — у вызывающих: модуль умеет только перенести
 * узел в хост и вернуть его ровно на прежнее место.
 *
 * Гарантии:
 *  • mount никогда не бросает: при ошибке возвращает null;
 *  • unmount идемпотентен: несуществующий id → false;
 *  • один активный слот на хост: mount другого id сначала возвращает прежний;
 *  • на месте узла остаётся якорь document.createComment("domhost:"+id),
 *    поэтому позиция восстанавливается, даже если nextSibling исчез;
 *  • якорь удаляется при любом исходе unmount;
 *  • обработчики не теряются: узел переносится, а не копируется.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});

  /**
   * @typedef {Object} HostRecord
   * @property {string} id
   * @property {Node} node
   * @property {Node} host
   * @property {Node|null} anchor
   * @property {Node|null} parent
   * @property {Node|null} next
   * @property {boolean} hidden
   * @property {string|null} className
   * @property {string|null} ariaHidden
   * @property {Element|null} active
   * @property {boolean} focusReturn
   * @property {{id: string, restore: () => boolean, isMounted: () => boolean}} handle
   */

  /** @type {Map<string, HostRecord>} */
  const records = new Map();
  /** Порядок монтирования: returnAll обходит его в обратном порядке. */
  const order = [];
  let lastMountedId = null;

  function reportError(context, error) {
    if (global.console && typeof global.console.error === "function") {
      global.console.error("[MultiRadio] domHost: " + context + ":", error);
    }
  }

  function doc() {
    return global.document || null;
  }

  function normalizeId(id) {
    return id == null ? "" : String(id);
  }

  /* ------------------------------------------------------------------------ */
  /* Атрибуты: только getAttribute/setAttribute — className у SVG не строка.   */
  /* ------------------------------------------------------------------------ */

  function getAttr(node, name) {
    try {
      return node && typeof node.getAttribute === "function" ? node.getAttribute(name) : null;
    } catch (error) {
      return null;
    }
  }

  function setAttr(node, name, value) {
    if (node && typeof node.setAttribute === "function") node.setAttribute(name, value);
  }

  function removeAttr(node, name) {
    if (node && typeof node.removeAttribute === "function") node.removeAttribute(name);
  }

  function snapshotClassName(node) {
    const raw = getAttr(node, "class");
    return raw == null ? null : String(raw);
  }

  function restoreClassName(node, saved) {
    if (saved == null) removeAttr(node, "class");
    else setAttr(node, "class", saved);
  }

  /** Добавляет классы к текущему значению атрибута, не затирая чужие. */
  function addClassName(node, className) {
    if (className == null) return;
    const tokens = String(className).split(/\s+/).filter(Boolean);
    if (!tokens.length) return;
    const current = getAttr(node, "class");
    const list = current == null ? [] : String(current).split(/\s+/).filter(Boolean);
    tokens.forEach(function (token) {
      if (list.indexOf(token) === -1) list.push(token);
    });
    setAttr(node, "class", list.join(" "));
  }

  function isInDocument(node) {
    if (!node) return false;
    const d = doc();
    if (!d) return false;
    try {
      if (d.documentElement && typeof d.documentElement.contains === "function") {
        return d.documentElement.contains(node);
      }
      if (typeof d.contains === "function") return d.contains(node);
    } catch (error) {
      return false;
    }
    return false;
  }

  function containsNode(parent, node) {
    if (!parent || !node) return false;
    if (parent === node) return true;
    return typeof parent.contains === "function" ? parent.contains(node) : false;
  }

  function captureFocus(node) {
    const d = doc();
    if (!d) return null;
    let active = null;
    try {
      active = d.activeElement || null;
    } catch (error) {
      return null;
    }
    if (!active || active === node || !containsNode(node, active)) return null;
    return active;
  }

  function restoreFocus(record) {
    const active = record.active;
    if (!active || record.focusReturn === false) return;
    if (typeof active.focus !== "function" || !isInDocument(active)) return;
    // Контракт §11.3: сохраняем и возвращаем фокус. Перенос узла в DOM
    // сбрасывает его на body, поэтому безусловный focus() — ожидаемое поведение;
    // отключить возврат можно descriptor.focusReturn === false.
    try {
      active.focus();
    } catch (error) {
      reportError("возврат фокуса", error);
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Якорь и DOM-операции                                                      */
  /* ------------------------------------------------------------------------ */

  function createAnchor(id) {
    const d = doc();
    if (!d || typeof d.createComment !== "function") return null;
    try {
      return d.createComment("domhost:" + id);
    } catch (error) {
      reportError("createComment", error);
      return null;
    }
  }

  function detach(node) {
    const parent = node && node.parentNode;
    if (!parent) return;
    try {
      parent.removeChild(node);
    } catch (error) {
      reportError("removeChild", error);
    }
  }

  function removeAnchor(anchor) {
    if (!anchor) return;
    const parent = anchor.parentNode;
    if (!parent) return;
    try {
      parent.removeChild(anchor);
    } catch (error) {
      reportError("удаление якоря", error);
    }
  }

  function insertHome(record) {
    const node = record.node;
    const anchor = record.anchor;
    const parent = record.parent;

    if (anchor && anchor.parentNode) {
      try {
        anchor.parentNode.insertBefore(node, anchor);
        return;
      } catch (error) {
        reportError("возврат к якорю", error);
      }
    }

    if (!parent) return;
    try {
      if (record.next && record.next.parentNode === parent) {
        parent.insertBefore(node, record.next);
      } else {
        parent.appendChild(node);
      }
    } catch (error) {
      reportError("возврат на прежнее место", error);
      try {
        parent.appendChild(node);
      } catch (fallbackError) {
        reportError("appendChild при возврате", fallbackError);
      }
    }
  }

  function findRecordByHost(host) {
    let found = null;
    records.forEach(function (record) {
      if (!found && record.host === host) found = record;
    });
    return found;
  }

  function rollbackMount(id, node, anchor, parent, next, hidden, className, ariaHidden) {
    try {
      detach(node);
      if (parent) {
        if (next && next.parentNode === parent) parent.insertBefore(node, next);
        else parent.appendChild(node);
      }
      if (node) {
        node.hidden = hidden;
        restoreClassName(node, className);
        if (ariaHidden == null) removeAttr(node, "aria-hidden");
        else setAttr(node, "aria-hidden", ariaHidden);
      }
    } catch (error) {
      reportError("откат mount", error);
    } finally {
      removeAnchor(anchor);
      records.delete(id);
      const index = order.indexOf(id);
      if (index !== -1) order.splice(index, 1);
      if (lastMountedId === id) lastMountedId = order.length ? order[order.length - 1] : null;
    }
  }

  /* ------------------------------------------------------------------------ */
  /* Публичный API §11.3                                                       */
  /* ------------------------------------------------------------------------ */

  /**
   * Переносит узел в host. Никогда не бросает.
   * @param {{id: string, nodeOrFactory: Node|(() => Node), host: Node,
   *          className?: string, hidden?: boolean, focusReturn?: boolean}} descriptor
   * @returns {{id: string, restore: () => boolean, isMounted: () => boolean}|null}
   */
  function mount(descriptor) {
    let id = "";
    let node = null;
    let anchor = null;
    let parent = null;
    let next = null;
    let hidden = false;
    let className = null;
    let ariaHidden = null;

    try {
      const desc = descriptor || {};
      id = normalizeId(desc.id);
      if (!id) {
        reportError("mount: пустой id", new Error("descriptor.id обязателен"));
        return null;
      }

      const host = desc.host;
      if (!host || typeof host.appendChild !== "function") return null;

      const existing = records.get(id);
      if (existing && existing.host === host) return existing.handle;

      // Один активный слот на хост: прежний постоялец возвращается домой.
      const occupant = findRecordByHost(host);
      if (occupant && occupant.id !== id) unmount(occupant.id);

      // Тот же id, но другой хост — сначала корректно вернуть старый узел.
      if (existing && existing.host !== host) unmount(id);

      node = desc.nodeOrFactory;
      if (typeof node === "function") node = node();
      if (!node || typeof node !== "object") return null;
      if (node === host || containsNode(node, host)) return null;

      parent = node.parentNode || null;
      next = node.nextSibling || null;
      hidden = Boolean(node.hidden);
      className = snapshotClassName(node);
      ariaHidden = getAttr(node, "aria-hidden");
      const active = captureFocus(node);
      const focusReturn = desc.focusReturn !== false;

      anchor = parent ? createAnchor(id) : null;
      if (anchor) {
        try {
          parent.insertBefore(anchor, node);
        } catch (error) {
          reportError("установка якоря", error);
          anchor = null;
        }
      }

      try {
        host.appendChild(node);
      } catch (error) {
        reportError("перенос в хост", error);
        rollbackMount(id, node, anchor, parent, next, hidden, className, ariaHidden);
        return null;
      }

      // Принудительный показ (descriptor.hidden === false отключает его).
      if (desc.hidden !== false) {
        try {
          node.hidden = false;
        } catch (error) {
          reportError("снятие hidden", error);
        }
      }
      try {
        addClassName(node, desc.className);
      } catch (error) {
        reportError("добавление className", error);
      }

      const record = {
        id: id,
        node: node,
        host: host,
        anchor: anchor,
        parent: parent,
        next: next,
        hidden: hidden,
        className: className,
        ariaHidden: ariaHidden,
        active: active,
        focusReturn: focusReturn,
        handle: null,
      };
      record.handle = {
        id: id,
        restore: function () {
          return unmount(id);
        },
        isMounted: function () {
          return records.get(id) === record;
        },
      };

      records.set(id, record);
      order.push(id);
      lastMountedId = id;
      return record.handle;
    } catch (error) {
      reportError("mount(" + id + ")", error);
      rollbackMount(id, node, anchor, parent, next, hidden, className, ariaHidden);
      return null;
    }
  }

  /**
   * Возвращает узел на прежнее место и восстанавливает снимок.
   * Идемпотентен; несуществующий id → false.
   * @param {string} id
   * @returns {boolean}
   */
  function unmount(id) {
    const key = normalizeId(id);
    const record = records.get(key);
    if (!record) return false;

    try {
      detach(record.node);
      insertHome(record);
    } catch (error) {
      reportError("unmount(" + key + ")", error);
      try {
        insertHome(record);
      } catch (retryError) {
        reportError("unmount(" + key + "): повторный возврат", retryError);
      }
    }

    try {
      record.node.hidden = record.hidden;
    } catch (error) {
      reportError("восстановление hidden", error);
    }
    try {
      restoreClassName(record.node, record.className);
    } catch (error) {
      reportError("восстановление className", error);
    }
    try {
      if (record.ariaHidden == null) removeAttr(record.node, "aria-hidden");
      else setAttr(record.node, "aria-hidden", record.ariaHidden);
    } catch (error) {
      reportError("восстановление aria-hidden", error);
    }
    try {
      restoreFocus(record);
    } catch (error) {
      reportError("возврат фокуса", error);
    }

    try {
      records.delete(key);
      const index = order.indexOf(key);
      if (index !== -1) order.splice(index, 1);
      if (lastMountedId === key) lastMountedId = order.length ? order[order.length - 1] : null;
    } finally {
      removeAnchor(record.anchor);
    }
    return true;
  }

  /** Возвращает все активные узлы в порядке, обратном монтированию. */
  function returnAll() {
    const pending = order.slice().reverse();
    pending.forEach(function (id) {
      try {
        unmount(id);
      } catch (error) {
        reportError("returnAll(" + id + ")", error);
      }
    });
  }

  /** @param {string} id @returns {boolean} */
  function isMounted(id) {
    return records.has(normalizeId(id));
  }

  /**
   * id последнего активного слота (или null). При двух хостах —
   * последний смонтированный.
   * @returns {string|null}
   */
  function mountedId() {
    if (lastMountedId != null && records.has(lastMountedId)) return lastMountedId;
    return order.length ? order[order.length - 1] : null;
  }

  MR.domHost = {
    mount: mount,
    unmount: unmount,
    returnAll: returnAll,
    isMounted: isMounted,
    mountedId: mountedId,
  };
})(window);
