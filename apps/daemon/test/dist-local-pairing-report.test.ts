// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { versionInfo } from "../src/version.js";
import { localPairingReport } from "../src/commands/status-ready.js";
import { newDataVersion, writeDataVersion } from "../src/core/migrate/data-version.js";

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-local-pairing-report-"));
  roots.push(dir);
  return dir;
}
const observe = (home: string) =>
  fs
    .readdirSync(home)
    .sort()
    .map((file) => ({
      file,
      text: fs.readFileSync(path.join(home, file), "utf8"),
      mtime: fs.statSync(path.join(home, file)).mtimeMs,
    }));
function current(home: string): void {
  const record = newDataVersion({ from: "none", myVersion: versionInfo().version });
  record.state = "complete";
  writeDataVersion(home, record);
}

describe("installer's local pairing report (no runtime or account)", () => {
  it("reports an absent data folder as empty without creating it", () => {
    const absent = path.join(scratch(), "absent");
    expect(localPairingReport(absent)).toBe("empty");
    expect(fs.existsSync(absent)).toBe(false);
  });

  it.each([
    ["agents: []\n", "empty"],
    ["agents:\n  - {handle: synthetic, actor_id: fake, device_id: dummy}\n", "configured"],
    ["agents: [\n", "unknown"],
    ["version: 99\nagents: []\n", "unknown"],
  ])("gives only the local-state label %j when settings are present", (yaml, label) => {
    const home = scratch();
    current(home);
    fs.writeFileSync(path.join(home, "config.yaml"), yaml);
    const before = observe(home);
    expect(localPairingReport(home)).toBe(label);
    expect(observe(home)).toEqual(before);
  });

  it("does not read through the ordinary migration gate when old data needs an update", () => {
    const home = scratch();
    fs.writeFileSync(path.join(home, "config.yaml"), "agents: []\n");
    const before = observe(home);
    expect(localPairingReport(home)).toBe("unknown");
    expect(observe(home)).toEqual(before);
  });
});
