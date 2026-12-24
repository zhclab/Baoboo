// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BackoffPolicy {
    pub base: Duration,
    pub cap: Duration,
    pub stable_after: Duration,
}

impl Default for BackoffPolicy {
    fn default() -> Self {
        Self {
            base: Duration::from_millis(500),
            cap: Duration::from_secs(300),
            stable_after: Duration::from_secs(30),
        }
    }
}

#[derive(Debug, Clone)]
pub struct RestartTracker {
    policy: BackoffPolicy,
    failures: u32,
}

impl RestartTracker {
    pub fn new(policy: BackoffPolicy) -> Self {
        Self {
            policy,
            failures: 0,
        }
    }

    pub fn failures(&self) -> u32 {
        self.failures
    }

    pub fn on_exit(&mut self, ran_for: Duration) -> Duration {
        if ran_for >= self.policy.stable_after {
            self.failures = 0;
        }
        self.failures = self.failures.saturating_add(1);
        let exp = (self.failures - 1).min(20);
        self.policy
            .base
            .saturating_mul(1u32 << exp)
            .min(self.policy.cap)
    }

    pub fn reset(&mut self) {
        self.failures = 0;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SidecarState {
    Starting,
    Running,
    Backoff,
    Stopped,
}

#[derive(Debug, Clone)]
pub struct SidecarSpec {
    pub node: PathBuf,
    pub script: PathBuf,
    pub sqlite_native: PathBuf,
    pub env: Vec<(String, String)>,
    pub strip_code_env: bool,
}


pub const MSG_NOT_RUNNING: &str = "Baoboo's helper isn't ready. Wait a moment and try again. Still stuck? Quit Baoboo and open it again.";
pub const MSG_UNREACHABLE: &str = "Baoboo lost contact with its helper. Quit Baoboo and open it again. Still stuck? Restart your computer.";
pub const MSG_TIMEOUT: &str = "Baoboo's helper took too long to answer. Try again in a moment. Still stuck? Quit Baoboo and open it again.";
pub const MSG_EXITED: &str = "Baoboo's helper stopped. Quit Baoboo and open it again. Still stuck? Restart your computer.";

#[derive(Debug, Clone, Serialize)]
pub struct CmdError {
    pub code: String,
    pub message: String,
}

impl CmdError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

static STOPPING: AtomicBool = AtomicBool::new(false);

pub fn is_stopping() -> bool {
    STOPPING.load(Ordering::SeqCst)
}

type EventFn = dyn Fn(&str, Value) + Send + Sync;

struct Inner {
    spec: SidecarSpec,
    policy: BackoffPolicy,
    state: Mutex<SidecarState>,
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    pending: Mutex<HashMap<u64, Sender<Value>>>,
    next_id: AtomicU64,
    shutdown: AtomicBool,
    retry_now: AtomicBool,
    failures: AtomicU32,
    hang: Mutex<HangWatch>,
    on_event: Box<EventFn>,
}

const HUNG_AFTER_TIMEOUTS: u32 = 2;

const QUICK_REQUEST_MAX: Duration = Duration::from_secs(10);

fn counts_toward_hang(timeout: Duration) -> bool {
    timeout <= QUICK_REQUEST_MAX
}

#[derive(Debug, Default)]
struct HangWatch {
    timeouts: u32,
}

impl HangWatch {
    fn answered(&mut self) {
        self.timeouts = 0;
    }
    fn timed_out(&mut self) -> bool {
        self.timeouts += 1;
        if self.timeouts >= HUNG_AFTER_TIMEOUTS {
            self.timeouts = 0;
            return true;
        }
        false
    }
}

pub struct Supervisor {
    inner: Arc<Inner>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl Supervisor {
    pub fn start(
        spec: SidecarSpec,
        policy: BackoffPolicy,
        on_event: impl Fn(&str, Value) + Send + Sync + 'static,
    ) -> Self {
        let inner = Arc::new(Inner {
            spec,
            policy,
            state: Mutex::new(SidecarState::Starting),
            child: Mutex::new(None),
            stdin: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            shutdown: AtomicBool::new(false),
            retry_now: AtomicBool::new(false),
            failures: AtomicU32::new(0),
            hang: Mutex::new(HangWatch::default()),
            on_event: Box::new(on_event),
        });
        let t = inner.clone();
        let handle = thread::Builder::new()
            .name("sidecar-supervisor".into())
            .spawn(move || run_loop(t))
            .expect("spawn supervisor thread");
        Self {
            inner,
            thread: Mutex::new(Some(handle)),
        }
    }

    pub fn retry_now(&self) {
        if self.state() == SidecarState::Backoff {
            self.inner.retry_now.store(true, Ordering::SeqCst);
        }
    }

    pub fn failures(&self) -> u32 {
        self.inner.failures.load(Ordering::SeqCst)
    }

    pub fn state(&self) -> SidecarState {
        *self.inner.state.lock().unwrap()
    }

    pub fn request(&self, cmd: &str, args: Value, timeout: Duration) -> Result<Value, CmdError> {
        let id = self.inner.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = mpsc::channel();
        self.inner.pending.lock().unwrap().insert(id, tx);
        let line = json!({ "id": id, "cmd": cmd, "args": args }).to_string();
        {
            let mut guard = self.inner.stdin.lock().unwrap();
            let Some(stdin) = guard.as_mut() else {
                self.inner.pending.lock().unwrap().remove(&id);
                return Err(CmdError::new(
                    "sidecar_unavailable",
                    MSG_NOT_RUNNING,
                ));
            };
            if writeln!(stdin, "{line}")
                .and_then(|_| stdin.flush())
                .is_err()
            {
                self.inner.pending.lock().unwrap().remove(&id);
                return Err(CmdError::new(
                    "sidecar_unavailable",
                    MSG_UNREACHABLE,
                ));
            }
        }
        match rx.recv_timeout(timeout) {
            Ok(resp) => {
                if counts_toward_hang(timeout) {
                    self.inner.hang.lock().unwrap().answered();
                }
                parse_response(&resp)
            }
            Err(_) => {
                self.inner.pending.lock().unwrap().remove(&id);
                let hung = counts_toward_hang(timeout)
                    && !self.inner.shutdown.load(Ordering::SeqCst)
                    && self.inner.hang.lock().unwrap().timed_out();
                if hung {
                    if let Some(c) = self.inner.child.lock().unwrap().as_mut() {
                        let _ = c.kill();
                    }
                }
                Err(CmdError::new(
                    "timeout",
                    MSG_TIMEOUT,
                ))
            }
        }
    }

    pub fn stop(&self) {
        self.inner.shutdown.store(true, Ordering::SeqCst);
        STOPPING.store(true, Ordering::SeqCst);
        let _ = self.request("shutdown", Value::Null, Duration::from_secs(2));
        let handle = self.thread.lock().unwrap().take();
        if let Some(h) = handle {
            let deadline = Instant::now() + Duration::from_secs(3);
            while !h.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(50));
            }
            if !h.is_finished() {
                if let Some(c) = self.inner.child.lock().unwrap().as_mut() {
                    let _ = c.kill();
                }
            }
            let _ = h.join();
        }
        *self.inner.state.lock().unwrap() = SidecarState::Stopped;
    }
}

fn parse_response(resp: &Value) -> Result<Value, CmdError> {
    if resp.get("ok").and_then(Value::as_bool) == Some(true) {
        return Ok(resp.get("data").cloned().unwrap_or(Value::Null));
    }
    let err = resp.get("error");
    let code = err
        .and_then(|e| e.get("code"))
        .and_then(Value::as_str)
        .unwrap_or("failed");
    let msg = err
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("request failed");
    Err(CmdError::new(code, msg))
}

fn set_state(inner: &Inner, s: SidecarState) {
    let changed = {
        let mut g = inner.state.lock().unwrap();
        let changed = *g != s;
        *g = s;
        changed
    };
    if changed {
        (inner.on_event)("sidecar_state", json!(s));
    }
}

fn fail_pending(inner: &Inner) {
    let all: Vec<_> = inner.pending.lock().unwrap().drain().collect();
    for (id, tx) in all {
        let _ = tx.send(json!({"id": id, "ok": false,
            "error": {"code": "sidecar_exited", "message": MSG_EXITED}}));
    }
}

fn run_loop(inner: Arc<Inner>) {
    let mut tracker = RestartTracker::new(inner.policy);
    while !inner.shutdown.load(Ordering::SeqCst) {
        inner.retry_now.store(false, Ordering::SeqCst);
        set_state(&inner, SidecarState::Starting);
        let started = Instant::now();
        match spawn(&inner) {
            Ok(readers) => {
                loop {
                    let exited = {
                        let mut g = inner.child.lock().unwrap();
                        match g.as_mut().map(|c| c.try_wait()) {
                            Some(Ok(Some(status))) => {
                                log::warn!("sidecar exited: {status}");
                                true
                            }
                            Some(Err(e)) => {
                                log::warn!("sidecar wait failed: {e}");
                                true
                            }
                            None => true,
                            _ => false,
                        }
                    };
                    if exited {
                        break;
                    }
                    thread::sleep(Duration::from_millis(100));
                }
                *inner.child.lock().unwrap() = None;
                *inner.stdin.lock().unwrap() = None;
                for r in readers {
                    let _ = r.join();
                }
                fail_pending(&inner);
            }
            Err(e) => log::error!("could not start the sidecar: {e}"),
        }
        if inner.shutdown.load(Ordering::SeqCst) {
            break;
        }
        let d = tracker.on_exit(started.elapsed());
        inner.failures.store(tracker.failures(), Ordering::SeqCst);
        log::info!(
            "restarting sidecar in {d:?} (failure #{})",
            tracker.failures()
        );
        set_state(&inner, SidecarState::Backoff);
        let deadline = Instant::now() + d;
        while Instant::now() < deadline && !inner.shutdown.load(Ordering::SeqCst) {
            if inner.retry_now.swap(false, Ordering::SeqCst) {
                tracker.reset();
                inner.failures.store(0, Ordering::SeqCst);
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
    set_state(&inner, SidecarState::Stopped);
}

fn spawn(inner: &Arc<Inner>) -> std::io::Result<Vec<JoinHandle<()>>> {
    let spec = &inner.spec;
    let mut cmd = crate::home::command(&spec.node);
    crate::home::apply_sidecar_env(
        &mut cmd,
        spec.strip_code_env,
        &spec.sqlite_native,
        &spec.env,
        crate::home::inherited_env_names(),
    );
    cmd.arg(&spec.script)
        .arg("serve")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn()?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    *inner.stdin.lock().unwrap() = child.stdin.take();
    log::info!("sidecar started (pid {})", child.id());
    *inner.child.lock().unwrap() = Some(child);

    let i = inner.clone();
    let out = thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            log::debug!(target: "sidecar-io", "{line}");
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(id) = v.get("id").and_then(Value::as_u64) {
                if let Some(tx) = i.pending.lock().unwrap().remove(&id) {
                    let _ = tx.send(v);
                }
            } else if let Some(ev) = v.get("event").and_then(Value::as_str) {
                if ev == "ready" {
                    set_state(&i, SidecarState::Running);
                }
                (i.on_event)(ev, v.get("data").cloned().unwrap_or(Value::Null));
            }
        }
    });
    let err = thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            log::info!(target: "sidecar", "{line}");
        }
    });
    Ok(vec![out, err])
}

