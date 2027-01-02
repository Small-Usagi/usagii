//! Native translucent window backdrop (Windows 11 Mica Alt, macOS vibrancy).
//!
//! @primitive WindowBackdrop
//! @invariants
//! - Uses Tauri's built-in `set_effects` API (`window-vibrancy` under the hood); no extra crate deps.
//! - Windows uses `Effect::Tabbed` (Mica Alt on Windows 11 22H2+).
//! - macOS uses `Effect::UnderWindowBackground` vibrancy.
//! - Turning it off clears effects with `set_effects(None)`.
//! - Unsupported OS versions (such as Windows 10) fail softly and fall back to an opaque window.
//!
//! @consumers `setup.rs`, `commands/window.rs`

use tauri::WebviewWindow;

/// Applies or clears the platform-native translucent backdrop on the given window.
pub fn apply(window: &WebviewWindow, enabled: bool) {
    #[cfg(target_os = "windows")]
    {
        use tauri::window::{Effect, EffectState, EffectsBuilder};
        let result = if enabled {
            let effects = EffectsBuilder::new()
                .effect(Effect::Tabbed)
                .state(EffectState::FollowsWindowActiveState)
                .build();
            window.set_effects(Some(effects))
        } else {
            window.set_effects(None)
        };
        if let Err(err) = result {
            eprintln!("usagii: window backdrop not applied: {err}");
        }
    }

    #[cfg(target_os = "macos")]
    {
        use tauri::window::{Effect, EffectState, EffectsBuilder};
        let result = if enabled {
            let effects = EffectsBuilder::new()
                .effect(Effect::UnderWindowBackground)
                .state(EffectState::FollowsWindowActiveState)
                .build();
            window.set_effects(Some(effects))
        } else {
            window.set_effects(None)
        };
        if let Err(err) = result {
            eprintln!("usagii: window backdrop not applied: {err}");
        }
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (window, enabled);
    }
}
