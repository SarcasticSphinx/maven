//! Client for the long-running Swift helper (maven-native). One JSON request per
//! line on stdin, one JSON reply or event per line on stdout.

use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};

type Pending = Arc<parking_lot::Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

pub struct Native {
    stdin: Mutex<ChildStdin>,
    pending: Pending,
    next: AtomicU64,
    _child: Mutex<Child>,
}

fn helper_path() -> std::path::PathBuf {
    // Tauri places sidecars next to the main executable, both in dev
    // (target/debug) and in the bundle (Contents/MacOS).
    let exe = std::env::current_exe().expect("current exe");
    exe.parent().unwrap().join("maven-native")
}

impl Native {
    pub fn spawn(on_event: impl Fn(Value) + Send + Sync + 'static) -> Result<Arc<Self>> {
        let mut child = Command::new(helper_path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| anyhow!("cannot start maven-native helper: {e}"))?;
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let pending: Pending = Default::default();
        let p2 = pending.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                if let Some(id) = v.get("id").and_then(Value::as_u64) {
                    if let Some(tx) = p2.lock().remove(&id) {
                        let res = if v["ok"].as_bool() == Some(true) {
                            Ok(v["result"].clone())
                        } else {
                            Err(v["error"].as_str().unwrap_or("helper error").to_string())
                        };
                        let _ = tx.send(res);
                    }
                } else if v.get("event").is_some() {
                    on_event(v);
                }
            }
        });
        Ok(Arc::new(Self {
            stdin: Mutex::new(stdin),
            pending,
            next: AtomicU64::new(1),
            _child: Mutex::new(child),
        }))
    }

    pub async fn call(&self, cmd: &str, mut args: Value, timeout_ms: u64) -> Result<Value> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().insert(id, tx);
        if !args.is_object() {
            args = json!({});
        }
        args["id"] = json!(id);
        args["cmd"] = json!(cmd);
        let mut line = serde_json::to_string(&args)?;
        line.push('\n');
        {
            let mut stdin = self.stdin.lock().await;
            stdin.write_all(line.as_bytes()).await?;
            stdin.flush().await?;
        }
        match tokio::time::timeout(Duration::from_millis(timeout_ms), rx).await {
            Ok(Ok(Ok(v))) => Ok(v),
            Ok(Ok(Err(e))) => Err(anyhow!(e)),
            Ok(Err(_)) => Err(anyhow!("helper closed")),
            Err(_) => {
                self.pending.lock().remove(&id);
                Err(anyhow!("helper timeout on {cmd}"))
            }
        }
    }
}
