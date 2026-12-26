//! External links and the binary IPC benchmark probe.

use crate::commands::require_main_caller;
use crate::preview_com;

/// Upper bound for `perf_binary_probe` payloads (16 MiB) so the benchmark probe stays bounded.
const MAX_PERF_BINARY_PROBE_BYTES: usize = 16 * 1024 * 1024;

/// Returns a raw `tauri::ipc::Response` buffer of `size_bytes` for Pillar 5 binary IPC
/// round-trip latency and memory-delta benchmarking (zero JSON serialization).
#[tauri::command]
pub(crate) fn perf_binary_probe(
    webview: tauri::Webview,
    size_bytes: usize,
) -> Result<tauri::ipc::Response, String> {
    require_main_caller(&webview)?;
    if size_bytes > MAX_PERF_BINARY_PROBE_BYTES {
        return Err("payload_too_large".to_string());
    }
    let mut bytes = vec![0x5Au8; size_bytes];
    if let Some(first) = bytes.first_mut() {
        *first = 0xA5;
    }
    if let Some(last) = bytes.last_mut() {
        *last = 0x5A;
    }
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub(crate) async fn open_external(webview: tauri::Webview, url: String) -> Result<(), String> {
    require_main_caller(&webview)?;
    preview_com::open_external(&url, |target| {
        use tauri_plugin_shell::ShellExt;
        #[cfg(windows)]
        {
            webview
                .shell()
                .command("explorer")
                .args([target])
                .spawn()
                .map(|_| ())
                .map_err(|_| "operation_failed".to_string())
        }
        #[cfg(not(windows))]
        {
            let _ = (webview, target);
            Err("operation_failed".to_string())
        }
    })
}
