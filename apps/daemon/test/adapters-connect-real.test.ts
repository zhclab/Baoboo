// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getApp } from "../src/adapters/apps/index.js";
import { plan, writeEntry } from "../src/adapters/connect.js";

const which = (b: string): string | undefined => {
  for (const d of (process.env.PATH ?? "").split(path.delimiter)) {
    const p = path.join(d, b);
    if (d && fs.existsSync(p)) return p;
  }
  return undefined;
};
const CMD = {
  command: process.execPath,
  args: ["/opt/baoboo/bin/baoboo.mjs", "mcp", "--agent", "bao-x"],
  env: {},
};
let home: string;
beforeEach(() => void (home = fs.mkdtempSync(path.join(os.tmpdir(), "adp-real-"))));
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
const connect = (id: string, mode: "stdio" | "remote" = "stdio"): void => {
  const app = getApp(id)!;
  const p = plan(app, { mode, cmd: CMD, url: "http://127.0.0.1:9/mcp", token: "TOK" });
  writeEntry(app.config!, p.entry!, { home });
};
const installed = (bin: string): string => {
  const p = which(bin);
  if (!p) throw new Error(`${bin} is not installed on this machine (not on PATH)`);
  return p;
};
const run = (bin: string, args: string[], env: NodeJS.ProcessEnv): string =>
  execFileSync(installed(bin), args, {
    env: { PATH: process.env.PATH, ...env },
    encoding: "utf8",
    timeout: 60_000,
    stdio: ["ignore", "pipe", "pipe"],
  });

describe("written config is accepted by the installed tools", { timeout: 60_000 }, () => {
  it("Codex: `codex mcp list` shows the stdio and the remote entry (CODEX_HOME redirected)", () => {
    connect("codex");
    const out = run("codex", ["mcp", "list"], {
      HOME: home,
      CODEX_HOME: path.join(home, ".codex"),
    });
    expect(out).toMatch(/baoboo/);
    expect(out).toContain("/opt/baoboo/bin/baoboo.mjs");
    fs.rmSync(path.join(home, ".codex"), { recursive: true });
    connect("codex", "remote");
    expect(
      run("codex", ["mcp", "list"], { HOME: home, CODEX_HOME: path.join(home, ".codex") }),
    ).toContain("http://127.0.0.1:9/mcp");
  });
  it("Antigravity: `agy mcp list` reads the written ~/.gemini/config/mcp_config.json (HOME redirected)", () => {
    connect("antigravity");
    expect(run("agy", ["mcp", "list"], { HOME: home })).toMatch(/baoboo\s+stdio\s+enabled/);
    fs.rmSync(path.join(home, ".gemini"), { recursive: true });
    connect("antigravity", "remote");
    expect(run("agy", ["mcp", "list"], { HOME: home })).toMatch(
      /baoboo\s+http\s+enabled\s+http:\/\/127\.0\.0\.1:9\/mcp/,
    );
  });
  it("OpenCode: `opencode debug config` merges the written entry (XDG_CONFIG_HOME redirected)", () => {
    connect("opencode");
    const cfg = JSON.parse(
      run("opencode", ["debug", "config"], {
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
      }).replace(/^[^{]*/, ""),
    ) as { mcp: Record<string, { type: string; command?: string[] }> };
    expect(cfg.mcp.baoboo).toMatchObject({ type: "local", command: [CMD.command, ...CMD.args] });
    fs.rmSync(path.join(home, ".config"), { recursive: true });
    connect("opencode", "remote");
    const r = JSON.parse(
      run("opencode", ["debug", "config"], {
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, ".config"),
      }).replace(/^[^{]*/, ""),
    ) as { mcp: Record<string, { type: string; url?: string }> };
    expect(r.mcp.baoboo).toMatchObject({ type: "remote", url: "http://127.0.0.1:9/mcp" });
  });
});
