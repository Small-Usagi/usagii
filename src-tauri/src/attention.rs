//! Notifications outside the window: the computer's own notifications, the taskbar count and flashing.
//!
//! @primitive Attention
//! @invariants
//! - Only shows what the engine decided; it holds no settings and stores no text.
//! - Notifications are silent: Usagii plays its own sounds.
//! - A click brings the main window to the front and reports the chat to the engine (`notification.clicked`).
//! - Notifications left from an earlier run are removed at start, because nothing would answer a click on them.
//!
//! @consumers `host_bridge.rs` (`attention.state`, `notify.*`, `taskbar.*`), `lib.rs` (setup, window focus)

use serde_json::{json, Value};
use tauri::Manager;

/// Whether the main window is the one the user is working in.
pub fn state(app: &tauri::AppHandle) -> Value {
    json!({ "focused": is_focused(app) })
}

fn is_focused(app: &tauri::AppHandle) -> bool {
    let Some(window) = app.get_window("main") else {
        return false;
    };
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return false;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetAncestor, GetForegroundWindow, GA_ROOTOWNER,
        };
        let Ok(own) = window.hwnd() else {
            return false;
        };
        // SAFETY: both calls only read window relationships and accept any handle, also null.
        let front = unsafe { GetAncestor(GetForegroundWindow(), GA_ROOTOWNER) };
        front as isize == own.0 as isize
    }
    #[cfg(not(windows))]
    {
        window.is_focused().unwrap_or(false)
    }
}

fn text<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

/// `notify.show`: `{ title, body, threadId? }`.
pub fn show(app: &tauri::AppHandle, args: &Value) -> Result<Value, String> {
    let title = text(args, "title").ok_or_else(|| "invalid_args".to_string())?;
    let body = text(args, "body").unwrap_or_default();
    platform::show(app, title, body, text(args, "threadId"))?;
    Ok(json!({}))
}

/// `notify.clear`: takes a chat's notifications away again.
pub fn clear(app: &tauri::AppHandle, args: &Value) -> Result<Value, String> {
    if let Some(thread_id) = text(args, "threadId") {
        platform::clear(app, thread_id);
    }
    Ok(json!({}))
}

/// `taskbar.flash`: `{ on }`. Flashing stops by itself when the window comes to the front.
pub fn flash(app: &tauri::AppHandle, args: &Value) -> Result<Value, String> {
    let on = args.get("on").and_then(Value::as_bool).unwrap_or(false);
    if let Some(window) = app.get_window("main") {
        let kind = on.then_some(tauri::UserAttentionType::Critical);
        window
            .request_user_attention(kind)
            .map_err(|_| "failed".to_string())?;
    }
    Ok(json!({}))
}

/// `taskbar.badge`: `{ count }`; 0 removes it.
pub fn badge(app: &tauri::AppHandle, args: &Value) -> Result<Value, String> {
    let count = args.get("count").and_then(Value::as_u64).unwrap_or(0);
    if let Some(window) = app.get_window("main") {
        #[cfg(windows)]
        {
            let icon =
                (count > 0).then(|| tauri::image::Image::new_owned(badge_rgba(count), SIZE, SIZE));
            window
                .set_overlay_icon(icon)
                .map_err(|_| "failed".to_string())?;
        }
        #[cfg(not(windows))]
        window
            .set_badge_count((count > 0).then_some(count as i64))
            .map_err(|_| "failed".to_string())?;
    }
    Ok(json!({}))
}

/// Brings the main window to the front and tells the engine which chat was clicked.
fn clicked(app: &tauri::AppHandle, thread_id: Option<String>) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || crate::show_main_window(&handle));
    if let Some(thread_id) = thread_id {
        crate::host_bridge::notify_engine(
            app,
            "notification.clicked",
            json!({ "threadId": thread_id }),
        );
    }
}

/// Reports focus changes of the main window, so an opened chat stops counting as unread.
pub fn note_focus(app: &tauri::AppHandle, focused: bool) {
    crate::host_bridge::notify_engine(app, "window.focus", json!({ "focused": focused }));
}

/// Names Usagii as the sender. Call once at start.
pub fn setup(app: &tauri::AppHandle) {
    platform::setup(app);
}

#[cfg(any(windows, test))]
const SIZE: u32 = 32;

/// 3x5 digits, one row per entry, the highest of three bits on the left. Index 10 is `+`.
#[cfg(any(windows, test))]
const GLYPHS: [[u8; 5]; 11] = [
    [7, 5, 5, 5, 7],
    [2, 6, 2, 2, 7],
    [7, 1, 7, 4, 7],
    [7, 1, 7, 1, 7],
    [5, 5, 7, 1, 1],
    [7, 4, 7, 1, 7],
    [7, 4, 7, 5, 7],
    [7, 1, 1, 1, 1],
    [7, 5, 7, 5, 7],
    [7, 5, 7, 1, 7],
    [0, 2, 7, 2, 0],
];

