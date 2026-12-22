import UIKit
import AVFoundation
import WebKit
import CryptoKit

final class ZTBridge: NSObject, WKScriptMessageHandler {
    weak var webView: WKWebView?

    private let server: LocalServer
    private let cryptoQueue = DispatchQueue(label: "com.zhangtao.music.crypto", qos: .userInitiated)
    private let httpSession: URLSession
    private let voice = ZTVoiceRecognizer()
    private let defaultUA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"

    init(server: LocalServer) {
        self.server = server
        let cfg = URLSessionConfiguration.ephemeral
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 30
        cfg.timeoutIntervalForResource = 60
        cfg.httpShouldSetCookies = false
        self.httpSession = URLSession(configuration: cfg)
        super.init()
        voice.onResult = { [weak self] text, err in
            self?.callJS("__ztVoiceResult", args: [text, err])
        }
    }

    // MARK: - messages from JS shim

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "zt",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }

        switch action {
        case "http":
            handleHTTP(body)
        case "cenc":
            handleCenc(body)
        case "voice":
            voice.start()
        case "doubao":
            openDoubao()
        case "update":
            handleUpdate(body)
        case "audioActive":
            activateBackgroundAudio()
        case "nowplaying":
            handleNowPlaying(body)
        default:
            break
        }
    }

    private func activateBackgroundAudio() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, options: [.allowAirPlay, .allowBluetoothA2DP])
        try? session.setActive(true)
        BackgroundAudioManager.shared.activate()
    }

    private func handleNowPlaying(_ body: [String: Any]) {
        guard let raw = body["data"] as? String,
              let data = raw.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        BackgroundAudioManager.shared.update(meta: obj)
    }

    // MARK: - native HTTP bridge (same callback contract as Android)

    private func handleHTTP(_ body: [String: Any]) {
        let id = str(body["id"])
        let rawMethod = str(body["method"]).uppercased()
        let method = rawMethod.isEmpty ? "GET" : rawMethod
        let urlStr = str(body["url"])
        let headers = parseHeaders(body["headers"] as? String ?? "")
        let bodyStr = body["body"] as? String ?? ""
        let timeoutMs = (body["timeoutMs"] as? NSNumber)?.intValue ?? 20000
        let wantBase64 = (body["wantBase64"] as? Bool) ?? false
        let timeoutSec = max(3, min(30, timeoutMs / 1000))

        guard let url = URL(string: urlStr),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            finishHTTP(id: id, status: 0, headersJson: "{}", bodyOut: "", err: "网址格式不正确", isBase64: false)
            return
        }

        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: TimeInterval(timeoutSec))
        req.httpMethod = method
        var hasUA = false
        for (k, v) in headers {
            let lk = k.lowercased()
            if ["host", "content-length", "connection", "accept-encoding", "transfer-encoding"].contains(lk) { continue }
            if lk == "user-agent" { hasUA = true }
            req.setValue(v, forHTTPHeaderField: k)
        }
        if !hasUA { req.setValue(defaultUA, forHTTPHeaderField: "User-Agent") }
        req.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        if !bodyStr.isEmpty && method != "GET" && method != "HEAD" {
            req.httpBody = bodyStr.data(using: .utf8)
        }

        let task = httpSession.dataTask(with: req) { [weak self] data, response, error in
            guard let self = self else { return }
            if let error = error {
                self.finishHTTP(id: id, status: 0, headersJson: "{}", bodyOut: "", err: error.localizedDescription, isBase64: false)
                return
            }
            let http = response as? HTTPURLResponse
            let status = http?.statusCode ?? 0
            let respData = data ?? Data()

            var hdict: [String: String] = [:]
            if let h = http {
                for (k, v) in h.allHeaderFields {
                    hdict[String(describing: k)] = String(describing: v)
                }
            }
            let hjson: String
            if let hd = try? JSONSerialization.data(withJSONObject: hdict, options: []),
               let hs = String(data: hd, encoding: .utf8) {
                hjson = hs
            } else {
                hjson = "{}"
            }

            let outBody: String
            if wantBase64 {
                outBody = respData.base64EncodedString()
            } else {
                outBody = String(data: respData, encoding: .utf8)
                    ?? String(data: respData, encoding: .isoLatin1)
                    ?? ""
            }
            self.finishHTTP(id: id, status: status, headersJson: hjson, bodyOut: outBody, err: "", isBase64: wantBase64)
        }
        task.resume()
    }

    private func finishHTTP(id: String, status: Int, headersJson: String, bodyOut: String, err: String, isBase64: Bool) {
        let js = "window.__nativeHttpDone&&window.__nativeHttpDone(\(jsString(id)),\(status),\(jsString(headersJson)),\(jsString(bodyOut)),\(jsString(err)),\(jsString(isBase64 ? "1" : "0")));"
        evaluate(js)
    }

    // MARK: - encrypted audio (CENC AES-CTR)

    private func handleCenc(_ body: [String: Any]) {
        let id = str(body["id"])
        let urlStr = str(body["url"])
        let headers = parseHeaders(body["headers"] as? String ?? "")
        let keyHex = str(body["keyHex"])
        let cacheKey = str(body["cacheKey"])

        cryptoQueue.async { [weak self] in
            guard let self = self else { return }
            do {
                guard let url = URL(string: urlStr),
                      let scheme = url.scheme?.lowercased(),
                      scheme == "http" || scheme == "https" else {
                    throw self.makeError("缺少音频地址")
                }
                guard let key = self.hexData(keyHex), [16, 24, 32].contains(key.count) else {
                    throw self.makeError("解密密钥无效")
                }

                let fm = FileManager.default
                let caches = try fm.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                let cacheBase = caches.appendingPathComponent("cenc", isDirectory: true)
                try fm.createDirectory(at: cacheBase, withIntermediateDirectories: true, attributes: nil)

                let seed = (cacheKey.isEmpty ? urlStr : cacheKey) + "|" + keyHex
                let hash = self.sha256Hex(seed)
                let target = cacheBase.appendingPathComponent(hash + ".m4a")

                var needDecrypt = true
                if let attrs = try? fm.attributesOfItem(atPath: target.path),
                   let size = attrs[.size] as? NSNumber,
                   size.intValue > 32 {
                    needDecrypt = false
                }

                if needDecrypt {
                    let raw = try self.downloadData(url: url, headers: headers)
                    if raw.count < 32 { throw self.makeError("音频文件过小") }
                    var plain = raw
                    let decErr: String = plain.withUnsafeMutableBytes { buf -> String in
                        guard let base = buf.baseAddress?.assumingMemoryBound(to: UInt8.self) else {
                            return "解密失败"
                        }
                        return key.withUnsafeBytes { kb -> String in
                            guard let kbase = kb.baseAddress?.assumingMemoryBound(to: UInt8.self) else {
                                return "解密密钥无效"
                            }
                            var ebuf = [CChar](repeating: 0, count: 256)
                            return ebuf.withUnsafeMutableBufferPointer { ebp -> String in
                                let rc = zt_cenc_decrypt(base, buf.count, kbase, key.count, ebp.baseAddress, 256)
                                if rc == 0 { return "" }
                                if let p = ebp.baseAddress {
                                    let s = String(cString: p)
                                    return s.isEmpty ? "音频解密失败" : s
                                }
                                return "音频解密失败"
                            }
                        }
                    }
                    if !decErr.isEmpty { throw self.makeError(decErr) }

                    let tmp = cacheBase.appendingPathComponent(hash + ".tmp")
                    try? fm.removeItem(at: tmp)
                    try plain.write(to: tmp, options: .atomic)
                    try? fm.removeItem(at: target)
                    try fm.moveItem(at: tmp, to: target)
                    self.pruneCache(cacheBase, keep: target)
                }

                guard self.server.port > 0 else { throw self.makeError("本地音频服务不可用") }
                let token = self.server.addLocalFile(target.path)
                let proxy = "http://127.0.0.1:\(self.server.port)/p/\(token)"
                self.callJS("__cencReady", args: [id, proxy, ""])
            } catch {
                let msg = (error as NSError).localizedDescription
                self.callJS("__cencReady", args: [id, "", msg.isEmpty ? "音频解密失败" : msg])
            }
        }
    }

    private func downloadData(url: URL, headers: [String: String]) throws -> Data {
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
        req.httpMethod = "GET"
        var hasUA = false
        for (k, v) in headers {
            let lk = k.lowercased()
            if ["host", "content-length", "connection", "accept-encoding", "transfer-encoding", "range"].contains(lk) { continue }
            if lk == "user-agent" { hasUA = true }
            req.setValue(v, forHTTPHeaderField: k)
        }
        if !hasUA { req.setValue(defaultUA, forHTTPHeaderField: "User-Agent") }
        req.setValue("identity", forHTTPHeaderField: "Accept-Encoding")

        let sem = DispatchSemaphore(value: 0)
        var outData: Data?
        var outResp: HTTPURLResponse?
        var outErr: Error?
        let task = httpSession.dataTask(with: req) { data, response, error in
            outData = data
            outResp = response as? HTTPURLResponse
            outErr = error
            sem.signal()
        }
        task.resume()

        if sem.wait(timeout: .now() + 70) == .timedOut {
            task.cancel()
            throw makeError("下载音频超时")
        }
        if let e = outErr { throw e }
        let code = outResp?.statusCode ?? 0
        guard (200..<300).contains(code) else {
            throw makeError("下载音频失败（HTTP \(code)）")
        }
        let data = outData ?? Data()
        if data.count > 80 * 1024 * 1024 {
            throw makeError("音频文件过大")
        }
        return data
    }

    private func pruneCache(_ dir: URL, keep: URL) {
        let fm = FileManager.default
        guard let items = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey, .fileSizeKey], options: [.skipsHiddenFiles]) else { return }
        var list: [(URL, Date, Int)] = []
        var total = 0
        for u in items where u.pathExtension.lowercased() == "m4a" {
            let vals = try? u.resourceValues(forKeys: [.contentModificationDateKey, .fileSizeKey])
            let date = vals?.contentModificationDate ?? Date.distantPast
            let size = vals?.fileSize ?? 0
            total += size
            list.append((u, date, size))
        }
        let maxBytes = 500 * 1024 * 1024
        if total <= maxBytes { return }
        list.sort { $0.1 < $1.1 }
        for item in list {
            if total <= maxBytes { break }
            if item.0.standardizedFileURL == keep.standardizedFileURL { continue }
            try? fm.removeItem(at: item.0)
            total -= item.2
        }
    }

    // MARK: - misc actions

    private func openDoubao() {
        DispatchQueue.main.async {
            if let url = URL(string: "https://www.doubao.com/chat/") {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            }
        }
    }

    private func handleUpdate(_ body: [String: Any]) {
        let ver = str(body["versionName"])
        let suffix = ver.isEmpty ? "" : " v\(ver)"
        let msg = "iPhone 版更新需通过爱思助手重新签名安装\(suffix)，暂不支持应用内自动下载安装。"
        let js = "window.__ztUpdateStatus&&window.__ztUpdateStatus('error',\(jsString(msg)),0);"
        evaluate(js)
    }

    // MARK: - helpers

    private func evaluate(_ js: String) {
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func callJS(_ fn: String, args: [String]) {
        let argStr = args.map { jsString($0) }.joined(separator: ",")
        evaluate("window.\(fn)&&window.\(fn)(\(argStr));")
    }

    private func jsString(_ s: String) -> String {
        if let data = try? JSONSerialization.data(withJSONObject: [s], options: []),
           let arr = String(data: data, encoding: .utf8),
           arr.count >= 2 {
            return String(arr.dropFirst().dropLast())
        }
        return "\"\""
    }

    private func str(_ any: Any?) -> String {
        if let s = any as? String { return s }
        if let n = any as? NSNumber { return n.stringValue }
        return ""
    }

    private func parseHeaders(_ json: String) -> [String: String] {
        var out: [String: String] = [:]
        guard !json.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let data = json.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return out
        }
        for (k, v) in obj {
            if let s = v as? String {
                out[k] = s
            } else if let n = v as? NSNumber {
                out[k] = n.stringValue
            }
        }
        return out
    }

    private func hexData(_ s: String) -> Data? {
        var str = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if str.hasPrefix("0x") || str.hasPrefix("0X") { str.removeFirst(2) }
        if str.isEmpty || str.count % 2 != 0 { return nil }
        var out = Data(capacity: str.count / 2)
        var idx = str.startIndex
        while idx < str.endIndex {
            let next = str.index(idx, offsetBy: 2)
            guard let b = UInt8(str[idx..<next], radix: 16) else { return nil }
            out.append(b)
            idx = next
        }
        return out
    }

    private func sha256Hex(_ s: String) -> String {
        let digest = SHA256.hash(data: Data(s.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    private func makeError(_ message: String) -> NSError {
        NSError(domain: "ZhangtaoMusic", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
}