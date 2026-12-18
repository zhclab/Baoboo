// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

pub const SERVICE: &str = "com.heybaoboo.desktop";
pub const ACCOUNT: &str = "session-token";
const MAX_LEN: usize = 512;

#[derive(Debug, PartialEq, Eq)]
pub enum KeychainError {
    InvalidToken,
    Denied(String),
    Unavailable(String),
}

impl KeychainError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidToken => "invalid_args",
            Self::Denied(_) => "keychain_denied",
            Self::Unavailable(_) => "keychain_unavailable",
        }
    }
}

pub fn is_denied_status(code: i32) -> bool {
    matches!(code, -128 | -25293 | -25308)
}

#[cfg(target_os = "macos")]
fn os_err(e: security_framework::base::Error) -> KeychainError {
    if is_denied_status(e.code()) {
        KeychainError::Denied(e.to_string())
    } else {
        KeychainError::Unavailable(e.to_string())
    }
}

pub fn service_for(smoke: bool, override_name: Option<&str>) -> String {
    match override_name {
        Some(n) if smoke && !n.is_empty() && n.len() <= 128 => n.to_string(),
        _ => SERVICE.to_string(),
    }
}

pub fn validate_token(token: &str) -> Result<(), KeychainError> {
    let ok = !token.is_empty()
        && token.len() <= MAX_LEN
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.~+/=%".contains(&b));
    if ok {
        Ok(())
    } else {
        Err(KeychainError::InvalidToken)
    }
}

pub trait SecretStore: Send + Sync {
    fn get(&self) -> Result<Option<String>, KeychainError>;
    fn set(&self, token: &str) -> Result<(), KeychainError>;
    fn clear(&self) -> Result<(), KeychainError>;
}

pub struct CachedSecrets<S: SecretStore> {
    inner: S,
    cache: std::sync::Mutex<Option<Option<String>>>,
}

impl<S: SecretStore> CachedSecrets<S> {
    pub fn new(inner: S) -> Self {
        Self {
            inner,
            cache: std::sync::Mutex::new(None),
        }
    }
}

impl<S: SecretStore> SecretStore for CachedSecrets<S> {
    fn get(&self) -> Result<Option<String>, KeychainError> {
        let mut c = self.cache.lock().unwrap();
        if let Some(v) = c.as_ref() {
            return Ok(v.clone());
        }
        let v = self.inner.get()?;
        *c = Some(v.clone());
        Ok(v)
    }
    fn set(&self, token: &str) -> Result<(), KeychainError> {
        let mut c = self.cache.lock().unwrap();
        self.inner.set(token)?;
        *c = Some(Some(token.to_string()));
        Ok(())
    }
    fn clear(&self) -> Result<(), KeychainError> {
        let mut c = self.cache.lock().unwrap();
        self.inner.clear()?;
        *c = Some(None);
        Ok(())
    }
}

#[cfg(target_os = "macos")]
pub struct OsKeychain {
    service: String,
}

#[cfg(target_os = "macos")]
impl OsKeychain {
    #[allow(dead_code)]
    pub fn new() -> Self {
        Self::with_service(SERVICE)
    }
    pub fn with_service(service: &str) -> Self {
        Self {
            service: service.to_string(),
        }
    }
}

#[cfg(target_os = "macos")]
const ERR_ITEM_NOT_FOUND: i32 = -25300;

#[cfg(target_os = "macos")]
impl SecretStore for OsKeychain {
    fn get(&self) -> Result<Option<String>, KeychainError> {
        use security_framework::passwords::get_generic_password;
        match get_generic_password(&self.service, ACCOUNT) {
            Ok(bytes) => Ok(String::from_utf8(bytes).ok()),
            Err(e) if e.code() == ERR_ITEM_NOT_FOUND => Ok(None),
            Err(e) => Err(os_err(e)),
        }
    }
    fn set(&self, token: &str) -> Result<(), KeychainError> {
        validate_token(token)?;
        security_framework::passwords::set_generic_password(
            &self.service,
            ACCOUNT,
            token.as_bytes(),
        )
        .map_err(os_err)
    }
    fn clear(&self) -> Result<(), KeychainError> {
        match security_framework::passwords::delete_generic_password(&self.service, ACCOUNT) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == ERR_ITEM_NOT_FOUND => Ok(()),
            Err(e) => Err(os_err(e)),
        }
    }
}

