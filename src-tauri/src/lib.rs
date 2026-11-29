mod hooks;
mod usage;

use base64::Engine as _;
use serde::Deserialize;
use std::sync::Mutex;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

/// Opaque parts of the pet window in CSS px (the otter, its bubble).
/// Everywhere else clicks fall through to whatever is underneath.
#[derive(Deserialize, Clone, Copy, Default)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Default)]
struct HitRects(Mutex<Vec<Rect>>);

fn pet(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("pet")
}

#[tauri::command]
fn set_hit_rects(rects: Vec<Rect>, state: tauri::State<HitRects>) {
    *state.0.lock().unwrap() = rects;
}

#[tauri::command]
fn tokens_since(since_ms: i64) -> u64 {
    usage::tokens_since(since_ms)
}

#[tauri::command]
fn claude_hooks_status() -> bool {
    hooks::status()
}

#[tauri::command]
fn set_claude_hooks(enabled: bool) -> Result<bool, String> {
    hooks::set_enabled(enabled)
}

#[tauri::command]
fn autostart_status(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let l = app.autolaunch();
    if enabled { l.enable() } else { l.disable() }.map_err(|e| e.to_string())?;
    Ok(enabled)
}

#[tauri::command]
fn save_position(app: AppHandle) {
    let _ = app.save_window_state(StateFlags::POSITION);
}

#[tauri::command]
fn quit(app: AppHandle) {
    let _ = app.save_window_state(StateFlags::POSITION);
    app.exit(0);
}

/// Save the share card to Downloads and show it in the file manager.
#[tauri::command]
fn save_card(app: AppHandle, data_url: String) -> Result<String, String> {
    let b64 = data_url.split_once(',').map_or(data_url.as_str(), |(_, b)| b);
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| e.to_string())?;
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let path = dir.join(format!("pixelpaw-{}.png", chrono::Local::now().format("%Y-%m-%d")));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    reveal(&path);
    Ok(path.display().to_string())
}

fn reveal(path: &std::path::Path) {
    use std::process::Command;
    let _ = if cfg!(target_os = "macos") {
        Command::new("open").arg("-R").arg(path).spawn()
    } else if cfg!(windows) {
        Command::new("explorer").arg(format!("/select,{}", path.display())).spawn()
    } else {
        Command::new("xdg-open").arg(path.parent().unwrap_or(path)).spawn()
    };
}

/// Keep the pet above everything, on every Space, including over fullscreen apps.
#[cfg(target_os = "macos")]
fn float_everywhere(w: &WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior as B};
    let Ok(ptr) = w.ns_window() else { return };
    // SAFETY: Tauri hands us the live NSWindow; setup runs on the main thread.
    let ns = unsafe { &*(ptr as *const NSWindow) };
    ns.setCollectionBehavior(B::CanJoinAllSpaces | B::Stationary | B::FullScreenAuxiliary | B::IgnoresCycle);
    ns.setLevel(101); // NSPopUpMenuWindowLevel: above fullscreen video (26), below the screen saver
    ns.orderFrontRegardless();
}

#[tauri::command]
fn log(msg: String) {
    eprintln!("[pet-ui] {msg}");
}

fn show_pet(app: &AppHandle) {
    if let Some(w) = pet(app) {
        let _ = w.show();
        #[cfg(target_os = "macos")]
        float_everywhere(&w);
        #[cfg(not(target_os = "macos"))]
        let _ = w.set_always_on_top(true);
    }
}

/// Poll the cursor and let clicks through unless it's over an opaque part of the pet.
fn click_through_loop(app: AppHandle) {
    let mut ignoring: Option<bool> = None;
    loop {
        std::thread::sleep(Duration::from_millis(40));
        let (Some(w), Ok(cursor)) = (pet(&app), app.cursor_position()) else { continue };
        let (Ok(pos), Ok(scale)) = (w.outer_position(), w.scale_factor()) else { continue };
        let x = (cursor.x - pos.x as f64) / scale;
        let y = (cursor.y - pos.y as f64) / scale;
        let over = app
            .state::<HitRects>()
            .0
            .lock()
            .unwrap()
            .iter()
            .any(|r| x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
        if ignoring != Some(!over) {
            ignoring = Some(!over);
            let _ = w.set_ignore_cursor_events(!over);
        }
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, label: &str| MenuItem::with_id(app, id, label, true, None::<&str>);
    let menu = Menu::with_items(
        app,
        &[
            &item("fish", "Toss a fish 🐟")?,
            &item("card", "Share today's card")?,
            &PredefinedMenuItem::separator(app)?,
            &item("hooks", "Connect Claude Code")?,
            &item("show", "Show pet")?,
            &item("reset", "Reset position")?,
            &PredefinedMenuItem::separator(app)?,
            &item("quit", "Quit PixelPaw")?,
        ],
    )?;
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    TrayIconBuilder::with_id("main")
        .icon_templated(icon)
        .tooltip("PixelPaw")
        .menu(&menu)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "show" => show_pet(app),
            "reset" => {
                show_pet(app);
                if let Some(w) = pet(app) {
                    let _ = w.center();
                }
            }
            "quit" => quit(app.clone()),
            other => {
                show_pet(app);
                let _ = app.emit_to("pet", "menu", other);
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_pet(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::POSITION)
                .build(),
        )
        .manage(HitRects::default())
        .invoke_handler(tauri::generate_handler![
            set_hit_rects,
            tokens_since,
            claude_hooks_status,
            set_claude_hooks,
            autostart_status,
            set_autostart,
            save_position,
            save_card,
            log,
            quit
        ])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            build_tray(app.handle())?;

            // Built here, not in tauri.conf.json, so it exists only after the
            // accessory policy is set (required to float over fullscreen apps).
            let w = tauri::WebviewWindowBuilder::new(app, "pet", tauri::WebviewUrl::default())
                .title("PixelPaw")
                .inner_size(280.0, 300.0)
                .transparent(true)
                .decorations(false)
                .always_on_top(true)
                .skip_taskbar(true)
                .resizable(false)
                .shadow(false)
                .focused(false)
                .visible_on_all_workspaces(true)
                .center()
                .visible(false)
                .build()?;
            w.show()?;
            #[cfg(target_os = "macos")]
            float_everywhere(&w); // after show(): showing resets the window level

            let h = app.handle().clone();
            std::thread::spawn(move || {
                hooks::serve(|ev| {
                    let _ = h.emit_to("pet", "claude", ev);
                })
            });

            let h = app.handle().clone();
            std::thread::spawn(move || click_through_loop(h));
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running PixelPaw");
}
