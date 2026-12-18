// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

#![cfg_attr(not(baoboo_test_door), allow(dead_code))]

pub const BUILT_FOR_TEST_SERVER: bool = cfg!(baoboo_test_door);

pub fn allowed(api_origin: &str) -> bool {
    BUILT_FOR_TEST_SERVER && is_test_origin(api_origin)
}

pub fn is_test_origin(api_origin: &str) -> bool {
    crate::door_rule::door_on(Some(api_origin))
}

pub fn valid_name(name: &str) -> bool {
    match name.strip_prefix("ZZTEST-") {
        Some(rest) => {
            !rest.is_empty() && rest.len() <= 40 && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        }
        None => false,
    }
}

pub fn valid_secret(secret: &str) -> bool {
    (16..=512).contains(&secret.len()) && secret.bytes().all(|b| b.is_ascii_graphic())
}

#[derive(Debug, PartialEq, Eq)]
pub enum DoorError {
    NotAvailable,
    BadName,
    BadSecret,
    Refused(u16),
    Busy,
    ServerError(u16),
    Unreachable(String),
}

impl DoorError {
    pub fn code(&self) -> &'static str {
        match self {
            DoorError::NotAvailable => "not_available",
            DoorError::BadName | DoorError::BadSecret => "invalid_args",
            DoorError::Refused(_) => "forbidden",
            DoorError::Busy => "busy",
            DoorError::ServerError(_) => "server_error",
            DoorError::Unreachable(_) => "unreachable",
        }
    }
    pub fn message(&self) -> &'static str {
        match self {
            DoorError::NotAvailable => "Test sign-in is not available in this app.",
            DoorError::BadName => "Use a test name that starts with ZZTEST- followed by letters, digits or dashes, for example ZZTEST-alice.",
            DoorError::BadSecret => "Paste the test secret for this server (16 or more characters, no spaces).",
            DoorError::Refused(_) => "The test server did not accept this. Check the test secret, then try again. If it still fails, test sign-in may be off on this server.",
            DoorError::Busy => "The test server has had too many sign-ins just now. Wait a minute, then try again.",
            DoorError::ServerError(_) => "The test server answered with an error. Wait a minute, then try again. If it keeps happening, the test server needs a look.",
            DoorError::Unreachable(_) => "Baoboo couldn't reach the test server. Check your connection, then try again.",
        }
    }
}

pub fn status_error(status: u16) -> Option<DoorError> {
    match status {
        200..=299 => None,
        401 | 403 | 404 => Some(DoorError::Refused(status)),
        400 | 422 => Some(DoorError::BadName),
        429 => Some(DoorError::Busy),
        s => Some(DoorError::ServerError(s)),
    }
}

pub fn token_of(body: &[u8]) -> Result<String, DoorError> {
    let v: serde_json::Value =
        serde_json::from_slice(body).map_err(|_| DoorError::ServerError(200))?;
    match v.get("token").and_then(|t| t.as_str()) {
        Some(t) if !t.is_empty() => Ok(t.to_string()),
        _ => Err(DoorError::ServerError(200)),
    }
}

pub fn check(api_origin: &str, name: &str, secret: &str) -> Result<(), DoorError> {
    if !allowed(api_origin) {
        return Err(DoorError::NotAvailable);
    }
    if !valid_name(name) {
        return Err(DoorError::BadName);
    }
    if !valid_secret(secret) {
        return Err(DoorError::BadSecret);
    }
    Ok(())
}

#[cfg(baoboo_test_door)]
pub async fn sign_in(
    http: &reqwest::Client,
    api_origin: &str,
    name: &str,
    secret: &str,
) -> Result<String, DoorError> {
    check(api_origin, name, secret)?;
    let url = format!("{}/__test/login", api_origin.trim_end_matches('/'));
    let body = serde_json::json!({ "name": name }).to_string();
    let r = http
        .post(url)
        .header("content-type", "application/json")
        .header("x-test-login-secret", secret)
        .body(body)
        .send()
        .await
        .map_err(|e| DoorError::Unreachable(e.to_string()))?;
    if let Some(e) = status_error(r.status().as_u16()) {
        return Err(e);
    }
    let bytes = r.bytes().await.map_err(|_| DoorError::ServerError(200))?;
    token_of(&bytes)
}

