// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { HOST_FAILURES } from "@baoboo/protocol";
import { macFolderNote } from "../src/tasks/mac-folder-note.js";
import { classifyHostFailure } from "../src/status/host-failure.js";

const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mac-permissions-")));
for (const f of ["Documents", "Desktop", "Downloads"])
  fs.mkdirSync(path.join(HOME, f, "app"), { recursive: true });
fs.mkdirSync(path.join(HOME, "code", "app"), { recursive: true });
afterAll(() => fs.rmSync(HOME, { recursive: true, force: true }));
describe("macFolderNote", () => {
  it("names the folder before macOS asks, and the switch for a refusal", () => {
    for (const f of ["Documents", "Desktop", "Downloads"]) {
      const n = macFolderNote(`${HOME}/${f}/app`, { userHome: HOME, platform: "darwin" });
      expect(n, f).toContain(`your ${f} folder`);
      expect(n).toContain("System Settings > Privacy & Security > Files and Folders");
      expect(n).toContain("If you started it from Terminal, turn on Terminal there.");
      for (const s of n!.split(/(?<=\.)\s+/)) expect(s.length).toBeLessThanOrEqual(120);
    }
  });
  it("a folder that cannot be examined says nothing (nothing is known about a prompt there)", () => {
    const file = path.join(HOME, "plain-file");
    fs.writeFileSync(file, "x");
    expect(
      macFolderNote(path.join(file, "inside", "app"), { userHome: HOME, platform: "darwin" }),
    ).toBeUndefined();
  });
  it("says nothing for an ordinary folder or another system", () => {
    expect(
      macFolderNote(`${HOME}/code/app`, { userHome: HOME, platform: "darwin" }),
    ).toBeUndefined();
    expect(
      macFolderNote(`${HOME}/Documents/app`, { userHome: HOME, platform: "linux" }),
    ).toBeUndefined();
  });
});

describe("a refused folder names the switch", () => {
  it("EPERM and 'Operation not permitted' are host_config, whose fix names Files and Folders", () => {
    expect(classifyHostFailure({ host: "claude-code", spawnError: "EPERM" })).toBe("host_config");
    expect(
      classifyHostFailure({ host: "codex", text: "ls: Documents: Operation not permitted" }),
    ).toBe("host_config");
    expect(HOST_FAILURES.host_config.ownerFix).toContain(
      "System Settings > Privacy & Security > Files and Folders",
    );
    expect(HOST_FAILURES.host_config.ownerFix).toContain(
      "If you started it from Terminal, turn on Terminal there.",
    );
    for (const s of HOST_FAILURES.host_config.ownerFix.split(/(?<=\.)\s+/))
      expect(s.length).toBeLessThanOrEqual(120);
  });
});
