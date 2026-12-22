#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{webview::NewWindowResponse, WebviewUrl, WebviewWindowBuilder};

fn allows_in_app(url: &tauri::Url, home: &tauri::Url) -> bool {
    if url.origin() == home.origin() {
        return true;
    }
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if !matches!(url.port(), None | Some(443)) {
        return false;
    }
    match url.host_str().map(str::to_ascii_lowercase).as_deref() {
        Some("challenges.cloudflare.com") | Some("static.cloudflareinsights.com") => true,
        Some(host)
            if host.len() > ".cloudflareaccess.com".len()
                && host.ends_with(".cloudflareaccess.com") =>
        {
            true
        }
        _ => false,
    }
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let config = app.config();
            let home: tauri::Url = config.plugins.0["mira"]["url"].as_str().unwrap().parse()?;
            let allowed_home = home.clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(home))
                .title(config.product_name.as_deref().unwrap_or("Mira"))
                .fullscreen(true)
                .background_color(tauri::window::Color(5, 7, 12, 255))
                .on_navigation(move |url| {
                    if allows_in_app(url, &allowed_home) {
                        return true;
                    }
                    if matches!(url.scheme(), "https" | "http") {
                        let _ = open::that(url.as_str());
                    }
                    false
                })
                .on_new_window(move |url, _| {
                    if matches!(url.scheme(), "https" | "http") {
                        let _ = open::that(url.as_str());
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Mira could not start");
}

#[cfg(test)]
mod tests {
    use super::allows_in_app;
    use tauri::Url;

    #[test]
    fn allows_home_and_cloudflare_subdomains_only() {
        let home = Url::parse("https://mira.cc/").unwrap();
        assert!(allows_in_app(&Url::parse("https://mira.cc/?planet=alpine").unwrap(), &home));
        assert!(allows_in_app(&Url::parse("https://challenges.cloudflare.com/turnstile").unwrap(), &home));
        assert!(allows_in_app(&Url::parse("https://static.cloudflareinsights.com/beacon.min.js").unwrap(), &home));
        assert!(allows_in_app(&Url::parse("https://terran.cloudflareaccess.com/cdn-cgi/access/login").unwrap(), &home));

        assert!(!allows_in_app(&Url::parse("https://beta.mira.cc/").unwrap(), &home));
        assert!(!allows_in_app(&Url::parse("https://.cloudflareaccess.com/").unwrap(), &home));
        assert!(!allows_in_app(&Url::parse("https://evilcloudflareaccess.com/").unwrap(), &home));
        assert!(!allows_in_app(&Url::parse("http://terran.cloudflareaccess.com/").unwrap(), &home));
        assert!(!allows_in_app(&Url::parse("https://user@terran.cloudflareaccess.com/").unwrap(), &home));
        assert!(!allows_in_app(&Url::parse("https://terran.cloudflareaccess.com:8443/").unwrap(), &home));
    }
}
