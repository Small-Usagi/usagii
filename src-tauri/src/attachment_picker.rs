//! Composer attachment picker: a native file dialog opened from Rust, and a one-shot reader for
//! the image files it returned.
//!
//! The WebView never gets general filesystem access (no `tauri-plugin-fs`, no asset protocol).
//! `pick_attachment_file` opens the dialog itself, so the shell knows exactly which path the
//! user chose. A picked png / jpg / jpeg / webp / gif is recorded under its canonical path in
//! [`AttachmentPickState`]. `read_picked_file` returns a file's bytes only when its canonical path
//! is recorded, removes the record on that first attempt (one pick, one read), re-checks the
//! extension, that it is a regular file and the 16 MiB cap from the opened handle, and reads
//! through a bounded reader. Every refusal is a short error code; no path or OS error text
//! goes back to the WebView.

use std::collections::VecDeque;
use std::io::Read;
use std::path::{Path, PathBuf};

use tauri_plugin_dialog::DialogExt;

/// Largest image `read_picked_file` returns; matches the composer's `MAX_LOCAL_IMAGE_BYTES`.
pub const MAX_ATTACHMENT_BYTES: u64 = 16 * 1024 * 1024;

/// Extensions (lowercase, no dot) whose picks are readable: the composer's image types.
pub const READABLE_EXTENSIONS: [&str; 5] = ["png", "jpg", "jpeg", "webp", "gif"];

/// Most picks kept readable at once; the oldest is dropped first. The composer reads right
/// after picking, so this only bounds picks that were never read.
pub const MAX_PENDING_PICKS: usize = 8;

/// Longest dialog title kept, in chars.
const MAX_TITLE_CHARS: usize = 120;

/// The path is not a recorded, unread pick (or it no longer resolves).
pub const ERR_NOT_PICKED: &str = "not_picked";
/// The extension is not one of [`READABLE_EXTENSIONS`].
pub const ERR_UNSUPPORTED_TYPE: &str = "unsupported_type";
/// The path is not a regular file.
pub const ERR_NOT_A_FILE: &str = "not_a_file";
/// The file is larger than [`MAX_ATTACHMENT_BYTES`].
pub const ERR_TOO_LARGE: &str = "too_large";
/// Opening or reading the file failed.
pub const ERR_READ_FAILED: &str = "read_failed";

/// Whether `path` ends in one of [`READABLE_EXTENSIONS`] (case-insensitive).
pub fn has_readable_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            READABLE_EXTENSIONS
                .iter()
                .any(|allowed| ext.eq_ignore_ascii_case(allowed))
        })
}

/// The checks `read_picked_file` runs before reading, in order: recorded pick, extension,
/// regular file, size cap. `canonical` is the resolved path, so a symlink is judged by its
/// target.
pub fn check_read_request(
    recorded: bool,
    canonical: &Path,
    is_file: bool,
    len: u64,
) -> Result<(), &'static str> {
    if !recorded {
        return Err(ERR_NOT_PICKED);
    }
    if !has_readable_extension(canonical) {
        return Err(ERR_UNSUPPORTED_TYPE);
    }
    if !is_file {
        return Err(ERR_NOT_A_FILE);
    }
    if len > MAX_ATTACHMENT_BYTES {
        return Err(ERR_TOO_LARGE);
    }
    Ok(())
}

/// Reads at most `cap` bytes; `too_large` when the source holds more (a file that grew after
/// its size was checked).
pub fn read_bounded(source: impl Read, cap: u64) -> Result<Vec<u8>, &'static str> {
    let mut bytes = Vec::new();
    source
        .take(cap.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|_| ERR_READ_FAILED)?;
    if bytes.len() as u64 > cap {
        return Err(ERR_TOO_LARGE);
    }
    Ok(bytes)
}

/// Removes control characters from the dialog title and caps its length.
pub fn sanitize_title(title: &str) -> String {
    title
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_TITLE_CHARS)
        .collect()
}

