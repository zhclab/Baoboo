// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use crate::keychain::{validate_token, KeychainError, SecretStore};
use std::io::Write;
use std::path::{Path, PathBuf};

pub const FILE_NAME: &str = "session-token";

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum StoreKind {
    Keychain,
    File,
}

pub fn choose(stable_identity: bool) -> StoreKind {
    if stable_identity {
        StoreKind::Keychain
    } else {
        StoreKind::File
    }
}

#[cfg(target_os = "macos")]
pub fn has_stable_identity() -> bool {
    use security_framework::os::macos::code_signing::{Flags, SecCode, SecRequirement};
    let Ok(req) = "anchor apple generic".parse::<SecRequirement>() else {
        return false;
    };
    SecCode::for_self(Flags::NONE)
        .and_then(|c| c.check_validity(Flags::NONE, &req))
        .is_ok()
}

#[cfg(not(target_os = "macos"))]
pub fn has_stable_identity() -> bool {
    true
}

pub struct FileSecret {
    path: PathBuf,
}

impl FileSecret {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }
    fn dir(&self) -> &Path {
        self.path.parent().unwrap_or(Path::new("."))
    }
}

fn io(what: &str, e: std::io::Error) -> KeychainError {
    KeychainError::Unavailable(format!("{what}: {e}"))
}

#[cfg(unix)]
fn private_mode_ok(m: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    m.permissions().mode() & 0o077 == 0
}
#[cfg(not(unix))]
fn private_mode_ok(_: &std::fs::Metadata) -> bool {
    true
}

impl SecretStore for FileSecret {
    fn get(&self) -> Result<Option<String>, KeychainError> {
        let meta = match std::fs::symlink_metadata(&self.path) {
            Ok(m) => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(io("sign-in file", e)),
        };
        if !meta.file_type().is_file() || !private_mode_ok(&meta) {
            return Err(KeychainError::Unavailable(
                "the sign-in file is not a private regular file".into(),
            ));
        }
        let text = std::fs::read_to_string(&self.path).map_err(|e| io("sign-in file", e))?;
        let t = text.trim();
        Ok((validate_token(t).is_ok()).then(|| t.to_string()))
    }

    fn set(&self, token: &str) -> Result<(), KeychainError> {
        validate_token(token)?;
        let dir = self.dir();
        std::fs::create_dir_all(dir).map_err(|e| io("app folder", e))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
                .map_err(|e| io("app folder", e))?;
            let tmp = dir.join(format!(".{FILE_NAME}.{}", std::process::id()));
            let _ = std::fs::remove_file(&tmp);
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&tmp)
                .map_err(|e| io("sign-in file", e))?;
            f.write_all(token.as_bytes())
                .and_then(|()| f.sync_all())
                .map_err(|e| io("sign-in file", e))?;
            std::fs::rename(&tmp, &self.path).map_err(|e| io("sign-in file", e))?;
        }
        #[cfg(not(unix))]
        std::fs::write(&self.path, token).map_err(|e| io("sign-in file", e))?;
        Ok(())
    }

    fn clear(&self) -> Result<(), KeychainError> {
        match std::fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(io("sign-in file", e)),
        }
    }
}

pub struct MovedToKeychain<K: SecretStore> {
    keychain: K,
    file: FileSecret,
    install_record: bool,
}

pub const TAKES_OVER_FILE: bool = cfg!(target_os = "macos");

pub const SIGNED_OUT: &str = "baoboo-signed-out";

impl<K: SecretStore> MovedToKeychain<K> {
    pub fn new(keychain: K, file: FileSecret, install_record: bool) -> Self {
        Self {
            keychain,
            file,
            install_record,
        }
    }
}

