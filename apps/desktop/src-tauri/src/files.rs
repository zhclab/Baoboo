// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;

pub const CACHE_CONTROL: &str = "no-store";

pub const SCHEME: &str = "baoboo-file";
pub const MAX_BYTES: usize = 25 * 1024 * 1024;
const CACHE_BYTES: usize = 64 * 1024 * 1024;
const CACHE_TTL: Duration = Duration::from_secs(600);
pub const MAX_RANGE_BYTES: u64 = 8 * 1024 * 1024;
const DOWNLOAD_STALL: Duration = Duration::from_secs(30);
const EXPORT_HEADER_WAIT: Duration = Duration::from_secs(210);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(60 * 60);

#[derive(Debug, PartialEq, Eq, Clone)]
pub struct FileRef {
    pub id: String,
    pub thumb: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum FileError {
    BadRequest,
    NotSignedIn,
    Unauthorized,
    NotFound,
    TooLarge,
    RangeNotSatisfiable,
    Upstream,
}

impl FileError {
    pub fn status(&self) -> u16 {
        match self {
            Self::BadRequest => 400,
            Self::NotSignedIn | Self::Unauthorized => 401,
            Self::NotFound => 404,
            Self::TooLarge => 413,
            Self::RangeNotSatisfiable => 416,
            Self::Upstream => 502,
        }
    }
}

fn is_uuid(s: &str) -> bool {
    s.len() == 36
        && s.char_indices().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        })
}

pub fn parse_request(uri: &str) -> Result<FileRef, FileError> {
    let u = url::Url::parse(uri).map_err(|_| FileError::BadRequest)?;
    if u.scheme() != SCHEME
        || u.username() != ""
        || u.password().is_some()
        || u.fragment().is_some()
    {
        return Err(FileError::BadRequest);
    }
    if !matches!(u.host_str(), Some("localhost")) {
        return Err(FileError::BadRequest);
    }
    let id = u.path().trim_start_matches('/');
    if !is_uuid(id) {
        return Err(FileError::BadRequest);
    }
    let mut thumb = false;
    for (k, v) in u.query_pairs() {
        if k == "thumb" && v == "1" && !thumb {
            thumb = true;
        } else {
            return Err(FileError::BadRequest);
        }
    }
    Ok(FileRef {
        id: id.to_ascii_lowercase(),
        thumb,
    })
}

pub fn content_url(api_origin: &str, f: &FileRef) -> String {
    let q = if f.thumb { "?thumb=1" } else { "" };
    format!(
        "{}/v1/files/{}/content{}",
        api_origin.trim_end_matches('/'),
        f.id,
        q
    )
}

pub fn check_redirect(location: &str, allow_http_loopback: bool) -> Result<url::Url, FileError> {
    let u = url::Url::parse(location).map_err(|_| FileError::Upstream)?;
    if u.username() != "" || u.password().is_some() {
        return Err(FileError::Upstream);
    }
    let loopback = matches!(u.host_str(), Some("127.0.0.1") | Some("localhost"));
    match u.scheme() {
        "https" => Ok(u),
        "http" if allow_http_loopback && loopback => Ok(u),
        _ => Err(FileError::Upstream),
    }
}

pub fn safe_content_type(raw: Option<&str>) -> &'static str {
    let base = raw
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match base.as_str() {
        "image/png" => "image/png",
        "image/jpeg" | "image/jpg" => "image/jpeg",
        "image/gif" => "image/gif",
        "image/webp" => "image/webp",
        "image/avif" => "image/avif",
        "image/bmp" => "image/bmp",
        "image/heic" => "image/heic",
        "video/mp4" => "video/mp4",
        "video/webm" => "video/webm",
        "video/quicktime" => "video/quicktime",
        "audio/mpeg" => "audio/mpeg",
        "audio/mp4" => "audio/mp4",
        "audio/ogg" => "audio/ogg",
        "audio/wav" => "audio/wav",
        "audio/aac" => "audio/aac",
        "audio/opus" => "audio/opus",
        "audio/webm" => "audio/webm",
        "audio/flac" => "audio/flac",
        _ => "application/octet-stream",
    }
}

#[derive(Clone)]
pub struct Fetched {
    pub content_type: &'static str,
    pub bytes: std::sync::Arc<Vec<u8>>,
}

#[derive(Default)]
pub struct PreviewCache {
    inner: Mutex<(HashMap<(String, bool), (Instant, Fetched)>, usize)>,
    gen: std::sync::atomic::AtomicU64,
}

impl PreviewCache {
    pub fn get(&self, f: &FileRef) -> Option<Fetched> {
        let mut g = self.inner.lock().unwrap();
        let key = (f.id.clone(), f.thumb);
        match g.0.get(&key) {
            Some((at, v)) if at.elapsed() < CACHE_TTL => Some(v.clone()),
            Some(_) => {
                if let Some((_, old)) = g.0.remove(&key) {
                    g.1 -= old.bytes.len();
                }
                None
            }
            None => None,
        }
    }
    pub fn generation(&self) -> u64 {
        self.gen.load(std::sync::atomic::Ordering::SeqCst)
    }
    pub fn put(&self, gen: u64, f: &FileRef, v: Fetched) {
        let len = v.bytes.len();
        if len > CACHE_BYTES / 4 {
            return;
        }
        let mut g = self.inner.lock().unwrap();
        if self.generation() != gen {
            return;
        }
        if let Some((_, old)) = g.0.insert((f.id.clone(), f.thumb), (Instant::now(), v)) {
            g.1 -= old.bytes.len();
        }
        g.1 += len;
        while g.1 > CACHE_BYTES {
            let Some(oldest) =
                g.0.iter()
                    .min_by_key(|(_, (t, _))| *t)
                    .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some((_, old)) = g.0.remove(&oldest) {
                g.1 -= old.bytes.len();
            }
        }
    }
    pub fn clear(&self) {
        let mut g = self.inner.lock().unwrap();
        self.gen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        g.0.clear();
        g.1 = 0;
    }
    #[cfg(test)]
    pub fn total_bytes(&self) -> usize {
        self.inner.lock().unwrap().1
    }
}

