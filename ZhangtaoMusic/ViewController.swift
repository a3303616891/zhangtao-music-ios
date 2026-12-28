import UIKit
import WebKit

final class ViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let server: LocalServer
    private var bridge: ZTBridge!
    private var webView: WKWebView!
    private let bgColor = UIColor(red: 7.0 / 255.0, green: 13.0 / 255.0, blue: 11.0 / 255.0, alpha: 1.0)

    init(server: LocalServer) {
        self.server = server
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var prefersStatusBarHidden: Bool { false }
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        return UIDevice.current.userInterfaceIdiom == .pad ? .all : .portrait
    }
    override var preferredInterfaceOrientationForPresentation: UIInterfaceOrientation {
        return UIDevice.current.userInterfaceIdiom == .pad ? .landscapeRight : .portrait
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = bgColor

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        if #available(iOS 14.0, *) {
            config.defaultWebpagePreferences.allowsContentJavaScript = true
        }
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.javaScriptCanOpenWindowsAutomatically = true

        bridge = ZTBridge(server: server)
        config.userContentController.add(bridge, name: "zt")
        let shim = WKUserScript(
            source: shimScript(port: server.port),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        config.userContentController.addUserScript(shim)

        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = bgColor
        webView.scrollView.backgroundColor = bgColor
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.keyboardDismissMode = .interactive
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsLinkPreview = false
        view.addSubview(webView)
        bridge.webView = webView
        BackgroundAudioManager.shared.webView = webView

        if let url = URL(string: "http://127.0.0.1:\(server.port)/index.html") {
            webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
        }
    }

    private func shimScript(port: UInt16) -> String {
        return """
        (function(){
          window.__ZT_IOS__ = true;
          var ZT_IOS_PORT = \(port);
          function ztPost(msg){ try { window.webkit.messageHandlers.zt.postMessage(msg); } catch(e) {} }
          function ztB64Url(str){
            try {
              var bytes = new TextEncoder().encode(str);
              var bin = '';
              for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
              return btoa(bin).split('+').join('-').split('/').join('_').replace(/=+$/, '');
            } catch(e) { return ''; }
          }
          window.Android = {
            httpRequestAsync: function(id, method, url, headersJson, body, timeoutMs, wantBase64){
              ztPost({action:'http', id:String(id), method:String(method || 'GET'), url:String(url || ''), headers:String(headersJson || '{}'), body:String(body == null ? '' : body), timeoutMs:Number(timeoutMs || 20000), wantBase64:(wantBase64 === '1' || wantBase64 === 1 || wantBase64 === true)});
            },
            registerProxy: function(url, headersJson){
              var payload = ztB64Url(JSON.stringify({u:String(url || ''), h:String(headersJson || '{}')}));
              return 'http://127.0.0.1:' + ZT_IOS_PORT + '/p/~' + payload;
            },
            registerEncryptedProxy: function(id, url, headersJson, keyHex, kidHex, cacheKey){
              ztPost({action:'cenc', id:String(id || ''), url:String(url || ''), headers:String(headersJson || '{}'), keyHex:String(keyHex || ''), kidHex:String(kidHex || ''), cacheKey:String(cacheKey || '')});
            },
            openDoubao: function(){ ztPost({action:'doubao'}); return ''; },
            getAppVersion: function(){ return JSON.stringify({versionName:'1.4.1', versionCode:16}); },
            keepAudioAlive: function(){ ztPost({action:'audioActive'}); },
            updateNowPlaying: function(json){ ztPost({action:'nowplaying', data:String(json || '{}')}); },
            startVoiceInput: function(){ ztPost({action:'voice'}); },
            downloadAndInstallUpdate: function(url, sha256, versionName){ ztPost({action:'update', url:String(url || ''), sha256:String(sha256 || ''), versionName:String(versionName || '')}); }
          };
        })();
        """
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.allow)
            return
        }
        let scheme = (url.scheme ?? "").lowercased()
        let host = (url.host ?? "").lowercased()
        if scheme == "http" || scheme == "https" {
            if host == "127.0.0.1" || host == "localhost" || host == "::1" {
                decisionHandler(.allow)
                return
            }
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
            decisionHandler(.cancel)
            return
        }
        if scheme == "about" || scheme == "data" || scheme == "blob" || scheme == "javascript" {
            decisionHandler(.allow)
            return
        }
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if let url = URL(string: "http://127.0.0.1:\(server.port)/index.html") {
            webView.load(URLRequest(url: url))
        }
    }

    // MARK: - WKUIDelegate (JS alert / confirm / prompt)

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let ac = UIAlertController(title: "欣瑶音乐", message: message, preferredStyle: .alert)
        ac.addAction(UIAlertAction(title: "好", style: .default) { _ in completionHandler() })
        present(ac, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let ac = UIAlertController(title: "欣瑶音乐", message: message, preferredStyle: .alert)
        ac.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        ac.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(true) })
        present(ac, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let ac = UIAlertController(title: "欣瑶音乐", message: prompt, preferredStyle: .alert)
        ac.addTextField { tf in
            tf.text = defaultText
        }
        ac.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(nil) })
        ac.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(ac.textFields?.first?.text) })
        present(ac, animated: true)
    }
}