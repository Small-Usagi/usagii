//! Composer attachment picker: a native file dialog opened from Rust, and a one-shot reader for
//! the image files it returned.
//!
//! The WebView never gets general filesystem access (no `tauri-plugin-fs`, no asset protocol).
//! Files dropped on the main window count as picks too ([`AttachmentPickState::record_drop`]): the
//! paths come from Windows, never from the page.
//! `pick_attachment_file` opens the dialog itself, so the shell knows exactly which path the
//! user chose. A picked png / jpg / jpeg / webp / gif is opened right away, and the open handle
//! is recorded under its canonical path in [`AttachmentPickState`]. `read_picked_file` returns
//! bytes only when the requested path's canonical form is recorded, removes the record on that
//! first attempt (one pick, one read), re-checks the extension, then checks that the recorded
//! handle is a regular file under the 16 MiB cap and reads from that handle through a bounded
//! reader. The pathname is never reopened after the pick, so renaming, replacing or relinking
//! the picked path afterwards cannot redirect the read to another file. Every refusal is a
//! short error code; no path or OS error text goes back to the WebView.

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
pub const MAX_PENDING_PICKS: usize = 32;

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

/// Readable picks that have not been read yet, oldest first: each canonical path with the
/// handle opened when it was picked (`H` is `std::fs::File` in the app; tests may use `()`).
/// At most [`MAX_PENDING_PICKS`] entries, so at most that many handles stay open.
#[derive(Debug)]
pub struct PickedFiles<H = std::fs::File> {
    entries: VecDeque<(PathBuf, H)>,
}

impl<H> Default for PickedFiles<H> {
    fn default() -> Self {
        Self {
            entries: VecDeque::new(),
        }
    }
}

impl<H> PickedFiles<H> {
    /// Records a canonical pick with its open handle. Paths without a readable extension are
    /// never recorded (the handle is dropped). Re-picking a path replaces its old handle.
    pub fn record(&mut self, canonical: PathBuf, handle: H) {
        if !has_readable_extension(&canonical) {
            return;
        }
        self.entries.retain(|(entry, _)| entry != &canonical);
        while self.entries.len() >= MAX_PENDING_PICKS {
            self.entries.pop_front();
        }
        self.entries.push_back((canonical, handle));
    }

    /// Removes the pick and returns its handle when it was recorded: every pick allows one
    /// read attempt.
    pub fn take(&mut self, canonical: &Path) -> Option<H> {
        let index = self
            .entries
            .iter()
            .position(|(entry, _)| entry == canonical)?;
        self.entries.remove(index).map(|(_, handle)| handle)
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
    /// Records the images among files the user dropped on the window, like picks.
    pub fn record_drop(&self, paths: &[PathBuf]) {
        for path in paths.iter().take(MAX_PENDING_PICKS) {
            if let Some((canonical, file)) = open_pick(path) {
                self.record(canonical, file);
            }
        }
    }

    fn record(&self, canonical: PathBuf, handle: std::fs::File) {
        self.picks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .record(canonical, handle);
    }

    fn take(&self, canonical: &Path) -> Option<std::fs::File> {
        self.picks
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take(canonical)
    }
}

/// Opens a picked path once, at pick time, and returns its canonical path with the handle.
/// `None` when the path does not resolve, is not a readable image type, or cannot be opened.
fn open_pick(path: &Path) -> Option<(PathBuf, std::fs::File)> {
    let canonical = std::fs::canonicalize(path).ok()?;
    if !has_readable_extension(&canonical) {
        return None;
    }
    let file = std::fs::File::open(&canonical).ok()?;
    Some((canonical, file))
}

/// Checks and reads one already-taken pick from the handle opened at pick time; the pathname
/// is never reopened. Blocking: run it off the async workers.
fn read_checked(canonical: &Path, file: std::fs::File) -> Result<Vec<u8>, &'static str> {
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
    // Bind the pick to the file the user chose: open it now and keep the handle, so a later
    // swap of the pathname cannot change what `read_picked_file` returns.
    if let Some((canonical, file)) = open_pick(&path) {
        state.record(canonical, file);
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
    let Some(file) = state.take(&canonical) else {
        return Err(ERR_NOT_PICKED.to_string());
    };
    let bytes = tokio::task::spawn_blocking(move || read_checked(&canonical, file))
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
        let mut picks = PickedFiles::<()>::default();
        let path = PathBuf::from("C:/pics/a.png");
        picks.record(path.clone(), ());
        assert!(picks.take(&path).is_some());
        assert!(picks.take(&path).is_none());
        assert!(picks.is_empty());
    }

