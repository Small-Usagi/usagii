use super::{
    normalize_rect, AccessibilityPlatform, PixelContainer, PixelEdges, UiaActionKind, UiaActionRequest, UiaActionResult,
    UiaNode, UiaSnapshot, MAX_UIA_DEPTH, MAX_UIA_NODES,
};
use super::worker::PatientWorker;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::Duration;
use windows::core::{Interface, BSTR, HRESULT};
use windows::Win32::Foundation::{HWND, RECT, RPC_E_CHANGED_MODE};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, CUIAutomation8, IUIAutomation, IUIAutomation2, IUIAutomationElement, IUIAutomationInvokePattern,
    IUIAutomationExpandCollapsePattern, IUIAutomationLegacyIAccessiblePattern,
    IUIAutomationSelectionItemPattern, IUIAutomationTextPattern, IUIAutomationTogglePattern,
    IUIAutomationTreeWalker, IUIAutomationValuePattern, TreeScope_Descendants, UIA_ButtonControlTypeId,
    UIA_CheckBoxControlTypeId, UIA_ComboBoxControlTypeId, UIA_CONTROLTYPE_ID,
    UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_ExpandCollapsePatternId,
    UIA_IsPasswordPropertyId, UIA_LegacyIAccessiblePatternId, UIA_SelectionItemPatternId,
    UIA_TextPatternId, UIA_TogglePatternId, UIA_HyperlinkControlTypeId, UIA_InvokePatternId,
    UIA_ListItemControlTypeId, UIA_MenuItemControlTypeId, UIA_RadioButtonControlTypeId,
    UIA_SliderControlTypeId, UIA_SplitButtonControlTypeId, UIA_TabItemControlTypeId,
    UIA_TreeItemControlTypeId, UIA_PATTERN_ID, UIA_ValuePatternId,
};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowRect, IsWindow, IsWindowVisible,
};

/// Longest field or document text in a snapshot.
const MAX_VALUE_CHARS: usize = 4_000;
const MAX_NAME_CHARS: usize = 500;

/// How many looks stay usable, over all windows and chats.
const MAX_SNAPSHOTS: usize = 8;
/// How long another program may take to answer.
const LOOK_LIMIT: Duration = Duration::from_secs(20);
const PASSWORDS_LIMIT: Duration = Duration::from_secs(5);
const ACT_LIMIT: Duration = Duration::from_secs(10);
const UIA_E_TIMEOUT: HRESULT = HRESULT(0x8013_1505_u32 as i32);
/// For one question to one program, in milliseconds.
const ONE_ANSWER_MS: u32 = 3_000;

/// An element as it was when the agent looked. Lists reuse their elements for other rows, so what it says counts too.
struct SeenElement {
    element: IUIAutomationElement,
    automation_id: Option<String>,
    name: String,
    control_type: &'static str,
}

impl SeenElement {
    fn is_same(&self) -> bool {
        unsafe { self.element.CurrentControlType() }.is_ok_and(|id| control_type_info(id).0 == self.control_type)
            && name_of(&self.element) == self.name
            && automation_id_of(&self.element) == self.automation_id
    }
}

struct Snapshot {
    generation: u64,
    window_hwnd: isize,
    elements: Vec<SeenElement>,
}

/// What the worker's thread keeps.
#[derive(Default)]
struct Uia {
    client: Option<IUIAutomation>,
    snapshots: VecDeque<Snapshot>,
}

impl Uia {
    fn client(&mut self) -> Result<IUIAutomation, String> {
        if let Some(client) = &self.client {
            return Ok(client.clone());
        }
        let client = create_uia()?;
        self.client = Some(client.clone());
        Ok(client)
    }

