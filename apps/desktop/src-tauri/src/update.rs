// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
use serde_json::Value;

pub const PLACEHOLDER_PUBKEY: &str = "REPLACE_WITH_PUBLIC_KEY_AFTER_KEYGEN";
#[cfg(test)]
pub const DEFAULT_ENDPOINT: &str = "https://heybaoboo.com/desktop/latest.json";

pub fn config_problem(cfg: Option<&Value>) -> Option<String> {
    let Some(cfg) = cfg else {
        return Some("this build has no updater configuration".into());
    };
    let key = cfg.get("pubkey").and_then(Value::as_str).unwrap_or("");
    if key.is_empty() || key == PLACEHOLDER_PUBKEY {
        return Some("this build was made without an update signing key".into());
    }
    let ok = cfg
        .get("endpoints")
        .and_then(Value::as_array)
        .is_some_and(|e| {
            !e.is_empty()
                && e.iter()
                    .all(|u| u.as_str().is_some_and(|s| s.starts_with("https://")))
        });
    if !ok {
        return Some("the update endpoint is missing or not https".into());
    }
    if cfg.get("requireSignedVersion").and_then(Value::as_bool) != Some(true)
        || cfg.get("allowDowngrades").and_then(Value::as_bool) == Some(true)
    {
        return Some("this build does not require signed update versions".into());
    }
    None
}

const MSG_UPDATES_UNAVAILABLE_MAC: &str = "This copy of Baoboo can't update itself. Choose Copy install command. Baoboo will quit. Open Terminal, paste the command and press Return to install Baoboo in Applications.";
const MSG_UPDATES_UNAVAILABLE_WIN: &str = "This copy of Baoboo can't update itself. Get a newer Windows installer from where you got Baoboo.";
pub const MSG_UPDATES_UNAVAILABLE: &str = if cfg!(target_os = "windows") { MSG_UPDATES_UNAVAILABLE_WIN } else { MSG_UPDATES_UNAVAILABLE_MAC };
pub const MSG_UPDATE_CANNOT_START: &str = "Baoboo could not look for updates. Quit Baoboo, open it again and choose Check for Updates.";
const MSG_UPDATE_NOT_INSTALLED_MAC: &str = "Baoboo couldn't install the update. Choose Copy install command. Baoboo will quit. Open Terminal, paste the command and press Return to install Baoboo in Applications.";
const MSG_UPDATE_NOT_INSTALLED_WIN: &str = "Baoboo couldn't install the update. Choose Check for Updates to try again.";
pub const MSG_UPDATE_DOWNLOAD_FAILED: &str = "Baoboo couldn't download or verify the update. Check your internet connection, then choose Check for Updates again. If it still fails, get help from the Baoboo website.";
pub const MSG_UPDATE_NOT_INSTALLED: &str = if cfg!(target_os = "windows") { MSG_UPDATE_NOT_INSTALLED_WIN } else { MSG_UPDATE_NOT_INSTALLED_MAC };

pub const MAC_RELEASE_URL: &str = "https://heybaoboo.com/mac/release.json";
pub const MAC_RELEASE_FORMAT: &str = "baoboo-mac-release/1";

#[derive(Debug, PartialEq, Eq, Clone)]
pub struct MacRelease {
    pub version: String,
    pub signed: bool,
    pub dmg_path: Option<String>,
    pub notes: Option<String>,
}

pub fn clean_notes(v: Option<&Value>) -> Option<String> {
    let t = v?.as_str()?.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.is_empty() {
        return None;
    }
    if t.chars().count() > 120 {
        let cut: String = t.chars().take(119).collect();
        return Some(format!("{}…", cut.trim_end()));
    }
    Some(t)
}

fn notes_tail(l: &MacRelease) -> String {
    l.notes.as_ref().map(|n| format!(" {n}")).unwrap_or_default()
}

fn version_parts(s: &str) -> Option<(u64, u64, u64)> {
    let mut it = s.split('.').map(|p| {
        (!p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
            .then(|| p.parse::<u64>().ok())
            .flatten()
    });
    let v = (it.next()??, it.next()??, it.next()??);
    it.next().is_none().then_some(v)
}

const RELEASE_KEYS_JSON: &str = include_str!("../../../daemon/packaging/release-keys.json");

pub fn release_keys() -> Vec<String> {
    serde_json::from_str::<Value>(RELEASE_KEYS_JSON)
        .ok()
        .and_then(|v| {
            v.get("keys")?.as_array().map(|a| {
                a.iter()
                    .filter_map(|k| k.as_str().map(str::to_string))
                    .collect()
            })
        })
        .unwrap_or_default()
}

pub fn release_signature_ok(name: &str, body: &[u8], sig: &str, keys: &[String]) -> bool {
    use base64::Engine;
    use sha2::Digest;
    let hex: String = sha2::Sha256::digest(body)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let msg = format!("baoboo-release-v1\n{name}\n{hex}\n");
    let b64 = base64::engine::general_purpose::STANDARD;
    keys.iter().filter_map(|k| b64.decode(k).ok()).any(|k| {
        sig.lines()
            .filter_map(|l| b64.decode(l.trim()).ok())
            .any(|s| {
                ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, &k)
                    .verify(msg.as_bytes(), &s)
                    .is_ok()
            })
    })
}

pub fn parse_mac_release(body: &[u8], sig: &str, keys: &[String]) -> Option<MacRelease> {
    if !release_signature_ok("mac/release.json", body, sig, keys) {
        return None;
    }
    let v: Value = serde_json::from_slice(body).ok()?;
    if v.get("format")?.as_str()? != MAC_RELEASE_FORMAT {
        return None;
    }
    let version = v.get("version")?.as_str()?;
    version_parts(version)?;
    let claimed = v.get("signed")?.as_bool()?;
    let dmg_sha = v.pointer("/dmg/sha256").and_then(Value::as_str);
    let checked = |k: &str| v.pointer(&format!("/checks/{k}/ok")) == Some(&Value::Bool(true));
    let measured = dmg_sha.is_some_and(|h| h.len() == 64)
        && v.pointer("/checks/dmg_sha256").and_then(Value::as_str) == dmg_sha
        && checked("spctl")
        && checked("stapler");
    let dmg_path = v
        .pointer("/dmg/path")
        .and_then(Value::as_str)
        .filter(|p| safe_relative_dmg(p))
        .map(str::to_string);
    Some(MacRelease {
        version: version.to_string(),
        signed: claimed && measured,
        dmg_path,
        notes: clean_notes(v.get("notes_en")),
    })
}

fn safe_relative_dmg(p: &str) -> bool {
    p.ends_with(".dmg")
        && p.split('/').all(|seg| {
            !seg.is_empty()
                && seg != "."
                && seg != ".."
                && seg
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
}

pub fn record_base(record: &str, app: &str) -> Option<String> {
    let field = |k: &str| record.lines().find_map(|l| l.strip_prefix(k));
    if field("app=")? != app {
        return None;
    }
    let base = field("base=")?.trim_end_matches('/');
    let ok = base.starts_with("https://") || base.starts_with("http://127.0.0.1:");
    (ok && !base.contains(char::is_whitespace)).then(|| base.to_string())
}

#[cfg(unix)]
pub fn folder_id(p: &std::path::Path) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::symlink_metadata(p).ok()?;
    let born = m.created().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
    m.is_dir().then(|| format!("{}:{born}", m.ino()))
}
#[cfg(not(unix))]
pub fn folder_id(_p: &std::path::Path) -> Option<String> {
    None
}

pub fn follow_update(record: &std::path::Path, app: &str, before: &str, after: &str) -> Result<bool, String> {
    let Ok(meta) = std::fs::symlink_metadata(record) else {
        return Ok(false);
    };
    if !meta.file_type().is_file() {
        return Ok(false);
    }
    let text = std::fs::read_to_string(record).map_err(|e| format!("{}: {e}", record.display()))?;
    let field = |k: &str| text.lines().find_map(|l| l.strip_prefix(k));
    if field("app=") != Some(app) || field("id=") != Some(before) || before == after {
        return Ok(false);
    }
    let mut done = false;
    let new: Vec<String> = text
        .split('\n')
        .map(|l| match l.strip_prefix("id=") {
            Some(_) if !done => {
                done = true;
                format!("id={after}")
            }
            _ => l.to_string(),
        })
        .collect();
    let tmp = record.with_extension(format!("installed.new.{}", std::process::id()));
    std::fs::write(&tmp, new.join("\n")).map_err(|e| format!("{}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, record).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("{}: {e}", record.display())
    })?;
    Ok(true)
}

pub fn release_url(base: Option<&str>) -> String {
    base.map_or(MAC_RELEASE_URL.to_string(), |b| format!("{b}/release.json"))
}

pub async fn fetch_mac_release(
    client: &reqwest::Client,
    url: &str,
    keys: &[String],
) -> Option<MacRelease> {
    let get = |u: String| async move {
        let r = client.get(u).send().await.ok()?;
        if !r.status().is_success() {
            return None;
        }
        let body = r.bytes().await.ok()?;
        (body.len() <= 64 * 1024).then_some(body)
    };
    let body = get(url.to_string()).await?;
    let sig = get(format!("{url}.sig")).await?;
    parse_mac_release(&body, std::str::from_utf8(&sig).ok()?, keys)
}

pub const QUIET_RETRY_WAITS_MS: [u64; 5] = [2_000, 4_000, 8_000, 15_000, 30_000];

pub async fn fetch_mac_release_patient(
    client: &reqwest::Client,
    url: &str,
    keys: &[String],
    waits_ms: &[u64],
) -> Option<MacRelease> {
    let mut i = 0;
    loop {
        if let Some(r) = fetch_mac_release(client, url, keys).await {
            return Some(r);
        }
        let ms = *waits_ms.get(i)?;
        i += 1;
        let _ = tauri::async_runtime::spawn_blocking(move || {
            std::thread::sleep(std::time::Duration::from_millis(ms))
        })
        .await;
    }
}

const OFFICIAL_INSTALL_COMMAND: &str = include_str!("../../../../tools/install/bootstrap-command.txt");
pub const VERIFIED_COMMAND_UNAVAILABLE: &str = "Baoboo couldn't provide a verified Terminal command for this address. Open the official Baoboo Add page or contact info@heybaoboo.com.";

pub fn install_command(base: Option<&str>) -> Option<String> {
    let base = base.unwrap_or("https://heybaoboo.com/mac").trim_end_matches('/');
    let location = base.strip_prefix("https://")?;
    if !location.bytes().all(|b| b.is_ascii_alphanumeric() || b".-_~/:".contains(&b))
        || url::Url::parse(base).ok()?.host_str().is_none()
    {
        return None;
    }
    Some(OFFICIAL_INSTALL_COMMAND.trim_end().replace("https://heybaoboo.com/mac/", &format!("{base}/")))
}

#[derive(Debug, PartialEq, Eq, Clone)]
pub enum UpdateButton {
    GetBaoboo(String),
    CopyCommand(String),
}

impl UpdateButton {
    pub fn label(&self) -> &'static str {
        match self {
            UpdateButton::GetBaoboo(_) => "Get Baoboo",
            UpdateButton::CopyCommand(_) => "Copy install command",
        }
    }
}

