// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg_attr(not(test), allow(dead_code))]
pub const LAUNCH_AGENT_NAME: &str = "Baoboo";
#[cfg_attr(not(test), allow(dead_code))]
pub const BUNDLE_ID: &str = "com.heybaoboo.desktop";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LauncherLocation {
    HomeBin,
    SpareBin,
}

impl LauncherLocation {
    const ALL: [Self; 2] = [Self::HomeBin, Self::SpareBin];

    fn relative(self) -> &'static str {
        match self {
            Self::HomeBin => ".local/bin/baoboo",
            Self::SpareBin => ".baoboo/bin/baoboo",
        }
    }

    pub fn under(self, home: &Path) -> PathBuf {
        home.join(self.relative())
    }

    pub fn candidates(home: &Path) -> Vec<PathBuf> {
        Self::ALL.into_iter().map(|location| location.under(home)).collect()
    }

    #[cfg(unix)]
    pub fn from_suffix(file: &Path) -> Option<Self> {
        Self::ALL.into_iter().find(|location| file.ends_with(location.relative()))
    }

    pub fn display(self) -> String {
        format!("~/{}", self.relative())
    }
}

#[derive(Clone, Debug)]
pub struct HostContext {
    home: String,
    env: BTreeMap<String, String>,
    exe_dir: Option<PathBuf>,
    args: Vec<String>,
    debug: bool,
    #[allow(dead_code)]
    dev: bool,
}

