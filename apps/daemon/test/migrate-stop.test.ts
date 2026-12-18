// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { notOn } from "./platform-skip.js";
import { migrateCommand, MIGRATE_STOP } from "../src/commands/migrate.js";
import type { LockInfo } from "../src/core/lock.js";
import type { ProcessFacts } from "../src/core/holder-identity.js";
import type { MigrationStep } from "../src/core/migrate/runner.js";

const dirs: string[] = [];
const kids: number[] = [];
afterEach(() => {
  for (const p of kids.splice(0))
    try {
      process.kill(p, "SIGKILL");
    } catch {
    }
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-scratch-mig-"));
  dirs.push(d);
  return d;
};
const SINCE = "2026-11-01T00:00:00.000Z";
function oldHome(): string {
  const h = tmp();
  fs.mkdirSync(path.join(h, "agents", "dev1"), { recursive: true });
  fs.writeFileSync(path.join(h, "config.yaml"), "server: https://example.invalid\n");
  return h;
}
const writeLock = (h: string, l: Partial<LockInfo>): void =>
  fs.writeFileSync(path.join(h, "agents", "dev1", "engine.lock"), JSON.stringify(l));
const OLD_RUN: ProcessFacts = {
  exe: "/usr/local/bin/node",
  startEpochMs: Date.parse(SINCE) - 1500,
  command: "node /usr/local/lib/node_modules/baoboo-cli/dist/cli.js run",
};
function step(): MigrationStep & { runs: number } {
  const s = {
    id: "a",
    thing: "the a part",
    runs: 0,
    verify: ({ home }: { home: string }) => fs.existsSync(path.join(home, "a.txt")),
    run: ({ home }: { home: string }) => {
      s.runs++;
      fs.writeFileSync(path.join(home, "a.txt"), "ok");
    },
  };
  return s as MigrationStep & { runs: number };
}
const never = (): never => {
  throw new Error("must not be called");
};

function fakeHolder(h: string, lock: Partial<LockInfo>) {
  let held: LockInfo | undefined = lock as LockInfo;
  const kills: string[] = [];
  return {
    kills,
    deps: {
      holder: (f: string) => (f.endsWith(path.join("dev1", "engine.lock")) ? held : undefined),
      kill: (pid: number, s: NodeJS.Signals) => {
        kills.push(`${pid} ${s}`);
        held = undefined;
        fs.rmSync(path.join(h, "agents", "dev1", "engine.lock"), { force: true });
      },
      sleep: async () => {},
      waitMs: 1000,
    },
  };
}

describe("baoboo migrate --stop-earlier (the Mac installer's way to stop a 0.2.x copy)", () => {
  it("the kernel says it is the lock's own 0.2.x Baoboo: SIGTERM, said, then the migration runs", async () => {
    const h = oldHome();
    writeLock(h, { pid: 4242, role: "run", since: SINCE });
    const f = fakeHolder(h, { pid: 4242, role: "run", since: SINCE });
    const s = step();
    const out: string[] = [];
    const code = await migrateCommand({
      home: h,
      out: (l) => out.push(l),
      steps: [s],
      stopEarlier: true,
      stopDeps: { ...f.deps, identify: async () => OLD_RUN },
    });
    expect(f.kills).toEqual(["4242 SIGTERM"]);
    expect(out[0]).toBe(MIGRATE_STOP.stopped);
    expect(s.runs).toBe(1);
    expect(code).toBe(0);
  });

  const notHolders: [string, Partial<LockInfo>, ProcessFacts][] = [
    [
      "a pid used again by a program started after the lock was written",
      { pid: 4242, role: "run", since: SINCE },
      {
        exe: "/usr/bin/tail",
        startEpochMs: Date.parse(SINCE) + 3_600_000,
        command: "tail -f /Users/x/.baoboo/config.yaml",
      },
    ],
    [
      "a Node.js named Baoboo, started after the lock",
      { pid: 4242, role: "run", since: SINCE },
      { ...OLD_RUN, startEpochMs: Date.parse(SINCE) + 60_000 },
    ],
    [
      "argv says baoboo, the kernel says another program",
      { pid: 4242, role: "run", since: SINCE },
      { ...OLD_RUN, exe: "/usr/bin/less" },
    ],
    ["a lock that says nowhere when it was taken", { pid: 4242, role: "run" }, OLD_RUN],
    ["nothing the kernel says can be read", { pid: 4242, role: "run", since: SINCE }, {}],
  ];
  for (const [what, lock, facts] of notHolders)
    it(`${what}: never signalled, nothing migrated, and the owner is told how to go on`, async () => {
      const h = oldHome();
      writeLock(h, lock);
      const f = fakeHolder(h, lock);
      const s = step();
      const out: string[] = [];
      const code = await migrateCommand({
        home: h,
        out: (l) => out.push(l),
        steps: [s],
        stopEarlier: true,
        stopDeps: { ...f.deps, identify: async () => facts },
      });
      expect(f.kills).toEqual([]);
      expect(s.runs).toBe(0);
      expect(code).toBe(1);
      expect(out).toEqual([MIGRATE_STOP.notStopped]);
    });

  it("a 0.2.x copy that does not stop in time: said, nothing migrated", async () => {
    const h = oldHome();
    writeLock(h, { pid: 4242, role: "run", since: SINCE });
    const s = step();
    const out: string[] = [];
    const lock = { pid: 4242, role: "run", since: SINCE } as LockInfo;
    const code = await migrateCommand({
      home: h,
      out: (l) => out.push(l),
      steps: [s],
      stopEarlier: true,
      stopDeps: {
        holder: (f) => (f.includes("dev1") ? lock : undefined),
        identify: async () => OLD_RUN,
        kill: () => {},
        sleep: async () => {},
        waitMs: 0,
      },
    });
    expect(code).toBe(1);
    expect(out).toEqual([MIGRATE_STOP.notStopped]);
    expect(s.runs).toBe(0);
  });

  it("nothing of 0.2.x running: nothing signalled, nothing said about it, the migration runs", async () => {
    const h = oldHome();
    const s = step();
    const out: string[] = [];
    const code = await migrateCommand({
      home: h,
      out: (l) => out.push(l),
      steps: [s],
      stopEarlier: true,
      stopDeps: { identify: never, kill: never },
    });
    expect(code).toBe(0);
    expect(s.runs).toBe(1);
    expect(out).not.toContain(MIGRATE_STOP.stopped);
  });

  it.skipIf(notOn(["win32"], "sleep and POSIX pids"))(
    "without --stop-earlier nothing is ever signalled (plain `baoboo migrate` is as before)",
    async () => {
      const h = oldHome();
      const other = spawn("sleep", ["30"], { stdio: "ignore" });
      kids.push(other.pid!);
      writeLock(h, { pid: other.pid!, role: "run", since: SINCE });
      const code = await migrateCommand({
        home: h,
        out: () => {},
        steps: [step()],
        stopDeps: { identify: never, kill: never },
      });
      expect(code).toBe(1);
      expect(() => process.kill(other.pid!, 0)).not.toThrow();
    },
  );

  it("--stop-earlier goes only with the plain migration", async () => {
    const out: string[] = [];
    expect(
      await migrateCommand({
        home: oldHome(),
        out: (l) => out.push(l),
        check: true,
        stopEarlier: true,
      }),
    ).toBe(1);
    expect(out[0]).toMatch(/^Usage: baoboo migrate/);
  });

  it("the words never use the banned terms", () => {
    for (const l of Object.values(MIGRATE_STOP))
      expect(l).not.toMatch(/\b(bind|roster|daemon|wake)/i);
  });

  it.skipIf(notOn(["win32"], "ps and POSIX signals"))(
    "for real: a stale 0.2.x lock whose pid is now `tail -f <home>/config.yaml` is never signalled",
    async () => {
      const h = oldHome();
      const child = spawn("tail", ["-f", path.join(h, "config.yaml")], { stdio: "ignore" });
      kids.push(child.pid!);
      await new Promise((r) => setTimeout(r, 300));
      writeLock(h, {
        pid: child.pid!,
        role: "run",
        since: new Date(Date.now() - 3_600_000).toISOString(),
      });
      const s = step();
      const out: string[] = [];
      const code = await migrateCommand({
        home: h,
        out: (l) => out.push(l),
        steps: [s],
        stopEarlier: true,
      });
      expect(code).toBe(1);
      expect(out).toEqual([MIGRATE_STOP.notStopped]);
      expect(s.runs).toBe(0);
      expect(() => process.kill(child.pid!, 0)).not.toThrow();
    },
  );
  it.skipIf(notOn(["win32"], "ps and POSIX signals"))(
    "for real: the 0.2.x `baoboo run` that took the lock (Node.js, started before it) is stopped, then the data is migrated",
    async () => {
      const h = oldHome();
      const script = path.join(tmp(), "baoboo-old-run.mjs");
      const lockFile = path.join(h, "agents", "dev1", "engine.lock");
      fs.writeFileSync(
        script,
        `import fs from "node:fs"; process.on("SIGTERM", () => { fs.rmSync(${JSON.stringify(lockFile)}, { force: true }); process.exit(0); }); setInterval(() => {}, 1000);\n`,
      );
      const child = spawn(process.execPath, [script], { stdio: "ignore" });
      kids.push(child.pid!);
      const gone = new Promise((r) => child.on("exit", r));
      await new Promise((r) => setTimeout(r, 300));
      writeLock(h, { pid: child.pid!, role: "run", since: new Date().toISOString() });
      const s = step();
      const out: string[] = [];
      const code = await migrateCommand({
        home: h,
        out: (l) => out.push(l),
        steps: [s],
        stopEarlier: true,
      });
      await gone;
      expect(out[0]).toBe(MIGRATE_STOP.stopped);
      expect(s.runs).toBe(1);
      expect(code).toBe(0);
    },
  );
});
