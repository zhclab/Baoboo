// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
const COMMANDS: &[&str] = &[
    "daemon_status",
    "daemon_list_agents",
    "daemon_replace_older",
    "daemon_ack_update",
    "daemon_stop_others",
    "daemon_remove_ended",
    "daemon_start_pairing",
    "daemon_pause",
    "daemon_resume",
    "daemon_connect_tools",
    "daemon_disconnect_tools",
    "sidecar_state",
    "file_save",
    "auth_begin_system_browser",
    "auth_cancel",
    "auth_interrupted",
    "auth_take_callback",
    "auth_token_get",
    "auth_token_set",
    "auth_token_clear",
    "owner_device_info",
    "owner_device_retire",
    "owner_sign_turn",
    "owner_sign_register",
    "owner_sign_permission",
    "desktop_notify",
    "desktop_launch_at_login",
    "desktop_notify_permission",
    "desktop_open_notification_settings",
    "auth_test_sign_in",
];

#[path = "src/door_rule.rs"]
#[allow(dead_code)]
mod door_rule;

fn test_door_cfg() {
    println!("cargo:rustc-check-cfg=cfg(baoboo_test_door)");
    println!("cargo:rerun-if-env-changed=BAOBOO_API_URL");
    println!("cargo:rerun-if-changed=src/door_rule.rs");
    if door_rule::door_on(std::env::var("BAOBOO_API_URL").ok().as_deref()) {
        println!("cargo:rustc-cfg=baoboo_test_door");
    }
}

fn main() {
    test_door_cfg();
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