impl HostContext {
    pub fn from_process() -> Self {
        #[cfg(test)]
        guard::assert_decoy_home();
        let env: BTreeMap<String, String> = std::env::vars_os()
            .filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?)))
            .collect();
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|e| e.parent().map(Path::to_path_buf));
        Self::build(
            env,
            exe_dir,
            std::env::args().collect(),
            cfg!(debug_assertions),
            cfg!(any(debug_assertions, feature = "test-hooks")),
        )
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn new(
        env: BTreeMap<String, String>,
        exe_dir: Option<PathBuf>,
        args: Vec<String>,
        debug: bool,
        dev: bool,
    ) -> Self {
        let c = Self::build(env, exe_dir, args, debug, dev);
        #[cfg(test)]
        if !c.home.is_empty() {
            guard::check_not_real_home(Path::new(&c.home));
        }
        c
    }

    fn build(
        env: BTreeMap<String, String>,
        exe_dir: Option<PathBuf>,
        args: Vec<String>,
        debug: bool,
        dev: bool,
    ) -> Self {
        let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        let home = env.get(key).cloned().unwrap_or_default();
        Self {
            home,
            env,
            exe_dir,
            args,
            debug,
            dev,
        }
    }

    pub fn var(&self, name: &str) -> Option<&str> {
        self.env.get(name).map(String::as_str)
    }

    pub fn has_var(&self, name: &str) -> bool {
        self.env.contains_key(name)
    }

    pub fn has_arg(&self, a: &str) -> bool {
        self.args.iter().any(|x| x == a)
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn home(&self) -> &str {
        &self.home
    }

    pub fn browser_command(&self, url: &str) -> Command {
        #[cfg(target_os = "macos")]
        let mut cmd = command(Path::new("/usr/bin/open"));
        #[cfg(windows)]
        let mut cmd = {
            let mut c = command(Path::new("rundll32"));
            c.arg("url.dll,FileProtocolHandler");
            c
        };
        #[cfg(not(any(target_os = "macos", windows)))]
        let mut cmd = command(Path::new("xdg-open"));
        cmd.arg(url);
        cmd
    }

    pub fn sidecar_search_path(&self) -> String {
        let home = &self.home;
        if cfg!(windows) {
            let appdata = self.var("APPDATA").unwrap_or_default();
            let dirs = [
                format!("{appdata}\\npm"),
                format!("{home}\\.local\\bin"),
                format!("{home}\\.cargo\\bin"),
                self.var("PATH").unwrap_or_default().to_string(),
            ];
            dirs.join(";")
        } else {
            let mut dirs = vec![
                "/opt/homebrew/bin".to_string(),
                "/usr/local/bin".to_string(),
                format!("{home}/.local/bin"),
                format!("{home}/.claude/local"),
                format!("{home}/.npm-global/bin"),
                format!("{home}/.cargo/bin"),
            ];
            dirs.extend(crate::vm_paths::version_manager_dirs(home));
            dirs.push(
                self.var("PATH")
                    .unwrap_or("/usr/bin:/bin:/usr/sbin:/sbin")
                    .to_string(),
            );
            dirs.join(":")
        }
    }

    pub fn sidecar_env(&self) -> Vec<(String, String)> {
        vec![("PATH".into(), self.sidecar_search_path())]
    }

    pub fn sidecar_strips_code_env(&self) -> bool {
        !self.debug
    }

    fn node_name() -> &'static str {
        if cfg!(windows) {
            "baoboo-node.exe"
        } else {
            "baoboo-node"
        }
    }

    pub fn bundle(&self) -> Option<PathBuf> {
        let b = self.exe_dir.as_ref()?.parent()?.parent()?;
        b.extension()
            .is_some_and(|e| e == "app")
            .then(|| b.to_path_buf())
    }

    pub fn packaged_node(&self) -> Option<PathBuf> {
        self.exe_dir
            .as_ref()
            .map(|d| d.join(Self::node_name()))
            .filter(|p| p.exists())
    }

    #[cfg_attr(not(any(debug_assertions, feature = "test-hooks")), allow(dead_code))]
    pub fn dev_node(&self) -> PathBuf {
        if self.debug {
            self.var("BAOBOO_NODE")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("node"))
        } else {
            self.exe_dir
                .as_ref()
                .map(|d| d.join(Self::node_name()))
                .unwrap_or_else(|| PathBuf::from(Self::node_name()))
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn launch_agent_plist(&self) -> PathBuf {
        Path::new(&self.home)
            .join("Library")
            .join("LaunchAgents")
            .join(format!("{LAUNCH_AGENT_NAME}.plist"))
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn log_dir(&self) -> PathBuf {
        Path::new(&self.home)
            .join("Library")
            .join("Logs")
            .join(BUNDLE_ID)
    }

    pub fn update_endpoint_override(&self) -> Option<String> {
        crate::update::endpoint_override(self.debug, self.var("BAOBOO_UPDATE_URL"))
    }

    pub fn install_base(&self) -> Option<String> {
        let bundle = self.exe_dir.as_ref()?.parent()?.parent()?;
        let text = std::fs::read_to_string(self.install_record()?).ok()?;
        crate::update::record_base(&text, bundle.to_str()?)
    }

    pub fn install_record(&self) -> Option<PathBuf> {
        let bundle = self.exe_dir.as_ref()?.parent()?.parent()?;
        let name = bundle.file_name()?.to_str()?.strip_suffix(".app")?;
        Some(
            Path::new(&self.home)
                .join("Library/Application Support/com.heybaoboo.install")
                .join(format!("{name}.installed")),
        )
    }

    pub fn has_install_record(&self) -> bool {
        let dir = Path::new(&self.home).join("Library/Application Support/com.heybaoboo.install");
        let Ok(rd) = std::fs::read_dir(dir) else {
            return false;
        };
        rd.flatten().any(|e| {
            let p = e.path();
            p.extension().is_some_and(|x| x == "installed")
                && std::fs::symlink_metadata(&p).is_ok_and(|m| m.file_type().is_file())
                && std::fs::read_to_string(&p).is_ok_and(|t| {
                    t.lines().any(|l| l.starts_with("app="))
                        && t.lines().any(|l| l.starts_with("base="))
                })
        })
    }

    pub fn api_url_override(&self) -> Option<String> {
        if self.debug {
            self.var("BAOBOO_API_URL").map(str::to_string)
        } else {
            None
        }
    }

    pub fn keychain_service(&self, smoke: bool) -> String {
        crate::keychain::service_for(smoke, self.var("BAOBOO_KEYCHAIN_SERVICE"))
    }

    pub fn secret_file(&self, smoke: bool) -> PathBuf {
        Path::new(&self.home)
            .join("Library")
            .join("Application Support")
            .join(self.keychain_service(smoke))
            .join(crate::secret_file::FILE_NAME)
    }

    pub fn first_close_flag(&self, smoke: bool) -> PathBuf {
        self.secret_file(smoke).with_file_name("window-close-told")
    }

    pub fn saved_installer(&self) -> PathBuf {
        Path::new(&self.home).join("Library/Application Support/com.heybaoboo.install/install-macos.sh")
    }

    pub fn signin_marker(&self, smoke: bool) -> PathBuf {
        self.secret_file(smoke).with_file_name("signin-pending")
    }
}

#[cfg(unix)]
pub fn user_id() -> u32 {
    unsafe { libc::getuid() }
}

#[cfg(target_os = "macos")]
pub(crate) fn rename_exclusive(from: &Path, to: &Path) -> std::io::Result<()> {
    rename_exclusive_with(from, to, libc::RENAME_EXCL)
}

#[cfg(target_os = "macos")]
pub(crate) fn rename_retired_app(from: &Path, to: &Path) -> std::io::Result<()> {
    const RENAME_NOFOLLOW_ANY: libc::c_uint = 0x0000_0010;
    rename_exclusive_with(from, to, libc::RENAME_EXCL | RENAME_NOFOLLOW_ANY)
}

#[cfg(target_os = "macos")]
fn rename_exclusive_with(from: &Path, to: &Path, flags: libc::c_uint) -> std::io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let from = CString::new(from.as_os_str().as_bytes()).map_err(std::io::Error::other)?;
    let to = CString::new(to.as_os_str().as_bytes()).map_err(std::io::Error::other)?;
    let result = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), flags) };
    if result == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn rename_exclusive(_from: &Path, _to: &Path) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn rename_retired_app(_from: &Path, _to: &Path) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

pub(crate) fn open_staging_directory(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW);
    }
    options.open(path)
}

pub fn is_disk_full(error: &std::io::Error) -> bool {
    #[cfg(unix)]
    return matches!(error.raw_os_error(), Some(libc::ENOSPC | libc::EDQUOT));
    #[cfg(windows)]
    return matches!(error.raw_os_error(), Some(39 | 112));
    #[cfg(not(any(unix, windows)))]
    return false;
}

pub fn is_code_loading_env(name: &str) -> bool {
    name.starts_with("NODE_") || name == "BAOBOO_ENTRY" || name == "BAOBOO_SQLITE_NATIVE"
}

pub fn inherited_env_names() -> Vec<std::ffi::OsString> {
    std::env::vars_os().map(|(k, _)| k).collect()
}

