import UIKit
import AVFoundation
import MediaPlayer
import WebKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private var server: LocalServer?
    private var audioObserverInstalled = false

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        configureAudioSession()
        BackgroundAudioManager.shared.activate()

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
        configureAudioSession()
        UIApplication.shared.beginReceivingRemoteControlEvents()
        BackgroundAudioManager.shared.activate()
        BackgroundAudioManager.shared.refreshNowPlaying()
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        configureAudioSession()
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        configureAudioSession()
        BackgroundAudioManager.shared.activate()
    }

    func configureAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .default, options: [.allowAirPlay, .allowBluetoothA2DP])
            try session.setActive(true)
        } catch {
            print("[ZT] audio session setup failed: \(error)")
        }

        guard !audioObserverInstalled else { return }
        audioObserverInstalled = true
        NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: session,
            queue: .main
        ) { note in
            guard let info = note.userInfo,
                  let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            if type == .began {
                BackgroundAudioManager.shared.sendJS("window.__ztInterruption&&window.__ztInterruption(true,false);")
            } else if type == .ended {
                let optRaw = (info[AVAudioSessionInterruptionOptionKey] as? UInt) ?? 0
                let shouldResume = AVAudioSession.InterruptionOptions(rawValue: optRaw).contains(.shouldResume)
                try? session.setActive(true)
                BackgroundAudioManager.shared.activate()
                BackgroundAudioManager.shared.sendJS("window.__ztInterruption&&window.__ztInterruption(false,\(shouldResume ? "true" : "false"));")
            }
        }
    }
}

/// Lock-screen / Control Center controls and Now Playing metadata for background audio.
final class BackgroundAudioManager {
    static let shared = BackgroundAudioManager()

    weak var webView: WKWebView?
    private var configured = false
    private var artworkURL = ""
    private var artwork: MPMediaItemArtwork?

    func activate() {
        if configured { return }
        configured = true
        UIApplication.shared.beginReceivingRemoteControlEvents()

        let center = MPRemoteCommandCenter.shared()
        center.playCommand.isEnabled = true
        center.pauseCommand.isEnabled = true
        center.togglePlayPauseCommand.isEnabled = true
        center.nextTrackCommand.isEnabled = true
        center.previousTrackCommand.isEnabled = true
        center.changePlaybackPositionCommand.isEnabled = true

        center.playCommand.addTarget { [weak self] _ in
            self?.sendJS("window.__ztRemoteCommand&&window.__ztRemoteCommand('play');")
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            self?.sendJS("window.__ztRemoteCommand&&window.__ztRemoteCommand('pause');")
            return .success
        }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in
            self?.sendJS("window.__ztRemoteCommand&&window.__ztRemoteCommand('toggle');")
            return .success
        }
        center.nextTrackCommand.addTarget { [weak self] _ in
            self?.sendJS("window.__ztRemoteCommand&&window.__ztRemoteCommand('next');")
            return .success
        }
        center.previousTrackCommand.addTarget { [weak self] _ in
            self?.sendJS("window.__ztRemoteCommand&&window.__ztRemoteCommand('prev');")
            return .success
        }
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let e = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            let js = "window.__ztRemoteCommand&&window.__ztRemoteCommand('seek',\(String(format: "%.3f", e.positionTime)));"
            self?.sendJS(js)
            return .success
        }
    }

    func sendJS(_ js: String) {
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    func update(meta: [String: Any]) {
        let title = (meta["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        let artist = meta["artist"] as? String ?? ""
        let duration = (meta["duration"] as? NSNumber)?.doubleValue ?? 0
        let elapsed = max(0, (meta["elapsed"] as? NSNumber)?.doubleValue ?? 0)
        let playing = (meta["playing"] as? Bool) ?? false
        let artURL = (meta["artwork"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

        var info = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
        info[MPMediaItemPropertyTitle] = title
        info[MPMediaItemPropertyArtist] = artist.isEmpty ? "欣瑶音乐" : artist
        info[MPMediaItemPropertyAlbumTitle] = "欣瑶音乐"
        info[MPMediaItemPropertyPlaybackDuration] = duration > 0 ? duration : 0
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = duration > 0 ? min(elapsed, duration) : elapsed
        info[MPNowPlayingInfoPropertyPlaybackRate] = playing ? 1.0 : 0.0
        info[MPNowPlayingInfoPropertyDefaultPlaybackRate] = 1.0
        info[MPNowPlayingInfoPropertyMediaType] = MPNowPlayingInfoMediaType.audio.rawValue
        info[MPNowPlayingInfoPropertyExternalContentIdentifier] = "xinyao-music"
        if let art = artwork {
            info[MPMediaItemPropertyArtwork] = art
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        MPNowPlayingInfoCenter.default().playbackState = playing ? .playing : .paused
        if artURL != artworkURL {
            loadArtwork(artURL)
        }
    }

    func refreshNowPlaying() {
        if let info = MPNowPlayingInfoCenter.default().nowPlayingInfo {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        }
    }

    private func loadArtwork(_ urlString: String) {
        artworkURL = urlString
        artwork = nil
        guard urlString.hasPrefix("http://") || urlString.hasPrefix("https://"),
              let url = URL(string: urlString) else { return }
        URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            guard let self = self, let data = data, let img = UIImage(data: data) else { return }
            DispatchQueue.main.async {
                guard self.artworkURL == urlString else { return }
                self.artwork = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
                var info = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
                info[MPMediaItemPropertyArtwork] = self.artwork
                MPNowPlayingInfoCenter.default().nowPlayingInfo = info
            }
        }.resume()
    }
}