async fn authorized_get(
    client: &reqwest::Client,
    url: String,
    token: Option<&str>,
) -> Result<reqwest::Response, FileError> {
    client
        .get(url)
        .bearer_auth(token.ok_or(FileError::NotSignedIn)?)
        .send()
        .await
        .map_err(|_| FileError::Upstream)
}

async fn file_response(
    client: &reqwest::Client,
    url: String,
    token: Option<&str>,
    allow_http_loopback: bool,
) -> Result<reqwest::Response, FileError> {
    let first = authorized_get(client, url, token).await?;
    if !first.status().is_redirection() {
        return Ok(first);
    }
    follow_file_redirect(client, &first, allow_http_loopback).await
}

async fn follow_file_redirect(
    client: &reqwest::Client,
    first: &reqwest::Response,
    allow_http_loopback: bool,
) -> Result<reqwest::Response, FileError> {
    let loc = first
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .ok_or(FileError::Upstream)?;
    let target = check_redirect(loc, allow_http_loopback)?;
    client
        .get(target)
        .send()
        .await
        .map_err(|_| FileError::Upstream)
}

pub async fn fetch(
    client: &reqwest::Client,
    api_origin: &str,
    token: Option<&str>,
    f: &FileRef,
    allow_http_loopback: bool,
) -> Result<Fetched, FileError> {
    let resp = file_response(
        client,
        content_url(api_origin, f),
        token,
        allow_http_loopback,
    )
    .await?;
    match resp.status().as_u16() {
        200 => {}
        401 | 403 => return Err(FileError::Unauthorized),
        404 => return Err(FileError::NotFound),
        _ => return Err(FileError::Upstream),
    }
    if resp
        .content_length()
        .is_some_and(|n| n as usize > MAX_BYTES)
    {
        return Err(FileError::TooLarge);
    }
    let ct = safe_content_type(
        resp.headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
    );
    let mut buf: Vec<u8> = Vec::new();
    let mut resp = resp;
    while let Some(chunk) = resp.chunk().await.map_err(|_| FileError::Upstream)? {
        if buf.len() + chunk.len() > MAX_BYTES {
            return Err(FileError::TooLarge);
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(Fetched {
        content_type: ct,
        bytes: std::sync::Arc::new(buf),
    })
}

pub fn parse_range(header: &str) -> Option<(u64, Option<u64>)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    let (start, end) = spec.split_once('-')?;
    if start.is_empty() || !start.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let start: u64 = start.parse().ok()?;
    if end.is_empty() {
        return Some((start, None));
    }
    if !end.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let end: u64 = end.parse().ok()?;
    (end >= start).then_some((start, Some(end)))
}

pub fn bounded_range(start: u64, end: Option<u64>) -> String {
    let last = start.saturating_add(MAX_RANGE_BYTES - 1);
    let end = end.map_or(last, |e| e.min(last));
    format!("bytes={start}-{end}")
}

pub fn valid_content_range(v: &str) -> bool {
    let Some((range, total)) = v.strip_prefix("bytes ").and_then(|r| r.split_once('/')) else {
        return false;
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let Some((a, b)) = range.split_once('-') else {
        return false;
    };
    digits(a) && digits(b) && (total == "*" || digits(total))
}

pub struct FetchedRange {
    pub status: u16,
    pub content_type: &'static str,
    pub content_range: Option<String>,
    pub bytes: Vec<u8>,
}

pub async fn fetch_range(
    client: &reqwest::Client,
    api_origin: &str,
    token: Option<&str>,
    f: &FileRef,
    range: (u64, Option<u64>),
    allow_http_loopback: bool,
) -> Result<FetchedRange, FileError> {
    let first = authorized_get(client, content_url(api_origin, f), token).await?;
    if !first.status().is_redirection() {
        return Err(match first.status().as_u16() {
            401 | 403 => FileError::Unauthorized,
            404 => FileError::NotFound,
            _ => FileError::Upstream,
        });
    }
    let loc = first
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .ok_or(FileError::Upstream)?;
    let target = check_redirect(loc, allow_http_loopback)?;
    let mut resp = client
        .get(target)
        .header(reqwest::header::RANGE, bounded_range(range.0, range.1))
        .send()
        .await
        .map_err(|_| FileError::Upstream)?;
    let status = resp.status().as_u16();
    match status {
        200 | 206 => {}
        401 | 403 => return Err(FileError::Unauthorized),
        404 => return Err(FileError::NotFound),
        416 => return Err(FileError::RangeNotSatisfiable),
        _ => return Err(FileError::Upstream),
    }
    let content_range = resp
        .headers()
        .get(reqwest::header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    if status == 206 && !content_range.as_deref().is_some_and(valid_content_range) {
        return Err(FileError::Upstream);
    }
    let content_type = safe_content_type(
        resp.headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
    );
    let limit = if status == 206 {
        MAX_RANGE_BYTES as usize
    } else {
        MAX_BYTES
    };
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|_| FileError::Upstream)? {
        if bytes.len() + chunk.len() > limit {
            return Err(FileError::TooLarge);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(FetchedRange {
        status,
        content_type,
        content_range: content_range.filter(|_| status == 206),
        bytes,
    })
}

fn client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
}

pub fn client() -> reqwest::Client {
    client_builder()
        .timeout(Duration::from_secs(30))
        .build()
        .expect("http client")
}

pub struct DownloadClient {
    http: reqwest::Client,
    export_http: reqwest::Client,
    timeout: Duration,
}

pub fn download_client() -> DownloadClient {
    DownloadClient {
        http: client_builder()
            .connect_timeout(DOWNLOAD_STALL)
            .read_timeout(DOWNLOAD_STALL)
            .build()
            .expect("download http client"),
        export_http: client_builder()
            .connect_timeout(DOWNLOAD_STALL)
            .build()
            .expect("export download http client"),
        timeout: DOWNLOAD_TIMEOUT,
    }
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DownloadKind {
    Attachment,
    Export,
}

pub struct DownloadId(String);

impl DownloadId {
    pub fn parse(id: &str) -> Result<Self, FileError> {
        if !is_uuid(id) {
            return Err(FileError::BadRequest);
        }
        let id = id.to_ascii_lowercase();
        if id.as_bytes()[14] != b'7' || !matches!(id.as_bytes()[19], b'8' | b'9' | b'a' | b'b') {
            return Err(FileError::BadRequest);
        }
        Ok(Self(id))
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum SaveError {
    SignIn,
    Unavailable,
    ExportNotReady,
    ExportRefreshing,
    ExportUnavailable,
    Busy,
    Transfer,
    Integrity,
    Timeout,
    Downloads,
    DiskFull,
}

impl SaveError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::SignIn => "sign_in",
            Self::Unavailable => "not_found",
            Self::ExportNotReady => "export_not_ready",
            Self::ExportRefreshing => "export_refreshing",
            Self::ExportUnavailable => "export_unavailable",
            Self::Busy => "download_busy",
            Self::Transfer => "download_failed",
            Self::Integrity => "download_integrity",
            Self::Timeout => "download_timeout",
            Self::Downloads => "downloads_unavailable",
            Self::DiskFull => "disk_full",
        }
    }

    fn io(error: io::Error) -> Self {
        if crate::home::is_disk_full(&error) {
            Self::DiskFull
        } else {
            Self::Downloads
        }
    }
}

impl From<FileError> for SaveError {
    fn from(error: FileError) -> Self {
        match error {
            FileError::NotSignedIn | FileError::Unauthorized => Self::SignIn,
            FileError::NotFound => Self::Unavailable,
            _ => Self::Transfer,
        }
    }
}

fn check_download_status(
    response: &reqwest::Response,
    kind: DownloadKind,
) -> Result<(), SaveError> {
    match response.status().as_u16() {
        200 => Ok(()),
        401 | 403 => Err(SaveError::SignIn),
        404 => Err(SaveError::Unavailable),
        429 => Err(SaveError::Busy),
        503 if matches!(kind, DownloadKind::Attachment)
            && response
                .headers()
                .contains_key(reqwest::header::RETRY_AFTER) =>
        {
            Err(SaveError::Busy)
        }
        _ => Err(SaveError::Transfer),
    }
}

fn export_content_url(
    api_origin: &str,
    id: &DownloadId,
    allow_http_loopback: bool,
) -> Result<String, SaveError> {
    let mut url = check_redirect(api_origin, allow_http_loopback)?;
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return Err(SaveError::Transfer);
    }
    url.set_path(&format!("/v1/me/exports/{}/content", id.0));
    Ok(url.to_string())
}

fn export_request(
    client: &DownloadClient,
    api_origin: &str,
    token: Option<&str>,
    id: &DownloadId,
    allow_http_loopback: bool,
) -> Result<reqwest::RequestBuilder, SaveError> {
    let url = export_content_url(api_origin, id, allow_http_loopback)?;
    Ok(client
        .export_http
        .get(url)
        .bearer_auth(token.ok_or(SaveError::SignIn)?))
}

fn export_download_status(status: u16, state: Option<&str>) -> Result<(), SaveError> {
    match status {
        200 => Ok(()),
        401 | 403 => Err(SaveError::SignIn),
        404 | 410 => Err(SaveError::Unavailable),
        409 if state == Some("refreshing") => Err(SaveError::ExportRefreshing),
        409 => Err(SaveError::ExportNotReady),
        429 => Err(SaveError::Busy),
        503 => Err(SaveError::ExportUnavailable),
        _ => Err(SaveError::Transfer),
    }
}

async fn export_response(
    client: &DownloadClient,
    api_origin: &str,
    token: Option<&str>,
    id: &DownloadId,
    allow_http_loopback: bool,
) -> Result<reqwest::Response, SaveError> {
    let request = export_request(client, api_origin, token, id, allow_http_loopback)?;
    let response = tokio::time::timeout(EXPORT_HEADER_WAIT, request.send())
        .await
        .map_err(|_| SaveError::Timeout)?
        .map_err(|_| SaveError::Transfer)?;
    let state = response
        .headers()
        .get("baoboo-export-state")
        .and_then(|value| value.to_str().ok());
    export_download_status(response.status().as_u16(), state)?;
    let is_json = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"));
    if !is_json {
        return Err(SaveError::Transfer);
    }
    Ok(response)
}

#[derive(Default)]
struct DownloadRecord {
    size: Option<u64>,
    sha256: Option<String>,
}

impl DownloadRecord {
    fn from_api(headers: &reqwest::header::HeaderMap) -> Result<Self, SaveError> {
        let text = |name| {
            headers
                .get(name)
                .map(|value| value.to_str().map_err(|_| SaveError::Integrity))
                .transpose()
        };
        let size = text("baoboo-size-bytes")?
            .map(|value| value.parse::<u64>().map_err(|_| SaveError::Integrity))
            .transpose()?;
        let sha256 = text("baoboo-sha256")?.map(str::to_ascii_lowercase);
        if sha256
            .as_ref()
            .is_some_and(|hash| hash.len() != 64 || !hash.bytes().all(|c| c.is_ascii_hexdigit()))
        {
            return Err(SaveError::Integrity);
        }
        Ok(Self { size, sha256 })
    }
}

fn name_parts(name: &str) -> (&str, &str) {
    match name.rsplit_once('.') {
        Some((base, ext)) if !base.is_empty() && ext.len() <= 24 => (base, &name[base.len()..]),
        _ => (name, ""),
    }
}

fn download_name(name: &str) -> String {
    let leaf = name
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("");
    let clean: String = leaf
        .chars()
        .map(|c| {
            if c.is_control()
                || matches!(c, ':' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
            {
                '_'
            } else {
                c
            }
        })
        .collect();
    let clean = clean.trim_matches(|c: char| c.is_whitespace() || c == '.');
    if clean.is_empty() {
        return "download".into();
    }
    let (base, ext) = name_parts(clean);
    let limit = 240 - ext.len();
    let mut cut = base.len().min(limit);
    while !base.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}{ext}", &base[..cut])
}

fn publish(
    mut temp: tempfile::NamedTempFile,
    directory: &Path,
    name: String,
) -> Result<String, SaveError> {
    let (base, ext) = name_parts(&name);
    for number in 1..=10_000 {
        let candidate = if number == 1 {
            name.clone()
        } else {
            format!("{base} ({number}){ext}")
        };
        match temp.persist_noclobber(directory.join(&candidate)) {
            Ok(_) => return Ok(candidate),
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => temp = e.file,
            Err(e) => return Err(SaveError::io(e.error)),
        }
    }
    Err(SaveError::Downloads)
}

pub async fn save(
    client: &DownloadClient,
    api_origin: &str,
    token: Option<&str>,
    id: &DownloadId,
    kind: DownloadKind,
    filename: &str,
    directory: &Path,
    allow_http_loopback: bool,
) -> Result<String, SaveError> {
    let (temp, name) = tokio::time::timeout(client.timeout, async {
        let (response, record, name) = match kind {
            DownloadKind::Attachment => {
                let file = FileRef {
                    id: id.0.clone(),
                    thumb: false,
                };
                let url = format!("{}?download=1", content_url(api_origin, &file));
                let first = authorized_get(&client.http, url, token).await?;
                let (response, record) = if first.status().is_redirection() {
                    let record = DownloadRecord::from_api(first.headers())?;
                    let response =
                        follow_file_redirect(&client.http, &first, allow_http_loopback).await?;
                    (response, record)
                } else {
                    check_download_status(&first, kind)?;
                    let record = DownloadRecord::from_api(first.headers())?;
                    (first, record)
                };
                (response, record, download_name(filename))
            }
            DownloadKind::Export => (
                export_response(client, api_origin, token, id, allow_http_loopback).await?,
                DownloadRecord::default(),
                "baoboo-export.json".into(),
            ),
        };
        check_download_status(&response, kind)?;
        let temp = stage_download(response, record, directory, kind).await?;
        Ok::<_, SaveError>((temp, name))
    })
    .await
    .map_err(|_| SaveError::Timeout)??;
    let directory = directory.to_owned();
    tauri::async_runtime::spawn_blocking(move || publish(temp, &directory, name))
        .await
        .map_err(|_| SaveError::Downloads)?
}

async fn stage_download(
    mut response: reqwest::Response,
    record: DownloadRecord,
    directory: &Path,
    kind: DownloadKind,
) -> Result<tempfile::NamedTempFile, SaveError> {
    let directory = directory.to_owned();
    let (temp, mut output) = tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&directory).map_err(SaveError::io)?;
        let temp = tempfile::Builder::new()
            .prefix(".baoboo-download-")
            .tempfile_in(&directory)
            .map_err(SaveError::io)?;
        let output = temp.as_file().try_clone().map_err(SaveError::io)?;
        Ok::<_, SaveError>((temp, tokio::fs::File::from_std(output)))
    })
    .await
    .map_err(|_| SaveError::Downloads)??;
    let mut size = 0;
    let mut hash = record.sha256.as_ref().map(|_| Sha256::new());
    loop {
        let next = match kind {
            DownloadKind::Attachment => response.chunk().await,
            DownloadKind::Export => tokio::time::timeout(DOWNLOAD_STALL, response.chunk())
                .await
                .map_err(|_| SaveError::Timeout)?,
        }
        .map_err(|_| SaveError::Transfer)?;
        let Some(chunk) = next else { break };
        size += chunk.len() as u64;
        if record.size.is_some_and(|expected| size > expected) {
            return Err(SaveError::Integrity);
        }
        if let Some(hash) = &mut hash {
            hash.update(&chunk);
        }
        output.write_all(&chunk).await.map_err(SaveError::io)?;
    }
    if record.size.is_some_and(|expected| size != expected) {
        return Err(SaveError::Integrity);
    }
    if let Some((hash, expected)) = hash.zip(record.sha256) {
        if format!("{:x}", hash.finalize()) != expected {
            return Err(SaveError::Integrity);
        }
    }
    output.flush().await.map_err(SaveError::io)?;
    drop(output);
    Ok(temp)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    const ID: &str = "0198a3c2-7b1e-7c3a-9d52-0123456789ab";

    #[test]
    fn range_header_forms() {
        assert_eq!(parse_range("bytes=0-"), Some((0, None)));
        assert_eq!(parse_range("bytes=5-9"), Some((5, Some(9))));
        for bad in ["bytes=-5", "bytes=9-5", "bytes=1-2,4-5", "items=0-1", "bytes=a-b", ""] {
            assert_eq!(parse_range(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_range_is_never_larger_than_one_piece() {
        assert_eq!(bounded_range(0, Some(1)), "bytes=0-1");
        assert_eq!(
            bounded_range(10, None),
            format!("bytes=10-{}", 10 + MAX_RANGE_BYTES - 1)
        );
        assert_eq!(
            bounded_range(0, Some(u64::MAX)),
            format!("bytes=0-{}", MAX_RANGE_BYTES - 1)
        );
    }

    #[test]
    fn only_a_plain_content_range_is_handed_on() {
        assert!(valid_content_range("bytes 0-1/10"));
        assert!(valid_content_range("bytes 0-1/*"));
        for bad in ["bytes 0-1", "bytes a-1/10", "items 0-1/10", "bytes 0-1/10\r\nX: y"] {
            assert!(!valid_content_range(bad), "{bad}");
        }
    }

    #[test]
    fn music_types_pass_and_markup_does_not() {
        for t in ["audio/aac", "audio/opus", "audio/webm", "audio/flac", "audio/mpeg"] {
            assert_eq!(safe_content_type(Some(t)), t);
        }
        assert_eq!(safe_content_type(Some("text/html")), "application/octet-stream");
        assert_eq!(safe_content_type(Some("audio/midi")), "application/octet-stream");
        assert_eq!(safe_content_type(Some("image/svg+xml")), "application/octet-stream");
    }

    #[test]
    fn parses_only_the_file_shape() {
        let ok = parse_request(&format!("baoboo-file://localhost/{ID}")).unwrap();
        assert_eq!(
            ok,
            FileRef {
                id: ID.into(),
                thumb: false
            }
        );
        let t = parse_request(&format!("baoboo-file://localhost/{ID}?thumb=1")).unwrap();
        assert!(t.thumb);
        for bad in [
            "https://localhost/x".to_string(),
            format!("baoboo-file://evil.com/{ID}"),
            "baoboo-file://localhost/".to_string(),
            "baoboo-file://localhost/../etc/passwd".to_string(),
            format!("baoboo-file://localhost/{ID}/extra"),
            format!("baoboo-file://localhost/{ID}?thumb=2"),
            format!("baoboo-file://localhost/{ID}?thumb=1&x=1"),
            format!("baoboo-file://localhost/{ID}?thumb=1&thumb=1"),
            format!("baoboo-file://localhost/{ID}#frag"),
            format!("baoboo-file://u:p@localhost/{ID}"),
            "baoboo-file://localhost/not-a-uuid".to_string(),
            format!("baoboo-file://localhost/{ID}%2f..%2fme"),
        ] {
            assert_eq!(parse_request(&bad), Err(FileError::BadRequest), "{bad}");
        }
    }

    #[test]
    fn builds_the_api_url_from_the_fixed_origin() {
        let f = FileRef {
            id: ID.into(),
            thumb: true,
        };
        assert_eq!(
            content_url("https://api.heybaoboo.com/", &f),
            format!("https://api.heybaoboo.com/v1/files/{ID}/content?thumb=1")
        );
    }

    #[test]
    fn redirects_must_be_https_without_credentials() {
        assert!(check_redirect("https://acct.r2.cloudflarestorage.com/b/k?sig=1", false).is_ok());
        assert!(check_redirect("http://example.com/x", false).is_err());
        assert!(check_redirect("http://127.0.0.1:1/x", false).is_err());
        assert!(check_redirect("http://127.0.0.1:1/x", true).is_ok());
        assert!(check_redirect("http://example.com/x", true).is_err());
        assert!(check_redirect("https://u:p@example.com/x", false).is_err());
        assert!(check_redirect("file:///etc/passwd", true).is_err());
        assert!(check_redirect("baoboo-file://localhost/x", true).is_err());
    }

    #[test]
    fn content_types_are_allowlisted() {
        assert_eq!(safe_content_type(Some("image/PNG; charset=x")), "image/png");
        assert_eq!(
            safe_content_type(Some("text/html")),
            "application/octet-stream"
        );
        assert_eq!(
            safe_content_type(Some("application/javascript")),
            "application/octet-stream"
        );
        assert_eq!(safe_content_type(None), "application/octet-stream");
    }

    #[test]
    fn cache_respects_its_budget_and_clears() {
        let c = PreviewCache::default();
        let f = |n: u8| FileRef {
            id: format!("0198a3c2-7b1e-7c3a-9d52-0123456789{n:02x}"),
            thumb: false,
        };
        let blob = |n: usize| Fetched {
            content_type: "image/png",
            bytes: std::sync::Arc::new(vec![0; n]),
        };
        c.put(c.generation(), &f(1), blob(10));
        assert_eq!(c.get(&f(1)).unwrap().bytes.len(), 10);
        assert!(c.get(&f(2)).is_none());
        for i in 0..8 {
            c.put(c.generation(), &f(10 + i), blob(15 * 1024 * 1024));
        }
        assert!(c.total_bytes() <= 64 * 1024 * 1024);
        c.put(c.generation(), &f(99), blob(17 * 1024 * 1024));
        assert!(c.get(&f(99)).is_none());
        c.clear();
        assert_eq!(c.total_bytes(), 0);
    }

    #[test]
    fn an_answer_in_flight_when_the_cache_is_cleared_is_not_kept() {
        let c = PreviewCache::default();
        let f = FileRef {
            id: "0198a3c2-7b1e-7c3a-9d52-012345678901".into(),
            thumb: false,
        };
        let blob = || Fetched {
            content_type: "image/png",
            bytes: std::sync::Arc::new(vec![0; 10]),
        };
        let gen = c.generation();
        c.clear();
        c.put(gen, &f, blob());
        assert!(c.get(&f).is_none());
        assert_eq!(c.total_bytes(), 0);
        c.put(c.generation(), &f, blob());
        assert!(c.get(&f).is_some());
    }

    fn serve(responses: Vec<Vec<u8>>) -> (String, std::sync::mpsc::Receiver<String>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = format!("http://{}", l.local_addr().unwrap());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for r in responses {
                let (mut s, _) = l.accept().unwrap();
                let mut buf = [0u8; 4096];
                let n = s.read(&mut buf).unwrap();
                let _ = tx.send(String::from_utf8_lossy(&buf[..n]).to_string());
                s.write_all(&r).unwrap();
            }
        });
        (addr, rx)
    }

    fn http(status: &str, headers: &[(&str, &str)], body: &[u8]) -> Vec<u8> {
        let mut h = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n",
            body.len()
        );
        for (k, v) in headers {
            h.push_str(&format!("{k}: {v}\r\n"));
        }
        h.push_str("\r\n");
        let mut out = h.into_bytes();
        out.extend_from_slice(body);
        out
    }

    fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }

    #[test]
    fn fetches_with_the_token_and_follows_the_redirect_without_it() {
        let (storage, storage_rx) = serve(vec![http(
            "200 OK",
            &[("Content-Type", "image/png")],
            b"PNGDATA",
        )]);
        let (api, api_rx) = serve(vec![http(
            "302 Found",
            &[("Location", &format!("{storage}/obj?sig=abc"))],
            b"",
        )]);
        let f = FileRef {
            id: ID.into(),
            thumb: true,
        };
        let got = run(fetch(&client(), &api, Some("tok-123"), &f, true)).unwrap();
        assert_eq!(got.content_type, "image/png");
        assert_eq!(&**got.bytes, b"PNGDATA");
        let api_req = api_rx.recv().unwrap();
        assert!(
            api_req.starts_with(&format!("GET /v1/files/{ID}/content?thumb=1 ")),
            "{api_req}"
        );
        assert!(api_req
            .to_ascii_lowercase()
            .contains("authorization: bearer tok-123"));
        let st_req = storage_rx.recv().unwrap();
        assert!(st_req.starts_with("GET /obj?sig=abc "));
        assert!(
            !st_req.to_ascii_lowercase().contains("authorization"),
            "token leaked to storage: {st_req}"
        );
    }

    #[test]
    fn saves_a_file_larger_than_a_preview_without_replacing_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("clip.mp4"), b"keep me").unwrap();
        let bytes = vec![7; MAX_BYTES + 1];
        let sha256 = format!("{:x}", Sha256::digest(&bytes));
        let (store, store_rx) = serve(vec![http("200 OK", &[], &bytes)]);
        let (api, api_rx) = serve(vec![http(
            "302 Found",
            &[
                ("Location", &format!("{store}/clip")),
                ("Baoboo-Size-Bytes", &bytes.len().to_string()),
                ("Baoboo-Sha256", &sha256),
            ],
            b"",
        )]);
        let id = DownloadId::parse(ID).unwrap();
        let saved = run(save(
            &download_client(),
            &api,
            Some("session"),
            &id,
            DownloadKind::Attachment,
            "../.clip.mp4",
            dir.path(),
            true,
        ))
        .unwrap();
        assert_eq!(saved, "clip (2).mp4");
        assert_eq!(std::fs::read(dir.path().join(saved)).unwrap(), bytes);
        assert_eq!(
            std::fs::read(dir.path().join("clip.mp4")).unwrap(),
            b"keep me"
        );
        let api_req = api_rx.recv().unwrap().to_ascii_lowercase();
        assert!(api_req.starts_with(&format!("get /v1/files/{ID}/content?download=1 ")));
        assert!(api_req.contains("authorization: bearer session"));
        assert!(!store_rx
            .recv()
            .unwrap()
            .to_ascii_lowercase()
            .contains("authorization"));
    }

    #[test]
    fn clean_storage_responses_must_match_the_attachment_record() {
        for (headers, body) in [
            (vec![("Baoboo-Size-Bytes", "5")], &b"four"[..]),
            (vec![("Baoboo-Size-Bytes", "3")], &b"four"[..]),
            (
                vec![
                    ("Baoboo-Size-Bytes", "4"),
                    (
                        "Baoboo-Sha256",
                        "0000000000000000000000000000000000000000000000000000000000000000",
                    ),
                ],
                &b"four"[..],
            ),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let (store, _) = serve(vec![http("200 OK", &[], body)]);
            let mut headers = headers;
            headers.push(("Location", &store));
            let (api, _) = serve(vec![http("302 Found", &headers, b"")]);
            let got = run(save(
                &download_client(),
                &api,
                Some("session"),
                &DownloadId::parse(ID).unwrap(),
                DownloadKind::Attachment,
                "file.txt",
                dir.path(),
                true,
            ));
            assert_eq!(
                got.as_ref().map_err(SaveError::code),
                Err("download_integrity"),
                "{headers:?}"
            );
            assert_eq!(dir.path().read_dir().unwrap().count(), 0);
        }
    }

    #[test]
    fn reports_an_unavailable_export_separately_from_a_busy_download() {
        let dir = tempfile::tempdir().unwrap();
        let id = DownloadId::parse(ID).unwrap();
        let (api, _) = serve(vec![http(
            "503 Service Unavailable",
            &[],
            br#"{"v":1,"error":{"code":"unavailable","message":"Data export is unavailable right now."}}"#,
        )]);
        let got = run(save(
            &download_client(),
            &api,
            Some("session"),
            &id,
            DownloadKind::Export,
            "export.json",
            dir.path(),
            true,
        ));
        assert_eq!(
            got.as_ref().map_err(SaveError::code),
            Err("export_unavailable")
        );
        let (lease, _) = serve(vec![http(
            "503 Service Unavailable",
            &[("Retry-After", "30")],
            b"",
        )]);
        let (api, _) = serve(vec![http("302 Found", &[("Location", &lease)], b"")]);
        let got = run(save(
            &download_client(),
            &api,
            Some("session"),
            &id,
            DownloadKind::Attachment,
            "file.txt",
            dir.path(),
            true,
        ));
        assert_eq!(got.as_ref().map_err(SaveError::code), Err("download_busy"));
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn a_trickling_response_hits_the_download_deadline_and_leaves_no_file() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let lease = format!("http://{}", listener.local_addr().unwrap());
        let (done, finished) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            socket.read(&mut [0; 4096]).unwrap();
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 24\r\nConnection: close\r\n\r\n")
                .unwrap();
            let mut sent = 0;
            for _ in 0..24 {
                if socket.write_all(b"x").is_err() {
                    break;
                }
                sent += 1;
                std::thread::sleep(Duration::from_millis(50));
            }
            done.send(sent).unwrap();
        });
        let dir = tempfile::tempdir().unwrap();
        let (api, _) = serve(vec![http(
            "302 Found",
            &[("Location", &lease), ("Baoboo-Size-Bytes", "24")],
            b"",
        )]);
        let mut client = download_client();
        client.timeout = Duration::from_millis(500);
        let got = run(save(
            &client,
            &api,
            Some("session"),
            &DownloadId::parse(ID).unwrap(),
            DownloadKind::Attachment,
            "file.txt",
            dir.path(),
            true,
        ));
        let sent = finished.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!((1..24).contains(&sent));
        assert_eq!(
            got.as_ref().map_err(SaveError::code),
            Err("download_timeout")
        );
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn export_download_uses_only_the_configured_api_origin_and_exact_content_path() {
        let id = DownloadId::parse(ID).unwrap();
        assert_eq!(
            export_content_url("https://api.example.test:8443/", &id, false).unwrap(),
            format!("https://api.example.test:8443/v1/me/exports/{ID}/content"),
        );
        for invalid_origin in [
            "https://api.example.test/api",
            "https://someone:password@api.example.test/",
            "https://api.example.test/?view=preview",
            "https://api.example.test/#preview",
            "http://api.example.test",
        ] {
            assert!(export_content_url(invalid_origin, &id, false).is_err());
        }
    }

    #[test]
    fn export_request_uses_a_header_only_on_the_configured_api_origin() {
        let id = DownloadId::parse(ID).unwrap();
        let client = download_client();
        let request = export_request(
            &client,
            "https://api.example.test:8443",
            Some("synthetic-token"),
            &id,
            false,
        )
        .unwrap()
        .build()
        .unwrap();
        assert_eq!(request.method(), reqwest::Method::GET);
        assert_eq!(
            request.url().as_str(),
            format!("https://api.example.test:8443/v1/me/exports/{ID}/content")
        );
        assert_eq!(
            request.headers()[reqwest::header::AUTHORIZATION],
            "Bearer synthetic-token"
        );
        assert!(!request.url().as_str().contains("synthetic-token"));
        assert!(matches!(
            export_request(&client, "https://api.example.test:8443", None, &id, false),
            Err(SaveError::SignIn)
        ));
        assert!(export_request(
            &client,
            "http://127.0.0.1:8080",
            Some("synthetic-token"),
            &id,
            false
        )
        .is_err());
    }

    #[test]
    fn export_status_keeps_signed_out_retired_and_pending_messages_distinct() {
        for (status, expected) in [
            (200, Ok(())),
            (401, Err(SaveError::SignIn)),
            (403, Err(SaveError::SignIn)),
            (404, Err(SaveError::Unavailable)),
            (409, Err(SaveError::ExportNotReady)),
            (410, Err(SaveError::Unavailable)),
            (429, Err(SaveError::Busy)),
            (503, Err(SaveError::ExportUnavailable)),
            (206, Err(SaveError::Transfer)),
            (301, Err(SaveError::Transfer)),
            (302, Err(SaveError::Transfer)),
            (307, Err(SaveError::Transfer)),
            (308, Err(SaveError::Transfer)),
        ] {
            assert_eq!(export_download_status(status, None), expected);
        }
        assert_eq!(
            export_download_status(409, Some("refreshing")),
            Err(SaveError::ExportRefreshing)
        );
        assert_eq!(
            export_download_status(410, Some("refreshing")),
            Err(SaveError::Unavailable)
        );
    }

    #[test]
    fn saves_an_owner_export_directly_from_the_api() {
        let dir = tempfile::tempdir().unwrap();
        let (api, api_rx) = serve(vec![http(
            "200 OK",
            &[("Content-Type", "application/json; charset=utf-8")],
            b"{\"data\":[]}",
        )]);
        let id = DownloadId::parse(ID).unwrap();
        let saved = run(save(
            &download_client(),
            &api,
            Some("session"),
            &id,
            DownloadKind::Export,
            "unused-name",
            dir.path(),
            true,
        ))
        .unwrap();
        assert_eq!(saved, "baoboo-export.json");
        assert_eq!(
            std::fs::read(dir.path().join(saved)).unwrap(),
            b"{\"data\":[]}"
        );
        let api_req = api_rx.recv().unwrap().to_ascii_lowercase();
        assert!(api_req.starts_with(&format!("get /v1/me/exports/{ID}/content ")));
        assert!(api_req.contains("authorization: bearer session"));
    }

    #[test]
    fn refuses_non_baoboo_ids_and_leaves_no_file_after_an_interrupted_transfer() {
        for bad in [
            "https://example.test/x",
            "../elsewhere",
            "0198a3c2-7b1e-4c3a-9d52-0123456789ab",
        ] {
            assert!(DownloadId::parse(bad).is_err(), "{bad}");
        }
        let dir = tempfile::tempdir().unwrap();
        let (api, _) = serve(vec![
            b"HTTP/1.1 200 OK\r\nContent-Length: 20\r\nConnection: close\r\n\r\npartial".to_vec(),
        ]);
        let id = DownloadId::parse(ID).unwrap();
        assert!(run(save(
            &download_client(),
            &api,
            Some("session"),
            &id,
            DownloadKind::Attachment,
            "partial.txt",
            dir.path(),
            true
        ))
        .is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn download_names_are_visible_basenames_with_room_for_numbering() {
        for (name, expected) in [
            ("../.hidden", "hidden"),
            (r"C:\elsewhere\notes.txt", "notes.txt"),
            ("one/two/", "two"),
            ("...", "download"),
            ("a:b\n.txt", "a_b_.txt"),
            ("   ", "download"),
        ] {
            assert_eq!(download_name(name), expected);
        }
        assert!(download_name(&("🦀".repeat(100) + ".txt")).len() <= 240);
        assert!(download_name(&("🦀".repeat(100) + ".txt")).ends_with(".txt"));
    }

    #[test]
    fn refuses_without_a_session_and_maps_errors() {
        let f = FileRef {
            id: ID.into(),
            thumb: false,
        };
        assert_eq!(
            run(fetch(&client(), "http://127.0.0.1:9", None, &f, true)).err(),
            Some(FileError::NotSignedIn)
        );
        let (api, _) = serve(vec![http("401 Unauthorized", &[], b"{}")]);
        assert_eq!(
            run(fetch(&client(), &api, Some("t"), &f, true)).err(),
            Some(FileError::Unauthorized)
        );
        let (api, _) = serve(vec![http("404 Not Found", &[], b"{}")]);
        assert_eq!(
            run(fetch(&client(), &api, Some("t"), &f, true)).err(),
            Some(FileError::NotFound)
        );
    }

    #[test]
    fn a_redirect_to_a_hostile_place_is_not_followed() {
        let f = FileRef {
            id: ID.into(),
            thumb: false,
        };
        let (api, _) = serve(vec![http(
            "302 Found",
            &[("Location", "http://evil.example/x")],
            b"",
        )]);
        assert_eq!(
            run(fetch(&client(), &api, Some("t"), &f, true)).err(),
            Some(FileError::Upstream)
        );
        let (api, _) = serve(vec![http(
            "302 Found",
            &[("Location", "http://127.0.0.1:1/x")],
            b"",
        )]);
        assert_eq!(
            run(fetch(&client(), &api, Some("t"), &f, false)).err(),
            Some(FileError::Upstream)
        );
    }

    #[test]
    fn html_from_storage_is_served_as_opaque_bytes() {
        let f = FileRef {
            id: ID.into(),
            thumb: false,
        };
        let (api, _) = serve(vec![http(
            "200 OK",
            &[("Content-Type", "text/html")],
            b"<script>x</script>",
        )]);
        let got = run(fetch(&client(), &api, Some("t"), &f, true)).unwrap();
        assert_eq!(got.content_type, "application/octet-stream");
    }

    #[test]
    fn a_seek_gets_a_new_link_and_sends_no_token_to_storage() {
        let (store, store_seen) = serve(vec![http(
            "206 Partial Content",
            &[("Content-Type", "audio/flac"), ("Content-Range", "bytes 4-7/100")],
            b"fLaC",
        )]);
        let target = format!("{store}/obj?sig=1");
        let (api, api_seen) = serve(vec![http("302 Found", &[("Location", &target)], b"")]);
        let f = FileRef { id: ID.into(), thumb: false };
        let got = run(fetch_range(&client(), &api, Some("tok"), &f, (4, Some(7)), true)).unwrap();
        assert_eq!(got.status, 206);
        assert_eq!(got.content_type, "audio/flac");
        assert_eq!(got.content_range.as_deref(), Some("bytes 4-7/100"));
        assert_eq!(got.bytes, b"fLaC");
        assert!(api_seen.recv().unwrap().to_lowercase().contains("authorization: bearer tok"));
        let sent = store_seen.recv().unwrap().to_lowercase();
        assert!(sent.contains("range: bytes=4-7"));
        assert!(!sent.contains("authorization"));
    }

    #[test]
    fn a_range_past_the_end_is_answered_as_such() {
        let (store, _s) = serve(vec![http("416 Range Not Satisfiable", &[], b"")]);
        let target = format!("{store}/obj");
        let (api, _a) = serve(vec![http("302 Found", &[("Location", &target)], b"")]);
        let f = FileRef { id: ID.into(), thumb: false };
        let got = run(fetch_range(&client(), &api, Some("t"), &f, (999, None), true));
        assert_eq!(got.err(), Some(FileError::RangeNotSatisfiable));
    }

    #[test]
    fn a_partial_answer_without_a_plain_range_is_refused() {
        let (store, _s) = serve(vec![http("206 Partial Content", &[("Content-Range", "nonsense")], b"x")]);
        let target = format!("{store}/obj");
        let (api, _a) = serve(vec![http("302 Found", &[("Location", &target)], b"")]);
        let f = FileRef { id: ID.into(), thumb: false };
        let got = run(fetch_range(&client(), &api, Some("t"), &f, (0, None), true));
        assert_eq!(got.err(), Some(FileError::Upstream));
    }
}
