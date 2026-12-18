// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { lockFolder } from "../src/adapters/policy.js";
import { configureFolderLocks, folderLockFile } from "../src/core/folder-lock.js";
import { shortHome } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const daemonRoot = path.resolve(here, "..");
const RUNNER = path.join(here, "fixtures/engine/folder-runner.mts");

const kids: ChildProcess[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const k of kids.splice(0)) k.kill("SIGKILL");
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  configureFolderLocks(undefined);
});

const until = async (f: () => boolean, ms = 15_000, what = ""): Promise<void> => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timed out ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

function setup() {
  const home = shortHome();
  dirs.push(home);
  const locks = path.join(home, "locks", "folders");
  const work = path.join(home, "shared-work");
  fs.mkdirSync(work, { recursive: true });
  const log = path.join(home, "events.log");
  fs.writeFileSync(log, "");
  const events = (): Array<{ t: number; who: string; what: string }> =>
    fs
      .readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const [t, who, what] = l.split(" ");
        return { t: Number(t), who: who!, what: what! };
      });
  const until_ = (tag: string): string => `until:${path.join(home, `release-${tag}`)}`;
  const release = (tag: string): void => fs.writeFileSync(path.join(home, `release-${tag}`), "");
  const run = (
    tag: string,
    folder: string,
    hold: number | "until",
    waitMs = 20_000,
  ): ChildProcess => {
    const k = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        RUNNER,
        locks,
        folder,
        tag,
        log,
        hold === "until" ? until_(tag) : String(hold),
        String(waitMs),
      ],
      {
        cwd: daemonRoot,
        stdio: ["ignore", "inherit", "inherit"],
      },
    );
    kids.push(k);
    return k;
  };
  const at = (who: string, what: string) => events().find((e) => e.who === who && e.what === what);
  return { home, locks, work, events, run, at, release };
}

describe("one run at a time per working folder, across engine processes", () => {
  it("AI B's run in the folder AI A is working in waits, shows as queued, and starts only after A's run has ended", async () => {
    const w = setup();
    w.run("A", w.work, "until");
    await until(() => !!w.at("A", "start"), 15_000, "A start");
    const link = path.join(w.home, "link-to-work");
    fs.symlinkSync(w.work, link);
    w.run("B", link, 100);
    await until(() => !!w.at("B", "queued"), 15_000, "B queued");
    await new Promise((r) => setTimeout(r, 200));
    expect(w.at("B", "start")).toBeUndefined();
    w.release("A");
    await until(() => !!w.at("B", "end"), 20_000, "B end");
    const aEnd = w.at("A", "end")!;
    const bQueued = w.at("B", "queued")!;
    const bStart = w.at("B", "start")!;
    expect(bQueued).toBeDefined();
    expect(bQueued.t).toBeLessThan(aEnd.t);
    expect(bStart.t).toBeGreaterThanOrEqual(aEnd.t);
  }, 30_000);

  it("different folders do not wait for each other", async () => {
    const w = setup();
    const other = path.join(w.home, "other-work");
    fs.mkdirSync(other);
    w.run("A", w.work, "until");
    await until(() => !!w.at("A", "start"), 15_000, "A start");
    w.run("B", other, 50);
    await until(() => !!w.at("B", "end"), 20_000, "B end");
    expect(w.at("B", "queued")).toBeUndefined();
    expect(w.at("A", "end")).toBeUndefined();
    w.release("A");
  }, 30_000);

  it("an engine that dies while it holds the folder frees it at once (the kernel lets go; nothing stale)", async () => {
    const w = setup();
    const a = w.run("A", w.work, 60_000);
    await until(() => !!w.at("A", "start"), 15_000, "A start");
    w.run("B", w.work, 50);
    await until(() => !!w.at("B", "queued"), 15_000, "B queued");
    a.kill("SIGKILL");
    await until(() => !!w.at("B", "end"), 15_000, "B end");
    expect(w.at("A", "end")).toBeUndefined();
  }, 30_000);

  it("the wait across processes keeps its bound: past it the delivery ends 'folder busy' and gives up its place", async () => {
    const w = setup();
    w.run("A", w.work, "until");
    await until(() => !!w.at("A", "start"), 15_000, "A start");
    w.run("B", w.work, 50, 400);
    await until(() => !!w.at("B", "folder_busy"), 15_000, "B gave up");
    expect(w.at("B", "start")).toBeUndefined();
    expect(w.at("A", "end")).toBeUndefined();
    w.release("A");
  }, 30_000);

  it("in one process the queue is as before, and the folder's lock is released with the run", async () => {
    const w = setup();
    configureFolderLocks(w.locks);
    const first = await lockFolder(w.work, () => undefined, { waitMs: 5000, holdMs: 60_000 });
    let queued = 0;
    const second = lockFolder(w.work, () => queued++, { waitMs: 5000, holdMs: 60_000 });
    await new Promise((r) => setTimeout(r, 100));
    expect(queued).toBe(1);
    first!();
    const rel = await second;
    expect(rel).toBeDefined();
    rel!();
    expect(fs.existsSync(`${folderLockFile(w.work, w.locks)}.db`)).toBe(true);
  });
});
