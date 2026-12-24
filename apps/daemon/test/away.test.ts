// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { afterEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigStore, desiredOf, type AgentConfig } from "../src/core/config.js";
import { saveDeviceKey } from "../src/core/keys.js";
import { aiRunState } from "../src/commands/status-background.js";

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true });
});
const row = (n: string, desired?: AgentConfig["desired"]): AgentConfig =>
  ({
    handle: n.repeat(8),
    actor_id: `0193a5c2-7b1e-7000-8000-00000000000${n}`,
    device_id: `0193a5c2-7b1e-7000-8000-0000000000d${n}`,
    driver: "claude-code",
    ...(desired ? { desired } : {}),
  }) as AgentConfig;
function store(): ConfigStore {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "op032-away-"));
  homes.push(home);
  const s = new ConfigStore(home);
  s.upsertAgent(row("1"));
  s.upsertAgent(row("2", "stopped"));
  return s;
}
const d1 = row("1").device_id;
const d2 = row("2").device_id;
const wanted = (s: ConfigStore) => s.load().agents.map((a) => a.desired ?? "running");

describe("an AI stopped while its account was away", () => {
  it("does not run, and comes back; what the owner stopped is left as it is both ways", () => {
    const s = store();
    s.setAway([d1, d2], true);
    expect(wanted(s)).toEqual(["away", "stopped"]);
    expect(s.load().agents.map(desiredOf)).toEqual(["stopped", "stopped"]);
    s.setAway([d1, d2], false);
    expect(wanted(s)).toEqual(["running", "stopped"]);
  });

  it("pairing the AI again ends it", () => {
    const s = store();
    s.setAway([d1], true);
    s.upsertAgent(row("1"));
    expect(desiredOf(s.load().agents.find((a) => a.device_id === d1)!)).toBe("running");
  });

  it("the terminal says why and what brings it back, never to remove it", () => {
    const s = store();
    saveDeviceKey(
      path.join(s.paths.agentDir(d1), "device.key"),
      crypto.generateKeyPairSync("ed25519").privateKey,
    );
    const v = aiRunState(
      homes[0]!,
      { device_id: d1, handle: "1".repeat(8), desired: "away" },
      { kind: "none" },
      undefined,
    );
    expect(JSON.stringify(v)).toMatch(/they sign in/);
    expect(JSON.stringify(v)).not.toMatch(/ai remove|by you/);
  });
});
