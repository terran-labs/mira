import Foundation
import WebKit

#if os(macOS)
import AppKit
#else
import UIKit
import Photos
#endif

/// The native half of `window.MiraNative`, the contract the game already speaks to the Android
/// host (src/core/thermal.ts, src/ui/screenshot.ts). Implementing the same names here means the
/// quality governor, the Performance panel, the Diagnostics report and screenshot saving work on
/// Apple devices with no second code path in the game.
///
/// What the page gets:
///   - `thermalStatus()` on Android's 0 to 6 scale, and a `mira:thermal` event when it changes.
///   - `gameMode()`, 3 (battery) while Low Power Mode is on, and a `mira:gamemode` event.
///   - `lowPowerMode()`, the same signal undisguised, for diagnostics.
///   - `saveImage`, `copyImage`, `openExternal`, each resolving to a boolean.
///   - `version()`, naming this host in the copied Diagnostics report.
///   - `haptic(strength)`, on iPhone only: one thump, 0 to 1, for a landing, a splash or the
///     grapple catching (#874). The game paces them (src/audio/haptics.ts).
///
/// Trust: the shim installs itself only in the top frame of a Mira origin, and every message is
/// checked again here against the frame and origin WebKit reports, which the page cannot forge.
@MainActor
final class MiraHost: NSObject, WKScriptMessageHandlerWithReply {
    static let handlerName = "miraHost"
    /// Screenshots arrive as base64. 36 million characters is the Android port's limit too.
    private static let maxImageCharacters = 36_000_000

    private weak var webView: WKWebView?
    private var observers: [NSObjectProtocol] = []

    /// Apple reports four qualitative states; the governor holds climbs at 2 and drops a level
    /// at 3 (GOVERNOR.thermalHoldAt and thermalDropAt in src/core/quality.ts).
    ///   nominal  -> 0 none
    ///   fair     -> 1 light: iPhones sit here for most of any game, so it must not hold quality down.
    ///   serious  -> 3 severe: Apple's own guidance is to reduce work now.
    ///   critical -> 4 critical
    /// Tuned by reasoning, not yet by a phone: revisit with device traces (issue #299).
    static func thermalStatus(_ state: ProcessInfo.ThermalState = ProcessInfo.processInfo.thermalState) -> Int {
        switch state {
        case .nominal: return 0
        case .fair: return 1
        case .serious: return 3
        case .critical: return 4
        @unknown default: return 0
        }
    }

    static var version: String {
        let info = Bundle.main.infoDictionary
        let short = info?["CFBundleShortVersionString"] as? String ?? "0"
        let build = info?["CFBundleVersion"] as? String ?? "0"
        #if os(macOS)
        let platform = "macos"
        #elseif os(visionOS)
        let platform = "visionos"
        #else
        let platform = "ios"
        #endif
        return "mira-\(platform) \(short) (\(build))"
    }