/// The taskbar overlay: a round accent badge with 1-9, or `9+`.
#[cfg(any(windows, test))]
fn badge_rgba(count: u64) -> Vec<u8> {
    const FILL: [u8; 3] = [0xF5, 0xC4, 0x51];
    const INK: [u8; 3] = [0x1B, 0x16, 0x08];
    let mut pixels = vec![0u8; (SIZE * SIZE * 4) as usize];
    let mut put = |x: u32, y: u32, color: [u8; 3], alpha: u8| {
        let at = ((y * SIZE + x) * 4) as usize;
        pixels[at..at + 3].copy_from_slice(&color);
        pixels[at + 3] = alpha;
    };
    let radius = SIZE as f32 / 2.0;
    for y in 0..SIZE {
        for x in 0..SIZE {
            let (dx, dy) = (x as f32 + 0.5 - radius, y as f32 + 0.5 - radius);
            let cover = (radius - (dx * dx + dy * dy).sqrt()).clamp(0.0, 1.0);
            if cover > 0.0 {
                put(x, y, FILL, (cover * 255.0) as u8);
            }
        }
    }
    let (glyphs, scale): (&[usize], u32) = if count > 9 {
        (&[9, 10], 3)
    } else {
        (&[count as usize], 4)
    };
    let width = glyphs.len() as u32 * 3 * scale + (glyphs.len() as u32 - 1) * scale;
    let (left, top) = ((SIZE - width) / 2, (SIZE - 5 * scale) / 2);
    for (index, glyph) in glyphs.iter().enumerate() {
        for (row, bits) in GLYPHS[*glyph].iter().enumerate() {
            for column in 0..3u32 {
                if bits & (4 >> column) == 0 {
                    continue;
                }
                let x0 = left + (index as u32 * 4 + column) * scale;
                let y0 = top + row as u32 * scale;
                for y in y0..y0 + scale {
                    for x in x0..x0 + scale {
                        put(x, y, INK, 255);
                    }
                }
            }
        }
    }
    pixels
}

#[cfg(windows)]
mod platform {
    use super::clicked;
    use tauri::Manager;
    use windows::core::{IInspectable, HSTRING};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::Foundation::TypedEventHandler;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

    const GROUP: &str = "chat";
    /// Windows delivers a click only while the notification object lives, so the newest ones are kept.
    const KEEP: usize = 64;
    static SHOWN: std::sync::Mutex<std::collections::VecDeque<ToastNotification>> =
        std::sync::Mutex::new(std::collections::VecDeque::new());

    fn app_id(app: &tauri::AppHandle) -> HSTRING {
        HSTRING::from(app.config().identifier.as_str())
    }

    /// Windows shows notifications only for a sender it knows. The installer's Start menu entry is one; this
    /// entry gives a copy without it (portable, development) the same name and icon.
    pub fn setup(app: &tauri::AppHandle) {
        let icon = app.path().app_local_data_dir().ok().and_then(|dir| {
            let file = dir.join("notification-icon.png");
            std::fs::create_dir_all(&dir).ok()?;
            std::fs::write(&file, include_bytes!("../icons/128x128.png")).ok()?;
            Some(file.to_string_lossy().into_owned())
        });
        let key = format!(
            "Software\\Classes\\AppUserModelId\\{}",
            app.config().identifier
        );
        if !set_registry_text(&key, "DisplayName", "Usagii") {
            eprintln!("usagii: Windows may not show notifications (sender not registered)");
        }
        if let Some(icon) = icon {
            set_registry_text(&key, "IconUri", &icon);
        }
        if let Ok(history) = ToastNotificationManager::History() {
            let _ = history.ClearWithId(&app_id(app));
        }
    }

