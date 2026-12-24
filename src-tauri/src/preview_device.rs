//! Device emulation state of every browser tab. This is the only writer of it: the toolbar
//! (`tab_set_device`) and agents (`broker.device.set`) both end up in [`DeviceStore::set`].

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use serde::{Deserialize, Serialize};

use crate::preview::{agent_control_mode, AgentControlMode};
use crate::preview_com::{device_emulation_calls, device_layout, mouse_touch_call, DeviceLayout};

/// Mirror of `DEVICE_STATE_CHANGED_EVENT` in `packages/shared/src/browser-device.ts`.
pub const DEVICE_STATE_CHANGED_EVENT: &str = "preview://device-state-changed";

/// Mirror of `RESPONSIVE_DEVICE_ID`: an override that follows the pane size.
pub const RESPONSIVE_DEVICE_ID: &str = "responsive";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceOrientation {
    Portrait,
    Landscape,
}

/// Mirror of `deviceStateSchema` in `packages/shared/src/browser-device.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeviceState {
    pub preset_id: String,
    pub label_key: String,
    pub viewport_width: u32,
    pub viewport_height: u32,
    pub device_scale_factor: f64,
    /// Empty keeps the browser's own user agent.
    pub user_agent: String,
    pub orientation: DeviceOrientation,
    pub has_touch: bool,
    pub is_mobile: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub certification_notice: Option<String>,
}

impl DeviceState {
    fn is_valid(&self) -> bool {
        let side = 160..=4320;
        (1..=64).contains(&self.preset_id.len())
            && (1..=128).contains(&self.label_key.len())
            && side.contains(&self.viewport_width)
            && side.contains(&self.viewport_height)
            && (0.5..=6.0).contains(&self.device_scale_factor)
            && self.user_agent.len() <= 512
            && self.user_agent.bytes().all(|b| (0x20..=0x7e).contains(&b))
            && self
                .certification_notice
                .as_deref()
                .is_none_or(|notice| notice == "emulated_not_real_device")
    }
}

/// A tab's live device. `accepted` is false when a guarded write lost to a newer one.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSnapshot {
    pub device: Option<DeviceState>,
    pub revision: u64,
    pub effective_scale: f64,
    pub accepted: bool,
}

impl DeviceSnapshot {
    /// A tab whose device nobody changed yet.
    pub fn none() -> Self {
        Self {
            device: None,
            revision: 0,
            effective_scale: 1.0,
            accepted: true,
        }
    }
}

/// Payload of [`DEVICE_STATE_CHANGED_EVENT`].
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStateChanged {
    pub tab_id: String,
    pub device: Option<DeviceState>,
    pub revision: u64,
    pub effective_scale: f64,
}

