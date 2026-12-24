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

    /// The page an incoming link should open, or nil when the link is not for this app.
    ///
    /// Two kinds arrive: an invitation on the web (https://mira.cc/?room=...), which iOS hands
    /// over once the site vouches for the app (Associated Domains), and the app's own scheme
    /// (mira://?room=...), which needs nothing from the site. Either way only the query is
    /// taken, and it is put on this app's own start page: the production app never opens the
    /// beta site, and no link can send the web view anywhere else.
    static func page(for link: URL) -> URL? {
        guard let parts = URLComponents(url: link, resolvingAgainstBaseURL: false),
              let scheme = parts.scheme?.lowercased() else { return nil }
        if scheme == "https" {
            guard parts.host?.lowercased() == startURL.host, ["", "/"].contains(parts.path) else { return nil }
        } else if scheme != urlScheme {
            return nil
        }
        var page = URLComponents(url: startURL, resolvingAgainstBaseURL: false)
        page?.percentEncodedQuery = parts.percentEncodedQuery
        return page?.url
    }

    /// "mira" for Mira, "mirabeta" for Mira Beta, so both can be installed side by side.
    static let urlScheme = (Bundle.main.object(forInfoDictionaryKey: "MiraURLScheme") as? String ?? "mira").lowercased()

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
