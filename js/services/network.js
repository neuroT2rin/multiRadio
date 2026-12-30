/**
 * services/network.js — состояние сети и грубая проверка доступности.
 *
 * Определить VPN из браузера нельзя. Поэтому мы честно разделяем три
 * состояния: онлайн, ограниченная сеть (фильтр/файрвол/VPN) и офлайн.
 */
(function (global) {
  "use strict";

  const MR = (global.MR = global.MR || {});
  const store = MR.store;

  const PROBES = [
    "https://www.gstatic.com/generate_204",
    "https://clients3.google.com/generate_204",
  ];

  let checking = false;
  let lastCheckAt = 0;
  let intervalId = null;
  let rerun = false;
  let skippedInPerf = false;
  let generation = 0;
  let offUi = null;
  let connectionHandler = null;
  let visibilityHandler = null;
  let onlineHandler = null;
  let offlineHandler = null;

  function isPerfMode() {
    return Boolean(store && typeof store.isPerfModeActive === "function" &&
      store.isPerfModeActive());
  }

  function readConnection() {
    const connection = global.navigator
      ? (global.navigator.connection || global.navigator.mozConnection || global.navigator.webkitConnection)
      : null;
    return {
      effectiveType: (connection && connection.effectiveType) || "",
      downlink: connection && typeof connection.downlink === "number" ? connection.downlink : null,
    };
  }

  async function probe(url, timeout) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, timeout);

    try {
      // no-cors: нам достаточно факта ответа, тело и статус не нужны.
      await fetch(url, {
        mode: "no-cors",
        cache: "no-store",
        redirect: "follow",
        signal: controller.signal,
      });
      return true;
    } catch (error) {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async function check() {
    // Минималистичный режим не тратит трафик на контрольные запросы.
    if (isPerfMode()) {
      skippedInPerf = true;
      return;
    }
    // Прогон уже идёт — попросим повторить его после завершения, чтобы
    // событие online/возврат вкладки не потерялось (и не залипло checking).
    if (checking) {
      rerun = true;
      return;
    }
    checking = true;
    const gen = generation;

    const online = global.navigator ? global.navigator.onLine !== false : true;
    const connection = readConnection();

    if (!online) {
      if (gen !== generation) return;
      checking = false;
      lastCheckAt = Date.now();
      store.setNetwork(Object.assign({ online: false, status: "offline" }, connection));
      return;
    }

    try {
      store.setNetwork(Object.assign({ online: true, status: "checking" }, connection));

      const results = await Promise.all(
        PROBES.map(function (url) { return probe(url, 4000); })
      );
      if (gen !== generation) return;
      const reachable = results.some(Boolean);

      store.setNetwork(Object.assign({
        online: true,
        status: reachable ? "online" : "restricted",
      }, connection));
    } catch (error) {
      if (gen === generation) {
        store.setNetwork(Object.assign({ online: online, status: "restricted" }, connection));
      }
    } finally {
      if (gen === generation) {
        checking = false;
        lastCheckAt = Date.now();
        if (rerun) {
          rerun = false;
          check();
        }
      }
    }
  }

  function init() {
    if (intervalId || offUi || onlineHandler) dispose();

    const online = global.navigator ? global.navigator.onLine !== false : true;
    store.setNetwork(Object.assign({
      online: online,
      // В минималистичном режиме проверка не идёт — не оставляем «Проверка…».
      status: online ? (isPerfMode() ? "online" : "checking") : "offline",
    }, readConnection()));

    onlineHandler = function () {
      store.setNetwork({ online: true, status: "checking" });
      check();
    };
    offlineHandler = function () {
      store.setNetwork({ online: false, status: "offline" });
    };
    global.addEventListener("online", onlineHandler);
    global.addEventListener("offline", offlineHandler);

    if (global.navigator && global.navigator.connection &&
        typeof global.navigator.connection.addEventListener === "function") {
      connectionHandler = function () {
        store.setNetwork(readConnection());
      };
      global.navigator.connection.addEventListener("change", connectionHandler);
    }

    check();

    intervalId = setInterval(function () {
      if (document.visibilityState === "hidden") return;
      check();
    }, 120000);

    visibilityHandler = function () {
      if (document.visibilityState === "visible" && Date.now() - lastCheckAt > 60000) {
        check();
      }
    };
    document.addEventListener("visibilitychange", visibilityHandler);

    // Выход из минималистичного режима возобновляет контроль сети.
    offUi = store.on("ui", function () {
      if (isPerfMode()) return;
      if (skippedInPerf || store.state.network.status === "checking" ||
          Date.now() - lastCheckAt > 60000) {
        skippedInPerf = false;
        check();
      }
    });
  }

  function dispose() {
    generation += 1;
    checking = false;
    rerun = false;
    skippedInPerf = false;
    // Прерванная проверка не должна оставлять статус «Проверка…» навсегда.
    if (store.state.network && store.state.network.status === "checking") {
      const online = global.navigator ? global.navigator.onLine !== false : true;
      store.setNetwork({ online: online, status: online ? "online" : "offline" });
    }
    if (intervalId) clearInterval(intervalId);
    intervalId = null;
    if (offUi) {
      offUi();
      offUi = null;
    }
    if (onlineHandler) {
      if (typeof global.removeEventListener === "function") {
        global.removeEventListener("online", onlineHandler);
      }
      onlineHandler = null;
    }
    if (offlineHandler) {
      if (typeof global.removeEventListener === "function") {
        global.removeEventListener("offline", offlineHandler);
      }
      offlineHandler = null;
    }
    if (connectionHandler) {
      if (global.navigator && global.navigator.connection &&
          typeof global.navigator.connection.removeEventListener === "function") {
        global.navigator.connection.removeEventListener("change", connectionHandler);
      }
      connectionHandler = null;
    }
    if (visibilityHandler) {
      if (typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", visibilityHandler);
      }
      visibilityHandler = null;
    }
  }

  MR.network = {
    init: init,
    check: check,
    dispose: dispose,
  };
})(window);
