// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { beforeAll, afterAll, afterEach, describe, expect, it } from "vitest";
import { offerLevelsForTests } from "../src/tasks/admission.js";
import { v7 as uuidv7 } from "uuid";
import {
  canonicalGrantDocument,
  canonicalGrantJson,
  GRANT_DOCUMENT_WRITE_ORDER,
  grantSigningBytes,
  REVOCATION_LOG_WRITE_ORDER,
  type GrantDocument,
} from "@baoboo/protocol";
import { generateDeviceKey } from "../src/core/keys.js";
import { approverKeyId, signRevocations } from "../src/session-bind/grants-crypto.js";
import { evaluateGrant } from "../src/session-bind/grants-eval.js";
import { approveProposal } from "../src/session-bind/grants-approve.js";
import { proposeAddAtAsk, proposeAudiences } from "../src/session-bind/grants-propose.js";
import {
  fileAnchorPlace,
  GrantStore,
  type AnchorRecord,
} from "../src/session-bind/grants-store.js";
import { ALL_SUPPORTED, makeGrantRig, person, type GrantRig } from "./grants-rig.js";

let rig: GrantRig | undefined;
afterEach(() => {
  rig?.cleanup();
  rig = undefined;
});
const R = (): GrantRig => (rig = makeGrantRig());
const BOB = person("Bob", "23456789");
const CAROL = person("Carol", "34567890");
const CONV = uuidv7();

const evalFor = (
  r: GrantRig,
  s: GrantStore,
  sender: string,
  extra: Partial<Parameters<typeof evaluateGrant>[1]> = {},
) =>
  evaluateGrant(s, {
    sender: { id: sender, type: "human" },
    conversation_id: CONV,
    conversation_type: "dm",
    project_dir: r.project,
    host_levels: ALL_SUPPORTED,
    ...extra,
  });

function approverKey(r: GrantRig): crypto.KeyObject {
  const k = JSON.parse(fs.readFileSync(path.join(r.keyDir, "approval.key"), "utf8")) as {
    pkcs8: string;
  };
  return crypto.createPrivateKey({
    key: Buffer.from(k.pkcs8, "base64url"),
    format: "der",
    type: "pkcs8",
  });
}
function forge(r: GrantRig, doc: string, key = approverKey(r)): string {
  const pub = String(crypto.createPublicKey(key).export({ format: "jwk" }).x);
  return (
    JSON.stringify({
      doc,
      sig: {
        key_id: approverKeyId(pub),
        alg: "ed25519",
        sig: crypto.sign(null, Buffer.from(grantSigningBytes(doc)), key).toString("base64url"),
      },
    }) + "\n"
  );
}
const docFile = (r: GrantRig) => path.join(r.dir, "grants.json");
const logFile = (r: GrantRig) => path.join(r.dir, "revocations.json");
const readDoc = (r: GrantRig): GrantDocument =>
  JSON.parse(
    (JSON.parse(fs.readFileSync(docFile(r), "utf8")) as { doc: string }).doc,
  ) as GrantDocument;

