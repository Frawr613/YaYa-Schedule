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