/// Canonical paths of readable picks that have not been read yet, oldest first.
#[derive(Debug, Default)]
pub struct PickedFiles {
    entries: VecDeque<PathBuf>,
}

impl PickedFiles {
    /// Records a canonical pick. Paths without a readable extension are never recorded.
    pub fn record(&mut self, canonical: PathBuf) {
        if !has_readable_extension(&canonical) {
            return;
        }
        self.entries.retain(|entry| entry != &canonical);
        while self.entries.len() >= MAX_PENDING_PICKS {
            self.entries.pop_front();
        }
        self.entries.push_back(canonical);
    }

    /// Removes the pick and reports whether it was recorded: every pick allows one read attempt.
    pub fn take(&mut self, canonical: &Path) -> bool {
        match self.entries.iter().position(|entry| entry == canonical) {
            Some(index) => {
                self.entries.remove(index);
                true
            }
            None => false,
        }
    }

    /// Number of recorded, unread picks.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Whether no pick is recorded.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// Managed state: the attachment picks `read_picked_file` may read.
#[derive(Debug, Default)]
pub struct AttachmentPickState {
    picks: std::sync::Mutex<PickedFiles>,
}

impl AttachmentPickState {
    fn record(&self, canonical: PathBuf) {
        self.picks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .record(canonical);
    }

    fn take(&self, canonical: &Path) -> bool {
        self.picks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take(canonical)
    }
}

/// Opens, checks and reads one already-taken pick. Blocking: run it off the async workers.
fn read_checked(canonical: &Path) -> Result<Vec<u8>, &'static str> {
    let file = std::fs::File::open(canonical).map_err(|_| ERR_READ_FAILED)?;
    let meta = file.metadata().map_err(|_| ERR_READ_FAILED)?;
    check_read_request(true, canonical, meta.is_file(), meta.len())?;
    read_bounded(file, MAX_ATTACHMENT_BYTES)
}

fn require_main(webview: &tauri::Webview) -> Result<(), String> {
    if webview.label() == "main" {
        Ok(())
    } else {
        Err("unauthorized_window".to_string())
    }
}