describe("states (design §2.4)", () => {
  it("missing: no document and no anchor serves nobody, and the first window is at Ask", async () => {
    const r = R();
    const s = r.store();
    expect(s.read().state).toBe("missing");
    expect(evalFor(r, s, BOB.actor_id)).toMatchObject({
      ok: false,
      reason: "grant_store_unavailable",
      store_state: "missing",
    });
    expect(await r.add([BOB])).toBe("allowed");
    expect(r.shown[0]!.kind).toBe("first");
    expect(s.read().state).toBe("ok");
    expect(evalFor(r, s, BOB.actor_id)).toMatchObject({
      ok: true,
      level: "ask",
      budget: "standard",
      tool_network: false,
    });
    expect(evalFor(r, s, CAROL.actor_id)).toMatchObject({ ok: false, reason: "no_grant" });
    expect(evalFor(r, s, r.inst.owner_id)).toMatchObject({ ok: false, reason: "no_grant" });
  });

  it("a declined window changes nothing", async () => {
    const r = R();
    r.answer.allow = false;
    expect(await r.add([BOB])).toBe("declined");
    expect(r.store().read().state).toBe("missing");
    expect(fs.existsSync(path.join(r.keyDir, "approval.key"))).toBe(false);
  });

  it("tampered document: one changed byte is damaged, for everyone including the owner", async () => {
    const r = R();
    await r.add([BOB]);
    const raw = fs.readFileSync(docFile(r), "utf8");
    fs.writeFileSync(docFile(r), raw.replace('"level\\":\\"ask\\"', '"level\\":\\"codrive\\"'));
    const v = r.store().read();
    expect(v.state).toBe("damaged");
    expect(evalFor(r, r.store(), BOB.actor_id)).toMatchObject({
      ok: false,
      reason: "grant_store_unavailable",
    });
  });

  it("swapped signature: another document's valid signature, or another key's, is damaged", async () => {
    const r = R();
    await r.add([BOB]);
    const one = JSON.parse(fs.readFileSync(docFile(r), "utf8")) as {
      doc: string;
      sig: { sig: string };
    };
    await r.add([CAROL]);
    const two = JSON.parse(fs.readFileSync(docFile(r), "utf8")) as {
      doc: string;
      sig: { sig: string };
    };
    fs.writeFileSync(docFile(r), JSON.stringify({ doc: two.doc, sig: { ...one.sig } }));
    expect(r.store().read()).toMatchObject({ state: "damaged", reason: "bad_signature" });
    const other = crypto.generateKeyPairSync("ed25519").privateKey;
    fs.writeFileSync(docFile(r), forge(r, two.doc, other));
    expect(r.store().read().state).toBe("damaged");
    const d = readDoc(r);
    const pub = String(crypto.createPublicKey(other).export({ format: "jwk" }).x);
    const evil = canonicalGrantDocument({
      ...d,
      approvers: [
        {
          key_id: approverKeyId(pub),
          alg: "ed25519",
          public_key: pub,
          kind: "local_file",
          added_epoch: 1,
        },
      ],
    });
    fs.writeFileSync(docFile(r), forge(r, evil, other));
    expect(r.store().read()).toMatchObject({ state: "damaged", reason: "approver_keys_changed" });
  });

  it("replayed older document: restoring epoch 1 after epoch 2 is rolled_back; removing it is rolled_back", async () => {
    const r = R();
    await r.add([BOB]);
    const old = fs.readFileSync(docFile(r));
    const oldAnchor = fs.readFileSync(path.join(r.dir, "policy.anchor"));
    await r.add([CAROL]);
    fs.writeFileSync(docFile(r), old);
    expect(r.store().read().state).toBe("rolled_back");
    fs.writeFileSync(path.join(r.dir, "policy.anchor"), oldAnchor);
    expect(r.store().read().state).toBe("rolled_back");
    expect(evalFor(r, r.store(), BOB.actor_id)).toMatchObject({ ok: false });
    fs.rmSync(docFile(r));
    expect(r.store().read().state).toBe("rolled_back");
  });

  it("a document without any anchor is damaged; anchors that disagree are damaged", async () => {
    const r = R();
    await r.add([BOB]);
    fs.rmSync(path.join(r.dir, "policy.anchor"));
    const outer = fs.readFileSync(r.outer, "utf8");
    fs.rmSync(r.outer);
    expect(r.store().read().state).toBe("damaged");
    const a = JSON.parse(outer) as Record<string, unknown>;
    fs.writeFileSync(r.outer, JSON.stringify(a));
    fs.writeFileSync(
      path.join(r.dir, "policy.anchor"),
      JSON.stringify({ ...a, doc_sha256: "a".repeat(64) }),
    );
    expect(r.store().read()).toMatchObject({ state: "damaged", reason: "anchors_disagree" });
  });

  it("unknown fields: in the document (even correctly signed), in a grant, in the stored form, in the log: never served", async () => {
    const r = R();
    await r.add([BOB]);
    const st = JSON.parse(fs.readFileSync(docFile(r), "utf8")) as { doc: string; sig: unknown };
    const d = JSON.parse(st.doc) as Record<string, unknown>;
    const withExtra = canonicalGrantJson({
      ...(d as Record<string, never>),
      zz_more: true,
    } as never);
    fs.writeFileSync(docFile(r), forge(r, withExtra));
    expect(r.store().read().state).toBe("damaged");
    const g = (d.grants as Array<Record<string, unknown>>)[0]!;
    const grantExtra = canonicalGrantJson({
      ...(d as Record<string, never>),
      grants: [{ ...g, admin: true }],
    } as never);
    fs.writeFileSync(docFile(r), forge(r, grantExtra));
    expect(r.store().read().state).toBe("damaged");
    fs.writeFileSync(docFile(r), JSON.stringify({ ...st, note: "x" }));
    expect(r.store().read().state).toBe("damaged");
    fs.writeFileSync(
      docFile(r),
      JSON.stringify({ ...st, doc: JSON.stringify(JSON.parse(st.doc), null, 1) }),
    );
    expect(r.store().read().state).toBe("damaged");
    const dup = st.doc.replace('"level":"ask"', '"level":"codrive","level":"ask"');
    fs.writeFileSync(docFile(r), forge(r, dup));
    expect(r.store().read().state).toBe("damaged");
    fs.writeFileSync(docFile(r), forge(r, st.doc));
    expect(r.store().read().state).toBe("ok");
    const gid = (d.grants as Array<{ grant_id: string }>)[0]!.grant_id;
    const entry = { seq: 1, at: new Date().toISOString(), kind: "revoke", grant_id: gid };
    const body = {
      v: 1,
      ai_id: r.inst.ai_id,
      device_id: r.inst.device_id,
      seq: 1,
      entries: [entry],
    };
    const bump = () => {
      for (const f of [path.join(r.dir, "policy.anchor"), r.outer]) {
        const a = JSON.parse(fs.readFileSync(f, "utf8")) as { rev_seq: number };
        fs.writeFileSync(f, JSON.stringify({ ...a, rev_seq: 1 }));
      }
    };
    bump();
    for (const [name, b, extra] of [
      ["entry", { ...body, entries: [{ ...entry, extra: true }] }, {}],
      ["body", { ...body, extra: true }, {}],
      ["wrapper", body, { note: "x" }],
    ] as const) {
      const sigText = Buffer.from(
        `baoboo-revocations/v1\n${canonicalGrantJson(b as never)}`,
      ).toString("utf8");
      fs.writeFileSync(
        logFile(r),
        JSON.stringify({ body: b, sig: r.device.sign(sigText), ...extra }),
      );
      expect(r.store().read().state, name).toBe("damaged");
    }
    fs.writeFileSync(
      logFile(r),
      JSON.stringify({ body, sig: signRevocations(r.device, body as never) }),
    );
    expect(r.store().read().state).toBe("ok");
  });

  it("a document for another device or another owner is damaged even when signed by the pinned key", async () => {
    const r = R();
    await r.add([BOB]);
    const d = readDoc(r);
    fs.writeFileSync(docFile(r), forge(r, canonicalGrantDocument({ ...d, device_id: uuidv7() })));
    expect(r.store().read()).toMatchObject({
      state: "damaged",
      reason: "document_for_another_installation",
    });
    fs.writeFileSync(docFile(r), forge(r, canonicalGrantDocument({ ...d, owner_id: uuidv7() })));
    expect(r.store().read()).toMatchObject({ state: "damaged", reason: "document_owner_changed" });
    const s = r.store();
    fs.writeFileSync(docFile(r), forge(r, canonicalGrantDocument(d)));
    const other = JSON.parse(
      forge(r, canonicalGrantDocument({ ...d, epoch: d.epoch + 1, device_id: uuidv7() })),
    );
    expect(s.commitDocument(other, "successor", { deviceKey: r.device })).toMatchObject({
      ok: false,
      reason: "document_for_another_installation",
    });
  });

  it("a store of another AI (anchors and document copied from another installation) is damaged", async () => {
    const r = R();
    await r.add([BOB]);
    const s = new GrantStore({
      dir: r.dir,
      identity: {
        ai_id: uuidv7(),
        device_id: r.inst.device_id,
        device_public_key: r.device.publicKeyB64,
      },
      anchors: [fileAnchorPlace(path.join(r.dir, "policy.anchor")), fileAnchorPlace(r.outer)],
      db: r.db,
    });
    expect(s.read().state).toBe("damaged");
  });
});

