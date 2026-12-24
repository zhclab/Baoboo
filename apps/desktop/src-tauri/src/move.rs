// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use crate::home::{self, rename_exclusive};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

pub const APP_NAME: &str = "Baoboo.app";
const QUARANTINE: &str = "com.apple.quarantine";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Place {
    Applications,
    UserApplications,
    Translocated,
    DiskImage(PathBuf),
    Elsewhere,
}

impl Place {
    pub fn needs_move(&self) -> bool {
        matches!(self, Place::Translocated | Place::DiskImage(_))
    }
}

pub fn image_mounts(hdiutil_info: &str) -> Vec<PathBuf> {
    hdiutil_info
        .lines()
        .filter(|l| l.starts_with("/dev/disk"))
        .filter_map(|l| {
            let m = l.split('\t').nth(2)?.trim();
            m.starts_with('/').then(|| PathBuf::from(m))
        })
        .collect()
}

pub fn classify(bundle: &Path, home: &Path, mounts: &[PathBuf]) -> Place {
    let s = bundle.to_string_lossy();
    if s.contains("/AppTranslocation/") {
        return Place::Translocated;
    }
    if let Some(m) = mounts.iter().find(|m| bundle.starts_with(m)) {
        return Place::DiskImage(m.clone());
    }
    match bundle.parent() {
        Some(p) if p == Path::new("/Applications") => Place::Applications,
        Some(p) if !home.as_os_str().is_empty() && p == home.join("Applications") => {
            Place::UserApplications
        }
        _ => Place::Elsewhere,
    }
}

