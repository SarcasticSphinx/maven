//! Localhost WebSocket bridge to the MAVEN browser extensions (Chrome-family and Firefox).
//!
//! WHY a WebSocket the app hosts: a Manifest V3 extension cannot listen on a
//! port, but it can dial out. The extension's service worker keeps one socket
//! open to 127.0.0.1:47823 and answers "context" / "annotate" / "clear"
//! requests. It only sends page text when the app asks (hotkey pressed).

use anyhow::{anyhow, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::Message;

pub const PORT: u16 = 47823;

/// Which extension build a socket belongs to. Both can be connected at once;
/// requests go to the one matching the browser in front.
pub type Family = &'static str;
pub const CHROMIUM: Family = "chromium";
pub const FIREFOX: Family = "firefox";

#[derive(Default)]
pub struct Ext {
    tx: parking_lot::Mutex<HashMap<Family, mpsc::UnboundedSender<String>>>,
    /// The family the last reading came from: annotate/clear go back to it.
    last: parking_lot::Mutex<Option<Family>>,
    pending: parking_lot::Mutex<HashMap<u64, oneshot::Sender<Value>>>,
    next: AtomicU64,
}

impl Ext {
    /// Any extension connected (Chrome-family or Firefox).
    pub fn connected(&self) -> bool {
        self.tx.lock().values().any(|t| !t.is_closed())
    }

    pub fn connected_to(&self, fam: Family) -> bool {
        self.tx.lock().get(fam).map(|t| !t.is_closed()).unwrap_or(false)
    }

    /// Send to the extension the last reading came from (or whichever is connected).
    pub async fn request(&self, cmd: &str, payload: Value, timeout_ms: u64) -> Result<Value> {
        let fam = {
            let map = self.tx.lock();
            let last = *self.last.lock();
            last.filter(|f| map.get(f).is_some_and(|t| !t.is_closed()))
                .or_else(|| map.iter().find(|(_, t)| !t.is_closed()).map(|(f, _)| *f))
        };
        let fam = fam.ok_or_else(|| anyhow!("extension not connected"))?;
        self.send(fam, cmd, payload, timeout_ms).await
    }

    /// Send to a specific browser family and remember it for follow-ups.
    pub async fn request_to(&self, fam: Family, cmd: &str, payload: Value, timeout_ms: u64) -> Result<Value> {
        *self.last.lock() = Some(fam);
        self.send(fam, cmd, payload, timeout_ms).await
    }

    async fn send(&self, fam: Family, cmd: &str, mut payload: Value, timeout_ms: u64) -> Result<Value> {
        let tx = self.tx.lock().get(fam).cloned().ok_or_else(|| anyhow!("{fam} extension not connected"))?;
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (otx, orx) = oneshot::channel();
        self.pending.lock().insert(id, otx);
        if !payload.is_object() {
            payload = json!({});
        }
        payload["id"] = json!(id);
        payload["cmd"] = json!(cmd);
        tx.send(payload.to_string()).map_err(|_| anyhow!("extension socket closed"))?;
        match tokio::time::timeout(Duration::from_millis(timeout_ms), orx).await {
            Ok(Ok(v)) => Ok(v),
            _ => {
                self.pending.lock().remove(&id);
                Err(anyhow!("extension did not answer {cmd}"))
            }
        }
    }

    pub fn start(self: Arc<Self>) {
        tokio::spawn(async move {
            let listener = match TcpListener::bind(("127.0.0.1", PORT)).await {
                Ok(l) => l,
                Err(e) => {
                    eprintln!("[maven] extension bridge disabled: {e}");
                    return;
                }
            };
            while let Ok((stream, _)) = listener.accept().await {
                let me = self.clone();
                tokio::spawn(async move {
                    // Only accept connections that come from a browser extension.
                    let firefox = std::sync::atomic::AtomicBool::new(false);
                    let check = |req: &Request, resp: Response| {
                        let origin = req
                            .headers()
                            .get("origin")
                            .and_then(|o| o.to_str().ok())
                            .unwrap_or("");
                        if origin.starts_with("chrome-extension://") {
                            Ok(resp)
                        } else if origin.starts_with("moz-extension://") {
                            firefox.store(true, Ordering::Relaxed);
                            Ok(resp)
                        } else {
                            let mut r = tokio_tungstenite::tungstenite::http::Response::new(Some("forbidden".into()));
                            *r.status_mut() = tokio_tungstenite::tungstenite::http::StatusCode::FORBIDDEN;
                            Err(r)
                        }
                    };
                    let Ok(ws) = tokio_tungstenite::accept_hdr_async(stream, check).await else { return };
                    let (mut sink, mut source) = ws.split();
                    let fam = if firefox.load(Ordering::Relaxed) { FIREFOX } else { CHROMIUM };
                    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
                    me.tx.lock().insert(fam, tx.clone());
                    let writer = tokio::spawn(async move {
                        while let Some(m) = rx.recv().await {
                            if sink.send(Message::Text(m.into())).await.is_err() {
                                break;
                            }
                        }
                    });
                    while let Some(Ok(msg)) = source.next().await {
                        if let Message::Text(t) = msg {
                            let Ok(v) = serde_json::from_str::<Value>(&t) else { continue };
                            if let Some(id) = v.get("id").and_then(Value::as_u64) {
                                if let Some(otx) = me.pending.lock().remove(&id) {
                                    let _ = otx.send(v.get("result").cloned().unwrap_or(Value::Null));
                                }
                            }
                            // {"type":"ping"} keeps the MV3 service worker alive; nothing to do.
                        }
                    }
                    writer.abort();
                    // Forget this socket unless a newer one from the same browser replaced it.
                    let mut map = me.tx.lock();
                    if map.get(fam).is_some_and(|t| t.same_channel(&tx)) {
                        map.remove(fam);
                    }
                });
            }
        });
    }
}
