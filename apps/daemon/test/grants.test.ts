// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { Writable } from "node:stream";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { beforeAll, afterAll, afterEach, describe, expect, it } from "vitest";
import { offerLevelsForTests } from "../src/tasks/admission.js";
import { onlyOn } from "./platform-skip.js";
import { v7 as uuidv7 } from "uuid";
import {
  canonicalGrantDocument,
  canonicalGrantJson,
  type Grant,
  type GrantDocument,
} from "@baoboo/protocol";
import os from "node:os";
import {
  APPROVE_HELPER_NAME,
  ApprovalWindows,
  approveProposal,
  findApproveHelper,
  handleGrantRequestCanceled,
  helperApprovalChannel,
  scriptedApprovalChannel,
  type ApprovalChannel,
  type ApprovalResponse,
} from "../src/session-bind/grants-approve.js";
import { approverKeyId } from "../src/session-bind/grants-crypto.js";
import { describeApproval, type CardHints } from "../src/session-bind/grants-content.js";
import { proposeAddAtAsk, grantName } from "../src/session-bind/grants-propose.js";
import { Store } from "../src/core/store.js";
import {
  actionAllowed,
  admitUnderLock,
  applyRestrictionState,
  clearRestriction,
  gateFor,
  latestRestriction,
  narrowRestrictions,
  noteRestriction,
  recordGate,
  type GateInput,
} from "../src/session-bind/grants-gate.js";
import { evaluateGrant } from "../src/session-bind/grants-eval.js";
import { defaultGrantAnchors, LOCK_STALE_MS } from "../src/session-bind/grants-store.js";
import { relocateAnchorRootForTests } from "../src/session-bind/roster-anchor.js";
import { hostContext } from "../src/core/host-paths.js";
import { ALL_SUPPORTED, makeGrantRig, person, type GrantRig } from "./grants-rig.js";

let rig: GrantRig | undefined;
afterEach(() => {
  rig?.cleanup();
  rig = undefined;
});
const R = (): GrantRig => (rig = makeGrantRig());
const BOB = person("Bob", "23456789");
const CONV = uuidv7();
const logFile = (r: GrantRig) => path.join(r.dir, "revocations.json");
const folderAnchor = (r: GrantRig) => path.join(r.dir, "policy.anchor");
const bobServed = (r: GrantRig, s: ReturnType<GrantRig["store"]>) =>
  evaluateGrant(s, {
    sender: { id: BOB.actor_id, type: "human" },
    conversation_id: CONV,
    conversation_type: "dm",
    project_dir: r.project,
    host_levels: ALL_SUPPORTED,
  }).ok;

describe("an anchor that is gone or unreadable never lets the store come back more permissive", () => {
  async function revoked(r: GrantRig) {
    await r.add([BOB]);
    const a0 = fs.readFileSync(folderAnchor(r));
    const s = r.store();
    const g = s.read().document!.grants[0]!;
    expect(s.narrow(r.device, { kind: "revoke", grant_id: g.grant_id }).ok).toBe(true);
    return { a0 };
  }

  it("the anchor that held the higher mark is deleted, the other is an older copy, the log is removed: rolled_back, no empty log written", async () => {
    const r = R();
    const { a0 } = await revoked(r);
    fs.writeFileSync(folderAnchor(r), a0);
    fs.rmSync(r.outer);
    fs.rmSync(logFile(r));
    const s = r.store();
    expect(s.read().state).toBe("rolled_back");
    expect(s.open().state).toBe("rolled_back");
    expect(fs.existsSync(logFile(r))).toBe(false);
    expect(bobServed(r, s)).toBe(false);
  });

  it("the same with the log replaced by an older copy", async () => {
    const r = R();
    await r.add([BOB]);
    const s0 = r.store();
    const g = s0.read().document!.grants[0]!;
    s0.narrow(r.device, { kind: "lower", grant_id: g.grant_id, budget: "light" });
    const old = fs.readFileSync(logFile(r));
    const a1 = fs.readFileSync(folderAnchor(r));
    s0.narrow(r.device, { kind: "revoke", grant_id: g.grant_id });
    fs.writeFileSync(logFile(r), old);
    fs.writeFileSync(folderAnchor(r), a1);
    fs.rmSync(r.outer);
    const s = r.store();
    expect(s.read().state).toBe("rolled_back");
    expect(s.open().state).toBe("rolled_back");
    expect(bobServed(r, s)).toBe(false);
  });

  it("an anchor file that exists but cannot be read is a rollback, not an absent anchor (and is not overwritten by recovery)", async () => {
    const r = R();
    const { a0 } = await revoked(r);
    fs.writeFileSync(folderAnchor(r), a0);
    fs.writeFileSync(r.outer, "{ not json");
    fs.rmSync(logFile(r));
    const s = r.store();
    expect(s.read()).toMatchObject({ state: "rolled_back", reason: "anchor_unreadable" });
    expect(s.open().state).toBe("rolled_back");
    expect(fs.readFileSync(r.outer, "utf8")).toBe("{ not json");
    expect(bobServed(r, s)).toBe(false);
  });

  it("one anchor missing while the other holds a higher mark than the log: not ok", async () => {
    const r = R();
    await revoked(r);
    fs.rmSync(r.outer);
    fs.rmSync(logFile(r));
    const s = r.store();
    expect(s.read().state).toBe("rolled_back");
    expect(s.open().state).toBe("rolled_back");
  });

  it("a fresh start after such a rollback goes above every witness, the audit included", async () => {
    const r = R();
    const { a0 } = await revoked(r);
    fs.writeFileSync(folderAnchor(r), a0);
    fs.rmSync(r.outer);
    fs.rmSync(logFile(r));
    const s = r.store();
    expect(s.read().state).toBe("rolled_back");
    const res = await r.add([BOB], { store: s });
    expect(res).not.toBe("nothing");
    const v = r.store().read();
    expect(v.state).toBe("ok");
    expect(v.document!.epoch).toBeGreaterThan(1);
    expect(v.document!.folded_rev_seq).toBeGreaterThanOrEqual(1);
    expect(v.log_seq).toBeGreaterThanOrEqual(1);
  });
});