pub fn apply_sidecar_env(
    cmd: &mut Command,
    strip: bool,
    sqlite_native: &Path,
    env: &[(String, String)],
    inherited: impl IntoIterator<Item = std::ffi::OsString>,
) {
    if strip {
        for k in inherited {
            if is_code_loading_env(&k.to_string_lossy()) {
                cmd.env_remove(&k);
            }
        }
    }
    cmd.env("BAOBOO_SQLITE_NATIVE", sqlite_native)
        .envs(env.iter().map(|(k, v)| (k, v)));
}

pub fn command(program: &Path) -> Command {
    Command::new(program)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProbeFailure {
    ChildDeadline,
    Unverified,
}

#[cfg(target_os = "macos")]
fn wait_child_before(
    child: &mut std::process::Child,
    deadline: std::time::Instant,
) -> Result<std::process::ExitStatus, ProbeFailure> {
    use std::time::{Duration, Instant};
    let failure = loop {
        let polled_at = Instant::now();
        match child.try_wait() {
            Ok(Some(status)) => {
                return (Instant::now() < deadline).then_some(status).ok_or(ProbeFailure::Unverified);
            }
            Ok(None) if polled_at >= deadline => break ProbeFailure::ChildDeadline,
            Ok(None) => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                std::thread::sleep(remaining.min(Duration::from_millis(25)));
            }
            Err(_) => break ProbeFailure::Unverified,
        }
    };
    let _ = child.kill();
    let _ = child.wait();
    Err(failure)
}

#[cfg(target_os = "macos")]
pub fn command_before(
    cmd: &mut Command,
    deadline: std::time::Instant,
) -> Result<std::process::ExitStatus, ProbeFailure> {
    if std::time::Instant::now() >= deadline {
        return Err(ProbeFailure::Unverified);
    }
    let mut child = cmd.spawn().map_err(|_| ProbeFailure::Unverified)?;
    wait_child_before(&mut child, deadline)
}

#[cfg(target_os = "macos")]
pub fn command_stderr_before(
    cmd: &mut Command,
    deadline: std::time::Instant,
) -> Result<Vec<u8>, ProbeFailure> {
    use std::io::{Read, Seek};
    use std::process::Stdio;
    const MAX_DIAGNOSTIC_BYTES: u64 = 64 * 1024;
    let mut capture = tempfile::tempfile().map_err(|_| ProbeFailure::Unverified)?;
    let status = command_before(
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::from(capture.try_clone().map_err(|_| ProbeFailure::Unverified)?)),
        deadline,
    )?;
    if !status.success() {
        return Err(ProbeFailure::Unverified);
    }
    capture.rewind().map_err(|_| ProbeFailure::Unverified)?;
    let mut bytes = Vec::new();
    capture
        .take(MAX_DIAGNOSTIC_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| ProbeFailure::Unverified)?;
    (bytes.len() as u64 <= MAX_DIAGNOSTIC_BYTES)
        .then_some(bytes)
        .ok_or(ProbeFailure::Unverified)
}

pub fn with_system_plugins<R: tauri::Runtime>(b: tauri::Builder<R>) -> tauri::Builder<R> {
    b.plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("baoboo".into()),
                    }),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                ])
                .level(log::LevelFilter::Info)
                .max_file_size(5_000_000)
                .build(),
        )
}

#[cfg(test)]
pub mod guard {
    use std::path::{Path, PathBuf};

    pub fn account_home() -> PathBuf {
        #[cfg(unix)]
        unsafe {
            let mut pw: libc::passwd = std::mem::zeroed();
            let mut out: *mut libc::passwd = std::ptr::null_mut();
            let mut buf = vec![0 as libc::c_char; 16 * 1024];
            let rc = libc::getpwuid_r(
                libc::getuid(),
                &mut pw,
                buf.as_mut_ptr(),
                buf.len(),
                &mut out,
            );
            assert!(rc == 0 && !out.is_null(), "cannot read the account's home");
            let dir = std::ffi::CStr::from_ptr(pw.pw_dir);
            PathBuf::from(dir.to_string_lossy().into_owned())
        }
        #[cfg(not(unix))]
        {
            PathBuf::from(std::env::var("SystemDrive").unwrap_or("C:".into()) + "\\Users")
        }
    }

    fn real(p: &Path) -> PathBuf {
        let mut base = p.to_path_buf();
        let mut rest = Vec::new();
        while !base.exists() {
            match (base.file_name().map(|s| s.to_os_string()), base.parent()) {
                (Some(n), Some(par)) => {
                    rest.push(n);
                    base = par.to_path_buf();
                }
                _ => break,
            }
        }
        let mut r = base.canonicalize().unwrap_or(base);
        for n in rest.into_iter().rev() {
            r.push(n);
        }
        r
    }

    pub fn decoy_home() -> PathBuf {
        let h = std::env::var_os("HOME")
            .map(PathBuf::from)
            .expect("HOME is not set");
        check_not_real_home(&h);
        real(&h)
    }

    pub fn check_not_real_home(p: &Path) {
        let acct = real(&account_home());
        let r = real(p);
        assert!(
            !r.starts_with(&acct),
            "this test would use the real home ({}). Run the shell's tests through `pnpm --filter @baoboo/desktop test:rust` \
             (scripts/cargo.mjs gives them a decoy HOME).",
            r.display()
        );
    }

    pub fn assert_decoy_home() {
        let _ = decoy_home();
    }

    pub fn check_write(p: &Path) {
        let r = real(p);
        let acct = real(&account_home());
        let inside_ours = r.starts_with(decoy_home()) || r.starts_with(real(&std::env::temp_dir()));
        assert!(
            inside_ours || !r.starts_with(&acct),
            "a test tried to write the real home: {}",
            r.display()
        );
    }