describe("expiry and scope", () => {
  it("an expired grant is refused at the local clock; a specific expired grant does not fall back to a broad one", async () => {
    const r = R();
    await r.add([BOB]);
    const exp = new Date(Date.now() + 60_000).toISOString();
    expect(await r.change(BOB.actor_id, { expires_at: exp })).toBe("allowed");
    expect(r.shown.at(-1)!.kind).toBe("narrow");
    const s = r.store();
    expect(evalFor(r, s, BOB.actor_id)).toMatchObject({ ok: true });
    expect(evalFor(r, s, BOB.actor_id, { now: Date.now() + 120_000 })).toMatchObject({
      ok: false,
      reason: "grant_expired",
    });
  });

  it("another project folder is scope_mismatch; the same folder by another spelling matches by file identity", async () => {
    const r = R();
    await r.add([BOB]);
    const s = r.store();
    const other = path.join(r.root, "elsewhere");
    fs.mkdirSync(other);
    expect(evalFor(r, s, BOB.actor_id, { project_dir: other })).toMatchObject({
      ok: false,
      reason: "scope_mismatch",
    });
    const link = path.join(r.root, "link-to-project");
    fs.symlinkSync(r.project, link);
    expect(evalFor(r, s, BOB.actor_id, { project_dir: link })).toMatchObject({ ok: true });
  });
});

