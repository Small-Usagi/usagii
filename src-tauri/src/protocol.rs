//! Envelope, version and type validation for engine pipe frames (Rust side of R4).
//!
//! Payloads are validated in full by the Zod schemas in `packages/shared`; the shell
//! checks the envelope before relaying a frame. Both sides share the compat fixture
//! `packages/shared/fixtures/protocol-v1.json`.

use serde::Deserialize;
use serde_json::Value;
use std::fmt;

/// Wire protocol version this shell speaks.
pub const PROTOCOL_VERSION: i64 = 1;

/// Every v1 message type; must equal `MESSAGE_TYPES` in `packages/shared/src/protocol.ts`.
pub const MESSAGE_TYPES: [&str; 356] = [
    "hello",
    "hello.ack",
    "engine.status.get",
    "engine.status",
    "engine.quit",
    "stream.start",
    "stream.stop",
    "abort.all",
    "stream.token",
    "stream.settled",
    "error",
    "appearance.state.get",
    "appearance.state",
    "appearance.settings.update",
    "theme.scan",
    "theme.scan.result",
    "theme.import.file",
    "theme.import.result",
    "theme.delete",
    "thread.create",
    "thread.open",
    "thread.send",
    "turn.stop",
    "turn.retry",
    "checklist.toggle",
    "turn.display.get",
    "thread.accepted",
    "thread.snapshot",
    "checklist.stale",
    "turn.display",
    "thread.archive",
    "thread.delete",
    "thread.pin",
    "thread.list",
    "thread.filter.set",
    "thread.filter.get",
    "search.query",
    "message.parts.get",
    "attachment.read",
    "grant.issue",
    "grant.revoke",
    "checklist.get",
    "turn.split",
    "thread.list.result",
    "thread.filter.result",
    "search.result",
    "message.parts.result",
    "attachment.result",
    "checklist.result",
    "turn.split.result",
    "blob.put",
    "blob.put.result",
    "blob.get",
    "blob.get.result",
    "direct.route.status.get",
    "direct.route.status",
    "harness.list",
    "harness.list.result",
    "harness.custom.upsert",
    "harness.custom.remove",
    "harness.switch",
    "harness.switched",
    "thread.worktree.set",
    "thread.worktree.result",
    "approval.list",
    "approval.list.result",
    "approval.respond",
    "approval.resolved",
    "thread.permission.set",
    "thread.permission.result",
    "project.import",
    "project.create",
    "project.worktree.create",
    "project.worktree.created",
    "project.remove",
    "project.list",
    "project.list.result",
    "explorer.list",
    "explorer.list.result",
    "explorer.read",
    "explorer.read.result",
    "explorer.watch",
    "explorer.watch.result",
    "explorer.dir.changed",
    "git.status",
    "git.status.result",
    "git.diff",
    "git.diff.result",
    "git.hunk.apply",
    "git.commit",
    "git.mutation.result",
    "git.log",
    "git.log.result",
    "git.blame",
    "git.blame.result",
    "git.show",
    "git.show.result",
    "git.branches",
    "git.branches.result",
    "git.branch.action",
    "git.sync",
    "terminal.open",
    "terminal.opened",
    "terminal.write",
    "terminal.resize",
    "terminal.read",
    "terminal.output",
    "terminal.close",
    "terminal.ack",
    "terminal.profiles",
    "terminal.profiles.result",
    "workspace.apps.list",
    "workspace.apps.list.result",
    "workspace.openExternal",
    "workspace.openExternal.result",
    "provider.roster.get",
    "provider.roster",
    "provider.upsert",
    "provider.upsert.result",
    "provider.enable",
    "provider.enable.result",
    "provider.rename",
    "provider.rename.result",
    "provider.bindings.set",
    "provider.bindings.set.result",
    "provider.plan.access.get",
    "provider.plan.signin.start",
    "provider.plan.access",
    "provider.delete",
    "provider.delete.result",
    "provider.models.fetch",
    "provider.models.fetch.result",
    "provider.models.probe",
    "provider.models.probe.result",
    "provider.model.add",
    "provider.model.add.result",
    "provider.model.remove",
    "provider.model.remove.result",
    "provider.model.update",
    "provider.model.update.result",
    "provider.test",
    "provider.test.result",
    "harness.probe",
    "harness.probe.result",
    "parallel.list",
    "parallel.list.result",
    "parallel.fanout",
    "parallel.fanout.result",
    "parallel.candidate.record",
    "parallel.candidate.result",
    "walkthrough.generate",
    "walkthrough.result",
    "fusion.start",
    "fusion.resolve",
    "fusion.result",
    "forge.grant.upsert",
    "forge.grant.result",
    "forge.action.run",
    "forge.action.result",
    "extensibility.list",
    "extensibility.list.result",
    "computer_use.grant.upsert",
    "computer_use.grant.result",
    "computer_use.action.preview",
    "computer_use.action.result",
    "computer_use.abort",
    "vault.request.create",
    "vault.request.revoke",
    "vault.request.result",
    "mcp.server.upsert",
    "mcp.server.result",
    "plugin.register",
    "plugin.block.action",
    "plugin.result",
    "qualification.status",
    "qualification.status.result",
    "backup.create",
    "backup.create.result",
    "backup.restore",
    "backup.restore.result",
    "benchmark.run",
    "benchmark.result",
    "browser.tabs.load",
    "browser.tabs.save",
    "browser.tabs.state",
    "context.settings.get",
    "context.settings.update",
    "context.settings",
    "context.stats.get",
    "context.stats",
    "context.cache.clear",
    "context.switch.preflight",
    "context.switch.preflight.result",
    "context.compact.run",
    "context.compact.result",
    "context.items.list",
    "context.items.list.result",
    "context.item.preview",
    "context.item.preview.result",
    "context.item.exclude",
    "context.item.restore",
    "context.exclusion.result",
    "context.reseed",
    "context.reseed.result",
    "context.recall.call",
    "context.recall.result",
    "tools.optional.probe",
    "tools.optional.install",
    "tools.optional.state",
    "tools.optional.schemas.get",
    "tools.optional.schemas",
    "ui_spec_patch",
    "ui_interaction_submit",
    "ui_action_result",
    "open_mock_preview",
    "mock_preview.server.get",
    "mock_preview.server.ready",
    "turn.rewind",
    "turn.rewind.result",
    "turn.rewind.undo",
    "turn.rewind.undo.result",
    "turn.rewind.symbol",
    "turn.rewind.symbol.result",
    "queue.list",
    "queue.cancel",
    "queue.promote",
    "queue.items",
    "queue.updated",
    "context.compaction.state",
    "checkpoint.list",
    "checkpoint.list.result",
    "subagent.update",
    "subagent.list",
    "subagent.list.result",
    "subagent.abort",
    "subagent.abort.result",
    "subagent.spawn",
    "subagent.spawn.result",
    "genui.bridge.call",
    "genui.bridge.result",
    "sidechat.bridge.call",
    "sidechat.bridge.result",
    "sidechat.pane.action",
    "subagents.settings.get",
    "subagents.settings.set",
    "subagents.settings.result",
    "subagent.dispatch",
    "subagent.dispatch.result",
    "subagents.repoAgents.scan",
    "subagents.repoAgents.scan.result",
    "subagents.repoAgents.import",
    "usage.settings.get",
    "usage.settings.set",
    "usage.settings.result",
    "project.settings.get",
    "project.settings.set",
    "project.settings.result",
    "hotkeys.settings.get",
    "hotkeys.settings.set",
    "hotkeys.settings.result",
    "thread.title.set",
    "thread.title.result",
    "thread_title_updated",
    "titles.settings.get",
    "titles.settings.set",
    "titles.settings.result",
    "clipboard.inspectError",
    "clipboard.dismissError",
    "clipboard.inspectError.result",
    "recap.get",
    "recap.dismiss",
    "recap.result",
    "skills.list",
    "skills.list.result",
    "projects.importExternal",
    "projects.importExternal.result",
    "profile:list",
    "profile:list.result",
    "profile:create",
    "profile:create.result",
    "profile:switch",
    "profile:switched",
    "profile:delete",
    "profile:delete.result",
    "setting:set",
    "setting:set.result",
    "project:setScope",
    "project:setScope.result",
    "thread:setScope",
    "thread:setScope.result",
    "provider:fetchModels",
    "provider:fetchModels.result",
    "profile:launchCliLogin",
    "profile:launchCliLogin.result",
    "app:bootstrap",
    "app:bootstrap.result",
    "state:setUi",
    "state:setUi.result",
    "state:setWorkspaceLayout",
    "state:setWorkspaceLayout.result",
    "state:setThreadDraft",
    "state:setThreadDraft.result",
    "state:flush",
    "state:flush.result",
    "shell:runInline",
    "shell:runInline.result",
    "shell:abortInline",
    "shell:abortInline.result",
    "shell:setIncludeInPrompt",
    "shell:setIncludeInPrompt.result",
    "shell:event",
    "script:listMacros",
    "script:listMacros.result",
    "script:runMacro",
    "script:runMacro.result",
    "script:abort",
    "script:abort.result",
    "script:setIncludeInPrompt",
    "script:setIncludeInPrompt.result",
    "script:event",
    "devserver:list",
    "devserver:list.result",
    "devserver:launch",
    "devserver:launch.result",
    "devserver:stop",
    "devserver:stop.result",
    "dev_server_detected",
    "dev_server_ready",
    "dev_server_stopped",
    "browser.bridge.call",
    "browser.bridge.result",
    "automations.bridge.call",
    "automations.bridge.result",
    "browser.host.tab",
    "browser.host.ack",
    "browser.control.get",
    "browser.control.action",
    "browser.control.state",
    "browser.credential.request",
    "browser.credential.cancel",
    "browser.credential.receipt",
    "browser.annotation.set",
    "browser.annotation.state",
    "browser.annotation.created",
    "browser.menu.open",
    "browser.menu.close",
    "browser.menu.ack",
    "browser.menu.event",
    "browser.page.probe",
    "browser.page.state",
    "browser.overlay.park",
    "browser.overlay.ack",
    "browser.overlay.frame",
    "app.call",
    "app.result",
    "app.event",
];

