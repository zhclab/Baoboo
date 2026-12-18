// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pinnedProject, pinRoots } from "../src/core/path-identity.js";
import { runSandbox } from "../src/tasks/sandbox-run.js";
import { newOwnerToken } from "../src/tasks/sandbox-copy.js";
import { BUILTIN_HOST_RULES } from "../src/session-bind/host-rules.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-cr3i-")));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function gitProject(p: string, file: string): void {
  fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(p, file), "x\n");
  for (const a of [
    ["init", "-q"],
    ["add", "-A"],
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "init"],
  ])
    spawnSync("git", a, { cwd: p });
}

function input(proj: string, stillThere: () => boolean) {
  const dataDir = path.join(tmp, "data");
  fs.mkdirSync(path.join(dataDir, "agents", "h1"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "cache"), { recursive: true });
  return {
    claudeBin: "/nonexistent",
    cacheDir: path.join(tmp, "cache"),
    home: os.homedir(),
    project: proj,
    stillThere,
    dataDir,
    agentDir: path.join(dataDir, "agents", "h1"),
    sourceSessionId: "s1",
    forkId: "",
    forkKey: "e".repeat(32),
    ownerToken: newOwnerToken(),
    continueFork: false,
    mcpConfig: "",
    toolNames: [],
    prompt: () => "x",
    aiHandle: "h1-cr3i",
    otherAiHandles: [],
    timeoutMs: 10_000,
    envBase: process.env,
    rules: BUILTIN_HOST_RULES,
    exportDir: path.join(tmp, "export"),
    taskId: "e".repeat(32),
    freeBytes: () => 1e12,
    mayStart: () => false,
  } as Parameters<typeof runSandbox>[0];
}

describe("the Sandbox copy is of the project that was verified", () => {
  it("the project swapped after its pin: the copy is dropped, project_gone, nothing runs", async () => {
    const proj = path.join(tmp, "proj");
    gitProject(proj, "README.md");
    const [pin] = pinRoots([proj]);
    fs.renameSync(proj, `${proj}.orig`);
    gitProject(proj, "secret.txt");
    const res = await runSandbox(input(proj, () => pinnedProject(pin) === proj));
    expect(res.started).toBe(false);
    expect(res).toMatchObject({ outcome: "failed", reason: "project_gone" });
    const left = fs.readdirSync(path.join(tmp, "cache"), { recursive: true }).map(String);
    expect(left.some((f) => f.endsWith("secret.txt"))).toBe(false);
  });

  it("the project unchanged: the copy is made and the run goes on to its start check", async () => {
    const proj = path.join(tmp, "proj");
    gitProject(proj, "README.md");
    const [pin] = pinRoots([proj]);
    const res = await runSandbox(input(proj, () => pinnedProject(pin) === proj));
    expect(res.started).toBe(false);
    expect(res.outcome).toBe("cancelled");
  });
});
