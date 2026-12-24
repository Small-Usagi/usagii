//! Authenticated local CDP broker for the isolated `"preview"` WebView2 target (R1–R3, AC1).
//!
//! Loopback alone is never authority: every attach and CDP request must verify peer localness,
//! Windows SID, session ID, process PID, attach nonce, and isolated target handle before any call
//! reaches `ICoreWebView2::CallDevToolsProtocolMethod`. Only one active automation attachment is
//! permitted at a time; a second attach attempt fails closed with `already_attached`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};
use zeroize::Zeroizing;

use crate::native_key_prompt::{BrowserCredentialPrompt, BrowserCredentialStatus};
use crate::preview::AgentControlMode;

pub use crate::preview::{
    assert_all_capabilities_exclude_preview, evaluate_isolation_verdict, is_allowed_preview_url,
    production_preview_browser_args, validate_preview_data_directory, IsolationProof,
    IsolationVerdict, PREVIEW_WINDOW_LABEL,
};
use crate::preview_device::{DeviceError, DeviceSnapshot, DeviceState};

/// Wire version shared with `packages/shared/fixtures/preview-broker-v1.json`.
pub const PREVIEW_BROKER_VERSION: i64 = 1;

/// All v1 preview broker message types.
pub const PREVIEW_BROKER_MESSAGE_TYPES: [&str; 14] = [
    "broker.attach",
    "broker.attach.ack",
    "broker.detach",
    "broker.cdp.call",
    "broker.cdp.result",
    "broker.cdp.event",
    "broker.error",
    "broker.control.set",
    "broker.control.ack",
    "broker.credential.prompt",
    "broker.credential.result",
    "broker.device.get",
    "broker.device.set",
    "broker.device.state",
];

/// CDP events forwarded to the attached client as `broker.cdp.event`.
pub const FORWARDED_CDP_EVENTS: [&str; 3] = [
    "Runtime.bindingCalled",
    "Page.frameNavigated",
    "Page.loadEventFired",
];

/// Host-made event: the user pressed a key or mouse button in a tab an agent drives. CDP has no
/// `Usagii` domain, so a page cannot produce it.
pub const HUMAN_INPUT_EVENT: &str = "Usagii.humanInput";

/// Host-made event: the user changed the tab's device, so what an agent saw before is stale.
pub const DEVICE_CHANGED_EVENT: &str = "Usagii.deviceChanged";

/// CDP methods only [`crate::preview_device::DeviceStore`] may send.
const DEVICE_CDP_METHODS: [&str; 6] = [
    "Emulation.clearDeviceMetricsOverride",
    "Emulation.setDeviceMetricsOverride",
    "Emulation.setEmitTouchEventsForMouse",
    "Emulation.setPageScaleFactor",
    "Emulation.setTouchEmulationEnabled",
    "Emulation.setUserAgentOverride",
];

const MAX_ID_CHARS: usize = 64;
const MAX_LOOPBACK_ENTRIES: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrokerErrorCode {
    AutomationBlocked,
    AlreadyAttached,
    UnauthorizedPeer,
    ForbiddenTarget,
    UnknownTarget,
    InvalidMethod,
    CdpFailed,
    Malformed,
    UnsupportedVersion,
    Disconnected,
}

impl BrokerErrorCode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::AutomationBlocked => "automation_blocked",
            Self::AlreadyAttached => "already_attached",
            Self::UnauthorizedPeer => "unauthorized_peer",
            Self::ForbiddenTarget => "forbidden_target",
            Self::UnknownTarget => "unknown_target",
            Self::InvalidMethod => "invalid_method",
            Self::CdpFailed => "cdp_failed",
            Self::Malformed => "malformed",
            Self::UnsupportedVersion => "unsupported_version",
            Self::Disconnected => "disconnected",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokerError {
    pub code: BrokerErrorCode,
    pub message: String,
}

impl BrokerError {
    fn new(code: BrokerErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for BrokerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.message)
    }
}

impl std::error::Error for BrokerError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HumanInputKind {
    Pointer,
    Key,
    /// Shell-initiated navigation (address bar, back/forward); bypasses `key_dispatch_depth`.
    Navigation,
}

impl HumanInputKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Pointer => "pointer",
            Self::Key | Self::Navigation => "key",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BrokerPeer {
    pub local: bool,
    pub pid: u32,
    pub sid: String,
    pub session_id: u32,
}

pub trait PeerVerifier: Send + Sync {
    fn verify_peer(&self, peer: &BrokerPeer) -> Result<(), BrokerError>;
}

/// Host side of one preview target. Methods run on a blocking thread, never on the UI thread.
pub trait CdpTransportBackend: Send + Sync {
    fn call_method(&self, method: &str, params_json: &str) -> Result<String, BrokerError>;

    /// Sends every [`FORWARDED_CDP_EVENTS`] event as `(method, params JSON)`. Called once.
    fn subscribe_events(&self, _tx: UnboundedSender<(String, String)>) -> Result<(), BrokerError> {
        Ok(())
    }

    /// The tab's controller changed; `Agent` must leave the tab running (not suspended).
    fn control_changed(&self, _mode: AgentControlMode) {}

    /// Asks the user for one website secret and stages it with the engine.
    fn prompt_credential(&self, _request: &BrowserCredentialPrompt) -> BrowserCredentialStatus {
        BrowserCredentialStatus::Failed
    }

    /// The tab's device emulation as it is now.
    fn device(&self) -> DeviceSnapshot {
        DeviceSnapshot::none()
    }

    /// Changes the device for an agent. See [`crate::preview_device::DeviceStore::set`].
    fn set_device(
        &self,
        _device: Option<DeviceState>,
        _expected_revision: Option<u64>,
    ) -> Result<DeviceSnapshot, DeviceError> {
        Err(DeviceError::Failed)
    }
}

#[cfg(windows)]
impl CdpTransportBackend for crate::preview::WebView2CdpBackend {
    fn call_method(&self, method: &str, params_json: &str) -> Result<String, BrokerError> {
        self.call_devtools_protocol_method(method, params_json)
            .map_err(|msg| BrokerError::new(BrokerErrorCode::CdpFailed, msg))
    }

    fn device(&self) -> DeviceSnapshot {
        crate::preview_device::device_store().snapshot(self.webview().label())
    }

