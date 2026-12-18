// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import fs from "node:fs";
import { nullLogger } from "../src/core/logger.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseApprovalResponse,
  scriptedApprovalChannel,
  type ApprovalChannel,
} from "../src/session-bind/grants-approve.js";
import type { ApprovalCard } from "../src/session-bind/grants-content.js";
import { Approvals, WAITING_MANY_LINE } from "../src/tasks/approvals.js";
import { IdPins } from "../src/session-bind/id-pins.js";
import { makeGrantRig, type GrantRig } from "./grants-rig.js";

let rig: GrantRig;
let shown: ApprovalCard[];
beforeEach(() => {
  rig = makeGrantRig();
  shown = [];
});
afterEach(() => rig.cleanup());
const serverOwner: { id: string } | undefined = undefined;
void serverOwner;
async function waitUntil(f: () => boolean, ms = 3000): Promise<void> {
  const t = Date.now();
  while (!f()) {
    if (Date.now() - t > ms) throw new Error("waitUntil timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
const BOB = "0190bbbb-0000-7000-8000-00000000b0b0";
const CAROL = "0190cccc-0000-7000-8000-00000000c0c0";
const friend = (id: string) => ({ senderId: id, senderType: "human" as const, role: "friend" });

function make(o: {
  channel?: ApprovalChannel;
  kv?: Map<string, string>;
  pairedAiName?: string;
  pairedOwner?: { actor_id: string; baoboo_id?: string; name?: string };
  warned?: string[];
  terminal?: string[];
  tell?: string[];
  now?: () => number;
  results?: string[];
  noHelper?: boolean;
  confirmed?: boolean;
  claims?: "no" | "unavailable";
  oldServer?: boolean;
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
        request: async (_m: string, p: string, options?: { body: { state: string } }) => {
          if (p.endsWith("/result") && options) {
            o.results?.push(options.body.state);
            if (o.oldServer && options.body.state.startsWith("window_"))
              throw Object.assign(new Error("Unknown state"), { code: "validation_failed" });
          }
          if (p.endsWith("/audiences/waiting")) return { data: { groups: [] } };
          if (p.startsWith("/v1/actors/"))
            return {
              data: {
                actor: {
                  id: decodeURIComponent(p.slice(11)),
                  handle: decodeURIComponent(p.slice(11)).includes("cccc")
                    ? "77778888"
                    : "55556666",
                  display_name: "Bob",
                },
              },
            };
          if (p === "/v1/me")
            return {
              data: {
                actor: { display_name: "Server Says Evil" },
              },
            };
          return { data: {} };
        },
      },
    } as never,
    grants: () => store,
    binding: () =>
      ({
        confirmed: o.confirmed ?? true,
        stopped: false,
        nativeSessionId: rig.inst.source!.native_session_id,
        host: "claude-code",
        workdir: rig.project,
      }) as never,
    deviceKey: rig.device,
    windowsFile: path.join(rig.root, "windows.json"),
    deviceId: rig.inst.device_id,
    keyDir: rig.keyDir,
    channel: () =>
      o.noHelper
        ? undefined
        : (o.channel ?? scriptedApprovalChannel({ answer: () => false, shown })),
    ...(o.claims ? { claims: () => o.claims! } : {}),
    declared: ["grants.v1", "grants.audience.v1"],
    ownerId: () => rig.inst.owner_id,
    askSupported: async () => true,
    platform: "darwin",
    ...(o.tell ? { tellOwner: (t: string) => void o.tell!.push(t) } : {}),
    ...(o.now ? { now: o.now } : {}),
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

describe("a window that ran out is not a Not now", () => {
  it("the helper's empty output is unanswered; a deny line is a click", () => {
    expect(parseApprovalResponse("", "n")).toEqual({ decision: "deny", unanswered: true });
    expect(parseApprovalResponse('{"nonce":"n","decision":"deny"}\n', "n")).toEqual({
      decision: "deny",
    });
  });
  it("unanswered: no 24 h decline, the next message asks again", async () => {
    let asked = 0;
    const channel: ApprovalChannel = {
      kind: "test",
      request: async () => (asked++, { decision: "deny", unanswered: true }),
    };
    const kv = new Map<string, string>();
    const a = make({ channel, kv, pairedAiName: "Pip" });
    a.firstGrant(friend(BOB));
    await waitUntil(() => asked === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect([...kv.keys()].filter((k) => k.includes("declined"))).toEqual([]);
    expect(a.declinedRecently(BOB)).toBe(false);
    a.firstGrant(friend(BOB));
    await waitUntil(() => asked === 2);
  });
  it("a click on Not now still declines for 24 h", async () => {
    let asked = 0;
    const channel: ApprovalChannel = {
      kind: "test",
      request: async () => (asked++, { decision: "deny" }),
    };
    const a = make({ channel, pairedAiName: "Pip" });
    a.firstGrant(friend(BOB));
    await waitUntil(() => asked === 1 && a.declinedRecently(BOB));
    a.firstGrant(friend(BOB));
    await new Promise((r) => setTimeout(r, 80));
    expect(asked).toBe(1);
  });
});

describe("no window because of the hour's six: the owner is told, once for each friend", () => {
  it("one line per new friend, none again within 10 minutes, again after", async () => {
    let t = Date.parse("2026-12-08T10:00:00Z");
    const tell: string[] = [];
    const wf = path.join(rig.root, "windows.json");
    fs.writeFileSync(wf, JSON.stringify(Array.from({ length: 6 }, () => t - 1000)));
    const a = make({ tell, now: () => t, pairedAiName: "Pip" });
    a.firstGrant(friend(BOB));
    await waitUntil(() => tell.length === 1);
    a.firstGrant(friend(CAROL));
    await waitUntil(() => tell.length === 2);
    t += 60_000;
    a.firstGrant(friend(BOB));
    await new Promise((r) => setTimeout(r, 100));
    expect(tell).toEqual([WAITING_MANY_LINE, WAITING_MANY_LINE]);
    t += 11 * 60_000;
    fs.writeFileSync(wf, JSON.stringify(Array.from({ length: 6 }, () => t - 1000)));
    a.firstGrant(friend(BOB));
    await waitUntil(() => tell.length === 3);
  });
});

const ownerChange = (a: Approvals, n = 1) =>
  a.onEvent("grant.request", {
    request_id: `0190aaaa-0000-7000-8000-00000000000${n}`,
    grantee_id: BOB,
    requested_by: "owner",
    request: { v: 1, action: "set", grantee_id: BOB, level: "ask" },
  });

it("manual and automatic windows share the six-per-hour limit and recover when it rolls over", async () => {
  let now = Date.parse("2026-12-08T10:00:00Z");
  const wf = path.join(rig.root, "windows.json");
  const friendWindows = Array.from({ length: 5 }, () => now - 1000);
  fs.writeFileSync(wf, JSON.stringify(friendWindows));
  const results: string[] = [];
  const tell: string[] = [];
  const a = make({ results, tell, now: () => now });
  await ownerChange(a);
  await ownerChange(a, 2);
  a.firstGrant(friend(CAROL));
  await waitUntil(() => tell.length === 1);
  expect(shown).toHaveLength(1);
  expect(results).toEqual(["declined", "busy"]);
  expect(JSON.parse(fs.readFileSync(wf, "utf8"))).toEqual([...friendWindows, now]);

  now += 60 * 60_000;
  await ownerChange(a, 3);
  await waitUntil(() => shown.length === 3);
  expect(shown).toHaveLength(3);
  expect(results).toEqual(["declined", "busy", "declined"]);
});

it.each([
  [{ noHelper: true }, "window_no_helper"],
  [{ confirmed: false }, "window_owner_unconfirmed"],
  [{ claims: "no" as const }, "window_session_taken"],
  [{ claims: "unavailable" as const }, "window_unavailable"],
] as const)("reports why the computer didn't open the request (%o)", async (options, outcome) => {
  const results: string[] = [];
  await ownerChange(make({ ...options, results }));
  expect(shown).toHaveLength(0);
  expect(results).toEqual([outcome]);
});

it("reports a changed Baoboo ID without opening a window", async () => {
  new IdPins(rig.keyDir).see([{ actorId: BOB, handle: "11223344" }]);
  const results: string[] = [];
  await ownerChange(make({ results }));
  expect(shown).toHaveLength(0);
  expect(results).toEqual(["window_id_mismatch"]);
});

it("finishes the request on an older server that cannot read the new outcome", async () => {
  const results: string[] = [];
  await ownerChange(make({ results, noHelper: true, oldServer: true }));
  expect(results).toEqual(["window_no_helper", "unsupported"]);
});

describe("a held message may reopen a window that ran out", () => {
  it("only after 5 minutes, and never inside the 24 h Not now", async () => {
    let t = Date.parse("2026-12-08T10:00:00Z");
    let asked = 0;
    const channel: ApprovalChannel = {
      kind: "test",
      request: async () => (asked++, { decision: "deny", unanswered: true }),
    };
    const a = make({ channel, now: () => t, pairedAiName: "Pip" });
    expect(a.mayReopen(BOB)).toBe(false);
    a.firstGrant(friend(BOB));
    await waitUntil(() => asked === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(a.mayReopen(BOB)).toBe(false);
    t += 5 * 60_000;
    expect(a.mayReopen(BOB)).toBe(true);
    a.firstGrant(friend(BOB));
    await waitUntil(() => asked === 2);
  });
  it("a click on Not now is never reopened", async () => {
    const t = Date.parse("2026-12-08T10:00:00Z");
    let asked = 0;
    const channel: ApprovalChannel = {
      kind: "test",
      request: async () => (asked++, { decision: "deny" }),
    };
    const a = make({ channel, now: () => t + asked * 6 * 60_000, pairedAiName: "Pip" });
    a.firstGrant(friend(BOB));
    await waitUntil(() => asked === 1 && a.declinedRecently(BOB));
    expect(a.mayReopen(BOB)).toBe(false);
  });
});

describe("a deny line printed at the helper's own timeout is unanswered", () => {
  afterEach(() => vi.restoreAllMocks());
  async function windowThatTakes(ms: number, wallJump = 0) {
    let t = 1_700_000_000_000;
    vi.spyOn(performance, "now").mockImplementation(() => t);
    const wall = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => wall + (t - 1_700_000_000_000) + wallJump);
    let asked = 0;
    const channel: ApprovalChannel = {
      kind: "test",
      request: async () => (asked++, (t += ms), { decision: "deny" }),
    };
    const kv = new Map<string, string>();
    const a = make({ channel, kv, pairedAiName: "Pip" });
    a.firstGrant(friend(BOB));
    await waitUntil(() => asked === 1);
    await new Promise((r) => setTimeout(r, 60));
    return { a, kv, asked: () => asked };
  }
  it("a deny after the full 600 s (or 598 s) stores no 24 h decline and may ask again", async () => {
    for (const ms of [600_000, 598_000]) {
      const { a, kv } = await windowThatTakes(ms);
      expect([...kv.keys()].filter((k) => k.includes("declined"))).toEqual([]);
      expect(a.declinedRecently(BOB)).toBe(false);
      vi.restoreAllMocks();
    }
  });
  it("a deny a moment after the window opened is a click: declined", async () => {
    const { a } = await windowThatTakes(3_000);
    await waitUntil(() => a.declinedRecently(BOB));
    expect(a.declinedRecently(BOB)).toBe(true);
  });
  it("'Not now' after the Mac slept 11 min (wall clock jumped, 3 s awake) is a no, stored", async () => {
    const { a } = await windowThatTakes(3_000, 11 * 60_000);
    await waitUntil(() => a.declinedRecently(BOB));
    expect(a.declinedRecently(BOB)).toBe(true);
  });
  it("the 597 s edge is a click (the helper's timeout is 600 s, with 2 s of slack)", async () => {
    const { a } = await windowThatTakes(597_000);
    await waitUntil(() => a.declinedRecently(BOB));
    expect(a.declinedRecently(BOB)).toBe(true);
  });
});

describe("the hour's place goes back when no window was shown", () => {
  const entries = (): number => {
    const wf = path.join(rig.root, "windows.json");
    return fs.existsSync(wf) ? (JSON.parse(fs.readFileSync(wf, "utf8")) as unknown[]).length : 0;
  };
  it("a window that never showed leaves no entry; a shown one leaves one", async () => {
    let asked = 0;
    const channel: ApprovalChannel = {
      kind: "test",
      request: async (_c, ctl) => (
        asked++,
        ctl?.onNotShown?.(),
        { decision: "deny", unanswered: true }
      ),
    };
    const a = make({ channel, pairedAiName: "Pip" });
    a.firstGrant(friend(BOB));
    await waitUntil(() => asked === 1);
    await new Promise((r) => setTimeout(r, 80));
    expect(entries()).toBe(0);

    const shownCh: ApprovalChannel = {
      kind: "test",
      request: async () => (asked++, { decision: "deny" }),
    };
    const b = make({ channel: shownCh, pairedAiName: "Pip" });
    b.firstGrant(friend(CAROL));
    await waitUntil(() => asked === 2);
    await new Promise((r) => setTimeout(r, 80));
    expect(entries()).toBe(1);
  });
});
