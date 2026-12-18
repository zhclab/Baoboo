// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decideConfinement } from "../src/adapters/policy.js";
import { isOwnUseOnly } from "../src/core/linux-limit.js";
import { bwrapArgv, claudeSandboxSettings, type BwrapPlan } from "../src/headless/sandbox.js";

const PLAN: BwrapPlan = {
  home: "/home/o",
  maskDirs: ["/home", "/mnt"],
  writable: ["/w"],
  readOnly: ["/usr/lib/node"],
  readOnlyFiles: ["/home/o/.gitconfig"],
  deny: ["/w/secret"],
};

const mainShapeSettings = (): Record<string, unknown> =>
  claudeSandboxSettings({
    execPolicy: "allow",
    denyPaths: [],
    workdir: "/w",
    mainShape: true,
  }) as unknown as Record<string, unknown>;

function linuxShapesWeak(): boolean {
  const s = mainShapeSettings() as {
    sandbox?: { filesystem?: { denyRead?: unknown[] } };
    permissions?: { blockWritesOutsideWorkingDirectories?: boolean };
  };
  const argv = bwrapArgv(PLAN, "claude", []);
  const noDenyRead = !s.sandbox?.filesystem?.denyRead?.length;
  const noWriteBlock = s.permissions?.blockWritesOutsideWorkingDirectories !== true;
  const sharedNet = !argv.includes("--unshare-net") && !argv.includes("--unshare-all");
  const wholeDisk = argv.join(" ").includes("--ro-bind / /");
  return noDenyRead || noWriteBlock || sharedNet || wholeDisk;
}

describe("a friend's run on Linux stays refused while the Linux shapes are weak", () => {
  it("a friend's (and a stranger's) run is refused on linux and win32; the owner's is not", () => {
    for (const platform of ["linux", "win32"] as const)
      for (const relation of ["friend", "stranger", undefined]) {
        const d = decideConfinement({ serverConfine: true, relation, platform });
        expect(d.ownUseOnly, `${platform} ${String(relation)}`).toBe(true);
      }
    expect(
      decideConfinement({ serverConfine: true, relation: "owner", platform: "linux" }).ownUseOnly,
    ).toBe(false);
    expect(
      decideConfinement({ serverConfine: true, relation: "friend", platform: "darwin" }).ownUseOnly,
    ).toBe(false);
  });

  it("the weak Linux shapes are exactly these (pinned; change only when they are made strong)", () => {
    const s = mainShapeSettings();
    expect(s).toEqual({
      disableAllHooks: true,
      sandbox: {
        enabled: true,
        allowUnsandboxedCommands: false,
        failIfUnavailable: true,
        autoAllowBashIfSandboxed: true,
      },
      permissions: { blockReadsOutsideWorkingDirectories: true, deny: [] },
    });
    expect(bwrapArgv(PLAN, "claude", ["-p"])).toEqual([
      "--die-with-parent",
      "--new-session",
      "--unshare-pid",
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--tmpfs",
      "/tmp",
      "--tmpfs",
      "/home",
      "--tmpfs",
      "/mnt",
      "--tmpfs",
      "/home/o",
      "--ro-bind-try",
      "/usr/lib/node",
      "/usr/lib/node",
      "--ro-bind-try",
      "/home/o/.gitconfig",
      "/home/o/.gitconfig",
      "--bind",
      "/w",
      "/w",
      "--tmpfs",
      "/w/secret",
      "--",
      "claude",
      "-p",
    ]);
    expect(linuxShapesWeak()).toBe(true);
  });

  it("coupling: the Linux refusal may be lifted only once the Linux shapes are no longer weak", () => {
    const refusedOnLinux = decideConfinement({
      serverConfine: true,
      relation: "friend",
      platform: "linux",
    }).ownUseOnly;
    expect(
      refusedOnLinux || !linuxShapesWeak(),
      "a friend's run on Linux would meet main's Claude settings and a bwrap with the whole disk and the network: keep own_use_only",
    ).toBe(true);
    expect(isOwnUseOnly("linux") || !linuxShapesWeak()).toBe(true);
  });

  it("both runners that build those shapes stop on the refusal before they start a run", () => {
    for (const f of ["../src/headless/executor.ts", "../src/adapters/wake-runner.ts"]) {
      const src = fs.readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
      expect(src, f).toMatch(/if \(confinement\.ownUseOnly\) \{[\s\S]{0,300}"own_use_only"/);
    }
  });
});