    fn set_device(
        &self,
        device: Option<DeviceState>,
        expected_revision: Option<u64>,
    ) -> Result<DeviceSnapshot, DeviceError> {
        let agent = crate::preview_device::DeviceWriter::Agent;
        crate::preview_device::native::set(self.webview(), device, agent, expected_revision)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawBrokerEnvelope {
    v: i64,
    id: String,
    #[serde(rename = "type")]
    kind: String,
    payload: Value,
}

#[derive(Debug, Clone)]
pub struct ParsedBrokerFrame {
    pub v: i64,
    pub id: String,
    pub kind: String,
    pub payload: Value,
}

impl Drop for ParsedBrokerFrame {
    fn drop(&mut self) {
        if let Some(Value::String(raw)) = self
            .payload
            .as_object_mut()
            .and_then(|o| o.get_mut("paramsJson"))
        {
            use zeroize::Zeroize;
            raw.zeroize();
        }
    }
}

/// Parses and validates a preview broker v1 envelope without echoing payload keys or values.
pub fn parse_broker_frame(raw: &str) -> Result<ParsedBrokerFrame, BrokerError> {
    let value: Value = serde_json::from_str(raw)
        .map_err(|_| BrokerError::new(BrokerErrorCode::Malformed, "invalid broker frame JSON"))?;
    let Some(obj) = value.as_object() else {
        return Err(BrokerError::new(
            BrokerErrorCode::Malformed,
            "broker frame must be a JSON object",
        ));
    };
    match obj.get("v").and_then(Value::as_i64) {
        Some(v) if v != PREVIEW_BROKER_VERSION => {
            return Err(BrokerError::new(
                BrokerErrorCode::UnsupportedVersion,
                format!("unsupported preview broker version {v}"),
            ));
        }
        Some(_) => {}
        None => {
            return Err(BrokerError::new(
                BrokerErrorCode::Malformed,
                "broker frame missing integer v",
            ));
        }
    }
    let env: RawBrokerEnvelope = serde_json::from_value(value).map_err(|_| {
        BrokerError::new(
            BrokerErrorCode::Malformed,
            "malformed preview broker envelope",
        )
    })?;
    if env.id.is_empty() || env.id.chars().count() > MAX_ID_CHARS {
        return Err(BrokerError::new(
            BrokerErrorCode::Malformed,
            "broker frame id must be 1 to 64 characters",
        ));
    }
    if !PREVIEW_BROKER_MESSAGE_TYPES.contains(&env.kind.as_str()) {
        return Err(BrokerError::new(
            BrokerErrorCode::Malformed,
            "unknown preview broker frame type",
        ));
    }
    if !env.payload.is_object() {
        return Err(BrokerError::new(
            BrokerErrorCode::Malformed,
            "broker frame payload must be an object",
        ));
    }
    Ok(ParsedBrokerFrame {
        v: env.v,
        id: env.id,
        kind: env.kind,
        payload: env.payload,
    })
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// CDP methods whose parameters are checked before they run.
const GUARDED_CDP_METHODS: [&str; 3] = [
    "Page.navigate",
    "Target.createTarget",
    "Target.attachToTarget",
];

/// `None` when nothing has to change, also for malformed input, which the caller rejects.
fn scale_mouse_params(params_json: &str, scale: f64) -> Option<String> {
    if scale == 1.0 {
        return None;
    }
    let mut params: Value = serde_json::from_str(params_json).ok()?;
    for axis in ["x", "y"] {
        let value = params.get(axis)?.as_f64()?;
        params[axis] = json!(value * scale);
    }
    Some(params.to_string())
}

fn is_valid_cdp_method(method: &str) -> bool {
    let Some((domain, name)) = method.split_once('.') else {
        return false;
    };
    !domain.is_empty()
        && !name.is_empty()
        && !name.contains('.')
        && domain
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn is_forbidden_target_id(target_id: &str) -> bool {
    target_id.eq_ignore_ascii_case("main") || target_id.starts_with("main-")
}

#[derive(Debug, Clone)]
struct ActiveSession {
    session_handle: String,
    peer: BrokerPeer,
}

/// Authenticated single-owner broker guarding CDP access to the isolated `"preview"` target.
pub struct PreviewCdpBroker<V: PeerVerifier, B: CdpTransportBackend> {
    verifier: V,
    backend: B,
    target_id: String,
    expected_nonce: String,
    isolation_proof: IsolationProof,
    active_session: Mutex<Option<ActiveSession>>,
    event_tx: UnboundedSender<(String, String)>,
    event_rx: Mutex<Option<UnboundedReceiver<(String, String)>>>,
    events_subscribed: Mutex<bool>,
    /// CDP keyboard injections running now, so they are not mistaken for the user's keys.
    key_dispatch_depth: AtomicUsize,
    /// Prevents overlapping native CredUI dialogs for the same tab.
    prompt_in_flight: AtomicBool,
}

impl<V: PeerVerifier, B: CdpTransportBackend> PreviewCdpBroker<V, B> {
    pub fn new(
        verifier: V,
        backend: B,
        target_id: String,
        expected_nonce: String,
        isolation_proof: IsolationProof,
    ) -> Self {
        let (event_tx, event_rx) = unbounded_channel();
        Self {
            verifier,
            backend,
            target_id,
            expected_nonce,
            isolation_proof,
            active_session: Mutex::new(None),
            event_tx,
            event_rx: Mutex::new(Some(event_rx)),
            events_subscribed: Mutex::new(false),
            key_dispatch_depth: AtomicUsize::new(0),
            prompt_in_flight: AtomicBool::new(false),
        }
    }

    /// Events for the attached client, in order. The pipe server takes this once.
    fn take_event_receiver(&self) -> Option<UnboundedReceiver<(String, String)>> {
        self.event_rx.lock().ok().and_then(|mut guard| guard.take())
    }

    fn session_handle(&self) -> Option<String> {
        self.active_session
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|s| s.session_handle.clone()))
    }

    fn ensure_event_subscription(&self) -> Result<(), BrokerError> {
        let mut subscribed = self
            .events_subscribed
            .lock()
            .map_err(|_| BrokerError::new(BrokerErrorCode::Disconnected, "broker lock poisoned"))?;
        if !*subscribed {
            self.backend.subscribe_events(self.event_tx.clone())?;
            *subscribed = true;
        }
        Ok(())
    }

    /// Reports physical input on this tab to the attached client, only while an agent drives it.
    pub fn note_human_input(&self, kind: HumanInputKind) {
        if !crate::preview::agent_control_mode(&self.target_id).is_agent_driven()
            || (kind == HumanInputKind::Key && self.key_dispatch_depth.load(Ordering::SeqCst) > 0)
        {
            return;
        }
        let params = json!({ "kind": kind.as_str() }).to_string();
        let _ = self.event_tx.send((HUMAN_INPUT_EVENT.to_string(), params));
    }

    /// Tells the attached client that the user changed this tab's device.
    pub fn note_device_changed(&self) {
        if self.session_handle().is_some() {
            let event = (DEVICE_CHANGED_EVENT.to_string(), "{}".to_string());
            let _ = self.event_tx.send(event);
        }
    }

    /// Reads the tab's device.
    pub fn device(
        &self,
        peer: &BrokerPeer,
        target_id: &str,
        session_handle: &str,
    ) -> Result<DeviceSnapshot, BrokerError> {
        self.authorize(peer, target_id, session_handle)?;
        Ok(self.backend.device())
    }

    /// Changes the tab's device for the attached agent.
    pub fn set_device(
        &self,
        peer: &BrokerPeer,
        target_id: &str,
        session_handle: &str,
        device: Option<DeviceState>,
        expected_revision: Option<u64>,
    ) -> Result<DeviceSnapshot, BrokerError> {
        self.authorize(peer, target_id, session_handle)?;
        self.backend
            .set_device(device, expected_revision)
            .map_err(|error| match error {
                DeviceError::Invalid => {
                    BrokerError::new(BrokerErrorCode::Malformed, "device is out of range")
                }
                DeviceError::NotAgent => BrokerError::new(
                    BrokerErrorCode::AutomationBlocked,
                    "the user controls this tab",
                ),
                DeviceError::Failed => {
                    BrokerError::new(BrokerErrorCode::CdpFailed, "device emulation failed")
                }
            })
    }

    /// Checks isolation, peer, target and session for a request on an attached connection.
    fn authorize(
        &self,
        peer: &BrokerPeer,
        target_id: &str,
        session_handle: &str,
    ) -> Result<(), BrokerError> {
        self.ensure_isolation_proven()?;
        self.verifier.verify_peer(peer)?;
        self.validate_target_id(target_id)?;
        let guard = self
            .active_session
            .lock()
            .map_err(|_| BrokerError::new(BrokerErrorCode::Disconnected, "broker lock poisoned"))?;
        let Some(active) = guard.as_ref() else {
            return Err(BrokerError::new(
                BrokerErrorCode::Disconnected,
                "no active preview attachment",
            ));
        };
        if active.session_handle != session_handle || &active.peer != peer {
            return Err(BrokerError::new(
                BrokerErrorCode::UnauthorizedPeer,
                "session handle does not match attached peer",
            ));
        }
        Ok(())
    }

    /// Records who drives the tab. While that is an agent, page navigations are guarded against
    /// localhost pivots, the tab is not suspended and physical input is reported.
    pub fn set_control(
        &self,
        peer: &BrokerPeer,
        target_id: &str,
        session_handle: &str,
        mode: AgentControlMode,
        allowed_loopback: Vec<String>,
    ) -> Result<(), BrokerError> {
        self.ensure_isolation_proven()?;
        self.verifier.verify_peer(peer)?;
        self.validate_target_id(target_id)?;
        {
            let guard = self.active_session.lock().map_err(|_| {
                BrokerError::new(BrokerErrorCode::Disconnected, "broker lock poisoned")
            })?;
            let Some(active) = guard.as_ref() else {
                return Err(BrokerError::new(
                    BrokerErrorCode::Disconnected,
                    "no active preview attachment",
                ));
            };
            if active.session_handle != session_handle || &active.peer != peer {
                return Err(BrokerError::new(
                    BrokerErrorCode::UnauthorizedPeer,
                    "session handle does not match attached peer",
                ));
            }
            // Record control while holding `active_session` so a concurrent `drop_connection`
            // cannot be overwritten by a stale `set_control`.
            crate::preview::set_agent_control(&self.target_id, mode, allowed_loopback);
        }
        self.backend.control_changed(mode);
        Ok(())
    }

    /// Opens the native credential prompt; only while the engine holds the credential lease.
    pub fn prompt_credential(
        &self,
        peer: &BrokerPeer,
        target_id: &str,
        session_handle: &str,
        request: &BrowserCredentialPrompt,
    ) -> Result<BrowserCredentialStatus, BrokerError> {
        self.authorize(peer, target_id, session_handle)?;
        if !crate::native_key_prompt::is_valid_browser_credential_ref(&request.credential_ref) {
            return Err(BrokerError::new(
                BrokerErrorCode::Malformed,
                "invalid credentialRef",
            ));
        }
        if crate::preview::agent_control_mode(&self.target_id) != AgentControlMode::CredentialFill {
            return Err(BrokerError::new(
                BrokerErrorCode::AutomationBlocked,
                "no credential fill is in progress",
            ));
        }
        if self
            .prompt_in_flight
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err(BrokerError::new(
                BrokerErrorCode::AlreadyAttached,
                "a credential prompt is already open for this tab",
            ));
        }
        struct PromptGuard<'a>(&'a AtomicBool);
        impl Drop for PromptGuard<'_> {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let _guard = PromptGuard(&self.prompt_in_flight);
        Ok(self.backend.prompt_credential(request))
    }

