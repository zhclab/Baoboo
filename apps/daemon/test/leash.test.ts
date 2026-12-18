// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { everyOf } from "./every.js";

const LEASH = path.resolve(__dirname, "leash.ts");
const PIDFILE = path.resolve(__dirname, "pid-file.ts");
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (f: () => boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (f()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return f();
};

const RUNNER = (maxMs: number): string => `
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { leashPids, loopGuard, nodeLeash, spawnLeashed } from ${JSON.stringify(LEASH)};
import { pidFromFile } from ${JSON.stringify(PIDFILE)};
const dir = process.argv[2];
const out = {};
const a = spawnLeashed("/bin/sh", ["-c", "trap '' TERM; while :; do sleep 1; done", "leashmarker-a"], { stdio: "ignore" }, { maxMs: ${maxMs} });
out.a = a.pid;
const b = spawn("/bin/sh", ["-c", ${"`"}$\{loopGuard(process.pid, ${Math.ceil(maxMs / 1000)})}; trap '' TERM; while alive; do sleep 1; done${"`"}, "leashmarker-b"], { stdio: "ignore" });
out.b = b.pid;
const c = spawn(process.execPath, ["-e", nodeLeash(process.pid, ${maxMs}) + "/*leashmarker-c*/"], { stdio: "ignore" });
out.c = c.pid;
// a double-forked daemon (the child of a child that exits): only a pid in a file
const pf = path.join(dir, "d.pid");
spawn("/bin/sh", ["-c", "/bin/sh '" + path.join(dir, "d.sh") + "' >/dev/null 2>&1 & exit 0", "leashmarker-d"], { stdio: "ignore" }).unref();
await new Promise((r) => { const t = setInterval(() => { if (fs.existsSync(pf) && fs.readFileSync(pf, "utf8").trim()) { clearInterval(t); r(); } }, 50); });
out.d = pidFromFile(pf);
out.watchers = [leashPids({ pids: [out.d], maxMs: ${maxMs} })];
console.log(JSON.stringify(out));
setInterval(() => {}, 1e6);
`;

describe("nothing of a killed run is left (leashPids, spawnLeashed, loopGuard, nodeLeash)", () => {
  const dirs: string[] = [];
  const runners: ChildProcess[] = [];
  const pids: number[] = [];
  afterEach(() => {
    for (const r of runners.splice(0))
      if (r.pid)
        try {
          process.kill(-r.pid, "SIGKILL");
        } catch {
        }
    for (const p of pids.splice(0))
      try {
        process.kill(p, "SIGKILL");
      } catch {
      }
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  async function start(maxMs = 120_000): Promise<{
    runner: ChildProcess;
    p: Record<"a" | "b" | "c" | "d", number>;
    watchers: number[];
  }> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leash-test-"));
    dirs.push(dir);
    const file = path.join(dir, "runner.mts");
    fs.writeFileSync(file, RUNNER(maxMs));
    fs.writeFileSync(
      path.join(dir, "d.sh"),
      `trap '' TERM\necho $$ > '${path.join(dir, "d.pid")}'\nwhile :; do sleep 1; done\n`,
    );
    const runner = spawn(process.execPath, [file, dir], {
      detached: true,
      stdio: ["ignore", "pipe", "inherit"],
    });
    runners.push(runner);
    let guard: NodeJS.Timeout | undefined;
    const text = await new Promise<string>((res, rej) => {
      let s = "";
      runner.stdout!.on("data", (d) => {
        s += d;
        if (s.includes("\n")) res(s);
      });
      runner.on("exit", () => rej(new Error("runner ended early: " + s)));
      guard = setTimeout(() => rej(new Error("runner too slow")), 20_000);
    }).finally(() => clearTimeout(guard));
    const o = JSON.parse(text) as Record<"a" | "b" | "c" | "d", number> & {
      watchers: (number | null)[];
    };
    const p = { a: o.a, b: o.b, c: o.c, d: o.d };
    pids.push(...Object.values(p));
    const watchers = o.watchers.filter((x): x is number => typeof x === "number");
    return { runner, p, watchers };
  }

  it("SIGKILL of the runner ends every process it started, and the watchers end too", async () => {
    const { runner, p, watchers } = await start();
    expect(Object.entries(p).map(([k, x]) => [k, alive(x)])).toEqual([
      ["a", true],
      ["b", true],
      ["c", true],
      ["d", true],
    ]);
    process.kill(runner.pid!, "SIGKILL");
    const gone = await until(() => everyOf(Object.values(p), (x) => !alive(x)), 10_000);
    expect(gone, JSON.stringify(Object.values(p).map((x) => [x, alive(x)]))).toBe(true);
    expect(await until(() => everyOf(watchers, (w) => !alive(w)), 8_000)).toBe(true);
  }, 40_000);

  it("a kill of the runner's whole group (what a timeout does) ends them too", async () => {
    const { runner, p } = await start();
    process.kill(-runner.pid!, "SIGKILL");
    expect(await until(() => everyOf(Object.values(p), (x) => !alive(x)), 10_000)).toBe(true);
  }, 40_000);

  it("a fake that ignores TERM still ignores TERM while its starter lives; SIGKILL ends it", async () => {
    const { p } = await start();
    for (const x of [p.a, p.b]) process.kill(x, "SIGTERM");
    await new Promise((r) => setTimeout(r, 2500));
    expect(alive(p.a)).toBe(true);
    expect(alive(p.b)).toBe(true);
    for (const x of [p.a, p.b]) process.kill(x, "SIGKILL");
    expect(await until(() => !alive(p.a) && !alive(p.b), 3_000)).toBe(true);
  }, 40_000);

  it("the deadline ends them although the runner lives", async () => {
    const { runner, p } = await start(2_000);
    expect(await until(() => everyOf(Object.values(p), (x) => !alive(x)), 10_000)).toBe(true);
    expect(alive(runner.pid!)).toBe(true);
  }, 40_000);
  it("a member of a leashed group outlives its leader: a killed runner still ends it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leash-test-"));
    dirs.push(dir);
    const file = path.join(dir, "orphan.mts");
    fs.writeFileSync(
      file,
      `import { spawnLeashed } from ${JSON.stringify(LEASH)};
const c = spawnLeashed("/bin/sh", ["-c", "sleep 300 & echo $!; exit 0", "leashmarker-orphan"], { stdio: ["ignore", "pipe", "ignore"] }, { maxMs: 120000 });
c.stdout.on("data", (d) => { console.log(String(d).trim()); });
setInterval(() => {}, 1e6);
`,
    );
    const runner = spawn(process.execPath, [file], {
      detached: true,
      stdio: ["ignore", "pipe", "inherit"],
    });
    runners.push(runner);
    const orphan = await new Promise<number>((res, rej) => {
      const t = setTimeout(() => rej(new Error("no orphan pid")), 20_000);
      runner.stdout!.once("data", (d) => (clearTimeout(t), res(Number(String(d).trim()))));
    });
    pids.push(orphan);
    await new Promise((r) => setTimeout(r, 2500));
    expect(alive(orphan)).toBe(true);
    process.kill(runner.pid!, "SIGKILL");
    expect(await until(() => !alive(orphan), 10_000)).toBe(true);
  }, 40_000);
});