    /// The element the agent means, if it is still the same one.
    fn find(&self, request: &UiaActionRequest) -> Result<IUIAutomationElement, String> {
        let stale = |why: &str| format!("stale_ref: {why}");
        let snapshot = self
            .snapshots
            .iter()
            .find(|snapshot| snapshot.generation == request.generation)
            .ok_or_else(|| stale("the window was not looked at, or too long ago"))?;
        if request.window_hwnd.is_some_and(|hwnd| hwnd != snapshot.window_hwnd) {
            return Err(stale("another window"));
        }
        let seen = request
            .ref_id
            .strip_prefix("uia-")
            .and_then(|index| index.parse::<usize>().ok())
            .and_then(|index| snapshot.elements.get(index))
            .ok_or_else(|| stale("unknown id"))?;
        if !seen.is_same() {
            return Err(stale("the element changed"));
        }
        Ok(seen.element.clone())
    }
}

pub struct WindowsUiaPlatform {
    next_generation: AtomicU64,
    worker: PatientWorker<Uia>,
}

impl WindowsUiaPlatform {
    pub fn global() -> &'static Self {
        static INSTANCE: OnceLock<WindowsUiaPlatform> = OnceLock::new();
        INSTANCE.get_or_init(|| Self {
            next_generation: AtomicU64::new(1),
            worker: PatientWorker::new(Uia::default),
        })
    }
}

fn name_of(el: &IUIAutomationElement) -> String {
    unsafe { el.CurrentName() }.map(|b| b.to_string()).unwrap_or_default()
}

fn automation_id_of(el: &IUIAutomationElement) -> Option<String> {
    unsafe { el.CurrentAutomationId() }.ok().map(|b| b.to_string()).filter(|s| !s.is_empty())
}

fn ensure_com_initialized() -> Result<(), String> {
    let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    if hr.is_ok() || hr == RPC_E_CHANGED_MODE {
        Ok(())
    } else {
        Err(format!("uia_com_init_failed: 0x{:08x}", hr.0 as u32))
    }
}

fn create_uia() -> Result<IUIAutomation, String> {
    ensure_com_initialized()?;
    let newer: windows::core::Result<IUIAutomation2> =
        unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) };
    if let Ok(client) = newer {
        unsafe {
            let _ = client.SetConnectionTimeout(ONE_ANSWER_MS);
            let _ = client.SetTransactionTimeout(ONE_ANSWER_MS);
        }
        if let Ok(client) = client.cast() {
            return Ok(client);
        }
    }
    unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }
        .map_err(|err| format!("uia_create_instance_failed: {err}"))
}

fn control_type_info(ct: UIA_CONTROLTYPE_ID) -> (&'static str, bool) {
    if ct == UIA_ButtonControlTypeId {
        ("Button", true)
    } else if ct == UIA_EditControlTypeId {
        ("Edit", true)
    } else if ct == UIA_DocumentControlTypeId {
        ("Document", true)
    } else if ct == UIA_CheckBoxControlTypeId {
        ("CheckBox", true)
    } else if ct == UIA_RadioButtonControlTypeId {
        ("RadioButton", true)
    } else if ct == UIA_ComboBoxControlTypeId {
        ("ComboBox", true)
    } else if ct == UIA_MenuItemControlTypeId {
        ("MenuItem", true)
    } else if ct == UIA_TabItemControlTypeId {
        ("TabItem", true)
    } else if ct == UIA_HyperlinkControlTypeId {
        ("Hyperlink", true)
    } else if ct == UIA_ListItemControlTypeId {
        ("ListItem", true)
    } else if ct == UIA_TreeItemControlTypeId {
        ("TreeItem", true)
    } else if ct == UIA_SliderControlTypeId {
        ("Slider", true)
    } else if ct == UIA_SplitButtonControlTypeId {
        ("SplitButton", true)
    } else {
        ("Element", false)
    }
}