    /// Injected at document start so the game's first read of the thermal status already has one.
    static func shim() -> String {
        let process = ProcessInfo.processInfo
        let hosts = MiraConfig.gameHosts.map { "'\($0)'" }.joined(separator: ",")
        #if os(iOS)
        // Fire and forget: nothing waits on a thump.
        let haptic = "haptic: strength => { port.postMessage(['haptic', Number(strength)]).catch(() => {}); },"
        // Resolves to { device, app, sandbox } once the player allows notifications, else null.
        // The game calls it only when the player taps the bell (#900), never at launch.
        let bell = "bell: () => port.postMessage(['bell']).then(value => value && typeof value === 'object' ? value : null, () => null),"
        #else
        let haptic = ""
        let bell = ""
        #endif
        return """
        (() => {
          if (window.top !== window || location.protocol !== 'https:' || ![\(hosts)].includes(location.hostname)) return;
          if (window.MiraNative) return;
          const state = { thermal: \(thermalStatus()), lowPower: \(process.isLowPowerModeEnabled) };
          const port = window.webkit.messageHandlers.\(handlerName);
          const call = (...message) => port.postMessage(message).then(value => value === true, () => false);
          Object.defineProperty(window, 'MiraNative', { value: Object.freeze({
            version: () => '\(version)',
            thermalStatus: () => state.thermal,
            gameMode: () => state.lowPower ? 3 : 0,
            lowPowerMode: () => state.lowPower,
            saveImage: (base64Png, fileName) => call('saveImage', String(base64Png), String(fileName)),
            copyImage: base64Png => call('copyImage', String(base64Png)),
            openExternal: url => call('openExternal', String(url)),
            \(haptic)
            \(bell)
          }) });
          Object.defineProperty(window, '__miraHostState', { value: (thermal, lowPower) => {
            const heat = state.thermal !== thermal, power = state.lowPower !== lowPower;
            state.thermal = thermal; state.lowPower = lowPower;
            if (heat) window.dispatchEvent(new CustomEvent('mira:thermal', { detail: { status: thermal } }));
            if (power) window.dispatchEvent(new Event('mira:gamemode'));
          } });
        })();
        """
    }

    func attach(to webView: WKWebView) {
        self.webView = webView
        let center = NotificationCenter.default
        for name in [ProcessInfo.thermalStateDidChangeNotification, Notification.Name.NSProcessInfoPowerStateDidChange] {
            // Both notifications may arrive off the main thread.
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.pushState() }
            })
        }
    }

    deinit { observers.forEach(NotificationCenter.default.removeObserver) }

    /// Send the current readings. Also called when the app returns to the foreground, because
    /// a suspended page misses changes that happened while it slept.
    func pushState() {
        let process = ProcessInfo.processInfo
        let script = "window.__miraHostState && window.__miraHostState(\(Self.thermalStatus()), \(process.isLowPowerModeEnabled))"
        webView?.evaluateJavaScript(script, completionHandler: nil)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, MiraConfig.isGameOrigin(origin),
              let parts = message.body as? [Any], let name = parts.first as? String else {
            replyHandler(false, nil)
            return
        }
        if name == "haptic" {
            #if os(iOS)
            if parts.count == 2, let strength = (parts[1] as? NSNumber)?.doubleValue { thump(strength) }
            #endif
            replyHandler(true, nil)
            return
        }
        if name == "bell" {
            #if os(iOS)
            MiraPush.shared.ask { replyHandler($0, nil) }
            #else
            replyHandler(nil, nil)
            #endif
            return
        }
        let text = parts.dropFirst().compactMap { $0 as? String }
        switch (name, text.count) {
        case ("openExternal", 1):
            replyHandler(Self.openExternal(text[0]), nil)
        case ("copyImage", 1):
            replyHandler(Self.png(text[0]).map(Self.copy) ?? false, nil)
        case ("saveImage", 2):
            guard let data = Self.png(text[0]) else { replyHandler(false, nil); return }
            Self.save(data, name: Self.fileName(text[1])) { saved in replyHandler(saved, nil) }
        default:
            replyHandler(false, nil)
        }
    }

    // MARK: Haptics

    #if os(iOS)
    private let impact = UIImpactFeedbackGenerator(style: .heavy)

    /// One impact, its intensity from `strength` 0 to 1. The floor keeps a light landing a tap
    /// that can still be felt through a case. Does nothing on a device without a Taptic Engine
    /// or with System Haptics switched off: the system decides, and says nothing.
    private func thump(_ strength: Double) {
        guard strength.isFinite, strength > 0 else { return }
        impact.impactOccurred(intensity: CGFloat(0.35 + 0.65 * min(1, strength)))
        impact.prepare()
    }
    #endif

    // MARK: Images

    /// Decode and confirm the PNG signature, so nothing else reaches Photos or the pasteboard.
    private static func png(_ base64: String) -> Data? {
        guard base64.utf8.count <= maxImageCharacters, let data = Data(base64Encoded: base64),
              data.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) else { return nil }
        return data
    }

    /// The page names the file; keep only a plain `name.png`.
    private static func fileName(_ raw: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_. "))
        var name = String(raw.unicodeScalars.filter(allowed.contains).prefix(80))
        name = name.trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        if name.isEmpty { name = "mira" }
        return name.lowercased().hasSuffix(".png") ? name : name + ".png"
    }

    private static func copy(_ data: Data) -> Bool {
        #if os(macOS)
        let board = NSPasteboard.general
        board.clearContents()
        return board.setData(data, forType: .png)
        #else
        UIPasteboard.general.setData(data, forPasteboardType: "public.png")
        return true
        #endif
    }

    private static func save(_ data: Data, name: String, done: @escaping (Bool) -> Void) {
        #if os(macOS)
        // The sandbox lets the app write only where the player points.
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.allowedContentTypes = [.png]
        panel.begin { response in
            guard response == .OK, let url = panel.url else { done(false); return }
            done((try? data.write(to: url, options: .atomic)) != nil)
        }
        #else
        // Add-only access: Mira can put a screenshot in Photos and can read nothing there.
        // A refusal answers false, and the page then offers the system share sheet instead.
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                DispatchQueue.main.async { done(false) }
                return
            }
            PHPhotoLibrary.shared().performChanges({
                let options = PHAssetResourceCreationOptions()
                options.originalFilename = name
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: options)
            }, completionHandler: { saved, _ in
                DispatchQueue.main.async { done(saved) }
            })
        }
        #endif
    }

    // MARK: Links

    private static func openExternal(_ value: String) -> Bool {
        guard let url = URL(string: value), ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
              url.host != nil else { return false }
        #if os(macOS)
        return NSWorkspace.shared.open(url)
        #else
        UIApplication.shared.open(url)
        return true
        #endif
    }
}