impl<K: SecretStore> SecretStore for MovedToKeychain<K> {
    fn get(&self) -> Result<Option<String>, KeychainError> {
        match self.keychain.get()? {
            Some(t) if t == SIGNED_OUT => return Ok(None),
            Some(t) => return Ok(Some(t)),
            None => {}
        }
        if std::fs::symlink_metadata(&self.file.path).is_err() {
            return Ok(None);
        }
        if !self.install_record {
            log::warn!("a session-token file was ignored: no install record from the Baoboo installer for this user");
            return Ok(None);
        }
        match self.file.get() {
            Ok(Some(t)) => {
                self.keychain.set(&t)?;
                let _ = self.file.clear();
                log::info!("moved the sign-in of the unsigned copy into the Keychain");
                Ok(Some(t))
            }
            _ => Ok(None),
        }
    }
    fn set(&self, token: &str) -> Result<(), KeychainError> {
        self.keychain.set(token)
    }
    fn clear(&self) -> Result<(), KeychainError> {
        let _ = self.file.clear();
        self.keychain.set(SIGNED_OUT)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Mem(std::sync::Mutex<Option<String>>);
    impl SecretStore for Mem {
        fn get(&self) -> Result<Option<String>, KeychainError> {
            Ok(self.0.lock().unwrap().clone())
        }
        fn set(&self, t: &str) -> Result<(), KeychainError> {
            *self.0.lock().unwrap() = Some(t.into());
            Ok(())
        }
        fn clear(&self) -> Result<(), KeychainError> {
            *self.0.lock().unwrap() = None;
            Ok(())
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_signed_build_moves_the_file_token_into_the_keychain_once() {
        let base = crate::home::guard::temp_dir("secret-move");
        let p = base.join("com.heybaoboo.desktop").join(FILE_NAME);
        let s = MovedToKeychain::new(Mem::default(), FileSecret::new(p.clone()), true);
        assert_eq!(s.get().unwrap(), None);
        s.set("kc-token").unwrap();
        assert_eq!(s.get().unwrap().as_deref(), Some("kc-token"));
        FileSecret::new(p.clone()).set("file-token").unwrap();
        let s = MovedToKeychain::new(Mem::default(), FileSecret::new(p.clone()), true);
        assert_eq!(s.get().unwrap().as_deref(), Some("file-token"));
        assert!(!p.exists());
        assert_eq!(s.keychain.get().unwrap().as_deref(), Some("file-token"));
        FileSecret::new(p.clone()).set("stale").unwrap();
        assert_eq!(s.get().unwrap().as_deref(), Some("file-token"));
        s.clear().unwrap();
        assert!(!p.exists());
        assert_eq!(s.keychain.get().unwrap().as_deref(), Some(SIGNED_OUT));
        assert_eq!(s.get().unwrap(), None);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn a_signed_build_never_reads_a_planted_token() {
        let base = crate::home::guard::temp_dir("secret-planted");
        let dir = base.join("com.heybaoboo.desktop");
        let p = dir.join(FILE_NAME);
        FileSecret::new(p.clone()).set("planted").unwrap();
        let s = MovedToKeychain::new(Mem::default(), FileSecret::new(p.clone()), false);
        assert_eq!(s.get().unwrap(), None);
        assert_eq!(s.keychain.get().unwrap(), None);
        let s = MovedToKeychain::new(Mem::default(), FileSecret::new(p.clone()), true);
        let _ = std::fs::remove_file(&p);
        s.set("real").unwrap();
        s.clear().unwrap();
        FileSecret::new(p.clone()).set("planted-again").unwrap();
        for f in std::fs::read_dir(&dir).unwrap().flatten() {
            if f.path() != p {
                let _ = std::fs::remove_file(f.path());
            }
        }
        assert_eq!(s.get().unwrap(), None);
        assert!(p.exists());
        assert_eq!(s.keychain.get().unwrap().as_deref(), Some(SIGNED_OUT));
        let s2 = MovedToKeychain::new(Mem::default(), FileSecret::new(p.clone()), true);
        assert_eq!(s2.get().unwrap().as_deref(), Some("planted-again"));
        s2.clear().unwrap();
        FileSecret::new(p.clone()).set("third").unwrap();
        assert_eq!(s2.get().unwrap(), None);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn only_macos_takes_over_a_file_or_leaves_a_placeholder() {
        assert_eq!(TAKES_OVER_FILE, cfg!(target_os = "macos"));
    }

    #[test]
    fn a_stable_signature_keeps_the_keychain_and_an_ad_hoc_one_uses_the_file() {
        assert_eq!(choose(true), StoreKind::Keychain);
        assert_eq!(choose(false), StoreKind::File);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn this_ad_hoc_test_binary_is_not_a_stable_identity() {
        assert!(!has_stable_identity());
    }

    #[cfg(unix)]
    #[test]
    fn roundtrip_with_private_modes() {
        use std::os::unix::fs::PermissionsExt;
        let base = crate::home::guard::temp_dir("secret-file");
        let dir = base.join("com.heybaoboo.desktop");
        let store = FileSecret::new(dir.join(FILE_NAME));
        assert_eq!(store.get().unwrap(), None);
        store.clear().unwrap();
        store.set("first-token").unwrap();
        assert_eq!(store.get().unwrap().as_deref(), Some("first-token"));
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir.join(FILE_NAME)), 0o600);
        assert_eq!(mode(&dir), 0o700);
        store.set("second-token").unwrap();
        assert_eq!(store.get().unwrap().as_deref(), Some("second-token"));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        assert_eq!(store.set("bad token"), Err(KeychainError::InvalidToken));
        store.clear().unwrap();
        assert_eq!(store.get().unwrap(), None);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_others_can_read_or_a_link_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let base = crate::home::guard::temp_dir("secret-file-modes");
        std::fs::create_dir_all(&base).unwrap();
        let p = base.join(FILE_NAME);
        std::fs::write(&p, "planted-token").unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(FileSecret::new(p.clone()).get().is_err());
        let target = base.join("elsewhere");
        std::fs::write(&target, "linked-token").unwrap();
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o600)).unwrap();
        let link = base.join("link");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(FileSecret::new(link).get().is_err());
        let _ = std::fs::remove_dir_all(&base);
    }
}
