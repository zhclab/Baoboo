// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { notOn } from "../../daemon/test/platform-skip.js";
import { backgroundPids, sidecarPids, stopBackgroundOf } from "../scripts/lib/launch.mjs";

const kids: ChildProcess[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const k of kids.splice(0)) k.kill("SIGKILL");
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const until = async (f: () => boolean, ms = 8000): Promise<void> => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
};

function bundle() {
  const root = fs.mkdtempSync(path.join(process.env.BAOBOO_TEST_RUN_ROOT!, "app"));
  dirs.push(root);
  const app = path.join(root, "Baoboo.app");
  fs.mkdirSync(path.join(app, "Contents/MacOS"), { recursive: true });
  fs.symlinkSync(process.execPath, path.join(app, "Contents/MacOS/baoboo-node"));
  const main = path.join(root, "main.mjs");
  fs.writeFileSync(
    main,
    "setInterval(() => {}, 1000); process.on('SIGTERM', () => process.exit(0));",
  );
  const run = (...args: string[]): ChildProcess => {
    const k = spawn(path.join(app, "Contents/MacOS/baoboo-node"), [main, ...args], {
      stdio: "ignore",
    });
    kids.push(k);
    return k;
  };
  return { root, app, run };
}

describe.skipIf(notOn(["win32"], "packaged-app shell scripts"))("packaged-app scripts", () => {
  it("the sidecar is the `serve` process; the background program and its engines are not", async () => {
    const b = bundle();
    const sidecar = b.run("serve");
    const program = b.run("run");
    const engine = b.run("run", "--agent", "x");
    await until(() => sidecarPids(b.app).length === 1 && backgroundPids(b.app).length === 2);
    expect(sidecarPids(b.app)).toEqual([String(sidecar.pid)]);
    expect(backgroundPids(b.app).sort()).toEqual([String(program.pid), String(engine.pid)].sort());
  });

  it("stops the background program it started (by the lock in its throwaway home), then anything left of it", async () => {
    const b = bundle();
    const home = path.join(b.root, "home");
    fs.mkdirSync(path.join(home, "agents/d"), { recursive: true });
    const program = b.run("run");
    const engine = b.run("run", "--agent", "x");
    fs.writeFileSync(
      path.join(home, "runner.lock"),
      JSON.stringify({ pid: program.pid, role: "supervisor", since: new Date().toISOString() }),
    );
    fs.writeFileSync(
      path.join(home, "agents/d/engine.lock"),
      JSON.stringify({ pid: engine.pid, role: "engine", since: new Date().toISOString() }),
    );
    await until(() => backgroundPids(b.app).length === 2);
    const left = await stopBackgroundOf(home, b.app);
    expect(left).toEqual([]);
    expect(backgroundPids(b.app)).toEqual([]);
  });

  it("a lock left behind whose pid is now another program, or the app's Node.js started after the lock: never signalled", async () => {
    const b = bundle();
    const home = path.join(b.root, "home");
    fs.mkdirSync(path.join(home, "agents/d"), { recursive: true });
    fs.writeFileSync(path.join(home, "config.yaml"), "x\n");
    const tail = spawn("tail", ["-f", path.join(home, "config.yaml")], { stdio: "ignore" });
    kids.push(tail);
    const later = b.run("run");
    await until(() => backgroundPids(b.app).length === 1);
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    fs.writeFileSync(
      path.join(home, "runner.lock"),
      JSON.stringify({ pid: tail.pid, role: "supervisor", since: hourAgo }),
    );
    fs.writeFileSync(
      path.join(home, "agents/d/engine.lock"),
      JSON.stringify({ pid: later.pid, role: "engine", since: hourAgo }),
    );
    await stopBackgroundOf(home, b.app, 500);
    expect(() => process.kill(tail.pid!, 0)).not.toThrow();
    expect(() => process.kill(later.pid!, 0)).not.toThrow();
    expect(backgroundPids(b.app)).toEqual([String(later.pid)]);
  });

  it("a lock that says nowhere when it was taken proves nothing: never signalled", async () => {
    const b = bundle();
    const home = path.join(b.root, "home");
    fs.mkdirSync(home, { recursive: true });
    const program = b.run("run");
    await until(() => backgroundPids(b.app).length === 1);
    fs.writeFileSync(
      path.join(home, "runner.lock"),
      JSON.stringify({ pid: program.pid, role: "supervisor" }),
    );
    await stopBackgroundOf(home, b.app, 500);
    expect(() => process.kill(program.pid!, 0)).not.toThrow();
  });
});
