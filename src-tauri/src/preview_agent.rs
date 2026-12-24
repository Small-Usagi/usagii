//! Per-tab agent brokers: one authenticated pipe per `preview-N` tab, announced to the engine, plus
//! the host hooks that notice the user's own mouse and keyboard.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::json;
use tauri::Manager;
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};

use crate::native_key_prompt::{BrowserCredentialPrompt, BrowserCredentialStatus};
use crate::preview::{AgentControlMode, WebView2CdpBackend};
use crate::preview_broker::{
    BrokerError, BrokerErrorCode, CdpTransportBackend, HumanInputKind, PreviewCdpBroker,
    SameUserPeerVerifier, Win32PipeBrokerServer, FORWARDED_CDP_EVENTS,
};
use crate::preview_device::{DeviceError, DeviceSnapshot, DeviceState};

type TabBroker = PreviewCdpBroker<SameUserPeerVerifier, TabBrokerBackend>;

/// Wait before telling the engine about all tabs again after it could not be reached.
const REANNOUNCE_DELAY: std::time::Duration = std::time::Duration::from_secs(3);

struct TabBrokerBackend {
    cdp: WebView2CdpBackend,
    webview: tauri::Webview,
}

impl CdpTransportBackend for TabBrokerBackend {
    fn call_method(&self, method: &str, params_json: &str) -> Result<String, BrokerError> {
        self.cdp.call_method(method, params_json)
    }

    fn subscribe_events(&self, tx: UnboundedSender<(String, String)>) -> Result<(), BrokerError> {
        for event in FORWARDED_CDP_EVENTS {
            self.cdp
                .subscribe_devtools_event(event, tx.clone())
                .map_err(|message| BrokerError {
                    code: BrokerErrorCode::CdpFailed,
                    message,
                })?;
        }
        Ok(())
    }

    fn device(&self) -> DeviceSnapshot {
        self.cdp.device()
    }

    fn set_device(
        &self,
        device: Option<DeviceState>,
        expected_revision: Option<u64>,
    ) -> Result<DeviceSnapshot, DeviceError> {
        self.cdp.set_device(device, expected_revision)
    }

    fn control_changed(&self, mode: AgentControlMode) {
        crate::preview_device::native::control_changed(&self.webview);
        if !mode.is_agent_driven() {
            return;
        }
        let webview = self.webview.clone();
        let tabs = webview.state::<crate::TabRuntimeState>();
        let suspend_lock = tabs.suspend_lock_for(webview.label());
        // The mode is already recorded, so no new suspend starts; undo one that got there first.
        tauri::async_runtime::block_on(async {
            let _guard = suspend_lock.lock().await;
            let _ = crate::preview_com::set_tab_suspended_async(webview.clone(), false).await;
        });
    }

    fn prompt_credential(&self, request: &BrowserCredentialPrompt) -> BrowserCredentialStatus {
        if let Some(current_url) = crate::preview::current_preview_url(self.webview.label()) {
            let live_origin = tauri::Url::parse(&current_url)
                .ok()
                .map(|url| url.origin().ascii_serialization());
            if live_origin.as_deref() != Some(request.origin.as_str()) {
                return BrowserCredentialStatus::Failed;
            }
        }
        let supervisor = self.webview.state::<crate::supervisor::Supervisor>();
        crate::native_key_prompt::run_browser_credential_prompt(supervisor.pipe_name(), request)
    }
}

/// Bounds `openedUrl` to the protocol's 8192-char limit, preserving origin when truncated.
fn bounded_opened_url(url: &str) -> String {
    const MAX_OPENED_URL: usize = 8192;
    if url.len() <= MAX_OPENED_URL {
        return url.to_string();
    }
    if let Ok(parsed) = tauri::Url::parse(url) {
        let origin = parsed.origin().ascii_serialization();
        if origin.len() <= MAX_OPENED_URL {
            return origin;
        }
    }
    let mut end = MAX_OPENED_URL;
    while !url.is_char_boundary(end) {
        end -= 1;
    }
    url[..end].to_string()
}

struct AgentTab {
    opened_url: String,
    pipe_name: String,
    attach_nonce: String,
    broker: Arc<TabBroker>,
    /// `None` until the pipe is bound; the tab is announced only after that.
    server: Option<Win32PipeBrokerServer>,
}

