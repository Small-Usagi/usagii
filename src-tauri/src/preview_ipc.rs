//! Preview IPC DTOs and pure command helpers, public so the contract tests
//! can serialise the exact shapes the Tauri commands return.

use crate::{preview, preview_com, preview_tabs};

/// Target of a blank tab (`tab_open` without a url). It is the search
/// engine home because `about:blank` is outside the preview URL allowlist.
pub const BLANK_TAB_URL: &str = "https://duckduckgo.com/";

/// Broker status returned by `preview_open`, `preview_navigate` and
/// `preview_broker_status`.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewBrokerStatusDto {
    target_id: &'static str,
    kind: &'static str,
    url: String,
    isolation_verdict: &'static str,
    certification_kind: &'static str,
    #[serde(rename = "isWebView2Certification")]
    is_web_view2_certification: bool,
    is_real_device_certification: bool,
    attached_by: Option<String>,
    navigation_generation: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocked_reason_code: Option<&'static str>,
    pipe_name: String,
    attach_nonce: String,
}

/// Builds the broker status for an isolation verdict.
pub fn build_preview_status_dto(
    verdict: &preview::IsolationVerdict,
    url: String,
    navigation_generation: u64,
    pipe_name: String,
    attach_nonce: String,
) -> PreviewBrokerStatusDto {
    let blocked = !matches!(verdict, preview::IsolationVerdict::Proven);
    PreviewBrokerStatusDto {
        target_id: preview::PREVIEW_WINDOW_LABEL,
        kind: "isolated_webview2",
        url,
        isolation_verdict: if blocked { "blocked" } else { "proven" },
        certification_kind: "isolated_webview2_brokered",
        is_web_view2_certification: false,
        is_real_device_certification: false,
        attached_by: None,
        navigation_generation,
        blocked_reason_code: if blocked {
            Some("isolation_blocked")
        } else {
            None
        },
        pipe_name,
        attach_nonce,
    }
}

/// Optional `tab_find` arguments.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabFindOpts {
    pub match_case: Option<bool>,
    pub backwards: Option<bool>,
}

/// Resolves the `tab_open` target; an absent url opens a blank tab.
pub fn tab_open_url(url: Option<String>) -> String {
    url.unwrap_or_else(|| BLANK_TAB_URL.to_string())
}

/// Direction of a `tab_back` / `tab_forward` history move.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HistoryDirection {
    Back,
    Forward,
}

/// Moves `tab_id` through its history, reading the can-go state from the
/// tab's own port; `operation_failed` when the move is impossible.
pub fn tab_history_move(
    registry: &preview_tabs::TabRegistry,
    tab_id: &str,
    direction: HistoryDirection,
    port: &dyn preview_com::PreviewComPort,
) -> Result<(), String> {
    match direction {
        HistoryDirection::Back => {
            preview_com::tab_back(registry, tab_id, port.can_go_back(), |_| Some(port))
        }
        HistoryDirection::Forward => {
            preview_com::tab_forward(registry, tab_id, port.can_go_forward(), |_| Some(port))
        }
    }
}

/// Resolves an optional command target: a supplied id must be a registered
/// `preview-<n>` label (`forbidden_target` / `unknown_target`), an absent
/// id means the active tab.
pub fn resolve_requested_tab(
    registry: &preview_tabs::TabRegistry,
    requested: Option<String>,
) -> Result<String, String> {
    match requested {
        Some(id) => {
            if !preview_tabs::is_preview_tab_label(&id) {
                return Err("forbidden_target".to_string());
            }
            if registry.get(&id).is_none() {
                return Err("unknown_target".to_string());
            }
            Ok(id)
        }
        None => registry
            .active()
            .map(str::to_string)
            .ok_or_else(|| "unknown_target".to_string()),
    }
}

/// Page action of `tab_reload` / `tab_stop`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PageAction {
    Reload,
    Stop,
}

/// Runs `action` on `tab_id` through the navigation core, which accepts
/// only the active tab.
pub fn tab_page_action(
    registry: &preview_tabs::TabRegistry,
    tab_id: &str,
    action: PageAction,
    port: &dyn preview_com::PreviewComPort,
) -> Result<(), String> {
    match action {
        PageAction::Reload => preview_com::tab_reload(registry, tab_id, |_| Some(port)),
        PageAction::Stop => preview_com::tab_stop(registry, tab_id, |_| Some(port)),
    }
}

/// Resolves the `tab_hard_reload` target. Its CDP path bypasses the
/// navigation core, so the active-tab rule is enforced here.
pub fn hard_reload_target(
    registry: &preview_tabs::TabRegistry,
    requested: Option<String>,
) -> Result<String, String> {
    let target = resolve_requested_tab(registry, requested)?;
    if registry.active() != Some(target.as_str()) {
        return Err("unknown_target".to_string());
    }
    Ok(target)
}
