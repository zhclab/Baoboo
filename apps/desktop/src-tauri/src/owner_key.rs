// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use crate::keychain::{KeychainError, SecretStore};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair};
use sha2::{Digest, Sha256};

pub const DOMAIN_LINE: &str = "baoboo-owner-turn/v1\n";
pub const TURN_SCHEMA: &str = "baoboo/owner-turn@1";
pub const DEVICE_SCHEMA: &str = "baoboo/owner-device@1";
const ATTACHMENTS_MAX: usize = 10;
const NAME_MAX: usize = 64;

#[derive(Debug, PartialEq, Eq)]
pub enum OwnerKeyError {
    InvalidArgs(&'static str),
    Store(String),
    Denied(String),
}

impl OwnerKeyError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidArgs(_) => "invalid_args",
            Self::Store(_) => "keychain_unavailable",
            Self::Denied(_) => "keychain_denied",
        }
    }
    pub fn message(&self) -> String {
        match self {
            Self::InvalidArgs("text too long") => "That message is too long. Shorten it and send it again.",
            Self::InvalidArgs("too many attachments") => "You can attach up to 10 files. Remove a few and send the message again.",
            Self::InvalidArgs("control character") => "This contains a character Baoboo can't use. Check the text and try again.",
            Self::InvalidArgs("the action is too large to show whole") => "This action is too long to review here. Ask your AI to try a smaller step.",
            Self::InvalidArgs("attachment hash") => "Baoboo couldn't verify a file. Attach it again and resend the message.",
            Self::InvalidArgs(_) => "Baoboo couldn't check the details. Open your AI in Baoboo and try again.",
            Self::Store(_) => "The app's key could not be read. Try again.",
            Self::Denied(_) => crate::MSG_KEYCHAIN_DENIED,
        }.to_string()
    }
}

impl From<KeychainError> for OwnerKeyError {
    fn from(e: KeychainError) -> Self {
        match e {
            KeychainError::Denied(w) => Self::Denied(w),
            other => Self::Store(format!("{other:?}")),
        }
    }
}

pub struct DeviceKey {
    pair: Ed25519KeyPair,
}

const OWNER_SEP: char = '.';

fn parse(entry: &str) -> Option<(&str, DeviceKey)> {
    let (owner, b64) = entry.trim().split_once(OWNER_SEP)?;
    let pair = Ed25519KeyPair::from_pkcs8(&URL_SAFE_NO_PAD.decode(b64).ok()?).ok()?;
    Some((owner, DeviceKey { pair }))
}

impl DeviceKey {
    pub fn stored(store: &dyn SecretStore, owner_id: &str) -> Result<Option<Self>, OwnerKeyError> {
        let owner = id(owner_id, "owner id")?;
        Ok(store
            .get()?
            .as_deref()
            .and_then(parse)
            .and_then(|(o, key)| (o == owner).then_some(key)))
    }

    pub fn load_or_create(store: &dyn SecretStore, owner_id: &str) -> Result<Self, OwnerKeyError> {
        if let Some(key) = Self::stored(store, owner_id)? {
            return Ok(key);
        }
        let owner = id(owner_id, "owner id")?;
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new())
            .map_err(|_| OwnerKeyError::Store("no randomness".into()))?;
        store.set(&format!(
            "{owner}{OWNER_SEP}{}",
            URL_SAFE_NO_PAD.encode(pkcs8.as_ref())
        ))?;
        Self::stored(store, owner_id)?.ok_or_else(|| OwnerKeyError::Store("not stored".into()))
    }

    #[cfg(test)]
    pub fn from_pkcs8(pkcs8: &[u8]) -> Self {
        Self {
            pair: Ed25519KeyPair::from_pkcs8_maybe_unchecked(pkcs8).unwrap(),
        }
    }

    pub fn public_key_b64(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.pair.public_key().as_ref())
    }
    pub fn key_id(&self) -> String {
        hex(&Sha256::digest(self.pair.public_key().as_ref())[..16])
    }
    fn sign_body(&self, body: &str) -> String {
        let mut bytes = DOMAIN_LINE.as_bytes().to_vec();
        bytes.extend_from_slice(body.as_bytes());
        URL_SAFE_NO_PAD.encode(self.pair.sign(&bytes).as_ref())
    }
}

