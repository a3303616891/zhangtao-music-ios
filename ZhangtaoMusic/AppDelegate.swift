import UIKit
import AVFoundation

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private var server: LocalServer?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        configureAudioSession()

        let wwwURL = Bundle.main.url(forResource: "www", withExtension: nil)
            ?? Bundle.main.resourceURL?.appendingPathComponent("www")
        guard let webRoot = wwwURL else {
            print("[ZT] 缺少 www 资源目录")
            return false
        }

        let srv = LocalServer(webRoot: webRoot)
        do {
            _ = try srv.start()
            print("[ZT] local server on 127.0.0.1:\(srv.port)")
        } catch {
            print("[ZT] local server start failed: \(error)")
        }
        server = srv

        let bg = UIColor(red: 7.0 / 255.0, green: 13.0 / 255.0, blue: 11.0 / 255.0, alpha: 1.0)
        let w = UIWindow(frame: UIScreen.main.bounds)
        w.backgroundColor = bg
        w.rootViewController = ViewController(server: srv)
        w.makeKeyAndVisible()
        window = w
        return true
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        try? AVAudioSession.sharedInstance().setActive(true)
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        try? AVAudioSession.sharedInstance().setActive(true)
    }

    private func configureAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true)
        } catch {
            print("[ZT] audio session setup failed: \(error)")
        }

        NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: session,
            queue: .main
        ) { note in
            guard let info = note.userInfo,
                  let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            if type == .ended {
                try? session.setActive(true)
            }
        }
    }
}