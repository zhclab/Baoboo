#![cfg_attr(windows, windows_subsystem = "windows")]
// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
#![cfg_attr(not(windows), allow(dead_code))]

mod layout;
mod proto;
#[cfg(windows)]
mod ui;

use std::io::{BufRead, Read, Write};

const MAX_REQUEST: u64 = 64 * 1024;

pub fn emit(line: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

fn main() {
    let mut line = String::new();
    let read = std::io::stdin()
        .lock()
        .take(MAX_REQUEST)
        .read_line(&mut line);
    let req = match read {
        Ok(_) => proto::parse_request(&line),
        Err(_) => None,
    };
    let Some(req) = req else {
        emit(&proto::refusal());
        return;
    };
    #[cfg(windows)]
    ui::run(req);
    #[cfg(not(windows))]
    emit(&proto::decision(&req, false, &[]));
}
