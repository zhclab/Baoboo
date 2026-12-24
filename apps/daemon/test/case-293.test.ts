// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { setBeforeCommitForTest } from "../src/core/replace-file.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autoUpdateOnce, startAutoUpdater, type AutoUpdateDeps } from "../src/core/auto-update.js";
import { makeTestReleaseKey, signingFetch } from "./release-test-key.js";
import {
  GRACE_MS,
  MAX_FAILED_STARTS,
  NOTES_MAX,
  ROLLED_BACK_LINE,
  cleanNotes,
  confirmIfStable,
  markOnline,
  ROLLED_BACK_NO_SERVICE_LINE,
  SURVIVE_MS,
  createUpdateWatch,
  guardStartup,
  markCleanStop,
  markSurvived,
  noteEngineCrash,
  onProgramStart,
  readPending,
  recordInstalled,
  rollBack,
  takeLastUpdate,
  updatedLine,
} from "../src/core/update-guard.js";
import { expectEvery } from "./every.js";
import {
  RESTART_BUSY_TEXT,
  STOP_WAIT_S,
  askRunnerRestart,
  buildPlist,
  buildUnit,
} from "../src/commands/service.js";
import { OLDER_OFFER_TEXT } from "../src/commands/update.js";
import { drainBoundMs } from "../src/commands/run-drain.js";
import { UPDATE_DRAIN_MS } from "../src/core/supervisor.js";

let root: string;
let home: string;
let live: string;
let prev: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "update-rollback-"));
  home = path.join(root, "home");
  fs.mkdirSync(home);
  live = path.join(root, "baoboo-cli");
  prev = path.join(root, ".baoboo-cli-prev");
  for (const [d, v] of [
    [live, "NEW"],
    [prev, "OLD"],
  ] as const) {
    fs.mkdirSync(path.join(d, "bin"), { recursive: true });
    fs.writeFileSync(path.join(d, "bin", "baoboo.mjs"), v);
  }
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const installed = (notes?: string) =>
  recordInstalled(home, { from: "1.0.0", to: "1.1.0", ...(notes ? { notes } : {}), now: 1000 });

describe("one plain line of what changed", () => {
  it("cleans the notes to one short sentence", () => {
    expect(cleanNotes("  a\n b  ")).toBe("a b");
    expect(cleanNotes("")).toBeUndefined();
    expect(cleanNotes(5)).toBeUndefined();
    expect(cleanNotes("x".repeat(500))!.length).toBeLessThanOrEqual(NOTES_MAX);
    expect(NOTES_MAX).toBeLessThanOrEqual(120);
    expect(updatedLine("1.1.0", "Answers keep running.")).toBe(
      "Baoboo updated to 1.1.0. Answers keep running.",
    );
    expect(updatedLine("1.1.0")).toBe("Baoboo updated to 1.1.0.");
  });
  it("is told once, and only after the new version is online", () => {
    installed("It is faster.");
    onProgramStart(home, "1.1.0");
    expect(takeLastUpdate(home)).toBeUndefined();
    markOnline(home, "1.1.0");
    expect(takeLastUpdate(home)).toBe("Baoboo updated to 1.1.0. It is faster.");
    expect(takeLastUpdate(home)).toBeUndefined();
  });
});

const dieYoung = (n: number, t0 = 10_000): string[] => {
  const seen: string[] = [];
  for (let i = 0; i < n; i++) seen.push(onProgramStart(home, "1.1.0", t0 + i * 1000).action);
  return seen;
};