const PASTE: &str = "Choose Copy install command. Baoboo will quit. Open Terminal, paste the command and press Return to install Baoboo in Applications.";
const GET_DMG_STEPS: &str = "Choose Get Baoboo to open the download in your browser. Baoboo will quit. When the download finishes, open it and drag Baoboo onto the Applications icon in the window that opens.";

pub fn unsigned_offer(
    current: &str,
    latest: Option<&MacRelease>,
    base: Option<&str>,
) -> (String, Option<UpdateButton>) {
    let release_dir = release_url(base);
    let release_dir = release_dir.trim_end_matches("release.json");
    let newer = latest.filter(
        |l| match (version_parts(&l.version), version_parts(current)) {
            (Some(a), Some(b)) => a > b,
            _ => false,
        },
    );
    let command = install_command(base);
    let terminal_steps = if command.is_some() { PASTE } else { VERIFIED_COMMAND_UNAVAILABLE };
    let copy = || command.clone().map(UpdateButton::CopyCommand);
    match (latest, newer) {
        (None, _) => (
            format!("Baoboo couldn't check for updates. You're on {current}. {terminal_steps}"),
            copy(),
        ),
        (Some(_), Some(l)) => match (&l.dmg_path, l.signed) {
            (Some(p), true) => (
                format!(
                    "Baoboo {} is available (you have {current}).{} {GET_DMG_STEPS}",
                    l.version,
                    notes_tail(l)
                ),
                Some(UpdateButton::GetBaoboo(format!("{release_dir}{p}"))),
            ),
            _ => (
                format!("Baoboo {} is available (you have {current}).{} {terminal_steps}", l.version, notes_tail(l)),
                copy(),
            ),
        },
        (Some(_), None) => (format!("Baoboo is up to date ({current})."), None),
    }
}

pub fn refused_offer(
    version: &str,
    earlier: bool,
    current: &str,
    latest: Option<&MacRelease>,
    base: Option<&str>,
) -> (String, Option<UpdateButton>) {
    let head = if earlier {
        format!("Baoboo couldn't verify version {version} earlier and skipped the update.")
    } else {
        "Baoboo couldn't verify the update and skipped it.".to_string()
    };
    let newer = |l: &&MacRelease| matches!((version_parts(&l.version), version_parts(current)), (Some(a), Some(b)) if a > b);
    match latest.filter(newer).and_then(|l| l.signed.then_some(l.dmg_path.as_ref()?)) {
        Some(p) => {
            let dir = release_url(base);
            (
                format!("{head} {GET_DMG_STEPS}"),
                Some(UpdateButton::GetBaoboo(format!("{}{p}", dir.trim_end_matches("release.json")))),
            )
        }
        None => (
            format!("{head} Choose Check for Updates again later."),
            None,
        ),
    }
}

pub fn press(
    button: &UpdateButton,
    open: impl FnOnce(&str) -> Result<(), String>,
    copy: impl FnOnce(&str) -> Result<(), String>,
) -> Result<(), String> {
    match button {
        UpdateButton::GetBaoboo(url) => open(url),
        UpdateButton::CopyCommand(cmd) => copy(cmd),
    }
}

const PRESS_FAILED_COPY_MAC: &str = "Baoboo couldn't copy the install command. Copy it from this window, quit Baoboo, then paste it into Terminal and press Return.";
const PRESS_FAILED_COPY_WIN: &str = "Baoboo couldn't copy the install command. Choose Check for Updates to try again.";

pub fn press_failed(button: &UpdateButton) -> String {
    match button {
        UpdateButton::GetBaoboo(url) => format!("Baoboo couldn't open the download. Open this link in your browser. Quit Baoboo before replacing it.\n\n{url}"),
        UpdateButton::CopyCommand(cmd) => {
            if cfg!(target_os = "windows") { PRESS_FAILED_COPY_WIN.to_string() } else { format!("{PRESS_FAILED_COPY_MAC}\n\n{cmd}") }
        }
    }
}

pub fn copy_with(program: &std::path::Path, args: &[&str], text: &str) -> Result<(), String> {
    use std::io::Write;
    let mut c = crate::home::command(program)
        .args(args)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    c.stdin.take().ok_or("no input")?.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    c.wait()
        .map_err(|e| e.to_string())?
        .success()
        .then_some(())
        .ok_or_else(|| format!("{} failed", program.display()))
}

pub fn team_of(codesign_dv: &str) -> Option<String> {
    let t = codesign_dv
        .lines()
        .find_map(|l| l.strip_prefix("TeamIdentifier="))?
        .trim();
    (!t.is_empty() && t != "not set" && t.bytes().all(|b| b.is_ascii_alphanumeric()))
        .then(|| t.to_string())
}

pub fn update_requirement(team: &str, identifier: &str) -> String {
    format!("=identifier \"{identifier}\" and anchor apple generic and certificate leaf[subject.OU] = \"{team}\"")
}

fn run_ok(program: &str, args: &[&std::ffi::OsStr]) -> Result<String, String> {
    let out = crate::home::command(std::path::Path::new(program))
        .args(args)
        .output()
        .map_err(|e| format!("{program}: {e}"))?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    if out.status.success() {
        Ok(text)
    } else {
        Err(format!("{program}: {}", text.trim()))
    }
}

pub fn own_team(bundle: &std::path::Path) -> Option<String> {
    let out = crate::home::command(std::path::Path::new("/usr/bin/codesign"))
        .arg("-dv")
        .arg(bundle)
        .output()
        .ok()?;
    team_of(&String::from_utf8_lossy(&out.stderr))
}

#[cfg(target_os = "macos")]
pub(crate) fn own_team_before(
    bundle: &std::path::Path,
    deadline: std::time::Instant,
) -> Result<String, crate::home::ProbeFailure> {
    let stderr = crate::home::command_stderr_before(
        crate::home::command(std::path::Path::new("/usr/bin/codesign"))
            .arg("-dv")
            .arg(bundle),
        deadline,
    )?;
    team_of(&String::from_utf8_lossy(&stderr)).ok_or(crate::home::ProbeFailure::Unverified)
}

pub fn check_update_archive(
    archive: &[u8],
    work: &std::path::Path,
    team: &str,
    identifier: &str,
    announced: &str,
    current: &str,
) -> Result<(), String> {
    let r = check_in(archive, work, team, identifier, announced, current);
    let _ = std::fs::remove_dir_all(work);
    r
}

fn check_in(
    archive: &[u8],
    work: &std::path::Path,
    team: &str,
    identifier: &str,
    announced: &str,
    current: &str,
) -> Result<(), String> {
    if team.is_empty() {
        return Err("this copy has no Team ID to compare with".into());
    }
    std::fs::create_dir(work).map_err(|e| format!("{}: {e}", work.display()))?;
    let name = archive_app_name(archive)?;
    let app = work.join(&name);
    std::fs::create_dir(&app).map_err(|e| e.to_string())?;
    unpack_like_the_updater(archive, &app)?;
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&app, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    verify_app(&app, team, identifier)?;
    bundle_version_ok(&app, announced, current)
}

pub fn bundle_version_ok(app: &std::path::Path, announced: &str, current: &str) -> Result<(), String> {
    let info = plist::Value::from_file(app.join("Contents/Info.plist"))
        .map_err(|e| format!("the update has no readable Info.plist: {e}"))?;
    let dict = info.as_dictionary().ok_or("the update's Info.plist is not a dictionary")?;
    let short = dict
        .get("CFBundleShortVersionString")
        .and_then(plist::Value::as_string)
        .ok_or("the update does not say its version")?;
    let announced = announced.trim_start_matches('v');
    if short != announced {
        return Err(format!("the update is version {short}, not the announced {announced}"));
    }
    match (version_parts(short), version_parts(current)) {
        (Some(new), Some(now)) if new > now => Ok(()),
        (Some(_), Some(_)) => Err(format!("the update ({short}) is not newer than this copy ({current})")),
        _ => Err(format!("cannot compare the update's version {short} with {current}")),
    }
}

pub fn archive_app_name(archive: &[u8]) -> Result<String, String> {
    use std::path::Component;
    let mut ar = tar::Archive::new(flate2::read::GzDecoder::new(archive));
    let mut name: Option<String> = None;
    let mut links: std::collections::HashMap<std::path::PathBuf, std::path::PathBuf> = Default::default();
    let mut seen: std::collections::HashSet<std::path::PathBuf> = Default::default();
    let mut entries: Vec<(std::path::PathBuf, std::path::PathBuf)> = Vec::new();
    let mut count = 0usize;
    for e in ar.entries().map_err(|e| format!("not an update archive: {e}"))? {
        let e = e.map_err(|e| format!("not an update archive: {e}"))?;
        let path = e.path().map_err(|e| e.to_string())?.into_owned();
        let parts: Vec<&std::ffi::OsStr> = path
            .components()
            .map(|c| match c {
                Component::Normal(n) => Ok(n),
                _ => Err(format!("the archive names {}: not a plain path", path.display())),
            })
            .collect::<Result<_, _>>()?;
        let raw = String::from_utf8_lossy(&e.path_bytes()).trim_end_matches('/').to_string();
        let joined = parts.iter().map(|p| p.to_string_lossy()).collect::<Vec<_>>().join("/");
        if parts.is_empty() || raw != joined {
            return Err(format!("the archive names {raw:?}: not a plain path"));
        }
        if let Some(bad) = parts.iter().find(|p| !plain_ascii(p)) {
            return Err(format!("the archive names {:?}: not a plain ASCII name", bad.to_string_lossy()));
        }
        let first = parts[0].to_string_lossy().into_owned();
        match &name {
            None if first.ends_with(".app") && first.len() > 4 => name = Some(first),
            None => return Err(format!("the archive holds {first}, not an app")),
            Some(n) if *n != first => {
                return Err(format!("the archive holds {n} and {first}: more than one app"))
            }
            Some(_) => {}
        }
        let inner: std::path::PathBuf = parts[1..].iter().collect();
        let key = disk_key(&inner);
        if !seen.insert(key.clone()) && !key.as_os_str().is_empty() {
            return Err(format!("{} is named twice (letter case does not count on a Mac)", path.display()));
        }
        entries.push((path.clone(), key.clone()));
        let kind = e.header().entry_type();
        match kind {
            tar::EntryType::Directory => {}
            _ if parts.len() == 1 => return Err(format!("{} is not a folder", path.display())),
            tar::EntryType::Regular => {}
            tar::EntryType::Symlink => {
                let target = e
                    .link_name()
                    .map_err(|e| e.to_string())?
                    .ok_or("a symlink without a target")?
                    .into_owned();
                let down = !target.as_os_str().is_empty()
                    && target.components().all(|c| match c {
                        Component::Normal(n) => plain_ascii(n),
                        Component::CurDir => true,
                        _ => false,
                    });
                if !down {
                    return Err(format!("{} points outside the app ({})", path.display(), target.display()));
                }
                links.insert(key, disk_key(&target));
            }
            k => return Err(format!("{} is a {k:?}, not a file, folder or symlink", path.display())),
        }
        count += 1;
    }
    for (path, key) in &entries {
        if links.keys().any(|l| key != l && key.starts_with(l)) {
            return Err(format!("{} lies under a symlink", path.display()));
        }
    }
    for (at, _) in &links {
        follow_link(&links, at).map_err(|e| format!("{}/{} {e}", name.as_deref().unwrap_or(""), at.display()))?;
    }
    match name {
        Some(n) if count > 0 => Ok(n),
        _ => Err("the archive is empty".into()),
    }
}

