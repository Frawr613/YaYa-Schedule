import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const swiftPath = join(repositoryRoot, "YayaScheduleClean", "ViewController.swift");
const sceneDelegatePath = join(repositoryRoot, "YayaScheduleClean", "SceneDelegate.swift");
const infoPlistPath = join(repositoryRoot, "YayaScheduleClean", "Info.plist");
const webRoot = join(repositoryRoot, "YayaScheduleClean", "Web");
const platformBridgePath = join(webRoot, "platform-bridge.js");
const appScriptPath = join(webRoot, "app.js");
const previewPath = join(webRoot, "preview.html");
const serviceWorkerPath = join(webRoot, "sw.js");
const readmePath = join(repositoryRoot, "README.md");
const deviceChecklistPath = join(repositoryRoot, "iOS实机检验清单.md");

const swift = readFileSync(swiftPath, "utf8");
const sceneDelegate = readFileSync(sceneDelegatePath, "utf8");
const infoPlist = readFileSync(infoPlistPath, "utf8");
const platformBridge = readFileSync(platformBridgePath, "utf8");
const appScript = readFileSync(appScriptPath, "utf8");
const preview = readFileSync(previewPath, "utf8");
const serviceWorker = readFileSync(serviceWorkerPath, "utf8");
const docs = `${readFileSync(readmePath, "utf8")}\n${readFileSync(deviceChecklistPath, "utf8")}`;
const runtimeSources = `${swift}\n${platformBridge}\n${appScript}`;
const failures = [];
let passed = 0;

function fail(message) {
  throw new Error(message);
}

function expectMatch(source, pattern, message) {
  pattern.lastIndex = 0;
  if (!pattern.test(source)) fail(message);
}

function expectNoMatch(source, pattern, message) {
  pattern.lastIndex = 0;
  if (pattern.test(source)) fail(message);
}

function check(name, assertion) {
  try {
    assertion();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    failures.push({ name, message: error instanceof Error ? error.message : String(error) });
    console.error(`FAIL  ${name}`);
  }
}

function swiftFunctionsNamed(name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const startPattern = new RegExp(
    `^ {4}(?:(?:private|fileprivate|internal|public|open|final|static|class|override|mutating|nonmutating)\\s+)*func\\s+${escapedName}\\s*\\(`,
    "gm"
  );
  const boundaryPattern = /^ {4}(?:(?:private|fileprivate|internal|public|open|final|static|class|override|mutating|nonmutating)\s+)*func\s+/gm;
  const starts = [...swift.matchAll(startPattern)];
  return starts.map((match) => {
    boundaryPattern.lastIndex = match.index + match[0].length;
    const next = boundaryPattern.exec(swift);
    return swift.slice(match.index, next?.index ?? swift.length);
  });
}

function requireSwiftFunction(name, predicate = () => true) {
  const candidate = swiftFunctionsNamed(name).find(predicate);
  if (!candidate) fail(`未找到符合契约的 Swift 方法：${name}`);
  return candidate;
}

function requireSwiftEmbeddedScript(functionName) {
  const body = requireSwiftFunction(functionName);
  const source = body.match(/let\s+(?:script|source)\s*=\s*"""([\s\S]*?)"""/)?.[1];
  if (!source) fail(`未在 Swift 方法中找到三引号脚本：${functionName}`);
  return source
    .replace(/\\\(javaScriptStringLiteral\([^\n)]*\)\)/g, '""')
    .replace(/\\\([^\n)]*\)/g, "null");
}

