// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  KEPT_FOR_LOGIN,
  buildPlist,
  installLoginService,
  parsePlist,
  pathDirsMissing,
  plistPath,
  programStatus,
  serviceCommand,
  type ServiceDeps,
} from "../src/commands/service.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scratch-svc-")));
  dirs.push(d);
  return d;
};

function mac(o: { fails?: number; loaded?: boolean } = {}) {
  const calls: string[][] = [];
  const userHome = tmp();
  const home = tmp();
  const script = path.join(tmp(), "baoboo.mjs");
  fs.writeFileSync(script, "");
  let fails = o.fails ?? 0;
  let loaded = o.loaded ?? false;
  const deps: ServiceDeps = {
    platform: "darwin",
    userHome,
    uid: 501,
    env: { HOME: userHome, USER: "me", PATH: "/usr/bin:/bin" },
    sleep: async () => undefined,
    launchctl: async (a) => {
      calls.push(a);
      if (a[0] === "print" && a[1]?.startsWith("gui/501/"))
        return loaded
          ? { code: 0, out: "state = running" }
          : { code: 113, out: "Could not find service" };
      if (a[0] === "bootout") loaded = false;
      if (a[0] === "bootstrap") {
        if (fails > 0) {
          fails--;
          return { code: 5, out: "Bootstrap failed: 5: Input/output error" };
        }
        loaded = true;
      }
      return { code: 0, out: "" };
    },
  };
  const file = plistPath(userHome);
  const ours = (p = "/usr/bin:/bin") => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      buildPlist({ node: process.execPath, script: fs.realpathSync(script), home, path: p }),
    );
  };
  return { calls, userHome, home, script, deps, file, ours };
}
const install = async (m: ReturnType<typeof mac>, env: NodeJS.ProcessEnv) => {
  const out: string[] = [];
  const code = await serviceCommand({
    sub: "install",
    home: m.home,
    env,
    argv1: m.script,
    deps: m.deps,
    out: (l) => out.push(l),
  });
  return { code, out: out.join("\n") };
};

describe("an update's login item survives a failed load", () => {
  it("the owner had one: launchctl fails every try, the new file stays (valid) and the sentence says the next login and the command", async () => {
    const m = mac({ fails: 99, loaded: true });
    m.ours();
    const r = await install(m, m.deps.env!);
    expect(r.code).toBe(1);
    expect(fs.existsSync(m.file), "the login item was deleted").toBe(true);
    expect(parsePlist(fs.readFileSync(m.file, "utf8"))?.args[2]).toBe("run");
    expect(r.out).toContain(KEPT_FOR_LOGIN);
    expect(r.out).toContain("To start it now, run:\n  baoboo service install");
  });
  it("a first install that cannot be loaded still leaves nothing that would start unasked", async () => {
    const m = mac({ fails: 99 });
    const r = await install(m, m.deps.env!);
    expect(r.code).toBe(1);
    expect(fs.existsSync(m.file)).toBe(false);
    expect(r.out).toContain("so it was removed again");
  });
  it("a passing failure: loaded on a later try, nothing said about keeping", async () => {
    const m = mac({ fails: 2, loaded: true });
    m.ours();
    const r = await install(m, m.deps.env!);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain(KEPT_FOR_LOGIN);
  });
});

describe("setup again brings the login item's PATH up to date", () => {
  it("Claude Code installed since (a new folder on PATH): the file gets it, first, keeping the old folders; loaded again", async () => {
    const m = mac({ loaded: true });
    const [local, brew, old] = [tmp(), tmp(), tmp()];
    m.ours(`/usr/bin:/bin:${old}`);
    const env = { ...m.deps.env!, PATH: `${local}:${brew}:/usr/bin:/bin` };
    const out: string[] = [];
    const r = await installLoginService({
      home: m.home,
      deps: { ...m.deps, env },
      env,
      argv1: m.script,
      out: (l) => out.push(l),
    });
    expect(r, out.join("\n")).toBe("repaired");
    const p = new Map(parsePlist(fs.readFileSync(m.file, "utf8"))!.env).get("PATH");
    expect(p).toBe(`${local}:${brew}:/usr/bin:/bin:${old}`);
    expect(m.calls.filter((c) => c[0] === "bootstrap")).toHaveLength(1);
    expect(out.join("\n")).toContain("It now also finds the programs this terminal finds");
  });
  it("a relative folder on the terminal's PATH (`.`, `bin`) never goes into the login item", async () => {
    const m = mac({ loaded: true });
    const local = tmp();
    m.ours("/usr/bin:/bin");
    const env = { ...m.deps.env!, PATH: `.:bin:${local}:/usr/bin:/bin` };
    const r = await installLoginService({
      home: m.home,
      deps: { ...m.deps, env },
      env,
      argv1: m.script,
      out: () => undefined,
    });
    expect(r).toBe("repaired");
    const p = new Map(parsePlist(fs.readFileSync(m.file, "utf8"))!.env).get("PATH");
    expect(p).toBe(`${local}:/usr/bin:/bin`);
  });
  it("nothing new on PATH: left alone, not reloaded", async () => {
    const m = mac({ loaded: true });
    m.ours("/opt/homebrew/bin:/usr/bin:/bin");
    const env = { ...m.deps.env!, PATH: "/usr/bin:/bin" };
    const before = fs.readFileSync(m.file, "utf8");
    const r = await installLoginService({
      home: m.home,
      deps: { ...m.deps, env },
      env,
      argv1: m.script,
      out: () => undefined,
    });
    expect(r).toBe("already");
    expect(fs.readFileSync(m.file, "utf8")).toBe(before);
    expect(m.calls.filter((c) => c[0] === "bootstrap" || c[0] === "bootout")).toEqual([]);
  });
  it("pathDirsMissing: only absolute folders count", () => {
    expect(pathDirsMissing("/a:/b", "/c:/a:rel:")).toEqual(["/c"]);
    expect(pathDirsMissing(undefined, "/a")).toEqual(["/a"]);
  });
});

describe("a login item in the way gives the exact command", () => {
  it("names the file in a command that moves it aside, then the command that turns Baoboo's on", () => {
    const f = "/Users/me/Library/LaunchAgents/com.heybaoboo.baoboo-daemon.plist";
    const p = programStatus({ state: "foreign", file: f }, undefined, "darwin");
    expect(p.fix).toBe(
      `Move that file to your Desktop, then turn Baoboo's on, by running:\n  mkdir -p ~/Desktop && mv ${f} ~/Desktop/\n  baoboo service install`,
    );
  });
});
