// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SYSTEMD_UNIT,
  restartLoginService,
  serviceCommand,
  unitPath,
  type ServiceDeps,
} from "../src/commands/service.js";
import { serviceHostChecks, type DoctorDeps } from "../src/commands/doctor.js";
import { restartAfterInstall } from "../src/commands/after-install.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "owner-service-"));
  dirs.push(d);
  return d;
};

function linux(o: { enableFails?: boolean; restartFails?: boolean } = {}) {
  const userHome = tmp();
  const calls: string[][] = [];
  const state = { enableFails: !!o.enableFails };
  const deps: ServiceDeps = {
    platform: "linux",
    userHome,
    uid: 1000,
    launchctl: async () => ({ code: 1, out: "" }),
    env: { XDG_RUNTIME_DIR: "/run/user/1000" },
    systemctl: async (a) => {
      calls.push(a);
      if (a[0] === "enable" && a[1] === "--now" && state.enableFails)
        return { code: 1, out: "start-limit-hit" };
      if (a[0] === "restart" && o.restartFails) return { code: 1, out: "start-limit-hit" };
      if (a[0] === "show")
        return {
          code: 0,
          out: "LoadState=loaded\nUnitFileState=enabled\nNeedDaemonReload=no\nFragmentPath=\n",
        };
      if (a[0] === "is-active") return { code: 0, out: "active\n" };
      return { code: 0, out: "" };
    },
  };
  return { deps, userHome, calls, state };
}
const run = async (sub: string, deps: ServiceDeps, home: string, path_ = "/usr/bin") => {
  const out: string[] = [];
  const code = await serviceCommand({
    sub,
    home,
    argv1: process.execPath,
    env: { PATH: path_ },
    out: (l) => out.push(l),
    deps,
  });
  return { code, text: out.join("\n") };
};

describe("a failed reinstall puts the working unit back", () => {
  it("the old unit text is written back, enabled again, and the person is told nothing changed", async () => {
    const { deps, userHome, calls, state } = linux();
    const home = tmp();
    expect((await run("install", deps, home, "/usr/bin")).code).toBe(0);
    const file = unitPath(userHome, deps.env);
    const before = fs.readFileSync(file, "utf8");
    state.enableFails = true;
    calls.length = 0;
    const r = await run("install", deps, home, "/usr/bin:/bin");
    expect(r.code).toBe(1);
    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(calls.map((c) => c.join(" "))).toContain(`enable ${SYSTEMD_UNIT}`);
    expect(r.text).toMatch(/the one that worked before is back/);
    expect(r.text).not.toMatch(/removed again/);
  });
  it("a first install that fails still leaves no file", async () => {
    const { deps, userHome } = linux({ enableFails: true });
    const r = await run("install", deps, tmp());
    expect(r.code).toBe(1);
    expect(fs.existsSync(unitPath(userHome, deps.env))).toBe(false);
    expect(r.text).toMatch(/removed again/);
  });
});

describe("restart says what it did, and fails when it failed", () => {
  it("systemd refuses: no 'was updated', the fix is reset-failed + restart, the exit is 1", async () => {
    const { deps, userHome } = linux({ restartFails: true });
    fs.mkdirSync(path.dirname(unitPath(userHome, deps.env)), { recursive: true });
    fs.writeFileSync(unitPath(userHome, deps.env), "x");
    const said: string[] = [];
    expect(await restartLoginService(deps, { say: (l) => said.push(l), why: "restart" })).toBe(
      "failed",
    );
    expect(said.join("\n")).not.toMatch(/was updated/);
    expect(said.join("\n")).toMatch(/reset-failed/);
    const out: string[] = [];
    const code = await serviceCommand({
      sub: "restart",
      home: tmp(),
      env: { PATH: "/usr/bin" },
      out: (l) => out.push(l),
      deps,
    });
    expect(code).toBe(1);
    expect(out.join("\n")).not.toMatch(/was updated/);
  });
  it("after an update the old wording stays", async () => {
    const { deps, userHome } = linux({ restartFails: true });
    fs.mkdirSync(path.dirname(unitPath(userHome, deps.env)), { recursive: true });
    fs.writeFileSync(unitPath(userHome, deps.env), "x");
    const said: string[] = [];
    await restartLoginService(deps, { say: (l) => said.push(l) });
    expect(said.join("\n")).toMatch(/^Baoboo was updated, but restarting it failed/);
  });
  it("restartAfterInstall: 'failed' is exit 1", async () => {
    expect(
      await restartAfterInstall(tmp(), () => undefined, {
        restartService: async () => "failed",
      }),
    ).toBe(1);
  });
});

describe("doctor looks with the login item's own PATH", () => {
  const deps = (here: string | undefined, look: ((b: string) => string | undefined) | undefined) =>
    ({
      env: {},
      which: () => here,
      serviceWhich: () => look,
    }) as unknown as DoctorDeps;
  const codexAi = [{ host: "codex" }] as never;
  it("found in the terminal, not by the job: a warning with the step", () => {
    const c = serviceHostChecks(
      deps("/opt/x/codex", () => undefined),
      codexAi,
    );
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ level: "warn", fix: "baoboo service install" });
  });
  it("found by both, or no login item: nothing", () => {
    expect(
      serviceHostChecks(
        deps("/opt/x/codex", () => "/opt/x/codex"),
        codexAi,
      ),
    ).toEqual([]);
    expect(serviceHostChecks(deps("/opt/x/codex", undefined), codexAi)).toEqual([]);
  });
});
