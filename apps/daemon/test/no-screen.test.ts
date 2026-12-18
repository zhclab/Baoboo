// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SERVICE_CONSENT,
  buildPlist,
  checkLoginService,
  installLoginService,
  plistPath,
  programStatus,
  rememberServiceChoice,
  restartLoginService,
  serviceCommand,
  type ServiceDeps,
} from "../src/commands/service.js";

const NO_DOMAIN = {
  code: 125,
  out: "Could not print domain: 125: Domain does not support specified action",
};

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-noscreen-")));
  dirs.push(d);
  return d;
};

function mac(o: { screen: boolean; bootstrap125?: boolean }) {
  const calls: string[][] = [];
  const userHome = tmp();
  const home = tmp();
  const script = path.join(tmp(), "baoboo.mjs");
  fs.writeFileSync(script, "");
  const deps: ServiceDeps = {
    platform: "darwin",
    userHome,
    uid: 501,
    env: { HOME: userHome, USER: "me", PATH: "/usr/bin:/bin" },
    sleep: async () => undefined,
    launchctl: async (a) => {
      calls.push(a);
      if (!o.screen) return NO_DOMAIN;
      if (a[0] === "bootstrap" && o.bootstrap125)
        return {
          code: 125,
          out: "Bootstrap failed: 125: Domain does not support specified action",
        };
      if (a[0] === "print") return { code: 113, out: "Could not find service" };
      return { code: 0, out: "" };
    },
  };
  const file = plistPath(userHome);
  const ours = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      buildPlist({
        node: process.execPath,
        script: fs.realpathSync(script),
        home,
        path: "/usr/bin:/bin",
      }),
    );
  };
  return { calls, userHome, home, script, deps, file, ours, env: deps.env! };
}

const SCREEN =
  /log in on the Mac's own screen, open Terminal there and run:\n {2}baoboo service install/;
const NEVER = /again in a moment/;

