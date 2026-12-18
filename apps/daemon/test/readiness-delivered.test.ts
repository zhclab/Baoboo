// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { handOffReadiness } from "../src/commands/run.js";
import { resolveClaudeProgram } from "../src/commands/claude-bin.js";
import { headlessProbe } from "../src/core/readiness.js";
import { Store } from "../src/core/store.js";
import { fetchHostRulesOnce } from "../src/core/host-rules-update.js";
import type { AgentConfig } from "../src/core/config.js";
import { HOST_RULES_DOMAIN, HostRulesStore } from "../src/session-bind/host-rules.js";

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
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const writeClaude = (bin: string, version: string): void => {
  fs.writeFileSync(
    bin,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "${version} (Claude Code)"; exit 0; fi\nexit 1\n`,
    { mode: 0o755 },
  );
};
const agent = (bin: string): AgentConfig =>
  ({ driver: "claude-code", cli_bin: bin }) as AgentConfig;
const headlessOf = async (
  bin: string,
  env: NodeJS.ProcessEnv,
  rules?: () => ReturnType<HostRulesStore["current"]>,
) => {
  const store = new Store(":memory:");
  try {
    return await handOffReadiness(
      agent(bin),
      env,
      true,
      false,
      undefined,
      store,
      undefined,
      rules,
    )();
  } finally {
    store.close();
  }
};

describe("a delivered rules file", () => {
  it("turns unchecked_version into ok for the headless route, with no restart", async () => {
    const home = tmp("readiness-home-");
    const bin = path.join(tmp("readiness-bin-"), "claude");
    writeClaude(bin, "2.1.777");
    const store = new HostRulesStore(home, { publicKeys: [PUB], platform: "linux" });
    const env = { PATH: process.env.PATH ?? "" };
    const rules = () => store.current(NOW);
    expect((await headlessOf(bin, env, rules)).headless).toBe("unchecked_version");
    const file = signed({
      format: "baoboo-host-rules/2",
      serial: 1,
      issued_at: NOW.toISOString(),
      expires_at: new Date(NOW.getTime() + 30 * 86_400_000).toISOString(),
      entries: [
        {
          platform: "linux",
          host: "claude-code",
          version: "2.1.777",
          rules: ["registry", "transcript", "stream"],
          levels: ["codrive"],
        },
      ],
      remove: [],
    });
    const out = await fetchHostRulesOnce({
      home,
      server: () => "https://srv.example",
      fetch: (async () => new Response(file, { status: 200 })) as unknown as typeof fetch,
      now: () => NOW,
      store,
    });
    expect(out.kind).toBe("applied");
    expect((await headlessOf(bin, env, rules)).headless).not.toBe("unchecked_version");
    const probe = headlessProbe({
      kind: "claude",
      bin: () => bin,
      version: async () => "2.1.777 (Claude Code)",
      measured: () => store.current(NOW).hosts["claude-code"].registry,
      signedIn: () => "yes",
    });
    expect(await probe()).toBe("ok");
  });
});

describe("a Claude Code that moved or went", () => {
  it("resolveClaudeProgram finds it in a usual install folder when PATH does not", () => {
    const home = tmp("readiness-home-");
    const bin = path.join(home, ".local", "bin", "claude");
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    writeClaude(bin, "2.1.325");
    expect(resolveClaudeProgram("claude", { PATH: "/nonexistent", HOME: home }, [])).toBe(bin);
    expect(
      resolveClaudeProgram("other-tool", { PATH: "/nonexistent", HOME: home }, []),
    ).toBeUndefined();
  });
  it("a missing install is `missing` with the host_missing reason", async () => {
    const home = tmp("readiness-home-");
    const f = await headlessOf(path.join(home, "gone", "claude"), {
      PATH: "/nonexistent",
      HOME: home,
    });
    expect(f.headless).toBe("missing");
    expect(f.headless_reason).toBe("host_missing");
  });
});

describe("an update in place is read again at the next probe", () => {
  const probeWith = (idOf: () => string, counter: { n: number }, version: () => string) =>
    headlessProbe({
      kind: "claude",
      bin: () => "/bin/claude",
      version: async () => {
        counter.n++;
        return `${version()} (Claude Code)`;
      },
      measured: () => ["2.1.325"],
      identity: idOf,
      signedIn: () => "yes",
      now: () => 0,
    });
  it("same identity: cached; changed identity: read at once", async () => {
    let id = "a";
    let v = "2.1.999";
    const c = { n: 0 };
    const probe = probeWith(
      () => id,
      c,
      () => v,
    );
    expect(await probe()).toBe("unchecked_version");
    await probe();
    expect(c.n).toBe(1);
    id = "b";
    v = "2.1.325";
    expect(await probe()).toBe("ok");
    expect(c.n).toBe(2);
  });
});
