#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{webview::NewWindowResponse, WebviewUrl, WebviewWindowBuilder};

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let config = app.config();
            let home: tauri::Url = config.plugins.0["mira"]["url"].as_str().unwrap().parse()?;
            let origin = home.origin();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(home))
                .title(config.product_name.as_deref().unwrap_or("Mira"))
                .fullscreen(true)
                .background_color(tauri::window::Color(5, 7, 12, 255))
                .on_navigation(move |url| {
                    if url.origin() == origin {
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