const MAX_ID_CHARS: usize = 64;

/// A frame whose envelope, version and type have been validated.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    /// Protocol version (always `PROTOCOL_VERSION` once validated).
    pub v: i64,
    /// Message id, 1 to 64 characters.
    pub id: String,
    /// Message type, one of `MESSAGE_TYPES`.
    #[serde(rename = "type")]
    pub kind: String,
    /// Type-specific payload object (validated by the TypeScript side).
    pub payload: Value,
}

/// Why a frame was rejected. Messages never include payload values.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProtocolError {
    /// Not JSON, wrong shape, unknown key or unknown type.
    Malformed(String),
    /// An integer version other than `PROTOCOL_VERSION`.
    UnsupportedVersion(i64),
}

impl ProtocolError {
    /// Stable code shared with the TypeScript `ProtocolError.code`.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Malformed(_) => "malformed",
            Self::UnsupportedVersion(_) => "unsupported_version",
        }
    }
}

impl fmt::Display for ProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Malformed(reason) => write!(f, "malformed message: {reason}"),
            Self::UnsupportedVersion(v) => write!(f, "unsupported protocol version {v}"),
        }
    }
}

impl std::error::Error for ProtocolError {}

fn malformed(reason: impl Into<String>) -> ProtocolError {
    ProtocolError::Malformed(reason.into())
}