describe("the earlier version is kept and put back", () => {
  it("asks for the rollback on the start after the third that died young", () => {
    installed();
    expect(dieYoung(MAX_FAILED_STARTS)).toEqual(["watch", "watch", "watch"]);
    expect(onProgramStart(home, "1.1.0", 10_000 + MAX_FAILED_STARTS * 1000).action).toBe(
      "rollback",
    );
  });
  it("starts that ended cleanly, or lived past the survive time, never count (a computer that was off, no network, no AI)", () => {
    installed();
    for (let i = 0; i < 6; i++) {
      expect(onProgramStart(home, "1.1.0", 10_000 + i * 1000).action).not.toBe("rollback");
      markCleanStop(home, "1.1.0");
    }
    expect(readPending(home)?.starts).toBe(0);
    onProgramStart(home, "1.1.0", 100_000);
    for (let i = 0; i < 5; i++)
      expect(onProgramStart(home, "1.1.0", 100_000 + SURVIVE_MS * (i + 1)).action).toBe("none");
    expect(readPending(home)?.survived_at).toBeDefined();
  });
  it("a program that stays up with no AI online is never rolled back, and the earlier copy goes after ten minutes", () => {
    installed();
    onProgramStart(home, "1.1.0", 10_000);
    expect(markSurvived(home, "1.1.0", 20_000)).toBe(true);
    expect(confirmIfStable(home, 20_000 + GRACE_MS - 1, live)).toBe(false);
    expect(fs.existsSync(prev)).toBe(true);
    expect(confirmIfStable(home, 20_000 + GRACE_MS, live)).toBe(true);
    expect(fs.existsSync(prev)).toBe(false);
    expect(fs.readFileSync(path.join(live, "bin", "baoboo.mjs"), "utf8")).toBe("NEW");
  });
  it("engine crashes with no reason count only until an AI is online", () => {
    installed();
    expect(noteEngineCrash(home, "1.1.0")).toBe(false);
    expect(noteEngineCrash(home, "1.1.0")).toBe(false);
    expect(noteEngineCrash(home, "1.1.0")).toBe(true);
    installed();
    markOnline(home, "1.1.0", 2000);
    for (let i = 0; i < 5; i++) expect(noteEngineCrash(home, "1.1.0")).toBe(false);
  });
  it("puts the earlier copy back, marks the version failed, and says so", () => {
    installed("New.");
    const p = readPending(home)!;
    expect(rollBack(home, p, 5000, live)).toBe(true);
    expect(fs.readFileSync(path.join(live, "bin", "baoboo.mjs"), "utf8")).toBe("OLD");
    expect(fs.existsSync(prev)).toBe(false);
    expect(readPending(home)).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(path.join(home, "auto-update.json"), "utf8")).failed).toEqual(
      { version: "1.1.0", at: 5000 },
    );
    expect(takeLastUpdate(home)).toBe(ROLLED_BACK_LINE);
  });
  it("the rollback keeps an opt-out saved while it ran, and every other field", () => {
    installed("New.");
    const p = readPending(home)!;
    const af = path.join(home, "auto-update.json");
    fs.writeFileSync(af, JSON.stringify({ checked_at: 7 }));
    let done = false;
    setBeforeCommitForTest((file) => {
      if (!done && file === af) {
        done = true;
        fs.writeFileSync(af, JSON.stringify({ checked_at: 7, auto: false }));
      }
    });
    try {
      expect(rollBack(home, p, 5000, live)).toBe(true);
    } finally {
      setBeforeCommitForTest(undefined);
    }
    expect(JSON.parse(fs.readFileSync(af, "utf8"))).toEqual({
      checked_at: 7,
      auto: false,
      failed: { version: "1.1.0", at: 5000 },
    });
  });
  it("the folders are worked out, never read from update-pending.json", () => {
    installed();
    const evil = path.join(root, "evil");
    fs.mkdirSync(evil);
    fs.writeFileSync(path.join(evil, "keep"), "x");
    const f = path.join(home, "update-pending.json");
    fs.writeFileSync(
      f,
      JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), live: evil, prev: evil }),
    );
    expect(rollBack(home, readPending(home)!, 5000, live)).toBe(true);
    expect(fs.readFileSync(path.join(evil, "keep"), "utf8")).toBe("x");
    expect(fs.readFileSync(path.join(live, "bin", "baoboo.mjs"), "utf8")).toBe("OLD");
  });
  it("moves nothing when the earlier copy is gone, and gives the true step", () => {
    installed();
    fs.rmSync(prev, { recursive: true });
    expect(rollBack(home, readPending(home)!, 1, live)).toBe(false);
    expect(fs.readFileSync(path.join(live, "bin", "baoboo.mjs"), "utf8")).toBe("NEW");
    expect(takeLastUpdate(home)).toMatch(/run:\n {2}baoboo update/);
  });
  it("releases the earlier copy only after ten minutes online", () => {
    installed();
    markOnline(home, "1.1.0", 2000);
    expect(confirmIfStable(home, 2000 + GRACE_MS - 1, live)).toBe(false);
    expect(fs.existsSync(prev)).toBe(true);
    expect(confirmIfStable(home, 2000 + GRACE_MS, live)).toBe(true);
    expect(fs.existsSync(prev)).toBe(false);
    expect(readPending(home)).toBeUndefined();
  });
  it("ignores a pending update that is not the running version", () => {
    installed();
    expect(onProgramStart(home, "1.0.0").action).toBe("none");
  });
});

