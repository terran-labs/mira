import SwiftUI
import WebKit

#if os(macOS)
import AppKit
typealias PlatformWebView = NSViewRepresentable
#else
import UIKit
typealias PlatformWebView = UIViewRepresentable
#endif

struct MiraWebView: PlatformWebView {
    /// The scene is frontmost. On its return the host re-sends heat and power readings.
    var active = true
    /// A page an invitation asked for (MiraConfig.page). Each new value is loaded once.
    var link: URL?
    let onFailure: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onFailure: onFailure) }

    #if os(macOS)
    func makeNSView(context: Context) -> WKWebView { makeWebView(context.coordinator) }
    func updateNSView(_ webView: WKWebView, context: Context) { context.coordinator.update(webView, active: active, link: link) }
    #else
    func makeUIView(context: Context) -> WKWebView { makeWebView(context.coordinator) }
    func updateUIView(_ webView: WKWebView, context: Context) { context.coordinator.update(webView, active: active, link: link) }
    #endif

    private func makeWebView(_ coordinator: Coordinator) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.mediaTypesRequiringUserActionForPlayback = []
        #if !os(macOS)
        configuration.allowsInlineMediaPlayback = true
        #endif
        // window.MiraNative, installed before any page script runs (MiraHost.swift).
        let content = configuration.userContentController
        content.addUserScript(WKUserScript(source: MiraHost.shim(), injectionTime: .atDocumentStart,
                                           forMainFrameOnly: true))
        content.addScriptMessageHandler(coordinator.host, contentWorld: .page, name: MiraHost.handlerName)
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = coordinator
        webView.uiDelegate = coordinator
        webView.allowsBackForwardNavigationGestures = false
        // A long press on the canvas is a held control, never a link preview.
        webView.allowsLinkPreview = false
        coordinator.host.attach(to: webView)
        #if MIRA_BETA
        // Safari's Web Inspector can attach to the beta app on a tethered device. This is how
        // frame timings are read on a real iPhone. Production stays closed.
        webView.isInspectable = true
        #endif
        #if os(macOS)
        let background = NSColor(srgbRed: 5 / 255, green: 7 / 255, blue: 12 / 255, alpha: 1)
        #else
        let background = UIColor(red: 5 / 255, green: 7 / 255, blue: 12 / 255, alpha: 1)
        webView.isOpaque = false
        webView.backgroundColor = background
        webView.scrollView.backgroundColor = background
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        webView.scrollView.isScrollEnabled = false
        #endif
        webView.underPageBackgroundColor = background
        // A cold start from an invitation goes straight to its room, with no stop at the lobby.
        coordinator.begin(webView, at: link ?? MiraConfig.startURL)
        return webView
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let onFailure: () -> Void
        let host = MiraHost()
        private var active = true
        private var lastTermination = Date.distantPast
        init(onFailure: @escaping () -> Void) { self.onFailure = onFailure }

        private var opened: URL?

        func begin(_ webView: WKWebView, at url: URL) {
            if url != MiraConfig.startURL { opened = url }
            webView.load(URLRequest(url: url))
        }

        func update(_ webView: WKWebView, active value: Bool, link: URL?) {
            if value && !active { host.pushState() }
            active = value
            // An invitation tapped while the app is open, or the one that launched it.
            if let link, link != opened, link != webView.url {
                opened = link
                webView.load(URLRequest(url: link))
            }
        }

        /// The player answers the system's microphone prompt once. Without this WebKit asks a
        /// second time, per origin, on every launch. Only the game's own top frame is granted,
        /// and only the microphone: Mira has no use for the camera.
        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                     decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            let trusted = type == .microphone && frame.isMainFrame
                && MiraConfig.isGameOrigin(origin) && MiraConfig.isGameOrigin(frame.securityOrigin)
            decisionHandler(trusted ? .grant : .deny)
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = navigationAction.request.url else {
                decisionHandler(.cancel)
                return
            }
            if MiraConfig.allowsNavigation(to: url) {
                if navigationAction.targetFrame == nil {
                    decisionHandler(.cancel)
                    webView.load(navigationAction.request)
                } else {
                    decisionHandler(.allow)
                }
                return
            }
            if navigationAction.targetFrame?.isMainFrame == false && url.absoluteString == "about:blank" {
                decisionHandler(.allow)
                return
            }
            decisionHandler(.cancel)
            guard navigationAction.navigationType == .linkActivated,
                  ["https", "http", "mailto"].contains(url.scheme?.lowercased() ?? "") else { return }
            #if os(macOS)
            NSWorkspace.shared.open(url)
            #else
            UIApplication.shared.open(url)
            #endif
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            if navigationResponse.isForMainFrame,
               let response = navigationResponse.response as? HTTPURLResponse,
               response.statusCode >= 400,
               response.value(forHTTPHeaderField: "cf-mitigated") != "challenge" {
                decisionHandler(.cancel)
                onFailure()
            } else {
                decisionHandler(.allow)
            }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) { handle(error) }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!,
                     withError error: Error) { handle(error) }

        /// iOS ends the page's process when memory runs short, most often while the app is in
        /// the background. The game saves the vehicle's pose, so a reload puts the player back
        /// where they were. A second death within a minute is a real fault: say so and stop.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            let now = Date()
            defer { lastTermination = now }
            guard now.timeIntervalSince(lastTermination) > 60 else { onFailure(); return }
            if webView.url != nil { webView.reload() } else { webView.load(URLRequest(url: MiraConfig.startURL)) }
        }

        private func handle(_ error: Error) {
            let failure = error as NSError
            if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled { return }
            // WebKit reports a navigation canceled by policy as WebKitErrorDomain 102.
            if failure.domain == "WebKitErrorDomain" && failure.code == 102 { return }
            onFailure()
        }
    }
}