/// Validates one raw frame.
///
/// # Examples
/// ```
/// use usagii_lib::protocol::parse_envelope;
/// let env = parse_envelope(r#"{"v":1,"id":"m1","type":"abort.all","payload":{}}"#).unwrap();
/// assert_eq!(env.kind, "abort.all");
/// ```
pub fn parse_envelope(raw: &str) -> Result<Envelope, ProtocolError> {
    let value: Value = serde_json::from_str(raw).map_err(|e| malformed(e.to_string()))?;
    let Some(obj) = value.as_object() else {
        return Err(malformed("message must be a JSON object"));
    };
    match obj.get("v").and_then(Value::as_i64) {
        Some(v) if v != PROTOCOL_VERSION => return Err(ProtocolError::UnsupportedVersion(v)),
        Some(_) => {}
        None => return Err(malformed("v must be an integer")),
    }
    let env: Envelope = serde_json::from_value(value).map_err(|e| malformed(e.to_string()))?;
    if env.id.is_empty() || env.id.chars().count() > MAX_ID_CHARS {
        return Err(malformed("id must be 1 to 64 characters"));
    }
    if !MESSAGE_TYPES.contains(&env.kind.as_str()) {
        return Err(malformed(format!("unknown message type {}", env.kind)));
    }
    if !env.payload.is_object() {
        return Err(malformed("payload must be an object"));
    }
    Ok(env)
}

/// Request types that exist on the wire (`MESSAGE_TYPES`) but that the webview must never
/// send. `subagent.spawn` and `genui.bridge.call` are issued only by the engine's
/// `--mcp-spawn-bridge` subprocess (bridge-token authenticated), which connects to the engine
/// pipe directly and never goes through this Rust shell. `browser.host.tab` carries a per-tab broker
/// nonce and is sent only by the shell itself (`Supervisor::request_host_frame`).
pub const WEBVIEW_FORBIDDEN_REQUEST_TYPES: [&str; 7] = [
    "subagent.spawn",
    "genui.bridge.call",
    "sidechat.bridge.call",
    "browser.bridge.call",
    "automations.bridge.call",
    "context.recall.call",
    "browser.host.tab",
];

