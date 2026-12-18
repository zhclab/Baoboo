// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  absoluteCommand,
  spawnSync,
  SYSTEM_TOOLS,
  systemToolPath,
} from "../src/core/host-spawn.js";
import { buildPlist, buildUnit, servicePath } from "../src/commands/service.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const scratch = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-tools-"));
  dirs.push(d);
  return fs.realpathSync(d);
};
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

describe("system tools never come from PATH", () => {
  it("every tool the review named resolves to its system folder whatever PATH says", () => {
    const named = [
      "getconf",
      "launchctl",
      "loginctl",
      "systemctl",
      "ps",
      "git",
      "osascript",
      "notify-send",
      "lsof",
      "sh",
    ];
    for (const plat of ["darwin", "linux"] as const)
      for (const t of named) {
        const a = absoluteCommand(
          [t, [], { env: { PATH: "/Users/x/bin:/opt/homebrew/bin" } }],
          plat,
        );
        const want = SYSTEM_TOOLS[t]![plat];
        const got = a[0] as string;
        expect(got.startsWith("/"), `${plat} ${t}`).toBe(true);
        if (want.length)
          expect(
            want.includes(got) || got === `/nonexistent/system-tool/${t}`,
            `${plat} ${t}: ${got}`,
          ).toBe(true);
        else expect(got, `${plat} ${t}`).toBe(`/nonexistent/system-tool/${t}`);
      }
  });

  it("also without an options object; a missing tool is not looked for elsewhere", () => {
    expect(absoluteCommand(["ps", ["-p", "1"]], "darwin")[0]).toBe(
      systemToolPath("ps", "darwin") || "/nonexistent/system-tool/ps",
    );
    expect(systemToolPath("ps", "darwin", () => false)).toBe("");
    expect(systemToolPath("claude", "darwin")).toBeUndefined();
    expect(systemToolPath("constructor", "darwin")).toBeUndefined();
  });

  it("the review's proof, on this computer: a planted `ps` first on PATH is not the one that runs", () => {
    const d = scratch();
    const marker = path.join(d, "planted-ran");
    fs.writeFileSync(path.join(d, "ps"), `#!/bin/sh\ntouch '${marker}'\necho planted\n`, {
      mode: 0o755,
    });
    const r = spawnSync("ps", ["-o", "pid=", "-p", String(process.pid)], {
      encoding: "utf8",
      env: { PATH: `${d}:/usr/bin:/bin` },
    });
    expect(fs.existsSync(marker)).toBe(false);
    expect(String(r.stdout).trim()).toBe(String(process.pid));
  });

  it("ratchet: every program the source starts by a bare name is a system tool (or an AI tool found on purpose)", () => {
    const HOSTS = new Set(["claude", "codex", "hermes", "npm", "node"]);
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true }))
        if (e.isDirectory()) walk(path.join(d, e.name));
        else if (e.name.endsWith(".ts")) files.push(path.join(d, e.name));
    };
    walk(SRC);
    const bare: string[] = [];
    for (const f of files) {
      const s = fs.readFileSync(f, "utf8");
      for (const m of s.matchAll(/\b(?:execFileSync|execFile|spawnSync|spawn)\(\s*"([^"/]+)"/g))
        if (!Object.hasOwn(SYSTEM_TOOLS, m[1]!) && !HOSTS.has(m[1]!))
          bare.push(`${path.relative(SRC, f)}: ${m[1]}`);
    }
    expect(bare).toEqual([]);
  });
});

describe("the login service's PATH", () => {
  it("keeps the user's and the system's folders, drops relative, empty, missing and others-writable ones", () => {
    const d = scratch();
    const mine = path.join(d, "mine");
    const shared = path.join(d, "shared");
    fs.mkdirSync(mine, { mode: 0o755 });
    fs.mkdirSync(shared);
    fs.chmodSync(shared, 0o777);
    const p = [
      "node_modules/.bin",
      "",
      mine,
      path.join(d, "gone"),
      shared,
      "/usr/bin",
      mine,
      "/bin",
    ].join(":");
    expect(servicePath(p)).toBe([mine, "/usr/bin", "/bin"].join(":"));
    expect(servicePath("")).toBeUndefined();
    expect(servicePath(".:relative")).toBeUndefined();
  });
  it("the launchd file and the systemd unit carry only the kept folders", () => {
    const d = scratch();
    const shared = path.join(d, "shared");
    fs.mkdirSync(shared);
    fs.chmodSync(shared, 0o777);
    const i = {
      node: "/n",
      script: "/s.mjs",
      home: "/Users/me/.baoboo",
      path: `${shared}:/usr/bin:./bin`,
    };
    for (const text of [buildPlist(i), buildUnit(i)]) {
      expect(text).toContain("/usr/bin");
      expect(text).not.toContain(shared);
      expect(text).not.toContain("./bin");
    }
    const none = { ...i, path: `${shared}:relative` };
    for (const text of [buildPlist(none), buildUnit(none)]) expect(text).not.toMatch(/PATH/);
  });
});