describe("the stale-lock check uses the store's clock", () => {
  const writeLock = (file: string, t: number) => {
    fs.writeFileSync(file, `${process.pid} ${t} x\n`, { mode: 0o600 });
    fs.utimesSync(file, t / 1000, t / 1000);
  };
  it("a lock old on the injected clock is taken over; one that is fresh on it is waited for until the deadline on that clock", () => {
    const r = R();
    const lock = path.join(r.dir, "grants.lock");
    fs.mkdirSync(r.dir, { recursive: true });
    const T = Date.now();
    writeLock(lock, T);
    let ahead = T + LOCK_STALE_MS + 5_000;
    const future = r.storeWith({ now: () => (ahead += 1), lockWaitMs: 300 });
    expect(future.withLock(() => "ran")).toBe("ran");
    writeLock(lock, T);
    let t = T;
    const same = r.storeWith({ now: () => (t += 100), lockWaitMs: 300 });
    expect(() => same.withLock(() => "ran")).toThrow(/busy/);
    fs.rmSync(lock, { force: true });
  });
});

interface Vectors {
  names: string[][];
  hints: Array<Record<string, unknown>>;
  chats: string[];
}
const VECTORS = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "vectors/grants-card-vectors.json"), "utf8"),
) as Vectors;
const HELPER = path.resolve(__dirname, "../native/approve-helper/prebuilt", APPROVE_HELPER_NAME);
const canRunHelper = !onlyOn(
  ["darwin"],
  `${path.basename(HELPER)}: the native macOS approval helper (Swift, committed prebuilt)`,
);
const KEYPUB = String(
  crypto.createPublicKey(crypto.generateKeyPairSync("ed25519").privateKey).export({ format: "jwk" })
    .x,
);
const AI = uuidv7(),
  DEV = uuidv7(),
  OWNER = uuidv7();
const T0 = "2026-11-13T12:00:00.000Z";
const grant = (name: string, i: number, conv?: string): Grant => ({
  grant_id: uuidv7(),
  rev: 1,
  grantee: uuidv7(),
  grantee_baoboo_id: String(23456789 + i * 1111),
  grantee_name: grantName(name),
  ...(conv ? { conversation_id: conv } : {}),
  project_dir: "/projects/caf\u00e9",
  level: "ask",
  tool_network: false,
  budget: "standard",
  issued_at: T0,
  issued_epoch: 1,
});
const docOf = (grants: Grant[], epoch = 1): GrantDocument => ({
  v: 1,
  ai_id: AI,
  device_id: DEV,
  owner_id: OWNER,
  epoch,
  share_epoch: 1,
  folded_rev_seq: 0,
  issued_at: T0,
  source: {
    host: "claude-code",
    native_session_id: "0193abcd-session",
    project_dir: "/projects/caf\u00e9",
  },
  approvers: [
    {
      key_id: approverKeyId(KEYPUB),
      alg: "ed25519",
      public_key: KEYPUB,
      kind: "local_file",
      added_epoch: 1,
    },
  ],
  grants: [...grants].sort((a, b) => (a.grant_id < b.grant_id ? -1 : 1)),
});
const withoutApprovers = (d: GrantDocument): string => {
  const rest: Partial<GrantDocument> = { ...d };
  delete rest.approvers;
  return canonicalGrantJson(rest as never);
};
const sorted = (x: unknown): unknown =>
  Array.isArray(x)
    ? x.map(sorted)
    : x && typeof x === "object"
      ? Object.fromEntries(
          Object.entries(x as Record<string, unknown>)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, v]) => [k, sorted(v)]),
        )
      : x;
const bytes = (x: unknown): string =>
  Buffer.from(JSON.stringify(sorted(x)), "utf8").toString("hex");

interface Case {
  label: string;
  prev: GrantDocument | null;
  next: GrantDocument;
  hints: CardHints;
}
function cases(): Case[] {
  const out: Case[] = [];
  VECTORS.names.forEach((names, i) => {
    const gs = names.map((n, j) => grant(n, i * 3 + j));
    const hints = VECTORS.hints[i % VECTORS.hints.length] as CardHints;
    out.push({ label: `first #${i} ${JSON.stringify(names)}`, prev: null, next: docOf(gs), hints });
    const base = grant("Base", 900 + i);
    const prev = docOf([base]);
    const added = gs.map((g) => ({ ...g, issued_epoch: 2 }));
    out.push({
      label: `add #${i} ${JSON.stringify(names)}`,
      prev,
      next: { ...docOf([base, ...added], 2) },
      hints: { ...hints, kinds: { [added[0]!.grantee]: i % 2 ? "ai" : "own_ai" } },
    });
  });
  VECTORS.chats.forEach((c, i) => {
    const conv = uuidv7();
    out.push({
      label: `chat #${i} ${JSON.stringify(c)}`,
      prev: null,
      next: docOf([grant("Bob", 70 + i, conv)]),
      hints: { ai_name: "Pip", chats: { [conv]: c } },
    });
  });
  return out;
}

