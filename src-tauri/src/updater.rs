//! Downloads, checks and installs a new version of Usagii (`update.*` host requests).
//!
//! @primitive Updater
//! @invariants
//! - The engine names a version; where it comes from is fixed here: that version's `latest.json` in Usagii's own
//!   GitHub releases. One address per version serves both channels.
//! - Nothing runs that Usagii's key didn't sign for exactly that version (`requireSignedVersion`). It is checked after
//!   the download and again before installing, because the file waits on disk in between. The checked bytes stay in
//!   memory from `update.prepare` to `update.install`, so nothing can change them.
//! - `update.install` does nothing slow before it stops the engine, so no agent can start unseen.
//! - A copy without a public key in `tauri.conf.json` can't update itself. A debug build downloads and checks, but
//!   never installs.
//! - `update.status` says `opening` once per run of Usagii. The engine also restarts after a crash or for another
//!   profile, and nothing may install by itself then.
//! - Not reachable from the webview: the plugin's own commands are in no capability.
//!
//! @consumers `host_bridge.rs`, `packages/engine/src/app/update-installer.ts`

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::Manager;
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::supervisor::Supervisor;

const RELEASES: &str = "https://github.com/Small-Usagi/usagii/releases/download";

#[derive(Default)]
pub struct UpdaterState {
    cancel: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    prepared: Mutex<Option<Prepared>>,
    /// Set by the first engine that asks. A later one started while Usagii was open.
    opened: AtomicBool,
}

/// A checked installer, ready to run.
struct Prepared {
    version: String,
    update: Update,
    bytes: Vec<u8>,
}

impl UpdaterState {
    fn release(&self) {
        if let Some(tx) = self.cancel.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = tx.send(());
        }
        *self.prepared.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

pub async fn run(app: &tauri::AppHandle, kind: &str, args: &Value) -> Result<Value, String> {
    match kind {
        "update.status" => {
            let current = app.package_info().version.to_string();
            Ok(json!({
                "enabled": public_key(app).is_some(),
                "webview": tauri::webview_version().ok(),
                "opening": !app.state::<UpdaterState>().opened.swap(true, Ordering::SeqCst),
                "waiting": folder(app).and_then(|dir| waiting_version(&dir, &current)),
            }))
        }
        "update.download" => {
            let version = version_arg(args)?;
            let state = app.state::<UpdaterState>();
            let rx = {
                let mut guard = state.cancel.lock().unwrap_or_else(|e| e.into_inner());
                if guard.is_some() {
                    return Err("busy".to_string());
                }
                let (tx, rx) = tokio::sync::oneshot::channel();
                *guard = Some(tx);
                rx
            };
            let result = tokio::select! {
                result = download(app, version) => result,
                _ = rx => Err("cancelled".to_string()),
            };
            *state.cancel.lock().unwrap_or_else(|e| e.into_inner()) = None;
            result.map(|()| json!({}))
        }
        "update.cancel" => {
            app.state::<UpdaterState>().release();
            Ok(json!({}))
        }
        "update.discard" => {
            app.state::<UpdaterState>().release();
            if let Some(dir) = folder(app) {
                delete_downloads(&dir);
            }
            Ok(json!({}))
        }
        "update.prepare" => prepare(app, version_arg(args)?).await.map(|()| json!({})),
        "update.install" => install(app, version_arg(args)?).await.map(|()| json!({})),
        _ => Err("unknown_request".to_string()),
    }
}

fn version_arg(args: &Value) -> Result<&str, String> {
    args.get("version")
        .and_then(Value::as_str)
        .filter(|version| is_version(version))
        .ok_or_else(|| "invalid_args".to_string())
}

/// The version becomes part of an address and a file name.
fn is_version(text: &str) -> bool {
    text.len() <= 32
        && text.starts_with(|c: char| c.is_ascii_digit())
        && !text.contains("..")
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

/// Debug builds can be pointed at a test key and a local server.
fn debug_env(name: &str) -> Option<String> {
    if cfg!(debug_assertions) {
        std::env::var(name).ok().filter(|value| !value.is_empty())
    } else {
        None
    }
}

fn public_key(app: &tauri::AppHandle) -> Option<String> {
    debug_env("USAGII_UPDATE_PUBKEY").or_else(|| {
        app.config()
            .plugins
            .0
            .get("updater")?
            .get("pubkey")?
            .as_str()
            .filter(|key| !key.is_empty())
            .map(str::to_owned)
    })
}

fn code(error: &Error) -> String {
    match error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => "refused",
        _ => "failed",
    }
    .to_string()
}

fn failed(error: impl std::fmt::Display) -> String {
    eprintln!("usagii: update: {error}");
    "failed".to_string()
}

async fn find(app: &tauri::AppHandle, version: &str) -> Result<Update, String> {
    let key = public_key(app).ok_or_else(|| "unavailable".to_string())?;
    let base = debug_env("USAGII_UPDATE_URL").unwrap_or_else(|| RELEASES.to_string());
    let endpoint = tauri::Url::parse(&format!("{base}/v{version}/latest.json")).map_err(failed)?;
    let mut update = app
        .updater_builder()
        .pubkey(key)
        .timeout(Duration::from_secs(20))
        .endpoints(vec![endpoint])
        .and_then(|builder| builder.build())
        .map_err(failed)?
        .check()
        .await
        .map_err(failed)?
        .ok_or_else(|| "failed".to_string())?;
    if update.version != version {
        return Err("refused".to_string());
    }
    // The limit is for the small file; an installer may take long on a slow line.
    update.timeout = None;
    Ok(update)
}

fn folder(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|dir| dir.join("updates"))
}

