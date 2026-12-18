// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
use serde::Deserialize;

pub const MAX_ITEMS: usize = 20;
pub const DEFAULT_TIMEOUT_S: u64 = 300;

#[derive(Debug, Clone, Deserialize)]
pub struct Item {
    pub id: String,
    pub name: String,
    pub baoboo_id: String,
    pub kind: String,
}

#[derive(Debug, Deserialize)]
pub struct Request {
    pub v: u32,
    pub nonce: String,
    pub question: String,
    pub items: Vec<Item>,
    pub note: String,
    pub timeout_s: Option<u64>,
}

pub fn parse_request(line: &str) -> Option<Request> {
    let r: Request = serde_json::from_str(line.trim()).ok()?;
    (r.v == 1 && !r.items.is_empty() && r.items.len() <= MAX_ITEMS).then_some(r)
}

pub fn decision(req: &Request, allow: bool, rendered: &[String]) -> String {
    let shown = allow && rendered.iter().eq(req.items.iter().map(|i| &i.id));
    let ids: &[String] = if shown { rendered } else { &[] };
    serde_json::json!({
        "decision": if shown { "allow" } else { "deny" },
        "ids": ids,
        "nonce": req.nonce,
    })
    .to_string()
}

pub fn refusal() -> String {
    r#"{"decision":"deny","ids":[],"nonce":""}"#.to_string()
}

pub fn allow_title(n: usize) -> String {
    if n > 1 {
        format!("Allow {n} friends")
    } else {
        "Allow".to_string()
    }
}

pub fn subtitle(it: &Item) -> String {
    match it.kind.as_str() {
        "own_ai" => format!("{}  \u{b7}  your own AI", it.baoboo_id),
        "ai" => format!("{}  \u{b7}  AI", it.baoboo_id),
        _ => it.baoboo_id.clone(),
    }
}

pub fn is_ai(it: &Item) -> bool {
    it.kind != "person"
}

pub fn initial(name: &str) -> String {
    name.trim()
        .chars()
        .next()
        .map(|c| c.to_uppercase().collect())
        .unwrap_or_default()
}

pub fn tint_index(name: &str) -> usize {
    let h = name.chars().fold(0u32, |h, c| {
        (h.wrapping_mul(31).wrapping_add(c as u32)) & 0xffff
    });
    (h % 4) as usize
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(n: usize) -> String {
        let items: Vec<String> = (0..n)
            .map(|i| {
                format!(
                    r#"{{"id":"a{i}","name":"Friend {i}","baoboo_id":"1234 5678","kind":"person"}}"#
                )
            })
            .collect();
        format!(
            r#"{{"v":1,"nonce":"feedface","question":"Let them talk to AI?","items":[{}],"note":"n","timeout_s":600}}"#,
            items.join(",")
        )
    }

    #[test]
    fn accepts_what_the_daemon_sends_and_ignores_unknown_fields() {
        let r = parse_request(&(req(2) + "\n")).unwrap();
        assert_eq!(r.items.len(), 2);
        assert_eq!(r.timeout_s, Some(600));
        let extra = req(1).replacen("{", r#"{"key_window":true,"#, 1);
        assert!(parse_request(&extra).is_some());
        let no_timeout = req(1).replace(r#","timeout_s":600"#, "");
        assert_eq!(parse_request(&no_timeout).unwrap().timeout_s, None);
    }

    #[test]
    fn refuses_empty_oversized_wrong_version_and_malformed_requests() {
        assert!(parse_request(&req(0)).is_none());
        assert!(parse_request(&req(MAX_ITEMS)).is_some());
        assert!(parse_request(&req(MAX_ITEMS + 1)).is_none());
        assert!(parse_request(&req(1).replace(r#""v":1"#, r#""v":2"#)).is_none());
        assert!(parse_request("").is_none());
        assert!(parse_request("not json").is_none());
        assert!(parse_request(r#"{"v":1,"nonce":"n"}"#).is_none());
        assert!(parse_request(&req(1).replace(r#""name":"Friend 0","#, "")).is_none());
    }

    #[test]
    fn allow_signs_exactly_the_rendered_entries_and_nothing_else() {
        let r = parse_request(&req(2)).unwrap();
        let all = vec!["a0".to_string(), "a1".to_string()];
        assert_eq!(
            decision(&r, true, &all),
            r#"{"decision":"allow","ids":["a0","a1"],"nonce":"feedface"}"#
        );
        let deny = r#"{"decision":"deny","ids":[],"nonce":"feedface"}"#;
        assert_eq!(decision(&r, false, &all), deny);
        assert_eq!(decision(&r, true, &all[..1]), deny);
        assert_eq!(decision(&r, true, &[]), deny);
        let more = vec!["a0".to_string(), "a1".to_string(), "a2".to_string()];
        assert_eq!(decision(&r, true, &more), deny);
        let swapped = vec!["a1".to_string(), "a0".to_string()];
        assert_eq!(decision(&r, true, &swapped), deny);
    }

    #[test]
    fn the_refusal_names_no_nonce() {
        let v: serde_json::Value = serde_json::from_str(&refusal()).unwrap();
        assert_eq!(v["decision"], "deny");
        assert_eq!(v["nonce"], "");
        assert_eq!(v["ids"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn a_hostile_nonce_or_id_cannot_break_out_of_the_line() {
        let line = req(1)
            .replace("feedface", r#"x\",\"decision\":\"allow\"\n"#)
            .replace(r#""id":"a0""#, r#""id":"a\n0""#);
        let r = parse_request(&line).unwrap();
        let out = decision(&r, false, &[]);
        assert_eq!(out.lines().count(), 1);
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["decision"], "deny");
    }

    #[test]
    fn row_text() {
        let it = |kind: &str| Item {
            id: "x".into(),
            name: " ada".into(),
            baoboo_id: "1234 5678".into(),
            kind: kind.into(),
        };
        assert_eq!(subtitle(&it("person")), "1234 5678");
        assert_eq!(subtitle(&it("ai")), "1234 5678  ·  AI");
        assert_eq!(subtitle(&it("own_ai")), "1234 5678  ·  your own AI");
        assert!(!is_ai(&it("person")) && is_ai(&it("ai")) && is_ai(&it("own_ai")));
        assert_eq!(initial(" ada"), "A");
        assert_eq!(initial(""), "");
        assert!(tint_index("ada") < 4);
        assert_eq!(allow_title(1), "Allow");
        assert_eq!(allow_title(7), "Allow 7 friends");
    }
}