    /// Returns true when an automation peer is currently attached to `target_id`.
    pub fn is_target_attached(&self, target_id: &str) -> bool {
        if target_id != self.target_id {
            return false;
        }
        self.active_session
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false)
    }

    fn ensure_isolation_proven(&self) -> Result<(), BrokerError> {
        match evaluate_isolation_verdict(&self.isolation_proof) {
            IsolationVerdict::Proven => Ok(()),
            IsolationVerdict::Blocked(reasons) => Err(BrokerError::new(
                BrokerErrorCode::AutomationBlocked,
                format!("preview automation blocked: {}", reasons.join(", ")),
            )),
        }
    }

    fn validate_target_id(&self, target_id: &str) -> Result<(), BrokerError> {
        if is_forbidden_target_id(target_id) {
            return Err(BrokerError::new(
                BrokerErrorCode::ForbiddenTarget,
                "cannot target trusted shell window",
            ));
        }
        if target_id != self.target_id {
            return Err(BrokerError::new(
                BrokerErrorCode::UnknownTarget,
                "unknown preview target handle",
            ));
        }
        Ok(())
    }

    /// Attaches one authenticated client session exclusively; rejects a second simultaneous attachment.
    pub fn attach(
        &self,
        peer: &BrokerPeer,
        target_id: &str,
        session_handle: &str,
        attach_nonce: &str,
    ) -> Result<(), BrokerError> {
        self.ensure_isolation_proven()?;
        self.verifier.verify_peer(peer)?;
        if attach_nonce.is_empty() || !constant_time_eq(attach_nonce, &self.expected_nonce) {
            return Err(BrokerError::new(
                BrokerErrorCode::UnauthorizedPeer,
                "invalid preview attach nonce",
            ));
        }
        self.validate_target_id(target_id)?;
        if session_handle.is_empty() || session_handle.len() > 64 {
            return Err(BrokerError::new(
                BrokerErrorCode::Malformed,
                "invalid session handle",
            ));
        }

        let mut guard = self
            .active_session
            .lock()
            .map_err(|_| BrokerError::new(BrokerErrorCode::Disconnected, "broker lock poisoned"))?;
        if guard.is_some() {
            return Err(BrokerError::new(
                BrokerErrorCode::AlreadyAttached,
                "preview target already has an active automation session",
            ));
        }
        *guard = Some(ActiveSession {
            session_handle: session_handle.to_string(),
            peer: peer.clone(),
        });
        Ok(())
    }

    /// Executes a filtered CDP method on the isolated target after verifying peer, handle and session.
    pub fn call_cdp(
        &self,
        peer: &BrokerPeer,
        target_id: &str,
        session_handle: &str,
        method: &str,
        params_json: &str,
    ) -> Result<String, BrokerError> {
        self.authorize(peer, target_id, session_handle)?;
        if !is_valid_cdp_method(method) {
            return Err(BrokerError::new(
                BrokerErrorCode::InvalidMethod,
                "invalid CDP method name",
            ));
        }
        if DEVICE_CDP_METHODS.contains(&method) {
            return Err(BrokerError::new(
                BrokerErrorCode::InvalidMethod,
                "device emulation goes through broker.device.set",
            ));
        }
        // Chromium takes mouse positions in pane pixels, agents send page pixels: a device that is
        // scaled down to fit would be clicked in the wrong place.
        let scaled = if method == "Input.dispatchMouseEvent" {
            scale_mouse_params(params_json, self.backend.device().effective_scale)
        } else {
            None
        };
        let params_json = scaled.as_deref().unwrap_or(params_json);
        // Only the guarded methods need their parameters; the others may carry a credential that
        // must not be copied into a `Value`.
        let parsed = if GUARDED_CDP_METHODS.contains(&method) {
            serde_json::from_str::<Value>(params_json)
        } else {
            serde_json::from_str::<serde::de::IgnoredAny>(params_json).map(|_| Value::Null)
        };
        let params = parsed.map_err(|_| {
            BrokerError::new(BrokerErrorCode::Malformed, "CDP paramsJson must be JSON")
        })?;
        self.guard_cdp_request(method, &params)?;

        // Automation-driven `Page.navigate` is an explicit (app-side) navigation,
        // so arm the mock-page navigation guard for it like `preview_navigate` does.
        let armed_navigation = if method == "Page.navigate" {
            params.get("url").and_then(Value::as_str).inspect(|url| {
                crate::preview::note_explicit_preview_navigation(&self.target_id, url);
            })
        } else {
            None
        };
        struct KeyDispatchGuard<'a>(&'a AtomicUsize);
        impl Drop for KeyDispatchGuard<'_> {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::SeqCst);
            }
        }
        let _key_guard = if method == "Input.dispatchKeyEvent" {
            self.key_dispatch_depth.fetch_add(1, Ordering::SeqCst);
            Some(KeyDispatchGuard(&self.key_dispatch_depth))
        } else {
            None
        };
        let called = self.backend.call_method(method, params_json);
        drop(_key_guard);
        let result_json = match called {
            Ok(json) => json,
            Err(err) => {
                if armed_navigation.is_some() {
                    crate::preview::clear_explicit_preview_navigation(&self.target_id);
                }
                return Err(err);
            }
        };
        if method == "Target.getTargets" {
            return self.filter_target_list(&result_json);
        }
        Ok(result_json)
    }

    fn guard_cdp_request(&self, method: &str, params: &Value) -> Result<(), BrokerError> {
        if GUARDED_CDP_METHODS.contains(&method) {
            if let Some(url) = params.get("url").and_then(Value::as_str) {
                if !is_allowed_preview_url(url)
                    || !crate::preview::agent_may_navigate(&self.target_id, url)
                {
                    return Err(BrokerError::new(
                        BrokerErrorCode::ForbiddenTarget,
                        "forbidden preview navigation URL",
                    ));
                }
            }
            if let Some(target) = params.get("targetId").and_then(Value::as_str) {
                if is_forbidden_target_id(target) || target != self.target_id {
                    return Err(BrokerError::new(
                        BrokerErrorCode::ForbiddenTarget,
                        "forbidden CDP target handle",
                    ));
                }
            }
        }
        Ok(())
    }

    fn filter_target_list(&self, raw_json: &str) -> Result<String, BrokerError> {
        let Ok(mut val) = serde_json::from_str::<Value>(raw_json) else {
            return Ok(raw_json.to_string());
        };
        if let Some(arr) = val.get_mut("targetInfos").and_then(Value::as_array_mut) {
            arr.retain(|entry| {
                let tid = entry
                    .get("targetId")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let url = entry.get("url").and_then(Value::as_str).unwrap_or_default();
                tid == self.target_id && !is_forbidden_target_id(tid) && is_allowed_preview_url(url)
            });
        }
        serde_json::to_string(&val)
            .map_err(|_| BrokerError::new(BrokerErrorCode::CdpFailed, "target filter failed"))
    }

    /// Cleanly detaches an active session, freeing the target for a future authorized attach.
    pub fn detach(
        &self,
        peer: &BrokerPeer,
        target_id: &str,
        session_handle: &str,
    ) -> Result<(), BrokerError> {
        self.verifier.verify_peer(peer)?;
        self.validate_target_id(target_id)?;
        let mut guard = self
            .active_session
            .lock()
            .map_err(|_| BrokerError::new(BrokerErrorCode::Disconnected, "broker lock poisoned"))?;
        let Some(active) = guard.as_ref() else {
            return Err(BrokerError::new(
                BrokerErrorCode::Disconnected,
                "no active preview attachment",
            ));
        };
        if active.session_handle != session_handle || &active.peer != peer {
            return Err(BrokerError::new(
                BrokerErrorCode::UnauthorizedPeer,
                "session handle does not match attached peer",
            ));
        }
        *guard = None;
        self.release_control();
        Ok(())
    }

    /// Nobody can drive the tab without a connection, so its guards must not outlive one.
    fn release_control(&self) {
        crate::preview::set_agent_control(&self.target_id, AgentControlMode::Idle, Vec::new());
        self.backend.control_changed(AgentControlMode::Idle);
    }

    /// Releases an exclusive session when the pipe drops unexpectedly.
    pub fn drop_connection(&self, session_handle: &str) {
        if let Ok(mut guard) = self.active_session.lock() {
            if guard
                .as_ref()
                .is_some_and(|s| s.session_handle == session_handle)
            {
                *guard = None;
                self.release_control();
            }
        }
    }
}

