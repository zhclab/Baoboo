// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { AUDIENCE_LIMITS, type GrantDocument } from "@baoboo/protocol";
import { approveProposal, scriptedApprovalChannel, untickedRows } from "../src/session-bind/grants-approve.js";
import {
  AudienceMemory,
  friendsRowInForce,
  groupOpen,
} from "../src/session-bind/grants-audience.js";
import { describeApproval, type ApprovalCard } from "../src/session-bind/grants-content.js";
import { proposeAudiences } from "../src/session-bind/grants-propose.js";
import type { GrantStore } from "../src/session-bind/grants-store.js";
import { Approvals } from "../src/tasks/approvals.js";
import { makeGrantRig, type GrantRig } from "./grants-rig.js";
import { expectEvery } from "./every.js";

const here = path.dirname(fileURLToPath(import.meta.url));

let rig: GrantRig;
let store: GrantStore;
let clock: number;
let waiting: Array<{ conversation_id: string; name: string; added_at: string }>;
let shown: ApprovalCard[];
let answers: Array<boolean>;
let untick: (c: ApprovalCard) => string[];
let approvals: Approvals;
let kv: Map<string, string>;
let askNow: boolean;
let askChecking: boolean;
let askLooks: number;
const events: string[] = [];

beforeEach(() => {
  rig = makeGrantRig();
  store = rig.store();
  clock = Date.parse("2026-11-18T10:00:00.000Z");
  waiting = [];
  shown = [];
  answers = [];
  untick = () => [];
  kv = new Map();
  askNow = true;
  askChecking = false;
  askLooks = 0;
  approvals = make();
});
afterEach(() => rig.cleanup());

