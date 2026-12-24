//! Names of the text fonts installed on this computer, for Settings → Appearance.

/// Sorted family names without symbol fonts and vertical (`@`) variants. Empty when Windows gives no list.
#[cfg(windows)]
pub fn installed_families() -> Vec<String> {
    use std::collections::BTreeSet;
    use windows_sys::Win32::Foundation::LPARAM;
    use windows_sys::Win32::Graphics::Gdi::{
        EnumFontFamiliesExW, GetDC, ReleaseDC, DEFAULT_CHARSET, LOGFONTW, SYMBOL_CHARSET,
        TEXTMETRICW,
    };

    unsafe extern "system" fn collect(
        font: *const LOGFONTW,
        _metrics: *const TEXTMETRICW,
        _kind: u32,
        out: LPARAM,
    ) -> i32 {
        // SAFETY: Windows passes a valid LOGFONTW, and `out` is the set of the call below.
        let (font, names) = unsafe { (&*font, &mut *(out as *mut BTreeSet<String>)) };
        let len = font
            .lfFaceName
            .iter()
            .position(|unit| *unit == 0)
            .unwrap_or(font.lfFaceName.len());
        let name = String::from_utf16_lossy(&font.lfFaceName[..len]);
        if font.lfCharSet != SYMBOL_CHARSET && !name.is_empty() && !name.starts_with('@') {
            names.insert(name);
        }
        1
    }

    let mut names = BTreeSet::<String>::new();
    // SAFETY: an all-zero LOGFONTW is valid; the device context is released before returning, and `names`
    // outlives the synchronous enumeration.
    unsafe {
        let screen = GetDC(std::ptr::null_mut());
        if screen.is_null() {
            return Vec::new();
        }
        let mut filter: LOGFONTW = std::mem::zeroed();
        filter.lfCharSet = DEFAULT_CHARSET;
        EnumFontFamiliesExW(
            screen,
            &filter,
            Some(collect),
            &mut names as *mut BTreeSet<String> as LPARAM,
            0,
        );
        ReleaseDC(std::ptr::null_mut(), screen);
    }
    names.into_iter().collect()
}

#[cfg(not(windows))]
pub fn installed_families() -> Vec<String> {
    Vec::new()
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn lists_text_fonts_once_each() {
        let fonts = super::installed_families();
        assert!(fonts.iter().any(|name| name == "Segoe UI" || name == "Arial"));
        assert!(!fonts.iter().any(|name| name.starts_with('@') || name == "Webdings"));
        let mut unique = fonts.clone();
        unique.dedup();
        assert_eq!(unique.len(), fonts.len());
    }
}
