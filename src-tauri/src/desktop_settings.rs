//! Settings the desktop host itself obeys: close to tray, open at startup, and window backdrop.
//!
//! @primitive DesktopSettings
//! @invariants
//! - `closeToTray` and `translucentWindow` live in `<app_data_dir>/desktop-settings.json`, not in the engine:
//!   the host must know them while the engine is still starting or already gone. A missing or broken file
//!   defaults `closeToTray` to off and `translucentWindow` to on.
//! - `openAtStartup` is never stored. The Windows startup entry is the only truth, so turning it off in
//!   Task Manager shows up in Settings too.
//! - The startup entry is written for the current user only, under the product name, because that is the
//!   entry the NSIS uninstaller deletes. Debug builds use their own name and never touch the installed app's.
//! - A startup launch carries `BACKGROUND_ARG` and stays in the tray until the user opens the window.
//!
//! @consumers `lib.rs` (`desktop_settings_get`, `desktop_settings_set`, `WindowEvent::CloseRequested`,
//!   `ShellGate`), `setup.rs`, `packages/ui/src/lib/desktop-settings.ts`

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

/// Passed by the startup entry: start in the tray, without showing the window.
pub const BACKGROUND_ARG: &str = "--background";

fn default_true() -> bool {
    true
}

/// Whether this process was started by the startup entry.
pub fn started_in_background<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().any(|arg| arg.as_ref() == BACKGROUND_ARG)
}

/// What the UI reads: host switches as they really are right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettingsSnapshot {
    pub open_at_startup: bool,
    pub close_to_tray: bool,
    pub translucent_window: bool,
}

/// A change from the UI; an absent field stays as it is.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopSettingsPatch {
    pub open_at_startup: Option<bool>,
    pub close_to_tray: Option<bool>,
    pub translucent_window: Option<bool>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct StoredSettings {
    close_to_tray: bool,
    #[serde(default = "default_true")]
    translucent_window: bool,
}

impl Default for StoredSettings {
    fn default() -> Self {
        Self {
            close_to_tray: false,
            translucent_window: true,
        }
    }
}

pub struct DesktopSettings {
    file_path: PathBuf,
    stored: Mutex<StoredSettings>,
}

impl DesktopSettings {
    pub fn new(app_data_dir: &Path) -> Self {
        let file_path = app_data_dir.join("desktop-settings.json");
        let stored = fs::read_to_string(&file_path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        Self {
            file_path,
            stored: Mutex::new(stored),
        }
    }

    pub fn close_to_tray(&self) -> bool {
        self.stored.lock().is_ok_and(|s| s.close_to_tray)
    }

    pub fn translucent_window(&self) -> bool {
        self.stored.lock().is_ok_and(|s| s.translucent_window)
    }

    /// Saves first, so a failed write leaves the old behavior in place.
    pub fn set_close_to_tray(&self, on: bool) -> Result<(), String> {
        self.update(|next| next.close_to_tray = on)
    }

    /// Saves first, so a failed write leaves the old backdrop state in place.
    pub fn set_translucent_window(&self, on: bool) -> Result<(), String> {
        self.update(|next| next.translucent_window = on)
    }

    fn update(&self, apply: impl FnOnce(&mut StoredSettings)) -> Result<(), String> {
        let mut stored = self
            .stored
            .lock()
            .map_err(|_| "operation_failed".to_string())?;
        let mut next = *stored;
        apply(&mut next);
        write_atomic(&self.file_path, &next).map_err(|err| {
            eprintln!("usagii: desktop settings not saved: {err}");
            "operation_failed".to_string()
        })?;
        *stored = next;
        Ok(())
    }
}

fn write_atomic(path: &Path, settings: &StoredSettings) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_string_pretty(settings)?)?;
    fs::rename(&tmp, path)
}

