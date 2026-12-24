// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readinessVerdict } from "@baoboo/protocol";
import { buildReadiness, overlayHostHealth, withHostHealth } from "../src/core/readiness.js";
import { blockingHostFailure, recordHostFailure } from "../src/status/host-health.js";
import { signedInNow, unblockIfSignedIn } from "../src/status/signin-check.js";
import type { Store } from "../src/core/store.js";

class MemStore {
  kv = new Map<string, string>();
  getKv(k: string) {
    return this.kv.get(k);
  }
  setKv(k: string, v: string) {
    this.kv.set(k, v);
  }
}
const memStore = (): Store => new MemStore() as unknown as Store;
let dir: string;
beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-host-failure-"))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const env = { PATH: "/usr/bin:/bin" };

describe("must-fix 2: the earlier change's readiness says what the runner will do", () => {
  it("a blocking failure turns headless 'ok' into its reason; the verdict is then no_receiver, never ready", () => {
    const s = memStore();
    const now = Date.now();
    recordHostFailure(
      s,
      { host: "codex", reason: "model_unavailable", lane: "headless", at: now, fingerprint: "fp" },
      now,
    );
    const facts = withHostHealth({ live: 0, headless: "ok" }, s, "codex", "fp", now + 1);
    expect(facts).toEqual({
      live: 0,
      headless: "model_unavailable",
      headless_reason: "model_unavailable",
    });
    const r = buildReadiness(facts, { env: {}, version: "0.3.0", serviceInstalled: true });
    expect(r.receivers).toEqual({
      live: 0,
      headless: "model_unavailable",
      headless_reason: "model_unavailable",
    });
    expect(readinessVerdict(r)).toBe("no_receiver");
    expect(withHostHealth({ live: 0, headless: "ok" }, s, "codex", "other", now + 1)).toEqual({
      live: 0,
      headless: "ok",
    });
  });
  it("a live session still answers (it runs with the owner's own settings); a hook never blocks", () => {
    const s = memStore();
    const now = Date.now();
    recordHostFailure(
      s,
      { host: "claude-code", reason: "host_config", lane: "headless", at: now },
      now,
    );
    const r = buildReadiness(
      withHostHealth({ live: 1, headless: "ok" }, s, "claude-code", undefined, now + 1),
      {
        env: {},
        version: "0.3.0",
        serviceInstalled: false,
      },
    );
    expect(r.receivers.headless).toBe("needs_fix");
    expect(readinessVerdict(r)).toBe("ready");
    const t = memStore();
    recordHostFailure(
      t,
      { host: "claude-code", reason: "hook_blocked", lane: "headless", at: now },
      now,
    );
    expect(
      withHostHealth({ live: 0, headless: "ok" }, t, "claude-code", undefined, now + 1).headless,
    ).toBe("ok");
  });
  it("a failed read of the record is no verdict: the probe's own value stays", () => {
    const s = memStore();
    s.setKv("host.health", "{broken");
    expect(withHostHealth({ live: 0, headless: "unknown" }, s, "codex", "fp")).toEqual({
      live: 0,
      headless: "unknown",
    });
  });
});

describe("the readiness overlay (run.ts) costs nothing in the normal case", () => {
  it("no record for the host: the fingerprint is never computed and the probe's facts stand (seen: per-5-second file work raced e2e d-wake)", async () => {
    const s = memStore();
    let computed = 0;
    const facts = { live: 0, headless: "ok" as const };
    expect(await overlayHostHealth(facts, s, "codex", () => (computed++, "fp"))).toBe(facts);
    expect(computed).toBe(0);
  });
  it("with a record: fingerprint once, the sign-in re-check only for signed_out, then the verdict", async () => {
    const s = memStore();
    const now = Date.now();
    let rechecks = 0;
    recordHostFailure(
      s,
      { host: "codex", reason: "signed_out", lane: "headless", at: now, fingerprint: "fp" },
      now,
    );
    const out = await overlayHostHealth(
      { live: 0, headless: "ok" },
      s,
      "codex",
      () => "fp",
      async () => void rechecks++,
    );
    expect(rechecks).toBe(1);
    expect(out).toEqual({ live: 0, headless: "signed_out", headless_reason: "signed_out" });
    recordHostFailure(
      s,
      { host: "codex", reason: "model_unavailable", lane: "headless", at: now, fingerprint: "fp" },
      now,
    );
    await overlayHostHealth(
      { live: 0, headless: "ok" },
      s,
      "codex",
      () => "fp",
      async () => void rechecks++,
    );
    expect(rechecks).toBe(1);
  });
});