fn plain_ascii(n: &std::ffi::OsStr) -> bool {
    n.to_str().is_some_and(|s| !s.is_empty() && s.bytes().all(|b| (0x20..0x7f).contains(&b)))
}

fn disk_key(p: &std::path::Path) -> std::path::PathBuf {
    p.components()
        .filter_map(|c| match c {
            std::path::Component::Normal(n) => Some(std::path::PathBuf::from(n.to_string_lossy().to_ascii_lowercase())),
            std::path::Component::CurDir => None,
            other => Some(std::path::PathBuf::from(other.as_os_str())),
        })
        .collect()
}

fn follow_link(
    links: &std::collections::HashMap<std::path::PathBuf, std::path::PathBuf>,
    at: &std::path::Path,
) -> Result<(), &'static str> {
    use std::path::Component;
    let mut here: Vec<&std::ffi::OsStr> = at.parent().into_iter().flat_map(|p| p.iter()).collect();
    let mut todo: std::collections::VecDeque<Component> = links[at].components().collect();
    let mut hops = 0;
    while let Some(c) = todo.pop_front() {
        match c {
            Component::Normal(n) => {
                here.push(n);
                let now: std::path::PathBuf = here.iter().collect();
                if let Some(t) = links.get(&now) {
                    hops += 1;
                    if hops > 40 {
                        return Err("goes round a loop of symlinks");
                    }
                    here.pop();
                    for c in t.components().rev() {
                        todo.push_front(c);
                    }
                }
            }
            Component::CurDir => {}
            Component::ParentDir if here.pop().is_some() => {}
            _ => return Err("points outside the app"),
        }
    }
    Ok(())
}

pub fn unpack_like_the_updater(archive: &[u8], into: &std::path::Path) -> Result<(), String> {
    let mut ar = tar::Archive::new(flate2::read::GzDecoder::new(archive));
    for e in ar.entries().map_err(|e| e.to_string())? {
        let mut e = e.map_err(|e| e.to_string())?;
        let collected: std::path::PathBuf = e.path().map_err(|e| e.to_string())?.iter().skip(1).collect();
        let at = into.join(&collected);
        let mut on_the_way = into.to_path_buf();
        for part in collected.parent().into_iter().flat_map(|p| p.iter()) {
            on_the_way.push(part);
            if std::fs::symlink_metadata(&on_the_way).is_ok_and(|m| m.file_type().is_symlink()) {
                return Err(format!("{} lies under a symlink", collected.display()));
            }
        }
        if let Some(parent) = at.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        e.unpack(&at).map_err(|e| format!("{}: {e}", collected.display()))?;
    }
    Ok(())
}

pub fn verify_app(app: &std::path::Path, team: &str, identifier: &str) -> Result<(), String> {
    use std::ffi::OsStr;
    if team.is_empty() {
        return Err("no Team ID to compare with".into());
    }
    let req = update_requirement(team, identifier);
    run_ok(
        "/usr/bin/codesign",
        &[
            OsStr::new("--verify"),
            OsStr::new("--deep"),
            OsStr::new("--strict"),
            OsStr::new("-R"),
            OsStr::new(&req),
            app.as_os_str(),
        ],
    )?;
    run_ok(
        "/usr/sbin/spctl",
        &[
            OsStr::new("-a"),
            OsStr::new("-t"),
            OsStr::new("exec"),
            app.as_os_str(),
        ],
    )?;
    Ok(())
}

