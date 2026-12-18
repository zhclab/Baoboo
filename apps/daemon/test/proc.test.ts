// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { groupAlive, killGroup, startProcess } from "../src/headless/proc.js";

const base = { env: { PATH: "/usr/bin:/bin" }, cwd: "/", killGraceMs: 200 };

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("process runner", () => {
  it("captures stdout/stderr and the exit code, writing stdin once and closing it", async () => {
    const r = await startProcess({
      ...base,
      command: "/bin/sh",
      args: ["-c", "cat; echo err >&2; exit 3"],
      stdin: "hello",
      timeoutMs: 5000,
    }).result;
    expect(r).toMatchObject({ exitCode: 3, stdout: "hello", timedOut: false, cancelled: false });
    expect(r.stderr).toBe("err\n");
  });

  it("a cancel after the run ended sends nothing and starts no timer", async () => {
    const sent: string[] = [];
    const h = startProcess({
      ...base,
      command: "/bin/sh",
      args: ["-c", "exit 0"],
      timeoutMs: 5000,
      killGraceMs: 20,
      backstopMs: 20,
      signals: { alive: () => false, kill: (_p, sig) => void sent.push(sig) },
    });
    await h.result;
    const before = sent.length;
    h.cancel();
    await new Promise((r) => setTimeout(r, 100));
    expect(sent.slice(before)).toEqual([]);
  });

  it("stdin is /dev/null when no input is given (a CLI that reads stdin would otherwise hang)", async () => {
    const r = await startProcess({
      ...base,
      command: "/bin/sh",
      args: ["-c", "cat; echo done"],
      timeoutMs: 5000,
    }).result;
    expect(r.stdout).toBe("done\n");
    expect(r.exitCode).toBe(0);
  });

  it("reports a process that cannot start", async () => {
    const r = await startProcess({
      ...base,
      command: "/nonexistent/cli",
      args: [],
      timeoutMs: 5000,
    }).result;
    expect(r.spawnError).toMatch(/ENOENT/);
    expect(r.exitCode).toBeNull();
  });

  it("on timeout kills the whole process group, including grandchildren that ignore SIGTERM", async () => {
    const script = `(trap '' TERM; sleep 60) & echo $! ; echo $$ ; wait`;
    const h = startProcess({
      ...base,
      command: "/bin/sh",
      args: ["-c", script],
      timeoutMs: 400,
      killGraceMs: 300,
    });
    const r = await h.result;
    expect(r.timedOut).toBe(true);
    const pids = r.stdout.trim().split("\n").map(Number);
    expect(pids).toHaveLength(2);
    await new Promise((res) => setTimeout(res, 100));
    for (const pid of pids) expect(alive(pid)).toBe(false);
    expect(h.pid !== undefined && groupAlive(h.pid)).toBe(false);
    expect(r.durationMs).toBeLessThan(5000);
  });

  it("cancel() kills the group and flags it", async () => {
    const h = startProcess({
      ...base,
      command: "/bin/sh",
      args: ["-c", "sleep 60 & echo $!; wait"],
      timeoutMs: 60_000,
    });
    await new Promise((res) => setTimeout(res, 150));
    h.cancel();
    const r = await h.result;
    expect(r.cancelled).toBe(true);
    expect(r.timedOut).toBe(false);
    await new Promise((res) => setTimeout(res, 50));
    expect(alive(Number(r.stdout.trim()))).toBe(false);
  });

  it("keeps the limit even when one big chunk arrives at once (not only chunk by chunk)", async () => {
    const big = "x".repeat(20_000);
    const r = await startProcess({
      ...base,
      command: "/bin/sh",
      args: ["-c", `printf '%s' ${big}; printf 'END'`],
      timeoutMs: 10_000,
      maxBytes: 4096,
    }).result;
    expect(r.stdout.length).toBeLessThanOrEqual(4096);
    expect(r.stdout.endsWith("END")).toBe(true);
  });
  it("keeps only the tail of a runaway output", async () => {
    const r = await startProcess({
      ...base,
      command: "/bin/sh",
      args: [
        "-c",
        "i=0; while [ $i -lt 2000 ]; do echo line-$i-xxxxxxxxxxxxxxxxxxxx; i=$((i+1)); done",
      ],
      timeoutMs: 10_000,
      maxBytes: 4096,
    }).result;
    expect(r.stdout.length).toBeLessThan(4096 + 100);
    expect(r.stdout).toContain("line-1999");
  });

  it("a stalled event loop after the CLI exits does not lose output still waiting in the pipe", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "process-test-"));
    const mark = path.join(dir, "written");
    const helper = `setTimeout(() => { process.stdout.write("LAST\\n", () => { require("fs").writeFileSync(${JSON.stringify(mark)}, "1"); setTimeout(() => {}, 1500); }); }, 100);`;
    const leader = `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}], { detached: true, stdio: ["ignore", "inherit", "inherit"] }).unref(); process.stdout.write("first\\n");`;
    let stalled = false;
    try {
      const r = await startProcess({
        ...base,
        command: process.execPath,
        args: ["-e", leader],
        timeoutMs: 20_000,
        signals: {
          alive: (pid) => {
            if (!stalled) {
              stalled = true;
              queueMicrotask(() => {
                const cell = new Int32Array(new SharedArrayBuffer(4));
                const end = Date.now() + 15_000;
                while (!fs.existsSync(mark) && Date.now() < end) Atomics.wait(cell, 0, 0, 20);
                Atomics.wait(cell, 0, 0, 700);
              });
            }
            return groupAlive(pid);
          },
          kill: killGroup,
        },
      }).result;
      expect(fs.existsSync(mark)).toBe(true);
      expect(r.stdout).toBe("first\nLAST\n");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a clean exit while a process outside the group keeps writing ends soon after, as exited 0, never as timed out", async () => {
    const helper = `const t = setInterval(() => process.stdout.write("tick\\n"), 100); setTimeout(() => clearInterval(t), 15000);`;
    const leader = `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}], { detached: true, stdio: ["ignore", "inherit", "inherit"] }).unref(); process.stdout.write("done\\n");`;
    const t0 = Date.now();
    const r = await startProcess({
      ...base,
      command: process.execPath,
      args: ["-e", leader],
      timeoutMs: 14_000,
    }).result;
    expect(r.timedOut).toBe(false);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.startsWith("done\n")).toBe(true);
    expect(Date.now() - t0).toBeLessThan(7000);
  });
});

describe("cancel() after the run finished", () => {
  it("sends no signal and arms no timer", async () => {
    const sent: string[] = [];
    const h = startProcess({
      ...base,
      command: process.execPath,
      args: ["-e", "process.stdout.write('done\\n')"],
      timeoutMs: 20_000,
      killGraceMs: 50,
      signals: {
        alive: groupAlive,
        kill: (pid, sig) => {
          sent.push(sig);
          killGroup(pid, sig);
        },
      },
    });
    const r = await h.result;
    expect(r.exitCode).toBe(0);
    const before = sent.length;
    h.cancel();
    await new Promise((ok) => setTimeout(ok, 300));
    expect(sent.slice(before)).toEqual([]);
    expect(r.cancelled).toBe(false);
  });
});