#[cfg(test)]
mod tests {

    use super::*;

    fn policy() -> BackoffPolicy {
        BackoffPolicy {
            base: Duration::from_millis(500),
            cap: Duration::from_secs(4),
            stable_after: Duration::from_secs(30),
        }
    }

    fn delay(d: Duration) -> Duration {
        d
    }

    #[test]
    fn two_unanswered_requests_in_a_row_mean_hung() {
        let mut w = HangWatch::default();
        assert!(!w.timed_out());
        assert!(w.timed_out());
        assert!(!w.timed_out());
    }

    #[test]
    fn a_request_that_is_slow_by_design_is_not_silence() {
        for secs in [20u64, 60, 150, 360] {
            assert!(!counts_toward_hang(Duration::from_secs(secs)), "{secs} s");
        }
        for secs in [2u64, 3, 5, 10] {
            assert!(counts_toward_hang(Duration::from_secs(secs)), "{secs} s");
        }
    }

    #[test]
    fn an_answer_between_timeouts_starts_the_count_over() {
        let mut w = HangWatch::default();
        assert!(!w.timed_out());
        w.answered();
        assert!(!w.timed_out());
        w.answered();
        assert!(!w.timed_out());
    }

    #[test]
    fn delays_double_then_cap() {
        let mut t = RestartTracker::new(policy());
        let s = Duration::from_secs(1);
        assert_eq!(delay(t.on_exit(s)), Duration::from_millis(500));
        assert_eq!(delay(t.on_exit(s)), Duration::from_secs(1));
        assert_eq!(delay(t.on_exit(s)), Duration::from_secs(2));
        assert_eq!(delay(t.on_exit(s)), Duration::from_secs(4));
        assert_eq!(delay(t.on_exit(s)), Duration::from_secs(4));
    }

