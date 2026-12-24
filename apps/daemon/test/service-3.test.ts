// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { fixtureApiEnv } from "./fixture-api.js";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { serviceCommand, unitPath, type ServiceDeps } from "../src/commands/service.js";
import { RESTART_EXIT, startSupervisor } from "../src/core/supervisor.js";
import { shortHome } from "./helpers.js";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function linuxDecoy(active: boolean) {
  const userHome = shortHome();
  const home = shortHome();
  cleanups.push(() => fs.rmSync(userHome, { recursive: true, force: true }));
  cleanups.push(() => fs.rmSync(home, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = { XDG_RUNTIME_DIR: "/run/user/1000" };
  const calls: string[][] = [];
  const deps: ServiceDeps = {
    platform: "linux",
    userHome,
    uid: 1000,
    env,
    launchctl: async () => ({ code: 1, out: "" }),
    systemctl: async (a) => {
      calls.push(a);
      if (a[0] === "is-active")
        return { code: active ? 0 : 3, out: active ? "active" : "inactive" };
      return { code: 0, out: "" };
    },
  };
  const script = path.join(userHome, "baoboo.mjs");
  fs.writeFileSync(script, "");
  const said: string[] = [];
  const install = (over: NodeJS.ProcessEnv = {}) =>
    serviceCommand({
      sub: "install",
      home,
      deps,
      env: { ...env, PATH: "/usr/bin", ...over },
      argv1: script,
      out: (l) => said.push(l),
    });
  return { userHome, home, env, deps, calls, said, install };
}

describe("install over a running unit", () => {
  it("a changed unit of a running service is restarted by systemd when no background program answers", async () => {
    const d = linuxDecoy(true);
    expect(await d.install()).toBe(0);
    d.calls.length = 0;
    expect(await d.install({ BAOBOO_SERVER: "https://example.test" })).toBe(0);
    expect(fs.readFileSync(unitPath(d.userHome, d.env), "utf8")).toContain("example.test");
    expect(d.calls).toContainEqual(["restart", "baoboo.service"]);
    const reload = d.calls.findIndex((c) => c[0] === "daemon-reload");
    const restart = d.calls.findIndex((c) => c[0] === "restart");
    expect(reload).toBeGreaterThanOrEqual(0);
    expect(reload).toBeLessThan(restart);
  });

  it("the background program the service started is asked to drain and exit; systemd is not used to kill it", async () => {
    const d = linuxDecoy(true);
    expect(await d.install()).toBe(0);
    const r = await startSupervisor({
      home: d.home,
      env: fixtureApiEnv(d.home),
      version: "1",
      startedBy: "service",
      service: true,
      spawnEngine: () => {
        throw new Error("no AI here");
      },
      out: () => undefined,
    });
    if (!r.ok) throw new Error("not started");
    d.calls.length = 0;
    d.said.length = 0;
    expect(await d.install({ BAOBOO_SERVER: "https://example.test" })).toBe(0);
    expect(await r.supervisor.done).toBe(RESTART_EXIT);
    expect(d.calls.some((c) => c[0] === "restart")).toBe(false);
    expect(d.said.join("\n")).toMatch(/time to finish before restarting/);
  });

  it("nothing is restarted when the unit did not change, or when it was not running", async () => {
    const same = linuxDecoy(true);
    expect(await same.install()).toBe(0);
    same.calls.length = 0;
    expect(await same.install()).toBe(0);
    expect(same.calls.some((c) => c[0] === "restart")).toBe(false);
    const idle = linuxDecoy(false);
    expect(await idle.install()).toBe(0);
    idle.calls.length = 0;
    expect(await idle.install({ BAOBOO_SERVER: "https://example.test" })).toBe(0);
    expect(idle.calls.some((c) => c[0] === "restart")).toBe(false);
  });
});
