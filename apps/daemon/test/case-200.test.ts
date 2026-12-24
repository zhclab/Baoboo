// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import type { ApprovalChannel } from "../src/session-bind/grants-approve.js";
import { Approvals } from "../src/tasks/approvals.js";
import { makeGrantRig, type GrantRig } from "./grants-rig.js";

let rig: GrantRig;
let clock: number;
let opened: number;
let kv: Map<string, string>;
beforeEach(() => {
  rig = makeGrantRig();
  clock = Date.parse("2026-12-09T10:00:00.000Z");
  opened = 0;
  kv = new Map();
});
afterEach(() => rig.cleanup());

function make(groups: () => unknown[]): Approvals {
  const channel: ApprovalChannel = {
    kind: "test",
    request: async () => (opened++, { decision: "deny", unanswered: true }),
  };
  const store = rig.store();
  return new Approvals({
    rt: {
      actorId: rig.inst.ai_id,
      store: {
        getKv: (k: string) => kv.get(k),
        setKv: (k: string, v: string) => void kv.set(k, v),
      },
      serverHas: (c: string) => c !== "askrule.server.v1",
      api: {
        request: async (_m: string, p: string) =>
          p.endsWith("/audiences/waiting")
            ? { data: { groups: groups() } }
            : { data: { actor: { display_name: "x" } } },
      },
    } as never,
    grants: () => store,
    binding: () =>
      ({
        confirmed: true,
        stopped: false,
        nativeSessionId: rig.inst.source!.native_session_id,
        host: "claude-code",
        workdir: rig.project,
      }) as never,
    deviceKey: rig.device,
    windowsFile: path.join(rig.root, "windows.json"),
    deviceId: rig.inst.device_id,
    keyDir: rig.keyDir,
    channel: () => channel,
    declared: ["grants.v1", "grants.audience.v1"],
    ownerId: () => rig.inst.owner_id,
    pairedAiName: () => "Pip",
    askSupported: async () => true,
    askChecking: async () => false,
    now: () => clock,
    platform: "darwin",
    env: { BAOBOO_ASK_RULE: "" } as NodeJS.ProcessEnv,
  });
}

describe("an unanswered friends-row / group window never nags past six an hour", () => {
  it("the friends row asked 20 times in an hour opens at most 6 windows, no 24 h memory kept", async () => {
    const a = make(() => []);
    for (let i = 0; i < 20; i++) {
      clock += 60_000;
      await a.syncAudience(`look ${i}`);
    }
    expect(opened).toBeGreaterThan(1);
    expect(opened).toBeLessThanOrEqual(6);
    expect([...kv.keys()].filter((k) => k.includes("declined"))).toEqual([]);
  });
  it("friends row and a waiting group together stay inside the same six", async () => {
    const g = { conversation_id: uuidv7(), name: "Chat", added_at: "2026-12-09T09:00:00.000Z" };
    const a = make(() => [g]);
    for (let i = 0; i < 20; i++) {
      clock += 60_000;
      await a.syncAudience(`look ${i}`);
    }
    expect(opened).toBeLessThanOrEqual(6);
  });
});