describe("revocation log (narrowing, no window)", () => {
  it("revoke takes effect at once, survives a restart, and replaying the older log is rolled_back", async () => {
    const r = R();
    await r.add([BOB, CAROL]);
    const s = r.store();
    const g = s.read().document!.grants.find((x) => x.grantee === BOB.actor_id)!;
    expect(s.narrow(r.device, { kind: "revoke", grant_id: g.grant_id })).toMatchObject({
      ok: true,
    });
    const logV1 = fs.readFileSync(logFile(r));
    expect(evalFor(r, s, BOB.actor_id)).toMatchObject({ ok: false, reason: "no_grant" });
    expect(evalFor(r, s, CAROL.actor_id)).toMatchObject({ ok: true });
    const s2 = r.store();
    s2.open();
    expect(evalFor(r, s2, BOB.actor_id)).toMatchObject({ ok: false, reason: "no_grant" });
    fs.rmSync(logFile(r));
    expect(s2.read().state).toBe("rolled_back");
    fs.writeFileSync(logFile(r), logV1);
    const c = s2.read().document!.grants.find((x) => x.grantee === CAROL.actor_id)!;
    expect(
      s2.narrow(r.device, { kind: "lower", grant_id: c.grant_id, budget: "light" }),
    ).toMatchObject({ ok: true });
    fs.writeFileSync(logFile(r), logV1);
    expect(s2.read().state).toBe("rolled_back");
    expect(evalFor(r, s2, CAROL.actor_id)).toMatchObject({ ok: false });
  });

  it("a log that raises anything, is signed by another key, or is for another AI denies the whole store", async () => {
    const r = R();
    await r.add([BOB]);
    const s = r.store();
    const doc = s.read().document!;
    const g = doc.grants[0]!;
    const body = {
      v: 1 as const,
      ai_id: r.inst.ai_id,
      device_id: r.inst.device_id,
      seq: 1,
      entries: [
        {
          seq: 1,
          at: new Date().toISOString(),
          kind: "lower" as const,
          grant_id: g.grant_id,
          level: "codrive" as const,
        },
      ],
    };
    expect(
      s.narrow(r.device, { kind: "lower", grant_id: g.grant_id, level: "codrive" }),
    ).toMatchObject({
      ok: false,
      reason: "revocation_widening",
    });
    for (const t of ["widen", "otherKey", "otherAi"] as const) {
      const b = t === "otherAi" ? { ...body, ai_id: uuidv7() } : body;
      const key = t === "otherKey" ? generateDeviceKey().key : r.device;
      fs.writeFileSync(logFile(r), JSON.stringify({ body: b, sig: signRevocations(key, b) }));
      const anchorBump = (f: string) => {
        const a = JSON.parse(fs.readFileSync(f, "utf8")) as { rev_seq: number };
        fs.writeFileSync(f, JSON.stringify({ ...a, rev_seq: 1 }));
      };
      anchorBump(path.join(r.dir, "policy.anchor"));
      anchorBump(r.outer);
      expect(s.read().state).toBe("damaged");
      expect(evalFor(r, s, BOB.actor_id)).toMatchObject({ ok: false });
    }
  });

  it("stop empties everything at once; sharing again is a new generation at Ask with new grant ids", async () => {
    const r = R();
    await r.add([BOB]);
    const s = r.store();
    const oldId = s.read().document!.grants[0]!.grant_id;
    expect(s.narrow(r.device, { kind: "stop" })).toMatchObject({ ok: true });
    expect(evalFor(r, s, BOB.actor_id)).toMatchObject({ ok: false, reason: "sharing_stopped" });
    expect(await r.add([BOB])).toBe("allowed");
    const d = s.read().document!;
    expect(d.share_epoch).toBe(d.epoch);
    expect(d.grants.map((g) => g.grant_id)).not.toContain(oldId);
    expect(evalFor(r, s, BOB.actor_id)).toMatchObject({ ok: true, level: "ask" });
  });

  it("fold rules: a signed next document cannot bring a revoked grant back or re-widen a lowered one", async () => {
    const r = R();
    await r.add([BOB, CAROL]);
    await r.change(BOB.actor_id, { level: "sandbox" });
    const s = r.store();
    const v0 = s.read();
    const bob = v0.document!.grants.find((g) => g.grantee === BOB.actor_id)!;
    const carol = v0.document!.grants.find((g) => g.grantee === CAROL.actor_id)!;
    s.narrow(r.device, { kind: "lower", grant_id: bob.grant_id, level: "ask" });
    s.narrow(r.device, { kind: "revoke", grant_id: carol.grant_id });
    const v = s.read();
    const prev = v.document!;
    const next = canonicalGrantDocument({
      ...prev,
      epoch: prev.epoch + 1,
      folded_rev_seq: v.log_seq,
    });
    expect(
      s.commitDocument(JSON.parse(forge(r, next)), "successor", { deviceKey: r.device }),
    ).toMatchObject({
      ok: false,
      reason: "fold_revoked_grant_back",
    });
    const onlyBob = canonicalGrantDocument({
      ...prev,
      epoch: prev.epoch + 1,
      folded_rev_seq: v.log_seq,
      grants: prev.grants.filter((g) => g.grantee === BOB.actor_id),
    });
    expect(
      s.commitDocument(JSON.parse(forge(r, onlyBob)), "successor", { deviceKey: r.device }),
    ).toMatchObject({
      ok: false,
      reason: "fold_lowered_grant_widened",
    });
    expect(await r.add([person("Dan", "45678901")])).toBe("allowed");
    expect(evalFor(r, s, BOB.actor_id)).toMatchObject({ ok: true, level: "ask" });
    expect(evalFor(r, s, CAROL.actor_id)).toMatchObject({ ok: false, reason: "no_grant" });
  });
});