    fn set_registry_text(key: &str, name: &str, value: &str) -> bool {
        use windows_sys::Win32::System::Registry::{RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
        let wide = |text: &str| -> Vec<u16> { text.encode_utf16().chain([0]).collect() };
        let (key, name, value) = (wide(key), wide(name), wide(value));
        // SAFETY: all three strings end in NUL and outlive the call; the length counts bytes with the NUL.
        let status = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                REG_SZ,
                value.as_ptr().cast(),
                (value.len() * 2) as u32,
            )
        };
        status == 0
    }

    pub fn show(
        app: &tauri::AppHandle,
        title: &str,
        body: &str,
        thread_id: Option<&str>,
    ) -> Result<(), String> {
        build(app, title, body, thread_id)
            .and_then(|toast| {
                ToastNotificationManager::CreateToastNotifierWithId(&app_id(app))?.Show(&toast)?;
                if let Ok(mut shown) = SHOWN.lock() {
                    shown.push_back(toast);
                    if shown.len() > KEEP {
                        shown.pop_front();
                    }
                }
                Ok(())
            })
            .map_err(|err| {
                eprintln!("usagii: notification not shown: {}", err.code());
                "not_shown".to_string()
            })
    }

    fn toast_tag(thread_id: &str) -> Option<String> {
        const MAX_TAG_LEN: usize = 64;
        if thread_id.is_empty() {
            return None;
        }
        if thread_id.encode_utf16().count() <= MAX_TAG_LEN {
            return Some(thread_id.to_owned());
        }
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in thread_id.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        let mut prefix = String::new();
        let mut units = 0usize;
        for ch in thread_id.chars() {
            let len = ch.len_utf16();
            if units + len > MAX_TAG_LEN - 17 {
                break;
            }
            prefix.push(ch);
            units += len;
        }
        Some(format!("{prefix}-{hash:016x}"))
    }

    fn build(
        app: &tauri::AppHandle,
        title: &str,
        body: &str,
        thread_id: Option<&str>,
    ) -> windows::core::Result<ToastNotification> {
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(super::toast_xml(title, body)))?;
        let toast = ToastNotification::CreateToastNotification(&xml)?;
        if let Some(tag) = thread_id.and_then(toast_tag) {
            // A newer notification about a chat replaces the older one.
            toast.SetTag(&HSTRING::from(tag))?;
            toast.SetGroup(&HSTRING::from(GROUP))?;
        }
        toast.SetExpiresOnReboot(true)?;
        let handle = app.clone();
        let thread_id = thread_id.map(str::to_owned);
        toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
            move |_, _| {
                clicked(&handle, thread_id.clone());
                Ok(())
            },
        ))?;
        Ok(toast)
    }

    pub fn clear(app: &tauri::AppHandle, thread_id: &str) {
        let Some(tag) = toast_tag(thread_id) else {
            return;
        };
        if let Ok(history) = ToastNotificationManager::History() {
            let _ = history.RemoveGroupedTagWithId(
                &HSTRING::from(tag),
                &HSTRING::from(GROUP),
                &app_id(app),
            );
        }
    }
}

#[cfg(not(windows))]
mod platform {
    /// macOS and Linux: shown through the system's notification service. A click only opens Usagii.
    pub fn show(
        _app: &tauri::AppHandle,
        title: &str,
        body: &str,
        _thread_id: Option<&str>,
    ) -> Result<(), String> {
        notify_rust::Notification::new()
            .appname("Usagii")
            .summary(title)
            .body(body)
            .show()
            .map(|_| ())
            .map_err(|_| "not_shown".to_string())
    }

    pub fn clear(_app: &tauri::AppHandle, _thread_id: &str) {}

    pub fn setup(app: &tauri::AppHandle) {
        #[cfg(target_os = "macos")]
        let _ = notify_rust::set_application(&app.config().identifier);
        #[cfg(not(target_os = "macos"))]
        let _ = app;
    }
}

#[cfg(any(windows, test))]
fn toast_xml(title: &str, body: &str) -> String {
    format!(
        "<toast launch=\"chat\"><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual><audio silent=\"true\"/></toast>",
        escape(title),
        escape(body)
    )
}

/// Text for XML: marks escaped, and characters XML does not allow left out.
#[cfg(any(windows, test))]
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\n' | '\t' => out.push(ch),
            ch if ch < ' ' || ch == '\u{FFFE}' || ch == '\u{FFFF}' => {}
            ch => out.push(ch),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_text_cannot_break_the_notification() {
        let xml = toast_xml("a <b> & \"c\"", "x</text><action/>\u{0}\u{1b}[31m");
        assert!(xml.contains("<text>a &lt;b&gt; &amp; &quot;c&quot;</text>"));
        assert!(xml.contains("<text>x&lt;/text&gt;&lt;action/&gt;[31m</text>"));
    }

    #[test]
    fn the_badge_is_round_and_shows_every_count() {
        for count in [1, 9, 10, 250] {
            let pixels = badge_rgba(count);
            assert_eq!(pixels.len(), (SIZE * SIZE * 4) as usize);
            assert_eq!(pixels[3], 0, "corners stay clear");
            assert!(pixels.chunks(4).any(|p| p[0] == 0x1B && p[3] == 255));
        }
        assert_ne!(badge_rgba(1), badge_rgba(2));
        assert_eq!(badge_rgba(10), badge_rgba(250));
    }
}
