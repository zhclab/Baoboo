// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rustCodeOnly } from "./rust-code-only.js";

const root = join(__dirname, "..", "src-tauri");
const lib = rustCodeOnly(readFileSync(join(root, "src", "lib.rs"), "utf8"));

describe("dropping files on the app window", () => {
  it("builds the main window with Tauri's drop handler off", () => {
    const start = lib.indexOf('WebviewWindowBuilder::new(app, "main"');
    expect(start).toBeGreaterThan(0);
    const chain = lib.slice(start, lib.indexOf(";", start));
    expect(chain).toContain(".disable_drag_drop_handler()");
  });
  it("no config turns the handler back on", () => {
    for (const f of ["tauri.conf.json", "tauri.windows.conf.json"]) {
      expect(readFileSync(join(root, f), "utf8")).not.toMatch(/dragDropEnabled"\s*:\s*true/);
    }
  });
  it("no Rust code listens to Tauri's own drop event (the page does)", () => {
    expect(lib).not.toMatch(/DragDrop|drag_drop_event/);
  });
});
