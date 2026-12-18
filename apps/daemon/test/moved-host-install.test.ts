// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLAUDE_INSTALL_FOLDERS, claudeProgramResolved } from "../src/commands/claude-bin.js";
import { handOffReadiness } from "../src/commands/run.js";
import { fetchHostRulesOnce } from "../src/core/host-rules-update.js";
import { measuredForOthers } from "../src/core/peer-admission.js";
import { Store } from "../src/core/store.js";
import type { AgentConfig } from "../src/core/config.js";
import { fingerprintForHost } from "../src/status/host-fingerprint.js";
import { HOST_RULES_DOMAIN, HostRulesStore } from "../src/session-bind/host-rules.js";
import { TaskEngine } from "../src/tasks/engine.js";

const NOW = new Date("2026-11-15T12:00:00.000Z");
const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
const der = publicKey.export({ format: "der", type: "spki" });
const PUB = der.subarray(der.length - 32).toString("base64");
const signed = (body: unknown): string => {
  const payload = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  const sig = crypto
    .sign(null, Buffer.from(HOST_RULES_DOMAIN + payload, "utf8"), privateKey)
    .toString("base64url");
  return JSON.stringify({ payload, sig });
};
const dirs: string[] = [];
const tmp = (p: string): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
  dirs.push(d);
  return d;
};
const usual = [...CLAUDE_INSTALL_FOLDERS];
beforeEach(() => {
  CLAUDE_INSTALL_FOLDERS.length = 0;
});
afterEach(() => {
  CLAUDE_INSTALL_FOLDERS.push(...usual.filter((f) => !CLAUDE_INSTALL_FOLDERS.includes(f)));
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const writeClaude = (bin: string, version: string): void => {
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(
    bin,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "${version} (Claude Code)"; exit 0; fi
if [ "$1" = "auth" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi
exit 1
`,
    { mode: 0o755 },
  );
};
const rulesBody = (version: string): string =>
  signed({
    format: "baoboo-host-rules/2",
    serial: 1,
    issued_at: NOW.toISOString(),
    expires_at: new Date(NOW.getTime() + 30 * 86_400_000).toISOString(),
    entries: [
      {
        platform: "linux",
        host: "claude-code",
        version,
        rules: ["registry", "transcript", "stream"],
        levels: ["codrive"],
      },
    ],
    remove: [],
  });

const frozen = (home: string): NodeJS.ProcessEnv => ({ PATH: "/usr/bin:/bin", HOME: home });

describe("a delivered rules file makes the background route ok, through handOffReadiness itself", () => {
  it("unchecked_version before, ok after, on the login item's frozen PATH with Claude Code moved", async () => {
    const home = tmp("cr22r2-home-");
    const dataDir = tmp("cr22r2-data-");
    writeClaude(path.join(home, ".local", "bin", "claude"), "2.1.777");
    const store = new HostRulesStore(dataDir, { publicKeys: [PUB], platform: "linux" });
    const rules = () => store.current(NOW);
    const db = new Store(":memory:");
    const agent = { driver: "claude-code" } as AgentConfig;
    const ready = () =>
      handOffReadiness(agent, frozen(home), true, false, undefined, db, undefined, rules, home)();
    try {
      expect((await ready()).headless).toBe("unchecked_version");
      const out = await fetchHostRulesOnce({
        home: dataDir,
        server: () => "https://srv.example",
        fetch: (async () =>
          new Response(rulesBody("2.1.777"), { status: 200 })) as unknown as typeof fetch,
        now: () => NOW,
        store,
      });
      expect(out.kind).toBe("applied");
      const after = await ready();
      expect(after.headless).toBe("ok");
    } finally {
      db.close();
    }
  });
});

describe("one lookup for the program, a moved install is found everywhere", () => {
  it("readiness on the frozen PATH does not say missing for a moved install (login item end to end)", async () => {
    const home = tmp("cr22r2-home-");
    writeClaude(path.join(home, ".local", "bin", "claude"), "2.1.325");
    const db = new Store(":memory:");
    try {
      const r = await handOffReadiness(
        { driver: "claude-code" } as AgentConfig,
        frozen(home),
        true,
        false,
        undefined,
        db,
        undefined,
        undefined,
        home,
      )();
      expect(r.headless).not.toBe("missing");
    } finally {
      db.close();
    }
  });
  it("the bound-session check (engine hostMissing) does not refuse a moved install as not installed", () => {
    const home = tmp("cr22r2-home-");
    writeClaude(path.join(home, ".local", "bin", "claude"), "2.1.325");
    const hostMissing = (
      TaskEngine.prototype as unknown as {
        hostMissing(this: unknown, a: unknown, b: unknown): { kind: string; reason?: string };
      }
    ).hostMissing;
    const self = (env: NodeJS.ProcessEnv) => ({
      o: { claudeBin: "claude", env },
      host: () => "claude-code",
    });
    const run = { kind: "run" };
    expect(hostMissing.call(self(frozen(home)), run, {})).toEqual(run);
    const gone = tmp("cr22r2-gone-");
    expect(hostMissing.call(self(frozen(gone)), run, {})).toMatchObject({
      kind: "refuse",
      reason: "host_missing",
    });
  });
  it("a live session's version is read from the moved install, not left unknown", async () => {
    const home = tmp("cr22r2-home-");
    writeClaude(path.join(home, ".local", "bin", "claude"), "2.1.325");
    const m = measuredForOthers({
      dataDir: tmp("cr22r2-data-"),
      driver: "claude-code",
      bin: undefined,
      env: frozen(home),
      now: () => NOW.getTime(),
      rules: () => ({ levels: { "claude-code": { codrive: ["2.1.325"] } } }) as never,
    });
    expect(await m()).toBe(true);
  });
  it("the fingerprint uses the same program as the run for a Claude Code AI, and Codex keeps the plain lookup", () => {
    const home = tmp("cr22r2-home-");
    const bin = path.join(home, ".local", "bin", "claude");
    writeClaude(bin, "2.1.325");
    const a = fingerprintForHost({ host: "claude-code", env: frozen(home), home, agent: {} });
    const b = fingerprintForHost({ host: "claude-code", env: frozen(home), home, agent: {}, bin });
    expect(a).toBe(b);
    const gone = fingerprintForHost({
      host: "claude-code",
      env: frozen(tmp("cr22r2-x-")),
      home,
      agent: {},
    });
    expect(gone).not.toBe(a);
  });
  it("the question lanes get the resolved program for a moved install, and the plain name when it is gone", () => {
    const home = tmp("cr22r2-home-");
    const bin = path.join(home, ".local", "bin", "claude");
    writeClaude(bin, "2.1.325");
    expect(claudeProgramResolved({}, frozen(home))).toBe(bin);
    expect(claudeProgramResolved({}, frozen(tmp("cr22r2-x-")))).toBe("claude");
    expect(claudeProgramResolved({ cli_bin: "/nonexistent/claude" }, frozen(home))).toBe(
      "/nonexistent/claude",
    );
  });
});
