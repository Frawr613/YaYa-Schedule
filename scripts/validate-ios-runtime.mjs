import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const swiftPath = join(repositoryRoot, "YayaScheduleClean", "ViewController.swift");
const webRoot = join(repositoryRoot, "YayaScheduleClean", "Web");
const platformBridgePath = join(webRoot, "platform-bridge.js");
const appScriptPath = join(webRoot, "app.js");

const swift = readFileSync(swiftPath, "utf8");
const platformBridge = readFileSync(platformBridgePath, "utf8");
const appScript = readFileSync(appScriptPath, "utf8");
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

function embeddedJavaScriptFunctionsNamed(name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const startPattern = new RegExp(`(?:async\\s+)?function\\s+${escapedName}\\s*\\(`, "g");
  const boundaryPattern = /(?:async\s+)?function\s+[A-Za-z_$][A-Za-z0-9_$]*\s*\(/g;
  const starts = [...swift.matchAll(startPattern)];
  return starts.map((match) => {
    boundaryPattern.lastIndex = match.index + match[0].length;
    const next = boundaryPattern.exec(swift);
    return swift.slice(match.index, next?.index ?? swift.length);
  });
}

function requireEmbeddedJavaScriptFunction(name, predicate = () => true) {
  const candidate = embeddedJavaScriptFunctionsNamed(name).find(predicate);
  if (!candidate) fail(`未找到符合契约的内嵌 JavaScript 函数：${name}`);
  return candidate;
}

function requireSwiftEmbeddedScript(functionName, predicate = () => true) {
  const body = requireSwiftFunction(functionName, predicate);
  const source = body.match(/let\s+(?:script|source)\s*=\s*"""([\s\S]*?)"""/)?.[1];
  if (!source) fail(`未在 Swift 方法中找到三引号脚本：${functionName}`);
  return source.replace(/\\\([^\n]*?\)/g, "null");
}

function collectJavaScriptFiles(directory) {
  return readdirSync(directory)
    .map((entry) => join(directory, entry))
    .flatMap((path) => (statSync(path).isDirectory() ? collectJavaScriptFiles(path) : [path]))
    .filter((path) => path.endsWith(".js"))
    .sort();
}

check("可信教务域名使用严格的 bnu.edu.cn 边界", () => {
  const urlPolicy = requireSwiftFunction("isTrustedAcademicURL");
  const delegatedHostPolicy = urlPolicy.match(/return\s+([A-Za-z_][A-Za-z0-9_]*)\(url\.host\)/)?.[1];
  const hostPolicy = delegatedHostPolicy ? requireSwiftFunction(delegatedHostPolicy) : urlPolicy;
  const completePolicy = `${urlPolicy}\n${hostPolicy}`;
  expectMatch(hostPolicy, /host\s*==\s*"bnu\.edu\.cn"/, "必须显式允许 bnu.edu.cn 根域");
  expectMatch(hostPolicy, /host\.hasSuffix\(\s*"\.bnu\.edu\.cn"\s*\)/, "子域必须以 .bnu.edu.cn 为完整后缀");
  expectNoMatch(completePolicy, /host\.contains\s*\(/, "不得用 host.contains(...) 猜测教务域名");
  expectNoMatch(completePolicy, /hasSuffix\(\s*"bnu\.edu\.cn"\s*\)/, "后缀缺少前导点会误信 evilbnu.edu.cn");
});

check("门户会话状态不能绕过可信域判断", () => {
  expectNoMatch(
    swift,
    /isTrustedAcademicURL\([^)]*\)\s*\|\|\s*portalSessionActive/,
    "发现 isTrustedAcademicURL(...) || portalSessionActive；会话状态不能让任意远程域获得门户权限"
  );
  expectNoMatch(
    swift,
    /portalSessionActive\s*\|\|\s*isTrustedAcademicURL\([^)]*\)/,
    "发现 portalSessionActive || isTrustedAcademicURL(...)；会话状态不能让任意远程域获得门户权限"
  );
});

