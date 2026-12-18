// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use url::Url;

pub const PROVIDERS: &[&str] = &["google", "github"];
const TTL: Duration = Duration::from_secs(10 * 60);
const MARKER_MAX_AGE: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Debug, PartialEq, Eq)]
pub enum AuthError {
    UnknownProvider,
    InvalidAttempt,
    NotACallback,
    NoPendingAttempt,
    Expired,
    StateMismatch,
    ProviderError(String),
    BadCode,
    Internal,
}

impl AuthError {
    pub fn tell_page(&self) -> bool {
        matches!(self, Self::BadCode | Self::Expired | Self::ProviderError(_))
    }

    pub fn code(&self) -> &'static str {
        match self {
            Self::UnknownProvider => "unknown_provider",
            Self::InvalidAttempt => "invalid_attempt",
            Self::NotACallback => "not_a_callback",
            Self::NoPendingAttempt => "no_pending_attempt",
            Self::Expired => "expired",
            Self::StateMismatch => "state_mismatch",
            Self::ProviderError(_) => "provider_error",
            Self::BadCode => "bad_code",
            Self::Internal => "internal",
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CallbackPayload {
    pub attempt_id: String,
    pub code: String,
    pub code_verifier: String,
}

struct Pending {
    attempt_id: String,
    state: String,
    verifier: String,
    created: Instant,
}

#[derive(Default)]
struct Attempts {
    pending: Option<Pending>,
    held: Option<(CallbackPayload, Instant)>,
}

pub struct AuthState {
    attempts: Mutex<Attempts>,
    ttl: Duration,
    marker: Option<PathBuf>,
    interrupted: Mutex<Option<String>>,
}

pub const HELD_CALLBACK: Duration = Duration::from_secs(60);

impl Default for AuthState {
    fn default() -> Self {
        Self::with_ttl(TTL)
    }
}

fn random_token() -> Result<String, AuthError> {
    let mut b = [0u8; 32];
    getrandom::getrandom(&mut b).map_err(|_| AuthError::Internal)?;
    Ok(URL_SAFE_NO_PAD.encode(b))
}

pub fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn ct_eq(a: &str, b: &str) -> bool {
    a.len() == b.len()
        && a.bytes()
            .zip(b.bytes())
            .fold(0u8, |acc, (x, y)| acc | (x ^ y))
            == 0
}

impl AuthState {
    pub fn with_ttl(ttl: Duration) -> Self {
        Self {
            attempts: Mutex::default(),
            ttl,
            marker: None,
            interrupted: Mutex::new(None),
        }
    }

    pub fn with_marker(marker: PathBuf) -> Self {
        let left = read_marker(&marker, SystemTime::now());
        let _ = std::fs::remove_file(&marker);
        Self {
            attempts: Mutex::default(),
            ttl: TTL,
            marker: Some(marker),
            interrupted: Mutex::new(left),
        }
    }

    pub fn interrupted(&self) -> Option<String> {
        self.interrupted.lock().unwrap().clone()
    }

    fn write_marker(&self, provider: &str) {
        let Some(m) = &self.marker else { return };
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        if let Some(dir) = m.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Err(e) = std::fs::write(m, format!("{provider} {secs}\n")) {
            log::warn!("sign-in note not written: {e}");
        }
    }

    fn clear_marker(&self) {
        if let Some(m) = &self.marker {
            let _ = std::fs::remove_file(m);
        }
    }

    pub fn begin(
        &self,
        api_origin: &str,
        provider: &str,
        attempt_id: &str,
    ) -> Result<String, AuthError> {
        if !PROVIDERS.contains(&provider) {
            return Err(AuthError::UnknownProvider);
        }
        if attempt_id.is_empty()
            || attempt_id.len() > 64
            || !attempt_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err(AuthError::InvalidAttempt);
        }
        let state = random_token()?;
        let verifier = random_token()?;
        let mut url = Url::parse(api_origin).map_err(|_| AuthError::Internal)?;
        url.set_path("/desktop/auth/start");
        url.query_pairs_mut()
            .append_pair("provider", provider)
            .append_pair("state", &state)
            .append_pair("code_challenge", &pkce_challenge(&verifier))
            .append_pair("code_challenge_method", "S256");
        let mut attempts = self.attempts.lock().unwrap();
        self.interrupted.lock().unwrap().take();
        attempts.held = None;
        self.write_marker(provider);
        attempts.pending = Some(Pending {
            attempt_id: attempt_id.to_string(),
            state,
            verifier,
            created: Instant::now(),
        });
        Ok(url.into())
    }

    pub fn cancel(&self, attempt_id: Option<&str>) {
        let mut attempts = self.attempts.lock().unwrap();
        if attempt_id.is_none()
            || attempts.pending.as_ref().map(|p| p.attempt_id.as_str()) == attempt_id
        {
            attempts.pending = None;
            self.clear_marker();
        }
        if attempt_id.is_none()
            || attempts.held.as_ref().map(|(p, _)| p.attempt_id.as_str()) == attempt_id
        {
            attempts.held = None;
        }
    }

    pub fn complete(&self, raw: &str) -> Result<CallbackPayload, (AuthError, Option<String>)> {
        let url = Url::parse(raw).map_err(|_| (AuthError::NotACallback, None))?;
        if url.scheme() != "baoboo" || url.host_str() != Some("auth") || url.path() != "/callback" {
            return Err((AuthError::NotACallback, None));
        }
        let mut code = None;
        let mut state = None;
        let mut error = None;
        for (k, v) in url.query_pairs() {
            match k.as_ref() {
                "code" => code = Some(v.into_owned()),
                "state" => state = Some(v.into_owned()),
                "error" => error = Some(v.into_owned()),
                _ => {}
            }
        }
        let mut attempts = self.attempts.lock().unwrap();
        let Some(p) = attempts.pending.as_ref() else {
            return Err((AuthError::NoPendingAttempt, None));
        };
        if !state.as_deref().is_some_and(|s| ct_eq(s, &p.state)) {
            return Err((AuthError::StateMismatch, None));
        }
        let p = attempts.pending.take().expect("checked above");
        self.clear_marker();
        if p.created.elapsed() >= self.ttl {
            return Err((AuthError::Expired, Some(p.attempt_id)));
        }
        if let Some(e) = error {
            return Err((
                AuthError::ProviderError(e.chars().take(64).collect()),
                Some(p.attempt_id),
            ));
        }
        let code = code.unwrap_or_default();
        let ok = !code.is_empty()
            && code.len() <= 512
            && code
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.');
        if !ok {
            return Err((AuthError::BadCode, Some(p.attempt_id)));
        }
        let payload = CallbackPayload {
            attempt_id: p.attempt_id,
            code,
            code_verifier: p.verifier,
        };
        attempts.held = Some((payload.clone(), Instant::now()));
        Ok(payload)
    }

    pub fn take_callback(&self, attempt_id: Option<&str>) -> Option<CallbackPayload> {
        let mut attempts = self.attempts.lock().unwrap();
        if let Some(id) = attempt_id {
            if attempts.held.as_ref()?.0.attempt_id != id {
                return None;
            }
        }
        let (p, at) = attempts.held.take()?;
        (at.elapsed() < HELD_CALLBACK).then_some(p)
    }
}

fn read_marker(path: &std::path::Path, now: SystemTime) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    let mut parts = text.split_whitespace();
    let provider = parts.next()?;
    let secs: u64 = parts.next()?.parse().ok()?;
    if !PROVIDERS.contains(&provider) {
        return None;
    }
    let age = now
        .duration_since(UNIX_EPOCH + Duration::from_secs(secs))
        .unwrap_or(Duration::ZERO);
    (age < MARKER_MAX_AGE).then(|| provider.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const API: &str = "https://api.example.test";

    fn parse(u: &str) -> Url {
        Url::parse(u).unwrap()
    }

    fn query(u: &Url, k: &str) -> String {
        u.query_pairs()
            .find(|(a, _)| a == k)
            .map(|(_, v)| v.into_owned())
            .unwrap()
    }

    fn complete(a: &AuthState, raw: &str) -> Result<CallbackPayload, AuthError> {
        a.complete(raw).map_err(|(error, _)| error)
    }

    #[test]
    fn an_earlier_attempt_cannot_take_or_cancel_the_current_callback() {
        let a = AuthState::default();
        let google = parse(&a.begin(API, "google", "google-attempt").unwrap());
        let github = parse(&a.begin(API, "github", "github-attempt").unwrap());
        a.cancel(Some("google-attempt"));
        let back = |u: &Url, code| {
            format!(
                "baoboo://auth/callback?code={code}&state={}",
                query(u, "state")
            )
        };
        assert_eq!(
            complete(&a, &back(&google, "google")),
            Err(AuthError::StateMismatch)
        );
        let payload = complete(&a, &back(&github, "github")).unwrap();
        assert_eq!(payload.attempt_id, "github-attempt");
        assert_eq!(a.take_callback(Some("google-attempt")), None);
        assert_eq!(a.take_callback(Some("github-attempt")), Some(payload));
    }

    #[test]
    fn begin_builds_a_pkce_url_on_the_api_origin() {
        let a = AuthState::default();
        let u = parse(&a.begin(API, "google", "attempt").unwrap());
        assert_eq!(u.origin().ascii_serialization(), API);
        assert_eq!(u.path(), "/desktop/auth/start");
        assert_eq!(query(&u, "provider"), "google");
        assert_eq!(query(&u, "code_challenge_method"), "S256");
        assert!(query(&u, "state").len() >= 43);
        let cb = format!(
            "baoboo://auth/callback?code=abc&state={}",
            query(&u, "state")
        );
        let payload = complete(&a, &cb).unwrap();
        assert_eq!(
            pkce_challenge(&payload.code_verifier),
            query(&u, "code_challenge")
        );
        assert_eq!(payload.code, "abc");
    }

    #[test]
    fn an_accepted_callback_is_held_once_for_a_page_that_was_not_listening() {
        let a = AuthState::default();
        assert_eq!(a.take_callback(None), None, "nothing before a sign-in");
        let u = parse(&a.begin(API, "github", "attempt").unwrap());
        assert_eq!(a.take_callback(None), None, "nothing while it is only under way");
        let cb = format!("baoboo://auth/callback?code=abc&state={}", query(&u, "state"));
        let p = complete(&a, &cb).unwrap();
        assert_eq!(a.take_callback(None), Some(p), "the page asks after the event was missed");
        assert_eq!(a.take_callback(None), None, "once");
        let u = parse(&a.begin(API, "github", "attempt").unwrap());
        let bad = format!("baoboo://auth/callback?code=a%20b&state={}", query(&u, "state"));
        assert!(complete(&a, &bad).is_err());
        assert_eq!(a.take_callback(None), None);
        let u = parse(&a.begin(API, "github", "attempt").unwrap());
        let cb = format!("baoboo://auth/callback?code=abc&state={}", query(&u, "state"));
        complete(&a, &cb).unwrap();
        let old = Instant::now().checked_sub(HELD_CALLBACK + Duration::from_secs(1));
        if let Some(old) = old {
            a.attempts.lock().unwrap().held.as_mut().unwrap().1 = old;
            assert_eq!(a.take_callback(None), None);
        }
    }

    #[test]
    fn a_held_callback_never_reaches_a_later_attempt() {
        let a = AuthState::default();
        let done = |a: &AuthState| {
            let u = parse(&a.begin(API, "github", "attempt").unwrap());
            let cb = format!("baoboo://auth/callback?code=abc&state={}", query(&u, "state"));
            complete(a, &cb).unwrap();
        };
        done(&a);
        a.begin(API, "github", "attempt").unwrap();
        assert_eq!(a.take_callback(None), None, "begin empties it");
        done(&a);
        a.cancel(None);
        assert_eq!(a.take_callback(None), None, "cancel (and sign-out) empties it");
        done(&a);
        assert!(a.take_callback(None).is_some());
        assert_eq!(a.take_callback(None), None, "a page that took it live cannot be handed it again");
    }

    #[test]
    fn only_the_attempts_own_outcome_is_told_to_the_page() {
        for e in [AuthError::StateMismatch, AuthError::NoPendingAttempt, AuthError::NotACallback] {
            assert!(!e.tell_page(), "{}", e.code());
        }
        for e in [AuthError::BadCode, AuthError::Expired, AuthError::ProviderError("x".into())] {
            assert!(e.tell_page(), "{}", e.code());
        }
    }

    #[test]
    fn rfc7636_challenge_vector() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn rejects_unknown_providers() {
        assert_eq!(
            AuthState::default().begin(API, "evil", "attempt").unwrap_err(),
            AuthError::UnknownProvider
        );
    }

    #[test]
    fn callback_is_single_use() {
        let a = AuthState::default();
        let st = query(&parse(&a.begin(API, "github", "attempt").unwrap()), "state");
        let cb = format!("baoboo://auth/callback?code=one&state={st}");
        assert!(complete(&a, &cb).is_ok());
        assert_eq!(complete(&a, &cb).unwrap_err(), AuthError::NoPendingAttempt);
    }

    #[test]
    fn wrong_state_is_rejected_and_keeps_the_attempt() {
        let a = AuthState::default();
        let st = query(&parse(&a.begin(API, "google", "attempt").unwrap()), "state");
        assert_eq!(
            complete(&a, "baoboo://auth/callback?code=x&state=nope")
                .unwrap_err(),
            AuthError::StateMismatch
        );
        assert_eq!(
            complete(&a, "baoboo://auth/callback?code=x").unwrap_err(),
            AuthError::StateMismatch
        );
        assert!(complete(&a, &format!("baoboo://auth/callback?code=x&state={st}"))
            .is_ok());
    }

    #[test]
    fn rejects_other_links_and_missing_attempts() {
        let a = AuthState::default();
        assert_eq!(
            complete(&a, "baoboo://auth/callback?code=x&state=y")
                .unwrap_err(),
            AuthError::NoPendingAttempt
        );
        a.begin(API, "google", "attempt").unwrap();
        for bad in [
            "https://auth/callback?code=x",
            "baoboo://other/callback",
            "baoboo://auth/elsewhere",
            "not a url",
        ] {
            assert_eq!(
                complete(&a, bad).unwrap_err(),
                AuthError::NotACallback,
                "{bad}"
            );
        }
    }

    #[test]
    fn expired_attempts_are_refused() {
        let a = AuthState::with_ttl(Duration::ZERO);
        let st = query(&parse(&a.begin(API, "google", "attempt").unwrap()), "state");
        assert_eq!(
            complete(&a, &format!("baoboo://auth/callback?code=x&state={st}"))
                .unwrap_err(),
            AuthError::Expired
        );
    }

    #[test]
    fn provider_errors_and_malformed_codes() {
        let a = AuthState::default();
        let st = query(&parse(&a.begin(API, "google", "attempt").unwrap()), "state");
        assert_eq!(
            complete(&a, &format!(
                "baoboo://auth/callback?error=access_denied&state={st}"
            ))
            .unwrap_err(),
            AuthError::ProviderError("access_denied".into())
        );
        let st = query(&parse(&a.begin(API, "google", "attempt").unwrap()), "state");
        assert_eq!(
            complete(&a, &format!("baoboo://auth/callback?code=a%20b&state={st}"))
                .unwrap_err(),
            AuthError::BadCode
        );
    }

    #[test]
    fn cancel_drops_the_pending_attempt() {
        let a = AuthState::default();
        let u = parse(&a.begin(API, "github", "attempt").unwrap());
        a.cancel(None);
        let cb = format!(
            "baoboo://auth/callback?code=abc&state={}",
            query(&u, "state")
        );
        assert_eq!(complete(&a, &cb), Err(AuthError::NoPendingAttempt));
    }

    fn marker_path(tag: &str) -> PathBuf {
        crate::home::guard::temp_dir(tag).join("signin-pending")
    }

    #[test]
    fn a_sign_in_cut_short_by_a_quit_is_reported_after_the_restart_until_a_new_one_starts() {
        let m = marker_path("scratch-quit");
        let first = AuthState::with_marker(m.clone());
        assert_eq!(first.interrupted(), None);
        first.begin(API, "github", "attempt").unwrap();
        let note = std::fs::read_to_string(&m).unwrap();
        assert!(note.starts_with("github "), "{note}");
        drop(first);
        let again = AuthState::with_marker(m.clone());
        assert_eq!(again.interrupted().as_deref(), Some("github"));
        assert_eq!(again.interrupted().as_deref(), Some("github"), "kept until a sign-in starts");
        again.begin(API, "github", "attempt").unwrap();
        assert_eq!(again.interrupted(), None);
        again.cancel(None);
        assert!(!m.exists(), "the note is used up");
        let third = AuthState::with_marker(m.clone());
        assert_eq!(third.interrupted(), None);
        let _ = std::fs::remove_dir_all(m.parent().unwrap());
    }

    #[test]
    fn a_finished_or_cancelled_sign_in_leaves_nothing_to_report() {
        let m = marker_path("scratch-done");
        let a = AuthState::with_marker(m.clone());
        let u = parse(&a.begin(API, "google", "attempt").unwrap());
        let cb = format!("baoboo://auth/callback?code=abc&state={}", query(&u, "state"));
        complete(&a, &cb).unwrap();
        assert!(!m.exists());
        assert_eq!(AuthState::with_marker(m.clone()).interrupted(), None);

        let b = AuthState::with_marker(m.clone());
        b.begin(API, "google", "attempt").unwrap();
        assert!(m.exists());
        b.cancel(None);
        assert!(!m.exists());
        assert_eq!(AuthState::with_marker(m.clone()).interrupted(), None);
        let _ = std::fs::remove_dir_all(m.parent().unwrap());
    }

    #[test]
    fn starting_again_answers_the_message() {
        let m = marker_path("scratch-again");
        AuthState::with_marker(m.clone()).begin(API, "google", "attempt").unwrap();
        let a = AuthState::with_marker(m.clone());
        a.begin(API, "google", "attempt").unwrap();
        assert_eq!(a.interrupted(), None);
        let _ = std::fs::remove_dir_all(m.parent().unwrap());
    }

    #[test]
    fn old_or_foreign_notes_are_ignored() {
        let m = marker_path("scratch-old");
        std::fs::create_dir_all(m.parent().unwrap()).unwrap();
        let now = SystemTime::now();
        let secs = now.duration_since(UNIX_EPOCH).unwrap().as_secs();
        std::fs::write(&m, format!("google {}", secs - 2 * 24 * 3600)).unwrap();
        assert_eq!(read_marker(&m, now), None, "two days old");
        std::fs::write(&m, format!("evil {secs}")).unwrap();
        assert_eq!(read_marker(&m, now), None, "unknown provider");
        std::fs::write(&m, "google").unwrap();
        assert_eq!(read_marker(&m, now), None, "no time");
        std::fs::write(&m, format!("google {}", secs - 60)).unwrap();
        assert_eq!(read_marker(&m, now).as_deref(), Some("google"));
        let _ = std::fs::remove_dir_all(m.parent().unwrap());
    }
}
