//! Separate OS windows for panes that were moved out of the main window.
//!
//! The main page opens each one with `window.open('about:blank#usagii-detached-pane-N')` and keeps running the
//! views itself: only their DOM lives in the new window. Rust supplies the native window and its close handshake.
//!
//! Invariants:
//! - Only the exact address the main page uses becomes a detached window; the page picks the number, so it knows
//!   the label without asking. Any other new-window request keeps WebView2's own behaviour.
//! - Closing a detached window never destroys it directly: `main` hears `pane:window-close-requested`, takes the
//!   tabs back, then calls `pane_detach_close`.
//! - A detached window never outlives the main window or the page that draws it.

use tauri::webview::{Color, NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindowBuilder, Wry};

pub const DETACHED_WINDOW_PREFIX: &str = "detached-pane-";
/// Fragment of the `about:blank` address the main page opens; the window number follows.
const DETACHED_FRAGMENT_PREFIX: &str = "usagii-detached-pane-";
pub const CLOSE_REQUESTED_EVENT: &str = "pane:window-close-requested";
pub const MAIN_WINDOW_LABEL: &str = "main";

pub fn is_detached_window_label(label: &str) -> bool {
    label.starts_with(DETACHED_WINDOW_PREFIX)
}

/// The window label asked for by a new-window address, or `None` when it is not one of ours.
pub fn label_from_url(url: &Url) -> Option<String> {
    if url.scheme() != "about" || url.path() != "blank" || url.query().is_some() {
        return None;
    }
    let number = url.fragment()?.strip_prefix(DETACHED_FRAGMENT_PREFIX)?;
    let valid = (1..=9).contains(&number.len()) && number.bytes().all(|b| b.is_ascii_digit());
    valid.then(|| format!("{DETACHED_WINDOW_PREFIX}{number}"))
}

/// Answers the main page's `window.open`.
pub fn handle_new_window(
    app: &AppHandle,
    url: &Url,
    features: NewWindowFeatures,
) -> NewWindowResponse<Wry> {
    let Some(label) = label_from_url(url) else {
        return NewWindowResponse::Allow;
    };
    // Hidden until the main page has styled it, so it never flashes an empty page.
    let built = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url.clone()))
        .window_features(features)
        .title("Usagii")
        .inner_size(760.0, 600.0)
        .min_inner_size(420.0, 320.0)
        .decorations(false)
        .resizable(true)
        .visible(false)
        .background_color(Color(0x11, 0x10, 0x0e, 0xff))
        .build();
    match built {
        Ok(window) => NewWindowResponse::Create { window },
        Err(err) => {
            eprintln!("usagii: could not open a separate pane window: {err}");
            NewWindowResponse::Deny
        }
    }
}

/// Asks the main page to take one window's tabs back; it closes the window afterwards.
pub fn request_close(app: &AppHandle, label: &str) {
    if app
        .emit_to(MAIN_WINDOW_LABEL, CLOSE_REQUESTED_EVENT, label)
        .is_err()
    {
        destroy(app, label);
    }
}

pub fn request_close_all(app: &AppHandle) {
    for label in detached_labels(app) {
        request_close(app, &label);
    }
}

/// Removes every detached window without asking, for when the page that draws them is going away.
pub fn destroy_all(app: &AppHandle) {
    for label in detached_labels(app) {
        destroy(app, &label);
    }
}

fn detached_labels(app: &AppHandle) -> Vec<String> {
    app.webview_windows()
        .into_keys()
        .filter(|label| is_detached_window_label(label))
        .collect()
}

fn destroy(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.destroy();
    }
}

/// Checked against the label Tauri reports for the caller, never a label the caller passes in.
pub fn check_main_caller(caller_label: &str) -> Result<(), String> {
    if caller_label == MAIN_WINDOW_LABEL {
        Ok(())
    } else {
        Err(format!(
            "webview '{caller_label}' may not call this pane command"
        ))
    }
}

/// Closes one detached window, or all of them when no label is given (a freshly loaded page has none to draw).
#[tauri::command]
pub fn pane_detach_close(
    app: AppHandle,
    webview: tauri::Webview,
    window_label: Option<String>,
) -> Result<(), String> {
    check_main_caller(webview.label())?;
    match window_label {
        None => destroy_all(&app),
        Some(label) if is_detached_window_label(&label) => destroy(&app, &label),
        Some(_) => return Err("only a detached pane window can be closed here".to_string()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn label(url: &str) -> Option<String> {
        label_from_url(&Url::parse(url).expect("url"))
    }

    #[test]
    fn accepts_only_the_address_the_main_page_uses() {
        assert_eq!(
            label("about:blank#usagii-detached-pane-7").as_deref(),
            Some("detached-pane-7")
        );
        for other in [
            "about:blank",
            "about:blank#usagii-detached-pane-",
            "about:blank#usagii-detached-pane-7x",
            "about:blank#usagii-detached-pane-1234567890",
            "about:blank?x#usagii-detached-pane-7",
            "about:srcdoc#usagii-detached-pane-7",
            "https://example.com/blank#usagii-detached-pane-7",
        ] {
            assert_eq!(label(other), None, "{other}");
        }
    }

    #[test]
    fn only_main_may_close_windows() {
        assert!(check_main_caller("main").is_ok());
        assert!(check_main_caller("detached-pane-1").is_err());
        assert!(!is_detached_window_label("main"));
        assert!(is_detached_window_label("detached-pane-1"));
    }
}