check("原生桥接在分派前校验 frameInfo 与 securityOrigin", () => {
  const handler = requireSwiftFunction(
    "userContentController",
    (body) => body.includes("switch type") && body.includes("WKScriptMessage")
  );
  const dispatchIndex = handler.indexOf("switch type");
  const validation = handler.slice(0, dispatchIndex);
  const validatorName = validation.match(/([A-Za-z_][A-Za-z0-9_]*)\(message,\s*type:\s*type\)/)?.[1];
  if (!validatorName) fail("消息分派前必须把 message 与 type 交给上下文校验器");
  const contextValidation = requireSwiftFunction(validatorName);
  expectMatch(contextValidation, /message\.frameInfo/, "上下文校验器必须读取 message.frameInfo");
  expectMatch(contextValidation, /securityOrigin/, "上下文校验器必须读取 frameInfo.securityOrigin");
  expectMatch(contextValidation, /isMainFrame/, "上下文校验器必须区分主框架与教务子框架");
  expectMatch(
    contextValidation,
    /(?:isTrustedAcademicSecurityOrigin\s*\(|securityOrigin[\s\S]{0,240}(?:host|isTrusted))/,
    "securityOrigin 必须参与可信域校验，不能只读取后忽略"
  );
  expectMatch(
    contextValidation,
    /(?:academicBridgeMessageTypes|allowedAcademic)[\s\S]{0,120}(?:contains|type)/,
    "远程教务 frame 只能发送明确允许的导入消息类型"
  );
});

check("教务密码使用 Keychain 而不是 UserDefaults", () => {
  expectMatch(swift, /^import Security\s*$/m, "ViewController.swift 必须导入 Security");
  expectMatch(swift, /kSecClassGenericPassword/, "Keychain 查询必须使用 generic password 条目");
  expectMatch(swift, /SecItemCopyMatching\s*\(/, "必须从 Keychain 读取教务密码");
  expectMatch(swift, /SecItemAdd\s*\(/, "必须能向 Keychain 新增教务密码");
  expectMatch(swift, /SecItemUpdate\s*\(/, "必须能原地更新已有的教务密码");
  expectMatch(
    swift,
    /kSecAttrAccessible(?:WhenUnlocked|AfterFirstUnlock)ThisDeviceOnly/,
    "Keychain 密码应限制为本机设备可用，避免随备份迁移"
  );
  expectNoMatch(
    swift,
    /(?:UserDefaults\.standard|\bdefaults)\.set\(\s*[A-Za-z_][A-Za-z0-9_]*password[A-Za-z0-9_]*\s*,\s*forKey:\s*accountPasswordKey\s*\)/i,
    "不得再把 password 直接写入 UserDefaults"
  );
  expectMatch(
    swift,
    /removeObject\(forKey:\s*accountPasswordKey\)/,
    "迁移到 Keychain 后必须清除历史 UserDefaults 明文密码"
  );

  const saveAccount = requireSwiftFunction("savePortalAccount");
  expectMatch(saveAccount, /(?:keychain|credential|secure)/i, "savePortalAccount 必须调用安全凭据存储");
  const portalHelper = requireSwiftFunction("injectPortalAccountHelper");
  expectNoMatch(
    portalHelper,
    /UserDefaults\.standard\.string\(forKey:\s*accountPasswordKey\)/,
    "门户自动填充不得继续从 UserDefaults 读取明文密码"
  );
  expectMatch(portalHelper, /(?:keychain|credential|secure)/i, "门户自动填充必须从安全凭据存储读取密码");
});

check("教务网页抓取结果可完整回传到本地 Web 应用", () => {
  expectMatch(swift, /pendingImportJsonQueue\s*:\s*\[String\]/, "Swift 端必须保留待回传导入队列");

  const capture = requireSwiftFunction("captureAcademicPage");
  expectMatch(capture, /isTrustedAcademicURL/, "采集结果入队前必须复核来源 URL");
  expectMatch(capture, /enqueuePendingImportJson\s*\(/, "采集结果必须进入待回传队列");

  const handler = requireSwiftFunction("userContentController", (body) => body.includes("switch type"));
  expectMatch(handler, /case\s+"returnHome"[\s\S]*loadLocalApp\s*\(/, "返回鸦鸦必须重新加载本地应用");

  const didFinish = requireSwiftFunction("webView", (body) => body.includes("didFinish navigation"));
  expectMatch(
    didFinish,
    /isLocalAppURL\([^)]+\)[\s\S]*deliverPendingImportIfNeeded\s*\(/,
    "本地应用加载完成后必须触发待导入数据投递"
  );

  const delivery = requireSwiftFunction("deliverPendingImportIfNeeded");
  expectMatch(delivery, /drainPendingImportPayload\s*\(/, "投递前必须从待导入队列取出数据");
  expectMatch(delivery, /window\.__yayaPendingImport/, "Swift 必须写入 Web 端待导入槽位");
  expectMatch(delivery, /yaya-native-import-ready/, "Swift 投递后必须发送导入就绪事件");
  expectMatch(delivery, /evaluateJavaScript\s*\(/, "Swift 必须把待导入数据投递进本地 WebView");

  const nativeBridge = requireSwiftFunction("yayaNativeBridgeScript");
  expectMatch(nativeBridge, /takeImportedPage\s*:\s*function\s*\(/, "YayaNative 必须暴露 takeImportedPage");
  expectMatch(nativeBridge, /window\.__yayaPendingImport\s*=\s*""/, "takeImportedPage 读取后必须清空槽位以防重复导入");

  expectMatch(platformBridge, /["']takeImportedPage["']/, "平台桥 capabilities 必须声明 takeImportedPage");
  expectMatch(
    platformBridge,
    /takeImportedPage\s*\(\)\s*\{[\s\S]*nativeCall\(\s*["']takeImportedPage["']/,
    "YayaPlatform.takeImportedPage 必须调用原生桥"
  );
  expectMatch(
    appScript,
    /addEventListener\(\s*["']yaya-native-import-ready["']\s*,\s*scheduleNativeImportPull/,
    "Web 应用必须监听原生导入就绪事件"
  );

  const pullStart = appScript.indexOf("function pullNativeImport");
  const pullEnd = appScript.indexOf("\n  function ", pullStart + 1);
  if (pullStart < 0) fail("未找到 pullNativeImport");
  const pull = appScript.slice(pullStart, pullEnd < 0 ? appScript.length : pullEnd);
  expectMatch(pull, /takeImportedPage\s*\(/, "pullNativeImport 必须读取原生导入数据");
  expectMatch(pull, /JSON\.parse\s*\(/, "pullNativeImport 必须解析原生 JSON");
  expectMatch(pull, /applyAcademicImport\s*\(/, "pullNativeImport 必须把每份数据交给导入器");
});

check("主 frame 暂无结构时仍继续 resource、全文与 frame 回退", () => {
  const prepare = requireEmbeddedJavaScriptFunction(
    "prepareAcademicImport",
    (body) => body.includes("loginBlocked") && body.includes("portalOnly")
  );
  expectNoMatch(
    prepare,
    /if\s*\(\s*kind\s*===\s*['"]course['"]\s*\)\s*return\s*['"][^'"]*(?:手动选择学期|检索课表)/,
    "prepareAcademicImport 不得把主 frame 缺少课表结构当成终止条件"
  );
  expectNoMatch(
    prepare,
    /return\s*['"][^'"]*(?:打开或检索考试安排|进入考试安排页)[^'"]*['"]\s*;/,
    "prepareAcademicImport 不得把主 frame 缺少考试结构当成终止条件"
  );

  const run = requireEmbeddedJavaScriptFunction(
    "runAcademicImport",
    (body) => body.includes("prepareAcademicImport") && body.includes("collectResourcePayloads")
  );
  const prepareIndex = run.indexOf("prepareAcademicImport");
  const resourceIndex = run.indexOf("collectResourcePayloads", prepareIndex);
  const textIndex = run.indexOf("collect(kind)", resourceIndex);
  const frameIndex = run.indexOf("requestAcademicFrameImport", textIndex);
  if (!(prepareIndex >= 0 && resourceIndex > prepareIndex && textIndex > resourceIndex && frameIndex > textIndex)) {
    fail("runAcademicImport 必须依次保留 prepare → resource → 页面全文 → frame 缓存回退链");
  }
  const beforeResourceFallback = run.slice(prepareIndex, resourceIndex);
  expectNoMatch(
    beforeResourceFallback,
    /if\s*\(\s*[A-Za-z_$][A-Za-z0-9_$]*\s*!==?\s*true\s*\)\s*\{[\s\S]*?\breturn\s*;/,
    "prepare 返回“主 frame 暂无结构”后不能提前 return，必须继续 resource/text/frame 回退"
  );
});

check("教务 frame 变化采集有节流且离页时释放观察器", () => {
  const captureScript = requireSwiftFunction("academicFrameCaptureScript");
  expectMatch(captureScript, /new\s+MutationObserver\s*\(/, "frame 采集脚本必须监听异步渲染的 DOM 变化");
  expectMatch(
    captureScript,
    /\.observe\s*\([^;]+\{[\s\S]{0,180}childList\s*:\s*true[\s\S]{0,180}subtree\s*:\s*true/,
    "MutationObserver 必须覆盖子树新增与替换"
  );
  expectMatch(
    captureScript,
    /(?:schedule|throttl|debounc)[A-Za-z0-9_$]*[\s\S]{0,520}setTimeout\s*\(/i,
    "MutationObserver 回调必须经调度函数节流，不能每次变更都完整采集"
  );
  expectMatch(captureScript, /addEventListener\s*\(\s*['"]pagehide['"]/, "离开教务页时必须监听 pagehide 清理采集任务");
  expectMatch(captureScript, /\.disconnect\s*\(\s*\)/, "pagehide 清理必须断开 MutationObserver");
  expectMatch(captureScript, /clearTimeout\s*\(/, "pagehide 清理必须取消尚未执行的节流计时器");
});

check("每次打开教务门户都会丢弃旧 frame 快照", () => {
  const openPortal = requireSwiftFunction("openAcademicPortal");
  expectMatch(
    openPortal,
    /academicFrameSnapshots\.removeAll\s*\(\s*(?:keepingCapacity\s*:\s*(?:true|false)\s*)?\)/,
    "打开门户前必须清空上一次会话的 frame 快照，避免跨会话误导入"
  );
});

check("frame 缓存同时按新鲜度、内容分数与采集时间选优", () => {
  const cacheImport = requireSwiftFunction("importFromAcademicFrameCache");
  expectMatch(
    cacheImport,
    /\.filter\s*\{[^}]*now\s*-\s*\$0\.capturedAt\s*[<]=?\s*(?:[A-Za-z_][A-Za-z0-9_.]*|\d+(?:\.\d+)?)/,
    "frame 缓存必须过滤超出新鲜窗口的快照"
  );
  const sortStart = cacheImport.indexOf(".sorted");
  const sortEnd = cacheImport.indexOf(".first", sortStart);
  if (sortStart < 0 || sortEnd < 0) fail("frame 缓存必须在选取前排序");
  const ordering = cacheImport.slice(sortStart, sortEnd);
  expectMatch(ordering, /(?:courseScore|examScore)/, "frame 缓存排序必须优先考虑目标内容分数");
  expectMatch(ordering, /capturedAt/, "同等或相近分数时必须优先选择更新的 frame 快照");
});

check("本地应用与教务网页使用各自的 iOS 手势模式", () => {
  const interactionMode = requireSwiftFunction("applyWebInteractionMode", (body) => body.includes("academic: Bool"));
  const localStart = interactionMode.search(/if\s*!academic\s*\{/);
  const localEnd = interactionMode.indexOf("academicWebInteractionActive = false", localStart);
  const academicStart = interactionMode.indexOf("scrollView.minimumZoomScale", localEnd + 1);
  if (localStart < 0 || academicStart < 0) fail("applyWebInteractionMode 必须显式区分本地与教务模式");
  const localMode = interactionMode.slice(localStart, academicStart);
  const academicMode = interactionMode.slice(academicStart);
  expectMatch(localMode, /maximumZoomScale\s*=\s*1(?:\.0)?/, "本地应用必须锁定 1 倍缩放，保持原生式布局");
  expectMatch(localMode, /pinchGestureRecognizer\?\.isEnabled\s*=\s*false/, "本地应用必须关闭网页捏合缩放");
  expectMatch(localMode, /allowsBackForwardNavigationGestures\s*=\s*false/, "本地应用必须关闭网页历史侧滑，避免与应用手势冲突");
  expectMatch(academicMode, /maximumZoomScale\s*=\s*(?:[2-9]|[1-9]\d)(?:\.\d+)?/, "教务网页必须允许用户放大查看桌面版页面");
  expectMatch(academicMode, /pinchGestureRecognizer\?\.isEnabled\s*=\s*true/, "教务网页必须启用捏合缩放");
  expectMatch(academicMode, /allowsBackForwardNavigationGestures\s*=\s*true/, "教务网页必须启用 iOS 返回/前进侧滑");
});

check("教务网页提供明确的 iOS 返回、前进、刷新与回到鸦鸦操作栏", () => {
  expectMatch(swift, /UIImage\s*\(\s*systemName:\s*['"](?:chevron\.backward|arrow\.left)['"]\s*\)/, "iOS 教务操作栏必须提供返回按钮");
  expectMatch(swift, /UIImage\s*\(\s*systemName:\s*['"](?:chevron\.forward|arrow\.right)['"]\s*\)/, "iOS 教务操作栏必须提供前进按钮");
  expectMatch(swift, /UIImage\s*\(\s*systemName:\s*['"]arrow\.clockwise['"]\s*\)/, "iOS 教务操作栏必须提供刷新按钮");
  expectMatch(swift, /UIImage\s*\(\s*systemName:\s*['"](?:house|xmark|chevron\.down)['"]\s*\)/, "iOS 教务操作栏必须提供明确的回到鸦鸦按钮");
  expectMatch(swift, /canGoBack[\s\S]{0,240}\.goBack\s*\(\s*\)/, "返回按钮必须接入 WKWebView 历史栈");
  expectMatch(swift, /canGoForward[\s\S]{0,240}\.goForward\s*\(\s*\)/, "前进按钮必须接入 WKWebView 历史栈");
  expectMatch(swift, /\.reload\s*\(\s*\)/, "刷新按钮必须重载当前教务页");
  expectMatch(swift, /@objc[\s\S]{0,200}(?:return|home|close)[A-Za-z0-9_]*[\s\S]{0,300}loadLocalApp\s*\(/i, "回到鸦鸦按钮必须加载本地应用");

  const interactionMode = requireSwiftFunction("applyWebInteractionMode", (body) => body.includes("academic: Bool"));
  expectMatch(
    interactionMode,
    /(?:academic(?:Navigation|Web|Browser|Portal)(?:Bar|Toolbar|Controls?)|(?:navigation|browser|portal)(?:Bar|Toolbar|Controls?))\.isHidden\s*=\s*!?academic/i,
    "教务操作栏必须只在教务模式显示，本地应用中隐藏"
  );
});

check("startAcademicImport 打开交互式门户而不是伪装失效后台导入", () => {
  const startImport = requireSwiftFunction("startAcademicImport");
  expectNoMatch(startImport, /后台自动导入已移除|return\s+false/, "Swift 导入入口不得再返回失效后台流程提示");
  expectMatch(startImport, /normalizedAcademicImportKind\s*\(/, "导入入口必须保留课表/考试目标类型");
  expectMatch(startImport, /openAcademicPortal\s*\(/, "导入入口必须引导用户进入可操作的教务门户");
  expectMatch(startImport, /setPortalActionStatus\s*\([^)]*(?:手动|网页|进入|登录)/, "导入入口必须给出交互式门户的下一步提示");

  const nativeBridge = requireSwiftFunction("yayaNativeBridgeScript");
  const bridgeStartImport = nativeBridge.slice(
    nativeBridge.indexOf("startAcademicImport: function"),
    nativeBridge.indexOf("openFileImport: function")
  );
  expectNoMatch(bridgeStartImport, /后台自动导入已移除|return\s+false/, "YayaNative.startAcademicImport 不得伪装调用后直接失败");
  expectMatch(bridgeStartImport, /return\s+post\s*\(\s*['"]startAcademicImport['"]/, "YayaNative.startAcademicImport 必须把请求交给原生交互式门户");
});

check("跨域 frame 导入前主动刷新快照且最终状态不会被等待提示覆盖", () => {
  const captureScript = requireSwiftFunction("academicFrameCaptureScript");
  expectMatch(captureScript, /yaya-request-academic-snapshot/, "frame 采集脚本必须响应显式快照刷新请求");
  expectMatch(captureScript, /addEventListener\s*\(\s*['"]message['"]/, "跨域 frame 必须通过 postMessage 接收刷新请求");
  expectMatch(captureScript, /window\.frames\[[^\]]+\]\.postMessage/, "父 frame 必须把快照请求继续广播给嵌套 frame");
  expectNoMatch(captureScript, /window\.fetch\s*=|XMLHttpRequest\.prototype\.send\s*=/, "采集脚本不得改写教务页 fetch/XHR，避免破坏网页自身操作");
  expectMatch(captureScript, /function\s+postSnapshot\s*\(\s*force\s*\)/, "显式 frame 刷新必须能绕过普通签名去重");
  expectMatch(captureScript, /if\s*\(\s*!force\s*&&\s*signature\s*===/, "只有非强制采集可以因相同签名跳过");
  expectMatch(captureScript, /requestId:\s*activeRequestId/, "frame 快照必须带回本次刷新 requestId");

  const run = requireEmbeddedJavaScriptFunction(
    "runAcademicImport",
    (body) => body.includes("requestFreshFrameSnapshots") && body.includes("requestAcademicFrameImport")
  );
  const refreshIndex = run.indexOf("requestFreshFrameSnapshots");
  const waitIndex = run.indexOf("await sleep", refreshIndex);
  const finalStatusIndex = run.indexOf("setStatus", waitIndex);
  const postIndex = run.indexOf("requestAcademicFrameImport", finalStatusIndex);
  if (!(refreshIndex >= 0 && waitIndex > refreshIndex && finalStatusIndex > waitIndex && postIndex > finalStatusIndex)) {
    fail("frame 回退必须按 刷新请求 → 短等待 → 等待读取状态 → native cache 请求 执行");
  }
  expectMatch(run, /requestAcademicFrameImport['"],\s*\{\s*kind:\s*kind,\s*requestId:\s*frameRequestId/, "native cache 请求必须绑定本次 frame requestId");
  const requestRefresh = requireEmbeddedJavaScriptFunction("requestFreshFrameSnapshots");
  expectMatch(requestRefresh, /beginAcademicFrameRequest[\s\S]{0,180}window\.postMessage/, "必须先向原生登记 latest requestId，再让 frame 开始回传");
  const cacheImport = requireSwiftFunction("importFromAcademicFrameCache");
  expectMatch(cacheImport, /\$0\.requestId\s*==\s*requestId/, "Swift 只能选择与本次请求匹配的 frame 快照");
  expectMatch(cacheImport, /attempt\s*<\s*[3-6][\s\S]{0,280}DispatchQueue\.main\.asyncAfter/, "慢设备上 frame 尚未回传时原生端必须短窗口重试");
  expectMatch(cacheImport, /requestId\s*==\s*latestAcademicFrameRequestId/, "重试必须绑定最新请求，旧请求不得迟到导入");
  const storeSnapshot = requireSwiftFunction("storeAcademicFrameSnapshot");
  expectMatch(storeSnapshot, /requestId\s*!=\s*latestAcademicFrameRequestId[\s\S]{0,80}return/, "活动请求期间必须丢弃旧 requestId 的迟到快照");
});

check("frame 采集从 iOS 前进后退缓存恢复且自动采集有预算", () => {
  const captureScript = requireSwiftFunction("academicFrameCaptureScript");
  expectMatch(captureScript, /addEventListener\s*\(\s*['"]pageshow['"]\s*,\s*resumeFromCache/, "bfcache 返回时必须恢复 frame 采集");
  expectMatch(captureScript, /resumeFromCache\(event\)[\s\S]{0,180}event\.persisted/, "只有 bfcache 恢复事件才重装采集器");
  expectMatch(captureScript, /installSnapshotRequestBridge\(\)[\s\S]{0,120}observeChanges\(\)[\s\S]{0,120}captureNow\(true\)/, "恢复后必须重装消息桥、观察器并强制刷新");
  expectMatch(captureScript, /automaticCaptureBudget\s*=\s*[1-5]/, "自动 DOM 采集必须有小额预算，避免持续序列化大页面");
  expectMatch(captureScript, /automaticCaptureBudget\s*-=\s*1/, "每次自动采集必须消耗预算");
});

check("打开门户按当前页面幂等而非静默时间冷却", () => {
  const openPortal = requireSwiftFunction("openAcademicPortal");
  expectNoMatch(openPortal, /Date\(\)\.timeIntervalSince1970|portalOpenCooldown|lastPortalOpenAt/, "原生门户入口不得用时间冷却静默吞掉点击");
  expectMatch(openPortal, /isTrustedAcademicURL\(webView\.url\)/, "已在可信教务页时必须按页面状态幂等处理");
  expectMatch(platformBridge, /openAcademicPortal\(\)\s*\{[\s\S]{0,260}return\s+Boolean\(nativeCall\(/, "平台桥必须返回原生派发结果");
  expectNoMatch(platformBridge, /lastPortalBridgeOpenAt|PORTAL_OPEN_COOLDOWN_MS/, "平台桥不得再叠加第二层静默冷却");
  expectNoMatch(appScript, /lastPortalOpenAt|PORTAL_OPEN_COOLDOWN_MS/, "Web 应用不得再叠加时间冷却，重复点击应交给原生 URL 状态幂等处理");
});

check("不可信子 frame 不会把资源或认证跳转误开到 Safari", () => {
  const navigationPolicy = requireSwiftFunction(
    "webView",
    (body) => body.includes("decidePolicyFor navigationAction") && body.includes("WKNavigationActionPolicy")
  );
  expectMatch(navigationPolicy, /targetFrame\?\.isMainFrame\s*\?\?\s*true/, "外链策略必须明确判断主 frame");
  expectMatch(navigationPolicy, /isMainFrame\s*,\s*navigationAction\.navigationType\s*==\s*\.linkActivated[\s\S]{0,160}openExternalURL/, "只有用户点击的主 frame 外链可以打开 Safari");
  expectNoMatch(navigationPolicy, /if\s*\["http",\s*"https"\][\s\S]{0,120}\{\s*openExternalURL\(url\)/, "不得把所有 http(s) 子 frame 导航一律外开");
});

check("教务命名 frame 目标不会被 iOS 兼容脚本破坏", () => {
  const navigationHelper = requireSwiftFunction("injectPortalNavigationHelper");
  const accountHelper = requireSwiftFunction("injectPortalAccountHelper");
  for (const [name, helper] of [["导航", navigationHelper], ["账户", accountHelper]]) {
    expectNoMatch(helper, /(?:window|win)\.open\s*=\s*function/, `${name}辅助不得覆盖 window.open`);
    expectMatch(helper, /getAttribute\(['"]target['"]\)[\s\S]{0,100}!==\s*['"]_blank['"]/, `${name}辅助只能接管 _blank，必须保留 frmDesk 等命名 target`);
  }
});

check("导入投递在 Web ACK 后才出队并会继续下一批", () => {
  expectMatch(swift, /pendingImportDeliveryBatch\s*:\s*\[String\]/, "Swift 必须保留正在投递的教务批次直到 ACK");
  expectMatch(swift, /pendingFileImportDeliveryJson\s*:\s*String\?/, "Swift 必须保留正在投递的文件直到 ACK");
  expectMatch(swift, /pendingImportDeliveryId\s*=\s*""/, "教务在途批次必须有 delivery ID");
  expectMatch(swift, /pendingFileImportDeliveryId\s*=\s*""/, "文件在途项必须有 delivery ID");
  const importDelivery = requireSwiftFunction("deliverPendingImportIfNeeded");
  expectMatch(importDelivery, /drainPendingImportPayload\s*\(/, "教务投递必须复用未确认的 delivery batch");
  const fileDelivery = requireSwiftFunction("deliverPendingFileImportIfNeeded");
  expectMatch(fileDelivery, /drainPendingFileImportPayload\s*\(/, "文件投递必须复用未确认的 delivery payload");
  const importAck = requireSwiftFunction("acknowledgeAcademicImportDelivery");
  expectMatch(importAck, /deliveryId\s*==\s*pendingImportDeliveryId/, "教务 ACK 必须校验 delivery ID，迟到 ACK 不得清除新批次");
  expectMatch(importAck, /pendingImportDeliveryBatch\.removeAll\s*\(/, "只有教务 ACK 方法可以清空在途批次");
  expectMatch(importAck, /deliverPendingImportIfNeeded\s*\(/, "ACK 后必须继续投递下一批教务数据");
  const fileAck = requireSwiftFunction("acknowledgeNativeFileImportDelivery");
  expectMatch(fileAck, /deliveryId\s*==\s*pendingFileImportDeliveryId/, "文件 ACK 必须校验 delivery ID，迟到 ACK 不得清除新文件");
  expectMatch(fileAck, /pendingFileImportDeliveryJson\s*=\s*nil/, "只有文件 ACK 方法可以清空在途文件");
  expectMatch(fileAck, /deliverPendingFileImportIfNeeded\s*\(/, "文件 ACK 后必须继续投递下一项");
  expectMatch(platformBridge, /ackAcademicImport\(\)[\s\S]{0,160}nativeCall\(\s*["']ackAcademicImport["']/, "平台桥必须把教务 ACK 交给原生端");
  expectMatch(platformBridge, /nackAcademicImport\(\)[\s\S]{0,160}nativeCall\(\s*["']nackAcademicImport["']/, "平台桥必须把教务 NACK 交给原生端");
  expectMatch(appScript, /imports\.forEach\([\s\S]{0,180}ackAcademicImport/, "教务 JSON 成功分派给业务处理器后才可 ACK");
  expectMatch(appScript, /catch\s*\(error\)[\s\S]{0,240}__yayaPendingImport\s*=\s*raw[\s\S]{0,240}nackAcademicImport/, "JSON 或运行异常必须恢复 Web 槽并 NACK 保留原生批次");
  expectNoMatch(appScript, /finally\s*\{[\s\S]{0,120}ackAcademicImport/, "教务解析异常不得在 finally 中 ACK 丢弃数据");
  expectMatch(appScript, /isHandledNativeFileImportError\(error[\s\S]{0,180}acknowledge\(\)[\s\S]{0,180}else\s*\{[\s\S]{0,160}__yayaPendingFileImport\s*=\s*payload[\s\S]{0,120}reject\(\)/, "可识别的文件业务错误应提示后 ACK；仅运行异常恢复槽位并 NACK");
  expectNoMatch(appScript, /handleNativeFileImportReady[\s\S]{0,1500}finally\s*\{[\s\S]{0,100}acknowledge\(\)/, "文件解析异常不得在 finally 中 ACK");
});

check("页内导入按钮有防重复提交状态且工具面板适合手机宽度", () => {
  const run = requireEmbeddedJavaScriptFunction("runAcademicImport", (body) => body.includes("aria-busy"));
  expectMatch(run, /node\.disabled\s*=\s*true/, "采集中必须禁用当前导入按钮");
  expectMatch(run, /setAttribute\(\s*['"]aria-busy['"]\s*,\s*['"]true['"]\s*\)/, "采集中必须暴露 aria-busy 状态");
  expectMatch(run, /finally\s*\{[\s\S]*node\.disabled\s*=\s*false/, "采集结束必须恢复按钮");
  const controls = requireSwiftFunction("injectAcademicImportControlsV2");
  expectMatch(controls, /width:min\(286px,calc\(100vw - 20px\)\)/, "iOS 页内工具面板默认宽度必须控制在 286px");
  expectMatch(controls, /dataset\.yayaPanelMode\s*=\s*['"](?:login|tools)['"]/, "页内面板必须标记当前登录/工具模式");
  expectMatch(controls, /existing\s*&&\s*existing\.dataset\.yayaPanelMode\s*===\s*mode\)\s*return/, "MutationObserver 触发时同模式面板不得反复拆建");
});

check("有效载荷需要业务字段与时间结构双重证据", () => {
  const useful = requireEmbeddedJavaScriptFunction("hasUsefulPayload", (body) => body.includes("courseIdentity"));
  expectMatch(useful, /courseIdentity\s*&&\s*scheduleEvidence/, "课表不得只凭“课程/课表”等菜单词提前结束回退链");
  expectMatch(useful, /examIdentity\s*&&\s*examTime/, "考试不得只凭“考试”等菜单词提前结束回退链");
  expectMatch(useful, /structured\s*\|\|\s*text\.length\s*>=/, "无表格结构时必须要求足够长的内容证据");
});

check("原生学期和日期浮层受 safe area 约束且列表高度可压缩", () => {
  expectMatch(swift, /preferredScrollHeight\.priority\s*=\s*\.defaultHigh/, "长选项列表高度必须允许在横屏压缩");
  const safeTopCount = (swift.match(/topAnchor\.constraint\(greaterThanOrEqualTo:\s*overlay\.safeAreaLayoutGuide\.topAnchor/g) || []).length;
  const safeBottomCount = (swift.match(/bottomAnchor\.constraint\(lessThanOrEqualTo:\s*overlay\.safeAreaLayoutGuide\.bottomAnchor/g) || []).length;
  if (safeTopCount < 3 || safeBottomCount < 3) fail("三个原生选择浮层都必须限制在 safe area 顶部与底部以内");
});

check("本次修改的 Swift 内嵌教务脚本均可解析", () => {
  const scripts = [
    ["academicFrameCaptureScript", requireSwiftEmbeddedScript("academicFrameCaptureScript")],
    ["injectAcademicImportControlsV2", requireSwiftEmbeddedScript("injectAcademicImportControlsV2")]
  ];
  for (const [name, source] of scripts) {
    try {
      new vm.Script(source, { filename: `${name}.embedded.js` });
    } catch (error) {
      fail(`${name} 内嵌 JavaScript 语法错误：${error.message}`);
    }
  }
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