#[cfg(windows)]
fn startup_entry(product_name: &str) -> Result<auto_launch::AutoLaunch, String> {
    let exe = std::env::current_exe().map_err(|_| "operation_failed".to_string())?;
    let name = if cfg!(debug_assertions) {
        format!("{product_name} (dev)")
    } else {
        product_name.to_string()
    };
    auto_launch::AutoLaunchBuilder::new()
        .set_app_name(&name)
        .set_app_path(&exe.to_string_lossy())
        .set_windows_enable_mode(auto_launch::WindowsEnableMode::CurrentUser)
        .set_args(&[BACKGROUND_ARG])
        .build()
        .map_err(startup_error)
}

#[cfg(windows)]
fn startup_error(err: auto_launch::Error) -> String {
    eprintln!("usagii: startup entry: {err}");
    "operation_failed".to_string()
}

/// Whether Windows starts the app at sign-in (registered, and not switched off in Task Manager).
#[cfg(windows)]
pub fn open_at_startup(product_name: &str) -> Result<bool, String> {
    startup_entry(product_name)?
        .is_enabled()
        .map_err(startup_error)
}

#[cfg(windows)]
pub fn set_open_at_startup(product_name: &str, on: bool) -> Result<(), String> {
    let entry = startup_entry(product_name)?;
    if on { entry.enable() } else { entry.disable() }.map_err(startup_error)
}

#[cfg(not(windows))]
pub fn open_at_startup(_product_name: &str) -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(windows))]
pub fn set_open_at_startup(_product_name: &str, _on: bool) -> Result<(), String> {
    Err("unsupported".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "usagii-desktop-settings-{label}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn close_to_tray_is_off_by_default_and_survives_a_restart() {
        let dir = temp_dir("roundtrip");
        let settings = DesktopSettings::new(&dir);
        assert!(!settings.close_to_tray());
        settings.set_close_to_tray(true).expect("save");
        assert!(settings.close_to_tray());
        assert!(DesktopSettings::new(&dir).close_to_tray());
        settings.set_close_to_tray(false).expect("save");
        assert!(!DesktopSettings::new(&dir).close_to_tray());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn translucent_window_is_on_by_default_and_survives_a_restart() {
        let dir = temp_dir("translucent");
        let settings = DesktopSettings::new(&dir);
        assert!(settings.translucent_window());
        settings.set_translucent_window(false).expect("save");
        assert!(!settings.translucent_window());
        assert!(!DesktopSettings::new(&dir).translucent_window());
        settings.set_translucent_window(true).expect("save");
        assert!(DesktopSettings::new(&dir).translucent_window());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_file_without_translucent_window_defaults_it_on() {
        let dir = temp_dir("legacy");
        fs::create_dir_all(&dir).expect("create temp dir");
        fs::write(dir.join("desktop-settings.json"), r#"{"closeToTray": true}"#).expect("write");
        let settings = DesktopSettings::new(&dir);
        assert!(settings.close_to_tray());
        assert!(settings.translucent_window());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_broken_file_uses_defaults() {
        let dir = temp_dir("broken");
        fs::create_dir_all(&dir).expect("create temp dir");
        fs::write(dir.join("desktop-settings.json"), "{ nope").expect("write");
        let settings = DesktopSettings::new(&dir);
        assert!(!settings.close_to_tray());
        assert!(settings.translucent_window());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_save_keeps_the_old_value() {
        let dir = temp_dir("unwritable");
        fs::create_dir_all(&dir).expect("create temp dir");
        // The folder's place is taken by a file, so nothing can be written below it.
        let blocked = dir.join("blocked");
        fs::write(&blocked, "").expect("write");
        let settings = DesktopSettings::new(&blocked);
        assert!(settings.set_close_to_tray(true).is_err());
        assert!(!settings.close_to_tray());
        assert!(settings.set_translucent_window(false).is_err());
        assert!(settings.translucent_window());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_the_exact_argument_starts_in_the_background() {
        assert!(started_in_background(["usagii.exe", "--background"]));
        assert!(!started_in_background(["usagii.exe"]));
        assert!(!started_in_background(["usagii.exe", "--background-color"]));
    }
}
