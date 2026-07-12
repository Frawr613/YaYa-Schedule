(function (global) {
  "use strict";

  function create(options = {}) {
    const storage = options.storage;
    const key = String(options.key || "");
    const serializeState = options.serializeState;
    const schedule = options.schedule || ((callback, delay) => global.setTimeout(callback, delay));
    const cancelSchedule = options.cancelSchedule || ((timer) => global.clearTimeout(timer));
    const delay = Number.isFinite(Number(options.delay)) ? Math.max(0, Number(options.delay)) : 120;

    if (!storage || typeof storage.setItem !== "function") {
      throw new TypeError("YayaStatePersistence requires a storage adapter");
    }
    if (!key) {
      throw new TypeError("YayaStatePersistence requires a storage key");
    }
    if (typeof serializeState !== "function") {
      throw new TypeError("YayaStatePersistence requires serializeState");
    }

    let timer = 0;
    let lastPersistedPayload = "";
    let lastQueuedPayload = "";
    const metrics = {
      serializeCount: 0,
      writeCount: 0,
      scheduledCount: 0,
      canceledCount: 0,
      skippedQueuedCount: 0,
      skippedPersistedCount: 0,
      flushCount: 0,
      primeCount: 0
    };

    function serializePayload() {
      metrics.serializeCount += 1;
      return JSON.stringify(serializeState());
    }

    function write(payload) {
      storage.setItem(key, payload);
      metrics.writeCount += 1;
      lastPersistedPayload = payload;
      lastQueuedPayload = "";
    }

    function clearTimer() {
      if (!timer) return;
      cancelSchedule(timer);
      metrics.canceledCount += 1;
      timer = 0;
    }

    function persist(persistOptions = {}) {
      const payload = serializePayload();
      const immediate = persistOptions.immediate === true;
      if (!immediate && timer && payload === lastQueuedPayload) {
        metrics.skippedQueuedCount += 1;
        return false;
      }

      clearTimer();
      if (!immediate && payload === lastPersistedPayload) {
        metrics.skippedPersistedCount += 1;
        return false;
      }
      if (immediate) {
        write(payload);
        return true;
      }

      lastQueuedPayload = payload;
      metrics.scheduledCount += 1;
      timer = schedule(() => {
        timer = 0;
        write(lastQueuedPayload || payload);
      }, delay);
      return true;
    }

    function flush() {
      if (!timer) return false;
      clearTimer();
      metrics.flushCount += 1;
      write(lastQueuedPayload || serializePayload());
      return true;
    }

    function prime(payload) {
      clearTimer();
      metrics.primeCount += 1;
      lastPersistedPayload = String(payload || "");
      lastQueuedPayload = "";
    }

    function primeFromStorage() {
      const payload = typeof storage.getItem === "function" ? storage.getItem(key) : "";
      prime(payload || "");
      return Boolean(payload);
    }

    function debugSnapshot() {
      return Object.freeze({
        pending: Boolean(timer),
        delay,
        hasPersistedPayload: Boolean(lastPersistedPayload),
        hasQueuedPayload: Boolean(lastQueuedPayload),
        ...metrics
      });
    }

    return Object.freeze({ persist, flush, prime, primeFromStorage, debugSnapshot });
  }

  global.YayaStatePersistence = Object.freeze({ create });
  global.YayaLayers?.registerModule?.("state-persistence", {
    layer: "cache",
    dependsOn: ["app-layers"],
    provides: ["debouncedPersistence", "flushPersistence", "payloadDeduplication"],
    handoffTo: ["app"]
  });
})(window);