    #[test]
    fn unrecorded_and_non_image_paths_are_refused() {
        let mut picks = PickedFiles::<()>::default();
        picks.record(PathBuf::from("C:/docs/secret.txt"), ());
        assert!(picks.is_empty());
        assert!(picks.take(Path::new("C:/docs/secret.txt")).is_none());
        picks.record(PathBuf::from("C:/pics/a.png"), ());
        assert!(picks.take(Path::new("C:/pics/b.png")).is_none());
        assert_eq!(picks.len(), 1);
    }

    #[test]
    fn pending_picks_are_bounded_oldest_first() {
        let mut picks = PickedFiles::<usize>::default();
        for i in 0..(MAX_PENDING_PICKS + 2) {
            picks.record(PathBuf::from(format!("C:/pics/{i}.png")), i);
        }
        assert_eq!(picks.len(), MAX_PENDING_PICKS);
        assert!(picks.take(Path::new("C:/pics/0.png")).is_none());
        assert!(picks.take(Path::new("C:/pics/1.png")).is_none());
        let last = MAX_PENDING_PICKS + 1;
        assert_eq!(
            picks.take(Path::new(&format!("C:/pics/{last}.png"))),
            Some(last)
        );
    }

    #[test]
    fn repicking_a_path_keeps_one_entry_with_the_newest_handle() {
        let mut picks = PickedFiles::<u8>::default();
        let path = PathBuf::from("C:/pics/a.png");
        picks.record(path.clone(), 1);
        picks.record(path.clone(), 2);
        assert_eq!(picks.len(), 1);
        assert_eq!(picks.take(&path), Some(2));
    }

    /// A fresh, empty directory under the system temp dir for one test.
    fn unique_temp_dir(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "uraura-attach-{tag}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn dropped_images_are_readable_once_and_other_files_never() {
        let dir = std::env::temp_dir().join(format!("usagii-drop-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create dir");
        let image = dir.join("dropped.png");
        let text = dir.join("dropped.txt");
        std::fs::write(&image, b"dropped-bytes").expect("write image");
        std::fs::write(&text, b"text").expect("write text");
        let state = AttachmentPickState::default();
        state.record_drop(&[image.clone(), text.clone(), dir.clone()]);
        let canonical = std::fs::canonicalize(&image).expect("canonical");
        let file = state.take(&canonical).expect("image recorded");
        assert_eq!(
            read_checked(&canonical, file).expect("read"),
            b"dropped-bytes"
        );
        assert!(state.take(&canonical).is_none());
        let other = std::fs::canonicalize(&text).expect("canonical text");
        assert!(state.take(&other).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn replacing_the_picked_path_after_the_pick_does_not_change_the_bytes() {
        let dir = unique_temp_dir("swap");
        let picked = dir.join("picked.png");
        let other = dir.join("other.png");
        std::fs::write(&picked, b"picked-bytes").expect("write picked");
        std::fs::write(&other, b"OTHER FILE CONTENT").expect("write other");

        let mut picks = PickedFiles::default();
        let (canonical, file) = open_pick(&picked).expect("open pick");
        picks.record(canonical.clone(), file);

        // Swap the picked name for a different file after the pick was recorded.
        std::fs::remove_file(&picked).expect("remove picked name");
        std::fs::copy(&other, &picked).expect("put another file at the picked name");
        assert_eq!(
            std::fs::read(&picked).expect("read swapped"),
            b"OTHER FILE CONTENT"
        );

        let handle = picks.take(&canonical).expect("pick recorded");
        let bytes = read_checked(&canonical, handle).expect("read from pick-time handle");
        assert_eq!(bytes, b"picked-bytes");
        assert!(picks.take(&canonical).is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn open_pick_skips_non_image_and_missing_paths() {
        let dir = unique_temp_dir("skip");
        let text = dir.join("notes.txt");
        std::fs::write(&text, b"text").expect("write text");
        assert!(open_pick(&text).is_none());
        assert!(open_pick(&dir.join("missing.png")).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn titles_drop_control_chars_and_are_capped() {
        assert_eq!(sanitize_title("Attach\u{0}\nfile"), "Attachfile");
        assert_eq!(sanitize_title(&"x".repeat(500)).chars().count(), 120);
    }
}