describe("no database read on the hot paths (claim, readiness every 5 s, after a run) once nothing is recorded", () => {
  it("after the first look, blockingHostFailure / clearHostFailure / the overlay do not read the store; a record is seen at once", async () => {
    const { clearHostFailure, mayHaveHostRecord } = await import("../src/status/host-health.js");
    const s = memStore() as unknown as MemStore & Store;
    let reads = 0;
    const get = s.getKv.bind(s);
    (s as unknown as { getKv: (k: string) => string | undefined }).getKv = (k: string) => (
      reads++,
      get(k)
    );
    expect(blockingHostFailure(s, "codex", "fp")).toBeUndefined();
    const first = reads;
    for (let i = 0; i < 20; i++) {
      blockingHostFailure(s, "codex", "fp");
      clearHostFailure(s, "codex");
      await overlayHostHealth({ live: 0, headless: "ok" }, s, "codex", () => "fp");
    }
    expect(reads).toBe(first);
    const now = Date.now();
    recordHostFailure(
      s,
      { host: "codex", reason: "model_unavailable", lane: "headless", at: now, fingerprint: "fp" },
      now,
    );
    expect(mayHaveHostRecord(s, "codex")).toBe(true);
    expect(blockingHostFailure(s, "codex", "fp")?.reason).toBe("model_unavailable");
    clearHostFailure(s, "codex");
    expect(mayHaveHostRecord(s, "codex")).toBe(false);
  });
});

describe("residual: a signed-out block ends when the host itself says it is signed in (MEASURED commands)", () => {
  const stub = (name: string, body: string): string => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return f;
  };
  it("Claude Code: `auth status --json` loggedIn true lifts it; false, garbage, a failure or a hang keep it", async () => {
    const yes = stub(
      "claude-yes",
      `[ "$1 $2 $3" = "auth status --json" ] && echo '{"loggedIn": true, "authMethod": "claude.ai"}'`,
    );
    const no = stub("claude-no", `echo '{"loggedIn": false, "authMethod": "none"}'; exit 1`);
    const junk = stub("claude-junk", `echo 'hello'`);
    const hang = stub("claude-hang", `sleep 10`);
    expect(await signedInNow("claude-code", yes, env)).toBe(true);
    expect(await signedInNow("claude-code", no, env)).toBe(false);
    expect(await signedInNow("claude-code", junk, env)).toBeUndefined();
    expect(await signedInNow("claude-code", hang, env, 300)).toBeUndefined();
    expect(await signedInNow("claude-code", path.join(dir, "absent"), env)).toBeUndefined();
  });
  it("Codex: `login status` exit 0 lifts it, exit 1 keeps it", async () => {
    const yes = stub("codex-yes", `[ "$1 $2" = "login status" ] && echo "Logged in using ChatGPT"`);
    const no = stub("codex-no", `echo "Not logged in"; exit 1`);
    expect(await signedInNow("codex", yes, env)).toBe(true);
    expect(await signedInNow("codex", no, env)).toBe(false);
  });
  it("unblockIfSignedIn clears the record only for signed_out and only on a clear yes", async () => {
    const yes = stub("claude-yes", `echo '{"loggedIn": true}'`);
    const no = stub("claude-no", `echo '{"loggedIn": false}'; exit 1`);
    const now = Date.now();
    const s = memStore();
    recordHostFailure(
      s,
      { host: "claude-code", reason: "signed_out", lane: "headless", at: now },
      now,
    );
    const b = blockingHostFailure(s, "claude-code", undefined, now + 1)!;
    expect(await unblockIfSignedIn(s, b, no, env)).toBe(b);
    expect(blockingHostFailure(s, "claude-code", undefined, now + 1)).toBeDefined();
    expect(await unblockIfSignedIn(s, b, yes, env)).toBeUndefined();
    expect(blockingHostFailure(s, "claude-code", undefined, now + 1)).toBeUndefined();
    recordHostFailure(
      s,
      { host: "claude-code", reason: "model_unavailable", lane: "headless", at: now },
      now,
    );
    const m = blockingHostFailure(s, "claude-code", undefined, now + 1)!;
    expect(await unblockIfSignedIn(s, m, yes, env)).toBe(m);
  });
});