describe("the wiring the background program uses", () => {
  const lines: string[] = [];
  const say = (l: string): void => void lines.push(l);
  beforeEach(() => {
    lines.length = 0;
  });
  it("a start after three that died young puts the earlier copy back; under the login service the line is true and it restarts", async () => {
    installed();
    dieYoung(MAX_FAILED_STARTS);
    const code = await guardStartup({
      home,
      version: "1.1.0",
      out: say,
      service: true,
      restartExit: 75,
      live,
      now: 20_000,
    });
    expect(code).toBe(75);
    expect(lines).toEqual([ROLLED_BACK_LINE]);
    expect(fs.readFileSync(path.join(live, "bin", "baoboo.mjs"), "utf8")).toBe("OLD");
  });
  it("a run started by hand ends, and the line says the one step instead of claiming it is running", async () => {
    installed();
    dieYoung(MAX_FAILED_STARTS);
    const code = await guardStartup({
      home,
      version: "1.1.0",
      out: say,
      service: false,
      restartExit: 75,
      live,
      now: 20_000,
    });
    expect(code).toBe(0);
    expect(lines).toEqual([ROLLED_BACK_NO_SERVICE_LINE]);
    expect(ROLLED_BACK_NO_SERVICE_LINE).toMatch(/run:\n {2}baoboo run$/);
    expect(takeLastUpdate(home)).toBe(ROLLED_BACK_NO_SERVICE_LINE);
  });
  it("a healthy first start does nothing", async () => {
    installed();
    expect(
      await guardStartup({
        home,
        version: "1.1.0",
        out: say,
        service: true,
        restartExit: 75,
        live,
      }),
    ).toBeUndefined();
    expect(lines).toEqual([]);
  });
  describe("the watch", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());
    const mk = (service: boolean, stops: string[]) =>
      createUpdateWatch({
        home,
        version: "1.1.0",
        out: say,
        service,
        stop: (h) => void stops.push(h),
        live,
      });
    it("ten quiet minutes with no AI online roll nothing back, and the program counts as started well", () => {
      installed();
      const stops: string[] = [];
      const w = mk(true, stops);
      onProgramStart(home, "1.1.0");
      w.arm();
      vi.advanceTimersByTime(SURVIVE_MS + 1000);
      expect(readPending(home)?.survived_at).toBeDefined();
      vi.advanceTimersByTime(GRACE_MS * 3);
      expect(stops).toEqual([]);
      expect(lines).toEqual([]);
      expect(fs.readFileSync(path.join(live, "bin", "baoboo.mjs"), "utf8")).toBe("NEW");
      expect(fs.existsSync(prev)).toBe(false);
      w.disarm();
    });
    it("an AI online releases the earlier copy ten minutes later", () => {
      installed();
      const w = mk(true, []);
      w.arm();
      w.onFirstOnline();
      vi.advanceTimersByTime(GRACE_MS + 2000);
      expect(fs.existsSync(prev)).toBe(false);
      w.disarm();
    });
    it("the third unexplained engine crash puts the earlier copy back and restarts under a service", () => {
      installed();
      const stops: string[] = [];
      const w = mk(true, stops);
      w.arm();
      w.onEngineCrash();
      w.onEngineCrash();
      expect(stops).toEqual([]);
      w.onEngineCrash();
      expect(stops).toEqual(["restart"]);
      expect(fs.readFileSync(path.join(live, "bin", "baoboo.mjs"), "utf8")).toBe("NEW");
      w.disarm();
    });
    it("the same crashes in a run started by hand stop it and say the step", () => {
      installed();
      const stops: string[] = [];
      const w = mk(false, stops);
      w.arm();
      for (let i = 0; i < 3; i++) w.onEngineCrash();
      expect(stops).toEqual(["stop"]);
      expect(lines).toEqual([
        "The update didn't start well. To go back to the earlier version, run:\n  baoboo run",
      ]);
      w.disarm();
    });
    it("with no update pending the watch does nothing at all", () => {
      const stops: string[] = [];
      const w = mk(true, stops);
      w.arm();
      for (let i = 0; i < 5; i++) w.onEngineCrash();
      vi.advanceTimersByTime(GRACE_MS * 3);
      expect(stops).toEqual([]);
      expect(lines).toEqual([]);
    });
    it("a clean stop keeps the next start from counting", () => {
      installed();
      const w = mk(true, []);
      onProgramStart(home, "1.1.0", 1000);
      w.onCleanStop();
      expect(readPending(home)?.running_since).toBeUndefined();
    });
  });
});