pub fn endpoint_override(debug: bool, env: Option<&str>) -> Option<String> {
    match env {
        Some(u) if debug && (u.starts_with("https://") || u.starts_with("http://127.0.0.1")) => {
            Some(u.to_string())
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rel(v: &str, signed: bool) -> MacRelease {
        MacRelease {
            version: v.into(),
            signed,
            dmg_path: None,
            notes: None,
        }
    }

    fn test_key() -> (String, impl Fn(&[u8]) -> String) {
        use base64::Engine;
        use ring::signature::KeyPair;
        let rng = ring::rand::SystemRandom::new();
        let pkcs8 = ring::signature::Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        let kp = ring::signature::Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        let b64 = base64::engine::general_purpose::STANDARD;
        let public = b64.encode(kp.public_key().as_ref());
        (public, move |body: &[u8]| {
            use sha2::Digest;
            let hex: String = sha2::Sha256::digest(body)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
            let msg = format!("baoboo-release-v1\nmac/release.json\n{hex}\n");
            b64.encode(kp.sign(msg.as_bytes()).as_ref()) + "\n"
        })
    }

    const H: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    #[test]
    fn the_embedded_release_key_is_the_cli_one() {
        assert_eq!(
            release_keys(),
            vec!["x+8Kvv0BSF+zHggTOdugkZXVWYkUDhCO0LuaEpCtWz4=".to_string()]
        );
    }

    #[test]
    fn reads_only_a_signed_release_file_of_the_right_format() {
        let (pk, sign) = test_key();
        let keys = vec![pk];
        let ok =
            br#"{"format":"baoboo-mac-release/1","version":"0.3.1","signed":false,"dmg":null}"#;
        assert_eq!(
            parse_mac_release(ok, &sign(ok), &keys),
            Some(rel("0.3.1", false))
        );
        assert_eq!(parse_mac_release(ok, "", &keys), None);
        let (_, other) = test_key();
        assert_eq!(parse_mac_release(ok, &other(ok), &keys), None);
        let edited =
            br#"{"format":"baoboo-mac-release/1","version":"9.3.1","signed":false,"dmg":null}"#;
        assert_eq!(parse_mac_release(edited, &sign(ok), &keys), None);
        assert_eq!(parse_mac_release(ok, &sign(ok), &release_keys()), None);
        for bad in [
            r#"{"format":"other","version":"0.3.1","signed":false}"#,
            r#"{"format":"baoboo-mac-release/1","version":"0.3","signed":false}"#,
            r#"{"format":"baoboo-mac-release/1","version":"0.3.1-beta","signed":false}"#,
            r#"{"format":"baoboo-mac-release/1","version":"0.3.1","signed":"yes"}"#,
            "not json",
        ] {
            assert_eq!(
                parse_mac_release(bad.as_bytes(), &sign(bad.as_bytes()), &keys),
                None,
                "{bad}"
            );
        }
    }

    #[test]
    fn signed_needs_passing_checks_for_the_listed_dmg() {
        let (pk, sign) = test_key();
        let keys = vec![pk];
        let doc = |signed: bool, dmg: &str, checked: &str, spctl: bool, stapler: bool| {
            format!(
                r#"{{"format":"baoboo-mac-release/1","version":"1.0.0","signed":{signed},"dmg":{{"path":"1.0.0/B.dmg","sha256":"{dmg}"}},"checks":{{"dmg_sha256":"{checked}","spctl":{{"ok":{spctl}}},"stapler":{{"ok":{stapler}}}}}}}"#
            )
        };
        let read = |t: String| {
            parse_mac_release(t.as_bytes(), &sign(t.as_bytes()), &keys)
                .unwrap()
                .signed
        };
        assert!(read(doc(true, H, H, true, true)));
        assert!(!read(doc(false, H, H, true, true)));
        assert!(!read(doc(true, H, &H.replace('a', "b"), true, true)));
        assert!(!read(doc(true, H, H, false, true)));
        assert!(!read(doc(true, H, H, true, false)));
        let bare =
            br#"{"format":"baoboo-mac-release/1","version":"1.0.0","signed":true,"dmg":null}"#;
        assert!(!parse_mac_release(bare, &sign(bare), &keys).unwrap().signed);
    }

    #[test]
    fn the_record_counts_only_for_this_app_and_a_safe_address() {
        let app = "/Users/x/Applications/Baoboo.app";
        let r = |base: &str| format!("app={app}\nversion=0.3.0\ncli=no\nbase={base}\n");
        assert_eq!(
            record_base(&r("https://heybaoboo.com/mac/"), app).as_deref(),
            Some("https://heybaoboo.com/mac")
        );
        assert!(record_base(&r("http://127.0.0.1:4000"), app).is_some());
        assert_eq!(record_base(&r("http://evil.example"), app), None);
        assert_eq!(
            record_base(&r("https://heybaoboo.com/mac"), "/Applications/Baoboo.app"),
            None
        );
        assert_eq!(record_base("app=/x\n", "/x"), None);
        assert_eq!(release_url(None), MAC_RELEASE_URL);
        assert_eq!(
            release_url(Some("http://127.0.0.1:4000")),
            "http://127.0.0.1:4000/release.json"
        );
    }

    #[test]
    fn an_unsigned_copy_is_told_whether_there_is_a_newer_version_and_how_to_get_it() {
        let msg = |c: &str, l: Option<&MacRelease>| unsigned_offer(c, l, None).0;
        let m = msg("0.3.0", Some(&rel("0.3.1", false)));
        assert!(
            m.starts_with("Baoboo 0.3.1 is available (you have 0.3.0)."),
            "{m}"
        );
        assert!(m.contains("Choose Copy install command.") && m.contains("Open Terminal, paste the command and press Return to install Baoboo in Applications."));
        assert!(!m.contains("heybaoboo.com/download"));
        assert_eq!(
            msg("0.3.1", Some(&rel("0.3.1", false))),
            "Baoboo is up to date (0.3.1)."
        );
        assert!(msg("0.4.0", Some(&rel("0.3.1", false))).starts_with("Baoboo is up to date"));
        assert!(msg("0.3.0", None).starts_with("Baoboo couldn't check for updates."));
        let dmg = MacRelease {
            dmg_path: Some("0.3.1/Baoboo_0.3.1_universal.dmg".into()),
            ..rel("0.3.1", true)
        };
        for m in [
            msg("0.3.0", Some(&dmg)),
            msg("0.3.0", Some(&rel("0.3.1", true))),
            msg("0.3.0", None),
        ] {
            for w in ["bind", "roster", "daemon", "wake"] {
                assert!(!m.to_lowercase().contains(w), "{w}: {m}");
            }
        }
    }

    #[test]
    fn the_update_notice_says_what_changed_in_one_line() {
        let with = |n: &str| MacRelease { notes: clean_notes(Some(&Value::String(n.into()))), ..rel("1.0.0", false) };
        let (m, _) = unsigned_offer("0.9.0", Some(&with("Answers  keep\nrunning while Baoboo updates.")), None);
        assert!(m.starts_with("Baoboo 1.0.0 is available (you have 0.9.0). Answers keep running while Baoboo updates. Choose"), "{m}");
        let (m, _) = unsigned_offer("0.9.0", Some(&rel("1.0.0", false)), None);
        assert!(m.starts_with("Baoboo 1.0.0 is available (you have 0.9.0). Choose"), "{m}");
        assert_eq!(clean_notes(Some(&Value::String("  ".into()))), None);
        assert_eq!(clean_notes(Some(&Value::String("x".repeat(300)))).unwrap().chars().count(), 120);
        assert_eq!(clean_notes(Some(&Value::Bool(true))), None);
    }

    #[test]
    fn the_update_notice_offers_the_dmg_or_the_command() {
        let dmg = |signed: bool| MacRelease {
            dmg_path: Some("1.0.0/Baoboo_1.0.0_universal.dmg".into()),
            ..rel("1.0.0", signed)
        };
        let (m, b) = unsigned_offer("0.9.0", Some(&dmg(true)), None);
        assert_eq!(
            b,
            Some(UpdateButton::GetBaoboo(
                "https://heybaoboo.com/mac/1.0.0/Baoboo_1.0.0_universal.dmg".into()
            ))
        );
        assert_eq!(b.as_ref().unwrap().label(), "Get Baoboo");
        assert!(m.contains("Choose Get Baoboo to open the download in your browser. Baoboo will quit. When the download finishes, open it and drag Baoboo onto the Applications icon in the window that opens."), "{m}");
        let official = install_command(None).expect("pinned official command");
        assert_eq!(official, OFFICIAL_INSTALL_COMMAND.trim_end());
        let verifier = official.find("/usr/bin/shasum").unwrap();
        let signature = official.find("/usr/bin/perl").unwrap();
        let bootstrap = official.find("/bin/sh install-macos.sh").unwrap();
        assert!(verifier < signature && signature < bootstrap);
        let preview = install_command(Some("https://staging.example.test/mac")).unwrap();
        assert_eq!(preview.matches("https://staging.example.test/mac/").count(), 3);
        for latest in [Some(dmg(false)), Some(rel("1.0.0", true)), None] {
            let (_, b) = unsigned_offer("0.9.0", latest.as_ref(), None);
            assert_eq!(
                b,
                Some(UpdateButton::CopyCommand(official.clone())),
                "{latest:?}"
            );
            assert_eq!(b.unwrap().label(), "Copy install command");
        }
        let (msg, b) = unsigned_offer("0.9.0", Some(&rel("1.0.0", false)), Some("http://127.0.0.1:4000"));
        assert_eq!(b, None);
        assert!(msg.contains(VERIFIED_COMMAND_UNAVAILABLE));
        let (_, b) = unsigned_offer("0.9.0", Some(&dmg(true)), Some("http://127.0.0.1:4000"));
        assert_eq!(
            b,
            Some(UpdateButton::GetBaoboo(
                "http://127.0.0.1:4000/1.0.0/Baoboo_1.0.0_universal.dmg".into()
            ))
        );
        assert_eq!(unsigned_offer("1.0.0", Some(&dmg(true)), None).1, None);
    }

    #[test]
    fn only_a_plain_relative_dmg_path_is_kept() {
        let (pk, sign) = test_key();
        let keys = vec![pk];
        let read = |p: &str| {
            let t = format!(
                r#"{{"format":"baoboo-mac-release/1","version":"1.0.0","signed":false,"dmg":{{"path":"{p}","sha256":"{H}"}}}}"#
            );
            parse_mac_release(t.as_bytes(), &sign(t.as_bytes()), &keys)
                .unwrap()
                .dmg_path
        };
        assert_eq!(
            read("1.0.0/B_1.0.0.dmg").as_deref(),
            Some("1.0.0/B_1.0.0.dmg")
        );
        for bad in [
            "../x.dmg",
            "/abs.dmg",
            "1.0.0//b.dmg",
            "https://evil/x.dmg",
            "1.0.0/b.zip",
            "a b.dmg",
            "?.dmg",
        ] {
            assert_eq!(read(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_team_comes_from_codesign_and_ad_hoc_has_none() {
        assert_eq!(
            team_of("Executable=/A\nIdentifier=com.heybaoboo.desktop\nTeamIdentifier=AB12CD34EF\n")
                .as_deref(),
            Some("AB12CD34EF")
        );
        assert_eq!(team_of("Signature=adhoc\nTeamIdentifier=not set\n"), None);
        assert_eq!(team_of("TeamIdentifier=a\"b\n"), None);
        assert_eq!(team_of(""), None);
        assert_eq!(
            update_requirement("AB12CD34EF", "com.heybaoboo.desktop"),
            "=identifier \"com.heybaoboo.desktop\" and anchor apple generic and certificate leaf[subject.OU] = \"AB12CD34EF\""
        );
    }

    fn sh(program: &str, args: &[&str]) {
        let st = crate::home::command(std::path::Path::new(program))
            .args(args)
            .status()
            .unwrap();
        assert!(st.success(), "{program} {args:?}");
    }

    fn archive_of(dir: &std::path::Path, parent: &std::path::Path, name: &str) -> Vec<u8> {
        let tgz = dir.join("a.tar.gz");
        sh(
            "/usr/bin/tar",
            &[
                "-czf",
                tgz.to_str().unwrap(),
                "-C",
                parent.to_str().unwrap(),
                name,
            ],
        );
        std::fs::read(&tgz).unwrap()
    }

    #[cfg(target_os = "macos")]
    fn leaf_ou(app: &std::path::Path) -> Option<String> {
        let dir = crate::home::guard::temp_dir("leaf-ou");
        std::fs::create_dir_all(&dir).unwrap();
        let prefix = dir.join("c");
        let mut extract = std::ffi::OsString::from("--extract-certificates=");
        extract.push(prefix.as_os_str());
        run_ok("/usr/bin/codesign", &[std::ffi::OsStr::new("-d"), &extract, app.as_os_str()]).unwrap();
        let leaf = dir.join("c0");
        let subject = run_ok(
            "/usr/bin/openssl",
            &[
                std::ffi::OsStr::new("x509"),
                std::ffi::OsStr::new("-inform"),
                std::ffi::OsStr::new("der"),
                std::ffi::OsStr::new("-noout"),
                std::ffi::OsStr::new("-subject"),
                std::ffi::OsStr::new("-in"),
                leaf.as_os_str(),
            ],
        )
        .unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        subject
            .split(|c| c == ',' || c == '/')
            .map(str::trim)
            .find_map(|p| p.strip_prefix("OU=").or_else(|| p.strip_prefix("OU = ")))
            .map(str::to_string)
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_apple_check_accepts_only_the_named_team_and_app() {
        let (app, team, id) = notarised_app()
            .expect("this test needs one notarised Developer ID app (any, under 60 MB) in /Applications");
        assert_eq!(leaf_ou(&app).as_deref(), Some(team.as_str()), "{}", app.display());
        verify_app(&app, &team, &id).unwrap_or_else(|e| panic!("{} ({team}, {id}): {e}", app.display()));
        let e = verify_app(&app, "AB12CD34EF", &id).unwrap_err();
        assert!(e.contains("codesign"), "{e}");
        let e = verify_app(&app, &team, "com.heybaoboo.desktop").unwrap_err();
        assert!(e.contains("codesign"), "{e}");
        assert!(verify_app(&app, "", &id).is_err());

        let calc = std::path::Path::new("/System/Applications/Calculator.app");
        let cid = "com.apple.calculator";
        match leaf_ou(calc) {
            Some(t) => verify_app(calc, &t, cid).unwrap(),
            None => {
                let without_team = format!("=identifier \"{cid}\" and anchor apple generic");
                run_ok(
                    "/usr/bin/codesign",
                    &[
                        std::ffi::OsStr::new("--verify"),
                        std::ffi::OsStr::new("--deep"),
                        std::ffi::OsStr::new("--strict"),
                        std::ffi::OsStr::new("-R"),
                        std::ffi::OsStr::new(&without_team),
                        calc.as_os_str(),
                    ],
                )
                .unwrap();
                for t in ["AB12CD34EF", "Apple Software", "Software Signing"] {
                    let e = verify_app(calc, t, cid).unwrap_err();
                    assert!(e.contains("codesign"), "{t}: {e}");
                }
            }
        }
        assert!(verify_app(calc, "", cid).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn foreign_and_ad_hoc_update_archives_are_refused() {
        let dir = crate::home::guard::temp_dir("dista-update-check");
        let adhoc = dir.join("src/Baoboo.app");
        std::fs::create_dir_all(adhoc.join("Contents/MacOS")).unwrap();
        std::fs::write(
            adhoc.join("Contents/Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.heybaoboo.desktop</string><key>CFBundleExecutable</key><string>baoboo-desktop</string></dict></plist>"#,
        )
        .unwrap();
        std::fs::copy("/usr/bin/true", adhoc.join("Contents/MacOS/baoboo-desktop")).unwrap();
        sh(
            "/usr/bin/codesign",
            &["--force", "--sign", "-", adhoc.to_str().unwrap()],
        );
        sh(
            "/usr/bin/codesign",
            &["--verify", "--deep", "--strict", adhoc.to_str().unwrap()],
        );
        let a = bundle_archive(&adhoc, "Baoboo.app");
        let e = check_update_archive(&a, &dir.join("w1"), "AB12CD34EF", "com.heybaoboo.desktop", "9.9.9", "0.0.1")
            .unwrap_err();
        assert!(e.contains("codesign"), "{e}");
        let e = check_update_archive(&archive_of(&dir, &dir.join("src"), "Baoboo.app"), &dir.join("w1"), "AB12CD34EF", "com.heybaoboo.desktop", "9.9.9", "0.0.1")
            .unwrap_err();
        assert!(e.contains("._Baoboo.app"), "{e}");
        assert!(!dir.join("w1").exists(), "the work folder is removed");
        let e = verify_app(&adhoc, "not set", "com.heybaoboo.desktop").unwrap_err();
        assert!(e.contains("codesign"), "{e}");

        let c = bundle_archive(std::path::Path::new("/System/Applications/Calculator.app"), "Calculator.app");
        for (team, id) in [
            ("AB12CD34EF", "com.heybaoboo.desktop"),
            ("Apple Software", "com.apple.calculator"),
        ] {
            assert!(
                check_update_archive(&c, &dir.join("w2"), team, id, "9.9.9", "0.0.1").is_err(),
                "{team}"
            );
            assert!(!dir.join("w2").exists());
        }

        let two = raw_archive(&[("A.app/", tar::EntryType::Directory, ""), ("B.app/", tar::EntryType::Directory, "")]);
        let e = check_update_archive(&two, &dir.join("w5"), "X", "y", "9.9.9", "0.0.1")
            .unwrap_err();
        assert!(e.contains("more than one app"), "{e}");
        assert!(check_update_archive(b"not a tar", &dir.join("w6"), "X", "y", "9.9.9", "0.0.1").is_err());
        assert!(check_update_archive(&c, &dir.join("w7"), "", "com.apple.calculator", "9.9.9", "0.0.1").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_buttons_open_or_copy_and_quit_only_when_that_worked() {
        let dmg = UpdateButton::GetBaoboo("https://heybaoboo.com/mac/Baoboo.dmg".into());
        let cmd = UpdateButton::CopyCommand(install_command(None).unwrap());
        let (mut opened, mut copied) = (Vec::new(), Vec::new());
        assert!(press(&dmg, |u| { opened.push(u.to_string()); Ok(()) }, |c| { copied.push(c.to_string()); Ok(()) }).is_ok());
        assert_eq!((opened.as_slice(), copied.len()), (&["https://heybaoboo.com/mac/Baoboo.dmg".to_string()][..], 0));
        opened.clear();
        assert!(press(&cmd, |u| { opened.push(u.to_string()); Ok(()) }, |c| { copied.push(c.to_string()); Ok(()) }).is_ok());
        assert_eq!((opened.len(), copied.as_slice()), (0, &[install_command(None).unwrap()][..]));
        assert_eq!(press(&cmd, |_| Ok(()), |_| Err("pbcopy failed".into())), Err("pbcopy failed".to_string()));
        assert!(press_failed(&cmd).contains(&install_command(None).unwrap()) && press_failed(&cmd).contains("paste it into Terminal"));
        assert!(press_failed(&dmg).contains("https://heybaoboo.com/mac/Baoboo.dmg") && press_failed(&dmg).contains("in your browser"));
        let dir = crate::home::guard::temp_dir("dista-copy");
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join("clip");
        copy_with(std::path::Path::new("/usr/bin/tee"), &[out.to_str().unwrap()], &install_command(None).unwrap()).unwrap();
        assert_eq!(std::fs::read_to_string(&out).unwrap(), install_command(None).unwrap());
        assert!(copy_with(std::path::Path::new("/usr/bin/false"), &[], "x").is_err());
        assert!(copy_with(&dir.join("none"), &[], "x").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_refused_update_names_a_next_step_that_exists() {
        let dmg = |v: &str, signed: bool| MacRelease {
            dmg_path: Some(format!("{v}/Baoboo-{v}-mac-universal.dmg")),
            ..rel(v, signed)
        };
        for earlier in [false, true] {
            let (m, b) = refused_offer("1.1.0", earlier, "1.0.0", Some(&dmg("1.1.0", true)), None);
            assert_eq!(
                b,
                Some(UpdateButton::GetBaoboo("https://heybaoboo.com/mac/1.1.0/Baoboo-1.1.0-mac-universal.dmg".into()))
            );
            assert!(m.contains("skipped") && m.contains("Choose Get Baoboo"), "{m}");
            assert!(m.contains("drag Baoboo onto the Applications icon in the window that opens"), "{m}");
            let head = if earlier {
                "Baoboo couldn't verify version 1.1.0 earlier and skipped the update."
            } else {
                "Baoboo couldn't verify the update and skipped it."
            };
            assert!(m.starts_with(head), "{m}");
            for latest in [Some(dmg("1.1.0", false)), Some(rel("1.1.0", true)), Some(dmg("1.0.0", true)), None] {
                let (m, b) = refused_offer("1.1.0", earlier, "1.0.0", latest.as_ref(), None);
                assert_eq!(b, None, "{latest:?}");
                assert!(m.contains("Choose Check for Updates again later"), "{m}");
                assert!(m.starts_with(head), "{m}");
            }
            for latest in [Some(dmg("1.1.0", true)), None] {
                let m = refused_offer("1.1.0", earlier, "1.0.0", latest.as_ref(), None).0;
                assert!(!m.contains("heybaoboo.com") && !m.contains("download Baoboo from"), "no download page: {m}");
                for w in ["bind", "roster", "daemon", "wake"] {
                    assert!(!m.to_lowercase().contains(w), "{w}: {m}");
                }
            }
        }
        let (_, b) = refused_offer("1.1.0", false, "1.0.0", Some(&dmg("1.1.0", true)), Some("http://127.0.0.1:4000"));
        assert_eq!(b, Some(UpdateButton::GetBaoboo("http://127.0.0.1:4000/1.1.0/Baoboo-1.1.0-mac-universal.dmg".into())));
    }

    fn bundle_archive(src: &std::path::Path, name: &str) -> Vec<u8> {
        let mut b = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default()));
        b.follow_symlinks(false);
        b.append_dir_all(name, src).unwrap();
        b.into_inner().unwrap().finish().unwrap()
    }

    fn raw_archive(entries: &[(&str, tar::EntryType, &str)]) -> Vec<u8> {
        let mut b = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default()));
        for (path, kind, data) in entries {
            let mut h = tar::Header::new_gnu();
            let name = &mut h.as_old_mut().name;
            name[..path.len()].copy_from_slice(path.as_bytes());
            h.set_entry_type(*kind);
            h.set_mode(if *kind == tar::EntryType::Directory { 0o755 } else { 0o644 });
            if *kind == tar::EntryType::Symlink || *kind == tar::EntryType::Link {
                assert!(data.len() <= 100, "a link target in a test archive fits tar's 100-byte field: {data}");
                h.as_old_mut().linkname[..data.len()].copy_from_slice(data.as_bytes());
                h.set_size(0);
                h.set_cksum();
                b.append(&h, std::io::empty()).unwrap();
            } else {
                let body = if *kind == tar::EntryType::Regular { data.as_bytes() } else { &[][..] };
                h.set_size(body.len() as u64);
                h.set_cksum();
                b.append(&h, body).unwrap();
            }
        }
        b.into_inner().unwrap().finish().unwrap()
    }

    fn tree(root: &std::path::Path) -> std::collections::BTreeMap<String, (char, u32, Vec<u8>)> {
        use std::os::unix::fs::PermissionsExt;
        let mut out = std::collections::BTreeMap::new();
        let mut todo = vec![root.to_path_buf()];
        while let Some(d) = todo.pop() {
            for e in std::fs::read_dir(&d).unwrap().flatten() {
                let p = e.path();
                let m = std::fs::symlink_metadata(&p).unwrap();
                let rel = p.strip_prefix(root).unwrap().to_string_lossy().into_owned();
                let mode = m.permissions().mode() & 0o7777;
                if m.file_type().is_symlink() {
                    let t = std::fs::read_link(&p).unwrap();
                    out.insert(rel, ('l', 0, t.to_string_lossy().into_owned().into_bytes()));
                } else if m.is_dir() {
                    out.insert(rel, ('d', mode, Vec::new()));
                    todo.push(p);
                } else {
                    out.insert(rel, ('f', mode, std::fs::read(&p).unwrap()));
                }
            }
        }
        out
    }

    fn install_with_the_updater(dir: &std::path::Path, archive: &[u8], app: &std::path::Path) -> Result<(), String> {
        install_signed_as(dir, archive, app, Some("9.9.9"), None)
    }

    fn install_signed_as(
        dir: &std::path::Path,
        archive: &[u8],
        app: &std::path::Path,
        signed_as: Option<&str>,
        require: Option<bool>,
    ) -> Result<(), String> {
        use std::io::{Read, Write};
        use tauri_plugin_updater::UpdaterExt;
        let cli = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../node_modules/.bin/tauri");
        let keys = dir.join("keys");
        std::fs::create_dir_all(&keys).unwrap();
        let key = keys.join("throwaway.key");
        if !key.exists() {
            sh(cli.to_str().unwrap(), &["signer", "generate", "--ci", "-p", "pw", "-f", "-w", key.to_str().unwrap()]);
        }
        let pubkey = std::fs::read_to_string(keys.join("throwaway.key.pub")).unwrap();
        let tgz = keys.join("Baoboo.app.tar.gz");
        std::fs::write(&tgz, archive).unwrap();
        let mut args = vec!["signer", "sign", "-f", key.to_str().unwrap(), "-p", "pw"];
        if let Some(v) = signed_as {
            args.extend(["--app-version", v]);
        }
        args.push(tgz.to_str().unwrap());
        sh(cli.to_str().unwrap(), &args);
        let shipped: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let require = require.unwrap_or(shipped["plugins"]["updater"]["requireSignedVersion"] == json!(true));
        let sig = std::fs::read_to_string(keys.join("Baoboo.app.tar.gz.sig")).unwrap();
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let url = format!("http://127.0.0.1:{port}/Baoboo.app.tar.gz");
        let platform = serde_json::json!({ "url": url, "signature": sig });
        let latest = serde_json::json!({ "version": "9.9.9", "platforms": { "darwin-aarch64": platform, "darwin-x86_64": platform } }).to_string();
        let body = archive.to_vec();
        let srv = std::thread::spawn(move || {
            for b in [latest.into_bytes(), body] {
                let (mut s, _) = l.accept().unwrap();
                let mut buf = [0u8; 4096];
                let _ = s.read(&mut buf).unwrap();
                let _ = s.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", b.len()).as_bytes());
                let _ = s.write_all(&b);
            }
        });
        let mut ctx = tauri::test::mock_context(tauri::test::noop_assets());
        ctx.config_mut().plugins.0.insert("updater".into(), serde_json::json!({ "pubkey": pubkey, "dangerousInsecureTransportProtocol": true, "requireSignedVersion": require }));
        let t = tauri::test::mock_builder().plugin(tauri_plugin_updater::Builder::new().build()).build(ctx).unwrap();
        let exe = app.join("Contents/MacOS/baoboo-desktop");
        let r = tauri::async_runtime::block_on(async {
            let u = t
                .handle()
                .updater_builder()
                .executable_path(&exe)
                .endpoints(vec![format!("http://127.0.0.1:{port}/latest.json").parse().unwrap()])
                .map_err(|e| e.to_string())?
                .build()
                .map_err(|e| e.to_string())?
                .check()
                .await
                .map_err(|e| e.to_string())?
                .ok_or("no update announced")?;
            let bytes = u.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
            u.install(&bytes).map_err(|e| e.to_string())
        });
        srv.join().unwrap();
        r
    }

    fn old_app(app: &std::path::Path) {
        std::fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        std::fs::write(app.join("Contents/MacOS/baoboo-desktop"), b"old").unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_checked_folder_is_the_folder_the_updater_installs() {
        use std::os::unix::fs::PermissionsExt;
        let dir = crate::home::guard::temp_dir("dista-f2");
        let src = dir.join("src/Baoboo.app");
        let fw = src.join("Contents/Frameworks/F.framework");
        std::fs::create_dir_all(fw.join("Versions/A")).unwrap();
        std::fs::create_dir_all(src.join("Contents/MacOS")).unwrap();
        std::fs::create_dir_all(src.join("Contents/Resources/a/b")).unwrap();
        std::fs::write(src.join("Contents/Info.plist"), b"<plist/>").unwrap();
        std::fs::write(src.join("Contents/MacOS/baoboo-desktop"), b"new").unwrap();
        std::fs::set_permissions(src.join("Contents/MacOS/baoboo-desktop"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(src.join("Contents/Resources/a/b/c.txt"), b"c").unwrap();
        std::fs::write(fw.join("Versions/A/F"), b"f").unwrap();
        std::os::unix::fs::symlink("A", fw.join("Versions/Current")).unwrap();
        std::os::unix::fs::symlink("Versions/Current/F", fw.join("F")).unwrap();
        let archive = bundle_archive(&src, "Baoboo.app");
        assert_eq!(archive_app_name(&archive).unwrap(), "Baoboo.app");
        let checked = dir.join("checked/Baoboo.app");
        std::fs::create_dir_all(&checked).unwrap();
        unpack_like_the_updater(&archive, &checked).unwrap();
        std::fs::set_permissions(&checked, std::fs::Permissions::from_mode(0o755)).unwrap();
        let installed = dir.join("installed/Baoboo.app");
        old_app(&installed);
        let before = folder_id(&installed).unwrap();
        let record = dir.join("Baoboo.installed");
        std::fs::write(&record, format!("app={}\nbase=https://x\nid={before}\n", installed.display())).unwrap();
        install_with_the_updater(&dir, &archive, &installed).unwrap();
        let after = folder_id(&installed).unwrap();
        assert_ne!(before, after);
        assert_eq!(follow_update(&record, installed.to_str().unwrap(), &before, &after), Ok(true));
        assert!(std::fs::read_to_string(&record).unwrap().ends_with(&format!("\nid={after}\n")));
        let (a, b) = (tree(&checked), tree(&installed));
        assert!(a.len() >= 10, "{a:?}");
        assert_eq!(a, b);
        assert_eq!(
            std::fs::symlink_metadata(&installed).unwrap().permissions().mode() & 0o7777,
            std::fs::symlink_metadata(&checked).unwrap().permissions().mode() & 0o7777
        );
        assert_eq!(std::fs::read(installed.join("Contents/MacOS/baoboo-desktop")).unwrap(), b"new");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_updater_refuses_a_signature_not_bound_to_the_announced_version() {
        let dir = crate::home::guard::temp_dir("scratch-signed-version");
        std::fs::create_dir_all(dir.join("src/Baoboo.app/Contents/MacOS")).unwrap();
        std::fs::write(dir.join("src/Baoboo.app/Contents/MacOS/baoboo-desktop"), b"new").unwrap();
        let archive = bundle_archive(&dir.join("src/Baoboo.app"), "Baoboo.app");
        let installed = dir.join("i/Baoboo.app");
        old_app(&installed);
        let e = install_signed_as(&dir, &archive, &installed, None, None).unwrap_err();
        assert!(e.to_lowercase().contains("version"), "{e}");
        let e = install_signed_as(&dir, &archive, &installed, Some("0.1.0"), None).unwrap_err();
        assert!(e.contains("0.1.0"), "{e}");
        assert_eq!(std::fs::read(installed.join("Contents/MacOS/baoboo-desktop")).unwrap(), b"old");
        install_signed_as(&dir, &archive, &installed, None, Some(false)).unwrap();
        assert_eq!(std::fs::read(installed.join("Contents/MacOS/baoboo-desktop")).unwrap(), b"new");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn archives_the_updater_would_install_differently_are_refused() {
        use tar::EntryType::{Directory as D, Link as H, Regular as F, Symlink as L};
        let dir = crate::home::guard::temp_dir("dista-f2-bad");
        std::fs::create_dir_all(&dir).unwrap();
        let two = raw_archive(&[
            ("Baoboo.app/", D, ""),
            ("Baoboo.app/Contents/a", F, "a"),
            ("Other.app/", D, ""),
            ("Other.app/Contents/b", F, "b"),
        ]);
        let installed = dir.join("installed/Baoboo.app");
        old_app(&installed);
        install_with_the_updater(&dir, &two, &installed).unwrap();
        assert!(installed.join("Contents/a").is_file() && installed.join("Contents/b").is_file(), "merged");
        let e = archive_app_name(&two).unwrap_err();
        assert!(e.contains("more than one app"), "{e}");
        let tag = format!("dista-escaped-{}", std::process::id());
        let up = raw_archive(&[("Baoboo.app/", D, ""), (&format!("Baoboo.app/../{tag}"), F, "x")]);
        let installed2 = dir.join("installed2/Baoboo.app");
        old_app(&installed2);
        let _ = install_with_the_updater(&dir, &up, &installed2);
        let outside = crate::home::guard::temp_dir("x").parent().unwrap().join(&tag);
        let escaped = outside.exists();
        let _ = std::fs::remove_file(&outside);
        assert!(escaped, "the updater writes a `..` entry outside the app");
        assert!(archive_app_name(&up).unwrap_err().contains("not a plain path"));
        for (bad, why) in [
            (raw_archive(&[("./Baoboo.app/", D, "")]), "not a plain path"),
            (raw_archive(&[("/Baoboo.app/", D, "")]), "not a plain path"),
            (raw_archive(&[("Baoboo.app/", D, ""), ("Baoboo.app/l", L, "../../x")]), "points outside"),
            (raw_archive(&[("Baoboo.app/", D, ""), ("Baoboo.app/l", L, "/Users")]), "points outside"),
            (raw_archive(&[("Baoboo.app/", D, ""), ("Baoboo.app/l", L, "a"), ("Baoboo.app/l/f", F, "x")]), "under a symlink"),
            (raw_archive(&[("Baoboo.app/", D, ""), ("Baoboo.app/h", H, "Baoboo.app/x")]), "not a file, folder or symlink"),
            (raw_archive(&[("Baoboo.app", F, "x")]), "not a folder"),
            (raw_archive(&[("Baoboo/", D, "")]), "not an app"),
            (raw_archive(&[]), "empty"),
        ] {
            let e = archive_app_name(&bad).unwrap_err();
            assert!(e.contains(why), "{why}: {e}");
            assert!(check_update_archive(&bad, &dir.join("w"), "AB12CD34EF", "com.heybaoboo.desktop", "9.9.9", "0.0.1").is_err());
            assert!(!dir.join("w").exists());
        }
        let up = ("Baoboo.app/Contents/MacOS/up", L, "..");
        let esc = ("Baoboo.app/Contents/esc", L, "MacOS/up/../..");
        for chain in [
            raw_archive(&[("Baoboo.app/", D, ""), ("Baoboo.app/Contents/MacOS/", D, ""), up, esc]),
            raw_archive(&[("Baoboo.app/", D, ""), ("Baoboo.app/Contents/MacOS/", D, ""), esc, up]),
            raw_archive(&[("Baoboo.app/", D, ""), ("Baoboo.app/x/a", L, ".."), ("Baoboo.app/b", L, "x/a/..")]),
        ] {
            let e = archive_app_name(&chain).unwrap_err();
            assert!(e.contains("points outside the app"), "{e}");
        }
        let chain = raw_archive(&[("Baoboo.app/", D, ""), ("Baoboo.app/Contents/MacOS/", D, ""), up, esc]);
        let installed3 = dir.join("installed3/Baoboo.app");
        old_app(&installed3);
        install_with_the_updater(&dir, &chain, &installed3).unwrap();
        let led = std::fs::canonicalize(installed3.join("Contents/esc")).unwrap();
        assert_eq!(led, std::fs::canonicalize(dir.join("installed3")).unwrap(), "above the installed app");
        assert!(archive_app_name(&raw_archive(&[("Baoboo.app/", D, ""), ("Baoboo.app/a/l", L, "../b")])).is_err());
        assert!(archive_app_name(&raw_archive(&[("Baoboo.app/", D, ""), ("Baoboo.app/a/l", L, "b")])).is_ok());
        let fw = "Baoboo.app/Contents/Frameworks/F.framework";
        assert!(archive_app_name(&raw_archive(&[
            ("Baoboo.app/", D, ""),
            (&format!("{fw}/Versions/A/Resources/"), D, ""),
            (&format!("{fw}/Versions/Current"), L, "A"),
            (&format!("{fw}/Resources"), L, "Versions/Current/Resources"),
            (&format!("{fw}/F"), L, "Versions/Current/F"),
        ]))
        .is_ok());
        let e = archive_app_name(&raw_archive(&[("Baoboo.app/", D, ""), ("Baoboo.app/a", L, "b"), ("Baoboo.app/b", L, "a")])).unwrap_err();
        assert!(e.contains("a loop of symlinks"), "{e}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn letter_case_and_upward_links_cannot_lead_out_of_the_app() {
        use tar::EntryType::{Directory as D, Regular as F, Symlink as L};
        for (bad, why) in [
            (raw_archive(&[("Evil.app/", D, ""), ("Evil.app/Contents/D", L, ".."), ("Evil.app/Contents/c", L, "d/../..")]), "points outside"),
            (raw_archive(&[("Evil.app/", D, ""), ("Evil.app/Contents/c", L, "d/../.."), ("Evil.app/Contents/D", L, "..")]), "points outside"),
            (raw_archive(&[("Evil.app/", D, ""), ("Evil.app/Contents/l", L, "..")]), "points outside"),
            (raw_archive(&[("Evil.app/", D, ""), ("Evil.app/Contents/l", L, "a/../b")]), "points outside"),
            (raw_archive(&[("Evil.app/", D, ""), ("Evil.app/Contents/l", L, "/Applications")]), "points outside"),
            (raw_archive(&[("Evil.app/", D, ""), ("Evil.app/Contents/D", L, "x"), ("Evil.app/Contents/d/f", F, "x")]), "under a symlink"),
            (raw_archive(&[("Evil.app/", D, ""), ("Evil.app/Contents/d/f", F, "x"), ("Evil.app/Contents/D", L, "x")]), "under a symlink"),
            (raw_archive(&[("Evil.app/", D, ""), ("Evil.app/Contents/D/", D, ""), ("Evil.app/Contents/d", L, "x")]), "named twice"),
            (raw_archive(&[("Evil.app/", D, ""), ("Evil.app/Contents/A", F, "1"), ("Evil.app/Contents/a", F, "2")]), "named twice"),
            (raw_archive(&[("Evil.app/", D, ""), ("Evil.app/Contents/caf\u{e9}", F, "x")]), "plain ASCII"),
            (raw_archive(&[("Evil.app/", D, ""), ("Evil.app/Contents/l", L, "cafe\u{301}")]), "points outside"),
        ] {
            let e = archive_app_name(&bad).unwrap_err();
            assert!(e.contains(why), "{why}: {e}");
        }
        let ok = raw_archive(&[("Baoboo.app/", D, ""), ("Baoboo.app/Contents/Versions/A/", D, ""), ("Baoboo.app/Contents/Current", L, "Versions/A")]);
        assert_eq!(archive_app_name(&ok).unwrap(), "Baoboo.app");
    }

    #[test]
    fn the_check_never_writes_through_a_link() {
        use tar::EntryType::{Directory as D, Regular as F, Symlink as L};
        let dir = crate::home::guard::temp_dir("scratch-unpack");
        let outside = dir.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        let into = dir.join("Evil.app");
        std::fs::create_dir_all(&into).unwrap();
        let ar = raw_archive(&[("Evil.app/", D, ""), ("Evil.app/l", L, "../outside"), ("Evil.app/l/f", F, "x")]);
        let e = unpack_like_the_updater(&ar, &into).unwrap_err();
        assert!(e.contains("under a symlink"), "{e}");
        assert!(!outside.join("f").exists(), "written through the link");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn release_archive(dir: &std::path::Path, parent: &std::path::Path, name: &str) -> Vec<u8> {
        let mut paths = vec![name.to_string()];
        let mut todo = vec![parent.join(name)];
        while let Some(d) = todo.pop() {
            for e in std::fs::read_dir(&d).unwrap().flatten() {
                let p = e.path();
                paths.push(p.strip_prefix(parent).unwrap().to_string_lossy().into_owned());
                if std::fs::symlink_metadata(&p).unwrap().is_dir() {
                    todo.push(p);
                }
            }
        }
        paths[1..].sort();
        let list = dir.join("list");
        std::fs::write(&list, paths.join("\n") + "\n").unwrap();
        let out = dir.join("release.tar.gz");
        sh(
            "/usr/bin/tar",
            &[
                "--format", "ustar", "--no-recursion", "--no-xattrs", "--no-acls", "--no-fflags", "--no-mac-metadata",
                "--uid", "0", "--gid", "0", "--uname", "", "--gname", "", "--options", "gzip:!timestamp",
                "-czf", out.to_str().unwrap(), "-C", parent.to_str().unwrap(), "-T", list.to_str().unwrap(),
            ],
        );
        std::fs::read(&out).unwrap()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_release_archive_format_passes_the_check() {
        let dir = crate::home::guard::temp_dir("dista-f2-release");
        let src = dir.join("src/Baoboo.app");
        let deep = src.join("Contents/Resources/sidecar/node_modules/@scope/a-package-with-a-long-name/dist/esm/internal/helpers");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::create_dir_all(src.join("Contents/MacOS")).unwrap();
        std::fs::write(deep.join("a-file-whose-path-is-longer-than-one-hundred-bytes-in-all.mjs"), b"x").unwrap();
        std::fs::write(src.join("Contents/MacOS/baoboo-desktop"), b"x").unwrap();
        let a = release_archive(&dir, &dir.join("src"), "Baoboo.app");
        assert_eq!(archive_app_name(&a).unwrap(), "Baoboo.app");
        let mine = dir.join("mine/Baoboo.app");
        std::fs::create_dir_all(&mine).unwrap();
        unpack_like_the_updater(&a, &mine).unwrap();
        let theirs = dir.join("theirs");
        std::fs::create_dir_all(&theirs).unwrap();
        std::fs::write(dir.join("r.tgz"), &a).unwrap();
        sh("/usr/bin/tar", &["-xzf", dir.join("r.tgz").to_str().unwrap(), "-C", theirs.to_str().unwrap()]);
        let t = tree(&mine);
        assert!(t.keys().any(|k| k.len() > 100), "{t:?}");
        assert_eq!(t, tree(&theirs.join("Baoboo.app")));
        let (app, team, id) = notarised_app().expect("this test needs one notarised Developer ID app (any, under 60 MB) in /Applications");
        let name = app.file_name().unwrap().to_string_lossy().into_owned();
        let r = release_archive(&dir, app.parent().unwrap(), &name);
        check_update_archive(&r, &dir.join("w"), &team, &id, &short_version(&app), "0.0.1").unwrap_or_else(|e| panic!("{}: {e}", app.display()));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn short_version(app: &std::path::Path) -> String {
        plist::Value::from_file(app.join("Contents/Info.plist"))
            .ok()
            .and_then(|v| v.as_dictionary()?.get("CFBundleShortVersionString")?.as_string().map(str::to_string))
            .unwrap_or_default()
    }

    fn notarised_app() -> Option<(std::path::PathBuf, String, String)> {
        let size = |p: &std::path::Path| -> u64 {
            let mut n = 0;
            let mut todo = vec![p.to_path_buf()];
            while let Some(d) = todo.pop() {
                for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
                    match e.metadata() {
                        Ok(m) if m.is_dir() => todo.push(e.path()),
                        Ok(m) => n += m.len(),
                        _ => {}
                    }
                }
            }
            n
        };
        let mut found: Vec<(u64, std::path::PathBuf, String, String)> = Vec::new();
        for e in std::fs::read_dir("/Applications").ok()?.flatten() {
            let app = e.path();
            if app.extension().map_or(true, |x| x != "app") {
                continue;
            }
            if version_parts(&short_version(&app)).is_none() {
                continue;
            }
            let n = size(&app);
            if n > 60 << 20 {
                continue;
            }
            let Ok(dv) = crate::home::command(std::path::Path::new("/usr/bin/codesign")).arg("-dv").arg(&app).output() else {
                continue;
            };
            let dv = String::from_utf8_lossy(&dv.stderr).into_owned();
            let (Some(team), Some(id)) = (team_of(&dv), dv.lines().find_map(|l| l.strip_prefix("Identifier=")).map(str::to_string)) else {
                continue;
            };
            let gk = run_ok("/usr/sbin/spctl", &[std::ffi::OsStr::new("-a"), std::ffi::OsStr::new("-vv"), std::ffi::OsStr::new("-t"), std::ffi::OsStr::new("exec"), app.as_os_str()]);
            if gk.is_ok_and(|t| t.contains("source=Notarized Developer ID")) {
                found.push((n, app, team, id));
            }
        }
        found.sort();
        found.into_iter().next().map(|(_, a, t, i)| (a, t, i))
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_notarised_developer_id_update_passes_for_its_own_team_and_id_only() {
        let (app, team, id) = notarised_app()
            .expect("this test needs one notarised Developer ID app (any, under 60 MB) in /Applications");
        let name = app.file_name().unwrap().to_string_lossy().into_owned();
        let archive = bundle_archive(&app, &name);
        let dir = crate::home::guard::temp_dir("dista-f3");
        std::fs::create_dir_all(&dir).unwrap();
        let v = short_version(&app);
        check_update_archive(&archive, &dir.join("w"), &team, &id, &v, "0.0.1")
            .unwrap_or_else(|e| panic!("{} ({team}, {id}): {e}", app.display()));
        assert!(!dir.join("w").exists());
        let e = check_update_archive(&archive, &dir.join("w"), &team, &id, "999.0.0", "0.0.1").unwrap_err();
        assert!(e.contains("not the announced 999.0.0"), "{e}");
        let e = check_update_archive(&archive, &dir.join("w"), &team, &id, &v, &v).unwrap_err();
        assert!(e.contains("is not newer than this copy"), "{e}");
        let e = check_update_archive(&archive, &dir.join("w"), &team, &id, &v, "999.0.0").unwrap_err();
        assert!(e.contains("is not newer than this copy"), "{e}");
        assert!(!dir.join("w").exists());
        let e = check_update_archive(&archive, &dir.join("w"), "AB12CD34EF", &id, &v, "0.0.1").unwrap_err();
        assert!(e.contains("codesign"), "{e}");
        let e = check_update_archive(&archive, &dir.join("w"), &team, "com.heybaoboo.desktop", &v, "0.0.1").unwrap_err();
        assert!(e.contains("codesign"), "{e}");
        let calc = bundle_archive(std::path::Path::new("/System/Applications/Calculator.app"), "Calculator.app");
        let e = check_update_archive(&calc, &dir.join("w"), "Apple Software", "com.apple.calculator", "99.0.0", "0.0.1").unwrap_err();
        assert!(e.contains("resource envelope is obsolete"), "{e}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn fetches_the_release_file_from_a_server() {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let (pk, sign) = test_key();
        let keys = vec![pk];
        let v1 =
            r#"{"format":"baoboo-mac-release/1","version":"0.3.0","signed":false}"#.to_string();
        let v2 =
            r#"{"format":"baoboo-mac-release/1","version":"0.3.1","signed":false}"#.to_string();
        let big = "x".repeat(70 * 1024);
        let answers = vec![
            ("/mac/release.json", v1.clone()),
            ("/mac/release.json.sig", sign(v1.as_bytes())),
            ("/mac/release.json", v2.clone()),
            ("/mac/release.json.sig", sign(v2.as_bytes())),
            ("/mac/release.json", big),
        ];
        let srv = std::thread::spawn(move || {
            for (want, b) in answers {
                let (mut s, _) = l.accept().unwrap();
                let mut buf = [0u8; 2048];
                let n = s.read(&mut buf).unwrap();
                assert!(String::from_utf8_lossy(&buf[..n]).starts_with(&format!("GET {want} ")));
                let _ = s.write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{b}",
                        b.len()
                    )
                    .as_bytes(),
                );
            }
        });
        let url = release_url(Some(&format!("http://127.0.0.1:{port}/mac")));
        let c = crate::files::client();
        let get = || tauri::async_runtime::block_on(fetch_mac_release(&c, &url, &keys));
        let a = get();
        assert_eq!(
            unsigned_offer("0.3.0", a.as_ref(), None).0,
            "Baoboo is up to date (0.3.0)."
        );
        let b = get();
        assert!(unsigned_offer("0.3.0", b.as_ref(), None)
            .0
            .starts_with("Baoboo 0.3.1 is available"));
        assert_eq!(get(), None);
        srv.join().unwrap();
    }

    #[test]
    fn a_release_not_signed_yet_is_waited_for() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let srv = std::thread::spawn(move || {
            for _ in 0..3 {
                let (mut s, _) = listener.accept().unwrap();
                let mut buf = [0u8; 2048];
                let _ = s.read(&mut buf);
                let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            }
        });
        let url = release_url(Some(&format!("http://127.0.0.1:{port}/mac")));
        let c = crate::files::client();
        let started = std::time::Instant::now();
        let got = tauri::async_runtime::block_on(fetch_mac_release_patient(&c, &url, &[], &[20, 20]));
        assert_eq!(got, None);
        assert!(started.elapsed() >= std::time::Duration::from_millis(40), "it waited between the tries");
        srv.join().unwrap();
    }

    #[test]
    fn a_signature_that_comes_a_moment_later_is_accepted() {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let (pk, sign) = test_key();
        let keys = vec![pk];
        let v = r#"{"format":"baoboo-mac-release/1","version":"0.3.1","signed":false}"#.to_string();
        let answers = vec![
            (200, v.clone()),
            (404, String::new()),
            (200, v.clone()),
            (200, sign(v.as_bytes())),
        ];
        let srv = std::thread::spawn(move || {
            for (code, b) in answers {
                let (mut s, _) = l.accept().unwrap();
                let mut buf = [0u8; 2048];
                let _ = s.read(&mut buf);
                let status = if code == 200 { "200 OK" } else { "404 Not Found" };
                let _ = s.write_all(
                    format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{b}", b.len())
                        .as_bytes(),
                );
            }
        });
        let url = release_url(Some(&format!("http://127.0.0.1:{port}/mac")));
        let c = crate::files::client();
        let got = tauri::async_runtime::block_on(fetch_mac_release_patient(&c, &url, &keys, &[20, 20]));
        assert_eq!(got.map(|r| r.version), Some("0.3.1".to_string()));
        srv.join().unwrap();
    }

    #[test]
    fn the_update_inside_must_be_the_announced_newer_version() {
        let dir = crate::home::guard::temp_dir("scratch-version");
        let app = dir.join("Baoboo.app");
        std::fs::create_dir_all(app.join("Contents")).unwrap();
        let info = |v: &str| {
            std::fs::write(
                app.join("Contents/Info.plist"),
                format!(r#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>{v}</string><key>CFBundleVersion</key><string>{v}</string></dict></plist>"#),
            )
            .unwrap()
        };
        info("0.4.0");
        assert_eq!(bundle_version_ok(&app, "0.4.0", "0.3.0"), Ok(()));
        assert_eq!(bundle_version_ok(&app, "v0.4.0", "0.3.9"), Ok(()));
        info("0.2.0");
        assert_eq!(bundle_version_ok(&app, "0.9.0", "0.3.0").unwrap_err(), "the update is version 0.2.0, not the announced 0.9.0");
        assert!(bundle_version_ok(&app, "0.2.0", "0.3.0").unwrap_err().contains("not newer"));
        assert!(bundle_version_ok(&app, "0.2.0", "0.2.0").unwrap_err().contains("not newer"));
        assert!(bundle_version_ok(&app, "0.2.0", "0.10.0").unwrap_err().contains("not newer"));
        info("banana");
        assert!(bundle_version_ok(&app, "banana", "0.1.0").is_err());
        std::fs::remove_file(app.join("Contents/Info.plist")).unwrap();
        assert!(bundle_version_ok(&app, "0.4.0", "0.3.0").unwrap_err().contains("Info.plist"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_shipped_updater_requires_a_signed_version() {
        let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let up = &conf["plugins"]["updater"];
        assert_eq!(up["requireSignedVersion"], json!(true));
        assert!(up.get("allowDowngrades").is_none());
        let mut weak = up.clone();
        weak.as_object_mut().unwrap().remove("requireSignedVersion");
        assert!(config_problem(Some(&weak)).is_some());
        let mut down = up.clone();
        down["allowDowngrades"] = json!(true);
        assert!(config_problem(Some(&down)).is_some());
        assert_eq!(config_problem(Some(up)), None);
    }

    #[test]
    fn placeholder_key_means_no_updates() {
        assert!(config_problem(None).is_some());
        assert!(config_problem(Some(
            &json!({"pubkey": PLACEHOLDER_PUBKEY, "endpoints": [DEFAULT_ENDPOINT]})
        ))
        .is_some());
        assert!(config_problem(Some(&json!({"pubkey": "abc", "endpoints": []}))).is_some());
        assert!(
            config_problem(Some(&json!({"pubkey": "abc", "endpoints": ["http://x/y"]}))).is_some()
        );
        assert!(config_problem(Some(
            &json!({"pubkey": "abc", "endpoints": [DEFAULT_ENDPOINT], "requireSignedVersion": true})
        ))
        .is_none());
    }

    #[test]
    fn only_debug_builds_take_the_env_override() {
        assert_eq!(endpoint_override(false, Some("https://x/y")), None);
        assert_eq!(endpoint_override(true, Some("http://evil.com/y")), None);
        assert_eq!(
            endpoint_override(true, Some("http://127.0.0.1:8/y")).as_deref(),
            Some("http://127.0.0.1:8/y")
        );
        assert_eq!(endpoint_override(true, None), None);
    }
}

#[cfg(test)]
mod hint_tests {
    use super::*;
    #[test]
    fn update_refusals_say_what_to_do_and_show_no_internals() {
        for m in [MSG_UPDATES_UNAVAILABLE_MAC, MSG_UPDATE_NOT_INSTALLED_MAC] {
            assert!(!m.contains("Windows"), "{m}");
            assert!(m.contains("install command"), "{m}");
            assert!(m.contains("hoose Copy install command. Baoboo will quit. Open Terminal, paste the command and press Return to install Baoboo in Applications."), "{m}");
            assert!(m.contains(UpdateButton::CopyCommand(String::new()).label()), "{m}");
            assert!(!m.contains("Add your AI agent") && !m.contains("web app"), "{m}");
            assert!(!m.to_lowercase().contains("download"), "{m}");
        }
        for m in [MSG_UPDATES_UNAVAILABLE_WIN, MSG_UPDATE_NOT_INSTALLED_WIN] {
            assert!(!m.contains("Terminal") && !m.contains("install command") && !m.contains("On a Mac"), "{m}");
        }
        for m in [MSG_UPDATES_UNAVAILABLE, MSG_UPDATE_CANNOT_START, MSG_UPDATE_NOT_INSTALLED] {
            assert!(m.contains("Check for Updates") || m.contains("install command"), "{m}");
            for w in ["endpoint", "https", "signed update", "token", "Err(", "daemon"] {
                assert!(!m.contains(w), "{w} in {m}");
            }
        }
    }
    #[test]
    fn the_copy_failure_text_names_one_platform_only() {
        assert!(!PRESS_FAILED_COPY_MAC.contains("Windows") && !PRESS_FAILED_COPY_MAC.contains("On a Mac"));
        assert!(!PRESS_FAILED_COPY_WIN.contains("Terminal") && !PRESS_FAILED_COPY_WIN.contains("On a Mac"));
        let shown = press_failed(&UpdateButton::CopyCommand("CMD".into()));
        assert!(!shown.contains("On Windows") && !shown.contains("On a Mac"), "{shown}");
    }
    #[test]
    fn the_terminal_step_says_where_terminal_is_and_what_to_do() {
        let (msg, _) = unsigned_offer("1.0.0", None, None);
        assert!(msg.contains("Open Terminal, paste the command and press Return to install Baoboo in Applications."), "{msg}");
        assert!(!msg.contains("Developer ID") && !msg.contains("notarised"), "{msg}");
    }
}

#[cfg(all(test, target_os = "macos"))]
mod follow_tests {
    use super::*;
    use std::path::Path;

    fn stat_id(p: &Path) -> String {
        let out = crate::home::command(Path::new("/usr/bin/stat"))
            .args(["-f", "%i:%B"])
            .arg(p)
            .output()
            .unwrap();
        String::from_utf8(out.stdout).unwrap().trim().to_string()
    }
    fn record(dir: &Path, app: &Path, id: &str) -> std::path::PathBuf {
        let r = dir.join("Baoboo.installed");
        let text = format!("app={}\nversion=1.2.3\ncli=no\nbase=https://heybaoboo.com/mac\nid={id}\n", app.display());
        std::fs::write(&r, text).unwrap();
        r
    }
    fn replace(dir: &Path, app: &Path) {
        let fresh = dir.join("fresh.app");
        std::fs::create_dir_all(fresh.join("Contents")).unwrap();
        std::fs::rename(app, dir.join("old.app")).unwrap();
        std::fs::rename(&fresh, app).unwrap();
    }

    #[test]
    fn folder_id_is_what_the_installer_records() {
        let dir = crate::home::guard::temp_dir("follow-id");
        let app = dir.join("Baoboo.app");
        std::fs::create_dir_all(app.join("Contents")).unwrap();
        assert_eq!(folder_id(&app).unwrap(), stat_id(&app));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_verified_update_moves_the_record_to_the_new_folder() {
        let dir = crate::home::guard::temp_dir("follow-ok");
        let app = dir.join("Baoboo.app");
        std::fs::create_dir_all(app.join("Contents")).unwrap();
        let before = folder_id(&app).unwrap();
        let r = record(&dir, &app, &before);
        replace(&dir, &app);
        let after = folder_id(&app).unwrap();
        assert_ne!(before, after);
        assert_eq!(follow_update(&r, app.to_str().unwrap(), &before, &after), Ok(true));
        let text = std::fs::read_to_string(&r).unwrap();
        assert!(text.contains(&format!("\nid={}\n", stat_id(&app))), "{text}");
        assert!(text.contains("\nbase=https://heybaoboo.com/mac\n"), "{text}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_record_of_another_folder_or_another_app_stays() {
        let dir = crate::home::guard::temp_dir("follow-no");
        let app = dir.join("Baoboo.app");
        std::fs::create_dir_all(app.join("Contents")).unwrap();
        let before = folder_id(&app).unwrap();
        let r = record(&dir, &app, "1:2");
        assert_eq!(follow_update(&r, app.to_str().unwrap(), &before, "3:4"), Ok(false));
        assert!(std::fs::read_to_string(&r).unwrap().contains("\nid=1:2\n"));
        let r = record(&dir, &dir.join("Other.app"), &before);
        assert_eq!(follow_update(&r, app.to_str().unwrap(), &before, "3:4"), Ok(false));
        std::fs::remove_file(&r).unwrap();
        assert_eq!(follow_update(&r, app.to_str().unwrap(), &before, "3:4"), Ok(false));
        std::os::unix::fs::symlink(dir.join("elsewhere"), &r).unwrap();
        assert_eq!(follow_update(&r, app.to_str().unwrap(), &before, "3:4"), Ok(false));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
