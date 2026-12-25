//! The profile the running engine has open, as far as the host needs it.
//!
//! @primitive OpenProfile
//! @invariants
//! - The engine decides (`ProfileCatalog`) and says so in every `hello.ack`; the host never reads the profile list.
//! - Provider keys and browser data belong to this profile. Default keeps the names and folder it always had.
//! - Before the first answer the profile is unknown, and no key is read or written: guessing Default could hand its
//!   keys to another profile.
//!
//! @consumers `supervisor.rs` (sets it), `provider_keys.rs`, `preview.rs`, `lib.rs` (`open_profile`), `host_bridge.rs`

use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::Duration;

use serde_json::{json, Value};

use crate::preview;

pub const DEFAULT_PROFILE: &str = "default";

static OPEN: RwLock<Option<String>> = RwLock::new(None);

/// An engine from before profiles names none: it has Default open.
/// An explicit but invalid id is rejected instead of silently binding to Default.
pub fn set(id: Option<&str>) {
    let resolved = match id {
        None => Some(DEFAULT_PROFILE.to_string()),
        Some(raw) => match preview::sanitize_profile_id(raw) {
            Ok(valid) => Some(valid),
            Err(err) => {
                eprintln!("usagii: ignoring invalid profile id from engine: {err}");
                None
            }
        },
    };
    if let Ok(mut open) = OPEN.write() {
        *open = resolved;
    }
}

pub fn get() -> Option<String> {
    OPEN.read().ok().and_then(|open| open.clone())
}

/// Where a profile's browser keeps its cookies and logins.
pub fn browser_dir(base_dir: &Path, id: Option<&str>) -> PathBuf {
    let default = preview::preview_data_directory(base_dir);
    match id {
        Some(id) if !id.eq_ignore_ascii_case(DEFAULT_PROFILE) => default.join("profiles").join(id),
        _ => default,
    }
}

/// The open profile's browser folder; fails closed until the first `hello.ack` names a profile.
pub fn open_browser_dir(base_dir: &Path) -> Result<PathBuf, String> {
    let id = get().ok_or_else(|| "profile_unknown".to_string())?;
    Ok(browser_dir(base_dir, Some(&id)))
}

/// Removes the API keys and browser data of a profile that is about to be deleted.
pub fn forget(base_dir: &Path, args: &Value) -> Result<Value, String> {
    let id = args.get("id").and_then(Value::as_str).unwrap_or_default();
    let id = preview::sanitize_profile_id(id)?;
    let open = get().ok_or_else(|| "profile_unknown".to_string())?;
    if id.eq_ignore_ascii_case(DEFAULT_PROFILE) || open.eq_ignore_ascii_case(&id) {
        return Err("profile_open".to_string());
    }
    let dir = browser_dir(base_dir, Some(&id));
    preview::verify_safe_ephemeral_delete(base_dir, &dir)?;
    // After a switch the browser's own processes need a moment to let go of the folder.
    let mut gone = false;
    for wait_ms in [0u64, 200, 500, 1_000, 2_000] {
        std::thread::sleep(Duration::from_millis(wait_ms));
        gone = !dir.exists() || std::fs::remove_dir_all(&dir).is_ok();
        if gone {
            break;
        }
    }
    if !gone {
        return Err("profile_in_use".to_string());
    }
    crate::provider_keys::forget_profile(&id).map_err(|err| err.code().to_string())?;
    Ok(json!({}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_keeps_its_browser_folder_and_the_others_get_their_own() {
        let base = Path::new("data");
        let default = preview::preview_data_directory(base);
        assert_eq!(browser_dir(base, None), default);
        assert_eq!(browser_dir(base, Some("default")), default);
        let work = browser_dir(base, Some("work-1"));
        assert_ne!(work, default);
        assert_ne!(work, browser_dir(base, Some("home-2")));
        assert!(preview::verify_safe_ephemeral_delete(base, &work).is_ok());
    }

    #[test]
    fn default_and_odd_names_are_never_forgotten() {
        let base = std::env::temp_dir().join("usagii-forget-test");
        for id in ["default", "Default", "", "..", "a/b", "a\\b"] {
            assert!(forget(&base, &json!({ "id": id })).is_err(), "{id}");
        }
        assert!(forget(&base, &json!({})).is_err());
    }
}