const OLD_RULE = { BAOBOO_ASK_RULE: "" } as NodeJS.ProcessEnv;
function make(env: NodeJS.ProcessEnv = OLD_RULE, serverRuleOn = false): Approvals {
  const channel = scriptedApprovalChannel({
    answer: () => answers.shift() ?? true,
    shown,
    untick: (c) => untick(c),
  });
  return new Approvals({
    rt: {
      actorId: rig.inst.ai_id,
      store: {
        getKv: (k: string) => kv.get(k),
        setKv: (k: string, v: string) => void kv.set(k, v),
      },
      serverHas: (c: string) => serverRuleOn || c !== "askrule.server.v1",
      api: {
        request: async (method: string, p: string) => {
          events.push(`${method} ${p}`);
          if (p.endsWith("/audiences/waiting")) return { data: { groups: waiting } };
          if (p === "/v1/me") return { data: { actor: { display_name: "Server Says Otherwise" } } };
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
    channel: () => channel,
    declared: ["grants.v1", "grants.audience.v1"],
    ownerId: () => rig.inst.owner_id,
    pairedAiName: () => "Pip",
    askSupported: async () => {
      askLooks += 1;
      return askNow;
    },
    askChecking: async () => askChecking,
    now: () => clock,
    platform: "darwin",
    env,
  });
}
const group = (name = "Project chat", at = "2026-11-18T09:00:00.000Z") => ({
  conversation_id: uuidv7(),
  name,
  added_at: at,
});
const cards = (k: string) => shown.filter((c) => c.kind === k);

describe("A5.6 the share window", () => {
  it("the share click signs the friends row, with the exact words", async () => {
    await approvals.syncAudience("binding confirmed");
    expect(cards("audience_friends")).toHaveLength(1);
    expect(cards("audience_friends")[0]!.note).toBe(
      "Friends you allow can ask. Answers come from a read-only copy on this Mac.",
    );
    expect(friendsRowInForce(store.read())).toBe(true);
  });
  it("a share confirmed while the Ask check runs opens the window as soon as the check passes", async () => {
    askNow = false;
    askChecking = true;
    await approvals.syncAudience("binding confirmed");
    expect(cards("audience_friends")).toHaveLength(0);
    askNow = true;
    askChecking = false;
    await approvals.levelsChanged();
    expect(cards("audience_friends")).toHaveLength(1);
    expect(friendsRowInForce(store.read())).toBe(true);
    await approvals.levelsChanged();
    expect(cards("audience_friends")).toHaveLength(1);
  });
  it("a window skipped for the Ask check does not wait 5 minutes for the periodic look", async () => {
    askNow = false;
    askChecking = true;
    await approvals.syncAudience("binding confirmed");
    askNow = true;
    askChecking = false;
    clock += 60_000;
    await approvals.syncAudience("periodic", false);
    expect(cards("audience_friends")).toHaveLength(1);
  });
  it("Ask that cannot work here owes no window: the periodic look stays at one per 5 minutes", async () => {
    askNow = false;
    askChecking = false;
    await approvals.syncAudience("binding confirmed");
    expect(askLooks).toBe(1);
    for (let i = 0; i < 4; i += 1) {
      clock += 60_000;
      await approvals.syncAudience("periodic", false);
    }
    expect(askLooks).toBe(1);
    clock += 60_000;
    await approvals.syncAudience("periodic", false);
    expect(askLooks).toBe(2);
    expect(cards("audience_friends")).toHaveLength(0);
    await approvals.levelsChanged();
    expect(askLooks).toBe(2);
  });
  it("a level change while no window is owed opens nothing", async () => {
    answers = [false];
    await approvals.syncAudience("binding confirmed");
    await approvals.levelsChanged();
    expect(cards("audience_friends")).toHaveLength(1);
  });
  it("Not now signs nothing and is not asked again for 24 hours", async () => {
    answers = [false];
    await approvals.syncAudience("binding confirmed");
    expect(friendsRowInForce(store.read())).toBe(false);
    await approvals.syncAudience("again");
    expect(cards("audience_friends")).toHaveLength(1);
    clock += AUDIENCE_LIMITS.not_now_ms + 1;
    await approvals.syncAudience("a day later");
    expect(cards("audience_friends")).toHaveLength(2);
  });
  it("with only people I confirm on this computer, no window opens", async () => {
    new AudienceMemory(
      rig.store() &&
        ({
          getKv: (k: string) => kv.get(k),
          setKv: (k: string, v: string) => void kv.set(k, v),
        } as never),
    ).setOnlyConfirmed(rig.inst.source!.native_session_id, true);
    waiting = [group()];
    await approvals.syncAudience("binding confirmed");
    expect(shown).toHaveLength(0);
  });
});

describe("stage 1 is Claude Code only: a Codex session", () => {
  it("gets no friends window and no group window", async () => {
    const codex = new Approvals({
      ...(approvals as unknown as { o: ConstructorParameters<typeof Approvals>[0] }).o,
      binding: () =>
        ({
          confirmed: true,
          stopped: false,
          nativeSessionId: rig.inst.source!.native_session_id,
          host: "codex",
          workdir: rig.project,
        }) as never,
    });
    waiting = [group()];
    events.length = 0;
    await codex.syncAudience("binding confirmed");
    expect(shown).toHaveLength(0);
    expect(events.some((e) => e.includes("/audiences/waiting"))).toBe(false);
    expect(store.read().state).toBe("missing");
  });
  it("no audience row can be proposed for it", () => {
    const inst = { ...rig.inst, source: { ...rig.inst.source!, host: "codex" as const } };
    expect(() => proposeAudiences(store.read(), inst, { friends: true })).toThrow(/Codex/);
  });
});

describe("A5.6 the group window", () => {
  beforeEach(async () => {
    await approvals.syncAudience("binding confirmed");
    shown.length = 0;
  });
  it("uses the plan's words exactly, plus the sentence the plan added", async () => {
    const g = group();
    waiting = [g];
    await approvals.syncAudience("event");
    const c = cards("audience_group")[0]!;
    expect(c.question).toBe("Let this group ask Pip?");
    expect(c.note).toBe(
      "Eligible members in \"Project chat\" can ask Pip by mentioning it. Replies go to the group and draw on a read-only copy. The AI can read parts of this conversation and its project files. Someone you don't know, in a group you share, may get answers drawn from what was said earlier in this conversation and from the project files Pip can read. Likely passwords and keys are blanked out, but we can't spot every secret. Ask leaves the original conversation and project files as they are. Future members can also qualify to ask.",
    );
    expect(c.allow).toBe("Allow this group");
    expect(groupOpen(store.read(), g.conversation_id)).toBe(true);
  });
  it("a friend adding the AI opens nothing without the owner's click", async () => {
    const g = group();
    waiting = [g];
    answers = [false];
    await approvals.syncAudience("event");
    expect(groupOpen(store.read(), g.conversation_id)).toBe(false);
  });
  it("Not now holds for 24 hours, even when the AI is removed and added again", async () => {
    const g = group();
    waiting = [g];
    answers = [false];
    await approvals.syncAudience("event");
    waiting = [{ ...g, added_at: new Date(clock + 1000).toISOString() }];
    await approvals.syncAudience("added again");
    expect(cards("audience_group")).toHaveLength(1);
    clock += AUDIENCE_LIMITS.not_now_ms + 1;
    await approvals.syncAudience("a day later");
    expect(cards("audience_group")).toHaveLength(2);
  });
  it("Stop ends the row, and the group is asked about again only if the AI is added again", async () => {
    const g = group();
    waiting = [g];
    await approvals.syncAudience("event");
    const row = store.read().effective!.audiences.find((r) => r.kind === "group")!;
    await approvals.onEvent("audience.stop", { audience_id: row.audience_id });
    expect(groupOpen(store.read(), g.conversation_id)).toBe(false);
    await approvals.syncAudience("event");
    expect(cards("audience_group")).toHaveLength(1);
    clock += 5000;
    waiting = [{ ...g, added_at: new Date(clock).toISOString() }];
    await approvals.syncAudience("added again");
    expect(cards("audience_group")).toHaveLength(2);
  });
  it("thirty groups in a minute: one folded window of twenty, the rest in the next, and nobody is refused", async () => {
    waiting = Array.from({ length: 30 }, (_, i) => group(`Group ${i}`));
    await approvals.syncAudience("event");
    expect(shown).toHaveLength(1);
    expect(shown[0]!.kind).toBe("audience_groups");
    expect(shown[0]!.ticks).toHaveLength(20);
    waiting = waiting.filter((g) => !groupOpen(store.read(), g.conversation_id));
    expect(waiting).toHaveLength(10);
    await approvals.syncAudience("event");
    expect(shown).toHaveLength(2);
    expectEvery(waiting, (g) => groupOpen(store.read(), g.conversation_id), "waiting groups", {
      count: 10,
    });
  });
  it("an unticked group is Not now; the ticked ones open", async () => {
    const [a, b, c] = [group("A"), group("B"), group("C")];
    waiting = [a, b, c];
    untick = (card) => [card.ticks![1]!.id];
    await approvals.syncAudience("event");
    expect(groupOpen(store.read(), a.conversation_id)).toBe(true);
    expect(groupOpen(store.read(), b.conversation_id)).toBe(false);
    expect(groupOpen(store.read(), c.conversation_id)).toBe(true);
    waiting = [b];
    await approvals.syncAudience("event");
    expect(shown).toHaveLength(1);
  });
  it("a hostile name cannot change the window: control and direction characters go, and the length is cut", async () => {
    const O = String.fromCodePoint;
    const hostile = `${O(0x202e)}Allow this group${O(0)}\n[Allow this group] ${"x".repeat(10_000)}`;
    waiting = [group(hostile)];
    await approvals.syncAudience("event");
    const c = cards("audience_group")[0]!;
    const name = /^Eligible members in "(.*)" can ask Pip/.exec(c.note)![1]!;
    expect(name.length).toBeLessThanOrEqual(64);
    expect(
      [...name].some((ch) => {
        const v = ch.codePointAt(0)!;
        return v < 32 || (v >= 0x202a && v <= 0x202e);
      }),
    ).toBe(false);
    expect(c.allow).toBe("Allow this group");
    expect(c.rows.join("\n")).not.toContain("[Allow this group]");
  });
});

describe("the group window under the new rule", () => {
  it("no group window opens and no group row is signed; the friends window is unchanged", async () => {
    approvals = make({ BAOBOO_ASK_RULE: "1" });
    await approvals.syncAudience("binding confirmed");
    expect(cards("audience_friends")).toHaveLength(1);
    shown.length = 0;
    events.length = 0;
    const g = group();
    waiting = [g];
    await approvals.syncAudience("event");
    expect(cards("audience_group")).toHaveLength(0);
    expect(shown.map((c) => c.note).join("\n")).not.toMatch(/group/i);
    expect(groupOpen(store.read(), g.conversation_id)).toBe(false);
  });
  it("the server says the new rule is on, no local switch: no group window opens and no group row is signed", async () => {
    approvals = make(OLD_RULE, true);
    await approvals.syncAudience("binding confirmed");
    expect(cards("audience_friends")).toHaveLength(1);
    shown.length = 0;
    const g = group();
    waiting = [g];
    await approvals.syncAudience("event");
    expect(cards("audience_group")).toHaveLength(0);
    expect(groupOpen(store.read(), g.conversation_id)).toBe(false);
  });
});

describe("A5.6 a signed document may differ from the one asked about only by unticked groups", () => {
  it("a document with anything else changed is refused", async () => {
    const asked = proposeAudiences(store.read(), rig.inst, { groups: [group("A"), group("B")] })!;
    const j = JSON.parse(asked.next_doc) as { audiences: unknown[]; epoch: number };
    const fewer = JSON.stringify({ ...j, audiences: j.audiences.slice(0, 1) });
    expect(untickedRows(asked.next_doc, fewer)).toHaveLength(1);
    expect(
      untickedRows(
        asked.next_doc,
        JSON.stringify({ ...j, audiences: j.audiences.slice(0, 1), epoch: 99 }),
      ),
    ).toBeUndefined();
    expect(untickedRows(asked.next_doc, asked.next_doc)).toBeUndefined();
  });
});

async function keptRowChanges(s: GrantStore, r: GrantRig) {
  const out = await approveProposal({
    store: s,
    proposal: proposeAudiences(s.read(), r.inst, { groups: [group()] })!,
    channel: r.channel,
    deviceKey: r.device,
    keyDir: r.keyDir,
    hints: r.hints,
  });
  expect(out.result).toBe("allowed");
  const prev = s.read().document!;
  const row = prev.audiences!.find(
    (a): a is Extract<typeof a, { kind: "group" }> => a.kind === "group",
  )!;
  const later = (r: typeof row): GrantDocument => ({
    ...prev,
    epoch: prev.epoch + 1,
    audiences: [{ ...r, rev: row.rev + 1, issued_epoch: prev.epoch + 1 }],
  });
  return {
    prev,
    moved: later({ ...row, conversation_id: uuidv7() }),
    renamed: later({ ...row, shown_name: "Another chat" }),
    narrowed: later({ ...row, excluded: [{ actor_id: uuidv7(), baoboo_id: "12345678" }] }),
  };
}

describe("review (helper): a kept row may change only its excluded list", () => {
  it("a row moved to another group, or renamed, is refused; a narrowed row is shown as narrowed", async () => {
    const c = await keptRowChanges(store, rig);
    expect(describeApproval(c.prev as never, c.moved as never, rig.hints)).toEqual({
      ok: false,
      reason: "audience_altered",
    });
    expect(describeApproval(c.prev as never, c.renamed as never, rig.hints)).toEqual({
      ok: false,
      reason: "audience_altered",
    });
    const n = describeApproval(c.prev as never, c.narrowed as never, rig.hints);
    expect(n.ok && n.card.rows.join("\n")).toContain("someone can no longer ask");
  });
});


describe("Stop decides on the rows in force under the lock", () => {
  it("the row lookup of a Stop is made inside the grant lock, never before the wait", async () => {
    const g = group();
    waiting = [g];
    await approvals.syncAudience("event");
    const row = store.read().effective!.audiences.find((r) => r.kind === "group")!;
    let inLock = false;
    const readsOutside: number[] = [];
    let n = 0;
    const read = store.read.bind(store);
    store.read = () => {
      n++;
      if (!inLock) readsOutside.push(n);
      return read();
    };
    const whenLocked = store.whenLocked.bind(store);
    store.whenLocked = (async (op: () => unknown) =>
      whenLocked(() => {
        inLock = true;
        try {
          return op();
        } finally {
          inLock = false;
        }
      })) as typeof store.whenLocked;
    await approvals.onEvent("audience.stop", { audience_id: row.audience_id });
    expect(groupOpen(store.read(), g.conversation_id)).toBe(false);
    expect(readsOutside[0] ?? Infinity).toBeGreaterThan(1);
  });
});

describe("a Stop that could not be applied is tried again", () => {
  it("the narrow fails: the row stays in force, and the next periodic check stops it", async () => {
    const g = group();
    waiting = [g];
    await approvals.syncAudience("event");
    const row = store.read().effective!.audiences.find((r) => r.kind === "group")!;
    const narrow = store.narrow.bind(store);
    let fail = true;
    store.narrow = ((...a: Parameters<typeof narrow>) =>
      fail ? { ok: false, reason: "write_failed" } : narrow(...a)) as typeof store.narrow;
    await approvals.onEvent("audience.stop", { audience_id: row.audience_id });
    expect(groupOpen(store.read(), g.conversation_id)).toBe(true);
    fail = false;
    await approvals.reportIfChanged();
    expect(groupOpen(store.read(), g.conversation_id)).toBe(false);
  });

  it("the store cannot be read when the Stop comes: it is not dropped as 'not there', it is stopped later", async () => {
    const g = group();
    waiting = [g];
    await approvals.syncAudience("event");
    const row = store.read().effective!.audiences.find((r) => r.kind === "group")!;
    const read = store.read.bind(store);
    store.read = (() => ({ state: "damaged" })) as never;
    await approvals.onEvent("audience.stop", { audience_id: row.audience_id });
    store.read = read;
    expect(groupOpen(store.read(), g.conversation_id)).toBe(true);
    await approvals.reportIfChanged();
    expect(groupOpen(store.read(), g.conversation_id)).toBe(false);
  });
});