describe("no screen login (SSH): the Mac login service says so and gives a next step that works", () => {
  it("`baoboo service install`: refused before anything is written; one look at launchd, no load tries, no 'again in a moment'", async () => {
    const m = mac({ screen: false });
    const out: string[] = [];
    const reasons: Array<[string, string?]> = [];
    const code = await serviceCommand({
      sub: "install",
      home: m.home,
      env: m.env,
      argv1: m.script,
      deps: m.deps,
      out: (l) => out.push(l),
      refusal: (reason, detail) => reasons.push([reason, detail]),
    });
    expect(code).toBe(1);
    expect(reasons).toEqual([["no_screen", undefined]]);
    expect(fs.existsSync(m.file)).toBe(false);
    expect(m.calls.filter((c) => c[0] === "bootstrap")).toEqual([]);
    expect(out.join("\n")).toMatch(SCREEN);
    expect(out.join("\n")).toMatch(/baoboo run/);
    expect(out.join("\n")).not.toMatch(NEVER);
  });

  it("the session goes away between the check and the load: one bootstrap only, the file is removed, the same true sentence", async () => {
    const m = mac({ screen: true, bootstrap125: true });
    const out: string[] = [];
    const reasons: Array<[string, string?]> = [];
    const code = await serviceCommand({
      sub: "install",
      home: m.home,
      env: m.env,
      argv1: m.script,
      deps: m.deps,
      out: (l) => out.push(l),
      refusal: (reason, detail) => reasons.push([reason, detail]),
    });
    expect(code).toBe(1);
    expect(reasons).toEqual([["no_screen", undefined]]);
    expect(m.calls.filter((c) => c[0] === "bootstrap")).toHaveLength(1);
    expect(fs.existsSync(m.file)).toBe(false);
    expect(out.join("\n")).toMatch(SCREEN);
    expect(out.join("\n")).not.toMatch(NEVER);
  });

  it("a failed load that is NOT the missing session is still tried again (5 times) and says so as before", async () => {
    const m = mac({ screen: true });
    const real = m.deps.launchctl;
    m.deps.launchctl = async (a) =>
      a[0] === "bootstrap"
        ? (m.calls.push(a), { code: 5, out: "Bootstrap failed: 5: Input/output error" })
        : real(a);
    const out: string[] = [];
    const reasons: Array<[string, string?]> = [];
    expect(
      await serviceCommand({
        sub: "install",
        home: m.home,
        env: m.env,
        argv1: m.script,
        deps: m.deps,
        out: (l) => out.push(l),
        refusal: (reason, detail) => reasons.push([reason, detail]),
      }),
    ).toBe(1);
    expect(m.calls.filter((c) => c[0] === "bootstrap")).toHaveLength(5);
    expect(out.join("\n")).toMatch(/could not load the login item/);
    expect(reasons).toEqual([["failed", "Bootstrap failed: 5: Input/output error"]]);
  });

  it("status of our installed file: 'no_screen', and the fix is not a command that cannot work here", async () => {
    const m = mac({ screen: false });
    m.ours();
    const c = await checkLoginService({ home: m.home, deps: m.deps, env: m.env, self: m.script });
    expect(c.state).toBe("no_screen");
    const p = programStatus(c, undefined, "darwin");
    expect(p.line).toMatch(/not logged in on this Mac's own screen/);
    expect(p.line).toMatch(/SSH or the background/);
    expect(p.line).not.toMatch(/remote/i);
    expect(p.fix).toMatch(SCREEN);
    expect(p.line).not.toMatch(/Can't tell/);
  });

  it("pairing over SSH: not installed, no consent line, the true sentence (the caller keeps `baoboo run`)", async () => {
    const m = mac({ screen: false });
    const out: string[] = [];
    expect(
      await installLoginService({
        home: m.home,
        deps: m.deps,
        env: m.env,
        argv1: m.script,
        out: (l) => out.push(l),
      }),
    ).toBe("failed");
    expect(fs.existsSync(m.file)).toBe(false);
    expect(out).not.toContain(SERVICE_CONSENT);
    expect(out.join("\n")).toMatch(SCREEN);
    expect(out.join("\n")).not.toMatch(NEVER);
  });

  it("after an update with no screen session: never 'restarted' on launchd's 125; it says when the new version starts", async () => {
    const m = mac({ screen: false });
    m.ours();
    const said: string[] = [];
    expect(await restartLoginService(m.deps, { say: (l) => said.push(l) })).toBe("needed");
    expect(said.join(" ")).toMatch(/next time you log in on the Mac's own screen/);
    expect(said.join(" ")).toMatch(/You are not logged in on this Mac's own screen/);
    expect(said.join(" ")).not.toMatch(/No one is logged in/);
  });

  it("after an update with a screen session: kickstart answered 0, restarted (unchanged)", async () => {
    const m = mac({ screen: true });
    m.ours();
    expect(await restartLoginService(m.deps)).toBe("restarted");
    expect(m.calls.some((c) => c[0] === "kickstart")).toBe(true);
  });
});

describe("automated login-item recovery respects its target and the owner's choice", () => {
  it.each(["other_copy", "declined"] as const)(
    "holds the existing plist byte-for-byte on %s without any service mutation",
    async (expected) => {
      const m = mac({ screen: true });
      m.ours();
      if (expected === "other_copy") {
        fs.writeFileSync(
          m.file,
          buildPlist({
            node: process.execPath,
            script: m.script,
            home: m.userHome,
          }),
        );
      } else rememberServiceChoice(m.home, "off");
      const before = fs.readFileSync(m.file);
      const reasons: string[] = [];
      const code = await serviceCommand({
        sub: "install",
        home: m.home,
        env: m.env,
        argv1: m.script,
        deps: m.deps,
        sameHomeOnly: true,
        out: () => undefined,
        refusal: (reason) => reasons.push(reason),
      });
      expect([code, reasons]).toEqual([1, [expected]]);
      expect(m.calls.filter((args) => args[0] !== "print")).toEqual([]);
      expect(fs.readFileSync(m.file)).toEqual(before);
    },
  );
  it("a same-home online job of the previous installation can still be loaded", async () => {
    const m = mac({ screen: true });
    fs.mkdirSync(path.dirname(m.file), { recursive: true });
    fs.writeFileSync(
      m.file,
      buildPlist({
        node: process.execPath,
        script: path.join(m.userHome, "previous.mjs"),
        home: m.home,
      }),
    );
    const reasons: string[] = [];
    const code = await serviceCommand({
      sub: "install",
      home: m.home,
      env: m.env,
      argv1: m.script,
      deps: m.deps,
      sameHomeOnly: true,
      out: () => undefined,
      refusal: (reason) => reasons.push(reason),
    });
    expect([code, reasons]).toEqual([0, []]);
    expect(m.calls.filter((args) => args[0] === "bootstrap")).toHaveLength(1);
    expect(fs.readFileSync(m.file, "utf8")).toContain(m.script);
  });
});
