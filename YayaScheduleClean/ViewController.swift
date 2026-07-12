import UIKit
import WebKit
import WidgetKit
import UserNotifications
import UniformTypeIdentifiers
import Security

private final class WeakScriptMessageDelegate: NSObject, WKScriptMessageHandler {
    weak var delegate: WKScriptMessageHandler?

    init(_ delegate: WKScriptMessageHandler) {
        self.delegate = delegate
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        delegate?.userContentController(userContentController, didReceive: message)
    }
}

private struct ReminderNotificationPlan {
    let identifier: String
    let title: String
    let body: String
    let fireDate: Date
}

private final class ReminderNotificationIdCollector: @unchecked Sendable {
    private let lock = NSLock()
    private var ids: [String] = []

    func append(_ id: String) {
        lock.lock()
        defer { lock.unlock() }
        ids.append(id)
    }

    func values() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        return ids
    }
}

final class ViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, UNUserNotificationCenterDelegate, UIDocumentPickerDelegate {
    private let appGroupIdentifier = "group.com.xuyunfan.yayaschedule"
    private let widgetPayloadKey = "homeWidgetPayload"
    private let widgetPayloadSignatureKey = "homeWidgetPayloadSignature"
    private let widgetKind = "YayaScheduleWidget"
    private let reminderNotificationIdsKey = "reminderNotificationIds"
    private let reminderNotificationPayloadKey = "reminderNotificationPayload"
    private let reminderScheduledCountKey = "reminderScheduledCount"
    private let reminderLastSyncAtKey = "reminderLastSyncAt"
    private let legacyDdlNotificationIdsKey = "ddlNotificationIds"
    private let legacyDdlNotificationPayloadKey = "ddlNotificationPayload"
    private let accountUsernameKey = "portalUsername"
    private let accountPasswordKey = "portalPassword"
    private let browserHandoffCleanupVersionKey = "bnuBrowserHandoffCleanupVersion"
    private let browserHandoffCleanupVersion = 1
    private let portalURL = URL(string: "https://one.bnu.edu.cn/")!
    private let externalOpenCooldown: TimeInterval = 1.2
    private let nativeFileImportMaxBytes = 12 * 1024 * 1024
    private let supportedImportFilenameExtensions: Set<String> = ["xls", "html", "htm", "csv", "tsv", "txt", "mht", "mhtml"]
    private static let reminderDateFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.dateFormat = "yyyy-MM-dd HH:mm"
        formatter.isLenient = false
        return formatter
    }()
    private static let reminderDateFormatterLock = NSLock()

    private static func parseReminderDate(date: String, time: String) -> Date? {
        reminderDateFormatterLock.lock()
        defer { reminderDateFormatterLock.unlock() }
        return reminderDateFormatter.date(from: "\(date) \(time)")
    }

    private var webView: WKWebView!
    private var pendingFileImportJsonQueue: [String] = []
    private var pendingFileImportDeliveryJson: String?
    private var pendingFileImportDeliveryId = ""
    private var failedFileImportDeliveryId = ""
    private var lastExternalOpenURL = ""
    private var lastExternalOpenAt: TimeInterval = 0
    private var reminderScheduleGeneration = 0
    private var lastReminderSchedulePayload = ""
    private var lastReminderScheduleAt: TimeInterval = 0
    private var lastActiveReminderRefreshAt: TimeInterval = 0
    private var lastReminderPermissionStatusPayload = ""
    private var lastReminderPermissionStatusAt: TimeInterval = 0
    private var reminderPermissionStatusRequestInFlight = false
    private var widgetReloadWorkItem: DispatchWorkItem?
    private var widgetPayloadGeneration = 0
    private var lastKeyboardInset: CGFloat = -1

    override func loadView() {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
        configuration.websiteDataStore = .default()
        configuration.userContentController.addUserScript(Self.iosInteractionGuardScript())
        configuration.userContentController.addUserScript(Self.yayaNativeBridgeScript())
        configuration.userContentController.add(WeakScriptMessageDelegate(self), name: "yayaBridge")

        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsLinkPreview = false
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 0.96, green: 0.97, blue: 1.0, alpha: 1.0)
        webView.scrollView.contentInsetAdjustmentBehavior = .never

        let rootView = UIView(frame: .zero)
        rootView.backgroundColor = UIColor(red: 0.96, green: 0.97, blue: 1.0, alpha: 1.0)
        webView.translatesAutoresizingMaskIntoConstraints = false
        rootView.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: rootView.topAnchor),
            webView.leadingAnchor.constraint(equalTo: rootView.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: rootView.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: rootView.bottomAnchor)
        ])
        view = rootView
        configureWebViewScrollBehavior()
    }

    deinit {
        widgetReloadWorkItem?.cancel()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "yayaBridge")
        NotificationCenter.default.removeObserver(self)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        removeLegacyAcademicBrowserDataIfNeeded()
        UNUserNotificationCenter.current().delegate = self
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleKeyboardWillChangeFrame),
            name: UIResponder.keyboardWillChangeFrameNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleKeyboardWillHide),
            name: UIResponder.keyboardWillHideNotification,
            object: nil
        )
        loadLocalApp()
    }

    private func configureWebViewScrollBehavior() {
        let scrollView = webView.scrollView
        scrollView.delaysContentTouches = false
        scrollView.canCancelContentTouches = true
        scrollView.keyboardDismissMode = .interactive
        scrollView.minimumZoomScale = 1
        scrollView.maximumZoomScale = 1
        scrollView.bouncesZoom = false
        scrollView.pinchGestureRecognizer?.isEnabled = false
        webView.allowsBackForwardNavigationGestures = false
    }

    @objc private func handleKeyboardWillChangeFrame(_ notification: Notification) {
        pushKeyboardInset(from: notification, hidden: false)
    }

    @objc private func handleKeyboardWillHide(_ notification: Notification) {
        pushKeyboardInset(from: notification, hidden: true)
    }

    private func pushKeyboardInset(from notification: Notification, hidden: Bool) {
        guard Thread.isMainThread else {
            DispatchQueue.main.async { [weak self] in
                self?.pushKeyboardInset(from: notification, hidden: hidden)
            }
            return
        }
        let inset: CGFloat
        if hidden {
            inset = 0
        } else if let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect {
            let keyboardFrame = view.convert(frame, from: nil)
            inset = max(0, view.bounds.maxY - keyboardFrame.minY - view.safeAreaInsets.bottom)
        } else {
            inset = 0
        }
        pushKeyboardInset(inset)
    }

    private func pushKeyboardInset(_ inset: CGFloat) {
        let roundedInset = max(0, (inset * 10).rounded() / 10)
        guard abs(roundedInset - lastKeyboardInset) >= 1 else { return }
        lastKeyboardInset = roundedInset
        let script = """
        (function() {
          var inset = \(String(format: "%.1f", Double(roundedInset)));
          window.__yayaIosKeyboardInset = inset;
          try {
            document.documentElement.style.setProperty('--yaya-ios-keyboard-inset', inset + 'px');
            window.YayaLayers && window.YayaLayers.registerRuntime && window.YayaLayers.registerRuntime('platform', { iosKeyboardInset: inset, iosKeyboardInsetReady: true });
            window.dispatchEvent(new CustomEvent('yaya-ios-keyboard-inset-updated', { detail: { inset: inset } }));
          } catch (error) {}
        })();
        """
        webView.evaluateJavaScript(script)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === self.webView, isLocalAppURL(webView.url) else { return }
        pushKeyboardInset(lastKeyboardInset < 0 ? 0 : lastKeyboardInset)
        pushReminderPermissionStatus()
        deliverPendingFileImportIfNeeded()
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        if isLocalAppURL(url) {
            decisionHandler(.allow)
            return
        }
        if ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
            if navigationAction.navigationType == .linkActivated,
               navigationAction.targetFrame?.isMainFrame != false {
                openExternalURL(url)
            }
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        guard navigationAction.targetFrame == nil, let url = navigationAction.request.url else {
            return nil
        }
        if isLocalAppURL(url) {
            webView.load(navigationAction.request)
        } else if ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
                  navigationAction.navigationType == .linkActivated {
            openExternalURL(url)
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame _: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        DispatchQueue.main.async { [weak self] in
            let alert = UIAlertController(title: "鸦鸦日程", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "好", style: .default) { _ in
                completionHandler()
            })
            guard let presenter = self?.webDialogPresenter() else {
                completionHandler()
                return
            }
            presenter.present(alert, animated: true)
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === self.webView else { return }
        loadLocalApp()
    }

    private func webDialogPresenter() -> UIViewController? {
        guard view.window != nil else { return nil }
        var presenter: UIViewController = self
        while let next = presenter.presentedViewController {
            presenter = next
        }
        return presenter is UIAlertController ? nil : presenter
    }

    private func openExternalURL(_ url: URL) {
        guard Thread.isMainThread else {
            DispatchQueue.main.async { [weak self] in
                self?.openExternalURL(url)
            }
            return
        }
        let now = Date().timeIntervalSince1970
        let key = url.absoluteString
        if key == lastExternalOpenURL, now - lastExternalOpenAt < externalOpenCooldown {
            return
        }
        lastExternalOpenURL = key
        lastExternalOpenAt = now
        UIApplication.shared.open(url, options: [:]) { [weak self] success in
            guard !success else { return }
            DispatchQueue.main.async {
                guard self?.lastExternalOpenURL == key else { return }
                self?.lastExternalOpenURL = ""
                self?.lastExternalOpenAt = 0
            }
        }
    }

    private func loadLocalApp() {
        guard let url = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "Web"),
              let webRoot = Bundle.main.resourceURL?.appendingPathComponent("Web") else {
            return
        }
        webView.loadFileURL(url, allowingReadAccessTo: webRoot)
    }

    private func isAllowedBridgeMessage(_ message: WKScriptMessage, type _: String) -> Bool {
        guard let sourceWebView = message.webView,
              sourceWebView === webView else {
            return false
        }

        let frameInfo = message.frameInfo
        let requestURL = frameInfo.request.url
        let origin = frameInfo.securityOrigin
        let originScheme = origin.`protocol`.lowercased()
        let isLocalFileOrigin = (originScheme == "file" || originScheme.isEmpty) && origin.host.isEmpty

        return frameInfo.isMainFrame && isLocalAppURL(requestURL) && isLocalFileOrigin
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "yayaBridge",
              let body = message.body as? [String: Any],
              let type = body["type"] as? String,
              isAllowedBridgeMessage(message, type: type) else {
            return
        }

        switch type {
        case "updateHomeWidget":
            saveWidgetPayload(body["payload"] ?? body)
        case "scheduleReminderNotifications", "scheduleDdlNotifications":
            scheduleReminderNotifications(stringValue(body["payload"]))
        case "requestNotificationPermission":
            requestIOSNotificationPermission(openSettingsWhenDenied: false)
        case "requestReminderPermissions":
            requestIOSNotificationPermission(openSettingsWhenDenied: true)
        case "requestBackgroundRunPermission":
            pushReminderPermissionStatus()
        case "setLauncherIcon":
            setLauncherIcon(stringValue(body["iconId"]))
        case "openAcademicPortal":
            openAcademicPortal()
        case "openFileImport":
            openNativeFileImport()
        case "ackNativeFileImport":
            acknowledgeNativeFileImportDelivery(body)
        case "nackNativeFileImport":
            rejectNativeFileImportDelivery(body)
        default:
            break
        }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        guard notification.request.content.categoryIdentifier != "reminder" else {
            completionHandler([])
            return
        }
        if #available(iOS 14.0, *) {
            completionHandler([.banner, .list])
        } else {
            completionHandler([.alert])
        }
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        center.removeDeliveredNotifications(withIdentifiers: [response.notification.request.identifier])
        DispatchQueue.main.async { [weak self] in
            self?.loadLocalApp()
        }
        completionHandler()
    }

    private func openAcademicPortal() {
        openExternalURL(portalURL)
    }

    private func openNativeFileImport() {
        discardFailedFileImportDeliveryBeforeNewSelection()
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: supportedImportContentTypes(), asCopy: true)
        picker.delegate = self
        picker.allowsMultipleSelection = false
        picker.modalPresentationStyle = .formSheet
        guard let presenter = webDialogPresenter() else {
            deliverNativeFileImportError("当前无法打开文件选择")
            return
        }
        presenter.present(picker, animated: true)
    }

    private func discardFailedFileImportDeliveryBeforeNewSelection() {
        if !failedFileImportDeliveryId.isEmpty, failedFileImportDeliveryId == pendingFileImportDeliveryId {
            pendingFileImportDeliveryJson = nil
            pendingFileImportDeliveryId = ""
            failedFileImportDeliveryId = ""
        }
    }

    private func supportedImportContentTypes() -> [UTType] {
        var types: [UTType] = [.html, .plainText, .commaSeparatedText]
        ["xls", "csv", "tsv", "html", "htm", "mht", "mhtml", "txt"].compactMap { UTType(filenameExtension: $0) }.forEach { type in
            if !types.contains(type) {
                types.append(type)
            }
        }
        return types
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url = urls.first else { return }
        importExternalScheduleFile(at: url)
    }

    func importExternalScheduleFile(at url: URL) {
        guard Thread.isMainThread else {
            DispatchQueue.main.async { [weak self] in
                self?.importExternalScheduleFile(at: url)
            }
            return
        }
        loadViewIfNeeded()
        discardFailedFileImportDeliveryBeforeNewSelection()
        let filename = url.lastPathComponent.isEmpty ? "iOS 文件导入" : url.lastPathComponent
        guard url.isFileURL else {
            deliverNativeFileImportError("请先在浏览器下载课表文件，再选择用鸦鸦日程打开")
            ensureLocalAppForFileDelivery()
            return
        }
        guard supportedImportFilenameExtensions.contains(url.pathExtension.lowercased()) else {
            deliverNativeFileImportError("不支持该文件类型，请选择 XLS、HTML、CSV、TSV、TXT 或 MHTML 课表文件")
            ensureLocalAppForFileDelivery()
            return
        }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            let scoped = url.startAccessingSecurityScopedResource()
            defer {
                if scoped {
                    url.stopAccessingSecurityScopedResource()
                }
            }
            do {
                let values = try? url.resourceValues(forKeys: [.fileSizeKey])
                if let size = values?.fileSize, size > self.nativeFileImportMaxBytes {
                    DispatchQueue.main.async {
                        self.deliverNativeFileImportError("文件过大，请选择 12MB 以内的课表文件")
                        self.ensureLocalAppForFileDelivery()
                    }
                    return
                }
                let data = try Data(contentsOf: url)
                DispatchQueue.main.async {
                    let localPageIsActive = self.isLocalAppURL(self.webView?.url)
                    if self.deliverNativeFileImport(name: filename, data: data, preferDeferred: !localPageIsActive),
                       !localPageIsActive {
                        self.loadLocalApp()
                    }
                }
            } catch {
                DispatchQueue.main.async {
                    self.deliverNativeFileImportError("文件读取失败，请重新选择课表文件")
                    self.ensureLocalAppForFileDelivery()
                }
            }
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        deliverNativeFileImportCancelled()
    }

    private func ensureLocalAppForFileDelivery() {
        if !isLocalAppURL(webView?.url) {
            loadLocalApp()
        }
    }

    @discardableResult
    private func deliverNativeFileImport(name: String, data: Data, preferDeferred: Bool = false) -> Bool {
        guard data.count <= nativeFileImportMaxBytes else {
            deliverNativeFileImportError("文件过大，请选择 12MB 以内的课表文件")
            return false
        }
        let payload: [String: Any] = [
            "name": name,
            "base64": data.base64EncodedString()
        ]
        guard JSONSerialization.isValidJSONObject(payload),
              let jsonData = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: jsonData, encoding: .utf8) else {
            deliverNativeFileImportError("文件导入失败，请重新选择")
            return false
        }
        pendingFileImportJsonQueue.append(json)
        if !preferDeferred, isLocalAppURL(webView?.url) {
            deliverPendingFileImportIfNeeded()
        }
        return true
    }

    private func deliverNativeFileImportError(_ message: String) {
        let payload: [String: Any] = [
            "error": true,
            "message": message
        ]
        guard JSONSerialization.isValidJSONObject(payload),
              let jsonData = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: jsonData, encoding: .utf8) else {
            return
        }
        pendingFileImportJsonQueue.append(json)
        if isLocalAppURL(webView?.url) {
            deliverPendingFileImportIfNeeded()
        }
    }

    private func deliverNativeFileImportCancelled() {
        let payload: [String: Any] = [
            "cancelled": true,
            "message": "已取消文件选择"
        ]
        guard JSONSerialization.isValidJSONObject(payload),
              let jsonData = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: jsonData, encoding: .utf8) else {
            return
        }
        pendingFileImportJsonQueue.append(json)
        if isLocalAppURL(webView?.url) {
            deliverPendingFileImportIfNeeded()
        }
    }

    private func removeLegacyAcademicBrowserDataIfNeeded() {
        let defaults = UserDefaults.standard
        guard defaults.integer(forKey: browserHandoffCleanupVersionKey) < browserHandoffCleanupVersion else { return }

        let keychainQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.xuyunfan.yayaschedule.portal",
            kSecAttrAccount as String: "academic-portal"
        ]
        SecItemDelete(keychainQuery as CFDictionary)
        defaults.removeObject(forKey: accountUsernameKey)
        defaults.removeObject(forKey: accountPasswordKey)

        let dataStore = WKWebsiteDataStore.default()
        let dataTypes = WKWebsiteDataStore.allWebsiteDataTypes()
        dataStore.fetchDataRecords(ofTypes: dataTypes) { records in
            let bnuRecords = records.filter { record in
                let name = record.displayName.lowercased()
                return name == "bnu.edu.cn" || name.hasSuffix(".bnu.edu.cn")
            }
            let finish = {
                defaults.set(self.browserHandoffCleanupVersion, forKey: self.browserHandoffCleanupVersionKey)
            }
            guard !bnuRecords.isEmpty else {
                finish()
                return
            }
            dataStore.removeData(ofTypes: dataTypes, for: bnuRecords, completionHandler: finish)
        }
    }

    private func setLauncherIcon(_ iconId: String) {
        guard UIApplication.shared.supportsAlternateIcons else {
            pushLauncherIconStatus(iconId: iconId, success: false, message: "当前系统不支持切换图标")
            return
        }
        let normalizedIconId = normalizedLauncherIconId(iconId)
        let iconName = launcherIconName(for: normalizedIconId)
        guard UIApplication.shared.alternateIconName != iconName else {
            pushLauncherIconStatus(iconId: normalizedIconId, success: true, message: "图标已是当前选择")
            return
        }
        UIApplication.shared.setAlternateIconName(iconName) { [weak self] error in
            DispatchQueue.main.async {
                if let error {
                    self?.pushLauncherIconStatus(iconId: normalizedIconId, success: false, message: "图标切换失败：\(error.localizedDescription)")
                } else {
                    self?.pushLauncherIconStatus(iconId: normalizedIconId, success: true, message: "图标已切换")
                }
            }
        }
    }

    private func normalizedLauncherIconId(_ iconId: String) -> String {
        switch iconId {
        case "cartoon", "minimal", "transparent":
            return iconId
        default:
            return "cartoon"
        }
    }

    private func launcherIconName(for iconId: String) -> String? {
        switch iconId {
        case "cartoon":
            return "CartoonIcon"
        case "minimal":
            return "MinimalIcon"
        case "transparent":
            return "TransparentIcon"
        default:
            return "CartoonIcon"
        }
    }

    private func pushLauncherIconStatus(iconId: String, success: Bool, message: String) {
        let payload: [String: Any] = [
            "iconId": iconId,
            "success": success,
            "message": message
        ]
        guard
            let data = try? JSONSerialization.data(withJSONObject: payload),
            let json = String(data: data, encoding: .utf8)
        else {
            return
        }
        let script = """
        window.__yayaLauncherIconStatus = \(json);
        try { window.dispatchEvent(new CustomEvent('yaya-launcher-icon-updated', { detail: window.__yayaLauncherIconStatus })); } catch (error) {}
        """
        webView.evaluateJavaScript(script)
    }

    private func drainPendingFileImportPayload() -> String {
        if let pendingFileImportDeliveryJson { return pendingFileImportDeliveryJson }
        guard !pendingFileImportJsonQueue.isEmpty else { return "" }
        let json = pendingFileImportJsonQueue.removeFirst()
        pendingFileImportDeliveryJson = json
        pendingFileImportDeliveryId = UUID().uuidString
        failedFileImportDeliveryId = ""
        return json
    }

    private func acknowledgeNativeFileImportDelivery(_ body: [String: Any]) {
        let deliveryId = stringValue(body["deliveryId"])
        guard !deliveryId.isEmpty,
              deliveryId == pendingFileImportDeliveryId,
              pendingFileImportDeliveryJson != nil else { return }
        pendingFileImportDeliveryJson = nil
        pendingFileImportDeliveryId = ""
        failedFileImportDeliveryId = ""
        if isLocalAppURL(webView.url) {
            deliverPendingFileImportIfNeeded()
        }
    }

    private func rejectNativeFileImportDelivery(_ body: [String: Any]) {
        let deliveryId = stringValue(body["deliveryId"])
        guard !deliveryId.isEmpty, deliveryId == pendingFileImportDeliveryId else { return }
        failedFileImportDeliveryId = deliveryId
    }

    private func deliverPendingFileImportIfNeeded() {
        let json = drainPendingFileImportPayload()
        guard !json.isEmpty else { return }
        let script = """
        window.__yayaPendingFileImport = \(json);
        window.__yayaPendingFileImportDeliveryId = \(Self.javaScriptStringLiteral(pendingFileImportDeliveryId));
        try {
          window.dispatchEvent(new CustomEvent('yaya-native-file-import-ready', { detail: window.__yayaPendingFileImport }));
        } catch (error) {
          try { window.dispatchEvent(new Event('yaya-native-file-import-ready')); } catch (ignored) {}
        }
        """
        webView.evaluateJavaScript(script)
    }

    private func isLocalAppURL(_ url: URL?) -> Bool {
        guard let url,
              url.isFileURL,
              let bundledURL = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "Web") else {
            return false
        }
        return url.standardizedFileURL.path == bundledURL.standardizedFileURL.path
    }

    private func hasNotificationAuthorization(_ completion: @escaping (Bool) -> Void) {
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            let granted: Bool
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral:
                granted = true
            case .notDetermined, .denied:
                granted = false
            @unknown default:
                granted = false
            }
            DispatchQueue.main.async {
                completion(granted)
            }
        }
    }

    private func collectReminderNotificationIdsToClear(
        storedIds: [String],
        completion: @escaping ([String]) -> Void
    ) {
        let center = UNUserNotificationCenter.current()
        center.getPendingNotificationRequests { pendingRequests in
            let pendingIds = pendingRequests
                .map(\.identifier)
                .filter { $0.hasPrefix("reminder-") }
            center.getDeliveredNotifications { deliveredNotifications in
                let deliveredIds = deliveredNotifications
                    .map { $0.request.identifier }
                    .filter { $0.hasPrefix("reminder-") }
                let ids = Array(Set(storedIds + pendingIds + deliveredIds))
                DispatchQueue.main.async {
                    completion(ids)
                }
            }
        }
    }

    private func requestIOSNotificationPermission(openSettingsWhenDenied: Bool) {
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { [weak self] settings in
            guard let self else { return }
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral:
                DispatchQueue.main.async { [weak self] in
                    self?.refreshStoredReminderStateAfterPermission()
                }
            case .notDetermined:
                center.requestAuthorization(options: [.alert, .sound, .badge]) { [weak self] granted, _ in
                    if granted {
                        DispatchQueue.main.async {
                            self?.refreshStoredReminderStateAfterPermission()
                        }
                    } else {
                        DispatchQueue.main.async {
                            self?.pushReminderPermissionStatus(force: true)
                        }
                    }
                }
            case .denied:
                if openSettingsWhenDenied {
                    self.openIOSNotificationSettings()
                } else {
                    self.pushReminderPermissionStatus(force: true)
                }
            @unknown default:
                self.pushReminderPermissionStatus(force: true)
            }
        }
    }

    private func openIOSNotificationSettings() {
        DispatchQueue.main.async { [weak self] in
            guard let url = URL(string: UIApplication.openSettingsURLString) else {
                self?.pushReminderPermissionStatus(force: true)
                return
            }
            if UIApplication.shared.canOpenURL(url) {
                UIApplication.shared.open(url, options: [:]) { [weak self] success in
                    guard !success else { return }
                    DispatchQueue.main.async {
                        self?.pushReminderPermissionStatus(force: true)
                    }
                }
            } else {
                self?.pushReminderPermissionStatus(force: true)
            }
        }
    }

    private func pushReminderPermissionStatus(force: Bool = false) {
        guard Thread.isMainThread else {
            DispatchQueue.main.async { [weak self] in
                self?.pushReminderPermissionStatus(force: force)
            }
            return
        }
        let now = Date().timeIntervalSince1970
        if !force && now - lastReminderPermissionStatusAt < 2.0 {
            return
        }
        if !force && reminderPermissionStatusRequestInFlight {
            return
        }
        reminderPermissionStatusRequestInFlight = true
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { [weak self] settings in
            center.getPendingNotificationRequests { requests in
                guard let self else { return }
                let reminderRequests = requests.filter { $0.identifier.hasPrefix("reminder-") }
                let defaults = UserDefaults.standard
                let storedCount: Int
                if defaults.object(forKey: self.reminderScheduledCountKey) == nil {
                    storedCount = reminderRequests.count
                } else {
                    storedCount = defaults.integer(forKey: self.reminderScheduledCountKey)
                }
                let canNotify: Bool
                let notificationState: String
                switch settings.authorizationStatus {
                case .authorized:
                    canNotify = true
                    notificationState = "granted"
                case .provisional:
                    canNotify = true
                    notificationState = "provisional"
                case .ephemeral:
                    canNotify = true
                    notificationState = "ephemeral"
                case .denied:
                    canNotify = false
                    notificationState = "blocked"
                case .notDetermined:
                    canNotify = false
                    notificationState = "ask"
                @unknown default:
                    canNotify = false
                    notificationState = "unknown"
                }
                let soundState: String
                let canSound: Bool
                switch settings.soundSetting {
                case .enabled:
                    soundState = "enabled"
                    canSound = true
                case .disabled:
                    soundState = "blocked"
                    canSound = false
                case .notSupported:
                    soundState = "notSupported"
                    canSound = true
                @unknown default:
                    soundState = "unknown"
                    canSound = false
                }
                let payload: [String: Any] = [
                    "native": true,
                    "platform": "ios",
                    "notifications": notificationState,
                    "sound": soundState,
                    "exactAlarms": "not-required",
                    "backgroundRun": "ios-managed",
                    "scheduledCount": storedCount,
                    "lastSyncAt": defaults.double(forKey: self.reminderLastSyncAtKey),
                    "canNotify": canNotify,
                    "canSound": canSound,
                    "canExact": true,
                    "canBackground": true,
                    "needsAction": !canNotify || (canNotify && !canSound)
                ]
                guard JSONSerialization.isValidJSONObject(payload),
                      let data = try? JSONSerialization.data(withJSONObject: payload),
                      let json = String(data: data, encoding: .utf8) else {
                    DispatchQueue.main.async {
                        self.reminderPermissionStatusRequestInFlight = false
                    }
                    return
                }
                DispatchQueue.main.async {
                    self.reminderPermissionStatusRequestInFlight = false
                    let now = Date().timeIntervalSince1970
                    if !force,
                       json == self.lastReminderPermissionStatusPayload,
                       now - self.lastReminderPermissionStatusAt < 2.0 {
                        return
                    }
                    self.lastReminderPermissionStatusPayload = json
                    self.lastReminderPermissionStatusAt = now
                    let script = """
                    window.__yayaReminderPermissionStatus = \(Self.javaScriptStringLiteral(json));
                    try { window.dispatchEvent(new Event('yaya-reminder-permission-updated')); } catch (error) {}
                    """
                    self.webView.evaluateJavaScript(script)
                }
            }
        }
    }

    private func refreshStoredReminderStateAfterPermission() {
        rescheduleStoredReminderNotifications()
        pushReminderPermissionStatus(force: true)
    }

    @objc private func handleAppDidBecomeActive() {
        rescheduleStoredReminderNotifications()
        pushReminderPermissionStatus()
    }

    private func rescheduleStoredReminderNotifications() {
        let defaults = UserDefaults.standard
        let payload = defaults.string(forKey: reminderNotificationPayloadKey)
            ?? defaults.string(forKey: legacyDdlNotificationPayloadKey)
            ?? ""
        guard !payload.isEmpty else { return }
        let now = Date().timeIntervalSince1970
        if payload == lastReminderSchedulePayload,
           now - lastActiveReminderRefreshAt < 15 * 60 {
            pushReminderPermissionStatus()
            return
        }
        scheduleReminderNotifications(payload, persistPayload: false)
    }

    private func scheduleReminderNotifications(_ rawPayload: String, persistPayload: Bool = true) {
        reminderScheduleGeneration += 1
        let generation = reminderScheduleGeneration
        let center = UNUserNotificationCenter.current()
        let defaults = UserDefaults.standard
        let safePayload = rawPayload.isEmpty ? "[]" : rawPayload
        let nowTick = Date().timeIntervalSince1970
        if persistPayload {
            defaults.set(safePayload, forKey: reminderNotificationPayloadKey)
            defaults.removeObject(forKey: legacyDdlNotificationPayloadKey)
        }
        if safePayload == lastReminderSchedulePayload && nowTick - lastReminderScheduleAt < 2.5 {
            pushReminderPermissionStatus()
            return
        }
        lastReminderSchedulePayload = safePayload
        lastReminderScheduleAt = nowTick
        lastActiveReminderRefreshAt = nowTick
        let storedOldIds = Array(Set(
            (defaults.stringArray(forKey: reminderNotificationIdsKey) ?? [])
                + (defaults.stringArray(forKey: legacyDdlNotificationIdsKey) ?? [])
        ))

        func clearPendingQueue(idsToClear: [String] = storedOldIds) {
            guard generation == reminderScheduleGeneration else { return }
            if !idsToClear.isEmpty {
                center.removePendingNotificationRequests(withIdentifiers: idsToClear)
                center.removeDeliveredNotifications(withIdentifiers: idsToClear)
            }
            defaults.set([], forKey: reminderNotificationIdsKey)
            defaults.set(0, forKey: reminderScheduledCountKey)
            defaults.set(Date().timeIntervalSince1970, forKey: reminderLastSyncAtKey)
            defaults.removeObject(forKey: legacyDdlNotificationIdsKey)
            pushReminderPermissionStatus()
        }

        guard let data = safePayload.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data),
              let items = object as? [[String: Any]] else {
            clearPendingQueue()
            return
        }

        var plans: [ReminderNotificationPlan] = []
        let now = Date()
        for item in items {
            let id = stringValue(item["id"])
            let date = stringValue(item["date"])
            let time = stringValue(item["time"]).isEmpty ? "23:59" : stringValue(item["time"])
            let kind = stringValue(item["kind"])
            let rawAlarmKey = stringValue(item["alarmKey"])
            let alarmKey = rawAlarmKey.isEmpty ? "\(kind)|\(id)|\(date)|\(time)" : rawAlarmKey
            let safeAlarmKey = reminderIdentifierKey(from: alarmKey)
            let topicFallback = kind == "schedule" ? "日程" : "DDL"
            let topic = stringValue(item["topic"]).isEmpty ? topicFallback : stringValue(item["topic"])
            let titlePrefix = kind == "schedule" ? "日程提醒：" : "DDL提醒："
            let defaultTimeLabel = kind == "schedule" ? "开始" : "截止"
            let timeLabel = stringValue(item["timeLabel"]).isEmpty ? defaultTimeLabel : stringValue(item["timeLabel"])
            let detail = stringValue(item["content"])
            guard !id.isEmpty,
                  let deadline = Self.parseReminderDate(date: date, time: time),
                  let reminders = item["reminders"] as? [Any] else {
                continue
            }

            for reminder in reminders {
                guard let minutes = Int(stringValue(reminder)), minutes > 0 else { continue }
                let fireDate = deadline.addingTimeInterval(TimeInterval(-minutes * 60))
                if fireDate <= now.addingTimeInterval(1) { continue }
                let identifier = "reminder-\(safeAlarmKey)-\(minutes)"
                let title = "\(titlePrefix)\(topic)"
                let body = "\(ddlReminderLabel(minutes)) · \(timeLabel) \(date) \(time)" + (detail.isEmpty ? "" : "\n\(detail)")
                plans.append(ReminderNotificationPlan(identifier: identifier, title: title, body: body, fireDate: fireDate))
            }
        }

        var seenPlanIdentifiers = Set<String>()
        let nextPlans = Array(plans
            .sorted { $0.fireDate < $1.fireDate }
            .filter { seenPlanIdentifiers.insert($0.identifier).inserted }
            .prefix(64))
        guard !nextPlans.isEmpty else {
            clearPendingQueue()
            return
        }

        hasNotificationAuthorization { [weak self] granted in
            guard let self else { return }
            guard generation == self.reminderScheduleGeneration else { return }
            self.collectReminderNotificationIdsToClear(storedIds: storedOldIds) { idsToClear in
                guard generation == self.reminderScheduleGeneration else { return }
                guard granted else {
                    if !idsToClear.isEmpty {
                        center.removePendingNotificationRequests(withIdentifiers: idsToClear)
                        center.removeDeliveredNotifications(withIdentifiers: idsToClear)
                    }
                    defaults.set([], forKey: self.reminderNotificationIdsKey)
                    defaults.set(0, forKey: self.reminderScheduledCountKey)
                    defaults.set(Date().timeIntervalSince1970, forKey: self.reminderLastSyncAtKey)
                    defaults.removeObject(forKey: self.legacyDdlNotificationIdsKey)
                    self.pushReminderPermissionStatus(force: true)
                    return
                }
                if !idsToClear.isEmpty {
                    center.removePendingNotificationRequests(withIdentifiers: idsToClear)
                    center.removeDeliveredNotifications(withIdentifiers: idsToClear)
                }
                let group = DispatchGroup()
                let collector = ReminderNotificationIdCollector()
                for plan in nextPlans {
                    let content = UNMutableNotificationContent()
                    content.title = plan.title
                    content.body = plan.body
                    content.sound = .default
                    content.categoryIdentifier = "reminder"

                    var components = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: plan.fireDate)
                    components.calendar = Calendar.current
                    components.timeZone = TimeZone.current
                    let trigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: false)
                    let request = UNNotificationRequest(identifier: plan.identifier, content: content, trigger: trigger)
                    group.enter()
                    center.add(request) { error in
                        defer { group.leave() }
                        if error == nil {
                            collector.append(plan.identifier)
                        }
                    }
                }
                group.notify(queue: .main) {
                    guard generation == self.reminderScheduleGeneration else { return }
                    let scheduledSet = Set(collector.values())
                    let scheduledIds = nextPlans.map(\.identifier).filter { scheduledSet.contains($0) }
                    defaults.set(scheduledIds, forKey: self.reminderNotificationIdsKey)
                    defaults.set(scheduledIds.count, forKey: self.reminderScheduledCountKey)
                    defaults.set(Date().timeIntervalSince1970, forKey: self.reminderLastSyncAtKey)
                    defaults.removeObject(forKey: self.legacyDdlNotificationIdsKey)
                    self.pushReminderPermissionStatus(force: true)
                }
            }
        }
    }

    private func saveWidgetPayload(_ raw: Any) {
        let values = widgetValues(from: raw)
        let progress = min(max(numberValue(values[safe: 6]), 0), 100)
        let cleanPayloadCore: [String: Any] = [
            "ddlTitle": stringValue(values[safe: 0], fallback: "暂无 DDL"),
            "ddlTime": stringValue(values[safe: 1]),
            "scheduleTitle": stringValue(values[safe: 2], fallback: "暂无课程或日程"),
            "scheduleTime": stringValue(values[safe: 3]),
            "schedulePlace": stringValue(values[safe: 4]),
            "scheduleLabel": stringValue(values[safe: 5], fallback: "最近日程"),
            "scheduleProgress": progress,
            "scheduleActive": boolValue(values[safe: 7]),
            "theme": widgetThemePayload(values[safe: 8])
        ]
        let signature = payloadSignature(cleanPayloadCore)
        let appGroupDefaults = UserDefaults(suiteName: appGroupIdentifier)
        let defaults = appGroupDefaults ?? .standard
        if !signature.isEmpty,
           signature == defaults.string(forKey: widgetPayloadSignatureKey),
           defaults.data(forKey: widgetPayloadKey) != nil {
            return
        }
        var cleanPayload = cleanPayloadCore
        cleanPayload["updatedAt"] = Date().timeIntervalSince1970

        guard JSONSerialization.isValidJSONObject(cleanPayload),
              let data = try? JSONSerialization.data(withJSONObject: cleanPayload) else {
            return
        }
        persistWidgetPayload(data, signature: signature, to: defaults)
        if appGroupDefaults != nil {
            persistWidgetPayload(data, signature: signature, to: .standard)
        }
        widgetPayloadGeneration += 1
        let generation = widgetPayloadGeneration
        synchronizeWidgetDefaultsAndReload(defaults, generation: generation)
    }

    private func persistWidgetPayload(_ data: Data, signature: String, to defaults: UserDefaults) {
        defaults.set(data, forKey: widgetPayloadKey)
        defaults.set(signature, forKey: widgetPayloadSignatureKey)
    }

    private func synchronizeWidgetDefaultsAndReload(_ defaults: UserDefaults, generation: Int) {
        DispatchQueue.global(qos: .utility).async { [weak self] in
            defaults.synchronize()
            DispatchQueue.main.async {
                guard let self, generation == self.widgetPayloadGeneration else { return }
                self.scheduleWidgetTimelineReload()
            }
        }
    }

    private func scheduleWidgetTimelineReload() {
        widgetReloadWorkItem?.cancel()
        let kind = widgetKind
        let work = DispatchWorkItem { [weak self] in
            self?.widgetReloadWorkItem = nil
            WidgetCenter.shared.reloadTimelines(ofKind: kind)
        }
        widgetReloadWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
    }

    private func payloadSignature(_ payload: [String: Any]) -> String {
        guard JSONSerialization.isValidJSONObject(payload),
              let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
              let text = String(data: data, encoding: .utf8) else {
            return ""
        }
        return text
    }

    private func widgetValues(from raw: Any) -> [Any] {
        if let values = raw as? [Any] { return values }
        if let text = raw as? String,
           let data = text.data(using: .utf8),
           let object = try? JSONSerialization.jsonObject(with: data) {
            if let values = object as? [Any] {
                return values
            }
            if let dictionary = object as? [String: Any] {
                return widgetValues(from: dictionary)
            }
        }
        if let dictionary = raw as? [String: Any] {
            return [
                dictionary["ddlTitle"] ?? "",
                dictionary["ddlTime"] ?? "",
                dictionary["scheduleTitle"] ?? "",
                dictionary["scheduleTime"] ?? "",
                dictionary["schedulePlace"] ?? "",
                dictionary["scheduleLabel"] ?? "",
                dictionary["scheduleProgress"] ?? 0,
                dictionary["scheduleActive"] ?? false,
                dictionary["theme"] ?? [:]
            ]
        }
        return []
    }

    private func widgetThemePayload(_ raw: Any?) -> [String: Any] {
        var dictionary: [String: Any] = [:]
        if let raw = raw as? [String: Any] {
            dictionary = raw
        } else if let text = raw as? String,
                  let data = text.data(using: .utf8),
                  let object = try? JSONSerialization.jsonObject(with: data),
                  let raw = object as? [String: Any] {
            dictionary = raw
        }

        return [
            "themeId": stringValue(dictionary["themeId"], fallback: "coolGlass"),
            "accent": normalizedWidgetColor(dictionary["accent"], fallback: "#2563eb"),
            "warm": normalizedWidgetColor(dictionary["warm"], fallback: "#14b8a6"),
            "bg": normalizedWidgetColor(dictionary["bg"], fallback: "#edf5ff"),
            "ink": normalizedWidgetColor(dictionary["ink"], fallback: "#14213d"),
            "muted": normalizedWidgetColor(dictionary["muted"], fallback: "#64748b"),
            "glassAlpha": min(max(numberValue(dictionary["glassAlpha"]), 18), 96),
            "radius": min(max(numberValue(dictionary["radius"]), 10), 30)
        ]
    }

    private func normalizedWidgetColor(_ value: Any?, fallback: String) -> String {
        let text = stringValue(value).trimmingCharacters(in: .whitespacesAndNewlines)
        let pattern = "^#[0-9a-fA-F]{6}$"
        if text.range(of: pattern, options: .regularExpression) != nil {
            return text.lowercased()
        }
        return fallback
    }

    private func ddlReminderLabel(_ minutes: Int) -> String {
        switch minutes {
        case 10080: return "一周前"
        case 1440: return "一天前"
        case 600: return "十小时前"
        case 180: return "三小时前"
        case 120: return "两小时前"
        case 60: return "一小时前"
        case 30: return "半小时前"
        case 10: return "十分钟前"
        default: return "提醒"
        }
    }

    private func reminderIdentifierKey(from value: String) -> String {
        let normalized = value
            .replacingOccurrences(of: "[^A-Za-z0-9_-]+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-_"))
        let compact = normalized.isEmpty ? "item" : normalized
        return String(compact.prefix(96))
    }

    private func stringValue(_ value: Any?, fallback: String = "") -> String {
        if value == nil || value is NSNull { return fallback }
        if let value = value as? String { return value.isEmpty ? fallback : value }
        if let value { return String(describing: value) }
        return fallback
    }

    private func numberValue(_ value: Any?) -> Double {
        if value == nil || value is NSNull { return 0 }
        if let value = value as? Double { return value.isFinite ? value : 0 }
        if let value = value as? NSNumber {
            let result = value.doubleValue
            return result.isFinite ? result : 0
        }
        if let value = value as? String, let result = Double(value) {
            return result.isFinite ? result : 0
        }
        return 0
    }

    private func boolValue(_ value: Any?) -> Bool {
        if value == nil || value is NSNull { return false }
        if let value = value as? Bool { return value }
        if let value = value as? NSNumber { return value.boolValue }
        if let value = value as? String {
            let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return normalized == "true" || normalized == "1"
        }
        return false
    }

    private static func javaScriptStringLiteral(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let arrayLiteral = String(data: data, encoding: .utf8),
              arrayLiteral.count >= 2 else {
            return "\"\""
        }
        return String(arrayLiteral.dropFirst().dropLast())
    }

    private static func iosInteractionGuardScript() -> WKUserScript {
        let source = """
        (function() {
          function isLocalAppDocument(doc) {
            try {
              var location = doc.location || window.location;
              return location.protocol === 'file:' && /index\\.html$/i.test(location.pathname || '');
            } catch (error) {
              return false;
            }
          }
          function ensureViewport(doc) {
            try {
              if (!isLocalAppDocument(doc)) return;
              var head = doc.head || doc.documentElement;
              if (!head) return;
              var meta = doc.querySelector('meta[name="viewport"]');
              if (!meta) {
                meta = doc.createElement('meta');
                meta.name = 'viewport';
                head.appendChild(meta);
              }
              meta.setAttribute('content', 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover');
            } catch (error) {}
          }
          function installStyle(doc) {
            try {
              doc.documentElement.dataset.yayaIosWebview = 'true';
              if (doc.getElementById('__yayaIosInteractionGuard')) return;
              var style = doc.createElement('style');
              style.id = '__yayaIosInteractionGuard';
              var localApp = isLocalAppDocument(doc);
              var rules = [
                'input:not([type=range]),textarea,select{font-size:16px !important;}',
                '*{-webkit-tap-highlight-color:transparent;}'
              ];
              if (localApp) {
                rules.unshift('html,body{-webkit-text-size-adjust:100% !important;}');
                rules.push('button,a,[role=button],input,textarea,select,label{touch-action:manipulation;}');
                rules.push('html,body{overscroll-behavior-y:contain;}');
              }
              style.textContent = rules.join('\\n');
              (doc.head || doc.documentElement).appendChild(style);
            } catch (error) {}
          }
          function installGestureGuard(doc) {
            try {
              if (!isLocalAppDocument(doc)) return;
              if (doc.__yayaIosGestureGuard) return;
              doc.__yayaIosGestureGuard = true;
              doc.addEventListener('gesturestart', function(event) { event.preventDefault(); }, { passive: false });
              doc.addEventListener('gesturechange', function(event) { event.preventDefault(); }, { passive: false });
              doc.addEventListener('gestureend', function(event) { event.preventDefault(); }, { passive: false });
            } catch (error) {}
          }
          function install(doc) {
            if (!doc) return;
            ensureViewport(doc);
            installStyle(doc);
            installGestureGuard(doc);
          }
          install(document);
          setTimeout(function() { install(document); }, 120);
          setTimeout(function() { install(document); }, 720);
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: false)
    }

    private static func yayaNativeBridgeScript() -> WKUserScript {
        let fallback = #"{"native":true,"platform":"ios","notifications":"unknown","sound":"unknown","exactAlarms":"not-required","backgroundRun":"ios-managed","scheduledCount":0,"lastSyncAt":0,"canNotify":false,"canSound":false,"canExact":true,"canBackground":true,"needsAction":true}"#
        let source = """
        (function() {
          try {
            if (location.protocol !== "file:" || !/index\\.html$/i.test(location.pathname || "")) return;
          } catch (error) {
            return;
          }
          if (window.YayaNative && window.YayaNative.__iosBridgeReady) return;
          window.__yayaPendingFileImport = window.__yayaPendingFileImport || null;
          window.__yayaPendingFileImportDeliveryId = window.__yayaPendingFileImportDeliveryId || "";
          window.__yayaReminderPermissionStatus = window.__yayaReminderPermissionStatus || \(javaScriptStringLiteral(fallback));
          function post(type, payload) {
            try {
              payload = payload || {};
              payload.type = type;
              window.webkit.messageHandlers.yayaBridge.postMessage(payload);
              return true;
            } catch (error) {
              return false;
            }
          }
          window.YayaNative = {
            __iosBridgeReady: true,
            setLauncherIcon: function(iconId) {
              return post("setLauncherIcon", { iconId: String(iconId || "") });
            },
            openAcademicPortal: function() {
              return post("openAcademicPortal");
            },
            openFileImport: function() {
              return post("openFileImport");
            },
            ackNativeFileImport: function() {
              var deliveryId = String(window.__yayaPendingFileImportDeliveryId || "");
              return deliveryId ? post("ackNativeFileImport", { deliveryId: deliveryId }) : false;
            },
            nackNativeFileImport: function() {
              var deliveryId = String(window.__yayaPendingFileImportDeliveryId || "");
              return deliveryId ? post("nackNativeFileImport", { deliveryId: deliveryId }) : false;
            },
            requestNotificationPermission: function() {
              return post("requestNotificationPermission");
            },
            getReminderPermissionStatus: function() {
              return String(window.__yayaReminderPermissionStatus || \(javaScriptStringLiteral(fallback)));
            },
            requestReminderPermissions: function() {
              return post("requestReminderPermissions");
            },
            requestBackgroundRunPermission: function() {
              return post("requestBackgroundRunPermission");
            },
            scheduleReminderNotifications: function(payload) {
              return post("scheduleReminderNotifications", { payload: String(payload || "[]") });
            },
            scheduleDdlNotifications: function(payload) {
              return post("scheduleReminderNotifications", { payload: String(payload || "[]") });
            },
            updateHomeWidget: function(payload) {
              var value = typeof payload === "string" ? payload : JSON.stringify(payload || {});
              return post("updateHomeWidget", { payload: value });
            }
          };
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }
}

private extension Array {
    subscript(safe index: Int) -> Element? {
        index >= startIndex && index < endIndex ? self[index] : nil
    }
}