/// Verifies local same-user, same-session peers (and optional PID constraint).
pub struct SameUserPeerVerifier {
    pub expected_sid: String,
    pub expected_session_id: u32,
    pub expected_pid: Option<u32>,
}

impl PeerVerifier for SameUserPeerVerifier {
    fn verify_peer(&self, peer: &BrokerPeer) -> Result<(), BrokerError> {
        if !peer.local
            || peer.sid != self.expected_sid
            || peer.session_id != self.expected_session_id
        {
            return Err(BrokerError::new(
                BrokerErrorCode::UnauthorizedPeer,
                "peer SID/session mismatch",
            ));
        }
        if let Some(pid) = self.expected_pid {
            if peer.pid != pid {
                return Err(BrokerError::new(
                    BrokerErrorCode::UnauthorizedPeer,
                    "peer PID mismatch",
                ));
            }
        }
        Ok(())
    }
}

/// Resolves the current process's Windows terminal services session ID via `TokenSessionId`.
#[cfg(windows)]
pub fn current_process_session_id() -> Result<u32, BrokerError> {
    use std::ptr;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{GetTokenInformation, TokenSessionId, TOKEN_QUERY};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    let mut token: HANDLE = ptr::null_mut();
    // SAFETY: GetCurrentProcess returns pseudo-handle; OpenProcessToken writes token handle on success.
    let ok = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
    if ok == 0 {
        return Err(BrokerError::new(
            BrokerErrorCode::UnauthorizedPeer,
            "OpenProcessToken failed",
        ));
    }
    let mut session_id: u32 = 0;
    let mut returned: u32 = 0;
    // SAFETY: `session_id` is a valid mutable u32 matching TokenSessionId size.
    let info_ok = unsafe {
        GetTokenInformation(
            token,
            TokenSessionId,
            (&mut session_id as *mut u32).cast(),
            std::mem::size_of::<u32>() as u32,
            &mut returned,
        )
    };
    // SAFETY: CloseHandle releases the token handle opened above.
    unsafe {
        CloseHandle(token);
    }
    if info_ok == 0 {
        return Err(BrokerError::new(
            BrokerErrorCode::UnauthorizedPeer,
            "GetTokenInformation(TokenSessionId) failed",
        ));
    }
    Ok(session_id)
}

#[cfg(windows)]
fn resolve_pipe_peer(
    pipe: &tokio::net::windows::named_pipe::NamedPipeServer,
) -> Result<BrokerPeer, BrokerError> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::Pipes::{
        GetNamedPipeClientProcessId, GetNamedPipeClientSessionId,
    };

    let raw_handle = pipe.as_raw_handle() as HANDLE;
    let mut pid: u32 = 0;
    let mut session_id: u32 = 0;
    // SAFETY: `raw_handle` is a live connected NamedPipeServer handle; output pointers are valid u32s.
    let ok_pid = unsafe { GetNamedPipeClientProcessId(raw_handle, &mut pid) };
    // SAFETY: `raw_handle` is a live connected NamedPipeServer handle.
    let ok_sid = unsafe { GetNamedPipeClientSessionId(raw_handle, &mut session_id) };
    if ok_pid == 0 || ok_sid == 0 || pid == 0 {
        return Err(BrokerError::new(
            BrokerErrorCode::UnauthorizedPeer,
            "unable to query kernel named-pipe peer identity",
        ));
    }

    let sid = crate::user::process_user_sid(pid).map_err(|_| {
        BrokerError::new(
            BrokerErrorCode::UnauthorizedPeer,
            "unable to resolve peer process SID",
        )
    })?;
    Ok(BrokerPeer {
        local: true,
        pid,
        sid,
        session_id,
    })
}

fn error_reply(id: &str, err: BrokerError) -> String {
    let message: String = err.message.chars().take(512).collect();
    json!({
        "v": PREVIEW_BROKER_VERSION,
        "id": if id.is_empty() { "err-1" } else { id },
        "type": "broker.error",
        "payload": {
            "code": err.code.as_str(),
            "message": message,
        }
    })
    .to_string()
}

fn payload_str<'a>(
    obj: &'a serde_json::Map<String, Value>,
    key: &str,
) -> Result<&'a str, BrokerError> {
    obj.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| BrokerError::new(BrokerErrorCode::Malformed, format!("invalid {key}")))
}