fn resolve_target_hwnd(window_id: Option<&str>) -> Result<HWND, String> {
    if let Some(raw) = window_id {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let parsed = if let Some(hex) = trimmed.strip_prefix("0x") {
                isize::from_str_radix(hex, 16)
            } else {
                trimmed.parse::<isize>()
            }
            .map_err(|_| format!("invalid_window_id: {trimmed}"))?;
            if parsed <= 0 {
                return Err(format!("invalid_window_id: {trimmed}"));
            }
            let hwnd = HWND(parsed as *mut core::ffi::c_void);
            if !unsafe { IsWindow(Some(hwnd)) }.as_bool()
                || !unsafe { IsWindowVisible(hwnd) }.as_bool()
            {
                return Err(format!("invalid_window_id: {trimmed} is not a visible window"));
            }
            return Ok(hwnd);
        }
    }
    let fg = unsafe { GetForegroundWindow() };
    if fg.0.is_null() {
        return Err("no_foreground_window".to_string());
    }
    Ok(fg)
}

fn pattern<T: Interface>(el: &IUIAutomationElement, id: UIA_PATTERN_ID) -> Option<T> {
    unsafe { el.GetCurrentPattern(id) }.ok()?.cast().ok()
}

fn shorten(text: String, max: usize) -> String {
    if text.chars().count() <= max {
        return text;
    }
    text.chars().take(max).chain(['…']).collect()
}

/// Whether a box is ticked, or an entry is the chosen one.
fn read_state(el: &IUIAutomationElement, control_type: &str) -> Option<String> {
    let state = match control_type {
        "CheckBox" => {
            let toggle: IUIAutomationTogglePattern = pattern(el, UIA_TogglePatternId)?;
            match unsafe { toggle.CurrentToggleState() }.ok()?.0 {
                0 => "off",
                1 => "on",
                _ => "partly on",
            }
        }
        "RadioButton" | "TabItem" | "ListItem" | "TreeItem" => {
            let item: IUIAutomationSelectionItemPattern = pattern(el, UIA_SelectionItemPatternId)?;
            unsafe { item.CurrentIsSelected() }.ok()?.as_bool().then_some("selected")?
        }
        _ => return None,
    };
    Some(state.to_string())
}

/// What is in a field, or the text of a document. Never called for a password field.
fn read_value(el: &IUIAutomationElement, control_type: &str) -> Option<String> {
    let value = pattern::<IUIAutomationValuePattern>(el, UIA_ValuePatternId)
        .and_then(|value| unsafe { value.CurrentValue() }.ok())
        .map(|text| text.to_string())
        .filter(|text| !text.is_empty());
    let text = value.or_else(|| {
        if control_type != "Document" && control_type != "Edit" {
            return None;
        }
        let text: IUIAutomationTextPattern = pattern(el, UIA_TextPatternId)?;
        let all = unsafe { text.DocumentRange().ok()?.GetText(MAX_VALUE_CHARS as i32 + 1) }.ok()?;
        Some(all.to_string()).filter(|text| !text.is_empty())
    })?;
    Some(shorten(text, MAX_VALUE_CHARS))
}

/// Where a window's password fields are on the screen: left, top, right, bottom.
pub fn password_rects(hwnd: isize) -> Result<Vec<(i32, i32, i32, i32)>, String> {
    WindowsUiaPlatform::global().worker.run(PASSWORDS_LIMIT, move |state| find_passwords(&state.client()?, hwnd))
}

fn find_passwords(uia: &IUIAutomation, hwnd: isize) -> Result<Vec<(i32, i32, i32, i32)>, String> {
    let failed = |err: windows::core::Error| format!("uia_passwords_failed: {err}");
    unsafe {
        let root = uia.ElementFromHandle(HWND(hwnd as *mut core::ffi::c_void)).map_err(failed)?;
        let wanted = uia
            .CreatePropertyCondition(UIA_IsPasswordPropertyId, &VARIANT::from(true))
            .map_err(failed)?;
        let found = root.FindAll(TreeScope_Descendants, &wanted).map_err(failed)?;
        (0..found.Length().map_err(failed)?)
            .map(|index| {
                let rect = found.GetElement(index)?.CurrentBoundingRectangle()?;
                Ok((rect.left, rect.top, rect.right, rect.bottom))
            })
            .collect::<windows::core::Result<_>>()
            .map_err(failed)
    }
}

