import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(root, "YayaScheduleClean", "Web");
const motion = readFileSync(join(web, "motion-system.js"), "utf8");
const styles = readFileSync(join(web, "styles.css"), "utf8");
const index = readFileSync(join(web, "index.html"), "utf8");
const serviceWorker = readFileSync(join(web, "sw.js"), "utf8");
const layers = readFileSync(join(web, "app-layers.js"), "utf8");
const preview = readFileSync(join(web, "preview.html"), "utf8");
const syncScript = readFileSync(join(root, "scripts", "Sync-WebAssets.ps1"), "utf8");

const failures = [];
let passed = 0;

function check(name, assertion) {
  try {
    assertion();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    console.error(`FAIL  ${name}`);
  }
}

function requireMatch(source, pattern, message) {
  pattern.lastIndex = 0;
  if (!pattern.test(source)) throw new Error(message);
}

function rejectMatch(source, pattern, message) {
  pattern.lastIndex = 0;
  if (pattern.test(source)) throw new Error(message);
}

function constantNumber(name) {
  const value = motion.match(new RegExp(`const\\s+${name}\\s*=\\s*(\\d+)`))?.[1];
  if (!value) throw new Error(`缺少数值常量 ${name}`);
  return Number(value);
}

function cssBlock(selector) {
  const start = styles.indexOf(selector);
  if (start < 0) throw new Error(`缺少 CSS：${selector}`);
  const open = styles.indexOf("{", start);
  const close = styles.indexOf("}", open);
  return styles.slice(open + 1, close);
}

function keyframesBody(name) {
  const start = styles.indexOf(`@keyframes ${name}`);
  if (start < 0) throw new Error(`缺少关键帧 ${name}`);
  const open = styles.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < styles.length; index += 1) {
    if (styles[index] === "{") depth += 1;
    if (styles[index] === "}") depth -= 1;
    if (depth === 0) return styles.slice(open + 1, index);
  }
  throw new Error(`关键帧 ${name} 未闭合`);
}

check("动效模块按正确顺序纳入全部资源清单", () => {
  requireMatch(index, /theme-modules\.js[\s\S]*motion-system\.js[\s\S]*app\.js/, "index.html 中 motion-system.js 必须位于主题模块之后、app.js 之前");
  for (const [name, source] of [["Service Worker", serviceWorker], ["层级清单", layers], ["预览器", preview], ["同步脚本", syncScript]]) {
    if (!source.includes("motion-system.js")) throw new Error(`${name} 未包含 motion-system.js`);
  }
  requireMatch(layers, /expectedModuleIds\s*=\s*\[[^\]]*"motion-system"[^\]]*"app"/, "模块闭合顺序缺少 motion-system -> app");
});

check("列表进入有明确上限且总延迟不过长", () => {
  const count = constantNumber("MAX_STAGGER_ITEMS");
  const step = constantNumber("STAGGER_STEP_MS");
  if (count < 2 || count > 8) throw new Error(`列表动效数量 ${count} 不在 2..8 范围`);
  if (step < 20 || step > 50) throw new Error(`列表间隔 ${step}ms 不在 20..50ms 范围`);
  if ((count - 1) * step > 200) throw new Error("最后一项进入延迟超过 200ms");
  requireMatch(motion, /slice\(0,\s*MAX_STAGGER_ITEMS\)/, "列表进入必须实际应用数量上限");
});

check("按压反馈不劫持 iOS 滚动与点击", () => {
  requireMatch(motion, /addEventListener\("pointerdown",\s*handlePointerDown,\s*\{\s*passive:\s*true\s*\}\)/, "pointerdown 监听必须是 passive");
  rejectMatch(motion, /addEventListener\(["'](?:touchmove|scroll)["']/, "动效模块不得监听 touchmove 或 scroll");
  rejectMatch(motion, /preventDefault\s*\(/, "动效模块不得阻止默认手势");
  const ripple = cssBlock(")::before");
  requireMatch(ripple, /pointer-events:\s*none/, "波纹层必须 pointer-events:none");
});

check("没有恢复已回滚的全局交互状态类", () => {
  rejectMatch(`${motion}\n${styles}`, /is-pressing|is-ui-transitioning/, "不得恢复全局 is-pressing / is-ui-transitioning");
});

check("系统减少动态效果偏好在 JS 与 CSS 两侧生效", () => {
  requireMatch(motion, /matchMedia\?\.\("\(prefers-reduced-motion:\s*reduce\)"\)/, "JS 必须监听 prefers-reduced-motion");
  requireMatch(styles, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.yaya-motion-enter[\s\S]*animation:\s*none\s*!important/, "CSS 必须关闭新增动画");
  requireMatch(styles, /\.yaya-motion-tabs::after[\s\S]*transition:\s*none\s*!important/, "CSS 必须关闭页签滑动过渡");
});

check("新增关键帧仅改变 transform 与 opacity", () => {
  for (const name of ["yayaStaggerEnter", "yayaPointerRipple", "yayaStateMorph"]) {
    const body = keyframesBody(name);
    rejectMatch(body, /\b(?:top|left|right|bottom|width|height|margin|padding|filter|box-shadow)\s*:/, `${name} 含布局或高开销动画属性`);
    requireMatch(body, /transform\s*:/, `${name} 缺少 transform`);
    requireMatch(body, /opacity\s*:/, `${name} 缺少 opacity`);
  }
  const tabs = cssBlock(".yaya-motion-tabs::after");
  requireMatch(tabs, /transition:\s*transform\b[^;]*,\s*opacity\b/, "页签指示只应过渡 transform 与 opacity");
  rejectMatch(tabs.match(/transition:[^;]+/)?.[0] || "", /\b(?:left|width|filter|box-shadow)\b/, "页签指示不得过渡布局或阴影属性");
});

check("动效能力注册到交互层且可诊断", () => {
  requireMatch(motion, /registerModule\?\.\("motion-system"/, "动效模块必须注册自身");
  requireMatch(motion, /registerRuntime\?\.\("interaction"/, "动效模块必须上报 interaction runtime");
  requireMatch(motion, /Object\.freeze\(\{[\s\S]*staggerItems:[\s\S]*staggerStepMs:/, "动效预算必须暴露为只读诊断信息");
});

if (failures.length) {
  console.error("\nMotion contract validation failed:");
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exitCode = 1;
} else {
  console.log(`\nMotion contract validation passed (${passed} checks).`);
}