interface RawCase {
  label: string;
  prev: string | null;
  next: string;
  hints: CardHints;
}
function formCases(): RawCase[] {
  const out: RawCase[] = [];
  const forms = (VECTORS as unknown as { forms: Array<[string, string]> }).forms;
  const raw = (d: GrantDocument, approvers = true): string => {
    const x: Partial<GrantDocument> = { ...d };
    if (!approvers) delete x.approvers;
    return canonicalGrantJson(x as never);
  };
  forms.forEach(([a, b], i) => {
    const A = `/projects/x${a}`;
    const B = `/projects/x${b}`;
    const at = (g: Grant, dir: string): Grant => ({ ...g, project_dir: dir });
    const withSource = (d: GrantDocument, dir: string): GrantDocument => ({
      ...d,
      source: { ...d.source!, project_dir: dir },
    });
    const bob = at(grant("Bob", 500 + i * 7), A);
    const carol = at(grant("Carol", 501 + i * 7), A);
    const p1 = withSource(docOf([bob, carol]), A);
    const n = (gs: Grant[], dir = A): GrantDocument => withSource(docOf(gs, 2), dir);
    out.push({
      label: `form #${i} remove one, move the other by form`,
      prev: raw(p1),
      next: raw(n([{ ...at(carol, B), rev: 2, issued_epoch: 2 }])),
      hints: {},
    });
    out.push({
      label: `form #${i} first document, mixed forms`,
      prev: null,
      next: raw(withSource(docOf([bob, at(carol, B)]), A), false),
      hints: {},
    });
    out.push({
      label: `form #${i} source folder by form`,
      prev: raw(p1),
      next: raw(
        n(
          [bob, carol].map((g) => ({ ...at(g, B), rev: 2, issued_epoch: 2 })),
          B,
        ),
      ),
      hints: {},
    });
    const conv = `conv-${a}`;
    out.push({
      label: `form #${i} chat hint by form`,
      prev: null,
      next: raw(withSource(docOf([{ ...bob, conversation_id: conv }]), A), false),
      hints: { chats: { [`conv-${b}`]: "Team room" } },
    });
    const g2 = { ...bob, grantee: `person-${a}` };
    out.push({
      label: `form #${i} grantee hints by form`,
      prev: null,
      next: raw(withSource(docOf([g2]), A), false),
      hints: { kinds: { [`person-${b}`]: "ai" }, lookalike: [`person-${b}`] },
    });
    const own = { ...bob, grantee: `owner-${b}` };
    out.push({
      label: `form #${i} owner by form`,
      prev: null,
      next: raw({ ...withSource(docOf([own]), A), owner_id: `owner-${a}` }, false),
      hints: {},
    });
    const id1 = { ...bob, grant_id: `grant-${a}` };
    const pg = withSource(docOf([id1]), A);
    out.push({
      label: `form #${i} grant id by form`,
      prev: raw(pg),
      next: raw(n([{ ...id1, grant_id: `grant-${b}`, issued_epoch: 2 }])),
      hints: {},
    });
  });
  return out;
}

describe("the TypeScript card is stable on the shared vectors", () => {
  it("every vector gives a card or a plain refusal, never a throw, and no card shows a control or bidi character", () => {
    const cs = cases();
    expect(cs.length).toBeGreaterThan(150);
    for (const c of cs) {
      const r = describeApproval(c.prev as never, c.next as never, c.hints);
      expect(r.ok, c.label).toBe(true);
      if (!r.ok) continue;
      const text = [r.card.question, ...r.card.rows, r.card.note, r.card.allow].join("\n");
      /* eslint-disable no-control-regex */
      expect(
        /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(text),
        c.label,
      ).toBe(false);
      /* eslint-enable no-control-regex */
    }
  });
});


