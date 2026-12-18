// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use std::io::{ErrorKind, Read, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};

pub const FOLDER: &str = "com.heybaoboo.desktop";
pub const SOCKET_NAME: &str = "app.sock";
const MAX_SOCKET_PATH: usize = 103;
const SHOW: &[u8] = b"show\n";
const ACK: &[u8] = b"ok\n";
const ACK_WAIT_MS: u64 = 2000;

fn uid() -> u32 {
    crate::home::user_id()
}

pub fn private_dir(dir: &Path) -> std::io::Result<()> {
    if let Some(p) = dir.parent() {
        std::fs::create_dir_all(p)?;
    }
    match std::fs::DirBuilder::new().mode(0o700).create(dir) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    let m = std::fs::symlink_metadata(dir)?;
    if !m.file_type().is_dir() || m.uid() != uid() {
        return Err(std::io::Error::new(
            ErrorKind::PermissionDenied,
            format!("{} is not a folder of this user", dir.display()),
        ));
    }
    if m.mode() & 0o777 != 0o700 {
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

use std::os::unix::fs::DirBuilderExt;

pub fn socket_under(home: &Path) -> std::io::Result<PathBuf> {
    let dir = home.join("Library/Application Support").join(FOLDER);
    let sock = dir.join(SOCKET_NAME);
    if sock.as_os_str().len() > MAX_SOCKET_PATH {
        return Err(std::io::Error::new(ErrorKind::InvalidInput, "the socket path is too long"));
    }
    private_dir(&dir)?;
    Ok(sock)
}

pub enum Claim {
    First(UnixListener),
    Handed,
}

fn bind(sock: &Path) -> std::io::Result<UnixListener> {
    let l = UnixListener::bind(sock)?;
    std::fs::set_permissions(sock, std::fs::Permissions::from_mode(0o600))?;
    Ok(l)
}

pub fn claim(sock: &Path) -> std::io::Result<Claim> {
    claim_waiting(sock, ACK_WAIT_MS)
}

pub fn claim_waiting(sock: &Path, ack_ms: u64) -> std::io::Result<Claim> {
    for _ in 0..2 {
        match UnixStream::connect(sock) {
            Ok(mut s) => {
                let _ = s.set_read_timeout(Some(std::time::Duration::from_millis(ack_ms)));
                if s.write_all(SHOW).is_ok() {
                    let mut buf = [0u8; 8];
                    if s.read(&mut buf).is_ok_and(|n| buf[..n] == *ACK) {
                        return Ok(Claim::Handed);
                    }
                }
                let _ = std::fs::remove_file(sock);
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) if e.kind() == ErrorKind::ConnectionRefused => {
                let _ = std::fs::remove_file(sock);
            }
            Err(e) => return Err(e),
        }
        match bind(sock) {
            Ok(l) => return Ok(Claim::First(l)),
            Err(e) if e.kind() == ErrorKind::AddrInUse => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::new(ErrorKind::AddrInUse, "another launch holds the socket"))
}

pub fn serve(listener: UnixListener, show: impl Fn() + Send + 'static) {
    std::thread::spawn(move || {
        for s in listener.incoming() {
            let Ok(mut s) = s else { continue };
            let _ = s.set_read_timeout(Some(std::time::Duration::from_secs(2)));
            let mut buf = [0u8; 16];
            if s.read(&mut buf).is_ok_and(|n| buf[..n] == *SHOW) {
                show();
                let _ = s.write_all(ACK);
            }
        }
    });
}

pub fn release(sock: &Path) {
    let _ = std::fs::remove_file(sock);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    fn short_home(tag: &str) -> PathBuf {
        let d = PathBuf::from(format!("/tmp/bdf1-{tag}-{}-{}", std::process::id(), crate::now_ms() % 100_000));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn mode(p: &Path) -> u32 {
        std::fs::symlink_metadata(p).unwrap().mode() & 0o777
    }

    #[test]
    fn the_socket_is_in_a_private_folder_of_this_user() {
        let home = short_home("i");
        let sock = socket_under(&home).unwrap();
        assert!(sock.ends_with("Library/Application Support/com.heybaoboo.desktop/app.sock"));
        assert_eq!(mode(sock.parent().unwrap()), 0o700);
        std::fs::set_permissions(sock.parent().unwrap(), std::fs::Permissions::from_mode(0o777)).unwrap();
        socket_under(&home).unwrap();
        assert_eq!(mode(sock.parent().unwrap()), 0o700);
        let home2 = home.join("h2");
        std::fs::create_dir_all(home2.join("Library/Application Support")).unwrap();
        std::os::unix::fs::symlink("/tmp", home2.join("Library/Application Support/com.heybaoboo.desktop")).unwrap();
        assert!(socket_under(&home2).is_err());
        let long = home.join("x".repeat(80));
        assert!(socket_under(&long).is_err());
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_second_launch_hands_over_and_a_left_over_socket_is_taken() {
        let home = short_home("c");
        let sock = socket_under(&home).unwrap();
        let shown = Arc::new(AtomicUsize::new(0));
        let Claim::First(l) = claim(&sock).unwrap() else { panic!("the first launch must be the first") };
        assert_eq!(mode(&sock), 0o600);
        let n = shown.clone();
        serve(l, move || {
            n.fetch_add(1, Ordering::SeqCst);
        });
        assert!(matches!(claim(&sock).unwrap(), Claim::Handed));
        let t0 = std::time::Instant::now();
        while shown.load(Ordering::SeqCst) == 0 && t0.elapsed().as_secs() < 10 {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert_eq!(shown.load(Ordering::SeqCst), 1);
        let stale = home.join("stale.sock");
        drop(UnixListener::bind(&stale).unwrap());
        assert!(matches!(claim(&stale).unwrap(), Claim::First(_)));
        let silent = home.join("silent.sock");
        let _held = UnixListener::bind(&silent).unwrap();
        assert!(matches!(claim_waiting(&silent, 200).unwrap(), Claim::First(_)));
        release(&sock);
        assert!(!sock.exists());
        std::fs::remove_dir_all(&home).unwrap();
    }
}