    #[test]
    fn never_gives_up_and_stays_capped() {
        let mut t = RestartTracker::new(policy());
        for _ in 0..1000 {
            assert!(t.on_exit(Duration::from_secs(1)) <= Duration::from_secs(4));
        }
        assert_eq!(t.failures(), 1000);
    }

    #[test]
    fn reset_returns_to_the_base_delay() {
        let mut t = RestartTracker::new(policy());
        for _ in 0..4 {
            t.on_exit(Duration::from_secs(1));
        }
        t.reset();
        assert_eq!(t.failures(), 0);
        assert_eq!(
            t.on_exit(Duration::from_secs(1)),
            Duration::from_millis(500)
        );
    }

    #[test]
    fn the_default_wait_is_capped_at_five_minutes() {
        let mut t = RestartTracker::new(BackoffPolicy::default());
        let mut last = Duration::ZERO;
        for _ in 0..50 {
            last = t.on_exit(Duration::from_secs(1));
        }
        assert_eq!(last, Duration::from_secs(300));
    }

    #[test]
    fn a_stable_run_resets_the_backoff() {
        let mut t = RestartTracker::new(policy());
        for _ in 0..4 {
            t.on_exit(Duration::from_secs(1));
        }
        assert_eq!(t.failures(), 4);
        assert_eq!(
            delay(t.on_exit(Duration::from_secs(60))),
            Duration::from_millis(500)
        );
        assert_eq!(t.failures(), 1);
    }