describe("crash at every step of both write orders (A4.4)", () => {
  it("document write: after each step, recovery gives the old or the new state, never anything else", async () => {
    for (const step of GRANT_DOCUMENT_WRITE_ORDER) {
      const r = R();
      await r.add([BOB]);
      const crashing = r.store((op, s) => {
        if (op === "doc" && s === step) throw new Error("crash");
      });
      await expect(r.add([CAROL], { store: crashing })).rejects.toThrow("crash");
      const s = r.store();
      const v = s.open();
      expect(v.state, step).toBe("ok");
      const carol = evalFor(r, s, CAROL.actor_id);
      const after = step !== "write_and_fsync_grants_next_json";
      expect(carol.ok, step).toBe(after);
      expect(evalFor(r, s, BOB.actor_id).ok, step).toBe(true);
      expect(fs.existsSync(path.join(r.dir, "grants.next.json")), step).toBe(false);
      rig!.cleanup();
      rig = undefined;
    }
  });

  it("log write: after each step, the narrowing either holds or never happened, and the sequence never goes back", async () => {
    for (const step of REVOCATION_LOG_WRITE_ORDER) {
      const r = R();
      await r.add([BOB]);
      const gid = r.store().read().document!.grants[0]!.grant_id;
      const crashing = r.store((op, s) => {
        if (op === "log" && s === step) throw new Error("crash");
      });
      expect(() => crashing.narrow(r.device, { kind: "revoke", grant_id: gid })).toThrow("crash");
      const s = r.store();
      const v = s.open();
      expect(v.state, step).toBe("ok");
      expect(evalFor(r, s, BOB.actor_id), step).toMatchObject({ ok: false, reason: "no_grant" });
      expect(v.log_seq, step).toBe(1);
      rig!.cleanup();
      rig = undefined;
    }
  });

  it("truncated or corrupt in-progress files are discarded; a corrupt committed file is damaged, not an empty list", async () => {
    const r = R();
    await r.add([BOB]);
    const full = fs.readFileSync(docFile(r), "utf8");
    fs.writeFileSync(path.join(r.dir, "grants.next.json"), full.slice(0, full.length / 2));
    fs.writeFileSync(path.join(r.dir, "revocations.next.json"), '{"body":');
    const s = r.store();
    expect(s.open().state).toBe("ok");
    expect(fs.existsSync(path.join(r.dir, "grants.next.json"))).toBe(false);
    expect(fs.existsSync(path.join(r.dir, "revocations.next.json"))).toBe(false);
    for (const cut of [0, 1, 10, full.length - 3]) {
      fs.writeFileSync(docFile(r), full.slice(0, cut));
      expect(s.read().state, String(cut)).toBe("damaged");
    }
    fs.writeFileSync(docFile(r), full);
    fs.writeFileSync(path.join(r.dir, "policy.anchor"), "{trunc");
    expect(s.read()).toMatchObject({ state: "rolled_back", reason: "anchor_unreadable" });
    fs.writeFileSync(r.outer, "");
    expect(s.read().state).toBe("rolled_back");
  });

  it("a next document that verifies but is not what the anchors record is discarded (an approval that never took effect)", async () => {
    const r = R();
    await r.add([BOB]);
    const v = r.store().read();
    const d = v.document!;
    const next = canonicalGrantDocument({
      ...d,
      epoch: d.epoch + 1,
      grants: d.grants.map((g) => ({ ...g })),
    });
    fs.writeFileSync(path.join(r.dir, "grants.next.json"), forge(r, next));
    const s = r.store();
    expect(s.open().document!.epoch).toBe(d.epoch);
    expect(fs.existsSync(path.join(r.dir, "grants.next.json"))).toBe(false);
  });

  it("a lagging anchor is repaired at start; recovery never lowers an anchor", async () => {
    const r = R();
    await r.add([BOB]);
    const a1 = fs.readFileSync(r.outer);
    await r.add([CAROL]);
    fs.writeFileSync(r.outer, a1);
    const s = r.store();
    expect(s.open().state).toBe("ok");
    expect((JSON.parse(fs.readFileSync(r.outer, "utf8")) as { epoch: number }).epoch).toBe(2);
    expect(fileAnchorPlace(r.outer).write(JSON.parse(a1.toString()) as AnchorRecord)).toBe(false);
  });
});

