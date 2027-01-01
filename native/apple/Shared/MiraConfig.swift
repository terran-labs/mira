import Foundation

enum MiraConfig {
    /// The game's own sites: the stable one and the beta.
    static let sites = ["mira.cc", "beta.mira.cc"]

    static let startURL: URL = {
        guard let value = Bundle.main.object(forInfoDictionaryKey: "MiraStartURL") as? String,
              let url = URL(string: value), allowsNavigation(to: url),
              let host = url.host, sites.contains(host) else {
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
        return ["mira.cc", "beta.mira.cc", "challenges.cloudflare.com",
                "static.cloudflareinsights.com"].contains(host)
            || host.hasSuffix(".cloudflareaccess.com")
    }
}
