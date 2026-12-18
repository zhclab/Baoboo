// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SERVICE_LABEL,
  buildPlist,
  plistPath,
  serviceCommand,
  type ServiceDeps,
} from "../src/commands/service.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-svc-"));
  dirs.push(d);
  return d;
};

describe("plist", () => {
  const plist = buildPlist({
    node: "/usr/local/bin/node",
    script: "/opt/baoboo/bin/baoboo.mjs",
    home: "/Users/me/.baoboo",
    path: "/usr/bin:/opt/homebrew/bin",
    server: "https://api.heybaoboo.com",
  });
  it("runs `baoboo run` at login, restarts only after a crash, logs under the Baoboo home", () => {
    expect(plist).toContain(`<key>Label</key>\n  <string>${SERVICE_LABEL}</string>`);
    expect(plist).toContain(
      "<string>/usr/local/bin/node</string>\n    <string>/opt/baoboo/bin/baoboo.mjs</string>\n    <string>run</string>\n  </array>",
    );
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(
      /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/,
    );
    expect(plist).toContain("<string>/Users/me/.baoboo/logs/launchd.out.log</string>");
    expect(plist).toContain("<string>/Users/me/.baoboo/logs/launchd.err.log</string>");
    expect(plist).toContain("<key>BAOBOO_HOME</key>\n    <string>/Users/me/.baoboo</string>");
    expect(plist).toContain("<key>PATH</key>");
  });
  it("escapes XML and omits --agent when none is given", () => {
    const p = buildPlist({ node: "/n", script: "/a&b/<x>.mjs", home: "/h" });
    expect(p).toContain("/a&amp;b/&lt;x&gt;.mjs");
    expect(p).not.toContain("--agent");
  });
});

describe("service command", () => {
  const mk = (platform: NodeJS.Platform = "darwin") => {
    const calls: string[][] = [];
    let loaded = false;
    const userHome = tmp();
    const deps: ServiceDeps = {
      platform,
      userHome,
      uid: 501,
      launchctl: async (a) => {
        calls.push(a);
        if (a[0] === "bootstrap") loaded = true;
        if (a[0] === "bootout") loaded = false;
        if (a[0] === "print")
          return loaded ? { code: 0, out: "state = running" } : { code: 113, out: "" };
        return { code: 0, out: "" };
      },
    };
    return { calls, userHome, deps };
  };
  it("is never installed by status/uninstall and only by install; install writes the file and loads it in the user's domain", async () => {
    const { calls, userHome, deps } = mk();
    const home = tmp();
    const script = path.join(tmp(), "baoboo.mjs");
    fs.writeFileSync(script, "");
    const out: string[] = [];
    expect(await serviceCommand({ sub: "status", home, deps, out: (l) => out.push(l) })).toBe(0);
    expect(out.join("\n")).toContain("Not set to start when you log in");
    expect(fs.existsSync(plistPath(userHome))).toBe(false);
    expect(
      await serviceCommand({
        sub: "install",
        home,
        deps,
        argv1: script,
        env: { PATH: "/usr/bin" },
        out: (l) => out.push(l),
      }),
    ).toBe(0);
    expect(fs.readFileSync(plistPath(userHome), "utf8")).toContain(fs.realpathSync(script));
    expect(
      calls.some((c) => c[0] === "bootstrap" && c[1] === "gui/501" && c[2] === plistPath(userHome)),
    ).toBe(true);
    expect(fs.existsSync(path.join(home, "logs"))).toBe(true);
    out.length = 0;
    await serviceCommand({ sub: "status", home, deps, argv1: script, out: (l) => out.push(l) });
    expect(out.join("\n")).toContain("Starts when you log in.");
    expect(await serviceCommand({ sub: "uninstall", home, deps, out: () => undefined })).toBe(0);
    expect(fs.existsSync(plistPath(userHome))).toBe(false);
    expect(calls.some((c) => c[0] === "bootout")).toBe(true);
  });
  it("is macOS only", async () => {
    const { deps, calls } = mk("linux");
    expect(await serviceCommand({ sub: "install", home: tmp(), deps, out: () => undefined })).toBe(
      1,
    );
    expect(calls).toEqual([]);
  });
});
