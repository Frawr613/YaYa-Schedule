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

    function serializePayload() {
      return JSON.stringify(serializeState());
    }

    function write(payload) {
      storage.setItem(key, payload);
      lastPersistedPayload = payload;
      lastQueuedPayload = "";
    }

    function clearTimer() {
      if (!timer) return;
      cancelSchedule(timer);
      timer = 0;
    }

    function persist(persistOptions = {}) {
      const payload = serializePayload();
      const immediate = persistOptions.immediate === true;
      if (!immediate && timer && payload === lastQueuedPayload) return false;

      clearTimer();
      if (!immediate && payload === lastPersistedPayload) return false;
      if (immediate) {
        write(payload);
        return true;
      }

      lastQueuedPayload = payload;
      timer = schedule(() => {
        timer = 0;
        write(lastQueuedPayload || payload);
      }, delay);
      return true;
    }

    function flush() {
      if (!timer) return false;
      clearTimer();
      write(lastQueuedPayload || serializePayload());
      return true;
    }

    function prime(payload) {
      clearTimer();
      lastPersistedPayload = String(payload || "");
      lastQueuedPayload = "";
    }

    function debugSnapshot() {
      return Object.freeze({
        pending: Boolean(timer),
        delay,
        hasPersistedPayload: Boolean(lastPersistedPayload),
        hasQueuedPayload: Boolean(lastQueuedPayload)
      });
    }

    return Object.freeze({ persist, flush, prime, debugSnapshot });
  }

  global.YayaStatePersistence = Object.freeze({ create });
  global.YayaLayers?.registerModule?.("state-persistence", {
    layer: "cache",
    dependsOn: ["app-layers"],
    provides: ["debouncedPersistence", "flushPersistence", "payloadDeduplication"],
    handoffTo: ["app"]
  });
})(window);
