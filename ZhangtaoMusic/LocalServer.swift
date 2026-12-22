import Foundation
import Darwin

/// Serves the bundled www files and local/proxied audio over 127.0.0.1.
/// Audio playback and API calls behave like the Android WebView build, while
/// localStorage has a normal http origin so login/favorites/last-play persist.
final class LocalServer {
    struct RemoteTarget {
        let url: URL
        let headers: [String: String]
    }

    private let webRoot: URL
    private let preferredPort: UInt16
    private let lock = NSLock()
    private var files: [String: String] = [:]
    private var remotes: [String: RemoteTarget] = [:]
    private var seq = 0
    private var listenFD: Int32 = -1
    private var running = false
    private let acceptQueue = DispatchQueue(label: "com.zhangtao.music.local.accept")
    private let workQueue = DispatchQueue(label: "com.zhangtao.music.local.work", attributes: .concurrent)
    private(set) var port: UInt16 = 0

    private let defaultUA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"

    init(webRoot: URL, preferredPort: UInt16 = 47823) {
        self.webRoot = webRoot.standardizedFileURL
        self.preferredPort = preferredPort
    }

    deinit {
        stop()
    }

    func start() throws -> UInt16 {
        if port > 0 { return port }
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        if fd < 0 {
            throw NSError(domain: "LocalServer", code: 1, userInfo: [NSLocalizedDescriptionKey: "无法创建本地服务"])
        }

        var one: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        // Keep a stable port so localStorage keeps the same http origin across launches.
        addr.sin_port = preferredPort.bigEndian
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

        var bindResult = bindSock(fd, &addr)
        if bindResult != 0 && preferredPort != 0 {
            // Extremely rare: preferred port occupied. Fall back to an ephemeral port.
            addr.sin_port = 0
            bindResult = bindSock(fd, &addr)
        }
        if bindResult != 0 {
            close(fd)
            throw NSError(domain: "LocalServer", code: 2, userInfo: [NSLocalizedDescriptionKey: "本地服务端口绑定失败"])
        }

        if listen(fd, 32) != 0 {
            close(fd)
            throw NSError(domain: "LocalServer", code: 3, userInfo: [NSLocalizedDescriptionKey: "本地服务监听失败"])
        }

        var bound = sockaddr_in()
        var boundLen = socklen_t(MemoryLayout<sockaddr_in>.size)
        let nameResult: Int32 = withUnsafeMutablePointer(to: &bound) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                getsockname(fd, sa, &boundLen)
            }
        }
        if nameResult != 0 {
            close(fd)
            throw NSError(domain: "LocalServer", code: 4, userInfo: [NSLocalizedDescriptionKey: "无法读取本地服务端口"])
        }

        port = UInt16(bigEndian: bound.sin_port)
        listenFD = fd
        running = true
        acceptQueue.async { [weak self] in
            self?.acceptLoop()
        }
        return port
    }

    private func bindSock(_ fd: Int32, _ addr: inout sockaddr_in) -> Int32 {
        return withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                bind(fd, sa, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
    }

    func stop() {
        running = false
        if listenFD >= 0 {
            close(listenFD)
            listenFD = -1
        }
        port = 0
    }

    func addLocalFile(_ path: String) -> String {
        lock.lock()
        seq += 1
        let token = "f\(seq)_\(Int(Date().timeIntervalSince1970 * 1000))"
        files[token] = path
        pruneLocked()
        lock.unlock()
        return token
    }

    func registerRemote(url: URL, headers: [String: String]) -> String {
        lock.lock()
        seq += 1
        let token = "r\(seq)_\(Int(Date().timeIntervalSince1970 * 1000))"
        remotes[token] = RemoteTarget(url: url, headers: headers)
        pruneLocked()
        lock.unlock()
        return token
    }

    private func pruneLocked() {
        if files.count > 150 {
            let keys = Array(files.keys).prefix(files.count - 100)
            for k in keys { files.removeValue(forKey: k) }
        }
        if remotes.count > 150 {
            let keys = Array(remotes.keys).prefix(remotes.count - 100)
            for k in keys { remotes.removeValue(forKey: k) }
        }
    }

    // MARK: - accept / request

    private func acceptLoop() {
        while running {
            var caddr = sockaddr_in()
            var clen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let cfd: Int32 = withUnsafeMutablePointer(to: &caddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
                    accept(listenFD, sa, &clen)
                }
            }
            if cfd < 0 {
                if errno == EINTR { continue }
                if !running { break }
                usleep(20_000)
                continue
            }
            workQueue.async { [weak self] in
                self?.handle(cfd)
            }
        }
    }

    private func handle(_ fd: Int32) {
        defer { close(fd) }

        var one: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        var tv = timeval(tv_sec: 20, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        var stv = timeval(tv_sec: 30, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &stv, socklen_t(MemoryLayout<timeval>.size))

        guard let req = readRequest(fd) else { return }
        if req.method == "OPTIONS" {
            writeResponse(fd, 204, "No Content", ["Connection": "close", "Content-Length": "0"], Data(), true)
            return
        }
        if req.path.hasPrefix("/p/") {
            let token = String(req.path.dropFirst(3))
            handleProxy(fd, token: token, method: req.method, range: req.headers["range"])
        } else {
            serveStatic(fd, path: req.path, method: req.method)
        }
    }

    private func readRequest(_ fd: Int32) -> (method: String, path: String, headers: [String: String])? {
        var data = Data()
        var buf = [UInt8](repeating: 0, count: 8192)
        var headerEnd: Range<Data.Index>?
        let sep = Data([13, 10, 13, 10])

        while data.count < 131072 {
            let n: Int = buf.withUnsafeMutableBytes { raw in
                guard let base = raw.baseAddress else { return 0 }
                return recv(fd, base, raw.count, 0)
            }
            if n <= 0 { break }
            data.append(contentsOf: buf[0..<n])
            if let r = data.range(of: sep) {
                headerEnd = r
                break
            }
        }
        guard let r = headerEnd else { return nil }
        let headData = data.subdata(in: 0..<r.lowerBound)
        guard let text = String(data: headData, encoding: .utf8) ?? String(data: headData, encoding: .isoLatin1) else {
            return nil
        }
        let lines = text.components(separatedBy: "\r\n")
        guard let first = lines.first else { return nil }
        let parts = first.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: true)
        guard parts.count >= 2 else { return nil }

        let method = String(parts[0]).uppercased()
        var rawPath = String(parts[1])
        if let q = rawPath.firstIndex(of: "?") {
            rawPath = String(rawPath[..<q])
        }
        let decodedPath = rawPath.removingPercentEncoding ?? rawPath
        let path = decodedPath.isEmpty ? "/" : decodedPath

        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let c = line.firstIndex(of: ":") else { continue }
            let k = line[..<c].trimmingCharacters(in: .whitespaces).lowercased()
            let v = line[line.index(after: c)...].trimmingCharacters(in: .whitespaces)
            if !k.isEmpty { headers[k] = v }
        }
        return (method, path, headers)
    }

    // MARK: - static files

    private func serveStatic(_ fd: Int32, path: String, method: String) {
        guard method == "GET" || method == "HEAD" else {
            writeText(fd, 405, "Method Not Allowed", "method not allowed")
            return
        }
        var rel = path
        while rel.hasPrefix("/") { rel.removeFirst() }
        if rel.isEmpty { rel = "index.html" }
        if rel.contains("..") || rel.contains("\0") {
            writeText(fd, 403, "Forbidden", "forbidden")
            return
        }
        let fileURL = webRoot.appendingPathComponent(rel).standardizedFileURL
        let rootPath = webRoot.path.hasSuffix("/") ? webRoot.path : webRoot.path + "/"
        guard fileURL.path.hasPrefix(rootPath) else {
            writeText(fd, 403, "Forbidden", "forbidden")
            return
        }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDir), !isDir.boolValue else {
            writeText(fd, 404, "Not Found", "not found")
            return
        }
        guard let data = try? Data(contentsOf: fileURL) else {
            writeText(fd, 404, "Not Found", "not found")
            return
        }
        let headers: [String: String] = [
            "Content-Type": mimeType(fileURL.pathExtension.lowercased()),
            "Content-Length": "\(data.count)",
            "Cache-Control": "no-store",
            "Connection": "close"
        ]
        writeResponse(fd, 200, "OK", headers, method == "HEAD" ? Data() : data, method == "HEAD")
    }

    private func mimeType(_ ext: String) -> String {
        switch ext {
        case "html", "htm": return "text/html; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "jpg", "jpeg": return "image/jpeg"
        case "png": return "image/png"
        case "svg": return "image/svg+xml"
        case "ico": return "image/x-icon"
        case "mp3": return "audio/mpeg"
        case "m4a", "mp4": return "audio/mp4"
        default: return "application/octet-stream"
        }
    }

    // MARK: - proxy endpoint

    private func handleProxy(_ fd: Int32, token: String, method: String, range: String?) {
        guard method == "GET" || method == "HEAD" else {
            writeText(fd, 405, "Method Not Allowed", "method not allowed")
            return
        }
        if token.hasPrefix("~") {
            if let target = decodeInlineTarget(token) {
                serveRemote(fd, target: target, method: method, range: range)
            } else {
                writeText(fd, 400, "Bad Request", "bad proxy target")
            }
            return
        }

        lock.lock()
        let filePath = files[token]
        let remote = remotes[token]
        lock.unlock()

        if let path = filePath {
            serveFile(fd, path: path, method: method, range: range)
            return
        }
        if let target = remote {
            serveRemote(fd, target: target, method: method, range: range)
            return
        }
        writeText(fd, 404, "Not Found", "proxy entry expired")
    }

    private func decodeInlineTarget(_ token: String) -> RemoteTarget? {
        let raw = String(token.dropFirst())
        guard let data = base64URLDecode(raw),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let urlStr = obj["u"] as? String,
              let url = URL(string: urlStr) else {
            return nil
        }
        var headers: [String: String] = [:]
        if let hs = obj["h"] as? String, let hd = hs.data(using: .utf8),
           let hobj = (try? JSONSerialization.jsonObject(with: hd)) as? [String: Any] {
            for (k, v) in hobj {
                if let vs = v as? String {
                    headers[k] = vs
                } else if let vn = v as? NSNumber {
                    headers[k] = vn.stringValue
                }
            }
        }
        return RemoteTarget(url: url, headers: headers)
    }

    private func base64URLDecode(_ str: String) -> Data? {
        var s = str.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let rem = s.count % 4
        if rem > 0 { s += String(repeating: "=", count: 4 - rem) }
        return Data(base64Encoded: s)
    }

    // MARK: - local decrypted file

    private func serveFile(_ fd: Int32, path: String, method: String, range: String?) {
        guard let fh = FileHandle(forReadingAtPath: path) else {
            writeText(fd, 404, "Not Found", "audio file missing")
            return
        }
        defer { try? fh.close() }

        let total = fh.seekToEndOfFile()
        guard total > 0 else {
            writeText(fd, 404, "Not Found", "empty audio")
            return
        }

        var start: UInt64 = 0
        var end: UInt64 = total - 1
        var partial = false
        var invalidRange = false

        if let rawRange = range, rawRange.lowercased().hasPrefix("bytes=") {
            let firstSpec = String(rawRange.dropFirst(6)).split(separator: ",").first.map(String.init) ?? ""
            let spec = firstSpec.trimmingCharacters(in: .whitespaces)
            if let dash = spec.firstIndex(of: "-") {
                let s1 = String(spec[..<dash]).trimmingCharacters(in: .whitespaces)
                let s2 = String(spec[spec.index(after: dash)...]).trimmingCharacters(in: .whitespaces)
                if s1.isEmpty {
                    if let suffix = UInt64(s2), suffix > 0 {
                        start = total > suffix ? total - suffix : 0
                        end = total - 1
                        partial = true
                    }
                } else if let a = UInt64(s1) {
                    let b = s2.isEmpty ? (total - 1) : (UInt64(s2) ?? (total - 1))
                    if a >= total {
                        invalidRange = true
                    } else {
                        start = a
                        end = min(b, total - 1)
                        partial = true
                    }
                }
            }
        }

        if invalidRange || start > end || start >= total {
            let headers = [
                "Content-Range": "bytes */\(total)",
                "Content-Length": "0",
                "Connection": "close"
            ]
            writeResponse(fd, 416, "Range Not Satisfiable", headers, Data(), true)
            return
        }

        let length = end - start + 1
        fh.seek(toFileOffset: start)
        let body = method == "HEAD" ? Data() : fh.readData(ofLength: Int(length))

        var headers: [String: String] = [
            "Content-Type": "audio/mp4",
            "Accept-Ranges": "bytes",
            "Content-Length": "\(length)",
            "Cache-Control": "no-store",
            "Connection": "close"
        ]
        if partial {
            headers["Content-Range"] = "bytes \(start)-\(end)/\(total)"
        }
        writeResponse(
            fd,
            partial ? 206 : 200,
            partial ? "Partial Content" : "OK",
            headers,
            body,
            method == "HEAD"
        )
    }

    // MARK: - remote audio proxy

    private func serveRemote(_ fd: Int32, target: RemoteTarget, method: String, range: String?) {
        var req = URLRequest(url: target.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        req.httpMethod = method
        var hasUA = false
        for (k, v) in target.headers {
            let lk = k.lowercased()
            if ["host", "content-length", "connection", "accept-encoding", "transfer-encoding"].contains(lk) { continue }
            if lk == "user-agent" { hasUA = true }
            req.setValue(v, forHTTPHeaderField: k)
        }
        if !hasUA { req.setValue(defaultUA, forHTTPHeaderField: "User-Agent") }
        req.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        if let r = range, !r.isEmpty {
            req.setValue(r, forHTTPHeaderField: "Range")
            if req.value(forHTTPHeaderField: "Accept") == nil {
                req.setValue("*/*", forHTTPHeaderField: "Accept")
            }
        }

        let sem = DispatchSemaphore(value: 0)
        var outData: Data?
        var outResp: HTTPURLResponse?
        var outErr: Error?
        let task = URLSession.shared.dataTask(with: req) { data, response, error in
            outData = data
            outResp = response as? HTTPURLResponse
            outErr = error
            sem.signal()
        }
        task.resume()

        if sem.wait(timeout: .now() + 50) == .timedOut {
            task.cancel()
            writeText(fd, 504, "Gateway Timeout", "upstream timeout")
            return
        }
        if let e = outErr {
            writeText(fd, 502, "Bad Gateway", e.localizedDescription)
            return
        }
        guard let http = outResp else {
            writeText(fd, 502, "Bad Gateway", "upstream error")
            return
        }

        let data = outData ?? Data()
        var headers: [String: String] = [
            "Connection": "close",
            "Cache-Control": "no-store",
            "Content-Length": "\(data.count)"
        ]
        let ct = http.value(forHTTPHeaderField: "Content-Type") ?? ""
        headers["Content-Type"] = ct.isEmpty ? "application/octet-stream" : ct
        if let cr = http.value(forHTTPHeaderField: "Content-Range"), !cr.isEmpty {
            headers["Content-Range"] = cr
        }
        let ar = http.value(forHTTPHeaderField: "Accept-Ranges") ?? ""
        headers["Accept-Ranges"] = ar.isEmpty ? "bytes" : ar

        writeResponse(
            fd,
            http.statusCode,
            reasonPhrase(http.statusCode),
            headers,
            method == "HEAD" ? Data() : data,
            method == "HEAD"
        )
    }

    private func reasonPhrase(_ code: Int) -> String {
        switch code {
        case 200: return "OK"
        case 206: return "Partial Content"
        case 301: return "Moved Permanently"
        case 302: return "Found"
        case 304: return "Not Modified"
        case 400: return "Bad Request"
        case 403: return "Forbidden"
        case 404: return "Not Found"
        case 416: return "Range Not Satisfiable"
        case 502: return "Bad Gateway"
        case 504: return "Gateway Timeout"
        default: return code >= 200 && code < 300 ? "OK" : "Error"
        }
    }

    // MARK: - raw HTTP response

    private func writeText(_ fd: Int32, _ status: Int, _ reason: String, _ text: String) {
        let body = Data(text.utf8)
        let headers = [
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Length": "\(body.count)",
            "Connection": "close"
        ]
        writeResponse(fd, status, reason, headers, body, false)
    }

    private func writeResponse(_ fd: Int32, _ status: Int, _ reason: String, _ headers: [String: String], _ body: Data, _ headOnly: Bool) {
        var lines: [String] = ["HTTP/1.1 \(status) \(reason)"]
        for (k, v) in headers {
            lines.append("\(k): \(v)")
        }
        lines.append("")
        lines.append("")
        var out = Data(lines.joined(separator: "\r\n").utf8)
        if !headOnly { out.append(body) }
        writeAll(fd, out)
    }

    private func writeAll(_ fd: Int32, _ data: Data) {
        data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            var off = 0
            while off < data.count {
                let n = send(fd, UnsafeRawPointer(base + off), data.count - off, 0)
                if n <= 0 { break }
                off += n
            }
        }
    }
}