import Foundation
import AVFoundation
import Speech

/// Chinese speech-to-text for the AI search voice button.
final class ZTVoiceRecognizer {
    var onResult: ((String, String) -> Void)?

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN"))
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var silenceWork: DispatchWorkItem?
    private var maxWork: DispatchWorkItem?
    private var tapInstalled = false
    private var finished = true
    private var lastText = ""
    private var sessionToken = 0

    func start() {
        DispatchQueue.main.async { [weak self] in
            self?.beginFlow()
        }
    }

    private func beginFlow() {
        cleanup()
        sessionToken += 1
        let token = sessionToken
        finished = false
        lastText = ""

        SFSpeechRecognizer.requestAuthorization { [weak self] status in
            DispatchQueue.main.async {
                guard let self = self, token == self.sessionToken else { return }
                guard status == .authorized else {
                    self.finish(text: "", err: "请在系统设置中允许「张涛音乐」使用语音识别", token: token)
                    return
                }
                AVAudioSession.sharedInstance().requestRecordPermission { granted in
                    DispatchQueue.main.async {
                        guard let self = self, token == self.sessionToken else { return }
                        guard granted else {
                            self.finish(text: "", err: "请在系统设置中允许「张涛音乐」使用麦克风", token: token)
                            return
                        }
                        self.beginRecognition(token: token)
                    }
                }
            }
        }
    }

    private func beginRecognition(token: Int) {
        guard token == sessionToken, !finished else { return }
        guard let recognizer = recognizer, recognizer.isAvailable else {
            finish(text: "", err: "语音识别服务暂时不可用，请稍后再试", token: token)
            return
        }

        let audioSession = AVAudioSession.sharedInstance()
        do {
            try audioSession.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth])
            try audioSession.setActive(true, options: .notifyOthersOnDeactivation)
        } catch {
            finish(text: "", err: "无法启动麦克风：\(error.localizedDescription)", token: token)
            return
        }

        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        req.taskHint = .search
        request = req

        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            finish(text: "", err: "麦克风暂时不可用，请稍后再试", token: token)
            return
        }

        if tapInstalled {
            input.removeTap(onBus: 0)
            tapInstalled = false
        }
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak req] buffer, _ in
            req?.append(buffer)
        }
        tapInstalled = true
        engine.prepare()
        do {
            try engine.start()
        } catch {
            finish(text: "", err: "无法启动语音识别：\(error.localizedDescription)", token: token)
            return
        }

        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self = self, token == self.sessionToken, !self.finished else { return }
                if let result = result {
                    let text = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !text.isEmpty {
                        self.lastText = text
                        self.resetSilenceTimer(token: token)
                    }
                    if result.isFinal {
                        let finalText = text.isEmpty ? self.lastText : text
                        self.finish(text: finalText, err: "", token: token)
                        return
                    }
                }
                if let error = error {
                    if !self.lastText.isEmpty {
                        self.finish(text: self.lastText, err: "", token: token)
                    } else {
                        let msg = error.localizedDescription
                        self.finish(text: "", err: msg.isEmpty ? "没有听清，请再试一次" : "没有听清，请再试一次（\(msg)）", token: token)
                    }
                }
            }
        }

        let maxItem = DispatchWorkItem { [weak self] in
            guard let self = self, token == self.sessionToken, !self.finished else { return }
            if !self.lastText.isEmpty {
                self.finish(text: self.lastText, err: "", token: token)
            } else {
                self.finish(text: "", err: "没有听清，请靠近麦克风再说一次", token: token)
            }
        }
        maxWork = maxItem
        DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: maxItem)
    }

    private func resetSilenceTimer(token: Int) {
        silenceWork?.cancel()
        let item = DispatchWorkItem { [weak self] in
            guard let self = self, token == self.sessionToken, !self.finished else { return }
            if !self.lastText.isEmpty {
                self.finish(text: self.lastText, err: "", token: token)
            }
        }
        silenceWork = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.6, execute: item)
    }

    private func finish(text: String, err: String, token: Int) {
        guard token == sessionToken, !finished else { return }
        finished = true
        cleanup()
        onResult?(text, err)
    }

    private func cleanup() {
        silenceWork?.cancel()
        silenceWork = nil
        maxWork?.cancel()
        maxWork = nil
        if engine.isRunning {
            engine.stop()
        }
        if tapInstalled {
            engine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
        request?.endAudio()
        task?.cancel()
        request = nil
        task = nil

        // Return to background-music playback category after recording ends.
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, options: [])
        try? session.setActive(true)
    }
}