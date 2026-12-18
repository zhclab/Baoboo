// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use url::Url;

pub fn is_app_origin(u: &Url) -> bool {
    match u.scheme() {
        "tauri" => u.host_str() == Some("localhost"),
        "http" | "https" => {
            u.host_str() == Some("tauri.localhost")
                || (cfg!(debug_assertions) && matches!(u.host_str(), Some("localhost") | Some("127.0.0.1")))
        }
        _ => false,
    }
}

pub fn link_to_open(u: &Url) -> Option<String> {
    if is_app_origin(u) {
        return None;
    }
    match u.scheme() {
        "http" | "https" if u.host_str().is_some() => Some(u.as_str().to_string()),
        _ => None,
    }
}

pub fn may_navigate(u: &Url) -> bool {
    is_app_origin(u) || matches!(u.scheme(), "about" | "blob" | "data")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn web_links_open_in_the_browser() {
        assert_eq!(link_to_open(&u("https://example.com/a?b=1#c")).as_deref(), Some("https://example.com/a?b=1#c"));
        assert_eq!(link_to_open(&u("http://example.com")).as_deref(), Some("http://example.com/"));
    }

    #[test]
    fn nothing_but_http_and_https_is_opened() {
        for s in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "mailto:a@b.c",
            "tel:123",
            "baoboo://auth/callback",
            "ftp://example.com/x",
            "vscode://open",
            "x-apple.systempreferences:com.apple.preference",
        ] {
            assert_eq!(link_to_open(&u(s)), None, "{s}");
        }
    }

    #[test]
    fn the_windows_own_pages_stay_inside() {
        for s in ["tauri://localhost/chats", "http://tauri.localhost/", "https://tauri.localhost/x"] {
            assert!(is_app_origin(&u(s)), "{s}");
            assert_eq!(link_to_open(&u(s)), None, "{s}");
            assert!(may_navigate(&u(s)), "{s}");
        }
    }

    #[test]
    fn a_lookalike_is_a_web_link_and_never_the_app() {
        for s in ["https://tauri.localhost.evil.example/", "https://evil.example/tauri.localhost", "tauri://evil/"] {
            assert!(!is_app_origin(&u(s)), "{s}");
        }
        assert!(link_to_open(&u("https://tauri.localhost.evil.example/")).is_some());
        assert!(!may_navigate(&u("https://example.com")));
        assert!(!may_navigate(&u("file:///x")));
    }

    #[test]
    fn inline_documents_may_load_but_are_not_opened() {
        for s in ["about:blank", "blob:tauri://localhost/1", "data:text/plain,hi"] {
            assert!(may_navigate(&u(s)), "{s}");
            assert_eq!(link_to_open(&u(s)), None, "{s}");
        }
    }
}
