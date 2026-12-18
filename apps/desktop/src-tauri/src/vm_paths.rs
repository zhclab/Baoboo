// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

use std::path::Path;

const FIXED: [&str; 6] = [
    ".volta/bin",
    ".local/share/mise/shims",
    ".asdf/shims",
    ".nvm/current/bin",
    "Library/Application Support/fnm/aliases/default/bin",
    ".local/share/fnm/aliases/default/bin",
];

pub fn version_manager_dirs(home: &str) -> Vec<String> {
    let mut out: Vec<String> = FIXED
        .iter()
        .map(|f| format!("{home}/{f}"))
        .filter(|p| Path::new(p).is_dir())
        .collect();
    let nvm = format!("{home}/.nvm/versions/node");
    if let Ok(rd) = std::fs::read_dir(&nvm) {
        let mut found: Vec<(Vec<u64>, String)> = rd
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                let key = name
                    .strip_prefix('v')?
                    .split('.')
                    .map(|x| x.parse::<u64>().ok())
                    .collect::<Option<Vec<u64>>>()?;
                let bin = format!("{nvm}/{name}/bin");
                Path::new(&bin).is_dir().then_some((key, bin))
            })
            .collect();
        found.sort_by(|a, b| b.0.cmp(&a.0));
        out.extend(found.into_iter().map(|(_, bin)| bin));
    }
    out.retain(|p| !p.contains(':'));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch(tag: &str) -> String {
        let d = crate::home::guard::temp_dir(&format!("vm-paths-{tag}"));
        fs::create_dir_all(&d).unwrap();
        d.to_string_lossy().into_owned()
    }

    #[test]
    fn nothing_installed_adds_nothing() {
        let h = scratch("none");
        assert!(version_manager_dirs(&h).is_empty());
        fs::remove_dir_all(&h).unwrap();
    }

    #[test]
    fn the_folders_that_exist_in_order_nvm_newest_first() {
        let h = scratch("some");
        for d in [
            ".volta/bin",
            ".asdf/shims",
            ".nvm/versions/node/v18.20.4/bin",
            ".nvm/versions/node/v22.11.0/bin",
            ".nvm/versions/node/v9.0.0/bin",
            ".nvm/versions/node/system",
            ".nvm/versions/node/v20.1.0",
        ] {
            fs::create_dir_all(format!("{h}/{d}")).unwrap();
        }
        assert_eq!(
            version_manager_dirs(&h),
            vec![
                format!("{h}/.volta/bin"),
                format!("{h}/.asdf/shims"),
                format!("{h}/.nvm/versions/node/v22.11.0/bin"),
                format!("{h}/.nvm/versions/node/v18.20.4/bin"),
                format!("{h}/.nvm/versions/node/v9.0.0/bin"),
            ]
        );
        fs::remove_dir_all(&h).unwrap();
    }

    #[test]
    fn a_folder_with_a_colon_is_left_out() {
        let base = scratch("colon");
        let h = format!("{base}:x");
        fs::create_dir_all(format!("{h}/.volta/bin")).unwrap();
        assert!(version_manager_dirs(&h).is_empty());
        fs::remove_dir_all(&h).unwrap();
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn an_npm_installed_claude_under_nvm_is_found_on_the_path_it_builds() {
        let h = scratch("claude");
        let bin = format!("{h}/.nvm/versions/node/v22.11.0/bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(format!("{bin}/claude"), "#!/bin/sh\n").unwrap();
        let path = version_manager_dirs(&h).join(":");
        assert!(path
            .split(':')
            .any(|d| Path::new(&format!("{d}/claude")).is_file()));
        fs::remove_dir_all(&h).unwrap();
    }
}
