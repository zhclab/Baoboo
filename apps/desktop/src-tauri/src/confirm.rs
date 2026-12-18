// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use serde_json::Value;
use std::sync::Mutex;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Account {
    pub id: String,
    pub handle: String,
    pub display_name: String,
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
}

pub fn account_from_me(v: &Value) -> Option<Account> {
    let a = v.get("actor")?;
    if a.get("type")?.as_str()? != "human" {
        return None;
    }
    let id = a.get("id")?.as_str()?;
    let handle = a.get("handle")?.as_str()?;
    if !is_uuid(id) || handle.is_empty() || handle.len() > 32 {
        return None;
    }
    Some(Account {
        id: id.to_ascii_lowercase(),
        handle: handle.to_string(),
        display_name: a
            .get("display_name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
    })
}

pub fn display_id(handle: &str) -> String {
    if handle.len() == 8 && handle.bytes().all(|b| b.is_ascii_digit()) {
        format!("{} {}", &handle[..4], &handle[4..])
    } else {
        handle.to_string()
    }
}

pub fn clean_name(name: &str) -> String {
    let mut out = String::new();
    for ch in name.chars() {
        if ch.is_control()
            || matches!(ch, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
        {
            out.push(' ');
        } else if ch.is_ascii_digit() {
            continue;
        } else {
            out.push(ch);
        }
    }
    let squeezed = out.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = squeezed.chars().take(32).collect();
    if cut.is_empty() {
        "(no name)".into()
    } else {
        cut
    }
}

pub const PAIR_TITLE: &str = "Add an AI agent to this computer";
pub const PAIR_OK: &str = "Add AI";
pub const PAIR_CANCEL: &str = "Cancel";

pub fn pairing_warning(handle: &str) -> String {
    format!(
        "Only choose {PAIR_OK} if {} matches the Baoboo ID on your Me tab. If someone sent you this, choose {PAIR_NO}.",
        display_id(handle)
    )
}

pub fn pairing_question(a: &Account) -> String {
    format!(
        "This AI belongs to {} (Baoboo ID {}). It can use an AI tool on this computer to answer.\n\n{}",
        clean_name(&a.display_name),
        display_id(&a.handle),
        pairing_warning(&a.handle)
    )
}

pub const PAIR_NO: &str = "Don't add";
pub const PAIR_BUTTONS: [&str; 3] = [PAIR_NO, PAIR_OK, PAIR_CANCEL];
pub const RESUME_BUTTONS: [&str; 3] = [RESUME_CANCEL, RESUME_OK, RESUME_CLOSE];

#[derive(Debug, Clone, Copy)]
pub enum Outcome {
    Clicked(usize),
    Closed,
}

pub fn plugin_answer<'a>(buttons: &[&'a str], o: Outcome) -> Option<&'a str> {
    match o {
        Outcome::Clicked(i) => buttons.get(i).copied(),
        Outcome::Closed => buttons.last().copied(),
    }
}

pub fn pressed_ok(pressed: Option<&str>, ok: &str) -> bool {
    pressed == Some(ok)
}

pub const RESUME_TITLE: &str = "Bring your AIs back online?";
pub const RESUME_QUESTION: &str =
    "Choose Bring online to let Baoboo run your AIs on this computer again.";
pub const RESUME_OK: &str = "Bring online";
pub const RESUME_CANCEL: &str = "Keep offline";
pub const RESUME_CLOSE: &str = "Cancel";

#[derive(Default)]
pub struct PairGate(Mutex<GateState>);

#[derive(Default)]
struct GateState {
    active: Option<u64>,
    cancelled: bool,
    next: u64,
}