impl DeviceStateChanged {
    pub fn new(tab_id: &str, snapshot: &DeviceSnapshot) -> Self {
        Self {
            tab_id: tab_id.to_string(),
            device: snapshot.device.clone(),
            revision: snapshot.revision,
            effective_scale: snapshot.effective_scale,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceWriter {
    User,
    Agent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceError {
    /// The device is outside the accepted ranges.
    Invalid,
    /// The user holds the tab, so an agent may not change it.
    NotAgent,
    /// WebView2 refused a call; the previous device was put back.
    Failed,
}

impl DeviceError {
    pub fn code(self) -> &'static str {
        match self {
            Self::Invalid => "unsupported",
            Self::NotAgent => "automation_blocked",
            Self::Failed => "operation_failed",
        }
    }
}

/// Sends one CDP call to the tab. Blocks until it is answered.
pub type CdpCall<'a> = &'a dyn Fn(&str, &str) -> Result<(), String>;

struct Live {
    device: Option<DeviceState>,
    revision: u64,
    /// Last logical pane size that was not hidden or unmeasured.
    pane: Option<(f64, f64)>,
    layout: DeviceLayout,
}

struct DeviceTab {
    /// Held for a whole write, across its CDP calls. `true` while mouse input becomes touch.
    writer: Mutex<bool>,
    /// Never held across a CDP call, so reads and pane updates do not wait for one.
    live: Mutex<Live>,
    relayout_queued: AtomicBool,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// @primitive DeviceStore
///
/// @invariants
/// - Only writer of `Emulation.*` device overrides. Writes of one tab run one after another.
/// - `revision` grows on every accepted write and is never reused, also across tabs.
/// - A failed write puts the previous device back and keeps its revision.
/// - Fit scale and position come from the last real pane size; a hidden `0x0` pane is ignored.
/// - An agent write is refused while the user holds the tab, before any CDP call.
/// - Mouse input becomes touch only while no agent drives the tab.
///
/// @consumers `tab_set_device`, `tab_set_bounds`, `WebView2CdpBackend` (broker device frames)
#[derive(Default)]
pub struct DeviceStore {
    tabs: Mutex<HashMap<String, Arc<DeviceTab>>>,
    revisions: AtomicU64,
}

/// The process-wide store, keyed by webview label.
pub fn device_store() -> &'static DeviceStore {
    static STORE: OnceLock<DeviceStore> = OnceLock::new();
    STORE.get_or_init(DeviceStore::default)
}

impl DeviceStore {
    fn tab(&self, tab_id: &str) -> Arc<DeviceTab> {
        lock(&self.tabs)
            .entry(tab_id.to_string())
            .or_insert_with(|| {
                Arc::new(DeviceTab {
                    writer: Mutex::new(false),
                    live: Mutex::new(Live {
                        device: None,
                        revision: 0,
                        pane: None,
                        layout: DeviceLayout::NONE,
                    }),
                    relayout_queued: AtomicBool::new(false),
                })
            })
            .clone()
    }

    pub fn forget(&self, tab_id: &str) {
        lock(&self.tabs).remove(tab_id);
    }

    pub fn snapshot(&self, tab_id: &str) -> DeviceSnapshot {
        let existing = lock(&self.tabs).get(tab_id).cloned();
        match existing {
            Some(tab) => Self::read(&tab, true),
            None => DeviceSnapshot::none(),
        }
    }

    fn read(tab: &DeviceTab, accepted: bool) -> DeviceSnapshot {
        let live = lock(&tab.live);
        DeviceSnapshot {
            device: live.device.clone(),
            revision: live.revision,
            effective_scale: live.layout.scale,
            accepted,
        }
    }

    /// Applies `device`, or removes the override for `None`. With `expected`, does nothing and
    /// returns a snapshot that is not `accepted` when the live revision is another one.
    pub fn set(
        &self,
        tab_id: &str,
        device: Option<DeviceState>,
        writer: DeviceWriter,
        expected: Option<u64>,
        call: CdpCall<'_>,
    ) -> Result<DeviceSnapshot, DeviceError> {
        if device.as_ref().is_some_and(|d| !d.is_valid()) {
            return Err(DeviceError::Invalid);
        }
        let tab = self.tab(tab_id);
        let mut mouse_touch = lock(&tab.writer);
        if writer == DeviceWriter::Agent
            && matches!(
                agent_control_mode(tab_id),
                AgentControlMode::HumanTakeover | AgentControlMode::CredentialFill
            )
        {
            return Err(DeviceError::NotAgent);
        }
        let (previous, pane) = {
            let live = lock(&tab.live);
            if expected.is_some_and(|revision| revision != live.revision) {
                drop(live);
                return Ok(Self::read(&tab, false));
            }
            (live.device.clone(), live.pane)
        };
        let layout = device_layout(device.as_ref(), pane);
        if send_all(device.as_ref(), layout, call).is_err() {
            let before = device_layout(previous.as_ref(), pane);
            for (method, params) in device_emulation_calls(previous.as_ref(), before) {
                let _ = call(method, &params.to_string());
            }
            return Err(DeviceError::Failed);
        }
        {
            let mut live = lock(&tab.live);
            live.device = device;
            live.layout = layout;
            live.revision = self.revisions.fetch_add(1, Ordering::SeqCst) + 1;
        }
        Self::write_mouse_touch(tab_id, &tab, &mut mouse_touch, call);
        // The pane may have been resized while the calls ran.
        let _ = Self::write_layout(&tab, call);
        Ok(Self::read(&tab, true))
    }

    /// Remembers the pane size. True when the caller must run [`Self::relayout`] off this thread.
    pub fn note_pane(&self, tab_id: &str, width: f64, height: f64) -> bool {
        // The tab registry clamps a hidden pane to 1x1.
        if !(width > 1.0 && height > 1.0 && width.is_finite() && height.is_finite()) {
            return false;
        }
        let tab = self.tab(tab_id);
        let stale = {
            let mut live = lock(&tab.live);
            live.pane = Some((width, height));
            live.device.is_some() && device_layout(live.device.as_ref(), live.pane) != live.layout
        };
        stale && !tab.relayout_queued.swap(true, Ordering::SeqCst)
    }

    /// Fits the current device into the current pane. Keeps device and revision.
    pub fn relayout(&self, tab_id: &str, call: CdpCall<'_>) -> Result<(), DeviceError> {
        let tab = self.tab(tab_id);
        let _writer = lock(&tab.writer);
        // Cleared before the pane is read, so a later resize queues another run.
        tab.relayout_queued.store(false, Ordering::SeqCst);
        Self::write_layout(&tab, call)
    }

    /// Sends the whole current state again, e.g. after the tab was hidden or suspended.
    pub fn reassert(&self, tab_id: &str, call: CdpCall<'_>) -> Result<(), DeviceError> {
        let tab = self.tab(tab_id);
        let mut mouse_touch = lock(&tab.writer);
        let (device, pane) = {
            let live = lock(&tab.live);
            (live.device.clone(), live.pane)
        };
        if device.is_none() {
            return Ok(());
        }
        let layout = device_layout(device.as_ref(), pane);
        send_all(device.as_ref(), layout, call)?;
        lock(&tab.live).layout = layout;
        // What the tab kept is unknown, so send the wanted state even if it looks unchanged.
        *mouse_touch = !Self::wants_mouse_touch(tab_id, &tab);
        Self::write_mouse_touch(tab_id, &tab, &mut mouse_touch, call);
        Ok(())
    }

    /// Follows a change of who drives the tab: an agent's clicks must stay mouse clicks.
    pub fn control_changed(&self, tab_id: &str, call: CdpCall<'_>) {
        let existing = lock(&self.tabs).get(tab_id).cloned();
        let Some(tab) = existing else {
            return;
        };
        let mut mouse_touch = lock(&tab.writer);
        Self::write_mouse_touch(tab_id, &tab, &mut mouse_touch, call);
    }

    fn write_layout(tab: &DeviceTab, call: CdpCall<'_>) -> Result<(), DeviceError> {
        let (device, layout, applied) = {
            let live = lock(&tab.live);
            (
                live.device.clone(),
                device_layout(live.device.as_ref(), live.pane),
                live.layout,
            )
        };
        if device.is_none() || layout == applied {
            return Ok(());
        }
        let [(method, params), ..] = device_emulation_calls(device.as_ref(), layout);
        call(method, &params.to_string()).map_err(|_| DeviceError::Failed)?;
        lock(&tab.live).layout = layout;
        Ok(())
    }

    fn wants_mouse_touch(tab_id: &str, tab: &DeviceTab) -> bool {
        let touch = lock(&tab.live).device.as_ref().is_some_and(|d| d.has_touch);
        touch && !agent_control_mode(tab_id).is_agent_driven()
    }

    fn write_mouse_touch(tab_id: &str, tab: &DeviceTab, current: &mut bool, call: CdpCall<'_>) {
        let wanted = Self::wants_mouse_touch(tab_id, tab);
        if wanted == *current {
            return;
        }
        let (method, params) = mouse_touch_call(wanted);
        if call(method, &params.to_string()).is_ok() {
            *current = wanted;
        }
    }
}

fn send_all(
    device: Option<&DeviceState>,
    layout: DeviceLayout,
    call: CdpCall<'_>,
) -> Result<(), DeviceError> {
    for (method, params) in device_emulation_calls(device, layout) {
        call(method, &params.to_string()).map_err(|_| DeviceError::Failed)?;
    }
    Ok(())
}

/// WebView2 side of the store. Everything here blocks on CDP, so never call it on the UI thread.
#[cfg(windows)]
pub mod native {
    use super::*;
    use crate::preview::WebView2CdpBackend;
    use tauri::{Emitter, Manager};

    fn with_cdp<R>(webview: &tauri::Webview, run: impl FnOnce(CdpCall<'_>) -> R) -> R {
        let cdp = WebView2CdpBackend::new(webview.clone());
        run(&|method, params| cdp.call_devtools_protocol_method(method, params).map(drop))
    }

    /// Repaints the tab at its unchanged bounds.
    fn refresh(webview: &tauri::Webview) {
        crate::preview_tabs::force_webview_viewport_sync(webview);
        let app = webview.app_handle();
        let clip = app.try_state::<crate::TabRuntimeState>().and_then(|state| {
            let registry = state.registry.lock().ok()?;
            let record = registry.get(webview.label())?;
            Some((record.bounds, record.corner_radii))
        });
        if let Some((bounds, radii)) = clip {
            crate::preview_tabs::apply_preview_corner_clip(app, webview, bounds, radii);
        }
    }

    pub fn set(
        webview: &tauri::Webview,
        device: Option<DeviceState>,
        writer: DeviceWriter,
        expected: Option<u64>,
    ) -> Result<DeviceSnapshot, DeviceError> {
        let tab_id = webview.label();
        let snapshot = with_cdp(webview, |call| {
            device_store().set(tab_id, device, writer, expected, call)
        })?;
        if !snapshot.accepted {
            return Ok(snapshot);
        }
        refresh(webview);
        let app = webview.app_handle();
        match writer {
            DeviceWriter::User => crate::preview_agent::note_device_changed(app, tab_id),
            DeviceWriter::Agent if crate::preview_tabs::is_preview_tab_label(tab_id) => {
                let _ = app.emit_to(
                    crate::preview_events::TAB_EVENT_TARGET,
                    DEVICE_STATE_CHANGED_EVENT,
                    DeviceStateChanged::new(tab_id, &snapshot),
                );
            }
            DeviceWriter::Agent => {}
        }
        Ok(snapshot)
    }

    /// Remembers a pane size and refits the device in the background if that changes its layout.
    pub fn pane_changed(app: &tauri::AppHandle, tab_id: &str, width: f64, height: f64) {
        if !device_store().note_pane(tab_id, width, height) {
            return;
        }
        let (app, tab_id) = (app.clone(), tab_id.to_string());
        tauri::async_runtime::spawn_blocking(move || {
            let Some(webview) = app.get_webview(&tab_id) else {
                return;
            };
            if with_cdp(&webview, |call| device_store().relayout(&tab_id, call)).is_ok() {
                refresh(&webview);
            }
        });
    }

    pub fn reassert(webview: &tauri::Webview) {
        if device_store().snapshot(webview.label()).device.is_none() {
            return;
        }
        let webview = webview.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let done = with_cdp(&webview, |call| {
                device_store().reassert(webview.label(), call)
            });
            if done.is_ok() {
                refresh(&webview);
            }
        });
    }

    /// Returns at once: a control change must not wait for a CDP call that hangs.
    pub fn control_changed(webview: &tauri::Webview) {
        let webview = webview.clone();
        tauri::async_runtime::spawn_blocking(move || {
            with_cdp(&webview, |call| {
                device_store().control_changed(webview.label(), call);
            });
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::cell::RefCell;

    fn phone() -> DeviceState {
        serde_json::from_value(json!({
            "presetId": "mobile-iphone-emulated", "labelKey": "preview.preset.mobileIphone",
            "viewportWidth": 390, "viewportHeight": 844, "deviceScaleFactor": 3,
            "userAgent": "Phone", "orientation": "portrait", "hasTouch": true, "isMobile": true,
        }))
        .unwrap()
    }

    #[derive(Default)]
    struct Cdp {
        calls: RefCell<Vec<(String, Value)>>,
        fail_once: RefCell<Option<&'static str>>,
    }

    impl Cdp {
        fn call(&self, method: &str, params: &str) -> Result<(), String> {
            self.calls
                .borrow_mut()
                .push((method.to_string(), serde_json::from_str(params).unwrap()));
            if *self.fail_once.borrow() == Some(method) {
                self.fail_once.take();
                return Err("refused".to_string());
            }
            Ok(())
        }

        fn take(&self) -> Vec<(String, Value)> {
            self.calls.take()
        }

        fn methods(&self) -> Vec<String> {
            self.take().into_iter().map(|(method, _)| method).collect()
        }
    }

    const SEQUENCE: [&str; 4] = [
        "Emulation.setDeviceMetricsOverride",
        "Emulation.setPageScaleFactor",
        "Emulation.setTouchEmulationEnabled",
        "Emulation.setUserAgentOverride",
    ];
    const MOUSE_TOUCH: &str = "Emulation.setEmitTouchEventsForMouse";

    #[test]
    fn a_guarded_write_never_replaces_a_newer_choice() {
        let (store, cdp) = (DeviceStore::default(), Cdp::default());
        let call = |m: &str, p: &str| cdp.call(m, p);
        let set =
            |device, writer, expected| store.set("preview-801", device, writer, expected, &call);
        let first = set(Some(phone()), DeviceWriter::Agent, Some(0)).unwrap();
        let user = set(None, DeviceWriter::User, None).unwrap();
        assert!(user.revision > first.revision);
        cdp.take();
        let late = set(Some(phone()), DeviceWriter::Agent, Some(first.revision)).unwrap();
        assert_eq!(
            (late.accepted, late.device, late.revision),
            (false, None, user.revision)
        );
        assert!(cdp.take().is_empty());
        // Revisions are not reused by another tab, so a stale one can never match by accident.
        let other = store.set("preview-802", None, DeviceWriter::User, None, &call);
        assert!(other.unwrap().revision > user.revision);
    }

    #[test]
    fn a_failed_write_puts_the_previous_device_back() {
        let (store, cdp) = (DeviceStore::default(), Cdp::default());
        let call = |m: &str, p: &str| cdp.call(m, p);
        let user = DeviceWriter::User;
        let before = store
            .set("preview-803", Some(phone()), user, None, &call)
            .unwrap();
        cdp.take();
        cdp.fail_once
            .replace(Some("Emulation.setUserAgentOverride"));
        let failed = store.set("preview-803", None, user, None, &call);
        assert_eq!(failed, Err(DeviceError::Failed));
        assert_eq!(store.snapshot("preview-803"), before);
        let calls = cdp.take();
        assert_eq!(calls.len(), 8);
        assert_eq!(calls[4].1["width"], 390);
        assert_eq!(calls[7].1["userAgent"], "Phone");
    }

    #[test]
    fn agents_are_refused_without_a_call_while_the_user_holds_the_tab() {
        let (store, cdp) = (DeviceStore::default(), Cdp::default());
        let call = |m: &str, p: &str| cdp.call(m, p);
        let tab = "preview-804";
        for mode in [
            AgentControlMode::HumanTakeover,
            AgentControlMode::CredentialFill,
        ] {
            crate::preview::set_agent_control(tab, mode, Vec::new());
            let refused = store.set(tab, Some(phone()), DeviceWriter::Agent, None, &call);
            assert_eq!(refused, Err(DeviceError::NotAgent));
        }
        assert!(cdp.take().is_empty());
        assert!(store
            .set(tab, Some(phone()), DeviceWriter::User, None, &call)
            .is_ok());
        crate::preview::set_agent_control(tab, AgentControlMode::Idle, Vec::new());
    }

    #[test]
    fn mouse_becomes_touch_only_while_no_agent_drives() {
        let (store, cdp) = (DeviceStore::default(), Cdp::default());
        let call = |m: &str, p: &str| cdp.call(m, p);
        let tab = "preview-805";
        store
            .set(tab, Some(phone()), DeviceWriter::User, None, &call)
            .unwrap();
        assert_eq!(cdp.methods()[4..], [MOUSE_TOUCH]);
        let drive = |mode| {
            crate::preview::set_agent_control(tab, mode, Vec::new());
            store.control_changed(tab, &call);
        };
        drive(AgentControlMode::Agent);
        assert_eq!(
            cdp.take(),
            [(MOUSE_TOUCH.to_string(), json!({ "enabled": false }))]
        );
        // The agent's own writes are exactly the four calls.
        store
            .set(tab, Some(phone()), DeviceWriter::Agent, None, &call)
            .unwrap();
        assert_eq!(cdp.methods(), SEQUENCE);
        drive(AgentControlMode::Idle);
        let on = json!({ "enabled": true, "configuration": "mobile" });
        assert_eq!(cdp.take(), [(MOUSE_TOUCH.to_string(), on)]);
    }

    #[test]
    fn a_reassert_turns_mouse_touch_off_for_an_agent_that_just_took_the_tab() {
        let (store, cdp) = (DeviceStore::default(), Cdp::default());
        let call = |m: &str, p: &str| cdp.call(m, p);
        let tab = "preview-808";
        store
            .set(tab, Some(phone()), DeviceWriter::User, None, &call)
            .unwrap();
        cdp.take();
        // The mode is recorded first; its own `control_changed` run comes after the reassert.
        crate::preview::set_agent_control(tab, AgentControlMode::Agent, Vec::new());
        store.reassert(tab, &call).unwrap();
        store.control_changed(tab, &call);
        let off = (MOUSE_TOUCH.to_string(), json!({ "enabled": false }));
        assert_eq!(cdp.take()[4..], [off]);
        crate::preview::set_agent_control(tab, AgentControlMode::Idle, Vec::new());
    }

    #[test]
    fn a_resize_refits_the_metrics_only_and_a_hidden_pane_is_ignored() {
        let (store, cdp) = (DeviceStore::default(), Cdp::default());
        let call = |m: &str, p: &str| cdp.call(m, p);
        let tab = "preview-806";
        assert!(!store.note_pane(tab, 420.0, 844.0));
        let set = store
            .set(tab, Some(phone()), DeviceWriter::User, None, &call)
            .unwrap();
        assert_eq!(set.effective_scale, 1.0);
        cdp.take();
        for (w, h) in [(0.0, 0.0), (1.0, 1.0), (f64::NAN, 600.0), (420.0, 844.0)] {
            assert!(!store.note_pane(tab, w, h));
        }
        assert!(store.note_pane(tab, 195.0, 844.0));
        assert!(
            !store.note_pane(tab, 195.0, 800.0),
            "one run is queued already"
        );
        store.relayout(tab, &call).unwrap();
        let calls = cdp.take();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, SEQUENCE[0]);
        assert_eq!(
            (&calls[0].1["scale"], &calls[0].1["positionY"]),
            (&json!(0.5), &json!(189))
        );
        let after = store.snapshot(tab);
        assert_eq!((after.revision, after.effective_scale), (set.revision, 0.5));
        store.reassert(tab, &call).unwrap();
        assert_eq!(cdp.methods()[..4], SEQUENCE);
    }

    #[test]
    fn out_of_range_devices_and_header_injection_are_refused() {
        let (store, cdp) = (DeviceStore::default(), Cdp::default());
        let call = |m: &str, p: &str| cdp.call(m, p);
        let bad: [fn(&mut DeviceState); 4] = [
            |d| d.viewport_width = 0,
            |d| d.viewport_height = 4321,
            |d| d.device_scale_factor = f64::NAN,
            |d| d.user_agent = "a\r\nX: y".to_string(),
        ];
        for change in bad {
            let mut device = phone();
            change(&mut device);
            let result = store.set("preview-807", Some(device), DeviceWriter::User, None, &call);
            assert_eq!(result, Err(DeviceError::Invalid));
        }
        assert!(cdp.take().is_empty());
    }
}