/// True when `kind` is a request the webview must not send (see
/// `WEBVIEW_FORBIDDEN_REQUEST_TYPES`).
pub fn is_webview_forbidden_request(kind: &str) -> bool {
    WEBVIEW_FORBIDDEN_REQUEST_TYPES.contains(&kind)
}

/// True for an `app.call` the webview must not send: `host.*` methods are the shell's own answers.
pub fn is_webview_forbidden_app_call(kind: &str, payload: &Value) -> bool {
    kind == "app.call"
        && !payload
            .get("method")
            .and_then(Value::as_str)
            .is_some_and(|method| !method.starts_with("host."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture {
        protocol_version: i64,
        message_types: Vec<String>,
        cases: Vec<Case>,
    }

    // The fixture's `expect` field is for the TypeScript side; serde ignores it here.
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Case {
        name: String,
        raw: String,
        expect_envelope: String,
    }

    const FIXTURE: &str = include_str!("../../packages/shared/fixtures/protocol-v1.json");

    fn fixture() -> Fixture {
        serde_json::from_str(FIXTURE).expect("compat fixture must parse")
    }

    #[test]
    fn version_and_types_match_fixture() {
        let f = fixture();
        assert_eq!(PROTOCOL_VERSION, f.protocol_version);
        let mut ours: Vec<&str> = MESSAGE_TYPES.to_vec();
        let mut theirs: Vec<&str> = f.message_types.iter().map(String::as_str).collect();
        ours.sort_unstable();
        theirs.sort_unstable();
        assert_eq!(ours, theirs);
    }

    #[test]
    fn fixture_cases_match_expected_envelope_outcome() {
        for case in fixture().cases {
            let got = match parse_envelope(&case.raw) {
                Ok(_) => "ok",
                Err(err) => err.code(),
            };
            assert_eq!(got, case.expect_envelope, "case {}", case.name);
        }
    }

    #[test]
    fn valid_envelope_exposes_fields() {
        let env =
            parse_envelope(r#"{"v":1,"id":"m1","type":"hello","payload":{"client":"shell"}}"#)
                .expect("valid envelope");
        assert_eq!(env.v, 1);
        assert_eq!(env.id, "m1");
        assert_eq!(env.kind, "hello");
        assert_eq!(env.payload["client"], "shell");
    }

    #[test]
    fn unsupported_version_reports_received_version() {
        let err = parse_envelope(r#"{"v":7,"id":"m1","type":"abort.all","payload":{}}"#)
            .expect_err("version 7 must be rejected");
        assert_eq!(err, ProtocolError::UnsupportedVersion(7));
        assert_eq!(err.code(), "unsupported_version");
        assert_eq!(err.to_string(), "unsupported protocol version 7");
    }

    #[test]
    fn malformed_display_has_prefix() {
        let err = parse_envelope("[]").expect_err("array must be rejected");
        assert!(err.to_string().starts_with("malformed message: "));
    }

    #[test]
    fn durable_types_are_accepted_by_the_envelope_validator() {
        for kind in [
            "thread.create",
            "thread.open",
            "thread.send",
            "turn.stop",
            "turn.retry",
            "checklist.toggle",
            "turn.display.get",
            "thread.accepted",
            "thread.snapshot",
            "checklist.stale",
            "turn.display",
        ] {
            let raw = format!("{{\"v\":1,\"id\":\"m1\",\"type\":\"{kind}\",\"payload\":{{}}}}");
            parse_envelope(&raw).unwrap_or_else(|e| panic!("{kind} must be a known type: {e}"));
        }
    }
    #[test]
    fn webview_cannot_send_engine_only_requests() {
        assert_eq!(MESSAGE_TYPES.len(), 356);
        for kind in [
            "subagent.spawn",
            "genui.bridge.call",
            "sidechat.bridge.call",
            "browser.bridge.call",
            "automations.bridge.call",
            "context.recall.call",
            "browser.host.tab",
        ] {
            assert!(is_webview_forbidden_request(kind), "{kind}");
        }
        // Wire parity is unchanged: a forbidden type stays known at the envelope level.
        for kind in WEBVIEW_FORBIDDEN_REQUEST_TYPES {
            assert!(
                MESSAGE_TYPES.contains(&kind),
                "{kind} must stay a known wire type"
            );
        }
        // The engine's replies and the webview's own browser requests stay allowed.
        for kind in [
            "subagent.spawn.result",
            "genui.bridge.result",
            "browser.control.get",
            "browser.control.action",
            "browser.credential.cancel",
            "browser.annotation.set",
        ] {
            assert!(MESSAGE_TYPES.contains(&kind), "{kind}");
            assert!(!is_webview_forbidden_request(kind), "{kind}");
        }
    }
}
