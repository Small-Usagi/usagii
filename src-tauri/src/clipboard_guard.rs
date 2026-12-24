//! Privacy-guarded clipboard read for the composer's "Attach error" chip.
//!
//! The WebView calls `clipboard_read_safe` only when the main window gains focus; nothing here
//! polls. An unchanged clipboard is answered from its sequence number without opening it. A
//! clipboard that a password manager or private app marked (or that opted out of history or
//! cloud sync) is reported as skipped before any text is read, and text over
//! [`MAX_CLIPBOARD_BYTES`] is refused. No clipboard content is logged or stored.

use serde::Serialize;

/// Largest text returned to the WebView, in UTF-8 bytes. Mirrors `CLIPBOARD_MAX_BYTES`
/// in `packages/shared/src/polish.ts`.
pub const MAX_CLIPBOARD_BYTES: usize = 64 * 1024;

/// Formats whose mere presence marks the clipboard as private.
pub const PRIVATE_MARKER_FORMATS: [&str; 2] = [
    "ExcludeClipboardContentFromMonitorProcessing",
    "Clipboard Viewer Ignore",
];

/// Formats that mark the clipboard as private when their `DWORD` value is 0.
pub const PRIVATE_WHEN_ZERO_FORMATS: [&str; 2] =
    ["CanIncludeInClipboardHistory", "CanUploadToCloudClipboard"];

/// Reply of `clipboard_read_safe`. Mirrors `ClipboardSafeReadResultSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardSafeReadResult {
    pub changed: bool,
    pub sequence: u32,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub skipped_private: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub too_large: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl ClipboardSafeReadResult {
    fn of(changed: bool, sequence: u32) -> Self {
        Self {
            changed,
            sequence,
            skipped_private: false,
            too_large: false,
            text: None,
        }
    }
}

/// Text read from an open clipboard.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClipboardText {
    /// No text format, or it could not be read.
    Missing,
    TooLarge,
    Text(String),
}

/// An open clipboard. Dropping it closes the clipboard.
pub trait OpenedClipboard {
    fn has_format(&self, name: &str) -> bool;
    /// The first `DWORD` of `name`, or `None` when absent or unreadable.
    fn dword(&self, name: &str) -> Option<u32>;
    fn text(&self, max_bytes: usize) -> ClipboardText;
}

/// The system clipboard, as far as the guard needs it.
pub trait ClipboardBackend {
    type Opened: OpenedClipboard;
    /// Changes with every clipboard write; readable without opening the clipboard.
    fn sequence(&self) -> u32;
    /// `None` while another process holds the clipboard.
    fn open(&self) -> Option<Self::Opened>;
}

/// True when the clipboard's owner asked that its content not be read by other tools. A marker
/// that is present but unreadable counts as private.
pub fn is_private<C: OpenedClipboard>(clipboard: &C) -> bool {
    PRIVATE_MARKER_FORMATS
        .iter()
        .any(|name| clipboard.has_format(name))
        || PRIVATE_WHEN_ZERO_FORMATS
            .iter()
            .any(|name| clipboard.has_format(name) && clipboard.dword(name).unwrap_or(0) == 0)
}

/// The guard itself: sequence short-circuit, private-format gate, then a bounded read. The gate
/// and the read share one open clipboard, so the content cannot change in between.
pub fn read_safe<B: ClipboardBackend>(backend: &B, last_sequence: u32) -> ClipboardSafeReadResult {
    let sequence = backend.sequence();
    if sequence == last_sequence {
        return ClipboardSafeReadResult::of(false, sequence);
    }
    let Some(clipboard) = backend.open() else {
        // Keep the caller's sequence so the next focus tries this clipboard again.
        return ClipboardSafeReadResult::of(false, last_sequence);
    };
    let mut result = ClipboardSafeReadResult::of(true, sequence);
    if is_private(&clipboard) {
        result.skipped_private = true;
        return result;
    }
    match clipboard.text(MAX_CLIPBOARD_BYTES) {
        ClipboardText::Missing => {}
        ClipboardText::TooLarge => result.too_large = true,
        ClipboardText::Text(text) if text.len() > MAX_CLIPBOARD_BYTES => result.too_large = true,
        ClipboardText::Text(text) => result.text = Some(text),
    }
    result
}