/// Presses a button, flips a check box, picks a list entry or opens a menu, whichever the element knows.
fn press(el: &IUIAutomationElement) -> Result<(), String> {
    let done = if let Some(button) = pattern::<IUIAutomationInvokePattern>(el, UIA_InvokePatternId) {
        unsafe { button.Invoke() }
    } else if let Some(toggle) = pattern::<IUIAutomationTogglePattern>(el, UIA_TogglePatternId) {
        unsafe { toggle.Toggle() }
    } else if let Some(item) =
        pattern::<IUIAutomationSelectionItemPattern>(el, UIA_SelectionItemPatternId)
    {
        unsafe { item.Select() }
    } else if let Some(menu) =
        pattern::<IUIAutomationExpandCollapsePattern>(el, UIA_ExpandCollapsePatternId)
    {
        unsafe { menu.Expand() }
    } else if let Some(old) =
        pattern::<IUIAutomationLegacyIAccessiblePattern>(el, UIA_LegacyIAccessiblePatternId)
    {
        unsafe { old.DoDefaultAction() }
    } else {
        return Err("uia_invoke_pattern_unavailable".to_string());
    };
    done.map_err(|err| uia_err("uia_invoke_failed", err))
}

fn uia_err(label: &str, err: windows::core::Error) -> String {
    if err.code() == UIA_E_TIMEOUT { "uia_timeout".to_string() } else { format!("{label}: {err}") }
}

struct WalkContext<'a> {
    walker: &'a IUIAutomationTreeWalker,
    deadline: std::time::Instant,
    origin_x: f64,
    origin_y: f64,
    container_w: f64,
    container_h: f64,
    nodes: Vec<UiaNode>,
    elements: Vec<SeenElement>,
    truncated: bool,
}

fn walk_element(ctx: &mut WalkContext<'_>, el: &IUIAutomationElement, depth: usize) {
    if ctx.nodes.len() >= MAX_UIA_NODES || depth > MAX_UIA_DEPTH || std::time::Instant::now() >= ctx.deadline {
        ctx.truncated = true;
        return;
    }

    let name = name_of(el);
    let automation_id = automation_id_of(el);
    let ct_id = unsafe { el.CurrentControlType() }.unwrap_or(UIA_CONTROLTYPE_ID(0));
    let (control_type, interactive) = control_type_info(ct_id);
    // Unknown counts as a password.
    let password = unsafe { el.CurrentIsPassword() }.map_or(true, |is| is.as_bool());
    let value = if password { None } else { read_state(el, control_type).or_else(|| read_value(el, control_type)) };
    let rect = unsafe { el.CurrentBoundingRectangle() }.unwrap_or(RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    });

    let ref_id = format!("uia-{}", ctx.nodes.len());
    ctx.elements.push(SeenElement {
        element: el.clone(),
        automation_id: automation_id.clone(),
        name: name.clone(),
        control_type,
    });
    ctx.nodes.push(UiaNode {
        ref_id,
        name: shorten(name, MAX_NAME_CHARS),
        password,
        control_type: control_type.to_string(),
        automation_id,
        value,
        depth,
        interactive,
        bounds: normalize_rect(
            PixelEdges {
                left: rect.left as f64,
                top: rect.top as f64,
                right: rect.right as f64,
                bottom: rect.bottom as f64,
            },
            PixelContainer {
                origin_x: ctx.origin_x,
                origin_y: ctx.origin_y,
                width: ctx.container_w,
                height: ctx.container_h,
            },
        ),
    });

    if depth == MAX_UIA_DEPTH {
        ctx.truncated = true;
        return;
    }

    let mut child = unsafe { ctx.walker.GetFirstChildElement(el) }.ok();
    while let Some(current) = child {
        if ctx.nodes.len() >= MAX_UIA_NODES || std::time::Instant::now() >= ctx.deadline {
            ctx.truncated = true;
            break;
        }
        walk_element(ctx, &current, depth + 1);
        child = unsafe { ctx.walker.GetNextSiblingElement(&current) }.ok();
    }
}

