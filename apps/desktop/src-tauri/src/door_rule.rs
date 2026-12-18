// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

pub const PRODUCTION_API: &str = "https://api.heybaoboo.com";

pub fn door_on(api: Option<&str>) -> bool {
    let Some(a) = api else { return false };
    let a = a.trim().trim_end_matches('/');
    (a.starts_with("https://") || a.starts_with("http://")) && !a.eq_ignore_ascii_case(PRODUCTION_API)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_and_unset_builds_never_get_the_door() {
        for api in [
            None,
            Some(""),
            Some("   "),
            Some(PRODUCTION_API),
            Some("https://api.heybaoboo.com/"),
            Some(" https://api.heybaoboo.com "),
            Some("https://API.HEYBAOBOO.COM"),
            Some("HTTPS://API.HEYBAOBOO.COM/"),
            Some("file:///etc"),
            Some("api.test.example"),
        ] {
            assert!(!door_on(api), "{api:?}");
        }
    }

    #[test]
    fn a_test_server_build_gets_it() {
        assert!(door_on(Some("https://api.test.example")));
        assert!(door_on(Some("https://api.test.example/")));
        assert!(door_on(Some("http://127.0.0.1:3000")));
    }

    #[test]
    fn the_build_flag_follows_the_rule() {
        assert_eq!(cfg!(baoboo_test_door), door_on(option_env!("BAOBOO_API_URL")));
    }
}