describe("damaged and rolled-back stores need a fresh window, and the anchors never go back", () => {
  it("after a rollback the next approval is a fresh start above the old mark", async () => {
    const r = R();
    await r.add([BOB]);
    const old = fs.readFileSync(docFile(r));
    await r.add([CAROL]);
    fs.writeFileSync(docFile(r), old);
    const s = r.store();
    expect(s.read().state).toBe("rolled_back");
    expect(await r.add([BOB])).toBe("allowed");
    expect(r.shown.at(-1)!.kind).toBe("start_over");
    const v = s.read();
    expect(v.state).toBe("ok");
    expect(v.document!.epoch).toBe(3);
    expect(evalFor(r, s, CAROL.actor_id)).toMatchObject({ ok: false, reason: "no_grant" });
  });

  it("a successor cannot be committed over a damaged store, and a fresh one cannot replace an ok store", async () => {
    const r = R();
    await r.add([BOB]);
    const s = r.store();
    const p = proposeAddAtAsk(s.read(), r.inst, [CAROL])!;
    fs.writeFileSync(docFile(r), "x");
    const d = JSON.parse(p.next_doc) as GrantDocument;
    expect(
      s.commitDocument(JSON.parse(forge(r, canonicalGrantDocument(d))), "successor", {
        deviceKey: r.device,
      }),
    ).toMatchObject({
      ok: false,
      reason: "store_damaged",
    });
    r.cleanup();
    const r2 = R();
    await r2.add([BOB]);
    const s2 = r2.store();
    const doc2 = s2.read().document!;
    const fresh = canonicalGrantDocument({
      ...doc2,
      epoch: doc2.epoch + 1,
      share_epoch: doc2.epoch + 1,
    });
    expect(
      s2.commitDocument(JSON.parse(forge(r2, fresh)), "fresh", { deviceKey: r2.device }),
    ).toMatchObject({
      ok: false,
      reason: "store_ok_use_successor",
    });
  });
});