pub fn retire(store: &dyn SecretStore) -> Result<Option<String>, OwnerKeyError> {
    let Some(entry) = store.get()? else {
        return Ok(None);
    };
    store.clear()?;
    Ok(parse(&entry).map(|(_, key)| key.key_id()))
}

pub fn device_code(key_id_hex: &str) -> String {
    let n = u32::from_str_radix(key_id_hex.get(..8).unwrap_or("0"), 16).unwrap_or(0) % 1_000_000;
    let d = format!("{n:06}");
    format!("{} {}", &d[..3], &d[3..])
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn id(s: &str, what: &'static str) -> Result<String, OwnerKeyError> {
    let l = s.to_ascii_lowercase();
    let ok = l.len() == 36
        && l.char_indices().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == '-'
            } else {
                c.is_ascii_hexdigit()
            }
        });
    if ok {
        Ok(l)
    } else {
        Err(OwnerKeyError::InvalidArgs(what))
    }
}

fn sha256_hex(s: &str) -> Result<String, OwnerKeyError> {
    let l = s.to_ascii_lowercase();
    if l.len() == 64 && l.chars().all(|c| c.is_ascii_hexdigit()) {
        Ok(l)
    } else {
        Err(OwnerKeyError::InvalidArgs("attachment hash"))
    }
}

fn request_id(s: &str) -> Result<String, OwnerKeyError> {
    let ok = !s.is_empty()
        && s.len() <= 200
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if ok {
        Ok(s.to_string())
    } else {
        Err(OwnerKeyError::InvalidArgs("request id"))
    }
}

pub fn device_name(raw: &str) -> String {
    let base = raw.trim().trim_end_matches(".local");
    let mut out = String::new();
    for c in base.chars() {
        let c = if c.is_ascii_alphanumeric() || " '._()-".contains(c) {
            c
        } else {
            ' '
        };
        if c == ' ' && out.ends_with(' ') {
            continue;
        }
        out.push(c);
    }
    let mut t: String = out.trim().chars().take(NAME_MAX).collect();
    t = t.trim().to_string();
    if t.is_empty() {
        "Baoboo app".to_string()
    } else {
        t
    }
}