function javascriptFunction(source, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const start = source.search(new RegExp(`(?:async\\s+)?function\\s+${escapedName}\\s*\\(`));
  if (start < 0) fail(`未找到 JavaScript 函数：${name}`);
  const nextPattern = /\n\s*(?:async\s+)?function\s+[A-Za-z_$][A-Za-z0-9_$]*\s*\(/g;
  nextPattern.lastIndex = start + 1;
  const next = nextPattern.exec(source);
  return source.slice(start, next?.index ?? source.length);
}

function collectJavaScriptFiles(directory) {
  return readdirSync(directory)
    .map((entry) => join(directory, entry))
    .flatMap((path) => (statSync(path).isDirectory() ? collectJavaScriptFiles(path) : [path]))
    .filter((path) => path.endsWith(".js"))
    .sort();
}

check("旧账号保存、自动填充和网页采集能力已彻底移除", () => {
  const forbidden = [
    ["savePortalAccount", /\bsavePortalAccount\b/],
    ["PortalCredentialStore", /\bPortalCredentialStore\b/],
    ["injectPortalAccountHelper", /\binjectPortalAccountHelper\b/],
    ["injectPortalNavigationHelper", /\binjectPortalNavigationHelper\b/],
    ["injectAcademicImportControlsV2", /\binjectAcademicImportControlsV2\b/],
    ["academicFrameCaptureScript", /\bacademicFrameCaptureScript\b/],
    ["captureAcademicPage", /\bcaptureAcademicPage\b/],
    ["storeAcademicFrameSnapshot", /\bstoreAcademicFrameSnapshot\b/],
    ["importFromAcademicFrameCache", /\bimportFromAcademicFrameCache\b/],
    ["pendingImportJsonQueue", /\bpendingImportJsonQueue\b/],
    ["takeImportedPage", /\btakeImportedPage\b/],
    ["ackAcademicImport", /\backAcademicImport\b/],
    ["nackAcademicImport", /\bnackAcademicImport\b/]
  ];
  for (const [label, pattern] of forbidden) {
    expectNoMatch(runtimeSources, pattern, `仍存在旧能力：${label}`);
  }
  expectNoMatch(swift, /SecItemCopyMatching\s*\(/, "不得再从 Keychain 读取门户凭据");
  expectNoMatch(swift, /SecItemAdd\s*\(/, "不得再向 Keychain 写入门户凭据");
  expectNoMatch(swift, /SecItemUpdate\s*\(/, "不得再更新 Keychain 门户凭据");
  expectNoMatch(appScript, /localStorage\.setItem\([^\n]*(?:portal|accountUsername)/i, "Web 层不得保存门户账号");
});

check("只保留一次性历史凭据和 BNU 网站数据清理", () => {
  const deleteCount = (swift.match(/SecItemDelete\s*\(/g) || []).length;
  if (deleteCount !== 1) fail(`SecItemDelete 应仅用于一次迁移清理，当前 ${deleteCount} 处`);
  const cleanup = requireSwiftFunction("removeLegacyAcademicBrowserDataIfNeeded");
  expectMatch(cleanup, /browserHandoffCleanupVersion/, "历史清理必须有版本闸门，避免每次启动重复执行");
  expectMatch(cleanup, /SecItemDelete\s*\(/, "历史清理必须删除旧 Keychain 门户凭据");
  expectMatch(cleanup, /removeObject\(forKey:\s*accountUsernameKey\)/, "历史清理必须删除旧用户名");
  expectMatch(cleanup, /removeObject\(forKey:\s*accountPasswordKey\)/, "历史清理必须删除旧明文密码");
  expectMatch(cleanup, /WKWebsiteDataStore\.default\(\)/, "历史清理必须覆盖旧 App 内门户网站数据");
  expectMatch(cleanup, /bnu\.edu\.cn/, "网站数据清理必须限定 BNU 域名");
});

check("教务入口交给系统浏览器而不是远程 WKWebView", () => {
  const openPortal = requireSwiftFunction("openAcademicPortal");
  const openExternal = requireSwiftFunction("openExternalURL");
  expectMatch(swift, /portalURL\s*=\s*URL\(string:\s*"https:\/\/one\.bnu\.edu\.cn\/"\)!/, "门户入口必须使用 HTTPS 信息门户");
  expectMatch(openPortal, /openExternalURL\(portalURL\)/, "openAcademicPortal 必须交给统一外部打开方法");
  expectNoMatch(openPortal, /webView\.(?:load|loadFileURL)/, "openAcademicPortal 不得加载 WKWebView");
  expectMatch(openExternal, /UIApplication\.shared\.open\s*\(/, "教务入口最终必须调用 UIApplication.open");
  expectNoMatch(swift, /webView\.load\s*\(\s*URLRequest\s*\(\s*url:\s*portalURL/, "不得把门户 URL 装入本地 WebView");
});

check("WKWebView 只承载本地 index.html 且远程导航一律外交或取消", () => {
  const loadLocal = requireSwiftFunction("loadLocalApp");
  expectMatch(loadLocal, /Bundle\.main\.url\(forResource:\s*"index",\s*withExtension:\s*"html",\s*subdirectory:\s*"Web"\)/, "本地应用必须从 Bundle/Web/index.html 加载");
  expectMatch(loadLocal, /webView\.loadFileURL\s*\(/, "本地应用必须使用 loadFileURL");

  const policy = requireSwiftFunction(
    "webView",
    (body) => body.includes("decidePolicyFor navigationAction") && body.includes("WKNavigationActionPolicy")
  );
  expectMatch(policy, /isLocalAppURL\(url\)[\s\S]{0,100}decisionHandler\(\.allow\)/, "只允许本地应用 URL 在 WKWebView 内导航");
  expectMatch(policy, /\["http",\s*"https"\][\s\S]{0,260}openExternalURL\(url\)[\s\S]{0,180}decisionHandler\(\.cancel\)/, "HTTP(S) 链接必须外交系统后取消 WKWebView 导航");

  const popup = requireSwiftFunction("webView", (body) => body.includes("createWebViewWith configuration"));
  expectMatch(popup, /if\s+isLocalAppURL\(url\)[\s\S]{0,100}webView\.load\(navigationAction\.request\)/, "新窗口回退只允许加载本地 URL");
  expectMatch(popup, /else if\s+\["http",\s*"https"\][\s\S]{0,180}openExternalURL\(url\)/, "远程新窗口必须交给系统浏览器");

  const bridgePolicy = requireSwiftFunction("isAllowedBridgeMessage");
  expectMatch(bridgePolicy, /frameInfo\.isMainFrame/, "原生桥只允许本地主 frame");
  expectMatch(bridgePolicy, /isLocalAppURL\(requestURL\)/, "原生桥必须复核本地 index.html URL");
  expectMatch(bridgePolicy, /originScheme\s*==\s*"file"/, "原生桥必须限制为 file origin");
});

check("所有 WKUserScript 都先验证本地 file index 页面", () => {
  for (const name of ["iosInteractionGuardScript", "yayaNativeBridgeScript"]) {
    const source = requireSwiftEmbeddedScript(name);
    expectMatch(source, /location\.protocol[^\n]{0,120}file:/, `${name} 必须检查 file protocol`);
    expectMatch(source, /index\\?\.html|index\\\\\.html|index\.html/, `${name} 必须检查 index.html`);
    try {
      new vm.Script(source, { filename: `${name}.embedded.js` });
    } catch (error) {
      fail(`${name} 内嵌 JavaScript 语法错误：${error.message}`);
    }
  }
});

check("Info.plist 声明课表文件类型和就地打开能力", () => {
  expectMatch(infoPlist, /<key>CFBundleDocumentTypes<\/key>/, "必须声明 CFBundleDocumentTypes");
  for (const uti of [
    "com.microsoft.excel.xls",
    "public.html",
    "public.comma-separated-values-text",
    "public.tab-separated-values-text",
    "public.plain-text"
  ]) {
    expectMatch(infoPlist, new RegExp(`<string>${uti.replaceAll(".", "\\.")}<\\/string>`), `缺少文档类型 ${uti}`);
  }
  expectMatch(infoPlist, /<key>LSSupportsOpeningDocumentsInPlace<\/key>\s*<true\/>/, "必须允许从系统文件提供方打开文档");
  expectMatch(infoPlist, /com\.xuyunfan\.yayaschedule\.mhtml/, "必须保留 MHTML 导入类型");
});

check("SceneDelegate 同时接收冷启动和热启动文件 URL", () => {
  expectMatch(
    sceneDelegate,
    /willConnectTo[\s\S]{0,700}importScheduleFiles\(from:\s*connectionOptions\.urlContexts,\s*into:\s*viewController\)/,
    "冷启动必须处理 connectionOptions.urlContexts"
  );
  expectMatch(
    sceneDelegate,
    /openURLContexts\s+URLContexts[\s\S]{0,300}importScheduleFiles\(from:\s*URLContexts,\s*into:\s*viewController\)/,
    "热启动必须处理 scene openURLContexts"
  );
  expectMatch(
    sceneDelegate,
    /private func importScheduleFiles[\s\S]{0,360}viewController\.importExternalScheduleFile\(at:\s*\$0\)/,
    "冷/热 URL 必须汇入同一个文件导入入口"
  );
});

check("系统文件选择器与外部打开共用安全文件导入入口", () => {
  const picker = requireSwiftFunction("openNativeFileImport");
  expectMatch(picker, /UIDocumentPickerViewController\(forOpeningContentTypes:[\s\S]{0,100}asCopy:\s*true\)/, "文件选择器必须以副本方式读取文件");
  expectMatch(picker, /allowsMultipleSelection\s*=\s*false/, "当前导入应一次只选择一个文件");
  expectMatch(swift, /supportedImportFilenameExtensions[\s\S]{0,200}"xls"/, "原生入口必须接受网页导出的 .xls");

  const externalImport = requireSwiftFunction("importExternalScheduleFile");
  expectMatch(picker, /discardFailedFileImportDeliveryBeforeNewSelection\(\)/, "文件选择器打开新文件前必须释放上一项 NACK");
  expectMatch(externalImport, /discardFailedFileImportDeliveryBeforeNewSelection\(\)/, "外部 Open-in 新文件也必须释放上一项 NACK");
  expectMatch(externalImport, /url\.isFileURL/, "外部导入必须拒绝非文件 URL");
  expectMatch(externalImport, /startAccessingSecurityScopedResource\(\)/, "必须支持文件提供方的 security-scoped URL");
  expectMatch(externalImport, /Data\(contentsOf:\s*url\)/, "必须读取用户明确选择的文件");
  expectMatch(externalImport, /deliverNativeFileImport\s*\(/, "读取完成后必须进入统一文件投递队列");
});

check("文件投递仅在 ACK 后出队，NACK 会保留重试", () => {
  expectMatch(swift, /pendingFileImportJsonQueue\s*:\s*\[String\]/, "Swift 必须保留待投递文件队列");
  expectMatch(swift, /pendingFileImportDeliveryJson\s*:\s*String\?/, "Swift 必须保留在途文件直到 ACK");
  expectMatch(swift, /pendingFileImportDeliveryId\s*=\s*""/, "在途文件必须带 delivery ID");

  const handler = requireSwiftFunction("userContentController", (body) => body.includes("switch type"));
  expectMatch(handler, /case\s+"ackNativeFileImport"[\s\S]{0,100}acknowledgeNativeFileImportDelivery/, "原生桥必须处理文件 ACK");
  expectMatch(handler, /case\s+"nackNativeFileImport"[\s\S]{0,100}rejectNativeFileImportDelivery/, "原生桥必须处理文件 NACK");

  const delivery = requireSwiftFunction("deliverPendingFileImportIfNeeded");
  expectMatch(delivery, /drainPendingFileImportPayload\s*\(/, "文件投递必须复用未确认 payload");
  expectMatch(delivery, /yaya-native-file-import-ready/, "Swift 必须发送文件就绪事件");

  const ack = requireSwiftFunction("acknowledgeNativeFileImportDelivery");
  expectMatch(ack, /deliveryId\s*==\s*pendingFileImportDeliveryId/, "ACK 必须校验 delivery ID");
  expectMatch(ack, /pendingFileImportDeliveryJson\s*=\s*nil/, "只有 ACK 才清空在途文件");
  expectMatch(ack, /deliverPendingFileImportIfNeeded\s*\(/, "ACK 后必须继续下一项");

  const nack = requireSwiftFunction("rejectNativeFileImportDelivery");
  expectMatch(nack, /deliveryId\s*==\s*pendingFileImportDeliveryId/, "NACK 必须校验 delivery ID");
  expectNoMatch(nack, /pendingFileImportDeliveryJson\s*=\s*nil/, "NACK 不得清空在途文件");

  expectMatch(platformBridge, /ackNativeFileImport\(\)[\s\S]{0,120}nativeCall\(\s*["']ackNativeFileImport["']/, "平台桥必须转发文件 ACK");
  expectMatch(platformBridge, /nackNativeFileImport\(\)[\s\S]{0,120}nativeCall\(\s*["']nackNativeFileImport["']/, "平台桥必须转发文件 NACK");
  expectMatch(appScript, /addEventListener\(\s*["']yaya-native-file-import-ready["']\s*,\s*handleNativeFileImportReady/, "Web 应用必须监听文件就绪事件");

  const webHandler = javascriptFunction(appScript, "handleNativeFileImportReady");
  expectMatch(webHandler, /ackNativeFileImport/, "Web 文件处理器必须能 ACK");
  expectMatch(webHandler, /nackNativeFileImport/, "Web 文件处理器必须能 NACK");
  expectMatch(webHandler, /isHandledNativeFileImportError[\s\S]{0,260}acknowledge\(\)[\s\S]{0,220}else[\s\S]{0,220}reject\(\)/, "业务错误可 ACK，运行异常必须 NACK 并保留");
  expectNoMatch(webHandler, /finally\s*\{[\s\S]{0,140}acknowledge\(\)/, "异常不得在 finally 中无条件 ACK");
});

check("浏览器导出流程文档完整且不再宣传旧注入流程", () => {
  for (const pattern of [
    /系统浏览器/,
    /教学安排/,
    /网上选课/,
    /我的课表/,
    /选择[^\n]{0,20}学期/,
    /检索/,
    /学生选课课程表\.xls/,
    /不保存[^\n]{0,24}账号/,
    /不[^\n]{0,16}注入脚本/
  ]) {
    expectMatch(docs, pattern, `文档缺少新流程说明：${pattern}`);
  }
  expectNoMatch(docs, /自动(?:登录|输入账号密码|填充)/, "文档不得再宣传自动登录或自动填充");
  expectNoMatch(docs, /页内(?:工具|导入|按钮)/, "文档不得再要求使用注入式页内工具");
  expectNoMatch(docs, /(?:跨域\s*)?frame\s*快照/i, "文档不得再宣传 frame/DOM 采集");
});

check("预览器按浏览器文件交接能力检查平台", () => {
  expectMatch(preview, /浏览器导出的课表文件/, "预览分层必须以浏览器导出文件作为数据源");
  expectMatch(preview, /系统浏览器交接/, "预览平台层必须显示系统浏览器交接");
  expectMatch(preview, /openAcademicPortal[\s\S]{0,240}openFileImport[\s\S]{0,240}ackNativeFileImport[\s\S]{0,240}nackNativeFileImport/, "预览检查必须覆盖浏览器打开和文件 ACK/NACK");
  expectMatch(preview, /savePortalAccount[^\n]{0,180}!==\s*"function"/, "预览检查必须确认账号保存桥不存在");
  expectNoMatch(preview, /owns:\s*\["教务页面"/, "预览分层不得再把远程教务页面作为 App 内数据源");
});

check("Service Worker 缓存版本已提升到 v117", () => {
  expectMatch(serviceWorker, /CACHE_NAME\s*=\s*"yaya-schedule-v117"/, "新 Web 资源必须使用 v117 缓存");
  expectNoMatch(serviceWorker, /yaya-schedule-v116/, "不得继续使用旧 v116 缓存");
});

check("iOS 通知与 Widget 桥在教务重构后仍保留", () => {
  const handler = requireSwiftFunction("userContentController", (body) => body.includes("switch type"));
  expectMatch(handler, /case\s+"updateHomeWidget"/, "必须保留 Widget 更新桥");
  expectMatch(handler, /case\s+"scheduleReminderNotifications",\s*"scheduleDdlNotifications"/, "必须保留提醒调度桥");
  expectMatch(handler, /case\s+"requestNotificationPermission"/, "必须保留通知权限桥");
  expectMatch(swift, /UNNotificationRequest\s*\(/, "必须保留 iOS 通知调度");
});

check("YayaScheduleClean/Web 下所有 JavaScript 均可解析", () => {
  const scripts = collectJavaScriptFiles(webRoot);
  if (scripts.length === 0) fail("Web 目录中没有找到 JavaScript 文件");
  for (const scriptPath of scripts) {
    const source = readFileSync(scriptPath, "utf8");
    try {
      new vm.Script(source, { filename: relative(repositoryRoot, scriptPath) });
    } catch (error) {
      fail(`${relative(repositoryRoot, scriptPath)} 语法错误：${error.message}`);
    }
  }
  console.log(`      parsed ${scripts.length} web scripts`);
});

if (failures.length > 0) {
  console.error("\niOS runtime contract validation failed:");
  for (const { name, message } of failures) {
    console.error(`- ${name}: ${message}`);
  }
  process.exitCode = 1;
} else {
  console.log(`\niOS runtime contract validation passed (${passed} checks).`);
}
