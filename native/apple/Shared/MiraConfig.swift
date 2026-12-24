import Foundation
import WebKit

enum MiraConfig {
    /// The only hosts that are the game itself. Native privileges (the host bridge, the
    /// microphone) go to these and to nothing else the web view is allowed to visit.
    static let gameHosts = ["mira.cc", "beta.mira.cc"]

    /// True for the exact HTTPS origin of the game, as WebKit reports it for a frame.
    static func isGameOrigin(_ origin: WKSecurityOrigin) -> Bool {
        origin.protocol.lowercased() == "https" && gameHosts.contains(origin.host.lowercased())
            && (origin.port == 0 || origin.port == 443)
    }

    static let startURL: URL = {
        guard let value = Bundle.main.object(forInfoDictionaryKey: "MiraStartURL") as? String,
              let url = URL(string: value), allowsNavigation(to: url),
              gameHosts.contains(url.host ?? "") else {
            preconditionFailure("Invalid MiraStartURL in application configuration")
        }
        return url
    }()

    static var displayName: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "Mira"
    }

    static func allowsNavigation(to url: URL) -> Bool {
        guard url.scheme?.lowercased() == "https",
              let host = url.host?.lowercased(),
              url.user == nil, url.password == nil,
              url.port == nil || url.port == 443 else { return false }
        return gameHosts.contains(host)
            || ["challenges.cloudflare.com", "static.cloudflareinsights.com"].contains(host)
            || host.hasSuffix(".cloudflareaccess.com")
    }
}
