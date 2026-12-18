// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readyCommand } from "../src/commands/status-ready.js";
import { RunnerServer } from "../src/core/runner-sock.js";
import { shortHome } from "./helpers.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const f of cleanups.splice(0).reverse()) await f();
});
async function runnerOn(home: string, version: string): Promise<void> {
  const s = new RunnerServer(home, version, {
    request: async () => ({ ais: [], stopping: false }),
    closed: () => undefined,
  });
  await s.start();
  cleanups.push(() => s.close());
}
const snapshot = (dir: string): string =>
  fs
    .readdirSync(dir)
    .sort()
    .map((f) => (f.startsWith("runner.") ? f : f + ":" + fs.statSync(`${dir}/${f}`).mtimeMs))
    .join("|");

describe("status --ready", () => {
  it("no program answers: exit 1, says so, no version", async () => {
    const home = shortHome();
    const out: string[] = [];
    expect(
      await readyCommand({ home, expect: "0.3.1", out: (l) => out.push(l), timeoutMs: 300 }),
    ).toBe(1);
    expect(out.join("\n")).toMatch(/not answering/);
  });
  it("an older version of the same protocol still answers: exit 2 and it names that version", async () => {
    const home = shortHome();
    await runnerOn(home, "0.3.0");
    const out: string[] = [];
    expect(await readyCommand({ home, expect: "0.3.1", out: (l) => out.push(l) })).toBe(2);
    expect(out.join("\n")).toContain("0.3.0");
    expect(out.join("\n")).not.toMatch(/ready/i);
  });
  it("the new version answers: exit 0 and prints the version", async () => {
    const home = shortHome();
    await runnerOn(home, "0.3.1");
    const out: string[] = [];
    expect(await readyCommand({ home, expect: "0.3.1", out: (l) => out.push(l) })).toBe(0);
    expect(out).toEqual(["Baoboo is ready (version 0.3.1)."]);
  });
  it("without --expect any answering version is ready", async () => {
    const home = shortHome();
    await runnerOn(home, "0.3.0");
    expect(await readyCommand({ home, out: () => undefined })).toBe(0);
  });
  it("is read-only and local: no network call, no file written or changed in the data folder", async () => {
    const home = shortHome();
    await runnerOn(home, "0.3.1");
    const fetchSpy = vi.fn(() => Promise.reject(new Error("network used")));
    vi.stubGlobal("fetch", fetchSpy);
    const before = snapshot(home);
    await readyCommand({ home, expect: "0.3.1", out: () => undefined });
    await readyCommand({ home, expect: "9.9.9", out: () => undefined });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(snapshot(home)).toBe(before);
  });
});

describe("status --ready through the real entry", () => {
  const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "baoboo.mjs");
  const run = (home: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
    new Promise<{ code: number | null; out: string; ms: number }>((resolve) => {
      const t0 = Date.now();
      const e: NodeJS.ProcessEnv = { ...process.env, BAOBOO_HOME: home, ...env };
      for (const k of Object.keys(env)) if (env[k] === undefined) delete e[k];
      const p = spawn(process.execPath, [entry, ...args], {
        env: e,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      p.stdout.on("data", (d) => (out += String(d)));
      p.stderr.on("data", (d) => (out += String(d)));
      p.on("exit", (code) => resolve({ code, out, ms: Date.now() - t0 }));
    });
  it("exits 0 for the expected version, 2 for another one, 1 when nobody answers", async () => {
    const home = shortHome();
    const none = await run(home, ["status", "--ready", "--expect", "0.3.1"]);
    expect(none.code).toBe(1);
    await runnerOn(home, "0.3.1");
    const ok = await run(home, ["status", "--ready", "--expect", "0.3.1"]);
    expect([ok.code, ok.out.trim()]).toEqual([0, "Baoboo is ready (version 0.3.1)."]);
    const old = await run(home, ["status", "--ready", "--expect", "0.4.0"]);
    expect(old.code).toBe(2);
    expect(old.ms).toBeLessThan(5000);
  }, 60_000);
  it("is read-only through the entry: update-check.json and last-update.json are untouched and no update check starts", async () => {
    const home = shortHome();
    await runnerOn(home, "0.3.1");
    const files = {
      "update-check.json": JSON.stringify({ latest: "99.0.0", checked_at: 1, notified_at: 1 }),
      "last-update.json": JSON.stringify({
        from: "0.1.0",
        to: "0.2.0",
        at: "2026-01-01T00:00:00.000Z",
      }),
    };
    for (const [f, c] of Object.entries(files)) fs.writeFileSync(`${home}/${f}`, c);
    const r = await run(home, ["status", "--ready", "--expect", "0.3.1"], {
      BAOBOO_NO_UPDATE_CHECK: undefined,
      CI: undefined,
    });
    expect(r.code).toBe(0);
    for (const [f, c] of Object.entries(files))
      expect(fs.readFileSync(`${home}/${f}`, "utf8")).toBe(c);
    expect(
      fs
        .readdirSync(home)
        .filter((f) => f.includes("update"))
        .sort(),
    ).toEqual(Object.keys(files).sort());
  }, 60_000);
});