describe("the gate record (validated on read, a server restriction only ever narrows)", () => {
  const WAKE = uuidv7();
  async function codrive(r: GrantRig) {
    await r.add([BOB]);
    expect(await r.change(BOB.actor_id, { level: "codrive" })).toBe("allowed");
    const kv = new Store(path.join(r.root, "gate.db"));
    const input: GateInput = {
      sender: { id: BOB.actor_id, type: "human", handle: BOB.baoboo_id },
      conversation_id: CONV,
      conversation_type: "dm",
      project_dir: r.project,
    };
    return { kv, input, grants: r.store() };
  }
  const put = (kv: Store, wake: string, v: unknown) =>
    kv.setKv(`grants.gate.${wake}`, typeof v === "string" ? v : JSON.stringify(v));

  it("a stored record that does not match the schema is no record, and the action is refused (fail closed)", async () => {
    const r = R();
    const { kv, input, grants } = await codrive(r);
    expect(admitUnderLock(grants, kv, WAKE, input).allowed).toBe(true);
    expect(gateFor(kv, WAKE)).toEqual(input);
    expect(actionAllowed(grants, kv, WAKE).allowed).toBe(true);
    const good = JSON.parse(kv.getKv(`grants.gate.${WAKE}`)!) as Record<string, unknown>;
    const bad: Array<[string, unknown]> = [
      ["sender type outside the enum", { ...good, sender: { id: BOB.actor_id, type: "robot" } }],
      ["sender id missing", { ...good, sender: { type: "human" } }],
      ["sender id not a string", { ...good, sender: { id: 7, type: "human" } }],
      ["conversation type outside the enum", { ...good, conversation_type: "channel" }],
      ["conversation id missing", { ...good, conversation_id: undefined }],
      ["project_dir of the wrong type", { ...good, project_dir: 5 }],
      ["unknown field", { ...good, admin: true }],
      ["restriction with an unknown level", { ...good, restrictions: { level: "root" } }],
      ["restriction with an unknown field", { ...good, restrictions: { everything: true } }],
      ["an array", [good]],
      ["null", null],
      ["a string", "yes"],
      ["not JSON", "{ nope"],
    ];
    for (const [why, v] of bad) {
      put(kv, WAKE, v);
      expect(gateFor(kv, WAKE), why).toBeUndefined();
      expect(actionAllowed(grants, kv, WAKE), why).toEqual({ allowed: false, why: "no_grant" });
    }
  });

  it("the restriction in force at admission is stored with the gate record", async () => {
    const r = R();
    const { kv, input, grants } = await codrive(r);
    expect(
      admitUnderLock(grants, kv, WAKE, { ...input, restrictions: { budget: "light" } }).allowed,
    ).toBe(true);
    expect(gateFor(kv, WAKE)?.restrictions).toEqual({ budget: "light" });
    const W2 = uuidv7();
    noteRestriction(kv, BOB.actor_id, { tool_network: false });
    expect(admitUnderLock(grants, kv, W2, input).allowed).toBe(true);
    expect(gateFor(kv, W2)?.restrictions).toEqual({ tool_network: false });
  });

  it("a restriction that arrives after admission is re-read at the next action and narrows it; the grant store stays the authority", async () => {
    const r = R();
    const { kv, input, grants } = await codrive(r);
    expect(admitUnderLock(grants, kv, WAKE, input).allowed).toBe(true);
    noteRestriction(kv, BOB.actor_id, { allowed: false });
    expect(actionAllowed(grants, kv, WAKE)).toEqual({ allowed: false, why: "not_allowed" });
    expect(admitUnderLock(grants, kv, uuidv7(), input).allowed).toBe(false);
    noteRestriction(kv, BOB.actor_id, { level: "sandbox" });
    expect(actionAllowed(grants, kv, WAKE).allowed).toBe(false);
    const relay: GateInput = {
      ...input,
      sender: { id: BOB.actor_id, type: "human", handle: BOB.baoboo_id },
      origin_human_id: BOB.actor_id,
    };
    clearRestriction(kv, BOB.actor_id);
    expect(actionAllowed(grants, kv, undefined, relay).allowed).toBe(true);
    noteRestriction(kv, BOB.actor_id, { allowed: false });
    expect(actionAllowed(grants, kv, undefined, relay).allowed).toBe(false);
  });

  it("a restriction never widens: no grant means no delivery however the server answers, and no news changes nothing", async () => {
    const r = R();
    const { kv, input, grants } = await codrive(r);
    const CAROLS = person("Carol", "34567890");
    const carol: GateInput = { ...input, sender: { id: CAROLS.actor_id, type: "human" } };
    noteRestriction(kv, CAROLS.actor_id, {
      allowed: true,
      level: "codrive",
      budget: "heavy",
      tool_network: true,
    });
    expect(actionAllowed(grants, kv, undefined, carol).allowed).toBe(false);
    noteRestriction(kv, BOB.actor_id, { allowed: false });
    noteRestriction(kv, BOB.actor_id, undefined);
    expect(latestRestriction(kv, BOB.actor_id)).toEqual({ allowed: false });
    expect(actionAllowed(grants, kv, undefined, input).allowed).toBe(false);
    kv.setKv(`grants.restriction.${BOB.actor_id}`, "{ broken");
    expect(latestRestriction(kv, BOB.actor_id)).toEqual({ allowed: false });
    expect(actionAllowed(grants, kv, undefined, input).allowed).toBe(false);
  });

  it("a record written with a restriction keeps it for every later action of that wake", async () => {
    const r = R();
    const { kv, input, grants } = await codrive(r);
    recordGate(kv, WAKE, { ...input, restrictions: { allowed: false } });
    expect(actionAllowed(grants, kv, WAKE).allowed).toBe(false);
    expect(actionAllowed(grants, kv, WAKE, input).allowed).toBe(false);
  });

  it("narrowRestrictions takes the strictest of each field and nothing can raise", () => {
    expect(
      narrowRestrictions(
        { level: "codrive", budget: "heavy" },
        { level: "sandbox", budget: "light" },
      ),
    ).toEqual({
      level: "sandbox",
      budget: "light",
    });
    expect(narrowRestrictions({ level: "ask" }, { level: "codrive" })).toEqual({ level: "ask" });
    expect(narrowRestrictions({ allowed: true }, { allowed: false })).toEqual({ allowed: false });
    expect(narrowRestrictions({ allowed: false }, { allowed: true })).toEqual({ allowed: false });
    expect(narrowRestrictions({ tool_network: true }, { tool_network: false })).toEqual({
      tool_network: false,
    });
    expect(narrowRestrictions(undefined, undefined)).toBeUndefined();
    expect(narrowRestrictions({ allowed: true, tool_network: true })).toEqual({});
  });
});