describe("audit", () => {
  it("every document and every narrowing is in the append-only audit", async () => {
    const r = R();
    await r.add([BOB]);
    const s = r.store();
    s.narrow(r.device, { kind: "stop" });
    const h = s.history();
    expect(h.map((x) => x.what)).toEqual(["document", "revocation"]);
    expect(() => r.db.prepare("DELETE FROM grant_audit").run()).toThrow(/append-only/);
    expect(() => r.db.prepare("UPDATE grant_audit SET what = 'x'").run()).toThrow(/append-only/);
  });
});

describe("the fold rules hold for audience rows", () => {
  const GROUP = uuidv7();
  async function opened(r: GrantRig): Promise<{ s: GrantStore; rowId: string }> {
    const s = r.store();
    const out = await approveProposal({
      store: s,
      proposal: proposeAudiences(s.read(), r.inst, {
        groups: [{ conversation_id: GROUP, name: "Project chat" }],
      })!,
      channel: r.channel,
      deviceKey: r.device,
      keyDir: r.keyDir,
      hints: r.hints,
    });
    expect(out.result).toBe("allowed");
    return { s, rowId: s.read().effective!.audiences[0]!.audience_id };
  }
  const successor = (r: GrantRig, s: GrantStore) => {
    const v = s.read();
    const prev = v.document!;
    const next = canonicalGrantDocument({
      ...prev,
      epoch: prev.epoch + 1,
      folded_rev_seq: v.log_seq,
    });
    return s.commitDocument(JSON.parse(forge(r, next)), "successor", { deviceKey: r.device });
  };

  it("a row the owner stopped does not come back in a signed next document", async () => {
    const r = R();
    const { s, rowId } = await opened(r);
    expect(s.narrow(r.device, { kind: "audience_off", audience_id: rowId }).ok).toBe(true);
    expect(successor(r, s)).toMatchObject({ ok: false, reason: "fold_stopped_audience_back" });
  });

  it("a row signed for a Codex session never admits anyone there in this release", async () => {
    const r = R();
    const { s } = await opened(r);
    const commit = (o: Partial<GrantDocument>) => {
      const v = s.read();
      const prev = v.document!;
      const next = canonicalGrantDocument({
        ...prev,
        epoch: prev.epoch + 1,
        folded_rev_seq: v.log_seq,
        ...o,
      } as GrantDocument);
      return s.commitDocument(JSON.parse(forge(r, next)), "successor", { deviceKey: r.device });
    };
    const first = s.read().document!;
    expect(
      commit({
        share_epoch: first.epoch + 1,
        source: { ...first.source!, host: "codex" },
        audiences: undefined,
      }),
    ).toMatchObject({ ok: true });
    const shared = s.read().document!;
    expect(
      commit({
        audiences: (first.audiences ?? []).map((row) => ({
          ...row,
          audience_id: uuidv7(),
          issued_epoch: shared.epoch + 1,
          host: "codex",
        })),
      }),
    ).toMatchObject({ ok: true });
    const row = s.read().effective!.audiences[0]!;
    expect(row.host).toBe("codex");
    const member = uuidv7();
    const out = evaluateGrant(s, {
      sender: { id: member, type: "human" },
      conversation_id: GROUP,
      conversation_type: "group",
      project_dir: r.project,
      host_levels: ALL_SUPPORTED,
      audience: {
        sender_relation: "group_member",
        group_ask: { conversation_id: GROUP, sender_id: member, member_now: true },
        mentions_this_ai: true,
        default_responder: false,
        host: "codex",
        native_session_id: row.native_session_id,
      },
    });
    expect(out.ok).toBe(false);
  });

  it("a person the owner excluded from a row is not let back in by a signed next document", async () => {
    const r = R();
    const { s } = await opened(r);
    expect(
      s.narrow(r.device, {
        kind: "audience_exclude",
        actor_id: BOB.actor_id,
        baoboo_id: "23456789",
      }).ok,
    ).toBe(true);
    expect(successor(r, s)).toMatchObject({ ok: false, reason: "fold_excluded_person_back" });
  });
});

beforeAll(() => offerLevelsForTests(["ask", "sandbox", "codrive"]));
afterAll(() => offerLevelsForTests(undefined));