/// Fields each inbound frame may carry besides `targetId` and `sessionHandle`.
fn extra_fields(kind: &str) -> Option<&'static [&'static str]> {
    match kind {
        "broker.attach" => Some(&["attachNonce"]),
        "broker.detach" => Some(&[]),
        "broker.cdp.call" => Some(&["method", "paramsJson"]),
        "broker.control.set" => Some(&["mode", "allowedLoopback"]),
        "broker.credential.prompt" => Some(&[
            "credentialRef",
            "origin",
            "fieldKind",
            "fieldLabel",
            "requester",
            "reason",
        ]),
        "broker.device.get" => Some(&[]),
        "broker.device.set" => Some(&["device", "expectedRevision"]),
        _ => None,
    }
}

/// Runs one parsed frame and returns its reply line. Blocks for as long as the operation takes.
fn dispatch_broker_frame<V: PeerVerifier, B: CdpTransportBackend>(
    broker: &PreviewCdpBroker<V, B>,
    peer: &BrokerPeer,
    frame: ParsedBrokerFrame,
) -> String {
    let id = frame.id.clone();
    run_broker_frame(broker, peer, frame).unwrap_or_else(|err| error_reply(&id, err))
}

fn run_broker_frame<V: PeerVerifier, B: CdpTransportBackend>(
    broker: &PreviewCdpBroker<V, B>,
    peer: &BrokerPeer,
    mut frame: ParsedBrokerFrame,
) -> Result<String, BrokerError> {
    let malformed = |message: &str| BrokerError::new(BrokerErrorCode::Malformed, message);
    let Some(extra) = extra_fields(&frame.kind) else {
        return Err(malformed("unsupported inbound broker message type"));
    };
    let Some(obj) = frame.payload.as_object_mut() else {
        return Err(malformed("invalid payload"));
    };
    if !obj
        .keys()
        .all(|k| matches!(k.as_str(), "targetId" | "sessionHandle") || extra.contains(&k.as_str()))
    {
        return Err(malformed("unexpected payload field"));
    }
    // May carry a credential being filled: wiped when this call ends, also on early returns.
    let params_json = match obj.remove("paramsJson") {
        Some(Value::String(raw)) => Zeroizing::new(raw),
        _ => Zeroizing::new(String::new()),
    };
    let target_id = payload_str(obj, "targetId")?;
    let session_handle = payload_str(obj, "sessionHandle")?;

    let (kind, extra_payload) = match frame.kind.as_str() {
        "broker.attach" => {
            broker.attach(
                peer,
                target_id,
                session_handle,
                payload_str(obj, "attachNonce")?,
            )?;
            if let Err(err) = broker.ensure_event_subscription() {
                // Without navigation and input events an agent would act on stale state.
                broker.drop_connection(session_handle);
                return Err(err);
            }
            ("broker.attach.ack", json!({ "isolationVerdict": "proven" }))
        }
        "broker.detach" => {
            broker.detach(peer, target_id, session_handle)?;
            ("broker.attach.ack", json!({ "isolationVerdict": "proven" }))
        }
        "broker.cdp.call" => {
            let result_json = broker.call_cdp(
                peer,
                target_id,
                session_handle,
                payload_str(obj, "method")?,
                &params_json,
            )?;
            ("broker.cdp.result", json!({ "resultJson": result_json }))
        }
        "broker.control.set" => {
            let mode = AgentControlMode::parse(payload_str(obj, "mode")?)
                .ok_or_else(|| malformed("invalid mode"))?;
            let loopback = obj
                .get("allowedLoopback")
                .and_then(Value::as_array)
                .filter(|list| list.len() <= MAX_LOOPBACK_ENTRIES)
                .and_then(|list| {
                    list.iter()
                        .map(|entry| entry.as_str().map(str::to_string))
                        .collect::<Option<Vec<_>>>()
                })
                .ok_or_else(|| malformed("invalid allowedLoopback"))?;
            broker.set_control(peer, target_id, session_handle, mode, loopback)?;
            ("broker.control.ack", json!({}))
        }
        "broker.device.get" => {
            let snapshot = broker.device(peer, target_id, session_handle)?;
            ("broker.device.state", json!(snapshot))
        }
        "broker.device.set" => {
            // `device` must be there: a missing one must not read as "remove the override".
            let device = obj
                .get("device")
                .and_then(|raw| serde_json::from_value::<Option<DeviceState>>(raw.clone()).ok())
                .ok_or_else(|| malformed("invalid device"))?;
            let expected = match obj.get("expectedRevision") {
                None => None,
                Some(raw) => Some(
                    raw.as_u64()
                        .ok_or_else(|| malformed("invalid expectedRevision"))?,
                ),
            };
            let snapshot = broker.set_device(peer, target_id, session_handle, device, expected)?;
            ("broker.device.state", json!(snapshot))
        }
        _ => {
            let request = BrowserCredentialPrompt {
                credential_ref: payload_str(obj, "credentialRef")?.to_string(),
                origin: payload_str(obj, "origin")?.to_string(),
                field_kind: payload_str(obj, "fieldKind")?.to_string(),
                field_label: payload_str(obj, "fieldLabel")?.to_string(),
                requester: payload_str(obj, "requester")?.to_string(),
                reason: payload_str(obj, "reason")?.to_string(),
            };
            let status =
                match broker.prompt_credential(peer, target_id, session_handle, &request)? {
                    BrowserCredentialStatus::Staged => "staged",
                    BrowserCredentialStatus::Canceled => "canceled",
                    BrowserCredentialStatus::Failed => "failed",
                };
            ("broker.credential.result", json!({ "status": status }))
        }
    };
    Ok(reply_frame(
        &frame.id,
        kind,
        target_id,
        session_handle,
        extra_payload,
    ))
}

fn reply_frame(
    id: &str,
    kind: &str,
    target_id: &str,
    session_handle: &str,
    mut payload: Value,
) -> String {
    payload["targetId"] = json!(target_id);
    payload["sessionHandle"] = json!(session_handle);
    json!({ "v": PREVIEW_BROKER_VERSION, "id": id, "type": kind, "payload": payload }).to_string()
}

const MAX_BROKER_LINE_BYTES: usize = 2 * 1024 * 1024;
const ATTACH_HANDSHAKE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

async fn read_bounded_line<R: tokio::io::AsyncBufRead + Unpin>(
    reader: &mut R,
    buf: &mut Vec<u8>,
) -> std::io::Result<Option<Zeroizing<String>>> {
    use tokio::io::AsyncBufReadExt;
    use zeroize::Zeroize;

    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            if buf.is_empty() {
                return Ok(None);
            }
            let raw = std::mem::take(buf);
            let out = match String::from_utf8(raw) {
                Ok(s) => Zeroizing::new(s),
                Err(e) => {
                    let mut bytes = e.into_bytes();
                    bytes.zeroize();
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        "invalid utf8",
                    ));
                }
            };
            return Ok(Some(out));
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            if buf.len() + pos > MAX_BROKER_LINE_BYTES {
                buf.zeroize();
                buf.clear();
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "broker line exceeds size limit",
                ));
            }
            buf.extend_from_slice(&available[..pos]);
            reader.consume(pos + 1);
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            let raw = std::mem::take(buf);
            let out = match String::from_utf8(raw) {
                Ok(s) => Zeroizing::new(s),
                Err(e) => {
                    let mut bytes = e.into_bytes();
                    bytes.zeroize();
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        "invalid utf8",
                    ));
                }
            };
            return Ok(Some(out));
        }
        let chunk_len = available.len();
        if buf.len() + chunk_len > MAX_BROKER_LINE_BYTES {
            buf.zeroize();
            buf.clear();
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "broker line exceeds size limit",
            ));
        }
        buf.extend_from_slice(available);
        reader.consume(chunk_len);
    }
}