describe("an older offer is never answered with --force", () => {
  it("says the true step (the command path is pinned by the approve-from-a-session test)", () => {
    expect(OLDER_OFFER_TEXT).not.toMatch(/--force|BAOBOO_FORCE/);
    expectEvery(OLDER_OFFER_TEXT.split(/(?<=\.)\s/), (x) => x.length <= 120, "sentence length");
  });
  it("install.sh no longer offers BAOBOO_FORCE in its refusals", () => {
    const sh = fs.readFileSync(path.join(__dirname, "..", "packaging", "install.sh"), "utf8");
    const lines = sh.split("\n").filter((l) => /die "/.test(l));
    expect(lines.filter((l) => /BAOBOO_FORCE/.test(l))).toEqual([]);
  });
  it("the refusal for an older offer does not send the owner to a command that answers 'nothing to do'", () => {
    const sh = fs.readFileSync(path.join(__dirname, "..", "packaging", "install.sh"), "utf8");
    const l = sh.split("\n").find((x) => /is installed and \$VERSION is older/.test(x)) ?? "";
    expect(l).toMatch(/Nothing to do/);
    expect(l).not.toMatch(/run: baoboo update/);
  });
});

describe("the restart waits for running answers", () => {
  it("gives the login service time to stop after the drain", () => {
    expect(STOP_WAIT_S).toBeGreaterThanOrEqual(Math.ceil(drainBoundMs([{}]) / 1000));
    const i = { node: "/n", script: "/s", home: "/h" };
    expect(buildPlist(i)).toContain(`<key>ExitTimeOut</key>\n  <integer>${STOP_WAIT_S}</integer>`);
    expect(buildUnit(i)).toContain(`TimeoutStopSec=${STOP_WAIT_S}`);
  });
  it("a program that holds the lock but does not answer is busy, never killed", async () => {
    fs.writeFileSync(
      path.join(home, "runner.lock"),
      JSON.stringify({ pid: process.pid, role: "runner", since: new Date().toISOString() }),
    );
    const r = await askRunnerRestart(home, {
      waitMs: 30,
      retryMs: 5,
      sleep: (ms) => new Promise((x) => setTimeout(x, Math.min(ms, 5))),
    });
    expect(r.kind).toBe("busy");
    expect(RESTART_BUSY_TEXT).toMatch(/not restarted/);
    expect(RESTART_BUSY_TEXT).toMatch(/baoboo service restart/);
  });
  it("with no program, it is idle", async () => {
    expect((await askRunnerRestart(home, { waitMs: 30, retryMs: 5 })).kind).toBe("idle");
  });
});

describe("the drain is capped", () => {
  it("is under the run bound's double and over one run", () => {
    expect(UPDATE_DRAIN_MS).toBeGreaterThan(20 * 60_000);
    expect(UPDATE_DRAIN_MS).toBeLessThan(drainBoundMs([{}]));
  });
});

describe("a raised minimum version updates within minutes", () => {
  const KEY = makeTestReleaseKey();
  const H = "c".repeat(64);
  const mk = (ran: string[]): AutoUpdateDeps => ({
    home,
    env: { BAOBOO_DL_BASE: "https://dl.test/x" },
    execPath: process.execPath,
    currentVersion: "1.0.0",
    releaseKeys: [KEY.pub],
    fetch: signingFetch(KEY, (async (url: string) =>
      String(url).endsWith("latest.json")
        ? new Response(
            JSON.stringify({ version: "1.1.0", sha256: H, notes_en: "Answers keep running." }),
            { status: 200 },
          )
        : new Response("#!/bin/sh\n", { status: 200 })) as unknown as typeof fetch),
    inFlight: () => false,
    runInstaller: async (_s, e) => (ran.push(String(e.BAOBOO_KEEP_PREVIOUS)), 0),
    restartService: async () => ({ kind: "requested" }),
    log: { info() {}, warn() {} },
  });
  it("a daily check that ran an hour ago is skipped, the nudge is not; it keeps the earlier copy and records the notes", async () => {
    fs.writeFileSync(
      path.join(home, "auto-update.json"),
      JSON.stringify({ checked_at: Date.now() - 3_600_000 }),
    );
    const ran: string[] = [];
    expect(await autoUpdateOnce(mk(ran))).toBe("not_due");
    const stop = startAutoUpdater(mk(ran), { firstMs: 3_600_000, nudgeMs: 50 });
    stop.nudge(() => true);
    for (let i = 0; i < 100 && ran.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    stop();
    expect(ran).toEqual(["1"]);
    expect(readPending(home)?.to).toBe("1.1.0");
    markOnline(home, "1.1.0");
    expect(takeLastUpdate(home)).toBe("Baoboo updated to 1.1.0. Answers keep running.");
  });
  it("does not try a version that was rolled back, for a day", async () => {
    fs.writeFileSync(
      path.join(home, "auto-update.json"),
      JSON.stringify({ failed: { version: "1.1.0", at: Date.now() }, checked_at: 0 }),
    );
    const ran: string[] = [];
    expect(await autoUpdateOnce(mk(ran), true)).toBe("not_due");
    expect(ran).toEqual([]);
  });
});