describe("findApproveHelper never returns a helper whose hash is not pinned", () => {
  function tree(
    binary = "#!/bin/sh\necho one\n",
    sidecar: "match" | "other" | "none" | "garbled" = "match",
  ) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-scratch-helper-"));
    const own = path.join(root, "src", "session-bind");
    const pre = path.join(root, "native", "approve-helper", "prebuilt");
    fs.mkdirSync(own, { recursive: true });
    fs.mkdirSync(pre, { recursive: true });
    const bin = path.join(pre, APPROVE_HELPER_NAME);
    fs.writeFileSync(bin, binary, { mode: 0o755 });
    const sha = crypto.createHash("sha256").update(binary).digest("hex");
    const line = (h: string) => `${h}  prebuilt/${APPROVE_HELPER_NAME}\n`;
    if (sidecar === "match")
      fs.writeFileSync(
        path.join(pre, "SOURCE.sha256"),
        `${"0".repeat(64)}  main.swift\n${line(sha)}`,
      );
    if (sidecar === "other")
      fs.writeFileSync(path.join(pre, "SOURCE.sha256"), line("1".repeat(64)));
    if (sidecar === "garbled") fs.writeFileSync(path.join(pre, "SOURCE.sha256"), "not a hash\n");
    return { root, own, bin, pre, done: () => fs.rmSync(root, { recursive: true, force: true }) };
  }
    it("a source run accepts the committed prebuilt only when it matches the hash committed beside it", () => {
    const t = tree();
    try {
      expect(findApproveHelper({ ownDir: t.own, sha256: undefined })).toBe(t.bin);
      fs.writeFileSync(t.bin, "#!/bin/sh\necho swapped\n", { mode: 0o755 });
      expect(findApproveHelper({ ownDir: t.own, sha256: undefined })).toBeUndefined();
    } finally {
      t.done();
    }
  });
  it("a missing or unreadable hash file, or one that names another hash, means no helper", () => {
    for (const sc of ["none", "other", "garbled"] as const) {
      const t = tree(undefined, sc);
      try {
        expect(findApproveHelper({ ownDir: t.own, sha256: undefined }), sc).toBeUndefined();
      } finally {
        t.done();
      }
    }
  });
  it("a binary next to the bundle is never taken without a pinned hash, and a release without a pin has no helper at all", () => {
    const t = tree();
    try {
      const shipped = path.join(t.root, "native", APPROVE_HELPER_NAME);
      fs.writeFileSync(shipped, "#!/bin/sh\necho planted\n", { mode: 0o755 });
      expect(
        findApproveHelper({ ownDir: path.join(t.root, "dist"), sha256: undefined }),
      ).toBeUndefined();
      expect(
        findApproveHelper({ ownDir: t.own, sha256: undefined, release: true }),
      ).toBeUndefined();
      const sha = crypto.createHash("sha256").update(fs.readFileSync(shipped)).digest("hex");
      expect(findApproveHelper({ ownDir: path.join(t.root, "dist"), sha256: sha })).toBe(shipped);
      expect(
        findApproveHelper({ ownDir: path.join(t.root, "dist"), sha256: "2".repeat(64) }),
      ).toBeUndefined();
    } finally {
      t.done();
    }
  });
  it("the hash is checked again at every request: a helper swapped after it was found is not run", async () => {
    const t = tree();
    try {
      const bin = findApproveHelper({ ownDir: t.own, sha256: undefined })!;
      expect(bin).toBe(t.bin);
      let spawned = 0;
      const ch = helperApprovalChannel({
        platform: "darwin",
        session: () => "Aqua",
        screen: () => "usable",
        queueDir: path.join(t.root, "q"),
        env: {},
        ownDir: t.own,
        sha256: undefined,
        spawnHelper: () => {
          spawned++;
          throw new Error("must not run");
        },
      });
      expect(ch).toBeDefined();
      fs.writeFileSync(bin, "#!/bin/sh\necho swapped\n", { mode: 0o755 });
      const req = {
        v: 2 as const,
        op: "approve" as const,
        nonce: "n",
        key_dir: t.root,
        prev: null,
        next_doc: "{}",
        hints: {},
        timeout_s: 1,
      };
      expect(await ch!.request(req)).toMatchObject({ decision: "deny" });
      expect(spawned).toBe(0);
    } finally {
      t.done();
    }
  });
  it("a helper that exits before reading its request is a deny, and the broken pipe does not end the daemon", async () => {
    const t = tree();
    try {
      const ch = helperApprovalChannel({
        platform: "darwin",
        session: () => "Aqua",
        screen: () => "usable",
        queueDir: path.join(t.root, "q"),
        env: {},
        ownDir: t.own,
        sha256: undefined,
        spawnHelper: () => {
          const ee = new EventEmitter();
          const stdin = new Writable({
            write(_c, _e, cb) {
              setTimeout(() => cb(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })), 5);
            },
          });
          setTimeout(() => ee.emit("close"), 30);
          return {
            stdin,
            stdout: { on: () => undefined },
            on: (ev: "close" | "error", f: (a?: unknown) => void) => void ee.on(ev, f),
            kill: () => undefined,
          };
        },
      });
      const req = {
        v: 2 as const,
        op: "approve" as const,
        nonce: "n",
        key_dir: t.root,
        prev: null,
        next_doc: "{}",
        hints: {},
        timeout_s: 1,
      };
      expect(await ch!.request(req)).toMatchObject({ decision: "deny" });
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      t.done();
    }
  });
});

