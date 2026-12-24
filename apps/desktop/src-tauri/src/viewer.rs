// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use serde_json::{json, Value};
use std::sync::Mutex;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Viewer {
    Unknown,
    SignedIn(String),
    Left(Option<String>),
}

impl Viewer {
    pub fn owner(&self, for_signed_in_only: bool) -> Option<&str> {
        match self {
            Viewer::SignedIn(id) => Some(id.as_str()),
            Viewer::Left(Some(id)) if !for_signed_in_only => Some(id.as_str()),
            _ => None,
        }
    }

    pub fn is(&self, account: &str) -> Option<bool> {
        match self {
            Viewer::SignedIn(id) => Some(id.eq_ignore_ascii_case(account)),
            Viewer::Left(_) => Some(false),
            Viewer::Unknown => None,
        }
    }

    pub fn args(&self, for_signed_in_only: bool) -> Value {
        match self.owner(for_signed_in_only) {
            Some(id) if matches!(self, Viewer::Left(_)) => json!({ "owner": id, "left": true }),
            id => json!({ "owner": id }),
        }
    }
}

#[derive(Debug)]
pub struct ViewerCache(Mutex<(u64, Viewer)>);

impl Default for ViewerCache {
    fn default() -> Self {
        ViewerCache(Mutex::new((0, Viewer::Unknown)))
    }
}

impl ViewerCache {
    fn lock(&self) -> std::sync::MutexGuard<'_, (u64, Viewer)> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn get(&self) -> (u64, Viewer) {
        self.lock().clone()
    }

    pub fn signed_in(&self) {
        let mut g = self.lock();
        g.0 += 1;
        g.1 = Viewer::Unknown;
    }

    pub fn signed_out(&self) {
        let mut g = self.lock();
        g.0 += 1;
        let left = match &g.1 {
            Viewer::SignedIn(id) => Some(id.clone()),
            Viewer::Left(l) => l.clone(),
            Viewer::Unknown => None,
        };
        g.1 = Viewer::Left(left);
    }

    pub fn learned(&self, gen: u64, v: Viewer) -> Viewer {
        let mut g = self.lock();
        if g.0 == gen {
            g.1 = v.clone();
        }
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signed_in_sends_its_own_id() {
        let v = Viewer::SignedIn("a".into());
        assert_eq!(v.args(false), json!({ "owner": "a" }));
        assert_eq!(v.args(true), json!({ "owner": "a" }));
    }

    #[test]
    fn nobody_and_unknown_send_null() {
        assert_eq!(Viewer::Left(None).args(false), json!({ "owner": null }));
        assert_eq!(Viewer::Unknown.args(false), json!({ "owner": null }));
    }

    #[test]
    fn only_the_signed_in_account_is_the_one_signed_in() {
        assert_eq!(Viewer::SignedIn("a".into()).is("A"), Some(true));
        assert_eq!(Viewer::SignedIn("b".into()).is("a"), Some(false));
        assert_eq!(Viewer::Left(Some("a".into())).is("a"), Some(false));
        assert_eq!(Viewer::Unknown.is("a"), None);
    }

    #[test]
    fn the_account_that_left_is_kept_for_the_stop_button_only() {
        let c = ViewerCache::default();
        let (g, _) = c.get();
        c.learned(g, Viewer::SignedIn("a".into()));
        c.signed_out();
        let (_, v) = c.get();
        assert_eq!(v, Viewer::Left(Some("a".into())));
        assert_eq!(v.owner(false), Some("a"));
        assert_eq!(v.owner(true), None);
        assert_eq!(v.args(false), json!({ "owner": "a", "left": true }));
        assert_eq!(v.args(true), json!({ "owner": null }));
    }

    #[test]
    fn a_new_sign_in_forgets_the_last_account() {
        let c = ViewerCache::default();
        let (g, _) = c.get();
        c.learned(g, Viewer::SignedIn("a".into()));
        c.signed_out();
        c.signed_in();
        assert_eq!(c.get().1, Viewer::Unknown);
    }

    #[test]
    fn an_answer_from_before_a_change_is_not_stored() {
        let c = ViewerCache::default();
        let (g, _) = c.get();
        c.signed_in();
        c.learned(g, Viewer::SignedIn("a".into()));
        assert_eq!(c.get().1, Viewer::Unknown);
    }
}
