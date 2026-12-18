// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use crate::home;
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

pub fn copy_app_into(src: &Path, dir: &Path, home: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{WRITE_MARK}{}\u{1f}{e}", esc_path(dir)))?;
    let dest = dir.join(APP_NAME);
    let partial = dir.join(format!(
        ".{APP_NAME}.partial-{}-{}",
        std::process::id(),
        stamp()
    ));
    let r = (|| {
        run(
            "/usr/bin/ditto",
            &[OsStr::new("--noqtn"), src.as_os_str(), partial.as_os_str()],
        )?;
        run(
            "/usr/bin/xattr",
            &[
                OsStr::new("-dr"),
                OsStr::new(QUARANTINE),
                partial.as_os_str(),
            ],
        )?;
        if has_quarantine(&partial)? {
            return Err("the copy is still marked as downloaded".to_string());
        }
        if std::fs::symlink_metadata(&dest).is_ok() {
            bin(&dest, home).map_err(|e| match e {
                BinError::NotYours => format!("{REPLACE_MARK}{}\u{1f}", esc_path(&dest)),
                BinError::Other(m) => format!("{REPLACE_MARK}{}\u{1f}{m}", esc_path(&dest)),
            })?;
        }
        std::fs::rename(&partial, &dest).map_err(|e| e.to_string())
    })();
    if r.is_err() {
        let _ = std::fs::remove_dir_all(&partial);
    }
    r.map(|()| dest)
}

pub fn move_target(home: &Path) -> PathBuf {
    move_target_in(Path::new("/Applications"), home)
}

pub fn move_target_in(sys: &Path, home: &Path) -> PathBuf {
    let existing = sys.join(APP_NAME);
    let replaceable = std::fs::symlink_metadata(&existing).is_err() || writable(&existing);
    if writable(sys) && replaceable {
        sys.to_path_buf()
    } else {
        home.join("Applications")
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

const LAUNCHER_NODE_LINE: &str = "NODE=\"$APP/Contents/MacOS/baoboo-node\"; MAIN=\"$APP/Contents/Resources/sidecar/main.mjs\"";
const LAUNCHER_CHECK_LINE: &str = r#"[ -x "$NODE" ] && [ -f "$MAIN" ] || { echo "Baoboo is missing or incomplete at $APP. If it's still there, move it to the Trash. Sign in at heybaoboo.com and run the Mac install command shown there." >&2; exit 127; }"#;
const LAUNCHER_EXEC_LINE: &str = r#"exec /usr/bin/env $(env | sed -n 's/^\(NODE_[A-Za-z0-9_]*\)=.*/-u \1/p') -u BAOBOO_BIN BAOBOO_ENTRY="$MAIN" BAOBOO_LAUNCHER="$LAUNCHER" "$NODE" "$MAIN" "$@""#;

fn launcher_app_line<'a>(file: &Path, t: &'a str) -> Option<&'a str> {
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
        || lines.next()? != LAUNCHER_NODE_LINE
        || lines.next()? != LAUNCHER_CHECK_LINE
        || lines.next()? != LAUNCHER_EXEC_LINE
        || lines.next().is_some()
    {
        return None;
    }
    Some(app)
}

fn launcher_ambiguous(file: &Path, t: &str) -> bool {
    let mut l = t.lines();
    l.next() == Some("#!/bin/sh")
        && l.next() == Some(LAUNCHER_MARK)
        && launcher_app_line(file, t).is_none()
}

pub fn launcher_refusal(file: &Path) -> String {
    format!(
        "{} has been edited, so Baoboo cannot tell which copy it starts. Nothing was removed. Delete that file or put it back as it was, then try again.",
        file.display()
    )
}

pub fn launcher_is_ambiguous(file: &Path) -> bool {
    std::fs::symlink_metadata(file).is_ok_and(|m| m.file_type().is_file())
        && std::fs::read_to_string(file).is_ok_and(|t| launcher_ambiguous(file, &t))
}

pub fn launcher_inventory(file: &Path, other: &Path) -> Option<String> {
    if !std::fs::symlink_metadata(file).is_ok_and(|m| m.file_type().is_file()) {
        return None;
    }
    let t = std::fs::read_to_string(file).ok()?;
    launcher_app_line(file, &t).is_some_and(|v| same_app(&sh_unquoted(v), other)).then_some(t)
}

pub fn launcher_names(file: &Path, other: &Path) -> bool {
    launcher_inventory(file, other).is_some()
}