describe("grant.request.canceled", () => {
  const RID = uuidv7();
  const CAPS = ["wake.v1", "grants.v1"];
  const event = (o: Record<string, unknown> = {}) => ({
    request_id: RID,
    reason: "declined_by_owner",
    ...o,
  });

  it("the registry closes the window of that request and no other, once", () => {
    const w = new ApprovalWindows();
    const a = w.open(RID);
    const b = w.open(uuidv7());
    expect(a.signal.aborted).toBe(false);
    expect(w.cancel(RID)).toBe(true);
    expect(a.signal.aborted).toBe(true);
    expect(b.signal.aborted).toBe(false);
    expect(w.cancel(RID)).toBe(false);
    expect(w.cancel(uuidv7())).toBe(false);
    a.release();
    b.release();
  });

  it("a cancel that arrives before the window opens is remembered: the window opens closed", () => {
    const w = new ApprovalWindows();
    expect(w.cancel(RID)).toBe(false);
    expect(w.open(RID).signal.aborted).toBe(true);
    expect(w.open(uuidv7()).signal.aborted).toBe(false);
  });

  it("the memory of early cancels is bounded", () => {
    const w = new ApprovalWindows();
    for (let i = 0; i < 1000; i++) w.cancel(uuidv7());
    expect(w.rememberedCancels()).toBeLessThanOrEqual(256);
  });

  it("the handler validates the payload and does nothing for one that is not exactly the contract", () => {
    const w = new ApprovalWindows();
    const open = w.open(RID);
    for (const bad of [
      null,
      "x",
      {},
      event({ request_id: "not-an-id" }),
      event({ request_id: RID.toUpperCase() }),
      event({ reason: "because" }),
      event({ extra: 1 }),
      { reason: "expired" },
    ]) {
      expect(handleGrantRequestCanceled(bad, w, CAPS), JSON.stringify(bad)).toEqual({
        closed: false,
        why: "invalid",
      });
    }
    expect(open.signal.aborted).toBe(false);
  });

  it("it is inert unless this computer declared grants.v1", () => {
    const w = new ApprovalWindows();
    const open = w.open(RID);
    expect(handleGrantRequestCanceled(event(), w, undefined)).toEqual({
      closed: false,
      why: "not_declared",
    });
    expect(handleGrantRequestCanceled(event(), w, ["wake.v1"])).toEqual({
      closed: false,
      why: "not_declared",
    });
    expect(open.signal.aborted).toBe(false);
    expect(handleGrantRequestCanceled(event(), w, CAPS)).toEqual({ closed: true, why: "closed" });
    expect(open.signal.aborted).toBe(true);
    expect(handleGrantRequestCanceled(event({ reason: "expired" }), w, CAPS)).toEqual({
      closed: false,
      why: "no_open_window",
    });
  });

  it("an approval whose window is closed first grants nothing; one the owner already allowed stands", async () => {
    const r = R();
    const store = r.store();
    const proposal = proposeAddAtAsk(store.read(), r.inst, [BOB], {})!;
    const w = new ApprovalWindows();
    const waiting: ApprovalChannel = {
      kind: "test",
      request: (_req, ctl) =>
        new Promise<ApprovalResponse>((res) =>
          ctl?.signal?.addEventListener("abort", () => res({ decision: "deny" })),
        ),
    };
    const open = w.open(RID);
    const p = approveProposal({
      store,
      proposal,
      channel: waiting,
      deviceKey: r.device,
      keyDir: r.keyDir,
      hints: r.hints,
      signal: open.signal,
    });
    handleGrantRequestCanceled(event(), w, CAPS);
    expect(await p).toEqual({ result: "declined", unanswered: true });
    expect(r.store().read().state).toBe("missing");
    const w2 = new ApprovalWindows();
    const o2 = w2.open(RID);
    const scripted = scriptedApprovalChannel({ answer: () => true });
    const allowed: ApprovalChannel = {
      kind: "test",
      async request(req, ctl) {
        const out = await scripted.request(req, ctl);
        handleGrantRequestCanceled(event(), w2, CAPS);
        return out;
      },
    };
    const res = await approveProposal({
      store,
      proposal,
      channel: allowed,
      deviceKey: r.device,
      keyDir: r.keyDir,
      hints: r.hints,
      signal: o2.signal,
    });
    expect(res).toEqual({ result: "failed", reason: "request_ended" });
    expect(r.store().read().state).toBe("missing");
    const w3 = new ApprovalWindows();
    const o3 = w3.open(RID);
    const done = await approveProposal({
      store,
      proposal,
      channel: scriptedApprovalChannel({ answer: () => true }),
      deviceKey: r.device,
      keyDir: r.keyDir,
      hints: r.hints,
      signal: o3.signal,
    });
    handleGrantRequestCanceled(event(), w3, CAPS);
    expect(done.result).toBe("allowed");
    expect(r.store().read().state).toBe("ok");
  });

  it("a scripted channel never signs once its window is closed", async () => {
    const r = R();
    const store = r.store();
    const proposal = proposeAddAtAsk(store.read(), r.inst, [BOB], {})!;
    const ac = new AbortController();
    ac.abort();
    const res = await approveProposal({
      store,
      proposal,
      channel: scriptedApprovalChannel({ answer: () => true }),
      deviceKey: r.device,
      keyDir: r.keyDir,
      hints: r.hints,
      signal: ac.signal,
    });
    expect(res).toEqual({ result: "declined", unanswered: true });
    expect(fs.existsSync(path.join(r.keyDir, "approval.key"))).toBe(false);
  });

  const helperReq = (dir: string) => ({
    v: 2 as const,
    op: "approve" as const,
    nonce: "n",
    key_dir: dir,
    prev: null,
    next_doc: "{}",
    hints: {},
    timeout_s: 60,
  });
  function fakeHelper() {
    let spawnedNow!: () => void;
    const spawned = new Promise<void>((r) => (spawnedNow = r));
    const state = {
      killed: 0,
      closeCb: undefined as undefined | (() => void),
      dataCb: undefined as undefined | ((b: Buffer) => void),
    };
    const child = {
      stdin: { write() {}, end() {}, on() {} },
      stdout: { on: (_e: "data", f: (b: Buffer) => void) => void (state.dataCb = f) },
      on: (e: "close" | "error", f: () => void) => {
        if (e === "close") state.closeCb = f;
      },
      kill: () => {
        state.killed++;
        state.closeCb?.();
      },
    };
    const spawn = () => {
      spawnedNow();
      return child;
    };
    return {
      state,
      child,
      spawned,
      spawn,
      queueDir: fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-scratch-q-")),
    };
  }
  it("a helper that ends before it reads the request (EPIPE on its stdin) is a deny, never an uncaught error", async () => {
    const f = fakeHelper();
    const stdin = new EventEmitter();
    const child = {
      ...f.child,
      stdin: {
        on: (e: "error", h: (x: unknown) => void) => void stdin.on(e, h),
        write: () =>
          void setImmediate(() =>
            stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" })),
          ),
        end: () => undefined,
      },
    };
    const ch = helperApprovalChannel({
      platform: "darwin",
      session: () => "Aqua",
      helper: "/x",
      env: {},
      queueDir: f.queueDir,
      screen: () => "usable",
      spawnHelper: () => (f.spawn(), child),
    })!;
    const p = ch.request(helperReq(os.tmpdir()));
    await f.spawned;
    f.state.closeCb?.();
    expect(await p).toMatchObject({ decision: "deny" });
    fs.rmSync(f.queueDir, { recursive: true, force: true });
  });
  it("the helper window is closed (the process ends, the answer is deny) when the request is canceled", async () => {
    const f = fakeHelper();
    const ch = helperApprovalChannel({
      platform: "darwin",
      session: () => "Aqua",
      helper: "/x",
      env: {},
      queueDir: f.queueDir,
      screen: () => "usable",
      spawnHelper: f.spawn,
    })!;
    const ac = new AbortController();
    const p = ch.request(helperReq(os.tmpdir()), { signal: ac.signal });
    await f.spawned;
    ac.abort();
    expect(await p).toMatchObject({ decision: "deny" });
    expect(f.state.killed).toBe(1);
    fs.rmSync(f.queueDir, { recursive: true, force: true });
  });
  it("a helper that already answered is not interrupted: the owner's Allow stands", async () => {
    const f = fakeHelper();
    const ch = helperApprovalChannel({
      platform: "darwin",
      session: () => "Aqua",
      helper: "/x",
      env: {},
      queueDir: f.queueDir,
      screen: () => "usable",
      spawnHelper: f.spawn,
    })!;
    const ac = new AbortController();
    const p = ch.request(helperReq(os.tmpdir()), { signal: ac.signal });
    await f.spawned;
    const line =
      JSON.stringify({
        nonce: "n",
        decision: "allow",
        doc: "{}",
        sig: { key_id: "k", alg: "ed25519", sig: "s" },
      }) + "\n";
    f.state.dataCb!(Buffer.from(line));
    ac.abort();
    f.state.closeCb!();
    expect(await p).toMatchObject({ decision: "allow" });
    expect(f.state.killed).toBe(0);
    fs.rmSync(f.queueDir, { recursive: true, force: true });
  });
});

