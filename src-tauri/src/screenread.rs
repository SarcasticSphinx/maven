//! Where the reading of the learner's screen stands, so an answer waits for it
//! only while it is really under way.
//!
//! A read that failed used to look the same as one still running: every
//! question then waited out the whole time limit (2.3 s) and got no screen text
//! anyway. Now a failure ends the wait at once, and is kept so it can be logged
//! and told to the learner.

use std::time::{Duration, Instant};
use tokio::sync::watch;

/// A page read longer ago than this may have been scrolled or closed since.
const FRESH: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Read {
    /// Nothing is being read (marking is off, or there is no window to read).
    None,
    Reading,
    Done,
    Failed,
}

impl Read {
    pub fn as_str(self) -> &'static str {
        match self {
            Read::None => "none",
            Read::Reading => "slow", // still not finished when the answer had to go
            Read::Done => "read",
            Read::Failed => "failed",
        }
    }
}

pub struct ScreenRead {
    /// (which read this is about, how it stands): a slow old read can't speak for a newer one.
    now: watch::Sender<(u64, Read)>,
    got: parking_lot::Mutex<Got>,
}

#[derive(Default)]
struct Got {
    /// Whose window it is, and when the read began.
    from: Option<(i64, Instant)>,
    text: String,
    why: String,
}

impl Default for ScreenRead {
    fn default() -> Self {
        ScreenRead { now: watch::channel((0, Read::None)).0, got: Default::default() }
    }
}

impl ScreenRead {
    fn next(&self, r: Read, from: Option<(i64, Instant)>) -> u64 {
        *self.got.lock() = Got { from, ..Default::default() };
        let mut id = 0;
        self.now.send_modify(|v| {
            *v = (v.0 + 1, r);
            id = v.0;
        });
        id
    }

    /// Another page or question: whatever was read before no longer counts.
    pub fn reset(&self) {
        self.next(Read::None, None);
    }

    /// A read of this app's window starts. Pass the number to `end`.
    pub fn begin(&self, pid: i64) -> u64 {
        self.next(Read::Reading, Some((pid, Instant::now())))
    }

    /// It ended, with the window's text or why there is none.
    pub fn end(&self, id: u64, result: Result<String, String>) {
        if self.now.borrow().0 != id {
            return;
        }
        let ok = result.is_ok();
        {
            let mut got = self.got.lock();
            match result {
                Ok(text) => got.text = text,
                Err(why) => got.why = why,
            }
        }
        self.now.send_modify(|v| {
            if v.0 == id {
                v.1 = if ok { Read::Done } else { Read::Failed };
            }
        });
    }

    pub fn state(&self) -> Read {
        self.now.borrow().1
    }

    /// Why the last read failed ("" when it didn't).
    pub fn why(&self) -> String {
        self.got.lock().why.clone()
    }

    /// This app's window is being read, or was a moment ago: no need to read it again.
    pub fn covers(&self, pid: i64) -> bool {
        matches!(self.state(), Read::Reading | Read::Done) && self.got.lock().from.is_some_and(|(p, at)| p == pid && at.elapsed() < FRESH)
    }

    /// The text of the window, once read ("" when it couldn't be).
    pub async fn text(&self, max: Duration) -> String {
        match self.settled(max).await {
            Read::Done => self.got.lock().text.clone(),
            _ => String::new(),
        }
    }

    /// How the read ended, waiting at most `max` for one that is under way.
    pub async fn settled(&self, max: Duration) -> Read {
        let mut rx = self.now.subscribe();
        let _ = tokio::time::timeout(max, rx.wait_for(|v| v.1 != Read::Reading)).await;
        self.state()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Instant;

    fn block<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread().enable_time().build().unwrap().block_on(f)
    }

    #[test]
    fn only_a_read_under_way_is_waited_for() {
        block(async {
            let s = ScreenRead::default();
            let t = Instant::now();
            assert_eq!(s.settled(Duration::from_secs(5)).await, Read::None);
            // the bug: a failed read was waited for in full, on every question
            let id = s.begin(7);
            s.end(id, Err("no window to capture".into()));
            assert_eq!(s.settled(Duration::from_secs(5)).await, Read::Failed);
            assert_eq!(s.settled(Duration::from_secs(5)).await, Read::Failed);
            assert_eq!(s.why(), "no window to capture");
            assert_eq!(s.text(Duration::from_secs(5)).await, "");
            assert!(!s.covers(7), "a failed read is worth another try");
            assert!(t.elapsed() < Duration::from_millis(500));
        });
    }

    #[test]
    fn the_wait_ends_when_the_read_does_or_at_the_limit() {
        block(async {
            let s = Arc::new(ScreenRead::default());
            let id = s.begin(7);
            assert!(s.covers(7) && !s.covers(8));
            let s2 = s.clone();
            let reader = async move {
                tokio::time::sleep(Duration::from_millis(60)).await;
                s2.end(id, Ok("a page".into()));
            };
            let t = Instant::now();
            let (r, _) = tokio::join!(s.settled(Duration::from_secs(5)), reader);
            assert_eq!(r, Read::Done);
            assert!(t.elapsed() < Duration::from_secs(1));
            assert_eq!(s.text(Duration::from_secs(5)).await, "a page");
            s.begin(7);
            assert_eq!(s.settled(Duration::from_millis(30)).await, Read::Reading);
        });
    }

    #[test]
    fn an_old_read_does_not_speak_for_a_new_one() {
        let s = ScreenRead::default();
        let old = s.begin(1);
        let new = s.begin(1);
        s.end(old, Err("gone".into()));
        assert_eq!(s.state(), Read::Reading);
        assert_eq!(s.why(), "");
        s.end(new, Ok(String::new()));
        assert_eq!(s.state(), Read::Done);
        s.reset();
        s.end(new, Err("late".into()));
        assert_eq!(s.state(), Read::None);
    }
}