/// Opens the native single-file dialog for a composer attachment (any file, no filter) and
/// returns the chosen path, or `None` when cancelled. A picked image is recorded so
/// `read_picked_file` can read it once. Main webview only.
#[tauri::command]
pub async fn pick_attachment_file(
    webview: tauri::Webview,
    state: tauri::State<'_, AttachmentPickState>,
    title: String,
) -> Result<Option<String>, String> {
    require_main(&webview)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    #[allow(unused_mut)]
    let mut builder = webview.dialog().file().set_title(sanitize_title(&title));
    #[cfg(any(windows, target_os = "macos"))]
    {
        builder = builder.set_parent(&webview.window());
    }
    // Non-blocking: the plugin shows the dialog from the main thread and calls back from its
    // own thread, so neither the event loop nor an async worker waits on the user.
    builder.pick_file(move |picked| {
        let _ = tx.send(picked);
    });
    let Ok(Some(picked)) = rx.await else {
        return Ok(None);
    };
    let Ok(path) = picked.into_path() else {
        return Ok(None);
    };
    if let Ok(canonical) = std::fs::canonicalize(&path) {
        state.record(canonical);
    }
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Returns the raw bytes of an image `pick_attachment_file` returned, once. Main webview only.
#[tauri::command]
pub async fn read_picked_file(
    webview: tauri::Webview,
    state: tauri::State<'_, AttachmentPickState>,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    require_main(&webview)?;
    let canonical =
        std::fs::canonicalize(PathBuf::from(path)).map_err(|_| ERR_NOT_PICKED.to_string())?;
    if !state.take(&canonical) {
        return Err(ERR_NOT_PICKED.to_string());
    }
    let bytes = tokio::task::spawn_blocking(move || read_checked(&canonical))
        .await
        .map_err(|_| ERR_READ_FAILED.to_string())?
        .map_err(str::to_string)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readable_extensions_are_case_insensitive() {
        for name in ["a.png", "b.JPG", "c.jpeg", "d.WebP", "e.gif", r"C:\x\y.PnG"] {
            assert!(has_readable_extension(Path::new(name)), "{name}");
        }
        for name in [
            "a.txt",
            "b.svg",
            "c",
            "d.png.exe",
            ".png",
            "e.jpg ",
            "f.bmp",
        ] {
            assert!(!has_readable_extension(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn read_request_checks_run_in_order() {
        let png = Path::new("C:/pics/a.png");
        let txt = Path::new("C:/pics/a.txt");
        assert_eq!(check_read_request(false, png, true, 1), Err(ERR_NOT_PICKED));
        assert_eq!(
            check_read_request(true, txt, true, 1),
            Err(ERR_UNSUPPORTED_TYPE)
        );
        assert_eq!(check_read_request(true, png, false, 1), Err(ERR_NOT_A_FILE));
        assert_eq!(
            check_read_request(true, png, true, MAX_ATTACHMENT_BYTES + 1),
            Err(ERR_TOO_LARGE)
        );
        assert_eq!(
            check_read_request(true, png, true, MAX_ATTACHMENT_BYTES),
            Ok(())
        );
        assert_eq!(check_read_request(true, png, true, 0), Ok(()));
    }

    #[test]
    fn bounded_read_refuses_more_than_the_cap() {
        assert_eq!(read_bounded(&[1u8, 2, 3][..], 3), Ok(vec![1, 2, 3]));
        assert_eq!(read_bounded(&[1u8, 2, 3, 4][..], 3), Err(ERR_TOO_LARGE));
        assert_eq!(read_bounded(&[0u8; 0][..], 3), Ok(Vec::new()));
    }

    #[test]
    fn a_pick_is_readable_once() {
        let mut picks = PickedFiles::default();
        let path = PathBuf::from("C:/pics/a.png");
        picks.record(path.clone());
        assert!(picks.take(&path));
        assert!(!picks.take(&path));
        assert!(picks.is_empty());
    }

    #[test]
    fn unrecorded_and_non_image_paths_are_refused() {
        let mut picks = PickedFiles::default();
        picks.record(PathBuf::from("C:/docs/secret.txt"));
        assert!(picks.is_empty());
        assert!(!picks.take(Path::new("C:/docs/secret.txt")));
        picks.record(PathBuf::from("C:/pics/a.png"));
        assert!(!picks.take(Path::new("C:/pics/b.png")));
        assert_eq!(picks.len(), 1);
    }

    #[test]
    fn pending_picks_are_bounded_oldest_first() {
        let mut picks = PickedFiles::default();
        for i in 0..(MAX_PENDING_PICKS + 2) {
            picks.record(PathBuf::from(format!("C:/pics/{i}.png")));
        }
        assert_eq!(picks.len(), MAX_PENDING_PICKS);
        assert!(!picks.take(Path::new("C:/pics/0.png")));
        assert!(!picks.take(Path::new("C:/pics/1.png")));
        assert!(picks.take(Path::new(&format!("C:/pics/{}.png", MAX_PENDING_PICKS + 1))));
    }

    #[test]
    fn repicking_a_path_keeps_one_entry() {
        let mut picks = PickedFiles::default();
        let path = PathBuf::from("C:/pics/a.png");
        picks.record(path.clone());
        picks.record(path.clone());
        assert_eq!(picks.len(), 1);
    }

    #[test]
    fn titles_drop_control_chars_and_are_capped() {
        assert_eq!(sanitize_title("Attach\u{0}\nfile"), "Attachfile");
        assert_eq!(sanitize_title(&"x".repeat(500)).chars().count(), 120);
    }
}