#[cfg(not(baoboo_test_door))]
pub async fn sign_in(
    _http: &reqwest::Client,
    _api_origin: &str,
    _name: &str,
    _secret: &str,
) -> Result<String, DoorError> {
    Err(DoorError::NotAvailable)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::door_rule::PRODUCTION_API;

    #[test]
    fn production_is_never_a_test_origin() {
        for o in [PRODUCTION_API, "https://api.heybaoboo.com/", "HTTPS://API.HEYBAOBOO.COM"] {
            assert!(!is_test_origin(o), "{o}");
            assert!(!allowed(o), "{o}");
            assert_eq!(check(o, "ZZTEST-alice", "0123456789abcdef"), Err(DoorError::NotAvailable));
        }
        assert!(is_test_origin("https://api.test.example"));
        assert!(is_test_origin("http://127.0.0.1:3000"));
        assert!(!is_test_origin("file:///etc"));
    }

    #[test]
    fn names_follow_the_servers_rule() {
        assert!(valid_name("ZZTEST-alice"));
        assert!(valid_name("ZZTEST-a-1"));
        for bad in ["ZZTEST-", "alice", "zztest-alice", "ZZTEST-al ice", "ZZTEST-ä", &format!("ZZTEST-{}", "a".repeat(41))] {
            assert!(!valid_name(bad), "{bad}");
        }
    }

    #[test]
    fn secrets_are_visible_ascii_of_16_or_more() {
        assert!(valid_secret("0123456789abcdef"));
        assert!(!valid_secret("short"));
        assert!(!valid_secret("0123456789abcdef with space"));
        assert!(!valid_secret("0123456789abcdef\n"));
    }

    #[test]
    fn the_token_is_read_from_the_answer() {
        assert_eq!(token_of(br#"{"v":1,"token":"abc.def"}"#), Ok("abc.def".to_string()));
        assert!(token_of(br#"{"v":1}"#).is_err());
        assert!(token_of(b"<html>").is_err());
    }

    #[test]
    fn messages_are_plain_sentences_with_a_next_step() {
        for e in [
            DoorError::NotAvailable,
            DoorError::BadName,
            DoorError::BadSecret,
            DoorError::Refused(403),
            DoorError::Busy,
            DoorError::ServerError(500),
            DoorError::Unreachable("x".into()),
        ] {
            assert!(e.message().ends_with('.'), "{e:?}");
        }
    }

    #[test]
    fn every_answer_from_the_server_is_named_as_such() {
        for ok in [200, 201, 204] {
            assert_eq!(status_error(ok), None, "{ok}");
        }
        for refused in [401, 403, 404] {
            assert_eq!(status_error(refused), Some(DoorError::Refused(refused)));
        }
        assert_eq!(status_error(400), Some(DoorError::BadName));
        assert_eq!(status_error(422), Some(DoorError::BadName));
        assert_eq!(status_error(429), Some(DoorError::Busy));
        for err in [405, 409, 500, 502, 503, 504] {
            assert_eq!(status_error(err), Some(DoorError::ServerError(err)), "{err}");
        }
        for s in [400, 429, 500, 502, 503] {
            let m = status_error(s).unwrap().message();
            assert!(!m.contains("couldn't reach") && !m.contains("connection"), "{s}: {m}");
        }
        for body in [&br#"{"v":1}"#[..], b"<html>", b""] {
            assert!(matches!(token_of(body), Err(DoorError::ServerError(200))));
        }
        assert!(DoorError::Unreachable("x".into()).message().contains("couldn't reach"));
    }

    #[cfg(not(baoboo_test_door))]
    #[test]
    fn without_the_build_flag_nothing_is_allowed() {
        assert!(!BUILT_FOR_TEST_SERVER);
        assert!(!allowed("https://api.test.example"));
        let r = tauri::async_runtime::block_on(sign_in(
            &reqwest::Client::new(),
            "https://api.test.example",
            "ZZTEST-alice",
            "0123456789abcdef",
        ));
        assert_eq!(r, Err(DoorError::NotAvailable));
    }
}