pub fn iso_ms(unix_ms: u64) -> String {
    let secs = unix_ms / 1000;
    let ms = unix_ms % 1000;
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{ms:03}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

enum V {
    S(String),
    A(Vec<String>),
}

fn jstr(s: &str) -> Result<String, OwnerKeyError> {
    if s.chars()
        .any(|c| (c as u32) < 0x20 || (0x7f..=0x9f).contains(&(c as u32)))
    {
        return Err(OwnerKeyError::InvalidArgs("control character"));
    }
    Ok(format!(
        "\"{}\"",
        s.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}

fn canon(mut members: Vec<(&'static str, V)>) -> Result<String, OwnerKeyError> {
    members.sort_by(|a, b| a.0.cmp(b.0));
    let mut out = Vec::new();
    for (k, v) in members {
        let val = match v {
            V::S(s) => jstr(&s)?,
            V::A(a) => format!(
                "[{}]",
                a.iter()
                    .map(|s| jstr(s))
                    .collect::<Result<Vec<_>, _>>()?
                    .join(",")
            ),
        };
        out.push(format!("\"{k}\":{val}"));
    }
    Ok(format!("{{{}}}", out.join(",")))
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct TurnArgs {
    pub owner_id: String,
    pub ai_id: String,
    pub conversation_id: String,
    pub client_msg_id: String,
    pub text: String,
    pub attachments: Vec<String>,
}

pub fn sign_turn(
    key: &DeviceKey,
    a: &TurnArgs,
    now_ms: u64,
) -> Result<serde_json::Value, OwnerKeyError> {
    if a.attachments.len() > ATTACHMENTS_MAX {
        return Err(OwnerKeyError::InvalidArgs("too many attachments"));
    }
    if a.text.chars().count() > 32_768 {
        return Err(OwnerKeyError::InvalidArgs("text too long"));
    }
    let signed_at = iso_ms(now_ms);
    let key_id = key.key_id();
    let body = canon(vec![
        ("kind", V::S("turn".into())),
        ("owner_id", V::S(id(&a.owner_id, "owner id")?)),
        ("ai_id", V::S(id(&a.ai_id, "AI id")?)),
        ("conversation_id", V::S(id(&a.conversation_id, "chat id")?)),
        ("client_msg_id", V::S(id(&a.client_msg_id, "message id")?)),
        ("text_sha256", V::S(hex(&Sha256::digest(a.text.as_bytes())))),
        (
            "attachments",
            V::A(
                a.attachments
                    .iter()
                    .map(|h| sha256_hex(h))
                    .collect::<Result<_, _>>()?,
            ),
        ),
        ("signed_at", V::S(signed_at.clone())),
        ("key_id", V::S(key_id.clone())),
    ])?;
    Ok(serde_json::json!({
        "schema": TURN_SCHEMA,
        "v": 1,
        "key_id": key_id,
        "signed_at": signed_at,
        "sig": key.sign_body(&body),
    }))
}

pub fn sign_register(
    key: &DeviceKey,
    owner_id: &str,
    ai_id: &str,
    name: &str,
    now_ms: u64,
) -> Result<serde_json::Value, OwnerKeyError> {
    let signed_at = iso_ms(now_ms);
    let key_id = key.key_id();
    let public_key = key.public_key_b64();
    let name = device_name(name);
    let body = canon(vec![
        ("kind", V::S("register".into())),
        ("owner_id", V::S(id(owner_id, "owner id")?)),
        ("ai_id", V::S(id(ai_id, "AI id")?)),
        ("public_key", V::S(public_key.clone())),
        ("name", V::S(name.clone())),
        ("signed_at", V::S(signed_at.clone())),
        ("key_id", V::S(key_id.clone())),
    ])?;
    Ok(serde_json::json!({
        "schema": DEVICE_SCHEMA,
        "v": 1,
        "key_id": key_id,
        "public_key": public_key,
        "name": name,
        "signed_at": signed_at,
        "sig": key.sign_body(&body),
    }))
}

pub const PERMISSION_INPUT_MAX: usize = 4000;

pub fn action_sha256(
    tool_name: &str,
    input_json: &str,
    cwd: Option<&str>,
) -> Result<String, OwnerKeyError> {
    if tool_name.is_empty() || tool_name.len() > 200 {
        return Err(OwnerKeyError::InvalidArgs("tool name"));
    }
    if input_json.chars().map(char::len_utf16).sum::<usize>() > PERMISSION_INPUT_MAX {
        return Err(OwnerKeyError::InvalidArgs(
            "the action is too large to show whole",
        ));
    }
    let folder = cwd.unwrap_or("");
    if folder.contains('\n')
        || folder.contains('\r')
        || folder.chars().map(char::len_utf16).sum::<usize>() > 4096
    {
        return Err(OwnerKeyError::InvalidArgs("folder"));
    }
    Ok(hex(&Sha256::digest(
        format!("{tool_name}\n{input_json}\ncwd:{folder}").as_bytes(),
    )))
}

#[allow(clippy::too_many_arguments)]
pub fn sign_permission(
    key: &DeviceKey,
    owner_id: &str,
    ai_id: &str,
    conversation_id: &str,
    request: &str,
    tool_name: &str,
    input_json: &str,
    cwd: Option<&str>,
    now_ms: u64,
) -> Result<serde_json::Value, OwnerKeyError> {
    let signed_at = iso_ms(now_ms);
    let key_id = key.key_id();
    let body = canon(vec![
        ("kind", V::S("permission_answer".into())),
        ("owner_id", V::S(id(owner_id, "owner id")?)),
        ("ai_id", V::S(id(ai_id, "AI id")?)),
        ("conversation_id", V::S(id(conversation_id, "chat id")?)),
        ("request_id", V::S(request_id(request)?)),
        ("action_sha256", V::S(action_sha256(tool_name, input_json, cwd)?)),
        ("decision", V::S("allow".into())),
        ("signed_at", V::S(signed_at.clone())),
        ("key_id", V::S(key_id.clone())),
    ])?;
    Ok(serde_json::json!({ "key_id": key_id, "signed_at": signed_at, "sig": key.sign_body(&body) }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    const SEED_PKCS8_B64: &str = "MC4CAQAwBQYDK2VwBCIEIAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f";

    const OWNER_A: &str = "0193a5c2-7b1e-7000-8000-00000000a001";
    const OWNER_B: &str = "0193a5c2-7b1e-7000-8000-00000000b002";

    struct Mem(Mutex<Option<String>>);
    impl SecretStore for Mem {
        fn get(&self) -> Result<Option<String>, KeychainError> {
            Ok(self.0.lock().unwrap().clone())
        }
        fn set(&self, t: &str) -> Result<(), KeychainError> {
            *self.0.lock().unwrap() = Some(t.to_string());
            Ok(())
        }
        fn clear(&self) -> Result<(), KeychainError> {
            *self.0.lock().unwrap() = None;
            Ok(())
        }
    }

    fn fixed() -> DeviceKey {
        DeviceKey::from_pkcs8(&URL_SAFE_NO_PAD.decode(SEED_PKCS8_B64).unwrap())
    }

    #[test]
    fn ownerturn1_one_key_per_install_kept_in_the_store() {
        let s = Mem(Mutex::new(None));
        let a = DeviceKey::load_or_create(&s, OWNER_A).unwrap();
        let b = DeviceKey::load_or_create(&s, OWNER_A).unwrap();
        assert_eq!(a.key_id(), b.key_id());
        assert_eq!(a.key_id().len(), 32);
        assert!(crate::keychain::validate_token(&s.get().unwrap().unwrap()).is_ok());
    }

    #[test]
    fn retire_drops_the_key_and_the_next_one_is_new() {
        let s = Mem(Mutex::new(None));
        assert_eq!(retire(&s).unwrap(), None);
        let a = DeviceKey::load_or_create(&s, OWNER_A).unwrap();
        assert_eq!(retire(&s).unwrap(), Some(a.key_id()));
        assert!(s.get().unwrap().is_none());
        let b = DeviceKey::load_or_create(&s, OWNER_A).unwrap();
        assert_ne!(a.key_id(), b.key_id());
        assert_eq!(retire(&s).unwrap(), Some(b.key_id()));
    }

    #[test]
    fn a_key_never_serves_two_accounts_with_no_retire_in_between() {
        let s = Mem(Mutex::new(None));
        let a = DeviceKey::load_or_create(&s, OWNER_A).unwrap();
        let again = DeviceKey::load_or_create(&s, &OWNER_A.to_uppercase()).unwrap();
        assert_eq!(a.key_id(), again.key_id());
        let b = DeviceKey::load_or_create(&s, OWNER_B).unwrap();
        assert_ne!(a.key_id(), b.key_id());
        let back = DeviceKey::load_or_create(&s, OWNER_A).unwrap();
        assert_ne!(a.key_id(), back.key_id());
        assert_ne!(b.key_id(), back.key_id());
    }

    #[test]
    fn looking_for_a_key_makes_none_and_an_entry_that_is_not_a_key_is_replaced() {
        let s = Mem(Mutex::new(None));
        assert!(DeviceKey::stored(&s, OWNER_A).unwrap().is_none());
        assert!(s.get().unwrap().is_none());
        let a = DeviceKey::load_or_create(&s, OWNER_A).unwrap();
        assert!(DeviceKey::stored(&s, OWNER_B).unwrap().is_none());
        assert_eq!(DeviceKey::stored(&s, OWNER_A).unwrap().unwrap().key_id(), a.key_id());
        s.set("not-a-key").unwrap();
        assert!(DeviceKey::load_or_create(&s, OWNER_A).is_ok());
        s.set("not-a-key").unwrap();
        assert_eq!(retire(&s).unwrap(), None);
        assert!(s.get().unwrap().is_none());
        assert!(DeviceKey::load_or_create(&s, "not-an-id").is_err());
    }

    #[test]
    fn ownerturn1_signs_exactly_the_protocol_bytes() {
        let k = fixed();
        let m = sign_turn(
            &k,
            &TurnArgs {
                owner_id: "0193A5C2-7B1E-7000-8000-00000000A001".into(),
                ai_id: "0193a5c2-7b1e-7000-8000-00000000a0a1".into(),
                conversation_id: "0193a5c2-7b1e-7000-8000-0000000c0001".into(),
                client_msg_id: "0193a5c2-7b1e-7000-8000-00000000d001".into(),
                text: "add this line to notes.txt".into(),
                attachments: vec!["AB".repeat(32)],
            },
            1_795_521_600_000,
        )
        .unwrap();
        assert_eq!(m["signed_at"], "2026-11-24T12:00:00.000Z");
        assert_eq!(m["schema"], TURN_SCHEMA);
        assert_eq!(m["key_id"], k.key_id());
        assert_eq!(m["sig"], EXPECTED_TURN_SIG);
    }

    const EXPECTED_TURN_SIG: &str = include_str!("../tests/owner-turn-sig.txt");

    #[test]
    fn invalid_turn_inputs_explain_what_to_change() {
        let key = fixed();
        let mut args = TurnArgs {
            owner_id: "0193a5c2-7b1e-7000-8000-00000000a001".into(),
            ai_id: "0193a5c2-7b1e-7000-8000-00000000a0a1".into(),
            conversation_id: "0193a5c2-7b1e-7000-8000-0000000c0001".into(),
            client_msg_id: "0193a5c2-7b1e-7000-8000-00000000d001".into(),
            text: "x".repeat(32_769),
            attachments: vec![],
        };
        let error = sign_turn(&key, &args, 0).unwrap_err();
        assert_eq!(error.code(), "invalid_args");
        assert!(error.message().contains("Shorten it"));
        args.text = "Hi".into();
        args.attachments = vec!["ab".repeat(32); 11];
        assert!(sign_turn(&key, &args, 0).unwrap_err().message().contains("up to 10 files"));
        assert!(jstr("\u{0007}").unwrap_err().message().contains("Check the text"));
    }

    #[test]
    fn ownerturn1_the_page_cannot_have_arbitrary_bytes_signed() {
        let k = fixed();
        let base = TurnArgs {
            owner_id: "0193a5c2-7b1e-7000-8000-00000000a001".into(),
            ai_id: "0193a5c2-7b1e-7000-8000-00000000a0a1".into(),
            conversation_id: "0193a5c2-7b1e-7000-8000-0000000c0001".into(),
            client_msg_id: "0193a5c2-7b1e-7000-8000-00000000d001".into(),
            text: "x".into(),
            attachments: vec![],
        };
        for bad in [
            TurnArgs {
                owner_id: "\",\"kind\":\"register".into(),
                ..base.clone()
            },
            TurnArgs {
                ai_id: "not-an-id".into(),
                ..base.clone()
            },
            TurnArgs {
                conversation_id: "0193a5c2-7b1e-7000-8000-0000000c000\"".into(),
                ..base.clone()
            },
            TurnArgs {
                client_msg_id: "".into(),
                ..base.clone()
            },
            TurnArgs {
                attachments: vec!["zz".into()],
                ..base.clone()
            },
            TurnArgs {
                attachments: vec!["ab".repeat(32); 11],
                ..base.clone()
            },
        ] {
            assert!(matches!(
                sign_turn(&k, &bad, 0),
                Err(OwnerKeyError::InvalidArgs(_))
            ));
        }
        assert!(sign_turn(
            &k,
            &TurnArgs {
                text: "\"}\n,{\"kind\":\"permission_answer\"".into(),
                ..base.clone()
            },
            0
        )
        .is_ok());
        assert!(matches!(
            sign_permission(
                &k,
                &base.owner_id,
                &base.ai_id,
                &base.conversation_id,
                "a\"b",
                "Read",
                "{}",
                None,
                0
            ),
            Err(_)
        ));
        let big = format!("{{\"command\":\"{}\"}}", "x".repeat(PERMISSION_INPUT_MAX));
        assert!(matches!(
            sign_permission(
                &k,
                &base.owner_id,
                &base.ai_id,
                &base.conversation_id,
                "r1",
                "Bash",
                &big,
                None,
                0
            ),
            Err(OwnerKeyError::InvalidArgs(_))
        ));
        assert!(matches!(
            sign_register(&k, "x", &base.ai_id, "Mac", 0),
            Err(_)
        ));
    }

    #[test]
    fn ownerturn1_code_and_name() {
        assert_eq!(device_code("000f4240000000000000000000000000"), "000 000");
        assert_eq!(device_code("0001e240000000000000000000000000"), "123 456");
        assert_eq!(device_name("Zoe’s MacBook Pro.local"), "Zoe s MacBook Pro");
        assert_eq!(device_name("\u{202e}\u{0000}"), "Baoboo app");
        assert_eq!(device_name(&"a".repeat(100)).len(), 64);
    }

    #[test]
    fn ownerturn1_review_r1_the_answer_covers_the_action() {
        assert_eq!(
            action_sha256("Read", "{\"file_path\":\"notes.txt\"}", Some("/w"))
                .unwrap(),
            hex(&Sha256::digest(
                "Read\n{\"file_path\":\"notes.txt\"}\ncwd:/w".as_bytes()
            ))
        );
        assert_eq!(
            action_sha256(
                "Bash",
                "{\"command\":\"rm -rf build\"}",
                Some("/work/project")
            )
            .unwrap(),
            "3997c07e3158f607426d85a4ba7e729e2a833ad544a14716bec1091baf43ea15"
        );
        assert_eq!(
            action_sha256("Bash", "{\"command\":\"rm -rf build\"}", None).unwrap(),
            "b2befadebab9ecf39417dfe2504908935126d40d866f8835b3a1ab822bd4f4e0"
        );
        assert!(matches!(
            action_sha256("Bash", "{}", Some("/a\nb")),
            Err(OwnerKeyError::InvalidArgs(_))
        ));
        let k = fixed();
        let a = sign_permission(
            &k,
            "0193a5c2-7b1e-7000-8000-00000000a001",
            "0193a5c2-7b1e-7000-8000-00000000a0a1",
            "0193a5c2-7b1e-7000-8000-0000000c0001",
            "r1",
            "Read",
            "{}",
            Some("/work/project"),
            0,
        )
        .unwrap();
        let b = sign_permission(
            &k,
            "0193a5c2-7b1e-7000-8000-00000000a001",
            "0193a5c2-7b1e-7000-8000-00000000a0a1",
            "0193a5c2-7b1e-7000-8000-0000000c0001",
            "r1",
            "Bash",
            "{}",
            Some("/work/project"),
            0,
        )
        .unwrap();
        assert_ne!(a["sig"], b["sig"]);
        let c = sign_permission(
            &k,
            "0193a5c2-7b1e-7000-8000-00000000a001",
            "0193a5c2-7b1e-7000-8000-00000000a0a1",
            "0193a5c2-7b1e-7000-8000-0000000c0001",
            "r1",
            "Read",
            "{}",
            Some("/work/other"),
            0,
        )
        .unwrap();
        assert_ne!(a["sig"], c["sig"]);
    }

    #[test]
    fn ownerturn1_iso_time() {
        assert_eq!(iso_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_ms(951_782_400_123), "2000-02-29T00:00:00.123Z");
        assert_eq!(iso_ms(1_795_521_600_000), "2026-11-24T12:00:00.000Z");
    }
}
