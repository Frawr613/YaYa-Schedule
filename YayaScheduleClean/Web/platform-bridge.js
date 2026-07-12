(function (global) {
  "use strict";

  function nativeCall(name, args = [], fallback) {
    const native = global.YayaNative;
    if (!native || typeof native[name] !== "function") {
      return typeof fallback === "function" ? fallback() : fallback;
    }
    try {
      return native[name](...args);
    } catch (error) {
      console.warn("YayaPlatform native call failed:", name, error);
      return typeof fallback === "function" ? fallback(error) : fallback;
    }
  }

  function hasNativeMethod(name) {
    return Boolean(global.YayaNative && typeof global.YayaNative[name] === "function");
  }

  const REMINDER_PERMISSION_FALLBACK = JSON.stringify({
    native: false,
    notifications: "preview",
    sound: "preview",
    exactAlarms: "preview",
    backgroundRun: "preview",
    scheduledCount: 0,
    lastSyncAt: 0,
    canNotify: false,
    canSound: false,
    canExact: false,
    canBackground: false,
    needsAction: false
  });

  const capabilities = ["savePortalAccount", "setLauncherIcon", "configurePortalUi", "openAcademicPortal", "startAcademicImport", "openFileImport", "takeImportedPage", "ackAcademicImport", "ackNativeFileImport", "nackAcademicImport", "nackNativeFileImport", "showToast", "getReminderPermissionStatus", "requestReminderPermissions", "requestNotificationPermission", "requestBackgroundRunPermission", "scheduleReminderNotifications", "scheduleDdlNotifications"];

  const platformApi = {
    layer: "platform",
    capabilities,
    isNative() {
      return Boolean(global.YayaNative);
    },
    savePortalAccount(username, password) {
      return Boolean(nativeCall("savePortalAccount", [username, password], false));
    },
    setLauncherIcon(iconId) {
      if (!hasNativeMethod("setLauncherIcon")) return false;
      nativeCall("setLauncherIcon", [iconId], false);
      return true;
    },
    configurePortalUi(config) {
      if (!hasNativeMethod("configurePortalUi")) return false;
      const payload = typeof config === "string" ? config : JSON.stringify(config || {});
      nativeCall("configurePortalUi", [payload], false);
      return true;
    },
    openAcademicPortal() {
      if (!hasNativeMethod("openAcademicPortal")) return false;
      return Boolean(nativeCall("openAcademicPortal", [], false));
    },
    startAcademicImport(payload) {
      if (!hasNativeMethod("startAcademicImport")) return false;
      return Boolean(nativeCall("startAcademicImport", [payload || {}], false));
    },
    openFileImport() {
      if (!hasNativeMethod("openFileImport")) return false;
      nativeCall("openFileImport", [], false);
      return true;
    },
    takeImportedPage() {
      return nativeCall("takeImportedPage", [], "");
    },
    ackAcademicImport() {
      return Boolean(nativeCall("ackAcademicImport", [], false));
    },
    ackNativeFileImport() {
      return Boolean(nativeCall("ackNativeFileImport", [], false));
    },
    nackAcademicImport() {
      return Boolean(nativeCall("nackAcademicImport", [], false));
    },
    nackNativeFileImport() {
      return Boolean(nativeCall("nackNativeFileImport", [], false));
    },
    showToast(message) {
      if (!hasNativeMethod("showToast")) return false;
      nativeCall("showToast", [String(message || "")], false);
      return true;
    },
    requestNotificationPermission() {
      return nativeCall("requestNotificationPermission", [], false);
    },
    getReminderPermissionStatus() {
      return nativeCall("getReminderPermissionStatus", [], REMINDER_PERMISSION_FALLBACK);
    },
    requestReminderPermissions() {
      return nativeCall("requestReminderPermissions", [], false);
    },
    requestBackgroundRunPermission() {
      return nativeCall("requestBackgroundRunPermission", [], false);
    },
    scheduleReminderNotifications(payload) {
      if (hasNativeMethod("scheduleReminderNotifications")) {
        return nativeCall("scheduleReminderNotifications", [payload], false);
      }
      return nativeCall("scheduleDdlNotifications", [payload], false);
    },
    scheduleDdlNotifications(payload) {
      return this.scheduleReminderNotifications(payload);
    }
  };
  if (hasNativeMethod("updateHomeWidget")) {
    capabilities.push("updateHomeWidget");
    platformApi.updateHomeWidget = function updateHomeWidget(payload) {
      const value = typeof payload === "string" ? payload : JSON.stringify(payload || {});
      return nativeCall("updateHomeWidget", [value], false);
    };
  }
  global.YayaPlatform = platformApi;
  global.YayaLayers?.registerModule?.("platform-bridge", {
    layer: "platform",
    dependsOn: ["app-layers"],
    provides: global.YayaPlatform.capabilities,
    handoffTo: ["app"]
  });
  global.YayaLayers?.registerRuntime?.("platform", {
    native: Boolean(global.YayaNative),
    capabilities: global.YayaPlatform.capabilities,
    portalDispatch: "native-result"
  });
})(window);