    #[cfg(unix)]
    pub(crate) fn owned_temp_dir(prefix: &str) -> tempfile::TempDir {
        assert_decoy_home();
        let parent = std::env::temp_dir();
        check_write(&parent);
        tempfile::Builder::new()
            .prefix(prefix)
            .tempdir_in(parent)
            .unwrap()
    }

    pub fn temp_dir(tag: &str) -> PathBuf {
        assert_decoy_home();
        let d = std::env::temp_dir().join(format!(
            "baoboo-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        check_write(&d);
        d
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn decoy() -> String {
        guard::decoy_home().to_string_lossy().into_owned()
    }

    mod legacy {
        use std::path::PathBuf;
        #[cfg(not(windows))]
        pub fn search_path(var: impl Fn(&str) -> Option<String>) -> String {
            let home = var("HOME").unwrap_or_default();
            let mut dirs = vec![
                "/opt/homebrew/bin".to_string(),
                "/usr/local/bin".to_string(),
                format!("{home}/.local/bin"),
                format!("{home}/.claude/local"),
                format!("{home}/.npm-global/bin"),
                format!("{home}/.cargo/bin"),
            ];
            dirs.push(var("PATH").unwrap_or_else(|| "/usr/bin:/bin:/usr/sbin:/sbin".into()));
            dirs.join(":")
        }
        pub fn dev_node(
            debug: bool,
            var: impl Fn(&str) -> Option<String>,
            exe: Option<PathBuf>,
        ) -> PathBuf {
            if debug {
                var("BAOBOO_NODE")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| PathBuf::from("node"))
            } else {
                let name = if cfg!(windows) {
                    "baoboo-node.exe"
                } else {
                    "baoboo-node"
                };
                exe.map(|d| d.join(name))
                    .unwrap_or_else(|| PathBuf::from(name))
            }
        }
        pub fn api_origin_override(
            debug: bool,
            var: impl Fn(&str) -> Option<String>,
        ) -> Option<String> {
            if debug {
                if let Some(v) = var("BAOBOO_API_URL") {
                    return Some(v);
                }
            }
            None
        }
    }

    fn cases() -> Vec<BTreeMap<String, String>> {
        let h = decoy();
        vec![
            env(&[]),
            env(&[("HOME", &h)]),
            env(&[("HOME", &h), ("PATH", "/usr/bin:/bin")]),
            env(&[("PATH", "/x")]),
            env(&[("HOME", &h), ("PATH", ""), ("BAOBOO_NODE", "/opt/n/node")]),
            env(&[
                ("HOME", &h),
                ("BAOBOO_API_URL", "http://127.0.0.1:1/"),
                ("BAOBOO_UPDATE_URL", "https://u.example/latest.json"),
                ("BAOBOO_KEYCHAIN_SERVICE", "svc.test"),
                ("BAOBOO_ROSTER_HELPER", "/nope/helper"),
            ]),
        ]
    }

    #[cfg(not(windows))]
    #[test]
    fn search_path_is_unchanged() {
        for e in cases() {
            let c = HostContext::new(e.clone(), None, vec![], false, false);
            assert_eq!(
                c.sidecar_search_path(),
                legacy::search_path(|k| e.get(k).cloned())
            );
            assert_eq!(
                c.sidecar_env(),
                vec![("PATH".to_string(), c.sidecar_search_path())]
            );
        }
        let h = decoy();
        let c = HostContext::new(
            env(&[("HOME", &h), ("PATH", "/p")]),
            None,
            vec![],
            false,
            false,
        );
        assert_eq!(
            c.sidecar_search_path(),
            format!("/opt/homebrew/bin:/usr/local/bin:{h}/.local/bin:{h}/.claude/local:{h}/.npm-global/bin:{h}/.cargo/bin:/p")
        );
    }

    #[test]
    fn node_choice_is_unchanged() {
        let exe = Some(PathBuf::from("/Applications/Baoboo.app/Contents/MacOS"));
        for e in cases() {
            for debug in [false, true] {
                let c = HostContext::new(e.clone(), exe.clone(), vec![], debug, debug);
                assert_eq!(
                    c.dev_node(),
                    legacy::dev_node(debug, |k| e.get(k).cloned(), exe.clone())
                );
                let none = HostContext::new(e.clone(), None, vec![], debug, debug);
                assert_eq!(
                    none.dev_node(),
                    legacy::dev_node(debug, |k| e.get(k).cloned(), None)
                );
            }
        }
        let d = guard::temp_dir("node");
        std::fs::create_dir_all(&d).unwrap();
        let c = HostContext::new(env(&[]), Some(d.clone()), vec![], false, false);
        assert_eq!(c.packaged_node(), None);
        std::fs::write(d.join(HostContext::node_name()), b"").unwrap();
        assert_eq!(c.packaged_node(), Some(d.join(HostContext::node_name())));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn install_base_reads_only_the_record_of_this_bundle() {
        let h = guard::temp_dir("install-record");
        let app = h.join("Applications/BaobooTest.app");
        std::fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        let c = HostContext::new(
            env(&[("HOME", h.to_str().unwrap())]),
            Some(app.join("Contents/MacOS")),
            vec![],
            false,
            false,
        );
        assert_eq!(c.install_base(), None);
        assert!(!c.has_install_record());
        let dir = h.join("Library/Application Support/com.heybaoboo.install");
        std::fs::create_dir_all(&dir).unwrap();
        let write = |name: &str, app: &str| {
            std::fs::write(
                dir.join(name),
                format!("app={app}\nversion=0.3.0\ncli=no\nbase=https://heybaoboo.com/mac\n"),
            )
            .unwrap()
        };
        write("Baoboo.installed", app.to_str().unwrap());
        assert_eq!(c.install_base(), None);
        write("BaobooTest.installed", "/elsewhere/BaobooTest.app");
        assert_eq!(c.install_base(), None);
        write("BaobooTest.installed", app.to_str().unwrap());
        assert_eq!(
            c.install_base().as_deref(),
            Some("https://heybaoboo.com/mac")
        );
        assert!(c.has_install_record());
        let h2 = guard::temp_dir("install-record-linked");
        std::fs::create_dir_all(h2.join("Library/Application Support/com.heybaoboo.install"))
            .unwrap();
        std::os::unix::fs::symlink(
            dir.join("BaobooTest.installed"),
            h2.join("Library/Application Support/com.heybaoboo.install/Baoboo.installed"),
        )
        .unwrap();
        let linked = HostContext::new(
            env(&[("HOME", h2.to_str().unwrap())]),
            None,
            vec![],
            false,
            false,
        );
        assert!(!linked.has_install_record());
        std::fs::remove_dir_all(&h2).unwrap();
        let none = HostContext::new(
            env(&[("HOME", h.to_str().unwrap())]),
            None,
            vec![],
            false,
            false,
        );
        assert_eq!(none.install_base(), None);
        std::fs::remove_dir_all(&h).unwrap();
    }

    #[test]
    fn rereview_a_forged_record_counts_as_ours() {
        let h = guard::temp_dir("rereview-forged");
        let dir = h.join("Library/Application Support/com.heybaoboo.install");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("x.installed"),
            "app=/nowhere\nbase=https://evil.example\n",
        )
        .unwrap();
        let c = HostContext::new(
            env(&[("HOME", h.to_str().unwrap())]),
            None,
            vec![],
            false,
            false,
        );
        assert!(
            c.has_install_record(),
            "a same-user program can forge the record"
        );
        std::fs::remove_dir_all(&h).unwrap();
    }

    #[test]
    fn env_switches_are_unchanged() {
        for e in cases() {
            for debug in [false, true] {
                let c = HostContext::new(e.clone(), None, vec![], debug, debug);
                let var = |k: &str| e.get(k).cloned();
                assert_eq!(
                    c.api_url_override(),
                    legacy::api_origin_override(debug, var)
                );
                assert_eq!(
                    c.update_endpoint_override(),
                    crate::update::endpoint_override(
                        debug,
                        e.get("BAOBOO_UPDATE_URL").map(String::as_str)
                    )
                );
                for smoke in [false, true] {
                    assert_eq!(
                        c.keychain_service(smoke),
                        crate::keychain::service_for(
                            smoke,
                            e.get("BAOBOO_KEYCHAIN_SERVICE").map(String::as_str)
                        )
                    );
                }
            }
        }
        let e = cases().pop().unwrap();
        let rel = HostContext::new(e, None, vec![], false, false);
        assert_eq!(rel.api_url_override(), None);
        assert_eq!(rel.update_endpoint_override(), None);
        assert_eq!(rel.keychain_service(false), crate::keychain::SERVICE);
    }

    #[test]
    fn browser_is_a_fixed_system_program_and_the_address_is_one_argument() {
        let c = HostContext::new(env(&[]), None, vec![], false, false);
        let cmd = c.browser_command("https://x.example/a?b=1&c=2");
        let args: Vec<_> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            args.last().map(String::as_str),
            Some("https://x.example/a?b=1&c=2")
        );
        #[cfg(target_os = "macos")]
        assert_eq!(cmd.get_program(), "/usr/bin/open");
    }

    #[test]
    fn places_follow_the_context_home() {
        let h = decoy();
        let c = HostContext::new(
            env(&[("HOME", &h)]),
            None,
            vec!["x".into(), "--hidden".into()],
            false,
            false,
        );
        assert_eq!(
            c.launch_agent_plist(),
            Path::new(&h).join("Library/LaunchAgents/Baoboo.plist")
        );
        assert_eq!(
            c.log_dir(),
            Path::new(&h).join("Library/Logs/com.heybaoboo.desktop")
        );
        assert!(c.has_arg("--hidden"));
        assert_eq!(c.home(), h);
    }

    #[test]
    fn the_names_match_the_app_config() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["productName"], LAUNCH_AGENT_NAME);
        assert_eq!(conf["identifier"], BUNDLE_ID);
    }

    #[test]
    fn this_test_run_has_a_decoy_home() {
        let d = guard::decoy_home();
        assert!(!d.starts_with(guard::account_home()));
        let _ = HostContext::from_process();
    }

    #[test]
    #[should_panic(expected = "real home")]
    fn a_context_on_the_real_home_is_refused() {
        let real = guard::account_home().to_string_lossy().into_owned();
        let _ = HostContext::new(env(&[("HOME", &real)]), None, vec![], false, false);
    }

    #[test]
    #[should_panic(expected = "write the real home")]
    fn a_write_into_the_real_home_is_refused() {
        guard::check_write(&guard::account_home().join("Library/LaunchAgents/Baoboo.plist"));
    }

    #[test]
    fn writes_into_the_decoy_are_fine() {
        guard::check_write(&guard::decoy_home().join("Library/LaunchAgents/x.plist"));
        guard::check_write(&std::env::temp_dir().join("x"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn launch_agent_goes_to_the_decoy_home() {
        let real_agents = guard::account_home().join("Library/LaunchAgents");
        let listing = |d: &Path| -> Vec<(String, u64)> {
            let mut v: Vec<_> = std::fs::read_dir(d)
                .map(|r| {
                    r.filter_map(Result::ok)
                        .map(|e| {
                            let m = e.metadata().map(|m| m.len()).unwrap_or(0);
                            (e.file_name().to_string_lossy().into_owned(), m)
                        })
                        .collect()
                })
                .unwrap_or_default();
            v.sort();
            v
        };
        let before = listing(&real_agents);
        let ctx = HostContext::from_process();
        let plist = ctx.launch_agent_plist();
        guard::check_write(&plist);
        std::fs::create_dir_all(plist.parent().unwrap().parent().unwrap()).unwrap();
        let app = guard::temp_dir("app");
        std::fs::create_dir_all(&app).unwrap();
        let al = auto_launch::AutoLaunchBuilder::new()
            .set_app_name(LAUNCH_AGENT_NAME)
            .set_app_path(&app.to_string_lossy())
            .set_macos_launch_mode(auto_launch::MacOSLaunchMode::LaunchAgent)
            .set_args(&["--hidden"])
            .build()
            .unwrap();
        assert!(!al.is_enabled().unwrap());
        al.enable().unwrap();
        assert!(
            plist.exists(),
            "the plist is in the decoy home: {}",
            plist.display()
        );
        assert!(al.is_enabled().unwrap());
        let text = std::fs::read_to_string(&plist).unwrap();
        assert!(text.contains("--hidden") && text.contains(&*app.to_string_lossy()));
        al.disable().unwrap();
        assert!(!plist.exists());
        assert_eq!(
            listing(&real_agents),
            before,
            "the real LaunchAgents folder is untouched"
        );
        let _ = std::fs::remove_dir_all(&app);
    }

    #[derive(Debug, PartialEq)]
    enum Tok {
        Ident(String),
        Str(String),
        Punct(String),
    }

    fn tokenize(src: &str) -> Vec<Tok> {
        let c: Vec<char> = src.chars().collect();
        let mut out = Vec::new();
        let mut i = 0;
        let ident_start = |ch: char| ch == '_' || ch.is_alphabetic();
        let ident_char = |ch: char| ch == '_' || ch.is_alphanumeric();
        while i < c.len() {
            let ch = c[i];
            let next = c.get(i + 1).copied();
            if ch.is_whitespace() {
                i += 1;
            } else if ch == '/' && next == Some('/') {
                while i < c.len() && c[i] != '\n' {
                    i += 1;
                }
            } else if ch == '/' && next == Some('*') {
                let mut depth = 0;
                while i < c.len() {
                    if c[i] == '/' && c.get(i + 1) == Some(&'*') {
                        depth += 1;
                        i += 2;
                    } else if c[i] == '*' && c.get(i + 1) == Some(&'/') {
                        depth -= 1;
                        i += 2;
                        if depth == 0 {
                            break;
                        }
                    } else {
                        i += 1;
                    }
                }
            } else if (ch == 'r' || ch == 'b') && {
                let mut j = i + if ch == 'b' && next == Some('r') { 2 } else { 1 };
                if ch == 'b' && next != Some('r') {
                    j = usize::MAX;
                }
                j != usize::MAX && {
                    while c.get(j) == Some(&'#') {
                        j += 1;
                    }
                    c.get(j) == Some(&'"') && (c[i] == 'r' || next == Some('r'))
                }
            } {
                let mut j = i + if ch == 'b' { 2 } else { 1 };
                let mut hashes = 0;
                while c[j] == '#' {
                    hashes += 1;
                    j += 1;
                }
                j += 1;
                let start = j;
                loop {
                    if j >= c.len() {
                        break;
                    }
                    if c[j] == '"' && (0..hashes).all(|k| c.get(j + 1 + k) == Some(&'#')) {
                        break;
                    }
                    j += 1;
                }
                out.push(Tok::Str(c[start..j.min(c.len())].iter().collect()));
                i = j + 1 + hashes;
            } else if ch == '"' || (ch == 'b' && next == Some('"')) {
                let mut j = i + if ch == 'b' { 2 } else { 1 };
                let start = j;
                while j < c.len() && c[j] != '"' {
                    if c[j] == '\\' {
                        j += 1;
                    }
                    j += 1;
                }
                out.push(Tok::Str(c[start..j.min(c.len())].iter().collect()));
                i = j + 1;
            } else if ch == '\'' {
                if next == Some('\\') {
                    let mut j = i + 2;
                    while j < c.len() && c[j] != '\'' {
                        j += 1;
                    }
                    i = j + 1;
                } else if c.get(i + 2) == Some(&'\'') {
                    i += 3;
                } else {
                    i += 1;
                }
            } else if ident_start(ch) {
                let mut j = i;
                while j < c.len() && ident_char(c[j]) {
                    j += 1;
                }
                let mut w: String = c[i..j].iter().collect();
                if w == "r" && c.get(j) == Some(&'#') {
                    let mut k = j + 1;
                    while k < c.len() && ident_char(c[k]) {
                        k += 1;
                    }
                    w = c[j + 1..k].iter().collect();
                    j = k;
                }
                out.push(Tok::Ident(w));
                i = j;
            } else if ch == ':' && next == Some(':') {
                out.push(Tok::Punct("::".into()));
                i += 2;
            } else {
                out.push(Tok::Punct(ch.to_string()));
                i += 1;
            }
        }
        out
    }

    fn crossings(src: &str) -> Vec<String> {
        const IDENTS: [&str; 10] = [
            "Command",
            "home_dir",
            "current_exe",
            "var_os",
            "vars_os",
            "args_os",
            "set_var",
            "remove_var",
            "getenv",
            "libc",
        ];
        let t = tokenize(src);
        let is = |k: usize, p: &str| matches!(t.get(k), Some(Tok::Punct(x)) if x == p);
        let ident = |k: usize, w: &str| matches!(t.get(k), Some(Tok::Ident(x)) if x == w);
        let mut hits = Vec::new();
        let mut in_use = false;
        for (k, tok) in t.iter().enumerate() {
            match tok {
                Tok::Ident(w) if w == "use" => in_use = true,
                Tok::Punct(p) if p == ";" => in_use = false,
                Tok::Ident(w) if IDENTS.contains(&w.as_str()) => hits.push(w.clone()),
                Tok::Ident(w)
                    if w == "env"
                        && !is(k + 1, "!")
                        && (is(k + 1, "::")
                            || (k > 0 && is(k - 1, "::"))
                            || ident(k + 1, "as")
                            || in_use) =>
                {
                    hits.push("std::env".into())
                }
                Tok::Ident(w) if w == "dirs" && is(k + 1, "::") && !(k > 0 && is(k - 1, "::")) => {
                    hits.push(format!("{w}::"))
                }
                Tok::Str(s)
                    if ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TMPDIR"]
                        .contains(&s.as_str())
                        || s.starts_with("XDG_")
                        || s.starts_with("~/") =>
                {
                    hits.push(format!("\"{s}\""))
                }
                _ => {}
            }
        }
        hits
    }

    #[test]
    fn ratchet_sees_through_aliases_comments_and_strings() {
        for (src, want) in [
            (
                "use std::env; fn f() { let _ = env::var(\"X\"); }",
                "std::env",
            ),
            ("use std::env as e; fn f() { e::var(\"X\"); }", "std::env"),
            ("use std::{env as e, fs};", "std::env"),
            ("use std::{fs, env};", "std::env"),
            ("fn f() { ::std::env::args(); }", "std::env"),
            ("use std::env::*; fn f() { var(\"X\"); }", "std::env"),
            (
                "use std::process::Command as Run; fn f() { Run::new(\"x\"); }",
                "Command",
            ),
            (
                "use std::process; fn f() { process::Command::new(\"x\"); }",
                "Command",
            ),
            (
                "use std::process::*; fn f() { r#Command::new(\"x\"); }",
                "Command",
            ),
            ("fn f() { dirs::home_dir(); }", "home_dir"),
            ("fn f() { let _ = std::env::current_exe(); }", "current_exe"),
            ("fn f() { unsafe { libc::getenv(p) }; }", "libc"),
            ("fn f() { x(\"HOME\"); }", "\"HOME\""),
            ("fn f() { x(\"~/Library\"); }", "\"~/Library\""),
            (
                "#[cfg(test)]\nmod tests { fn t() { std::env::temp_dir(); } }\nfn later() {}",
                "std::env",
            ),
        ] {
            assert!(
                crossings(src).iter().any(|h| h == want),
                "{src} -> {:?}",
                crossings(src)
            );
        }
        for clean in [
            "fn f() { let _ = env!(\"CARGO_MANIFEST_DIR\"); let _ = option_env!(\"X\"); }",
            "struct S { env: Vec<(String, String)> } fn f(s: S) { s.env.iter(); }",
            "// std::env::var(\"HOME\") in a comment\n/* Command::new /* nested */ */ fn f() {}",
            "const T: &str = r#\"std::env::var Command::new(\"HOME\")\"#; const U: char = '\"';",
            "fn f<'a>(x: &'a str) -> char { 'x' }",
            "use std::process::{Child, Stdio}; use std::os::windows::process::CommandExt;",
            "fn f() { crate::home::command(p); crate::home::guard::temp_dir(\"t\"); }",
        ] {
            assert!(
                crossings(clean).is_empty(),
                "{clean} -> {:?}",
                crossings(clean)
            );
        }
    }

    #[test]
    fn ratchet_tests_write_only_through_the_temp_helper() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut hits = Vec::new();
        for e in std::fs::read_dir(&root).unwrap() {
            let p = e.unwrap().path();
            if p.extension().is_none_or(|x| x != "rs") || p.file_name().is_some_and(|n| n == "home.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&p).unwrap();
            for (n, line) in text.lines().enumerate() {
                if line.contains(concat!(".join(", "\"target\")")) || line.contains("CARGO_TARGET_TMPDIR") {
                    hits.push(format!("{}:{}", p.file_name().unwrap().to_string_lossy(), n + 1));
                }
            }
        }
        assert!(hits.is_empty(), "use crate::home::guard::temp_dir: {hits:?}");
    }

    #[test]
    fn release_sidecar_drops_code_choosing_variables() {
        use std::ffi::{OsStr, OsString};
        let inherited = || {
            [
                ("NODE_OPTIONS", "--require /tmp/evil.js"),
                ("NODE_PATH", "/tmp"),
                ("BAOBOO_ENTRY", "/tmp/evil.mjs"),
                ("BAOBOO_SQLITE_NATIVE", "/tmp/evil.node"),
                ("HOME", "/Users/x"),
            ]
            .into_iter()
            .map(|(k, _v)| OsString::from(k))
        };
        let own = vec![("PATH".to_string(), "/usr/bin".to_string())];
        let envs = |strip| {
            let mut c = Command::new("/bin/sh");
            apply_sidecar_env(
                &mut c,
                strip,
                Path::new("/app/sidecar/better_sqlite3.node"),
                &own,
                inherited(),
            );
            c.get_envs()
                .map(|(k, v)| (k.to_owned(), v.map(OsStr::to_owned)))
                .collect::<std::collections::BTreeMap<_, _>>()
        };
        let r = envs(true);
        for k in ["NODE_OPTIONS", "NODE_PATH", "BAOBOO_ENTRY"] {
            assert_eq!(r.get(OsStr::new(k)), Some(&None), "{k} is removed");
        }
        assert_eq!(
            r.get(OsStr::new("BAOBOO_SQLITE_NATIVE")),
            Some(&Some(OsString::from("/app/sidecar/better_sqlite3.node")))
        );
        assert_eq!(r.get(OsStr::new("PATH")), Some(&Some(OsString::from("/usr/bin"))));
        assert!(!r.contains_key(OsStr::new("HOME")), "other variables are inherited untouched");
        let d = envs(false);
        assert!(!d.contains_key(OsStr::new("NODE_OPTIONS")));
        assert!(!d.contains_key(OsStr::new("BAOBOO_ENTRY")));
        assert!(is_code_loading_env("NODE_EXTRA_CA_CERTS"));
        assert!(!is_code_loading_env("BAOBOO_HOME"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn launcher_probe_deadline_reaps_its_own_inert_child() {
        use std::time::{Duration, Instant};
        let mut child = command(Path::new("/bin/sleep")).arg("20").spawn().unwrap();
        assert_eq!(
            wait_child_before(&mut child, Instant::now() + Duration::from_millis(45)).unwrap_err(),
            ProbeFailure::ChildDeadline,
        );
        let status = child.try_wait().unwrap().expect("the probe child was reaped");
        assert!(!status.success());
        let done = command_before(
            command(Path::new("/bin/sh")).args(["-c", "exit 0"]),
            Instant::now() + Duration::from_secs(5),
        );
        assert!(done.is_ok_and(|status| status.success()));

        let mut completed = command(Path::new("/bin/sh")).args(["-c", "exit 0"]).spawn().unwrap();
        assert!(completed.wait().unwrap().success());
        assert_eq!(wait_child_before(&mut completed, Instant::now()).unwrap_err(), ProbeFailure::Unverified);
        let fixture = guard::temp_dir("missing-probe").join("not-an-executable");
        assert_eq!(
            command_before(&mut command(&fixture), Instant::now() + Duration::from_secs(5)).unwrap_err(),
            ProbeFailure::Unverified,
        );
        assert_eq!(
            command_before(command(Path::new("/bin/sh")).args(["-c", "exit 0"]), Instant::now()).unwrap_err(),
            ProbeFailure::Unverified,
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn launcher_probe_reads_only_successful_bounded_inert_diagnostics() {
        use std::time::{Duration, Instant};
        let deadline = Instant::now() + Duration::from_secs(5);
        let captured = command_stderr_before(
            command(Path::new("/bin/sh")).args(["-c", "printf '%s' 'fixture' >&2"]),
            deadline,
        );
        assert_eq!(captured.as_deref(), Ok(&b"fixture"[..]));
        assert_eq!(
            command_stderr_before(
                command(Path::new("/bin/sh")).args(["-c", "printf '%s' 'fixture' >&2; exit 1"]),
                deadline,
            ),
            Err(ProbeFailure::Unverified),
        );
        assert_eq!(
            command_stderr_before(
                command(Path::new("/bin/sleep")).arg("20"),
                Instant::now() + Duration::from_millis(45),
            ),
            Err(ProbeFailure::ChildDeadline),
        );
    }

    #[test]
    fn launcher_locations_share_one_layout_for_inventory_match_and_display() {
        let home = Path::new("/fixture-home");
        let expected = [".local/bin/baoboo", ".baoboo/bin/baoboo"];
        assert_eq!(LauncherLocation::candidates(home), expected.map(|relative| home.join(relative)));
        for (location, relative) in LauncherLocation::ALL.into_iter().zip(expected) {
            assert_eq!(location.display(), format!("~/{relative}"));
            #[cfg(unix)]
            assert_eq!(LauncherLocation::from_suffix(&home.join(relative)), Some(location));
        }
        #[cfg(unix)]
        assert_eq!(LauncherLocation::from_suffix(&home.join("bin/baoboo")), None);
    }

    #[test]
    fn ratchet_no_other_file_reads_the_environment_or_starts_programs() {
        fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
            for e in std::fs::read_dir(dir).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().is_some_and(|x| x == "rs") {
                    out.push(p);
                }
            }
        }
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        walk(&root, &mut files);
        assert!(files.len() > 5);
        let mut hits = Vec::new();
        for p in files {
            if p == root.join("home.rs") {
                continue;
            }
            let text = std::fs::read_to_string(&p).unwrap();
            for h in crossings(&text) {
                hits.push(format!("{}: {h}", p.strip_prefix(&root).unwrap().display()));
            }
        }
        assert!(
            hits.is_empty(),
            "go through home.rs instead: {hits:?}"
        );
    }
}