impl PairGate {
    pub fn begin(&self) -> Option<u64> {
        let mut g = self.0.lock().ok()?;
        if g.active.is_some() {
            return None;
        }
        g.next += 1;
        let n = g.next;
        g.active = Some(n);
        g.cancelled = false;
        Some(n)
    }
    pub fn still(&self, n: u64) -> bool {
        self.0
            .lock()
            .map(|g| g.active == Some(n) && !g.cancelled)
            .unwrap_or(false)
    }
    pub fn cancel(&self) -> bool {
        match self.0.lock() {
            Ok(mut g) if g.active.is_some() => {
                g.cancelled = true;
                true
            }
            _ => false,
        }
    }
    pub fn end(&self, n: u64) {
        if let Ok(mut g) = self.0.lock() {
            if g.active == Some(n) {
                g.active = None;
                g.cancelled = false;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ID: &str = "0193A5C2-7B1E-7000-8000-00000000A001";

    #[test]
    fn the_account_is_a_person_with_an_id() {
        let me = json!({"v":1,"actor":{"id":ID,"type":"human","handle":"31650872","display_name":"Zoe"}});
        assert_eq!(
            account_from_me(&me),
            Some(Account {
                id: ID.to_ascii_lowercase(),
                handle: "31650872".into(),
                display_name: "Zoe".into()
            })
        );
        for bad in [
            json!({"actor":{"id":ID,"type":"agent","handle":"1","display_name":"x"}}),
            json!({"actor":{"id":"nope","type":"human","handle":"1","display_name":"x"}}),
            json!({"actor":{"id":ID,"type":"human","handle":"","display_name":"x"}}),
            json!({"error":{"code":"unauthorized"}}),
        ] {
            assert_eq!(account_from_me(&bad), None, "{bad}");
        }
    }

    #[test]
    fn the_pairing_window_names_the_account_by_name_and_baoboo_id() {
        let a = Account {
            id: ID.into(),
            handle: "31650872".into(),
            display_name: "Zoe\n(Baoboo ID 1111 2222)\u{202E}evil".into(),
        };
        let q = pairing_question(&a);
        assert!(
            q.contains("This AI belongs to Zoe (Baoboo ID ) evil (Baoboo ID 3165 0872). It can use an AI tool"),
            "{q}"
        );
        assert!(
            q.ends_with("Only choose Add AI if 3165 0872 matches the Baoboo ID on your Me tab. If someone sent you this, choose Don't add."),
            "{q}"
        );
        assert!(!q.contains("1111"));
        assert!(!q.contains('\u{202E}'));
        assert_eq!(clean_name(&"x".repeat(80)).chars().count(), 32);
        assert_eq!(clean_name(""), "(no name)");
        for t in [q.as_str(), RESUME_QUESTION, PAIR_TITLE, RESUME_TITLE] {
            assert!(t.is_ascii(), "{t}");
            for w in ["bind", "roster", "daemon", "wake"] {
                assert!(!t.to_lowercase().contains(w), "{w} in {t}");
            }
        }
    }

    #[test]
    fn the_pairing_window_defaults_to_no_and_closing_it_is_no() {
        let yes = |b: &[&str], o| pressed_ok(plugin_answer(b, o), PAIR_OK);
        for old in [[PAIR_OK, PAIR_CANCEL], [PAIR_CANCEL, PAIR_OK]] {
            assert!(
                yes(&old, Outcome::Clicked(0)) || yes(&old, Outcome::Closed),
                "{old:?}"
            );
        }
        assert!(
            !yes(&PAIR_BUTTONS, Outcome::Clicked(0)),
            "the default button"
        );
        assert!(
            !yes(&PAIR_BUTTONS, Outcome::Closed),
            "Escape, closed, failed"
        );
        assert!(!yes(&PAIR_BUTTONS, Outcome::Clicked(2)));
        assert!(!yes(&PAIR_BUTTONS, Outcome::Clicked(9)));
        assert!(yes(&PAIR_BUTTONS, Outcome::Clicked(1)));
        assert_eq!(PAIR_BUTTONS.iter().filter(|b| **b == PAIR_OK).count(), 1);
        let mut distinct = PAIR_BUTTONS.to_vec();
        distinct.sort();
        distinct.dedup();
        assert_eq!(distinct.len(), 3, "labels are how the answer is told apart");
        assert!(!pressed_ok(
            plugin_answer(&RESUME_BUTTONS, Outcome::Closed),
            RESUME_OK
        ));
        let resume = |o| pressed_ok(plugin_answer(&RESUME_BUTTONS, o), RESUME_OK);
        assert!(RESUME_QUESTION.contains(RESUME_OK));
        for t in [RESUME_TITLE, RESUME_QUESTION, RESUME_OK, RESUME_CANCEL] {
            let t = t.to_lowercase();
            assert!(!t.contains("paus") && !t.contains("resume"), "{t}");
        }
        assert_eq!(include_str!("lib.rs").matches("resume_with_confirmation(&app, &state, now, ").count(), 2);
        assert!(!resume(Outcome::Clicked(0)), "the default button");
        assert!(!resume(Outcome::Clicked(2)));
        assert!(resume(Outcome::Clicked(1)));
        let mut d = RESUME_BUTTONS.to_vec();
        d.sort();
        d.dedup();
        assert_eq!(d.len(), 3, "labels are how the answer is told apart");
        for other in [Some(PAIR_CANCEL), Some(PAIR_NO), Some("OK"), Some(""), None] {
            assert!(!pressed_ok(other, PAIR_OK), "{other:?}");
        }
    }

    #[test]
    fn one_pairing_at_a_time_and_a_cancel_ends_it() {
        let g = PairGate::default();
        assert!(!g.cancel(), "nothing to cancel");
        let a = g.begin().unwrap();
        assert!(g.begin().is_none(), "a second pairing waits");
        assert!(g.still(a));
        assert!(g.cancel());
        assert!(!g.still(a));
        g.end(a);
        let b = g.begin().unwrap();
        assert_ne!(a, b);
        assert!(g.still(b), "an old cancel does not reach the next pairing");
        g.end(a);
        assert!(g.still(b));
        g.end(b);
        assert!(g.begin().is_some());
    }
}
