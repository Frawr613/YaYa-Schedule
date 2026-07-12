import UIKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        let viewController = ViewController()
        window.rootViewController = viewController
        self.window = window
        window.makeKeyAndVisible()
        importScheduleFiles(from: connectionOptions.urlContexts, into: viewController)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        guard let viewController = window?.rootViewController as? ViewController else { return }
        importScheduleFiles(from: URLContexts, into: viewController)
    }

    private func importScheduleFiles(from contexts: Set<UIOpenURLContext>, into viewController: ViewController) {
        contexts
            .map(\.url)
            .sorted { $0.absoluteString < $1.absoluteString }
            .forEach { viewController.importExternalScheduleFile(at: $0) }
    }
}
