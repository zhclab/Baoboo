// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const lib = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src-tauri/src/lib.rs"),
  "utf8",
);

it("the tray's Quit leaves the AIs as they are, next to how to take them offline", () => {
  expect(lib).toMatch(/const QUIT_APP: &str = "Quit Baoboo \(leave background AIs running\)";/);
  expect(lib).toMatch(/MenuItem::with_id\(app, "quit", QUIT_APP/);
  expect(lib).toMatch(/"Quit Baoboo and take my AIs offline \(they may restart at login\)"/);
  expect(lib).toMatch(/MenuItem::with_id\(app, "quit_offline", QUIT_OFFLINE, true/);
  expect(lib).toMatch(/"quit_offline" => quit_offline\(app\.clone\(\)\)/);
  expect(lib).toMatch(/sup\.request\("stop_background"/);
  for (const w of ["bind", "roster", "daemon", "wake"]) {
    expect(
      lib
        .match(/(pub const QUIT_OFFLINE(_FAILED)?: &str = |\s+)"[^"]*"/g)
        ?.join(" ")
        .toLowerCase(),
    ).not.toContain(w);
  }
  expect(lib).toMatch(/const PAUSE_AIS: &str = "Take my AIs offline";/);
  expect(lib).toMatch(/const RESUME_AIS: &str = "Bring my AIs back online";/);
  expect(lib).toMatch(/"pause", "Take my AIs offline"/);
});

it("the tray failure dialog says which step to repeat", () => {
  expect(lib).toContain('"Baoboo couldn\'t check your AIs. Quit Baoboo and open it again."');
  expect(lib).toContain(
    "Baoboo couldn't confirm the change. Open Baoboo and check your AIs before using the tray menu again.",
  );
  expect(lib).not.toContain("Choose Take my AIs offline in the tray menu again.");
  expect(lib).toContain("Status: Your AIs are offline. Choose Bring my AIs back online.");
  expect(lib).not.toContain("then Bring online.");
});

it("the tray has a Try again item that restarts the helper, and the supervisor never gives up", () => {
  const supervisor = fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src-tauri/src/supervisor.rs"),
    "utf8",
  );
  expect(lib).toMatch(/const TRAY_TRY_AGAIN: &str = "Try again";/);
  expect(lib).toMatch(/MenuItem::with_id\(app, "retry", TRAY_TRY_AGAIN/);
  expect(lib).toMatch(/"retry" => app\.state::<AppState>\(\)\.supervisor\.retry_now\(\)/);
  expect(lib).toMatch(/retry\.set_enabled\(sidecar == SidecarState::Backoff\)/);
  expect(supervisor).not.toContain("giving up");
  expect(supervisor).not.toContain("GiveUp");
  expect(supervisor).not.toContain("max_failures");
  expect(supervisor).not.toMatch(/SidecarState::Failed|^\s+Failed,/m);
  expect(supervisor).toMatch(/cap: Duration::from_secs\(300\)/);
});
