// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { fork, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { processAlive, teardownTemp } from "./leak-guard-teardown.js";

const WRITER = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures/write-guard/writer.mjs");
const kids: ChildProcess[] = [];
afterEach(async () => {
  for (const k of kids.splice(0)) {
    if (k.exitCode === null && k.signalCode === null) {
      const gone = new Promise((r) => k.once("exit", r));
      k.kill("SIGKILL");
      await gone;
    }
  }
});

async function writerIn(dir: string): Promise<ChildProcess> {
  fs.mkdirSync(dir, { recursive: true });
  const k = spawn(process.execPath, [WRITER, dir], { stdio: "ignore" });
  kids.push(k);
  const ready = path.join(dir, "..", `ready-${k.pid}`);
  for (let i = 0; i < 200 && !fs.existsSync(ready); i++)
    await new Promise((r) => setTimeout(r, 25));
  fs.rmSync(ready, { force: true });
  await new Promise((r) => setTimeout(r, 50));
  return k;
}

const OBEDIENT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures/write-guard/obedient-writer.mjs",
);

async function obedientIn(
  dir: string,
): Promise<{ k: ChildProcess; write: () => Promise<boolean> }> {
  fs.mkdirSync(dir, { recursive: true });
  const k = fork(OBEDIENT, [dir], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  kids.push(k);
  k.on("error", () => undefined);
  await new Promise<void>((r) => k.once("message", () => r()));
  const write = () =>
    new Promise<boolean>((r) => {
      if (k.exitCode !== null || k.signalCode !== null || !k.connected) return r(false);
      k.once("message", () => r(true));
      k.once("exit", () => r(false));
      try {
        k.send("write", (err) => {
          if (err) r(false);
        });
      } catch {
        r(false);
      }
    });
  return { k, write };
}

describe("removing a temp folder while a child is still alive", () => {
  it("the old order (remove, then kill) leaves the folder back whenever the live child writes in between: every time", async () => {
    for (let n = 0; n < 5; n++) {
      const dir = path.join(process.env.TMPDIR!, `proof-${n}`);
      const c = await obedientIn(dir);
      await c.write();
      fs.rmSync(dir, { recursive: true, force: true });
      expect(await c.write()).toBe(true);
      c.k.kill("SIGKILL");
      await new Promise((r) => c.k.once("exit", r));
      expect([n, fs.existsSync(dir)]).toEqual([n, true]);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("the fixed order (kill and reap, then remove): the child cannot write any more, and the folder stays gone: every time", async () => {
    for (let n = 0; n < 5; n++) {
      const dir = path.join(process.env.TMPDIR!, `fixed-obedient-${n}`);
      const c = await obedientIn(dir);
      await c.write();
      const aliveAtRemoval: boolean[] = [];
      const real = fs.rmSync;
      const spy = vi.spyOn(fs, "rmSync").mockImplementation(((p: fs.PathLike, o?: fs.RmOptions) => {
        if (String(p) === dir) aliveAtRemoval.push(processAlive(c.k.pid!));
        return real(p, o);
      }) as typeof fs.rmSync);
      let problems: string[];
      try {
        problems = await teardownTemp(dir, new Map([[c.k.pid!, "obedient writer"]]));
      } finally {
        spy.mockRestore();
      }
      expect(problems).toEqual([]);
      expect(aliveAtRemoval).toEqual([false]);
      expect(await c.write()).toBe(false);
      expect([n, fs.existsSync(dir)]).toEqual([n, false]);
    }
  }, 60_000);
});

describe("the leak guard's teardown (test/leak-guard-teardown.ts)", () => {
  it("a child still writing: it is killed and reaped first, then the folder goes and stays gone; the child is named", async () => {
    for (let n = 0; n < 5; n++) {
      const dir = path.join(process.env.TMPDIR!, `fixed-${n}`);
      const k = await writerIn(dir);
      const exited = new Promise((res) => k.once("exit", res));
      const problems = await teardownTemp(dir, new Map([[k.pid!, `node writer.mjs ${n}`]]));
      await exited;
      expect(problems).toEqual([]);
      await new Promise((r) => setTimeout(r, 100));
      expect([n, fs.existsSync(dir)]).toEqual([n, false]);
    }
  }, 60_000);

  it("a child that will not die is named, and its folder is left whole, not half removed", async () => {
    const dir = path.join(process.env.TMPDIR!, "stuck");
    fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "sub", "f"), "x");
    let t = 0;
    const problems = await teardownTemp(
      dir,
      new Map([[424242, "a program that ignores SIGKILL"]]),
      200,
      {
        kill: () => undefined,
        alive: () => true,
        sleep: async () => void (t += 25),
        now: () => t,
      },
    );
    expect(problems).toEqual([
      expect.stringMatching(
        /^child process would not stop within 200 ms: pid 424242: a program that ignores SIGKILL/,
      ),
    ]);
    expect(fs.readFileSync(path.join(dir, "sub", "f"), "utf8")).toBe("x");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("a folder that cannot be removed in time is named with what is left, never thrown", async () => {
    const dir = path.join(process.env.TMPDIR!, "busy");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "late"), "x");
    let t = 0;
    const real = fs.rmSync;
    const spy = vi.spyOn(fs, "rmSync").mockImplementation(() => {
      throw Object.assign(new Error("busy"), { code: "ENOTEMPTY" });
    });
    try {
      const problems = await teardownTemp(dir, new Map(), 100, {
        sleep: async () => void (t += 25),
        now: () => t,
      });
      expect(problems).toEqual([
        expect.stringMatching(/temp folder could not be removed \(ENOTEMPTY\).*still in it: late/),
      ]);
    } finally {
      spy.mockRestore();
      real(dir, { recursive: true, force: true });
    }
  });
});

describe("a removal that had to be retried is named, not hidden", () => {
  it("first removal fails (something wrote late), the retry succeeds: the file still fails, naming what was in the folder", async () => {
    const dir = path.join(process.env.TMPDIR!, "late-writer");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "tsx-501"), "x");
    const real = fs.rmSync;
    let calls = 0;
    const spy = vi.spyOn(fs, "rmSync").mockImplementation(((p: fs.PathLike, o?: fs.RmOptions) => {
      if (String(p) === dir && calls++ === 0)
        throw Object.assign(new Error("busy"), { code: "ENOTEMPTY" });
      return real(p, o);
    }) as typeof fs.rmSync);
    try {
      const problems = await teardownTemp(dir, new Map());
      expect(problems).toEqual([
        expect.stringMatching(
          /something still wrote into the temp folder after the file ended.*it held: tsx-501/,
        ),
      ]);
      expect(fs.existsSync(dir)).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});
