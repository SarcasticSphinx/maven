//! Client for the long-running Swift helper (maven-native). One JSON request per
//! line on stdin, one JSON reply or event per line on stdout.
//!
//! Where no helper ships (Windows for now), the same calls go to the
//! in-process stand-in in platform/helper.rs instead.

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
    backend: Backend,
    pending: Pending,
    next: AtomicU64,
}

enum Backend {
    Process { stdin: Mutex<ChildStdin>, _child: Mutex<Child> },
    #[cfg(not(target_os = "macos"))]
    Local(crate::platform::helper::Local),
}

impl Native {
    pub fn spawn(on_event: impl Fn(Value) + Send + Sync + 'static) -> Result<Arc<Self>> {
        let path = crate::platform::helper_path();
        #[cfg(not(target_os = "macos"))]
        if !path.exists() {
            let local = crate::platform::helper::Local::new(Arc::new(on_event));
            return Ok(Arc::new(Self { backend: Backend::Local(local), pending: Default::default(), next: AtomicU64::new(1) }));
        }
        let mut child = Command::new(path)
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
            backend: Backend::Process { stdin: Mutex::new(stdin), _child: Mutex::new(child) },
            pending,
            next: AtomicU64::new(1),
        }))
    }

    pub async fn call(&self, cmd: &str, mut args: Value, timeout_ms: u64) -> Result<Value> {
        let stdin = match &self.backend {
            Backend::Process { stdin, .. } => stdin,
            #[cfg(not(target_os = "macos"))]
            Backend::Local(local) => {
                return match tokio::time::timeout(Duration::from_millis(timeout_ms), local.call(cmd, args)).await {
                    Ok(r) => r.map_err(|e| anyhow!(e)),
                    Err(_) => Err(anyhow!("helper timeout on {cmd}")),
                };
            }
        };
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
            let mut stdin = stdin.lock().await;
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
