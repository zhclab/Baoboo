// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

describe("the Mac installer names the tray item as it is", () => {
  const quit = /const QUIT_APP: &str = "([^"]+)";/.exec(
    read("apps/desktop/src-tauri/src/lib.rs"),
  )?.[1];
  const script = read("tools/install/install-macos.sh");
  it("reads the tray constant", () => {
    expect(quit).toMatch(/^Quit Baoboo/);
  });
  it("says it in every 'Baoboo is open' line", () => {
    const lines = script.split("\n").filter((l) => l.includes("Baoboo is open. Quit it first"));
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const l of lines) expect(l).toContain(`choose ${quit})`);
  });
  it("keeps no older name of it", () => {
    expect(script).not.toContain("leave AIs as they are");
  });
});
