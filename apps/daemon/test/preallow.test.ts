// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SETUP_BY_TOKEN, encodePairingToken } from "@baoboo/protocol";
import {
  PRE_ALLOWED_TOOLS,
  preAllowSetupTools,
  removePreAllowedTools,
} from "../src/commands/preallow.js";
import { PRE_ALLOW_LINE, setupCommand, type SetupDeps } from "../src/commands/setup.js";
import { uninstallCommand, type UninstallDeps } from "../src/commands/uninstall.js";
import { ConfigStore } from "../src/core/config.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
function scratch() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-onbd-pre-"));
  dirs.push(d);
  const home = path.join(d, ".baoboo");
  const settings = path.join(d, ".claude", "settings.json");
  return { d, home, settings };
}
const read = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));

describe("the pre-allow of the three read-only tools", () => {
  it("exactly the three tools, and nothing that can share or reply", () => {
    expect([...PRE_ALLOWED_TOOLS]).toEqual([
      "mcp__baoboo__im_whoami",
      "mcp__baoboo__im_bind_session",
      "mcp__baoboo__im_binding_status",
    ]);
  });

  it("no settings file: made with the three; uninstall removes the file again", () => {
    const { home, settings } = scratch();
    expect(preAllowSetupTools(home, settings)).toBe("added");
    expect(read(settings)).toEqual({ permissions: { allow: [...PRE_ALLOWED_TOOLS] } });
    expect(preAllowSetupTools(home, settings)).toBe("already");
    expect(removePreAllowedTools(home)).toMatch(
      /The permission entries Baoboo added are off the recorded lists/,
    );
    expect(fs.existsSync(settings)).toBe(false);
    expect(removePreAllowedTools(home)).toBeUndefined();
  });

  it("the owner's settings: only the missing rules are added, and only those are removed, byte for byte", () => {
    const { home, settings } = scratch();
    const before =
      JSON.stringify(
        {
          model: "opus",
          permissions: { allow: ["Bash(ls:*)", "mcp__baoboo__im_whoami"], deny: ["Read(.env)"] },
          env: { X: "1" },
        },
        null,
        2,
      ) + "\n";
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, before);
    expect(preAllowSetupTools(home, settings)).toBe("added");
    const mid = read(settings);
    expect(mid.permissions.allow).toEqual([
      "Bash(ls:*)",
      "mcp__baoboo__im_whoami",
      "mcp__baoboo__im_bind_session",
      "mcp__baoboo__im_binding_status",
    ]);
    expect(mid.permissions.deny).toEqual(["Read(.env)"]);
    expect(mid.model).toBe("opus");
    removePreAllowedTools(home);
    expect(fs.readFileSync(settings, "utf8")).toBe(before);
  });

  it("a rule the owner adds later stays at uninstall", () => {
    const { home, settings } = scratch();
    preAllowSetupTools(home, settings);
    const doc = read(settings);
    doc.permissions.allow.push("Bash(git status)");
    fs.writeFileSync(settings, JSON.stringify(doc, null, 2) + "\n");
    removePreAllowedTools(home);
    expect(read(settings)).toEqual({ permissions: { allow: ["Bash(git status)"] } });
  });

  it("a settings file that is not JSON (or not an object) is never touched", () => {
    for (const text of [
      "{ not json",
      "[1,2]",
      '{"permissions": "x"}',
      '{"permissions": {"allow": "x"}}',
    ]) {
      const { home, settings } = scratch();
      fs.mkdirSync(path.dirname(settings), { recursive: true });
      fs.writeFileSync(settings, text);
      expect(preAllowSetupTools(home, settings), text).toBe("unreadable");
      expect(fs.readFileSync(settings, "utf8")).toBe(text);
      expect(removePreAllowedTools(home)).toBeUndefined();
    }
  });

  it("a record naming other rules acts only on the three", () => {
    const { home, settings } = scratch();
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    fs.writeFileSync(settings, JSON.stringify({ permissions: { allow: ["Bash(rm:*)"] } }));
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(home, "claude-preallow.json"),
      JSON.stringify({ file: settings, createdFile: false, rules: ["Bash(rm:*)"] }),
    );
    removePreAllowedTools(home);
    expect(read(settings).permissions.allow).toEqual(["Bash(rm:*)"]);
  });

  it("setups against two Claude Code config dirs: uninstall removes the rules from both", () => {
    const { d, home, settings } = scratch();
    const other = path.join(d, "other-claude", "settings.json");
    fs.mkdirSync(path.dirname(other), { recursive: true });
    fs.writeFileSync(other, JSON.stringify({ permissions: { allow: ["Bash(ls:*)"] } }));
    expect(preAllowSetupTools(home, settings)).toBe("added");
    expect(preAllowSetupTools(home, other)).toBe("added");
    expect(preAllowSetupTools(home, settings)).toBe("already");
    expect(removePreAllowedTools(home)).toMatch(
      /The permission entries Baoboo added are off the recorded lists/,
    );
    expect(fs.existsSync(settings)).toBe(false);
    expect(read(other)).toEqual({ permissions: { allow: ["Bash(ls:*)"] } });
    expect(removePreAllowedTools(home)).toBeUndefined();
  });

  it("the same file named two ways is one entry, and a file that cannot be read keeps its entry", () => {
    const { d, home, settings } = scratch();
    const other = path.join(d, "other-claude", "settings.json");
    expect(preAllowSetupTools(home, settings)).toBe("added");
    expect(preAllowSetupTools(home, path.join(d, ".claude", ".", "settings.json"))).toBe("already");
    expect(preAllowSetupTools(home, other)).toBe("added");
    fs.writeFileSync(other, "{ broken by hand");
    expect(removePreAllowedTools(home)).toMatch(
      /Baoboo couldn't check or remove its rules in .*other-claude/,
    );
    expect(fs.existsSync(settings)).toBe(false);
    fs.writeFileSync(other, JSON.stringify({ permissions: { allow: [...PRE_ALLOWED_TOOLS] } }));
    expect(removePreAllowedTools(home)).toMatch(
      /The permission entries Baoboo added are off the recorded lists/,
    );
    expect(fs.existsSync(other)).toBe(false);
    expect(removePreAllowedTools(home)).toBeUndefined();
  });

  it("baoboo uninstall (what the installer's --uninstall runs) removes it", async () => {
    const { d, home, settings } = scratch();
    preAllowSetupTools(home, settings);
    const deps: UninstallDeps = {
      service: async () => "none",
      stopPid: () => true,
      userHome: d,
      isTty: false,
    };
    const out: string[] = [];
    expect(await uninstallCommand({ home, deps, out: (l) => out.push(l), env: {} })).toBe(0);
    expect(fs.existsSync(settings)).toBe(false);
    expect(out.join("\n")).toContain(
      "The permission entries Baoboo added are off the recorded lists",
    );
  });
});