describe("the outside anchor's place comes from the boundary module", () => {
  it("with the test relocation off, the place is the boundary's state folder for the given home and platform", () => {
    const r = R();
    const saved = hostContext().env.BAOBOO_TEST_STATE_DIR;
    relocateAnchorRootForTests(undefined);
    try {
      const ai = uuidv7();
      const places = defaultGrantAnchors(r.dir, ai, r.device.publicKeyB64, {
        platform: "darwin",
        home: r.root,
        env: {},
      });
      expect(places.map((p) => p.name)).toEqual(["folder", "state-folder"]);
      const record = {
        v: 1 as const,
        ai_id: ai,
        device_id: uuidv7(),
        owner_id: uuidv7(),
        epoch: 1,
        doc_sha256: "a".repeat(64),
        rev_seq: 0,
        approvers: [{ key_id: "b".repeat(32), public_key: "c".repeat(43) }],
      };
      expect(places[1]!.write(record)).toBe(true);
      const dir = path.join(r.root, "Library", "Application Support", "Baoboo", "policy-anchor");
      expect(fs.readdirSync(dir)).toHaveLength(1);
      expect(fs.readdirSync(dir)[0]).toMatch(new RegExp(`^${ai}\\.[0-9a-f]{16}$`));
    } finally {
      relocateAnchorRootForTests(saved);
    }
  });
});

