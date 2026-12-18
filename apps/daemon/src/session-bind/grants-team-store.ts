// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  applyTeamRevocations,
  checkTeamSuccessor,
  emptyTeamRevocations,
  grantStoreState,
  IdSchema,
  parseSignedTeamDocument,
  planGrantStoreRecovery,
  SignedTeamRevocationsSchema,
  TeamRevocationEntrySchema,
  wideningTeamFields,
  type ApproverKey,
  type GrantStoreState,
  type SignedGrantDocument,
  type TeamDocument,
  type TeamGrant,
  type TeamRevocationBody,
  type TeamRevocationEntry,
  TEAM_FILES,
} from "@baoboo/protocol";
import type { DeviceKey } from "../core/keys.js";
import { hostContext } from "../core/host-paths.js";
import { anchorRoot } from "./roster-anchor.js";
import {
  fileRecordPlace,
  fsyncDir,
  readTextOrUnreadable,
  writeDurable,
  writeNext,
  type RecordPlace,
} from "./grants-files.js";
import {
  sha256Hex,
  signTeamRevocations,
  verifyTeamRevocations,
  verifyTeamSignature,
} from "./grants-crypto.js";

const PinsSchema = z
  .array(
    z.strictObject({
      key_id: z.string().regex(/^[0-9a-f]{32}$/),
      public_key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    }),
  )
  .min(1)
  .max(8);
type Pins = z.infer<typeof PinsSchema>;

export const TeamAnchorRecordSchema = z.strictObject({
  v: z.literal(1),
  ai_id: IdSchema,
  device_id: IdSchema,
  owner_id: IdSchema,
  computer_id: IdSchema,
  epoch: z.int().min(1),
  doc_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  rev_seq: z.int().min(0),
  friend_mark: z.int().min(0),
  approvers: PinsSchema,
});
export type TeamAnchorRecord = z.infer<typeof TeamAnchorRecordSchema>;
export type TeamAnchorPlace = RecordPlace<TeamAnchorRecord>;

export function teamAnchorPlace(file: string, name = "file"): TeamAnchorPlace {
  return fileRecordPlace(file, TeamAnchorRecordSchema, name, ["friend_mark"]);
}

export function defaultTeamAnchors(
  dir: string,
  aiId: string,
  devicePublicKey: string,
  o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; home?: string | undefined } = {},
): TeamAnchorPlace[] {
  const out = [teamAnchorPlace(path.join(dir, TEAM_FILES.anchor), "folder")];
  const root = anchorRoot({ ...o, env: o.env ?? hostContext().env });
  if (!root) return out;
  const fp = sha256Hex(Buffer.from(devicePublicKey, "base64url")).slice(0, 16);
  const name = `${aiId.toLowerCase().replace(/[^a-z0-9-]/g, "_")}.${fp}`;
  out.push(teamAnchorPlace(path.join(root, "team-anchor", name), "state-folder"));
  return out;
}

export function localComputerId(
  o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; home?: string | undefined } = {},
): string | undefined {
  const root = anchorRoot({ ...o, env: o.env ?? hostContext().env });
  if (!root) return undefined;
  const file = path.join(root, "computer.id");
  const read = (): string | undefined => {
    try {
      const v = fs.readFileSync(file, "utf8").trim();
      return IdSchema.safeParse(v).success ? v : undefined;
    } catch {
      return undefined;
    }
  };
  const have = read();
  if (have) return have;
  if (fs.existsSync(file)) return undefined;
  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, uuidv7() + "\n", { mode: 0o600, flag: "wx" });
  } catch {
  }
  return read();
}

