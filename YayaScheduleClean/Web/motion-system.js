(function (global) {
  "use strict";

  const STAGGER_SELECTOR = [
    ".day-list > .day-item",
    ".ddl-mini-row > .ddl-mini",
    ".dashboard-grid > .dashboard-panel",
    ".course-grid > .course-card",
    ".ddl-page-list > .list-card",
    ".modal-section > .list-card",
    ".setting-grid > .setting-action",
    ".note-list > .note-card"
  ].join(",");
  const RIPPLE_SELECTOR = [
    "button.primary",
    "button.prompt-confirm",
    "button.setting-action",
    "button.icon-button",
    "button.icon-text",
    "button.nav-button",
    "button.modal-page-chip",
    "button.ddl-view-tab"
  ].join(",");
  const TAB_GROUP_SELECTOR = ".modal-page-chips,.ddl-view-tabs,.date-lookup-tabs";
  const TAB_SELECTOR = ".active,[aria-selected='true']";
  const MAX_STAGGER_ITEMS = 6;
  const STAGGER_STEP_MS = 36;
  const previousTabGeometry = new Map();
  const reducedMotionQuery = global.matchMedia?.("(prefers-reduced-motion: reduce)") || null;
  let reducedMotion = Boolean(reducedMotionQuery?.matches);
  let resizeFrame = 0;

  function tabKey(group) {
    const modal = group.closest?.(".modal-card")?.className || "page";
    return `${modal}|${group.className}|${group.getAttribute("aria-label") || ""}`;
  }

  function geometryFor(group) {
    const active = group.querySelector(TAB_SELECTOR);
    if (!active) return null;
    const groupRect = group.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    if (!groupRect.width || !activeRect.width) return null;
    return {
      x: Math.max(0, activeRect.left - groupRect.left + group.scrollLeft),
      width: activeRect.width
    };
  }

  function setTabGeometry(group, geometry) {
    group.style.setProperty("--yaya-tab-x", `${Math.round(geometry.x * 10) / 10}px`);
    group.style.setProperty("--yaya-tab-width", `${Math.round(geometry.width * 10) / 10}px`);
  }

  function decorateTabGroup(group) {
    if (!(group instanceof Element)) return;
    const next = geometryFor(group);
    if (!next) return;
    const key = tabKey(group);
    const previous = previousTabGeometry.get(key);
    group.classList.add("yaya-motion-tabs");
    if (!reducedMotion && previous) setTabGeometry(group, previous);
    else setTabGeometry(group, next);
    previousTabGeometry.set(key, next);
    if (!reducedMotion && previous) {
      requestAnimationFrame(() => {
        if (group.isConnected) setTabGeometry(group, next);
      });
    }
  }

  function decorateTabs(root) {
    if (!(root instanceof Element || root instanceof Document)) return;
    if (root instanceof Element && root.matches(TAB_GROUP_SELECTOR)) decorateTabGroup(root);
    root.querySelectorAll?.(TAB_GROUP_SELECTOR).forEach(decorateTabGroup);
  }

  function staggerGroup(parent, candidates) {
    if (reducedMotion || !candidates.length) return;
    candidates.slice(0, MAX_STAGGER_ITEMS).forEach((item, index) => {
      if (item.dataset.yayaMotionEntered === "true") return;
      item.dataset.yayaMotionEntered = "true";
      item.style.setProperty("--yaya-stagger-delay", `${index * STAGGER_STEP_MS}ms`);
      item.classList.add("yaya-motion-enter");
      item.addEventListener("animationend", () => item.classList.remove("yaya-motion-enter"), { once: true });
    });
  }

  function decorateStagger(root) {
    if (reducedMotion || !(root instanceof Element || root instanceof Document)) return;
    const matches = [];
    if (root instanceof Element && root.matches(STAGGER_SELECTOR)) matches.push(root);
    root.querySelectorAll?.(STAGGER_SELECTOR).forEach((item) => matches.push(item));
    const groups = new Map();
    matches.forEach((item) => {
      const parent = item.parentElement;
      if (!parent) return;
      const items = groups.get(parent) || [];
      items.push(item);
      groups.set(parent, items);
    });
    groups.forEach((items, parent) => staggerGroup(parent, items));
  }

  function clearTransientMotion(root = document) {
    root.querySelectorAll?.(".yaya-motion-enter,.yaya-motion-ripple,.yaya-motion-state").forEach((item) => {
      item.classList.remove("yaya-motion-enter", "yaya-motion-ripple", "yaya-motion-state");
      item.style.removeProperty("--yaya-stagger-delay");
    });
  }

  function handleReducedMotionChange(event) {
    reducedMotion = Boolean(event.matches);
    document.documentElement.dataset.yayaReducedMotion = reducedMotion ? "true" : "false";
    if (reducedMotion) clearTransientMotion();
    decorateTabs(document);
    global.YayaLayers?.registerRuntime?.("interaction", {
      motionSystem: "motion-system",
      reducedMotion,
      staggerLimit: MAX_STAGGER_ITEMS,
      ripple: !reducedMotion,
      slidingTabs: !reducedMotion
    });
  }

  function handlePointerDown(event) {
    if (reducedMotion || event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target?.closest?.(RIPPLE_SELECTOR);
    if (!target || target.disabled || target.getAttribute("aria-disabled") === "true") return;
    const rect = target.getBoundingClientRect();
    const x = Number.isFinite(event.clientX) ? event.clientX - rect.left : rect.width / 2;
    const y = Number.isFinite(event.clientY) ? event.clientY - rect.top : rect.height / 2;
    target.style.setProperty("--yaya-ripple-x", `${Math.round(x)}px`);
    target.style.setProperty("--yaya-ripple-y", `${Math.round(y)}px`);
    target.classList.remove("yaya-motion-ripple");
    void target.offsetWidth;
    target.classList.add("yaya-motion-ripple");
    target.addEventListener("animationend", () => target.classList.remove("yaya-motion-ripple"), { once: true });
  }

  function pulseState(target) {
    if (reducedMotion || !(target instanceof Element)) return;
    const control = target.matches("button,[role='tab'],[role='switch']")
      ? target
      : target.closest?.("button,[role='tab'],[role='switch']");
    if (!control || control.classList.contains("yaya-motion-state")) return;
    control.classList.add("yaya-motion-state");
    control.addEventListener("animationend", () => control.classList.remove("yaya-motion-state"), { once: true });
  }

  const observer = new MutationObserver((records) => {
    const roots = new Set();
    records.forEach((record) => {
      if (record.type === "childList") {
        record.addedNodes.forEach((node) => {
          if (node instanceof Element) roots.add(node);
        });
      } else if (record.type === "attributes") {
        pulseState(record.target);
        roots.add(record.target.closest?.(TAB_GROUP_SELECTOR) || record.target);
      }
    });
    roots.forEach((root) => {
      decorateStagger(root);
      decorateTabs(root);
    });
  });

  function handleResize() {
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      document.querySelectorAll(TAB_GROUP_SELECTOR).forEach((group) => {
        const geometry = geometryFor(group);
        if (!geometry) return;
        setTabGeometry(group, geometry);
        previousTabGeometry.set(tabKey(group), geometry);
      });
    });
  }

  function start() {
    document.documentElement.dataset.yayaMotion = "ready";
    document.documentElement.dataset.yayaReducedMotion = reducedMotion ? "true" : "false";
    decorateStagger(document);
    decorateTabs(document);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-selected", "aria-pressed", "aria-checked"]
    });
    document.addEventListener("pointerdown", handlePointerDown, { passive: true });
    global.addEventListener("resize", handleResize, { passive: true });
    reducedMotionQuery?.addEventListener?.("change", handleReducedMotionChange);
    handleReducedMotionChange({ matches: reducedMotion });
  }

  global.YayaMotion = Object.freeze({
    start,
    decorate: (root = document) => {
      decorateStagger(root);
      decorateTabs(root);
    },
    isReduced: () => reducedMotion,
    limits: Object.freeze({ staggerItems: MAX_STAGGER_ITEMS, staggerStepMs: STAGGER_STEP_MS })
  });
  global.YayaLayers?.registerModule?.("motion-system", {
    layer: "interaction",
    dependsOn: ["app-layers", "ui-modules", "theme-modules"],
    provides: ["staggeredEntry", "pointerRipple", "slidingTabs", "stateMorph", "reducedMotion"],
    handoffTo: ["app"]
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})(window);