fn run(program: &str, args: &[&OsStr]) -> Result<String, String> {
    let out = home::command(Path::new(program))
        .args(args)
        .output()
        .map_err(|e| format!("{program}: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(format!(
            "{program}: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    }
}

pub fn place_of(bundle: &Path, home: &Path) -> Place {
    let mounts = if bundle.starts_with("/Volumes") {
        run("/usr/bin/hdiutil", &[OsStr::new("info")])
            .map(|t| image_mounts(&t))
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    classify(bundle, home, &mounts)
}

pub fn has_quarantine(path: &Path) -> Result<bool, String> {
    let t = run(
        "/usr/bin/xattr",
        &[OsStr::new("-r"), OsStr::new("-l"), path.as_os_str()],
    )?;
    Ok(t.contains(QUARANTINE))
}

fn stamp() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

pub fn writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".baoboo-probe-{}-{}", std::process::id(), stamp()));
    match std::fs::create_dir(&probe) {
        Ok(()) => {
            let _ = std::fs::remove_dir(&probe);
            true
        }
        Err(_) => false,
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum BinError {
    NotYours,
    Other(String),
}

fn trash_target(app: &Path, home: &Path) -> PathBuf {
    let stem = app.file_stem().and_then(OsStr::to_str).unwrap_or("Baoboo");
    home.join(".Trash").join(format!("{stem} {}.app", stamp()))
}

pub fn bin(app: &Path, home: &Path) -> Result<PathBuf, BinError> {
    let to = trash_target(app, home);
    std::fs::create_dir_all(to.parent().unwrap_or(home))
        .map_err(|e| BinError::Other(e.to_string()))?;
    match std::fs::rename(app, &to) {
        Ok(()) => Ok(to),
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => Err(BinError::NotYours),
        Err(e) => Err(BinError::Other(e.to_string())),
    }
}

pub fn bin_as_admin(app: &Path, home: &Path) -> Result<PathBuf, String> {
    let to = trash_target(app, home);
    run(
        "/usr/bin/osascript",
        &[
            OsStr::new("-e"),
            OsStr::new("on run argv"),
            OsStr::new("-e"),
            OsStr::new("do shell script \"/bin/mv -f \" & quoted form of item 1 of argv & \" \" & quoted form of item 2 of argv with prompt \"Baoboo needs to move its other copy to the Trash.\" with administrator privileges"),
            OsStr::new("-e"),
            OsStr::new("end run"),
            app.as_os_str(),
            to.as_os_str(),
        ],
    )
    .map_err(|e| cancelled_by_person(&e))?;
    Ok(to)
}

pub const CANCEL_MARK: &str = "cancelled by the person at the administrator prompt";
fn cancelled_by_person(e: &str) -> String {
    let last = e.trim_end().rsplit('\n').next().unwrap_or("").trim_end();
    if e.starts_with("/usr/bin/osascript:") && last.ends_with("User canceled. (-128)") {
        format!("{CANCEL_MARK}: {e}")
    } else {
        e.to_string()
    }
}

const WRITE_MARK: &str = "\u{1f}cannot be written to\u{1f}";
fn esc_path(p: &Path) -> String {
    p.display().to_string().replace('\\', "\\\\").replace('\u{1f}', "\\u")
}
fn unesc_path(t: &str) -> String {
    let mut out = String::new();
    let mut it = t.chars();
    while let Some(c) = it.next() {
        if c == '\\' {
            match it.next() {
                Some('u') => out.push('\u{1f}'),
                Some(o) => out.push(o),
                None => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}
fn marked_path(why: &str, mark: &str) -> String {
    why.strip_prefix(mark).and_then(|r| r.split('\u{1f}').next()).map(unesc_path).unwrap_or_default()
}
const REPLACE_MARK: &str = "\u{1f}cannot be replaced\u{1f}";
const RESTORED_MARK: &str = "\u{1f}previous copy restored\u{1f}";
const RESTORE_FAILED_MARK: &str = "\u{1f}previous copy not restored\u{1f}";
const DEST_CHANGED_MARK: &str = "\u{1f}destination changed before replacement\u{1f}";
const UNEXPECTED_MARK: &str = "\u{1f}unrecognized destination\u{1f}";
const PREVIOUS_KEPT_MARK: &str = "\u{1f}new copy placed and previous copy kept\u{1f}";
const PREVIOUS_CLEANUP_MARK: &str = "\u{1f}new copy placed and recovery folder remains\u{1f}";
const POST_TRASH_CHANGED_MARK: &str = "\u{1f}the new app changed after retirement\u{1f}";
const PREVIOUS_PREFIX: &str = ".Baoboo.app.previous-";

#[cfg(unix)]
fn is_same_entry(first: &std::fs::Metadata, second: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    (first.dev(), first.ino()) == (second.dev(), second.ino())
}

#[cfg(not(unix))]
fn is_same_entry(_first: &std::fs::Metadata, _second: &std::fs::Metadata) -> bool {
    false
}

struct CopyStage {
    path: PathBuf,
    directory: std::fs::File,
    previous: bool,
}

impl CopyStage {
    fn new(dir: &Path, previous: bool) -> std::io::Result<Self> {
        let mut builder = tempfile::Builder::new();
        builder.prefix(if previous {
            PREVIOUS_PREFIX
        } else {
            ".Baoboo.app.partial-"
        });
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(std::fs::Permissions::from_mode(0o700));
        }
        let path = builder.tempdir_in(dir)?.keep();
        let directory = home::open_staging_directory(&path)?;
        let stage = Self {
            path,
            directory,
            previous,
        };
        stage.check()?;
        Ok(stage)
    }

    fn check(&self) -> std::io::Result<()> {
        let original = self.directory.metadata()?;
        let current = std::fs::symlink_metadata(&self.path)?;
        if current.is_dir() && is_same_entry(&original, &current) {
            Ok(())
        } else {
            Err(std::io::Error::other("the staging directory changed"))
        }
    }
}

impl CopyStage {
    fn remove_empty(&self) -> std::io::Result<()> {
        self.check()?;
        std::fs::remove_dir(&self.path)
    }

    fn previous_name(&self) -> &str {
        if self.check().is_ok() {
            self.path
                .file_name()
                .and_then(OsStr::to_str)
                .unwrap_or_default()
        } else {
            ""
        }
    }
}

impl Drop for CopyStage {
    fn drop(&mut self) {
        if self.previous {
            let _ = self.remove_empty();
        } else if self.check().is_ok() {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MoveRename {
    SavePrevious,
    Publish,
    Restore,
    ToTrash,
}

fn check_entry(path: &Path, expected: &std::fs::Metadata) -> std::io::Result<()> {
    let actual = std::fs::symlink_metadata(path)?;
    if is_same_entry(expected, &actual) {
        Ok(())
    } else {
        Err(std::io::Error::other("the app entry no longer matches"))
    }
}

fn recognized_previous(app: &Path) -> bool {
    let info = app.join("Contents/Info.plist");
    std::fs::symlink_metadata(app.join("Contents")).is_ok_and(|m| m.is_dir())
        && std::fs::symlink_metadata(&info).is_ok_and(|m| m.is_file())
        && plist::Value::from_file(&info).is_ok_and(|plist| {
            plist.as_dictionary()
                .and_then(|info| info.get("CFBundleIdentifier"))
                .and_then(plist::Value::as_string)
                == Some(home::BUNDLE_ID)
        })
}

pub fn copy_app_into(src: &Path, dir: &Path, home: &Path) -> Result<PathBuf, String> {
    if !cfg!(target_os = "macos") {
        return Err("Move to Applications is only available on macOS".to_string());
    }
    copy_app_into_with_rename(src, dir, home, |phase, from, to| match phase {
        MoveRename::ToTrash => home::rename_retired_app(from, to),
        _ => rename_exclusive(from, to),
    })
}

fn copy_app_into_with_rename(
    src: &Path,
    dir: &Path,
    home: &Path,
    mut rename: impl FnMut(MoveRename, &Path, &Path) -> std::io::Result<()>,
) -> Result<PathBuf, String> {
    let written = |e| format!("{WRITE_MARK}{}\u{1f}{e}", esc_path(dir));
    std::fs::create_dir_all(dir).map_err(written)?;
    let dest = dir.join(APP_NAME);
    let stage = CopyStage::new(dir, false).map_err(written)?;
    let partial = stage.path.join(APP_NAME);
    let r = (|| {
        run(
            "/usr/bin/ditto",
            &[OsStr::new("--noqtn"), src.as_os_str(), partial.as_os_str()],
        )?;
        stage.check().map_err(|e| e.to_string())?;
        run(
            "/usr/bin/xattr",
            &[OsStr::new("-dr"), OsStr::new(QUARANTINE), partial.as_os_str()],
        )?;
        if has_quarantine(&partial)? {
            return Err("the copy is still marked as downloaded".to_string());
        }
        let incoming = home::open_staging_directory(&partial).map_err(|e| e.to_string())?;
        let prepared = incoming.metadata().map_err(|e| e.to_string())?;
        let old = match std::fs::symlink_metadata(&dest) {
            Ok(original) => {
                if !original.is_dir() || !recognized_previous(&dest) {
                    return Err(format!("{UNEXPECTED_MARK}{}\u{1f}", esc_path(&dest)));
                }
                let original_handle =
                    home::open_staging_directory(&dest).map_err(|e| e.to_string())?;
                let original_open = original_handle.metadata().map_err(|e| e.to_string())?;
                if !is_same_entry(&original, &original_open) {
                    return Err(format!(
                        "{DEST_CHANGED_MARK}\u{1f}destination changed before saving"
                    ));
                }
                let sibling = CopyStage::new(dir, true).map_err(written)?;
                let saved = sibling.path.join(APP_NAME);
                let save = sibling
                    .check()
                    .and_then(|()| check_entry(&dest, &original))
                    .and_then(|()| rename(MoveRename::SavePrevious, &dest, &saved));
                if let Err(e) = save {
                    return Err(format!("{REPLACE_MARK}{}\u{1f}{e}", esc_path(&dest)));
                }
                let actual = sibling
                    .check()
                    .and_then(|()| std::fs::symlink_metadata(&saved))
                    .map_err(|e| {
                        format!("{DEST_CHANGED_MARK}{}\u{1f}{e}", sibling.previous_name())
                    })?;
                if !is_same_entry(&original, &actual) {
                    let restore = sibling
                        .check()
                        .and_then(|()| check_entry(&saved, &actual))
                        .and_then(|()| rename(MoveRename::Restore, &saved, &dest));
                    let name = if restore.is_ok() && sibling.remove_empty().is_ok() {
                        ""
                    } else {
                        sibling.previous_name()
                    };
                    return Err(format!(
                        "{DEST_CHANGED_MARK}{name}\u{1f}replacement aborted; restore: {restore:?}"
                    ));
                }
                Some((sibling, saved, original, original_handle))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.to_string()),
        };
        let publish = stage
            .check()
            .and_then(|()| check_entry(&partial, &prepared))
            .and_then(|()| rename(MoveRename::Publish, &partial, &dest))
            .and_then(|()| check_entry(&dest, &prepared));
        let Some((sibling, saved, original, _original_handle)) = old else {
            return publish.map_err(|e| e.to_string());
        };
        if let Err(publish_error) = publish {
            let restore = sibling
                .check()
                .and_then(|()| check_entry(&saved, &original))
                .and_then(|()| rename(MoveRename::Restore, &saved, &dest))
                .and_then(|()| check_entry(&dest, &original));
            return match restore {
                Ok(()) => {
                    let leftover = if sibling.remove_empty().is_ok() {
                        ""
                    } else {
                        sibling.previous_name()
                    };
                    Err(format!("{RESTORED_MARK}{leftover}\u{1f}{publish_error}"))
                }
                Err(e) => Err(format!(
                    "{RESTORE_FAILED_MARK}{}\u{1f}{publish_error}; restore: {e}",
                    sibling.previous_name()
                )),
            };
        }
        let trashed = trash_target(&dest, home);
        let cleanup = sibling
            .check()
            .and_then(|()| check_entry(&saved, &original))
            .and_then(|()| check_entry(&dest, &prepared))
            .and_then(|()| rename(MoveRename::ToTrash, &saved, &trashed));
        if let Err(e) = cleanup {
            if check_entry(&dest, &prepared).is_err() {
                return Err(format!(
                    "{DEST_CHANGED_MARK}{}\u{1f}{e}",
                    sibling.previous_name()
                ));
            }
            return Err(format!(
                "{PREVIOUS_KEPT_MARK}{}\u{1f}{e}",
                sibling.previous_name()
            ));
        }
        let remove = sibling.remove_empty();
        if let Err(e) = check_entry(&dest, &prepared) {
            return Err(format!("{POST_TRASH_CHANGED_MARK}{e}"));
        }
        remove.map_err(|e| {
            format!(
                "{PREVIOUS_CLEANUP_MARK}{}\u{1f}{e}",
                sibling.previous_name()
            )
        })
    })();
    r.map(|()| dest)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MoveFolder {
    System,
    Home,
}

impl MoveFolder {
    fn label(self) -> &'static str {
        match self {
            Self::System => "the system Applications folder",
            Self::Home => "your home folder's Applications",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct MoveTarget {
    pub(crate) dir: PathBuf,
    pub(crate) folder: MoveFolder,
}

pub(crate) fn move_target(home: &Path) -> MoveTarget {
    move_target_in(Path::new("/Applications"), home)
}

fn move_target_in(sys: &Path, home: &Path) -> MoveTarget {
    let existing = sys.join(APP_NAME);
    let replaceable = std::fs::symlink_metadata(&existing).is_err() || writable(&existing);
    if writable(sys) && replaceable {
        MoveTarget {
            dir: sys.to_path_buf(),
            folder: MoveFolder::System,
        }
    } else {
        MoveTarget {
            dir: home.join("Applications"),
            folder: MoveFolder::Home,
        }
    }
}

pub const QUIT_WAIT_SECS: u32 = 60;

const OPEN_AFTER_QUIT: &str = r#"n=0; while /bin/kill -0 "$1" 2>/dev/null; do n=$((n+1)); if [ "$n" -gt $(($5*5)) ]; then exit 1; fi; /bin/sleep 0.2; done; "$4" "$2"; if [ -n "$3" ]; then /usr/bin/hdiutil detach -quiet "$3" || true; fi"#;

fn open_after_quit_with(pid: u32, app: &Path, eject: Option<&Path>, opener: &Path, secs: u32) -> std::io::Result<std::process::Child> {
    home::command(Path::new("/bin/sh"))
        .arg("-c")
        .arg(OPEN_AFTER_QUIT)
        .arg("sh")
        .arg(pid.to_string())
        .arg(app)
        .arg(eject.map(Path::as_os_str).unwrap_or_default())
        .arg(opener)
        .arg(secs.to_string())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
}

pub fn open_after_quit(pid: u32, app: &Path, eject: Option<&Path>) -> std::io::Result<()> {
    open_after_quit_with(pid, app, eject, Path::new("/usr/bin/open"), QUIT_WAIT_SECS).map(|_| ())
}

fn is_baoboo(app: &Path) -> bool {
    std::fs::read_to_string(app.join("Contents/Info.plist"))
        .is_ok_and(|t| t.contains(&format!("<string>{}</string>", home::BUNDLE_ID)))
}

pub fn other_copy(bundle: &Path, home: &Path, place: &Place) -> Option<PathBuf> {
    other_copy_in(bundle, home, place, Path::new("/Applications"))
}

pub fn other_copy_in(bundle: &Path, home: &Path, place: &Place, sys: &Path) -> Option<PathBuf> {
    let other = match place {
        Place::Applications => home.join("Applications").join(APP_NAME),
        Place::UserApplications => sys.join(APP_NAME),
        _ => return None,
    };
    let same = match (std::fs::canonicalize(&other), std::fs::canonicalize(bundle)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    };
    (!same
        && std::fs::symlink_metadata(&other).is_ok_and(|m| m.is_dir())
        && is_baoboo(&other)
        && !others_use(&other))
        .then_some(other)
}

#[cfg(unix)]
pub fn others_use(app: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let me = home::user_id();
    let owner = std::fs::symlink_metadata(app).map(|m| m.uid());
    let app = std::fs::canonicalize(app).unwrap_or_else(|_| app.to_path_buf());
    owner.is_ok_and(|u| u != me && u != 0) || others_in(&processes_with_uid(), &app, me)
}

#[cfg(not(unix))]
pub fn others_use(_: &Path) -> bool {
    false
}

pub fn others_in(procs: &[(u32, u32, PathBuf)], app: &Path, me: u32) -> bool {
    let contents = app.join("Contents");
    procs.iter().any(|(_, uid, exe)| *uid != me && exe.starts_with(&contents))
}

#[cfg(unix)]
fn processes_with_uid() -> Vec<(u32, u32, PathBuf)> {
    run("/bin/ps", &[OsStr::new("-ax"), OsStr::new("-o"), OsStr::new("pid=,uid=")])
        .map(|t| {
            t.lines()
                .filter_map(|l| {
                    let mut it = l.split_whitespace();
                    let pid = it.next()?.parse::<u32>().ok()?;
                    let uid = it.next()?.parse::<u32>().ok()?;
                    exe_of(pid).map(|exe| (pid, uid, exe))
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn pids_in(procs: &[(u32, PathBuf)], app: &Path, own: u32) -> Vec<u32> {
    let contents = app.join("Contents");
    procs
        .iter()
        .filter(|(pid, exe)| *pid != own && exe.starts_with(&contents))
        .map(|(pid, _)| *pid)
        .collect()
}

#[cfg(target_os = "macos")]
pub fn exe_of(pid: u32) -> Option<PathBuf> {
    extern "C" {
        fn proc_pidpath(pid: i32, buffer: *mut std::ffi::c_void, buffersize: u32) -> i32;
    }
    let mut buf = vec![0u8; 4096];
    let n = unsafe { proc_pidpath(i32::try_from(pid).ok()?, buf.as_mut_ptr().cast(), buf.len() as u32) };
    if n <= 0 {
        return None;
    }
    buf.truncate(n as usize);
    use std::os::unix::ffi::OsStringExt;
    Some(PathBuf::from(std::ffi::OsString::from_vec(buf)))
}

#[cfg(not(target_os = "macos"))]
pub fn exe_of(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/exe")).ok()
}

fn processes() -> Vec<(u32, PathBuf)> {
    run("/bin/ps", &[OsStr::new("-ax"), OsStr::new("-o"), OsStr::new("pid=")])
        .map(|t| {
            t.lines()
                .filter_map(|l| l.trim().parse::<u32>().ok())
                .filter_map(|pid| exe_of(pid).map(|exe| (pid, exe)))
                .collect()
        })
        .unwrap_or_default()
}

fn processes_in(app: &Path) -> Vec<u32> {
    let app = std::fs::canonicalize(app).unwrap_or_else(|_| app.to_path_buf());
    pids_in(&processes(), &app, std::process::id())
}

pub fn runs_from(app: &Path) -> bool {
    !processes_in(app).is_empty()
}

pub fn stop_processes_in(app: &Path, wait: std::time::Duration) -> usize {
    let signal = |sig: &str, pids: &[u32]| {
        for p in pids {
            let _ = home::command(Path::new("/bin/kill"))
                .arg(sig)
                .arg(p.to_string())
                .stderr(std::process::Stdio::null())
                .status();
        }
    };
    let first = processes_in(app);
    if first.is_empty() {
        return 0;
    }
    signal("-TERM", &first);
    let until = std::time::Instant::now() + wait;
    loop {
        let left: Vec<u32> = processes_in(app)
            .into_iter()
            .filter(|p| first.contains(p))
            .collect();
        if left.is_empty() {
            break;
        }
        if std::time::Instant::now() >= until {
            signal("-KILL", &left);
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    first.len()
}

pub fn text_points_into(text: &str, app: &Path) -> bool {
    let needle = format!("{}/Contents/", app.display());
    text.match_indices(&needle).any(|(i, _)| {
        text[..i].chars().next_back().map_or(true, |c| {
            matches!(c, '"' | '\'' | '>' | '=') || c.is_whitespace()
        })
    })
}

pub fn file_points_into(file: &Path, app: &Path) -> bool {
    std::fs::read_to_string(file).is_ok_and(|t| text_points_into(&t, app))
}

pub struct Keep<'a> {
    pub other: &'a Path,
    pub this: &'a Path,
    pub service_plist: PathBuf,
    pub login_plist: PathBuf,
    pub tool_files: Vec<PathBuf>,
    pub launchers: Vec<PathBuf>,
    pub record_dir: PathBuf,
}

const LAUNCHER_MARK: &str = "# Baoboo launcher, written by install-macos.sh";

fn sh_quoted(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

fn replace_file(file: &Path, text: &str) -> Result<(), String> {
    let tmp = file.with_extension(format!("new.{}", std::process::id()));
    let done = (|| -> std::io::Result<()> {
        std::fs::write(&tmp, text)?;
        std::fs::set_permissions(&tmp, std::fs::metadata(file)?.permissions())?;
        std::fs::rename(&tmp, file)
    })();
    if let Err(e) = done {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("{}: {e}", file.display()));
    }
    Ok(())
}

fn sh_unquoted(v: &str) -> String {
    match v.strip_prefix('\'').and_then(|r| r.strip_suffix('\'')) {
        Some(inner) => inner.replace("'\\''", "'"),
        None => v.to_string(),
    }
}

pub fn same_app(named: &str, app: &Path) -> bool {
    let n = Path::new(named);
    n == app
        || matches!((std::fs::canonicalize(n), std::fs::canonicalize(app)), (Ok(a), Ok(b)) if a == b)
}

const LAUNCHER_NODE_LINE: &str = r#"NODE="$APP/Contents/MacOS/baoboo-node"; MAIN="$APP/Contents/Resources/sidecar/main.mjs""#;
const LAUNCHER_CHECK_LINE: &str = r#"[ -x "$NODE" ] && [ -f "$MAIN" ] || { echo "Baoboo is missing or incomplete at $APP. If it's still there, move it to the Trash. Sign in at heybaoboo.com and run the Mac install command shown there." >&2; exit 127; }"#;
const LAUNCHER_CHECK_SIGNED_LINE: &str = r#"[ -L "$APP" ] || { [ -x "$NODE" ] && [ -f "$MAIN" ]; } || { echo "Baoboo is missing or incomplete at $APP. If it's still there, move it to the Trash. Sign in at heybaoboo.com and run the Mac install command shown there." >&2; exit 127; }"#;
const LAUNCHER_VERIFY_LINE: &str = r#"[ ! -L "$APP" ] && /usr/bin/codesign --verify --deep --strict -R "$REQUIREMENT" "$APP" >/dev/null 2>&1 ||"#;
const LAUNCHER_REFUSED_BEFORE_COPY_LINE: &str = r#"  { printf '%s\n' "Baoboo couldn't verify this app's Developer ID. It was not opened." >&2; exit 127; }"#;
const LAUNCHER_REFUSED_LINE: &str = r#"  { printf '%s\n' "Baoboo couldn't verify this app's Developer ID. It was not opened. Sign in at heybaoboo.com and use the Mac install command shown on the Baoboo Add page." >&2; exit 127; }"#;
const LAUNCHER_EXEC_LINE: &str = r#"exec /usr/bin/env $(env | sed -n 's/^\(NODE_[A-Za-z0-9_]*\)=.*/-u \1/p') -u BAOBOO_BIN BAOBOO_ENTRY="$MAIN" BAOBOO_LAUNCHER="$LAUNCHER" "$NODE" "$MAIN" "$@""#;

pub(crate) fn installer_launcher_requirement(team: &str) -> Option<String> {
    if team.len() != 10 || !team.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()) {
        return None;
    }
    Some(format!(
        r#"=identifier "{}" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "{team}""#,
        home::BUNDLE_ID
    ))
}

fn launcher_requirement(line: &str, authenticated: Option<&str>) -> bool {
    let Some(word) = line.strip_prefix("REQUIREMENT=") else { return false };
    authenticated.is_some_and(|requirement| word == sh_quoted(requirement))
}

fn launcher_app_line<'a>(file: &Path, t: &'a str, requirement: Option<&str>) -> Option<&'a str> {
    let mut lines = t.strip_suffix('\n')?.split('\n');
    if lines.next()? != "#!/bin/sh" || lines.next()? != LAUNCHER_MARK {
        return None;
    }
    let app = lines.next()?.strip_prefix("APP=")?;
    let app_path = sh_unquoted(app);
    let launcher = lines.next()?.strip_prefix("LAUNCHER=")?;
    if !file.is_absolute()
        || !Path::new(&app_path).is_absolute()
        || app != sh_quoted(&app_path)
        || launcher != sh_quoted(file.to_str()?)
    {
        return None;
    }

    let next = lines.next()?;
    if next == LAUNCHER_NODE_LINE {
        if lines.next()? != LAUNCHER_CHECK_LINE {
            return None;
        }
    } else {
        if !launcher_requirement(next, requirement) || lines.next()? != LAUNCHER_NODE_LINE {
            return None;
        }
        let fixed = [lines.next()?, lines.next()?, lines.next()?];
        if fixed != [LAUNCHER_CHECK_SIGNED_LINE, LAUNCHER_VERIFY_LINE, LAUNCHER_REFUSED_LINE]
            && fixed != [LAUNCHER_VERIFY_LINE, LAUNCHER_REFUSED_BEFORE_COPY_LINE, LAUNCHER_CHECK_LINE]
        {
            return None;
        }
    }
    if lines.next()? != LAUNCHER_EXEC_LINE || lines.next().is_some() {
        return None;
    }
    Some(app)
}

fn launcher_ambiguous(file: &Path, t: &str, requirement: Option<&str>) -> bool {
    let mut l = t.lines();
    l.next() == Some("#!/bin/sh")
        && l.next() == Some(LAUNCHER_MARK)
        && launcher_app_line(file, t, requirement).is_none()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LauncherRecovery {
    Home(home::LauncherLocation),
    CheckTimedOut,
    AskForHelp,
}

#[cfg(unix)]
fn owned_launcher_recovery(file: &Path) -> Option<LauncherRecovery> {
    use std::os::unix::fs::MetadataExt;
    if !file.is_absolute()
        || !std::fs::symlink_metadata(file).is_ok_and(|m| m.is_file() && m.uid() == home::user_id())
        || !std::fs::canonicalize(file).is_ok_and(|canonical| canonical == file)
    {
        return None;
    }
    home::LauncherLocation::from_suffix(file).map(LauncherRecovery::Home)
}

#[cfg(not(unix))]
fn owned_launcher_recovery(_: &Path) -> Option<LauncherRecovery> {
    None
}

pub fn keep_launcher_refused(recovery: LauncherRecovery) -> String {
    let path = match recovery {
        LauncherRecovery::Home(location) => location.display(),
        LauncherRecovery::CheckTimedOut => return "That check took too long. Nothing was removed. Quit Baoboo, open it again, then choose Keep this one.".into(),
        LauncherRecovery::AskForHelp => return "Baoboo couldn't verify which copy the Terminal command can safely start. Nothing was removed. Ask whoever manages this Mac for help before changing it.".into(),
    };
    format!(
        "Baoboo couldn't verify which copy the Terminal command at {path} can safely start. Nothing was removed. Move that file to the Trash, then quit Baoboo, open it again, and choose Keep this one. The Mac install command makes a new one."
    )
}

fn launcher_uses_requirement(file: &Path) -> bool {
    std::fs::symlink_metadata(file).is_ok_and(|m| m.file_type().is_file())
        && std::fs::read_to_string(file).is_ok_and(|t| {
            let mut lines = t.lines();
            lines.next() == Some("#!/bin/sh")
                && lines.next() == Some(LAUNCHER_MARK)
                && lines.nth(2).is_some_and(|line| line.starts_with("REQUIREMENT="))
        })
}

pub fn launcher_is_ambiguous(file: &Path, requirement: Option<&str>) -> bool {
    std::fs::symlink_metadata(file).is_ok_and(|m| m.file_type().is_file())
        && std::fs::read_to_string(file).is_ok_and(|t| launcher_ambiguous(file, &t, requirement))
}

pub fn launcher_inventory(file: &Path, other: &Path, requirement: Option<&str>) -> Option<String> {
    if !std::fs::symlink_metadata(file).is_ok_and(|m| m.file_type().is_file()) {
        return None;
    }
    let t = std::fs::read_to_string(file).ok()?;
    launcher_app_line(file, &t, requirement)
        .is_some_and(|v| same_app(&sh_unquoted(v), other))
        .then_some(t)
}

#[cfg(test)]
fn launcher_names(file: &Path, other: &Path, requirement: Option<&str>) -> bool {
    launcher_inventory(file, other, requirement).is_some()
}

pub fn repoint_launcher(
    file: &Path,
    seen: &str,
    other: &Path,
    this: &Path,
    requirement: Option<&str>,
) -> Result<(), String> {
    if !std::fs::symlink_metadata(file).is_ok_and(|m| m.file_type().is_file()) {
        return Err(format!("{} changed while Baoboo was moving. Nothing was removed. Try again.", file.display()));
    }
    let text = std::fs::read_to_string(file).map_err(|e| format!("{}: {e}", file.display()))?;
    if text != seen
        || !launcher_app_line(file, &text, requirement).is_some_and(|v| same_app(&sh_unquoted(v), other))
    {
        return Err(format!("{} changed while Baoboo was moving. Nothing was removed. Try again.", file.display()));
    }
    let new = format!("APP={}", sh_quoted(&this.to_string_lossy()));
    let out: Vec<&str> = text.split('\n').enumerate().map(|(i, l)| if i == 2 { new.as_str() } else { l }).collect();
    replace_file(file, &out.join("\n"))
}

pub fn records_naming(dir: &Path, other: &Path) -> Vec<PathBuf> {
    if std::fs::symlink_metadata(dir).is_ok_and(|m| m.file_type().is_symlink()) {
        return Vec::new();
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut v: Vec<PathBuf> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.extension().is_some_and(|x| x == "installed")
                && std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_file())
                && std::fs::read_to_string(p)
                    .is_ok_and(|t| t.lines().any(|l| l.strip_prefix("app=").is_some_and(|v| same_app(v, other))))
        })
        .collect();
    v.sort();
    v
}

pub fn repoint_record(file: &Path, other: &Path, this: &Path) -> Result<(), String> {
    let text = std::fs::read_to_string(file).map_err(|e| format!("{}: {e}", file.display()))?;
    let new = format!("app={}", this.to_string_lossy());
    let id = crate::update::folder_id(this).map(|i| format!("id={i}"));
    let moved: String = text
        .split('\n')
        .map(|l| match (l.strip_prefix("app=").is_some_and(|v| same_app(v, other)), l.starts_with("id="), &id) {
            (true, _, _) => new.as_str(),
            (_, true, Some(id)) => id.as_str(),
            _ => l,
        })
        .collect::<Vec<_>>()
        .join("\n");
    let Some(name) = this.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_suffix(".app")) else {
        return replace_file(file, &moved);
    };
    let target = file.with_file_name(format!("{name}.installed"));
    if target == file {
        return replace_file(file, &moved);
    }
    if std::fs::symlink_metadata(&target).is_ok_and(|m| !m.file_type().is_file()) {
        return Err(format!("{} is not a plain file", target.display()));
    }
    if std::fs::symlink_metadata(&target).is_err() {
        std::fs::write(&target, &moved).map_err(|e| format!("{}: {e}", target.display()))?;
    }
    std::fs::remove_file(file).map_err(|e| format!("{}: {e}", file.display()))
}

fn tool_still_old(file: &Path) -> String {
    let tool = if file.file_name().is_some_and(|n| n == "config.toml") { "Codex" } else { "Claude Code" };
    format!("{tool} still uses the other copy. Check that {} can be changed, then quit Baoboo and open it again.", file.display())
}

pub trait KeepActions {
    fn authenticated_launcher_requirement(&mut self, selected: &Path) -> Result<String, home::ProbeFailure>;
    fn runs_from(&mut self, app: &Path) -> bool;
    fn others_use(&mut self, app: &Path) -> bool;
    fn stop_background(&mut self) -> Result<(), StopError>;
    fn stop_processes(&mut self, app: &Path);
    fn bin(&mut self, app: &Path) -> Result<PathBuf, BinError>;
    fn bin_as_admin(&mut self, app: &Path) -> Result<PathBuf, String>;
    fn service_install(&mut self) -> Result<(), String>;
    fn login_item_again(&mut self) -> Result<(), String>;
    fn connect_tools(&mut self) -> Result<(), ToolsFailed>;
}

#[derive(Debug, PartialEq, Eq)]
pub enum StopError {
    StillWorking,
    NotReached,
    Failed(String),
}

#[derive(Debug, PartialEq, Eq, Clone)]
pub struct ToolsFailed {
    pub say: String,
    pub install: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum KeepOutcome {
    Done,
    StillWorking,
    NotReached,
    NotPointed(String),
    LauncherRefused(LauncherRecovery),
    ToolsNotPointed(String),
    ToolsNeedInstall(String),
    NotBinned(String),
    OthersCopy,
}

pub fn keep_this_one(k: &Keep, a: &mut impl KeepActions) -> KeepOutcome {
    let service_was_other = file_points_into(&k.service_plist, k.other);
    let login_was_other = file_points_into(&k.login_plist, k.other);
    let tools_were_other = k.tool_files.iter().any(|f| file_points_into(f, k.other));
    let checks_signing = k.launchers.iter().any(|file| launcher_uses_requirement(file));
    let authenticated = if checks_signing {
        a.authenticated_launcher_requirement(k.this)
    } else {
        Err(home::ProbeFailure::Unverified)
    };
    if authenticated == Err(home::ProbeFailure::ChildDeadline) {
        return KeepOutcome::LauncherRefused(LauncherRecovery::CheckTimedOut);
    }
    let requirement = authenticated.as_deref().ok();
    if let Some(f) = k.launchers.iter().find(|f| launcher_is_ambiguous(f, requirement)) {
        let recovery = if !checks_signing || requirement.is_some() {
            owned_launcher_recovery(f).unwrap_or(LauncherRecovery::AskForHelp)
        } else {
            LauncherRecovery::AskForHelp
        };
        return KeepOutcome::LauncherRefused(recovery);
    }
    let launchers: Vec<(&PathBuf, String)> = k.launchers.iter()
        .filter_map(|f| launcher_inventory(f, k.other, requirement).map(|t| (f, t)))
        .collect();
    let records = records_naming(&k.record_dir, k.other);
    if a.runs_from(k.other) {
        match a.stop_background() {
            Ok(()) => {}
            Err(StopError::StillWorking) => return KeepOutcome::StillWorking,
            Err(StopError::NotReached) => return KeepOutcome::NotReached,
            Err(StopError::Failed(e)) => log::warn!("the other copy's background program did not stop by itself: {e}"),
        }
    }
    a.stop_processes(k.other);
    let mut problems = Vec::new();
    let mut tool_problem: Option<ToolsFailed> = None;
    if service_was_other {
        if let Err(e) = a.service_install() {
            problems.push(e);
        }
    }
    if login_was_other {
        if let Err(e) = a.login_item_again() {
            problems.push(e);
        }
    }
    if tools_were_other {
        if let Err(e) = a.connect_tools() {
            tool_problem = Some(e);
        }
    }
    for (f, seen) in launchers {
        if let Err(e) = repoint_launcher(f, &seen, k.other, k.this, requirement) {
            problems.push(e);
        }
    }
    for f in records {
        if let Err(e) = repoint_record(&f, k.other, k.this) {
            problems.push(e);
        }
    }
    if !problems.is_empty() {
        return KeepOutcome::NotPointed(problems.join("; "));
    }
    if let Some(e) = tool_problem {
        return if e.install { KeepOutcome::ToolsNeedInstall(e.say) } else { KeepOutcome::ToolsNotPointed(e.say) };
    }
    if let Some(f) = k.tool_files.iter().find(|f| file_points_into(f, k.other)) {
        return KeepOutcome::ToolsNotPointed(tool_still_old(f));
    }
    if a.others_use(k.other) {
        return KeepOutcome::OthersCopy;
    }
    match a.bin(k.other) {
        Ok(_) => KeepOutcome::Done,
        Err(BinError::NotYours) => match a.bin_as_admin(k.other) {
            Ok(_) => KeepOutcome::Done,
            Err(e) => KeepOutcome::NotBinned(e),
        },
        Err(BinError::Other(e)) => KeepOutcome::NotBinned(e),
    }
}

pub const MOVE_TITLE: &str = "Move Baoboo to Applications";
pub const MOVE_MESSAGE: &str = "Baoboo needs to be in your Applications folder. Choose Move to Applications. Baoboo will copy itself there and try to reopen. If it stays closed, open Baoboo from Applications. Choose Quit for now to close Baoboo and leave it where it is.";
pub const MOVE_BUTTON: &str = "Move to Applications";
pub const MOVE_QUIT: &str = "Quit for now";

pub fn plain_reason(e: &str) -> &'static str {
    let tail = |t: &str| {
        let l = e.trim_end().to_lowercase();
        let l = l.rsplit_once(" (os error").map_or(l.as_str(), |(h, _)| h).to_string();
        l.ends_with(t)
    };
    if tail("no space left on device") || tail("disk full") {
        "there is not enough free space"
    } else if e.starts_with(CANCEL_MARK) {
        "the move was cancelled"
    } else if e.starts_with(REPLACE_MARK) {
        "the copy already in Applications could not be replaced"
    } else if e.starts_with(WRITE_MARK) && (tail("permission denied") || tail("operation not permitted")) {
        "Baoboo was not allowed to change that folder"
    } else {
        "the copy did not finish"
    }
}

pub(crate) fn move_failed(why: &str, folder: MoveFolder) -> String {
    let place = folder.label();
    let recovery = |mark| {
        let name = marked_path(why, mark);
        if name.is_empty() {
            format!(
                "Check {place} in Finder for a hidden Baoboo recovery folder (press Command-Shift-period to show hidden folders)."
            )
        } else {
            format!(
                "Look for {name} in {place} in Finder (press Command-Shift-period to show hidden folders)."
            )
        }
    };
    if why.starts_with(UNEXPECTED_MARK) {
        return format!(
            "Baoboo didn't replace the item in {place} because it isn't a recognized Baoboo app. That item was left in place. Ask whoever manages this Mac for help."
        );
    }
    if why.starts_with(DEST_CHANGED_MARK) {
        return format!(
            "Baoboo stopped the copy because the app in {place} changed. {} Don't replace any copy already in that folder.",
            recovery(DEST_CHANGED_MARK)
        );
    }
    if why.starts_with(RESTORED_MARK) {
        let note = if marked_path(why, RESTORED_MARK).is_empty() {
            String::new()
        } else {
            format!(" {}", recovery(RESTORED_MARK))
        };
        return format!(
            "Baoboo couldn't finish the copy. The previous copy is back in {place}, and you can open it there.{note}"
        );
    }
    if why.starts_with(RESTORE_FAILED_MARK) {
        return format!(
            "Baoboo couldn't finish the copy or put the previous copy back. {} Don't replace any copy already in that folder. Ask whoever manages this Mac for help if you need it.",
            recovery(RESTORE_FAILED_MARK)
        );
    }
    if why.starts_with(PREVIOUS_KEPT_MARK) {
        return format!(
            "The new Baoboo is in {place}; you can open it there. Baoboo couldn't move the previous copy to the Trash. {}",
            recovery(PREVIOUS_KEPT_MARK)
        );
    }
    if why.starts_with(POST_TRASH_CHANGED_MARK) {
        return format!(
            "Baoboo didn't reopen because the app in {place} changed again. The previous copy had already been moved to the Trash. Don't replace any app in that folder; ask whoever manages this Mac for help."
        );
    }
    if why.starts_with(PREVIOUS_CLEANUP_MARK) {
        return format!(
            "The new Baoboo is in {place}; you can open it there. Baoboo moved the previous copy to the Trash but couldn't remove its temporary folder. {}",
            recovery(PREVIOUS_CLEANUP_MARK)
        );
    }
    match plain_reason(why) {
        "there is not enough free space" => format!(
            "There isn't enough room to copy Baoboo to {place}. Free some space, then open Baoboo again and choose Move to Applications."
        ),
        "the copy already in Applications could not be replaced" => format!(
            "Baoboo couldn't set the previous copy in {place} aside. Move that copy out of that folder in Finder. If you can't move it, ask whoever manages this Mac for help. Once it's moved, reopen the copy you started from and choose Move to Applications."
        ),
        "Baoboo was not allowed to change that folder" => format!(
            "Baoboo couldn't write to {place}. Ask whoever manages this Mac to help move Baoboo there."
        ),
        _ => format!(
            "Baoboo couldn't finish copying to {place}. Open it again to try Move to Applications, or move it there in Finder."
        ),
    }
}

pub(crate) fn copied_not_reopened(folder: MoveFolder) -> String {
    format!("Baoboo was copied to {}. Open it there.", folder.label())
}
pub const TWICE_TITLE: &str = "Baoboo is installed twice";
pub fn twice_message(this: &Path, other: &Path) -> String {
    format!(
        "Baoboo is installed twice: in {} and in {}. Choose Keep this one to switch to the copy in {}. Baoboo will try to close the other copy and move it to the Trash. If a step fails, Baoboo tells you what is left.",
        folder(this),
        folder(other),
        folder(this)
    )
}
fn folder(p: &Path) -> String {
    p.parent().map(|d| d.display().to_string()).unwrap_or_default()
}
pub const TWICE_BUTTON: &str = "Keep this one";
pub fn keep_working() -> String {
    "Switching to this copy of Baoboo. This can take a few minutes. Baoboo tells you when it is done.".to_string()
}
pub const KEEP_WAIT_SECS: u64 = 300;
pub fn keep_done(other: &Path) -> String {
    format!("The copy in {} is in the Trash.", folder(other))
}
pub fn keep_still_working(other: &Path) -> String {
    format!("The copy in {} is still running. Both copies are still installed and nothing was removed. Wait a few minutes. Then quit Baoboo and open it again.", folder(other))
}
pub fn keep_not_reached(other: &Path) -> String {
    format!("Both copies were kept. Quit this copy, then open the one in {}. Choose Quit Baoboo and take my AIs offline (they may restart at login). Once it stops, open the copy you want to keep and choose Keep this one. If it still won't stop, email info@heybaoboo.com.", folder(other))
}
pub fn keep_tools_not_pointed(other: &Path, what: &str) -> String {
    format!("Baoboo couldn't finish switching to this copy. {what} The copy in {} is still there.", folder(other))
}
pub fn keep_not_pointed(other: &Path, _why: &str) -> String {
    format!("Baoboo couldn't finish switching to this copy. The copy in {} is still there. Quit Baoboo and open it again to try again.", folder(other))
}
pub fn keep_others_copy(other: &Path) -> String {
    format!("Baoboo left the other copy in {} because another account on this Mac owns it or is using it. Ask that person if you want it removed.", folder(other))
}

pub fn keep_not_binned(other: &Path, why: &str) -> String {
    if plain_reason(why) == "the move was cancelled" {
        return format!("You closed the administrator prompt, so {} is still there. To try again, quit Baoboo and reopen the copy you want to keep. You can also move the other copy to the Trash in Finder.", other.display());
    }
    format!("Baoboo couldn't move {} to the Trash. Try moving it in Finder. If Finder asks for permission, ask whoever manages this Mac for help.", other.display())
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_settings_file_that_cannot_be_changed_ends_with_the_retry_step() {
        let s = super::tool_still_old(std::path::Path::new("/x/settings.json"));
        assert_eq!(s, "Claude Code still uses the other copy. Check that /x/settings.json can be changed, then quit Baoboo and open it again.");
    }

    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn sh(program: &str, args: &[&OsStr]) {
        run(program, args).unwrap();
    }

    fn wait_within(c: &mut std::process::Child, secs: u64) -> std::process::ExitStatus {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(secs);
        loop {
            match c.try_wait().unwrap() {
                Some(st) => return st,
                None if std::time::Instant::now() < until => std::thread::sleep(std::time::Duration::from_millis(50)),
                None => panic!("the child did not end within {secs} s"),
            }
        }
    }

    struct Kid(std::process::Child);
    impl Drop for Kid {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[test]
    fn path_classes() {
        let home = Path::new("/Users/u");
        let mounts = vec![PathBuf::from("/Volumes/Baoboo")];
        let c = |p: &str| classify(Path::new(p), home, &mounts);
        assert_eq!(c("/Applications/Baoboo.app"), Place::Applications);
        assert_eq!(
            c("/Users/u/Applications/Baoboo.app"),
            Place::UserApplications
        );
        assert_eq!(
            c("/private/var/folders/x1/abc/T/AppTranslocation/0A1B-2C3D/d/Baoboo.app"),
            Place::Translocated
        );
        assert_eq!(
            c("/Volumes/Baoboo/Baoboo.app"),
            Place::DiskImage(PathBuf::from("/Volumes/Baoboo"))
        );
        assert_eq!(
            c("/Volumes/External/Software/Baoboo.app"),
            Place::Elsewhere
        );
        assert_eq!(c("/Users/u/Downloads/Baoboo.app"), Place::Elsewhere);
        assert_eq!(c("/Applications/Utilities/Baoboo.app"), Place::Elsewhere);
        assert_eq!(
            c("/Users/u/Applications/Baoboo.app"),
            Place::UserApplications
        );
        assert_eq!(
            classify(Path::new("/Applications/Baoboo.app"), Path::new(""), &[]),
            Place::Applications
        );
        assert!(
            Place::Translocated.needs_move() && Place::DiskImage("/Volumes/B".into()).needs_move()
        );
        for p in [
            Place::Applications,
            Place::UserApplications,
            Place::Elsewhere,
        ] {
            assert!(!p.needs_move(), "{p:?}");
        }
    }

    #[test]
    fn disk_image_mounts_come_from_hdiutil_info() {
        let info = "framework       : 671\ndriver          : 671\n================================================\nimage-path      : /Users/u/Downloads/Baoboo.dmg\n/dev/disk5\tGUID_partition_scheme\t\n/dev/disk5s1\tApple_HFS\t/Volumes/Baoboo\n/dev/disk6s1\t41504653-0000-11AA-AA11-00306543ECAC\t/Volumes/Baoboo 1\n";
        assert_eq!(
            image_mounts(info),
            vec![
                PathBuf::from("/Volumes/Baoboo"),
                PathBuf::from("/Volumes/Baoboo 1")
            ]
        );
        assert!(image_mounts("").is_empty());
    }

    fn quarantined_app(at: &Path) {
        std::fs::create_dir_all(at.join("Contents/MacOS")).unwrap();
        std::fs::write(
            at.join("Contents/Info.plist"),
            format!(
                "<plist><dict><key>CFBundleIdentifier</key><string>{}</string></dict></plist>",
                home::BUNDLE_ID
            ),
        )
        .unwrap();
        std::fs::write(at.join("Contents/MacOS/baoboo-desktop"), b"#!/bin/sh\n").unwrap();
        sh(
            "/usr/bin/xattr",
            &[
                OsStr::new("-r"),
                OsStr::new("-w"),
                OsStr::new(QUARANTINE),
                OsStr::new("0081;6740a3b0;Safari;"),
                at.as_os_str(),
            ],
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_copy_has_no_quarantine_and_replaces_an_old_one() {
        let dir = home::guard::temp_dir("dista-move");
        std::fs::create_dir_all(&dir).unwrap();
        let dir = dir.canonicalize().unwrap();
        let src = dir.join("dmg/Baoboo.app");
        quarantined_app(&src);
        assert!(
            has_quarantine(&src).unwrap(),
            "the test app starts quarantined"
        );
        let home = dir.join("home");
        let apps = dir.join("Applications");
        plain_app(&apps.join(APP_NAME));
        std::fs::write(apps.join("Baoboo.app/Contents/old"), b"old").unwrap();
        std::fs::create_dir_all(home.join(".Trash")).unwrap();
        let dest = copy_app_into(&src, &apps, &home).unwrap();
        assert_eq!(dest, apps.join(APP_NAME));
        assert!(!has_quarantine(&dest).unwrap(), "no quarantine on the copy");
        assert!(has_quarantine(&src).unwrap(), "the source is not changed");
        assert!(dest.join("Contents/MacOS/baoboo-desktop").is_file());
        assert!(
            !dest.join("Contents/old").exists(),
            "the old copy was replaced"
        );
        let trash: Vec<_> = std::fs::read_dir(home.join(".Trash"))
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(trash.len(), 1);
        assert!(
            trash[0].path().join("Contents/old").is_file(),
            "the old copy is in the Trash"
        );
        let left: Vec<_> = std::fs::read_dir(&apps)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(left, vec![APP_NAME.to_string()]);
        assert!(copy_app_into(&dir.join("missing.app"), &apps, &home).is_err());
        assert_eq!(std::fs::read_dir(&apps).unwrap().count(), 1);
        assert!(writable(&apps));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    fn publication_rollback_fixture() -> (tempfile::TempDir, PathBuf, PathBuf, PathBuf) {
        let root = home::guard::owned_temp_dir("dista-rollback-");
        let fixture = root.path().canonicalize().unwrap();
        let src = fixture.join("image/Baoboo.app");
        let apps = fixture.join("Applications");
        let home = fixture.join("home");
        quarantined_app(&src);
        (root, src, apps, home)
    }

    #[cfg(target_os = "macos")]
    fn publication_rollback_retained(apps: &Path) -> PathBuf {
        let left = std::fs::read_dir(apps)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|entry| {
                entry
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with(PREVIOUS_PREFIX)
            })
            .collect::<Vec<_>>();
        assert_eq!(left.len(), 1);
        let retained = left[0].join(APP_NAME);
        assert_eq!(
            std::fs::read(retained.join("Contents/old")).unwrap(),
            b"previous"
        );
        retained
    }

    #[cfg(target_os = "macos")]
    fn publication_rollback_make_old(apps: &Path) -> std::fs::Metadata {
        let old = apps.join(APP_NAME);
        plain_app(&old);
        std::fs::write(old.join("Contents/old"), b"previous").unwrap();
        std::fs::symlink_metadata(old).unwrap()
    }

    #[cfg(target_os = "macos")]
    fn publication_rollback_assert_only_dest(apps: &Path) {
        let left = std::fs::read_dir(apps)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect::<Vec<_>>();
        assert_eq!(left, [std::ffi::OsString::from(APP_NAME)]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn publication_rollback_restores_exact_old_bundle_after_final_failure() {
        let (_root, src, apps, home) = publication_rollback_fixture();
        let original = publication_rollback_make_old(&apps);
        let dest = apps.join(APP_NAME);
        let mut calls = 0;
        let error = copy_app_into_with_rename(&src, &apps, &home, |phase, from, to| {
            if phase == MoveRename::SavePrevious {
                assert!(!home.join(".Trash").exists());
                return rename_exclusive(from, to);
            }
            assert_ne!(phase, MoveRename::ToTrash);
            calls += 1;
            assert_eq!(to, dest);
            if phase == MoveRename::Publish {
                assert!(from.join("Contents/MacOS/baoboo-desktop").is_file());
                assert_eq!(
                    std::fs::symlink_metadata(to).unwrap_err().kind(),
                    std::io::ErrorKind::NotFound
                );
                assert!(is_same_entry(
                    &original,
                    &std::fs::symlink_metadata(publication_rollback_retained(&apps)).unwrap()
                ));
                return Err(std::io::Error::other("injected final publication failure"));
            }
            rename_exclusive(from, to)
        })
        .unwrap_err();
        assert_eq!(calls, 2);
        assert!(error.starts_with(RESTORED_MARK));
        assert!(error.contains("injected final publication failure"));
        assert!(move_failed(&error, MoveFolder::System).contains("previous copy is back"));
        assert_eq!(std::fs::read(dest.join("Contents/old")).unwrap(), b"previous");
        assert!(is_same_entry(&original, &std::fs::symlink_metadata(&dest).unwrap()));
        assert!(!home.join(".Trash").exists());
        assert!(has_quarantine(&src).unwrap(), "the source is unchanged");
        publication_rollback_assert_only_dest(&apps);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn publication_rollback_never_overwrites_a_new_empty_directory_or_dangling_link() {
        use std::os::unix::fs::symlink;
        for empty_dir in [true, false] {
            let (root, src, apps, home) = publication_rollback_fixture();
            let original = publication_rollback_make_old(&apps);
            let dest = apps.join(APP_NAME);
            let link_target = root.path().join("missing-target");
            let mut incoming = None;
            let error = copy_app_into_with_rename(&src, &apps, &home, |phase, from, to| {
                if phase == MoveRename::SavePrevious {
                    assert!(!home.join(".Trash").exists());
                    return rename_exclusive(from, to);
                }
                assert_ne!(phase, MoveRename::ToTrash);
                if phase == MoveRename::Publish {
                    assert!(from.join("Contents/MacOS/baoboo-desktop").is_file());
                    if empty_dir {
                        std::fs::create_dir(to).unwrap();
                    } else {
                        symlink(&link_target, to).unwrap();
                    }
                    incoming = Some(std::fs::symlink_metadata(to).unwrap());
                }
                let result = rename_exclusive(from, to);
                assert_eq!(result.as_ref().unwrap_err().kind(), std::io::ErrorKind::AlreadyExists);
                result
            })
            .unwrap_err();
            assert!(error.starts_with(RESTORE_FAILED_MARK));
            let dest_metadata = std::fs::symlink_metadata(&dest).unwrap();
            assert!(is_same_entry(&incoming.unwrap(), &dest_metadata));
            if empty_dir {
                assert_eq!(std::fs::read_dir(&dest).unwrap().count(), 0);
            } else {
                assert_eq!(std::fs::read_link(&dest).unwrap(), link_target);
                assert!(!link_target.exists());
            }
            let retained = publication_rollback_retained(&apps);
            assert!(is_same_entry(&original, &std::fs::symlink_metadata(&retained).unwrap()));
            let guidance = move_failed(&error, MoveFolder::System);
            assert!(
                guidance.contains(
                    retained
                        .parent()
                        .unwrap()
                        .file_name()
                        .unwrap()
                        .to_str()
                        .unwrap()
                )
            );
            assert!(!guidance.contains(root.path().to_str().unwrap()));
            assert!(!guidance.contains("os error"));
            assert!(!home.join(".Trash").exists());
            assert_eq!(
                std::fs::read_dir(&apps).unwrap().count(),
                2,
                "only the incoming and saved copy"
            );
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn publication_rollback_keeps_old_beside_apps_when_restore_itself_fails() {
        let (_root, src, apps, home) = publication_rollback_fixture();
        let original = publication_rollback_make_old(&apps);
        let mut calls = 0;
        let error = copy_app_into_with_rename(&src, &apps, &home, |phase, from, to| {
            if phase == MoveRename::SavePrevious {
                assert!(!home.join(".Trash").exists());
                return rename_exclusive(from, to);
            }
            assert_ne!(phase, MoveRename::ToTrash);
            calls += 1;
            assert_eq!(std::fs::symlink_metadata(to).unwrap_err().kind(), std::io::ErrorKind::NotFound);
            let diagnostic = if phase == MoveRename::Publish { "synthetic publish error" } else { "synthetic restore error" };
            Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, diagnostic))
        })
        .unwrap_err();
        assert_eq!(calls, 2);
        assert!(error.starts_with(RESTORE_FAILED_MARK));
        assert!(error.contains("synthetic publish error"));
        assert!(error.contains("synthetic restore error"));
        let kept = publication_rollback_retained(&apps);
        assert!(is_same_entry(
            &original,
            &std::fs::symlink_metadata(&kept).unwrap()
        ));
        assert_eq!(
            std::fs::read_dir(&apps).unwrap().count(),
            1,
            "only the recovery folder"
        );
        assert!(!apps.join(APP_NAME).exists());
        assert!(!home.join(".Trash").exists());
        let guidance = move_failed(&error, MoveFolder::Home);
        assert!(
            guidance.contains(
                kept.parent()
                    .unwrap()
                    .file_name()
                    .unwrap()
                    .to_str()
                    .unwrap()
            )
        );
        assert!(!guidance.contains("synthetic"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn publication_rollback_no_old_copy_keeps_normal_success_and_failure() {
        let (_root, src, apps, home) = publication_rollback_fixture();
        let mut calls = 0;
        let error = copy_app_into_with_rename(&src, &apps, &home, |phase, _, _| {
            assert_eq!(phase, MoveRename::Publish);
            calls += 1;
            Err(std::io::Error::other("injected final publication failure"))
        })
        .unwrap_err();
        assert_eq!(calls, 1, "no prior copy means no rollback");
        assert_eq!(error, "injected final publication failure");
        assert_eq!(std::fs::read_dir(&apps).unwrap().count(), 0);
        assert!(!home.join(".Trash").exists());
        assert_eq!(copy_app_into(&src, &apps, &home).unwrap(), apps.join(APP_NAME));
        assert!(!home.join(".Trash").exists());
        publication_rollback_assert_only_dest(&apps);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn publication_rollback_never_publishes_after_the_previous_entry_is_substituted() {
        let (root, src, apps, home) = publication_rollback_fixture();
        let original = publication_rollback_make_old(&apps);
        let original_outside = root.path().join("original-outside");
        let dest = apps.join(APP_NAME);
        let mut competing_identity = None;
        let mut restores = 0;
        let error = copy_app_into_with_rename(&src, &apps, &home, |phase, from, to| {
            match phase {
                MoveRename::SavePrevious => {
                    assert_eq!(from, dest);
                    rename_exclusive(from, &original_outside).unwrap();
                    std::fs::create_dir(from).unwrap();
                    std::fs::write(from.join("bystander"), b"untouched").unwrap();
                    competing_identity = Some(std::fs::symlink_metadata(from).unwrap());
                }
                MoveRename::Publish => panic!("do not publish after moving an unexpected entry"),
                MoveRename::ToTrash => panic!("do not trash an unexpected entry"),
                MoveRename::Restore => restores += 1,
            }
            rename_exclusive(from, to)
        })
        .unwrap_err();
        assert_eq!(restores, 1);
        assert!(error.starts_with(DEST_CHANGED_MARK));
        assert!(
            move_failed(&error, MoveFolder::System)
                .contains("because the app in the system Applications folder changed")
        );
        assert_eq!(std::fs::read(dest.join("bystander")).unwrap(), b"untouched");
        assert!(is_same_entry(&competing_identity.unwrap(), &std::fs::symlink_metadata(&dest).unwrap()));
        assert!(is_same_entry(&original, &std::fs::symlink_metadata(&original_outside).unwrap()));
        assert!(original_outside.join("Contents/old").is_file());
        assert!(!home.join(".Trash").exists());
        publication_rollback_assert_only_dest(&apps);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn publication_rollback_does_not_clean_up_a_substituted_staging_directory() {
        use std::os::unix::fs::PermissionsExt;
        let (root, src, apps, home) = publication_rollback_fixture();
        let displaced = root.path().join("displaced-staging");
        let mut competing_path = None;
        let error = copy_app_into_with_rename(&src, &apps, &home, |phase, from, _| {
            assert_eq!(phase, MoveRename::Publish);
            let stage = from.parent().unwrap();
            assert_eq!(stage.parent().unwrap(), apps);
            assert_eq!(std::fs::metadata(stage).unwrap().permissions().mode() & 0o777, 0o700);
            rename_exclusive(stage, &displaced).unwrap();
            std::fs::create_dir(stage).unwrap();
            std::fs::write(stage.join("bystander"), b"untouched").unwrap();
            competing_path = Some(stage.to_path_buf());
            Err(std::io::Error::other("injected staging substitution"))
        })
        .unwrap_err();
        let bystander = competing_path.unwrap();
        assert_eq!(std::fs::read(bystander.join("bystander")).unwrap(), b"untouched");
        assert!(displaced.join("Baoboo.app/Contents/MacOS/baoboo-desktop").is_file());
        assert!(!apps.join(APP_NAME).exists());
        assert!(!home.join(".Trash").exists());
        assert_eq!(error, "injected staging substitution");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn publication_rollback_only_attempts_trash_after_publishing_the_new_app() {
        use std::os::unix::fs::PermissionsExt;
        let (_root, src, apps, home) = publication_rollback_fixture();
        let original = publication_rollback_make_old(&apps);
        let dest = apps.join(APP_NAME);
        let mut incoming = None;
        let mut phases = Vec::new();
        let error = copy_app_into_with_rename(&src, &apps, &home, |phase, from, to| {
            phases.push(phase);
            match phase {
                MoveRename::SavePrevious => {
                    let folder = to.parent().unwrap();
                    assert_eq!(folder.parent().unwrap(), apps);
                    assert_eq!(
                        std::fs::metadata(folder).unwrap().permissions().mode() & 0o777,
                        0o700
                    );
                    assert!(!home.join(".Trash").exists());
                }
                MoveRename::Publish => {
                    incoming = Some(std::fs::symlink_metadata(from).unwrap());
                    assert!(!home.join(".Trash").exists());
                }
                MoveRename::ToTrash => {
                    assert!(is_same_entry(
                        incoming.as_ref().unwrap(),
                        &std::fs::symlink_metadata(&dest).unwrap()
                    ));
                    assert!(is_same_entry(
                        &original,
                        &std::fs::symlink_metadata(from).unwrap()
                    ));
                    assert_eq!(to.parent().unwrap(), home.join(".Trash"));
                    assert!(!home.join(".Trash").exists());
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::PermissionDenied,
                        "fixture Trash unavailable",
                    ));
                }
                MoveRename::Restore => panic!("no rollback after verified publication"),
            }
            rename_exclusive(from, to)
        })
        .unwrap_err();
        assert_eq!(
            phases,
            [
                MoveRename::SavePrevious,
                MoveRename::Publish,
                MoveRename::ToTrash
            ]
        );
        assert!(error.starts_with(PREVIOUS_KEPT_MARK));
        let saved = publication_rollback_retained(&apps);
        assert!(is_same_entry(
            &original,
            &std::fs::symlink_metadata(&saved).unwrap()
        ));
        assert!(is_same_entry(
            &incoming.unwrap(),
            &std::fs::symlink_metadata(&dest).unwrap()
        ));
        let guidance = move_failed(&error, MoveFolder::Home);
        assert!(
            guidance.contains(
                saved
                    .parent()
                    .unwrap()
                    .file_name()
                    .unwrap()
                    .to_str()
                    .unwrap()
            )
        );
        assert!(guidance.contains("The new Baoboo is in your home folder's Applications"));
        assert!(!guidance.contains("fixture Trash unavailable"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn publication_rollback_keeps_old_sibling_if_published_identity_changed() {
        let (root, src, apps, home) = publication_rollback_fixture();
        let original = publication_rollback_make_old(&apps);
        let dest = apps.join(APP_NAME);
        let displaced = root.path().join("new copy set aside");
        let mut phases = Vec::new();
        let error = copy_app_into_with_rename(&src, &apps, &home, |phase, from, to| {
            phases.push(phase);
            if phase == MoveRename::ToTrash {
                panic!("unverified final app cannot retire the old one")
            }
            if phase == MoveRename::Publish {
                rename_exclusive(from, to)?;
                rename_exclusive(to, &displaced)?;
                std::fs::create_dir(to)?;
                std::fs::write(to.join("untouched"), b"unrelated")?;
                return Ok(());
            }
            rename_exclusive(from, to)
        })
        .unwrap_err();
        assert_eq!(
            phases,
            [
                MoveRename::SavePrevious,
                MoveRename::Publish,
                MoveRename::Restore
            ]
        );
        assert!(error.starts_with(RESTORE_FAILED_MARK));
        assert_eq!(std::fs::read(dest.join("untouched")).unwrap(), b"unrelated");
        assert!(displaced.join("Contents/MacOS/baoboo-desktop").is_file());
        let saved = publication_rollback_retained(&apps);
        assert!(is_same_entry(
            &original,
            &std::fs::symlink_metadata(saved).unwrap()
        ));
        assert!(!home.join(".Trash").exists());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn publication_rollback_leaves_unrecognized_destination_in_place() {
        let (_root, src, apps, home) = publication_rollback_fixture();
        let dest = apps.join(APP_NAME);
        std::fs::create_dir_all(&dest).unwrap();
        std::fs::write(dest.join("not an app"), b"original").unwrap();
        let original = std::fs::symlink_metadata(&dest).unwrap();
        let error = copy_app_into_with_rename(&src, &apps, &home, |_, _, _| {
            panic!("an unrecognized destination must not be moved")
        })
        .unwrap_err();
        assert!(error.starts_with(UNEXPECTED_MARK));
        assert!(is_same_entry(
            &original,
            &std::fs::symlink_metadata(&dest).unwrap()
        ));
        assert_eq!(std::fs::read(dest.join("not an app")).unwrap(), b"original");
        plain_app(&dest);
        std::fs::write(
            dest.join("Contents/Info.plist"),
            format!(
                "<plist><dict><key>CFBundleIdentifier</key><string>test.unrelated</string><key>CFBundleName</key><string>{}</string></dict></plist>",
                home::BUNDLE_ID
            ),
        )
        .unwrap();
        let wrong_id = copy_app_into_with_rename(&src, &apps, &home, |_, _, _| {
            panic!("a different bundle identifier is not ours")
        })
        .unwrap_err();
        assert!(wrong_id.starts_with(UNEXPECTED_MARK));
        publication_rollback_assert_only_dest(&apps);
        assert!(!home.join(".Trash").exists());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn publication_rollback_never_removes_unexpected_recovery_contents_after_cleanup() {
        let (_root, src, apps, home) = publication_rollback_fixture();
        let old = publication_rollback_make_old(&apps);
        std::fs::create_dir_all(home.join(".Trash")).unwrap();
        let mut leftover = None;
        let error = copy_app_into_with_rename(&src, &apps, &home, |phase, from, to| {
            if phase == MoveRename::ToTrash {
                let name = from.parent().unwrap().join("unrelated");
                std::fs::write(&name, b"kept")?;
                leftover = Some(name);
            }
            rename_exclusive(from, to)
        })
        .unwrap_err();
        assert!(error.starts_with(PREVIOUS_CLEANUP_MARK));
        assert_eq!(std::fs::read(leftover.unwrap()).unwrap(), b"kept");
        assert!(apps.join(APP_NAME).is_dir());
        let retired = std::fs::read_dir(home.join(".Trash"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert!(is_same_entry(
            &old,
            &std::fs::symlink_metadata(retired).unwrap()
        ));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn publication_rollback_does_not_report_an_unverified_app_after_retirement() {
        let (root, src, apps, home) = publication_rollback_fixture();
        let original = publication_rollback_make_old(&apps);
        std::fs::create_dir_all(home.join(".Trash")).unwrap();
        let dest = apps.join(APP_NAME);
        let error = copy_app_into_with_rename(&src, &apps, &home, |phase, from, to| {
            rename_exclusive(from, to)?;
            if phase == MoveRename::ToTrash {
                rename_exclusive(&dest, &root.path().join("new app displaced"))?;
                std::fs::create_dir(&dest)?;
                std::fs::write(dest.join("untouched"), b"unrelated")?;
            }
            Ok(())
        })
        .unwrap_err();
        assert!(error.starts_with(POST_TRASH_CHANGED_MARK));
        assert_eq!(std::fs::read(dest.join("untouched")).unwrap(), b"unrelated");
        let retired = std::fs::read_dir(home.join(".Trash"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        assert!(is_same_entry(&original, &std::fs::symlink_metadata(retired).unwrap()));
        publication_rollback_assert_only_dest(&apps);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn publication_rollback_keeps_old_sibling_when_trash_directory_is_a_symlink() {
        use std::os::unix::fs::symlink;
        let (root, src, apps, home) = publication_rollback_fixture();
        let original = publication_rollback_make_old(&apps);
        let redirected = root.path().join("unrelated fixture directory");
        std::fs::create_dir(&redirected).unwrap();
        std::fs::create_dir(&home).unwrap();
        symlink(&redirected, home.join(".Trash")).unwrap();

        let error = copy_app_into(&src, &apps, &home).unwrap_err();
        assert!(error.starts_with(PREVIOUS_KEPT_MARK));
        assert!(apps.join(APP_NAME).join("Contents/MacOS/baoboo-desktop").is_file());
        let saved = publication_rollback_retained(&apps);
        assert!(is_same_entry(&original, &std::fs::symlink_metadata(saved).unwrap()));
        assert_eq!(std::fs::read_dir(&redirected).unwrap().count(), 0);
    }

    fn plain_app(at: &Path) {
        std::fs::create_dir_all(at.join("Contents/MacOS")).unwrap();
        std::fs::write(
            at.join("Contents/Info.plist"),
            format!("<plist><dict><key>CFBundleIdentifier</key><string>{}</string></dict></plist>", home::BUNDLE_ID),
        )
        .unwrap();
    }

    #[test]
    fn the_other_copy_is_found_only_in_the_other_applications_folder() {
        let dir = home::guard::temp_dir("dista-twice");
        let home = dir.join("home");
        let sys = dir.join("Applications");
        let mine = home.join("Applications").join(APP_NAME);
        plain_app(&mine);
        assert_eq!(other_copy_in(&mine, &home, &Place::UserApplications, &sys), None);
        plain_app(&sys.join(APP_NAME));
        assert_eq!(other_copy_in(&mine, &home, &Place::UserApplications, &sys), Some(sys.join(APP_NAME)));
        let theirs = sys.join(APP_NAME);
        assert_eq!(other_copy_in(&theirs, &home, &Place::Applications, &sys), Some(mine.clone()));
        let link = home.join("Applications").join("Alias");
        std::os::unix::fs::symlink(&mine, &link).unwrap();
        assert_eq!(other_copy_in(&link, &home, &Place::Applications, &sys), None);
        std::fs::write(mine.join("Contents/Info.plist"), "<string>com.other.app</string>").unwrap();
        assert_eq!(other_copy_in(&theirs, &home, &Place::Applications, &sys), None, "not a Baoboo");
        assert_eq!(other_copy_in(&theirs, &home, &Place::Elsewhere, &sys), None);
        assert_eq!(other_copy_in(&theirs, &home, &Place::Translocated, &sys), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_copy_goes_to_applications_when_it_can_else_to_the_users() {
        use std::os::unix::fs::PermissionsExt;
        let dir = home::guard::temp_dir("dista-target");
        let home = dir.join("home");
        let sys = dir.join("Applications");
        std::fs::create_dir_all(&sys).unwrap();
        let system = MoveTarget {
            dir: sys.clone(),
            folder: MoveFolder::System,
        };
        let fallback = MoveTarget {
            dir: home.join("Applications"),
            folder: MoveFolder::Home,
        };
        assert_eq!(move_target_in(&sys, &home), system);
        plain_app(&sys.join(APP_NAME));
        assert_eq!(move_target_in(&sys, &home), system, "a copy there that can be replaced");
        let ro = |p: &Path, m: u32| std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
        ro(&sys.join(APP_NAME), 0o555);
        assert_eq!(move_target_in(&sys, &home), fallback, "a copy there that is not this user's");
        ro(&sys.join(APP_NAME), 0o755);
        ro(&sys, 0o555);
        assert_eq!(move_target_in(&sys, &home), fallback, "a folder this user cannot write");
        assert_eq!(std::fs::read_dir(&sys).unwrap().count(), 1, "the probe leaves nothing");
        ro(&sys, 0o755);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_new_copy_opens_after_the_quit_and_the_wait_has_an_end() {
        let dir = home::guard::temp_dir("dista-quit");
        std::fs::create_dir_all(&dir).unwrap();
        let opened = dir.join("opened");
        let mut gone = home::command(Path::new("/bin/sh")).arg("-c").arg("exit 0").spawn().unwrap();
        let pid = gone.id();
        gone.wait().unwrap();
        let within = |c: std::process::Child, secs: u64| wait_within(&mut Kid(c).0, secs);
        let st = within(open_after_quit_with(pid, &opened, None, Path::new("/usr/bin/touch"), 5).unwrap(), 10);
        assert!(st.success() && opened.exists());
        std::fs::remove_file(&opened).unwrap();
        let t = std::time::Instant::now();
        let st = within(open_after_quit_with(std::process::id(), &opened, None, Path::new("/usr/bin/touch"), 1).unwrap(), 10);
        assert!(!st.success() && !opened.exists());
        assert!(t.elapsed() < std::time::Duration::from_secs(5), "{:?}", t.elapsed());
        assert!(QUIT_WAIT_SECS > 0 && QUIT_WAIT_SECS <= 120);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_copy_another_user_runs_is_theirs() {
        let app = Path::new("/Applications/Baoboo.app");
        let exe = |p: &str| PathBuf::from(p);
        let procs = vec![
            (10, 501, exe("/Applications/Baoboo.app/Contents/MacOS/baoboo-desktop")),
            (11, 502, exe("/Users/u/Applications/Baoboo.app/Contents/MacOS/baoboo-desktop")),
        ];
        assert!(others_in(&procs, app, 502));
        assert!(!others_in(&procs, app, 501));
        assert!(!others_in(&procs[1..], app, 502));
        assert!(!others_in(&[(12, 501, exe("/Applications/Baoboo.app.old/Contents/MacOS/x"))], app, 502));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn others_use_reads_the_real_processes_and_owner() {
        let dir = home::guard::temp_dir("scratch-others");
        std::fs::create_dir_all(dir.join("Baoboo.app/Contents/MacOS")).unwrap();
        assert!(!others_use(&dir.join("Baoboo.app")));
        std::fs::remove_dir_all(&dir).unwrap();
        let me = home::user_id();
        let theirs = processes_with_uid().into_iter().find_map(|(_, uid, exe)| {
            let s = exe.to_string_lossy().into_owned();
            let i = s.find(".app/Contents/")?;
            (uid != me).then(|| PathBuf::from(&s[..i + 4]))
        });
        let theirs = theirs.expect("a Mac always runs some app bundle as another user (XProtect, Software Update)");
        assert!(others_use(&theirs), "{}", theirs.display());
    }

    struct Fake {
        steps: Vec<&'static str>,
        running: bool,
        stop: Option<StopError>,
        bin: Option<BinError>,
        admin: Result<(), String>,
        fails: Option<&'static str>,
        others: bool,
        tool_files: Vec<PathBuf>,
        touch_launcher: Option<PathBuf>,
        signed_launcher_failure: Option<home::ProbeFailure>,
    }
    const MAC_INSTALLER_SOURCE: &str = include_str!("../../../../tools/install/install-macos.sh");
    const FIXTURE_TEAM: &str = "AB12CD34EF";

    fn fixture_launcher_requirement() -> &'static str {
        static REQUIREMENT: std::sync::OnceLock<String> = std::sync::OnceLock::new();
        REQUIREMENT.get_or_init(|| {
            let template = MAC_INSTALLER_SOURCE.lines().find_map(|line| {
                line.strip_prefix("  printf '")?
                    .strip_suffix("' \"$BUNDLE_ID\" \"$DEVELOPER_TEAM\"")?
                    .strip_suffix("\\n")
            }).expect("installer Developer ID template");
            assert_eq!(template.matches("%s").count(), 2);
            template.replacen("%s", home::BUNDLE_ID, 1).replacen("%s", FIXTURE_TEAM, 1)
        })
    }

    fn real_launcher(file: &Path, app: &Path) -> String {
        let (header_source, after_header) = MAC_INSTALLER_SOURCE
            .split_once("    cat <<'LAUNCHER_END'\n").expect("installer launcher heredoc");
        let (body, _) = after_header.split_once("\nLAUNCHER_END\n").expect("installer launcher end");
        let header = header_source.lines().rev().find_map(|line| {
            let format = line.strip_prefix("  { printf '")?;
            let (format, _) = format.split_once("' \"$MARK\"")?;
            format.starts_with("#!/bin/sh").then_some(format)
        }).expect("installer launcher header");
        let marker = MAC_INSTALLER_SOURCE.lines().find_map(|line| {
            line.strip_prefix("MARK=\"")?.strip_suffix('"')
        }).expect("installer launcher marker");
        let header = header.replace("\\n", "\n");
        let mut parts = header.split("%s");
        let mut result = String::new();
        for value in [
            marker.to_string(),
            sh_quoted(app.to_str().unwrap()),
            sh_quoted(file.to_str().unwrap()),
            sh_quoted(fixture_launcher_requirement()),
        ] {
            result.push_str(parts.next().expect("installer launcher header value"));
            result.push_str(&value);
        }
        result.push_str(parts.next().expect("installer launcher header tail"));
        assert!(parts.next().is_none(), "no extra installer launcher format slots");
        result.push_str(body);
        result.push('\n');
        result
    }
    impl Fake {
        fn new() -> Self {
            Fake { steps: Vec::new(), running: true, stop: None, bin: None, admin: Ok(()), fails: None, others: false, tool_files: Vec::new(), touch_launcher: None, signed_launcher_failure: None }
        }
        fn step(&mut self, s: &'static str) -> Result<(), String> {
            self.steps.push(s);
            if self.fails == Some(s) { Err(format!("{s} failed")) } else { Ok(()) }
        }
    }
    impl KeepActions for Fake {
        fn authenticated_launcher_requirement(&mut self, _: &Path) -> Result<String, home::ProbeFailure> {
            match self.signed_launcher_failure {
                Some(failure) => Err(failure),
                None => Ok(fixture_launcher_requirement().to_owned()),
            }
        }

        fn runs_from(&mut self, _: &Path) -> bool {
            self.steps.push("runs_from");
            self.running
        }
        fn others_use(&mut self, _: &Path) -> bool {
            self.steps.push("others_use");
            self.others
        }
        fn stop_background(&mut self) -> Result<(), StopError> {
            self.steps.push("stop_background");
            self.stop.take().map_or(Ok(()), Err)
        }
        fn stop_processes(&mut self, _: &Path) {
            self.steps.push("stop_processes");
            if let Some(f) = &self.touch_launcher {
                let mut t = std::fs::read_to_string(f).unwrap();
                t.push_str("# edited\n");
                std::fs::write(f, t).unwrap();
            }
        }
        fn bin(&mut self, app: &Path) -> Result<PathBuf, BinError> {
            self.steps.push("bin");
            self.bin.take().map_or(Ok(app.to_path_buf()), Err)
        }
        fn bin_as_admin(&mut self, app: &Path) -> Result<PathBuf, String> {
            self.steps.push("bin_as_admin");
            self.admin.clone().map(|()| app.to_path_buf())
        }
        fn service_install(&mut self) -> Result<(), String> {
            self.step("service_install")
        }
        fn login_item_again(&mut self) -> Result<(), String> {
            self.step("login_item_again")
        }
        fn connect_tools(&mut self) -> Result<(), ToolsFailed> {
            let r = if self.fails == Some("connect_tools_install") {
                self.steps.push("connect_tools");
                Err(ToolsFailed { say: "install needed".into(), install: true })
            } else {
                self.step("connect_tools").map_err(|say| ToolsFailed { say, install: false })
            };
            if r.is_ok() {
                for f in &self.tool_files {
                    std::fs::write(f, "{}").unwrap();
                }
            }
            r
        }
    }

    #[test]
    fn keep_this_one_goes_step_by_step_and_stops_before_removing_anything_unfinished() {
        let dir = home::guard::temp_dir("dista-keep");
        std::fs::create_dir_all(&dir).unwrap();
        let other = Path::new("/Users/u/Applications/Baoboo.app");
        let named = |f: &str| {
            let p = dir.join(f);
            std::fs::write(&p, format!("<string>{}/Contents/MacOS/baoboo-node</string>", other.display())).unwrap();
            p
        };
        let all = Keep {
            other,
            this: Path::new("/Applications/Baoboo.app"),
            service_plist: named("service.plist"),
            login_plist: named("login.plist"),
            tool_files: vec![dir.join("none.json"), named("claude.json")],
            launchers: vec![],
            record_dir: dir.join("no-records"),
        };
        let claude = dir.join("claude.json");
        let fresh = || {
            std::fs::write(&claude, format!("<string>{}/Contents/MacOS/baoboo-node</string>", other.display())).unwrap();
            Fake { tool_files: vec![claude.clone()], ..Fake::new() }
        };
        let mut f = fresh();
        assert_eq!(keep_this_one(&all, &mut f), KeepOutcome::Done);
        assert_eq!(
            f.steps,
            ["runs_from", "stop_background", "stop_processes", "service_install", "login_item_again", "connect_tools", "others_use", "bin"]
        );
        let mut f = Fake::new();
        std::fs::write(&claude, format!("<string>{}/Contents/MacOS/baoboo-node</string>", other.display())).unwrap();
        assert_eq!(
            keep_this_one(&all, &mut f),
            KeepOutcome::ToolsNotPointed(format!("Claude Code still uses the other copy. Check that {} can be changed, then quit Baoboo and open it again.", claude.display()))
        );
        assert!(!f.steps.contains(&"bin"));
        let mut f = Fake { others: true, bin: Some(BinError::NotYours), ..fresh() };
        assert_eq!(keep_this_one(&all, &mut f), KeepOutcome::OthersCopy);
        assert_eq!(f.steps.last(), Some(&"others_use"));
        assert!(!f.steps.contains(&"bin") && !f.steps.contains(&"bin_as_admin"));
        let mut f = Fake { stop: Some(StopError::StillWorking), ..fresh() };
        assert_eq!(keep_this_one(&all, &mut f), KeepOutcome::StillWorking);
        assert_eq!(f.steps, ["runs_from", "stop_background"]);
        let mut f = Fake { stop: Some(StopError::NotReached), ..fresh() };
        assert_eq!(keep_this_one(&all, &mut f), KeepOutcome::NotReached);
        assert_eq!(f.steps, ["runs_from", "stop_background"]);
        let mut f = Fake { stop: Some(StopError::Failed("x".into())), ..fresh() };
        assert_eq!(keep_this_one(&all, &mut f), KeepOutcome::Done);
        let mut f = Fake { fails: Some("connect_tools"), ..fresh() };
        assert_eq!(keep_this_one(&all, &mut f), KeepOutcome::ToolsNotPointed("connect_tools failed".into()));
        assert!(!f.steps.contains(&"bin"));
        let mut f = Fake { fails: Some("connect_tools_install"), ..fresh() };
        assert_eq!(keep_this_one(&all, &mut f), KeepOutcome::ToolsNeedInstall("install needed".into()));
        assert!(!f.steps.contains(&"bin"));
        for step in ["service_install", "login_item_again"] {
            let mut f = Fake { fails: Some(step), ..fresh() };
            assert_eq!(keep_this_one(&all, &mut f), KeepOutcome::NotPointed(format!("{step} failed")));
            assert_eq!(f.steps, ["runs_from", "stop_background", "stop_processes", "service_install", "login_item_again", "connect_tools"]);
        }
        let mut f = Fake { bin: Some(BinError::NotYours), ..fresh() };
        assert_eq!(keep_this_one(&all, &mut f), KeepOutcome::Done);
        assert_eq!(f.steps[7..], ["bin", "bin_as_admin"]);
        let mut f = Fake { bin: Some(BinError::NotYours), admin: Err("User canceled. (-128)".into()), ..fresh() };
        assert_eq!(keep_this_one(&all, &mut f), KeepOutcome::NotBinned("User canceled. (-128)".into()));
        assert_eq!(f.steps.last(), Some(&"bin_as_admin"));
        let mut f = Fake { bin: Some(BinError::Other("busy".into())), ..fresh() };
        assert_eq!(keep_this_one(&all, &mut f), KeepOutcome::NotBinned("busy".into()));
        assert_eq!(f.steps.last(), Some(&"bin"));
        let none = Keep {
            other,
            this: Path::new("/Applications/Baoboo.app"),
            service_plist: dir.join("a"),
            login_plist: dir.join("b"),
            tool_files: vec![],
            launchers: vec![],
            record_dir: dir.join("no-records"),
        };
        let mut f = Fake { running: false, ..fresh() };
        assert_eq!(keep_this_one(&none, &mut f), KeepOutcome::Done);
        assert_eq!(f.steps, ["runs_from", "stop_processes", "others_use", "bin"]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn launcher_must_have_the_exact_generated_layout() {
        let dir = home::guard::temp_dir("scratch-marker");
        std::fs::create_dir_all(&dir).unwrap();
        let other = Path::new("/Users/u/Applications/Baoboo.app");
        let this = Path::new("/Applications/Baoboo.app");
        let app = sh_quoted(&other.to_string_lossy());
        let ok = dir.join("ok");
        let good = real_launcher(&ok, other);
        let late = dir.join("late");
        std::fs::write(&late, format!("#!/bin/sh\necho hi\n{LAUNCHER_MARK}\nAPP={app}\n")).unwrap();
        assert!(!launcher_names(&late, other, Some(fixture_launcher_requirement())) && !launcher_is_ambiguous(&late, Some(fixture_launcher_requirement())));
        std::fs::write(&ok, &good).unwrap();
        assert!(launcher_names(&ok, other, Some(fixture_launcher_requirement())) && !launcher_is_ambiguous(&ok, Some(fixture_launcher_requirement())));
        for (n, text) in [
            ("later", format!("{good}APP='/Users/u/Evil.app'\n")),
            ("extra", format!("{good}echo hi\n")),
            ("moved", good.replacen("\nLAUNCHER=", "\nAPP='/Users/u/Evil.app'\nLAUNCHER=", 1)),
            ("short", good.lines().take(5).collect::<Vec<_>>().join("\n") + "\n"),
        ] {
            let f = ok.clone();
            std::fs::write(&f, &text).unwrap();
            assert!(!launcher_names(&f, other, Some(fixture_launcher_requirement())), "{n}");
            assert!(launcher_is_ambiguous(&f, Some(fixture_launcher_requirement())), "{n}");
            assert!(repoint_launcher(&f, &text, other, this, Some(fixture_launcher_requirement())).is_err(), "{n}");
            assert_eq!(std::fs::read_to_string(&f).unwrap(), text, "{n}");
        }
        std::fs::write(&ok, &good).unwrap();
        repoint_launcher(&ok, &good, other, this, Some(fixture_launcher_requirement())).unwrap();
        assert_eq!(std::fs::read_to_string(&ok).unwrap(), real_launcher(&ok, this));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn launcher_rejects_edited_fixed_lines_and_a_mismatched_launcher_path() {
        let dir = crate::home::guard::temp_dir("launcher-exact");
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("baoboo");
        let other = dir.join("fixture.app");
        let good = real_launcher(&file, &other);
        let lines: Vec<_> = good.lines().collect();
        let guard = lines.iter().position(|line| *line == LAUNCHER_VERIFY_LINE).unwrap();
        let exec = lines.len() - 1;
        let mut wrongly_owned = Vec::new();
        for (label, index, replacement) in [
            ("guard", guard, format!("{} # edited", lines[guard])),
            ("exec", exec, format!("{} # edited", lines[exec])),
            ("launcher", 3, format!("LAUNCHER={}", sh_quoted(dir.join("other").to_str().unwrap()))),
        ] {
            let mut candidate = lines.clone();
            candidate[index] = &replacement;
            std::fs::write(&file, candidate.join("\n") + "\n").unwrap();
            if launcher_names(&file, &other, Some(fixture_launcher_requirement())) || !launcher_is_ambiguous(&file, Some(fixture_launcher_requirement())) {
                wrongly_owned.push(label);
            }
        }
        std::fs::write(&file, good).unwrap();
        let positive = launcher_names(&file, &other, Some(fixture_launcher_requirement())) && !launcher_is_ambiguous(&file, Some(fixture_launcher_requirement()));
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(positive, "the installer's launcher must be recognized");
        assert!(wrongly_owned.is_empty(), "accepted edits: {wrongly_owned:?}");
    }

    #[test]
    fn authenticated_requirement_is_needed_for_both_exact_signed_launcher_versions() {
        let file = Path::new("/fixture/bin/baoboo");
        let old = Path::new("/fixture/Applications/Baoboo.app");
        let current = real_launcher(file, old);
        let current_tail = [
            LAUNCHER_CHECK_SIGNED_LINE, LAUNCHER_VERIFY_LINE, LAUNCHER_REFUSED_LINE,
        ].join("\n");
        let earlier_tail = [
            LAUNCHER_VERIFY_LINE, LAUNCHER_REFUSED_BEFORE_COPY_LINE, LAUNCHER_CHECK_LINE,
        ].join("\n");
        assert!(current.contains(&current_tail));
        let earlier = current.replace(&current_tail, &earlier_tail);
        let legacy = current.lines().take(4).chain([
            LAUNCHER_NODE_LINE, LAUNCHER_CHECK_LINE, LAUNCHER_EXEC_LINE,
        ]).collect::<Vec<_>>().join("\n") + "\n";
        let requirement = fixture_launcher_requirement();
        assert_eq!(
            installer_launcher_requirement(FIXTURE_TEAM).as_deref(), Some(requirement),
        );
        assert!(launcher_app_line(file, &legacy, None).is_some());
        let different_identity = installer_launcher_requirement("CD34EF56GH").unwrap();
        for text in [current, earlier] {
            assert!(launcher_app_line(file, &text, Some(requirement)).is_some());
            assert!(launcher_app_line(file, &text, None).is_none());
            assert!(launcher_app_line(file, &text, Some(&different_identity)).is_none());
        }
    }

    #[test]
    fn launcher_refusal_keeps_help_for_a_linked_or_unrecognized_path() {
        let dir = home::guard::owned_temp_dir("launcher-advice");
        let home = dir.path().canonicalize().unwrap();
        let bin = home.join("bin");
        std::fs::create_dir(&bin).unwrap();
        std::fs::write(bin.join("baoboo"), "fixture only").unwrap();
        let local = home.join(".local");
        std::fs::create_dir(&local).unwrap();
        std::os::unix::fs::symlink(&bin, local.join("bin")).unwrap();
        let other = local.join("bin/baoboo");
        for file in [bin.join("baoboo"), other] {
            assert_eq!(owned_launcher_recovery(&file), None);
            let message = keep_launcher_refused(LauncherRecovery::AskForHelp);
            assert!(message.contains("Ask whoever manages this Mac"));
            assert!(!message.contains("Move that file to the Trash"));
        }
    }

    #[test]
    fn ambiguous_or_changed_launcher_stops_before_the_old_copy_goes() {
        let dir = home::guard::temp_dir("scratch-launcher-stop");
        std::fs::create_dir_all(&dir).unwrap();
        let other = Path::new("/Users/u/Applications/Baoboo.app");
        let this = Path::new("/Applications/Baoboo.app");
        let dir = std::fs::canonicalize(&dir).unwrap();
        let mk = |launchers: Vec<PathBuf>| Keep {
            this,
            other,
            service_plist: dir.join("none.plist"),
            login_plist: dir.join("none2.plist"),
            tool_files: vec![],
            launchers,
            record_dir: dir.join("rec"),
        };
        let normal = home::LauncherLocation::HomeBin;
        let amb = normal.under(&dir);
        std::fs::create_dir_all(amb.parent().unwrap()).unwrap();
        let text = format!("{}APP='/Users/u/Evil.app'\n", real_launcher(&amb, other));
        std::fs::write(&amb, &text).unwrap();
        let mut f = Fake::new();
        match keep_this_one(&mk(vec![amb.clone()]), &mut f) {
            KeepOutcome::LauncherRefused(recovery @ LauncherRecovery::Home(location)) => {
                assert_eq!(location, normal);
                let message = keep_launcher_refused(recovery);
                assert!(message.contains(&normal.display()));
                assert!(message.ends_with("Nothing was removed. Move that file to the Trash, then quit Baoboo, open it again, and choose Keep this one. The Mac install command makes a new one."));
                assert!(!message.contains(dir.to_str().unwrap()));
            }
            o => panic!("{o:?}"),
        }
        assert!(f.steps.is_empty(), "{:?}", f.steps);
        assert_eq!(std::fs::read_to_string(&amb).unwrap(), text);
        let spare = home::LauncherLocation::SpareBin;
        let l = spare.under(&dir);
        std::fs::create_dir_all(l.parent().unwrap()).unwrap();
        let signed = real_launcher(&l, other);
        std::fs::write(&l, &signed).unwrap();
        assert_eq!(owned_launcher_recovery(&l), Some(LauncherRecovery::Home(spare)));
        assert!(keep_launcher_refused(LauncherRecovery::Home(spare)).contains(&spare.display()));
        let mut f = Fake::new();
        f.signed_launcher_failure = Some(home::ProbeFailure::Unverified);
        match keep_this_one(&mk(vec![l.clone()]), &mut f) {
            KeepOutcome::LauncherRefused(recovery @ LauncherRecovery::AskForHelp) => {
                let message = keep_launcher_refused(recovery);
                assert!(message.ends_with("Nothing was removed. Ask whoever manages this Mac for help before changing it."));
                assert!(!message.contains("Move that file to the Trash"));
            }
            o => panic!("{o:?}"),
        }
        assert!(f.steps.is_empty(), "{:?}", f.steps);
        assert_eq!(std::fs::read_to_string(&l).unwrap(), signed);
        let mut f = Fake::new();
        f.signed_launcher_failure = Some(home::ProbeFailure::ChildDeadline);
        assert_eq!(
            keep_this_one(&mk(vec![l.clone()]), &mut f),
            KeepOutcome::LauncherRefused(LauncherRecovery::CheckTimedOut),
        );
        assert_eq!(
            keep_launcher_refused(LauncherRecovery::CheckTimedOut),
            "That check took too long. Nothing was removed. Quit Baoboo, open it again, then choose Keep this one.",
        );
        assert!(f.steps.is_empty(), "{:?}", f.steps);
        assert_eq!(std::fs::read_to_string(&l).unwrap(), signed);
        let mut f = Fake::new();
        f.touch_launcher = Some(l.clone());
        match keep_this_one(&mk(vec![l.clone()]), &mut f) {
            KeepOutcome::NotPointed(m) => assert!(m.contains("changed while Baoboo was moving"), "{m}"),
            o => panic!("{o:?}"),
        }
        assert!(!f.steps.contains(&"bin"), "{:?}", f.steps);
        assert!(std::fs::read_to_string(&l).unwrap().ends_with("# edited\n"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn keep_this_one_points_the_launcher_and_the_install_record_here() {
        let dir = home::guard::temp_dir("scratch-keep");
        std::fs::create_dir_all(&dir).unwrap();
        let other = Path::new("/Users/u/Applications/Baoboo's.app");
        let this = Path::new("/Applications/Baoboo.app");
        let launcher = dir.join("baoboo");
        std::fs::write(&launcher, real_launcher(&launcher, other)).unwrap();
        std::fs::set_permissions(&launcher, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let stranger = dir.join("stranger");
        std::fs::write(&stranger, format!("#!/bin/sh\nAPP={}\n", sh_quoted(&other.to_string_lossy()))).unwrap();
        let rec_dir = dir.join("records");
        std::fs::create_dir_all(&rec_dir).unwrap();
        std::fs::write(rec_dir.join("Baoboo's.installed"), format!("app={}\nversion=1\ncli=yes\nbase=https://x\n", other.display())).unwrap();
        std::fs::write(rec_dir.join("Elsewhere.installed"), "app=/Somewhere/Else.app\nbase=https://y\n").unwrap();
        let k = Keep {
            other,
            this,
            service_plist: dir.join("a"),
            login_plist: dir.join("b"),
            tool_files: vec![],
            launchers: vec![launcher.clone(), stranger.clone(), dir.join("missing")],
            record_dir: rec_dir.clone(),
        };
        let mut f = Fake { running: false, ..Fake::new() };
        assert_eq!(keep_this_one(&k, &mut f), KeepOutcome::Done);
        assert_eq!(std::fs::read_to_string(&launcher).unwrap(), real_launcher(&launcher, this));
        assert_eq!(std::fs::metadata(&launcher).unwrap().permissions().mode() & 0o777, 0o755);
        assert!(std::fs::read_to_string(&stranger).unwrap().contains("Baoboo'\\''s.app"));
        let made = std::fs::read_to_string(rec_dir.join("Baoboo.installed")).unwrap();
        assert!(made.lines().any(|l| l == "app=/Applications/Baoboo.app") && made.contains("base=https://x"), "{made}");
        assert!(!rec_dir.join("Baoboo's.installed").exists());
        assert_eq!(std::fs::read_to_string(rec_dir.join("Elsewhere.installed")).unwrap(), "app=/Somewhere/Else.app\nbase=https://y\n");
        let real_other = dir.join("RealBaoboo.app");
        std::fs::create_dir_all(&real_other).unwrap();
        let via = dir.join("via-link.app");
        std::os::unix::fs::symlink(&real_other, &via).unwrap();
        let l2 = dir.join("baoboo2");
        std::fs::write(&l2, real_launcher(&l2, &via)).unwrap();
        assert!(launcher_names(&l2, &real_other, Some(fixture_launcher_requirement())));
        repoint_launcher(&l2, &real_launcher(&l2, &via), &real_other, this, Some(fixture_launcher_requirement())).unwrap();
        assert_eq!(std::fs::read_to_string(&l2).unwrap(), real_launcher(&l2, this));
        std::fs::write(rec_dir.join("Linked.installed"), format!("app={}\nbase=b\n", via.display())).unwrap();
        assert_eq!(records_naming(&rec_dir, &real_other), vec![rec_dir.join("Linked.installed")]);
        std::fs::remove_file(rec_dir.join("Linked.installed")).unwrap();
        let outside = dir.join("outside.txt");
        std::fs::remove_file(rec_dir.join("Baoboo.installed")).unwrap();
        std::os::unix::fs::symlink(&outside, rec_dir.join("Baoboo.installed")).unwrap();
        std::fs::write(rec_dir.join("Other.installed"), format!("app={}\nbase=b\n", other.display())).unwrap();
        assert!(repoint_record(&rec_dir.join("Other.installed"), other, this).is_err());
        assert!(!outside.exists());
        std::fs::remove_file(rec_dir.join("Baoboo.installed")).unwrap();
        std::fs::remove_file(rec_dir.join("Other.installed")).unwrap();
        assert!(!launcher_names(&launcher, other, Some(fixture_launcher_requirement())) && records_naming(&rec_dir, other).is_empty());
        let same = Path::new("/Users/u/Applications/Baoboo.app");
        std::fs::write(rec_dir.join("Baoboo.installed"), format!("app={}\nbase=https://x\n", same.display())).unwrap();
        repoint_record(&rec_dir.join("Baoboo.installed"), same, this).unwrap();
        assert_eq!(std::fs::read_to_string(rec_dir.join("Baoboo.installed")).unwrap(), "app=/Applications/Baoboo.app\nbase=https://x\n");
        let kept = dir.join("Kept.app");
        std::fs::create_dir_all(&kept).unwrap();
        std::fs::write(rec_dir.join("Kept.installed"), format!("app={}\nbase=https://x\nid=1:2\n", other.display())).unwrap();
        repoint_record(&rec_dir.join("Kept.installed"), other, &kept).unwrap();
        let id = crate::update::folder_id(&kept).unwrap();
        assert_eq!(
            std::fs::read_to_string(rec_dir.join("Kept.installed")).unwrap(),
            format!("app={}\nbase=https://x\nid={id}\n", kept.display())
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn processes_are_matched_by_the_app_they_run_from() {
        let p = |pid: u32, exe: &str| (pid, PathBuf::from(exe));
        let procs = vec![
            p(101, "/Users/u/Applications/Baoboo.app/Contents/MacOS/baoboo-desktop"),
            p(102, "/Users/u/Applications/Baoboo.app/Contents/MacOS/baoboo-node"),
            p(103, "/Applications/Baoboo.app/Contents/MacOS/baoboo-node"),
            p(104, "/Users/u/Applications/Baoboo.app.old/Contents/MacOS/x"),
            p(105, "/Users/u/Applications/Baoboo.app/Contents/MacOS/baoboo-desktop"),
            p(106, "/Users/u/Applications/Baoboo.app/Info.plist"),
        ];
        assert_eq!(pids_in(&procs, Path::new("/Users/u/Applications/Baoboo.app"), 105), vec![101, 102]);
        assert_eq!(pids_in(&procs, Path::new("/Applications/Baoboo.app"), 0), vec![103]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_process_is_known_by_its_executable_not_by_its_own_name() {
        use std::os::unix::process::CommandExt;
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let node = root.join("../dist/bin").join(format!(
            "baoboo-node-{}",
            if cfg!(target_arch = "aarch64") { "aarch64-apple-darwin" } else { "x86_64-apple-darwin" }
        ));
        let dir = home::guard::temp_dir("dista-argv0");
        let other = dir.join("Applications").join(APP_NAME);
        let inside = other.join("Contents/MacOS/baoboo-node");
        let outside = dir.join("elsewhere/baoboo-node");
        for f in [&inside, &outside] {
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::copy(&node, f).unwrap();
        }
        let idle = ["-e", "setInterval(() => {}, 1000)"];
        let mut liar = Kid(home::command(&outside).arg0(&inside).args(idle).spawn().unwrap());
        let mut real = Kid(home::command(&inside).arg0("innocent").args(idle).spawn().unwrap());
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while exe_of(real.0.id()).as_deref() != inside.canonicalize().ok().as_deref() && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let (inside_r, outside_r) = (inside.canonicalize().unwrap(), outside.canonicalize().unwrap());
        assert_eq!(exe_of(real.0.id()).as_deref(), Some(inside_r.as_path()));
        assert_eq!(exe_of(liar.0.id()).as_deref(), Some(outside_r.as_path()));
        assert_eq!(processes_in(&other), vec![real.0.id()]);
        assert_eq!(stop_processes_in(&other, std::time::Duration::from_secs(5)), 1);
        assert!(!wait_within(&mut real.0, 10).success());
        let still = liar.0.try_wait().unwrap();
        assert!(still.is_none(), "the one that only calls itself so keeps running: {still:?}");
        drop(liar);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_other_copy_is_stopped_and_binned() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let node = root
            .join("../dist/bin")
            .join(format!("baoboo-node-{}", if cfg!(target_arch = "aarch64") { "aarch64-apple-darwin" } else { "x86_64-apple-darwin" }));
        let dir = home::guard::temp_dir("dista-stop");
        let other = dir.join("Applications").join(APP_NAME);
        let exe = other.join("Contents/MacOS/baoboo-node");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::copy(&node, &exe).unwrap();
        let bystander_exe = dir.join("elsewhere/baoboo-node");
        std::fs::create_dir_all(bystander_exe.parent().unwrap()).unwrap();
        std::fs::copy(&node, &bystander_exe).unwrap();
        let idle = ["-e", "setInterval(() => {}, 1000)"];
        let mut a = Kid(home::command(&exe).args(idle).spawn().unwrap());
        let mut b = Kid(home::command(&bystander_exe).args(idle).spawn().unwrap());
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !runs_from(&other) && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        assert!(runs_from(&other));
        assert!(a.0.try_wait().unwrap().is_none() && b.0.try_wait().unwrap().is_none());
        assert_eq!(
            stop_processes_in(&other, std::time::Duration::from_secs(5)),
            1
        );
        let st = wait_within(&mut a.0, 10);
        assert!(!st.success(), "ended by a signal");
        assert!(!runs_from(&other));
        let bst = b.0.try_wait().unwrap();
        assert!(bst.is_none(), "a program from elsewhere keeps running: {bst:?}");
        drop(b);
        let home = dir.join("home");
        let to = bin(&other, &home).unwrap();
        assert!(!other.exists() && to.join("Contents/MacOS/baoboo-node").is_file());
        assert!(to.starts_with(home.join(".Trash")));
        assert_eq!(
            stop_processes_in(&other, std::time::Duration::from_secs(1)),
            0
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_settings_file_points_into_a_copy_only_by_its_contents_path() {
        let dir = home::guard::temp_dir("dista-points");
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("Baoboo.plist");
        std::fs::write(
            &f,
            "<string>/Users/u/Applications/Baoboo.app/Contents/MacOS/baoboo-desktop</string>",
        )
        .unwrap();
        assert!(file_points_into(
            &f,
            Path::new("/Users/u/Applications/Baoboo.app")
        ));
        assert!(!file_points_into(&f, Path::new("/Applications/Baoboo.app")));
        assert!(!file_points_into(
            &dir.join("none"),
            Path::new("/Applications/Baoboo.app")
        ));
        let sys = Path::new("/Applications/Baoboo.app");
        assert!(text_points_into(
            "\"command\": \"/Applications/Baoboo.app/Contents/MacOS/baoboo-node\"",
            sys
        ));
        assert!(text_points_into(
            "command = '/Applications/Baoboo.app/Contents/MacOS/baoboo-node'",
            sys
        ));
        assert!(text_points_into("/Applications/Baoboo.app/Contents/x", sys));
        assert!(!text_points_into(
            "\"/Users/u/Applications/Baoboo.app/Contents/MacOS/baoboo-node\"",
            sys
        ));
        assert!(!text_points_into(
            "/Applications/Baoboo.app.old/Contents/x",
            sys
        ));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn move_failure_wording_follows_the_chosen_applications_folder() {
        let causes = [
            format!("{UNEXPECTED_MARK}/Users/example/fixture-private/Applications/Baoboo.app\u{1f}"),
            format!("{DEST_CHANGED_MARK}.Baoboo.app.previous-fixture\u{1f}fixture-private"),
            format!("{RESTORED_MARK}\u{1f}fixture-private"),
            format!("{RESTORE_FAILED_MARK}\u{1f}fixture-private"),
            format!("{PREVIOUS_KEPT_MARK}\u{1f}fixture-private"),
            format!("{PREVIOUS_CLEANUP_MARK}\u{1f}fixture-private"),
            format!("{POST_TRASH_CHANGED_MARK}fixture-private"),
            format!("{WRITE_MARK}/Users/example/fixture-private/Applications\u{1f}Permission denied"),
            format!("{REPLACE_MARK}/Users/example/fixture-private/Applications/Baoboo.app\u{1f}Permission denied"),
            "fixture-private: No space left on device".to_string(),
            "fixture-private: unknown reason".to_string(),
        ];
        for cause in &causes {
            let home = move_failed(cause, MoveFolder::Home);
            let system = move_failed(cause, MoveFolder::System);
            assert!(home.contains("your home folder's Applications"));
            assert!(!home.contains("the system Applications folder"));
            assert!(system.contains("the system Applications folder"));
            assert!(!system.contains("your home folder's Applications"));
            assert!(!home.contains("fixture-private") && !system.contains("fixture-private"));
        }
        assert!(move_failed(&causes[1], MoveFolder::Home).contains(".Baoboo.app.previous-fixture"));
        assert_eq!(copied_not_reopened(MoveFolder::Home), "Baoboo was copied to your home folder's Applications. Open it there.");
    }

    #[test]
    fn the_words_are_plain() {
        let other = Path::new("/Users/u/Applications/Baoboo.app");
        let all = [
            MOVE_TITLE.to_string(),
            MOVE_MESSAGE.to_string(),
            move_failed("/usr/bin/ditto: x: No space left on device", MoveFolder::System),
            move_failed("\u{1f}cannot be written to\u{1f}/Applications\u{1f}Permission denied (os error 13)", MoveFolder::Home),
            TWICE_TITLE.to_string(),
            twice_message(Path::new("/Applications/Baoboo.app"), other),
            keep_working(),
            keep_done(other),
            keep_still_working(other),
            keep_not_binned(other, "/bin/mv: rename: Operation not permitted"),
            keep_not_reached(other),
            keep_not_pointed(other, "launchctl: Input/output error"),
            keep_not_binned(other, "odd"),
        ];
        assert!(all[1].starts_with("Baoboo needs to be in your Applications folder."));
        assert!(all[5].starts_with("Baoboo is installed twice"));
        assert_eq!(MOVE_QUIT, "Quit for now");
        assert!(all[1].contains("Choose Quit for now to close Baoboo"));
        assert!(all[2].contains("isn't enough room") && all[2].contains("open Baoboo again"), "{}", all[2]);
        assert!(all[3].contains("couldn't write to your home folder's Applications.") && all[3].contains("manages this Mac") && !all[3].contains("Finder"), "{}", all[3]);
        assert_eq!(move_failed("odd", MoveFolder::System), "Baoboo couldn't finish copying to the system Applications folder. Open it again to try Move to Applications, or move it there in Finder.");
        assert_eq!(move_failed("odd", MoveFolder::Home), "Baoboo couldn't finish copying to your home folder's Applications. Open it again to try Move to Applications, or move it there in Finder.");
        assert_eq!(plain_reason("something odd"), "the copy did not finish");
        let cancelled = cancelled_by_person("/usr/bin/osascript: 1:2: execution error: User canceled. (-128)");
        assert_eq!(plain_reason(&cancelled), "the move was cancelled");
        assert_eq!(move_failed(&cancelled, MoveFolder::System), "Baoboo couldn't finish copying to the system Applications folder. Open it again to try Move to Applications, or move it there in Finder.");
        let shared = Path::new("/Applications/Baoboo.app");
        assert_eq!(keep_not_binned(shared, &cancelled), "You closed the administrator prompt, so /Applications/Baoboo.app is still there. To try again, quit Baoboo and reopen the copy you want to keep. You can also move the other copy to the Trash in Finder.");
        let stuck = move_failed("\u{1f}cannot be replaced\u{1f}/Applications/Baoboo.app\u{1f}", MoveFolder::System);
        assert_eq!(stuck, "Baoboo couldn't set the previous copy in the system Applications folder aside. Move that copy out of that folder in Finder. If you can't move it, ask whoever manages this Mac for help. Once it's moved, reopen the copy you started from and choose Move to Applications.");
        let trash = move_failed("\u{1f}cannot be replaced\u{1f}/Users/u/Applications/Baoboo.app\u{1f}Permission denied (os error 13)", MoveFolder::Home);
        assert!(trash.contains("your home folder's Applications aside") && !trash.contains("couldn't write") && !trash.contains("/Users/u"), "{trash}");
        assert!(!move_failed("/usr/bin/ditto: x: Permission denied", MoveFolder::System).contains("administrator"));
        assert!(move_failed("\u{1f}cannot be written to\u{1f}/Users/u/Applications\u{1f}Operation not permitted", MoveFolder::System).contains("manages this Mac"));
        let odd = Path::new("/Users/u\u{1f}b\\c/Applications");
        let marked = format!("{WRITE_MARK}{}\u{1f}Operation not permitted", esc_path(odd));
        assert_eq!(marked_path(&marked, WRITE_MARK), odd.to_str().unwrap());
        assert_eq!(move_failed(&marked, MoveFolder::Home), "Baoboo couldn't write to your home folder's Applications. Ask whoever manages this Mac to help move Baoboo there.");
        assert_eq!(plain_reason("ditto: /Users/u/x-128-y: broken"), "the copy did not finish");
        assert_eq!(plain_reason("/usr/bin/ditto: /Users/u/Dir (-128)/Baoboo.app: broken"), "the copy did not finish");
        assert_eq!(plain_reason("/usr/bin/ditto: /Users/u/no space left on device/Baoboo.app: broken"), "the copy did not finish");
        assert_eq!(plain_reason("/usr/bin/ditto: /Users/u/x: No space left on device"), "there is not enough free space");
        assert_eq!(plain_reason("/usr/bin/ditto: /Users/u/Dir cannot be replaced/x: broken"), "the copy did not finish");
        assert_eq!(plain_reason(&cancelled_by_person("/usr/bin/ditto: /Users/u/User canceled. (-128)")), "the copy did not finish");
        assert_eq!(copied_not_reopened(MoveFolder::System), "Baoboo was copied to the system Applications folder. Open it there.");
        assert!(all[9].contains("Try moving it in Finder") && all[9].contains("manages this Mac"), "{}", all[9]);
        assert!(all[9].starts_with("Baoboo couldn't move /Users/u/Applications/Baoboo.app to the Trash."), "{}", all[9]);
        assert!(keep_others_copy(other).starts_with("Baoboo left the other copy in /Users/u/Applications"));
        assert_eq!(keep_working(), "Switching to this copy of Baoboo. This can take a few minutes. Baoboo tells you when it is done.");
        assert!(all[11].contains("The copy in /Users/u/Applications is still there.") && all[11].contains("Quit Baoboo and open it again"), "{}", all[11]);
        assert!(!all[11].contains("Move /Users") && !all[11].contains("launchctl"), "{}", all[11]);
        assert!(!all[12].contains("the copy did not finish") && all[12].contains("moving it in Finder"));
        assert!(!all[8].contains("keeps running"), "{}", all[8]);
        assert!(all[8].contains("is still running") && all[8].contains("Both copies are still installed"), "{}", all[8]);
        assert!(!all[8].contains("was asked to stop") && !all[8].contains("goes offline"), "{}", all[8]);
        assert!(all[8].contains("nothing was removed"), "{}", all[8]);
        assert!(all[10].contains("Both copies were kept") && all[10].contains("choose Keep this one"));
        assert!(all[8].contains("quit Baoboo and open it again"));
        for m in &all {
            assert!(!m.contains("/usr/bin") && !m.contains("/bin/"), "{m}");
            for w in ["bind", "roster", "daemon", "wake", "quarantine", "translocat"] {
                assert!(!m.to_lowercase().contains(w), "{w}: {m}");
            }
        }
    }
}