    #[test]
    fn huge_failure_counts_do_not_overflow() {
        let mut t = RestartTracker::new(policy());
        for _ in 0..100 {
            assert!(delay(t.on_exit(Duration::ZERO)) <= Duration::from_secs(4));
        }
    }

    #[test]
    fn parse_response_maps_ok_and_errors() {
        assert_eq!(
            parse_response(&json!({"ok": true, "data": {"a": 1}})).unwrap(),
            json!({"a": 1})
        );
        let e = parse_response(&json!({"ok": false, "error": {"code": "busy", "message": "x"}}))
            .unwrap_err();
        assert_eq!((e.code.as_str(), e.message.as_str()), ("busy", "x"));
    }

    #[cfg(unix)]
    fn test_spec(script: PathBuf) -> SidecarSpec {
        SidecarSpec {
            node: PathBuf::from("/bin/sh"),
            script,
            sqlite_native: PathBuf::from("/dev/null"),
            env: vec![],
            strip_code_env: true,
        }
    }

    #[cfg(unix)]
    const ANSWER_LOOP: &str = "echo '{\"event\":\"ready\",\"data\":{}}'\nwhile read l; do\n  id=$(echo \"$l\" | sed 's/.*\"id\":\\([0-9]*\\).*/\\1/')\n  echo \"{\\\"id\\\":$id,\\\"ok\\\":true,\\\"data\\\":\\\"pong\\\"}\"\n  case \"$l\" in *shutdown*) exit 0;; esac\ndone\n";