fn read_window(uia: &IUIAutomation, hwnd: HWND, generation: u64) -> Result<(UiaSnapshot, Snapshot), String> {
    let root = unsafe { uia.ElementFromHandle(hwnd) }
        .map_err(|err| format!("uia_element_from_handle_failed: {err}"))?;
    let walker = unsafe { uia.ControlViewWalker() }
        .map_err(|err| format!("uia_control_walker_failed: {err}"))?;
    let mut win_rect = RECT::default();
    unsafe { GetWindowRect(hwnd, &mut win_rect) }
        .map_err(|err| format!("uia_window_rect_failed: {err}"))?;
    let mut ctx = WalkContext {
        walker: &walker,
        deadline: std::time::Instant::now() + LOOK_LIMIT,
        origin_x: win_rect.left as f64,
        origin_y: win_rect.top as f64,
        container_w: (win_rect.right - win_rect.left) as f64,
        container_h: (win_rect.bottom - win_rect.top) as f64,
        nodes: Vec::new(),
        elements: Vec::new(),
        truncated: false,
    };
    walk_element(&mut ctx, &root, 0);
    let window_hwnd = hwnd.0 as isize;
    let answer = UiaSnapshot {
        generation,
        window_title: name_of(&root),
        window_id: format!("0x{window_hwnd:x}"),
        truncated: ctx.truncated,
        nodes: ctx.nodes,
    };
    Ok((answer, Snapshot { generation, window_hwnd, elements: ctx.elements }))
}

fn set_value(el: &IUIAutomationElement, text: &str) -> Result<(), String> {
    let value: IUIAutomationValuePattern =
        pattern(el, UIA_ValuePatternId).ok_or("uia_value_pattern_unavailable")?;
    unsafe { value.SetValue(&BSTR::from(text)) }.map_err(|err| uia_err("uia_set_value_failed", err))
}

impl AccessibilityPlatform for WindowsUiaPlatform {
    fn snapshot(&self, window_id: Option<&str>) -> Result<UiaSnapshot, String> {
        let hwnd = resolve_target_hwnd(window_id)?.0 as isize;
        let generation = self.next_generation.fetch_add(1, Ordering::Relaxed);
        self.worker.run(LOOK_LIMIT, move |state| {
            let hwnd = HWND(hwnd as *mut core::ffi::c_void);
            let (answer, snapshot) = read_window(&state.client()?, hwnd, generation)?;
            state.snapshots.push_back(snapshot);
            if state.snapshots.len() > MAX_SNAPSHOTS {
                state.snapshots.pop_front();
            }
            Ok(answer)
        })
    }

    fn invoke(&self, request: &UiaActionRequest) -> Result<UiaActionResult, String> {
        let request = request.clone();
        self.worker.run(ACT_LIMIT, move |state| {
            let el = state.find(&request)?;
            match request.action {
                UiaActionKind::Invoke => press(&el)?,
                UiaActionKind::SetValue => set_value(&el, request.value.as_deref().unwrap_or_default())?,
                UiaActionKind::Focus => {
                    unsafe { el.SetFocus() }.map_err(|err| uia_err("uia_focus_failed", err))?;
                }
            }
            Ok(UiaActionResult {
                ok: true,
                route: "accessibility".to_string(),
                detail: Some(format!("{:?}", request.action)),
                ref_id: Some(request.ref_id),
            })
        })
    }

    fn locate(&self, request: &UiaActionRequest) -> Result<PixelEdges, String> {
        let request = request.clone();
        self.worker.run(ACT_LIMIT, move |state| {
            let rect = unsafe { state.find(&request)?.CurrentBoundingRectangle() }
                .map_err(|err| format!("uia_rect_failed: {err}"))?;
            Ok(PixelEdges {
                left: rect.left as f64,
                top: rect.top as f64,
                right: rect.right as f64,
                bottom: rect.bottom as f64,
            })
        })
    }

    fn forget(&self) {
        self.worker.later(|state| state.snapshots.clear());
    }
}