/// Serves one connected client until it disconnects or `shutdown` fires.
///
/// Reading, writing and forwarding events never wait for a CDP call: calls run in order on one
/// blocking thread, control changes run in strict FIFO order on a separate blocking thread, and
/// the credential prompt runs beside them, so a takeover reaches the host even while a call hangs.
/// Events go out before any reply that is already queued.
async fn serve_connection<V, B, S>(
    broker: &Arc<PreviewCdpBroker<V, B>>,
    peer: BrokerPeer,
    stream: S,
    events: &mut UnboundedReceiver<(String, String)>,
    shutdown: &mut tokio::sync::oneshot::Receiver<()>,
) where
    V: PeerVerifier + 'static,
    B: CdpTransportBackend + 'static,
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite,
{
    use tokio::io::{AsyncWriteExt, BufReader};
    use zeroize::Zeroize;

    let (reader, mut writer) = tokio::io::split(stream);
    let mut reader = BufReader::new(reader);
    let mut line_buf = Vec::<u8>::new();
    let (out_tx, mut out_rx) = unbounded_channel::<String>();
    let (call_tx, call_rx) = std::sync::mpsc::channel::<ParsedBrokerFrame>();
    let (control_tx, control_rx) = std::sync::mpsc::channel::<ParsedBrokerFrame>();
    let closed = Arc::new(AtomicBool::new(false));
    let worker = {
        let (broker, peer, out_tx, closed) =
            (broker.clone(), peer.clone(), out_tx.clone(), closed.clone());
        tokio::task::spawn_blocking(move || {
            while let Ok(frame) = call_rx.recv() {
                if closed.load(Ordering::SeqCst) {
                    break;
                }
                let _ = out_tx.send(dispatch_broker_frame(&broker, &peer, frame));
            }
        })
    };
    let control_worker = {
        let (broker, peer, out_tx, closed) =
            (broker.clone(), peer.clone(), out_tx.clone(), closed.clone());
        tokio::task::spawn_blocking(move || {
            while let Ok(frame) = control_rx.recv() {
                if closed.load(Ordering::SeqCst) {
                    break;
                }
                let _ = out_tx.send(dispatch_broker_frame(&broker, &peer, frame));
            }
        })
    };
    let attach_deadline = tokio::time::sleep(ATTACH_HANDSHAKE_TIMEOUT);
    tokio::pin!(attach_deadline);
    let mut event_seq = 0u64;

    loop {
        let line = tokio::select! {
            biased;
            _ = &mut *shutdown => break,
            _ = &mut attach_deadline, if !broker.is_target_attached(&broker.target_id) => break,
            Some((method, params_json)) = events.recv() => {
                let Some(session_handle) = broker.session_handle() else {
                    continue;
                };
                event_seq += 1;
                reply_frame(
                    &format!("ev-{event_seq}"),
                    "broker.cdp.event",
                    &broker.target_id,
                    &session_handle,
                    json!({ "method": method, "paramsJson": params_json }),
                )
            }
            Some(reply) = out_rx.recv() => reply,
            read = read_bounded_line(&mut reader, &mut line_buf) => {
                let Ok(Some(line)) = read else { break };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                match parse_broker_frame(trimmed) {
                    Ok(frame) if frame.kind == "broker.control.set" => {
                        let _ = control_tx.send(frame);
                    }
                    Ok(frame) if frame.kind == "broker.credential.prompt" => {
                        let (broker, peer, out_tx, closed) =
                            (broker.clone(), peer.clone(), out_tx.clone(), closed.clone());
                        tokio::task::spawn_blocking(move || {
                            if closed.load(Ordering::SeqCst) {
                                return;
                            }
                            let _ = out_tx.send(dispatch_broker_frame(&broker, &peer, frame));
                        });
                    }
                    Ok(frame) => {
                        let _ = call_tx.send(frame);
                    }
                    Err(err) => {
                        let _ = out_tx.send(error_reply("err-1", err));
                    }
                }
                continue;
            }
        };
        if writer.write_all(line.as_bytes()).await.is_err()
            || writer.write_all(b"\n").await.is_err()
            || writer.flush().await.is_err()
        {
            break;
        }
    }

    line_buf.zeroize();
    closed.store(true, Ordering::SeqCst);
    drop(call_tx);
    drop(control_tx);
    // A call still running is bounded by the backend timeout; the next client waits for it.
    let _ = control_worker.await;
    let _ = worker.await;
    if let Some(session_handle) = broker.session_handle() {
        broker.drop_connection(&session_handle);
    }
}

/// First-instance Windows named-pipe server exposing the authenticated `PreviewCdpBroker`.
#[cfg(windows)]
pub struct Win32PipeBrokerServer {
    pipe_name: String,
    shutdown_tx: Option<tokio::sync::oneshot::Sender<()>>,
    task: Option<tokio::task::JoinHandle<()>>,
    is_attached_fn: Arc<dyn Fn(&str) -> bool + Send + Sync>,
}