#[cfg(windows)]
mod win {
    use super::{ClipboardBackend, ClipboardText, OpenedClipboard};
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, GetClipboardSequenceNumber, IsClipboardFormatAvailable,
        OpenClipboard, RegisterClipboardFormatW,
    };
    use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

    const CF_UNICODETEXT: u32 = 13;

    pub struct SystemClipboard;
    pub struct Opened;

    impl Drop for Opened {
        fn drop(&mut self) {
            // SAFETY: an `Opened` exists only after `OpenClipboard` succeeded on this thread.
            unsafe { CloseClipboard() };
        }
    }

    fn format_id(name: &str) -> u32 {
        let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: `wide` is NUL-terminated and outlives the call.
        unsafe { RegisterClipboardFormatW(wide.as_ptr()) }
    }

    /// Runs `read` with the format's locked memory and its size in bytes.
    fn with_global<T>(format: u32, read: impl FnOnce(*const u8, usize) -> T) -> Option<T> {
        // SAFETY: the clipboard is open on this thread, so the handle stays valid until it is
        // closed; the memory is only read while locked and within `GlobalSize`.
        unsafe {
            let handle = GetClipboardData(format);
            if handle.is_null() {
                return None;
            }
            let ptr = GlobalLock(handle);
            if ptr.is_null() {
                return None;
            }
            let out = read(ptr.cast::<u8>(), GlobalSize(handle));
            GlobalUnlock(handle);
            Some(out)
        }
    }

    impl OpenedClipboard for Opened {
        fn has_format(&self, name: &str) -> bool {
            let id = format_id(name);
            // SAFETY: plain query with a format id.
            id != 0 && unsafe { IsClipboardFormatAvailable(id) } != 0
        }

        fn dword(&self, name: &str) -> Option<u32> {
            with_global(format_id(name), |ptr, size| {
                // SAFETY: at least four readable bytes were checked; the read is unaligned.
                (size >= 4).then(|| unsafe { ptr.cast::<u32>().read_unaligned() })
            })
            .flatten()
        }

        fn text(&self, max_bytes: usize) -> ClipboardText {
            with_global(CF_UNICODETEXT, |ptr, size| {
                // One UTF-8 byte needs at most one UTF-16 unit, so anything longer than
                // `max_bytes` units cannot fit; scan no further than that.
                let units = (size / 2).min(max_bytes + 1);
                // SAFETY: `units * 2 <= size` bytes are readable while locked, and
                // `CF_UNICODETEXT` memory is UTF-16 aligned.
                let wide = unsafe { std::slice::from_raw_parts(ptr.cast::<u16>(), units) };
                let len = wide.iter().position(|unit| *unit == 0).unwrap_or(units);
                if len > max_bytes {
                    return ClipboardText::TooLarge;
                }
                ClipboardText::Text(String::from_utf16_lossy(&wide[..len]))
            })
            .unwrap_or(ClipboardText::Missing)
        }
    }

    impl ClipboardBackend for SystemClipboard {
        type Opened = Opened;

        fn sequence(&self) -> u32 {
            // SAFETY: takes no arguments and does not open the clipboard.
            unsafe { GetClipboardSequenceNumber() }
        }

        fn open(&self) -> Option<Opened> {
            // SAFETY: a null owner ties the open clipboard to the current task.
            (unsafe { OpenClipboard(std::ptr::null_mut()) } != 0).then_some(Opened)
        }
    }
}

