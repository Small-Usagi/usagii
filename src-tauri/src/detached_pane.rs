//! Separate OS windows for panes that were moved out of the main window.
//!
//! The main page opens each one with `window.open('about:blank#usagii-detached-pane-N')` and keeps running the
//! views itself: only their DOM lives in the new window. Rust supplies the native window and its close handshake.
//!
//! Invariants:
//! - Only the exact address the main page uses becomes a detached window; the page picks the number, so it knows
//!   the label without asking. Every other new-window request is refused, as it is for a window without a handler.
//! - Closing a detached window never destroys it directly: `main` hears `pane:window-close-requested`, takes the
//!   tabs back, then calls `pane_detach_close`.
//! - A detached window never outlives the main window or the page that draws it.

use tauri::webview::{Color, NewWindowFeatures, NewWindowResponse};
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, PhysicalPosition, Url, WebviewUrl,
    WebviewWindowBuilder, Wry,
};

pub const DETACHED_WINDOW_PREFIX: &str = "detached-pane-";
/// Fragment of the `about:blank` address the main page opens; the window number follows.
const DETACHED_FRAGMENT_PREFIX: &str = "usagii-detached-pane-";
pub const CLOSE_REQUESTED_EVENT: &str = "pane:window-close-requested";
/// A file drag over a detached window, for the main page that draws it.
pub const FILE_DRAG_EVENT: &str = "pane:file-drag";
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
        return NewWindowResponse::Deny;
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
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        })
        .build();
    match built {
        Ok(window) => NewWindowResponse::Create { window },
        Err(err) => {
            eprintln!("usagii: could not open a separate pane window: {err}");
            NewWindowResponse::Deny
        }
    }
}

/// Passes a file drag over a detached window on to the main page, whose views are the ones drawn there.
pub fn forward_file_drag(webview: &tauri::Webview, event: &DragDropEvent) {
    if let Some(payload) = file_drag_payload(webview.label(), event) {
        let _ = webview.emit_to(MAIN_WINDOW_LABEL, FILE_DRAG_EVENT, payload);
    }
}

fn file_drag_payload(label: &str, event: &DragDropEvent) -> Option<serde_json::Value> {
    let at =
        |position: &PhysicalPosition<f64>| serde_json::json!({ "x": position.x, "y": position.y });
    match event {
        DragDropEvent::Enter { position, .. } | DragDropEvent::Over { position } => {
            Some(serde_json::json!({ "window": label, "kind": "over", "position": at(position) }))
        }
        DragDropEvent::Drop { paths, position } => Some(serde_json::json!({
            "window": label, "kind": "drop", "position": at(position), "paths": paths,
        })),
        DragDropEvent::Leave => Some(serde_json::json!({ "window": label, "kind": "leave" })),
        _ => None,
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
    fn a_file_drag_says_which_window_it_is_over() {
        let position = PhysicalPosition::new(12.0, 34.0);
        let over = file_drag_payload("detached-pane-2", &DragDropEvent::Over { position });
        assert_eq!(
            over,
            Some(serde_json::json!({
                "window": "detached-pane-2", "kind": "over", "position": { "x": 12.0, "y": 34.0 },
            }))
        );
        let paths = vec![std::path::PathBuf::from("C:/a.txt")];
        let drop = file_drag_payload("detached-pane-2", &DragDropEvent::Drop { paths, position });
        assert_eq!(drop.expect("payload")["paths"][0], "C:/a.txt");
    }

    #[test]
    fn only_main_may_close_windows() {
        assert!(check_main_caller("main").is_ok());
        assert!(check_main_caller("detached-pane-1").is_err());
        assert!(!is_detached_window_label("main"));
        assert!(is_detached_window_label("detached-pane-1"));
    }
}
