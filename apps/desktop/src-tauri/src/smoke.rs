// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use serde_json::{Map, Value};
use std::path::PathBuf;
use std::sync::Mutex;

pub struct Smoke {
    path: PathBuf,
    data: Mutex<Map<String, Value>>,
}

pub const INIT_SCRIPT: &str = r#"
(function () {
  var violations = [];
  document.addEventListener("securitypolicyviolation", function (e) {
    violations.push(e.effectiveDirective + " " + (e.blockedURI || "inline") + " @" + (e.sourceFile || "").split("/").pop() + ":" + e.lineNumber + " " + (e.sample || "").slice(0, 60));
  });
  var rect = function (el) {
    if (!el) return null;
    var r = el.getBoundingClientRect();
    return [Math.round(r.width), Math.round(r.height)];
  };
  var epoch = function (ms) { return Math.round((performance.timeOrigin + ms) * 10) / 10; };
  var paints = {};
  try {
    new PerformanceObserver(function (l) {
      l.getEntries().forEach(function (e) { paints[e.name] = epoch(e.startTime); });
    }).observe({ type: "paint", buffered: true });
  } catch (e) {}
  var nav = function () {
    var n = performance.getEntriesByType("navigation")[0];
    return n ? { dom_content_loaded: epoch(n.domContentLoadedEventEnd), load: epoch(n.loadEventEnd) } : {};
  };
  var textAt = 0;
  var tick = function () {
    var text = ((document.body && document.body.innerText) || "").replace(/\s+/g, " ").slice(0, 400);
    if (!textAt && text.length > 20) textAt = Date.now();
    var report = {
      text: text,
      first_text: textAt,
      window: [window.innerWidth, window.innerHeight],
      root: rect(document.getElementById("root")),
      body: rect(document.body),
      images: document.images.length,
      brokenImages: Array.prototype.filter.call(document.images, function (i) { return i.complete && i.naturalWidth === 0; }).length,
      styles: Array.prototype.map.call(document.querySelectorAll("style"), function (s) {
        var rules = -1;
        try { rules = s.sheet ? s.sheet.cssRules.length : -1; } catch (e) {}
        return (s.id || "(anon)") + ":" + rules + (s.nonce ? ":nonce" : "");
      }),
      violations: violations.slice(0, 8),
      paint: paints,
      nav: nav(),
      origin: Math.round(performance.timeOrigin * 10) / 10
    };
    var t = "BAOBOO_SMOKE::" + JSON.stringify(report);
    if (document.title !== t) document.title = t;
  };
  setInterval(tick, 400);
})();
"#;

impl Smoke {
    pub fn from_out_path(path: Option<&str>) -> Option<Smoke> {
        let path = path?;
        Some(Smoke {
            path: PathBuf::from(path),
            data: Mutex::new(Map::new()),
        })
    }

    pub fn set(&self, key: &str, value: Value) {
        let mut d = self.data.lock().unwrap();
        d.insert(key.to_string(), value);
        let tmp = self.path.with_extension("tmp");
        if std::fs::write(&tmp, Value::Object(d.clone()).to_string()).is_ok() {
            let _ = std::fs::rename(&tmp, &self.path);
        }
    }

    pub fn quit_requested(&self) -> bool {
        let mut q = self.path.clone().into_os_string();
        q.push(".quit");
        PathBuf::from(q).exists()
    }
}