#[cfg(windows)]
impl Win32PipeBrokerServer {
    pub async fn bind<V: PeerVerifier + 'static, B: CdpTransportBackend + 'static>(
        pipe_name: &str,
        broker: Arc<PreviewCdpBroker<V, B>>,
    ) -> Result<Self, BrokerError> {
        use tokio::net::windows::named_pipe::ServerOptions;

        let initial = ServerOptions::new()
            .first_pipe_instance(true)
            .reject_remote_clients(true)
            .max_instances(1)
            .create(pipe_name)
            .map_err(|err| {
                BrokerError::new(
                    BrokerErrorCode::AlreadyAttached,
                    format!("pipe broker endpoint unavailable: {err}"),
                )
            })?;

        let Some(mut events) = broker.take_event_receiver() else {
            return Err(BrokerError::new(
                BrokerErrorCode::AlreadyAttached,
                "broker is already served",
            ));
        };

        let owned_name = pipe_name.to_string();
        let loop_name = owned_name.clone();
        let (shutdown_tx, mut shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let attached_broker = Arc::clone(&broker);
        let is_attached_fn: Arc<dyn Fn(&str) -> bool + Send + Sync> =
            Arc::new(move |target_id: &str| attached_broker.is_target_attached(target_id));

        let task = tokio::spawn(async move {
            let mut current = Some(initial);
            loop {
                let server = match current.take() {
                    Some(s) => s,
                    None => {
                        let mut created = None;
                        for _ in 0..20 {
                            match ServerOptions::new()
                                .reject_remote_clients(true)
                                .max_instances(1)
                                .create(&loop_name)
                            {
                                Ok(s) => {
                                    created = Some(s);
                                    break;
                                }
                                Err(err)
                                    if err.kind() == std::io::ErrorKind::PermissionDenied
                                        || err.raw_os_error() == Some(231) =>
                                {
                                    tokio::select! {
                                        _ = &mut shutdown_rx => return,
                                        _ = tokio::time::sleep(std::time::Duration::from_millis(50)) => {}
                                    }
                                }
                                Err(_) => break,
                            }
                        }
                        let Some(s) = created else {
                            break;
                        };
                        s
                    }
                };

                tokio::select! {
                    _ = &mut shutdown_rx => {
                        drop(server);
                        break;
                    }
                    accept_res = server.connect() => {
                        if accept_res.is_err() {
                            drop(server);
                            break;
                        }
                        let peer = match resolve_pipe_peer(&server) {
                            Ok(p) => p,
                            Err(_) => {
                                drop(server);
                                continue;
                            }
                        };
                        serve_connection(&broker, peer, server, &mut events, &mut shutdown_rx).await;
                        if shutdown_rx.is_terminated() {
                            return;
                        }
                    }
                }
            }
        });

        Ok(Self {
            pipe_name: owned_name,
            shutdown_tx: Some(shutdown_tx),
            task: Some(task),
            is_attached_fn,
        })
    }

    pub fn pipe_name(&self) -> &str {
        &self.pipe_name
    }

    pub fn is_target_attached(&self, target_id: &str) -> bool {
        (self.is_attached_fn)(target_id)
    }

    pub async fn shutdown(mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::preview_device::{DeviceStore, DeviceWriter};
    use std::time::Duration;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, ReadHalf, WriteHalf};

    type EventSender = UnboundedSender<(String, String)>;

    /// Records calls. `Slow.call` and `Input.dispatchKeyEvent` wait for `release`.
    #[derive(Default)]
    struct FakeHost {
        calls: Mutex<Vec<String>>,
        modes: Mutex<Vec<AgentControlMode>>,
        prompts: Mutex<Vec<BrowserCredentialPrompt>>,
        events: Mutex<Option<EventSender>>,
        release: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
        fail_subscribe: bool,
        params: Mutex<Vec<String>>,
        devices: DeviceStore,
        target: std::sync::OnceLock<String>,
    }

    struct FakeBackend(Arc<FakeHost>);

    impl CdpTransportBackend for FakeBackend {
        fn call_method(&self, method: &str, params: &str) -> Result<String, BrokerError> {
            self.0.params.lock().unwrap().push(params.to_string());
            self.0.calls.lock().unwrap().push(method.to_string());
            if matches!(method, "Slow.call" | "Input.dispatchKeyEvent") {
                if let Some(release) = self.0.release.lock().unwrap().as_ref() {
                    let _ = release.recv_timeout(Duration::from_secs(5));
                }
            }
            if method == "Page.navigate" {
                // Chromium reports the commit before it answers the call.
                if let Some(tx) = self.0.events.lock().unwrap().as_ref() {
                    let _ = tx.send(("Page.frameNavigated".to_string(), "{}".to_string()));
                }
            }
            Ok("{}".to_string())
        }

        fn subscribe_events(&self, tx: EventSender) -> Result<(), BrokerError> {
            if self.0.fail_subscribe {
                return Err(BrokerError::new(BrokerErrorCode::CdpFailed, "no events"));
            }
            assert!(self.0.events.lock().unwrap().replace(tx).is_none());
            Ok(())
        }

        fn control_changed(&self, mode: AgentControlMode) {
            self.0.modes.lock().unwrap().push(mode);
        }

        fn prompt_credential(&self, request: &BrowserCredentialPrompt) -> BrowserCredentialStatus {
            self.0.prompts.lock().unwrap().push(request.clone());
            BrowserCredentialStatus::Staged
        }

        fn device(&self) -> DeviceSnapshot {
            self.0.devices.snapshot(self.0.target.get().unwrap())
        }

        fn set_device(
            &self,
            device: Option<DeviceState>,
            expected: Option<u64>,
        ) -> Result<DeviceSnapshot, DeviceError> {
            let call = |method: &str, params: &str| {
                self.call_method(method, params)
                    .map(drop)
                    .map_err(|err| err.to_string())
            };
            let tab = self.0.target.get().unwrap();
            self.0
                .devices
                .set(tab, device, DeviceWriter::Agent, expected, &call)
        }
    }

    struct AnyPeer;
    impl PeerVerifier for AnyPeer {
        fn verify_peer(&self, _peer: &BrokerPeer) -> Result<(), BrokerError> {
            Ok(())
        }
    }

    struct Client {
        target: String,
        host: Arc<FakeHost>,
        broker: Arc<PreviewCdpBroker<AnyPeer, FakeBackend>>,
        lines: tokio::io::Lines<BufReader<ReadHalf<DuplexStream>>>,
        writer: WriteHalf<DuplexStream>,
        server: tokio::task::JoinHandle<()>,
        _shutdown: tokio::sync::oneshot::Sender<()>,
    }

    impl Client {
        /// `target` must be unique per test: control state is process-wide and keyed by it.
        fn connect(target: &str, host: FakeHost) -> Self {
            host.target.set(target.to_string()).unwrap();
            let host = Arc::new(host);
            let broker = Arc::new(PreviewCdpBroker::new(
                AnyPeer,
                FakeBackend(host.clone()),
                target.to_string(),
                "nonce-12345678".to_string(),
                IsolationProof {
                    separate_user_data_dir: true,
                    zero_capabilities: true,
                    no_debug_port: true,
                    no_app_global_debug_flag: true,
                    brokered_pipe_only: true,
                },
            ));
            let (client, served) = tokio::io::duplex(64 * 1024);
            let (shutdown, mut shutdown_rx) = tokio::sync::oneshot::channel();
            let server = {
                let broker = broker.clone();
                tokio::spawn(async move {
                    let peer = BrokerPeer {
                        local: true,
                        pid: 1,
                        sid: "S-1".to_string(),
                        session_id: 1,
                    };
                    let mut events = broker.take_event_receiver().unwrap();
                    serve_connection(&broker, peer, served, &mut events, &mut shutdown_rx).await;
                })
            };
            let (reader, writer) = tokio::io::split(client);
            Self {
                target: target.to_string(),
                host,
                broker,
                lines: BufReader::new(reader).lines(),
                writer,
                server,
                _shutdown: shutdown,
            }
        }

        async fn send(&mut self, id: &str, kind: &str, mut payload: Value) {
            payload["targetId"] = json!(self.target);
            payload["sessionHandle"] = json!("sess-1");
            let frame = json!({ "v": 1, "id": id, "type": kind, "payload": payload });
            let line = format!("{frame}\n");
            self.writer.write_all(line.as_bytes()).await.unwrap();
        }

        async fn next(&mut self) -> Value {
            let line = tokio::time::timeout(Duration::from_secs(5), self.lines.next_line())
                .await
                .expect("frame in time")
                .unwrap()
                .expect("open connection");
            serde_json::from_str(&line).unwrap()
        }

        async fn request(&mut self, kind: &str, payload: Value) -> Value {
            self.send("r", kind, payload).await;
            self.next().await
        }

        async fn attach(&mut self) {
            let nonce = json!({ "attachNonce": "nonce-12345678" });
            let ack = self.request("broker.attach", nonce).await;
            assert_eq!(ack["type"], "broker.attach.ack");
        }

        async fn control(&mut self, mode: &str, loopback: &[&str]) {
            let payload = json!({ "mode": mode, "allowedLoopback": loopback });
            let ack = self.request("broker.control.set", payload).await;
            assert_eq!(ack["type"], "broker.control.ack", "{ack}");
        }

        async fn cdp(&mut self, method: &str, params: Value) -> Value {
            let payload = json!({ "method": method, "paramsJson": params.to_string() });
            self.request("broker.cdp.call", payload).await
        }
    }

    #[tokio::test]
    async fn events_reach_the_client_before_the_reply_they_preceded() {
        let mut client = Client::connect("preview-9001", FakeHost::default());
        client.attach().await;
        let event = client
            .cdp("Page.navigate", json!({ "url": "https://example.com/" }))
            .await;
        assert_eq!(event["type"], "broker.cdp.event");
        assert_eq!(event["payload"]["method"], "Page.frameNavigated");
        assert_eq!(event["payload"]["targetId"], "preview-9001");
        assert_eq!(client.next().await["type"], "broker.cdp.result");
    }

    #[tokio::test]
    async fn attach_fails_closed_without_events() {
        let host = FakeHost {
            fail_subscribe: true,
            ..Default::default()
        };
        let mut client = Client::connect("preview-9002", host);
        let nonce = json!({ "attachNonce": "nonce-12345678" });
        let reply = client.request("broker.attach", nonce).await;
        assert_eq!(reply["type"], "broker.error");
        assert!(!client.broker.is_target_attached("preview-9002"));
    }

    #[tokio::test]
    async fn control_changes_and_human_input_pass_a_hanging_call() {
        let (release, wait) = std::sync::mpsc::channel();
        let host = FakeHost {
            release: Mutex::new(Some(wait)),
            ..Default::default()
        };
        let mut client = Client::connect("preview-9003", host);
        client.attach().await;
        client.broker.note_human_input(HumanInputKind::Pointer);
        client.control("agent", &[]).await;
        let slow = json!({ "method": "Slow.call", "paramsJson": "{}" });
        client.send("slow", "broker.cdp.call", slow).await;
        client.broker.note_human_input(HumanInputKind::Pointer);
        // The press before the agent took the tab was not reported, so this is the only event.
        let event = client.next().await;
        assert_eq!(event["payload"]["method"], HUMAN_INPUT_EVENT);
        assert_eq!(event["payload"]["paramsJson"], r#"{"kind":"pointer"}"#);
        client.control("human_takeover", &[]).await;
        client.broker.note_human_input(HumanInputKind::Pointer);
        release.send(()).unwrap();
        let reply = client.next().await;
        assert_eq!(
            reply["id"], "slow",
            "no input event during a takeover: {reply}"
        );
        let modes = client.host.modes.lock().unwrap().clone();
        assert_eq!(
            modes,
            [AgentControlMode::Agent, AgentControlMode::HumanTakeover]
        );
    }

    #[tokio::test]
    async fn keys_are_ignored_only_while_the_agent_injects_one() {
        let (release, wait) = std::sync::mpsc::channel();
        let host = FakeHost {
            release: Mutex::new(Some(wait)),
            ..Default::default()
        };
        let mut client = Client::connect("preview-9004", host);
        client.attach().await;
        client.control("agent", &[]).await;
        let key = json!({ "method": "Input.dispatchKeyEvent", "paramsJson": "{}" });
        client.send("key", "broker.cdp.call", key).await;
        while client.host.calls.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        client.broker.note_human_input(HumanInputKind::Key);
        client.broker.note_human_input(HumanInputKind::Pointer);
        let event = client.next().await;
        assert_eq!(event["payload"]["paramsJson"], r#"{"kind":"pointer"}"#);
        release.send(()).unwrap();
        assert_eq!(client.next().await["id"], "key");
        client.broker.note_human_input(HumanInputKind::Key);
        assert_eq!(
            client.next().await["payload"]["paramsJson"],
            r#"{"kind":"key"}"#
        );
    }

    fn custom_device() -> Value {
        json!({
            "presetId": "custom", "labelKey": "preview.preset.custom",
            "viewportWidth": 400, "viewportHeight": 800, "deviceScaleFactor": 2,
            "userAgent": "", "orientation": "portrait", "hasTouch": true, "isMobile": false,
        })
    }

    #[tokio::test]
    async fn device_frames_share_one_revisioned_state_and_clicks_follow_its_scale() {
        let mut client = Client::connect("preview-9010", FakeHost::default());
        client.attach().await;
        client.control("agent", &[]).await;
        client.host.devices.note_pane("preview-9010", 400.0, 400.0);
        let set = json!({ "device": custom_device(), "expectedRevision": 0 });
        let reply = client.request("broker.device.set", set.clone()).await;
        assert_eq!(reply["type"], "broker.device.state", "{reply}");
        assert_eq!(reply["payload"]["effectiveScale"], 0.5);
        assert_eq!(reply["payload"]["accepted"], true);
        assert_eq!(client.host.calls.lock().unwrap().len(), 4);

        let stale = client.request("broker.device.set", set).await;
        assert_eq!(stale["payload"]["accepted"], false);
        let read = client.request("broker.device.get", json!({})).await;
        assert_eq!(read["payload"]["revision"], reply["payload"]["revision"]);

        let point = json!({ "type": "mousePressed", "x": 200, "y": 300.5 });
        client.cdp("Input.dispatchMouseEvent", point).await;
        let sent = client.host.params.lock().unwrap().last().cloned().unwrap();
        let sent: Value = serde_json::from_str(&sent).unwrap();
        assert_eq!((&sent["x"], &sent["y"]), (&json!(100.0), &json!(150.25)));
    }

    #[tokio::test]
    async fn device_writes_need_the_agent_and_the_device_frame() {
        let mut client = Client::connect("preview-9011", FakeHost::default());
        client.attach().await;
        for mode in ["human_takeover", "credential_fill"] {
            client.control(mode, &[]).await;
            let set = json!({ "device": custom_device() });
            let reply = client.request("broker.device.set", set).await;
            assert_eq!(reply["payload"]["code"], "automation_blocked");
        }
        client.control("agent", &[]).await;
        let missing = client.request("broker.device.set", json!({})).await;
        assert_eq!(missing["payload"]["code"], "malformed");
        for method in DEVICE_CDP_METHODS {
            let reply = client.cdp(method, json!({})).await;
            assert_eq!(reply["payload"]["code"], "invalid_method", "{method}");
        }
        assert!(client.host.calls.lock().unwrap().is_empty());
        client.broker.note_device_changed();
        let event = client.next().await;
        assert_eq!(event["payload"]["method"], DEVICE_CHANGED_EVENT);
    }

    #[tokio::test]
    async fn agent_navigation_to_an_untracked_local_port_never_reaches_cdp() {
        let mut client = Client::connect("preview-9005", FakeHost::default());
        client.attach().await;
        client.control("agent", &["localhost:5173"]).await;
        for url in ["http://localhost:9000/", "http://192.168.0.1/"] {
            let reply = client.cdp("Page.navigate", json!({ "url": url })).await;
            assert_eq!(reply["payload"]["code"], "forbidden_target");
        }
        assert!(client.host.calls.lock().unwrap().is_empty());
        client
            .cdp("Page.navigate", json!({ "url": "http://localhost:5173/" }))
            .await;
        assert_eq!(client.next().await["type"], "broker.cdp.result");
    }

    #[tokio::test]
    async fn the_credential_prompt_needs_the_credential_lease_and_returns_only_a_status() {
        let mut client = Client::connect("preview-9006", FakeHost::default());
        client.attach().await;
        let prompt = json!({
            "credentialRef": format!("browser:{}", "a".repeat(32)),
            "origin": "https://example.com",
            "fieldKind": "password",
            "fieldLabel": "Password",
            "requester": "claude-code",
            "reason": "sign in",
        });
        client.control("agent", &[]).await;
        let refused = client
            .request("broker.credential.prompt", prompt.clone())
            .await;
        assert_eq!(refused["payload"]["code"], "automation_blocked");
        assert!(client.host.prompts.lock().unwrap().is_empty());
        client.control("credential_fill", &[]).await;
        let reply = client.request("broker.credential.prompt", prompt).await;
        assert_eq!(
            reply["payload"],
            json!({ "status": "staged", "targetId": "preview-9006", "sessionHandle": "sess-1" })
        );
    }

    #[tokio::test]
    async fn a_lost_connection_releases_the_tab() {
        let mut client = Client::connect("preview-9007", FakeHost::default());
        client.attach().await;
        client.control("agent", &[]).await;
        let mode = || crate::preview::agent_control_mode("preview-9007");
        assert_eq!(mode(), AgentControlMode::Agent);
        let Client {
            server,
            broker,
            writer,
            lines,
            ..
        } = client;
        drop((writer, lines));
        server.await.unwrap();
        assert_eq!(mode(), AgentControlMode::Idle);
        assert!(!broker.is_target_attached("preview-9007"));
    }
}
