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
        Some(host) if host.ends_with(".cloudflareaccess.com") => true,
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
