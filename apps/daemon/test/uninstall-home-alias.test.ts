// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { homeVerdict } from "../src/commands/uninstall.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("homeVerdict through a link in the path", () => {
  it("the user's home reached as alias/u is not offered for deletion", () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-home-alias-")));
    dirs.push(d);
    const home = path.join(d, "u");
    fs.mkdirSync(path.join(home, "agents"), { recursive: true });
    fs.writeFileSync(path.join(home, "keep.txt"), "mine");
    fs.symlinkSync(d, path.join(d, "alias"));
    const viaAlias = path.join(d, "alias", "u");
    expect(homeVerdict(viaAlias, home)).toBe("unverified");
    expect(homeVerdict(path.join(d, "alias"), home)).toBe("unverified");
    expect(homeVerdict(home, home)).toBe("unverified");
  });
  it("a real Baoboo folder inside the home is still ok", () => {
    const d = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "scratch-home-alias-replacement-")),
    );
    dirs.push(d);
    const b = path.join(d, "u", ".baoboo");
    fs.mkdirSync(path.join(b, "agents"), { recursive: true });
    fs.symlinkSync(d, path.join(d, "alias"));
    expect(homeVerdict(path.join(d, "alias", "u", ".baoboo"), path.join(d, "u"))).toBe("ok");
  });
});
