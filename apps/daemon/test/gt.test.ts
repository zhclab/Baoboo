// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { nullLogger } from "../src/core/logger.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  scriptedApprovalChannel,
  type ApprovalChannel,
} from "../src/session-bind/grants-approve.js";
import type { ApprovalCard } from "../src/session-bind/grants-content.js";
import { Approvals, WAITING_MANY_LINE } from "../src/tasks/approvals.js";
import { makeGrantRig, type GrantRig } from "./grants-rig.js";

let rig: GrantRig;
let shown: ApprovalCard[];
let serverOwner: { id: string; handle: string; display_name: string } | undefined;
beforeEach(() => {
  rig = makeGrantRig();
  shown = [];
  serverOwner = undefined;
});
afterEach(() => rig.cleanup());

function make(o: {
  channel?: ApprovalChannel;
  kv?: Map<string, string>;
  pairedAiName?: string;
  pairedOwner?: { actor_id: string; baoboo_id?: string; name?: string };
  warned?: string[];
  terminal?: string[];
  told?: string[];
  now?: () => number;
  batchCollectMs?: number;
}) {
  const kv = o.kv ?? new Map<string, string>();
  const store = rig.store();
  return new Approvals({
    rt: {
      actorId: rig.inst.ai_id,
      store: {
        getKv: (k: string) => kv.get(k),
        setKv: (k: string, v: string) => void kv.set(k, v),
      },
      serverHas: () => true,
      api: {
        request: async (_m: string, p: string) => {
          if (p.endsWith("/audiences/waiting")) return { data: { groups: [] } };
          if (p.startsWith("/v1/actors/"))
            return {
              data: {
                actor: {
                  id: decodeURIComponent(p.slice(11)),
                  handle: "5555" + decodeURIComponent(p.slice(11)).slice(-4),
                  display_name:
                    "Friend" + "abcdefghij"[Number(decodeURIComponent(p.slice(11)).slice(-1))]!,
                },
              },
            };
          if (p === "/v1/me")
            return {
              data: {
                actor: { display_name: "Server Says Evil" },
                ...(serverOwner ? { owner: serverOwner } : {}),
              },
            };
          return { data: {} };
        },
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
    channel: () => o.channel ?? scriptedApprovalChannel({ answer: () => false, shown }),
    declared: ["grants.v1", "grants.audience.v1"],
    ownerId: () => rig.inst.owner_id,
    askSupported: async () => true,
    platform: "darwin",
    ...(o.told ? { tellOwner: (l: string) => void o.told!.push(l) } : {}),
    ...(o.now ? { now: o.now } : {}),
    ...(o.batchCollectMs !== undefined ? { batchCollectMs: o.batchCollectMs } : {}),
    ...(o.terminal ? { terminalNotice: (t: string) => void o.terminal!.push(t) } : {}),
    ...(o.warned
      ? {
          log: {
            ...nullLogger,
            warn: (m: string) => void o.warned!.push(m),
          },
        }
      : {}),
    ...(o.pairedAiName !== undefined ? { pairedAiName: () => o.pairedAiName } : {}),
    ...(o.pairedOwner ? { pairedOwner: () => o.pairedOwner } : {}),
  });
}
const text = () => JSON.stringify(shown);

const F = (n: number) => `0190bbbb-0000-7000-8000-00000000${String(1000 + n)}`;
const first = (id: string) => ({ senderId: id, senderType: "human" as const, role: "friend" });
const unansweredChannel = (): ApprovalChannel => ({
  kind: "test",
  async request(req) {
    shown.push({ __unanswered: true } as never);
    void req;
    return { decision: "deny", unanswered: true };
  },
});
async function waitUntil(f: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
  await new Promise((r) => setTimeout(r, 50));
}

describe("what an approval window's answer (or silence) means", () => {
  it("1: a window nobody answered is not a decline: no K_DECLINED, the owner is told, the friend can be asked again later", async () => {
    const kv = new Map<string, string>();
    const told: string[] = [];
    const a = make({ kv, told, channel: unansweredChannel() });
    a.firstGrant(first(F(1)));
    await waitUntil(() => told.length > 0);
    expect([...kv.keys()].filter((k) => k.includes("declined"))).toEqual([]);
    expect(a.declinedRecently(F(1))).toBe(false);
    expect(told[0]).toMatch(/waiting/i);
    expect(told[0]!.length).toBeLessThanOrEqual(120);
  });

  it("1b: a real 'Not now' is still a decline", async () => {
    const kv = new Map<string, string>();
    const a = make({ kv });
    a.firstGrant(first(F(2)));
    await waitUntil(() => [...kv.keys()].some((k) => k.includes("declined")));
    expect(a.declinedRecently(F(2))).toBe(true);
  });

  it("2: three friends waiting at once get ONE window that lists all three", async () => {
    const a = make({});
    a.firstGrant(first(F(1)));
    a.firstGrant(first(F(2)));
    a.firstGrant(first(F(3)));
    await waitUntil(() => shown.length > 0);
    expect(shown.length).toBe(1);
    for (const n of ["b", "c", "d"]) expect(text()).toContain(`Friend${n}`);
  });

  it("3: the hourly cap is told to the owner, not counted, and the window opens when a slot frees", async () => {
    const told: string[] = [];
    const t = Date.now();
    const full = Array.from({ length: 6 }, (_, i) => t - 60 * 60_000 + 500 + i * 1000);
    fs.writeFileSync(path.join(rig.root, "windows.json"), JSON.stringify(full));
    const a = make({ told });
    a.firstGrant(first(F(1)));
    await waitUntil(() => told.length > 0);
    expect(shown.length).toBe(0);
    expect(told[0]).toBe(WAITING_MANY_LINE);
    expect(told[0]!.length).toBeLessThanOrEqual(120);
    const counted = JSON.parse(
      fs.readFileSync(path.join(rig.root, "windows.json"), "utf8"),
    ) as number[];
    expect(counted.length).toBe(6);
    await waitUntil(() => shown.length > 0, 8000);
    expect(shown.length).toBe(1);
  }, 15000);
});
