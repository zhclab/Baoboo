// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { notOn } from "./platform-skip.js";
import {
  CLAUDE_LOGIN_FIX,
  claudeLoginCheck,
  type DoctorDeps,
  realDeps,
  render,
  runChecks,
} from "../src/commands/doctor.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-scratch-doctor-"));
  dirs.push(d);
  return d;
};
const deps = (over: Partial<DoctorDeps>): DoctorDeps => ({
  env: {},
  home: tmp(),
  userHome: tmp(),
  nodeVersion: "22.3.0",
  fetch: (async () => new Response("ok", { status: 200 })) as typeof fetch,
  which: (b) => (b === "claude" ? "/fake/claude" : undefined),
  run: async () => "2.1.0 (Claude Code)",
  readText: () => undefined,
  daemonRunning: () => true,
  authenticate: async () => undefined,
  bindingOf: () => ({ bound: false, pending: false, rosterSize: undefined }),
  serviceInstalled: () => true,
  loginService: async () => ({ state: "starts" as const }),
  liveStatus: () => [],
  ...over,
});
const login = async (d: DoctorDeps) => (await runChecks(d)).find((c) => c.id === "claude_login");

describe("doctor says when Claude Code can't answer friends' questions", () => {
  it("a sign-in only through CLAUDE_CODE_OAUTH_TOKEN is a problem, named, with the step", async () => {
    const c = await login(deps({ claudeLogin: async () => "env_credential" }));
    expect(c).toMatchObject({ level: "problem", fix: CLAUDE_LOGIN_FIX });
    expect(c!.title).toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(render([c!]).join("\n")).toContain("type claude, then /login");
  });
  it("signed out is a problem, signed in is ok, an unreadable answer is a warning", async () => {
    expect(await login(deps({ claudeLogin: async () => "no_stored_login" }))).toMatchObject({
      level: "problem",
      fix: CLAUDE_LOGIN_FIX,
    });
    expect(await login(deps({ claudeLogin: async () => "ok" }))).toMatchObject({ level: "ok" });
    expect(await login(deps({ claudeLogin: async () => "unknown" }))).toMatchObject({
      level: "warn",
    });
    expect(
      await login(
        deps({
          claudeLogin: async () => {
            throw new Error("spawn failed");
          },
        }),
      ),
    ).toMatchObject({ level: "warn" });
  });
  it("no Claude Code: no sign-in line", async () => {
    expect(await login(deps({ which: () => undefined, claudeLogin: async () => "ok" }))).toBe(
      undefined,
    );
  });
  it("the words never use the banned terms", () => {
    for (const s of ["ok", "env_credential", "no_stored_login", "unknown"] as const) {
      const c = claudeLoginCheck(s);
      expect(`${c.title} ${c.detail ?? ""} ${c.fix ?? ""}`).not.toMatch(/bind|roster|daemon|wake/i);
    }
  });
  it.skipIf(notOn(["win32"], "a shell script stands in for claude"))(
    "the real wiring asks claude with the environment friends' questions get (token in Terminal only: problem)",
    async () => {
      const bin = path.join(tmp(), "claude");
      fs.writeFileSync(
        bin,
        '#!/bin/sh\nif [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ]; then echo \'{"loggedIn":true,"authMethod":"oauth_token"}\'; else echo \'{"loggedIn":false}\'; fi\n',
        { mode: 0o755 },
      );
      const env = { PATH: process.env.PATH, HOME: tmp(), CLAUDE_CODE_OAUTH_TOKEN: "x" };
      const real = realDeps(tmp(), env);
      expect(await real.claudeLogin!(bin)).toBe("env_credential");
      const plain = realDeps(tmp(), { PATH: process.env.PATH, HOME: env.HOME });
      expect(await plain.claudeLogin!(bin)).toBe("no_stored_login");
    },
  );
});