/// Agent brokers of all open preview tabs.
#[derive(Default)]
pub struct AgentTabBrokers {
    tabs: Mutex<HashMap<String, AgentTab>>,
    active: Mutex<Option<String>>,
    announcer: OnceLock<UnboundedSender<String>>,
    frame_seq: AtomicU64,
    pipe_seq: AtomicU64,
}

impl AgentTabBrokers {
    fn tabs(&self) -> std::sync::MutexGuard<'_, HashMap<String, AgentTab>> {
        self.tabs.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn active(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.active.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn broker(&self, tab_id: &str) -> Option<Arc<TabBroker>> {
        self.tabs().get(tab_id).map(|tab| tab.broker.clone())
    }

    /// Queues one `browser.host.tab` frame; frames reach the engine in this order.
    fn announce(&self, app: &tauri::AppHandle, payload: serde_json::Value) {
        let queue = self.announcer.get_or_init(|| {
            let (tx, rx) = unbounded_channel();
            tauri::async_runtime::spawn(run_announcer(app.clone(), rx));
            tx
        });
        let seq = self.frame_seq.fetch_add(1, Ordering::Relaxed);
        let frame = json!({
            "v": crate::protocol::PROTOCOL_VERSION,
            "id": format!("host-tab-{seq}"),
            "type": "browser.host.tab",
            "payload": payload,
        });
        let _ = queue.send(frame.to_string());
    }

    fn announce_opened(&self, app: &tauri::AppHandle, tab_id: &str, tab: &AgentTab) {
        self.announce(
            app,
            json!({
                "state": "opened",
                "tabId": tab_id,
                "openedUrl": tab.opened_url,
                "pipeName": tab.pipe_name,
                "attachNonce": tab.attach_nonce,
            }),
        );
        if self.active().as_deref() == Some(tab_id) {
            self.announce(app, json!({ "state": "activated", "tabId": tab_id }));
        }
    }
}

async fn run_announcer(app: tauri::AppHandle, mut queue: UnboundedReceiver<String>) {
    while let Some(frame) = queue.recv().await {
        let supervisor = app.state::<crate::supervisor::Supervisor>();
        if supervisor.request_host_frame(&frame).await.is_ok() {
            continue;
        }
        tokio::time::sleep(REANNOUNCE_DELAY).await;
        while queue.try_recv().is_ok() {}
        announce_all_tabs(&app);
    }
}

/// Tells the engine about every open tab, e.g. after it restarted and lost them.
pub fn announce_all_tabs(app: &tauri::AppHandle) {
    let Some(brokers) = app.try_state::<AgentTabBrokers>() else {
        return;
    };
    let tabs = brokers.tabs();
    for (tab_id, tab) in tabs.iter().filter(|(_, tab)| tab.server.is_some()) {
        brokers.announce_opened(app, tab_id, tab);
    }
}

/// Starts the agent broker for a new tab. A failure leaves an ordinary tab no agent can drive.
pub fn tab_opened(
    webview: &tauri::Webview,
    opened_url: &str,
    main_dir: &std::path::Path,
    preview_dir: &std::path::Path,
) -> Result<(), String> {
    let app = webview.app_handle().clone();
    let tab_id = webview.label().to_string();
    let attach_nonce = crate::preview_tabs::random_nonce("agent-").map_err(str::to_string)?;
    let sid = crate::user::current_user_sid().map_err(|_| "unauthorized_peer".to_string())?;
    let session_id =
        crate::preview_broker::current_process_session_id().map_err(|err| err.to_string())?;
    let pipe_seq = app
        .state::<AgentTabBrokers>()
        .pipe_seq
        .fetch_add(1, Ordering::Relaxed);
    let pipe_name = format!(
        r"\\.\pipe\usagii-preview-{sid}-{}-{tab_id}-{pipe_seq}",
        std::process::id()
    );
    let (proof, _) = crate::evaluate_runtime_isolation(main_dir, preview_dir);
    let broker = Arc::new(PreviewCdpBroker::new(
        SameUserPeerVerifier {
            expected_sid: sid,
            expected_session_id: session_id,
            expected_pid: None,
        },
        TabBrokerBackend {
            cdp: WebView2CdpBackend::new(webview.clone()),
            webview: webview.clone(),
        },
        tab_id.clone(),
        attach_nonce.clone(),
        proof,
    ));
    crate::preview::set_agent_control(&tab_id, AgentControlMode::Idle, Vec::new());
    app.state::<AgentTabBrokers>().tabs().insert(
        tab_id.clone(),
        AgentTab {
            opened_url: bounded_opened_url(opened_url),
            pipe_name: pipe_name.clone(),
            attach_nonce: attach_nonce.clone(),
            broker: broker.clone(),
            server: None,
        },
    );
    install_input_hooks(webview)?;
    tauri::async_runtime::spawn(async move {
        let Ok(server) = Win32PipeBrokerServer::bind(&pipe_name, broker).await else {
            return;
        };
        let Some(brokers) = app.try_state::<AgentTabBrokers>() else {
            server.shutdown().await;
            return;
        };
        let unused = {
            let mut tabs = brokers.tabs();
            match tabs.get_mut(&tab_id) {
                Some(tab) if tab.attach_nonce == attach_nonce => {
                    tab.server = Some(server);
                    brokers.announce_opened(&app, &tab_id, tab);
                    None
                }
                _ => Some(server),
            }
        };
        if let Some(server) = unused {
            server.shutdown().await;
        }
    });
    Ok(())
}

pub fn tab_activated(app: &tauri::AppHandle, tab_id: &str) {
    let Some(brokers) = app.try_state::<AgentTabBrokers>() else {
        return;
    };
    let tabs = brokers.tabs();
    *brokers.active() = Some(tab_id.to_string());
    if tabs.get(tab_id).is_some_and(|tab| tab.server.is_some()) {
        brokers.announce(app, json!({ "state": "activated", "tabId": tab_id }));
    }
}

pub fn tab_closed(app: &tauri::AppHandle, tab_id: &str) {
    crate::preview_device::device_store().forget(tab_id);
    let Some(brokers) = app.try_state::<AgentTabBrokers>() else {
        return;
    };
    {
        let mut active = brokers.active();
        if active.as_deref() == Some(tab_id) {
            *active = None;
        }
    }
    let Some(tab) = brokers.tabs().remove(tab_id) else {
        return;
    };
    crate::preview::set_agent_control(tab_id, AgentControlMode::Idle, Vec::new());
    if let Some(server) = tab.server {
        brokers.announce(app, json!({ "state": "closed", "tabId": tab_id }));
        tauri::async_runtime::spawn(server.shutdown());
    }
}

/// Reports input the shell itself knows is the user's, such as the address bar.
pub fn note_human_input(app: &tauri::AppHandle, tab_id: &str, kind: HumanInputKind) {
    if let Some(brokers) = app.try_state::<AgentTabBrokers>() {
        if let Some(broker) = brokers.broker(tab_id) {
            broker.note_human_input(kind);
        }
    }
}

/// Tells the attached engine that the user picked another device in the toolbar.
pub fn note_device_changed(app: &tauri::AppHandle, tab_id: &str) {
    if let Some(broker) = app
        .try_state::<AgentTabBrokers>()
        .and_then(|brokers| brokers.broker(tab_id))
    {
        broker.note_device_changed();
    }
}

type InputSink = Box<dyn Fn(HumanInputKind)>;

/// Id of this module's subclass on a webview's container window.
const INPUT_SUBCLASS_ID: usize = 0x5553_4147;

/// True for the parent notifications Windows sends when a child window gets a physical press.
fn is_pointer_press(message: u32) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_POINTERDOWN, WM_RBUTTONDOWN, WM_XBUTTONDOWN,
    };
    matches!(
        message,
        WM_LBUTTONDOWN | WM_RBUTTONDOWN | WM_MBUTTONDOWN | WM_XBUTTONDOWN | WM_POINTERDOWN
    )
}