pub fn repoint_launcher(file: &Path, seen: &str, other: &Path, this: &Path) -> Result<(), String> {
    if !std::fs::symlink_metadata(file).is_ok_and(|m| m.file_type().is_file()) {
        return Err(format!("{} changed while Baoboo was moving. Nothing was removed. Try again.", file.display()));
    }
    let text = std::fs::read_to_string(file).map_err(|e| format!("{}: {e}", file.display()))?;
    if text != seen || !launcher_app_line(file, &text).is_some_and(|v| same_app(&sh_unquoted(v), other)) {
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
    let moved: String = text
        .split('\n')
        .map(|l| if l.strip_prefix("app=").is_some_and(|v| same_app(v, other)) { new.as_str() } else { l })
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
    ToolsNotPointed(String),
    ToolsNeedInstall(String),
    NotBinned(String),
    OthersCopy,
}

pub fn keep_this_one(k: &Keep, a: &mut impl KeepActions) -> KeepOutcome {
    let service_was_other = file_points_into(&k.service_plist, k.other);
    let login_was_other = file_points_into(&k.login_plist, k.other);
    let tools_were_other = k.tool_files.iter().any(|f| file_points_into(f, k.other));
    if let Some(f) = k.launchers.iter().find(|f| launcher_is_ambiguous(f)) {
        return KeepOutcome::NotPointed(launcher_refusal(f));
    }
    let launchers: Vec<(&PathBuf, String)> =
        k.launchers.iter().filter_map(|f| launcher_inventory(f, k.other).map(|t| (f, t))).collect();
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
        if let Err(e) = repoint_launcher(f, &seen, k.other, k.this) {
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

pub fn move_failed(why: &str, from_disk_image: bool) -> String {
    match plain_reason(why) {
        "there is not enough free space" => {
            "There isn't enough room to copy Baoboo. Free some space, then open Baoboo again and choose Move to Applications.".to_string()
        }
        "the copy already in Applications could not be replaced" => {
            let path = marked_path(why, REPLACE_MARK);
            format!("Baoboo couldn't move {path} to the Trash. Move that copy out of Applications in Finder. If you can't move it, ask whoever manages this Mac for help. Once it's moved, reopen the copy you started from and choose Move to Applications.")
        }
        "Baoboo was not allowed to change that folder" => {
            let folder = marked_path(why, WRITE_MARK);
            format!("Baoboo couldn't write to {folder}. Ask whoever manages this Mac to help move Baoboo there.")
        }
        _ => {
            let _ = from_disk_image;
            "Baoboo couldn't finish the copy. Open it again to try Move to Applications, or move it in Finder.".to_string()
        }
    }
}
pub fn copied_not_reopened(dest: &Path) -> String {
    format!("Baoboo was copied to {}. Open it there.", folder(dest))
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
        let src = dir.join("dmg/Baoboo.app");
        quarantined_app(&src);
        assert!(
            has_quarantine(&src).unwrap(),
            "the test app starts quarantined"
        );
        let home = dir.join("home");
        let apps = dir.join("Applications");
        std::fs::create_dir_all(apps.join("Baoboo.app/Contents")).unwrap();
        std::fs::write(apps.join("Baoboo.app/Contents/old"), b"old").unwrap();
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
        assert_eq!(move_target_in(&sys, &home), sys);
        plain_app(&sys.join(APP_NAME));
        assert_eq!(move_target_in(&sys, &home), sys, "a copy there that can be replaced");
        let ro = |p: &Path, m: u32| std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
        ro(&sys.join(APP_NAME), 0o555);
        assert_eq!(move_target_in(&sys, &home), home.join("Applications"), "a copy there that is not this user's");
        ro(&sys.join(APP_NAME), 0o755);
        ro(&sys, 0o555);
        assert_eq!(move_target_in(&sys, &home), home.join("Applications"), "a folder this user cannot write");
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
    }
    fn real_launcher(file: &Path, app: &Path) -> String {
        format!(
            "#!/bin/sh\n{LAUNCHER_MARK}\nAPP={}\nLAUNCHER={}\n{LAUNCHER_NODE_LINE}\n{LAUNCHER_CHECK_LINE}\n{LAUNCHER_EXEC_LINE}\n",
            sh_quoted(&app.to_string_lossy()),
            sh_quoted(file.to_str().unwrap())
        )
    }
    impl Fake {
        fn new() -> Self {
            Fake { steps: Vec::new(), running: true, stop: None, bin: None, admin: Ok(()), fails: None, others: false, tool_files: Vec::new(), touch_launcher: None }
        }
        fn step(&mut self, s: &'static str) -> Result<(), String> {
            self.steps.push(s);
            if self.fails == Some(s) { Err(format!("{s} failed")) } else { Ok(()) }
        }
    }
    impl KeepActions for Fake {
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
        assert!(!launcher_names(&late, other) && !launcher_is_ambiguous(&late));
        std::fs::write(&ok, &good).unwrap();
        assert!(launcher_names(&ok, other) && !launcher_is_ambiguous(&ok));
        for (n, text) in [
            ("later", format!("{good}APP='/Users/u/Evil.app'\n")),
            ("extra", format!("{good}echo hi\n")),
            ("moved", good.replacen("\nLAUNCHER=", "\nAPP='/Users/u/Evil.app'\nLAUNCHER=", 1)),
            ("short", good.lines().take(5).collect::<Vec<_>>().join("\n") + "\n"),
        ] {
            let f = ok.clone();
            std::fs::write(&f, &text).unwrap();
            assert!(!launcher_names(&f, other), "{n}");
            assert!(launcher_is_ambiguous(&f), "{n}");
            assert!(launcher_refusal(&f).contains("Nothing was removed"));
            assert!(repoint_launcher(&f, &text, other, this).is_err(), "{n}");
            assert_eq!(std::fs::read_to_string(&f).unwrap(), text, "{n}");
        }
        std::fs::write(&ok, &good).unwrap();
        repoint_launcher(&ok, &good, other, this).unwrap();
        assert_eq!(std::fs::read_to_string(&ok).unwrap(), real_launcher(&ok, this));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn launcher_rejects_edited_fixed_lines_and_a_mismatched_launcher_path() {
        let dir = std::env::temp_dir().join(format!("launcher-exact-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("baoboo");
        let other = dir.join("fixture.app");
        let good = format!(
            "#!/bin/sh\n{LAUNCHER_MARK}\nAPP={}\nLAUNCHER={}\n{LAUNCHER_NODE_LINE}\n{}\n{}\n",
            sh_quoted(other.to_str().unwrap()),
            sh_quoted(file.to_str().unwrap()),
            r#"[ -x "$NODE" ] && [ -f "$MAIN" ] || { echo "Baoboo is missing or incomplete at $APP. If it's still there, move it to the Trash. Sign in at heybaoboo.com and run the Mac install command shown there." >&2; exit 127; }"#,
            r#"exec /usr/bin/env $(env | sed -n 's/^\(NODE_[A-Za-z0-9_]*\)=.*/-u \1/p') -u BAOBOO_BIN BAOBOO_ENTRY="$MAIN" BAOBOO_LAUNCHER="$LAUNCHER" "$NODE" "$MAIN" "$@""#,
        );
        let lines: Vec<_> = good.lines().collect();
        let mut wrongly_owned = Vec::new();
        for (label, index, replacement) in [
            ("guard", 5, format!("{} # edited", lines[5])),
            ("exec", 6, format!("{} # edited", lines[6])),
            ("launcher", 3, format!("LAUNCHER={}", sh_quoted(dir.join("other").to_str().unwrap()))),
        ] {
            let mut candidate = lines.clone();
            candidate[index] = &replacement;
            std::fs::write(&file, candidate.join("\n") + "\n").unwrap();
            if launcher_names(&file, &other) || !launcher_is_ambiguous(&file) {
                wrongly_owned.push(label);
            }
        }
        std::fs::write(&file, good).unwrap();
        let positive = launcher_names(&file, &other) && !launcher_is_ambiguous(&file);
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(positive, "the installer's launcher must be recognized");
        assert!(wrongly_owned.is_empty(), "accepted edits: {wrongly_owned:?}");
    }

    #[test]
    fn ambiguous_or_changed_launcher_stops_before_the_old_copy_goes() {
        let dir = home::guard::temp_dir("scratch-launcher-stop");
        std::fs::create_dir_all(&dir).unwrap();
        let other = Path::new("/Users/u/Applications/Baoboo.app");
        let this = Path::new("/Applications/Baoboo.app");
        let mk = |launchers: Vec<PathBuf>| Keep {
            this,
            other,
            service_plist: dir.join("none.plist"),
            login_plist: dir.join("none2.plist"),
            tool_files: vec![],
            launchers,
            record_dir: dir.join("rec"),
        };
        let amb = dir.join("amb");
        let text = format!("{}APP='/Users/u/Evil.app'\n", real_launcher(&amb, other));
        std::fs::write(&amb, &text).unwrap();
        let mut f = Fake::new();
        match keep_this_one(&mk(vec![amb.clone()]), &mut f) {
            KeepOutcome::NotPointed(m) => assert!(m.contains("Nothing was removed"), "{m}"),
            o => panic!("{o:?}"),
        }
        assert!(f.steps.is_empty(), "{:?}", f.steps);
        assert_eq!(std::fs::read_to_string(&amb).unwrap(), text);
        let l = dir.join("baoboo");
        std::fs::write(&l, real_launcher(&l, other)).unwrap();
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
        assert!(launcher_names(&l2, &real_other));
        repoint_launcher(&l2, &real_launcher(&l2, &via), &real_other, this).unwrap();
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
        assert!(!launcher_names(&launcher, other) && records_naming(&rec_dir, other).is_empty());
        let same = Path::new("/Users/u/Applications/Baoboo.app");
        std::fs::write(rec_dir.join("Baoboo.installed"), format!("app={}\nbase=https://x\n", same.display())).unwrap();
        repoint_record(&rec_dir.join("Baoboo.installed"), same, this).unwrap();
        assert_eq!(std::fs::read_to_string(rec_dir.join("Baoboo.installed")).unwrap(), "app=/Applications/Baoboo.app\nbase=https://x\n");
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
    fn the_words_are_plain() {
        let other = Path::new("/Users/u/Applications/Baoboo.app");
        let all = [
            MOVE_TITLE.to_string(),
            MOVE_MESSAGE.to_string(),
            move_failed("/usr/bin/ditto: x: No space left on device", true),
            move_failed("\u{1f}cannot be written to\u{1f}/Applications\u{1f}Permission denied (os error 13)", false),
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
        assert!(all[3].contains("couldn't write to /Applications.") && all[3].contains("manages this Mac") && !all[3].contains("Finder"), "{}", all[3]);
        assert_eq!(move_failed("odd", true), "Baoboo couldn't finish the copy. Open it again to try Move to Applications, or move it in Finder.");
        assert_eq!(move_failed("odd", false), move_failed("odd", true));
        assert_eq!(plain_reason("something odd"), "the copy did not finish");
        let cancelled = cancelled_by_person("/usr/bin/osascript: 1:2: execution error: User canceled. (-128)");
        assert_eq!(plain_reason(&cancelled), "the move was cancelled");
        assert_eq!(move_failed(&cancelled, true), "Baoboo couldn't finish the copy. Open it again to try Move to Applications, or move it in Finder.");
        let shared = Path::new("/Applications/Baoboo.app");
        assert_eq!(keep_not_binned(shared, &cancelled), "You closed the administrator prompt, so /Applications/Baoboo.app is still there. To try again, quit Baoboo and reopen the copy you want to keep. You can also move the other copy to the Trash in Finder.");
        let stuck = move_failed("\u{1f}cannot be replaced\u{1f}/Applications/Baoboo.app\u{1f}", true);
        assert_eq!(stuck, "Baoboo couldn't move /Applications/Baoboo.app to the Trash. Move that copy out of Applications in Finder. If you can't move it, ask whoever manages this Mac for help. Once it's moved, reopen the copy you started from and choose Move to Applications.");
        let trash = move_failed("\u{1f}cannot be replaced\u{1f}/Users/u/Applications/Baoboo.app\u{1f}Permission denied (os error 13)", true);
        assert!(trash.contains("/Users/u/Applications/Baoboo.app to the Trash") && !trash.contains("couldn't write"), "{trash}");
        assert!(!move_failed("/usr/bin/ditto: x: Permission denied", true).contains("administrator"));
        assert!(move_failed("\u{1f}cannot be written to\u{1f}/Users/u/Applications\u{1f}Operation not permitted", true).contains("manages this Mac"));
        let odd = Path::new("/Users/u\u{1f}b\\c/Applications");
        let w = move_failed(&format!("{WRITE_MARK}{}\u{1f}Operation not permitted", esc_path(odd)), true);
        assert_eq!(w, "Baoboo couldn't write to /Users/u\u{1f}b\\c/Applications. Ask whoever manages this Mac to help move Baoboo there.");
        let t = move_failed(&format!("{REPLACE_MARK}{}\u{1f}", esc_path(&odd.join("Baoboo.app"))), true);
        assert_eq!(t, "Baoboo couldn't move /Users/u\u{1f}b\\c/Applications/Baoboo.app to the Trash. Move that copy out of Applications in Finder. If you can't move it, ask whoever manages this Mac for help. Once it's moved, reopen the copy you started from and choose Move to Applications.");
        assert_eq!(plain_reason("ditto: /Users/u/x-128-y: broken"), "the copy did not finish");
        assert_eq!(plain_reason("/usr/bin/ditto: /Users/u/Dir (-128)/Baoboo.app: broken"), "the copy did not finish");
        assert_eq!(plain_reason("/usr/bin/ditto: /Users/u/no space left on device/Baoboo.app: broken"), "the copy did not finish");
        assert_eq!(plain_reason("/usr/bin/ditto: /Users/u/x: No space left on device"), "there is not enough free space");
        assert_eq!(plain_reason("/usr/bin/ditto: /Users/u/Dir cannot be replaced/x: broken"), "the copy did not finish");
        assert_eq!(plain_reason(&cancelled_by_person("/usr/bin/ditto: /Users/u/User canceled. (-128)")), "the copy did not finish");
        assert_eq!(copied_not_reopened(Path::new("/Applications/Baoboo.app")), "Baoboo was copied to /Applications. Open it there.");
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
