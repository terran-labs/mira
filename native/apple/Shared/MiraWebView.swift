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
    let onFailure: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onFailure: onFailure) }

    #if os(macOS)
    func makeNSView(context: Context) -> WKWebView { makeWebView(context.coordinator) }
    func updateNSView(_ webView: WKWebView, context: Context) {}
    #else
    func makeUIView(context: Context) -> WKWebView { makeWebView(context.coordinator) }
    func updateUIView(_ webView: WKWebView, context: Context) {}
    #endif

    private func makeWebView(_ coordinator: Coordinator) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.mediaTypesRequiringUserActionForPlayback = []
        #if !os(macOS)
        configuration.allowsInlineMediaPlayback = true
        #endif
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = coordinator
        webView.uiDelegate = coordinator
        webView.allowsBackForwardNavigationGestures = false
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
        webView.load(URLRequest(url: MiraConfig.startURL))
        return webView
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let onFailure: () -> Void
        init(onFailure: @escaping () -> Void) { self.onFailure = onFailure }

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

        /// Voice chat (#2025). Only Mira's own sites, and only the microphone. The system still asks
        /// the player the first time; this spares them WebKit's second question at every launch.
        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                     decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            let own = origin.protocol == "https" && MiraConfig.sites.contains(origin.host)
                && (origin.port == 0 || origin.port == 443)
            decisionHandler(own && frame.isMainFrame && type == .microphone ? .grant : .deny)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { onFailure() }

        private func handle(_ error: Error) {
            let failure = error as NSError
            if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled { return }
            // WebKit reports a navigation canceled by policy as WebKitErrorDomain 102.
            if failure.domain == "WebKitErrorDomain" && failure.code == 102 { return }
            onFailure()
        }
    }
}