/// Shift, Ctrl, Alt or Windows on its own: also the first half of Alt+Tab, so not a takeover.
fn is_modifier_key(virtual_key: u32) -> bool {
    matches!(virtual_key, 0x10..=0x12 | 0x5B | 0x5C | 0xA0..=0xA5)
}

unsafe extern "system" fn input_subclass_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    message: u32,
    wparam: usize,
    lparam: isize,
    _id: usize,
    sink: usize,
) -> isize {
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{WM_NCDESTROY, WM_PARENTNOTIFY};

    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if message == WM_PARENTNOTIFY && is_pointer_press((wparam & 0xffff) as u32) {
            // SAFETY: `sink` is the boxed `InputSink` leaked at install time and freed only below.
            unsafe { (*(sink as *const InputSink))(HumanInputKind::Pointer) };
        }
        if message == WM_NCDESTROY {
            // SAFETY: the window is going away; no message can reach this procedure afterwards.
            unsafe {
                RemoveWindowSubclass(hwnd, Some(input_subclass_proc), INPUT_SUBCLASS_ID);
                drop(Box::from_raw(sink as *mut InputSink));
            }
        }
    }));
    // SAFETY: forwards the unchanged message to the next procedure in the subclass chain.
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

/// Watches the tab's container window and controller for the user's own mouse and keyboard.
/// `Input.dispatchMouseEvent` never reaches a window procedure, so a press seen here is physical.
fn install_input_hooks(webview: &tauri::Webview) -> Result<(), String> {
    let app = webview.app_handle().clone();
    let tab_id = webview.label().to_string();
    let main_hwnd_raw = app
        .get_window("main")
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize)
        .unwrap_or(0);
    webview
        .with_webview(move |platform| {
            use webview2_com::AcceleratorKeyPressedEventHandler;
            use webview2_com::Microsoft::Web::WebView2::Win32::{
                COREWEBVIEW2_KEY_EVENT_KIND, COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN,
                COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
            };
            use windows_sys::Win32::UI::Shell::{GetWindowSubclass, SetWindowSubclass};

            let controller = platform.controller();
            let (key_app, key_tab) = (app.clone(), tab_id.clone());
            let handler =
                AcceleratorKeyPressedEventHandler::create(Box::new(move |_controller, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                    let mut key = 0u32;
                    // SAFETY: args are valid for the duration of this callback.
                    unsafe {
                        args.KeyEventKind(&mut kind)?;
                        args.VirtualKey(&mut key)?;
                    }
                    let pressed = kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                        || kind == COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN;
                    if pressed && !is_modifier_key(key) {
                        note_human_input(&key_app, &key_tab, HumanInputKind::Key);
                    }
                    Ok(())
                }));
            let mut token = 0i64;
            // SAFETY: called on WebView2's owning UI thread inside `with_webview`.
            let _ = unsafe { controller.add_AcceleratorKeyPressed(&handler, &mut token) };

            // SAFETY: as above; `hwnd` is an out pointer.
            let hwnd = unsafe {
                let mut hwnd = std::mem::zeroed();
                if controller.ParentWindow(&mut hwnd).is_err() || hwnd.0.is_null() {
                    return;
                }
                hwnd.0
            };
            if main_hwnd_raw != 0 && hwnd as isize == main_hwnd_raw {
                return;
            }
            let mut existing = 0usize;
            // SAFETY: UI thread owns `hwnd`; avoid replacing an existing subclass and leaking its sink.
            if unsafe {
                GetWindowSubclass(
                    hwnd,
                    Some(input_subclass_proc),
                    INPUT_SUBCLASS_ID,
                    &mut existing,
                )
            } != 0
            {
                return;
            }
            let sink: InputSink = Box::new(move |kind| note_human_input(&app, &tab_id, kind));
            let sink = Box::into_raw(Box::new(sink));
            // SAFETY: UI thread owns `hwnd`; the procedure frees `sink` on `WM_NCDESTROY`.
            unsafe {
                if SetWindowSubclass(
                    hwnd,
                    Some(input_subclass_proc),
                    INPUT_SUBCLASS_ID,
                    sink as usize,
                ) == 0
                {
                    drop(Box::from_raw(sink));
                }
            }
        })
        .map_err(|_| "operation_failed".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_presses_and_real_keys_count_as_human_input() {
        for message in [0x0201, 0x0204, 0x0207, 0x020B, 0x0246] {
            assert!(is_pointer_press(message), "{message:#x}");
        }
        // Child created/destroyed also arrive as WM_PARENTNOTIFY.
        for message in [0x0001, 0x0002, 0x0200, 0x0202] {
            assert!(!is_pointer_press(message), "{message:#x}");
        }
        for key in [0x10, 0x11, 0x12, 0x5B, 0xA4] {
            assert!(is_modifier_key(key));
        }
        for key in [0x0D, 0x09, 0x41, 0x74] {
            assert!(!is_modifier_key(key));
        }
    }
}
