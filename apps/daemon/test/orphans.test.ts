// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { groupAlive, killGroup } from "../src/headless/proc.js";
import { orphanGroupIsOurs } from "../src/tasks/orphan-group.js";
import { processInfo } from "../src/core/proc.js";
import { onlyOn } from "./platform-skip.js";
import { spawnLeashed } from "./leash.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const proc = path.join(here, "..", "src", "headless", "proc.ts");
const stopSignals = path.join(here, "..", "src", "core", "stop-signals.ts");
const groups: number[] = [];
afterEach(() => {
  for (const g of groups.splice(0)) killGroup(g, "SIGKILL");
});
const REAP_MS = 10_000;
const waitGone = async (g: number, ms: number): Promise<boolean> => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (!groupAlive(g)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !groupAlive(g);
};

function runChild(mode: "settle" | "exit-now" | "throw" | "settle-look"): number {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-orph-"));
  const script = path.join(dir, "child.mjs");
  fs.writeFileSync(
    script,
    `import { startProcess, settleRunningGroups, groupAlive } from ${JSON.stringify(proc)};
     const h = startProcess({ command: "sh", args: ["-c", "trap '' TERM; sleep 60 & wait"], env: process.env, cwd: ${JSON.stringify(dir)}, timeoutMs: 600000, killGraceMs: 600000 });
     await new Promise((r) => setTimeout(r, 300));
     console.log(String(h.pid));
     // the grace outlasts every wait here, so the run's own SIGKILL timer never ends the group: only the shutdown wait or the exit hook can
     h.cancel(); // what stop() does: SIGTERM now, SIGKILL after the grace, in this process
     if (${JSON.stringify(mode)} === "settle") { await settleRunningGroups(500); process.exit(0); }
     if (${JSON.stringify(mode)} === "settle-look") {
       await settleRunningGroups(500);
       // still before this program exits (its exit hook cannot have run): only the wait's own SIGKILL can end the group
       const until = Date.now() + ${REAP_MS};
       while (groupAlive(h.pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
       console.log(groupAlive(h.pid) ? "alive" : "gone");
       process.exit(0);
     }
     if (${JSON.stringify(mode)} === "throw") throw new Error("crash");
     process.exit(0);`,
  );
  const r = spawnSync(process.execPath, ["--import", "tsx", script], {
    encoding: "utf8",
    timeout: 20_000,
  });
  fs.rmSync(dir, { recursive: true, force: true });
  const lines = r.stdout.trim().split("\n");
  const g = Number(lines[0]);
  expect(Number.isSafeInteger(g) && g > 1).toBe(true);
  groups.push(g);
  if (mode === "settle-look") expect(lines[1]).toBe("gone");
  return g;
}

describe.skipIf(onlyOn(["linux", "darwin"], "process groups"))("no orphan host processes", () => {
  it("stop then exit: the group that ignored SIGTERM is gone (the shutdown waits and SIGKILLs)", async () => {
    expect(await waitGone(runChild("settle"), REAP_MS)).toBe(true);
  }, 30_000);
  it("review: the shutdown's own wait SIGKILLs the group before the program exits (not only the exit hook)", async () => {
    expect(await waitGone(runChild("settle-look"), REAP_MS)).toBe(true);
  }, 30_000);
  it("an immediate exit still takes the group with it", async () => {
    expect(await waitGone(runChild("exit-now"), REAP_MS)).toBe(true);
  }, 30_000);
  it("an uncaught error too", async () => {
    expect(await waitGone(runChild("throw"), REAP_MS)).toBe(true);
  }, 30_000);

  it("after a crash: a group whose leader is gone and whose members are the run's is proven ours", async () => {
    const c = spawnLeashed("sh", ["-c", "sleep 60 & exit 0"], { stdio: "ignore" });
    const g = c.pid!;
    groups.push(g);
    const recordedStart = Date.now() - 100;
    await new Promise((r) => c.on("exit", r));
    await new Promise((r) => setTimeout(r, 200));
    expect(processInfo(g).alive).toBe(false);
    expect(groupAlive(g)).toBe(true);
    expect(orphanGroupIsOurs({ pid: g, procStart: recordedStart, selfStartMs: Date.now() })).toBe(
      true,
    );
    expect(
      orphanGroupIsOurs({
        pid: g,
        procStart: recordedStart,
        bootEpochMs: recordedStart + 10_000,
      }),
    ).toBe(false);
    expect(orphanGroupIsOurs({ pid: g, procStart: null })).toBe(false);
    expect(
      orphanGroupIsOurs({
        pid: g,
        procStart: recordedStart,
        selfStartMs: recordedStart - 60_000,
      }),
    ).toBe(false);
    expect(
      orphanGroupIsOurs({
        pid: g,
        procStart: recordedStart - 10_000,
        selfStartMs: Date.now(),
        maxRunMs: 5_000,
      }),
    ).toBe(false);
    killGroup(g, "SIGKILL");
    expect(await waitGone(g, REAP_MS)).toBe(true);
  });
});

async function hangUpChild(handled: boolean): Promise<number> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-hup-"));
  const script = path.join(dir, "child.mjs");
  fs.writeFileSync(
    script,
    `import { startProcess, settleRunningGroups } from ${JSON.stringify(proc)};
     import { OWNER_STOP_SIGNALS, onSignals } from ${JSON.stringify(stopSignals)};
     const h = startProcess({ command: "sh", args: ["-c", "trap '' TERM HUP; sleep 60 & wait"], env: process.env, cwd: ${JSON.stringify(dir)}, timeoutMs: 600000, killGraceMs: 600000 });
     if (${handled}) onSignals([...OWNER_STOP_SIGNALS, "SIGTERM"], () => { h.cancel(); void settleRunningGroups(500).finally(() => process.exit(0)); });
     await new Promise((r) => setTimeout(r, 300));
     console.log(String(h.pid));
     setInterval(() => {}, 1000);`,
  );
  const c = spawn(process.execPath, ["--import", "tsx", script], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const g = await new Promise<number>((resolve) => {
    let out = "";
    c.stdout!.on("data", (d: Buffer) => {
      out += String(d);
      if (out.includes("\n")) resolve(Number(out.trim().split("\n")[0]));
    });
  });
  groups.push(g);
  const ended = new Promise((r) => c.on("exit", r));
  c.kill("SIGHUP");
  await ended;
  fs.rmSync(dir, { recursive: true, force: true });
  return g;
}

describe.skipIf(onlyOn(["linux", "darwin"], "process groups"))("the terminal closing", () => {
  it("control: with Node's default for SIGHUP the program ends at once and the group is left running", async () => {
    const g = await hangUpChild(false);
    expect(await waitGone(g, 1000)).toBe(false);
  }, 30_000);
  it("with the stop signals handled, SIGHUP stops the runs: the group is gone", async () => {
    expect(await waitGone(await hangUpChild(true), REAP_MS)).toBe(true);
  }, 30_000);
  it("every run mode stops on the shared list (SIGHUP included), never on its own SIGINT alone", () => {
    const src = fs.readFileSync(path.join(here, "..", "src", "commands", "run-modes.ts"), "utf8");
    expect(src).not.toMatch(/process\.on\("SIGINT"/);
    expect(src.match(/onSignals\(/g)?.length).toBe(3);
  });
});