#[cfg(windows)]
pub struct OsKeychain {
    target: Vec<u16>,
}

#[cfg(windows)]
impl OsKeychain {
    #[allow(dead_code)]
    pub fn new() -> Self {
        Self::with_service(SERVICE)
    }
    pub fn with_service(service: &str) -> Self {
        let name = format!("{service}/{ACCOUNT}");
        Self {
            target: name.encode_utf16().chain(std::iter::once(0)).collect(),
        }
    }
}

#[cfg(windows)]
impl SecretStore for OsKeychain {
    fn get(&self) -> Result<Option<String>, KeychainError> {
        use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
        use windows_sys::Win32::Security::Credentials::{
            CredFree, CredReadW, CREDENTIALW, CRED_TYPE_GENERIC,
        };
        let mut p: *mut CREDENTIALW = std::ptr::null_mut();
        unsafe {
            if CredReadW(self.target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut p) == 0 {
                let e = GetLastError();
                return if e == ERROR_NOT_FOUND {
                    Ok(None)
                } else {
                    Err(KeychainError::Unavailable(format!(
                        "credential read failed ({e})"
                    )))
                };
            }
            let c = &*p;
            let bytes = std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize)
                .to_vec();
            CredFree(p as *const std::ffi::c_void);
            String::from_utf8(bytes)
                .map(Some)
                .map_err(|_| KeychainError::Unavailable("stored token is not text".into()))
        }
    }
    fn set(&self, token: &str) -> Result<(), KeychainError> {
        use windows_sys::Win32::Security::Credentials::{
            CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
        };
        validate_token(token)?;
        let mut blob = token.as_bytes().to_vec();
        let mut user: Vec<u16> = ACCOUNT.encode_utf16().chain(std::iter::once(0)).collect();
        let mut target = self.target.clone();
        unsafe {
            let mut cred: CREDENTIALW = std::mem::zeroed();
            cred.Type = CRED_TYPE_GENERIC;
            cred.TargetName = target.as_mut_ptr();
            cred.CredentialBlobSize = blob.len() as u32;
            cred.CredentialBlob = blob.as_mut_ptr();
            cred.Persist = CRED_PERSIST_LOCAL_MACHINE;
            cred.UserName = user.as_mut_ptr();
            if CredWriteW(&cred, 0) == 0 {
                return Err(KeychainError::Unavailable("credential write failed".into()));
            }
        }
        Ok(())
    }
    fn clear(&self) -> Result<(), KeychainError> {
        use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
        use windows_sys::Win32::Security::Credentials::{CredDeleteW, CRED_TYPE_GENERIC};
        unsafe {
            if CredDeleteW(self.target.as_ptr(), CRED_TYPE_GENERIC, 0) == 0 {
                let e = GetLastError();
                if e != ERROR_NOT_FOUND {
                    return Err(KeychainError::Unavailable(format!(
                        "credential delete failed ({e})"
                    )));
                }
            }
        }
        Ok(())
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
pub struct OsKeychain;

#[cfg(not(any(target_os = "macos", windows)))]
impl OsKeychain {
    #[allow(dead_code)]
    pub fn new() -> Self {
        Self
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
impl SecretStore for OsKeychain {
    fn get(&self) -> Result<Option<String>, KeychainError> {
        Err(KeychainError::Unavailable(
            "no keychain on this platform".into(),
        ))
    }
    fn set(&self, _: &str) -> Result<(), KeychainError> {
        Err(KeychainError::Unavailable(
            "no keychain on this platform".into(),
        ))
    }
    fn clear(&self) -> Result<(), KeychainError> {
        Err(KeychainError::Unavailable(
            "no keychain on this platform".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smoke_may_override_the_service_but_nothing_else_can() {
        assert_eq!(service_for(false, Some("x.test")), SERVICE);
        assert_eq!(service_for(true, None), SERVICE);
        assert_eq!(service_for(true, Some("")), SERVICE);
        assert_eq!(service_for(true, Some("x.test")), "x.test");
    }

    #[derive(Default)]
    struct Counting {
        value: std::sync::Mutex<Option<String>>,
        reads: std::sync::atomic::AtomicU32,
    }
    impl SecretStore for std::sync::Arc<Counting> {
        fn get(&self) -> Result<Option<String>, KeychainError> {
            self.reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(self.value.lock().unwrap().clone())
        }
        fn set(&self, t: &str) -> Result<(), KeychainError> {
            *self.value.lock().unwrap() = Some(t.to_string());
            Ok(())
        }
        fn clear(&self) -> Result<(), KeychainError> {
            *self.value.lock().unwrap() = None;
            Ok(())
        }
    }

    #[test]
    fn the_keychain_is_read_once_per_run() {
        let inner = std::sync::Arc::new(Counting::default());
        *inner.value.lock().unwrap() = Some("stored".into());
        let store = CachedSecrets::new(inner.clone());
        for _ in 0..5 {
            assert_eq!(store.get().unwrap().as_deref(), Some("stored"));
        }
        assert_eq!(inner.reads.load(std::sync::atomic::Ordering::SeqCst), 1);
        store.set("fresh").unwrap();
        assert_eq!(store.get().unwrap().as_deref(), Some("fresh"));
        store.clear().unwrap();
        assert_eq!(store.get().unwrap(), None);
        assert_eq!(inner.reads.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[test]
    fn denied_status_codes_map_to_denied() {
        for c in [-128, -25293, -25308] {
            assert!(is_denied_status(c), "{c}");
        }
        for c in [-25300, -25299, -34018, 0, -50] {
            assert!(!is_denied_status(c), "{c}");
        }
        assert_eq!(KeychainError::Denied("x".into()).code(), "keychain_denied");
    }

    #[test]
    fn a_denied_read_is_not_cached() {
        struct Denying(std::sync::atomic::AtomicU32);
        impl SecretStore for Denying {
            fn get(&self) -> Result<Option<String>, KeychainError> {
                if self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                    Err(KeychainError::Denied("-128".into()))
                } else {
                    Ok(Some("t".into()))
                }
            }
            fn set(&self, _: &str) -> Result<(), KeychainError> {
                Ok(())
            }
            fn clear(&self) -> Result<(), KeychainError> {
                Ok(())
            }
        }
        let store = CachedSecrets::new(Denying(Default::default()));
        assert!(matches!(store.get(), Err(KeychainError::Denied(_))));
        assert_eq!(store.get().unwrap().as_deref(), Some("t"));
    }

    #[test]
    fn a_failed_read_is_not_cached() {
        struct Failing(std::sync::atomic::AtomicU32);
        impl SecretStore for Failing {
            fn get(&self) -> Result<Option<String>, KeychainError> {
                if self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                    Err(KeychainError::Unavailable("denied".into()))
                } else {
                    Ok(Some("t".into()))
                }
            }
            fn set(&self, _: &str) -> Result<(), KeychainError> {
                Ok(())
            }
            fn clear(&self) -> Result<(), KeychainError> {
                Ok(())
            }
        }
        let store = CachedSecrets::new(Failing(Default::default()));
        assert!(store.get().is_err());
        assert_eq!(store.get().unwrap().as_deref(), Some("t"));
    }

    #[test]
    fn token_validation() {
        assert!(validate_token("abcDEF123-_.~+/=%").is_ok());
        assert_eq!(validate_token(""), Err(KeychainError::InvalidToken));
        assert_eq!(
            validate_token("has space"),
            Err(KeychainError::InvalidToken)
        );
        assert_eq!(
            validate_token("new\nline"),
            Err(KeychainError::InvalidToken)
        );
        assert_eq!(
            validate_token(&"a".repeat(MAX_LEN + 1)),
            Err(KeychainError::InvalidToken)
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "writes the real login keychain; run by hand"]
    fn roundtrip_in_the_real_keychain() {
        let store = OsKeychain::with_service(&format!(
            "com.heybaoboo.desktop.test.{}",
            std::process::id()
        ));
        if let Err(KeychainError::Unavailable(why)) = store.get() {
            eprintln!("keychain unavailable, skipping: {why}");
            return;
        }
        assert_eq!(store.get().unwrap(), None);
        store.set("first-token").unwrap();
        assert_eq!(store.get().unwrap().as_deref(), Some("first-token"));
        store.set("second-token").unwrap();
        assert_eq!(store.get().unwrap().as_deref(), Some("second-token"));
        store.clear().unwrap();
        assert_eq!(store.get().unwrap(), None);
        store.clear().unwrap();
    }
}
