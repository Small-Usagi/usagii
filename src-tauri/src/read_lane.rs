//! Lets slow reads run next to other engine requests instead of ahead of them.

use tokio::sync::Semaphore;

use crate::supervisor::{Supervisor, SupervisorError};

/// Reads at once over their own connections; further ones wait for a free place.
static LANES: Semaphore = Semaphore::const_new(4);

/// Reads that can take seconds and change nothing. Callers must cope with answers out of order.
fn is_slow_read(kind: &str) -> bool {
    matches!(
        kind,
        "git.status" | "git.diff" | "git.log" | "git.show" | "git.blame" | "provider.models.probe"
    )
}

/// Sends a webview frame to the engine. The shared connection answers one request at a time, so a slow
/// read gets a connection of its own; if that fails, it is simply asked again over the shared one, which
/// also handles a lost engine.
pub(crate) async fn send(
    supervisor: &Supervisor,
    raw_json: &str,
) -> Result<String, SupervisorError> {
    let slow_read =
        crate::protocol::parse_envelope(raw_json).is_ok_and(|env| is_slow_read(&env.kind));
    if slow_read {
        if let Ok(_place) = LANES.acquire().await {
            if let Ok(reply) = supervisor.request_side_frame(raw_json).await {
                return Ok(reply);
            }
        }
    }
    supervisor.request_frame(raw_json).await
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::supervisor::EngineSpawnConfig;
    use std::path::PathBuf;
    use std::time::Duration;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};

    /// Answers like the engine, but keeps `git.status` waiting for a long time.
    async fn serve(pipe: NamedPipeServer) {
        let mut reader = BufReader::new(pipe);
        let mut line = String::new();
        while reader.read_line(&mut line).await.is_ok_and(|n| n > 0) {
            let env: serde_json::Value = serde_json::from_str(&line).expect("json");
            line.clear();
            let id = env["id"].as_str().expect("id");
            let reply = match env["type"].as_str() {
                Some("hello") => format!(
                    r#"{{"v":1,"id":"{id}","type":"hello.ack","payload":{{"engineVersion":"0.0.0","pid":{}}}}}"#,
                    std::process::id()
                ),
                kind => {
                    if kind == Some("git.log") {
                        // A frame the engine cannot read is refused under another id.
                        let refusal = r#"{"v":1,"id":"other","type":"error","payload":{"code":"invalid_frame","message":"no"}}"#;
                        let _ = reader
                            .get_mut()
                            .write_all(format!("{refusal}\n").as_bytes())
                            .await;
                        continue;
                    }
                    if kind == Some("git.status") {
                        tokio::time::sleep(Duration::from_secs(30)).await;
                    }
                    format!(
                        r#"{{"v":1,"id":"{id}","type":"engine.status","payload":{{"state":"running","activeStreams":0}}}}"#
                    )
                }
            };
            let _ = reader
                .get_mut()
                .write_all(format!("{reply}\n").as_bytes())
                .await;
        }
    }

    #[tokio::test]
    async fn a_slow_read_does_not_hold_up_other_requests() {
        let name = format!(r"\\.\pipe\usagii-read-lane-test-{}", std::process::id());
        let mut next = ServerOptions::new()
            .first_pipe_instance(true)
            .create(&name)
            .expect("server");
        let pipe_name = name.clone();
        tokio::spawn(async move {
            loop {
                next.connect().await.expect("accept");
                let connected = std::mem::replace(
                    &mut next,
                    ServerOptions::new().create(&pipe_name).expect("server"),
                );
                tokio::spawn(serve(connected));
            }
        });
        let supervisor = Supervisor::new(
            name,
            "usagii-read-lane-test".to_string(),
            EngineSpawnConfig {
                program: PathBuf::new(),
                base_args: Vec::new(),
                expected_build_stamp: None,
                resolve_error: None,
            },
        );

        let slow = supervisor.clone();
        let status = tokio::spawn(async move {
            send(
                &slow,
                r#"{"v":1,"id":"slow","type":"git.status","payload":{"repoPath":"C:\\repo"}}"#,
            )
            .await
        });
        tokio::time::sleep(Duration::from_millis(200)).await;
        let quick = tokio::time::timeout(
            Duration::from_secs(5),
            send(
                &supervisor,
                r#"{"v":1,"id":"quick","type":"engine.status.get","payload":{}}"#,
            ),
        )
        .await
        .expect("must not wait for the slow read")
        .expect("reply");
        assert!(quick.contains(r#""id":"quick""#));
        assert!(!status.is_finished());

        let refused = tokio::time::timeout(
            Duration::from_secs(5),
            send(
                &supervisor,
                r#"{"v":1,"id":"bad","type":"git.log","payload":{}}"#,
            ),
        )
        .await
        .expect("must not wait for an answer that never comes")
        .expect("reply");
        assert!(refused.contains(r#""type":"error""#));
        status.abort();
    }

    #[test]
    fn only_reads_leave_the_shared_connection() {
        assert!(is_slow_read("git.diff"));
        for kind in [
            "git.commit",
            "git.sync",
            "git.hunk.apply",
            "thread.send",
            "terminal.read",
        ] {
            assert!(!is_slow_read(kind));
        }
    }
}
