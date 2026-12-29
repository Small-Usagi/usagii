//! Keeps a browser view's wrapper window where its visibility says it belongs.
//!
//! @primitive PreviewStack
//! @invariants
//! - `ICoreWebView2Controller::SetIsVisible(false)` hides the page but leaves its `WRY_WEBVIEW` wrapper in place, where
//!   it takes every click and scroll meant for the menu or modal drawn there. So a hidden view's wrapper goes behind
//!   the shell's own view, and a shown one goes back in front.
//! - The wrapper is reordered, never hidden: only wry's `hide` hides it, so restoring a view after a menu cannot
//!   bring back a tab that was hidden in the meantime.
//! - Only child windows are reordered; a view attached straight to the main window is left alone.
//!
//! @consumers `webview2_bridge.rs`, `preview_tabs.rs`, `commands/tabs.rs`, `commands/preview.rs`

#[cfg(windows)]
pub(crate) use wrapper::{set_shown, show};

#[cfg(not(windows))]
pub(crate) fn show(webview: &tauri::Webview) -> tauri::Result<()> {
    webview.show()
}

#[cfg(windows)]
mod wrapper {
    use std::ffi::c_void;

    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;
    use windows_sys::Win32::Graphics::Gdi::InvalidateRect;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowPos, GWL_STYLE, HWND_BOTTOM, HWND_TOP, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, WS_CHILD,
    };

    /// Moves `hwnd` in front of its siblings, or behind all of them. Leaves top-level windows alone.
    ///
    /// # Safety
    /// `hwnd` must be a window of the calling thread.
    unsafe fn place(hwnd: *mut c_void, in_front: bool) {
        if hwnd.is_null() || GetWindowLongPtrW(hwnd, GWL_STYLE) as u32 & WS_CHILD == 0 {
            return;
        }
        let after = if in_front { HWND_TOP } else { HWND_BOTTOM };
        let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
        SetWindowPos(hwnd, after, 0, 0, 0, 0, flags);
    }

    unsafe fn wrapper_of(controller: &ICoreWebView2Controller) -> *mut c_void {
        let mut hwnd = std::mem::zeroed();
        match controller.ParentWindow(&mut hwnd) {
            Ok(()) => hwnd.0,
            Err(_) => std::ptr::null_mut(),
        }
    }

    /// Shows or hides the page and moves its wrapper to match.
    ///
    /// # Safety
    /// Must run on the WebView2 UI STA thread inside `with_webview`.
    pub(crate) unsafe fn set_shown(
        controller: &ICoreWebView2Controller,
        shown: bool,
    ) -> Result<(), String> {
        controller
            .SetIsVisible(shown)
            .map_err(|_| "set_visible_failed".to_string())?;
        place(wrapper_of(controller), shown);
        if shown {
            let _ = controller.NotifyParentWindowPositionChanged();
        }
        Ok(())
    }

    /// wry's `show`, which does not know about the wrapper's place, followed by moving it back in front.
    pub(crate) fn show(webview: &tauri::Webview) -> tauri::Result<()> {
        webview.show()?;
        let _ = webview.with_webview(|platform| {
            // SAFETY: UI STA thread inside `with_webview`.
            unsafe {
                let controller = platform.controller();
                let _ = controller.NotifyParentWindowPositionChanged();
                let wrapper = wrapper_of(&controller);
                place(wrapper, true);
                if !wrapper.is_null() {
                    InvalidateRect(wrapper, std::ptr::null(), 0);
                }
            }
        });
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use windows_sys::Win32::Foundation::POINT;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            ChildWindowFromPoint, CreateWindowExW, DestroyWindow, WS_POPUP, WS_VISIBLE,
        };

        #[test]
        fn a_hidden_view_lets_clicks_through_to_the_shell() {
            let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
            let create = |parent: *mut c_void, style: u32| unsafe {
                let null = std::ptr::null_mut();
                let name = class.as_ptr();
                let made =
                    CreateWindowExW(0, name, name, style, 0, 0, 90, 90, parent, null, null, null);
                assert!(!made.is_null());
                made
            };
            let main = create(std::ptr::null_mut(), WS_POPUP);
            let page = create(main, WS_CHILD | WS_VISIBLE);
            let shell = create(main, WS_CHILD | WS_VISIBLE);
            let clicked = || unsafe { ChildWindowFromPoint(main, POINT { x: 40, y: 40 }) };
            unsafe {
                place(page, true);
                assert_eq!(clicked(), page);
                place(page, false);
                assert_eq!(clicked(), shell);
                place(page, true);
                assert_eq!(clicked(), page);
                DestroyWindow(main);
            }
        }
    }
}
