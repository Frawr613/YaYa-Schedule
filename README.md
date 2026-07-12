# 鸦鸦日程 iOS 2.0 Xcode 工程

这是鸦鸦日程 iOS 2.0 的 Xcode 工程包，不内置个人课表数据。工程以当前十层 Web 架构为核心界面，外层使用 iOS 原生 Swift + 仅承载本地资源的 WKWebView，并接入 iOS 通知、小组件、系统浏览器课表导出、文件导入和前端平台桥。

## 已包含

- 主 App：`YayaScheduleClean`
- iOS 小组件扩展：`YayaScheduleWidget`
- 当前 Web 资源：十层结构、模板/主题桥接、内置输入组件、DDL 分页、特殊变更等
- iOS 平台桥：`YayaNative`
  - `openAcademicPortal`
  - `openFileImport`
  - `ackNativeFileImport`
  - `nackNativeFileImport`
  - `getReminderPermissionStatus`
  - `requestReminderPermissions`
  - `requestNotificationPermission`
  - `scheduleReminderNotifications`
  - `scheduleDdlNotifications`（兼容旧入口）
  - `updateHomeWidget`
- 教务导入使用系统浏览器与教务网页自身的导出能力，不在 App 内打开远程教务网页，不保存门户账号，也不向教务页面注入脚本
- 课表导出流程：系统浏览器登录信息门户 → 进入“教学安排”或“网上选课” → “我的课表” → 选择学期 → 检索 → 网页导出“学生选课课程表.xls”
- 导出的课表可回到鸦鸦日程使用系统文件选择器导入，也可在浏览器下载列表或系统分享面板中选择“用鸦鸦日程打开”
- 文件回传在 Web 端确认收到后才从 Swift 在途队列移除；本地 WebView 重载时会重新投递，连续文件会逐项继续
- 通知：DDL/日程提醒统一调度，新增/修改后会重新挂载完整提醒队列，最多保留最近 64 条待触发提醒，并请求/使用系统默认提示音
- 特殊变更：移动/取消拆成浮窗标题下方分页 chip，切换复用概览页平滑翻页，卡片操作通过滑动露出
- 小组件：最近 DDL + 最近课程/日程，读取 App Group 本地缓存，配色跟随当前主题/自定义主题变化，进行中日程显示进度

## 在 Mac 上打开

1. 解压工程包。
2. 用 Xcode 打开 `YayaScheduleClean.xcodeproj`。
3. 在 Signing & Capabilities 里选择你的 Apple Team。
4. 主 App 和 `YayaScheduleWidget` 都启用 App Groups，组名使用：
   `group.com.xuyunfan.yayaschedule`
5. 连接 iPhone 后可直接运行到设备。
6. 需要 `.ipa` 时，使用 `Product > Archive`，再 `Distribute App` 导出。

## 真实编译环境

本仓库已加入 GitHub Actions macOS 编译流水线：

- `.github/workflows/ios-compile.yml`
- 编译主 App：`YayaScheduleClean`
- 编译 Widget：`YayaScheduleWidget`
- 默认生成 iOS Simulator 编译产物，不需要本地 Windows 安装 Xcode

更完整的跨平台环境说明见：

- `跨平台真实编译环境.md`

## Web 单一真源

`YayaScheduleClean/Web` 是跨平台 Web 界面的唯一权威源。Android、预览目录或其他打包工程不应再单独修改同名资源，而应使用同步脚本复制并校验 SHA-256：

```powershell
.\scripts\Sync-WebAssets.ps1 -Destination '<Android assets 目录>'
.\scripts\Sync-WebAssets.ps1 -Destination '<Android assets 目录>' -CheckOnly
```

多个目标可一次传入，例如 Android 的 `main/assets` 和 flavor `assets`。任一文件缺失或哈希不一致时，脚本会立即失败，避免 iOS/Android 在不同的 `app.js`、桥接或样式上继续漂移。

## Bundle

- 主 App Bundle ID：`com.xuyunfan.yayaschedule.clean`
- 小组件 Bundle ID：`com.xuyunfan.yayaschedule.clean.widget`
- 版本：`2.0`