fn file(dir: &Path, version: &str) -> PathBuf {
    dir.join(format!("{version}.update"))
}

/// The newest downloaded version that is newer than this one. Older files are deleted.
fn waiting_version(dir: &Path, current: &str) -> Option<String> {
    let current = semver::Version::parse(current).ok()?;
    let mut newest = None;
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let found = name
            .strip_suffix(".update")
            .and_then(|text| semver::Version::parse(text).ok());
        match found {
            Some(version) if version > current => newest = newest.max(Some(version)),
            _ => {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    newest.map(|version| version.to_string())
}

fn delete_downloads(dir: &Path) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let _ = std::fs::remove_file(entry.path());
    }
}

async fn download(app: &tauri::AppHandle, version: &str) -> Result<(), String> {
    let update = find(app, version).await?;
    let mut received = 0_u64;
    let mut told: Option<Instant> = None;
    let bytes = update
        .download(
            |chunk, total| {
                received += chunk as u64;
                if told.is_some_and(|at| at.elapsed() < Duration::from_millis(250)) {
                    return;
                }
                told = Some(Instant::now());
                crate::host_bridge::notify_engine(
                    app,
                    "update.progress",
                    json!({ "received": received, "total": total }),
                );
            },
            || {},
        )
        .await
        .map_err(|error| {
            eprintln!("usagii: update download: {error}");
            code(&error)
        })?;
    let dir = folder(app).ok_or_else(|| "failed".to_string())?;
    let target = file(&dir, version);
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&dir)?;
        let part = target.with_extension("part");
        std::fs::write(&part, &bytes)?;
        std::fs::rename(&part, &target)
    })
    .await
    .map_err(failed)?
    .map_err(failed)
}

/// Reads and checks the download. Needs the internet, so it runs while agents may still work.
async fn prepare(app: &tauri::AppHandle, version: &str) -> Result<(), String> {
    let path = file(&folder(app).ok_or_else(|| "failed".to_string())?, version);
    let update = find(app, version).await?;
    let bytes = tokio::fs::read(&path).await.map_err(failed)?;
    if let Err(error) = update.verify(&bytes) {
        let _ = std::fs::remove_file(&path);
        return Err(code(&error));
    }
    *app.state::<UpdaterState>()
        .prepared
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(Prepared {
        version: version.to_string(),
        update,
        bytes,
    });
    Ok(())
}

/// Ends this process when it works: Windows installers can't replace a running program.
async fn install(app: &tauri::AppHandle, version: &str) -> Result<(), String> {
    let Prepared { update, bytes, .. } = app
        .state::<UpdaterState>()
        .prepared
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
        .filter(|prepared| prepared.version == version)
        .ok_or_else(|| "not_prepared".to_string())?;
    if cfg!(debug_assertions) {
        return Err("dev_build".to_string());
    }
    // One try per download, so a version that won't install doesn't come back at every start.
    if let Some(dir) = folder(app) {
        let _ = std::fs::remove_file(file(&dir, version));
    }
    if let Some(window) = app.try_state::<std::sync::Arc<crate::window_state::WindowStateManager>>()
    {
        let _ = window.flush_sync();
    }
    if let Some(supervisor) = app.try_state::<Supervisor>().map(|s| s.inner().clone()) {
        let _ = supervisor.quit_engine(5_000).await;
    }
    if let Err(error) = update.install(&bytes) {
        eprintln!("usagii: update install: {error}");
    }
    // Only reached when the installer didn't start; the engine is gone by now.
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_versions_reach_an_address_or_a_file_name() {
        for good in ["0.2.0", "1.0.0-beta.1", "10.20.30-rc.2"] {
            assert!(is_version(good), "{good}");
        }
        for bad in [
            "",
            "v1.0.0",
            "1.0.0/../../x",
            "1..0",
            "1.0.0?x",
            "1.0.0 ",
            "../1",
        ] {
            assert!(!is_version(bad), "{bad}");
        }
        assert!(version_arg(&json!({ "version": 3 })).is_err());
    }

    #[test]
    fn a_download_waits_only_while_it_is_newer() {
        let dir = std::env::temp_dir().join(format!("usagii-updates-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("dir");
        for name in [
            "0.1.0.update",
            "0.2.0-beta.2.update",
            "0.2.0-beta.10.update",
            "0.3.0.part",
        ] {
            std::fs::write(dir.join(name), b"x").expect("file");
        }
        assert_eq!(
            waiting_version(&dir, "0.1.0").as_deref(),
            Some("0.2.0-beta.10")
        );
        assert!(!dir.join("0.1.0.update").exists());
        assert!(!dir.join("0.3.0.part").exists());
        assert_eq!(waiting_version(&dir, "0.2.0"), None);
        std::fs::write(dir.join("0.4.0-beta.1.update"), b"x").expect("file");
        delete_downloads(&dir);
        assert_eq!(waiting_version(&dir, "0.1.0"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_signature_problem_is_told_apart_from_a_bad_connection() {
        assert_eq!(code(&Error::MissingSignedVersion), "refused");
        assert_eq!(code(&Error::Network("503".to_string())), "failed");
    }
}