#if os(iOS)
import UserNotifications

/// The app's half of "tell me when someone arrives" (#900, server/arrivalBell.ts).
///
/// Nothing here runs until the game asks, which it does when the player taps the bell in a
/// world. Then iOS shows its permission prompt (once ever), and Apple hands the app a push
/// address for this device. The game gives that address to the room; the app keeps nothing.
@MainActor
final class MiraPush {
    static let shared = MiraPush()
    private var waiting: [(String?) -> Void] = []

    /// A development build is served by Apple's sandbox; TestFlight and the store are not.
    private static var sandbox: Bool {
        #if DEBUG
        true
        #else
        false
        #endif
    }

    func ask(_ done: @escaping ([String: Any]?) -> Void) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
            Task { @MainActor in
                guard granted else { done(nil); return }
                self.waiting.append { device in
                    done(device.map { ["device": $0, "app": Bundle.main.bundleIdentifier ?? "", "sandbox": Self.sandbox] })
                }
                UIApplication.shared.registerForRemoteNotifications()
                // Apple answers in well under a second with a network, and not at all without one.
                try? await Task.sleep(for: .seconds(15))
                self.registered(nil)
            }
        }
    }

    /// Apple's answer, or nil when registration failed or timed out.
    func registered(_ token: Data?) {
        let device = token.map { $0.map { String(format: "%02x", $0) }.joined() }
        let callbacks = waiting
        waiting = []
        callbacks.forEach { $0(device) }
    }

    /// The link an arrival alert opens: the app's own scheme with the room, which takes the same
    /// path as an invitation (MiraConfig.page). Nil for anything that is not a plain room name.
    static func link(for userInfo: [AnyHashable: Any]) -> URL? {
        guard let mira = userInfo["mira"] as? [String: Any], let room = mira["room"] as? String,
              !room.isEmpty, room.count <= 64,
              room.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) || "-_#".unicodeScalars.contains($0) }) else { return nil }
        var parts = URLComponents()
        parts.scheme = MiraConfig.urlScheme
        parts.host = ""
        parts.queryItems = [URLQueryItem(name: "room", value: room)]
        return parts.url
    }
}
#endif
