// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use serde_json::{json, Map, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

static MARKS: Mutex<Vec<(String, f64)>> = Mutex::new(Vec::new());
static LOG_READY: AtomicBool = AtomicBool::new(false);

pub fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

pub fn mark(name: &str) {
    let t = now_ms();
    let mut m = MARKS.lock().unwrap();
    if m.iter().any(|(n, _)| n == name) {
        return;
    }
    m.push((name.to_string(), t));
    if LOG_READY.load(Ordering::Relaxed) {
        let first = m.first().map(|(_, t0)| *t0).unwrap_or(t);
        log::info!("startup: {name} +{:.0}ms", t - first);
    }
}

pub fn logger_ready() {
    LOG_READY.store(true, Ordering::Relaxed);
    let m = MARKS.lock().unwrap();
    let first = m.first().map(|(_, t0)| *t0).unwrap_or(0.0);
    for (n, t) in m.iter() {
        log::info!("startup: {n} +{:.0}ms", t - first);
    }
}

pub fn marks_json() -> Value {
    let m = MARKS.lock().unwrap();
    let mut o = Map::new();
    for (n, t) in m.iter() {
        o.insert(n.clone(), json!(t));
    }
    Value::Object(o)
}