    #[cfg(unix)]
    fn wait_for(sup: &Supervisor, want: SidecarState, secs: u64) -> bool {
        let deadline = Instant::now() + Duration::from_secs(secs);
        while sup.state() != want && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        sup.state() == want
    }

    #[cfg(unix)]
    fn count_starts(dir: &std::path::Path) -> usize {
        std::fs::read_to_string(dir.join("starts"))
            .map(|s| s.lines().count())
            .unwrap_or(0)
    }

    #[cfg(unix)]
    #[test]
    fn a_crashing_sidecar_is_never_given_up_on() {
        let dir = crate::home::guard::temp_dir("crash");
        std::fs::create_dir(&dir).unwrap();
        let script = dir.join("crash.sh");
        std::fs::write(
            &script,
            format!("echo x >> '{}/starts'\nexit 1\n", dir.display()),
        )
        .unwrap();
        let policy = BackoffPolicy {
            base: Duration::from_millis(10),
            cap: Duration::from_millis(40),
            stable_after: Duration::from_secs(30),
        };
        let sup = Supervisor::start(test_spec(script), policy, |_, _| {});
        let deadline = Instant::now() + Duration::from_secs(20);
        while count_starts(&dir) < 15 && Instant::now() < deadline {
            if sup.state() == SidecarState::Stopped {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        let starts = count_starts(&dir);
        let before_request = sup.state();
        let requested = Instant::now();
        let result = sup.request("status", Value::Null, Duration::from_secs(2));
        let request_time = requested.elapsed();
        let after_request = sup.state();
        let stopping = Instant::now();
        sup.stop();
        let stop_time = stopping.elapsed();
        std::fs::remove_dir_all(&dir).unwrap();

        assert!(starts >= 15, "only {starts} starts");
        assert_ne!(before_request, SidecarState::Stopped);
        assert_ne!(after_request, SidecarState::Stopped);
        let err = result.unwrap_err();
        assert!(
            matches!(err.code.as_str(), "sidecar_unavailable" | "sidecar_exited"),
            "unexpected error: {}",
            err.code,
        );
        assert!(request_time < Duration::from_secs(1), "request took {request_time:?}");
        assert!(stop_time < Duration::from_secs(5));
    }

    #[cfg(unix)]
    #[test]
    fn ten_quick_failures_then_success_comes_back() {
        let dir = crate::home::guard::temp_dir("tenfail");
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("flaky.sh");
        std::fs::write(
            &script,
            format!(
                "echo x >> '{d}/starts'\nn=$(wc -l < '{d}/starts')\nif [ \"$n\" -le 10 ]; then exit 1; fi\n{body}",
                d = dir.display(),
                body = ANSWER_LOOP
            ),
        )
        .unwrap();
        let policy = BackoffPolicy {
            base: Duration::from_millis(5),
            cap: Duration::from_millis(20),
            stable_after: Duration::from_secs(30),
        };
        let sup = Supervisor::start(test_spec(script), policy, |_, _| {});
        assert!(wait_for(&sup, SidecarState::Running, 20));
        assert_eq!(count_starts(&dir), 11);
        assert_eq!(
            sup.request("status", Value::Null, Duration::from_secs(5))
                .unwrap(),
            json!("pong")
        );
        sup.stop();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn retry_now_skips_the_wait() {
        let dir = crate::home::guard::temp_dir("retry");
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("once.sh");
        std::fs::write(
            &script,
            format!(
                "echo x >> '{d}/starts'\nn=$(wc -l < '{d}/starts')\nif [ \"$n\" -le 1 ]; then exit 1; fi\n{body}",
                d = dir.display(),
                body = ANSWER_LOOP
            ),
        )
        .unwrap();
        let policy = BackoffPolicy {
            base: Duration::from_secs(60),
            cap: Duration::from_secs(300),
            stable_after: Duration::from_secs(30),
        };
        let sup = Supervisor::start(test_spec(script), policy, |_, _| {});
        assert!(wait_for(&sup, SidecarState::Backoff, 10));
        assert_eq!(sup.failures(), 1);
        sup.retry_now();
        assert!(wait_for(&sup, SidecarState::Running, 5));
        sup.retry_now();
        thread::sleep(Duration::from_millis(300));
        assert_eq!(sup.state(), SidecarState::Running);
        assert_eq!(count_starts(&dir), 2);
        sup.stop();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_click_while_running_is_not_remembered_for_the_next_failure() {
        let dir = crate::home::guard::temp_dir("stale");
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("run.sh");
        std::fs::write(
            &script,
            format!("echo x >> '{d}/starts'\n{body}", d = dir.display(), body = ANSWER_LOOP),
        )
        .unwrap();
        let policy = BackoffPolicy {
            base: Duration::from_secs(60),
            cap: Duration::from_secs(300),
            stable_after: Duration::from_secs(30),
        };
        let sup = Supervisor::start(test_spec(script), policy, |_, _| {});
        assert!(wait_for(&sup, SidecarState::Running, 10));
        sup.retry_now();
        let _ = sup.request("shutdown", Value::Null, Duration::from_secs(5));
        assert!(wait_for(&sup, SidecarState::Backoff, 10));
        thread::sleep(Duration::from_millis(600));
        assert_eq!(sup.state(), SidecarState::Backoff);
        assert_eq!(count_starts(&dir), 1);
        sup.stop();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    fn picky_script(dir: &std::path::Path) -> PathBuf {
        let script = dir.join("picky.sh");
        std::fs::write(
            &script,
            format!(
                "echo x >> '{}/starts'\necho '{{\"event\":\"ready\",\"data\":{{}}}}'\nwhile read l; do\n  case \"$l\" in *ping*) id=$(echo \"$l\" | sed 's/.*\"id\":\\([0-9]*\\).*/\\1/'); echo \"{{\\\"id\\\":$id,\\\"ok\\\":true,\\\"data\\\":\\\"pong\\\"}}\";; *shutdown*) exit 0;; esac\ndone\n",
                dir.display()
            ),
        )
        .unwrap();
        script
    }

    #[cfg(unix)]
    #[test]
    fn a_helper_that_stops_answering_is_ended_and_restarted() {
        let dir = crate::home::guard::temp_dir("hung");
        std::fs::create_dir_all(&dir).unwrap();
        let sup = Supervisor::start(
            test_spec(picky_script(&dir)),
            BackoffPolicy { base: Duration::from_millis(50), ..policy() },
            |_, _| {},
        );
        assert!(wait_for(&sup, SidecarState::Running, 5));
        assert_eq!(count_starts(&dir), 1);
        let q = Duration::from_millis(300);
        assert_eq!(sup.request("hang", Value::Null, q).unwrap_err().code, "timeout");
        assert_eq!(count_starts(&dir), 1, "one silence is not a hang");
        assert_eq!(sup.request("hang", Value::Null, q).unwrap_err().code, "timeout");
        let deadline = Instant::now() + Duration::from_secs(10);
        while count_starts(&dir) < 2 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(count_starts(&dir), 2, "the second silence in a row ends the helper");
        assert!(wait_for(&sup, SidecarState::Running, 10));
        assert_eq!(sup.request("ping", Value::Null, Duration::from_secs(2)).unwrap(), json!("pong"));
        sup.stop();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn an_answer_between_two_silences_keeps_the_helper() {
        let dir = crate::home::guard::temp_dir("hungno");
        std::fs::create_dir_all(&dir).unwrap();
        let sup = Supervisor::start(
            test_spec(picky_script(&dir)),
            BackoffPolicy { base: Duration::from_millis(50), ..policy() },
            |_, _| {},
        );
        assert!(wait_for(&sup, SidecarState::Running, 5));
        let q = Duration::from_millis(300);
        assert!(sup.request("hang", Value::Null, q).is_err());
        assert_eq!(sup.request("ping", Value::Null, Duration::from_secs(2)).unwrap(), json!("pong"));
        assert!(sup.request("hang", Value::Null, q).is_err());
        assert_eq!(sup.request("ping", Value::Null, Duration::from_secs(2)).unwrap(), json!("pong"));
        thread::sleep(Duration::from_millis(500));
        assert_eq!(count_starts(&dir), 1);
        sup.stop();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn two_slow_by_design_requests_in_a_row_keep_the_helper() {
        let dir = crate::home::guard::temp_dir("slowby");
        std::fs::create_dir_all(&dir).unwrap();
        let sup = Supervisor::start(
            test_spec(picky_script(&dir)),
            BackoffPolicy { base: Duration::from_millis(50), ..policy() },
            |_, _| {},
        );
        assert!(wait_for(&sup, SidecarState::Running, 5));
        let slow = QUICK_REQUEST_MAX + Duration::from_millis(500);
        assert_eq!(sup.request("hang", Value::Null, slow).unwrap_err().code, "timeout");
        assert_eq!(sup.request("hang", Value::Null, slow).unwrap_err().code, "timeout");
        thread::sleep(Duration::from_millis(500));
        assert_eq!(count_starts(&dir), 1, "a slow request that timed out is not a hang");
        assert_eq!(sup.request("ping", Value::Null, Duration::from_secs(2)).unwrap(), json!("pong"));
        sup.stop();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn supervises_a_real_process_and_restarts_it() {
        let dir = crate::home::guard::temp_dir("sup");
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("fake.sh");
        std::fs::write(
            &script,
            "echo '{\"event\":\"ready\",\"data\":{}}'\nwhile read l; do\n  id=$(echo \"$l\" | sed 's/.*\"id\":\\([0-9]*\\).*/\\1/')\n  echo \"{\\\"id\\\":$id,\\\"ok\\\":true,\\\"data\\\":\\\"pong\\\"}\"\n  case \"$l\" in *shutdown*) exit 0;; esac\ndone\n",
        )
        .unwrap();
        let spec = SidecarSpec {
            node: PathBuf::from("/bin/sh"),
            script,
            sqlite_native: PathBuf::from("/dev/null"),
            env: vec![],
            strip_code_env: true,
        };
        let sup = Supervisor::start(
            spec,
            BackoffPolicy {
                base: Duration::from_millis(50),
                ..policy()
            },
            |_, _| {},
        );
        let deadline = Instant::now() + Duration::from_secs(5);
        while sup.state() != SidecarState::Running && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(sup.state(), SidecarState::Running);
        let pong = sup
            .request("status", Value::Null, Duration::from_secs(2))
            .unwrap();
        assert_eq!(pong, json!("pong"));
        sup.stop();
        assert_eq!(sup.state(), SidecarState::Stopped);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod hint_tests {
    use super::*;
    #[test]
    fn every_sidecar_code_has_a_sentence_with_a_next_step() {
        for (code, m) in [
            ("sidecar_unavailable", MSG_NOT_RUNNING),
            ("sidecar_unavailable", MSG_UNREACHABLE),
            ("timeout", MSG_TIMEOUT),
            ("sidecar_exited", MSG_EXITED),
        ] {
            assert!(m.contains("Quit Baoboo") || m.contains("try again"), "{code}: {m}");
            assert!(m.ends_with('.'), "{m}");
            for w in ["offline", "sidecar", "daemon", "bind", "roster", "wake", "stdin", "pipe"] {
                assert!(!m.to_lowercase().contains(w), "{w} in {m}");
            }
        }
    }
}