/// Reads the clipboard for the main window, honouring private-content markers. A plain (not
/// `async`) command: Win32 clipboard ownership is per thread. Platforms without the marker
/// formats always answer "unchanged".
#[tauri::command]
pub fn clipboard_read_safe(webview: tauri::Webview, last_sequence: u32) -> ClipboardSafeReadResult {
    if webview.label() != "main" {
        return ClipboardSafeReadResult::of(false, last_sequence);
    }
    #[cfg(windows)]
    {
        read_safe(&win::SystemClipboard, last_sequence)
    }
    #[cfg(not(windows))]
    {
        ClipboardSafeReadResult::of(false, last_sequence)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use std::collections::HashMap;
    use std::rc::Rc;

    struct Fake {
        sequence: u32,
        busy: bool,
        formats: HashMap<&'static str, Option<u32>>,
        text: ClipboardText,
        opens: Rc<Cell<u32>>,
        reads: Rc<Cell<u32>>,
    }

    struct FakeOpened {
        formats: HashMap<&'static str, Option<u32>>,
        text: ClipboardText,
        reads: Rc<Cell<u32>>,
    }

    impl OpenedClipboard for FakeOpened {
        fn has_format(&self, name: &str) -> bool {
            self.formats.contains_key(name)
        }
        fn dword(&self, name: &str) -> Option<u32> {
            self.formats.get(name).copied().flatten()
        }
        fn text(&self, _max_bytes: usize) -> ClipboardText {
            self.reads.set(self.reads.get() + 1);
            self.text.clone()
        }
    }

    impl ClipboardBackend for Fake {
        type Opened = FakeOpened;
        fn sequence(&self) -> u32 {
            self.sequence
        }
        fn open(&self) -> Option<FakeOpened> {
            self.opens.set(self.opens.get() + 1);
            (!self.busy).then(|| FakeOpened {
                formats: self.formats.clone(),
                text: self.text.clone(),
                reads: self.reads.clone(),
            })
        }
    }

    fn fake(text: &str) -> Fake {
        Fake {
            sequence: 7,
            busy: false,
            formats: HashMap::new(),
            text: ClipboardText::Text(text.to_string()),
            opens: Rc::default(),
            reads: Rc::default(),
        }
    }

    #[test]
    fn unchanged_sequence_never_opens_the_clipboard() {
        let clip = fake("secret");
        assert_eq!(read_safe(&clip, 7), ClipboardSafeReadResult::of(false, 7));
        assert_eq!(clip.opens.get(), 0);
    }

    #[test]
    fn changed_clipboard_returns_text() {
        let res = read_safe(&fake("TypeError: x"), 6);
        assert!(res.changed);
        assert_eq!(
            (res.sequence, res.text.as_deref()),
            (7, Some("TypeError: x"))
        );
    }

    #[test]
    fn private_markers_skip_before_reading_text() {
        let cases = [
            (PRIVATE_MARKER_FORMATS[0], None),
            (PRIVATE_MARKER_FORMATS[1], None),
            (PRIVATE_WHEN_ZERO_FORMATS[0], Some(0)),
            (PRIVATE_WHEN_ZERO_FORMATS[1], Some(0)),
            // Present but unreadable: treated as private.
            (PRIVATE_WHEN_ZERO_FORMATS[0], None),
        ];
        for (format, value) in cases {
            let mut clip = fake("hunter2");
            clip.formats.insert(format, value);
            let res = read_safe(&clip, 0);
            assert!(res.changed && res.skipped_private, "{format}");
            assert_eq!(res.text, None);
            assert_eq!(clip.reads.get(), 0, "{format} must not read text");
        }
    }

    #[test]
    fn history_opt_in_is_not_private() {
        let mut clip = fake("ok");
        clip.formats.insert(PRIVATE_WHEN_ZERO_FORMATS[0], Some(1));
        clip.formats.insert(PRIVATE_WHEN_ZERO_FORMATS[1], Some(1));
        let res = read_safe(&clip, 0);
        assert!(!res.skipped_private);
        assert_eq!(res.text.as_deref(), Some("ok"));
    }

    #[test]
    fn text_over_64_kb_is_refused() {
        let at_limit = read_safe(&fake(&"a".repeat(MAX_CLIPBOARD_BYTES)), 0);
        assert_eq!(at_limit.text.map(|t| t.len()), Some(MAX_CLIPBOARD_BYTES));
        // 3 UTF-8 bytes per char: under the limit in UTF-16 units, over it in bytes.
        for text in [
            "a".repeat(MAX_CLIPBOARD_BYTES + 1),
            "\u{3042}".repeat(30_000),
        ] {
            let res = read_safe(&fake(&text), 0);
            assert!(res.changed && res.too_large);
            assert_eq!(res.text, None);
        }
    }

    #[test]
    fn busy_clipboard_is_retried_on_next_focus() {
        let mut clip = fake("x");
        clip.busy = true;
        assert_eq!(read_safe(&clip, 3), ClipboardSafeReadResult::of(false, 3));
    }

    #[test]
    fn wire_shape_is_camel_case_and_omits_empty_fields() {
        let mut res = ClipboardSafeReadResult::of(true, 9);
        res.skipped_private = true;
        assert_eq!(
            serde_json::to_string(&res).unwrap(),
            r#"{"changed":true,"sequence":9,"skippedPrivate":true}"#
        );
    }
}