function uuidv7(): string {
  const b = crypto.randomBytes(16);
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i++) b[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export type SignedTeamRevocations = z.infer<typeof SignedTeamRevocationsSchema>;

export interface TeamStoreView {
  state: GrantStoreState;
  reason?: string;
  document?: TeamDocument;
  signed?: SignedGrantDocument;
  sha256?: string;
  log?: SignedTeamRevocations;
  log_seq: number;
  effective?: { rows: TeamGrant[]; stopped: boolean };
  top?: TeamAnchorRecord;
  friend_mark?: number;
  floor?: { epoch: number; rev_seq: number };
}

export type TeamFaultOp = "team_doc" | "team_log" | "team_fresh_log" | "team_mark";

export interface TeamStoreHost {
  dir: string;
  identity: { ai_id: string; device_id: string; device_public_key: string };
  places: TeamAnchorPlace[];
  computerId: () => string | undefined;
  now: () => number;
  deviceKey: DeviceKey | undefined;
  step(op: TeamFaultOp, s: string): void;
  audit(
    what: TeamAuditWhat,
    epoch: number,
    revSeq: number,
    detail: unknown,
    meta: Record<string, unknown>,
  ): void;
  auditMark(whats: readonly string[]): { epoch: number; rev_seq: number; any: boolean };
  history(): Array<{ what: string; detail: unknown }>;
}

export const TEAM_AUDIT_WHATS = ["team_document", "team_log", "team_recovery"] as const;
export type TeamAuditWhat = (typeof TEAM_AUDIT_WHATS)[number];

const pinOf = (keys: readonly ApproverKey[]): Pins =>
  keys
    .map((k) => ({ key_id: k.key_id, public_key: k.public_key }))
    .sort((a, b) => (a.key_id < b.key_id ? -1 : a.key_id > b.key_id ? 1 : 0));
export const samePins = (a: Pins, b: Pins): boolean =>
  a.length === b.length &&
  a.every((x, i) => x.key_id === b[i]!.key_id && x.public_key === b[i]!.public_key);

type TeamNarrowEntry =
  | { kind: "revoke"; grant_id: string }
  | { kind: "stop" }
  | {
      kind: "lower";
      grant_id: string;
      max_hops?: number;
      handovers_per_day?: number;
      extra_reads?: string[];
      expires_at?: string;
    };

export class TeamFiles {
  constructor(private readonly h: TeamStoreHost) {}

  computerId(): string | undefined {
    return this.h.computerId();
  }

  private file(name: keyof typeof TEAM_FILES): string {
    return path.join(this.h.dir, TEAM_FILES[name]);
  }

  everCommitted(): boolean {
    return this.h.auditMark(["team_document"]).any;
  }

  private auditMark(): { epoch: number; rev_seq: number } {
    const m = this.h.auditMark(TEAM_AUDIT_WHATS);
    return { epoch: m.epoch, rev_seq: m.rev_seq };
  }

  private anchors(): {
    records: TeamAnchorRecord[];
    top?: TeamAnchorRecord;
    disagree: boolean;
    unreadable: boolean;
  } {
    const read = this.h.places.map((p) => ({ p, r: p.read() }));
    const records = read.map((x) => x.r).filter((r): r is TeamAnchorRecord => !!r);
    const unreadable = read.some((x) => !x.r && x.p.present?.() === true);
    if (records.length === 0) return { records, disagree: false, unreadable };
    const topEpoch = Math.max(...records.map((r) => r.epoch));
    const tops = records.filter((r) => r.epoch === topEpoch);
    const t0 = tops[0]!;
    const disagree = tops.some(
      (r) =>
        r.doc_sha256 !== t0.doc_sha256 ||
        r.owner_id !== t0.owner_id ||
        r.ai_id !== t0.ai_id ||
        r.device_id !== t0.device_id ||
        r.computer_id !== t0.computer_id ||
        !samePins(r.approvers, t0.approvers),
    );
    const topRev = Math.max(...records.map((r) => r.rev_seq));
    const lowMark = Math.min(...records.map((r) => r.friend_mark));
    return { records, top: { ...t0, rev_seq: topRev, friend_mark: lowMark }, disagree, unreadable };
  }

  private verifyDoc(
    text: string,
    top: TeamAnchorRecord | undefined,
  ):
    | { ok: true; signed: SignedGrantDocument; document: TeamDocument; sha256: string }
    | { ok: false; reason: string } {
    const p = parseSignedTeamDocument(text);
    if (!p.ok) return { ok: false, reason: `team_document_${p.reason}` };
    const d = p.document;
    if (d.ai_id !== this.h.identity.ai_id || d.device_id !== this.h.identity.device_id)
      return { ok: false, reason: "not_own_document" };
    const here = this.h.computerId();
    if (!here) return { ok: false, reason: "no_computer_id" };
    if (d.computer_id !== here) return { ok: false, reason: "document_for_another_computer" };
    if (!top) return { ok: false, reason: "no_anchor" };
    if (d.owner_id !== top.owner_id || d.computer_id !== top.computer_id)
      return { ok: false, reason: "document_identity_changed" };
    if (!samePins(pinOf(d.approvers), top.approvers))
      return { ok: false, reason: "approver_keys_changed" };
    const key = d.approvers.find((k) => k.key_id === p.signature.key_id);
    if (!key || key.alg !== p.signature.alg) return { ok: false, reason: "unknown_signer" };
    if (!verifyTeamSignature(key, p.canonical, p.signature.sig))
      return { ok: false, reason: "bad_signature" };
    return {
      ok: true,
      signed: { doc: p.canonical, sig: p.signature },
      document: d,
      sha256: sha256Hex(p.canonical),
    };
  }

  private verifyLog(text: string): { ok: true; log: SignedTeamRevocations } | { ok: false } {
    try {
      const p = SignedTeamRevocationsSchema.safeParse(JSON.parse(text));
      if (!p.success) return { ok: false };
      const b = p.data.body;
      if (b.ai_id !== this.h.identity.ai_id || b.device_id !== this.h.identity.device_id)
        return { ok: false };
      if (!verifyTeamRevocations(this.h.identity.device_public_key, b, p.data.sig))
        return { ok: false };
      return { ok: true, log: p.data };
    } catch {
      return { ok: false };
    }
  }

  read(): TeamStoreView {
    try {
      const v = this.readInner();
      if (v.state === "ok") return v;
      const w = this.auditMark();
      const recs = this.anchors().records;
      return {
        ...v,
        floor: {
          epoch: Math.max(w.epoch, ...recs.map((x) => x.epoch)),
          rev_seq: Math.max(w.rev_seq, ...recs.map((x) => x.rev_seq)),
        },
      };
    } catch {
      return { state: "damaged", reason: "unreadable", log_seq: 0 };
    }
  }

  private readInner(): TeamStoreView {
    const a = this.anchors();
    const docText = readTextOrUnreadable(this.file("doc"));
    const logText = readTextOrUnreadable(this.file("log"));
    const damaged = (reason: string): TeamStoreView => ({
      state: "damaged",
      reason,
      log_seq: 0,
      ...(a.top && !a.disagree ? { top: a.top, friend_mark: a.top.friend_mark } : {}),
    });
    if (a.disagree) return damaged("anchors_disagree");
    if (a.unreadable) return { ...damaged("anchor_unreadable"), state: "rolled_back" };
    if (
      a.top &&
      (a.top.ai_id !== this.h.identity.ai_id || a.top.device_id !== this.h.identity.device_id)
    )
      return damaged("anchor_for_another_installation");
    let doc: { signed: SignedGrantDocument; document: TeamDocument; sha256: string } | undefined;
    if (docText !== undefined) {
      if (!a.top) return damaged("no_anchor");
      const v = this.verifyDoc(docText, a.top);
      if (!v.ok) return damaged(v.reason);
      doc = v;
    }
    let log: SignedTeamRevocations | undefined;
    if (logText !== undefined) {
      const v = this.verifyLog(logText);
      if (!v.ok) return damaged("revocation_invalid");
      log = v.log;
    }
    const log_seq = log?.body.seq ?? 0;
    const state = grantStoreState({
      doc: doc ? { epoch: doc.document.epoch, sha256: doc.sha256 } : undefined,
      log_seq,
      anchors: a.records.map((r) => ({
        epoch: r.epoch,
        doc_sha256: r.doc_sha256,
        rev_seq: r.rev_seq,
      })),
    });
    const base: TeamStoreView = {
      state,
      log_seq,
      ...(a.top ? { top: a.top, friend_mark: a.top.friend_mark } : {}),
      ...(doc ? { document: doc.document, signed: doc.signed, sha256: doc.sha256 } : {}),
      ...(log ? { log } : {}),
    };
    if (state === "missing" && this.everCommitted())
      return { ...base, state: "rolled_back", reason: "team_store_removed" };
    if (state === "ok" && doc) {
      const w = this.auditMark();
      if (w.epoch > doc.document.epoch)
        return { ...base, state: "rolled_back", reason: "document_behind_audit" };
      if (w.rev_seq > log_seq) return { ...base, state: "rolled_back", reason: "log_behind_audit" };
    }
    if (state !== "ok") return { ...base, reason: state };
    const body = log?.body ?? emptyTeamRevocations(doc!.document);
    if (!log && doc!.document.folded_rev_seq > 0)
      return { ...base, state: "rolled_back", reason: "log_missing" };
    const eff = applyTeamRevocations(doc!.document, body);
    if (!eff.ok) return { ...base, state: "damaged", reason: eff.reason };
    return { ...base, effective: { rows: eff.rows, stopped: eff.stopped } };
  }

  private raiseAll(r: TeamAnchorRecord): boolean {
    let ok = true;
    for (const p of this.h.places) ok = p.write(r) && ok;
    return ok;
  }

  recover(): TeamStoreView {
    const a = this.anchors();
    const top = a.disagree ? undefined : a.top;
    const docText = readTextOrUnreadable(this.file("doc"));
    const nextText = readTextOrUnreadable(this.file("nextDoc"));
    const logText = readTextOrUnreadable(this.file("log"));
    const nextLogText = readTextOrUnreadable(this.file("nextLog"));
    if ([docText, nextText, logText, nextLogText].every((t) => t === undefined) && !top)
      return this.read();
    const cur = docText !== undefined ? this.verifyDoc(docText, top) : undefined;
    const nxt = nextText !== undefined ? this.verifyDoc(nextText, top) : undefined;
    const curLog = logText !== undefined ? this.verifyLog(logText) : undefined;
    const nxtLog = nextLogText !== undefined ? this.verifyLog(nextLogText) : undefined;
    const anchors = a.records.map((r) => ({
      epoch: r.epoch,
      doc_sha256: r.doc_sha256,
      rev_seq: r.rev_seq,
    }));
    const nextDocInfo =
      nextText === undefined
        ? {}
        : {
            next_doc: nxt?.ok
              ? { epoch: nxt.document.epoch, sha256: nxt.sha256, verified: true }
              : { epoch: 0, sha256: "0".repeat(64), verified: false },
          };
    const docInfo = cur?.ok ? { epoch: cur.document.epoch, sha256: cur.sha256 } : undefined;
    const logSeq = curLog?.ok ? curLog.log.body.seq : 0;
    const docPlan = planGrantStoreRecovery({
      doc: docInfo,
      ...nextDocInfo,
      log_seq: logSeq,
      anchors,
    });
    const docAfter =
      docPlan.finalize_doc && nxt?.ok ? nxt.document : cur?.ok ? cur.document : undefined;
    const folded = docAfter?.folded_rev_seq ?? 0;
    const curEntries = curLog?.ok ? curLog.log.body.entries.filter((e) => e.seq > folded) : [];
    const extendsCurrent = (n: SignedTeamRevocations): boolean => {
      if (logText !== undefined && !curLog?.ok) return false;
      const ne = n.body.entries.filter((e) => e.seq > folded);
      if (ne.length <= curEntries.length) return false;
      if (!curEntries.every((e, i) => JSON.stringify(e) === JSON.stringify(ne[i]))) return false;
      const base = curEntries.length ? curEntries.at(-1)!.seq : Math.max(folded, logSeq);
      return ne[curEntries.length]!.seq === base + 1;
    };
    const plan = planGrantStoreRecovery({
      doc: docInfo,
      ...nextDocInfo,
      log_seq: logSeq,
      ...(nextLogText !== undefined
        ? {
            next_log: nxtLog?.ok
              ? {
                  seq: nxtLog.log.body.seq,
                  verified: true,
                  extends_current: extendsCurrent(nxtLog.log),
                }
              : { seq: 0, verified: false, extends_current: false },
          }
        : {}),
      anchors,
    });
    const did: string[] = [];
    if (plan.finalize_doc) {
      fs.renameSync(this.file("nextDoc"), this.file("doc"));
      fsyncDir(this.h.dir);
      did.push("finalized_team_document");
    } else if (plan.discard_next_doc) {
      fs.rmSync(this.file("nextDoc"), { force: true });
      did.push("discarded_team_document");
    }
    if (plan.finalize_log && nxtLog?.ok && top) {
      if (this.raiseAll({ ...top, rev_seq: Math.max(top.rev_seq, nxtLog.log.body.seq) })) {
        fs.renameSync(this.file("nextLog"), this.file("log"));
        fsyncDir(this.h.dir);
        did.push("finalized_team_log");
      }
    } else if (plan.discard_next_log || (plan.finalize_log && !top)) {
      fs.rmSync(this.file("nextLog"), { force: true });
      did.push("discarded_team_log");
    }
    {
      const w = this.read();
      if (
        w.state === "rolled_back" &&
        w.reason === "log_missing" &&
        w.document &&
        w.top &&
        this.h.deviceKey &&
        !fs.existsSync(this.file("log")) &&
        this.emptyLogIsSafe(w.document.folded_rev_seq) &&
        w.top.epoch === w.document.epoch &&
        w.top.doc_sha256 === w.sha256 &&
        w.top.rev_seq === w.document.folded_rev_seq
      ) {
        this.writeEmptyLog(this.h.deviceKey, w.document.folded_rev_seq);
        did.push("wrote_empty_team_log");
      }
    }
    const v = this.read();
    if (v.state === "ok" && v.top && v.sha256 && v.document)
      this.raiseAll({
        ...v.top,
        epoch: v.document.epoch,
        doc_sha256: v.sha256,
        rev_seq: Math.max(v.top.rev_seq, v.log_seq),
      });
    if (did.length)
      this.h.audit("team_recovery", v.document?.epoch ?? 0, v.log_seq, { did, state: v.state }, {});
    return this.read();
  }

  private emptyLogIsSafe(folded: number): boolean {
    const a = this.anchors();
    return (
      !a.unreadable &&
      a.records.length === this.h.places.length &&
      a.records.every((r) => r.rev_seq <= folded) &&
      this.auditMark().rev_seq <= folded
    );
  }

  private writeEmptyLog(key: DeviceKey, seq: number): void {
    const body: TeamRevocationBody = {
      v: 1,
      ai_id: this.h.identity.ai_id,
      device_id: this.h.identity.device_id,
      seq,
      entries: [],
    };
    writeDurable(
      this.file("log"),
      JSON.stringify({ body, sig: signTeamRevocations(key, body) }) + "\n",
    );
  }

  narrow(
    key: DeviceKey,
    entry: TeamNarrowEntry,
    meta: Record<string, unknown>,
  ): { ok: true; seq: number } | { ok: false; reason: string } {
    if (key.publicKeyB64 !== this.h.identity.device_public_key)
      return { ok: false, reason: "not_this_device" };
    const cur = this.read();
    if (cur.state !== "ok" || !cur.document || !cur.top)
      return { ok: false, reason: `team_store_${cur.state}` };
    const doc = cur.document;
    const base = Math.max(cur.log_seq, doc.folded_rev_seq);
    const kept = (cur.log?.body.entries ?? []).filter((e) => e.seq > doc.folded_rev_seq);
    const e = TeamRevocationEntrySchema.safeParse({
      ...entry,
      seq: base + 1,
      at: new Date(this.h.now()).toISOString(),
    });
    if (!e.success) return { ok: false, reason: "revocation_invalid" };
    const body: TeamRevocationBody = {
      v: 1,
      ai_id: this.h.identity.ai_id,
      device_id: this.h.identity.device_id,
      seq: base + 1,
      entries: [...kept, e.data as TeamRevocationEntry],
    };
    const applied = applyTeamRevocations(doc, body);
    if (!applied.ok) return { ok: false, reason: applied.reason };
    const signed: SignedTeamRevocations = { body, sig: signTeamRevocations(key, body) };
    writeNext(this.file("nextLog"), JSON.stringify(signed) + "\n");
    this.h.step("team_log", "write_and_fsync_revocations_next_json");
    if (!this.raiseAll({ ...cur.top, rev_seq: Math.max(cur.top.rev_seq, body.seq) }))
      return { ok: false, reason: "anchor_write_failed" };
    this.h.step("team_log", "raise_every_anchor_rev_seq");
    fs.renameSync(this.file("nextLog"), this.file("log"));
    this.h.step("team_log", "rename_revocations_next_json_to_revocations_json");
    fsyncDir(this.h.dir);
    this.h.step("team_log", "fsync_directory");
    this.h.audit("team_log", doc.epoch, body.seq, { entry: e.data }, meta);
    return { ok: true, seq: body.seq };
  }

  raiseFriendMark(mark: number): boolean {
    const cur = this.read();
    if (cur.state !== "ok" || !cur.top) return false;
    const ok = this.raiseAll({ ...cur.top, friend_mark: Math.max(cur.top.friend_mark, mark) });
    this.h.step("team_mark", "raise_every_team_anchor_friend_mark");
    return ok;
  }

  commit(
    signed: SignedGrantDocument,
    mode: "successor" | "fresh",
    friend: {
      state: GrantStoreState;
      owner_id?: string | undefined;
      approvers?: readonly ApproverKey[] | undefined;
      log_seq: number;
      folded_rev_seq: number;
      used_grant_ids: Set<string>;
    },
    o: { deviceKey: DeviceKey; meta?: Record<string, unknown> },
  ): { ok: true; epoch: number } | { ok: false; reason: string } {
    const meta = o.meta ?? {};
    if (o.deviceKey.publicKeyB64 !== this.h.identity.device_public_key)
      return { ok: false, reason: "not_this_device" };
    if (friend.state !== "ok" || !friend.owner_id || !friend.approvers)
      return { ok: false, reason: `friend_store_${friend.state}` };
    const cur = this.read();
    const p = parseSignedTeamDocument(signed);
    if (!p.ok) return { ok: false, reason: `team_document_${p.reason}` };
    const next = p.document;
    if (next.ai_id !== this.h.identity.ai_id || next.device_id !== this.h.identity.device_id)
      return { ok: false, reason: "not_own_document" };
    const here = this.h.computerId();
    if (!here) return { ok: false, reason: "no_computer_id" };
    if (next.computer_id !== here) return { ok: false, reason: "document_for_another_computer" };
    if (next.owner_id !== friend.owner_id) return { ok: false, reason: "owner_changed" };
    const a = this.anchors();
    if (a.disagree && mode === "successor") return { ok: false, reason: "anchors_disagree" };
    const used = new Set([...this.usedTeamGrantIds(), ...friend.used_grant_ids]);
    let revSeq: number;
    if (mode === "successor") {
      if (cur.state !== "ok" || !cur.document || !cur.effective || !cur.top)
        return { ok: false, reason: `team_store_${cur.state}` };
      const prev = cur.document;
      const v = checkTeamSuccessor(prev, next);
      if (v.length) return { ok: false, reason: `successor_${v[0]}` };
      if (!samePins(pinOf(prev.approvers), pinOf(next.approvers)))
        return { ok: false, reason: "approver_rotation_not_offered" };
      const key = prev.approvers.find((k) => k.key_id === p.signature.key_id);
      if (!key || !verifyTeamSignature(key, p.canonical, p.signature.sig))
        return { ok: false, reason: "bad_signature" };
      if (next.folded_rev_seq !== Math.max(cur.log_seq, prev.folded_rev_seq))
        return { ok: false, reason: "log_not_folded" };
      const fold = checkTeamFold(prev, cur.log?.body, cur.effective, next);
      if (fold) return { ok: false, reason: fold };
      const before = new Set(prev.team.map((t) => t.grant_id));
      if (next.team.some((t) => !before.has(t.grant_id) && used.has(t.grant_id)))
        return { ok: false, reason: "grant_id_reused" };
      revSeq = Math.max(cur.top.rev_seq, cur.log_seq, next.folded_rev_seq);
    } else {
      if (cur.state === "ok") return { ok: false, reason: "store_ok_use_successor" };
      const w = this.auditMark();
      const topEpoch = Math.max(w.epoch, ...a.records.map((r) => r.epoch));
      const topRev = Math.max(w.rev_seq, ...a.records.map((r) => r.rev_seq));
      if (next.epoch !== topEpoch + 1) return { ok: false, reason: "fresh_epoch" };
      if (next.folded_rev_seq !== topRev) return { ok: false, reason: "fresh_folded_rev_seq" };
      if (topEpoch === 0) {
        const v = checkTeamSuccessor(undefined, next);
        if (v.length) return { ok: false, reason: `successor_${v[0]}` };
      }
      if (next.approvers.some((k) => k.added_epoch !== next.epoch))
        return { ok: false, reason: "fresh_approvers" };
      if (next.team.some((t) => t.rev !== 1 || t.issued_epoch !== next.epoch))
        return { ok: false, reason: "fresh_rows_not_new" };
      if (!samePins(pinOf(next.approvers), pinOf(friend.approvers)))
        return { ok: false, reason: "not_the_friend_approver_keys" };
      const key = next.approvers.find((k) => k.key_id === p.signature.key_id);
      if (!key || !verifyTeamSignature(key, p.canonical, p.signature.sig))
        return { ok: false, reason: "bad_signature" };
      if (
        !a.disagree &&
        a.top &&
        (a.top.owner_id !== next.owner_id || a.top.computer_id !== next.computer_id)
      )
        return { ok: false, reason: "owner_changed" };
      const old = new Set([...(cur.document?.team ?? []).map((t) => t.grant_id), ...used]);
      if (next.team.some((t) => old.has(t.grant_id)))
        return { ok: false, reason: "grant_id_reused" };
      revSeq = topRev;
    }
    const mark = Math.max(
      friend.log_seq,
      friend.folded_rev_seq,
      ...a.records.map((r) => r.friend_mark),
    );
    const sha = sha256Hex(p.canonical);
    const text = JSON.stringify({ doc: p.canonical, sig: p.signature }) + "\n";
    writeNext(this.file("nextDoc"), text);
    this.h.step("team_doc", "write_and_fsync_grants_next_json");
    const rec: TeamAnchorRecord = {
      v: 1,
      ai_id: this.h.identity.ai_id,
      device_id: this.h.identity.device_id,
      owner_id: next.owner_id,
      computer_id: next.computer_id,
      epoch: next.epoch,
      doc_sha256: sha,
      rev_seq: revSeq,
      friend_mark: mark,
      approvers: pinOf(next.approvers),
    };
    if (!this.raiseAll(rec)) return { ok: false, reason: "anchor_write_failed" };
    this.h.step("team_doc", "raise_every_anchor_to_epoch_and_hash");
    fs.renameSync(this.file("nextDoc"), this.file("doc"));
    this.h.step("team_doc", "rename_grants_next_json_to_grants_json");
    fsyncDir(this.h.dir);
    this.h.step("team_doc", "fsync_directory");
    if (mode === "fresh") {
      this.writeEmptyLog(o.deviceKey, revSeq);
      this.h.step("team_fresh_log", "write_empty_log");
    }
    this.h.audit(
      "team_document",
      next.epoch,
      revSeq,
      { mode, team_grant_ids: next.team.map((t) => t.grant_id), friend_mark: mark },
      meta,
    );
    return { ok: true, epoch: next.epoch };
  }

  usedTeamGrantIds(): Set<string> {
    const out = new Set<string>();
    for (const r of this.h.history()) {
      if (r.what !== "team_document") continue;
      const d = r.detail as { team_grant_ids?: unknown };
      if (Array.isArray(d?.team_grant_ids)) for (const x of d.team_grant_ids) out.add(String(x));
    }
    return out;
  }
}

function checkTeamFold(
  prev: TeamDocument,
  log: TeamRevocationBody | undefined,
  effective: { rows: TeamGrant[]; stopped: boolean },
  next: TeamDocument,
): string | undefined {
  const entries = (log?.entries ?? []).filter((e) => e.seq > prev.folded_rev_seq);
  if (entries.length === 0) return undefined;
  const nextById = new Map(next.team.map((t) => [t.grant_id, t]));
  const eff = new Map(effective.rows.map((t) => [t.grant_id, t]));
  if (entries.some((e) => e.kind === "stop") && prev.team.some((t) => nextById.has(t.grant_id)))
    return "fold_stopped_row_back";
  for (const e of entries) {
    if (e.kind === "revoke" && nextById.has(e.grant_id)) return "fold_revoked_row_back";
    if (e.kind !== "lower") continue;
    const n = nextById.get(e.grant_id);
    if (!n) continue;
    const g = eff.get(e.grant_id);
    if (!g) return "fold_revoked_row_back";
    if (wideningTeamFields(g, n).length) return "fold_lowered_row_widened";
  }
  return undefined;
}


export const PENDING_FILE = "pending-revokes.json";

const SideMarkSchema = z.strictObject({ epoch: z.int().min(0), seq: z.int().min(0) });
const IntentSchema = z.strictObject({
  id: z.string().min(8).max(64),
  at: z.string().refine((x) => Number.isFinite(Date.parse(x)), "not a time"),
  audit_id: z.int().min(0),
  friend: SideMarkSchema,
  team: SideMarkSchema,
});
export type StopIntent = z.infer<typeof IntentSchema>;
export const PendingRevokesSchema = z.strictObject({
  v: z.literal(1),
  ai_id: IdSchema,
  device_id: IdSchema,
  intents: z.array(IntentSchema).max(1000),
});
export type PendingRevokes = z.infer<typeof PendingRevokesSchema>;

export function readPending(
  dir: string,
  id: { ai_id: string; device_id: string },
): PendingRevokes | "unreadable" | undefined {
  const text = readTextOrUnreadable(path.join(dir, PENDING_FILE));
  if (text === undefined) return undefined;
  try {
    const p = PendingRevokesSchema.safeParse(JSON.parse(text));
    if (!p.success || p.data.ai_id !== id.ai_id || p.data.device_id !== id.device_id)
      return "unreadable";
    return p.data;
  } catch {
    return "unreadable";
  }
}

export function writePending(dir: string, p: PendingRevokes): void {
  writeDurable(path.join(dir, PENDING_FILE), JSON.stringify(PendingRevokesSchema.parse(p)) + "\n");
}

export function sideMark(v: {
  state: GrantStoreState;
  document?: { epoch: number; folded_rev_seq: number } | undefined;
  log_seq: number;
  floor?: { epoch: number; rev_seq: number } | undefined;
}): { epoch: number; seq: number } {
  if (v.state === "ok" && v.document)
    return { epoch: v.document.epoch, seq: Math.max(v.log_seq, v.document.folded_rev_seq) };
  return { epoch: v.floor?.epoch ?? 0, seq: v.floor?.rev_seq ?? 0 };
}

export function sideCarriesIntent(
  v: {
    state: GrantStoreState;
    document?: { epoch: number; issued_at: string } | undefined;
    log?: { body: { entries: ReadonlyArray<{ kind: string; seq: number }> } } | undefined;
  },
  intent: StopIntent,
  side: "friend" | "team",
  committedAfter: (epoch: number, auditId: number) => boolean,
): boolean {
  if (v.state === "missing") return true;
  if (v.state !== "ok" || !v.document) return false;
  const mark = intent[side];
  if ((v.log?.body.entries ?? []).some((e) => e.kind === "stop" && e.seq > mark.seq)) return true;
  return (
    v.document.epoch > mark.epoch &&
    Date.parse(v.document.issued_at) >= Date.parse(intent.at) &&
    committedAfter(v.document.epoch, intent.audit_id)
  );
}