describe("recovery: every non-ok state x surviving witnesses ends in a fresh document above every mark", () => {
  const CAROL = person("Carol", "34567890");
  type Break = (r: GrantRig) => void;
  const docFile = (r: GrantRig) => path.join(r.dir, "grants.json");
  const scenarios: Array<[string, Break]> = [
    [
      "both anchors unreadable",
      (r) => (fs.writeFileSync(folderAnchor(r), "x"), fs.writeFileSync(r.outer, "y")),
    ],
    [
      "both anchors deleted (document and log stay)",
      (r) => (fs.rmSync(folderAnchor(r)), fs.rmSync(r.outer)),
    ],
    [
      "the whole folder and both anchors removed (only the audit survives)",
      (r) => (fs.rmSync(r.dir, { recursive: true }), fs.rmSync(r.outer)),
    ],
    ["the whole folder removed (anchors survive)", (r) => fs.rmSync(r.dir, { recursive: true })],
    ["document removed", (r) => fs.rmSync(docFile(r))],
    [
      "document tampered",
      (r) =>
        fs.writeFileSync(docFile(r), fs.readFileSync(docFile(r), "utf8").replace("Bob", "Bab")),
    ],
    ["log removed", (r) => fs.rmSync(logFile(r))],
    ["log corrupt", (r) => fs.writeFileSync(logFile(r), "{")],
    ["one anchor unreadable", (r) => fs.writeFileSync(r.outer, "y")],
    [
      "folder anchor unreadable, outer deleted",
      (r) => (fs.writeFileSync(folderAnchor(r), "x"), fs.rmSync(r.outer)),
    ],
    [
      "anchors disagree",
      (r) => {
        const a = JSON.parse(fs.readFileSync(r.outer, "utf8")) as { doc_sha256: string };
        a.doc_sha256 = "f".repeat(64);
        fs.writeFileSync(r.outer, JSON.stringify(a) + "\n");
      },
    ],
  ];
  for (const [name, brk] of scenarios) {
    it(name, async () => {
      const r = R();
      await r.add([BOB]);
      const s0 = r.store();
      expect(
        s0.narrow(r.device, { kind: "revoke", grant_id: s0.read().document!.grants[0]!.grant_id })
          .ok,
      ).toBe(true);
      brk(r);
      const s = r.store();
      expect(s.read().state).not.toBe("ok");
      r.answer.allow = false;
      await r.add([CAROL], { store: s });
      expect(r.store().read().state).not.toBe("ok");
      r.answer.allow = true;
      expect(await r.add([CAROL], { store: s })).toBe("allowed");
      const v = r.store().read();
      expect(v.state).toBe("ok");
      expect(v.document!.epoch).toBeGreaterThan(1);
      expect(v.document!.folded_rev_seq).toBeGreaterThanOrEqual(1);
      expect(v.log_seq).toBeGreaterThanOrEqual(1);
      expect(v.document!.grants.map((g) => g.grantee)).toEqual([CAROL.actor_id]);
      expect(bobServed(r, r.store())).toBe(false);
    });
  }
  it("no window, no recovery: a store that is not ok never accepts a document that was not signed through the window", async () => {
    const r = R();
    await r.add([BOB]);
    fs.rmSync(folderAnchor(r));
    fs.rmSync(r.outer);
    const s = r.store();
    const p = proposeAddAtAsk(s.read(), r.inst, [CAROL], {})!;
    expect(
      s.commitDocument(
        {
          doc: p.next_doc,
          sig: { key_id: "0".repeat(32), alg: "ed25519", sig: "A".repeat(86) },
        } as never,
        "fresh",
        { deviceKey: r.device },
      ).ok,
    ).toBe(false);
    expect(r.store().read().state).not.toBe("ok");
  });
});

describe("a stored restriction is cleared only by an explicit statement", () => {
  it("absence and an empty object are no information; only the explicit none (clearRestriction) lifts it, and it lifts only the stored word", async () => {
    const r = R();
    await r.add([BOB]);
    expect(await r.change(BOB.actor_id, { level: "codrive" })).toBe("allowed");
    const kv = new Store(path.join(r.root, "gate2.db"));
    const grants = r.store();
    const input: GateInput = {
      sender: { id: BOB.actor_id, type: "human", handle: BOB.baoboo_id },
      conversation_id: CONV,
      conversation_type: "dm",
      project_dir: r.project,
    };
    applyRestrictionState(kv, BOB.actor_id, { state: "set", restrictions: { allowed: false } });
    expect(actionAllowed(grants, kv, undefined, input).allowed).toBe(false);
    applyRestrictionState(kv, BOB.actor_id, undefined);
    noteRestriction(kv, BOB.actor_id, {});
    expect(actionAllowed(grants, kv, undefined, input).allowed).toBe(false);
    applyRestrictionState(kv, BOB.actor_id, { state: "none" });
    expect(latestRestriction(kv, BOB.actor_id)).toBeUndefined();
    expect(actionAllowed(grants, kv, undefined, input).allowed).toBe(true);
    const other = { ...input, sender: { id: uuidv7(), type: "human" as const } };
    applyRestrictionState(kv, other.sender.id, { state: "none" });
    expect(actionAllowed(grants, kv, undefined, other).allowed).toBe(false);
    const W = uuidv7();
    recordGate(kv, W, { ...input, restrictions: { allowed: false } });
    applyRestrictionState(kv, BOB.actor_id, { state: "none" });
    expect(actionAllowed(grants, kv, W).allowed).toBe(false);
  });
});

describe("same class): a person's name in a grant", () => {
  it("a very long name costs linear time and stays within 64 units", () => {
    const best = (s: string): number => {
      let m = Infinity;
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        grantName(s);
        m = Math.min(m, performance.now() - t0);
      }
      return m;
    };
    for (const [unit, n] of [
      ["x", 20_000],
      ["\u{1F600}", 10_000],
      ["ﬃ", 20_000],
    ] as const) {
      const raw = unit.repeat(n);
      expect(best(raw), unit).toBeLessThan(30 * best(unit.repeat(n / 10)) + 20);
      const out = grantName(raw);
      expect(out.length).toBeGreaterThan(0);
      expect(out.length).toBeLessThanOrEqual(64);
    }
  });
});

beforeAll(() => offerLevelsForTests(["ask", "sandbox", "codrive"]));
afterAll(() => offerLevelsForTests(undefined));