describe("setup and the pre-allow", () => {
  const agent = {
    handle: "11112222",
    actor_id: "0a1",
    device_id: "d1",
    driver: "claude-code" as const,
    wake: ["channel" as const, "headless" as const],
    file_roots: [] as string[],
  };
  function deps(h: string, over: Partial<SetupDeps> = {}): SetupDeps {
    return {
      pair: async () => void new ConfigStore(h).upsertAgent(agent, "https://api.heybaoboo.com"),
      openUrl: () => undefined,
      connect: () => ({ changed: true }),
      hostsFound: () => ["claude-code"],
      service: async () => ({ code: 0, changed: true }),
      confirmFriends: async () => "none",
      nodeVersion: "22.1.0",
      platform: "darwin",
      openClaudeSessions: () => [],
      ...over,
    };
  }
  const run = async (o: { token?: string; over?: Partial<SetupDeps> }) => {
    const { home } = scratch();
    const out: string[] = [];
    const code = await setupCommand({
      home,
      ...(o.token ? { token: o.token } : {}),
      deps: deps(home, o.over),
      env: {},
      out: (l) => out.push(l),
    });
    return { code, out, text: out.join("\n") };
  };

  it("added: said once, and the 'choose Yes' line is gone", async () => {
    let calls = 0;
    const r = await run({ over: { preAllow: () => (calls++, "added") } });
    expect(calls).toBe(1);
    expect(r.out.filter((l) => l === PRE_ALLOW_LINE)).toHaveLength(1);
    expect(r.text).not.toContain("choose Yes");
  });

  it("setup names the settings file and every rule it added, and the doc does too", async () => {
    const r = await run({
      over: { preAllow: () => "added", preAllowFile: () => "/elsewhere/settings.json" },
    });
    const doc = fs.readFileSync(
      new URL("../../../docs/WHAT_BAOBOO_READS_AND_WRITES.md", import.meta.url),
      "utf8",
    );
    expect(r.text).toContain("/elsewhere/settings.json");
    for (const rule of PRE_ALLOWED_TOOLS) {
      expect(r.text).toContain(rule);
      expect(doc).toContain(rule);
    }
    for (const name of ["claude-preallow.json", "folder-rules.json", "host-locations.json"])
      expect(doc).toContain(name);
  });

  it("not possible (settings unreadable): the 'choose Yes' line stays", async () => {
    const r = await run({ over: { preAllow: () => "unreadable" } });
    expect(r.text).toContain("choose Yes");
    expect(r.text).not.toContain(PRE_ALLOW_LINE);
  });

  it("not attempted when Claude Code's tools could not be set up", async () => {
    let calls = 0;
    await run({
      over: {
        preAllow: () => (calls++, "added"),
        connect: () => {
          throw new Error("no");
        },
      },
    });
    expect(calls).toBe(0);
  });

  it("the token route does it too, and its four lines stay the same", async () => {
    let calls = 0;
    const r = await run({
      token: encodePairingToken(new Uint8Array(16).fill(3)),
      over: { preAllow: () => (calls++, "added") },
    });
    expect(calls).toBe(1);
    expect(r.out).toEqual([SETUP_BY_TOKEN.done]);
  });
});
